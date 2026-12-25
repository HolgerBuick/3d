// What the app advises for plain things: a white clothespin lies on a newspaper and the
// phone is carried around it. White on white paper must not be taken for the paper.
// Usage: node test/news.mjs [picture.png] [steep]
// steep: a good third of the way around, all from steeply above. That gives a model, but
// the app must say that it is a guess, and what to do about it.
import assert from 'node:assert/strict';
import { address, chromium, server } from './serve.mjs';

const steep = process.argv[3] === 'steep';
const COUNT = 30;
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', (e) => console.log('page error', e.message));
  await page.goto(address);
  const { photos, truth } = await page.evaluate(async ([count, steep]) => {
    const THREE = await import('three');
    let seed = 5;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const letters = (n, first, gap) => Array.from({ length: n }, () => (random() < gap ? ' ' : String.fromCharCode(first + Math.floor(random() * 26)))).join('');

    const paper = Object.assign(document.createElement('canvas'), { width: 2048, height: 2048 });
    const pen = paper.getContext('2d');
    pen.fillStyle = '#e6e2d6';
    pen.fillRect(0, 0, 2048, 2048);
    for (let x = 20; x < 1900; x += 340) {
      for (let y = 30; y < 2040; y += 22) {
        const kind = random();
        pen.fillStyle = '#222';
        if (kind < 0.05) {
          pen.font = 'bold 44px serif';
          pen.fillText(letters(12, 65, 0), x, y + 30, 310);
          y += 30;
        } else if (kind < 0.07) {
          pen.fillStyle = `hsl(${random() * 360} 50% 50%)`;
          pen.fillRect(x, y, 310, 200);
          for (let k = 0; k < 25; k++) {
            pen.fillStyle = `hsl(${random() * 360} 50% ${20 + random() * 60}%)`;
            pen.beginPath();
            pen.arc(x + 20 + random() * 270, y + 20 + random() * 160, 5 + random() * 20, 0, 7);
            pen.fill();
          }
          y += 205;
        } else {
          pen.font = '17px serif';
          pen.fillText(letters(38, 97, 0.16), x, y, 310);
        }
      }
    }
    const print = new THREE.CanvasTexture(paper);
    print.colorSpace = THREE.SRGBColorSpace;
    print.anisotropy = 8;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x9a8f80);
    const table = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), new THREE.MeshStandardMaterial({ map: print, roughness: 0.8 }));
    table.rotation.x = -Math.PI / 2;
    table.receiveShadow = true;
    scene.add(table);

    const white = new THREE.MeshStandardMaterial({ color: 0xeef0e6, roughness: 0.45 });
    for (const turn of [0.22, -0.22]) {
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.93, 6, 14), white);
      arm.rotation.z = Math.PI / 2;
      arm.castShadow = arm.receiveShadow = true;
      const place = new THREE.Group();
      place.add(arm);
      place.rotation.y = turn;
      place.position.y = 0.085;
      scene.add(place);
    }
    const spring = new THREE.Mesh(new THREE.TorusGeometry(0.07, 0.02, 8, 20), new THREE.MeshStandardMaterial({ color: 0x99a0a4, metalness: 0.6, roughness: 0.3 }));
    spring.rotation.x = Math.PI / 2;
    spring.position.set(-0.05, 0.18, 0);
    scene.add(spring, new THREE.HemisphereLight(0xffffff, 0x887766, 1.6));
    const lamp = new THREE.DirectionalLight(0xffffff, 2);
    lamp.position.set(2, 4, 1);
    lamp.castShadow = true;
    lamp.shadow.mapSize.set(2048, 2048);
    scene.add(lamp);

    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.shadowMap.enabled = true;
    renderer.setSize(960, 1280);
    const camera = new THREE.PerspectiveCamera(65, 0.75, 0.05, 50);
    const photos = [];
    const truth = [];
    for (let k = 0; k < count; k++) {
      const around = (k / count) * (steep ? 0.4 : 1) * 2 * Math.PI + random() * 0.08;
      const height = ((steep ? 69 + 3 * Math.sin(k * 0.9) : 28 + 16 * Math.sin(k * 0.9) + (k % 3) * 8) * Math.PI) / 180;
      const far = 1.75 + random() * 0.25;
      camera.position.set(far * Math.cos(height) * Math.sin(around), far * Math.sin(height), far * Math.cos(height) * Math.cos(around));
      camera.up.set(random() * 0.12 - 0.06, 1, random() * 0.12 - 0.06);
      camera.lookAt(random() * 0.16 - 0.08, 0.05 + random() * 0.1, random() * 0.16 - 0.08);
      renderer.render(scene, camera);
      photos.push(renderer.domElement.toDataURL('image/jpeg', 0.9).split(',')[1]);
      truth.push(camera.position.toArray());
    }
    return { photos, truth };
  }, [COUNT, steep]);
  await page.setInputFiles('#files', photos.map((p, i) => ({ name: `${String(i).padStart(2, '0')}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(p, 'base64') })));
  await page.waitForFunction((n) => document.querySelectorAll('#thumbs img').length === n, COUNT, { timeout: 30000 });
  const started = Date.now();
  await page.click('#build');
  await page.waitForSelector('#making:not([data-state=busy])', { timeout: 280000, state: 'attached' });
  const text = await page.getAttribute('#report', 'data-report');
  if (!text) throw new Error(await page.textContent('#outcome'));
  const { cameras, focal, ...report } = JSON.parse(text);
  console.log({ seconds: (Date.now() - started) / 1000, ...report });
  assert.ok(report.placed >= 0.8 * COUNT, 'most photos placed');
  assert.ok(report.fit > 0.9, 'shape fills the outlines');
  assert.equal(await page.getAttribute('#making', 'data-state'), steep ? 'poor' : 'good');
  if (steep) assert.match(await page.textContent('#outcome'), /steil von oben/);
  const unit = (v) => v.map((x) => x / Math.hypot(...v));
  const angle = (a, b) => (Math.acos(Math.min(1, Math.max(-1, unit(a).reduce((s, x, k) => s + x * unit(b)[k], 0)))) * 180) / Math.PI;
  const off = cameras.flatMap((a) => cameras.filter((b) => b.number > a.number).map((b) => Math.abs(angle(a.eye, b.eye) - angle(truth[a.number - 1], truth[b.number - 1])))).sort((a, b) => a - b);
  console.log('angles off by', off[off.length >> 1].toFixed(1));
  assert.ok(off[off.length >> 1] < 4, 'camera positions right');
  if (process.argv[2]) {
    await page.click('#see');
    await page.waitForTimeout(1000);
    await page.locator('#viewer').screenshot({ path: process.argv[2] });
  }
  console.log('ok');
} finally {
  await browser.close();
  server.close();
}
