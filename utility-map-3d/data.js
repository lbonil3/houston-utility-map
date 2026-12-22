// Data for the 3D map: loading the saved files, the spatial index, the elevation grid, search, and the words for a details card.
// Map space (used by every feature and by report.js) is metres with x east and y SOUTH, y = 0 at the south edge,
// exactly as in the flat map. The 3D world flips y: world y = -map y. Heights are feet above NAVD88 unless a name ends in M.

// ---------- constants ----------
export const LAT0 = 29.735;
export const KX = Math.cos((LAT0 + 0.0175) * Math.PI / 180) * 111320 / 1e6, KY = 110860 / 1e6;   // metres per data unit
export const FT = 3.28084, SQFT = 10.7639, CELL = 120;      // CELL: spatial index cell, metres
export const PIPES = ['water', 'sewer', 'storm'];
const MINOR = { water: /Service/, sewer: /^(Commercial|Residential)$/, storm: /Inlet Line|Driveway|Walkway|Trench/ };
const POINT_LAYER = { h: 'water', m: 'sewer', i: 'storm' };
export const RAMP = {                                         // terrain tint, low ground to high ground
  light: [[0, '#56697c'], [0.3, '#93a6b5'], [0.55, '#bccad3'], [0.8, '#e0e6e8'], [1, '#fbf9f3']],
  dark: [[0, '#05080c'], [0.35, '#131d27'], [0.7, '#2b3b4a'], [1, '#586d82']],
};
const USE_NAMES = [[/^Res Improved/, 'Residential'], [/^Res Vacant/, 'Vacant residential lot'], [/Condo/, 'Condominium'],
  [/^Res\. Struct/, 'Residential conversion'], [/Open Space\/Retention/, 'Open space or detention'], [/^Mkt Value of NV/, 'Land with no assigned value']];
export const ROAD_WIDTH = { FREEWAY: 15, HIGHWAY: 15, FRONTAGE: 10, MAJOR: 13, RAMP: 6.5, HOV: 5, LOCAL: 8, PRIVATE: 5 };   // metres, by city road class

// ---------- state ----------
export const D = {
  feats: [], streets: [], lots: [], buildings: [], materials: {},
  extent: { x0: 0, y0: -1, x1: 1, y1: 0 }, W: 1, H: 1,
  T: null, ev: null, tone: null,                  // terrain info, raw heights, tint curve
  coarse: null, nx: 0, ny: 0, cellX: 1, cellY: 1, baseM: 13, zloM: 0, zhiM: 20,   // the 3D ground grid, metres
  streetIndex: [], addressIndex: [],
};
let grid = new Map(), bgrid = new Map(), stamp = new Uint32Array(0), stampNo = 0;

// ---------- helpers ----------
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const title = t => t ? t.toLowerCase().replace(/\b([a-z])/g, m => m.toUpperCase()).replace(/\b(Ne|Nw|Se|Sw|Ih|Us|Sh)\b/g, m => m.toUpperCase()) : t;
export const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const theme = () => getComputedStyle(document.documentElement).getPropertyValue('--theme').trim() === 'dark' ? 'dark' : 'light';
export const lonLat = (x, y) => [-95.40 + x / KX / 1e6, LAT0 - y / KY / 1e6];
export async function getJSON(name) {
  const r = await fetch('data/' + name + '.json');
  if (!r.ok) throw new Error(name + ' ' + r.status);
  return r.json();
}

// ---------- loading ----------
function addFeature(k, coords, rec, extra) {
  const n = coords.length / 2, pts = new Float32Array(coords.length);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = coords[2 * i] * KX, y = -coords[2 * i + 1] * KY;
    pts[2 * i] = x; pts[2 * i + 1] = y;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const f = Object.assign({ k, pts, rec, bb: [x0, y0, x1, y1] }, extra), id = D.feats.length;
  D.feats.push(f);
  for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++)
    for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
      const key = cx * 100000 + cy; let a = grid.get(key); if (!a) grid.set(key, a = []); a.push(id);
    }
  return f;
}
const seal = () => { stamp = new Uint32Array(D.feats.length); stampNo = 0; };
const sizeBucket = d => d == null ? 0 : d <= 8 ? 0 : d <= 16 ? 1 : d <= 36 ? 2 : 3;

