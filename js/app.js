import { segment, outline, complete, boundingBox } from './segment.js';
import { createViewer } from './viewer.js';
import { demoPhotos } from './demo.js';
import { toGlb } from './glb.js';
import { recognise, loadRecogniser } from './recognise.js';
import { watchForStillness, beep } from './capture.js';
import { saveModel, listModels, deleteModel } from './store.js';

const $ = (id) => document.getElementById(id);
const OUTLINE_SIDE = 640; // longest side of the copy used for finding outlines
const PHOTO_SIDE = 1600; // longest side of the copy used for the surface

// Up to two full turns, the second from further up. Each:
//   photos: [{ width, height, rgba, blob, url }], background: photo or null,
//   tilt: degrees the camera looked down, or null if unknown,
//   point: where in the picture the object is, 0..1
let rounds = [];
let round = null; // the one being photographed or inspected
let selected = 0; // photo within `round`
let viewer = null;
let glb = null; // the model on display
let stream = null;
let tilt = null; // degrees the camera looks down, from the motion sensor
let stopWatching = null;
let wakeLock = null;

// ---------- Photos ----------

function shrink(image, w, h, side) {
  const scale = Math.min(1, side / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const context = canvas.getContext('2d', { willReadFrequently: side === OUTLINE_SIDE });
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { canvas, context };
}

const encode = (canvas, quality) => new Promise((resolve, reject) =>
  canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Das Bild konnte nicht verarbeitet werden.'))), 'image/jpeg', quality));

async function load(source) {
  // source: File, Blob, data URL or <video>
  let image = source;
  if (typeof source === 'string') image = await (await fetch(source)).blob();
  if (image instanceof Blob) image = await createImageBitmap(image, { imageOrientation: 'from-image' });
  const w = image.videoWidth || image.width;
  const h = image.videoHeight || image.height;
  const large = shrink(image, w, h, PHOTO_SIDE);
  image.close?.();
  const small = shrink(large.canvas, large.canvas.width, large.canvas.height, OUTLINE_SIDE);
  const { width, height } = small.canvas;
  const blob = await encode(large.canvas, 0.92);
  return { width, height, rgba: small.context.getImageData(0, 0, width, height).data, blob, url: small.canvas.toDataURL('image/jpeg', 0.7) };
}

const sameSize = (a, b) => a.width === b.width && a.height === b.height;

const smart = (r = round) => $('method').value === 'smart' && !r?.example;

// Finds the object in a photo; the result is kept with the photo.
async function study(photo, r) {
  if (!smart(r) || photo.sure) return;
  try {
    photo.sure = await recognise(photo, r.point);
  } catch (error) {
    console.warn(error);
    $('method').value = 'plain';
    $('status').textContent = 'Die Objekterkennung ließ sich nicht laden (Internet?). Die App vergleicht stattdessen mit dem Hintergrund.';
  }
}

function mask(photo, r) {
  const { background } = r;
  const sensitivity = Number($('sensitivity').value);
  if (smart(r) && photo.sure) return outline(photo.sure, photo.rgba, photo.width, photo.height, sensitivity);
  const bg = background && sameSize(background, photo) ? background.rgba : null;
  return segment(photo.rgba, bg, photo.width, photo.height, sensitivity);
}

async function drawPreview() {
  const photo = round?.photos[selected];
  if (!photo) return;
  const canvas = $('preview');
  const show = (m) => {
    const image = new ImageData(new Uint8ClampedArray(photo.rgba), photo.width, photo.height);
    if (m) {
      for (let p = 0; p < m.length; p++) if (!m[p]) for (let k = 0; k < 3; k++) image.data[p * 4 + k] = image.data[p * 4 + k] * 0.15 + [10, 20, 60][k];
    }
    canvas.width = photo.width;
    canvas.height = photo.height;
    canvas.getContext('2d').putImageData(image, 0, 0);
  };
  if (smart() && !photo.sure) {
    show(null);
    $('previewNote').textContent = 'Der Gegenstand wird gesucht … (beim ersten Mal lädt die App dafür 16 MB)';
    await new Promise((r) => setTimeout(r, 30));
    await study(photo, round);
    if (photo !== round?.photos[selected]) return;
  }
  show(mask(photo, round));
  $('previewNote').textContent = smart()
    ? 'Nur der Gegenstand soll hell sein. Falls nicht: Tippe im Bild auf den Gegenstand.'
    : 'Der Gegenstand soll hell sein, alles andere dunkel. Tippe oben auf ein Foto, um es zu prüfen.';
}

$('preview').onclick = (event) => {
  if (!smart() || !round) return;
  const area = $('preview').getBoundingClientRect();
  round.point = [(event.clientX - area.left) / area.width, (event.clientY - area.top) / area.height];
  for (const photo of round.photos) photo.sure = null;
  drawPreview();
};

// All outlines of a round. A photo whose object is suddenly far larger or smaller
// than in the photos next to it was misread: look again at the usual place.
async function outlines(r, tell) {
  const n = r.photos.length;
  const masks = [];
  for (const [i, photo] of r.photos.entries()) {
    tell(i);
    await new Promise((resume) => setTimeout(resume));
    await study(photo, r);
    masks.push(mask(photo, r));
  }
  if (!smart(r)) return masks;
  const boxes = masks.map((m, i) => boundingBox(m, r.photos[i].width, r.photos[i].height));
  const areas = boxes.map((b) => b?.area ?? 0);
  const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
  for (const [i, photo] of r.photos.entries()) {
    const near = [-3, -2, -1, 1, 2, 3].map((d) => (i + d + n) % n).filter((k) => boxes[k]);
    if (near.length < 4) continue;
    const usual = middle(near.map((k) => areas[k]));
    if (areas[i] < usual * 1.6 && areas[i] > usual / 1.6) continue;
    const point = [
      middle(near.map((k) => (boxes[k].x0 + boxes[k].x1) / 2)) / photo.width,
      middle(near.map((k) => boxes[k].y0 * 0.4 + boxes[k].y1 * 0.6)) / photo.height,
    ];
    const before = photo.sure;
    photo.sure = null;
    await study(photo, { point });
    const again = mask(photo, r);
    const area = again.reduce((a, b) => a + b, 0);
    if (Math.abs(Math.log((area + 1) / usual)) < Math.abs(Math.log((areas[i] + 1) / usual))) masks[i] = again;
    else photo.sure = before;
  }
  if (r.photos.every((photo) => photo.sure)) {
    for (const [i, added] of complete(r.photos, masks).entries()) {
      if (!added.length) continue;
      const { sure, rgba, width, height } = r.photos[i];
      for (const p of added) sure[p] = 255; // the preview shows it, too
      masks[i] = outline(sure, rgba, width, height, Number($('sensitivity').value));
    }
  }
  return masks;
}

const usable = ({ photos }) => photos.length >= 8 && photos.every((p) => sameSize(p, photos[0]));

function refresh() {
  rounds = rounds.filter((r) => r.photos.length || r === round);
  if (!round || !rounds.includes(round)) round = rounds[0] ?? null;
  const notes = [];
  for (const [r, { photos, background }] of rounds.entries()) {
    if (!photos.length) continue;
    const say = [`${photos.length} Fotos.`];
    if (photos.some((p) => !sameSize(p, photos[0]))) say.push('Sie sind verschieden groß oder verschieden gedreht: bitte neu aufnehmen.');
    else if (photos.length < 8) say.push('Bitte mindestens 8 Fotos rundherum.');
    if (background && !sameSize(background, photos[0])) say.push('Das Foto ohne Gegenstand hat eine andere Größe und wird nicht benutzt.');
    notes.push((r ? 'Von oben: ' : '') + say.join(' '));
  }
  $('status').textContent = notes.join(' ');
  $('thumbs').replaceChildren(
    ...rounds.flatMap((r) =>
      r.photos.map((photo, i) => {
        const button = document.createElement('button');
        const img = new Image();
        img.src = photo.url;
        img.alt = `Foto ${i + 1}${r === rounds[0] ? '' : ' von oben'}`;
        button.className = r === round && i === selected ? 'selected' : '';
        button.onclick = () => {
          round = r;
          selected = i;
          for (const b of $('thumbs').children) b.className = b === button ? 'selected' : '';
          drawPreview();
        };
        button.append(img);
        return button;
      }),
    ),
  );
  $('settings').hidden = !rounds.length || !usable(rounds[0]);
  $('second').hidden = rounds.length > 1;
  if (!$('settings').hidden) drawPreview();
}

// Puts a new, empty round in place (0: from scratch, 1: the one from above).
function begin(index) {
  round = { photos: [], background: null, tilt: null, point: [0.5, 0.5] };
  rounds = index ? [rounds[0], round] : [round];
  selected = 0;
  return round;
}

function fail(error) {
  console.error(error);
  $('status').textContent = `Das hat nicht geklappt: ${error.message}`;
}

for (const [id, index] of [['files', 0], ['files2', 1]]) {
  $(id).onchange = async ({ target }) => {
    // Phones name photos in the order they were taken.
    const files = [...target.files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) || a.lastModified - b.lastModified);
    target.value = '';
    if (!files.length) return;
    try {
      const loaded = [];
      for (const file of files) {
        $('status').textContent = `Foto ${loaded.length + 1} von ${files.length} wird geladen …`;
        loaded.push(await load(file));
      }
      begin(index).photos = loaded;
      refresh();
    } catch (error) {
      fail(error);
    }
  };
}

$('bgfile').onchange = async ({ target }) => {
  const [file] = target.files;
  target.value = '';
  if (!file) return;
  try {
    round.background = await load(file);
    $('method').value = 'plain';
    refresh();
  } catch (error) {
    fail(error);
  }
};

$('demo').onclick = async () => {
  $('demo').disabled = true;
  try {
    $('status').textContent = 'Beispielfotos werden gezeichnet …';
    await new Promise((r) => setTimeout(r, 30));
    const demo = demoPhotos();
    for (const [r, { photos, background }] of demo.entries()) {
      const target = begin(r);
      target.example = true; // comes with a perfect background photo
      target.background = await load(background);
      for (const url of photos) target.photos.push(await load(url));
    }
    round = rounds[0];
    $('zoom').value = demo[0].fovLong;
    $('direction').value = '0';
    $('flatBottom').checked = true;
    $('hollow').value = '0.045';
    refresh();
    $('build').click();
  } catch (error) {
    fail(error);
  } finally {
    $('demo').disabled = false;
  }
};

$('clear').onclick = () => {
  rounds = [];
  round = null;
  refresh();
};
$('sensitivity').oninput = $('method').onchange = drawPreview;

// ---------- Camera ----------

function onTilt({ beta, gamma }) {
  if (beta === null || gamma === null) return;
  const rad = Math.PI / 180;
  tilt = Math.asin(Math.cos(beta * rad) * Math.cos(gamma * rad)) / rad;
}

// Without the recogniser the app compares with a photo of the empty scene.
const needsEmpty = () => !smart() && !round.background;

function hint(problem) {
  const { photos } = round;
  const wanted = Number($('count').value);
  const full = photos.length >= wanted;
  const auto = $('auto').checked;
  let text;
  if (needsEmpty()) text = 'Zuerst der leere Teller, ohne Gegenstand. Tippe auf „Foto machen“.';
  else if (full) text = 'Einmal ganz herum. Tippe auf „Fertig“.';
  else if (!photos.length) {
    text = round === rounds[0]
      ? 'Handy anlehnen, Gegenstand in den Kreis stellen. Dann „Foto machen“.'
      : 'Handy höher stellen, sodass es schräg nach unten schaut. Gegenstand in den Kreis. Dann „Foto machen“.';
  } else text = `Gegenstand etwa ${Math.round(360 / wanted)}° weiterdrehen${auto ? ' und Hand wegnehmen.' : '.'} Handy nicht bewegen.`;
  $('hint').textContent = problem ?? text;
  $('ringText').textContent = `${photos.length}/${wanted}`;
  $('ring').style.setProperty('--part', Math.min(1, photos.length / wanted));
  $('shoot').disabled = full;
  $('undo').disabled = !photos.length && !round.background;
}

let shooting = false;
async function shoot(automatic) {
  if (shooting) return;
  const { photos } = round;
  const wanted = Number($('count').value);
  if (automatic && (needsEmpty() || (smart() && !photos.length) || !$('auto').checked || photos.length >= wanted)) return;
  shooting = true;
  $('shoot').disabled = true;
  try {
    const photo = await load($('video'));
    round.tilt ??= tilt;
    if (needsEmpty()) {
      round.background = photo;
    } else {
      if (smart()) hint('Einen Moment …');
      await study(photo, round);
      const box = boundingBox(mask(photo, round), photo.width, photo.height);
      const small = !box || box.area < photo.width * photo.height * 0.002;
      if (small || (automatic && box.clipped)) {
        beep(300);
        hint(small ? 'Kein Gegenstand zu sehen.' : 'Hand oder Gegenstand ragt aus dem Bild. Bitte noch einmal bewegen.');
        return;
      }
      photos.push(photo);
    }
    $('flash').classList.remove('on');
    void $('flash').offsetWidth; // restart the animation
    $('flash').classList.add('on');
    beep(photos.length >= wanted ? 1320 : 880);
    hint();
  } catch (error) {
    hint(`Das hat nicht geklappt: ${error.message}`);
  } finally {
    shooting = false;
    $('shoot').disabled = photos.length >= wanted;
  }
}

async function photograph(index) {
  $('camera').disabled = $('second2').disabled = true;
  const model = smart({}) ? loadRecogniser() : null;
  model?.catch(() => {}); // dealt with below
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
    try {
      if (!(track.getCapabilities?.().zoom?.max >= 2)) throw new Error('no zoom');
      await track.applyConstraints({ advanced: [{ zoom: 2 }] });
      $('zoom').value = '37';
    } catch {
      $('zoom').value = '67';
    }
    if (model) {
      $('status').textContent = 'Die Objekterkennung wird geladen (beim ersten Mal 16 MB) …';
      await model.catch((error) => {
        console.warn(error);
        $('method').value = 'plain';
      });
      $('status').textContent = '';
    }
    // Only now drop the old photos: opening the camera can fail.
    const kept = [...rounds];
    begin(index);
    $('count').value = index ? '16' : '24';
    $('video').srcObject = stream;
    try {
      await $('video').play();
    } catch (error) {
      rounds = kept;
      throw error;
    }
    hint();
    $('capture').showModal();
    stopWatching = watchForStillness($('video'), () => shoot(true));
    wakeLock = await navigator.wakeLock?.request('screen').catch(() => null);
    if (!$('capture').open) wakeLock?.release();
  } catch (error) {
    stopCamera();
    fail(new Error(`Die Kamera ließ sich nicht öffnen (${error.message}). Nutze stattdessen „Fotos wählen“.`));
  } finally {
    $('camera').disabled = $('second2').disabled = false;
  }
}
$('camera').onclick = () => photograph(0);
$('second2').onclick = () => photograph(1);

