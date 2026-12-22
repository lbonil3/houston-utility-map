// Houston utility map. Everything is drawn on one canvas from the files in data/.
// Sections: constants, state, loading, terrain, drawing, view control, picking, details card, input, search, start.
// The site report for a property lives in report.js; this file hands it the helpers it needs (see "start").
import { initReport, openReport, reportOpen } from './report.js';

// ---------- constants ----------
const LAT0 = 29.735;
const KX = Math.cos((LAT0 + 0.0175) * Math.PI / 180) * 111320 / 1e6, KY = 110860 / 1e6; // metres per data unit
const FT = 3.28084, SQFT = 10.7639, CELL = 120;      // CELL: spatial index cell, metres
const PIPES = ['water', 'sewer', 'storm'];
const MINOR = { water: /Service/, sewer: /^(Commercial|Residential)$/, storm: /Inlet Line|Driveway|Walkway|Trench/ };
const POINT_LAYER = { h: 'water', m: 'sewer', i: 'storm' };
const LOT_MIN = 0.42;                                 // px per metre at which lot lines appear
const MAX_S = 14;
const RAMP = {                                         // terrain tint, low ground to high ground
  light: [[0, '#56697c'], [0.3, '#93a6b5'], [0.55, '#bccad3'], [0.8, '#e0e6e8'], [1, '#fbf9f3']],
  dark: [[0, '#05080c'], [0.35, '#131d27'], [0.7, '#2b3b4a'], [1, '#586d82']],
};
const USE_NAMES = [[/^Res Improved/, 'Residential'], [/^Res Vacant/, 'Vacant residential lot'], [/Condo/, 'Condominium'],
  [/^Res\. Struct/, 'Residential conversion'], [/Open Space\/Retention/, 'Open space or detention'], [/^Mkt Value of NV/, 'Land with no assigned value']];

// ---------- state ----------
const $ = id => document.getElementById(id);
const app = $('app'), canvas = $('map'), ctx = canvas.getContext('2d');
const ov = document.createElement('canvas'), octx = ov.getContext('2d');   // vector overlay, re-used between frames
let W = 0, H = 0, DPR = 1, colors = {};
let feats = [], grid = new Map(), stamp = new Uint32Array(0), stampNo = 0;
let extent = { x0: 0, y0: -1, x1: 1, y1: 0 }, materials = {};
let view = { cx: 0, cy: 0, s: 0.1 }, minScale = 0.02;
let on = { water: true, sewer: true, storm: true, lots: true, terrain: true };
let opts = { contours: true, strength: 1 };
let hits = [], hitAt = 0, pin = null, probe = null, hover = null;
let streetIndex = [], addressIndex = [];
let contours = [];
let T = null, ev = null, tone = null, mips = [], terrainFade = 0, fadeT0 = 0;   // terrain grid, elevations, tint curve, styled images
let ready = false, raf = 0, dirty = true, ovView = null, lastOvAt = 0, wheelUntil = 0;
let ovCost = 0, lastFrameAt = 0, sampleNext = false;   // measured cost of a full vector redraw, in ms per frame
let anim = null, kin = null, coarse = matchMedia('(pointer: coarse)').matches;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const phone = () => matchMedia('(max-width: 720px)').matches;

// ---------- helpers ----------
const sx = x => (x - view.cx) * view.s + W / 2, sy = y => (y - view.cy) * view.s + H / 2;
const wx = px => (px - W / 2) / view.s + view.cx, wy = py => (py - H / 2) / view.s + view.cy;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const title = t => t ? t.toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase()).replace(/\b(Ne|Nw|Se|Sw|Ih|Us|Sh)\b/g, m => m.toUpperCase()) : t;
const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const theme = () => getComputedStyle(document.documentElement).getPropertyValue('--theme').trim() === 'dark' ? 'dark' : 'light';
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
function readColors() {
  const cs = getComputedStyle(document.documentElement);
  for (const n of ['map-bg', 'road', 'road-major', 'water', 'sewer', 'storm', 'select', 'label', 'ink', 'muted', 'panel']) colors[n] = cs.getPropertyValue('--' + n).trim();
  const stops = RAMP[theme()];
  document.documentElement.style.setProperty('--ramp', `linear-gradient(90deg, ${stops.map(([t, c]) => `${c} ${t * 100}%`).join(', ')})`);
}
function invalidate(redraw) { if (redraw) dirty = true; if (!raf) raf = requestAnimationFrame(frame); }
let loaded = 0;
function progress() { loaded++; const bar = $('loadbar'); bar.style.setProperty('--p', loaded / 4); if (loaded >= 4) bar.classList.add('done'); }

// ---------- loading ----------
async function getJSON(name) {
  const r = await fetch('data/' + name + '.json');
  if (!r.ok) throw new Error(name + ' ' + r.status);
  return r.json();
}
function addFeature(k, coords, rec, extra) {
  const n = coords.length / 2, pts = new Float32Array(coords.length);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = coords[2 * i] * KX, y = -coords[2 * i + 1] * KY;
    pts[2 * i] = x; pts[2 * i + 1] = y;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const f = Object.assign({ k, pts, rec, bb: [x0, y0, x1, y1] }, extra), id = feats.length;
  feats.push(f);
  for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++)
    for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
      const key = cx * 100000 + cy; let a = grid.get(key); if (!a) grid.set(key, a = []); a.push(id);
    }
  return f;
}
const seal = () => { stamp = new Uint32Array(feats.length); stampNo = 0; };
const sizeBucket = d => d == null ? 0 : d <= 8 ? 0 : d <= 16 ? 1 : d <= 36 ? 2 : 3;

async function loadCore() {
  const [meta, water, sewer, storm, points, streets] = await Promise.all(['meta', 'water', 'sewer', 'storm', 'points', 'streets'].map(getJSON));
  materials = meta.materials;
  const [lon0, lat0, lon1, lat1] = meta.bbox;
  extent = { x0: 0, y0: -(lat1 - lat0) * 1e6 * KY, x1: (lon1 - lon0) * 1e6 * KX, y1: 0 };
  const streetBox = new Map();
  for (const r of streets) {
    const f = addFeature('street', r[0], r, { cls: r[2] || 'LOCAL' });
    if (!r[1]) continue;
    const b = streetBox.get(r[1]);
    if (!b) streetBox.set(r[1], f.bb.slice());
    else { b[0] = Math.min(b[0], f.bb[0]); b[1] = Math.min(b[1], f.bb[1]); b[2] = Math.max(b[2], f.bb[2]); b[3] = Math.max(b[3], f.bb[3]); }
  }
  for (const [k, rows] of [['storm', storm], ['sewer', sewer], ['water', water]])
    for (const r of rows) if (r[0].length >= 4) addFeature(k, r[0], r, { minor: MINOR[k].test(r[1] || ''), wb: sizeBucket(r[2]) });
  for (const r of points) addFeature(POINT_LAYER[r[0]], [r[1], r[2]], r, { pt: r[0] });
  seal();
  streetIndex = [...streetBox].map(([name, bb]) => ({ t: name, kind: 'Street', bb })).sort((a, b) => a.t.localeCompare(b.t));
}
async function loadLots() {
  const rows = await getJSON('lots');
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], f = addFeature('lot', r[0], r, { li: i });      // li: row number, which report.js uses to find the lot's extra facts
    if (r[2]) { const m = r[2].match(/^(\d+)\s+(.+)$/); list.push({ t: r[2], kind: 'Address', f, num: m ? +m[1] : null, st: m ? m[2] : r[2] }); }
  }
  seal();
  addressIndex = list.sort((a, b) => a.t.localeCompare(b.t, 'en', { numeric: true }));
}
async function loadContours() {
  const rows = await getJSON('contours');
  contours = rows.map(([lv, c]) => {
    const pts = new Float32Array(c.length); let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < c.length; i += 2) {
      const x = c[i] * KX, y = -c[i + 1] * KY; pts[i] = x; pts[i + 1] = y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    return { lv, pts, bb: [x0, y0, x1, y1] };
  });
}