export async function loadCore() {
  const [meta, water, sewer, storm, points, streets] = await Promise.all(['meta', 'water', 'sewer', 'storm', 'points', 'streets'].map(getJSON));
  D.materials = meta.materials;
  const [lon0, lat0, lon1, lat1] = meta.bbox;
  D.extent = { x0: 0, y0: -(lat1 - lat0) * 1e6 * KY, x1: (lon1 - lon0) * 1e6 * KX, y1: 0 };
  D.W = D.extent.x1; D.H = -D.extent.y0;
  const streetBox = new Map();
  for (const r of streets) {
    const f = addFeature('street', r[0], r, { cls: r[2] || 'LOCAL' });
    D.streets.push(f);
    if (!r[1]) continue;
    const b = streetBox.get(r[1]);
    if (!b) streetBox.set(r[1], f.bb.slice());
    else { b[0] = Math.min(b[0], f.bb[0]); b[1] = Math.min(b[1], f.bb[1]); b[2] = Math.max(b[2], f.bb[2]); b[3] = Math.max(b[3], f.bb[3]); }
  }
  for (const [k, rows] of [['storm', storm], ['sewer', sewer], ['water', water]])
    for (const r of rows) if (r[0].length >= 4) addFeature(k, r[0], r, { minor: MINOR[k].test(r[1] || ''), wb: sizeBucket(r[2]) });
  for (const r of points) addFeature(POINT_LAYER[r[0]], [r[1], r[2]], r, { pt: r[0] });
  seal();
  D.streetIndex = [...streetBox].map(([name, bb]) => ({ t: name, kind: 'Street', bb })).sort((a, b) => a.t.localeCompare(b.t));
}
export async function loadLots() {
  const rows = await getJSON('lots'), list = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], f = addFeature('lot', r[0], r, { li: i });      // li: row number, which report.js uses to find the lot's extra facts
    D.lots.push(f);
    if (r[2]) { const m = r[2].match(/^(\d+)\s+(.+)$/); list.push({ t: r[2], kind: 'Address', f, num: m ? +m[1] : null, st: m ? m[2] : r[2] }); }
  }
  seal();
  D.addressIndex = list.sort((a, b) => a.t.localeCompare(b.t, 'en', { numeric: true }));
}
// Buildings: [height in decimetres, outer ring, holes...]. Kept apart from the other features, in world space (y north).
export async function loadBuildings() {
  const rows = await getJSON('buildings');
  for (const r of rows) {
    const rings = [];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 1; k < r.length; k++) {
      const c = r[k], p = new Float32Array(c.length);
      for (let i = 0; i < c.length; i += 2) { p[i] = c[i] * KX; p[i + 1] = c[i + 1] * KY; }
      let a = 0; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) a += p[j] * p[i + 1] - p[i] * p[j + 1];
      if ((a > 0) !== (k === 1)) { for (let i = 0, j = p.length - 2; i < j; i += 2, j -= 2) { const tx = p[i], ty = p[i + 1]; p[i] = p[j]; p[i + 1] = p[j + 1]; p[j] = tx; p[j + 1] = ty; } }   // outer ring counter-clockwise, holes clockwise
      if (k === 1) for (let i = 0; i < p.length; i += 2) { if (p[i] < x0) x0 = p[i]; if (p[i] > x1) x1 = p[i]; if (p[i + 1] < y0) y0 = p[i + 1]; if (p[i + 1] > y1) y1 = p[i + 1]; }
      rings.push(p);
    }
    const b = { id: D.buildings.length, rings, h: r[0] / 10, bb: [x0, y0, x1, y1], cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, base: 0 };
    D.buildings.push(b);
    for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++)
      for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
        const key = cx * 100000 + cy; let a = bgrid.get(key); if (!a) bgrid.set(key, a = []); a.push(b.id);
      }
  }
}
export function buildingsNear(x0, y0, x1, y1) {      // world space box
  const out = [], seen = new Set();
  for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
    const a = bgrid.get(cx * 100000 + cy); if (!a) continue;
    for (const id of a) if (!seen.has(id)) { seen.add(id); out.push(D.buildings[id]); }
  }
  return out;
}

