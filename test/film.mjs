// The camera taking pictures by itself while something is turned in front of it,
// and the same from a video file. Usage: node test/film.mjs camera|file [picture.png] [poor]
import assert from 'node:assert/strict';
import { address, chromium, server } from './serve.mjs';

const way = process.argv[2] ?? 'camera';
const fewer = process.argv[4] === 'poor'; // hardly any pattern: warned in time?
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', (e) => console.log('page error', e.message));
  await page.goto(address);
  // One and a half minutes of turning would be natural; here it goes faster.
  await page.evaluate(async ([seconds, extras]) => {
    const { tumble } = await import('./test/tumble.js');
    const { canvas, draw } = tumble(false, extras);
    let from = null;
    const step = () => {
      const f = from ? Math.min(1, (performance.now() - from) / 1000 / seconds) : 0;
      draw(f * 100, 100, { shaky: false, size: 960 });
      window.turned = f === 1;
      if (!window.turned) setTimeout(step, 60);
    };
    step();
    window.begin = () => (from = performance.now());
    window.film = canvas.captureStream(15);
    navigator.mediaDevices.getUserMedia = async () => window.film;
  }, [way === 'camera' ? 32 : 16, fewer ? 0 : 260]);
  if (way === 'camera') {
    await page.click('#cameraFree');
    await page.waitForSelector('#capture[open]');
    await page.click('#shoot');
    await page.evaluate(() => window.begin());
    await page.waitForFunction(() => window.turned || /Genug/.test(document.getElementById('hint').textContent), null, { timeout: 60000 });
    const checked = await page.textContent('#links');
    console.log('while taking pictures:', checked);
    assert.match(checked, fewer ? /Zu wenig Muster/ : /hängen schon zusammen\.$/);
    if (process.argv[3]) await page.screenshot({ path: process.argv[3].replace('.png', '-live.png') });
    if (fewer) {
      console.log('ok');
      process.exit(0);
    }
    await page.click('#done');
  } else {
    const data = await page.evaluate(async () => {
      const recorder = new MediaRecorder(window.film, { mimeType: 'video/webm', videoBitsPerSecond: 12e6 });
      const parts = [];
      recorder.ondataavailable = (e) => parts.push(e.data);
      window.begin();
      recorder.start();
      while (!window.turned) await new Promise((r) => setTimeout(r, 100));
      await new Promise((r) => ((recorder.onstop = r), recorder.stop()));
      const reader = new FileReader();
      await new Promise((r) => ((reader.onload = r), reader.readAsDataURL(new Blob(parts))));
      return reader.result.split(',')[1];
    });
    await page.setInputFiles('#files', { name: 'film.webm', mimeType: 'video/webm', buffer: Buffer.from(data, 'base64') });
  }
  await page.waitForFunction(() => document.querySelectorAll('#thumbs img').length > 0, null, { timeout: 60000 });
  console.log('pictures', await page.locator('#thumbs img').count());
  const started = Date.now();
  await page.evaluate(() => {
    window.steps = {};
    const since = performance.now();
    new MutationObserver(() => (window.steps[document.getElementById('phase').textContent.replace(/\d+/g, '')] ??= Math.round((performance.now() - since) / 100) / 10))
      .observe(document.getElementById('phase'), { childList: true, characterData: true, subtree: true });
  });
  await page.click('#build');
  await page.waitForFunction(() => document.getElementById('report').dataset.report || /geklappt/.test(document.getElementById('status').textContent), null, { timeout: 220000 });
  await page.waitForSelector('#making:not([data-state=busy])');
  const text = await page.getAttribute('#report', 'data-report');
  if (text) await page.click('#see');
  if (!text) throw new Error(await page.textContent('#status'));
  const { way: found, placed, total, error, fit, unseen } = JSON.parse(text);
  console.log({ found, placed, total, error, fit, unseen, seconds: (Date.now() - started) / 1000 });
  console.log(await page.evaluate(() => window.steps));
  assert.equal(found, 'free');
  assert.ok(placed >= total * 0.8 && placed >= 14, 'pictures fit together');
  if (process.argv[3]) {
    await page.waitForTimeout(1000);
    await page.locator('#result').screenshot({ path: process.argv[3] });
  }
  console.log('ok');
} finally {
  await browser.close();
  server.close();
}
