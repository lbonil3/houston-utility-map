// Site report: everything the saved records say about one property, on one page, with a PDF to save or share.
// Sections: data, geometry, analysis, wording (one model feeds the page, the PDF and the copied text), site plan, page, PDF.
// The map (app.js) hands over what this file needs through initReport(api).
import { createPdf } from './pdf.js';

let A = null;                     // the map's helpers and data
let site = null, lotinfo = null, loading = null, cdf = null, downloads = null;
let cur = null;                   // the open report: { lot, an, model }
const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const SNAP_YEAR = 2026, SNAP_DATE = 'Dec 21, 2026';
const KINDS = ['water', 'sewer', 'storm'], LETTER = { water: 'W', sewer: 'S', storm: 'D' }, KIND_NAME = { water: 'Water', sewer: 'Sewer', storm: 'Storm drain' };
const MAIN_REACH = 150, LIST_REACH = 61;      // metres: how far to look for a main, and how far to list other mains (200 ft)
const LIGHT = { 'map-bg': '#e6eaee', panel: '#ffffff', ink: '#0f1a24', muted: '#586775', road: '#ffffff', 'road-major': '#f4e4ad',
  water: '#257de0', sewer: '#00b894', storm: '#f47230', select: '#ffcf33', label: '#33414e' };

// ---------- data ----------
function loadSite() {
  return loading || (loading = Promise.all([A.getJSON('site'), A.getJSON('lotinfo')]).then(([rows, info]) => {
    const S = {};
    for (const r of rows) {
      const shape = r[1], isPoint = typeof shape[0] === 'number';
      const bb = [Infinity, Infinity, -Infinity, -Infinity];
      const conv = c => {
        const p = new Float32Array(c.length);
        for (let i = 0; i < c.length; i += 2) {
          const x = c[i] * A.KX, y = -c[i + 1] * A.KY; p[i] = x; p[i + 1] = y;
          if (x < bb[0]) bb[0] = x; if (x > bb[2]) bb[2] = x; if (y < bb[1]) bb[1] = y; if (y > bb[3]) bb[3] = y;
        }
        return p;
      };
      const parts = isPoint ? [conv(shape)] : shape.map(conv);
      (S[r[0]] || (S[r[0]] = [])).push({ parts, bb, a: r.slice(2), point: isPoint });
    }
    site = S; lotinfo = info;
  }).catch(err => { loading = null; throw err; }));
}

// ---------- geometry (metres; y grows to the south) ----------
const inRings = (parts, x, y) => { let inside = false; for (const p of parts) if (A.inRing(p, x, y)) inside = !inside; return inside; };
const boxGap = (a, b) => Math.hypot(Math.max(0, a[0] - b[2], b[0] - a[2]), Math.max(0, a[1] - b[3], b[1] - a[3]));
// closest approach of two segments: [squared distance, point on the first, point on the second]
function segSeg(ax, ay, bx, by, cx, cy, dx, dy) {
  const ux = bx - ax, uy = by - ay, vx = dx - cx, vy = dy - cy, den = ux * vy - uy * vx;
  if (den) {
    const t = ((cx - ax) * vy - (cy - ay) * vx) / den, u = ((cx - ax) * uy - (cy - ay) * ux) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) { const x = ax + t * ux, y = ay + t * uy; return [0, x, y, x, y]; }
  }
  let best = [Infinity, 0, 0, 0, 0];
  const tryPoint = (px, py, sx, sy, ex, ey, onFirst) => {
    const wx = ex - sx, wy = ey - sy, l2 = wx * wx + wy * wy, t = l2 ? clamp(((px - sx) * wx + (py - sy) * wy) / l2, 0, 1) : 0;
    const qx = sx + t * wx, qy = sy + t * wy, d = (px - qx) * (px - qx) + (py - qy) * (py - qy);
    if (d < best[0]) best = onFirst ? [d, px, py, qx, qy] : [d, qx, qy, px, py];
  };
  tryPoint(ax, ay, cx, cy, dx, dy, true); tryPoint(bx, by, cx, cy, dx, dy, true);
  tryPoint(cx, cy, ax, ay, bx, by, false); tryPoint(dx, dy, ax, ay, bx, by, false);
  return best;
}
// from the lot outline to a line (or a ring when closed). 0 when they cross or the line starts inside the lot.
function lotTo(lot, pts, closed) {
  const L = lot.pts, m = L.length, n = pts.length;
  if (A.inRing(L, pts[0], pts[1])) return { d: 0, lx: pts[0], ly: pts[1], px: pts[0], py: pts[1], seg: 0 };
  let best = [Infinity, 0, 0, 0, 0], seg = 0;
  const last = closed ? n : n - 2;
  for (let i = 0; i < last && best[0] > 0; i += 2) {
    const ax = pts[i], ay = pts[i + 1], bx = pts[(i + 2) % n], by = pts[(i + 3) % n];
    for (let j = 0; j < m; j += 2) {
      const r = segSeg(L[j], L[j + 1], L[(j + 2) % m], L[(j + 3) % m], ax, ay, bx, by);
      if (r[0] < best[0]) { best = r; seg = i; if (!r[0]) break; }
    }
  }
  return { d: Math.sqrt(best[0]), lx: best[1], ly: best[2], px: best[3], py: best[4], seg };
}
function lotToPoint(lot, x, y) {
  const L = lot.pts, m = L.length;
  if (A.inRing(L, x, y)) return { d: 0, lx: x, ly: y, px: x, py: y };
  let best = [Infinity, 0, 0, 0, 0];
  for (let j = 0; j < m; j += 2) { const r = segSeg(L[j], L[j + 1], L[(j + 2) % m], L[(j + 3) % m], x, y, x, y); if (r[0] < best[0]) best = r; }
  return { d: Math.sqrt(best[0]), lx: best[1], ly: best[2], px: x, py: y };
}
// from the lot to a polygon with holes: 0 when they overlap
function lotToPoly(lot, parts, samples) {
  for (const s of samples) if (inRings(parts, s[0], s[1])) return { d: 0, lx: s[0], ly: s[1], px: s[0], py: s[1] };
  let best = { d: Infinity };
  for (const p of parts) { const r = lotTo(lot, p, true); if (r.d < best.d) best = r; if (!r.d) break; }
  return best;
}
function centroid(p) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) { const f = p[j] * p[i + 1] - p[i] * p[j + 1]; a += f; cx += (p[j] + p[i]) * f; cy += (p[j + 1] + p[i + 1]) * f; }
  return a ? { x: cx / (3 * a), y: cy / (3 * a) } : { x: p[0], y: p[1] };
}
// points spread evenly inside the lot, for "how much of the lot is in this zone" questions
function samplePoints(lot) {
  const bb = lot.bb, w = bb[2] - bb[0], h = bb[3] - bb[1], nx = clamp(Math.ceil(w / 0.75), 28, 64), ny = clamp(Math.ceil(h / 0.75), 28, 64), out = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const x = bb[0] + (i + 0.5) * w / nx, y = bb[1] + (j + 0.5) * h / ny;
    if (A.inRing(lot.pts, x, y)) out.push([x, y]);
  }
  if (!out.length) { const c = centroid(lot.pts); out.push([c.x, c.y]); }
  return out;
}
const COMPASS = ['east', 'northeast', 'north', 'northwest', 'west', 'southwest', 'south', 'southeast'];
const compass = (dx, dy) => COMPASS[((Math.round(Math.atan2(-dy, dx) / (Math.PI / 4)) % 8) + 8) % 8];
function toward(lot, c, r) {       // which way from the lot the thing lies
  if (r.d > 1) return compass(r.px - r.lx, r.py - r.ly);
  const dx = r.px - c.x, dy = r.py - c.y;
  return Math.hypot(dx, dy) < 2 ? null : compass(dx, dy);
}
function pctBelow(ft) {            // share of the mapped area that is lower than this height
  if (!A.ev) return null;
  if (!cdf) {
    const ev = A.ev, n = ev.length, max = A.tone.length - 1, hist = new Uint32Array(max + 1);
    for (let i = 0; i < n; i++) hist[ev[i]]++;
    cdf = new Float32Array(max + 1); let run = 0;
    for (let v = 0; v <= max; v++) { run += hist[v]; cdf[v] = run / n; }
  }
  return cdf[clamp(Math.round((ft + A.T.offset) / A.T.step), 0, cdf.length - 1)];
}

