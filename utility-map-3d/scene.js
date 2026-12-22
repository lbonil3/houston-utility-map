// The scene: turns the loaded records into what the engine draws, and answers questions about it
// (what is under a finger, where the street names go, which pipes a ride follows).
// Sections: ground following, layers, colors, highlights, picking, street names, pipe rides.
import { LineBatch, hexRGB } from './engine.js';
import { D, ROAD_WIDTH, RAMP, groundM, elevAt, near, lotAt, inRing, buildingsNear, pipeInches, title, theme, clamp } from './data.js';
import earcut from './earcut.js';

export const SLOT = { water: 1, storm: 2, sewer: 3 };            // depth slots; 0 is the ground surface
export const DEPTH_M = [0, 1.6, 2.6, 3.8];                         // illustrative cover over each kind of pipe, metres
const DRAPE_TOL = 0.1;                                             // how far (m) a straight piece may leave the ground before it is split

// ---------- ground following ----------
// The ground is flat triangles on an 8 m grid. A straight line across several triangles can float above a dip or
// sink under a bump, so a piece is split wherever it strays from the ground by more than DRAPE_TOL.
function crossings(a, b, out) {
  if (a === b) return;
  const lo = Math.min(a, b), hi = Math.max(a, b);
  for (let k = Math.ceil(lo + 1e-6); k <= hi - 1e-6; k++) out.push((k - a) / (b - a));
}
function drape(ax, ay, bx, by, emit, level = 0) {
  const len = Math.hypot(bx - ax, by - ay);
  if (len > 2.5 && level < 9) {
    const ts = [], ua = ax / D.cellX, ub = bx / D.cellX, va = ay / D.cellY, vb = by / D.cellY;
    crossings(ua, ub, ts); crossings(va, vb, ts); crossings(ua + va, ub + vb, ts);
    const za = groundM(ax, ay), zb = groundM(bx, by);
    let worst = DRAPE_TOL, at = -1;
    for (const t of ts) { const dev = Math.abs(groundM(ax + (bx - ax) * t, ay + (by - ay) * t) - (za + (zb - za) * t)); if (dev > worst) { worst = dev; at = t; } }
    if (at > 0) { const mx = ax + (bx - ax) * at, my = ay + (by - ay) * at; drape(ax, ay, mx, my, emit, level + 1); drape(mx, my, bx, by, emit, level + 1); return; }
  }
  emit(ax, ay, bx, by, len);
}
// add a path given in map space (y south) to a batch, in world space (y north)
function addPath(batch, tileOf, pts, closed, w, za, zb, bucket) {
  let dist = 0;
  const n = pts.length / 2, last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const j = (i + 1) % n;
    drape(pts[2 * i], -pts[2 * i + 1], pts[2 * j], -pts[2 * j + 1], (ax, ay, bx, by, len) => {
      batch.add(tileOf((ax + bx) / 2, (ay + by) / 2), ax, ay, bx, by, dist, w, za, zb, bucket); dist += len;
    });
  }
}
const pipeWidth = f => clamp((pipeInches(f) || 6) * 0.0254, 0.15, 3);

