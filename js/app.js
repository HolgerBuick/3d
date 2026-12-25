import { segment, outline, complete, besides, boundingBox } from './segment.js';
import { spreadHands } from './hands.js';
import { cutOut, develop, encode, load, redevelop, shrink } from './photos.js';
import { picturesOf, watchForPictures } from './frames.js';
import { createViewer } from './viewer.js';
import { demoPhotos } from './demo.js';
import { lookOf, toGlb, withLook } from './glb.js';
import { abandon, atOnce, lookAgain, onLoading, oneByOne, recognise, warmUp, releaseRecogniser } from './recognise.js';
import { watchForStillness, beep } from './capture.js';
import * as making from './making.js';
import { zip } from './zip.js';
import { overview } from './report.js';
import { watchLinks } from './live.js';
import { waysFor, steep } from './steps.js';
import { changeModel,
  saveModel, listModels, deleteModel, savePhoto, readPhoto, listPhotoIds, deletePhoto, saveWork, readWork, } from './store.js';

const $ = (id) => document.getElementById(id);

// Up to two rounds of photos. Each:
//   kind: 'free' (turned in the hand or walked around), 'plate' (one full turn on a
//     plate in front of the fixed phone) or 'files' (whatever the user had),
//   photos: [{ width, height, rgba, blob, url, focal }], background: photo or null,
//   tilt: degrees the camera looked down, or null if unknown,
//   point: where in the picture the object is, 0..1,
//   planned: number of photos wanted, when taken with the camera
let rounds = [];
let round = null; // the one being photographed or inspected
let selected = 0; // photo within `round`
let viewer = null;
let glb = null; // the model on display
let stream = null;
let tilt = null; // degrees the camera looks down, from the motion sensor
let watcher = null;
let wakeLock = null;
let replaced = null; // { rounds, zoom } that come back if the camera takes no photo

// ---------- Keeping the work safe ----------

const SETTINGS = ['sensitivity', 'hollow', 'deepen', 'flatTop', 'flatBottom', 'zoom', 'direction', 'resolution'];
let attempt = 0; // 0: not building; otherwise how often this build was started
let restored = false;
let saving = Promise.resolve();

// Stores photos and settings one after the other; only new photos cost time.
function save() {
  if (!restored) return saving;
  saving = saving.then(async () => {
    // While a new recording has no photo yet, the old ones must stay stored. Asked only
    // now: this may have waited in line since before the camera was opened.
    if (replaced && !round?.photos.length) return;
    const all = rounds.flatMap((r) => [...r.photos, r.background].filter(Boolean));
    const work = {
      attempt,
      method: $('method').value,
      settings: Object.fromEntries(SETTINGS.map((id) => [id, $(id).type === 'checkbox' ? $(id).checked : $(id).value])),
      rounds: rounds.map(({ photos, background, tilt, point, planned, example, kind }) => ({
        photos: photos.map((p) => (p.id ??= newId())), background: background && (background.id ??= newId()), tilt, point, planned, example, kind,
      })),
    };
    for (const photo of all) {
      const { id, sure = null, hand = null, focal = null, url, blob } = photo;
      if (photo.stored === sure) continue;
      await savePhoto({ id, sure, hand, focal, url, jpeg: await blob.arrayBuffer() });
      photo.stored = sure;
    }
    await saveWork(work);
    const used = new Set(work.rounds.flatMap((r) => [...r.photos, r.background]));
    for (const id of await listPhotoIds()) if (!used.has(id)) await deletePhoto(id);
  }).catch((error) => {
    console.warn(error);
    $('unsafe').hidden = false;
  });
  return saving;
}
const newId = () => `${Date.now()}-${Math.random()}`;

// null if there is none, or it cannot be read; short of memory, it may work at a second go.
async function readBack(id, again = true) {
  try {
    return await readStored(id);
  } catch (error) {
    console.warn(error);
    if (!again) return null;
    await new Promise((resume) => setTimeout(resume, 500));
    return readBack(id, false);
  }
}

async function readStored(id) {
  const entry = id && (await readPhoto(id));
  if (!entry) return null;
  const photo = await redevelop(new Blob([entry.jpeg], { type: 'image/jpeg' }));
  return { ...photo, id, url: entry.url, sure: entry.sure, hand: entry.hand ?? null, focal: entry.focal ?? undefined, stored: entry.sure };
}

// After the phone has thrown the app out of memory: carry on where it was.
async function restore() {
  let work = null;
  const found = [];
  let unreadable = 0;
  try {
    work = await readWork();
    if (work?.rounds.length) $('status').textContent = 'Deine Fotos werden wiederhergestellt …';
    for (const r of work?.rounds ?? []) {
      const photos = [];
      for (const id of r.photos) {
        const photo = await readBack(id);
        if (photo) photos.push(photo);
        else unreadable++;
      }
      if (photos.length || !found.length) found.push({ ...r, photos, background: await readBack(r.background) });
    }
  } catch (error) {
    console.warn(error); // private browsing, for example
  }
  restored = true;
  if (rounds.length) return save(); // something new was started meanwhile
  if (!found.some((r) => r.photos.length)) {
    $('status').textContent = '';
    return;
  }
  rounds = found;
  round = rounds.at(-1);
  for (const [id, value] of Object.entries(work.settings)) if ($(id)) $(id)[$(id).type === 'checkbox' ? 'checked' : 'value'] = value;
  $('method').value = work.method ?? 'smart';
  refresh();
  if (unreadable) $('status').textContent += ` ${unreadable === 1 ? 'Ein Foto ließ' : `${unreadable} Fotos ließen`} sich nicht mehr lesen.`;
  if (work.attempt && work.attempt < 3) {
    build(work.attempt + 1);
  } else if (work.attempt) {
    attempt = 0;
    save();
    const text = `Das Handy hat die App dreimal beim Rechnen geschlossen${making.interrupted() ? `, zuletzt beim Schritt „${making.interrupted()}“` : ''}. Meistens reicht dann der Speicher nicht. Deine Fotos sind noch da. Schließe andere Apps und Browser-Seiten, oder lösche einige Fotos, und versuche es noch einmal.`;
    making.begin(['find'], 1, '', () => {});
    outcome('none', 'Es ist kein Modell entstanden', text);
  } else {
    $('status').textContent += ' Sie sind noch vom letzten Mal da.';
  }
}

