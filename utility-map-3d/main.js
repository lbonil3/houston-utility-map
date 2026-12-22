// Houston utility map, 3D. This file is the app: it wires the data, the drawing engine and the camera to the page.
// Sections: state, frame loop, selection, places (recent, saved, back), the sheet and its views, rides, map buttons, start.
// The files: data.js (records, index, words), engine.js (WebGL drawing), scene.js (turning records into the scene,
// picking, street names, rides), camera.js (movement), report.js and pdf.js (the site report, shared with the flat map).
import { createEngine } from './engine.js';
import { createCamera } from './camera.js';
import { D, FT, SQFT, KX, KY, RAMP, loadCore, loadLots, loadBuildings, loadTerrain, groundM, elevAt, near, lotStats, inRing, ringArea, segDist, lonLat,
  toneOf, ftAtTone, theme, title, esc, useName, matCode, getJSON, describe, plainText, cap, search, clamp, lengthM, buildingsOn, buildingsNear } from './data.js';
import { buildRoads, buildLots, buildPipes, buildBuildings, palette, markFeature, markRide, pickAt, drawLabels, ridePath, rideAt, DEPTH_M } from './scene.js';
import { initReport, openReport, reportOpen, lotUtilities } from './report.js';

// ---------- state ----------
const $ = id => document.getElementById(id);
const app = $('app'), glc = $('gl'), lab = $('labels'), lctx = lab.getContext('2d'), sheet = $('sheet'), body = $('sheet-body'), q = $('q');
const wide = () => matchMedia('(min-width: 900px)').matches;
const coarse = matchMedia('(pointer: coarse)').matches, reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const wrap = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const PRESETS = {
  all: { name: 'Everything', note: 'Pipes, lots, buildings, terrain', on: { water: 1, sewer: 1, storm: 1, lots: 1, buildings: 1, roads: 1, tint: 1, contours: 1 } },
  utilities: { name: 'Utilities', note: 'Pipes on plain ground', on: { water: 1, sewer: 1, storm: 1, lots: 0, buildings: 1, roads: 1, tint: 0, contours: 0 } },
  property: { name: 'Property', note: 'Lots and buildings', on: { water: 0, sewer: 0, storm: 0, lots: 1, buildings: 1, roads: 1, tint: 0, contours: 0 } },
  terrain: { name: 'Terrain', note: 'Bare ground and contours', on: { water: 0, sewer: 0, storm: 0, lots: 0, buildings: 0, roads: 1, tint: 1, contours: 1 } },
};
const LAYERS = [['water', 'Water', 'var(--water)'], ['sewer', 'Sewer', 'var(--sewer)'], ['storm', 'Storm drains', 'var(--storm)'], ['lots', 'Property lots'], ['buildings', 'Buildings'],
  ['roads', 'Roads and street names'], ['tint', 'Elevation colors'], ['contours', 'Contour lines, 1 ft']];
let engine = null, cam = null, cw = 1, ch = 1, quality = 1, labelsBusy = false;
const on = { ...PRESETS.all.on }; for (const k in on) on[k] = !!on[k];
const want = { under: false, exag: 3 };                       // what the person chose; "now" below eases toward it
const now = { under: 0, exag: 3, rise: 0, ox: 0, oy: 0, sel: 0, press: 0, tint: 1, contour: 1 };
let sel = null, hits = [], hitAt = 0, selIds = [], selMark = null, pressMark = null, lastPress = null, rideMark = null;
let trail = [], recents = [], saved = [], ride = null, view = 'home', snap = 'peek';
let colors = null, colorsFor = -1, raf = 0, lastT = 0, lastTouch = 0, slow = 0, riseFrom = 0, ready = false, contours = [];