// ---------- layers ----------
export function buildRoads(engine) {
  const nT = engine.ground.nTiles, major = new LineBatch(nT), local = new LineBatch(nT);
  for (const f of D.streets) {
    const w = ROAD_WIDTH[f.cls]; if (!w) continue;
    addPath(/MAJOR|HIGHWAY|FREEWAY|FRONTAGE/.test(f.cls) ? major : local, engine.tileOf, f.pts, false, w, 0, 0, 0);
  }
  engine.setLines('roads', local.finish()); engine.setLines('roadsMajor', major.finish());
}
export function buildLots(engine) {
  const b = new LineBatch(engine.ground.nTiles);
  for (const f of D.lots) addPath(b, engine.tileOf, f.pts, true, 0.5, 0, 0, 0);
  engine.setLines('lots', b.finish());
}
export function buildPipes(engine) {
  const nT = engine.ground.nTiles, pt = { water: [], sewer: [], storm: [] };
  const B = {}; for (const k of ['water', 'sewer', 'storm']) { B[k] = new LineBatch(nT); B[k + 'Minor'] = new LineBatch(nT); B[k + 'Post'] = new LineBatch(nT); }
  for (const f of D.feats) {
    const s = SLOT[f.k]; if (!s) continue;
    if (f.pt) {
      const x = f.pts[0], y = -f.pts[1], t = engine.tileOf(x, y);
      pt[f.k].push([t, x, y]); B[f.k + 'Post'].add(t, x, y, x, y, 0, 0.45, 0, s, 0);    // a shaft from the surface down to the pipes
    } else addPath(B[f.k + (f.minor ? 'Minor' : '')], engine.tileOf, f.pts, false, pipeWidth(f), s, s, f.wb || 0);
  }
  for (const k in B) engine.setLines(k, B[k].finish());
  // markers, grouped by kind and then by tile
  const total = pt.water.length + pt.sewer.length + pt.storm.length, data = new Float32Array(total * 3), start = [];
  let n = 0;
  ['water', 'sewer', 'storm'].forEach((k, ki) => {
    const st = new Uint32Array(nT + 1), list = pt[k].sort((a, b) => a[0] - b[0]); let at = 0;
    for (let t = 0; t <= nT; t++) { while (at < list.length && list[at][0] < t) at++; st[t] = n + at; }
    for (const [, x, y] of list) { data[n * 3] = x; data[n * 3 + 1] = y; data[n * 3 + 2] = ki; n++; }
    start.push(st);
  });
  engine.setPoints({ data, start });
}
export function buildBuildings(engine) {
  const G = engine.ground, nT = G.nTiles, list = D.buildings.map(b => [engine.tileOf(b.cx, b.cy), b]).sort((a, b) => a[0] - b[0]);
  let corners = 0; for (const b of D.buildings) for (const r of b.rings) corners += r.length / 2;
  const verts = new Float32Array(corners * 2 * 6), index = new Uint32Array(corners * 6 + corners * 3 + D.buildings.length * 6);
  const start = new Uint32Array(nT + 1), top = new Float32Array(nT);
  let v = 0, n = 0, at = 0;
  for (let t = 0; t <= nT; t++) {
    start[t] = n;
    for (; at < list.length && list[at][0] === t; at++) {
      const b = list[at][1], flat = [], holes = [];
      let base = groundM(b.cx, b.cy);
      for (const r of b.rings) { if (flat.length) holes.push(flat.length / 2); for (let i = 0; i < r.length; i += 2) { flat.push(r[i], r[i + 1]); if (r === b.rings[0]) base = Math.min(base, groundM(r[i], r[i + 1])); } }
      b.base = base; if (b.h > top[t]) top[t] = b.h;
      const v0 = v / 6;
      for (let i = 0; i < flat.length; i += 2) for (const up of [-3, b.h]) { verts[v++] = flat[i]; verts[v++] = flat[i + 1]; verts[v++] = base; verts[v++] = up; verts[v++] = b.h; verts[v++] = b.id; }
      const tri = earcut(flat, holes);
      for (let i = 0; i < tri.length; i += 3) {                 // roof, counter-clockwise seen from above
        const a = tri[i], c = tri[i + 1], e = tri[i + 2];
        const ccw = (flat[2 * c] - flat[2 * a]) * (flat[2 * e + 1] - flat[2 * a + 1]) - (flat[2 * c + 1] - flat[2 * a + 1]) * (flat[2 * e] - flat[2 * a]) > 0;
        index[n++] = v0 + 2 * a + 1; index[n++] = v0 + 2 * (ccw ? c : e) + 1; index[n++] = v0 + 2 * (ccw ? e : c) + 1;
      }
      let k0 = 0;
      for (const r of b.rings) {                                // walls, facing out
        const m = r.length / 2;
        for (let i = 0; i < m; i++) { const a = v0 + 2 * (k0 + i), c = v0 + 2 * (k0 + (i + 1) % m); index[n++] = a; index[n++] = c; index[n++] = c + 1; index[n++] = a; index[n++] = c + 1; index[n++] = a + 1; }
        k0 += m;
      }
    }
  }
  engine.setBuildings({ verts, index: index.subarray(0, n), start, top });
}

