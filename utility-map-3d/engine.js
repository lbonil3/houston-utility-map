// The 3D drawing engine: plain WebGL2, no library.
// World space is metres: x east, y north, z up, with the origin at the south-west corner of the sample area.
// Sections: small maths, line batches, shaders, engine (textures, layers, drawing).
//
// How the ground works: a coarse height grid (about 8 m) is the terrain mesh. Everything that lies on the
// ground (roads, lot lines, pipes, markers) reads the same grid in its vertex shader with the same two-triangle
// rule as the mesh, so it sits exactly on the surface and the height exaggeration is one number that can animate.

// ---------- small maths ----------
export const m4 = {
  perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  },
  lookAt(e, c, up) {
    let zx = e[0] - c[0], zy = e[1] - c[1], zz = e[2] - c[2], l = Math.hypot(zx, zy, zz); zx /= l; zy /= l; zz /= l;
    let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx; l = Math.hypot(xx, xy, xz) || 1; xx /= l; xy /= l; xz /= l;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    return new Float32Array([xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0,
      -(xx * e[0] + xy * e[1] + xz * e[2]), -(yx * e[0] + yy * e[1] + yz * e[2]), -(zx * e[0] + zy * e[1] + zz * e[2]), 1]);
  },
  mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++)
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return o;
  },
  invert(m) {
    const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3], a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7],
      a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11], a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
    const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11,
      b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12, b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30,
      b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
    const det = 1 / (b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06);
    return new Float32Array([
      (a11 * b11 - a12 * b10 + a13 * b09) * det, (a02 * b10 - a01 * b11 - a03 * b09) * det, (a31 * b05 - a32 * b04 + a33 * b03) * det, (a22 * b04 - a21 * b05 - a23 * b03) * det,
      (a12 * b08 - a10 * b11 - a13 * b07) * det, (a00 * b11 - a02 * b08 + a03 * b07) * det, (a32 * b02 - a30 * b05 - a33 * b01) * det, (a20 * b05 - a22 * b02 + a23 * b01) * det,
      (a10 * b10 - a11 * b08 + a13 * b06) * det, (a01 * b08 - a00 * b10 - a03 * b06) * det, (a30 * b04 - a31 * b02 + a33 * b00) * det, (a21 * b02 - a20 * b04 - a23 * b00) * det,
      (a11 * b07 - a10 * b09 - a12 * b06) * det, (a00 * b09 - a01 * b07 + a02 * b06) * det, (a31 * b01 - a30 * b03 - a32 * b00) * det, (a20 * b03 - a21 * b01 + a22 * b00) * det]);
  },
  // a point through a matrix, giving clip coordinates [x, y, z, w]
  apply(m, x, y, z) { return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14], m[3] * x + m[7] * y + m[11] * z + m[15]]; },
};
export const hexRGB = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);

// ---------- line batches ----------
// One record per straight piece: ends A and B, distance along its pipe at A, and four small numbers:
// width in tenths of a metre, depth slot at A, depth slot at B (0 = on the ground), and a size bucket.
// Records are grouped by map tile so that only the tiles in view are drawn.
const REC = 24;
export class LineBatch {
  constructor(nTiles) { this.nTiles = nTiles; this.n = 0; this.cap = 4096; this.f = new Float32Array(this.cap * 5); this.b = new Uint8Array(this.cap * 4); this.t = new Uint16Array(this.cap); }
  add(tile, ax, ay, bx, by, dist, w, za, zb, bucket) {
    if (this.n === this.cap) {
      this.cap *= 2;
      const f = new Float32Array(this.cap * 5); f.set(this.f); this.f = f;
      const b = new Uint8Array(this.cap * 4); b.set(this.b); this.b = b;
      const t = new Uint16Array(this.cap); t.set(this.t); this.t = t;
    }
    const i = this.n++, f = this.f, b = this.b;
    f[i * 5] = ax; f[i * 5 + 1] = ay; f[i * 5 + 2] = bx; f[i * 5 + 3] = by; f[i * 5 + 4] = dist;
    b[i * 4] = Math.max(1, Math.min(255, Math.round(w * 10))); b[i * 4 + 1] = za; b[i * 4 + 2] = zb; b[i * 4 + 3] = bucket;
    this.t[i] = tile;
  }
  finish() {
    const n = this.n, nT = this.nTiles, start = new Uint32Array(nT + 1);
    for (let i = 0; i < n; i++) start[this.t[i] + 1]++;
    for (let k = 0; k < nT; k++) start[k + 1] += start[k];
    const at = start.slice(0, nT), data = new ArrayBuffer(Math.max(1, n) * REC), F = new Float32Array(data), B = new Uint8Array(data);
    for (let i = 0; i < n; i++) {
      const j = at[this.t[i]]++;
      for (let k = 0; k < 5; k++) F[j * 6 + k] = this.f[i * 5 + k];
      for (let k = 0; k < 4; k++) B[j * REC + 20 + k] = this.b[i * 4 + k];
    }
    return { data, start, count: n };
  }
}