// Keeps the screen on; the phone cancels this whenever the app is left.
async function stayAwake() {
  if (wakeLock && !wakeLock.released) return;
  const lock = (await navigator.wakeLock?.request('screen').catch(() => null)) ?? null;
  if (attempt || $('capture').open) wakeLock = lock;
  else lock?.release();
}

function maySleep() {
  if (attempt || $('capture').open) return;
  wakeLock?.release();
  wakeLock = null;
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (attempt || $('capture').open) stayAwake();
  // Some phones switch the camera off meanwhile.
  if ($('capture').open && stream?.getVideoTracks()[0].readyState === 'ended') $('capture').close();
  else if ($('capture').open) $('video').play().catch(() => {});
});

const sameSize = (a, b) => a.width === b.width && a.height === b.height;

const smart = (r = round) => $('method').value === 'smart' && !r?.example;

// Finds the object in a photo; the result is kept with the photo.
function study(photo, r) {
  if (!smart(r) || photo.sure) return null;
  const { point } = r;
  // On a plate the hand is gone when the photo is taken.
  if (photo.study?.point !== point) photo.study = { point, done: find(photo, point, r.kind !== 'plate') };
  return photo.study.done;
}

onLoading((now, all) => {
  if (attempt) making.hint(all ? `Erkennung wird geladen, ${now.toFixed(0)} von ${all.toFixed(0)} MB` : '');
});

let failures = 0; // in a row; most often memory was short for a moment, or the connection
async function find(photo, point, hands) {
  try {
    const { sure, hand } = await recognise(photo, point, hands);
    if (photo.study?.point === point) Object.assign(photo, { sure, hand }); // else asked again meanwhile
    failures = 0;
  } catch (error) {
    if (error.abandoned) {
      if (photo.study?.point === point) photo.study = null;
      return;
    }
    console.warn(error);
    if (++failures < 3) {
      await releaseRecogniser();
      await new Promise((resume) => setTimeout(resume, 1000));
      return find(photo, point, hands);
    }
    if (photo.study?.point === point) photo.study = null; // the next one to ask tries again
    $('status').textContent = 'Die Objekterkennung ließ sich gerade nicht laden (Internet?). Die App versucht es später noch einmal.';
  }
}