function stopCamera() {
  window.removeEventListener('deviceorientation', onTilt);
  stopWatching?.();
  stopWatching = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  wakeLock?.release();
  wakeLock = null;
}

$('shoot').onclick = () => shoot(false);
$('undo').onclick = () => {
  if (round.photos.length) round.photos.pop();
  else round.background = null;
  hint();
};
$('count').onchange = $('auto').onchange = () => hint();
$('done').onclick = () => $('capture').close();
$('capture').onclose = () => {
  stopCamera();
  const wanted = Number($('count').value);
  const { photos } = round;
  if (!photos.length) rounds = rounds.filter((r) => r !== round);
  refresh();
  if (photos.length >= 8 && photos.length < wanted) {
    $('status').textContent += ` Geplant waren ${wanted}: Ist der Teller nicht ganz herum, wird die Form falsch.`;
  }
};

// ---------- Building ----------

// The sharper photo, cut down to the object to save memory.
async function cutOut(photo, box) {
  const image = await createImageBitmap(photo.blob);
  const scale = image.width / photo.width;
  const margin = 4;
  const x = Math.max(0, box.x0 - margin);
  const y = Math.max(0, box.y0 - margin);
  const w = Math.min(photo.width, box.x1 + 1 + margin) - x;
  const h = Math.min(photo.height, box.y1 + 1 + margin) - y;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, -x * scale, -y * scale);
  image.close();
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  return { x, y, scale, width: canvas.width, height: canvas.height, rgba: data };
}

