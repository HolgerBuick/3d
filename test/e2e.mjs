// Runs the whole app in a phone-sized browser on the built-in example and checks
// the resulting model. Usage: node test/e2e.mjs [screenshot.png]
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = resolve(import.meta.dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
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
  assert.deepEqual(errors, []);
  console.log('ok');
} finally {
  await browser.close();
  server.close();
}