// Looks at all photos in the background, so that building has less left to do.
let preparing = false;
async function prepare() {
  if (preparing) return;
  preparing = true;
  try {
    for (;;) {
      const r = rounds.find((q) => smart(q) && q.photos.some((p) => !p.sure));
      if (!r || attempt) break;
      const [photo, next] = r.photos.filter((p) => !p.sure);
      const { point } = r;
      const own = study(photo, r);
      if (next && atOnce() > 1) study(next, r);
      await own;
      if (!photo.sure && !photo.study && r.point === point) break; // did not work
      save();
    }
  } finally {
    preparing = false;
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
    const { hand } = photo;
    const image = new ImageData(new Uint8ClampedArray(photo.rgba), photo.width, photo.height);
    if (m) {
      for (let p = 0; p < m.length; p++) if (!m[p] || hand?.[p]) for (let k = 0; k < 3; k++) image.data[p * 4 + k] = image.data[p * 4 + k] * 0.15 + [10, 20, 60][k];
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
  for (const photo of round.photos) photo.sure = photo.study = null;
  save();
  drawPreview();
  prepare();
};

// All outlines of a round. A photo whose object is suddenly far larger or smaller
// than in the photos next to it was misread: look again at the usual place.
async function outlines(r, tell) {
  const n = r.photos.length;
  const masks = [];
  let blind = false;
  for (const [i, photo] of r.photos.entries()) {
    tell(i);
    await new Promise((resume) => setTimeout(resume));
    if (smart(r) && !photo.sure && !blind) {
      const next = atOnce() > 1 && r.photos.slice(i + 1).find((p) => !p.sure);
      const own = study(photo, r);
      if (next) study(next, r); // already on its way when it is its turn
      await own;
      save();
      blind = !photo.sure; // no use in waiting for that again with every photo
      // Guessing the outlines from the background works on a plate, but hardly elsewhere:
      // that would only end in a useless model after a long wait.
      if (blind && r.kind !== 'plate' && !r.background) throw new Error('Die Objekterkennung ließ sich nicht laden oder ist stecken geblieben. Deine Fotos sind noch da. Prüfe die Internetverbindung, schließe andere Apps und tippe dann noch einmal auf „3D-Modell erstellen“.');
    }
    masks.push(mask(photo, r));
  }
  if (r.kind !== 'plate') spreadHands(r.photos, masks);
  if (!smart(r) || !standing(r, masks)) return masks;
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
    tell(n - 1); // or it was stopped
    const before = photo.sure;
    photo.sure = photo.study = null;
    await study(photo, { ...r, point });
    const again = mask(photo, r);
    const area = again.reduce((a, b) => a + b, 0);
    if (photo.sure && Math.abs(Math.log((area + 1) / usual)) < Math.abs(Math.log((areas[i] + 1) / usual))) masks[i] = again;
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

// Whether phone and surroundings stayed where they were, so that one photo can be
// judged by its neighbours.
function standing({ kind, photos }, masks) {
  if (kind === 'plate') return true;
  if (kind === 'free' || photos.some((p) => !sameSize(p, photos[0]))) return false;
  let same = 0;
  for (let k = 1; k < photos.length; k++) {
    const [a, b] = [photos[k - 1], photos[k]];
    // Small patches, not pixels: they do not change by noise alone.
    const pairs = [];
    for (let y = 2; y < a.height - 2; y += 7) {
      for (let x = 2; x < a.width - 2; x += 7) {
        const patch = [0, 0, 0, 0];
        let free = true;
        for (let dy = -2; dy <= 2 && free; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const i = (y + dy) * a.width + x + dx;
            if (masks[k][i] || masks[k - 1][i]) {
              free = false;
              break;
            }
            for (let c = 0; c < 2; c++) {
              patch[c] += a.rgba[i * 4 + c] / 25;
              patch[c + 2] += b.rgba[i * 4 + c] / 25;
            }
          }
        }
        if (free) pairs.push(patch);
      }
    }
    // The camera may have changed the exposure in between.
    const gains = pairs.map(([r, g, R, G]) => (r + g + 1) / (R + G + 1)).sort((p, q) => p - q);
    const gain = gains[gains.length >> 1] ?? 1;
    const all = pairs.length;
    const calm = pairs.filter(([r, g, R, G]) => Math.abs(r - gain * R) + Math.abs(g - gain * G) < 24).length;
    if (calm > all * 0.7) same++;
  }
  return same >= (photos.length - 1) * 0.8;
}

const usable = ({ photos }) => photos.length >= 8;

function refresh() {
  rounds = rounds.filter((r) => r.photos.length || r === round);
  if (!round || !rounds.includes(round)) round = rounds[0] ?? null;
  selected = Math.max(0, Math.min(selected, (round?.photos.length ?? 0) - 1));
  const notes = [];
  for (const [r, { photos, background }] of rounds.entries()) {
    if (!photos.length) continue;
    const say = [`${photos.length} Fotos.`];
    if (photos.length < 8) say.push('Bitte mindestens 8 Fotos rundherum, besser 30.');
    if (background && !sameSize(background, photos[0])) say.push('Das Foto ohne Gegenstand hat eine andere Größe und wird nicht benutzt.');
    notes.push((r ? 'Zweite Runde: ' : '') + say.join(' '));
  }
  $('status').textContent = notes.join(' ');
  $('thumbs').replaceChildren(
    ...rounds.flatMap((r) =>
      r.photos.map((photo, i) => {
        const button = document.createElement('button');
        const img = new Image();
        img.src = photo.url;
        img.alt = `Foto ${i + 1}${r === rounds[0] ? '' : ' der zweiten Runde'}`;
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
  const plate = rounds[0]?.kind === 'plate';
  $('secondNote').textContent = plate
    ? 'Tipp: Eine zweite Runde schräg von oben zeigt auch die Oberseite und macht die Form genauer.'
    : 'Tipp: Fehlt eine Seite? Nimm weitere Fotos auf. Der Gegenstand darf dafür anders liegen, zum Beispiel auf dem Kopf.';
  $('second2').textContent = plate ? 'Runde von oben aufnehmen' : 'Weitere Fotos aufnehmen';
  const last = rounds.at(-1);
  $('resume').hidden = !last?.photos.length || !(last.planned > last.photos.length);
  $('resumeNote').textContent = last?.kind === 'free' ? 'Du kannst noch Fotos hinzufügen.' : 'Die Aufnahme ist noch nicht ganz herum. Steht das Handy noch genau gleich?';
  save();
  if (!$('settings').hidden) drawPreview();
  prepare();
}

// Puts a new, empty round in place (0: from scratch, 1: the second one).
function begin(index, kind) {
  round = { kind, photos: [], background: null, tilt: null, point: [0.5, 0.5] };
  rounds = index ? [rounds[0], round] : [round];
  selected = 0;
  return round;
}

function fail(error) {
  console.error(error);
  $('status').textContent = `Das hat nicht geklappt: ${error.message}`;
  $('status').scrollIntoView({ block: 'center' });
}

for (const [id, index] of [['files', 0], ['files2', 1]]) {
  $(id).onchange = async ({ target }) => {
    // Phones name photos in the order they were taken.
    const files = [...target.files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) || a.lastModified - b.lastModified);
    target.value = '';
    if (!files.length) return;
    const loaded = [];
    let film = false;
    let unreadable = 0;
    let why = null;
    for (const [k, file] of files.entries()) {
      try {
        if (file.type.startsWith('video/')) {
          film = true;
          for await (const picture of picturesOf(file, (f) => ($('status').textContent = `Gute Bilder werden aus dem Video gesucht … ${Math.round(f * 100)} %`))) {
            loaded.push(await develop(picture));
          }
        } else {
          $('status').textContent = `Foto ${k + 1} von ${files.length} wird geladen …`;
          loaded.push(await load(file));
        }
      } catch (error) {
        console.warn(error);
        unreadable++;
        why = error;
      }
    }
    if (!loaded.length) {
      // Our own messages are meant for people, the browser's are not.
      fail(why?.constructor === Error ? why : new Error(why ? 'Die Datei lässt sich nicht lesen. Ist es ein Foto oder ein Video?' : 'Im Video bewegt sich nichts.'));
      return;
    }
    begin(index, film ? 'free' : 'files').photos = loaded;
    refresh();
    if (unreadable) $('status').textContent += ` ${unreadable === 1 ? '1 Datei ließ' : `${unreadable} Dateien ließen`} sich nicht lesen.`;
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
  if (rounds.some((r) => r.photos.length && !r.example) && !confirm('Das Beispiel ersetzt deine Fotos. Fortfahren?')) return;
  $('demo').disabled = true;
  try {
    $('status').textContent = 'Beispielfotos werden gezeichnet …';
    await new Promise((r) => setTimeout(r, 30));
    const demo = demoPhotos();
    for (const [r, { photos, background }] of demo.entries()) {
      const target = begin(r, 'plate');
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
    $('demo').disabled = attempt > 0;
  }
};

$('clear').onclick = () => {
  if (rounds.some((r) => r.photos.length && !r.example) && !confirm('Alle Fotos verwerfen? Das lässt sich nicht rückgängig machen.')) return;
  rounds = [];
  round = null;
  $('method').value = 'smart'; // the photo of the empty place is gone, too
  refresh();
};
$('sensitivity').oninput = $('method').onchange = drawPreview;
for (const id of [...SETTINGS, 'method']) $(id).addEventListener('change', save);

// ---------- Camera ----------

function onTilt({ beta, gamma }) {
  if (beta === null || gamma === null) return;
  const rad = Math.PI / 180;
  tilt = Math.asin(Math.cos(beta * rad) * Math.cos(gamma * rad)) / rad;
}

// Without the recogniser the app compares with a photo of the empty scene.
const needsEmpty = () => !smart() && !round.background && !round.photos.length;

function hint(problem) {
  const { photos } = round;
  const free = round.kind === 'free';
  const wanted = Number($('count').value);
  const taken = photos.length + undeveloped;
  const full = taken >= wanted;
  const auto = $('auto').checked;
  let text;
  if (needsEmpty()) text = 'Zuerst der leere Teller, ohne Gegenstand. Tippe auf „Foto machen“.';
  else if (full) text = free ? 'Genug Fotos. Tippe auf „Fertig“.' : 'Einmal ganz herum. Tippe auf „Fertig“.';
  else if (free && !running && auto) {
    text = taken
      ? 'Pause. Du kannst jetzt umgreifen. Dann „Weiter“.'
      : 'Gegenstand groß in den Kreis halten und auf „Start“ tippen. Dann langsam drehen oder langsam darum herumgehen.';
  } else if (free) text = 'Langsam weiterdrehen und alle Seiten zeigen. Finger möglichst nur am Rand.';
  else if (!taken) {
    text = round === rounds[0]
      ? 'Handy anlehnen, Gegenstand in den Kreis stellen. Dann „Foto machen“.'
      : 'Handy höher stellen, sodass es schräg nach unten schaut. Gegenstand in den Kreis. Dann „Foto machen“.';
  } else text = `Gegenstand etwa ${Math.round(360 / wanted)}° weiterdrehen${auto ? ' und Hand wegnehmen.' : '.'} Handy nicht bewegen.`;
  // Said for as long as it is so: after a long calculation it would be too late.
  const seen = photos.filter((p) => p.cut !== undefined);
  if (free && seen.length >= 5 && seen.filter((p) => p.cut).length > seen.length / 2) {
    text = 'Achtung: Meist ist der Gegenstand angeschnitten, oder die Unterlage zählt mit. Geh etwas weiter weg.';
  }
  $('hint').textContent = problem ?? text;
  $('ringText').textContent = `${taken}/${wanted}`;
  $('ring').style.setProperty('--part', Math.min(1, taken / wanted));
  $('shoot').textContent = !free || !auto ? 'Foto machen' : running ? 'Pause' : taken ? 'Weiter' : 'Start';
  $('shoot').disabled = full;
  $('undo').disabled = !taken && !round.background;
}

// The picture is taken at once; everything slow happens afterwards, while the
// object is already being turned on.
let developing = Promise.resolve();
let undeveloped = 0;
let running = false; // free: pictures are being taken by themselves

// picture: from shrink(), or whatever the camera shows now
function shoot(automatic, picture) {
  const r = round;
  const wanted = Number($('count').value);
  const taken = r.photos.length + undeveloped;
  if (taken >= wanted || !$('video').videoWidth) return;
  const free = r.kind === 'free';
  if (automatic && (free ? !running : needsEmpty() || (smart() && !taken) || !$('auto').checked)) return;
  const empty = needsEmpty();
  if (empty && undeveloped) return;
  const large = picture ?? shrink($('video'), $('video').videoWidth, $('video').videoHeight);
  undeveloped++;
  r.tilt ??= tilt;
  $('flash').classList.remove('on');
  void $('flash').offsetWidth; // restart the animation
  $('flash').classList.add('on');
  const last = !empty && taken + 1 >= wanted;
  if (last) running = false;
  beep(last ? 1320 : 880);
  if (!empty) hint();
  developing = developing.then(async () => {
    try {
      const photo = await develop(large);
      if (empty) r.background = photo;
      else {
        r.photos.push(photo);
        if (r.photos.length === 1) navigator.storage?.persist?.();
        check(photo, r, automatic).catch(console.warn);
      }
      undeveloped--;
      save();
      if (empty) hint();
    } catch (error) {
      undeveloped--;
      hint(`Das hat nicht geklappt: ${error.message}`);
    }
  });
}

// Takes a photo back that shows no object, or a hand reaching into the picture.
async function check(photo, r, automatic) {
  await study(photo, r);
  const m = mask(photo, r);
  const box = boundingBox(m, photo.width, photo.height);
  const missing = !box || box.area < photo.width * photo.height * 0.002;
  // At two edges or more: cut off, or what it lies on was taken for a part of it.
  photo.cut = !missing && [box.x0 < 2, box.y0 < 2, box.x1 > photo.width - 3, box.y1 > photo.height - 3].filter(Boolean).length > 1;
  const at = r.photos.indexOf(photo);
  // Once the object has been turned on, a gap would be worse than a poor photo.
  const latest = at === r.photos.length - 1 && !undeveloped && !watcher?.moving();
  if (r.kind === 'free') {
    // One picture more or less does not matter here.
    if (at >= 0 && missing) r.photos.splice(at, 1);
    if (missing && $('capture').open) hint('Der Gegenstand ist nicht zu sehen. Halte ihn in den Kreis.');
    if (!missing) links?.add({ width: photo.width, height: photo.height, mask: m, hand: photo.hand, rgba: photo.rgba, fov: Number($('zoom').value) });
    if (!missing && $('capture').open) hint();
  } else if (at >= 0 && $('capture').open && (missing || (automatic && box.clipped && latest))) {
    r.photos.splice(at, 1);
    beep(300);
    if (!missing) hint('Hand oder Gegenstand ragt aus dem Bild. Bitte noch einmal bewegen.');
    else if (latest) hint('Kein Gegenstand zu sehen. Bitte noch einmal.');
    else hint(`Auf Foto ${at + 1} war kein Gegenstand, es wurde entfernt. Drehe ein kleines Stück zurück.`);
  }
  save();
}

// again: add to the photos of the last round instead of starting a new one
async function photograph(index, kind, again = false) {
  const free = kind === 'free';
  const zoom = $('zoom').value;
  for (const id of STARTERS) $(id).disabled = true;
  if (smart({})) warmUp();
  try {
    // iPhones ask for permission, which must happen directly after the tap.
    await window.DeviceOrientationEvent?.requestPermission?.().catch(() => {});
    tilt = null;
    window.addEventListener('deviceorientation', onTilt);
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1440 } },
    });
    // On the plate, apply 2× zoom where the browser allows it; else note that we have 1×.
    const [track] = stream.getVideoTracks();
    try {
      if (free || !(track.getCapabilities?.().zoom?.max >= 2)) throw new Error('no zoom');
      await track.applyConstraints({ advanced: [{ zoom: 2 }] });
      $('zoom').value = '37';
    } catch {
      $('zoom').value = '67';
    }
    // Only now drop the old photos: opening the camera can fail.
    const kept = [...rounds];
    if (again) {
      round = rounds.at(-1);
      $('count').value = String(round.planned);
    } else {
      begin(index, kind);
      $('count').value = free ? '36' : index ? '16' : '24';
    }
    $('video').srcObject = stream;
    try {
      await $('video').play();
    } catch (error) {
      rounds = kept;
      throw error;
    }
    replaced = again ? null : { rounds: kept, zoom };
    running = false;
    hint();
    $('links').hidden = true;
    if (free) links = watchLinks(showLinks);
    $('capture').showModal();
    watcher = free
      ? watchForPictures($('video'), (picture) => shoot(true, picture), () => running && hint('Zu schnell, die Bilder verwischen. Bitte langsamer.'))
      : watchForStillness($('video'), () => shoot(true));
    round.planned = Number($('count').value);
    stayAwake();
  } catch (error) {
    stopCamera();
    fail(new Error(`Die Kamera ließ sich nicht öffnen (${error.message}). Nutze stattdessen „Fotos wählen“.`));
  } finally {
    for (const id of STARTERS) $(id).disabled = false;
  }
}
const STARTERS = ['cameraFree', 'camera', 'second2', 'resume2'];
$('cameraFree').onclick = () => photograph(0, 'free');
$('camera').onclick = () => photograph(0, 'plate');
$('second2').onclick = () => photograph(1, rounds[0].kind === 'plate' ? 'plate' : 'free');
$('resume2').onclick = () => photograph(0, rounds.at(-1).kind, true);

let links = null; // checks whether the pictures fit together

function showLinks({ text, state, alarm }) {
  $('links').hidden = false;
  $('links').textContent = text;
  $('links').dataset.state = state;
  if (alarm) beep(300);
}

function stopCamera() {
  window.removeEventListener('deviceorientation', onTilt);
  watcher?.stop();
  watcher = null;
  links?.stop();
  links = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  maySleep();
}

$('shoot').onclick = () => {
  if (round.kind === 'free' && $('auto').checked) {
    beep(660); // the tap also switches the sound on
    running = !running;
    hint();
  } else shoot(false);
};
$('undo').onclick = async () => {
  await developing;
  if (round.photos.length) round.photos.pop();
  else round.background = null;
  save();
  hint();
};
$('auto').onchange = () => {
  running = false;
  hint();
};
$('count').onchange = () => {
  round.planned = Number($('count').value);
  save();
  hint();
};
$('done').onclick = () => $('capture').close();
$('capture').onclose = async () => {
  running = false;
  stopCamera();
  await developing;
  const wanted = Number($('count').value);
  const { photos } = round;
  if (!photos.length && replaced?.rounds.length) {
    rounds = replaced.rounds;
    round = rounds.at(-1);
    $('zoom').value = replaced.zoom;
    selected = 0;
  } else if (!photos.length) rounds = rounds.filter((r) => r !== round);
  replaced = null;
  refresh();
  if (round?.kind === 'plate' && photos.length >= 8 && photos.length < wanted) {
    $('status').textContent += ` Geplant waren ${wanted}: Ist der Teller nicht ganz herum, wird die Form falsch.`;
  }
};

// ---------- Building ----------

let halt = null; // stops the calculation

class Stopped extends Error {}

function compute(input, options, answer) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    const finish = (action, value) => {
      worker.terminate();
      action(value);
    };
    halt = () => finish(reject, new Stopped());
    worker.onerror = (event) => finish(reject, new Error(broken(event.message)));
    worker.onmessage = ({ data }) => {
      if (data.question) answer(data.question).then((found) => worker.postMessage({ answer: found }), (error) => worker.postMessage({ failed: error.message }));
      else if (data.step) making.tell(data.step, data.part);
      else if (data.model) finish(resolve, data.model);
      else finish(reject, Object.assign(new Error(data.own ? data.error : broken(data.error)), { clues: data.clues }));
    };
    worker.postMessage({ rounds: input, options }, input.flatMap((r) => r.photos.flatMap((v) => [v.mask.buffer, v.tex.rgba.buffer, v.rgba.buffer])));
  });
}