function compute(input, options) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    const finish = (action, value) => {
      worker.terminate();
      action(value);
    };
    worker.onerror = () => finish(reject, new Error('Die Berechnung ist abgebrochen. Versuche den Detailgrad „Schnell“.'));
    worker.onmessage = ({ data }) => {
      if (data.progress) {
        $('progress').value = data.progress.value;
        $('status').textContent = `${data.progress.label} …`;
      } else if (data.error) finish(reject, new Error(data.error));
      else finish(resolve, data.model);
    };
    worker.postMessage({ rounds: input, options }, input.flatMap((r) => r.photos.flatMap((v) => [v.mask.buffer, v.tex.rgba.buffer])));
  });
}

function describe({ error, dropped, second }, clipped) {
  const notes = [];
  if (error < 1) notes.push('✓ Die Fotos passen sehr gut zusammen.');
  else if (error < 2.2) notes.push('Die Fotos passen einigermaßen zusammen.');
  else notes.push('Die Fotos passen schlecht zusammen. Wahrscheinlich hat sich das Handy bewegt. Es muss fest stehen, nur der Gegenstand wird gedreht. Prüfe auch die Umrisse.');
  if (second && !second.used) notes.push('Die Runde von oben ließ sich nicht einpassen und wurde weggelassen.');
  if (dropped.length) notes.push(`Nicht benutzt, weil unpassend: Foto ${dropped.join(', ')}.`);
  if (clipped) notes.push(`Auf ${clipped} Fotos berührt der Umriss den Bildrand; dort kann etwas fehlen.`);
  return notes.join(' ');
}