// ---------- analysis ----------
function lineFacts(f) {
  const r = f.rec;
  if (f.k === 'water') return { sizeTxt: r[2] > 0 ? r[2] + '″' : null, mat: A.matCode(r[3]), year: r[4], plan: r[6],
    type: /Transmission/.test(r[1] || '') ? 'transmission main' : /Main/.test(r[1] || '') ? 'water main' : (r[1] || 'water line').toLowerCase() };
  if (f.k === 'sewer') return { sizeTxt: r[2] > 0 ? r[2] + '″' : null, mat: A.matCode(r[3]), year: r[4], plan: r[6],
    relined: r[10] ? r[10].toLowerCase() + (r[11] ? ' in ' + r[11] : '') : null,
    type: /Force/.test(r[1] || '') ? 'sewer force main' : /Siphon/.test(r[1] || '') ? 'sewer siphon' : /Gravity/.test(r[1] || '') ? 'sewer main' : 'sewer line' };
  const box = r[3] && r[4] !== 'Round';
  return { sizeTxt: r[2] == null ? null : box ? `${r[2]}″ × ${r[3]}″` : r[2] + '″', mat: A.matCode(r[5]), year: r[6], plan: r[8],
    type: r[1] === 'Collector' ? (box ? 'box storm sewer' : 'storm sewer') : 'storm ' + (r[1] || 'line').toLowerCase() };
}
const lineLabel = x => [x.sizeTxt, x.mat, x.type].filter(Boolean).join(' ');
function streetAt(streets, x, y, reach) {
  let best = reach, name = null;
  for (const f of streets) {
    if (!f.rec[1] || x < f.bb[0] - best || x > f.bb[2] + best || y < f.bb[1] - best || y > f.bb[3] + best) continue;
    const p = f.pts;
    for (let i = 0; i + 3 < p.length; i += 2) { const d = A.segDist(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]); if (d < best) { best = d; name = f.rec[1]; } }
  }
  return name ? A.title(name) : null;
}
function utilities(lot, c) {
  const bb = lot.bb, R = MAIN_REACH, list = A.near(bb[0] - R, bb[1] - R, bb[2] + R, bb[3] + R);
  const streets = list.filter(f => f.k === 'street'), out = {};
  for (const k of KINDS) out[k] = { mains: [], minor: [], points: [] };
  for (const f of list) {
    const g = out[f.k]; if (!g || boxGap(bb, f.bb) > R) continue;
    if (f.pt) { const r = lotToPoint(lot, f.pts[0], f.pts[1]); if (r.d <= R) g.points.push({ f, ...r, dir: toward(lot, c, r) }); continue; }
    const r = lotTo(lot, f.pts, false); if (r.d > R) continue;
    (f.minor ? g.minor : g.mains).push({ f, ...r });
  }
  for (const k of KINDS) {
    const g = out[k];
    g.mains.sort((a, b) => a.d - b.d); g.points.sort((a, b) => a.d - b.d); g.minor.sort((a, b) => a.d - b.d);
    // a main is mapped as many short pieces; keep the nearest piece of each distinct pipe
    const seen = new Set(), distinct = [];
    for (const m of g.mains) {
      m.facts = lineFacts(m.f); m.label = lineLabel(m.facts);
      const key = m.label + '|' + m.facts.year;
      if (seen.has(key)) continue; seen.add(key);
      m.dir = toward(lot, c, m); m.along = streetAt(streets, m.px, m.py, 30);
      distinct.push(m);
    }
    g.near = distinct[0] || null;
    g.list = distinct.filter((m, i) => i === 0 || m.d <= LIST_REACH).slice(0, 3);
    g.service = g.minor.filter(m => m.d < 1.5 && /^(Commercial|Residential|Fire|Irrigation) Service$/.test(m.f.rec[1] || '')).map(m => { m.facts = lineFacts(m.f); return m; });
  }
  // streets the lot faces: centre lines within about 70 ft of the lot line
  const fronts = new Map();
  for (const f of streets) {
    if (!f.rec[1] || f.cls === 'RAMP' || boxGap(bb, f.bb) > 22) continue;
    const r = lotTo(lot, f.pts, false);
    if (r.d <= 22 && (!fronts.has(f.rec[1]) || fronts.get(f.rec[1]) > r.d)) fronts.set(f.rec[1], r.d);
  }
  out.fronts = [...fronts].sort((a, b) => a[1] - b[1]).slice(0, 4).map(a => A.title(a[0]));
  return out;
}
const ZRANK = { X: 0, X500: 1, AE: 2, FW: 3 };
function flood(lot, c, samples, stats) {
  const zones = site.fz || [], bb = lot.bb, share = { X: 0, X500: 0, AE: 0, FW: 0 };
  const cand = zones.filter(z => boxGap(bb, z.bb) === 0);
  for (const s of samples) {
    let z = 'X';
    for (const q of cand) if (ZRANK[q.a[0]] > ZRANK[z] && inRings(q.parts, s[0], s[1])) z = q.a[0];
    share[z]++;
  }
  for (const k in share) share[k] /= samples.length;
  const out = { share, inSfha: share.AE + share.FW > 0.005, in500: share.X500 > 0.005, sfha: null, bfe: null };
  let best = { d: Infinity };                 // nearest edge of the 1% (100-year) floodplain
  if (!out.inSfha) {
    for (const z of zones) {
      if (z.a[0] === 'X500' || boxGap(bb, z.bb) >= best.d) continue;
      const r = lotToPoly(lot, z.parts, samples); if (r.d < best.d) best = r;
    }
    if (best.d < Infinity) out.sfha = { d: best.d, dir: toward(lot, c, best) };
  }
  if (out.inSfha || best.d < 150) {           // a base flood elevation only means something close to the floodplain
    let b = { d: Infinity };
    for (const l of site.bf || []) {
      if (boxGap(bb, l.bb) >= b.d) continue;
      for (const p of l.parts) { const r = lotTo(lot, p, false); if (r.d < b.d) b = { ...r, elev: l.a[0] }; }
    }
    if (b.d < 600) out.bfe = { elev: b.elev, d: b.d, dir: toward(lot, c, b), low: stats ? stats.min : null };
  }
  return out;
}
function easements(lot, c, samples) {
  const out = [], bb = lot.bb;
  for (const e of site.ez || []) {
    if (boxGap(bb, e.bb) > 8) continue;
    const r = lotToPoly(lot, e.parts, samples); if (r.d > 8) continue;
    const [type, width, owner] = e.a;
    out.push({ d: r.d, label: `${width ? width + ' ft ' : ''}${type ? type.toLowerCase() : 'unspecified'} easement`, owner, shape: e, src: 'Utility easement map' });
  }
  for (const e of site.el || []) {
    if (boxGap(bb, e.bb) > 8) continue;
    let d = Infinity; for (const p of e.parts) d = Math.min(d, lotTo(lot, p, false).d);
    if (d > 8) continue;
    const row = e.a[0] === 'Street right of way';
    out.push({ d, label: row ? 'Street right-of-way parcel' : e.a[0] + ' easement parcel', owner: 'City of Houston', ref: e.a[1], shape: e, src: 'City survey parcel', row });
  }
  for (const e of site.ep || []) {
    if (boxGap(bb, e.bb) > 3) continue;
    const r = lotToPoint(lot, e.parts[0][0], e.parts[0][1]); if (r.d > 3) continue;
    out.push({ d: r.d, label: 'Water meter easement', owner: 'City of Houston', ref: e.a[1], shape: e, src: 'City survey parcel' });
  }
  // the same easement is often drawn as several pieces; list it once
  const seen = new Map();
  for (const e of out.sort((a, b) => a.d - b.d)) {
    const key = [e.label, e.owner, e.ref, e.d < 0.6].join('|');
    if (seen.has(key)) seen.get(key).count++; else seen.set(key, Object.assign(e, { count: 1 }));
  }
  return [...seen.values()];
}
function work(lot, c) {
  const bb = lot.bb, projects = new Map(), permits = [];
  for (const p of site.cp || []) {
    if (boxGap(bb, p.bb) > LIST_REACH) continue;
    let d = Infinity; for (const part of p.parts) { d = Math.min(d, lotTo(lot, part, false).d); if (d > LIST_REACH && boxGap(bb, p.bb) > LIST_REACH) break; }
    if (d > LIST_REACH) continue;
    const [cat, no, desc, stage, start, end] = p.a, key = no + '|' + desc;
    if (!projects.has(key) || projects.get(key).d > d) projects.set(key, { d, cat, no, desc, stage, start, end });
  }
  for (const p of site.mp || []) {
    if (boxGap(bb, p.bb) > 46) continue;
    let d = Infinity; for (const part of p.parts) d = Math.min(d, lotTo(lot, part, false).d);
    if (d > 46) continue;
    const [type, status, company, street, b0, b1, side, lanes, from, to, sidewalk, no] = p.a;
    permits.push({ d, type, status, company, street, b0, b1, side, lanes, from, to, sidewalk, no });
  }
  return { projects: [...projects.values()].sort((a, b) => a.d - b.d), permits: permits.sort((a, b) => a.d - b.d) };
}
function place(c) {
  const at = kind => { for (const z of site[kind] || []) if (c.x >= z.bb[0] && c.x <= z.bb[2] && c.y >= z.bb[1] && c.y <= z.bb[3] && inRings(z.parts, c.x, c.y)) return z.a; return null; };
  return { council: at('cd'), sn: at('sn'), historic: at('hd'), minlot: at('ml'), buildline: at('bl'), watershed: at('ws'), cbd: !!at('cb') };
}
function analyze(lot) {
  let c = centroid(lot.pts);
  const samples = samplePoints(lot);
  if (!A.inRing(lot.pts, c.x, c.y)) c = { x: samples[0][0], y: samples[0][1] };       // an L-shaped lot: use a point that is on it
  const stats = A.lotStats(lot), area = lot.area || (lot.area = A.ringArea(lot.pts));
  let fall = null;
  if (stats && stats.lo && stats.max - stats.min >= 0.3) {
    const run = Math.hypot(stats.lo.x - stats.hi.x, stats.lo.y - stats.hi.y);
    fall = { ft: stats.max - stats.min, dir: run > 2 ? compass(stats.lo.x - stats.hi.x, stats.lo.y - stats.hi.y) : null, run };
  }
  const ext = A.extent, edge = lot.bb[0] - LIST_REACH < ext.x0 || lot.bb[2] + LIST_REACH > ext.x1 || lot.bb[1] - LIST_REACH < ext.y0 || lot.bb[3] + LIST_REACH > ext.y1;
  return { lot, c, samples, stats, fall, area, edge, areaSqft: area * A.SQFT, info: (lotinfo && lotinfo[lot.li]) || [], lonLat: A.lonLat(c.x, c.y),
    below: stats ? pctBelow(stats.mean) : null, util: utilities(lot, c), flood: flood(lot, c, samples, stats), ease: easements(lot, c, samples),
    work: work(lot, c), place: place(c) };
}