// ---------- terrain ----------
async function loadTerrain() {
  const info = await getJSON('terrain');
  const blob = await (await fetch('data/elevation.png')).blob(), n = info.width * info.height;
  // The heights are packed into the picture's red and green channels. A browser that adjusts colors while
  // decoding would silently change them, so each way of decoding is checked against a sum made at build time.
  const ways = [
    () => createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }),
    async () => { const im = new Image(); im.src = URL.createObjectURL(blob); await im.decode(); return im; },
  ];
  let grid16 = null, max = 0;
  for (const way of ways) {
    try {
      const img = await way(), c = document.createElement('canvas'); c.width = info.width; c.height = info.height;
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
      const px = g.getImageData(0, 0, info.width, info.height).data, out = new Uint16Array(n); let sum = 0, top = 0;
      for (let i = 0, j = 0; i < n; i++, j += 4) { const v = (px[j] << 8) | px[j + 1]; out[i] = v; sum = (sum + v) >>> 0; if (v > top) top = v; }
      if (sum === info.check) { grid16 = out; max = top; break; }
      console.warn('Elevation picture decoded with altered values; trying another way.');
    } catch (err) { console.warn(err); }
  }
  if (!grid16) throw new Error('This browser changed the elevation values while decoding them, so the terrain is switched off.');
  // tint curve: part straight stretch, part histogram equalisation, so flat Houston still shows its gentle slopes
  const hist = new Uint32Array(max + 1); for (let i = 0; i < n; i++) hist[grid16[i]]++;
  const curve = new Float32Array(max + 1); let run = 0;
  for (let v = 0; v <= max; v++) {
    run += hist[v];
    const ft = v * info.step - info.offset, lin = clamp((ft - info.low) / (info.high - info.low), 0, 1);
    curve[v] = 0.45 * lin + 0.55 * run / n;
  }
  T = info; ev = grid16; tone = curve;
  styleTerrain();
  $('ground').hidden = !on.terrain;
  buildTicks();
  fadeT0 = performance.now(); terrainFade = reduceMotion ? 1 : 0;
}
const rawOf = ft => clamp(Math.round((ft + T.offset) / T.step), 0, tone.length - 1);
const toneOf = ft => tone[rawOf(ft)];
function ftAtTone(t) { let lo = rawOf(T.min), hi = tone.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (tone[m] < t) lo = m + 1; else hi = m; } return lo * T.step - T.offset; }
function styleTerrain() {
  const GW = T.width, GH = T.height, stops = RAMP[theme()], dark = theme() === 'dark';
  const lut = new Uint8Array(tone.length * 3);
  for (let v = 0; v < tone.length; v++) {
    const t = tone[v]; let k = 1; while (k < stops.length - 1 && stops[k][0] < t) k++;
    const [t0, c0] = stops[k - 1], [t1, c1] = stops[k], a = hex(c0), b = hex(c1), u = clamp((t - t0) / (t1 - t0), 0, 1);
    for (let j = 0; j < 3; j++) lut[v * 3 + j] = a[j] + (b[j] - a[j]) * u;
  }
  const cw = (extent.x1 - extent.x0) / GW, ch = (extent.y1 - extent.y0) / GH;
  const kx = T.step * 0.3048 / (2 * cw) * 6, ky = T.step * 0.3048 / (2 * ch) * 6, gain = dark ? 1.7 : 1.25;   // relief exaggerated 6 times
  const full = document.createElement('canvas'); full.width = GW; full.height = GH;
  const g = full.getContext('2d'), img = g.createImageData(GW, GH), d = img.data;
  for (let y = 0, i = 0; y < GH; y++) {
    const up = y > 0 ? -GW : 0, dn = y < GH - 1 ? GW : 0;
    for (let x = 0; x < GW; x++, i++) {
      const nx = -(ev[i + (x < GW - 1 ? 1 : 0)] - ev[i - (x > 0 ? 1 : 0)]) * kx, ny = -(ev[i + dn] - ev[i + up]) * ky;
      const sh = (-0.5 * nx - 0.5 * ny + 0.7071) / Math.sqrt(nx * nx + ny * ny + 1) - 0.7071;   // light from the north-west
      const m = clamp(1 + gain * sh, 0.45, 1.5), v = ev[i] * 3, o = i * 4;
      d[o] = lut[v] * m; d[o + 1] = lut[v + 1] * m; d[o + 2] = lut[v + 2] * m; d[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  mips = [full];
  for (let k = 0; k < 3; k++) {            // smaller copies, so the shading does not shimmer when zoomed out
    const src = mips[k], c = document.createElement('canvas'); c.width = Math.ceil(src.width / 2); c.height = Math.ceil(src.height / 2);
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); mips.push(c);
  }
}
function elevAt(x, y) {
  if (!ev) return null;
  const GW = T.width, GH = T.height;
  const gx = (x - extent.x0) / (extent.x1 - extent.x0) * GW - 0.5, gy = (y - extent.y0) / (extent.y1 - extent.y0) * GH - 0.5;
  if (gx < 0 || gy < 0 || gx > GW - 1 || gy > GH - 1) return null;
  const x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(GW - 1, x0 + 1), y1 = Math.min(GH - 1, y0 + 1), fx = gx - x0, fy = gy - y0;
  const a = ev[y0 * GW + x0], b = ev[y0 * GW + x1], c = ev[y1 * GW + x0], d = ev[y1 * GW + x1];
  return ((a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy) * T.step - T.offset;
}
function buildTicks() {
  if (!T) return;
  $('ramp-ticks').innerHTML = [0, 1 / 3, 2 / 3, 1].map((t, i) => `<span style="left:${t * 100}%">${Math.round(ftAtTone(t))}${i === 3 ? ' ft' : ''}</span>`).join('');
}
function inRing(p, x, y) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], yi = p[i + 1], xj = p[j], yj = p[j + 1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function ringArea(p) { let a = 0; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) a += p[j] * p[i + 1] - p[i] * p[j + 1]; return Math.abs(a) / 2; }
function lotStats(f) {
  if (f.stats || !ev) return f.stats || null;
  const GW = T.width, GH = T.height, cw = (extent.x1 - extent.x0) / GW, ch = (extent.y1 - extent.y0) / GH;
  const c0 = clamp(Math.floor((f.bb[0] - extent.x0) / cw), 0, GW - 1), c1 = clamp(Math.floor((f.bb[2] - extent.x0) / cw), 0, GW - 1);
  const r0 = clamp(Math.floor((f.bb[1] - extent.y0) / ch), 0, GH - 1), r1 = clamp(Math.floor((f.bb[3] - extent.y0) / ch), 0, GH - 1);
  const step = Math.max(1, Math.ceil(Math.sqrt((c1 - c0 + 1) * (r1 - r0 + 1) / 60000)));
  let n = 0, sum = 0, min = Infinity, max = -Infinity, lo = null, hi = null;
  for (let r = r0; r <= r1; r += step) for (let c = c0; c <= c1; c += step) {
    const x = extent.x0 + (c + 0.5) * cw, y = extent.y0 + (r + 0.5) * ch;
    if (!inRing(f.pts, x, y)) continue;
    const z = ev[r * GW + c] * T.step - T.offset; n++; sum += z;
    if (z < min) { min = z; lo = { x, y }; } if (z > max) { max = z; hi = { x, y }; }
  }
  if (!n) {                                 // lot smaller than one terrain cell: read its middle
    const x = (f.bb[0] + f.bb[2]) / 2, y = (f.bb[1] + f.bb[3]) / 2, z = elevAt(x, y);
    if (z == null) return null;
    return f.stats = { n: 1, mean: z, min: z, max: z, lo: null, hi: null };
  }
  return f.stats = { n, mean: sum / n, min, max, lo, hi };
}
function profile(f) {
  if (f.prof || !ev) return f.prof || null;
  const p = f.pts, seg = []; let len = 0;
  for (let i = 0; i + 3 < p.length; i += 2) { const l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); seg.push(l); len += l; }
  if (len < 1) return null;
  const n = clamp(Math.round(len / 2), 12, 90), out = [];
  for (let k = 0; k <= n; k++) {
    let d = len * k / n, i = 0; while (i < seg.length - 1 && d > seg[i]) { d -= seg[i]; i++; }
    const u = seg[i] ? clamp(d / seg[i], 0, 1) : 0, x = p[2 * i] + (p[2 * i + 2] - p[2 * i]) * u, y = p[2 * i + 1] + (p[2 * i + 3] - p[2 * i + 1]) * u, z = elevAt(x, y);
    if (z == null) return null;
    out.push({ d: len * k / n * FT, z, x, y });
  }
  return f.prof = out;
}

// ---------- drawing ----------
function visible() {
  const out = [], n = ++stampNo;
  const c0 = Math.floor(wx(0) / CELL), c1 = Math.floor(wx(W) / CELL), r0 = Math.floor(wy(0) / CELL), r1 = Math.floor(wy(H) / CELL);
  for (let cx = c0; cx <= c1; cx++) for (let cy = r0; cy <= r1; cy++) {
    const a = grid.get(cx * 100000 + cy); if (!a) continue;
    for (const id of a) if (stamp[id] !== n) { stamp[id] = n; out.push(feats[id]); }
  }
  return out;
}
function near(x0, y0, x1, y1) {            // everything whose index cells touch a box, in map metres
  const out = [], n = ++stampNo;
  for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
    const a = grid.get(cx * 100000 + cy); if (!a) continue;
    for (const id of a) if (stamp[id] !== n) { stamp[id] = n; out.push(feats[id]); }
  }
  return out;
}
const showMinor = () => view.s >= 0.35, showPoints = () => view.s >= 0.8, showLots = () => on.lots && view.s >= LOT_MIN;
function shown(f) {
  if (f.k === 'street' || f.k === 'lot' || !on[f.k]) return false;
  if (f.pt) return showPoints();
  return !f.minor || showMinor();
}
function trace(g, f, close) {
  const p = f.pts; g.moveTo(sx(p[0]), sy(p[1]));
  for (let i = 2; i < p.length; i += 2) g.lineTo(sx(p[i]), sy(p[i + 1]));
  if (close) g.closePath();
}
function strokeSet(g, list, color, width, dash, alpha, close) {
  if (!list.length) return;
  g.beginPath(); for (const f of list) trace(g, f, close);
  g.strokeStyle = color; g.lineWidth = width; g.globalAlpha = alpha == null ? 1 : alpha; g.setLineDash(dash || []); g.stroke();
  g.setLineDash([]); g.globalAlpha = 1;
}
function labelAlong(g, p, text, used, key) {
  let best = -1, bl = 0;
  for (let i = 0; i + 3 < p.length; i += 2) {
    const mx = sx((p[i] + p[i + 2]) / 2), my = sy((p[i + 1] + p[i + 3]) / 2);
    if (mx < 20 || mx > W - 20 || my < 20 || my > H - 20) continue;
    const l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); if (l > bl) { bl = l; best = i; }
  }
  if (best < 0) return;
  const mx = sx((p[best] + p[best + 2]) / 2), my = sy((p[best + 1] + p[best + 3]) / 2);
  const k1 = key + '|' + Math.floor(mx / 280) + '|' + Math.floor(my / 280), k2 = Math.floor(mx / 64) + ':' + Math.floor(my / 24);
  if (used.has(k1) || used.has(k2)) return; used.add(k1); used.add(k2);
  let ang = Math.atan2(p[best + 3] - p[best + 1], p[best + 2] - p[best]);
  if (ang > Math.PI / 2) ang -= Math.PI; else if (ang < -Math.PI / 2) ang += Math.PI;
  g.save(); g.translate(mx, my); g.rotate(ang); g.strokeText(text, 0, 0); g.fillText(text, 0, 0); g.restore();
}
function renderOverlay(now) {
  const g = octx, s = view.s, terrainOn = on.terrain && mips.length;
  g.setTransform(DPR, 0, 0, DPR, 0, 0); g.clearRect(0, 0, W, H);
  g.lineCap = 'round'; g.lineJoin = 'round';
  const vis = visible(), used = new Set();

  // contour lines
  const drawContours = terrainOn && opts.contours && contours.length && s >= 0.07;
  if (drawContours) {
    const minor = [], index = [], every = s < 0.16 ? 10 : 5;
    for (const c of contours) {
      if (c.bb[2] < wx(0) || c.bb[0] > wx(W) || c.bb[3] < wy(0) || c.bb[1] > wy(H)) continue;
      if (c.lv % every === 0) index.push(c); else if (s >= 0.45 && c.lv % 5 !== 0) minor.push(c); else if (s >= 0.16 && c.lv % 5 === 0) index.push(c);
    }
    strokeSet(g, minor, colors.ink, 0.7, null, 0.16);
    strokeSet(g, index, colors.ink, 1.1, null, 0.36);
  }

  // lot lines
  if (showLots()) strokeSet(g, vis.filter(f => f.k === 'lot'), colors.ink, 0.8, null, 0.3, true);

  // streets, as a quiet base map (a thin veil when the terrain is on, so the ground shows through)
  const roads = { minor: [], major: [], fwy: [] };
  for (const f of vis) if (f.k === 'street') roads[/FREEWAY|HIGHWAY/.test(f.cls) ? 'fwy' : f.cls === 'MAJOR' ? 'major' : 'minor'].push(f);
  const veil = terrainOn ? 0.42 * opts.strength + (1 - opts.strength) : 1;
  strokeSet(g, roads.minor, colors.road, Math.max(0.7, 8 * s), null, veil);
  strokeSet(g, roads.major, colors.road, Math.max(1.6, 14 * s), null, veil);
  strokeSet(g, roads.fwy, colors['road-major'], Math.max(2.4, 22 * s), null, Math.min(1, veil + 0.15));

  // edge of the sample area
  g.strokeStyle = colors.muted; g.lineWidth = 1; g.setLineDash([6, 5]);
  g.strokeRect(sx(extent.x0), sy(extent.y0), (extent.x1 - extent.x0) * s, (extent.y1 - extent.y0) * s); g.setLineDash([]);
  g.fillStyle = colors.muted; g.font = '500 12px Barlow, sans-serif'; g.textBaseline = 'bottom'; g.textAlign = 'left';
  g.fillText('Edge of sample area', sx(extent.x0) + 4, sy(extent.y0) - 4);

  // pipes: storm under sewer under water, each with a thin casing so it stays readable on the terrain
  const boost = clamp(0.45 + s * 1.1, 0.6, 1.9), widths = [1.2, 1.9, 2.8, 3.9].map(w => w * boost);
  for (const k of ['storm', 'sewer', 'water']) {
    if (!on[k]) continue;
    const sets = [[], [], [], []], minor = [];
    for (const f of vis) if (f.k === k && !f.pt) { if (f.minor) { if (showMinor()) minor.push(f); } else sets[f.wb].push(f); }
    const dash = k === 'storm' && s >= 0.25 ? [7 * boost, 4 * boost] : null;
    strokeSet(g, minor, colors[k], 0.9 * boost, dash, 0.7);
    if (s >= 0.3) sets.forEach((set, i) => strokeSet(g, set, colors['map-bg'], widths[i] + 2, null, 0.75));
    sets.forEach((set, i) => strokeSet(g, set, colors[k], widths[i], dash));
  }

  // hydrants (filled), manholes (rings), inlets (squares)
  if (showPoints()) {
    const r = clamp(s * 2.2, 2.6, 6);
    for (const f of vis) {
      if (!f.pt || !on[f.k]) continue;
      const x = sx(f.pts[0]), y = sy(f.pts[1]);
      g.beginPath();
      if (f.pt === 'i') g.rect(x - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7); else g.arc(x, y, r, 0, 6.2832);
      if (f.pt === 'h') { g.fillStyle = colors.water; g.fill(); g.strokeStyle = colors.panel; g.lineWidth = 1.4; g.stroke(); }
      else { g.fillStyle = colors.panel; g.fill(); g.strokeStyle = colors[f.k]; g.lineWidth = 1.7; g.stroke(); }
    }
  }

  // labels: street names first, then contour heights where there is room
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.strokeStyle = colors['map-bg']; g.lineJoin = 'round';
  if (s >= 0.3) {
    g.font = `600 ${s >= 1 ? 12.5 : 11.5}px Barlow, sans-serif`; g.lineWidth = 3.5; g.fillStyle = colors.label;
    for (const f of vis) {
      if (f.k !== 'street' || !f.rec[1] || f.cls === 'RAMP') continue;
      const text = title(f.rec[1]);
      if ((f.bb[2] - f.bb[0] + f.bb[3] - f.bb[1]) * s < g.measureText(text).width * 0.7) continue;
      labelAlong(g, f.pts, text, used, f.rec[1]);
    }
  }
  if (drawContours && s >= 0.45) {
    g.font = '500 10.5px "IBM Plex Mono", monospace'; g.lineWidth = 3; g.fillStyle = colors.muted;
    for (const c of contours) {
      if (c.lv % 5 || c.bb[2] < wx(0) || c.bb[0] > wx(W) || c.bb[3] < wy(0) || c.bb[1] > wy(H)) continue;
      labelAlong(g, c.pts, String(c.lv), used, 'c' + c.lv);
    }
  }
  ovView = { cx: view.cx, cy: view.cy, s: view.s }; dirty = false; lastOvAt = now;
}
function drawTerrain() {
  if (!mips.length || !on.terrain) return;
  const GW = T.width, GH = T.height, cw = (extent.x1 - extent.x0) / GW, ch = (extent.y1 - extent.y0) / GH;
  const u0 = clamp(Math.floor((wx(0) - extent.x0) / cw), 0, GW), u1 = clamp(Math.ceil((wx(W) - extent.x0) / cw), 0, GW);
  const v0 = clamp(Math.floor((wy(0) - extent.y0) / ch), 0, GH), v1 = clamp(Math.ceil((wy(H) - extent.y0) / ch), 0, GH);
  if (u1 <= u0 || v1 <= v0) return;
  const pxPerCell = cw * view.s * DPR, level = pxPerCell >= 0.75 ? 0 : pxPerCell >= 0.38 ? 1 : pxPerCell >= 0.19 ? 2 : 3, k = 1 << level, src = mips[level];
  ctx.globalAlpha = opts.strength * terrainFade;
  ctx.drawImage(src, u0 / k, v0 / k, Math.min(src.width - u0 / k, (u1 - u0) / k), Math.min(src.height - v0 / k, (v1 - v0) / k),
    sx(extent.x0 + u0 * cw), sy(extent.y0 + v0 * ch), (u1 - u0) * cw * view.s, (v1 - v0) * ch * view.s);
  ctx.globalAlpha = 1;
}
function badge(x, y, text) {      // small ink label with a light edge, used for A/B ends and low/high marks
  ctx.font = '600 11px "IBM Plex Mono", monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const w = ctx.measureText(text).width + 10;
  ctx.fillStyle = colors.ink; ctx.strokeStyle = colors.panel; ctx.lineWidth = 1.5;
  ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x - w / 2, y - 9, w, 18, 6); else ctx.rect(x - w / 2, y - 9, w, 18); ctx.fill(); ctx.stroke();
  ctx.fillStyle = colors.panel; ctx.fillText(text, x, y + 0.5);
}
function dot(x, y, r) { ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fillStyle = colors.ink; ctx.fill(); ctx.strokeStyle = colors.panel; ctx.lineWidth = 2; ctx.stroke(); }
function focus() {              // the part of the map not covered by the search bar or the details card
  const open = $('card').classList.contains('open'), ph = phone();
  const top = ph ? 104 : 0, bottom = ph && open ? $('card').offsetHeight : 0, right = !ph && open ? 376 : 0;
  const h = Math.max(120, H - top - bottom), w = Math.max(160, W - right);
  return { x: w / 2, y: top + h / 2, w, h };
}
const focusY = () => focus().y;
function compose() {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.fillStyle = colors['map-bg']; ctx.fillRect(0, 0, W, H);
  drawTerrain();
  if (ovView) {
    const k = view.s / ovView.s;
    ctx.drawImage(ov, W / 2 - k * W / 2 + (ovView.cx - view.cx) * view.s, H / 2 - k * H / 2 + (ovView.cy - view.cy) * view.s, W * k, H * k);
  }
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const sel = hits[hitAt];
  if (sel) {
    if (sel.k === 'spot') { dot(sx(sel.x), sy(sel.y), 5); }
    else if (sel.k === 'lot') {
      ctx.beginPath(); trace(ctx, sel, true); ctx.fillStyle = colors.select; ctx.globalAlpha = 0.3; ctx.fill(); ctx.globalAlpha = 1;
      ctx.strokeStyle = colors.panel; ctx.lineWidth = 4.5; ctx.stroke(); ctx.strokeStyle = colors.ink; ctx.lineWidth = 2; ctx.stroke();
      const st = sel.stats;
      if (st && st.lo && st.max - st.min >= 0.3 && Math.hypot(st.lo.x - st.hi.x, st.lo.y - st.hi.y) * view.s > 96) {
        dot(sx(st.lo.x), sy(st.lo.y), 3.5); badge(sx(st.lo.x), sy(st.lo.y) + 17, 'low ' + st.min.toFixed(1));
        dot(sx(st.hi.x), sy(st.hi.y), 3.5); badge(sx(st.hi.x), sy(st.hi.y) - 17, 'high ' + st.max.toFixed(1));
      }
    } else if (sel.pt) {
      ctx.beginPath(); ctx.arc(sx(sel.pts[0]), sy(sel.pts[1]), 12, 0, 6.2832);
      ctx.strokeStyle = colors.select; ctx.lineWidth = 6; ctx.globalAlpha = 0.7; ctx.stroke(); ctx.globalAlpha = 1; ctx.strokeStyle = colors.ink; ctx.lineWidth = 2; ctx.stroke();
    } else {
      ctx.beginPath(); trace(ctx, sel); ctx.strokeStyle = colors.select; ctx.lineWidth = 12; ctx.globalAlpha = 0.6; ctx.stroke(); ctx.globalAlpha = 1;
      ctx.strokeStyle = colors.ink; ctx.lineWidth = 2.5; ctx.stroke();
      const p = sel.pts, ax = sx(p[0]), ay = sy(p[1]), bx = sx(p[p.length - 2]), by = sy(p[p.length - 1]);
      if (Math.hypot(ax - bx, ay - by) > 48) { badge(ax, ay, 'A'); badge(bx, by, 'B'); } else { dot(ax, ay, 4); dot(bx, by, 4); }
    }
  }
  if (probe) dot(sx(probe.x), sy(probe.y), 5.5);
  if (pin) {
    const x = sx(pin.x), y = sy(pin.y);
    ctx.fillStyle = colors.ink; ctx.strokeStyle = colors.panel; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.bezierCurveTo(x - 14, y - 16, x - 10, y - 30, x, y - 30); ctx.bezierCurveTo(x + 10, y - 30, x + 14, y - 16, x, y); ctx.fill(); ctx.stroke();
    ctx.fillStyle = colors.panel; ctx.beginPath(); ctx.arc(x, y - 19, 4, 0, 6.2832); ctx.fill();
  }
  // ground readout: under the pointer on a computer, under the crosshair on a phone
  if (T && on.terrain) {
    const fc = focus(), useHover = hover && !coarse, px = useHover ? hover.x : fc.x, py = useHover ? hover.y : fc.y;
    if (!useHover && !(sel && (phone() || coveredBy(sel, px, py)))) {
      for (const [col, lw] of [[colors.panel, 4], [colors.ink, 1.6]]) {
        ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.beginPath(); ctx.arc(px, py, 8, 0, 6.2832);
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.moveTo(px + dx * 8, py + dy * 8); ctx.lineTo(px + dx * 14, py + dy * 14); }
        ctx.stroke();
      }
    }
    const z = elevAt(wx(px), wy(py)), txt = z == null ? '–' : z.toFixed(1);
    if ($('ground-val').textContent !== txt) $('ground-val').textContent = txt;
    const where = useHover ? 'under pointer' : 'at crosshair';
    if ($('ground-where').textContent !== where) $('ground-where').textContent = where;
    $('ramp-mark').style.left = (z == null ? 0 : toneOf(z) * 100) + '%';
    $('ramp-mark').style.opacity = z == null ? 0 : 1;
  }
  const maxFt = 110 / view.s * FT, steps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5280, 10560];
  let ft = steps[0]; for (const v of steps) if (v <= maxFt) ft = v;
  const label = ft >= 5280 ? (ft / 5280) + ' mi' : ft.toLocaleString() + ' ft', sc = $('scale');
  if (sc.firstElementChild.textContent !== label) sc.firstElementChild.textContent = label;
  sc.lastElementChild.style.width = (ft / FT * view.s) + 'px';
}
function coveredBy(f, px, py) {   // is the crosshair sitting on the selected thing?
  if (f.k === 'spot') return Math.hypot(sx(f.x) - px, sy(f.y) - py) < 26;
  return px > sx(f.bb[0]) - 22 && px < sx(f.bb[2]) + 22 && py > sy(f.bb[1]) - 22 && py < sy(f.bb[3]) + 22 && (f.bb[2] - f.bb[0] + f.bb[3] - f.bb[1]) * view.s < 260;
}
function frame(now) {
  raf = 0;
  if (!ready) return;
  // Browsers draw canvas vectors lazily, so timing the drawing code says little. The gap to the next frame is the honest measure.
  const gap = now - lastFrameAt; lastFrameAt = now;
  if (sampleNext && gap < 400) ovCost = ovCost ? ovCost * 0.6 + gap * 0.4 : gap;
  sampleNext = false;
  let moving = false;
  if (anim) {
    const t = clamp((now - anim.t0) / anim.dur, 0, 1), e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    view.s = anim.from.s * Math.pow(anim.to.s / anim.from.s, e);
    view.cx = anim.from.cx + (anim.to.cx - anim.from.cx) * e; view.cy = anim.from.cy + (anim.to.cy - anim.from.cy) * e;
    if (t >= 1) anim = null; else moving = true;
  } else if (kin) {
    const dt = Math.min(48, now - kin.t); kin.t = now;
    view.cx -= kin.vx * dt / view.s; view.cy -= kin.vy * dt / view.s;
    const decay = Math.exp(-dt / 300); kin.vx *= decay; kin.vy *= decay;
    const bx = view.cx, by = view.cy; clampView();
    if (Math.hypot(kin.vx, kin.vy) < 0.03 || bx !== view.cx || by !== view.cy) kin = null; else moving = true;
  }
  if (terrainFade < 1 && T) { terrainFade = clamp((now - fadeT0) / 500, 0, 1); if (terrainFade < 1) moving = true; }
  let stale = dirty || !ovView || ovView.cx !== view.cx || ovView.cy !== view.cy || ovView.s !== view.s;
  if (stale) {
    const busy = moving || ptrs.size > 0 || wheelUntil > now;
    if (!busy || ovCost < 24 || now - lastOvAt > Math.max(120, ovCost * 3)) { renderOverlay(now); stale = false; sampleNext = busy; }
  }
  compose();
  if (moving || stale || sampleNext) invalidate();
}

