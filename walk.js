// Walking a real place: GPS ↔ local metres, and how each kind of sound sits around the listener.
// Agreed design (2026-12-06): one ambisonic scene centred on the listener. Points are directional,
// zones are all around you, routes are all around you on the route and come from the route when you're off it.

// Müze Gazhane, Hasanpaşa, Kadıköy — OSM way 286321642 (ODbL), the same outline Fieldscape uses
export const GAZHANE = {
  name: "Müze Gazhane", lat: 40.9967248, lon: 29.0429089, w: 300, d: 380,
  outline: [[29.0434708, 40.9982225], [29.0443018, 40.9979127], [29.0440052, 40.9973629], [29.0438343, 40.9970462], [29.0437449, 40.9969181],
    [29.043475, 40.9965313], [29.0434218, 40.9963878], [29.0433947, 40.9963148], [29.0433047, 40.9960309], [29.0432884, 40.9958576],
    [29.043291, 40.9955661], [29.0429249, 40.9953881], [29.0429015, 40.9953769], [29.0428082, 40.9953323], [29.0426144, 40.9952271],
    [29.0424288, 40.9954379], [29.0420687, 40.9958673], [29.0420334, 40.9958749], [29.041516, 40.9963411], [29.0419211, 40.9965983],
    [29.0429578, 40.9972653], [29.0428907, 40.9973119], [29.0430021, 40.9974607], [29.0434708, 40.9982225]],
};
const M = 111320;   // metres per degree of latitude; equirectangular is exact to centimetres over a park
export const toLocal = (p, lat, lon) => ({ e: (lon - p.lon) * M * Math.cos(p.lat * Math.PI / 180), n: (lat - p.lat) * M });
export const toLatLon = (p, e, n) => ({ lat: p.lat + n / M, lon: p.lon + e / (M * Math.cos(p.lat * Math.PI / 180)) });

// nearest point to (e, n) on a polyline [[e, n], ...]
export function nearest(route, e, n) {
  let best = route[0], bd = Infinity;
  for (let i = 0; i + 1 < route.length; i++) {
    const [ax, ay] = route[i], [bx, by] = route[i + 1], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((e - ax) * dx + (n - ay) * dy) / L)) : 0, p = [ax + t * dx, ay + t * dy];
    const d = Math.hypot(p[0] - e, p[1] - n); if (d < bd) { bd = d; best = p; }
  }
  return best;
}

const fade = (x, len) => x <= 0 ? 1 : x >= len ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * x / len);   // 1 → 0, smooth at both ends
export const ROUTE_FADE = 30, ZONE_FADE = 15, POINT_NEAR = 5;   // metres; calibration knobs for the walk

// Where to put a sound for the engine, and how loud. The engine spreads a source to all-around inside 1 m and adds
// 1/r beyond it, so everything is placed within 1 m of the listener (direction kept) and the loudness comes from here.
// o: { kind: "point" | "zone" | "route", e, n, h, r, route }   L: listener { e, n }
// returns { e, n, h, gain }  (world metres, gain 0..1)
export function place(o, L) {
  let a = [o.e, o.n], h = o.h || 0, gain, spread;
  if (o.kind === "zone") {          // all around you; fades over ZONE_FADE m outside the edge
    gain = fade(Math.hypot(o.e - L.e, o.n - L.n) - o.r, ZONE_FADE); spread = 0; h = 0;
  } else if (o.kind === "route") {  // r = half-width: inside it all around you, outside it comes from the nearest bit of route
    if (!(o.route?.length >= 2)) return { e: L.e, n: L.n, h: 0, gain: 0 };   // being drawn: silent until it has two corners
    a = nearest(o.route, L.e, L.n); h = 0;
    const d = Math.hypot(a[0] - L.e, a[1] - L.n);
    gain = fade(d - o.r, ROUTE_FADE); spread = Math.min(1, d / Math.max(o.r, 1));
  } else {                          // point: directional; full level within POINT_NEAR m, silent at r
    const d = Math.hypot(o.e - L.e, o.n - L.n, h);
    gain = fade(d - POINT_NEAR, Math.max(o.r - POINT_NEAR, 1)); spread = Math.min(1, d / 3);
  }
  const v = [a[0] - L.e, a[1] - L.n, h], len = Math.hypot(...v), k = len > 1e-6 ? spread / len : 0;
  return { e: L.e + v[0] * k, n: L.n + v[1] * k, h: v[2] * k, gain };
}

// One compass reading in degrees clockwise from north (iOS: webkitCompassHeading; Android: absolute alpha), or null.
// Call from a click: iOS only asks for motion permission inside a user gesture.
export async function compassOnce(ms = 1500) {
  if (typeof DeviceOrientationEvent === "undefined") return null;
  if (DeviceOrientationEvent.requestPermission) {
    try { if (await DeviceOrientationEvent.requestPermission() !== "granted") return null; } catch { return null; }
  }
  return new Promise((done) => {
    const stop = (v) => { clearTimeout(t); removeEventListener("deviceorientation", h); removeEventListener("deviceorientationabsolute", h); done(v); };
    const h = (e) => {
      const v = e.webkitCompassHeading ?? (e.absolute && e.alpha != null ? (360 - e.alpha) % 360 : null);
      if (v != null) stop(v);
    };
    const t = setTimeout(() => stop(null), ms);
    addEventListener("deviceorientation", h); addEventListener("deviceorientationabsolute", h);
  });
}
