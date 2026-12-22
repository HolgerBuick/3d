import { segment, boundingBox } from './segment.js';
import { createViewer } from './viewer.js';
import { demoPhotos } from './demo.js';
import { toGlb, fromGlb } from './glb.js';

const $ = (id) => document.getElementById(id);
const MAX_SIDE = 640; // photos are shrunk to this; plenty for outlines and colour

let photos = []; // { width, height, rgba, url }
let background = null;
let selected = 0;
let viewer = null;
let model = null;
let stream = null;

async function load(source) {
  // source: File, Blob, data URL or <video>
  let image = source;
  if (typeof source === 'string') image = await (await fetch(source)).blob();
  if (image instanceof Blob) image = await createImageBitmap(image, { imageOrientation: 'from-image' });
  const w = image.videoWidth || image.width;
  const h = image.videoHeight || image.height;
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close?.();
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, rgba: data, url: canvas.toDataURL('image/jpeg', 0.8) };
}

const sameSize = (a, b) => a.width === b.width && a.height === b.height;

function mask(photo) {
  const bg = background && sameSize(background, photo) ? background.rgba : null;
  return segment(photo.rgba, bg, photo.width, photo.height, Number($('sensitivity').value));
}

function drawPreview() {
  const photo = photos[selected];
  if (!photo) return;
  const m = mask(photo);
  const image = new ImageData(new Uint8ClampedArray(photo.rgba), photo.width, photo.height);
  for (let p = 0; p < m.length; p++) {
    if (!m[p]) for (let k = 0; k < 3; k++) image.data[p * 4 + k] *= 0.18;
  }
  $('preview').width = photo.width;
  $('preview').height = photo.height;
  $('preview').getContext('2d').putImageData(image, 0, 0);
}

function refresh() {
  const wanted = Number($('count').value);
  let text = photos.length ? `${photos.length} photos, taken as one full turn in equal steps.` : 'No photos yet.';
  if (photos.length && photos.length !== wanted) text += ` You planned ${wanted}: if the turn is not complete, the shape will be wrong.`;
  if (background) text += ' Empty-scene photo ✓';
  else if (photos.length) text += ' No empty-scene photo: outlines will be less exact.';
  if (photos.some((p) => !sameSize(p, photos[0]))) text += ' The photos differ in size or orientation: retake them.';
  else if (background && photos.length && !sameSize(background, photos[0])) {
    text += ' The empty-scene photo has a different size and is ignored.';
  }
  $('status').textContent = text;
  $('thumbs').replaceChildren(
    ...photos.map((photo, i) => {
      const img = new Image();
      img.src = photo.url;
      img.alt = `Photo ${i + 1}`;
      img.className = i === selected ? 'selected' : '';
      img.onclick = () => {
        selected = i;
        refresh();
      };
      return img;
    }),
  );
  $('clear').hidden = !photos.length && !background;
  $('settings').hidden = photos.length < 4 || photos.some((p) => !sameSize(p, photos[0]));
  if (!$('settings').hidden) drawPreview();
}

function fail(error) {
  console.error(error);
  $('status').textContent = `Sorry: ${error.message}`;
}

$('files').onchange = async ({ target }) => {
  // Phones name photos in the order they were taken.
  const files = [...target.files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) || a.lastModified - b.lastModified);
  target.value = '';
  try {
    $('status').textContent = 'Loading photos…';
    photos = [];
    for (const file of files) photos.push(await load(file));
    selected = 0;
    $('count').value = [16, 24, 36].includes(photos.length) ? photos.length : $('count').value;
    refresh();
  } catch (error) {
    fail(error);
  }
};

$('bgfile').onchange = async ({ target }) => {
  const [file] = target.files;
  target.value = '';
  if (!file) return;
  try {
    background = await load(file);
    refresh();
  } catch (error) {
    fail(error);
  }
};

function hint() {
  const wanted = Number($('count').value);
  $('hint').textContent = !background
    ? 'First: take a photo WITHOUT the object.'
    : photos.length < wanted
      ? `Photo ${photos.length + 1} of ${wanted}. ${photos.length ? 'Turn the object a little counter-clockwise first.' : 'Put the object in the middle.'}`
      : 'Full turn complete. Tap Done.';
  $('shoot').disabled = Boolean(background) && photos.length >= wanted;
}

// How far the phone's back camera looks down, from the motion sensor.
let tilt = null;
function onTilt({ beta, gamma }) {
  if (beta === null || gamma === null) return;
  const rad = Math.PI / 180;
  tilt = Math.asin(Math.cos(beta * rad) * Math.cos(gamma * rad)) / rad;
}