// ---------- view control ----------
function clampView() {
  view.s = clamp(view.s, minScale, MAX_S);
  view.cx = clamp(view.cx, extent.x0, extent.x1); view.cy = clamp(view.cy, extent.y0, extent.y1);
}
function flyTo(to, ms) {
  kin = null;
  to.s = clamp(to.s, minScale, MAX_S); to.cx = clamp(to.cx, extent.x0, extent.x1); to.cy = clamp(to.cy, extent.y0, extent.y1);
  if (reduceMotion || ms === 0) { view = to; anim = null; } else anim = { from: { ...view }, to, t0: performance.now(), dur: ms || 480 };
  invalidate();
}
function zoomAt(px, py, factor, smooth) {
  const x = wx(px), y = wy(py), s = clamp((anim ? anim.to.s : view.s) * factor, minScale, MAX_S);
  const to = { s, cx: x - (px - W / 2) / s, cy: y - (py - H / 2) / s };
  if (smooth) flyTo(to, 260); else { anim = null; view = to; clampView(); invalidate(); }
}
function fitBox(bb, pad, maxS, ms) {
  const fc = focus(), w = Math.max(30, bb[2] - bb[0]), h = Math.max(30, bb[3] - bb[1]);
  pad = Math.min(pad, fc.w * 0.18, fc.h * 0.18);          // a small free area gets a small margin
  const s = clamp(Math.min(maxS || MAX_S, (fc.w - pad * 2) / w, (fc.h - pad * 2) / h), minScale, MAX_S);
  flyTo({ s, cx: (bb[0] + bb[2]) / 2 + (W / 2 - fc.x) / s, cy: (bb[1] + bb[3]) / 2 + (H / 2 - fc.y) / s }, ms);
}
const fitAll = ms => fitBox([extent.x0, extent.y0, extent.x1, extent.y1], 12, MAX_S, ms);
function resize() {
  const r = canvas.getBoundingClientRect(); W = r.width; H = r.height; DPR = Math.min(2.5, window.devicePixelRatio || 1);
  canvas.width = ov.width = Math.round(W * DPR); canvas.height = ov.height = Math.round(H * DPR);
  minScale = Math.min(W / (extent.x1 - extent.x0), H / (extent.y1 - extent.y0)) * 0.7;
  clampView(); ovView = null; invalidate(true);
}