const broken = (message = '') => /alloc|memory|array length/i.test(message)
  ? 'Der Speicher des Handys hat nicht gereicht. Schließe andere Apps, oder wähle unter „Mehr Einstellungen“ den Detailgrad „Schnell“.'
  : `In der App ist ein Fehler passiert${message ? ` (${message})` : ''}. Das liegt nicht an dir. Mit dem Prüfbild lässt er sich finden.`;

let last = null; // how the latest attempt ended, for the report

function outcome(state, title, text, details = {}) {
  making.end(state, title, text);
  last = { title, text, ...details };
  beep(state === 'none' ? 330 : 880);
}

function describe(report, clipped) {
  return report.way === 'free' ? describeFree(report) : describePlate(report, clipped);
}

// How well form and outlines must agree. Where the form was found from outlines and
// colours alone, photos placed wrongly can support each other: more is asked for there.
const enough = ({ looks }) => (looks ? 0.92 : 0.85);
// Every photo of a cup that shows the handle stands for itself; a dozen will do.
const sufficient = ({ placed, total, cup }) => placed >= (cup ? Math.min(12, total * 0.8) : total * 0.8);
// Where many outlines had to be left out, camera positions are likely wrong, however well
// the rest agrees: in real videos that was so with four outlines out of ten, never with
// one out of ten.
const contradictory = ({ outlines, placed }) => outlines.length > 0.2 * placed;
const convincing = (report) => (report.way === 'free' ? sufficient(report) && !contradictory(report) && !steep(report) && report.fit > enough(report) && report.unseen < 0.5 : report.error < 2.2);

