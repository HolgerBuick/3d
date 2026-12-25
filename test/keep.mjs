// Photos must not get lost by a slip of the finger or one bad file, a tap on the
// preview while the app is still looking for the object must not upset it, and the
// app must open without a network.
// Usage: node test/keep.mjs
import assert from 'node:assert/strict';
import { address, chromium, server } from './serve.mjs';

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await context.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 960, height: 1280 });
      setInterval(() => canvas.getContext('2d').fillRect(0, 0, 960, 1280), 50);
      return canvas.captureStream(20);
    };
  });
  const page = await context.newPage();
  const complaints = [];
  page.on('pageerror', (e) => assert.fail(e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && complaints.push(m.text()));
  let confirm = false;
  page.on('dialog', (d) => (confirm ? d.accept() : d.dismiss()));
  await page.goto(address);

  const thumbs = (n) => page.waitForFunction((k) => document.querySelectorAll('#thumbs img').length === k, n, { timeout: 30000 });
  const stored = () => page.evaluate(async () => (await (await import('./js/store.js')).listPhotoIds()).length);
  const urls = await page.evaluate(async () => (await import('./js/demo.js')).demoPhotos({ counts: [9] })[0].photos);
  const files = urls.map((u, i) => ({ name: `${i}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(u.split(',')[1], 'base64') }));

  // One file that is no picture must not cost the others.
  await page.setInputFiles('#files', [...files, { name: 'x.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('no picture') }]);
  await thumbs(9);
  assert.match(await page.textContent('#status'), /1 Datei ließ sich nicht lesen/);

  // Tapping the preview while the object is being looked for in another photo.
  await page.locator('#thumbs button').nth(5).click();
  for (let i = 0; i < 4; i++) {
    await page.click('#preview', { position: { x: 100 + i * 10, y: 100 } });
    await page.waitForTimeout(150);
  }
  await page.waitForFunction(() => /Nur der Gegenstand/.test(document.getElementById('previewNote').textContent), null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  assert.deepEqual(complaints.filter((c) => /TypeError|Cannot read/.test(c)), []);
  assert.doesNotMatch(await page.textContent('#status'), /nicht laden/);
  console.log('tapped while looking');

  // Opening the camera and closing it again without a photo keeps what there was,
  // even when something is stored while the camera is open.
  await page.click('#cameraFree');
  await page.waitForSelector('#capture[open]');
  await page.selectOption('#count', '16');
  await page.waitForTimeout(800);
  await page.click('#done');
  await page.waitForSelector('#capture', { state: 'hidden' });
  await page.waitForTimeout(800);
  await thumbs(9);
  assert.equal(await stored(), 9);
  console.log('camera closed again');

  // A single photo that cannot be read back must not take the others with it.
  await page.evaluate(async () => {
    const store = await import('./js/store.js');
    const [id] = (await store.readWork()).rounds[0].photos;
    await store.savePhoto({ ...(await store.readPhoto(id)), jpeg: new ArrayBuffer(4) });
  });
  await page.reload();
  await thumbs(8);
  console.log('one damaged photo');

  // Discarding asks first.
  await page.click('#clear');
  await thumbs(8);
  confirm = true;
  await page.click('#clear');
  await thumbs(0);
  console.log('discarded');

  // Without a server the app still opens.
  await page.evaluate(() => navigator.serviceWorker.ready);
  server.closeAllConnections();
  server.close();
  await page.reload();
  await page.waitForSelector('#models', { state: 'attached' });
  await page.click('#demo');
  await thumbs(40);
  console.log('ok');
} finally {
  await browser.close();
  server.close();
}