// ---------- shaders ----------
const GROUND = `
uniform sampler2D uH;        // coarse ground heights, metres
uniform vec4 uGrid;          // cell width, cell height, cells across, cells up
uniform float uExag, uBase;
float groundZ(vec2 p) {
  vec2 g = clamp(p / uGrid.xy, vec2(0.0), uGrid.zw - 0.001);
  ivec2 i = ivec2(g); vec2 f = g - vec2(i);
  float h00 = texelFetch(uH, i, 0).r, h10 = texelFetch(uH, i + ivec2(1, 0), 0).r, h01 = texelFetch(uH, i + ivec2(0, 1), 0).r, h11 = texelFetch(uH, i + ivec2(1, 1), 0).r;
  float h = f.x + f.y <= 1.0 ? h00 + (h10 - h00) * f.x + (h01 - h00) * f.y : h11 + (h01 - h11) * (1.0 - f.x) + (h10 - h11) * (1.0 - f.y);
  return (h - uBase) * uExag;
}`;
const FOG = `
uniform vec3 uFog; uniform float uFogD;
float fogAt(float d) { float t = d / uFogD; return 1.0 - exp(-t * t); }`;

const TERRAIN_VS = `#version 300 es
layout(location=0) in vec4 aIJ;      // grid column, grid row, 1 for the bottom edge of the slab's side
uniform mat4 uVP; uniform vec3 uEye; uniform float uBottom;
${GROUND}
out vec3 vRel; out vec2 vXY; out float vSkirt;
void main() {
  vec2 p = aIJ.xy * uGrid.xy;
  float z = (texelFetch(uH, ivec2(aIJ.xy), 0).r - uBase) * uExag;
  if (aIJ.z > 0.5) z = uBottom;
  vSkirt = aIJ.z + aIJ.w; vXY = p; vRel = vec3(p, z) - uEye;
  gl_Position = uVP * vec4(p, z, 1.0);
}`;
const TERRAIN_FS = `#version 300 es
precision highp float;
in vec3 vRel; in vec2 vXY; in float vSkirt;
uniform sampler2D uShade, uHft;
uniform vec2 uSize;
uniform vec3 uGround, uInk, uUnderCol, uRamp[5];
uniform float uRampT[5], uTint, uContour, uAlpha, uUnder;
${FOG}
out vec4 o;
void main() {
  vec2 uv = vec2(vXY.x / uSize.x, 1.0 - vXY.y / uSize.y);
  vec3 col;
  if (vSkirt > 0.001) col = uGround * mix(0.74, 0.5, clamp(vSkirt - 1.0, 0.0, 1.0));
  else {
    vec2 s = texture(uShade, uv).rg;
    float shade = mix(0.45, 1.5, s.r);
    vec3 tint = uRamp[0];
    for (int k = 1; k < 5; k++) tint = mix(tint, uRamp[k], clamp((s.g - uRampT[k - 1]) / max(uRampT[k] - uRampT[k - 1], 1e-5), 0.0, 1.0));
    col = mix(uGround * mix(1.0, shade, 0.5), tint * mix(1.0, shade, 0.72), uTint);
    if (uContour > 0.0) {
      float h = texture(uHft, uv).r, w = max(fwidth(h), 1e-5);
      float l1 = (1.0 - smoothstep(0.5, 1.3, abs(fract(h + 0.5) - 0.5) / w)) * clamp(1.0 - w * 3.2, 0.0, 1.0);
      float l5 = (1.0 - smoothstep(0.9, 1.8, abs(fract(h / 5.0 + 0.5) - 0.5) * 5.0 / w)) * clamp(1.0 - w * 0.64, 0.0, 1.0);
      col = mix(col, uInk, max(l1 * 0.2, l5 * 0.42) * uContour);
    }
  }
  col = mix(col, uFog, fogAt(length(vRel)));
  col = mix(col, uUnderCol, uUnder * 0.86);
  o = vec4(col * uAlpha, uAlpha);
}`;