// ---------- frame loop ----------
// Nothing is drawn unless something changed: kick() asks for one frame, and the loop keeps itself going while anything moves.
function kick() { if (!raf && ready) raf = requestAnimationFrame(frame); }
function glide(key, target, dt, tau) {
  const v = now[key]; if (v === target) return false;
  const nv = reduce ? target : v + (target - v) * (1 - Math.exp(-dt / tau));
  now[key] = Math.abs(target - nv) < 0.003 ? target : nv; return true;
}
function sceneState(t) {
  if (!colors || colorsFor !== now.under) { colors = palette(now.under); colorsFor = now.under; }
  const d = cam.C.d, depthK = Math.max(now.exag, 2.5), depth = DEPTH_M.map(v => v * depthK), pipeK = 0.45 + now.under * 2.6, marks = [];
  if (pressMark && now.press > 0.01) marks.push({ ...pressMark, strength: now.press * 0.6, flow: 0, wall: 0, widthK: pressMark.widthK < 0 ? pipeK : pressMark.widthK });
  if (selMark && now.sel > 0.01) marks.push({ ...selMark, strength: now.sel, widthK: selMark.widthK < 0 ? pipeK : selMark.widthK });
  if (ride && rideMark) marks.push({ ...rideMark, strength: 1, widthK: pipeK });
  // windows through the buildings: one around the chosen thing so a tower never hides it, and one in the middle of the view
  // that opens as you come down to street level, so you see the street and not a wall
  const holes = new Float32Array(8), M = cam.matrices(), k = glc.width / cw, room = Math.min(cw, ch - visible()), open = 1 - now.under;
  const put = (i, x, y, r, cut) => { const z = worldZ(x, y), s = cam.project(x, y, z); if (!s) return;
    const far = Math.hypot(x - M.eye[0], y - M.eye[1], z - M.eye[2]); holes.set([s.x * k, (ch - s.y) * k, r(s.w) * k * open, cut(far)], i * 4); };
  const bb = sel && sel.k !== 'bldg' ? sel.bb || [sel.x, sel.y, sel.x, sel.y] : null;
  if (ride) put(0, cam.C.tx, cam.C.ty, () => room * 0.3, far => far * 0.97 - 4);
  else if (bb && now.sel > 0.01) put(0, (bb[0] + bb[2]) / 2, -(bb[1] + bb[3]) / 2, w => clamp(Math.hypot(bb[2] - bb[0], bb[3] - bb[1]) * 0.4 * M.pxPerCss / w, 84, room * 0.36) * now.sel, far => far * 0.97 - 4);
  const close = clamp((440 - d) / 260, 0, 1);
  if (close > 0) put(1, cam.C.tx, cam.C.ty, () => room * 0.47 * close * close * (3 - 2 * close), far => far * 0.8);
  return { c: colors, under: now.under, exag: now.exag, base: D.baseM, rise: now.rise, time: t / 1000, dpr: glc.width / cw, on, holes,
    tint: now.tint, contour: now.contour, depth, depthMax: depth[3], bottom: (D.zloM - D.baseM) * now.exag - 45,
    lotAlpha: clamp((2300 - d) / 900, 0, 1), lotReach: 1500, minorReach: d < 950 ? 750 : 0, pointReach: d < 700 ? 520 : 0, pointAlpha: clamp((700 - d) / 160, 0, 1),
    sel: [0, 1, 2, 3, 4, 5, 6, 7].map(i => selIds[i] ?? -9), marks };
}
function frame(t) {
  raf = 0;
  const dt = Math.min(0.1, lastT ? (t - lastT) / 1000 : 0.016), gap = t - lastT; lastT = t;
  let busy = cam.tick(dt);
  busy = glide('under', want.under ? 1 : 0, dt, 0.2) | busy;
  busy = glide('exag', want.exag, dt, 0.18) | busy;
  busy = glide('tint', on.tint ? 1 : 0, dt, 0.15) | glide('contour', on.contours ? 1 : 0, dt, 0.15) | busy;
  busy = glide('sel', selMark ? 1 : 0, dt, 0.09) | glide('press', pressMark ? 1 : 0, dt, 0.05) | busy;
  const off = offsets(); busy = glide('ox', off.x, dt, 0.16) | glide('oy', off.y, dt, 0.16) | busy;
  if (riseFrom && now.rise < 1) { now.rise = reduce ? 1 : Math.min(1, (t - riseFrom) / 1300); now.rise = 1 - Math.pow(1 - now.rise, 3); if ((t - riseFrom) >= 1300) now.rise = 1; busy = true; }
  if (ride) busy = stepRide(dt) | busy;
  if (cam.C.ox !== now.ox || cam.C.oy !== now.oy) { cam.C.ox = now.ox; cam.C.oy = now.oy; cam.touch(); }
  draw(t);
  // ease off the picture's sharpness if this device cannot keep up while moving
  if (busy && gap < 100) { slow = gap > 30 ? slow + 1 : Math.max(0, slow - 0.5); if (slow > 24 && quality > 0.6) { quality -= 0.2; slow = 0; resize(); } }
  const alive = selMark && (selMark.flow || selIds.length) && t - lastTouch < 12000;        // a selected pipe keeps flowing for a while, then rests
  if (busy || alive || labelsBusy) kick();
}
function draw(t) {
  const M = cam.matrices(), S = sceneState(t), k = glc.width / cw;
  engine.render({ vp: M.vp, eye: M.eye, proj: M.proj, near: M.near, vw: glc.width, vh: glc.height, pxPerM: M.pxPerCss * k, horizon: M.horizon, fogD: M.fogD, d: cam.C.d, tx: cam.C.tx, ty: cam.C.ty }, S);
  labelsBusy = drawLabels(lctx, cam, S, cw, ch, colors, reduce);
  $('needle').style.transform = `rotate(${-cam.C.h}rad)`;
  const flat = cam.C.p < 0.12; if ($('b-tilt').textContent !== (flat ? '3D' : '2D')) $('b-tilt').textContent = flat ? '3D' : '2D';
}
function resize() {
  cw = app.clientWidth || 1; ch = app.clientHeight || 1;
  const dpr = Math.min(window.devicePixelRatio || 1, 2), k = Math.max(1, dpr * quality);
  glc.width = Math.round(cw * k); glc.height = Math.round(ch * k);
  lab.width = Math.round(cw * dpr); lab.height = Math.round(ch * dpr); lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (cam) cam.resize(cw, ch);
  layoutSheet(); kick();
}
// how far the middle of the view moves so that it is clear of the sheet (phone) or the panel (wide screens)
function offsets() {
  if (wide()) return { x: Math.min(0.45, (sheet.offsetWidth + 24) / cw), y: 0 };
  return { x: 0, y: Math.min(0.5, visible() / ch) };
}

