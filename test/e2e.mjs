// Runs the whole app in a phone-sized browser on the built-in example and checks
// the resulting model. Usage: node test/e2e.mjs [model.png] [offline.png]
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = resolve(import.meta.dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  const file = join(root, path === '/' ? 'index.html' : path);
  try {
    if (!file.startsWith(root + sep)) throw new Error('outside');
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.click('#demo');
  const started = Date.now();
  await page.waitForFunction(() => document.getElementById('report').dataset.report, null, { timeout: 90000 });
  console.log(`built in ${Date.now() - started} ms`);
  // The example is taken with a 17° tilt, 1.5° roll and uneven steps; the app must find out.
  const report = JSON.parse(await page.getAttribute('#report', 'data-report'));
  // Angles of the example photos as drawn in js/demo.js, compared in degrees.
  const drawn = Array.from({ length: 24 }, (_, i) => 15 * (i + 0.3 * Math.sin(i * 2.4) + 0.12 * Math.sin(i * 5.1)));
  const off = report.offsets.map((o, i) => 15 * report.span * i + (o * 180) / Math.PI - drawn[i]);
  const mean = off.reduce((a, b) => a + b) / 24;
  const worst = Math.max(...off.map((o) => Math.abs(o - mean)));
  console.log({ ...report, offsets: undefined, worstAngle: worst });
  assert.ok(worst < 2.5, 'turning angles found');
  assert.equal(report.direction, 1);
  assert.ok(report.error < 1, 'photos fit together');
  assert.ok(Math.abs(report.elevation - 17) < 4, 'tilt found');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  const glb = await readFile(await download.path());
  assert.equal(glb.toString('ascii', 0, 4), 'glTF');
  assert.equal(glb.readUInt32LE(8), glb.length);
  const json = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
  const { min, max, count } = json.accessors[0];
  const [w, h, d] = [0, 1, 2].map((k) => max[k] - min[k]);
  console.log({ vertices: count, width: w, height: h, depth: d });
  // The example mug with handle is 0.318 wide, 0.22 high and 0.2 deep.
  assert.ok(Math.abs(h / w - 0.22 / 0.318) < 0.05, 'height/width');
  assert.ok(Math.abs(d / w - 0.2 / 0.318) < 0.05, 'depth/width');
  // Volume of the mesh: notices holes and missing parts that the outer size hides.
  const start = 28 + glb.readUInt32LE(12);
  const read = (i, Type) => new Type(new Uint8Array(glb.subarray(start + json.bufferViews[i].byteOffset, start + json.bufferViews[i].byteOffset + json.bufferViews[i].byteLength)).buffer);
  const [at, index] = [read(0, Float32Array), read(3, Uint32Array)];
  let volume = 0;
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => at.subarray(index[t + k] * 3, index[t + k] * 3 + 3));
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  const real = ((Math.PI * 0.22 * (0.1 ** 2 + 0.1 * 0.085 + 0.085 ** 2)) / 3 + 0.8 * 2 * Math.PI ** 2 * 0.06 * 0.018 ** 2) / 0.318 ** 3;
  console.log({ volume, real });
  assert.ok(Math.abs(volume / real - 1) < 0.12, 'volume');
  if (process.argv[2]) {
    await page.locator('#result').scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    await page.screenshot({ path: process.argv[2] });
  }
  // The installed app must start and open a saved model without internet.
  await page.evaluate(() => navigator.serviceWorker.ready);
  const cdp = await page.context().newCDPSession(page);
  assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors, []);
  assert.deepEqual((await cdp.send('Page.getAppManifest')).errors, []);
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await page.reload();
  const pick = (buffer) => page.setInputFiles('#open', { name: 'model.glb', mimeType: 'model/gltf-binary', buffer });
  await pick(Buffer.from('something else entirely'));
  await page.waitForFunction(() => document.getElementById('appHint').textContent.includes('nicht öffnen'));
  assert.equal(await page.locator('#models li').count(), 1, 'model was kept');
  await pick(glb);
  await page.waitForFunction(() => document.querySelectorAll('#models li').length === 2);
  const [again] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  assert.ok(glb.equals(await readFile(await again.path())), 'open + save keeps the model');
  await page.click('#shareApp');
  await page.waitForFunction(() => /link/i.test(document.getElementById('appHint').textContent));
  await page.evaluate(() => scrollTo(0, 0));
  if (process.argv[3]) await page.screenshot({ path: process.argv[3] });
  // The browser logs the network failures we just caused.
  assert.deepEqual(errors.filter((e) => !e.includes('ERR_CONNECTION_REFUSED')), []);
  console.log('ok');
} finally {
  await browser.close();
  server.close();
}