// ---------- wording: one model feeds the page, the PDF and the copied text ----------
const n0 = v => Math.round(v).toLocaleString('en-US');
const feet = m => n0(m * A.FT) + ' ft';
function away(r, noun) {           // "34 ft north", "at the lot line", "crosses the lot"
  if (r.d < 0.15) return noun === 'point' ? 'on the lot' : 'crosses the lot';
  if (r.d * A.FT < 1.5) return 'at the lot line';
  return feet(r.d) + (r.dir ? ' ' + r.dir : '');
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const when = d => d ? `${MONTHS[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}, ${d.slice(0, 4)}` : null;
const monthYear = d => d ? `${MONTHS[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}` : null;
const pct = v => v > 0.995 ? 'all' : v < 0.01 ? 'under 1%' : Math.round(v * 100) + '%';
const company = t => t ? t.replace(/\b([A-Z])([A-Z']+)\b/g, (m, a, b) => /^(LLC|LP|LLP|INC|USA|TX|HCC|II|III|IV|JV|PC|CO|AT&T)$/.test(m) ? m : a + b.toLowerCase()) : t;
const sentence = t => t ? t.charAt(0).toUpperCase() + t.slice(1) : t;

function buildModel(an) {
  const { lot, stats, util, flood: fl, info } = an, r = lot.rec;
  const [zip, legal, bldg, hcadLand, keymap] = info;
  const address = r[2] ? A.title(r[2]) : 'Lot with no address';
  const use = A.useName(r[3]);
  const m = { title: address, file: 'Site report - ' + address.replace(/[^\w\s-]/g, '').trim() + '.pdf',
    sub: [`Houston, TX${zip ? ' ' + zip : ''}`, use, r[4] ? 'built ' + r[4] : null].filter(Boolean).join(' · '),
    stamp: 'From records saved ' + SNAP_DATE, facts: [], sections: [],
    alert: an.edge ? 'This lot is within 200 ft of the edge of the saved sample area. Pipes and terrain beyond the edge are not in this copy, so a closer line may exist than the ones listed here.' : null };

  // at a glance
  const ac = an.areaSqft / 43560;
  m.facts.push({ k: 'Lot size', v: n0(an.areaSqft), u: 'sq ft', note: ac >= 0.1 ? ac.toFixed(2) + ' acres' : 'from the map outline' });
  m.facts.push(stats ? { k: 'Ground', v: stats.mean.toFixed(1), u: 'ft', note: stats.max - stats.min < 0.05 ? 'level' : `${stats.min.toFixed(1)} to ${stats.max.toFixed(1)} ft` }
    : { k: 'Ground', v: 'n/a', u: '', note: A.ev ? 'Lot is at the edge of the saved terrain' : 'Elevation not available' });
  m.facts.push({ k: 'FEMA flood zone', v: fl.inSfha ? 'AE' : 'X', u: '',
    note: fl.share.FW > 0.005 ? 'Includes floodway' : fl.inSfha ? '100-year floodplain' : fl.in500 ? '500-year floodplain' : 'Outside mapped floodplains' });
  for (const k of KINDS) {
    const near = util[k].near;
    m.facts.push({ k: KIND_NAME[k] + ' main', kind: k, v: near ? near.facts.sizeTxt || 'Size n/a' : null, u: '',
      note: near ? (near.d < 0.15 ? 'crosses the lot' : near.d * A.FT < 1.5 ? 'at the lot line' : feet(near.d) + ' away') : `None within ${n0(MAIN_REACH * A.FT / 10) * 10} ft` });
  }

  // utilities
  const groups = KINDS.map(k => {
    const g = util[k], items = g.list.map(x => {
      const f = x.facts, bits = [f.year ? `Installed ${f.year}, ${SNAP_YEAR - f.year < 1 ? 'new' : SNAP_YEAR - f.year + ' years old'}` : 'Install year not recorded'];
      if (x.along) bits.push('along ' + x.along);
      if (f.relined) bits.push('renewed by ' + f.relined);
      return { title: sentence(x.label), right: away(x), detail: bits.join(' · ') };
    });
    if (!items.length) items.push({ title: `No ${KIND_NAME[k].toLowerCase()} main mapped within ${n0(MAIN_REACH * A.FT / 10) * 10} ft`, right: '', detail: 'The city may still serve the lot; ask Houston Public Works.' });
    const rows = [], pt = type => g.points.find(p => !type || p.f.rec[3] === type);
    if (k === 'water') {
      const h = pt('Fire Hydrant');
      rows.push(['Nearest fire hydrant', h ? away(h, 'point') : 'None mapped within 500 ft']);
      const sv = [...new Set(g.service.map(x => [x.facts.sizeTxt, x.facts.type].filter(Boolean).join(' ')))];
      rows.push(['Service lines mapped at the lot', sv.length ? sv.slice(0, 4).join(', ') : 'None mapped. The city maps few house services.']);
    } else if (k === 'sewer') {
      const h = pt('Manhole');
      rows.push(['Nearest manhole', h ? away(h, 'point') + (h.f.rec[7] ? `, number ${h.f.rec[7]}` : '') : 'None mapped within 500 ft']);
    } else {
      const h = g.points[0], t = h && h.f.rec[3] && h.f.rec[3] !== 'Other' ? h.f.rec[3].replace(' Inlet', '') : null;
      rows.push(['Nearest inlet', h ? away(h, 'point') + (t ? `, type ${t}` : '') : 'None mapped within 500 ft']);
    }
    return { kind: k, letter: LETTER[k], name: KIND_NAME[k], items, rows };
  });
  m.sections.push({ id: 'utilities', title: 'Utilities at the lot', groups,
    lead: 'Distances run from the lot line to each pipe as the city has it mapped. Letters match the site plan.',
    note: 'Mapped positions are approximate. Size, material and age come from city records and can be missing or out of date.' });

  // ground
  if (stats) {
    const flat = !an.fall;
    let lead = flat ? `The ground on this lot is close to level at ${stats.mean.toFixed(1)} ft above NAVD88.`
      : `The ground runs from ${stats.min.toFixed(1)} to ${stats.max.toFixed(1)} ft above NAVD88 and averages ${stats.mean.toFixed(1)} ft. It falls ${an.fall.ft.toFixed(1)} ft${an.fall.dir ? ' toward the ' + an.fall.dir : ''}.`;
    const rows = [['Average', stats.mean.toFixed(1) + ' ft'], ['Lowest', stats.min.toFixed(1) + ' ft'], ['Highest', stats.max.toFixed(1) + ' ft']];
    if (!flat) rows.push(['Fall across the lot', an.fall.ft.toFixed(1) + ' ft' + (an.fall.dir ? ', low side to the ' + an.fall.dir : '')]);
    if (an.below != null) rows.push(['Compared with the mapped area', an.below >= 0.5 ? `Higher than ${Math.round(an.below * 100)}% of it` : `Lower than ${Math.round((1 - an.below) * 100)}% of it`]);
    m.sections.push({ id: 'ground', title: 'Ground', lead, rows, bar: stats,
      note: `Bare ground from 2024 USGS lidar, read at ${n0(stats.n)} point${stats.n === 1 ? '' : 's'} inside the lot outline. Under a building the ground is estimated. This is not the floor height.` });
  } else m.sections.push({ id: 'ground', title: 'Ground', lead: A.ev ? 'This lot lies at the edge of the saved terrain, so its ground elevation is not in this report.' : 'Ground elevation could not be read in this browser.' });

  // flood
  {
    const s = fl.share, rows = [];
    let lead;
    if (s.FW > 0.995) lead = `FEMA's flood map puts all of this lot in the regulatory floodway, the part of the 100-year floodplain (Zone AE) that must stay clear to carry flood water.`;
    else if (s.FW > 0.005) lead = `FEMA's flood map puts ${pct(s.FW)} of this lot in the regulatory floodway. Counting the floodway, ${pct(s.AE + s.FW)} of the lot is in the 1% annual chance (100-year) floodplain, Zone AE.`;
    else if (fl.inSfha) lead = `FEMA's flood map puts ${pct(s.AE)} of this lot in the 1% annual chance (100-year) floodplain, Zone AE.`;
    else if (fl.in500) lead = `FEMA's flood map puts ${pct(s.X500)} of this lot in the 0.2% annual chance (500-year) floodplain, shaded Zone X. None of it is in the 100-year floodplain.`;
    else lead = `FEMA's flood map puts this lot in Zone X, outside the 100-year and 500-year floodplains.`;
    if (fl.inSfha || fl.in500) {
      if (s.FW > 0.005) rows.push(['In the floodway', pct(s.FW) + ' of the lot']);
      if (s.AE > 0.005) rows.push(['In the 100-year floodplain (AE)', pct(s.AE) + ' of the lot']);
      if (s.X500 > 0.005) rows.push(['In the 500-year floodplain', pct(s.X500) + ' of the lot']);
      if (s.X > 0.005) rows.push(['Outside both', pct(s.X) + ' of the lot']);
    }
    if (fl.sfha) rows.push(['Nearest 100-year floodplain', feet(fl.sfha.d) + (fl.sfha.dir ? ' to the ' + fl.sfha.dir : '')]);
    if (fl.bfe) {
      rows.push(['Nearest base flood elevation', `${fl.bfe.elev} ft` + (fl.bfe.d > 1 ? `, mapped ${feet(fl.bfe.d)} ${fl.bfe.dir || 'away'}` : ', crossing the lot')]);
      if (fl.bfe.low != null) { const diff = fl.bfe.low - fl.bfe.elev; rows.push(['Lowest ground on the lot', `${fl.bfe.low.toFixed(1)} ft, ${Math.abs(diff).toFixed(1)} ft ${diff >= 0 ? 'above' : 'below'} that level`]); }
    }
    m.sections.push({ id: 'flood', title: 'Flood zone', lead, rows,
      note: 'FEMA flood insurance rate map as held by the city, panels effective 2007 to 2017. Streets can flood outside these zones. This is not a flood determination; a lender or surveyor makes that from the official map.' });
  }

  // easements
  {
    const list = an.ease, items = list.slice(0, 7).map(e => ({ title: sentence(e.label) + (e.count > 1 ? ` (${e.count} pieces)` : ''),
      right: e.d < 0.6 ? 'on the lot' : feet(e.d) + ' away',
      detail: [e.owner, e.ref ? 'parcel ' + e.ref : null, e.src].filter(Boolean).join(' · ') }));
    if (list.length > 7) items.push({ title: `${list.length - 7} more nearby`, right: '', detail: '' });
    m.sections.push({ id: 'easements', title: 'Easements on record', items,
      lead: list.length ? `The city's maps show ${list.length === 1 ? 'one easement or right-of-way parcel' : list.length + ' easements or right-of-way parcels'} on or within 25 ft of this lot.` : `The city's maps show no easement on or within 25 ft of this lot.`,
      note: 'Only easements the city has mapped. Easements on the recorded plat or in private deeds are not here, so check the plat and a title commitment.' });
  }

  // work nearby
  {
    const items = [];
    for (const p of an.work.projects.slice(0, 6)) {
      const span = p.start && p.end ? `${monthYear(p.start)} to ${monthYear(p.end)}` : null;
      const stage = p.stage === 'Construction' ? 'under construction' + (span ? ', scheduled ' + span : '') : (p.stage ? 'in ' + p.stage.toLowerCase() : 'stage not recorded') + (span ? ', construction scheduled ' + span : ', no construction dates set');
      items.push({ title: p.desc, right: p.d * A.FT < 1.5 ? 'at the lot' : feet(p.d) + ' away', detail: `City capital project ${p.no} · ${p.cat.toLowerCase()} · ${stage}` });
    }
    for (const p of an.work.permits.slice(0, 6)) {
      const block = p.b0 ? `${p.b0}${p.b1 && p.b1 !== p.b0 ? ' to ' + p.b1 : ''} block of ${A.title(p.street || '')}` : A.title(p.street || 'street not recorded');
      const what = p.type === 'Sidewalk Impairment' ? 'Sidewalk closure' : p.lanes ? `Lane closure, ${p.lanes} lane${p.lanes > 1 ? 's' : ''}` : 'Roadway obstruction';
      items.push({ title: `${what}, ${block}${p.side ? (/^both/i.test(p.side) ? ', both sides' : ', ' + p.side.toLowerCase() + ' side') : ''}`, right: p.d * A.FT < 1.5 ? 'at the lot' : feet(p.d) + ' away',
        detail: [`Permit ${p.no}`, company(p.company), `${when(p.from)} to ${when(p.to)}`, /ISSUED|APPROVED/.test(p.status || '') ? null : sentence((p.status || '').toLowerCase())].filter(Boolean).join(' · ') });
    }
    const np = an.work.projects.length, nm = an.work.permits.length, more = Math.max(0, np - 6) + Math.max(0, nm - 6);
    if (more) items.push({ title: `${more} more nearby`, right: '', detail: '' });
    m.sections.push({ id: 'work', title: 'Work nearby', items,
      lead: np + nm ? `${np ? (np === 1 ? 'One city capital project' : np + ' city capital projects') + ' within 200 ft' : 'No city capital project within 200 ft'}, and ${nm ? (nm === 1 ? 'one street or sidewalk closure permit' : nm + ' street or sidewalk closure permits') + ' within 150 ft' : 'no street or sidewalk closure permit within 150 ft'}.`
        : 'No city capital project within 200 ft and no street or sidewalk closure permit within 150 ft.',
      note: 'Closure permits show who is working in the street now. Building permits for the property itself are kept in a different city system and are not included.' });
  }

  // property and location
  {
    const p = an.place, rows = [['Address', address + (zip ? ', Houston, TX ' + zip : '')]];
    if (r[1]) rows.push(['HCAD account', r[1]]);
    if (r[5] > 1) rows.push(['Tax accounts on this outline', String(r[5])]);
    if (legal) rows.push(['Legal description', legal]);
    if (use) rows.push(['Land use', use]);
    if (r[4]) rows.push(['Year built', String(r[4])]);
    if (bldg) rows.push(['Building area', n0(bldg) + ' sq ft (HCAD)']);
    rows.push(['Lot size', n0(an.areaSqft) + ' sq ft from the map outline' + (hcadLand ? `, ${n0(hcadLand)} sq ft in HCAD records` : '')]);
    if (util.fronts.length) rows.push(['Streets at the lot', util.fronts.join(', ')]);
    if (p.council) rows.push(['Council district', 'District ' + p.council[0]]);
    if (p.sn) rows.push(['Super neighborhood', A.title(p.sn[0])]);
    rows.push(['Historic district', p.historic ? p.historic[0] + (p.historic[1] ? ', since ' + p.historic[1] : '') : 'None']);
    if (p.minlot) rows.push(['Minimum lot size rule', `${n0(p.minlot[0])} sq ft` + (p.minlot[1] ? `, ordinance ${p.minlot[1]}` : '')]);
    if (p.buildline) rows.push(['Special building line', `${p.buildline[0]} ft` + (p.buildline[1] ? `, ordinance ${p.buildline[1]}` : '')]);
    if (p.cbd) rows.push(['Central business district', 'Yes']);
    if (p.watershed) rows.push(['Watershed', A.title(p.watershed[0])]);
    if (keymap) rows.push(['Key Map', keymap]);
    rows.push(['Coordinates', `${an.lonLat[1].toFixed(5)}, ${an.lonLat[0].toFixed(5)}`]);
    m.sections.push({ id: 'property', title: 'Property and location', rows,
      note: 'Parcel facts are from Harris Central Appraisal District, tax year 2024. Owner names and values are left out.' });
  }

  m.sections.push({ id: 'sources', title: 'Sources and limits', paras: [
    'Water and sewer lines: Houston Public Works, saved ' + SNAP_DATE + '. Storm drains: Houston Public Works, mains last edited July 2024.',
    'Ground: USGS 3DEP one-meter lidar model, flown February 2024 to January 2025, feet above NAVD88.',
    'Flood zones, easements, capital projects, closure permits and districts: City of Houston map services, saved ' + SNAP_DATE + '.',
    'Reference only. Positions are approximate and not survey grade. Verify in the field, order a survey and title work before relying on it, and call 811 before digging.'] });
  return m;
}
function plainText(m) {
  const out = ['SITE REPORT', m.title, m.sub, m.stamp, ''];
  if (m.alert) out.push('Note: ' + m.alert, '');
  for (const f of m.facts) out.push(`${f.k}: ${f.v == null ? '' : f.v + (f.u ? ' ' + f.u : '')}${f.note ? (f.v == null ? '' : ', ') + f.note : ''}`);
  for (const s of m.sections) {
    out.push('', s.title.toUpperCase());
    if (s.lead) out.push(s.lead);
    for (const g of s.groups || []) { out.push('', g.name); for (const it of g.items) out.push(`- ${it.title}${it.right ? ' (' + it.right + ')' : ''}${it.detail ? '. ' + it.detail : ''}`); for (const [k, v] of g.rows) out.push(`- ${k}: ${v}`); }
    for (const it of s.items || []) out.push(`- ${it.title}${it.right ? ' (' + it.right + ')' : ''}${it.detail ? '. ' + it.detail : ''}`);
    for (const [k, v] of s.rows || []) out.push(`${k}: ${v}`);
    for (const p of s.paras || []) out.push(p);
    if (s.note) out.push(s.note);
  }
  return out.join('\n');
}

// ---------- site plan ----------
function hatch(g, color, kind) {         // flood zones are told apart by pattern, so the pipe colors stay free
  const c = document.createElement('canvas'); c.width = c.height = kind === 'X500' ? 10 : 8;
  const h = c.getContext('2d'); h.strokeStyle = h.fillStyle = color; h.lineWidth = 1; h.lineCap = 'square';
  if (kind === 'X500') { h.beginPath(); h.arc(2.5, 2.5, 1, 0, 6.2832); h.arc(7.5, 7.5, 1, 0, 6.2832); h.fill(); }
  else { h.beginPath(); h.moveTo(-2, 10); h.lineTo(10, -2); h.moveTo(-2, 2); h.lineTo(2, -2); h.moveTo(6, 10); h.lineTo(10, 6); if (kind === 'FW') { h.moveTo(-2, -2); h.lineTo(10, 10); } h.stroke(); }
  return g.createPattern(c, 'repeat');
}
function shade(u0, v0, u1, v1, themeName) {   // the terrain tint and hillshade for one window of the elevation grid
  const T = A.T, ev = A.ev, tone = A.tone, GW = T.width, GH = T.height, w = u1 - u0, h = v1 - v0, stops = A.RAMP[themeName], dark = themeName === 'dark';
  const hex = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
  const ext = A.extent, cw = (ext.x1 - ext.x0) / GW, ch = (ext.y1 - ext.y0) / GH;
  const kx = T.step * 0.3048 / (2 * cw) * 6, ky = T.step * 0.3048 / (2 * ch) * 6, gain = dark ? 1.7 : 1.25;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'), img = g.createImageData(w, h), d = img.data;
  for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) {
    const gx = u0 + x, gy = v0 + y, i = gy * GW + gx, t = tone[ev[i]];
    let k = 1; while (k < stops.length - 1 && stops[k][0] < t) k++;
    const [t0, c0] = stops[k - 1], [t1, c1] = stops[k], a = hex(c0), b = hex(c1), u = clamp((t - t0) / (t1 - t0), 0, 1);
    const nx = -(ev[i + (gx < GW - 1 ? 1 : 0)] - ev[i - (gx > 0 ? 1 : 0)]) * kx, ny = -(ev[i + (gy < GH - 1 ? GW : 0)] - ev[i - (gy > 0 ? GW : 0)]) * ky;
    const sh = (-0.5 * nx - 0.5 * ny + 0.7071) / Math.sqrt(nx * nx + ny * ny + 1) - 0.7071, mul = clamp(1 + gain * sh, 0.45, 1.5);
    for (let j = 0; j < 3; j++) d[o + j] = (a[j] + (b[j] - a[j]) * u) * mul;
    d[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c;
}
function along(p, seg, x, y, dist) {          // the point "dist" metres along a line from (x, y), which lies on segment "seg"
  let i = seg, cx = x, cy = y, left = Math.abs(dist);
  const dir = dist >= 0 ? 1 : -1;
  for (;;) {
    const j = dir > 0 ? i + 2 : i;                       // the vertex we are walking toward
    if (j < 0 || j + 1 >= p.length) return { x: cx, y: cy };
    const l = Math.hypot(p[j] - cx, p[j + 1] - cy);
    if (l >= left) return { x: cx + (p[j] - cx) * left / (l || 1), y: cy + (p[j + 1] - cy) * left / (l || 1) };
    left -= l; cx = p[j]; cy = p[j + 1]; i += dir * 2;
    if (i < 0 || i + 3 >= p.length + (dir > 0 ? 2 : 0)) return { x: cx, y: cy };
  }
}
function drawPlan(canvas, an, { themeName, w, h, dpr }) {
  const C = themeName === A.theme() ? A.colors : LIGHT, lot = an.lot;
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.lineCap = 'round'; g.lineJoin = 'round';
  // frame: the lot, the nearest mains, and some breathing room
  let [x0, y0, x1, y1] = lot.bb;
  for (const k of KINDS) { const m = an.util[k].near; if (m && m.d < 70) { x0 = Math.min(x0, m.px); x1 = Math.max(x1, m.px); y0 = Math.min(y0, m.py); y1 = Math.max(y1, m.py); } }
  const pad = Math.max(26, 0.3 * Math.max(x1 - x0, y1 - y0));
  x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  const s = Math.min(w / (x1 - x0), h / (y1 - y0)), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const X = x => (x - cx) * s + w / 2, Y = y => (y - cy) * s + h / 2;
  const vx0 = cx - w / 2 / s, vx1 = cx + w / 2 / s, vy0 = cy - h / 2 / s, vy1 = cy + h / 2 / s;
  const seen = bb => !(bb[2] < vx0 || bb[0] > vx1 || bb[3] < vy0 || bb[1] > vy1);
  const trace = (p, close) => { g.moveTo(X(p[0]), Y(p[1])); for (let i = 2; i < p.length; i += 2) g.lineTo(X(p[i]), Y(p[i + 1])); if (close) g.closePath(); };
  const stroke = (list, color, width, alpha, dash, close) => {
    if (!list.length) return;
    g.beginPath(); for (const p of list) trace(p, close);
    g.strokeStyle = color; g.lineWidth = width; g.globalAlpha = alpha == null ? 1 : alpha; g.setLineDash(dash || []); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
  };
  const halo = (text, x, y) => { g.strokeText(text, x, y); g.fillText(text, x, y); };

  g.fillStyle = C['map-bg']; g.fillRect(0, 0, w, h);
  // terrain
  if (A.ev) {
    const T = A.T, ext = A.extent, cw = (ext.x1 - ext.x0) / T.width, ch = (ext.y1 - ext.y0) / T.height;
    const u0 = clamp(Math.floor((vx0 - ext.x0) / cw), 0, T.width), u1 = clamp(Math.ceil((vx1 - ext.x0) / cw), 0, T.width);
    const v0 = clamp(Math.floor((vy0 - ext.y0) / ch), 0, T.height), v1 = clamp(Math.ceil((vy1 - ext.y0) / ch), 0, T.height);
    if (u1 > u0 && v1 > v0) {
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.drawImage(shade(u0, v0, u1, v1, themeName), X(ext.x0 + u0 * cw), Y(ext.y0 + v0 * ch), (u1 - u0) * cw * s, (v1 - v0) * ch * s);
    }
  }
  // contours with their heights
  const lines = A.contours.filter(c => seen(c.bb));
  if (lines.length <= 16) stroke(lines.filter(c => c.lv % 5).map(c => c.pts), C.ink, 0.8, 0.2);      // on steep ground only every fifth line is drawn
  stroke(lines.filter(c => c.lv % 5 === 0).map(c => c.pts), C.ink, 1.2, 0.4);
  // flood zones
  const zones = (site.fz || []).filter(z => seen(z.bb));
  for (const z of zones) {
    g.beginPath(); for (const p of z.parts) trace(p, true);
    g.fillStyle = hatch(g, C.ink, z.a[0]); g.globalAlpha = z.a[0] === 'X500' ? 0.4 : 0.34; g.fill('evenodd'); g.globalAlpha = 0.45;
    g.strokeStyle = C.ink; g.lineWidth = 0.9; g.stroke(); g.globalAlpha = 1;
  }
  const list = A.near(vx0, vy0, vx1, vy1);
  // lot lines and streets
  stroke(list.filter(f => f.k === 'lot' && f !== lot).map(f => f.pts), C.ink, 0.8, 0.28, null, true);
  const roads = list.filter(f => f.k === 'street');
  stroke(roads.filter(f => !/FREEWAY|HIGHWAY|MAJOR/.test(f.cls)).map(f => f.pts), C.road, Math.max(1.5, 7 * s), 0.6);
  stroke(roads.filter(f => f.cls === 'MAJOR').map(f => f.pts), C.road, Math.max(2, 12 * s), 0.6);
  stroke(roads.filter(f => /FREEWAY|HIGHWAY/.test(f.cls)).map(f => f.pts), C['road-major'], Math.max(3, 20 * s), 0.75);
  // edge of the saved sample area, where it shows
  {
    const ext = A.extent;
    if (ext.x0 > vx0 || ext.x1 < vx1 || ext.y0 > vy0 || ext.y1 < vy1) {
      g.strokeStyle = C.muted; g.lineWidth = 1.2; g.setLineDash([6, 5]); g.strokeRect(X(ext.x0), Y(ext.y0), (ext.x1 - ext.x0) * s, (ext.y1 - ext.y0) * s); g.setLineDash([]);
    }
  }
  // easements
  const eas = an.ease.map(e => e.shape);
  for (const e of [...(site.ez || []), ...(site.el || [])]) {
    if (!seen(e.bb)) continue;
    const mine = eas.includes(e);
    stroke(e.parts, C.ink, mine ? 1.5 : 1, mine ? 0.9 : 0.45, [5, 3.5], !!(site.ez || []).includes(e));
  }
  // pipes
  const widths = [1.5, 2.2, 3.1, 4.3];
  for (const k of ['storm', 'sewer', 'water']) {
    const mine = list.filter(f => f.k === k && !f.pt), dash = k === 'storm' ? [8, 4.5] : null;
    stroke(mine.filter(f => f.minor).map(f => f.pts), C[k], 1.1, 0.75, dash);
    for (let b = 0; b < 4; b++) {
      const set = mine.filter(f => !f.minor && f.wb === b).map(f => f.pts);
      stroke(set, C['map-bg'], widths[b] + 2.2, 0.75); stroke(set, C[k], widths[b], 1, dash);
    }
  }
  for (const f of list) {
    if (!f.pt) continue;
    const x = X(f.pts[0]), y = Y(f.pts[1]), r = 3.6;
    g.beginPath(); if (f.pt === 'i') g.rect(x - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7); else g.arc(x, y, r, 0, 6.2832);
    if (f.pt === 'h') { g.fillStyle = C.water; g.fill(); g.strokeStyle = C.panel; g.lineWidth = 1.3; g.stroke(); }
    else { g.fillStyle = C.panel; g.fill(); g.strokeStyle = C[f.k]; g.lineWidth = 1.7; g.stroke(); }
  }
  // the lot itself
  g.beginPath(); trace(lot.pts, true); g.fillStyle = C.select; g.globalAlpha = 0.3; g.fill(); g.globalAlpha = 1;
  g.strokeStyle = C.panel; g.lineWidth = 5; g.stroke(); g.strokeStyle = C.ink; g.lineWidth = 2.4; g.stroke();
  // where the letters for the nearest mains go: on the pipe, slid along it so they never sit on top of each other
  const placed = [];
  for (const k of KINDS) {
    const m = an.util[k].near; if (!m || m.d > 110) continue;
    const ox = X(m.px), oy = Y(m.py), free = (px, py) => px > 14 && px < w - 14 && py > 14 && py < h - 14 && placed.every(o => Math.hypot(o.x - px, o.y - py) >= 23);
    let spot = null;
    for (const off of [0, 24, -24, 48, -48, 72, -72]) {
      const q = off ? along(m.f.pts, m.seg, m.px, m.py, off / s) : { x: m.px, y: m.py }, px = X(q.x), py = Y(q.y);
      if (free(px, py)) { spot = { x: px, y: py }; break; }
    }
    for (let i = 0; !spot && i < 8; i++) {            // pipe too short to slide along: stand beside it, tied back with a short line
      const px = ox + 27 * Math.cos(i * Math.PI / 4 + 0.5), py = oy + 27 * Math.sin(i * Math.PI / 4 + 0.5);
      if (free(px, py)) spot = { x: px, y: py, fx: ox, fy: oy };
    }
    if (spot) placed.push(Object.assign(spot, { k }));
  }
  // street names
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '600 12px Barlow, sans-serif'; g.lineWidth = 3.5; g.strokeStyle = C['map-bg']; g.fillStyle = C.label;
  const named = new Map();
  for (const f of roads) {
    if (!f.rec[1] || f.cls === 'RAMP') continue;
    const p = f.pts;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const mx = X((p[i] + p[i + 2]) / 2), my = Y((p[i + 1] + p[i + 3]) / 2), len = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]) * s;
      if (mx < 40 || mx > w - 40 || my < 16 || my > h - 16) continue;
      const lx = X(lot.bb[0]) - 6, rx = X(lot.bb[2]) + 6, ty = Y(lot.bb[1]) - 6, by = Y(lot.bb[3]) + 6;
      if (mx > lx && mx < rx && my > ty && my < by) continue;                    // keep names off the lot
      if (placed.some(o => Math.hypot(o.x - mx, o.y - my) < 44)) continue;       // and clear of the letters
      const best = named.get(f.rec[1]);
      if (!best || len > best.len) named.set(f.rec[1], { len, mx, my, ang: Math.atan2(p[i + 3] - p[i + 1], p[i + 2] - p[i]) });
    }
  }
  for (const [name, b] of named) {
    let ang = b.ang; if (ang > Math.PI / 2) ang -= Math.PI; else if (ang < -Math.PI / 2) ang += Math.PI;
    g.save(); g.translate(b.mx, b.my); g.rotate(ang); halo(A.title(name), 0, 0); g.restore();
  }
  // contour heights
  g.font = '500 10.5px "IBM Plex Mono", monospace'; g.lineWidth = 3; g.fillStyle = C.muted;
  const every = lines.length > 9 ? 5 : 1, labelled = [];
  for (const c of lines) {
    if (c.lv % every) continue;
    const p = c.pts; let bl = 0, bi = -1;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const mx = X((p[i] + p[i + 2]) / 2), my = Y((p[i + 1] + p[i + 3]) / 2);
      if (mx < 24 || mx > w - 24 || my < 14 || my > h - 14) continue;
      const l = Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]); if (l > bl) { bl = l; bi = i; }
    }
    if (bi < 0) continue;
    const lx = X((p[bi] + p[bi + 2]) / 2), ly = Y((p[bi + 1] + p[bi + 3]) / 2);
    if (labelled.some(o => Math.abs(o[0] - lx) < 30 && Math.abs(o[1] - ly) < 15) || placed.some(o => Math.hypot(o.x - lx, o.y - ly) < 22)) continue;
    labelled.push([lx, ly]); halo(String(c.lv), lx, ly);
  }
  // low and high ground
  const st = an.stats;
  if (st && st.lo && an.fall && an.fall.ft >= 0.5 && an.fall.run * s > 120) {
    g.font = '600 11px "IBM Plex Mono", monospace'; g.lineWidth = 3.5; g.strokeStyle = C.panel; g.fillStyle = C.ink;
    for (const [p, text, dy] of [[st.lo, 'low ' + st.min.toFixed(1), 15], [st.hi, 'high ' + st.max.toFixed(1), -14]]) {
      g.beginPath(); g.arc(X(p.x), Y(p.y), 3.4, 0, 6.2832); g.fill(); g.lineWidth = 1.6; g.stroke(); g.lineWidth = 3.5;
      halo(text, clamp(X(p.x), 40, w - 40), Y(p.y) + dy);
    }
  }
  // the letters themselves
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (const spot of placed) {
    if (spot.fx != null) { g.beginPath(); g.moveTo(spot.fx, spot.fy); g.lineTo(spot.x, spot.y); g.strokeStyle = C.panel; g.lineWidth = 3.4; g.stroke(); g.strokeStyle = C.ink; g.lineWidth = 1.3; g.stroke(); }
    g.beginPath(); g.arc(spot.x, spot.y, 9.5, 0, 6.2832); g.fillStyle = C.ink; g.fill(); g.strokeStyle = C[spot.k]; g.lineWidth = 2.6; g.stroke();
    g.beginPath(); g.arc(spot.x, spot.y, 11.6, 0, 6.2832); g.strokeStyle = C.panel; g.lineWidth = 1.4; g.stroke();
    g.fillStyle = C.panel; g.font = '700 11.5px Barlow, sans-serif'; g.fillText(LETTER[spot.k], spot.x, spot.y + 0.5);
  }
  // north arrow and scale bar
  const ax = w - 24, ay = 30;
  g.beginPath(); g.arc(ax, ay, 15, 0, 6.2832); g.fillStyle = C.panel; g.globalAlpha = 0.86; g.fill(); g.globalAlpha = 1;
  g.beginPath(); g.moveTo(ax, ay - 11); g.lineTo(ax + 5, ay + 1); g.lineTo(ax, ay - 2); g.lineTo(ax - 5, ay + 1); g.closePath(); g.fillStyle = C.ink; g.fill();
  g.font = '700 9.5px Barlow, sans-serif'; g.fillText('N', ax, ay + 8);
  const maxFt = 120 / s * A.FT; let ft = 10; for (const v of [10, 20, 50, 100, 200, 500, 1000]) if (v <= maxFt) ft = v;
  const bw = ft / A.FT * s, bx = 12, byy = h - 13;
  g.font = '500 11px "IBM Plex Mono", monospace'; g.textAlign = 'left'; g.lineWidth = 3.5; g.strokeStyle = C['map-bg']; g.fillStyle = C.ink;
  halo(ft + ' ft', bx, byy - 12);
  g.beginPath(); g.moveTo(bx, byy - 5); g.lineTo(bx, byy); g.lineTo(bx + bw, byy); g.lineTo(bx + bw, byy - 5);
  g.strokeStyle = C['map-bg']; g.lineWidth = 4.5; g.stroke(); g.strokeStyle = C.ink; g.lineWidth = 1.6; g.stroke();
  return { zones: new Set(zones.map(z => z.a[0])), ease: [...(site.ez || []), ...(site.el || [])].some(e => seen(e.bb)) };
}