// ---------- selection ----------
function touched() { lastTouch = performance.now(); }
function clearSel(keepView) {
  sel = null; hits = []; selIds = []; selMark = null;
  if (!keepView && view === 'detail') setView('home');
  kick();
}
// choose one of the things found at a spot; list holds everything there so "Next item here" can step through
function select(list, i = 0, { push = true, fly = false, show = true, building = null } = {}) {
  const f = list[i]; if (!f) { clearSel(); return; }
  if (push && sel && sel !== f) trail.push({ list: hits, i: hitAt, cam: { ...cam.C }, under: want.under });
  if (trail.length > 30) trail.shift();
  hits = list; hitAt = i; sel = f;
  selMark = markFeature(engine, '_sel', f, colors); now.sel = 0;
  selIds = f.k === 'lot' && D.buildings.length ? [...new Set([...(building ? [building.id] : []), ...buildingsOn(f).map(b => b.id)])].slice(0, 8) : f.k === 'bldg' ? [f.b.id] : [];      // the building you touched always lights up
  remember(f); touched();
  if (show) setView('detail');
  if (fly) flyToFeature(f);
  kick();
}
function flyToFeature(f) {
  const bb = f.bb || [f.x, f.y, f.x, f.y], size = Math.max(bb[2] - bb[0], bb[3] - bb[1]);
  let d = clamp(size * 2.4 + 110, 140, 2600);
  if (f.k === 'lot' && D.buildings.length) { const b = buildingsOn(f)[0]; if (b) d = Math.max(d, b.h * 2.6 + 80); }
  const x = (bb[0] + bb[2]) / 2, y = -(bb[1] + bb[3]) / 2;
  let tall = 0; for (const b of buildingsNear(x - 140, y - 140, x + 140, y + 140)) tall = Math.max(tall, b.h);
  const crowd = on.buildings && !want.under ? clamp((tall - 35) / 90, 0, 1) : 0;       // among towers, look down more steeply and from a little further
  cam.flyTo({ tx: x, ty: y, d: Math.max(d, 140 + crowd * 210), p: clamp(cam.C.p, 0.95 - 0.43 * crowd, 1.2 - 0.42 * crowd) });
}
function goBack() {
  const e = trail.pop(); if (!e) return;
  if (e.under !== want.under) setUnder(e.under);
  select(e.list, e.i, { push: false });
  cam.flyTo(e.cam);
}
function tapAt(px, py) {
  const r = lastPress && Math.hypot(lastPress.px - px, lastPress.py - py) < 5 ? lastPress.r : pickAt(cam, px, py, sceneState(performance.now()), coarse);
  if (ride) return;
  if (!r.list.length) { clearSel(); return; }
  select(r.list, 0, { building: r.building });
  if (!wide() && sel && sel.k !== 'spot') {                     // keep the picked thing clear of the sheet
    const s = cam.project((sel.bb[0] + sel.bb[2]) / 2, -(sel.bb[1] + sel.bb[3]) / 2, worldZ((sel.bb[0] + sel.bb[2]) / 2, -(sel.bb[1] + sel.bb[3]) / 2));
    if (s && s.y > ch - snapHeights().half - 30) cam.flyTo({ tx: (sel.bb[0] + sel.bb[2]) / 2, ty: -(sel.bb[1] + sel.bb[3]) / 2 }, { ms: 420, hop: false });
  }
}
const worldZ = (x, y) => (groundM(x, y) - D.baseM) * now.exag;

// ---------- places: recent, saved, back ----------
const keyOf = f => f.k === 'lot' ? 'lot:' + (f.rec[1] || f.rec[2] || Math.round(f.pts[0]) + ',' + Math.round(f.pts[1]))
  : f.k === 'spot' ? `spot:${Math.round(f.x)},${Math.round(f.y)}` : f.k === 'bldg' ? null
  : `${f.k}${f.pt || ''}:${Math.round(f.pts[0] * 10)},${Math.round(f.pts[1] * 10)},${f.pts.length}`;
function placeOf(f) {
  const key = keyOf(f); if (!key) return null;
  const d = describe(f);
  return { key, label: cap(d.name), sub: f.k === 'lot' ? 'Property' : f.k === 'spot' ? 'Ground elevation' : d.where ? `${d.tag} · ${d.where.replace(/^Near /, '')}` : d.tag };
}
function resolve(key) {
  const [kind, rest] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  if (kind === 'st') { const it = D.streetIndex.find(s => s.t === rest); return it ? { street: it } : null; }
  if (kind === 'lot') { const f = D.lots.find(l => (l.rec[1] || l.rec[2] || Math.round(l.pts[0]) + ',' + Math.round(l.pts[1])) === rest); return f ? { f } : null; }
  if (kind === 'spot') { const [x, y] = rest.split(',').map(Number), z = elevAt(x, y); return z == null ? null : { f: { k: 'spot', x, y, z } }; }
  const f = D.feats.find(o => o.k !== 'lot' && o.k !== 'street' && keyOf(o) === key); return f ? { f } : null;
}
function store(name, value) { try { localStorage.setItem('hou3d.' + name, JSON.stringify(value)); } catch { /* kept for this visit only */ } }
function load(name) { try { const v = JSON.parse(localStorage.getItem('hou3d.' + name)); return Array.isArray(v) ? v.filter(p => p && typeof p.key === 'string' && typeof p.label === 'string') : []; } catch { return []; } }
function remember(f, place) {
  const p = place || placeOf(f); if (!p) return;
  recents = [p, ...recents.filter(r => r.key !== p.key)].slice(0, 8); store('recent', recents);
}
const isSaved = key => saved.some(s => s.key === key);
function toggleSaved(f) {
  const p = placeOf(f); if (!p) return;
  saved = isSaved(p.key) ? saved.filter(s => s.key !== p.key) : [p, ...saved].slice(0, 40);
  store('saved', saved);
}
function goPlace(key) {
  const r = resolve(key);
  if (!r) { body.querySelector(`[data-key="${CSS.escape(key)}"] .pl-sub`)?.replaceChildren('Not in this copy of the map'); return; }
  if (r.street) goStreet(r.street); else select([r.f], 0, { fly: true });
}
function goStreet(it) {
  remember(null, { key: 'st:' + it.t, label: title(it.t), sub: 'Street' });
  clearSel(true); setView('home'); setSnap('peek');
  const bb = it.bb, size = Math.max(bb[2] - bb[0], bb[3] - bb[1]);
  cam.flyTo({ tx: (bb[0] + bb[2]) / 2, ty: -(bb[1] + bb[3]) / 2, d: clamp(size * 1.25 + 150, 300, 5200), p: Math.max(cam.C.p, 0.8) });
}