// ---------- colors ----------
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
// everything the engine colors with, for the current theme; under (0 to 1) fades the world to the dark underground view
export function palette(under) {
  const dark = theme() === 'dark', cs = getComputedStyle(document.documentElement), css = n => hexRGB(cs.getPropertyValue('--' + n).trim());
  const stops = RAMP[dark ? 'dark' : 'light'].slice(); while (stops.length < 5) stops.push(stops[stops.length - 1]);
  const voidCol = [0.016, 0.027, 0.039];
  const c = dark
    ? { fog: hexRGB('#0d1318'), sky: hexRGB('#05080c'), ground: hexRGB('#161f28'), casing: hexRGB('#0a0f14'), wall: hexRGB('#2a3743'), roof: hexRGB('#35424f'), win: 1, lot: 0.2, glass: 0.34, ghost: 0.13 }
    : { fog: hexRGB('#e6eaee'), sky: hexRGB('#c3d0dc'), ground: hexRGB('#e9edf0'), casing: hexRGB('#c4ccd3'), wall: hexRGB('#dfe4e8'), roof: hexRGB('#f6f8f9'), win: 0, band: 0.075, lot: 0.26, glass: 0.3, ghost: 0.1 };
  Object.assign(c, { ink: css('ink'), panel: css('panel'), road: css('road'), roadMajor: css('road-major'), water: css('water'), sewer: css('sewer'), storm: css('storm'), select: css('select'),
    window: hexRGB('#ffd98a'), under: [0.03, 0.055, 0.08], ramp: new Float32Array(stops.flatMap(s => hexRGB(s[1]))), rampT: new Float32Array(stops.map(s => s[0])) });
  if (under > 0) {
    c.fog = mix(c.fog, voidCol, under); c.sky = mix(c.sky, voidCol, under);
    c.wall = mix(c.wall, [0.55, 0.68, 0.8], under); c.roof = mix(c.roof, [0.62, 0.74, 0.86], under);
    c.ink = mix(c.ink, [0.75, 0.82, 0.88], under); c.road = mix(c.road, [0.1, 0.135, 0.17], under); c.roadMajor = mix(c.roadMajor, [0.14, 0.16, 0.17], under); c.casing = mix(c.casing, voidCol, under);
  }
  return c;
}

// ---------- highlights ----------
// Fill one of the engine's small "mark" layers (names begin with _) with the shape of a feature, and say how to draw it.
export function markFeature(engine, name, f, colors) {
  const b = new LineBatch(1), tile = () => 0;
  if (f.k === 'lot') { addPath(b, tile, f.pts, true, 0.6, 0, 0, 0); engine.setLines(name, b.finish()); return { name, color: colors.select, widthK: 1, wall: 16, core: null }; }
  if (f.k === 'bldg') { const r = f.b.rings[0], p = new Float32Array(r.length); for (let i = 0; i < r.length; i += 2) { p[i] = r[i]; p[i + 1] = -r[i + 1]; } addPath(b, tile, p, true, 0.6, 0, 0, 0); engine.setLines(name, b.finish()); return { name, color: colors.select, widthK: 1, wall: 8 }; }
  if (f.k === 'spot') { b.add(0, f.x, -f.y, f.x, -f.y, 0, 0.6, 0, 0, 0); engine.setLines(name, b.finish()); return { name, color: colors.select, widthK: 1, minPx: 9 }; }
  if (f.k === 'street') { addPath(b, tile, f.pts, false, 2, 0, 0, 0); engine.setLines(name, b.finish()); return { name, color: colors.select, widthK: 1, minPx: 4 }; }
  const s = SLOT[f.k], col = colors[f.k];
  if (f.pt) { const x = f.pts[0], y = -f.pts[1]; b.add(0, x, y, x, y, 0, 0.6, 0, 0, 0); b.add(0, x, y, x, y, 0, 0.45, 0, s, 0); engine.setLines(name, b.finish()); return { name, color: col, widthK: 1, minPx: 10, deep: true, core: colors.panel }; }
  addPath(b, tile, f.pts, false, pipeWidth(f), s, s, f.wb || 0); engine.setLines(name, b.finish());
  return { name, color: col, widthK: -1, minPx: 4.5, deep: true, flow: 16, core: colors.panel };       // widthK -1: use the pipe width of the moment
}

// the bright bead that shows where you are on a ride
export function markRide(engine, x, y, kind) {
  const b = new LineBatch(1), s = SLOT[kind] || 0;
  b.add(0, x, y, x, y, 0, 1.1, s, s, 0); engine.setLines('_ride', b.finish());
  return { name: '_ride', color: [1, 1, 1], widthK: 1, minPx: 8, deep: true };
}

