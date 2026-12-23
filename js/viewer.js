// Touch viewer: one finger turns, two fingers zoom and move. Shows any .glb file.
import * as THREE from 'three';
import { OrbitControls } from '../vendor/controls/OrbitControls.js';
import { GLTFLoader } from '../vendor/loaders/GLTFLoader.js';

export function createViewer(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  container.append(renderer.domElement);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x777777, 2.4));
  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 50);
  const sun = new THREE.DirectionalLight(0xffffff, 1);
  sun.position.set(1, 1, 1);
  camera.add(sun);
  scene.add(camera);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.minDistance = 0.6;
  controls.maxDistance = 12;
  controls.autoRotateSpeed = 2.5;
  controls.addEventListener('start', () => (controls.autoRotate = false));

  // A soft shadow under the model, so that it seems to stand somewhere.
  const spot = document.createElement('canvas');
  spot.width = spot.height = 128;
  const pen = spot.getContext('2d');
  const fade = pen.createRadialGradient(64, 64, 0, 64, 64, 64);
  fade.addColorStop(0, 'rgba(0,0,0,.45)');
  fade.addColorStop(0.5, 'rgba(0,0,0,.2)');
  fade.addColorStop(1, 'rgba(0,0,0,0)');
  pen.fillStyle = fade;
  pen.fillRect(0, 0, 128, 128);
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(spot), transparent: true, depthWrite: false }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.visible = false;
  scene.add(shadow);

  // What glass and metal reflect: a bright room with two windows. Only made if needed.
  let room = null;
  const surroundings = () => {
    if (room) return room;
    const place = new THREE.Scene();
    const box = (colour, size, at) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshBasicMaterial({ color: new THREE.Color(...colour), side: THREE.DoubleSide }));
      mesh.position.set(...at);
      place.add(mesh);
    };
    box([0.62, 0.64, 0.68], [10, 6, 10], [0, 0, 0]);
    box([0.3, 0.28, 0.26], [10, 0.1, 10], [0, -2.9, 0]);
    box([9, 9, 9], [0.1, 2.6, 2.2], [-4.8, 0.6, 1.5]);
    box([6, 6, 6.6], [2.2, 2.4, 0.1], [2.4, 0.8, 4.8]);
    box([5, 5, 5], [3, 0.1, 3], [0, 2.9, -1]);
    const maker = new THREE.PMREMGenerator(renderer);
    room = maker.fromScene(place, 0.02).texture;
    maker.dispose();
    return room;
  };

  let current = null;
  let recording = false;
  const resize = () => {
    if (recording) return;
    const { clientWidth: w, clientHeight: h } = container;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  new ResizeObserver(resize).observe(container);
  renderer.setAnimationLoop(() => {
    if (!container.clientWidth || recording) return;
    controls.update();
    renderer.render(scene, camera);
  });

  const remove = (object) => {
    scene.remove(object);
    object.traverse((o) => {
      o.geometry?.dispose();
      for (const m of [o.material ?? []].flat()) {
        m.map?.dispose();
        m.dispose();
      }
    });
  };

  return {
    // stay: keep looking from where the last model was looked at.
    async show(glb, stay = false) {
      // The loader needs a buffer of its own that starts at byte 0.
      const { scene: object } = await new GLTFLoader().parseAsync(new Uint8Array(glb).buffer, '');
      object.traverse(({ material }) => {
        if (!material?.isMeshStandardMaterial) return;
        material.envMap = surroundings();
        const glass = material.transparent;
        material.envMapIntensity = glass ? 1.6 : 1.3;
        material.depthWrite = !glass;
      });
      const box = new THREE.Box3().setFromObject(object);
      const size = box.getSize(new THREE.Vector3());
      const largest = Math.max(size.x, size.y, size.z);
      if (!(largest > 0)) throw new Error('empty model');
      if (current) remove(current);
      current = new THREE.Group();
      object.position.sub(box.getCenter(new THREE.Vector3()));
      current.add(object);
      current.scale.setScalar(1 / largest);
      scene.add(current);
      shadow.scale.set((size.x / largest) * 1.7, (size.z / largest) * 1.7, 1);
      shadow.position.y = -size.y / largest / 2 - 0.002;
      shadow.visible = true;
      if (stay) return;
      // Step back far enough for the model to fit a narrow (portrait) view.
      resize();
      const far = 2.1 / Math.min(1, container.clientWidth / container.clientHeight || 1);
      controls.target.set(0, 0, 0);
      camera.position.set(0, far * 0.28, far * 0.96);
      controls.autoRotate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    },
    // Films one full turn, seen from the current height and distance.
    async record(progress, { side = 720, seconds = 6 } = {}) {
      const type = ['video/mp4;codecs=avc1.42E01F', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
      if (!type) throw new Error('no video format');
      const offset = camera.position.clone().sub(controls.target);
      const start = new THREE.Spherical().setFromVector3(offset);
      const portrait = Math.min(1, camera.aspect);
      recording = true;
      const ratio = renderer.getPixelRatio();
      try {
        renderer.setPixelRatio(1);
        renderer.setSize(side, side, false);
        camera.aspect = 1;
        camera.updateProjectionMatrix();
        scene.background = new THREE.Color(0xe3e8f1);
        // A square picture is wider than the phone's view: move in accordingly.
        const at = new THREE.Spherical(Math.max(1.9, start.radius * portrait), start.phi, start.theta);
        const draw = (turn) => {
          at.theta = start.theta + turn * 2 * Math.PI;
          camera.position.setFromSpherical(at).add(controls.target);
          camera.lookAt(controls.target);
          renderer.render(scene, camera);
        };
        draw(0);
        const recorder = new MediaRecorder(renderer.domElement.captureStream(30), { mimeType: type, videoBitsPerSecond: 5e6 });
        const parts = [];
        recorder.ondataavailable = (e) => e.data.size && parts.push(e.data);
        const stopped = new Promise((resolve, reject) => {
          recorder.onstop = resolve;
          recorder.onerror = () => reject(new Error('recording failed'));
        });
        recorder.start();
        const begun = performance.now();
        await new Promise((resolve) => {
          const frame = () => {
            const f = Math.min(1, (performance.now() - begun) / (seconds * 1000));
            draw(f);
            progress(f);
            if (f < 1) requestAnimationFrame(frame);
            else resolve();
          };
          frame();
        });
        recorder.stop();
        await stopped;
        return new Blob(parts, { type });
      } finally {
        recording = false;
        scene.background = null;
        renderer.setPixelRatio(ratio);
        camera.position.copy(offset).add(controls.target);
        resize();
      }
    },
    // Small picture of the current view.
    snapshot(side = 240) {
      controls.update();
      renderer.render(scene, camera);
      const from = renderer.domElement;
      const cut = Math.min(from.width, from.height);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = side;
      const c = canvas.getContext('2d');
      c.fillStyle = '#e8ecf3';
      c.fillRect(0, 0, side, side);
      c.drawImage(from, (from.width - cut) / 2, (from.height - cut) / 2, cut, cut, 0, 0, side, side);
      return canvas.toDataURL('image/jpeg', 0.85);
    },
  };
}
