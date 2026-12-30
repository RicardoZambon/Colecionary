/**
 * What only a real browser can say about a photo before it is uploaded: that
 * the pixels are upright, that nothing hidden is left in the file, and that a
 * photo above the server's limit really gets under it.
 *
 *   npm run verify:photos                      Playwright's own Chromium
 *   PW_CHANNEL=msedge npm run verify:photos    a browser already installed
 *
 * It needs no server and no database. It bundles the shipped code by itself.
 */
import { build } from 'esbuild';
import { chromium } from 'playwright';

const LIMIT = 5 * 1024 * 1024;
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'ok   ' : 'FAIL '} ${name}${detail === '' ? '' : `  (${detail})`}`);
};

const { outputFiles } = await build({
  entryPoints: ['src/app/core/utils/photo.util.ts'],
  bundle: true,
  write: false,
  format: 'iife',
  globalName: 'photos',
});

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
const page = await browser.newPage();
await page.addScriptTag({ content: outputFiles[0].text });

const results = await page.evaluate(async () => {
  /** Red on the left, blue on the right, with noise so that it compresses badly. */
  const picture = async (width, height, type, { noise = true, clear = false } = {}) => {
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    const context = canvas.getContext('2d');
    if (!clear) {
      const tile = new ImageData(512, 512);
      const fill = left => {
        for (let i = 0; i < tile.data.length; i += 4) {
          const n = noise ? Math.random() * 110 : 0;
          tile.data.set([left ? 255 - n : n, n, left ? n : 255 - n, 255], i);
        }
      };
      for (let x = 0; x < width; x += 512) {
        fill(x < width / 2);
        for (let y = 0; y < height; y += 512) context.putImageData(tile, x, y);
      }
    }
    const blob = await new Promise(resolve => canvas.toBlob(resolve, type, 0.98));
    return new Uint8Array(await blob.arrayBuffer());
  };

  const ascii = text => [...text].map(c => c.charCodeAt(0));
  /** An EXIF block: orientation 6 (turned a quarter) and a GPS latitude. */
  const exif = () => {
    const tiff = [
      ...ascii('II'), 42, 0, 8, 0, 0, 0,
      2, 0,
      0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0,
      0x25, 0x88, 4, 0, 1, 0, 0, 0, 38, 0, 0, 0,
      0, 0, 0, 0,
      1, 0,
      1, 0, 2, 0, 2, 0, 0, 0, ...ascii('S'), 0, 0, 0,
      0, 0, 0, 0,
      ...ascii('GPS-MARK'),
    ];
    const body = [...ascii('Exif'), 0, 0, ...tiff];
    const length = body.length + 2;
    return [0xff, 0xe1, length >> 8, length & 255, ...body];
  };

  const holds = (bytes, text) => new TextDecoder('latin1').decode(bytes).includes(text);
  const pixels = async file => {
    // Without the rotation mark, so this reads how the file is really stored.
    const bitmap = await createImageBitmap(file, { imageOrientation: 'none' });
    const canvas = Object.assign(document.createElement('canvas'), {
      width: bitmap.width,
      height: bitmap.height,
    });
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const at = (x, y) =>
      [...context.getImageData(Math.floor(bitmap.width * x), Math.floor(bitmap.height * y), 1, 1).data];
    return { width: bitmap.width, height: bitmap.height, at };
  };

  const jpeg = await picture(4032, 3024, 'image/jpeg');
  const phone = new File([jpeg.slice(0, 2), new Uint8Array(exif()), jpeg.slice(2)], 'IMG_1.jpg', {
    type: 'image/jpeg',
  });
  const started = performance.now();
  const sent = await photos.preparePhoto(phone);
  const took = Math.round(performance.now() - started);
  const sentBytes = new Uint8Array(await sent.arrayBuffer());
  const shape = await pixels(sent);

  const smallBytes = await picture(600, 400, 'image/jpeg', { noise: false });
  const small = await photos.preparePhoto(
    new File([smallBytes.slice(0, 2), new Uint8Array(exif()), smallBytes.slice(2)], 'b.jpg', {
      type: 'image/jpeg',
    }),
  );
  const smallShape = await pixels(small);

  const clearPng = await photos.preparePhoto(
    new File([await picture(300, 300, 'image/png', { clear: true })], 'c.png', { type: 'image/png' }),
  );
  const heavyPng = new File([await picture(3000, 2000, 'image/png')], 'd.png', { type: 'image/png' });
  const heavySent = await photos.preparePhoto(heavyPng);

  const refusal = file => photos.preparePhoto(file).then(() => 'accepted', error => error.key);
  return {
    before: phone.size,
    beforeHasGps: holds(new Uint8Array(await phone.arrayBuffer()), 'GPS-MARK'),
    after: sent.size,
    took,
    hidden: holds(sentBytes, 'Exif') || holds(sentBytes, 'GPS-MARK'),
    width: shape.width,
    height: shape.height,
    top: shape.at(0.5, 0.1),
    bottom: shape.at(0.5, 0.9),
    smallHidden: holds(new Uint8Array(await small.arrayBuffer()), 'GPS-MARK'),
    small: [smallShape.width, smallShape.height],
    alpha: (await pixels(clearPng)).at(0.5, 0.5)[3],
    heavyBefore: heavyPng.size,
    heavyAfter: heavySent.size,
    heic: await refusal(new File([new Uint8Array(64)], 'IMG_2.HEIC', { type: '' })),
    broken: await refusal(new File([new Uint8Array(64)], 'x.jpg', { type: 'image/jpeg' })),
  };
});
await browser.close();

const r = results;
check('the test photo is over the limit and carries a location', r.before > LIMIT && r.beforeHasGps, r.before);
check('a photo over the limit gets under it', r.after <= LIMIT, `${r.after} bytes, ${r.took} ms`);
check('no hidden data is left', !r.hidden);
check('a photo taken sideways is stored upright', r.height > r.width, `${r.width}x${r.height}`);
check('the right end is up', r.top[0] > r.top[2] && r.bottom[2] > r.bottom[0], `${r.top} / ${r.bottom}`);
check('it is sharp enough for the detail page', Math.max(r.width, r.height) >= 1400);
check('a small photo loses its hidden data too, and no size', !r.smallHidden && r.small.join() === '400,600', r.small);
check('a transparent PNG stays transparent', r.alpha === 0, r.alpha);
check('a heavy PNG gets under the limit', r.heavyBefore > LIMIT && r.heavyAfter <= LIMIT, `${r.heavyBefore} -> ${r.heavyAfter}`);
check('an unreadable HEIC is named as HEIC', r.heic === 'upload.error.heic', r.heic);
check('a broken file is refused', r.broken === 'upload.error.unreadable', r.broken);

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
