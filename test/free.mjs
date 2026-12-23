// Something turned freely in front of the camera: photos in random order, some
// taken with the phone on its side, two of something else. Usage:
//   node test/free.mjs [picture.png] [plain | number of motifs]
// plain: a mug without any pattern on a patterned cloth, photographed all round
import assert from 'node:assert/strict';
import { address, chromium, server } from './serve.mjs';

const plain = process.argv[3] === 'plain';
const extras = Number(process.argv[3]) || undefined; // how much pattern the mug has
const COUNT = 32;
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', (e) => console.log('page error', e.message));
  await page.goto(address);
  const { urls, truth, order, wrong } = await page.evaluate(async ([count, plain, extras]) => {
    const { tumble } = await import('./test/tumble.js');
    const { canvas, random, draw } = tumble(plain, extras);
    const shots = [];
    for (let i = 0; i < count + 2; i++) {
      const eye = draw(i, count);
      shots.push({ key: random(), i, url: canvas.toDataURL('image/jpeg', 0.92), eye });
    }
    shots.sort((a, b) => a.key - b.key);
    return { urls: shots.map((s) => s.url), truth: shots.map((s) => s.eye), order: shots.map((s) => s.i), wrong: shots.flatMap((s, k) => (s.i >= count ? [k + 1] : [])) };
  }, [COUNT, plain, extras]);
  await page.setInputFiles('#files', urls.map((u, i) => ({ name: `${i}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(u.split(',')[1], 'base64') })));
  await page.waitForFunction((n) => document.querySelectorAll('#thumbs img').length === n, urls.length, { timeout: 30000 });
  const started = Date.now();
  await page.click('#build');
  await page.waitForFunction(() => document.getElementById('report').dataset.report || /geklappt/.test(document.getElementById('status').textContent), null, { timeout: 220000 });
  await page.waitForSelector('#making:not([data-state=busy])');
  const text = await page.getAttribute('#report', 'data-report');
  if (text) await page.click('#see');
  if (!text) throw new Error(await page.textContent('#status'));
  const report = JSON.parse(text);
  const { cameras, focal, ...rest } = report;
  // Angles between the directions of all pairs of cameras do not depend on the
  // choice of coordinates: compare them with the truth.
  const unit = (v) => v.map((x) => x / Math.hypot(...v));
  const angle = (a, b) => (Math.acos(Math.min(1, Math.max(-1, unit(a).reduce((s, x, k) => s + x * unit(b)[k], 0)))) * 180) / Math.PI;
  const off = [];
  for (const a of cameras) for (const b of cameras) if (a.number < b.number) off.push(Math.abs(angle(a.eye, b.eye) - angle(truth[a.number - 1], truth[b.number - 1])));
  off.sort((a, b) => a - b);
  console.log({ seconds: (Date.now() - started) / 1000, ...rest, wrong, middle: off[off.length >> 1], worst: off.at(-1), fov: (2 * Math.atan(0.5 / focal[0]) * 180) / Math.PI });
  assert.equal(report.way, 'free');
  assert.ok(report.fit > 0.85, 'shape fills the outlines');
  assert.ok(report.placed >= COUNT * (extras ? 0.7 : 0.8), 'most photos placed');
  assert.ok(wrong.every((k) => report.dropped.includes(k)), 'wrong photos sorted out');
  assert.ok(off[off.length >> 1] < (extras ? 4 : 2) && off[Math.floor(off.length * 0.95)] < (extras ? 12 : 6), 'camera positions right');
  if (process.argv[2]) {
    await page.waitForTimeout(1000);
    await page.locator('#result').screenshot({ path: process.argv[2] });
  }
  console.log('ok', order.length);
} finally {
  await browser.close();
  server.close();
}