// ---------- terrain ----------
// Returns what the engine needs for the ground: the coarse grid, the shading picture and smoothed heights for contour lines.
export async function loadTerrain() {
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
  if (!grid16) throw new Error('This browser changed the elevation values while decoding them.');
  // tint curve: part straight stretch, part histogram equalisation, so flat Houston still shows its gentle slopes
  const hist = new Uint32Array(max + 1); for (let i = 0; i < n; i++) hist[grid16[i]]++;
  const curve = new Float32Array(max + 1); let run = 0;
  for (let v = 0; v <= max; v++) {
    run += hist[v];
    const ft = v * info.step - info.offset, lin = clamp((ft - info.low) / (info.high - info.low), 0, 1);
    curve[v] = 0.45 * lin + 0.55 * run / n;
  }
  D.T = info; D.ev = grid16; D.tone = curve;
  const GW = info.width, GH = info.height, ev = grid16;
  // shading picture: hillshade with the light in the north-west (relief exaggerated 6 times), and where each cell sits on the tint curve
  const cw = D.W / GW, ch = D.H / GH, kx = info.step * 0.3048 / (2 * cw) * 6, ky = info.step * 0.3048 / (2 * ch) * 6;
  const shade = new Uint8Array(n * 2);
  for (let y = 0, i = 0; y < GH; y++) {
    const up = y > 0 ? -GW : 0, dn = y < GH - 1 ? GW : 0;
    for (let x = 0; x < GW; x++, i++) {
      const sx = -(ev[i + (x < GW - 1 ? 1 : 0)] - ev[i - (x > 0 ? 1 : 0)]) * kx, sy = -(ev[i + dn] - ev[i + up]) * ky;
      const sh = (-0.5 * sx - 0.5 * sy + 0.7071) / Math.sqrt(sx * sx + sy * sy + 1) - 0.7071;
      shade[2 * i] = clamp((clamp(1 + 1.4 * sh, 0.45, 1.5) - 0.45) / 1.05 * 255, 0, 255); shade[2 * i + 1] = curve[ev[i]] * 255;
    }
  }
  // smoothed heights in feet, for contour lines that do not speckle on flat ground
  const tmp = new Float32Array(n), hft = new Float32Array(n), K = [1 / 16, 4 / 16, 6 / 16, 4 / 16, 1 / 16];
  for (let y = 0, i = 0; y < GH; y++) for (let x = 0; x < GW; x++, i++) {
    let s = 0; for (let k = -2; k <= 2; k++) s += ev[i + clamp(x + k, 0, GW - 1) - x] * K[k + 2];
    tmp[i] = s;
  }
  for (let y = 0, i = 0; y < GH; y++) for (let x = 0; x < GW; x++, i++) {
    let s = 0; for (let k = -2; k <= 2; k++) s += tmp[i + (clamp(y + k, 0, GH - 1) - y) * GW] * K[k + 2];
    hft[i] = s * info.step - info.offset;
  }
  // coarse grid for the 3D ground: every fourth cell, rows from the south, metres
  const nx = Math.round(GW / 4), ny = Math.round(GH / 4), coarse = new Float32Array((nx + 1) * (ny + 1));
  let lo = Infinity, hi = -Infinity, sum = 0;
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const gx = clamp(i * GW / nx - 0.5, 0, GW - 1), gy = clamp((ny - j) * GH / ny - 0.5, 0, GH - 1);
    const x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(GW - 1, x0 + 1), y1 = Math.min(GH - 1, y0 + 1), fx = gx - x0, fy = gy - y0;
    const v = ((ev[y0 * GW + x0] * (1 - fx) + ev[y0 * GW + x1] * fx) * (1 - fy) + (ev[y1 * GW + x0] * (1 - fx) + ev[y1 * GW + x1] * fx) * fy) * info.step - info.offset;
    const m = v * 0.3048; coarse[j * (nx + 1) + i] = m; sum += m; if (m < lo) lo = m; if (m > hi) hi = m;
  }
  Object.assign(D, { coarse, nx, ny, cellX: D.W / nx, cellY: D.H / ny, zloM: lo, zhiM: hi, baseM: sum / coarse.length });
  return { coarse, nx, ny, cellX: D.cellX, cellY: D.cellY, W: D.W, H: D.H, gw: GW, gh: GH, shade, hft, tileCells: 80 };
}
const rawOf = ft => clamp(Math.round((ft + D.T.offset) / D.T.step), 0, D.tone.length - 1);
export const toneOf = ft => D.tone[rawOf(ft)];
export function ftAtTone(t) { const tone = D.tone; let lo = rawOf(D.T.min), hi = tone.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (tone[m] < t) lo = m + 1; else hi = m; } return lo * D.T.step - D.T.offset; }
export function elevAt(x, y) {                  // feet, at a map point; null off the grid
  const ev = D.ev, T = D.T; if (!ev) return null;
  const GW = T.width, GH = T.height, e = D.extent;
  const gx = (x - e.x0) / (e.x1 - e.x0) * GW - 0.5, gy = (y - e.y0) / (e.y1 - e.y0) * GH - 0.5;
  if (gx < 0 || gy < 0 || gx > GW - 1 || gy > GH - 1) return null;
  const x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(GW - 1, x0 + 1), y1 = Math.min(GH - 1, y0 + 1), fx = gx - x0, fy = gy - y0;
  const a = ev[y0 * GW + x0], b = ev[y0 * GW + x1], c = ev[y1 * GW + x0], d = ev[y1 * GW + x1];
  return ((a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy) * T.step - T.offset;
}
// Ground height in metres at a WORLD point, by the same two-triangle rule the terrain mesh and the shaders use.
export function groundM(wx, wy) {
  const G = D.coarse; if (!G) return D.baseM;
  const gx = clamp(wx / D.cellX, 0, D.nx - 0.001), gy = clamp(wy / D.cellY, 0, D.ny - 0.001);
  const i = Math.floor(gx), j = Math.floor(gy), fx = gx - i, fy = gy - j, a = j * (D.nx + 1) + i;
  const h00 = G[a], h10 = G[a + 1], h01 = G[a + D.nx + 1], h11 = G[a + D.nx + 2];
  return fx + fy <= 1 ? h00 + (h10 - h00) * fx + (h01 - h00) * fy : h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fy);
}

