// Loading and scaling photos.
const OUTLINE_SIDE = 640; // longest side of the copy used for finding outlines
export const PHOTO_SIDE = 1600; // longest side of the copy used for the surface

// Draws an image, video or canvas no larger than `side`.
export function shrink(image, w, h, side = PHOTO_SIDE) {
  const scale = Math.min(1, side / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const context = canvas.getContext('2d', { willReadFrequently: side <= OUTLINE_SIDE });
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { canvas, context };
}

export const encode = (canvas, quality) => new Promise((resolve, reject) =>
  canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Das Bild konnte nicht verarbeitet werden.'))), 'image/jpeg', quality));

function small(image, w, h) {
  const { canvas, context } = shrink(image, w, h, OUTLINE_SIDE);
  const { width, height } = canvas;
  return { canvas, width, height, rgba: context.getImageData(0, 0, width, height).data };
}

// source: File, Blob or data URL
export async function load(source) {
  let image = source;
  if (typeof source === 'string') image = await (await fetch(source)).blob();
  const lens = await focalLength(image);
  image = await createImageBitmap(image, { imageOrientation: 'from-image' });
  const large = shrink(image, image.width, image.height);
  image.close();
  const photo = await develop(large);
  // The 35 mm equivalent refers to a picture diagonal of 43.27 mm.
  if (lens) photo.focal = (lens / 43.27) * Math.hypot(photo.width, photo.height);
  return photo;
}

// large: from shrink(). Returns { width, height, rgba, blob, url }.
export async function develop(large) {
  const { canvas, width, height, rgba } = small(large.canvas, large.canvas.width, large.canvas.height);
  const blob = await encode(large.canvas, 0.92);
  return { width, height, rgba, blob, url: canvas.toDataURL('image/jpeg', 0.7) };
}

// The same from a stored JPEG.
export async function redevelop(blob) {
  const image = await createImageBitmap(blob);
  const { width, height, rgba } = small(image, image.width, image.height);
  image.close();
  return { width, height, rgba, blob };
}

// The sharper photo, cut down to the object (`margin`: in outline pixels) and to at
// most `most` pixels, to save memory.
export async function cutOut(photo, box, margin = 4, most = Infinity) {
  const image = await createImageBitmap(photo.blob);
  let scale = image.width / photo.width;
  const x = Math.max(0, box.x0 - margin);
  const y = Math.max(0, box.y0 - margin);
  const w = Math.min(photo.width, box.x1 + 1 + margin) - x;
  const h = Math.min(photo.height, box.y1 + 1 + margin) - y;
  scale = Math.min(scale, Math.sqrt(most / (w * h)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingQuality = 'high';
  const zoom = scale / (image.width / photo.width);
  context.drawImage(image, -x * scale, -y * scale, image.width * zoom, image.height * zoom);
  image.close();
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  return { x, y, scale, width: canvas.width, height: canvas.height, rgba: data };
}

// Focal length (35 mm equivalent) that cameras note in JPEG files, or null.
export async function focalLength(blob) {
  try {
    const view = new DataView(await blob.slice(0, 131072).arrayBuffer());
    if (view.getUint16(0) !== 0xffd8) return null;
    let at = 2;
    while (view.getUint16(at) !== 0xffe1 || view.getUint32(at + 4) !== 0x45786966) {
      if (view.getUint8(at) !== 0xff || view.getUint16(at) === 0xffda) return null;
      at += 2 + view.getUint16(at + 2);
    }
    const base = at + 10;
    const little = view.getUint16(base) === 0x4949;
    const u16 = (o) => view.getUint16(base + o, little);
    const u32 = (o) => view.getUint32(base + o, little);
    const entry = (list, tag) => {
      const count = u16(list);
      for (let k = 0; k < count; k++) if (u16(list + 2 + k * 12) === tag) return list + 2 + k * 12 + 8;
      return null;
    };
    const exif = entry(u32(4), 0x8769);
    const value = exif && entry(u32(exif), 0xa405);
    const mm = value ? u16(value) : 0;
    return mm >= 8 && mm <= 600 ? mm : null;
  } catch {
    return null; // cut short or damaged
  }
}
