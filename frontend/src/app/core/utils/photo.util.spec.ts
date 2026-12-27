import { describe, expect, it } from 'vitest';

import { MAX_UPLOAD_BYTES, PhotoCodec, PhotoError, looksLikePhoto, preparePhoto } from './photo.util';

interface Encoded {
  width: number;
  height: number;
  type: string;
}

/**
 * A browser whose encoders cost a fixed number of bytes per pixel.
 *
 * jsdom has no canvas, so what is tested here is the decision — which size and
 * format is tried next. The pixels are checked in e2e/verify-photos.mjs.
 */
function codec(width: number, height: number, bytesPerPixel: Record<string, number>) {
  const tried: Encoded[] = [];
  let closed = 0;
  const value: PhotoCodec = {
    decode: async () => ({
      width,
      height,
      encode: async (w, h, type) => {
        tried.push({ width: w, height: h, type });
        // A canvas that cannot write a format answers with a PNG, as Safari does.
        const actual = type in bytesPerPixel ? type : 'image/png';
        // One byte over is as refused as fifty megabytes, and allocates faster.
        const size = Math.min(Math.round(w * h * bytesPerPixel[actual]), MAX_UPLOAD_BYTES + 1);
        return new Blob([new Uint8Array(size)], { type: actual });
      },
      close: () => closed++,
    }),
  };
  return { value, tried, closed: () => closed };
}

const file = (name: string, type: string, bytes = 10) =>
  new File([new Uint8Array(bytes)], name, { type });

const unreadable: PhotoCodec = { decode: () => Promise.reject(new Error('cannot decode')) };

describe('preparePhoto', () => {
  it('writes even a small photo again, so its hidden data never leaves the device', async () => {
    const { value, tried } = codec(800, 600, { 'image/jpeg': 0.4 });
    const original = file('small.jpg', 'image/jpeg');

    const sent = await preparePhoto(original, value);

    expect(sent).not.toBe(original);
    expect(tried).toEqual([{ width: 800, height: 600, type: 'image/jpeg' }]);
  });

  it('brings a large phone photo under the limit and keeps its shape', async () => {
    const { value, tried, closed } = codec(6000, 8000, { 'image/jpeg': 0.7 });

    const sent = await preparePhoto(file('IMG_1.JPG', 'image/jpeg', MAX_UPLOAD_BYTES + 1), value);

    expect(sent.size).toBeLessThanOrEqual(MAX_UPLOAD_BYTES);
    expect(sent.name).toBe('IMG_1.jpg');
    for (const { width, height } of tried) expect(width / height).toBeCloseTo(0.75, 2);
    expect(closed()).toBe(1);
  });

  it('stays larger than what the detail page draws, however heavy the photo is', async () => {
    const { value, tried } = codec(6000, 8000, { 'image/jpeg': 100 });

    await expect(preparePhoto(file('a.jpg', 'image/jpeg'), value)).rejects.toMatchObject({
      key: 'upload.error.tooLarge',
    });
    expect(Math.min(...tried.map(t => Math.max(t.width, t.height)))).toBeGreaterThanOrEqual(1400);
  });

  it('never enlarges a photo', async () => {
    const { value, tried } = codec(300, 200, { 'image/jpeg': 100_000 });
    await expect(preparePhoto(file('a.jpg', 'image/jpeg'), value)).rejects.toThrow(PhotoError);
    expect(tried.every(t => t.width === 300 && t.height === 200)).toBe(true);
  });

  it('keeps a PNG a PNG while it fits, and keeps its transparency when it does not', async () => {
    const light = codec(1000, 1000, { 'image/png': 1, 'image/webp': 0.2 });
    expect((await preparePhoto(file('a.png', 'image/png'), light.value)).type).toBe('image/png');

    const heavy = codec(4000, 3000, { 'image/png': 3, 'image/webp': 0.2 });
    const sent = await preparePhoto(file('a.png', 'image/png'), heavy.value);
    expect(sent.type).toBe('image/webp');
    expect(sent.name).toBe('a.webp');
  });

  it('names the file after what the browser really wrote', async () => {
    const safari = codec(1000, 1000, { 'image/png': 1 });
    const sent = await preparePhoto(file('a.webp', 'image/webp'), safari.value);
    expect([sent.type, sent.name]).toEqual(['image/png', 'a.png']);
  });

  it('leaves a GIF alone, because drawing it would stop the animation', async () => {
    const gif = file('a.gif', 'image/gif');
    await expect(preparePhoto(gif, unreadable)).resolves.toBe(gif);

    await expect(
      preparePhoto(file('b.gif', 'image/gif', MAX_UPLOAD_BYTES + 1), unreadable),
    ).rejects.toMatchObject({ key: 'upload.error.tooLarge' });
  });

  it('says that HEIC is the problem when the browser cannot read it', async () => {
    for (const heic of [file('a.heic', 'image/heic'), file('IMG_2.HEIC', '')]) {
      await expect(preparePhoto(heic, unreadable)).rejects.toMatchObject({
        key: 'upload.error.heic',
      });
    }
    await expect(preparePhoto(file('a.jpg', 'image/jpeg'), unreadable)).rejects.toMatchObject({
      key: 'upload.error.unreadable',
    });
  });

  it('turns HEIC into JPEG where the browser can read it', async () => {
    const { value } = codec(4000, 3000, { 'image/jpeg': 0.3 });
    const sent = await preparePhoto(file('IMG_2.HEIC', ''), value);
    expect([sent.type, sent.name]).toEqual(['image/jpeg', 'IMG_2.jpg']);
  });
});

describe('looksLikePhoto', () => {
  it('accepts HEIC files that the system gives no type', () => {
    expect(looksLikePhoto(file('IMG_2.HEIC', ''))).toBe(true);
    expect(looksLikePhoto(file('a.png', 'image/png'))).toBe(true);
    expect(looksLikePhoto(file('a.pdf', 'application/pdf'))).toBe(false);
  });
});
