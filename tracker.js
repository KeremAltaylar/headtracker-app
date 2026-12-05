// The head tracker link, shared by index.html (3D head) and scene.html (ambisonic scene).
// createTracker({ state(state, text, notice), data() }) -> tracker; the page owns all DOM.
//   state: "idle" | "connecting" | "live" | "demo" | "error"; notice: [title, html] or null
//   data(): a new orientation arrived (100 Hz from the sensor, also in demo)
import * as THREE from "three";

const SVC = "6e1d0001-8b2f-4c2a-9a4e-5f0c7d2a1b01";
const ORIENT = "6e1d0002-8b2f-4c2a-9a4e-5f0c7d2a1b01";
const CMD = "6e1d0003-8b2f-4c2a-9a4e-5f0c7d2a1b01";
const INFO = "6e1d0004-8b2f-4c2a-9a4e-5f0c7d2a1b01";

// Measured 2026-12-03: the Windows BLE stack can wedge so connect() never finishes service discovery.
// So every step has a timeout, every failure retries (1 → 5 s), and a silent link (no packet for
// 2 s) is torn down and rebuilt. The firmware drops a client that never subscribes within 5 s.
const CONNECT_TIMEOUT = 10000, SERVICE_TIMEOUT = 30000, SILENCE_MS = 2000;   // Chrome may wait on Windows' full discovery
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what} timed out`)), ms))]);

// Full recenter: the pose at Recenter IS "looking straight ahead, level", however the sensor is
// mounted (upside down, tilted…). FWD = the sensor edge that points where the face looks (Kerem:
// the GY-9250's VCC end), in three's frame; it fixes which way is "forward" in the room.
// ref = W0·M (W0 = room heading, M = mount)  →  head = W0⁻¹ · raw · ref⁻¹ · W0
// Measured 2026-12-03: VCC end dipped → roll 180°→−114°, pitch ~8° → up vector in sensor frame
// (−0.14, −0.90, −0.41), so the VCC end is sensor +Y (= three +X).
const FWD = new THREE.Vector3(1, 0, 0);

export function createTracker(on = {}) {
  const t = {
    hasData: false, mode: "idle", wanted: false, mirror: false,
    fw: "", rate: 0, loss: null, canCalibrate: false,
  };
  const raw = new THREE.Quaternion();        // sensor orientation, already in three's frame
  const left = new THREE.Quaternion(), right = new THREE.Quaternion();
  let device = null, cmdChr = null, lastPresses = null, centered = false;
  let linking = false, attempt = 0, lastPacketAt = 0, retryTimer = null;
  let lastSeq = null, received = 0, lost = 0, rateCount = 0;
  const emit = (state, text, notice = null) => { t.state = state; console.log(`[tracker] ${(performance.now() / 1000).toFixed(2)} ${state}: ${text}`); on.state?.(state, text, notice); };

  // Sensor frame: X forward, Y left, Z up. Three.js head: +Z forward (faces camera), +X left, +Y up.
  // x3 = y_s, y3 = z_s, z3 = x_s — a proper rotation (cyclic), so the quaternion maps the same way.
  function setRaw(w, x, y, z) { raw.set(y, z, x, w).normalize(); t.hasData = true; on.data?.(); }
  function count(seq) { if (lastSeq !== null) lost += (seq - lastSeq - 1 + 65536) % 65536; lastSeq = seq; received++; rateCount++; }

  t.pose = (out) => {     // head orientation in three's frame (+Z forward, +X left, +Y up)
    out.copy(left).multiply(raw).multiply(right);
    if (t.mirror) out.set(out.x, -out.y, -out.z, out.w);   // reflect across the face's centre plane
    return out;
  };
  t.recenter = () => {
    centered = true;
    const f = FWD.clone().applyQuaternion(raw);
    const w0 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(f.x, f.z));
    left.copy(w0).invert();
    right.copy(raw).invert().multiply(w0);
  };

  function onPacket(e) {
    const dv = e.target.value, S = 1 / 16384;
    const seq = dv.getUint16(0, true), flags = dv.getUint8(10), presses = dv.getUint8(11);
    count(seq); lastPacketAt = performance.now();
    if (!(flags & 1)) {
      emit("error", "Sensor chip missing", ["The ESP32 is on, but the motion sensor isn't answering",
        "Check the wires <strong>SCL → D4</strong> and <strong>SDA → RX2</strong>, and 3V3 / GND, then power-cycle."]);
      return;
    }
    setRaw(dv.getInt16(2, true) * S, dv.getInt16(4, true) * S, dv.getInt16(6, true) * S, dv.getInt16(8, true) * S);
    if (lastPresses !== null && presses !== lastPresses) t.recenter();
    if (lastPresses === null && !centered) t.recenter();   // first data on this page: wherever you face is forward; reconnects keep your Recenter
    lastPresses = presses;
    if (t.state !== "live") emit("live", "Live");
  }

  // ---------- link: once a sensor is chosen, keep it connected until the user presses Disconnect ----------
  async function choose() {             // the picker: only on the first Connect (or after Forget)
    stopDemo();
    emit("connecting", "Choose the sensor", ["Connecting", "Pick <strong>HeadTracker</strong> in the browser's list."]);
    try {
      device = await navigator.bluetooth.requestDevice({ filters: [{ services: [SVC] }] });
    } catch (err) {
      emit("idle", "Not connected", ["No sensor chosen", "Switch the sensor on (blue LED blinking), then <strong>Connect</strong> again."]);
      return;
    }
    device.addEventListener("gattserverdisconnected", onDisconnect);
    t.wanted = true; attempt = 0; link();
  }

  async function link() {               // one attempt; on failure schedules the next
    clearTimeout(retryTimer);
    if (!t.wanted || !device || linking) return;
    linking = true;
    attempt++;
    emit("connecting", attempt > 1 ? `Reconnecting… (try ${attempt})` : "Connecting…");
    try {
      const t0 = performance.now(), ms = () => `${Math.round(performance.now() - t0)} ms`;
      const gatt = await withTimeout(device.gatt.connect(), CONNECT_TIMEOUT, "Connect");
      console.log(`[tracker] connected after ${ms()}`);
      const svc = await withTimeout(gatt.getPrimaryService(SVC), SERVICE_TIMEOUT, "Service lookup");
      console.log(`[tracker] services after ${ms()}`);
      cmdChr = await svc.getCharacteristic(CMD);
      const info = new TextDecoder().decode(await (await svc.getCharacteristic(INFO)).readValue());
      t.fw = info.replace("fw", "firmware").replace(" imu ", " · imu ");
      const orient = await svc.getCharacteristic(ORIENT);
      orient.removeEventListener("characteristicvaluechanged", onPacket);
      orient.addEventListener("characteristicvaluechanged", onPacket);
      lastSeq = null; lastPresses = null; received = lost = 0; lastPacketAt = performance.now();
      await withTimeout(orient.startNotifications(), CONNECT_TIMEOUT, "Subscribe");
      t.mode = "ble"; attempt = 0; t.canCalibrate = true;
      emit("connecting", "Waiting for data…");
    } catch (err) {
      retry(err?.message || err?.name || String(err));   // Bluefy (iOS) rejects with errors that have no message
    } finally { linking = false; }
  }

  function retry(why) {
    console.warn(`[tracker] ${(performance.now() / 1000).toFixed(2)} failed: ${why}`);
    cmdChr = null; t.canCalibrate = false;
    if (device?.gatt.connected) device.gatt.disconnect();   // clear a half-open link before trying again
    if (!t.wanted) return;
    const wait = Math.min(1000 * attempt, 5000);
    emit("connecting", `Reconnecting in ${wait / 1000} s…`, attempt >= 4 ? ["Still trying",
      `${why}. Check the sensor is on (LED blinking). ` + (/Windows/.test(navigator.userAgent)
        ? "If this keeps failing, Windows' Bluetooth chip is stuck: in <strong>Device Manager → Bluetooth</strong>, disable and re-enable the adapter (switching Bluetooth off and on is not enough)."
        : "If this keeps failing, close the browser app completely and open the page again.")] : null);
    retryTimer = setTimeout(link, wait);
  }

  function onDisconnect() {
    t.hasData = false;
    if (t.mode === "ble") { t.mode = "idle"; if (t.wanted) retry("Connection lost"); }
  }

  function disconnectByUser() {
    t.wanted = false; clearTimeout(retryTimer); t.mode = "idle"; cmdChr = null; t.hasData = false; t.canCalibrate = false;
    if (device?.gatt.connected) device.gatt.disconnect();
    emit("idle", "Not connected", ["No sensor", "Press <strong>Connect</strong> to reconnect."]);
  }

  // silent-link watchdog: connected on paper but no packets
  setInterval(() => {
    if (t.mode === "ble" && t.wanted && performance.now() - lastPacketAt > SILENCE_MS) { t.mode = "idle"; retry("No data for 2 s"); }
  }, 500);
  setInterval(() => {
    t.rate = rateCount; rateCount = 0;
    t.loss = received ? 100 * lost / (received + lost) : null;
  }, 1000);

  // Connect / Disconnect button
  t.toggle = () => t.wanted ? disconnectByUser() : device ? (t.wanted = true, attempt = 0, link()) : choose();

  t.calibrate = async () => {
    if (!cmdChr) return;
    emit("connecting", "Calibrating — keep still");
    await cmdChr.writeValue(new Uint8Array([2]));
    setTimeout(() => device?.gatt.connected && emit("live", "Live"), 2500);
  };

  // ---------- demo: synthetic head motion through the same pipeline ----------
  let demoTimer = null, demoSeq = 0;
  function startDemo() {
    if (t.wanted) disconnectByUser();
    t.mode = "demo"; lastSeq = null; received = lost = 0;
    const t0 = performance.now(), e = new THREE.Euler(), q = new THREE.Quaternion();
    demoTimer = setInterval(() => {
      const s = (performance.now() - t0) / 1000;
      e.set(0.26 * Math.sin(s * 0.9), 0.9 * Math.sin(s * 0.4), 0.14 * Math.sin(s * 0.6), "YXZ");  // pitch, yaw, roll
      q.setFromEuler(e);            // three frame → back to sensor frame so it exercises setRaw
      setRaw(q.w, q.z, q.x, q.y);
      count(demoSeq++);
    }, 10);
    left.identity(); right.identity();
    emit("demo", "Demo motion");
  }
  function stopDemo() {
    if (!demoTimer) return;
    clearInterval(demoTimer); demoTimer = null; t.mode = "idle"; t.hasData = false;
    emit("idle", "Not connected", ["No sensor", "Switch the sensor on, then <strong>Connect</strong>. No hardware yet? Try <strong>Demo</strong>."]);
  }
  t.demo = () => demoTimer ? stopDemo() : startDemo();
  Object.defineProperty(t, "demoOn", { get: () => !!demoTimer });

  // ---------- start ----------
  if (!navigator.bluetooth) {
    t.noBluetooth = true;
    queueMicrotask(() => emit("error", "No Bluetooth", ["This browser can't use Bluetooth",
      "Use <strong>Chrome</strong> on Android, Windows or Mac — or the <strong>Bluefy</strong> browser on iPhone. <strong>Demo</strong> works here."]));
  }
  // after a page reload, reconnect to the sensor chosen before — no picker (Chrome remembers the permission)
  navigator.bluetooth?.getDevices?.().then((list) => {
    const d = list.find((x) => x.name === "HeadTracker");
    if (!d || device) return;
    device = d; device.addEventListener("gattserverdisconnected", onDisconnect);
    t.wanted = true; attempt = 0;
    emit("connecting", "Looking for the sensor…");
    // Chrome needs to hear the sensor advertise before a remembered device will connect
    if (!d.watchAdvertisements) return link();
    d.addEventListener("advertisementreceived", () => { if (t.wanted && t.mode !== "ble" && attempt === 0) link(); });
    d.watchAdvertisements().catch(() => link());
  }).catch(() => {});
  return t;
}
