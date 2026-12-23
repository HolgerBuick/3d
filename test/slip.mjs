// A plate turned by hand slides about on the table. Builds the example mug from
// such photos. Usage: node test/slip.mjs [picture.png]
import assert from 'node:assert/strict';
import { address, chromium, server } from './serve.mjs';

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(address);
  // 2% of the camera distance: 8 mm at 40 cm
  const urls = await page.evaluate(async () => (await import('./js/demo.js')).demoPhotos({ counts: [20], slip: 0.02 })[0].photos);
  await page.setInputFiles('#files', urls.map((u, i) => ({ name: `${i}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(u.split(',')[1], 'base64') })));
  await page.waitForFunction(() => document.querySelectorAll('#thumbs img').length === 20, null, { timeout: 20000 });
  await page.click('#build');
  await page.waitForFunction(() => document.getElementById('report').dataset.report || /geklappt/.test(document.getElementById('status').textContent), null, { timeout: 90000 });
  const { error, dropped, rounds: [{ elevation, slips }] } = JSON.parse(await page.getAttribute('#report', 'data-report'));
  console.log({ error, dropped, elevation });
  assert.ok(slips, 'slip noticed');
  assert.ok(error < 0.5 && dropped.length < 3, 'photos fit together');
  assert.ok(Math.abs(elevation - 17) < 4, 'tilt found');
  assert.match(await page.textContent('#report'), /verrutscht/);
  if (process.argv[2]) {
    await page.waitForTimeout(1000);
    await page.screenshot({ path: process.argv[2] });
  }
  console.log('ok');
} finally {
  await browser.close();
  server.close();
}
