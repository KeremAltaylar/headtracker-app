// The 3D head that follows the sensor: scan split at the neck, seen from behind, compass ring on the floor.
// Shared by index.html (full stage) and scene.html (corner inset). Sizes itself to canvas.parentElement.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const css = (v) => {  // resolve an oklch token to a three.js colour via the browser
  const c = document.createElement("canvas").getContext("2d");
  c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  c.fillRect(0, 0, 1, 1);
  const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
  return new THREE.Color(r / 255, g / 255, b / 255).convertSRGBToLinear();
};

// inset: frame head + whole ring tightly for a small square (seen from the camera the head top is ~6° up, the ring's
// front edge ~17° down, so aim 5.5° down with a 27° view); default framing is the full-stage one.
// onFrame(euler | null): called every frame with the drawn (smoothed) pose, YXZ, or null when there is no data.
export function createHead(canvas, tracker, { inset = false, onFrame = () => {}, onMissing = () => {} } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 100);
  camera.position.set(0, 0.35, -7.2);   // behind the head: you see it as you see yourself
  camera.lookAt(0, inset ? -0.34 : -0.1, 0);

  scene.add(new THREE.HemisphereLight(css("--ink"), css("--sunk"), 0.9));
  const key = new THREE.DirectionalLight(css("--ink"), 2.2); key.position.set(2, 3, -4); scene.add(key);
  const rim = new THREE.DirectionalLight(css("--accent"), 1.6); rim.position.set(-3, 1.5, 3); scene.add(rim);

  // compass ring on the floor: ticks every 30°, a longer one at forward (+Z, toward you)
  const floorY = -1.25, ring = new THREE.Group();
  const lineMat = new THREE.LineBasicMaterial({ color: css("--hairline") });
  ring.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(
    Array.from({ length: 128 }, (_, i) => new THREE.Vector3(Math.sin(i / 128 * Math.PI * 2) * 1.6, 0, Math.cos(i / 128 * Math.PI * 2) * 1.6))), lineMat));
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2, r1 = i === 0 ? 1.95 : 1.75;
    ring.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(Math.sin(a) * 1.6, 0, Math.cos(a) * 1.6), new THREE.Vector3(Math.sin(a) * r1, 0, Math.cos(a) * r1)]),
      i === 0 ? new THREE.LineBasicMaterial({ color: css("--dim") }) : lineMat));
  }
  ring.position.y = floorY; scene.add(ring);
  // yaw pointer: a short line on the ring that follows where the face points
  const pointer = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 1.35), new THREE.Vector3(0, 0, 1.6)]),
    new THREE.LineBasicMaterial({ color: css("--lamp") }));
  pointer.position.y = floorY; scene.add(pointer);

  // The scan is a bust: split it at the neck so the shoulders stay put and only the head turns.
  // Calibration knob: NECK is the cut height as a fraction of the bust's height.
  const NECK = 0.41, SEAM = 0.015;
  renderer.localClippingEnabled = true;
  const pivot = new THREE.Group(), body = new THREE.Group();   // pivot rotates about the neck
  scene.add(pivot, body);
  const headClipLocal = new THREE.Plane(new THREE.Vector3(0, 1, 0), SEAM), headClip = new THREE.Plane();
  const bodyClip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);   // world space: keeps y < neck
  new GLTFLoader().load("head.glb", (gltf) => {
    const head = gltf.scene, shoulders = head.clone();
    const box = new THREE.Box3().setFromObject(head), size = box.getSize(new THREE.Vector3());
    const s = 2.1 / size.y, c = box.getCenter(new THREE.Vector3()).multiplyScalar(s);
    for (const [obj, planes] of [[head, [headClip]], [shoulders, [bodyClip]]]) {
      const mat = new THREE.MeshStandardMaterial({ color: css("--dim"), roughness: 0.62, metalness: 0, clippingPlanes: planes, side: THREE.DoubleSide });
      obj.traverse((o) => { if (o.isMesh) o.material = mat; });
      obj.scale.setScalar(s);
      obj.position.set(-c.x, -c.y + 1.05 - NECK * 2.1, -c.z + 0.15);   // neck at the group origin
    }
    pivot.position.y = body.position.y = -1.0 + NECK * 2.1;
    bodyClip.constant = pivot.position.y + SEAM;
    pivot.add(head); body.add(shoulders);
  }, undefined, onMissing);

  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas.parentElement;
    if (!w || !h) return;
    renderer.setSize(w, h, false); camera.aspect = w / h;
    camera.fov = inset ? 27 : w / h < 0.8 ? 40 : 28;   // narrow phone: pull back so the head fits
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas.parentElement);

  const shown = new THREE.Quaternion(), target = new THREE.Quaternion(), e = new THREE.Euler();
  let tPrev = performance.now();
  renderer.setAnimationLoop(() => {
    const now = performance.now(), dt = (now - tPrev) / 1000; tPrev = now;
    if (tracker.hasData) {
      tracker.pose(target);
      shown.slerp(target, 1 - Math.exp(-dt * 40));   // ~25 ms smoothing: hides packet jitter, keeps latency low
      e.setFromQuaternion(shown, "YXZ");
      pointer.rotation.y = e.y;
      onFrame(e);
    } else {
      shown.slerp(new THREE.Quaternion(), 1 - Math.exp(-dt * 4));
      onFrame(null);
    }
    pivot.quaternion.copy(shown);
    pivot.updateMatrixWorld();
    headClip.copy(headClipLocal).applyMatrix4(pivot.matrixWorld);   // the head's cut turns with it
    renderer.render(scene, camera);
  });
}
