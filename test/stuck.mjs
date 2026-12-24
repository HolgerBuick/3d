// The recognition gets stuck: it neither answers nor fails. That must not stop
// everything for good, and giving up has to work at any moment.
// Usage: node test/stuck.mjs [case ...]
import assert from 'node:assert/strict';
import { address, chromium, server } from './serve.mjs';

const browser = await chromium.launch();
const COUNT = 8;
const silent = { contentType: 'text/javascript', body: 'self.onmessage = () => {};' };
const failing = { contentType: 'text/javascript', body: 'self.onmessage = ({ data: { id } }) => self.postMessage({ id, error: "no" });' };

async function start(routes) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  for (const [what, how] of routes) await context.route(what, how);
  // Like a phone with enough cores for two photos at a time.
  await context.addInitScript(() => Object.defineProperty(navigator, 'hardwareConcurrency', { value: 8 }));
  const page = await context.newPage();
  page.on('pageerror', (e) => assert.fail(e.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(address);
  const urls = await page.evaluate((n) => Array.from({ length: n }, (_, k) => {
    const c = document.createElement('canvas');
    [c.width, c.height] = [480, 640];
    const x = c.getContext('2d');
    x.fillStyle = '#6b4a35';
    x.fillRect(0, 0, 480, 640);
    x.translate(240, 320);
    x.rotate(k * 0.4);
    x.fillStyle = '#e8ece2';
    x.fillRect(-120, -40, 240, 80);
    return c.toDataURL('image/jpeg');
  }), COUNT);
  await page.setInputFiles('#files', urls.map((u, i) => ({ name: `${i + 10}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(u.split(',')[1], 'base64') })));
  await page.waitForFunction((n) => document.querySelectorAll('#thumbs img').length === n, COUNT);
  await page.click('#build');
  return page;
}

const until = (page, text, timeout) => page.waitForFunction((t) => new RegExp(t).test(document.getElementById('making').dataset.detail), text, { timeout });

async function givingUp(page) {
  await page.waitForTimeout(3000);
  const asked = Date.now();
  await page.click('#stop');
  await page.waitForSelector('#making:not([data-state=busy])', { timeout: 5000 });
  assert.equal(await page.textContent('#makingTitle'), 'Abgebrochen');
  assert.ok(await page.isEnabled('#build'));
  return `gave up after ${Date.now() - asked} ms`;
}

const cases = {
  // Never answers: stopped by hand.
  stop: async () => givingUp(await start([['**/recognise-worker.js', (r) => r.fulfill(silent)]])),
  // The connection dies while the recognition is loaded.
  loading: async () => givingUp(await start([['**/magic_touch.tflite', () => {}]])),
  // No worker at all, everything on the page: it still listens.
  page: async () => {
    const page = await start([['**/recognise-worker.js', (r) => r.fulfill(failing)]]);
    await until(page, 'Foto [2-8] von', 60000);
    return givingUp(page);
  },
  // Stuck once: goes on by itself.
  once: async () => {
    let asked = 0;
    const page = await start([['**/recognise-worker.js', (r) => (asked++ ? r.continue() : r.fulfill(silent))]]);
    await until(page, 'Foto [2-8] von', 70000);
    return `went on, ${asked} workers`;
  },
  // Stuck for good: says so.
  always: async () => {
    const page = await start([['**/recognise-worker.js', (r) => r.fulfill(silent)]]);
    await page.waitForSelector('#making:not([data-state=busy])', { timeout: 130000 });
    assert.match(await page.textContent('#outcome'), /Objekterkennung ließ sich nicht laden oder ist stecken/);
    return 'said so';
  },
};

let bad = 0;
const chosen = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(cases);
await Promise.all(chosen.map(async (name) => {
  try {
    console.log(name, '–', await cases[name]());
  } catch (error) {
    bad++;
    console.log(name, 'FAILED', error.message.split('\n')[0]);
  }
}));
if (!bad) console.log('ok');
await browser.close();
server.close();
process.exit(bad ? 1 : 0);
