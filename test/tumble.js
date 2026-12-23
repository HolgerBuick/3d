// Draws something being turned freely in front of the camera (runs in the browser).
import * as THREE from 'three';
import { mug, pattern } from '../js/demo.js';

// Returns { canvas, random, draw(i, count, options) }: picture i of count (beyond
// that: something else). draw returns where the camera was, seen from the object.
// plain: a mug without pattern stands on a patterned cloth and the camera goes round.
// extras: how much pattern the mug has.
export function tumble(plain = false, extras = 260) {
  let seed = 9;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xb9c4c9);
  scene.add(new THREE.AmbientLight(0xffffff, 2));
  const lamp = new THREE.DirectionalLight(0xffffff, 1.4);
  lamp.position.set(0.5, 1, 1);
  scene.add(lamp);
  const thing = mug(extras, { plain, bands: extras >= 260 });
  if (plain) {
    const cloth = new THREE.Mesh(new THREE.CircleGeometry(0.32, 64), new THREE.MeshLambertMaterial({ map: pattern(260) }));
    cloth.rotation.x = -Math.PI / 2;
    cloth.position.y = -0.111;
    thing.add(cloth);
  }
  const other = new THREE.Mesh(new THREE.TorusKnotGeometry(0.06, 0.02, 120, 16), new THREE.MeshLambertMaterial({ color: 0x2277bb }));
  scene.add(thing, other);
  const draw = (i, count, { shaky = true, size = 1280 } = {}) => {
    const some = shaky ? random : () => 0.5;
    const wide = shaky && i % 5 === 2;
    const [w, h] = wide ? [size, size * 0.75] : [size * 0.75, size];
    renderer.setSize(w, h, false);
    const camera = new THREE.PerspectiveCamera((2 * Math.atan((h / size) * Math.tan((31 * Math.PI) / 180)) * 180) / Math.PI, w / h, 0.05, 10);
    other.visible = i >= count;
    thing.visible = !other.visible;
    // Two turns, meanwhile tipping from the top towards the bottom.
    const turn = ((plain ? 2 : 4) * Math.PI * (i + 0.5 * some())) / count;
    const tip = plain ? 0.45 + 0.25 * Math.sin(i * 0.7) : 1.1 - (1.7 * i) / count;
    const lean = (plain ? 0.15 : 0.5) * (some() - 0.5) + (wide ? Math.PI / 2 : 0);
    const r = new THREE.Matrix4().makeRotationZ(lean).multiply(new THREE.Matrix4().makeRotationX(tip)).multiply(new THREE.Matrix4().makeRotationY(turn));
    thing.quaternion.setFromRotationMatrix(r);
    thing.position.set(0.04 * (some() - 0.5), 0.04 * (some() - 0.5), -0.46 + 0.1 * some());
    other.position.set(0, 0, -0.45);
    renderer.render(scene, camera);
    const eye = camera.position.clone().sub(thing.position).applyQuaternion(thing.quaternion.clone().invert());
    return eye.toArray();
  };
  return { canvas: renderer.domElement, random, draw };
}