const LINE_VS = `#version 300 es
layout(location=0) in vec2 aCorner;   // across (-1 or 1), along (0 or 1)
layout(location=1) in vec2 aA;
layout(location=2) in vec2 aB;
layout(location=3) in float aDist;
layout(location=4) in vec4 aS;        // width in tenths of a metre, depth slot at A, depth slot at B, size bucket
uniform mat4 uVP; uniform vec2 uView; uniform vec4 uProj;   // uProj: px per metre at distance 1, near, projection A and B
uniform float uDepth[4], uUnder, uWidthK, uMinPx, uGrow, uBias, uCap, uBucketK;
${GROUND}
${FOG}
out vec2 vQ; out float vLen, vHalf, vAlong, vFog, vPxM;
void main() {
  float za = groundZ(aA) - uDepth[int(aS.y)] * uUnder, zb = groundZ(aB) - uDepth[int(aS.z)] * uUnder;
  vec4 ca = uVP * vec4(aA, za, 1.0), cb = uVP * vec4(aB, zb, 1.0);
  float near = uProj.y;
  if (ca.w < near && cb.w < near) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float ta = 0.0, tb = 1.0;                                   // keep the part in front of the camera
  if (ca.w < near) { ta = (near - ca.w) / (cb.w - ca.w); ca = mix(ca, cb, ta); }
  else if (cb.w < near) { tb = (near - ca.w) / (cb.w - ca.w); cb = mix(ca, cb, tb); }
  vec2 sa = ca.xy / ca.w * uView * 0.5, sb = cb.xy / cb.w * uView * 0.5;
  vec2 d = sb - sa; float len = length(d);
  vec2 t = len > 1e-4 ? d / len : vec2(1.0, 0.0), nrm = vec2(-t.y, t.x);
  bool atB = aCorner.y > 0.5;
  vec4 c = atB ? cb : ca;
  float pxm = uProj.x / c.w;
  float wpx = max(aS.x * 0.1 * uWidthK * pxm, uMinPx * (1.0 + uBucketK * aS.w));
  float halfW = wpx * 0.5 + uGrow, ext = halfW + 1.0, endExt = mix(1.0, ext, uCap);
  vec2 s = (atB ? sb : sa) + nrm * aCorner.x * ext + t * (atB ? endExt : -endExt);
  float w2 = max(c.w - uBias * (1.0 + c.w * 0.004), near * 0.5);          // pull a little toward the eye so paint wins over the ground
  float depth = (uProj.z * -w2 + uProj.w) / w2;
  gl_Position = vec4(s / (uView * 0.5), depth, 1.0);         // w = 1, so everything below is straight in screen space
  vQ = vec2(aCorner.x * ext, atB ? len + endExt : -endExt);
  vLen = len; vHalf = halfW; vPxM = pxm;
  float segM = distance(aA, aB);
  vAlong = aDist + segM * mix(ta, tb, atB ? 1.0 + endExt / max(len, 1e-3) : -endExt / max(len, 1e-3));
  vFog = fogAt(c.w);
}`;
const LINE_FS = `#version 300 es
precision highp float;
in vec2 vQ; in float vLen, vHalf, vAlong, vFog, vPxM;
uniform vec4 uColor; uniform vec3 uFog, uCore;
uniform float uGlow, uDash, uFlow, uTime, uTube, uCap, uFogK;
out vec4 o;
void main() {
  float dy = vQ.y < 0.0 ? -vQ.y : max(vQ.y - vLen, 0.0);
  float dist = uCap > 0.5 ? length(vec2(vQ.x, dy)) : max(abs(vQ.x), dy + vHalf - 0.5);
  float a;
  vec3 col = uColor.rgb;
  if (uGlow > 0.0) { float g = clamp(1.0 - dist / vHalf, 0.0, 1.0); a = g * g * uGlow; }
  else {
    a = clamp(vHalf - dist + 0.5, 0.0, 1.0);
    if (uTube > 0.0) { float c = clamp(vQ.x / vHalf, -1.0, 1.0); col *= mix(1.0, 0.55 + 0.75 * sqrt(1.0 - c * c) - 0.18 * c, uTube); }
    if (uCore.r >= 0.0) col = mix(col, uCore, smoothstep(0.55, 0.25, abs(vQ.x) / vHalf));
  }
  if (uDash > 0.0) {
    float period = uDash * vPxM, m = fract((vAlong - uTime * uFlow) / uDash);
    float on = smoothstep(0.0, 0.06, m) * smoothstep(0.62, 0.56, m);
    a *= mix(1.0, on, clamp((period - 5.0) / 4.0, 0.0, 1.0));
  }
  a *= uColor.a;
  if (a < 0.004) discard;
  col = mix(col, uFog, vFog * uFogK);
  o = vec4(col * a, uGlow > 0.0 ? 0.0 : a);            // glow adds light; everything else paints over
}`;

