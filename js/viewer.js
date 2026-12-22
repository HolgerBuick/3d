// Touch viewer: one finger turns, two fingers zoom and move.
import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { toLinear } from './glb.js';

export function createViewer(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  container.append(renderer.domElement);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x777777, 2.4));
  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 50);
  const sun = new THREE.DirectionalLight(0xffffff, 0.8);
  sun.position.set(1, 1, 1);
  camera.add(sun);
  scene.add(camera);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  let mesh = null;

  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = container;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }).observe(container);
  renderer.setAnimationLoop(() => {
    controls.update();
    renderer.render(scene, camera);
  });

  return {
    show(model) {
      if (mesh) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(model.positions, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(model.normals, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(toLinear(model.colors), 3));
      geometry.setIndex(new THREE.BufferAttribute(model.indices, 1));
      mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
      scene.add(mesh);
      controls.target.set(0, 0, 0);
      // Step back far enough for the model to fit a narrow (portrait) view.
      const far = 2.3 / Math.min(1, container.clientWidth / container.clientHeight || 1);
      camera.position.set(0, far * 0.28, far * 0.96);
    },
  };
}