// ---------- the sheet ----------
// One sheet, four views (home, detail, layers, ride). On a phone it rests at three heights: peek, half and full.
function snapHeights() {
  const head = $('sheet-head').offsetHeight + $('grab').offsetHeight, full = Math.max(260, ch - 54);
  return { peek: Math.min(full, head + (view === 'ride' ? 150 : view === 'detail' ? 58 : view === 'home' && body.querySelector('.chips') ? 54 : 2)), half: Math.min(full, Math.max(250, Math.round(ch * 0.47))), full };
}
let dragVis = null;
const visible = () => wide() ? 0 : dragVis ?? snapHeights()[snap];
function layoutSheet() {
  if (wide()) { app.classList.remove('sheet-full'); body.style.maxHeight = ''; return; }
  const h = snapHeights(), vis = visible();
  app.style.setProperty('--sheet-full', h.full + 'px'); app.style.setProperty('--sheet-vis', vis + 'px');
  body.style.maxHeight = Math.max(0, vis - $('sheet-head').offsetHeight - $('grab').offsetHeight) + 'px';
  app.classList.toggle('sheet-full', vis > h.half + 60);
}
function setSnap(s) { snap = s; dragVis = null; app.dataset.snap = s; layoutSheet(); kick(); }
function setView(v, keepSnap) {
  view = v; sheet.dataset.view = v;
  if (v === 'home') renderHome(); else if (v === 'detail') renderDetail(); else if (v === 'layers') renderLayers(); else renderRide();
  body.scrollTop = 0;
  if (!keepSnap) setSnap(v === 'home' ? (document.activeElement === q ? 'full' : 'peek') : v === 'ride' ? 'peek' : 'half'); else layoutSheet();
  kick();
}
// dragging the sheet by its handle or header
{
  let d = null;
  const begin = e => {
    if (wide() || e.target.closest('input, button, a')) return;
    d = { y: e.clientY, vis: visible(), t: performance.now(), ly: e.clientY, v: 0 }; sheet.classList.add('dragging'); e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = e => {
    if (!d) return;
    const h = snapHeights(), t = performance.now();
    d.v = (d.ly - e.clientY) / Math.max(1, t - d.t); d.t = t; d.ly = e.clientY;
    dragVis = clamp(d.vis + d.y - e.clientY, Math.min(h.peek, 64), h.full); layoutSheet(); kick();
  };
  const end = () => {
    if (!d) return;
    const h = snapHeights(), aim = dragVis + d.v * 160; d = null; sheet.classList.remove('dragging');
    let best = 'peek'; for (const k of ['half', 'full']) if (Math.abs(h[k] - aim) < Math.abs(h[best] - aim)) best = k;
    setSnap(best); if (best !== 'full') q.blur();
  };
  for (const el of [$('grab'), $('sheet-head')]) { el.addEventListener('pointerdown', begin); el.addEventListener('pointermove', move); el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end); }
}

// home: search, saved places, recent places
let matches = [], active = -1;
// On a regular website the flat map sits in the folder next door, and a link to it shows up. Inside Claude each map is a page
// of its own, so nothing is looked for there.
let flatUrl = null;
if ((() => { try { return window.top === window.self && !/claude|anthropic/i.test(location.hostname); } catch { return false; } })())
  fetch('../utility-map/index.html', { method: 'HEAD' }).then(r => { if (r.ok) { flatUrl = '../utility-map/'; if (ready && view === 'home' && q.value.trim().length < 2) renderHome(); } }).catch(() => {});
