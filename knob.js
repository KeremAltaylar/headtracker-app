// Rotary knob around a native <input type="range"> (ported from the instruments' knob.js, W-3): the input
// stays inside as the source of truth and the whole accessibility surface (arrows, Home/End, readers).
// Adds vertical drag (shift = fine), double-click = reset to data-default. Returns paint() for value
// changes made from code.
const NS = "http://www.w3.org/2000/svg", SWEEP = 270, ARC = 2 * Math.PI * 18, DRAG_SPAN = 180;
const el = (name, attrs) => { const n = document.createElementNS(NS, name); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; };

export function knob(input) {
  const k = document.createElement("div");
  k.className = "knob";
  const svg = el("svg", { viewBox: "0 0 48 48", "aria-hidden": "true", focusable: "false" });
  const arc = el("circle", { class: "knob-arc", cx: 24, cy: 24, r: 18 });
  svg.append(el("circle", { class: "knob-track", cx: 24, cy: 24, r: 18 }), arc, el("line", { class: "knob-pointer", x1: 24, y1: 9, x2: 24, y2: 17 }));
  const pointer = svg.lastChild;
  input.before(k);
  k.append(svg, input);
  const num = (a, d) => parseFloat(input[a] || d);
  function paint() {
    const norm = Math.min(1, Math.max(0, (num("value", 0) - num("min", 0)) / (num("max", 100) - num("min", 0) || 1)));
    arc.style.strokeDasharray = `${norm * SWEEP * ARC / 360} ${ARC}`;
    pointer.style.transform = `rotate(${-135 + norm * SWEEP}deg)`;
  }
  function set(v) {
    const step = num("step", 1) || 1, next = parseFloat((Math.round(Math.min(num("max", 100), Math.max(num("min", 0), v)) / step) * step).toPrecision(12));
    if (next !== num("value", 0)) { input.value = next; input.dispatchEvent(new Event("input", { bubbles: true })); }
  }
  let drag = null;
  k.addEventListener("pointerdown", (e) => {
    drag = { y: e.clientY, from: num("value", 0) };   // record before capture: capture can throw (W-4)
    try { k.setPointerCapture(e.pointerId); } catch {}
    input.focus(); e.preventDefault();
  });
  k.addEventListener("pointermove", (e) => {
    if (drag) set(drag.from + (num("max", 100) - num("min", 0)) * ((drag.y - e.clientY) / DRAG_SPAN) * (e.shiftKey ? 0.1 : 1));
  });
  const end = () => { drag = null; };
  k.addEventListener("pointerup", end); k.addEventListener("pointercancel", end);
  k.addEventListener("dblclick", () => input.dataset.default !== undefined && set(parseFloat(input.dataset.default)));
  input.addEventListener("input", paint);
  input.addEventListener("focus", () => k.classList.add("is-focused"));
  input.addEventListener("blur", () => k.classList.remove("is-focused"));
  paint();
  return paint;
}
