// The camera: where it looks, how fingers, mouse and keys move it, and how it glides.
// It looks at a target point on the ground from a distance, turned by a heading (0 = facing north, clockwise)
// and tipped by a pitch (0 = straight down). Movement has weight: a flick keeps gliding and eases to a stop,
// the wheel zooms smoothly, and flyTo swoops up and over on long trips.
import { m4 } from './engine.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrap = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
const ease = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
export const D_MIN = 45, D_MAX = 9000, P_MAX = 1.38;

// env: { W, H (world size), ground(x, y) -> world z, zTop (highest world z), changed(), tap(px, py), press(px, py), pressEnd(), userMoved() }
export function createCamera(el, env) {
  const C = { tx: env.W / 2, ty: env.H / 2, tz: 0, d: 2500, h: 0, p: 0.6, ox: 0, oy: 0 };
  let cw = 1, ch = 1, M = null;
  let vel = { x: 0, y: 0 }, anim = null, zoomTo = null, trail = [];
  const keys = new Set(); let kv = { f: 0, r: 0, h: 0, p: 0, z: 0 };
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function limit() {
    C.tx = clamp(C.tx, -env.W * 0.04, env.W * 1.04); C.ty = clamp(C.ty, -env.H * 0.04, env.H * 1.04);
    C.d = clamp(C.d, D_MIN, D_MAX); C.p = clamp(C.p, 0, P_MAX); C.h = wrap(C.h);
  }
  function matrices() {
    if (M) return M;
    const sp = Math.sin(C.p), cp = Math.cos(C.p), sh = Math.sin(C.h), co = Math.cos(C.h), aspect = cw / ch;
    const fovy = clamp(2 * Math.atan(0.27 / aspect), 0.66, 1.05);
    const eye = [C.tx - C.d * sp * sh, C.ty - C.d * sp * co, C.tz + C.d * cp];
    const near = Math.max(1.5, C.d * 0.03), far = C.d * 3 + 16000;
    const proj = m4.perspective(fovy, aspect, near, far);
    proj[8] = -C.ox; proj[9] = -C.oy;                        // slide the middle of the view clear of the panel
    const view = m4.lookAt(eye, [C.tx, C.ty, C.tz], [sh * cp, co * cp, sp]);
    const vp = m4.mul(proj, view), far1 = m4.apply(vp, eye[0] + sh * 1e5, eye[1] + co * 1e5, eye[2]);
    M = { vp, inv: m4.invert(vp), proj, eye, near, far, fovy, pxPerCss: proj[5] * ch / 2, horizon: far1[3] > 0 ? far1[1] / far1[3] : 9,
      fogD: Math.max(3200, C.d * 6) };
    return M;
  }
  const touch = () => { M = null; env.changed(); };

  // ---------- screen to world and back ----------
  function ray(px, py) {
    const m = matrices().inv, x = 2 * px / cw - 1, y = 1 - 2 * py / ch;
    const a = m4.apply(m, x, y, -1), b = m4.apply(m, x, y, 1);
    const o = [a[0] / a[3], a[1] / a[3], a[2] / a[3]], e = [b[0] / b[3], b[1] / b[3], b[2] / b[3]];
    const dx = e[0] - o[0], dy = e[1] - o[1], dz = e[2] - o[2], l = Math.hypot(dx, dy, dz);
    return { o, d: [dx / l, dy / l, dz / l] };
  }
  function planeHit(px, py, z = C.tz) {
    const r = ray(px, py); if (r.d[2] > -0.02) return null;
    const t = (z - r.o[2]) / r.d[2]; if (t <= 0 || t > C.d * 40 + 4000) return null;
    return { x: r.o[0] + r.d[0] * t, y: r.o[1] + r.d[1] * t, t };
  }
  function groundHit(px, py) {           // where a screen point meets the terrain
    const r = ray(px, py); if (r.d[2] > -0.01) return null;
    let t = Math.max(0, (env.zTop() - r.o[2]) / r.d[2]), last = t;
    for (let i = 0; i < 400; i++) {
      const x = r.o[0] + r.d[0] * t, y = r.o[1] + r.d[1] * t, z = r.o[2] + r.d[2] * t;
      if (z <= env.ground(x, y)) {
        let a = last, b = t;
        for (let k = 0; k < 10; k++) { const m = (a + b) / 2; if (r.o[2] + r.d[2] * m <= env.ground(r.o[0] + r.d[0] * m, r.o[1] + r.d[1] * m)) b = m; else a = m; }
        return { x: r.o[0] + r.d[0] * b, y: r.o[1] + r.d[1] * b, z: r.o[2] + r.d[2] * b, t: b, ray: r };
      }
      last = t; t += Math.max(1.5, t * 0.012);
      if (t > 60000) break;
    }
    return null;
  }
  function project(x, y, z) {            // world point to screen px; null when behind the camera
    const c = m4.apply(matrices().vp, x, y, z); if (c[3] < matrices().near * 0.5) return null;
    return { x: (c[0] / c[3] + 1) * cw / 2, y: (1 - c[1] / c[3]) * ch / 2, w: c[3] };
  }

  // ---------- moves ----------
  function keepUnder(px, py, grab) {     // slide the target so a ground point stays under a screen point
    M = null; const q = planeHit(px, py); if (!q || !grab) return;
    C.tx += grab.x - q.x; C.ty += grab.y - q.y; limit(); M = null;
  }
  function zoomAbout(px, py, factor) {
    const g = planeHit(px, py); C.d = clamp(C.d * factor, D_MIN, D_MAX); keepUnder(px, py, g); touch();
  }
  function stop() { anim = null; zoomTo = null; vel.x = vel.y = 0; }
  function flyTo(to, { ms, hop = true } = {}) {
    const from = { tx: C.tx, ty: C.ty, d: C.d, h: C.h, p: C.p };
    to = { ...from, ...to }; to.d = clamp(to.d, D_MIN, D_MAX); to.p = clamp(to.p, 0, P_MAX);
    const dist = Math.hypot(to.tx - from.tx, to.ty - from.ty);
    stop();
    if (reduce) { Object.assign(C, to); limit(); C.tz = env.ground(C.tx, C.ty); touch(); return; }
    const rise = hop ? Math.max(0, Math.log(dist / (Math.max(from.d, to.d) * 1.1))) * 0.55 : 0;       // long trips climb, then dive
    anim = { from, to, t: 0, ms: ms ?? clamp(500 + dist * 0.5 + Math.abs(Math.log(to.d / from.d)) * 260, 550, 2600), rise, dh: wrap(to.h - from.h) };
    env.changed();
  }
  function tick(dt) {                    // advance by dt seconds; true while something is still moving
    let busy = false;
    if (anim) {
      anim.t = Math.min(1, anim.t + dt * 1000 / anim.ms);
      const e = ease(anim.t), a = anim.from, b = anim.to;
      C.tx = a.tx + (b.tx - a.tx) * e; C.ty = a.ty + (b.ty - a.ty) * e;
      C.d = Math.exp(Math.log(a.d) + (Math.log(b.d) - Math.log(a.d)) * e + anim.rise * Math.sin(Math.PI * e));
      C.h = a.h + anim.dh * e; C.p = a.p + (b.p - a.p) * e;
      if (anim.t >= 1) { const done = anim.done; anim = null; if (done) done(); }
      busy = true;
    }
    if (zoomTo) {
      const cur = Math.log(C.d), nxt = cur + (zoomTo.log - cur) * (1 - Math.exp(-dt / 0.085));
      const g = planeHit(zoomTo.x, zoomTo.y); C.d = Math.exp(nxt); keepUnder(zoomTo.x, zoomTo.y, g);
      if (Math.abs(zoomTo.log - nxt) < 0.002) zoomTo = null;
      busy = true;
    }
    if (vel.x || vel.y) {                 // the glide after a flick
      C.tx += vel.x * dt; C.ty += vel.y * dt;
      const k = Math.exp(-dt / 0.32); vel.x *= k; vel.y *= k;
      if (Math.hypot(vel.x, vel.y) < C.d * 0.012) vel.x = vel.y = 0;
      busy = true;
    }
    if (keys.size || kv.f || kv.r || kv.h || kv.p || kv.z) {        // keys steer like a game: W A S D or arrows, Q E to turn, R F to tip, + and - to zoom
      const want = { f: (keys.has('w') || keys.has('arrowup') ? 1 : 0) - (keys.has('s') || keys.has('arrowdown') ? 1 : 0),
        r: (keys.has('d') || keys.has('arrowright') ? 1 : 0) - (keys.has('a') || keys.has('arrowleft') ? 1 : 0),
        h: (keys.has('e') ? 1 : 0) - (keys.has('q') ? 1 : 0), p: (keys.has('r') ? 1 : 0) - (keys.has('f') ? 1 : 0),
        z: (keys.has('-') || keys.has('_') ? 1 : 0) - (keys.has('=') || keys.has('+') ? 1 : 0) };
      const k = 1 - Math.exp(-dt / 0.11); let live = false;
      for (const n in kv) { kv[n] += (want[n] - kv[n]) * k; if (Math.abs(kv[n]) < 0.004 && !want[n]) kv[n] = 0; else live = true; }
      const sp = C.d * 0.95 * dt, sh = Math.sin(C.h), co = Math.cos(C.h);
      C.tx += (sh * kv.f + co * kv.r) * sp; C.ty += (co * kv.f - sh * kv.r) * sp;
      C.h += kv.h * 1.3 * dt; C.p += kv.p * 0.8 * dt; C.d *= Math.exp(kv.z * 1.4 * dt);
      if (live) { anim = null; busy = true; }
    }
    const g = env.ground(C.tx, C.ty);     // the target rides the ground, smoothly
    if (Math.abs(g - C.tz) > 0.01) { C.tz += (g - C.tz) * (reduce ? 1 : 1 - Math.exp(-dt / 0.14)); busy = true; }
    if (busy) { limit(); M = null; }
    return busy;
  }

  // ---------- fingers and mouse ----------
  const pts = new Map(); let one = null, two = null, lastTap = null;
  const pos = e => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const pair = () => { const [a, b] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, s: Math.hypot(b.x - a.x, b.y - a.y), a: Math.atan2(b.y - a.y, b.x - a.x) }; };
  function beginOne(id, p, e) {
    one = { id, x0: p.x, y0: p.y, t0: e ? e.timeStamp : performance.now(), grab: planeHit(p.x, p.y), moved: false, orbit: e && (e.button === 2 || e.ctrlKey || e.shiftKey), lx: p.x, ly: p.y };
    trail = [];
  }
  el.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button === 1) return;
    el.setPointerCapture(e.pointerId); el.focus({ preventScroll: true });
    const p = pos(e); pts.set(e.pointerId, p);
    const hadMotion = !!(anim || vel.x || vel.y);
    stop(); env.userMoved();
    if (pts.size === 1) { beginOne(e.pointerId, p, e); one.still = !hadMotion; if (!one.orbit) env.press(p.x, p.y); }
    else if (pts.size === 2) { env.pressEnd(); one = null; const g = pair(); two = { c0: g, prev: g, mode: null, turn: false, start: new Map([...pts].map(([id, q]) => [id, { ...q }])) }; }
  });
  el.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) { if (e.pointerType === 'mouse') env.hover && env.hover(pos(e)); return; }
    const p = pos(e); pts.set(e.pointerId, p);
    if (pts.size === 1 && one) {
      if (!one.moved && Math.hypot(p.x - one.x0, p.y - one.y0) < (e.pointerType === 'mouse' ? 4 : 9)) return;
      if (!one.moved) { one.moved = true; env.pressEnd(); el.classList.add('dragging'); one.grab = planeHit(p.x, p.y) || one.grab; one.lx = p.x; one.ly = p.y; }
      if (one.orbit) { C.h -= (p.x - one.lx) * 0.006; C.p -= (p.y - one.ly) * 0.005; one.lx = p.x; one.ly = p.y; limit(); touch(); return; }
      keepUnder(p.x, p.y, one.grab);
      const now = performance.now(); trail.push({ t: now, x: C.tx, y: C.ty }); while (trail.length > 2 && now - trail[0].t > 110) trail.shift();
      touch();
    } else if (pts.size === 2 && two) {
      const g = pair(), q = two.prev;
      if (!two.mode) {
        // each finger reports on its own, so wait until both have moved (or one has clearly gone off alone) before reading the gesture
        const far = [...pts].map(([id, q]) => { const o = two.start.get(id); return o ? Math.hypot(q.x - o.x, q.y - o.y) : 0; });
        if (Math.min(...far) < 2 && Math.max(...far) < 26) return;
        const dS = Math.abs(g.s - two.c0.s), dA = Math.abs(wrap(g.a - two.c0.a)), dX = g.x - two.c0.x, dY = g.y - two.c0.y;
        if (Math.abs(Math.sin(g.a)) < 0.62 && Math.abs(dY) > 12 && dS < 16 && dA < 0.13 && Math.abs(dY) > 1.8 * Math.abs(dX)) two.mode = 'tilt';
        else if (dS > 10 || dA > 0.1 || Math.hypot(dX, dY) > 14) two.mode = 'pinch';
        if (!two.mode) return;
        two.prev = g; return;
      }
      if (two.mode === 'tilt') C.p -= (g.y - q.y) * 0.0065;
      else {
        const grab = planeHit(q.x, q.y);
        C.d = clamp(C.d * q.s / Math.max(g.s, 1), D_MIN, D_MAX);
        const da = wrap(g.a - q.a);
        if (!two.turn && Math.abs(wrap(g.a - two.c0.a)) > 0.16) two.turn = true;      // a small twist is ignored, so a pinch does not spin the map
        if (two.turn) C.h -= da;
        keepUnder(g.x, g.y, grab);
      }
      two.prev = g; limit(); touch();
    }
  });
  function release(e) {
    if (!pts.has(e.pointerId)) return;
    const p = pts.get(e.pointerId); pts.delete(e.pointerId);
    el.classList.remove('dragging');
    if (pts.size === 1) { two = null; const [id, q] = [...pts.entries()][0]; beginOne(id, q); one.moved = true; one.grab = planeHit(q.x, q.y); return; }
    if (pts.size) return;
    two = null; env.pressEnd();
    if (one && one.id === e.pointerId && !one.moved && e.type === 'pointerup') {
      const now = e.timeStamp;              // when the finger lifted, not when this code got to run: a busy frame must not turn a tap into a hold
      if (now - one.t0 < 450) {
        if (lastTap && now - lastTap.t < 320 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 34) { lastTap = null; zoomTo = { x: p.x, y: p.y, log: Math.log(clamp(C.d * 0.45, D_MIN, D_MAX)) }; env.changed(); }
        else { lastTap = { t: now, x: p.x, y: p.y }; if (one.still) env.tap(p.x, p.y); }
      }
    } else if (one && one.moved && !one.orbit && trail.length > 1 && !reduce) {
      const a = trail[0], b = trail[trail.length - 1], dt = (b.t - a.t) / 1000;
      if (dt > 0.02 && performance.now() - b.t < 60) { vel.x = (b.x - a.x) / dt; vel.y = (b.y - a.y) / dt; const sp = Math.hypot(vel.x, vel.y), max = C.d * 6; if (sp > max) { vel.x *= max / sp; vel.y *= max / sp; } if (sp < C.d * 0.08) vel.x = vel.y = 0; }
      env.changed();
    }
    one = null;
  }
  el.addEventListener('pointerup', release); el.addEventListener('pointercancel', release);
  el.addEventListener('contextmenu', e => e.preventDefault());
  el.addEventListener('wheel', e => {
    e.preventDefault(); anim = null; vel.x = vel.y = 0; env.userMoved();
    const p = pos(e), k = e.ctrlKey ? 0.011 : e.deltaMode === 1 ? 0.05 : 0.0016;
    const base = zoomTo ? zoomTo.log : Math.log(C.d);
    zoomTo = { x: p.x, y: p.y, log: clamp(base + e.deltaY * k, Math.log(D_MIN), Math.log(D_MAX)) };
    if (reduce) { zoomAbout(p.x, p.y, Math.exp(zoomTo.log) / C.d); zoomTo = null; }
    env.changed();
  }, { passive: false });
  const KEYS = new Set(['w', 'a', 's', 'd', 'q', 'e', 'r', 'f', '=', '+', '-', '_', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright']);
  el.addEventListener('keydown', e => { const k = e.key.toLowerCase(); if (!KEYS.has(k) || e.metaKey || e.ctrlKey || e.altKey) return; e.preventDefault(); keys.add(k); env.userMoved(); env.changed(); });
  el.addEventListener('keyup', e => keys.delete(e.key.toLowerCase()));
  el.addEventListener('blur', () => keys.clear());

  return {
    C, matrices, ray, planeHit, groundHit, project, flyTo, stop, tick, zoomAbout, touch,
    resize(w, h) { cw = w; ch = h; M = null; },
    get size() { return { w: cw, h: ch }; },
    moving: () => !!(anim || zoomTo || vel.x || vel.y || keys.size || pts.size),
    flying: () => !!anim,
    whenDone(fn) { if (anim) anim.done = fn; else fn(); },
  };
}