// ---------- picking ----------
function rayBuilding(r, tMax, S) {       // the first building a ray meets before it reaches the ground
  const x1 = r.o[0] + r.d[0] * tMax, y1 = r.o[1] + r.d[1] * tMax;
  let best = null, bt = tMax;
  for (const b of buildingsNear(Math.min(r.o[0], x1), Math.min(r.o[1], y1), Math.max(r.o[0], x1), Math.max(r.o[1], y1))) {
    const z0 = (b.base - S.base) * S.exag, z1 = z0 + b.h * S.rise;
    const tIn = Math.max(0, (z1 - r.o[2]) / r.d[2]), tOut = Math.min(bt, (z0 - 3 - r.o[2]) / r.d[2]);
    if (tIn >= tOut) continue;
    const ax = r.o[0] + r.d[0] * tIn, ay = r.o[1] + r.d[1] * tIn, bx = r.o[0] + r.d[0] * tOut, by = r.o[1] + r.d[1] * tOut;
    if (Math.max(ax, bx) < b.bb[0] || Math.min(ax, bx) > b.bb[2] || Math.max(ay, by) < b.bb[1] || Math.min(ay, by) > b.bb[3]) continue;
    let inside = false; for (const ring of b.rings) if (inRing(ring, ax, ay)) inside = !inside;
    let t = inside ? tIn : Infinity;
    if (!inside) for (const p of b.rings) for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {       // through a wall
      const ex = p[i] - p[j], ey = p[i + 1] - p[j + 1], dx = bx - ax, dy = by - ay, den = dx * ey - dy * ex; if (!den) continue;
      const u = ((p[j] - ax) * ey - (p[j + 1] - ay) * ex) / den, w = ((p[j] - ax) * dy - (p[j + 1] - ay) * dx) / den;
      if (u >= 0 && u <= 1 && w >= 0 && w <= 1) t = Math.min(t, tIn + (tOut - tIn) * u);
    }
    if (t < bt) { bt = t; best = b; }
  }
  return best;
}
function segPx(px, py, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy, t = l2 ? clamp(((px - a.x) * dx + (py - a.y) * dy) / l2, 0, 1) : 0;
  return Math.hypot(px - a.x - t * dx, py - a.y - t * dy);
}
// What is at a screen point: pipes and markers nearest first, then the lot. Returns { list, building }.
export function pickAt(cam, px, py, S, coarse) {
  const hit = cam.groundHit(px, py); if (!hit) return { list: [] };
  const zOf = (x, y, slot) => (groundM(x, y) - S.base) * S.exag - S.depth[slot] * S.under;
  let building = null;
  if (S.on.buildings && S.under < 0.5) building = rayBuilding(hit.ray, hit.t, S);
  const list = [];
  if (!building) {
    const tol = coarse ? 17 : 9, reach = tol / (cam.matrices().pxPerCss / hit.t) + S.depthMax * S.under * 3 + 2, mx = hit.x, my = -hit.y, found = [];
    for (const f of near(mx - reach, my - reach, mx + reach, my + reach)) {
      const slot = SLOT[f.k]; if (!slot || !S.on[f.k]) continue;
      if (f.minor && !S.minorReach) continue; if (f.pt && !S.pointReach) continue;
      const p = f.pts; let d = Infinity;
      if (f.pt) { const s = cam.project(p[0], -p[1], zOf(p[0], -p[1], 0)); if (s) d = Math.hypot(px - s.x, py - s.y) * 0.6; }
      else {
        let a = cam.project(p[0], -p[1], zOf(p[0], -p[1], slot));
        for (let i = 2; i < p.length; i += 2) { const b = cam.project(p[i], -p[i + 1], zOf(p[i], -p[i + 1], slot)); if (a && b) d = Math.min(d, segPx(px, py, a, b)); a = b; }
      }
      if (d <= tol) found.push([d, f]);
    }
    found.sort((a, b) => a[0] - b[0]);
    for (const [, f] of found.slice(0, 11)) list.push(f);
  }
  const at = building ? { x: building.cx, y: -building.cy } : { x: hit.x, y: -hit.y };
  const lot = D.lots.length && (S.on.lots || building) ? lotAt(at.x, at.y) : null;
  if (lot) list.push(lot); else if (building) list.push({ k: 'bldg', b: building, bb: [building.bb[0], -building.bb[3], building.bb[2], -building.bb[1]] });
  if (!list.length) { const z = D.ev ? (groundFt(hit.x, hit.y)) : null; if (z != null) list.push({ k: 'spot', x: hit.x, y: -hit.y, z }); }
  return { list, building };
}
const groundFt = (wx, wy) => elevAt(wx, -wy);

