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
  await page.waitForSelector('#settings:not([hidden])');
  const started = Date.now();
  await page.click('#build');
  await page.waitForSelector('#result:not([hidden])', { timeout: 120000 });
  console.log(`built in ${Date.now() - started} ms`);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  const glb = await readFile(await download.path());
  assert.equal(glb.toString('ascii', 0, 4), 'glTF');
  assert.equal(glb.readUInt32LE(8), glb.length);
  const json = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
  const { min, max, count } = json.accessors[0];
  const [w, h, d] = [0, 1, 2].map((k) => max[k] - min[k]);
  console.log({ vertices: count, width: w, height: h, depth: d });
  // The example mug with handle is 0.32 wide, 0.22 high and 0.237 deep.
  assert.ok(Math.abs(h / w - 0.22 / 0.32) < 0.05, 'height/width');
  assert.ok(Math.abs(d / w - 0.237 / 0.32) < 0.05, 'depth/width');
  if (process.argv[2]) {
    await page.locator('#result').scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    await page.screenshot({ path: process.argv[2] });
  }
  await page.click('#clockwise'); // wrong direction must not crash
  await page.click('#build');
  await page.waitForSelector('#build:not([disabled])', { timeout: 120000 });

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
  await page.waitForFunction(() => document.getElementById('appHint').textContent.includes('not a 3D file'));
  await pick(glb);
  await page.waitForSelector('#result:not([hidden])');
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
