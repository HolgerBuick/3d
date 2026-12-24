// The window that shows what is happening while a model is made, and how it ended.
// It never closes by itself without having said so.
import { duration, plan } from './steps.js';

const $ = (id) => document.getElementById(id);
const STEP = 'step'; // what was going on, in case the phone closes the app

let steps = null;
let timer = 0;
let stop = null;
let usual = '';

// names, photos: see plan(); note: something to know in advance; stopped: called
// when the user gives up.
export function begin(names, photos, note, stopped) {
  steps = plan(names, photos);
  steps.tell(names[0], 0);
  localStorage.setItem(STEP, steps.title(steps.current));
  stop = stopped;
  $('makingTitle').textContent = 'Dein 3D-Modell wird erstellt';
  $('making').dataset.state = 'busy';
  $('staying').textContent = note;
  $('outcome').textContent = '';
  $('progress').value = 0;
  if (!$('making').open) $('making').showModal();
  clearInterval(timer);
  timer = setInterval(show, 500);
  show();
}

// Step `name` is done to `part` (0..1); detail: a few words, such as "Foto 3 von 20".
export function tell(name, part, detail = '') {
  const before = steps.current?.name;
  steps.tell(name, part);
  if (steps.current?.name !== before) localStorage.setItem(STEP, steps.title(steps.current));
  $('making').dataset.detail = usual = detail;
  show();
}

// Shown instead of the detail for a while; '' brings that back.
export function hint(text) {
  $('making').dataset.detail = text || usual;
  show();
}

// The steps that follow the current one, as soon as that is known better.
export const expect = (names) => steps.expect(names);

// state: 'good' | 'poor' (there is a model, but not a good one) | 'none'
export function end(state, title, text) {
  steps.end(state === 'none' ? 'failed' : 'done');
  clearInterval(timer);
  localStorage.removeItem(STEP);
  stop = null;
  $('making').dataset.state = state;
  $('makingTitle').textContent = title;
  $('outcome').textContent = text;
  $('phase').textContent = $('left').textContent = '';
  list();
  $('making').scrollTop = 0;
  $(state === 'none' ? 'close' : 'see').focus();
}

// What was going on when the app was closed by the phone, if it was.
export const interrupted = () => localStorage.getItem(STEP);

// Seconds each step took, for the report.
export const times = () => (steps?.steps ?? []).map((s) => `${steps.title(s)}: ${s.state === 'open' ? 'nicht erreicht' : `${Math.round(s.took)} s`}${s.state === 'failed' ? ' (abgebrochen)' : ''}`);

function show() {
  if ($('making').dataset.state !== 'busy') return;
  const { current } = steps;
  const share = steps.share;
  $('progress').value = share;
  const number = steps.steps.indexOf(current) + 1;
  const phase = `Schritt ${number} von ${steps.steps.length}: ${steps.title(current)}`;
  if ($('phase').textContent !== phase) $('phase').textContent = phase; // is read aloud
  const left = steps.left;
  const passed = Math.round(steps.elapsed);
  $('left').textContent = `${Math.round(share * 100)} % · ${left === null ? 'Restzeit wird ermittelt' : `noch ungefähr ${duration(left)}`} · seit ${Math.floor(passed / 60)}:${String(passed % 60).padStart(2, '0')}`;
  list();
}

function list() {
  const says = { open: 'kommt noch', now: 'läuft', done: 'fertig', failed: 'nicht gelungen' };
  const rows = steps.steps.map((s) => {
    const detail = s.state === 'now' ? $('making').dataset.detail || `${Math.round(s.part * 100)} %` : s.state === 'done' ? duration10(s.took) : '';
    return [s.name, s.state, steps.title(s), detail, says[s.state]];
  });
  const ol = $('steps');
  while (ol.children.length > rows.length) ol.lastChild.remove();
  while (ol.children.length < rows.length) {
    const li = document.createElement('li');
    li.append(document.createElement('span'), document.createElement('small'));
    ol.append(li);
  }
  rows.forEach(([, state, title, detail, say], k) => {
    const li = ol.children[k];
    li.dataset.state = state;
    li.setAttribute('aria-label', `${title}, ${say}`);
    if (li.firstChild.textContent !== title) li.firstChild.textContent = title;
    li.lastChild.textContent = detail;
  });
}
const duration10 = (s) => (s < 1 ? '' : `${Math.round(s)} s`);

function giveUp() {
  if (stop && confirm('Berechnung wirklich abbrechen? Deine Fotos bleiben erhalten.')) stop?.();
}
$('stop').onclick = giveUp;
$('close').onclick = () => $('making').close();
$('see').onclick = () => {
  $('making').close();
  $('result').scrollIntoView({ behavior: 'smooth' });
};
$('making').oncancel = (event) => {
  // The back button of the phone.
  if ($('making').dataset.state !== 'busy') return;
  event.preventDefault();
  giveUp();
};
