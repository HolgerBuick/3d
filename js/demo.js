// Draws example "photos" of a patterned mug, using the same camera model as the
// reconstruction. Like in real life the turning steps are uneven, and the app is
// not told the camera tilt.
import * as THREE from 'three';
import { makeCamera } from './geometry.js';

function pattern() {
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
  for (let i = 0; i < 32; i++) {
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
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

export function demoPhotos({ count = 24, width = 960, height = 1280, elevation = 17, fovLong = 37, roll = 1.5 } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(width, height, false);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xaebfca);
  scene.add(new THREE.AmbientLight(0xffffff, 2.2));
  const lamp = new THREE.DirectionalLight(0xffffff, 1.2);
  lamp.position.set(0.5, 1, 1);
  scene.add(lamp);

  const object = new THREE.Group();
  const paint = (options) => new THREE.MeshLambertMaterial(options);
  const cap = paint({ color: 0xc0392b });
  object.add(new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.085, 0.22, 96), [paint({ map: pattern() }), cap, cap]));
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.018, 24, 64), paint({ color: 0x1e8449 }));
  handle.position.x = 0.14;
  object.add(handle);

  const view = makeCamera({ width, height, fovLong, elevation });
  const fovY = (2 * Math.atan(height / 2 / view.focal) * 180) / Math.PI;
  const camera = new THREE.PerspectiveCamera(fovY, width / height, 0.05, 10);
  camera.rotation.set((-elevation * Math.PI) / 180, 0, (roll * Math.PI) / 180, 'XYZ');
  object.position.set(0.012, view.originY, -1);
  scene.add(object);

  const shoot = () => {
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/jpeg', 0.93);
  };
  object.visible = false;
  const background = shoot();
  object.visible = true;
  const photos = [];
  for (let i = 0; i < count; i++) {
    const uneven = 0.3 * Math.sin(i * 2.4) + 0.12 * Math.sin(i * 5.1);
    object.rotation.y = (2 * Math.PI * (i + uneven)) / count;
    photos.push(shoot());
  }
  renderer.dispose();
  renderer.forceContextLoss();
  return { photos, background, fovLong };
}