// ---------- street names ----------
const RANK = { FREEWAY: 0, HIGHWAY: 0, MAJOR: 1, FRONTAGE: 2, LOCAL: 3, PRIVATE: 4 };
const seen = new Map();               // street name -> how visible its label is, so names fade rather than pop as buildings pass in front
export function drawLabels(g, cam, S, w, h, colors, instant) {
  g.clearRect(0, 0, w, h);
  if (!S.on.roads || cam.C.d > 2600) return false;
  const eye = cam.matrices().eye, hide = S.on.buildings && S.under < 0.5 && S.rise > 0.5 && D.buildings.length > 0;
  let tests = 0, busy = false; const live = new Set();
  const C = cam.C, reach = clamp(C.d * 1.5, 260, 1900), best = new Map();
  for (const f of near(C.tx - reach, -C.ty - reach, C.tx + reach, -C.ty + reach)) {
    if (f.k !== 'street' || !f.rec[1] || RANK[f.cls] == null) continue;
    const p = f.pts; let bi = 0, bl = 0;
    for (let i = 0; i + 3 < p.length; i += 2) { const l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); if (l > bl) { bl = l; bi = i; } }
    const ax = p[bi], ay = -p[bi + 1], bx = p[bi + 2], by = -p[bi + 3], mx = (ax + bx) / 2, my = (ay + by) / 2;
    const dist = Math.hypot(mx - C.tx, my - C.ty) + RANK[f.cls] * reach * 0.12 - Math.min(bl, 120);
    const cur = best.get(f.rec[1]); if (!cur || dist < cur.dist) best.set(f.rec[1], { dist, ax, ay, bx, by, mx, my, cls: f.cls, name: f.rec[1] });
  }
  const list = [...best.values()].sort((a, b) => a.dist - b.dist), placed = [];
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round';
  const ink = `rgb(${colors.ink.map(v => Math.round(v * 255)).join(',')})`, halo = `rgb(${colors.fog.map(v => Math.round(v * 255)).join(',')})`;
  for (const it of list) {
    if (placed.length >= 22) break;
    const m = cam.project(it.mx, it.my, (groundM(it.mx, it.my) - S.base) * S.exag); if (!m || m.x < 30 || m.x > w - 30 || m.y < 24 || m.y > h - 24) continue;
    const a = cam.project(it.ax, it.ay, (groundM(it.ax, it.ay) - S.base) * S.exag), b = cam.project(it.bx, it.by, (groundM(it.bx, it.by) - S.base) * S.exag); if (!a || !b) continue;
    const big = RANK[it.cls] <= 1, size = clamp((big ? 15 : 13) * Math.pow(900 / m.w, 0.22), 10.5, big ? 16 : 13.5);
    g.font = `600 ${size}px Barlow, "Segoe UI", Arial, sans-serif`;
    const text = title(it.name), tw = g.measureText(text).width, run = Math.hypot(b.x - a.x, b.y - a.y);
    if (run < tw * 0.55) continue;
    let ang = Math.atan2(b.y - a.y, b.x - a.x); if (ang > Math.PI / 2) ang -= Math.PI; else if (ang < -Math.PI / 2) ang += Math.PI;
    const r = tw / 2 + 8; if (placed.some(o => Math.hypot(o.x - m.x, o.y - m.y) < o.r + r * 0.72)) continue;
    let show = 1;
    if (hide && tests++ < 48) {                                  // is a building standing between the eye and this spot on the street?
      const gz = (groundM(it.mx, it.my) - S.base) * S.exag + 1.5, dx = it.mx - eye[0], dy = it.my - eye[1], dz = gz - eye[2], len = Math.hypot(dx, dy, dz);
      if (dz < -1 && rayBuilding({ o: eye, d: [dx / len, dy / len, dz / len] }, len - 4, S)) show = 0;
    }
    let vis = seen.get(it.name) ?? show; vis = instant ? show : vis + clamp(show - vis, -0.16, 0.16); seen.set(it.name, vis); live.add(it.name);
    if (vis !== show) busy = true;
    if (vis < 0.02) continue;
    placed.push({ x: m.x, y: m.y, r });
    g.save(); g.translate(m.x, m.y); g.rotate(ang);
    g.globalAlpha = clamp(1.25 - m.w / (reach * 1.7), 0, 1) * (1 - S.under * 0.45) * vis;
    g.lineWidth = 3.5; g.strokeStyle = halo; g.strokeText(text, 0, 0); g.fillStyle = ink; g.fillText(text, 0, 0);
    g.restore();
  }
  for (const n of seen.keys()) if (!live.has(n)) seen.delete(n);
  return busy;
}