const placeRow = (p, star) => `<li class="has-btn"><button class="pl-btn" data-act="go" data-key="${esc(p.key)}"><i class="pl-ico${star ? ' star' : ''}" aria-hidden="true">${star ? '★' : '↺'}</i><span class="pl-text"><span class="pl-main">${esc(p.label)}</span><span class="pl-sub">${esc(p.sub || '')}</span></span></button></li>`;
function renderHome() {
  $('back-home').hidden = !trail.length;
  const t = q.value.trim();
  if (t.length >= 2) {
    matches = search(t); active = matches.length ? 0 : -1;
    body.innerHTML = `<ul class="places" role="listbox" aria-label="Search results">${matches.length
      ? matches.map((m, i) => `<li role="option" data-act="pick" data-i="${i}" aria-selected="${i === active}"><span class="pl-text"><span class="pl-main">${esc(title(m.t))}</span></span><span class="kind">${m.kind}</span></li>`).join('')
      : `<li class="none">${D.addressIndex.length ? 'Nothing in the sample area matches. Try a street like Main or Westheimer.' : 'Addresses are still loading. Street names work now.'}</li>`}</ul>`;
    return;
  }
  matches = [];
  const rec = recents.filter(r => !isSaved(r.key));
  const quick = [...saved.map(p => [p, true]), ...rec.map(p => [p, false])].slice(0, 8);      // within thumb reach while the sheet is low
  body.innerHTML = `${quick.length ? `<div class="chips" role="group" aria-label="Saved and recent places">${quick.map(([p, star]) => `<button data-act="go" data-key="${esc(p.key)}"><i class="${star ? 'star' : ''}" aria-hidden="true">${star ? '★' : '↺'}</i><span>${esc(p.label)}</span></button>`).join('')}</div>` : ''}
    ${saved.length ? `<h3 class="eyebrow sec">Saved</h3><ul class="places">${saved.map(p => placeRow(p, true)).join('')}</ul>` : ''}
    ${rec.length ? `<h3 class="eyebrow sec">Recent</h3><ul class="places">${rec.map(p => placeRow(p, false)).join('')}</ul>` : ''}
    ${!saved.length && !rec.length ? `<p class="fine" style="margin-top:6px">Tap a building, a lot or a pipe to see what the city has on it. Places you open show up here, and the star keeps them. Saved places stay on this device.</p>` : ''}
    <div class="home-links"><button data-act="layers">Layers</button><button data-act="fit">Whole area</button><button data-act="about">About</button>${flatUrl ? `<a href="${flatUrl}">Flat map</a>` : ''}</div>`;
}
q.addEventListener('input', () => { if (view !== 'home') setView('home', true); else renderHome(); });
q.addEventListener('focus', () => { if (view !== 'home') setView('home', true); if (!wide()) setSnap('full'); });
q.addEventListener('keydown', e => {
  if (e.key === 'Escape') { q.value = ''; q.blur(); renderHome(); setSnap('peek'); return; }
  if (!matches.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault(); active = (active + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length;
    body.querySelectorAll('li[data-i]').forEach((li, i) => li.setAttribute('aria-selected', i === active));
  } else if (e.key === 'Enter') { e.preventDefault(); choose(matches[active]); }
});
function choose(m) {
  if (!m) return;
  q.value = ''; q.blur();
  if (m.bb) { goStreet(m); return; }
  if (!on.lots) setLayer('lots', true);
  select([m.f], 0, { fly: true });
}

// detail: what was tapped
const STAR = on => `<svg viewBox="0 0 24 24" fill="${on ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.2-4.1 5.8-.8z"/></svg>`;
function lotBlock(st) {
  const a = toneOf(st.min) * 100, b = toneOf(st.max) * 100, m = toneOf(st.mean) * 100;
  return `<div class="block"><div class="eyebrow">Where this lot sits in the area<span>${st.min.toFixed(1)} to ${st.max.toFixed(1)} ft</span></div>
    <div class="lotbar"><i class="span" style="left:${a}%;width:${Math.max(0, b - a)}%"></i><i class="avg" style="left:${m}%"></i></div>
    <div class="barscale">${[0, 1 / 3, 2 / 3, 1].map((t, i) => `<span>${Math.round(ftAtTone(t))}${i === 3 ? ' ft' : ''}</span>`).join('')}</div></div>`;
}
function jumpList(f) {                    // from a lot straight to the mains that serve it
  let u; try { u = lotUtilities(f); } catch (err) { console.warn(err); return ''; }
  const rows = [['water', 'var(--water)'], ['sewer', 'var(--sewer)'], ['storm', 'var(--storm)']].filter(([k]) => u[k].near && on[k]);
  if (!rows.length) return '';
  jumps = rows.map(([k]) => u[k].near.f);
  return `<div class="block"><div class="eyebrow">Nearest lines</div><ul class="jump">${rows.map(([k, c], i) => `<li><button data-act="jump" data-i="${i}" style="--c:${c}"><span class="dot"></span>
    <span class="j-text"><span class="j-main">${esc(cap(u[k].near.label))}</span><span class="j-sub">${esc(u[k].near.away)}${u[k].near.along ? ' · ' + esc(u[k].near.along) : ''}</span></span><i aria-hidden="true">→</i></button></li>`).join('')}</ul></div>`;
}
let jumps = [];
function renderDetail() {
  const f = sel; if (!f) { setView('home'); return; }
  const d = describe(f), key = keyOf(f), line = d.line && !f.minor;
  $('head-detail').innerHTML = `<div class="dh-row">${trail.length ? `<button class="ibtn" data-act="back" aria-label="Back to the last place"><span aria-hidden="true">←</span></button>` : ''}
      <span class="eyebrow tag" style="--c:${d.c}">${d.tag}</span>
      ${key ? `<button class="ibtn" data-act="star" aria-pressed="${isSaved(key)}" aria-label="Save this place">${STAR(isSaved(key))}</button>` : ''}
      <button class="ibtn" data-act="search" aria-label="Search"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg></button>
      <button class="ibtn" data-act="close" aria-label="Close details">×</button></div>
    <h2>${esc(cap(d.name))}</h2><p class="where">${esc(d.where || 'No address recorded')}</p>`;
  body.innerHTML = `${f.k === 'lot' ? `<button class="report-btn" data-act="report"><span><b>Site report</b><small>Utilities, ground, flood zone, easements and work nearby</small></span><i aria-hidden="true">→</i></button>` : ''}
    ${line ? `<button class="ride-btn" data-act="ride" style="--c:${d.c}"><span><b>Ride this line</b><small>Follow it below ground, with size, age and ground height as you go</small></span><i aria-hidden="true">→</i></button>` : ''}
    ${d.tiles.length ? `<div class="tiles">${d.tiles.map(([k, v, u]) => `<div class="tile"><span class="eyebrow">${k}</span><span class="v${v == null ? ' none' : ''}">${v == null ? 'Not recorded' : esc(v) + (u ? `<small>${u}</small>` : '')}</span></div>`).join('')}</div>` : ''}
    ${f.k === 'lot' ? jumpList(f) : ''}${d.lot ? lotBlock(d.lot) : ''}
    <dl>${d.rows.map(([k, v, num]) => `<dt>${k}</dt><dd class="${v == null ? 'unknown' : num ? 'num' : ''}">${v == null ? 'Not recorded' : esc(v)}</dd>`).join('')}</dl>
    ${d.line ? `<p class="fine" style="margin-top:10px">Below ground, depths are for illustration and pipe sizes are enlarged.</p>` : ''}
    <div class="actions"><button data-act="copy">Copy details</button>${hits.length > 1 ? `<button data-act="next" class="primary">Next item here</button><span class="count">${hitAt + 1} of ${hits.length}</span>` : ''}</div>`;
}

// layers: four presets, then every switch
function setLayer(k, state) { on[k] = state; if (sel && on[sel.k] === false) clearSel(); kick(); }
const presetNow = () => Object.keys(PRESETS).find(p => Object.keys(on).every(k => on[k] === !!PRESETS[p].on[k]));
function renderLayers() {
  const cur = presetNow();
  $('head-detail').innerHTML = `<div class="dh-row"><span class="eyebrow tag">Layers</span><button class="ibtn" data-act="close" aria-label="Close layers">×</button></div>`;
  body.innerHTML = `<div class="presets" role="group" aria-label="Views">${Object.entries(PRESETS).map(([k, p]) => `<button data-act="preset" data-k="${k}" aria-pressed="${k === cur}"><b>${p.name}</b><small>${p.note}</small></button>`).join('')}</div>
    ${LAYERS.map(([k, name, c]) => `<label class="opt"><span>${c ? `<i class="sw" style="--c:${c}"></i>` : ''}${name}</span><input type="checkbox" data-layer="${k}" ${on[k] ? 'checked' : ''}></label>`).join('')}
    <label class="opt"><span>See below ground</span><input type="checkbox" id="opt-under" ${want.under ? 'checked' : ''}></label>
    <label class="opt"><span>Terrain height</span><input type="range" id="opt-exag" min="1" max="8" step="0.5" value="${want.exag}" aria-label="Terrain height, times"><output id="exag-out">×${want.exag}</output></label>
    ${D.T ? `<div class="legend"><div class="eyebrow" style="margin-bottom:7px">Ground elevation</div><div class="ramp"></div><div class="barscale">${[0, 1 / 3, 2 / 3, 1].map((t, i) => `<span>${Math.round(ftAtTone(t))}${i === 3 ? ' ft' : ''}</span>`).join('')}</div></div>` : ''}
    <p class="fine" style="margin-top:12px">Terrain height stretches the ground so gentle slopes show. Buildings keep their real height.</p>`;
}
body.addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.layer) { setLayer(t.dataset.layer, t.checked); const cur = presetNow(); body.querySelectorAll('[data-act="preset"]').forEach(b => b.setAttribute('aria-pressed', b.dataset.k === cur)); }
  else if (t.id === 'opt-under') setUnder(t.checked);
});
body.addEventListener('input', e => { if (e.target.id === 'opt-exag') { want.exag = +e.target.value; $('exag-out').textContent = '×' + want.exag; kick(); } });