// ---------- geometry and index ----------
export function inRing(p, x, y) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], yi = p[i + 1], xj = p[j], yj = p[j + 1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function ringArea(p) { let a = 0; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) a += p[j] * p[i + 1] - p[i] * p[j + 1]; return Math.abs(a) / 2; }
export function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
export function near(x0, y0, x1, y1) {            // everything whose index cells touch a box, in map metres
  const out = [], n = ++stampNo, feats = D.feats;
  for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
    const a = grid.get(cx * 100000 + cy); if (!a) continue;
    for (const id of a) if (stamp[id] !== n) { stamp[id] = n; out.push(feats[id]); }
  }
  return out;
}
export function lotAt(x, y) {                    // the smallest lot that holds a map point
  let lot = null, area = Infinity;
  for (const f of near(x, y, x, y)) {
    if (f.k !== 'lot' || x < f.bb[0] || x > f.bb[2] || y < f.bb[1] || y > f.bb[3] || !inRing(f.pts, x, y)) continue;
    const ar = f.area || (f.area = ringArea(f.pts)); if (ar < area) { lot = f; area = ar; }
  }
  return lot;
}
export function lotStats(f) {
  const ev = D.ev, T = D.T, e = D.extent;
  if (f.stats || !ev) return f.stats || null;
  const GW = T.width, GH = T.height, cw = (e.x1 - e.x0) / GW, ch = (e.y1 - e.y0) / GH;
  const c0 = clamp(Math.floor((f.bb[0] - e.x0) / cw), 0, GW - 1), c1 = clamp(Math.floor((f.bb[2] - e.x0) / cw), 0, GW - 1);
  const r0 = clamp(Math.floor((f.bb[1] - e.y0) / ch), 0, GH - 1), r1 = clamp(Math.floor((f.bb[3] - e.y0) / ch), 0, GH - 1);
  const step = Math.max(1, Math.ceil(Math.sqrt((c1 - c0 + 1) * (r1 - r0 + 1) / 60000)));
  let n = 0, sum = 0, min = Infinity, max = -Infinity, lo = null, hi = null;
  for (let r = r0; r <= r1; r += step) for (let c = c0; c <= c1; c += step) {
    const x = e.x0 + (c + 0.5) * cw, y = e.y0 + (r + 0.5) * ch;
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
export const lengthM = f => { let m = 0; const p = f.pts; for (let i = 0; i + 3 < p.length; i += 2) m += Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); return m; };
// the buildings that stand on a lot (their middle is inside it), tallest first
export function buildingsOn(lot) {
  if (lot.bldgs) return lot.bldgs;
  const bb = lot.bb, out = [];
  for (const b of buildingsNear(bb[0], -bb[3], bb[2], -bb[1])) if (inRing(lot.pts, b.cx, -b.cy)) out.push(b);
  return lot.bldgs = out.sort((a, b) => b.h - a.h);
}

// ---------- words for the details card ----------
const matName = c => c == null || c === 'UNK' ? null : (D.materials[c] && D.materials[c] !== c ? `${D.materials[c]} (${c})` : c);
export const matCode = c => c == null || c === 'UNK' ? null : c.length > 6 ? D.materials[c] || c : c;
const feet = v => v == null ? null : v.toFixed(1) + ' ft';
export const useName = u => { if (!u) return null; for (const [re, name] of USE_NAMES) if (re.test(u)) return name; return u; };
export const cap = t => t.replace(/^./, c => c.toUpperCase());
const groundRow = f => ['Ground here', feet(elevAt(f.pts[0], f.pts[1])), true];
export function describe(f) {
  const r = f.rec;
  if (f.k === 'spot') {
    const [lon, lat] = lonLat(f.x, f.y);
    return { tag: 'Ground', c: 'var(--ink)', name: f.z.toFixed(1) + ' ft', where: 'Bare ground elevation at this spot, above NAVD88', tiles: [],
      rows: [['Latitude', lat.toFixed(5), true], ['Longitude', lon.toFixed(5), true]] };
  }
  if (f.k === 'lot') {
    const st = lotStats(f), area = (f.area || (f.area = ringArea(f.pts))) * SQFT, bl = D.buildings.length ? buildingsOn(f) : [];
    const sub = [useName(r[3]), r[4] ? 'built ' + r[4] : null, r[5] > 1 ? r[5] + ' tax accounts' : null].filter(Boolean).join(' · ');
    return { tag: 'Property', c: 'var(--ink)', name: r[2] ? title(r[2]) : 'Lot with no address', where: sub || 'Property lot', lot: st,
      tiles: st ? [['Average', st.mean.toFixed(1), 'ft'], ['Lowest', st.min.toFixed(1), 'ft'], ['Highest', st.max.toFixed(1), 'ft']] : [],
      rows: [['Fall across lot', st ? (st.max - st.min).toFixed(1) + ' ft' : null, true],
        ['Lot size', `${Math.round(area).toLocaleString()} sq ft` + (area >= 21780 ? ` (${(area / 43560).toFixed(2)} ac)` : ''), true],
        ...(bl.length ? [['Tallest building', `${Math.round(bl[0].h * FT)} ft` + (bl.length > 1 ? ` (${bl.length} buildings)` : ''), true]] : []),
        ['Land use', useName(r[3])], ['Year built', r[4], true], ['HCAD account', r[1], true]].filter(x => x[0] !== 'HCAD account' || r[1]) };
  }
  if (f.k === 'bldg') return { tag: 'Building', c: 'var(--ink)', name: Math.round(f.b.h * FT) + ' ft tall', where: 'Building with no property lot on record', tiles: [],
    rows: [['Footprint', Math.round(ringArea(f.b.rings[0]) * SQFT).toLocaleString() + ' sq ft', true]] };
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
      ['Mapped length', len, true], ['Owner', r[7] || 'City of Houston']].filter(x => x[0] !== 'Relined' || x[1]) };
  const box = r[3] && r[4] !== 'Round', size = r[2] == null ? null : box ? `${r[2]}″ × ${r[3]}″` : r[2] + '″';
  return { tag: 'Storm', c: 'var(--storm)', line: true, name: `${size ? size + ' ' : ''}storm ${(r[1] || 'line').toLowerCase()}`, where: r[7] && 'Near ' + title(r[7]),
    tiles: [['Size', box ? `${r[2]}×${r[3]}` : r[2], '″'], ['Material', matCode(r[5])], ['Installed', r[6]]],
    rows: [['Shape', r[4]], ['Material', matName(r[5])], ['Plan number', r[8], true], ['Mapped length', len, true], ['Owner', r[9] || 'City of Houston']] };
}
export function plainText(d) {
  return [cap(d.name), d.where, ...d.tiles.filter(t => t[1] != null).map(([k, v, u]) => `${k}: ${v}${u ? (u === '″' ? u : ' ' + u) : ''}`),
    ...d.rows.map(([k, v]) => `${k}: ${v ?? 'Not recorded'}`), 'Source: City of Houston records and USGS lidar, saved Dec 21, 2026. Reference only.'].filter(Boolean).join('\n');
}
// pipe diameter in inches, whatever the layer
export const pipeInches = f => f.rec[2] > 0 ? (f.k === 'storm' && f.rec[3] > 0 ? Math.max(f.rec[2], f.rec[3]) : f.rec[2]) : null;