$('camera').onclick = async () => {
  try {
    // iPhones ask for permission, which must happen directly after the tap.
    await window.DeviceOrientationEvent?.requestPermission?.().catch(() => {});
    tilt = null;
    window.addEventListener('deviceorientation', onTilt);
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1440 } },
    });
    // Apply 2× zoom where the browser allows it; otherwise note that we have 1×.
    const [track] = stream.getVideoTracks();
    const zoom = $('zoom').value === '37' ? 2 : 1;
    try {
      if (!(track.getCapabilities?.().zoom?.max >= zoom)) throw new Error('no zoom');
      await track.applyConstraints({ advanced: [{ zoom }] });
    } catch {
      $('zoom').value = '67';
    }
    // Only now drop the old photos: opening the camera can fail.
    photos = [];
    background = null;
    selected = 0;
    refresh();
    $('video').srcObject = stream;
    await $('video').play();
    hint();
    $('capture').showModal();
  } catch (error) {
    window.removeEventListener('deviceorientation', onTilt);
    stream?.getTracks().forEach((t) => t.stop());
    fail(new Error(`The camera could not be opened (${error.message}). Use “Choose photos” instead.`));
  }
};

$('shoot').onclick = async () => {
  $('shoot').disabled = true;
  const photo = await load($('video'));
  if (background) photos.push(photo);
  else {
    background = photo;
    if (tilt !== null) {
      $('elevation').value = Math.round(tilt);
      $('elevation').oninput();
    }
  }
  hint();
};

$('done').onclick = () => $('capture').close();
$('capture').onclose = () => {
  window.removeEventListener('deviceorientation', onTilt);
  stream?.getTracks().forEach((t) => t.stop());
  refresh();
};

$('demo').onclick = async () => {
  try {
    $('status').textContent = 'Drawing example photos…';
    const demo = demoPhotos({ count: 24 });
    background = await load(demo.background);
    photos = [];
    for (const url of demo.photos) photos.push(await load(url));
    selected = 0;
    $('count').value = 24;
    $('zoom').value = demo.fovLong;
    $('elevation').value = demo.elevation;
    $('elevation').oninput();
    $('clockwise').checked = false;
    $('flatBottom').checked = $('flatTop').checked = true;
    refresh();
  } catch (error) {
    fail(error);
  }
};

$('clear').onclick = () => {
  photos = [];
  background = null;
  refresh();
};
$('count').onchange = refresh;
$('sensitivity').oninput = drawPreview;
$('elevation').oninput = () => ($('elevationOut').textContent = `${$('elevation').value}°`);

function showModel() {
  $('result').hidden = false;
  viewer ??= createViewer($('viewer'));
  viewer.show(model);
  $('result').scrollIntoView({ behavior: 'smooth' });
}

$('open').onchange = async ({ target }) => {
  const [file] = target.files;
  target.value = '';
  if (!file) return;
  try {
    model = fromGlb(await file.arrayBuffer());
    $('appHint').textContent = '';
    showModel();
  } catch (error) {
    $('appHint').textContent = `Sorry: ${error.message}`;
  }
};

$('build').onclick = () => {
  $('build').disabled = true;
  $('progress').hidden = false;
  $('progress').value = 0;
  const views = photos.map((p) => ({ width: p.width, height: p.height, rgba: p.rgba, mask: mask(p) }));
  const clipped = views.filter((v) => boundingBox(v.mask, v.width, v.height)?.clipped).length;
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const finish = (message) => {
    worker.terminate();
    $('build').disabled = false;
    $('progress').hidden = true;
    $('status').textContent = message;
  };
  worker.onerror = () => finish('Sorry: the calculation failed. Try the “Fast” detail setting.');
  worker.onmessage = ({ data }) => {
    if (data.progress) {
      $('progress').value = data.progress.value;
      $('status').textContent = `${data.progress.label}…`;
    } else if (data.error) {
      finish(`Sorry: ${data.error}`);
    } else {
      model = data.model;
      finish(
        clipped
          ? `Done, but in ${clipped} photos the outline touches the picture edge, so parts may be missing.`
          : 'Done.',
      );
      showModel();
    }
  };
  worker.postMessage({
    views,
    options: {
      fovLong: Number($('zoom').value),
      elevation: Number($('elevation').value),
      direction: $('clockwise').checked ? -1 : 1,
      flatBottom: $('flatBottom').checked,
      flatTop: $('flatTop').checked,
      forgive: $('forgive').checked,
      resolution: Number($('resolution').value),
    },
  });
};

$('save').onclick = async () => {
  const file = new File([toGlb(model)], 'model.glb', { type: 'model/gltf-binary' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
};
