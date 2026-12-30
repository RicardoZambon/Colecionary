import type { MessageKey } from '../i18n';

/** Mirrors `ImageService.MaxBytes` on the server. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

/**
 * The longest edges tried, in order.
 *
 * The first is a ceiling for every photo: some phones cannot draw a larger
 * canvas, and the server does not resize pictures above 50 megapixels. The last
 * is still wider than the `display` rendition, so the detail page never has to
 * stretch a photo.
 */
const EDGES = [4096, 3200, 2560, 1920] as const;

/** JPEG and WebP quality, best first. */
const QUALITIES = [0.92, 0.82] as const;

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** A photo that cannot be sent. Carries a message *key*: a util has no injector. */
export class PhotoError extends Error {
  constructor(readonly key: MessageKey) {
    super(key);
    this.name = 'PhotoError';
  }
}

/** A decoded picture, already the right way up. */
export interface DecodedPhoto {
  width: number;
  height: number;
  encode(width: number, height: number, type: string, quality: number): Promise<Blob | null>;
  close(): void;
}

/** What the browser does with pixels. A seam, because jsdom has no canvas. */
export interface PhotoCodec {
  decode(file: File): Promise<DecodedPhoto>;
}

function isHeic(file: File): boolean {
  // Windows gives these files no type at all, so the name has to do.
  return /^image\/hei[cf]/i.test(file.type) || (!file.type && /\.hei[cf]$/i.test(file.name));
}

/** Whether a picked file is worth trying to open as a photo. */
export function looksLikePhoto(file: File): boolean {
  return file.type.startsWith('image/') || isHeic(file);
}

/**
 * The file to upload in place of the one that was picked.
 *
 * Every photo is drawn and written again, not only the large ones. That is what
 * removes the data a camera hides in the file, where it was taken included: a
 * canvas holds pixels and nothing else. Looking for that data instead would mean
 * knowing every place where every format can keep it.
 *
 * As much detail is kept as the server accepts: quality goes down first, and
 * the size only when that is not enough.
 */
export async function preparePhoto(file: File, codec: PhotoCodec = canvasCodec): Promise<File> {
  // Drawing a GIF would keep only its first frame, and the format has no EXIF.
  if (file.type === 'image/gif') {
    if (file.size > MAX_UPLOAD_BYTES) throw new PhotoError('upload.error.tooLarge');
    return file;
  }

  let photo: DecodedPhoto;
  try {
    photo = await codec.decode(file);
  } catch {
    throw new PhotoError(isHeic(file) ? 'upload.error.heic' : 'upload.error.unreadable');
  }

  try {
    const longest = Math.max(photo.width, photo.height);
    const sizes = [...new Set(EDGES.map(edge => Math.min(edge, longest)))];
    for (const size of sizes) {
      const scale = size / longest;
      const width = Math.max(1, Math.round(photo.width * scale));
      const height = Math.max(1, Math.round(photo.height * scale));
      for (const [type, quality] of formatsFor(file)) {
        const blob = await photo.encode(width, height, type, quality);
        if (blob && blob.size <= MAX_UPLOAD_BYTES) return named(blob, file.name);
      }
    }
  } finally {
    photo.close();
  }
  throw new PhotoError('upload.error.tooLarge');
}

/**
 * JPEG for what a camera makes. Anything else may be transparent, and JPEG
 * would paint that black.
 */
function formatsFor(file: File): [type: string, quality: number][] {
  const lossy = (type: string) => QUALITIES.map((q): [string, number] => [type, q]);
  if (file.type === 'image/jpeg' || isHeic(file)) return lossy('image/jpeg');
  return file.type === 'image/png'
    ? [['image/png', 1], ...lossy('image/webp')]
    : lossy('image/webp');
}

/** Named after the type that was written, which is not always the one asked for. */
function named(blob: Blob, original: string): File {
  const base = original.replace(/\.[^.]*$/, '') || 'photo';
  return new File([blob], `${base}.${EXTENSIONS[blob.type] ?? 'img'}`, { type: blob.type });
}

const canvasCodec: PhotoCodec = {
  async decode(file) {
    // `from-image` applies the rotation the camera recorded, so the pixels are
    // upright and the file needs no rotation mark any more.
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const canvas = document.createElement('canvas');
    return {
      width: bitmap.width,
      height: bitmap.height,
      encode(width, height, type, quality) {
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext('2d');
          if (!context) return Promise.resolve(null);
          context.imageSmoothingQuality = 'high';
          context.drawImage(bitmap, 0, 0, width, height);
        }
        return new Promise(resolve => canvas.toBlob(resolve, type, quality));
      },
      close() {
        bitmap.close();
        // Phones give canvases little memory and free it late.
        canvas.width = canvas.height = 0;
      },
    };
  },
};