const BLDG_VS = `#version 300 es
layout(location=0) in vec2 aP;
layout(location=1) in vec3 aBH;      // base ground height (m), this corner's height above the base, the building's full height
layout(location=2) in float aId;
uniform mat4 uVP; uniform vec3 uEye; uniform float uExag, uBase, uRise, uSel[8];
out vec3 vRel; out vec2 vXY; out float vUp; flat out float vTot; flat out float vId; flat out float vSel;
void main() {
  float up = aBH.y > 0.0 ? aBH.y * uRise : aBH.y;
  float z = (aBH.x - uBase) * uExag + up;
  vRel = vec3(aP, z) - uEye; vXY = aP; vUp = up; vTot = aBH.z * uRise; vId = aId;
  float s = 0.0; for (int k = 0; k < 8; k++) if (abs(aId - uSel[k]) < 0.5) s = 1.0;
  vSel = s;
  gl_Position = uVP * vec4(aP, z, 1.0);
}`;
const BLDG_FS = `#version 300 es
precision highp float;
in vec3 vRel; in vec2 vXY; in float vUp; flat in float vTot; flat in float vId; flat in float vSel;
uniform vec3 uWall, uRoof, uSun, uSelCol, uWinCol;
uniform float uAlpha, uWin, uTime, uGhost, uBand, uNear;
uniform vec4 uHole[2];               // windows cut through whatever stands in the way: centre x, y and radius in pixels, then how far from the eye the cut reaches
${FOG}
out vec4 o;
void main() {
  float dist = length(vRel), keep = smoothstep(uNear * 0.45, uNear, dist);      // walls right at the camera melt away rather than fill the screen
  for (int k = 0; k < 2; k++) if (uHole[k].z > 0.5 && vSel < 0.5)
    keep *= 1.0 - (1.0 - smoothstep(0.6, 1.0, distance(gl_FragCoord.xy, uHole[k].xy) / uHole[k].z)) * (1.0 - smoothstep(uHole[k].w * 0.9, uHole[k].w, dist));
  if (keep < 0.999 && keep <= fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;
  vec3 n = normalize(cross(dFdx(vRel), dFdy(vRel))), v = normalize(-vRel);
  if (dot(n, v) < 0.0) n = -n;
  float roof = smoothstep(0.7, 0.9, n.z), lam = dot(n, uSun) * 0.5 + 0.5;       // soft light, so every side of a block reads differently
  vec3 col = mix(uWall * mix(0.7, 1.05, lam) * mix(0.82, 1.0, smoothstep(0.0, 14.0, vUp)), uRoof, roof);
  if (uBand > 0.0 && roof < 0.5) {                           // faint floor lines by day, so height reads at a glance
    float fy = vUp / 3.6, w = fwidth(fy);
    col *= 1.0 - uBand * (1.0 - smoothstep(0.04, 0.05 + w, abs(fract(fy) - 0.5))) * clamp(1.0 - w * 2.2, 0.0, 1.0) * step(vUp, vTot - 1.0);
  }
  if (uWin > 0.0 && roof < 0.5 && vTot > 12.0) {              // lit windows after dark, on taller buildings
    vec2 t = normalize(vec2(-n.y, n.x) + 1e-5);
    vec2 cell = vec2(dot(vXY, t) / 3.4, vUp / 3.8), f = fract(cell), id = floor(cell);
    float px = fwidth(cell.x) + fwidth(cell.y);
    float lit = step(0.58, fract(sin(dot(id + vId * 0.37, vec2(12.9898, 78.233))) * 43758.5453));
    float win = smoothstep(0.14, 0.22, f.x) * smoothstep(0.86, 0.78, f.x) * smoothstep(0.2, 0.3, f.y) * smoothstep(0.82, 0.72, f.y);
    col += uWinCol * lit * win * uWin * clamp(1.0 - px * 1.5, 0.0, 1.0) * step(vUp, vTot - 1.5) * step(1.5, vUp);
  }
  col = mix(col, uSelCol, vSel * (0.6 + 0.12 * sin(uTime * 4.0)));
  col = mix(col, uFog, fogAt(dist));
  float a = uAlpha * mix(1.0, 0.55 + 1.9 * pow(1.0 - abs(dot(n, v)), 2.0), uGhost) + vSel * uGhost * 0.25;
  a = min(a, 1.0);
  o = vec4(col * a, a);
}`;

const POINT_VS = `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aP;       // x, y, kind (0 hydrant, 1 manhole, 2 inlet)
uniform mat4 uVP; uniform vec2 uView; uniform vec4 uProj; uniform float uSizeM, uMinPx, uMaxPx, uBias;
${GROUND}
out vec2 vQ; out float vR; flat out float vKind;
void main() {
  vec4 c = uVP * vec4(aP.xy, groundZ(aP.xy), 1.0);
  if (c.w < uProj.y) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float r = clamp(uSizeM * uProj.x / c.w, uMinPx, uMaxPx);
  vec2 s = c.xy / c.w * uView * 0.5 + (aCorner * 2.0 - 1.0) * (r + 1.5);
  float w2 = max(c.w - uBias * 1.5, uProj.y * 0.5);
  gl_Position = vec4(s / (uView * 0.5), (uProj.z * -w2 + uProj.w) / w2, 1.0);
  vQ = (aCorner * 2.0 - 1.0) * (r + 1.5); vR = r; vKind = aP.z;
}`;
const POINT_FS = `#version 300 es
precision highp float;
in vec2 vQ; in float vR; flat in float vKind;
uniform vec3 uKind[3], uPanel; uniform float uAlpha;
out vec4 o;
void main() {
  float d = vKind > 1.5 ? max(abs(vQ.x), abs(vQ.y)) : length(vQ);
  float edge = clamp(vR - d + 0.5, 0.0, 1.0), ring = clamp(vR * 0.62 - d + 0.5, 0.0, 1.0);
  vec3 c = uKind[int(vKind + 0.5)];
  vec3 col = vKind < 0.5 ? mix(uPanel, c, ring) : mix(c, uPanel, ring);
  float a = edge * uAlpha;
  if (a < 0.01) discard;
  o = vec4(col * a, a);
}`;

const WALL_VS = `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec2 aA;
layout(location=2) in vec2 aB;
uniform mat4 uVP; uniform float uHeight;
${GROUND}
out float vV;
void main() {
  vec2 p = mix(aA, aB, aCorner.y);
  float v = aCorner.x * 0.5 + 0.5;
  vV = v;
  gl_Position = uVP * vec4(p, groundZ(p) + v * uHeight, 1.0);
}`;
const WALL_FS = `#version 300 es
precision highp float;
in float vV; uniform vec4 uColor; out vec4 o;
void main() { float a = (1.0 - vV) * (1.0 - vV) * uColor.a; o = vec4(uColor.rgb * a, a * 0.35); }`;

const SKY_VS = `#version 300 es
layout(location=0) in vec2 aCorner; out float vY;
void main() { vec2 p = vec2(aCorner.x, aCorner.y * 2.0 - 1.0); vY = p.y; gl_Position = vec4(p, 0.0, 1.0); }`;
const SKY_FS = `#version 300 es
precision highp float;
in float vY; uniform vec3 uTop, uLow; uniform float uHorizon; out vec4 o;
void main() { o = vec4(mix(uLow, uTop, smoothstep(0.0, 0.9, vY - uHorizon)), 1.0); }`;