function describeFree(report) {
  const { fit, placed, total, dropped, outlines: poor, unseen, round, glass, cup } = report;
  const help = report.looks || contradictory(report) ? 'Lege eine bunte Zeitung darunter, lass alles liegen und gehe mit dem Handy langsam darum herum.' : 'Mehr Fotos in kleineren Schritten helfen.';
  const why = contradictory(report)
    ? `Bei ${poor.length} von ${placed} Fotos passt der Umriss nicht zur Form. Entweder ist der Gegenstand dort falsch ausgeschnitten, oder der Aufnahmeort stimmt nicht. ${report.looks ? 'Einfarbige Dinge ohne Muster sind schwer. ' : 'Glänzende und einfarbige Dinge sind schwer, ebenso ein unruhiger Hintergrund. '}${help}`
    : steep(report)
    ? 'Alle Fotos sind steil von oben aufgenommen. Wie hoch die Teile sind, ist deshalb teilweise geraten. Geh noch einmal herum und halte das Handy tiefer, sodass du schräg von der Seite auf den Gegenstand schaust.'
    : `${placed} von ${total} Fotos ließen sich zuordnen. ${report.looks ? `Einfarbige Dinge ohne Muster sind schwer: ${help}` : help}`;
  const notes = [convincing(report) ? `✓ ${placed} von ${total} Fotos passen zusammen.` : why];
  if (round) notes.push(glass ? 'Durchsichtiges Glas erkannt. Unten kannst du die Oberfläche ändern.' : 'Runde Form erkannt. Glänzt es oder ist es aus Glas? Dann stelle das unten ein.');
  if (fit <= enough(report)) notes.push('Form und Fotos passen nur ungefähr zusammen.');
  if (cup) notes.push('Tasse mit Henkel erkannt.');
  if (dropped.length) notes.push(`Nicht benutzt: Foto ${dropped.join(', ')}.${cup ? ' Dort ist der Henkel verdeckt oder der Umriss ungenau.' : ''}`);
  if (poor.length) notes.push(`Umriss nicht benutzt, weil unpassend: Foto ${poor.join(', ')}.`);
  if (unseen > 0.3) notes.push('Von manchen Seiten gibt es keine Fotos, dort ist die Form geraten. Du kannst unten weitere Fotos aufnehmen.');
  return notes.join(' ');
}