// ---------- picking ----------
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function pick(px, py, loose) {
  const tol = (loose ? 18 : 9) / view.s, x = wx(px), y = wy(py), found = [], n = ++stampNo;
  let lot = null, lotArea = Infinity;
  for (let cx = Math.floor((x - tol) / CELL); cx <= Math.floor((x + tol) / CELL); cx++)
    for (let cy = Math.floor((y - tol) / CELL); cy <= Math.floor((y + tol) / CELL); cy++) {
      const a = grid.get(cx * 100000 + cy); if (!a) continue;
      for (const id of a) {
        if (stamp[id] === n) continue; stamp[id] = n;
        const f = feats[id];
        if (f.k === 'lot') {
          if (showLots() && x >= f.bb[0] && x <= f.bb[2] && y >= f.bb[1] && y <= f.bb[3] && inRing(f.pts, x, y)) {
            const ar = f.area || (f.area = ringArea(f.pts)); if (ar < lotArea) { lot = f; lotArea = ar; }
          }
          continue;
        }
        if (!shown(f)) continue;
        let d = Infinity; const p = f.pts;
        if (f.pt) d = Math.hypot(x - p[0], y - p[1]) * 0.6;   // points win ties with the lines under them
        else for (let i = 0; i + 3 < p.length; i += 2) d = Math.min(d, segDist(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]));
        if (d <= tol) found.push([d, f]);
      }
    }
  found.sort((a, b) => a[0] - b[0]);
  const list = found.slice(0, 11).map(a => a[1]);
  if (lot) list.push(lot);
  if (!list.length && T && on.terrain) { const z = elevAt(x, y); if (z != null) list.push({ k: 'spot', x, y, z }); }
  return list;
}

