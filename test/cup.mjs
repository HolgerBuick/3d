// A white cup with coffee in it, turned by hand on the table in large steps, near and
// far. No pattern, no order to rely on, and the table says the opposite.
// Usage: node test/cup.mjs [picture.png]
import assert from 'node:assert/strict';
import { address, chromium, server } from './serve.mjs';

const COUNT = 24;
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('pageerror', (e) => console.log('page error', e.message));
  await page.goto(address);
  const { photos, truth } = await page.evaluate(async (count) => {
    const THREE = await import('three');
    let seed = 11;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const wood = Object.assign(document.createElement('canvas'), { width: 1024, height: 1024 });
    const pen = wood.getContext('2d');
    for (let y = 0; y < 1024; y++) {
      pen.fillStyle = `hsl(22 45% ${20 + 5 * Math.sin(y / 23) + 5 * random()}%)`;
      pen.fillRect(0, y, 1024, 1);
    }
    const grain = new THREE.CanvasTexture(wood);
    grain.colorSpace = THREE.SRGBColorSpace;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x2a2522);
    const table = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.MeshStandardMaterial({ map: grain, roughness: 0.7 }));
    table.rotation.x = -Math.PI / 2;
    table.receiveShadow = true;
    // Something that stays where it is while the cup is turned.
    const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.18, 0.6, 24), new THREE.MeshStandardMaterial({ color: 0x8899aa }));
    glass.position.set(1.5, 0.3, -2);
    scene.add(table, glass);

    const cup = new THREE.Group();
    const white = new THREE.MeshStandardMaterial({ color: 0xf0f0ec, roughness: 0.35, side: THREE.DoubleSide });
    const wall = [[0, 0.02], [0.38, 0.02], [0.4, 0.05], [0.43, 0.5], [0.46, 1], [0.43, 1], [0.4, 0.5], [0.37, 0.1], [0, 0.1]].map(([x, y]) => new THREE.Vector2(x, y));
    const coffee = new THREE.Mesh(new THREE.CircleGeometry(0.4, 40), new THREE.MeshStandardMaterial({ color: 0x120a06, roughness: 0.2 }));
    coffee.rotation.x = -Math.PI / 2;
    coffee.position.y = 0.5;
    const grip = new THREE.Mesh(new THREE.TorusGeometry(0.23, 0.05, 12, 40), white);
    grip.position.set(0.6, 0.52, 0);
    cup.add(new THREE.Mesh(new THREE.LatheGeometry(wall, 60), white), coffee, grip);
    cup.traverse((o) => (o.castShadow = o.receiveShadow = true));
    scene.add(cup, new THREE.HemisphereLight(0xffffff, 0x887766, 0.9));

    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.shadowMap.enabled = true;
    renderer.setSize(960, 1280);
    const camera = new THREE.PerspectiveCamera(65, 0.75, 0.05, 50);
    // The phone's own light.
    const lamp = new THREE.SpotLight(0xffffff, 14, 0, 1, 0.5);
    lamp.castShadow = true;
    scene.add(lamp, lamp.target);
    const photos = [];
    const truth = [];
    for (let k = 0; k < count; k++) {
      // Turned by hand in large steps; near, then far, then from above.
      cup.rotation.y = k * 0.8 + random() * 0.25;
      const height = ([38, 44, 60][Math.floor((3 * k) / count)] + random() * 8) * (Math.PI / 180);
      const far = [2.7, 2.1, 2.5][Math.floor((3 * k) / count)] + random() * 0.1;
      camera.position.set(random() * 0.3, 0.5 + far * Math.sin(height), far * Math.cos(height));
      camera.up.set(random() * 0.3 - 0.15, 1, 0);
      camera.lookAt(random() * 0.3 - 0.15, 0.45, random() * 0.3 - 0.15);
      lamp.position.copy(camera.position).add(new THREE.Vector3(0.15, 0, 0));
      lamp.target.position.set(0, 0.4, 0);
      renderer.render(scene, camera);
      photos.push(renderer.domElement.toDataURL('image/jpeg', 0.9).split(',')[1]);
      cup.updateMatrixWorld();
      truth.push(cup.worldToLocal(camera.position.clone()).sub(new THREE.Vector3(0, 0.5, 0)).toArray());
    }
    return { photos, truth };
  }, COUNT);
  await page.setInputFiles('#files', photos.map((p, i) => ({ name: `${String(i).padStart(2, '0')}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(p, 'base64') })));
  await page.waitForFunction((n) => document.querySelectorAll('#thumbs img').length === n, COUNT, { timeout: 30000 });
  const started = Date.now();
  await page.click('#build');
  await page.waitForSelector('#making:not([data-state=busy])', { timeout: 280000, state: 'attached' });
  const text = await page.getAttribute('#report', 'data-report');
  if (!text) throw new Error(await page.textContent('#outcome'));
  const { cameras, focal, ...report } = JSON.parse(text);
  console.log({ seconds: (Date.now() - started) / 1000, ...report });
  assert.ok(report.cup && report.placed >= 12, 'recognised as a cup');
  assert.ok(report.handle && !report.glass, 'with its handle, not of glass');
  assert.ok(report.fit > 0.94, 'shape fills the outlines');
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