function describePlate({ error, dropped, second, rounds: found }, clipped) {
  const notes = [];
  if (error < 1) notes.push('✓ Die Fotos passen sehr gut zusammen.');
  else if (error < 2.2) notes.push('Die Fotos passen einigermaßen zusammen.');
  else notes.push('Die Fotos passen schlecht zusammen. Wahrscheinlich hat sich das Handy bewegt. Es muss fest stehen, nur der Gegenstand wird gedreht. Prüfe auch die Umrisse.');
  if (error < 2.2 && found.some(({ slips = [] }) => slips.filter(([x, z]) => Math.hypot(x, z) > 0.008).length > slips.length / 3)) notes.push('Der Gegenstand ist beim Drehen etwas verrutscht. Das wurde ausgeglichen.');
  if (second && !second.used) notes.push('Die Runde von oben ließ sich nicht einpassen und wurde weggelassen.');
  if (dropped.length) notes.push(`Nicht benutzt, weil unpassend: Foto ${dropped.join(', ')}.`);
  if (clipped) notes.push(`Auf ${clipped} Fotos berührt der Umriss den Bildrand; dort kann etwas fehlen.`);
  return notes.join(' ');
}

$('build').onclick = () => build(1);

async function build(count) {
  if (attempt) return;
  attempt = count;
  if (count > 1) oneByOne();
  const locked = ['build', 'clear', 'cameraFree', 'camera', 'files', 'second2', 'files2', 'resume2', 'demo'];
  for (const id of locked) $(id).disabled = true;
  const chosen = rounds.filter(usable);
  const ending = ['shape', ...($('deepen').checked ? ['depth'] : []), 'surface', 'save'];
  const before = count > 1 && making.interrupted();
  let stopped = false;
  halt = null;
  // Whatever is being waited for: giving up counts at once.
  let giveUp;
  const given = new Promise((_, reject) => (giveUp = reject));
  given.catch(() => {});
  const unless = (work) => Promise.race([work, given]);
  making.begin(
    ['find', ...waysFor(chosen.map((r) => ({ photos: r.photos, free: r.kind === 'free' }))), ...ending],
    chosen.reduce((sum, r) => sum + r.photos.length, 0),
    count > 1
      ? `Das Handy hatte die App geschlossen${before ? `, beim Schritt „${before}“` : ''}. Deine Fotos sind noch da. Das ist Versuch ${count} von 3, er braucht weniger Speicher. Bitte lass die App offen.`
      : 'Bitte lass die App offen, sonst rechnet das Handy nicht weiter. Deine Fotos sind gespeichert.',
    () => {
      stopped = true;
      giveUp(new Stopped());
      halt?.();
      abandon();
    },
  );
  stayAwake();
  try {
    await unless(save());
    failures = 0;
    const input = [];
    let clipped = 0;
    let number = 0;
    const photoOf = new Map();
    const total = chosen.reduce((sum, r) => sum + r.photos.length, 0);
    // Every new attempt gets by with less memory.
    const sharpness = [1, 0.5, 0.3][count - 1];
    for (const r of chosen) {
      const views = [];
      const first = number + 1;
      const masks = await unless(outlines(r, (i) => {
        if (stopped) throw new Stopped();
        making.tell('find', (0.9 * (first + i - 1)) / total, `Foto ${first + i} von ${total}`);
      }));
      for (const [i, photo] of r.photos.entries()) {
        number++;
        photoOf.set(number, photo);
        const m = masks[i];
        const box = boundingBox(m, photo.width, photo.height);
        if (!box && r.kind !== 'plate') continue; // probably a photo of something else
        if (!box) throw new Error(`Auf Foto ${number} wurde kein Gegenstand gefunden.`);
        if (box.clipped) clipped++;
        const { width, height, hand, focal } = photo;
        const plain = r.kind === 'plate';
        const maybe = plain || !smart(r) ? null : besides(photo.rgba, m, hand, width, height);
        // Leave room for parts that turn out later to belong to the object.
        const margin = plain ? 4 : Math.round(0.25 * Math.max(box.x1 - box.x0, box.y1 - box.y0));
        const most = plain && count === 1 ? Infinity : sharpness * Math.min(1.6e6, 5e7 / r.photos.length);
        views.push({ number, width, height, mask: m, hand, maybe, focal, rgba: photo.rgba.slice(), tex: await unless(cutOut(photo, box, margin, most)) });
      }
      input.push({
        photos: views,
        first,
        fixed: r.kind === 'plate',
        free: r.kind === 'free' || views.length < r.photos.length || !standing(r, masks),
        elevation: r.tilt ?? (input.length ? 45 : 15),
        elevationSure: r.tilt !== null,
        fovLong: Number($('zoom').value),
      });
    }
    await unless(saving);
    await unless(releaseRecogniser());
    if (stopped) throw new Stopped();
    making.expect([...waysFor(input), ...ending]);
    const model = await compute(input, {
      again: chosen.every((r) => smart(r) && r.kind !== 'plate'),
      helpers: [4, 2, 1][count - 1],
      direction: Number($('direction').value),
      flatBottom: $('flatBottom').checked,
      flatTop: $('flatTop').checked,
      hollow: Number($('hollow').value),
      deepen: $('deepen').checked,
      resolution: Math.min(Number($('resolution').value), [Infinity, 120, 100][count - 1]),
    }, async ({ number: n, points, box }) => {
      // The cameras are known by now, and with them where the object is.
      const photo = photoOf.get(n);
      if (box) return cutOut(photo, box, Math.round(0.25 * Math.max(box.x1 - box.x0, box.y1 - box.y0)), sharpness * Math.min(1.6e6, 5e7 / total));
      const looks = await lookAgain(photo, points);
      return looks.map((sure) => outline(sure, photo.rgba, photo.width, photo.height, Number($('sensitivity').value)));
    });
    await releaseRecogniser();
    making.tell('save', 0);
    const { atlas, report } = model;
    const canvas = document.createElement('canvas');
    canvas.width = atlas.width;
    canvas.height = atlas.height;
    canvas.getContext('2d').putImageData(new ImageData(atlas.rgba, atlas.width, atlas.height), 0, 0);
    const picture = new Uint8Array(await (await encode(canvas, 0.9)).arrayBuffer());
    await showModel(toGlb(model, picture, report.glass ? 'glass' : 'photo'));
    const text = describe(report, clipped);
    $('report').textContent = text;
    $('report').dataset.report = JSON.stringify(report);
    $('status').textContent = 'Fertig.';
    await keep();
    const good = convincing(report);
    outcome(good ? 'good' : 'poor', good ? 'Dein 3D-Modell ist fertig' : 'Das Modell ist fertig, aber ungenau', $('report').textContent.replace('✓ ', ''), { report });
  } catch (error) {
    if (error instanceof Stopped) {
      outcome('none', 'Abgebrochen', 'Deine Fotos sind noch da. Du kannst die Berechnung jederzeit neu starten.');
      $('status').textContent = 'Die Berechnung wurde abgebrochen.';
    } else {
      console.error(error);
      const text = error.constructor === Error ? error.message : broken(error.message);
      $('status').textContent = `Das hat nicht geklappt: ${text}`;
      outcome('none', 'Es ist kein Modell entstanden', text, { clues: error.clues });
    }
  } finally {
    attempt = 0;
    halt = null;
    save();
    maySleep();
    for (const id of locked) $(id).disabled = false;
  }
}