// one listener for every button in the sheet
sheet.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const act = el.dataset.act; touched();
  if (act === 'pick') choose(matches[+el.dataset.i]);
  else if (act === 'go') goPlace(el.dataset.key);
  else if (act === 'back') goBack();
  else if (act === 'close') { if (view === 'detail') clearSel(); else setView(sel ? 'detail' : 'home'); }
  else if (act === 'search') { setView('home', true); q.focus(); }
  else if (act === 'star') { toggleSaved(sel); renderDetail(); }
  else if (act === 'layers') setView('layers');
  else if (act === 'about') $('info').showModal();
  else if (act === 'fit') { cam.flyTo({ tx: D.W / 2, ty: D.H / 2, d: Math.max(D.W, D.H) * 1.25, p: 0.6, h: 0 }); setSnap('peek'); }
  else if (act === 'report') openReport(sel);
  else if (act === 'jump') { const f = jumps[+el.dataset.i]; if (f) { select([f], 0, { fly: true }); if (!want.under) setUnder(true); } }
  else if (act === 'next') select(hits, (hitAt + 1) % hits.length, { push: false });
  else if (act === 'copy') { try { await navigator.clipboard.writeText(plainText(describe(sel))); el.textContent = 'Copied'; } catch { el.textContent = 'Copy blocked'; } }
  else if (act === 'preset') { const p = PRESETS[el.dataset.k]; for (const k in p.on) on[k] = !!p.on[k]; if (el.dataset.k === 'terrain' && want.exag < 5) want.exag = 6; if (want.under && (el.dataset.k === 'terrain' || el.dataset.k === 'property')) setUnder(false);
    if (sel && on[sel.k] === false) clearSel(true); renderLayers(); kick(); }
  else if (act === 'ride') startRide(sel);
  else if (act === 'ride-play') { ride.playing = !ride.playing; if (ride.playing && ride.s >= ride.path.length - 1) ride.s = 0; ride.go = true; renderRide(); kick(); }
  else if (act === 'ride-speed') { ride.speed = ride.speed >= 4 ? 1 : ride.speed * 2; renderRide(); }
  else if (act === 'ride-turn') startRide(ride.path.parts[ride.part < 0 ? 0 : ride.part].f, !ride.path.parts[ride.part < 0 ? 0 : ride.part].rev);
  else if (act === 'ride-end') endRide();
});