// ---------- details card ----------
const inches = v => v == null ? null : v + '″';
const matName = c => c == null || c === 'UNK' ? null : (materials[c] && materials[c] !== c ? `${materials[c]} (${c})` : c);
const matCode = c => c == null || c === 'UNK' ? null : c.length > 6 ? materials[c] || c : c;
const lengthM = f => { let m = 0; const p = f.pts; for (let i = 0; i + 3 < p.length; i += 2) m += Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); return m; };
const feet = v => v == null ? null : v.toFixed(1) + ' ft';
const useName = u => { if (!u) return null; for (const [re, name] of USE_NAMES) if (re.test(u)) return name; return u; };
const cap = t => t.replace(/^./, c => c.toUpperCase());
function lonLat(x, y) { return [(-95.40 + x / KX / 1e6), (LAT0 - y / KY / 1e6)]; }
function groundRow(f) { const z = elevAt(f.pts[0], f.pts[1]); return ['Ground here', feet(z), true]; }
function describe(f) {
  const r = f.rec;
  if (f.k === 'spot') {
    const [lon, lat] = lonLat(f.x, f.y);
    return { tag: 'Ground', c: 'var(--ink)', name: f.z.toFixed(1) + ' ft', where: 'Bare ground elevation at this spot, above NAVD88', tiles: [],
      rows: [['Latitude', lat.toFixed(5), true], ['Longitude', lon.toFixed(5), true]] };
  }
  if (f.k === 'lot') {
    const st = lotStats(f), area = (f.area || (f.area = ringArea(f.pts))) * SQFT;
    const sub = [useName(r[3]), r[4] ? 'built ' + r[4] : null, r[5] > 1 ? r[5] + ' tax accounts' : null].filter(Boolean).join(' · ');
    return { tag: 'Property', c: 'var(--ink)', name: r[2] ? title(r[2]) : 'Lot with no address', where: sub || 'Property lot', lot: st,
      tiles: st ? [['Average', st.mean.toFixed(1), 'ft'], ['Lowest', st.min.toFixed(1), 'ft'], ['Highest', st.max.toFixed(1), 'ft']] : [],
      rows: [['Fall across lot', st ? (st.max - st.min).toFixed(1) + ' ft' : null, true],
        ['Lot size', `${Math.round(area).toLocaleString()} sq ft` + (area >= 21780 ? ` (${(area / 43560).toFixed(2)} ac)` : ''), true],
        ['Land use', useName(r[3])], ['Year built', r[4], true], ['HCAD account', r[1], true]].filter(x => x[0] !== 'HCAD account' || r[1]) };
  }
  if (f.pt === 'h') return { tag: 'Water', c: 'var(--water)', name: r[3] || 'Hydrant', where: r[4] && 'Near ' + title(r[4]),
    tiles: [['Lead', r[7], '″'], ['Barrel', r[8], '″'], ['Installed', r[5]]], rows: [groundRow(f), ['Plan number', r[6], true]] };
  if (f.pt === 'm') return { tag: 'Sewer', c: 'var(--sewer)', name: 'Sewer ' + (r[3] || 'manhole').toLowerCase(), where: r[4] && 'Near ' + title(r[4]),
    tiles: [['Number', r[7]], ['Material', matCode(r[8])], ['Installed', r[5]]], rows: [groundRow(f), ['Material', matName(r[8])], ['Plan number', r[6], true]] };
  if (f.pt === 'i') return { tag: 'Storm', c: 'var(--storm)', name: 'Storm inlet' + (r[3] && r[3] !== 'Other' ? ', type ' + r[3].replace(' Inlet', '') : ''), where: r[4] && 'Near ' + title(r[4]),
    tiles: [['Type', r[3] && r[3] !== 'Other' ? r[3].replace(' Inlet', '') : null], ['Depth', r[7], 'ft'], ['Installed', r[5]]],
    rows: [groundRow(f), ['Plan number', r[6], true], ['Owner', r[8] || 'City of Houston']] };
  const len = Math.round(lengthM(f) * FT).toLocaleString() + ' ft';
  if (f.k === 'water') return { tag: 'Water', c: 'var(--water)', line: true, name: `${r[2] != null ? r[2] + '″ ' : ''}${(r[1] || 'water line').toLowerCase()}`, where: r[5] && 'Near ' + title(r[5]),
    tiles: [['Size', r[2], '″'], ['Material', matCode(r[3])], ['Installed', r[4]]],
    rows: [['Material', matName(r[3])], ['Plan number', r[6], true], ['Mapped length', len, true], ['Owner', r[7] || 'City of Houston']] };
  if (f.k === 'sewer') return { tag: 'Sewer', c: 'var(--sewer)', line: true, name: `${r[2] != null ? r[2] + '″ ' : ''}${(r[1] || 'sewer line').toLowerCase().replace('collector gravity main', 'sewer gravity main')}`, where: r[5] && 'Near ' + title(r[5]),
    tiles: [['Size', r[2], '″'], ['Material', matCode(r[3])], ['Installed', r[4]]],
    rows: [['Material', matName(r[3])], ['Relined', r[10] ? r[10] + (r[11] ? ', ' + r[11] : '') : null], ['Plan number', r[6], true],
      ['Upstream invert', feet(r[8]), true], ['Downstream invert', feet(r[9]), true], ['Mapped length', len, true], ['Owner', r[7] || 'City of Houston']].filter(x => x[0] !== 'Relined' || x[1]) };
  const box = r[3] && r[4] !== 'Round', size = r[2] == null ? null : box ? `${r[2]}″ × ${r[3]}″` : r[2] + '″';
  return { tag: 'Storm', c: 'var(--storm)', line: true, name: `${size ? size + ' ' : ''}storm ${(r[1] || 'line').toLowerCase()}`, where: r[7] && 'Near ' + title(r[7]),
    tiles: [['Size', box ? `${r[2]}×${r[3]}` : r[2], '″'], ['Material', matCode(r[5])], ['Installed', r[6]]],
    rows: [['Shape', r[4]], ['Material', matName(r[5])], ['Plan number', r[8], true], ['Upstream invert', feet(r[10]), true], ['Downstream invert', feet(r[11]), true],
      ['Mapped length', len, true], ['Owner', r[9] || 'City of Houston']] };
}
function lotBlock(st) {
  const a = toneOf(st.min) * 100, b = toneOf(st.max) * 100, m = toneOf(st.mean) * 100;
  return `<div class="block"><div class="eyebrow">Where this lot sits in the area<span>${st.min.toFixed(1)} to ${st.max.toFixed(1)} ft</span></div>
    <div class="lotbar"><i class="span" style="left:${a}%;width:${Math.max(0, b - a)}%"></i><i class="avg" style="left:${m}%"></i></div>
    <div class="barscale">${[0, 1 / 3, 2 / 3, 1].map((t, i) => `<span>${Math.round(ftAtTone(t))}${i === 3 ? ' ft' : ''}</span>`).join('')}</div>
    <p class="fine">Ground inside the lot outline, from ${st.n.toLocaleString()} lidar cell${st.n === 1 ? '' : 's'}. Under a building the ground is estimated.</p></div>`;
}
function profileBlock(pr) {
  let lo = Infinity, hi = -Infinity; for (const p of pr) { if (p.z < lo) lo = p.z; if (p.z > hi) hi = p.z; }
  const mid = (lo + hi) / 2, span = Math.max(2, (hi - lo) * 1.3), y0 = mid + span / 2, total = pr[pr.length - 1].d;
  const X = p => (p.d / total * 100).toFixed(2), Y = p => ((y0 - p.z) / span * 40).toFixed(2);
  const line = pr.map((p, i) => (i ? 'L' : 'M') + X(p) + ' ' + Y(p)).join('');
  return `<div class="block"><div class="eyebrow">Ground along the pipe<span>${lo.toFixed(1)} to ${hi.toFixed(1)} ft</span></div>
    <div class="profile" id="profile" role="img" aria-label="Ground elevation along the pipe from end A to end B, ${lo.toFixed(1)} to ${hi.toFixed(1)} feet">
      <svg viewBox="0 0 100 40" preserveAspectRatio="none"><line class="grid" x1="0" x2="100" y1="39.5" y2="39.5"/>
        <path class="area" d="${line}L100 40L0 40Z"/><path class="line" d="${line}"/><line class="cursor" id="pcur" x1="0" x2="0" y1="0" y2="40" visibility="hidden"/></svg>
      <div class="tip" id="ptip" hidden></div>
      <div class="ends"><span>A ${pr[0].z.toFixed(1)} ft</span><span>${Math.round(total).toLocaleString()} ft long</span><span>B ${pr[pr.length - 1].z.toFixed(1)} ft</span></div>
    </div></div>`;
}
function plainText(d) {
  return [cap(d.name), d.where, ...d.tiles.filter(t => t[1] != null).map(([k, v, u]) => `${k}: ${v}${u ? (u === '″' ? u : ' ' + u) : ''}`),
    ...d.rows.map(([k, v]) => `${k}: ${v ?? 'Not recorded'}`), 'Source: City of Houston records and USGS lidar, saved Dec 21, 2026. Reference only.'].filter(Boolean).join('\n');
}
function closeCard() { hits = []; probe = null; $('card').classList.remove('open'); app.classList.remove('card-open'); invalidate(); }
function showCard(keepView) {
  const card = $('card'), f = hits[hitAt]; probe = null;
  if (!f) { closeCard(); return; }
  const d = describe(f), pr = d.line ? profile(f) : null;
  card.innerHTML = `<div class="grab" id="grab"></div>
    <div class="card-head" id="card-head"><span class="eyebrow tag" style="--c:${d.c}">${d.tag}</span><h2>${esc(cap(d.name))}</h2><p class="where">${esc(d.where || 'No address recorded')}</p>
      <button id="close" aria-label="Close details">×</button></div>
    <div class="card-body">
      ${f.k === 'lot' ? `<button id="report-btn" class="report-btn"><span><b>Site report</b><small>Utilities, ground, flood zone, easements and work nearby</small></span><i aria-hidden="true">→</i></button>` : ''}
      ${d.tiles.length ? `<div class="tiles">${d.tiles.map(([k, v, u]) => `<div class="tile"><span class="eyebrow">${k}</span><span class="v${v == null ? ' none' : ''}">${v == null ? 'Not recorded' : esc(v) + (u ? `<small>${u}</small>` : '')}</span></div>`).join('')}</div>` : ''}
      ${d.lot ? lotBlock(d.lot) : ''}${pr ? profileBlock(pr) : ''}
      <dl>${d.rows.map(([k, v, num]) => `<dt>${k}</dt><dd class="${v == null ? 'unknown' : num ? 'num' : ''}">${v == null ? 'Not recorded' : esc(v)}</dd>`).join('')}</dl>
      <div class="actions"><button id="copy">Copy details</button>${hits.length > 1 ? `<button id="next" class="primary">Next item here</button><span class="count">${hitAt + 1} of ${hits.length}</span>` : ''}</div>
    </div>`;
  card.classList.add('open'); app.classList.add('card-open'); card.style.removeProperty('--drag');
  $('close').onclick = closeCard;
  $('copy').onclick = async e => { try { await navigator.clipboard.writeText(plainText(d)); e.target.textContent = 'Copied'; } catch { e.target.textContent = 'Copy blocked'; } };
  if ($('next')) $('next').onclick = () => { hitAt = (hitAt + 1) % hits.length; showCard(); };
  if ($('report-btn')) $('report-btn').onclick = () => openReport(f);
  if (pr) wireProfile(pr);
  wireSheet();
  if (!keepView && phone() && f.k !== 'spot') {     // keep the picked thing clear of the sheet
    const bb = f.bb, my = sy((bb[1] + bb[3]) / 2), limit = H - card.offsetHeight - 40;
    if (my > limit) flyTo({ s: view.s, cx: view.cx, cy: view.cy + (my - focusY()) / view.s }, 320);
  }
  invalidate();
}
function wireProfile(pr) {
  const el = $('profile'), tip = $('ptip'), cur = $('pcur'), total = pr[pr.length - 1].d;
  const move = e => {
    const r = el.getBoundingClientRect(), u = clamp((e.clientX - r.left) / r.width, 0, 1), p = pr[Math.round(u * (pr.length - 1))];
    tip.hidden = false; tip.textContent = `${p.z.toFixed(1)} ft, ${Math.round(p.d)} ft from A`; tip.style.left = clamp(p.d / total * 100, 18, 82) + '%';
    cur.setAttribute('x1', p.d / total * 100); cur.setAttribute('x2', p.d / total * 100); cur.setAttribute('visibility', 'visible');
    probe = { x: p.x, y: p.y }; invalidate();
  };
  el.addEventListener('pointermove', move); el.addEventListener('pointerdown', move);
  el.addEventListener('pointerleave', () => { tip.hidden = true; cur.setAttribute('visibility', 'hidden'); probe = null; invalidate(); });
}
function wireSheet() {           // on a phone, drag the sheet's top down to close it
  const card = $('card'); let y0 = null;
  for (const el of [$('grab'), $('card-head')]) {
    el.addEventListener('pointerdown', e => { if (!phone() || e.target.id === 'close') return; y0 = e.clientY; el.setPointerCapture(e.pointerId); card.classList.add('dragging'); });
    el.addEventListener('pointermove', e => { if (y0 != null) card.style.setProperty('--drag', Math.max(0, e.clientY - y0) + 'px'); });
    const end = e => { if (y0 == null) return; const dy = e.clientY - y0; y0 = null; card.classList.remove('dragging'); card.style.removeProperty('--drag'); if (dy > 70) closeCard(); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  }
}

// ---------- pointer, wheel, keys ----------
const ptrs = new Map(); let moved = 0, pinch = 0, lastMove = 0, vx = 0, vy = 0, lastTap = { t: 0, x: 0, y: 0 };
canvas.addEventListener('pointerdown', e => {
  coarse = e.pointerType !== 'mouse'; kin = null; anim = null;
  canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  if (ptrs.size === 1) { moved = 0; vx = vy = 0; lastMove = e.timeStamp; }
  pinch = 0; canvas.classList.add('dragging');
});
canvas.addEventListener('pointermove', e => {
  const p = ptrs.get(e.pointerId);
  if (!p) { if (e.pointerType === 'mouse') { coarse = false; hover = { x: e.offsetX, y: e.offsetY }; invalidate(); } return; }
  const dx = e.offsetX - p.x, dy = e.offsetY - p.y; p.x = e.offsetX; p.y = e.offsetY;
  if (ptrs.size === 1) {
    moved += Math.abs(dx) + Math.abs(dy);
    if (moved > 5) {
      const dt = Math.max(1, e.timeStamp - lastMove); lastMove = e.timeStamp;
      vx = 0.7 * dx / dt + 0.3 * vx; vy = 0.7 * dy / dt + 0.3 * vy;
      view.cx -= dx / view.s; view.cy -= dy / view.s; clampView(); hover = null; invalidate();
    }
  } else if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    moved = 99; vx = vy = 0;
    if (pinch) { view.cx -= dx / 2 / view.s; view.cy -= dy / 2 / view.s; zoomAt(mx, my, d / pinch); }
    pinch = d;
  }
});
function endPointer(e) {
  const had = ptrs.delete(e.pointerId); pinch = 0;
  if (!ptrs.size) canvas.classList.remove('dragging');
  if (!had || ptrs.size) return;
  if (moved <= 5 && e.type === 'pointerup') {
    const again = e.timeStamp - lastTap.t < 320 && Math.hypot(e.offsetX - lastTap.x, e.offsetY - lastTap.y) < 30;
    lastTap = { t: e.timeStamp, x: e.offsetX, y: e.offsetY };
    if (again) { zoomAt(e.offsetX, e.offsetY, 2, true); return; }
    pin = null; hits = pick(e.offsetX, e.offsetY, e.pointerType !== 'mouse'); hitAt = 0; showCard();
  } else if (e.type === 'pointerup' && e.timeStamp - lastMove < 60 && Math.hypot(vx, vy) > 0.25 && !reduceMotion) {
    kin = { vx, vy, t: performance.now() }; invalidate();
  } else invalidate();
}
canvas.addEventListener('pointerup', endPointer); canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', () => { if (hover) { hover = null; invalidate(); } });
canvas.addEventListener('wheel', e => { e.preventDefault(); kin = null; wheelUntil = performance.now() + 160; zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018))); }, { passive: false });
canvas.addEventListener('keydown', e => {
  if (reportOpen()) return;
  const step = 80 / view.s, k = e.key;
  if (k === '+' || k === '=') zoomAt(W / 2, H / 2, 1.6, true); else if (k === '-') zoomAt(W / 2, H / 2, 1 / 1.6, true);
  else if (k === 'ArrowLeft') view.cx -= step; else if (k === 'ArrowRight') view.cx += step;
  else if (k === 'ArrowUp') view.cy -= step; else if (k === 'ArrowDown') view.cy += step;
  else if (k === 'Escape') { closeCard(); return; } else return;
  e.preventDefault(); clampView(); invalidate();
});
$('zin').onclick = () => { const c = focus(); zoomAt(c.x, c.y, 1.7, true); };
$('zout').onclick = () => { const c = focus(); zoomAt(c.x, c.y, 1 / 1.7, true); };
$('fit').onclick = () => { pin = null; fitAll(); };
function setLayer(k, state) {
  on[k] = state; $('layer-' + k).setAttribute('aria-pressed', state);
  if (k === 'terrain') $('ground').hidden = !state || !T;
  const sel = hits[hitAt];
  if (sel && ((sel.k === 'lot' && !on.lots) || (sel.k === 'spot' && !on.terrain) || (PIPES.includes(sel.k) && !on[sel.k]))) closeCard();
  invalidate(true);
}
for (const chip of document.querySelectorAll('.chip')) chip.onclick = () => setLayer(chip.dataset.layer, !on[chip.dataset.layer]);
$('ground-toggle').onclick = () => { const more = $('ground-more'), open = more.hidden; more.hidden = !open; $('ground-toggle').setAttribute('aria-expanded', open); };
$('opt-contours').onchange = e => { opts.contours = e.target.checked; invalidate(true); };
$('opt-strength').oninput = e => { opts.strength = e.target.value / 100; invalidate(true); };
const info = $('info');
$('about').onclick = () => info.showModal();
// On a regular website the 3D map sits in the folder next door, and a link to it shows up. Inside Claude each map is a page
// of its own, so nothing is looked for there.
if ((() => { try { return window.top === window.self && !/claude|anthropic/i.test(location.hostname); } catch { return false; } })())
  fetch('../utility-map-3d/index.html', { method: 'HEAD' }).then(r => { if (r.ok) $('to-3d').hidden = false; }).catch(() => {});