// ---------- When something goes wrong ----------

// All photos with what was recognised, and how far the calculation got, as one picture.
async function shareOverview(button) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Prüfbild wird gemacht …';
  try {
    const photos = [];
    for (const r of rounds) {
      // Where recognition fails, the picture is needed most: show what there is.
      const masks = await outlines(r, () => {}).catch((error) => (console.warn(error), r.photos.map((p) => mask(p, r))));
      for (const [i, { width, height, rgba, hand }] of r.photos.entries()) photos.push({ width, height, rgba, hand, mask: masks[i], number: photos.length + 1 });
    }
    if (!photos.length) throw new Error('Es sind keine Fotos da.');
    const { cameras, focal, ...report } = last?.report ?? {};
    const canvas = overview(photos, report.dropped ?? [], [
      last ? `${last.title}. ${last.text}` : 'Noch nicht berechnet.',
      `Aufnahme: ${rounds.map((r) => `${r.kind} ${r.photos.length} × ${r.photos[0]?.width}×${r.photos[0]?.height}, Umrisse ${r.photos.filter((p) => smart(r) && p.sure).length} mit KI`).join(', ')}`,
      JSON.stringify(last?.report ? report : last?.clues ?? {}, (_, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v)),
      ...(last ? [making.times().join(', ')] : []),
      `${navigator.userAgent}, Kerne ${navigator.hardwareConcurrency}, Speicher ${navigator.deviceMemory ?? '?'} GB, ${(await globalThis.caches?.keys())?.join(' ') ?? ''}`,
    ]);
    await pass(new File([await encode(canvas, 0.85)], 'pruefbild.jpg', { type: 'image/jpeg' }));
  } catch (error) {
    fail(error);
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}
$('tellus').onclick = () => shareOverview($('tellus'));
$('check').onclick = () => shareOverview($('check'));
// The photos themselves, to try out what went wrong with exactly these.
$('export').onclick = () => {
  const photos = rounds.flatMap((r, k) => r.photos.map((p, i) => ({ name: `runde${k + 1}-foto${String(i + 1).padStart(2, '0')}.jpg`, blob: p.blob })));
  zip(photos).then((file) => pass(new File([file], 'fotos.zip', { type: 'application/zip' }))).catch(fail);
};

