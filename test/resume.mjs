// Phones throw a page out of memory when another app is used. Closes the page at
// the worst moments and checks that nothing is lost. Usage: node test/resume.mjs
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = resolve(import.meta.dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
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
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  // A camera that always sees the example mug.
  await context.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const { demoPhotos } = await import('./js/demo.js');
      const image = new Image();
      image.src = demoPhotos({ counts: [1] })[0].photos[0];
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 960;
      canvas.height = 1280;
      setInterval(() => canvas.getContext('2d').drawImage(image, 0, 0, 960, 1280), 50);
      return canvas.captureStream(20);
    };
  });
  const start = async () => {
    const page = await context.newPage();
    page.on('pageerror', (e) => assert.fail(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    return page;
  };
  const thumbs = (page, n) => page.waitForFunction((k) => document.querySelectorAll('#thumbs img').length === k, n, { timeout: 20000 });
  const stored = (page) => page.evaluate(async () => (await (await import('./js/store.js')).listPhotoIds()).length);

  let page = await start();
  const urls = await page.evaluate(async () => (await import('./js/demo.js')).demoPhotos({ counts: [12] })[0].photos);
  await page.setInputFiles('#files', urls.map((u, i) => ({ name: `${i}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(u.split(',')[1], 'base64') })));
  await thumbs(page, 12);
  await page.selectOption('#hollow', '0.09');
  await page.click('#build');
  await page.waitForFunction(() => document.getElementById('progress').value > 0.1, null, { timeout: 40000 });
  await page.close();
  console.log('closed while building');

  page = await start();
  await thumbs(page, 12);
  await page.waitForSelector('#staying:not([hidden])');
  assert.match(await page.textContent('#staying'), /unterbrochen/);
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
  await page.waitForFunction(() => document.getElementById('report').dataset.report, null, { timeout: 60000 });
  assert.equal(await page.inputValue('#hollow'), '0.09');
  await page.waitForSelector('#models li');
  assert.equal(await page.locator('#models li').count(), 1);
  await page.waitForTimeout(500);
  await page.close();
  console.log('finished by itself');

  page = await start();
  await thumbs(page, 12);
  await page.waitForTimeout(500);
  assert.ok(await page.isHidden('#progress'), 'a finished build is not repeated');
  await page.click('#preview'); // recognition has to come back after giving up its memory
  await page.waitForFunction(() => /Nur der Gegenstand/.test(document.getElementById('previewNote').textContent), null, { timeout: 20000 });

  await page.click('#camera');
  await page.waitForSelector('#capture[open]', { timeout: 20000 });
  await page.waitForFunction(() => document.getElementById('video').videoWidth);
  await page.uncheck('#auto');
  for (let i = 1; i <= 3; i++) {
    const text = await page.evaluate(() => {
      document.getElementById('shoot').click();
      return document.getElementById('ringText').textContent;
    });
    assert.equal(text, `${i}/24`, 'the shutter never waits');
  }
  await page.waitForTimeout(3000);
  await page.close();
  console.log('closed while taking photos');

  page = await start();
  await thumbs(page, 3);
  await page.click('#resume2');
  await page.waitForSelector('#capture[open]', { timeout: 20000 });
  assert.equal(await page.textContent('#ringText'), '3/24');
  await page.click('#done');
  await page.waitForTimeout(500);
  assert.equal(await stored(page), 3, 'old photos are cleaned up');
  console.log('ok');
} finally {
  await browser.close();
  server.close();
}
