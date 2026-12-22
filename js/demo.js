// Draws example "photos" of a toy mug on a plain background, using the same
// camera model as the reconstruction.
import * as THREE from 'three';
import { makeCamera, viewAngle } from './geometry.js';

export function demoPhotos({ count = 24, width = 480, height = 640, elevation = 25, fovLong = 37 } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(width, height, false);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe9e6df);
  scene.add(new THREE.AmbientLight(0xffffff, 1.8));
  const lamp = new THREE.DirectionalLight(0xffffff, 1.2);
  lamp.position.set(0.5, 1, 1);
  scene.add(lamp);

  const object = new THREE.Group();
  const part = (geometry, color, x, y, z) => {
    const m = new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ color }));
    m.position.set(x, y, z);
    object.add(m);
  };
  part(new THREE.CylinderGeometry(0.1, 0.085, 0.22, 48), 0xc0392b, 0, 0, 0);
  part(new THREE.CylinderGeometry(0.102, 0.099, 0.04, 48), 0x1f4e99, 0, 0.04, 0);
  part(new THREE.TorusGeometry(0.06, 0.018, 16, 48), 0x1e8449, 0.14, 0, 0);
  part(new THREE.SphereGeometry(0.035, 24, 16), 0xf1c40f, 0, 0.0, 0.1);

  const view = makeCamera({ width, height, fovLong, elevation });
  const fovY = (2 * Math.atan(height / 2 / view.focal) * 180) / Math.PI;
  const camera = new THREE.PerspectiveCamera(fovY, width / height, 0.05, 10);
  camera.rotation.x = (-elevation * Math.PI) / 180;
  object.position.set(0, view.originY, -1);
  scene.add(object);

  const shoot = () => {
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/png');
  };
  object.visible = false;
  const background = shoot();
  object.visible = true;
  const photos = [];
  for (let i = 0; i < count; i++) {
    object.rotation.y = viewAngle(i, count);
    photos.push(shoot());
  }
  renderer.dispose();
  renderer.forceContextLoss();
  return { photos, background, elevation, fovLong };
}