// ---------- search ----------
export function search(text) {
  const t = text.trim().toUpperCase().replace(/[.,]/g, '').replace(/\s+/g, ' ');
  if (t.length < 2) return [];
  const out = [], numbered = t.match(/^(\d+)\s+(.+)$/);
  if (numbered) {           // house number plus street: exact match first, then the closest numbers on that street
    const n = +numbered[1], st = numbered[2];
    const close = D.addressIndex.filter(it => it.num != null && (it.st.startsWith(st) || it.st.includes(' ' + st)))
      .sort((a, b) => (a.st.startsWith(st) ? 0 : 1e5) + Math.abs(a.num - n) - (b.st.startsWith(st) ? 0 : 1e5) - Math.abs(b.num - n)).slice(0, 7);
    for (const it of close) out.push(it.num === n ? it : { ...it, kind: 'Nearest' });
  }
  if (!out.length) {
    const starts = [], inside = [];
    for (const it of D.streetIndex) { const i = it.t.indexOf(t); if (i === 0) starts.push(it); else if (i > 0) inside.push(it); }
    out.push(...starts.slice(0, 5), ...inside.slice(0, 3));
    for (const it of D.addressIndex) { if (out.length >= 8) break; if (it.t.startsWith(t)) out.push(it); }
  }
  return out.slice(0, 8);
}