// ---------- page ----------
const esc = t => A.esc(t);
function itemHtml(it) {
  return `<li><div class="rp-item-top"><b>${esc(it.title)}</b>${it.right ? `<span class="num">${esc(it.right)}</span>` : ''}</div>${it.detail ? `<p>${esc(it.detail)}</p>` : ''}</li>`;
}
const rowsHtml = rows => `<dl class="rp-rows">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
function sectionHtml(s) {
  let h = `<section class="rp-sec" id="rp-${s.id}"><h2>${esc(s.title)}</h2>`;
  if (s.lead) h += `<p class="rp-lead">${esc(s.lead)}</p>`;
  if (s.bar && A.ev) {
    const a = A.toneOf(s.bar.min) * 100, b = A.toneOf(s.bar.max) * 100, mid = A.toneOf(s.bar.mean) * 100;
    h += `<div class="rp-bar-wrap"><div class="eyebrow">Where this lot sits in the area</div><div class="lotbar"><i class="span" style="left:${a}%;width:${Math.max(0, b - a)}%"></i><i class="avg" style="left:${mid}%"></i></div>
      <div class="barscale">${[0, 1 / 3, 2 / 3, 1].map((t, i) => `<span>${Math.round(A.ftAtTone(t))}${i === 3 ? ' ft' : ''}</span>`).join('')}</div></div>`;
  }
  for (const g of s.groups || []) {
    h += `<div class="rp-group"><h3><span class="rp-letter" style="--c:var(--${g.kind})">${g.letter}</span>${esc(g.name)}</h3><ul class="rp-items">${g.items.map(itemHtml).join('')}</ul>${rowsHtml(g.rows)}</div>`;
  }
  if (s.items && s.items.length) h += `<ul class="rp-items">${s.items.map(itemHtml).join('')}</ul>`;
  if (s.rows && s.rows.length) h += rowsHtml(s.rows);
  for (const p of s.paras || []) h += `<p class="rp-para">${esc(p)}</p>`;
  if (s.note) h += `<p class="fine">${esc(s.note)}</p>`;
  return h + '</section>';
}
function legendHtml(seen) {
  const it = (cls, text) => `<span><i class="lg ${cls}"></i>${text}</span>`;
  return [it('lg-lot', 'This lot'), it('lg-water', 'Water'), it('lg-sewer', 'Sewer'), it('lg-storm', 'Storm drain'),
    seen.zones.has('AE') || seen.zones.has('FW') ? it('lg-ae', '100-year floodplain') : '', seen.zones.has('FW') ? it('lg-fw', 'Floodway') : '',
    seen.zones.has('X500') ? it('lg-x5', '500-year floodplain') : '', seen.ease ? it('lg-ease', 'Easement') : '', it('lg-contour', '1 ft contours')].join('');
}
function paintPlan() {
  if (!cur || !cur.an) return;
  const fig = $('rp-plan'), canvas = $('rp-canvas'); if (!fig || !canvas) return;
  const w = fig.clientWidth, h = Math.round(clamp(w * 0.6, 230, 470));
  if (!w) return;
  canvas.style.height = h + 'px';
  const seen = drawPlan(canvas, cur.an, { themeName: A.theme(), w, h, dpr: Math.min(2.5, window.devicePixelRatio || 1) });
  $('rp-legend').innerHTML = legendHtml(seen);
}
function render() {
  const m = cur.model;
  $('rp-page').innerHTML = `<header class="rp-hero"><p class="eyebrow">Site report<span>${esc(m.stamp)}</span></p><h1 id="rp-title">${esc(m.title)}</h1><p class="rp-sub">${esc(m.sub)}</p></header>
    ${m.alert ? `<p class="rp-alert"><b>Edge of the saved area.</b> ${esc(m.alert)}</p>` : ''}
    <figure class="rp-plan" id="rp-plan"><canvas id="rp-canvas" role="img" aria-label="Site plan of the lot with nearby pipes, streets, contours and flood zones"></canvas><figcaption id="rp-legend"></figcaption></figure>
    <div class="rp-facts">${m.facts.map(f => `<div class="tile"><span class="eyebrow">${f.kind ? `<i class="rp-dot" style="--c:var(--${f.kind})"></i>` : ''}${esc(f.k)}</span>
      <span class="v${f.v == null ? ' none' : ''}">${f.v == null ? 'None' : esc(f.v) + (f.u ? `<small>${f.u}</small>` : '')}</span><span class="rp-tile-note">${esc(f.note || '')}</span></div>`).join('')}</div>
    ${m.sections.map(sectionHtml).join('')}`;
  $('rp-copy').disabled = false; $('rp-pdf').disabled = false;
  paintPlan();
}
function closeReport() {
  const el = $('report'); if (el.hidden) return;
  el.hidden = true; document.getElementById('app').classList.remove('report-open'); cur = null;
  const back = $('report-btn'); if (back) back.focus();
}
export const reportOpen = () => !$('report').hidden;
export async function openReport(lot) {
  const el = $('report'), page = $('rp-page');
  cur = { lot, an: null, model: null };
  el.hidden = false; document.getElementById('app').classList.add('report-open');
  $('rp-scroll').scrollTop = 0; $('rp-copy').disabled = true; $('rp-pdf').disabled = true; $('rp-copy').textContent = 'Copy text'; $('rp-pdf').textContent = 'Save PDF';
  page.innerHTML = `<header class="rp-hero"><p class="eyebrow">Site report</p><h1 id="rp-title">${esc(lot.rec[2] ? A.title(lot.rec[2]) : 'Lot with no address')}</h1><p class="rp-sub">Reading the records for this lot…</p></header>`;
  $('rp-back').focus();
  try { await loadSite(); await A.whenLoaded(); }
  catch (err) {
    console.error(err);
    if (cur && cur.lot === lot) page.insertAdjacentHTML('beforeend', '<p class="rp-lead">The report data did not load. Go back to the map and open the report again.</p>');
    return;
  }
  if (!cur || cur.lot !== lot) return;          // closed, or another lot opened, while the data was loading
  cur.an = analyze(lot); cur.model = buildModel(cur.an);
  render();
}

// ---------- PDF ----------
function planJpeg(an) {
  const c = document.createElement('canvas'), w = 660, h = 375;       // drawn at 2.4 times this size, always in the light colors
  const seen = drawPlan(c, an, { themeName: 'light', w, h, dpr: 2.4 });
  const b64 = c.toDataURL('image/jpeg', 0.9).split(',')[1], bin = atob(b64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, pxW: c.width, pxH: c.height, seen };
}
export function makePdf(an = cur && cur.an, m = cur && cur.model) {
  const pdf = createPdf({ title: 'Site report: ' + m.title }), M = 42, CW = pdf.PW - 2 * M, BOTTOM = pdf.PH - 50;
  const INK = '#0f1a24', MUTED = '#586775', RULE = '#d4dae0', SOFT = '#f1f3f5';
  let y = 0;
  const page = () => { pdf.addPage(); y = M; };
  const need = hgt => { if (y + hgt > BOTTOM) page(); };
  const para = (text, { size = 9, bold = false, color = INK, lead = 1.38, x = M, w = CW, gap = 4 } = {}) => {
    for (const line of pdf.wrap(text, w, size, bold)) { need(size * lead); pdf.text(line, x, y + size, { size, bold, color }); y += size * lead; }
    y += gap;
  };
  const items = list => {
    for (const it of list) {
      const rw = it.right ? pdf.width(it.right, 9, true) + 10 : 0, tl = pdf.wrap(it.title, CW - rw, 9.5, true), dl = it.detail ? pdf.wrap(it.detail, CW, 8.2) : [];
      need(tl.length * 12.5 + dl.length * 10.6 + 8);
      if (it.right) pdf.text(it.right, M + CW, y + 9.5, { size: 9, bold: true, align: 'right' });
      for (const l of tl) { pdf.text(l, M, y + 9.5, { size: 9.5, bold: true }); y += 12.5; }
      for (const l of dl) { pdf.text(l, M, y + 7.6, { size: 8.2, color: MUTED }); y += 10.6; }
      y += 4; pdf.line(M, y, M + CW, y, { w: 0.4, color: RULE }); y += 4;
    }
  };
  const rows = list => {
    const kw = 168;
    for (const [k, v] of list) {
      const vl = pdf.wrap(v, CW - kw, 9), kl = pdf.wrap(k, kw - 10, 9), n = Math.max(vl.length, kl.length);
      need(n * 12 + 7);
      kl.forEach((l, i) => pdf.text(l, M, y + 9 + i * 12, { size: 9, color: MUTED }));
      vl.forEach((l, i) => pdf.text(l, M + kw, y + 9 + i * 12, { size: 9 }));
      y += n * 12 + 3; pdf.line(M, y, M + CW, y, { w: 0.4, color: RULE }); y += 4;
    }
  };
  const rows2 = list => {                      // the same, two to a line, for the long list of property facts
    const half = (CW - 18) / 2, kw = 92;
    for (let i = 0; i < list.length; i += 2) {
      const pair = [list[i], list[i + 1]].filter(Boolean).map(([k, v]) => ({ kl: pdf.wrap(k, kw - 8, 8.6), vl: pdf.wrap(v, half - kw, 8.6) }));
      const n = Math.max(...pair.map(c => Math.max(c.kl.length, c.vl.length)));
      need(n * 11.4 + 7);
      pair.forEach((c, j) => {
        const x = M + j * (half + 18);
        c.kl.forEach((l, q) => pdf.text(l, x, y + 8.6 + q * 11.4, { size: 8.6, color: MUTED }));
        c.vl.forEach((l, q) => pdf.text(l, x + kw, y + 8.6 + q * 11.4, { size: 8.6 }));
      });
      y += n * 11.4 + 3; pdf.line(M, y, M + CW, y, { w: 0.4, color: RULE }); y += 4;
    }
  };

  page();
  pdf.text('SITE REPORT', M, y + 7, { size: 7.5, bold: true, color: MUTED });
  pdf.text(m.stamp + '  ·  Houston utility map', M + CW, y + 7, { size: 7.5, color: MUTED, align: 'right' }); y += 16;
  for (const l of pdf.wrap(m.title, CW, 23, true)) { pdf.text(l, M, y + 21, { size: 23, bold: true }); y += 27; }
  pdf.text(m.sub, M, y + 9, { size: 9.5, color: MUTED }); y += 20;
  if (m.alert) {
    const al = pdf.wrap('Edge of the saved area. ' + m.alert, CW - 20, 8.6);
    pdf.rect(M, y, CW, al.length * 11.6 + 11, { fill: '#fff3c9', r: 5 });
    al.forEach((l, i) => pdf.text(l, M + 10, y + 14 + i * 11.6, { size: 8.6 }));
    y += al.length * 11.6 + 19;
  }
  // site plan
  const img = planJpeg(an), ih = CW * img.pxH / img.pxW;
  pdf.image(img.bytes, img.pxW, img.pxH, M, y, CW, ih); pdf.rect(M, y, CW, ih, { stroke: RULE, lw: 0.6 }); y += ih + 11;
  let lx = M;
  const key = (draw, text) => { draw(lx, y - 3); pdf.text(text, lx + 19, y, { size: 7.6, color: MUTED }); lx += 27 + pdf.width(text, 7.6); };
  key((x, yy) => pdf.rect(x + 2, yy - 4, 12, 8, { fill: '#ffe894', stroke: INK, lw: 1 }), 'This lot');
  key((x, yy) => pdf.line(x, yy, x + 15, yy, { w: 2, color: LIGHT.water }), 'Water');
  key((x, yy) => pdf.line(x, yy, x + 15, yy, { w: 2, color: LIGHT.sewer }), 'Sewer');
  key((x, yy) => pdf.line(x, yy, x + 15, yy, { w: 2, color: LIGHT.storm, dash: [4, 2.5] }), 'Storm drain');
  if (img.seen.ease) key((x, yy) => pdf.line(x, yy, x + 15, yy, { w: 0.9, color: INK, dash: [3, 2] }), 'Easement');
  if (img.seen.zones.size) key((x, yy) => { for (let i = 0; i < 4; i++) pdf.line(x + i * 4, yy + 3.5, x + i * 4 + 5, yy - 3.5, { w: 0.5, color: INK }); },
    'Flood zone: lines 100-year, crossed floodway, dots 500-year');
  key((x, yy) => pdf.line(x, yy, x + 15, yy, { w: 0.5, color: MUTED }), '1 ft contours');
  y += 14;
  // at a glance: three tiles to a row
  const tw = (CW - 16) / 3, th = 47;
  m.facts.forEach((f, i) => {
    const x = M + (i % 3) * (tw + 8), ty = y + Math.floor(i / 3) * (th + 8);
    pdf.rect(x, ty, tw, th, { fill: SOFT, r: 5 });
    if (f.kind) pdf.circle(x + 12, ty + 11.3, 2.6, { fill: LIGHT[f.kind] });
    pdf.text(f.k.toUpperCase(), x + (f.kind ? 18 : 9), ty + 14, { size: 6.8, bold: true, color: MUTED });
    const v = f.v == null ? 'None' : f.v;
    pdf.text(v, x + 9, ty + 31, { size: 14, bold: true });
    if (f.u) pdf.text(f.u, x + 12 + pdf.width(v, 14, true), ty + 31, { size: 8, color: MUTED });
    pdf.text(pdf.wrap(f.note || '', tw - 18, 7.8)[0] || '', x + 9, ty + 41.5, { size: 7.8, color: MUTED });
  });
  y += Math.ceil(m.facts.length / 3) * (th + 8) + 8;

  for (const s of m.sections) {
    need(s.id === 'sources' ? 96 : 74);
    y += 6; pdf.line(M, y, M + CW, y, { w: 1.1, color: INK }); y += 6;
    pdf.text(s.title, M, y + 13, { size: 13.5, bold: true }); y += 23;
    if (s.lead) para(s.lead, { size: 9.5, gap: 6 });
    for (const g of s.groups || []) {
      need(58);
      pdf.circle(M + 6.5, y + 6, 6.5, { fill: INK, stroke: LIGHT[g.kind], lw: 1.7 });
      pdf.text(g.letter, M + 6.5, y + 8.7, { size: 7.6, bold: true, color: '#ffffff', align: 'center' });
      pdf.text(g.name.toUpperCase(), M + 19, y + 9, { size: 8, bold: true, color: MUTED }); y += 17;
      pdf.line(M, y, M + CW, y, { w: 0.4, color: RULE }); y += 4;
      items(g.items); rows(g.rows); y += 7;
    }
    if (s.items && s.items.length) { pdf.line(M, y, M + CW, y, { w: 0.4, color: RULE }); y += 4; items(s.items); }
    if (s.rows && s.rows.length) { pdf.line(M, y, M + CW, y, { w: 0.4, color: RULE }); y += 4; if (s.id === 'property') rows2(s.rows); else rows(s.rows); }
    for (const p of s.paras || []) para(p, { size: 8.6, gap: 3 });
    if (s.note) { y += 2; para(s.note, { size: 7.8, color: MUTED, gap: 2 }); }
    y += 4;
  }
  const n = pdf.pageCount;
  for (let i = 0; i < n; i++) {
    pdf.toPage(i);
    pdf.line(M, pdf.PH - 36, M + CW, pdf.PH - 36, { w: 0.4, color: RULE });
    pdf.text('Reference only, not survey grade. Call 811 before digging.', M, pdf.PH - 24, { size: 7.5, color: MUTED });
    pdf.text(`${m.title}  ·  Page ${i + 1} of ${n}`, M + CW, pdf.PH - 24, { size: 7.5, color: MUTED, align: 'right' });
  }
  return pdf.build();
}

// ---------- for the map's own lot card ----------
// the nearest mains and markers around a lot, with a short phrase for how far each one is
export function lotUtilities(lot) {
  const u = utilities(lot, centroid(lot.pts));
  for (const k of KINDS) if (u[k].near) u[k].near.away = away(u[k].near);
  return u;
}

// ---------- start ----------
export function initReport(api) {
  A = api;
  $('rp-back').addEventListener('click', closeReport);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && reportOpen()) { e.stopPropagation(); closeReport(); } }, true);
  $('rp-copy').addEventListener('click', async e => {
    if (!cur || !cur.model) return;
    try { await navigator.clipboard.writeText(plainText(cur.model)); e.currentTarget.textContent = 'Copied'; } catch { e.currentTarget.textContent = 'Copy blocked'; }
  });
  $('rp-pdf').addEventListener('click', async e => {
    if (!cur || !cur.model || !downloads) return;
    const btn = e.currentTarget; btn.disabled = true;
    try {
      const bytes = makePdf();
      await downloads.save({ filename: cur.model.file, data: new Blob([bytes], { type: 'application/pdf' }) });
      btn.textContent = 'Saved';
    } catch (err) {
      const code = err && err.code;
      btn.textContent = code === 'declined' ? 'Save PDF' : code === 'rate_limited' ? 'Try again shortly' : 'Could not save';
      if (code !== 'declined') console.error(err);
    }
    btn.disabled = false;
  });
  // Inside Claude, saving files is a permission the page may or may not have, and the button appears only when it does.
  // As a regular website (the page is its own window, on its own address) the browser's own download does the job.
  if ((() => { try { return window.top === window.self && !/claude|anthropic/i.test(location.hostname); } catch { return false; } })()) {
    downloads = { save({ filename, data }) {
      const url = URL.createObjectURL(data), a = document.createElement('a');
      a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } };
    $('rp-pdf').hidden = false;
  }
  const askDownloads = tries => {
    const c = window.claude;
    if (c && typeof c.use === 'function') c.use('downloads').then(d => { downloads = d; if (d) $('rp-pdf').hidden = false; }).catch(() => {});
    else if (tries < 6) setTimeout(() => askDownloads(tries + 1), 400 * (tries + 1));      // the runtime may attach a little after this script starts
  };
  askDownloads(0);
  let timer = 0;
  new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(paintPlan, 80); }).observe($('rp-scroll'));
  const retheme = () => setTimeout(paintPlan, 0);
  new MutationObserver(retheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', retheme);
}