// ---------- Models ----------

let shown = null; // the entry of the shown model among the saved ones

async function showModel(bytes, entry = null) {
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
  shown = entry;
  showLook();
  $('report').textContent = '';
  $('result').scrollIntoView({ behavior: 'smooth' });
}

// Glass and metal are more than a photo can show: let people choose.
function showLook() {
  const look = lookOf(glb);
  $('look').hidden = !look;
  for (const b of $('look').children) b.setAttribute('aria-pressed', b.dataset.look === look);
}

$('look').onclick = async ({ target }) => {
  const { look } = target.dataset;
  if (!look || look === lookOf(glb)) return;
  try {
    const bytes = withLook(glb, look);
    await viewer.show(bytes, true);
    glb = bytes;
    showLook();
    if (!shown) return;
    Object.assign(shown, { glb, thumb: viewer.snapshot() });
    await changeModel(shown);
    await listAll();
  } catch (error) {
    fail(error);
  }
};

async function keep() {
  try {
    const entry = { date: Date.now(), thumb: viewer.snapshot(), glb };
    shown = { ...entry, id: await saveModel(entry) };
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
      show.onclick = () => showModel(entry.glb, entry).catch(fail);
      remove.className = 'delete';
      remove.textContent = 'Löschen';
      remove.onclick = async () => {
        if (!confirm('Dieses Modell endgültig löschen?')) return;
        await deleteModel(entry.id).catch(fail);
        // Or changing its look would store it again.
        if (shown?.id === entry.id) shown = null;
        listAll();
      };
      item.append(show, remove);
      return item;
    }),
  );
}
listAll().then(restore);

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