// ---------- rides ----------
function startRide(f, reverse) {
  let path = ridePath(f, !!reverse);
  if (reverse === undefined) { const other = ridePath(f, true); if (other.length > path.length) path = other; }       // from a dead end, set off the way the line runs
  const keepUnder = ride ? ride.wasUnder : want.under;
  ride = { path, s: 0, speed: 1, playing: true, go: false, part: -1, wasUnder: keepUnder, shown: 0 };
  setUnder(true);
  const a = rideAt(path, 0), b = rideAt(path, Math.min(path.length, 30));
  cam.flyTo({ tx: a.x, ty: a.y, d: 170, p: 1.13, h: Math.atan2(b.x - a.x, b.y - a.y) }, { ms: 1200 });
  cam.whenDone(() => { if (ride && ride.path === path) ride.go = true; kick(); });
  setView('ride'); kick();
}
function stepRide(dt) {
  const r = ride; if (!r.go) return true;
  if (r.playing) { r.s += 24 * r.speed * dt; if (r.s >= r.path.length) { r.s = r.path.length; r.playing = false; renderRide(); } }
  const a = rideAt(r.path, r.s), b = rideAt(r.path, Math.min(r.path.length, r.s + 30)), c = rideAt(r.path, Math.max(0, r.s - 8));
  if (r.playing) {
    cam.C.tx = a.x; cam.C.ty = a.y;
    if (Math.hypot(b.x - c.x, b.y - c.y) > 2) cam.C.h += wrap(Math.atan2(b.x - c.x, b.y - c.y) - cam.C.h) * (1 - Math.exp(-dt / 0.55));
    cam.touch();
  }
  if (a.part !== r.part) {                 // onto the next piece of pipe: light it and refresh the readout
    r.part = a.part; const f = r.path.parts[a.part].f;
    sel = f; hits = [f]; hitAt = 0; selIds = []; selMark = markFeature(engine, '_sel', f, colors); now.sel = 1;
    renderRide();
  }
  rideMark = markRide(engine, a.x, a.y, r.path.parts[a.part].f.k);
  const t = performance.now();
  if (t - r.shown > 120) { r.shown = t; rideNumbers(a); }
  return r.playing;
}
function rideNumbers(a) {
  const z = elevAt(a.x, -a.y), g = $('ride-ground'), w = $('ride-way'), bar = $('ride-fill');
  if (g) g.firstChild.textContent = z == null ? 'n/a' : z.toFixed(1);
  if (w) w.firstChild.textContent = Math.round(ride.s * FT).toLocaleString();
  if (bar) bar.style.width = (ride.s / ride.path.length * 100).toFixed(1) + '%';
}
function renderRide() {
  const r = ride; if (!r) { setView('home'); return; }
  const f = r.path.parts[Math.max(0, r.part)].f, d = describe(f);
  const where = [d.tiles[1] && d.tiles[1][1], d.tiles[2] && d.tiles[2][1] ? 'installed ' + d.tiles[2][1] : null, d.where].filter(Boolean).join(' · ') || 'No details recorded';
  const play = r.playing ? 'Pause' : r.s >= r.path.length - 1 ? 'Again' : 'Go', len = Math.round(r.path.length * FT).toLocaleString();
  if ($('ride-play') && $('ride-name')) {      // already on screen: change the words only, so a button is never swapped out from under a finger
    $('ride-tag').textContent = `Riding · ${d.tag}`; $('ride-tag').style.setProperty('--c', d.c); $('ride-bar').style.setProperty('--c', d.c);
    $('ride-name').textContent = cap(d.name); $('ride-where').textContent = where;
    $('ride-play').textContent = play; $('ride-speed').textContent = `${r.speed}× speed`; $('ride-len').firstChild.textContent = len;
  } else {
    $('head-detail').innerHTML = `<div class="dh-row"><span class="eyebrow tag" id="ride-tag" style="--c:${d.c}">Riding · ${d.tag}</span><button class="ibtn" data-act="ride-end" aria-label="End the ride">×</button></div>
      <h2 id="ride-name">${esc(cap(d.name))}</h2><p class="where" id="ride-where">${esc(where)}</p>`;
    body.innerHTML = `<div class="ride-bar" id="ride-bar" style="--c:${d.c}"><i id="ride-fill"></i></div>
      <div class="ride-read"><div class="tile"><span class="eyebrow">Ground</span><span class="v" id="ride-ground">–<small>ft</small></span></div>
        <div class="tile"><span class="eyebrow">Travelled</span><span class="v" id="ride-way">0<small>ft</small></span></div>
        <div class="tile"><span class="eyebrow">Line length</span><span class="v" id="ride-len">${len}<small>ft</small></span></div></div>
      <div class="ride-ctl"><button class="primary" id="ride-play" data-act="ride-play">${play}</button><button id="ride-speed" data-act="ride-speed" aria-label="Speed">${r.speed}× speed</button>
        <button data-act="ride-turn">Other way</button><button class="end" data-act="ride-end">End ride</button></div>`;
  }
  rideNumbers(rideAt(r.path, r.s)); layoutSheet();
}
function endRide() {
  if (!ride) return;
  const f = sel, back = ride.wasUnder; ride = null; rideMark = null;
  setUnder(back);
  if (f) { selMark = markFeature(engine, '_sel', f, colors); setView('detail'); } else setView('home');
  kick();
}

// ---------- map buttons ----------
function setUnder(v) { want.under = v; app.classList.toggle('under', v); $('b-under').setAttribute('aria-pressed', v); const o = $('opt-under'); if (o) o.checked = v; touched(); kick(); }
$('b-under').onclick = () => setUnder(!want.under);
$('b-compass').onclick = () => { cam.flyTo(Math.abs(cam.C.h) > 0.03 ? { h: 0 } : { p: cam.C.p > 0.12 ? 0 : 1 }, { ms: 520, hop: false }); };
$('b-tilt').onclick = () => cam.flyTo({ p: cam.C.p < 0.12 ? 1 : 0 }, { ms: 560, hop: false });
$('b-layers').onclick = () => setView(view === 'layers' ? (sel ? 'detail' : 'home') : 'layers');
$('info-close').onclick = () => $('info').close();
$('info').addEventListener('click', e => { if (e.target === $('info')) $('info').close(); });
function hint() {
  const el = $('hint');
  el.textContent = coarse ? 'Drag to move. Pinch to zoom. Twist two fingers to turn, slide them up to tilt.' : 'Drag to move, right-drag to turn and tilt, scroll to zoom. W A S D also fly.';
  el.hidden = false; setTimeout(() => el.classList.add('gone'), 9000);
}