$('info-close').onclick = () => info.close();
info.addEventListener('click', e => { if (e.target === info) info.close(); });

// ---------- search ----------
const q = $('q'), results = $('results'); let matches = [], active = -1;
function hideResults() { results.hidden = true; q.setAttribute('aria-expanded', 'false'); }
function runSearch() {
  const t = q.value.trim().toUpperCase().replace(/[.,]/g, '').replace(/\s+/g, ' ');
  if (t.length < 2) { hideResults(); return; }
  const out = [], numbered = t.match(/^(\d+)\s+(.+)$/);
  if (numbered) {           // house number plus street: exact match first, then the closest numbers on that street
    const n = +numbered[1], st = numbered[2];
    const near = addressIndex.filter(it => it.num != null && (it.st.startsWith(st) || it.st.includes(' ' + st)))
      .sort((a, b) => (a.st.startsWith(st) ? 0 : 1e5) + Math.abs(a.num - n) - (b.st.startsWith(st) ? 0 : 1e5) - Math.abs(b.num - n)).slice(0, 7);
    for (const it of near) out.push(it.num === n ? it : { ...it, kind: 'Nearest' });
  }
  if (!out.length) {
    const starts = [], inside = [];
    for (const it of streetIndex) { const i = it.t.indexOf(t); if (i === 0) starts.push(it); else if (i > 0) inside.push(it); }
    out.push(...starts.slice(0, 5), ...inside.slice(0, 3));
    for (const it of addressIndex) { if (out.length >= 8) break; if (it.t.startsWith(t)) out.push(it); }
  }
  matches = out.slice(0, 8); active = matches.length ? 0 : -1;
  results.innerHTML = matches.length
    ? matches.map((m, i) => `<li role="option" id="opt-${i}" data-i="${i}" aria-selected="${i === active}"><span>${esc(title(m.t))}</span><span class="kind">${m.kind}</span></li>`).join('')
    : `<li class="none">${addressIndex.length ? 'Nothing in the sample area matches. Try a street like Main or Westheimer.' : 'Addresses are still loading. Street names work now.'}</li>`;
  results.hidden = false; q.setAttribute('aria-expanded', 'true');
}
function choose(m) {
  if (!m) return;
  q.value = title(m.t); hideResults(); q.blur();
  if (m.bb) { pin = null; closeCard(); fitBox(m.bb, 50, 2.2); return; }
  const f = m.f; pin = null; hits = [f]; hitAt = 0;
  if (!on.lots) setLayer('lots', true);
  showCard(true); fitBox(f.bb, 70, 3.4);
}
q.addEventListener('input', runSearch);
q.addEventListener('focus', runSearch);
q.addEventListener('keydown', e => {
  if (e.key === 'Escape') { hideResults(); return; }
  if (results.hidden || !matches.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); active = (active + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length;
    [...results.children].forEach((li, i) => li.setAttribute('aria-selected', i === active));
  } else if (e.key === 'Enter') { e.preventDefault(); choose(matches[active]); }
});
results.addEventListener('pointerdown', e => { const li = e.target.closest('li[data-i]'); if (li) { e.preventDefault(); choose(matches[+li.dataset.i]); } });
document.addEventListener('pointerdown', e => { if (!e.target.closest('.search')) hideResults(); });