// ---------- engine ----------
export function createEngine(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
  if (!gl) return null;
  const stats = { calls: 0, pieces: 0, tris: 0 };

  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('Shader: ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Program: ' + gl.getProgramInfoLog(p));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, ''); u[name] = gl.getUniformLocation(p, name); }
    return { p, u };
  }
  const P = {
    terrain: program(TERRAIN_VS, TERRAIN_FS), line: program(LINE_VS, LINE_FS), bldg: program(BLDG_VS, BLDG_FS),
    point: program(POINT_VS, POINT_FS), wall: program(WALL_VS, WALL_FS), sky: program(SKY_VS, SKY_FS),
  };
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, 0, 1, 0, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const skyVao = gl.createVertexArray();
  gl.bindVertexArray(skyVao); gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  let G = null;                       // ground: grid sizes, tiles, textures
  const layers = {};                  // line layers by name
  let terrain = null, bldg = null, points = null;

  function tex(unit, internal, w, h, format, type, data, filter, mips) {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : filter);
    if (mips) gl.generateMipmap(gl.TEXTURE_2D);
    return t;
  }

  // The ground. coarse: heights in metres on a (nx+1) by (ny+1) grid, rows from the south.
  // shade: two bytes per fine cell (hillshade, tint position), rows from the north. hft: smoothed heights in feet, rows from the north.
  function setGround(g) {
    G = g;
    const nx = g.nx, ny = g.ny, TC = g.tileCells;
    g.ntx = Math.ceil(nx / TC); g.nty = Math.ceil(ny / TC); g.nTiles = g.ntx * g.nty;
    g.tw = TC * g.cellX; g.th = TC * g.cellY;
    g.texH = tex(0, gl.R32F, nx + 1, ny + 1, gl.RED, gl.FLOAT, g.coarse, gl.NEAREST, false);
    g.texShade = tex(1, gl.RG8, g.gw, g.gh, gl.RG, gl.UNSIGNED_BYTE, g.shade, gl.LINEAR, true);
    g.texHft = tex(2, gl.R16F, g.gw, g.gh, gl.RED, gl.FLOAT, g.hft, gl.LINEAR, false);
    // mesh corners, then the corners of the slab's four sides
    const edge = [];
    for (let i = 0; i <= nx; i++) edge.push([i, 0]);
    for (let j = 1; j <= ny; j++) edge.push([nx, j]);
    for (let i = nx - 1; i >= 0; i--) edge.push([i, ny]);
    for (let j = ny - 1; j >= 1; j--) edge.push([0, j]);
    const nGrid = (nx + 1) * (ny + 1), v = new Int16Array((nGrid + edge.length * 2) * 4);
    for (let j = 0, k = 0; j <= ny; j++) for (let i = 0; i <= nx; i++, k += 4) { v[k] = i; v[k + 1] = j; }
    edge.forEach(([i, j], e) => { const k = (nGrid + e * 2) * 4; v[k] = i; v[k + 1] = j; v[k + 3] = 1; v[k + 4] = i; v[k + 5] = j; v[k + 6] = 1; v[k + 7] = 1; });
    // triangles, tile by tile, then the sides
    const idx = new Uint32Array(nx * ny * 6 + edge.length * 6), start = new Uint32Array(g.nTiles + 1);
    g.zlo = new Float32Array(g.nTiles); g.zhi = new Float32Array(g.nTiles); g.top = new Float32Array(g.nTiles);
    let n = 0;
    for (let ty = 0; ty < g.nty; ty++) for (let tx = 0; tx < g.ntx; tx++) {
      const t = ty * g.ntx + tx; start[t] = n; let lo = Infinity, hi = -Infinity;
      for (let j = ty * TC; j < Math.min(ny, (ty + 1) * TC); j++) for (let i = tx * TC; i < Math.min(nx, (tx + 1) * TC); i++) {
        const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 1, d = c + 1;
        idx[n++] = a; idx[n++] = b; idx[n++] = c; idx[n++] = b; idx[n++] = d; idx[n++] = c;
        const h = g.coarse[a]; if (h < lo) lo = h; if (h > hi) hi = h;
      }
      g.zlo[t] = lo; g.zhi[t] = hi;
    }
    start[g.nTiles] = n;
    const sideStart = n;
    for (let e = 0; e < edge.length; e++) {
      const a = nGrid + e * 2, b = nGrid + ((e + 1) % edge.length) * 2;
      idx[n++] = a; idx[n++] = a + 1; idx[n++] = b; idx[n++] = b; idx[n++] = a + 1; idx[n++] = b + 1;
    }
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.SHORT, false, 8, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    terrain = { vao, start, sideStart, sideCount: edge.length * 6 };
  }
  const tileOf = (x, y) => Math.min(G.nty - 1, Math.max(0, Math.floor(y / G.th))) * G.ntx + Math.min(G.ntx - 1, Math.max(0, Math.floor(x / G.tw)));

  function setLines(name, batch) {
    let L = layers[name];
    if (!L) {
      L = layers[name] = { vao: gl.createVertexArray(), buf: gl.createBuffer() };
      gl.bindVertexArray(L.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, L.buf);
      for (let i = 1; i <= 4; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribDivisor(i, 1); }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, L.buf); gl.bufferData(gl.ARRAY_BUFFER, batch.data, name[0] === '_' ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    L.start = batch.start; L.count = batch.count;
  }
  function pointTo(L, first) {            // WebGL2 has no "start at piece n", so the pointers move instead
    const o = first * REC;
    gl.bindBuffer(gl.ARRAY_BUFFER, L.buf);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, REC, o); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, REC, o + 8);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, REC, o + 16); gl.vertexAttribPointer(4, 4, gl.UNSIGNED_BYTE, false, REC, o + 20);
  }

  // buildings: verts are [x, y, base, up, total, id] per corner; index is triangles; start is the first index of each tile
  function setBuildings(b) {
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, b.verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 8);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 24, 20);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, b.index, gl.STATIC_DRAW);
    bldg = { vao, start: b.start };
    for (let t = 0; t < G.nTiles; t++) G.top[t] = b.top[t];
  }
  // markers: [x, y, kind] per marker, grouped by tile
  function setPoints(p) {
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, p.data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1); gl.vertexAttribDivisor(1, 1);
    points = { vao, buf, start: p.start };
  }

  // which tiles the camera can see: a box-against-frustum test
  let seen = new Uint8Array(0), near2 = new Float32Array(0);
  function cull(cam, S) {
    if (seen.length !== G.nTiles) { seen = new Uint8Array(G.nTiles); near2 = new Float32Array(G.nTiles); }
    const m = cam.vp, pl = [];
    for (const [a, s] of [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]]) pl.push([m[3] + s * m[a], m[7] + s * m[4 + a], m[11] + s * m[8 + a], m[15] + s * m[12 + a]]);
    for (let ty = 0; ty < G.nty; ty++) for (let tx = 0; tx < G.ntx; tx++) {
      const t = ty * G.ntx + tx, x0 = tx * G.tw, x1 = x0 + G.tw, y0 = ty * G.th, y1 = y0 + G.th;
      const z0 = (G.zlo[t] - S.base) * S.exag - S.depthMax - 4, z1 = (G.zhi[t] - S.base) * S.exag + G.top[t] + 6;
      let ok = 1;
      for (const p of pl) if (p[0] * (p[0] > 0 ? x1 : x0) + p[1] * (p[1] > 0 ? y1 : y0) + p[2] * (p[2] > 0 ? z1 : z0) + p[3] < 0) { ok = 0; break; }
      seen[t] = ok;
      const dx = Math.max(x0 - cam.tx, 0, cam.tx - x1), dy = Math.max(y0 - cam.ty, 0, cam.ty - y1);
      near2[t] = dx * dx + dy * dy;
    }
  }
  // draw every run of visible tiles that sit next to each other in the buffer
  function runs(start, reach, draw) {
    const r2 = reach * reach; let from = -1, to = 0;
    for (let t = 0; t <= G.nTiles; t++) {
      const ok = t < G.nTiles && seen[t] && near2[t] <= r2 && start[t + 1] > start[t];
      if (ok) { if (from < 0) from = start[t]; to = start[t + 1]; }
      else if (from >= 0 && (t === G.nTiles || start[t + 1] > start[t])) { draw(from, to - from); from = -1; }
    }
  }

  function groundUniforms(u, S) {
    gl.uniform1i(u.uH, 0); gl.uniform4f(u.uGrid, G.cellX, G.cellY, G.nx, G.ny); gl.uniform1f(u.uExag, S.exag); gl.uniform1f(u.uBase, S.base);
  }
  function fogUniforms(u, S, cam) { gl.uniform3fv(u.uFog, S.c.fog); gl.uniform1f(u.uFogD, cam.fogD); }

  // one pass over a line layer. o: color [r,g,b,a], widthK, minPx, grow, glow, dash, flow, tube, cap, core, bucketK, reach
  function drawLines(name, cam, S, o) {
    const L = layers[name]; if (!L || !L.count) return;
    const u = P.line.u;
    gl.bindVertexArray(L.vao);
    gl.uniform4fv(u.uColor, o.color); gl.uniform1f(u.uWidthK, o.widthK ?? 1); gl.uniform1f(u.uMinPx, (o.minPx ?? 1) * S.dpr); gl.uniform1f(u.uGrow, (o.grow ?? 0) * S.dpr);
    gl.uniform1f(u.uGlow, o.glow ?? 0); gl.uniform1f(u.uDash, o.dash ?? 0); gl.uniform1f(u.uFlow, o.flow ?? 0); gl.uniform1f(u.uTube, o.tube ?? 0);
    gl.uniform1f(u.uCap, o.cap ?? 1); gl.uniform3fv(u.uCore, o.core || [-1, 0, 0]); gl.uniform1f(u.uBucketK, o.bucketK ?? 0); gl.uniform1f(u.uFogK, o.fogK ?? 1);
    gl.uniform1f(u.uBias, o.bias ?? 0.5);
    if (o.glow) gl.blendFunc(gl.ONE, gl.ONE); else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const draw = (first, count) => { pointTo(L, first); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count); stats.calls++; stats.pieces += count; };
    if (name[0] === '_') draw(0, L.count); else runs(L.start, o.reach ?? 1e9, draw);
  }

  function render(cam, S) {
    if (!G || !terrain) return;
    stats.calls = stats.pieces = stats.tris = 0;
    const under = S.under, c = S.c;
    gl.viewport(0, 0, cam.vw, cam.vh);
    gl.clearColor(c.fog[0], c.fog[1], c.fog[2], 1); gl.clearDepth(1);
    gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, G.texH);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, G.texShade);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, G.texHft);
    cull(cam, S);

    // sky
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    gl.useProgram(P.sky.p); gl.bindVertexArray(skyVao);
    gl.uniform3fv(P.sky.u.uTop, c.sky); gl.uniform3fv(P.sky.u.uLow, c.fog); gl.uniform1f(P.sky.u.uHorizon, cam.horizon);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // ground: solid on the surface view, a sheet of dark glass on the underground view
    const glass = under > 0.002;
    gl.useProgram(P.terrain.p);
    let u = P.terrain.u;
    gl.uniformMatrix4fv(u.uVP, false, cam.vp); gl.uniform3fv(u.uEye, cam.eye); groundUniforms(u, S); fogUniforms(u, S, cam);
    gl.uniform1i(u.uShade, 1); gl.uniform1i(u.uHft, 2); gl.uniform2f(u.uSize, G.W, G.H);
    gl.uniform3fv(u.uGround, c.ground); gl.uniform3fv(u.uInk, c.ink); gl.uniform3fv(u.uUnderCol, c.under);
    gl.uniform3fv(u.uRamp, c.ramp); gl.uniform1fv(u.uRampT, c.rampT);
    gl.uniform1f(u.uTint, S.tint); gl.uniform1f(u.uContour, S.contour); gl.uniform1f(u.uUnder, under);
    gl.uniform1f(u.uAlpha, 1 - under * (1 - c.glass)); gl.uniform1f(u.uBottom, S.bottom);
    gl.bindVertexArray(terrain.vao);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
    if (glass) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); gl.disable(gl.DEPTH_TEST); }
    runs(terrain.start, 1e9, (first, count) => { gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, first * 4); stats.calls++; stats.tris += count / 3; });
    if (!glass) gl.drawElements(gl.TRIANGLES, terrain.sideCount, gl.UNSIGNED_INT, terrain.sideStart * 4);

    // paint on the ground: roads, lot lines, pipes, markers
    gl.enable(gl.BLEND); gl.depthMask(false);
    gl.useProgram(P.line.p); u = P.line.u;
    gl.uniformMatrix4fv(u.uVP, false, cam.vp); gl.uniform2f(u.uView, cam.vw, cam.vh); gl.uniform4f(u.uProj, cam.pxPerM, cam.near * 1.02, cam.proj[10], cam.proj[14]);
    groundUniforms(u, S); fogUniforms(u, S, cam);
    gl.uniform1fv(u.uDepth, S.depth); gl.uniform1f(u.uTime, S.time);
    gl.uniform1f(u.uUnder, 0);
    if (S.on.roads) {                                      // always solid paint: see-through roads would show every joint
      const far = Math.min(1, 900 / cam.d);                // casings thin out from far away
      if (!glass) drawLines('roads', cam, S, { color: [...c.casing, far], minPx: 0, grow: 1.1, widthK: 1 });
      drawLines('roads', cam, S, { color: [...c.road, 1], minPx: 1, widthK: 1 });
      if (!glass) drawLines('roadsMajor', cam, S, { color: [...c.casing, 1], minPx: 0, grow: 1.2, widthK: 1 });
      drawLines('roadsMajor', cam, S, { color: [...c.roadMajor, 1], minPx: 1.4, widthK: 1 });
    }
    if (S.on.lots && S.lotAlpha > 0.01) drawLines('lots', cam, S, { color: [...c.ink, c.lot * S.lotAlpha * (1 - under * 0.5)], minPx: 1, widthK: 0.6, cap: 0, reach: S.lotReach });
    gl.uniform1f(u.uUnder, under);
    if (glass) { gl.enable(gl.DEPTH_TEST); }
    const glowK = Math.min(1, Math.max(0.3, 420 / cam.d));     // the glow stays close to the pipe from far away
    for (const k of ['storm', 'sewer', 'water']) {
      if (!S.on[k]) continue;
      const col = c[k], wk = 0.45 + under * 2.6, base = { widthK: wk, minPx: 1.25 + under * 0.5, bucketK: 0.36, tube: under, bias: 0.6 };
      for (const [name, reach, a] of [[k, 1e9, 1], [k + 'Minor', S.minorReach, 0.85]]) {
        if (reach <= 0) continue;
        if (glass) { gl.depthMask(false); drawLines(name, cam, S, { ...base, color: [...col, 1], glow: 0.5 * under * a * glowK, grow: 2 + 6 * glowK, reach, fogK: 0 }); }
        if (glass) gl.depthMask(true);
        drawLines(name, cam, S, { ...base, color: [...col, a], reach, dash: k === 'storm' && under < 0.5 ? 7 : 0, fogK: 1 - under });
      }
      if (glass && S.pointReach > 0) drawLines(k + 'Post', cam, S, { color: [...col, 0.75 * under], widthK: 1, minPx: 1.2, reach: S.pointReach, fogK: 0, cap: 0 });
    }
    gl.depthMask(false);
    if (!glass) { gl.enable(gl.DEPTH_TEST); }

    // markers: hydrants, manholes, inlets
    if (points && S.pointReach > 0) {
      gl.useProgram(P.point.p); const up = P.point.u;
      gl.uniformMatrix4fv(up.uVP, false, cam.vp); gl.uniform2f(up.uView, cam.vw, cam.vh); gl.uniform4f(up.uProj, cam.pxPerM, cam.near * 1.02, cam.proj[10], cam.proj[14]);
      groundUniforms(up, S);
      gl.uniform1f(up.uSizeM, 0.9); gl.uniform1f(up.uMinPx, 3.2 * S.dpr); gl.uniform1f(up.uMaxPx, 9 * S.dpr); gl.uniform1f(up.uBias, 0.8);
      gl.uniform3fv(up.uKind, [...c.water, ...c.sewer, ...c.storm]); gl.uniform3fv(up.uPanel, c.panel); gl.uniform1f(up.uAlpha, S.pointAlpha);
      gl.bindVertexArray(points.vao); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      for (let k = 0; k < 3; k++) {
        if (!S.on[['water', 'sewer', 'storm'][k]]) continue;
        const st = points.start[k];
        runs(st, S.pointReach, (first, count) => {
          gl.bindBuffer(gl.ARRAY_BUFFER, points.buf); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 12, first * 12);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count); stats.calls++;
        });
      }
    }

    // what is selected or pressed: a bright outline, a moving dash on pipes, and a soft wall of light around a lot
    gl.useProgram(P.line.p); u = P.line.u;
    for (const h of S.marks) {
      gl.uniform1f(u.uUnder, h.deep ? under : 0);
      const col = h.color;
      drawLines(h.name, cam, S, { color: [...col, 1], glow: 0.55 * h.strength, grow: 9, widthK: h.widthK, minPx: 3, fogK: 0, bias: 1.2 });
      drawLines(h.name, cam, S, { color: [...col, h.strength], widthK: h.widthK, minPx: h.minPx ?? 3, core: h.core, fogK: 0, bias: 1.2, tube: h.deep ? under : 0 });
      if (h.flow) drawLines(h.name, cam, S, { color: [...c.panel, 0.9 * h.strength], widthK: h.widthK * 0.4, minPx: 1.3, dash: 9, flow: h.flow, fogK: 0, bias: 1.4 });
      if (h.wall) {
        gl.useProgram(P.wall.p); const uw = P.wall.u;
        gl.uniformMatrix4fv(uw.uVP, false, cam.vp); groundUniforms(uw, S); gl.uniform1f(uw.uHeight, h.wall); gl.uniform4f(uw.uColor, col[0], col[1], col[2], 0.55 * h.strength);
        const L = layers[h.name];
        if (L && L.count) { gl.bindVertexArray(L.vao); pointTo(L, 0); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, L.count); stats.calls++; }
        gl.useProgram(P.line.p);
      }
    }

    // buildings: solid above ground, ghosts on the underground view (nearest face only, so they never pile up)
    if (bldg && S.on.buildings && S.rise > 0.001) {
      gl.useProgram(P.bldg.p); u = P.bldg.u;
      gl.uniformMatrix4fv(u.uVP, false, cam.vp); gl.uniform3fv(u.uEye, cam.eye); fogUniforms(u, S, cam);
      gl.uniform1f(u.uExag, S.exag); gl.uniform1f(u.uBase, S.base); gl.uniform1f(u.uRise, S.rise); gl.uniform1fv(u.uSel, S.sel);
      gl.uniform3fv(u.uWall, c.wall); gl.uniform3fv(u.uRoof, c.roof); gl.uniform3fv(u.uSun, [-0.751, -0.25, 0.611]); gl.uniform3fv(u.uSelCol, c.select); gl.uniform3fv(u.uWinCol, c.window);
      gl.uniform1f(u.uWin, c.win * (1 - under)); gl.uniform1f(u.uTime, S.time);
      gl.uniform1f(u.uBand, (c.band || 0) * (1 - under)); gl.uniform1f(u.uNear, cam.d * 0.28); gl.uniform4fv(u.uHole, S.holes);
      const alpha = 1 - under * (1 - c.ghost);
      gl.uniform1f(u.uAlpha, alpha); gl.uniform1f(u.uGhost, under);
      gl.bindVertexArray(bldg.vao); gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
      const draw = () => runs(bldg.start, 1e9, (first, count) => { gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, first * 4); stats.calls++; stats.tris += count / 3; });
      gl.depthMask(true);
      if (glass) { gl.colorMask(false, false, false, false); gl.depthFunc(gl.LESS); draw(); gl.colorMask(true, true, true, true); gl.depthFunc(gl.EQUAL); gl.depthMask(false); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); draw(); gl.depthFunc(gl.LEQUAL); }
      else { gl.disable(gl.BLEND); gl.depthFunc(gl.LESS); draw(); gl.depthFunc(gl.LEQUAL); gl.enable(gl.BLEND); }
      gl.disable(gl.CULL_FACE);
    }
    gl.depthMask(true);
  }

  return { gl, stats, setGround, setLines, setBuildings, setPoints, render, tileOf, get ground() { return G; }, lost: () => gl.isContextLost() };
}
