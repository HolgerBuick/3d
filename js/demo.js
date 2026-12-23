// Draws example "photos" of a patterned mug, using the same camera model as the
// reconstruction. Like in real life the turning steps are uneven, and the app is
// not told the camera tilt.
import * as THREE from 'three';
import { makeCamera } from './geometry.js';

// extras: number of different motifs strewn over it (for tests); bands: with the rows of
// dots, which look the same all round.
export function pattern(extras = 0, bands = true) {
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 512;
  const c = canvas.getContext('2d');
  c.fillStyle = '#c0392b';
  c.fillRect(0, 0, 2048, 512);
  c.fillStyle = '#1f4e99';
  c.fillRect(0, 40, 2048, 60);
  c.fillRect(0, 420, 2048, 50);
  c.fillStyle = '#fff3d6';
  for (let i = 0; bands && i < 32; i++) {
    c.beginPath();
    c.arc(32 + i * 64, 70, 14, 0, 7);
    c.fill();
  }
  c.font = 'bold 210px sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  ['3D', '★', 'FOTO', '♥'].forEach((word, i) => {
    c.fillStyle = ['#fff3d6', '#f1c40f', '#fff3d6', '#f7b2c4'][i];
    c.fillText(word, 256 + i * 512, 265, 420);
  });
  if (extras) {
    // Something different everywhere, like many real things.
    let seed = 5;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let i = 0; i < extras; i++) {
      c.save();
      c.translate(random() * 2048, random() * 512);
      c.rotate(random() * 6.3);
      c.fillStyle = `hsl(${random() * 360} ${40 + random() * 50}% ${20 + random() * 65}%)`;
      if (i % 3) {
        c.font = `bold ${30 + random() * 70}px sans-serif`;
        c.fillText(String.fromCharCode(65 + random() * 26, 97 + random() * 26, 97 + random() * 26), 0, 0, 200);
      } else c.fillRect(0, 0, 20 + random() * 90, 10 + random() * 50);
      c.restore();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

// Outer wall (with pattern), rim, inside and floor of an open mug.
export function mug(extras = 0, { plain = false, bands = true } = {}) {
  const group = new THREE.Group();
  const paint = (options) => new THREE.MeshLambertMaterial(options);
  const ring = (points, material) => group.add(new THREE.Mesh(new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), 128), material));
  group.add(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.085, 0.22, 128, 1, true), paint(plain ? { color: 0xc0392b } : { map: pattern(extras, bands) })));
  ring([[0, -0.11], [0.085, -0.11]], paint({ color: 0xc0392b, side: THREE.DoubleSide }));
  ring([[0.1, 0.11], [0.092, 0.11]], paint({ color: 0xfff3d6, side: THREE.DoubleSide }));
  ring([[0.092, 0.11], [0.078, -0.095], [0, -0.095]], paint({ color: 0xf4c95d, side: THREE.DoubleSide }));
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.018, 24, 64, Math.PI), paint({ color: 0x1e8449 }));
  handle.rotation.z = -Math.PI / 2;
  handle.position.set(0.088, 0, 0);
  group.add(handle);
  return group;
}

// Two rounds: one from the side, one from further up. In between the mug was put
// down again, slightly off centre and turned.
// slip: how far the plate slides about, in camera distances (for tests).
export function demoPhotos({ counts = [24, 16], width = 960, height = 1280, slip = 0 } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(width, height, false);
  const fovLong = 37;
  const plans = [
    { elevation: 17, roll: 1.5, distance: 1, start: 0, place: [0, 0], aim: 0.012 },
    { elevation: 46, roll: -1, distance: 1.12, start: 1.9, place: [0.015, -0.01], aim: -0.008 },
  ];
  const rounds = plans.slice(0, counts.length).map(({ elevation, roll, distance, start, place, aim }, r) => {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xaebfca);
    scene.add(new THREE.AmbientLight(0xffffff, 2.2));
    const lamp = new THREE.DirectionalLight(0xffffff, 1.2);
    lamp.position.set(0.5, 1, 1);
    scene.add(lamp);
    const object = mug();
    object.position.set(place[0], 0, place[1]);
    const table = new THREE.Group();
    table.add(object);
    const view = makeCamera({ width, height, fovLong, elevation });
    const fovY = (2 * Math.atan(height / 2 / view.focal) * 180) / Math.PI;
    const camera = new THREE.PerspectiveCamera(fovY, width / height, 0.05, 10);
    camera.rotation.set((-elevation * Math.PI) / 180, 0, (roll * Math.PI) / 180, 'XYZ');
    table.position.set(aim, view.originY * distance, -distance);
    scene.add(table);

    const shoot = () => {
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL('image/jpeg', 0.93);
    };
    table.visible = false;
    const background = shoot();
    table.visible = true;
    const photos = [];
    for (let i = 0; i < counts[r]; i++) {
      const uneven = 0.3 * Math.sin(i * 2.4) + 0.12 * Math.sin(i * 5.1);
      table.rotation.y = start + (2 * Math.PI * (i + uneven)) / counts[r];
      const slide = (a, b) => slip * distance * (0.6 * Math.sin(i * a + r) + 0.4 * Math.sin(i * b + 2));
      table.position.set(aim + slide(1.9, 4.3), view.originY * distance, -distance + slide(2.7, 0.9));
      photos.push(shoot());
    }
    return { photos, background, fovLong };
  });
  renderer.dispose();
  renderer.forceContextLoss();
  return rounds;
}