// ---------- start ----------
let loadedAll; const whenLoaded = new Promise(done => { loadedAll = done; });   // settles once lots, terrain and contours have arrived or failed
initReport({
  KX, KY, FT, SQFT, RAMP,
  get extent() { return extent; }, get T() { return T; }, get ev() { return ev; }, get tone() { return tone; }, get colors() { return colors; }, get contours() { return contours; },
  near, elevAt, lotStats, inRing, ringArea, segDist, lonLat, toneOf, ftAtTone, theme, title, esc, useName, matCode, getJSON, whenLoaded: () => whenLoaded,
});
async function start(saved) {
  readColors();
  try { await loadCore(); } catch (err) { $('status').textContent = 'The map data did not load. Reload the page to try again.'; console.error(err); return; }
  progress();
  if (saved && saved.on) { Object.assign(on, saved.on); Object.assign(opts, saved.opts || {}); }
  for (const k of Object.keys(on)) $('layer-' + k).setAttribute('aria-pressed', on[k]);
  $('opt-contours').checked = opts.contours; $('opt-strength').value = Math.round(opts.strength * 100);
  ready = true; $('status').hidden = true;
  resize();
  if (saved && saved.view) { view = saved.view; clampView(); }
  else {                    // open on downtown
    const w = extent.x1 - extent.x0, h = extent.y1 - extent.y0;
    const c = focus(); view = { s: Math.max(0.9, Math.min(W / (w * 0.3), H / (h * 0.28))), cx: extent.x0 + w * 0.705, cy: extent.y0 + h * 0.345 };
    view.cx += (W / 2 - c.x) / view.s; view.cy += (H / 2 - c.y) / view.s; clampView();
  }
  new ResizeObserver(resize).observe(canvas);
  const retheme = () => { readColors(); if (T) styleTerrain(); invalidate(true); };
  new MutationObserver(retheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', retheme);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => invalidate(true));
  window.claude?.hot?.snapshot?.(() => ({ view, on, opts }));
  invalidate(true);
  // the heavier layers arrive after the pipes are already on screen
  const later = (p, what) => p.then(() => { progress(); invalidate(true); }, err => { progress(); console.error(what, err); });
  const jobs = [loadTerrain().catch(err => {
    on.terrain = false; const chip = $('layer-terrain'); chip.setAttribute('aria-pressed', 'false'); chip.disabled = true; chip.title = 'The terrain could not be read in this browser.';
    throw err;
  }), loadContours(), loadLots()];
  ['terrain', 'contours', 'lots'].forEach((what, i) => later(jobs[i], what));
  Promise.allSettled(jobs).then(loadedAll);
}
if (window.claude?.hot?.ready) window.claude.hot.ready(d => start(d || {})); else start(window.claude?.hot?.data ?? {});
