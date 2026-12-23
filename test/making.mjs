// What people see while a model is made: every step, a bar that never goes back, and
// always a clear ending, also when nothing came out or they gave up.
// Usage: node test/making.mjs [folder for pictures]
import assert from 'node:assert/strict';
import { address, chromium, server } from './serve.mjs';

const folder = process.argv[2];
const browser = await chromium.launch();
try {
  const open = async () => {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    page.on('pageerror', (e) => assert.fail(e.message));
    page.on('dialog', (d) => d.accept());
    await page.goto(address);
    return page;
  };
  const upload = async (page, urls) => {
    await page.setInputFiles('#files', urls.map((u, i) => ({ name: `${i + 10}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(u.split(',')[1], 'base64') })));
    await page.waitForFunction((k) => document.querySelectorAll('#thumbs img').length === k, urls.length, { timeout: 20000 });
  };
  const ended = (page) => page.waitForSelector('#making:not([data-state=busy])', { timeout: 100000 });
  const shot = (page, name) => folder && page.screenshot({ path: `${folder}/${name}.png` });

  // One after the other in the same browser would only take longer.
  const success = async () => {
    const page = await open();
    await upload(page, await page.evaluate(async () => (await import('./js/demo.js')).demoPhotos({ counts: [16] })[0].photos));
    await page.evaluate(() => {
      window.seen = [];
      setInterval(() => document.getElementById('making').dataset.state === 'busy' && seen.push([document.getElementById('progress').value, document.getElementById('phase').textContent, document.getElementById('left').textContent]), 100);
    });
    await page.click('#build');
    await page.waitForFunction(() => /Schritt [4-9]/.test(document.getElementById('phase').textContent), null, { timeout: 60000 });
    await shot(page, 'busy');
    await ended(page);
    await shot(page, 'good');
    const seen = await page.evaluate(() => window.seen);
    const phases = [...new Set(seen.map((s) => s[1]))];
    console.log(phases, seen.at(-1));
    seen.forEach(([v], k) => k && assert.ok(v >= seen[k - 1][0], 'the bar never goes back'));
    const jumps = seen.map(([v], k) => (k ? v - seen[k - 1][0] : 0));
    console.log('largest jump', Math.max(...jumps));
    assert.ok(Math.max(...jumps) < 0.2, 'the bar does not jump');
    const listed = await page.locator('#steps li span').allTextContents();
    assert.deepEqual(phases.map((p) => p.split(': ')[1]), listed, 'every step is shown');
    assert.ok(phases.length >= 6 && phases.every((p) => p.includes(` von ${listed.length}:`)), 'the number of steps is right from the start');
    assert.equal(await page.getAttribute('#making', 'data-state'), 'good');
    assert.match(await page.textContent('#makingTitle'), /fertig/);
    await page.click('#see');
    assert.ok(await page.isVisible('#viewer canvas'));
  };

  const failure = async () => {
    const page = await open();
    // Every photo shows something else.
    await upload(page, await page.evaluate(() => Array.from({ length: 10 }, (_, k) => {
      const c = document.createElement('canvas');
      [c.width, c.height] = k % 2 ? [480, 640] : [640, 480];
      const x = c.getContext('2d');
      x.fillStyle = '#ccd';
      x.fillRect(0, 0, 640, 640);
      x.fillStyle = `hsl(${k * 36} 80% 40%)`;
      x.beginPath();
      x.ellipse(c.width / 2, c.height / 2, 60 + 9 * k, 150 - 8 * k, 0, 0, 7);
      x.fill();
      return c.toDataURL('image/jpeg');
    })));
    await page.click('#build');
    await ended(page);
    await shot(page, 'none');
    assert.equal(await page.getAttribute('#making', 'data-state'), 'none');
    assert.match(await page.textContent('#outcome'), /zu wenig Muster/);
    const [picture] = await Promise.all([page.waitForEvent('download'), page.click('#tellus')]);
    if (folder) await picture.saveAs(`${folder}/overview.jpg`);
    await page.click('#close');
    assert.ok(await page.isEnabled('#build'));
  };

  const givingUp = async () => {
    const page = await open();
    await upload(page, await page.evaluate(async () => (await import('./js/demo.js')).demoPhotos({ counts: [16] })[0].photos));
    await page.click('#build');
    await page.waitForFunction(() => /Schritt [2-9]/.test(document.getElementById('phase').textContent), null, { timeout: 60000 });
    await page.click('#stop');
    await ended(page);
    assert.equal(await page.textContent('#makingTitle'), 'Abgebrochen');
    await page.click('#close');
    assert.equal(await page.locator('#thumbs img').count(), 16);
  };
  await Promise.all([failure().then(givingUp), success()]);
  console.log('ok');
} finally {
  await browser.close();
  server.close();
}
