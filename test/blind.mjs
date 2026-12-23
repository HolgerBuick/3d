// The recognition cannot be loaded, for a moment or at all. A moment must not matter,
// neither now nor later; otherwise people have to be told instead of getting a useless
// model. And a small thing beside a patch of light, not in the middle: is it found?
// Usage: node test/blind.mjs
import assert from 'node:assert/strict';
import { address, chromium, server } from './serve.mjs';

const browser = await chromium.launch();
try {
  const open = async (broken) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    let asked = 0;
    await context.route('**/magic_touch.tflite', (route) => (broken(++asked) ? route.abort() : route.continue()));
    const page = await context.newPage();
    page.on('pageerror', (e) => assert.fail(e.message));
    page.on('dialog', (d) => d.accept());
    await page.goto(address);
    return { page, asked: () => asked };
  };
  const photos = (page, count) => page.evaluate((n) => Array.from({ length: n }, (_, k) => {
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
  }), count);
  const upload = async (page, count) => {
    const urls = await photos(page, count);
    await page.setInputFiles('#files', urls.map((u, i) => ({ name: `${i + 10}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(u.split(',')[1], 'base64') })));
    await page.waitForFunction((n) => document.querySelectorAll('#thumbs img').length === n, count);
  };

  const moment = async () => {
    // Fails in the worker and right after it on the page itself, then works.
    const { page, asked } = await open((n) => n <= 3);
    await upload(page, 8);
    await page.locator('#thumbs img').first().click();
    await page.waitForFunction(() => /soll hell sein/.test(document.getElementById('previewNote').textContent), null, { timeout: 60000 });
    assert.ok(asked() > 2, 'not tried again');
    assert.equal(await page.inputValue('#method'), 'smart');
    // The object is bright, everything else is dark.
    const [inside, outside] = await page.evaluate(() => {
      const c = document.getElementById('preview');
      const at = (x, y) => c.getContext('2d').getImageData(x * c.width, y * c.height, 1, 1).data[0];
      return [at(0.5, 0.5), at(0.1, 0.1)];
    });
    assert.ok(inside > 200 && outside < 60, `not recognised: ${inside} ${outside}`);
  };

  const never = async () => {
    const { page } = await open(() => true);
    await upload(page, 8);
    await page.click('#build');
    await page.waitForSelector('#making:not([data-state=busy])', { timeout: 90000 });
    assert.equal(await page.getAttribute('#making', 'data-state'), 'none');
    assert.match(await page.textContent('#outcome'), /Objekterkennung ließ sich nicht laden/);
    assert.equal(await page.inputValue('#method'), 'smart', 'switched off for good');
  };

  const aside = async () => {
    const { page } = await open(() => false);
    const { hit, extra } = await page.evaluate(async () => {
      const { recognise } = await import('./js/look.js');
      const [width, height] = [480, 640];
      const x = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
      for (let y = 0; y < height; y += 4) {
        x.fillStyle = `hsl(18 45% ${16 + 4 * Math.sin(y / 9) + 2 * Math.sin(y / 2.3)}%)`;
        x.fillRect(0, y, width, 4);
      }
      const light = x.createRadialGradient(300, 340, 10, 300, 340, 150);
      light.addColorStop(0, 'rgba(235, 225, 215, 0.9)');
      light.addColorStop(1, 'rgba(235, 225, 215, 0)');
      x.fillStyle = light;
      x.fillRect(0, 0, width, height);
      const thing = new Path2D();
      thing.roundRect(90, 190, 110, 26, 8);
      thing.roundRect(130, 180, 24, 90, 8);
      x.fillStyle = '#eef0e6';
      x.fill(thing);
      const sure = await recognise({ rgba: x.getImageData(0, 0, width, height).data, width, height }, [0.5, 0.5]);
      let [inside, found, wrong] = [0, 0, 0];
      for (let p = 0; p < sure.length; p++) {
        const real = x.isPointInPath(thing, p % width, (p / width) | 0);
        if (real) inside++;
        if (sure[p] > 128) real ? found++ : wrong++;
      }
      return { hit: found / inside, extra: wrong / inside };
    });
    console.log('small thing aside: found', hit.toFixed(2), 'too much', extra.toFixed(2));
    assert.ok(hit > 0.85 && extra < 0.3);
  };

  await Promise.all([moment(), never(), aside()]);
  console.log('ok');
} finally {
  await browser.close();
  server.close();
}
process.exit(0);