$('build').onclick = async () => {
  $('build').disabled = $('clear').disabled = true;
  $('progress').hidden = false;
  $('progress').value = 0;
  try {
    const input = [];
    let clipped = 0;
    let number = 0;
    for (const r of rounds.filter(usable)) {
      const views = [];
      const first = number + 1;
      const masks = await outlines(r, (i) => {
        $('status').textContent = `Gegenstand wird gesucht: Foto ${first + i} …`;
        $('progress').removeAttribute('value');
      });
      for (const [i, photo] of r.photos.entries()) {
        number++;
        const m = masks[i];
        const box = boundingBox(m, photo.width, photo.height);
        if (!box) throw new Error(`Auf Foto ${number} wurde kein Gegenstand gefunden.`);
        if (box.clipped) clipped++;
        views.push({ width: photo.width, height: photo.height, mask: m, tex: await cutOut(photo, box) });
      }
      input.push({
        photos: views,
        first,
        elevation: r.tilt ?? (input.length ? 45 : 15),
        elevationSure: r.tilt !== null,
        fovLong: Number($('zoom').value),
      });
    }
    const model = await compute(input, {
      direction: Number($('direction').value),
      flatBottom: $('flatBottom').checked,
      flatTop: $('flatTop').checked,
      hollow: Number($('hollow').value),
      resolution: Number($('resolution').value),
    });
    const { atlas, report } = model;
    const canvas = document.createElement('canvas');
    canvas.width = atlas.width;
    canvas.height = atlas.height;
    canvas.getContext('2d').putImageData(new ImageData(atlas.rgba, atlas.width, atlas.height), 0, 0);
    const picture = new Uint8Array(await (await encode(canvas, 0.9)).arrayBuffer());
    await showModel(toGlb(model, picture));
    $('report').textContent = describe(report, clipped);
    $('report').dataset.report = JSON.stringify(report);
    $('status').textContent = 'Fertig.';
    await keep();
  } catch (error) {
    fail(error);
  } finally {
    $('build').disabled = $('clear').disabled = false;
    $('progress').hidden = true;
  }
};