// ---------- pipe rides ----------
// A main is mapped as many short pieces. A ride starts on one piece and keeps going through whichever piece
// continues most nearly straight ahead, until the line ends, turns back on itself or gets long.
const ends = {};
const nodeKey = (x, y) => Math.round(x * 2) + ',' + Math.round(y * 2);
export function ridePath(f, reverse) {
  if (!ends[f.k]) {
    const m = ends[f.k] = new Map();
    for (const o of D.feats) if (o.k === f.k && !o.pt && !o.minor) for (const e of [0, 1]) {
      const i = e ? o.pts.length - 2 : 0, key = nodeKey(o.pts[i], o.pts[i + 1]); let a = m.get(key); if (!a) m.set(key, a = []); a.push({ f: o, end: e });
    }
  }
  const seen = new Set([f]), parts = [{ f, rev: !!reverse }];
  let total = 0, cur = parts[0];
  for (let guard = 0; guard < 90 && total < 3200; guard++) {
    const p = cur.f.pts, n = p.length, i = cur.rev ? 0 : n - 2, j = cur.rev ? 2 : n - 4;
    const hx = p[i] - p[j], hy = p[i + 1] - p[j + 1], hl = Math.hypot(hx, hy) || 1;
    total += Math.hypot(p[n - 2] - p[0], p[n - 1] - p[1]);
    let best = null, score = 0.2;                              // must not double back
    for (const c of ends[f.k].get(nodeKey(p[i], p[i + 1])) || []) {
      if (seen.has(c.f)) continue;
      const q = c.f.pts, a = c.end ? q.length - 2 : 0, b = c.end ? q.length - 4 : 2, dx = q[b] - q[a], dy = q[b + 1] - q[a + 1], dl = Math.hypot(dx, dy) || 1;
      const s = (hx * dx + hy * dy) / (hl * dl) + (pipeInches(c.f) === pipeInches(cur.f) ? 0.15 : 0);
      if (s > score) { score = s; best = { f: c.f, rev: !!c.end }; }
    }
    if (!best) break;
    seen.add(best.f); parts.push(best); cur = best;
  }
  // one long line in world space, with the distance and the piece at every corner
  const xs = [], ys = [], ds = [], who = []; let d = 0;
  parts.forEach((part, pi) => {
    const p = part.f.pts, n = p.length / 2;
    for (let k = 0; k < n; k++) {
      const i = 2 * (part.rev ? n - 1 - k : k), x = p[i], y = -p[i + 1];
      if (xs.length) { const l = Math.hypot(x - xs[xs.length - 1], y - ys[ys.length - 1]); if (l < 0.05) continue; d += l; }
      xs.push(x); ys.push(y); ds.push(d); who.push(pi);
    }
  });
  return { parts, xs, ys, ds, who, length: d };
}
export function rideAt(path, s) {        // the point, piece and direction at a distance along a ride
  const ds = path.ds; s = clamp(s, 0, path.length);
  let lo = 0, hi = ds.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ds[m] <= s) lo = m; else hi = m; }
  const t = ds[hi] > ds[lo] ? (s - ds[lo]) / (ds[hi] - ds[lo]) : 0;
  return { x: path.xs[lo] + (path.xs[hi] - path.xs[lo]) * t, y: path.ys[lo] + (path.ys[hi] - path.ys[lo]) * t, part: path.who[hi] };
}