// ---------- start ----------
function cssColors() {
  const cs = getComputedStyle(document.documentElement), out = {};
  for (const n of ['map-bg', 'road', 'road-major', 'water', 'sewer', 'storm', 'select', 'label', 'ink', 'muted', 'panel']) out[n] = cs.getPropertyValue('--' + n).trim();
  const stops = RAMP[theme()];
  document.documentElement.style.setProperty('--ramp', `linear-gradient(90deg, ${stops.map(([t, c]) => `${c} ${t * 100}%`).join(', ')})`);
  return out;
}
let pageColors = {}, loadedAll; const whenLoaded = new Promise(done => { loadedAll = done; });
initReport({
  KX, KY, FT, SQFT, RAMP,
  get extent() { return D.extent; }, get T() { return D.T; }, get ev() { return D.ev; }, get tone() { return D.tone; }, get colors() { return pageColors; }, get contours() { return contours; },
  near, elevAt, lotStats, inRing, ringArea, segDist, lonLat, toneOf, ftAtTone, theme, title, esc, useName, matCode, getJSON, whenLoaded: () => whenLoaded,
});
let loaded = 0;
function progress() { loaded++; const bar = $('loadbar'); bar.style.setProperty('--p', loaded / 4); if (loaded >= 4) bar.classList.add('done'); }
const breath = () => new Promise(r => requestAnimationFrame(() => r()));

async function start(savedState) {
  pageColors = cssColors(); recents = load('recent'); saved = load('saved');
  try { engine = createEngine(glc); } catch (err) { console.error(err); }
  if (!engine) { $('status').textContent = 'This browser cannot draw the 3D view. The flat Houston utility map still works here.'; return; }
  let ground;
  try { [, ground] = await Promise.all([loadCore(), loadTerrain()]); }
  catch (err) { $('status').textContent = 'The map data did not load. Reload the page to try again.'; console.error(err); return; }
  progress();
  engine.setGround(ground);
  cam = createCamera(glc, {
    W: D.W, H: D.H, ground: worldZ, zTop: () => (D.zhiM - D.baseM) * now.exag + 330,
    changed: kick, tap: tapAt, userMoved() { touched(); if (ride && ride.playing) { ride.playing = false; renderRide(); } $('hint').classList.add('gone'); },
    press(px, py) {
      if (ride) return;
      const r = pickAt(cam, px, py, sceneState(performance.now()), coarse); lastPress = { px, py, r };
      pressMark = r.list.length && r.list[0].k !== 'spot' ? markFeature(engine, '_press', r.list[0], colors) : null; now.press = 0; kick();
    },
    pressEnd() { pressMark = null; kick(); },
  });
  const s = savedState || {};
  if (s.on) for (const k in on) if (k in s.on) on[k] = !!s.on[k];
  if (s.want) { want.exag = clamp(+s.want.exag || 3, 1, 8); want.under = !!s.want.under; now.exag = want.exag; app.classList.toggle('under', want.under); $('b-under').setAttribute('aria-pressed', want.under); }
  now.tint = on.tint ? 1 : 0; now.contour = on.contours ? 1 : 0;
  // open high above the middle of the area, then fly down to downtown
  const home = { tx: D.W * 0.705, ty: D.H * 0.655, d: 1250, p: 1.02, h: -0.55 };
  Object.assign(cam.C, s.cam && isFinite(s.cam.tx) ? { tx: s.cam.tx, ty: s.cam.ty, d: s.cam.d, h: s.cam.h, p: s.cam.p } : { tx: D.W * 0.55, ty: D.H * 0.55, d: 5200, p: 0.2, h: 0 });
  cam.C.tz = worldZ(cam.C.tx, cam.C.ty);
  new ResizeObserver(resize).observe(app); resize();
  buildRoads(engine); await breath();
  buildPipes(engine);
  colors = palette(0); ready = true; $('status').hidden = true; setView('home'); progress(); kick();
  window.claude?.hot?.snapshot?.(() => ({ cam: { ...cam.C }, on, want }));
  window.hou3d = { engine, cam, D, now, want, on, get selected() { return sel; }, pick: (x, y) => pickAt(cam, x, y, sceneState(performance.now()), coarse) };            // for poking at the map from the browser console
  const retheme = () => { pageColors = cssColors(); colors = null; if (selMark && sel) selMark = markFeature(engine, '_sel', sel, palette(now.under)); kick(); };
  new MutationObserver(retheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', retheme);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(kick);
  glc.addEventListener('webglcontextlost', e => { e.preventDefault(); ready = false; $('status').hidden = false; $('status').textContent = 'The 3D view was interrupted. Reload the page to bring it back.'; });
  // the heavier layers arrive after the roads and pipes are already on screen
  const jobs = [
    loadBuildings().then(async () => { await breath(); buildBuildings(engine); riseFrom = performance.now(); progress(); kick(); if (!s.cam) { cam.flyTo(home, { ms: 2600 }); hint(); } }),
    loadLots().then(async () => { await breath(); buildLots(engine); progress(); if (view === 'home') renderHome(); kick(); }),
    getJSON('contours').then(rows => {       // only the site report's plan uses these; the 3D ground draws its own contour lines
      contours = rows.map(([lv, c]) => {
        const pts = new Float32Array(c.length); let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let i = 0; i < c.length; i += 2) { const x = c[i] * KX, y = -c[i + 1] * KY; pts[i] = x; pts[i + 1] = y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        return { lv, pts, bb: [x0, y0, x1, y1] };
      });
    }),
  ];
  jobs.forEach(j => j.catch(err => { progress(); console.error(err); }));
  Promise.allSettled(jobs).then(loadedAll);
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !reportOpen() && document.activeElement !== q) { if (ride) endRide(); else if (view !== 'home') { if (view === 'detail') clearSel(); else setView(sel ? 'detail' : 'home'); } } });
if (window.claude?.hot?.ready) window.claude.hot.ready(d => start(d || {})); else start(window.claude?.hot?.data ?? {});