// ---------- Models ----------

async function showModel(bytes) {
  const wasHidden = $('result').hidden;
  $('result').hidden = false;
  try {
    viewer ??= createViewer($('viewer'));
    await viewer.show(bytes);
  } catch (error) {
    $('result').hidden = wasHidden;
    throw error;
  }
  glb = bytes;
  $('report').textContent = '';
  $('result').scrollIntoView({ behavior: 'smooth' });
}

async function keep() {
  try {
    await saveModel({ date: Date.now(), thumb: viewer.snapshot(), glb });
    navigator.storage?.persist?.();
  } catch (error) {
    console.warn(error);
    $('report').textContent += ' Das Modell konnte nicht auf dem Handy aufbewahrt werden (Speicher voll?). Bitte teilen oder speichern.';
  }
  await listAll();
}

async function listAll() {
  let models = [];
  try {
    models = (await listModels()).reverse();
  } catch (error) {
    console.warn(error); // private browsing, for example
  }
  $('empty').hidden = models.length > 0;
  $('models').replaceChildren(
    ...models.map((entry) => {
      const item = document.createElement('li');
      const show = document.createElement('button');
      const img = new Image();
      const label = document.createElement('span');
      const remove = document.createElement('button');
      show.className = 'show';
      img.src = entry.thumb;
      img.alt = '3D-Modell';
      label.textContent = new Date(entry.date).toLocaleString('de', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      show.append(img, label);
      show.onclick = () => showModel(entry.glb).catch(fail);
      remove.className = 'delete';
      remove.textContent = 'Löschen';
      remove.onclick = async () => {
        if (!confirm('Dieses Modell endgültig löschen?')) return;
        await deleteModel(entry.id).catch(fail);
        listAll();
      };
      item.append(show, remove);
      return item;
    }),
  );
}
listAll();

$('open').onchange = async ({ target }) => {
  const [file] = target.files;
  target.value = '';
  if (!file) return;
  $('appHint').textContent = '';
  try {
    await showModel(new Uint8Array(await file.arrayBuffer()));
  } catch (error) {
    console.warn(error);
    $('appHint').textContent = 'Diese Datei lässt sich nicht öffnen. Es muss eine 3D-Datei mit der Endung .glb sein.';
    return;
  }
  await keep();
};

let ready = null; // the finished video

$('save').onclick = () => pass(new File([glb], '3d-modell.glb', { type: 'model/gltf-binary' }));

// Shares a file, or saves it where sharing is not possible.
async function pass(file) {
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
}

$('video-share').onclick = async () => {
  const button = $('video-share');
  const label = button.textContent;
  button.disabled = true;
  try {
    const clip = await viewer.record((f) => (button.textContent = `Video wird gedreht … ${Math.round(f * 100)} %`));
    const type = clip.type.split(';')[0];
    ready = new File([clip], `3d-modell.${type === 'video/mp4' ? 'mp4' : 'webm'}`, { type });
    // Phones only allow sharing right after a tap, and recording took a while.
    $('clip').src = URL.createObjectURL(ready);
    $('clipBox').showModal();
  } catch (error) {
    console.warn(error);
    $('report').textContent = 'Dieser Browser kann leider kein Video aufnehmen.';
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
};
$('clipSend').onclick = () => pass(ready);
$('clipClose').onclick = () => $('clipBox').close();
$('clipBox').onclose = () => URL.revokeObjectURL($('clip').src);
