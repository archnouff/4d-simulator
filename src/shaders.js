'use strict';
// Builds the GLSL program. The fragment shader ray marches the 4D world. In slice mode it
// only follows rays that lie in the player's 3D slice (spanned by right, up and forward):
// that is what a 4D pinhole camera with a 2D sensor sees. In retina mode it fills the 3D
// retina of a real 4D eye (see eye.js). Terrain constants are inlined from WORLD so the
// shader and the physics share one description of the world.

const FULLSCREEN_VS = `#version 300 es
void main() {
  // One triangle that covers the whole viewport.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

function buildShaders(W) {
  const f = (x) => Number(x).toFixed(6);
  const terrainExpr = W.TERRAIN
    .map((t) => `${f(t.a)} * sin(dot(vec3(${f(t.k[0])}, ${f(t.k[1])}, ${f(t.k[2])}), q) + ${f(t.p)})`)
    .join('\n       + ');

  const vs = FULLSCREEN_VS;

  const fs = `#version 300 es
precision highp float;
precision highp int;

uniform int uMode;      // 0 = slice view, 1 = retina atlas of the 4D eye
uniform vec2 uRes;      // viewport size in pixels (retina mode: N x N, one sheet)
uniform vec2 uOrigin;   // lower-left corner of the viewport, for insets
uniform int uRetN;      // retina mode: voxels per side
uniform int uRetCols;   // retina mode: sheets per row of the atlas
uniform vec3 uJitter;   // retina mode: where inside its voxel each ray goes this frame
uniform vec4 uPos;      // eye position
uniform vec4 uRight;    // camera basis: these three span the visible slice
uniform vec4 uUp;
uniform vec4 uFwd;
uniform vec4 uAna;      // normal of the slice (the direction you cannot see)
uniform float uTan;     // tan(vertical fov / 2)
uniform float uTime;
uniform vec4 uSun;
uniform vec4 uOrb[${W.ORB_COUNT}];
uniform int uOrbMask;   // bit i set = orb i still there
uniform mat4 uSpinM;    // world -> object rotation of the showcase tesseract
uniform vec4 uSpinC;
uniform int uFlags;     // 1 = ghosts, 2 = shadows
uniform float uGhostStep;
// Always 0. Loops start at uZero so the compiler cannot unroll them: on Windows, ANGLE
// compiles to HLSL, and unrolling plus inlining every call site makes the shader explode.
// For the same reason each heavy function (map, cellSDF, shading) has very few call sites.
uniform int uZero;

layout(location = 0) out vec4 fragColor;
// Retina mode only: 1 / (1 + depth) of what each voxel sees, depth measured along fwd; 0 for
// sky. The eye's running average uses it to follow the eye as it moves.
layout(location = 1) out float fragNear;

const float CELL = ${f(W.CELL)};
const float HALF = ${f(W.HALF)};
const float MARGIN = ${f(W.MARGIN)};
const float EMPTY_ABOVE = ${f(W.EMPTY_ABOVE)};
const float OBJ_YMAX = ${f(W.OBJ_YMAX)};
const float TERRAIN_K = ${f(W.TERRAIN_K)};
const float ORB_R = ${f(W.ORB_R)};
const float SPIN_HALF = ${f(W.SPIN_HALF)};
const float TMAX = 260.0;

// Same colors as the playground: X purple, Y teal, Z blue, W coral.
const vec3 AXIS_COL[4] = vec3[](vec3(0.498, 0.467, 0.867), vec3(0.114, 0.620, 0.459),
                                vec3(0.216, 0.541, 0.867), vec3(0.847, 0.353, 0.188));
const vec3 TYPE_COL[7] = vec3[](
  vec3(0.80, 0.80, 0.80),   // tesseract (colored per cell instead)
  vec3(0.62, 0.64, 0.70),   // glome
  vec3(0.86, 0.83, 0.76),   // pillar
  vec3(0.25, 0.66, 0.60),   // duocylinder
  vec3(0.86, 0.46, 0.62),   // spheritorus
  vec3(0.92, 0.68, 0.30),   // torisphere
  vec3(0.58, 0.48, 0.92));  // tiger
const vec3 ANA_COL = vec3(1.0, 0.50, 0.15);
const vec3 KATA_COL = vec3(0.20, 0.55, 1.0);

// ---- Hash (identical to pcg3d in math4.js) ---------------------------------------------
uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 u2f(uvec3 h) { return vec3(h >> 8u) * (1.0 / 16777216.0); }

// ---- Terrain: y = h(x, z, w) ------------------------------------------------------------
float terrainH(vec3 q) {
  return ${terrainExpr};
}
float sdTerrain(vec4 p) { return (p.y - terrainH(p.xzw)) * TERRAIN_K; }

// ---- Plane rotations (i turns toward j), same as ROT in math4.js -----------------------
vec4 rXZ(vec4 q, vec2 r) { return vec4(r.x * q.x - r.y * q.z, q.y, r.y * q.x + r.x * q.z, q.w); }
vec4 rXW(vec4 q, vec2 r) { return vec4(r.x * q.x - r.y * q.w, q.y, q.z, r.y * q.x + r.x * q.w); }
vec4 rZW(vec4 q, vec2 r) { return vec4(q.x, q.y, r.x * q.z - r.y * q.w, r.y * q.z + r.x * q.w); }
vec4 rXY(vec4 q, vec2 r) { return vec4(r.x * q.x - r.y * q.y, r.y * q.x + r.x * q.y, q.z, q.w); }
vec4 rYZ(vec4 q, vec2 r) { return vec4(q.x, r.x * q.y - r.y * q.z, r.y * q.y + r.x * q.z, q.w); }
vec4 rYW(vec4 q, vec2 r) { return vec4(q.x, r.x * q.y - r.y * q.w, q.z, r.y * q.y + r.x * q.w); }

// ---- Cell objects (identical to buildCell in world.js) ---------------------------------
ivec3 gId = ivec3(2147483647);
bool gHas = false;
int gType = 0;
vec4 gC = vec4(0.0);
vec4 gP = vec4(0.0);
vec2 gR1, gR2, gR3, gR4, gR5, gR6;
float gTint = 0.0;

vec2 ang(float u) { float t = u * 6.2831853; return vec2(cos(t), sin(t)); }

void loadCell(ivec3 id) {
  if (id == gId) return;
  gId = id;
  gHas = false;
  if (id == ivec3(0)) return;
  uvec3 u = uvec3(id);
  uvec3 h1 = pcg3d(u);
  vec3 a = u2f(h1);
  if (a.x > EMPTY_ABOVE) return;
  vec3 b = u2f(pcg3d(u + uvec3(101u, 211u, 307u)));
  vec3 c = u2f(pcg3d(u + uvec3(401u, 503u, 601u)));
  vec3 d = u2f(pcg3d(u + uvec3(701u, 809u, 907u)));
  vec3 e = u2f(pcg3d(u + uvec3(1009u, 1103u, 1201u)));
  gHas = true;
  gType = int((h1.y >> 8u) % 7u);
  float s = a.z;
  float ext, yoff;
  if (gType == 0) {
    float hs = 1.0 + 1.3 * s;
    gP = vec4(hs); ext = hs * 1.7320508; yoff = hs - 0.25;
  } else if (gType == 1) {
    float r = 1.2 + 1.6 * s;
    gP = vec4(r, 0.0, 0.0, 0.0); ext = r; yoff = 0.55 * r;
  } else if (gType == 2) {
    float r = 0.5 + 0.7 * s, hh = 2.5 + 3.0 * d.x;
    gP = vec4(r, hh, 0.0, 0.0); ext = r; yoff = hh - 0.5;
  } else if (gType == 3) {
    float r1 = 1.0 + 1.0 * s, r2 = 1.0 + 1.2 * d.x;
    gP = vec4(r1, r2, 0.0, 0.0); ext = sqrt(r1 * r1 + r2 * r2); yoff = r1 - 0.2;
  } else if (gType == 4) {
    float R = 1.5 + 1.2 * s, r = 0.35 + 0.35 * d.x;
    gP = vec4(R, r, 0.0, 0.0); ext = R + r; yoff = r + 0.8 * d.y;
  } else if (gType == 5) {
    float R = 1.5 + 1.2 * s, r = 0.4 + 0.4 * d.x;
    gP = vec4(R, r, 0.0, 0.0); ext = R + r; yoff = r + 0.5;
  } else {
    float R1 = 1.2 + 0.8 * s, R2 = 1.2 + 0.8 * d.x, r = 0.3 + 0.2 * d.y;
    gP = vec4(R1, R2, r, 0.0); ext = sqrt((R1 + r) * (R1 + r) + (R2 + r) * (R2 + r)); yoff = 4.5;
  }
  vec3 hc = vec3(id) * CELL + (b * 2.0 - 1.0) * (HALF - ext - MARGIN);   // (x, z, w)
  gC = vec4(hc.x, terrainH(hc) + yoff, hc.y, hc.z);
  gR1 = ang(c.x); gR2 = ang(c.y); gR3 = ang(c.z);
  if (gType == 6) { gR4 = ang(e.x); gR5 = ang(e.y); gR6 = ang(e.z); }
  gTint = d.z;
}

vec4 toCellSpace(vec4 v) {
  vec4 q = rXZ(rXW(rZW(v, gR3), gR2), gR1);
  if (gType == 6) q = rXY(rYZ(rYW(q, gR6), gR5), gR4);
  return q;
}

float sdBox4(vec4 q, vec4 b) {
  vec4 d = abs(q) - b;
  return length(max(d, 0.0)) + min(max(max(d.x, d.y), max(d.z, d.w)), 0.0);
}
float capped(vec2 d) { return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0); }

// Distance to the object of the cell containing p. lim bounds the distance to every other
// cell's object (they all keep MARGIN inside their own cell), so the march never skips one.
float cellSDF(vec4 p, out float lim) {
  vec3 h = p.xzw;
  ivec3 id = ivec3(floor((h + HALF) / CELL));
  vec3 bd = HALF - abs(h - vec3(id) * CELL);
  lim = max(min(bd.x, min(bd.y, bd.z)) + MARGIN - 0.05, p.y - OBJ_YMAX);
  loadCell(id);
  if (!gHas) return 1e9;
  vec4 q = toCellSpace(p - gC);
  if (gType == 0) return sdBox4(q, gP);
  if (gType == 1) return length(q) - gP.x;
  if (gType == 2) return capped(vec2(length(q.xzw) - gP.x, abs(q.y) - gP.y));
  if (gType == 3) return capped(vec2(length(q.xy) - gP.x, length(q.zw) - gP.y));
  if (gType == 4) return length(vec2(length(q.xzw) - gP.x, q.y)) - gP.y;
  if (gType == 5) return length(vec3(length(q.xz) - gP.x, q.y, q.w)) - gP.y;
  return length(vec2(length(q.xy) - gP.x, length(q.zw) - gP.y)) - gP.z;
}

// ---- Whole scene (terrain + cell objects); orbs and the showcase are analytic ----------
float gLim = 1e9;
float map(vec4 p, out float mat) {
  float d = sdTerrain(p);
  mat = 0.0;
  float lim;
  float c = cellSDF(p, lim);
  gLim = lim;
  if (c < d) { d = c; mat = 1.0; }
  return d;
}

// 4D gradient by central differences: 8 samples, one call site.
vec4 calcNormal(vec4 p, float t) {
  float e = 0.0015 + 0.0005 * t, m;
  vec4 n = vec4(0.0);
  for (int i = uZero; i < 8; i++) {
    vec4 dir = vec4(equal(ivec4(i >> 1), ivec4(0, 1, 2, 3))) * ((i & 1) == 0 ? 1.0 : -1.0);
    n += dir * map(p + dir * e, m);
  }
  return normalize(n);
}

// Ray / tesseract (4D slab test) for the showcase. Returns entry t or -1.
float boxHit(vec4 ro, vec4 rd, out vec4 nObj) {
  vec4 o = uSpinM * (ro - uSpinC);
  vec4 d = uSpinM * rd;
  d = mix(d, vec4(1e-7), lessThan(abs(d), vec4(1e-7)));
  vec4 inv = 1.0 / d;
  vec4 t1 = (-SPIN_HALF - o) * inv, t2 = (SPIN_HALF - o) * inv;
  vec4 tn = min(t1, t2), tf = max(t1, t2);
  float tN = max(max(tn.x, tn.y), max(tn.z, tn.w));
  float tF = min(min(tf.x, tf.y), min(tf.z, tf.w));
  nObj = vec4(0.0);
  if (tF < max(tN, 0.0)) return -1.0;
  if (tN == tn.x) nObj.x = -sign(d.x);
  else if (tN == tn.y) nObj.y = -sign(d.y);
  else if (tN == tn.z) nObj.z = -sign(d.z);
  else nObj.w = -sign(d.w);
  return tN;
}

// Ray / hypersphere for the orbs. Returns the nearest t (1e9 if none).
float orbHit(vec4 ro, vec4 rd, out int idx) {
  float best = 1e9;
  idx = 0;
  for (int i = uZero; i < ${W.ORB_COUNT}; i++) {
    if ((uOrbMask & (1 << i)) == 0) continue;
    vec4 oc = ro - uOrb[i];
    float b = dot(oc, rd);
    float h = b * b - dot(oc, oc) + ORB_R * ORB_R;
    if (h > 0.0) {
      float t = -b - sqrt(h);
      if (t > 0.0 && t < best) { best = t; idx = i; }
    }
  }
  return best;
}

// 4D soft shadows: the sun has a W component, so objects you cannot see (ana of you)
// can cast shadows into your slice.
float softShadow(vec4 ro, vec4 rd) {
  vec4 nb;
  if (boxHit(ro, rd, nb) > 0.0) return 0.0;
  float res = 1.0, t = 0.06, m;
  for (int i = uZero; i < 48; i++) {
    float d = map(ro + rd * t, m);
    res = min(res, 10.0 * d / t);
    if (res < 0.02) break;
    t += clamp(min(d, gLim), 0.06, 2.5);
    if (t > 60.0) break;
  }
  return clamp(res, 0.0, 1.0);
}

vec3 skyColor(vec4 rd) {
  vec3 col = mix(vec3(0.55, 0.68, 0.85), vec3(0.18, 0.36, 0.72), smoothstep(0.0, 0.7, rd.y));
  col = mix(col, vec3(0.45, 0.47, 0.50), smoothstep(0.0, -0.4, rd.y));
  float s = max(dot(rd, uSun), 0.0);
  col += vec3(1.0, 0.80, 0.55) * (0.35 * pow(s, 6.0) + 6.0 * pow(s, 600.0));
  return col;
}

// Anti-aliased grid line; fw = meters covered by one pixel at this point. On screen a line
// thinner than a pixel fades instead of widening. In the retina it keeps full strength:
// there the lines become sheets, and they are part of the structure we want to show.
float lineMask(float c, float spacing, float width, float fw) {
  float f = abs(fract(c / spacing + 0.5) - 0.5) * spacing;
  float w = max(width, 0.5 * fw);
  float cover = uMode == 1 ? 1.0 : min(1.0, width / w);
  return (1.0 - smoothstep(w, w + fw, f)) * cover * smoothstep(1.5, 5.0, spacing / fw);
}
float gridAxis(float c, float fw) {
  return max(lineMask(c, 2.0, 0.03, fw) * 0.55, lineMask(c, 10.0, 0.07, fw));
}

// The ground carries a grid of the three horizontal axes: X lines purple, Z lines blue,
// W lines coral. How they cross the slice tells you how your slice sits in the world.
float gGrid = 0.0;   // grid coverage of the last terrain point shaded (for the retina)
vec3 terrainColor(vec4 p, vec4 n, float t, vec4 rd) {
  vec3 grass = mix(vec3(0.20, 0.36, 0.15), vec3(0.46, 0.52, 0.24), smoothstep(-6.0, 6.0, p.y));
  vec3 c = mix(vec3(0.47, 0.43, 0.38), grass, smoothstep(0.80, 0.95, n.y));
  vec4 ns = n;
  vec3 g = vec3(1.0), vis = vec3(1.0);
  if (uMode == 0) {
    // How fast each coordinate changes inside the slice. When the slice is parallel to the
    // x = const planes (ana along X), x is constant on screen and its lines must fade out,
    // otherwise standing on one would paint the whole ground. The retina sees every
    // direction, so there all three families always show.
    ns = n - uAna * dot(n, uAna);
    vec3 an = vec3(uAna.x, uAna.z, uAna.w);
    g = sqrt(max(vec3(0.0), 1.0 - an * an));
    vis = smoothstep(0.08, 0.25, g);
  }
  float fw = t * 2.0 * uTan / uRes.y / max(abs(dot(normalize(ns + 1e-6), rd)), 0.2);
  vec3 m = vec3(gridAxis(p.x, fw * max(g.x, 0.02)) * vis.x,
                gridAxis(p.z, fw * max(g.y, 0.02)) * vis.y,
                gridAxis(p.w, fw * max(g.z, 0.02)) * vis.z);
  gGrid = max(m.x, max(m.y, m.z));
  c = mix(c, AXIS_COL[0] * 1.25, m.x * 0.65);
  c = mix(c, AXIS_COL[2] * 1.25, m.y * 0.65);
  c = mix(c, AXIS_COL[3] * 1.25, m.z * 0.75);
  return c;
}

int dominantAxis(vec4 q) {
  int ax = 0; float m = q.x;
  if (q.y > m) { m = q.y; ax = 1; }
  if (q.z > m) { m = q.z; ax = 2; }
  if (q.w > m) { ax = 3; }
  return ax;
}

vec3 cellColor(vec4 p) {
  if (gType == 0) return mix(AXIS_COL[dominantAxis(abs(toCellSpace(p - gC)))], vec3(0.8), 0.3);
  return TYPE_COL[gType] * (0.82 + 0.36 * gTint);
}

vec3 shadeSurface(vec3 albedo, vec4 p, vec4 n, vec4 rd) {
  vec3 base = pow(albedo, vec3(2.2));
  float dif = max(dot(n, uSun), 0.0);
  float sh = 1.0;
  if ((uFlags & 2) != 0 && dif > 0.0) sh = softShadow(p + n * 0.04, uSun);
  float skyL = 0.55 + 0.45 * n.y;
  vec3 col = base * (vec3(1.10, 1.00, 0.86) * 1.7 * dif * sh + vec3(0.32, 0.42, 0.58) * 0.75 * skyL + 0.04);
  vec4 hv = normalize(uSun - rd);
  col += vec3(1.0, 0.95, 0.85) * pow(max(dot(n, hv), 0.0), 48.0) * 0.35 * dif * sh;
  return col;
}

vec3 orbColor(vec4 n, vec4 rd) {
  float f = 1.0 - abs(dot(n, rd));
  return vec3(1.0, 0.72, 0.22) * (0.9 + 1.6 * f * f) * (0.85 + 0.15 * sin(uTime * 4.0));
}

// Ghosts: render the neighbouring slices (offset ana and kata) and tint what they contain.
// Orange = ana of you, blue = kata of you.
vec3 applyGhosts(vec3 col, vec4 ro, vec4 rd, float tHit) {
  float tl = min(tHit, 100.0);
  for (int k = uZero; k < 4; k++) {
    // Far slices first (+2, -2), then the near ones (+1, -1), which end up on top.
    float off = (k < 2 ? 2.0 : 1.0) * ((k & 1) == 0 ? 1.0 : -1.0) * uGhostStep;
    vec4 o = ro + uAna * off;
    float tg = 1e9, lim, t = 0.0;
    int kind = 0;
    for (int i = uZero; i < 64; i++) {
      float d = cellSDF(o + rd * t, lim);
      if (t == 0.0 && d < 0.05) break;   // this slice starts inside an object: skip it
      if (d < 0.002 * t + 0.003) { tg = t; kind = 1; break; }
      t += min(d, lim);
      if (t > tl) break;
    }
    int oi;
    float to = orbHit(o, rd, oi);
    if (to < tg) { tg = to; kind = 2; }
    vec4 nb;
    float tb = boxHit(o, rd, nb);
    if (tb > 0.0 && tb < tg) { tg = tb; kind = 3; }
    if (kind == 0 || tg > tHit - 0.05) continue;

    vec4 pg = o + rd * tg;
    vec4 n = vec4(0.0);
    if (kind == 1) {
      // Gradient inside the slice only (enough for a rim effect), one call site.
      float e = 0.004 + 0.002 * tg;
      for (int j = uZero; j < 6; j++) {
        vec4 dir = j < 2 ? uRight : (j < 4 ? uUp : uFwd);
        float s = (j & 1) == 0 ? 1.0 : -1.0;
        n += dir * (s * cellSDF(pg + dir * (s * e), lim));
      }
    } else if (kind == 2) {
      n = pg - uOrb[oi];
    } else {
      n = transpose(uSpinM) * nb;
    }
    n -= uAna * dot(n, uAna);
    float rim = 1.0 - abs(dot(normalize(n + 1e-6), rd));
    float a = (k >= 2 ? 0.6 : 0.34) * (0.40 + 0.60 * rim * rim) * exp(-tg * 0.015);
    if (kind == 2) a = min(1.0, a * 1.6);
    col = mix(col, off > 0.0 ? ANA_COL : KATA_COL, a);
  }
  return col;
}

vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }

void main() {
  vec4 rd;
  if (uMode == 1) {
    // Retina atlas: tile k holds sheet k. Voxel (u, v, s) in [-1, 1]^3 looks along
    // fwd + tan * (u right + v up + s ana): sheet s is a slice tilted toward ana, and the
    // middle sheet (s = 0) is the slice view.
    ivec2 fc = ivec2(gl_FragCoord.xy);
    ivec2 tile = fc / uRetN;
    int k = tile.y * uRetCols + tile.x;
    if (k >= uRetN) { fragColor = vec4(0.0); fragNear = 0.0; return; }
    vec2 l = (vec2(fc - tile * uRetN) + 0.5 + uJitter.xy) / float(uRetN) * 2.0 - 1.0;
    float s = (float(k) + 0.5 + uJitter.z) / float(uRetN) * 2.0 - 1.0;
    rd = normalize(uFwd + uTan * (l.x * uRight + l.y * uUp + s * uAna));
  } else {
    vec2 uv = ((gl_FragCoord.xy - uOrigin) * 2.0 - uRes) / uRes.y;
    rd = normalize(uFwd + uv.x * uTan * uRight + uv.y * uTan * uUp);
  }
  vec4 ro = uPos;

  float t = 0.02, m = 0.0, mat = -1.0;
  for (int i = uZero; i < 180; i++) {
    float d = map(ro + rd * t, m);
    if (d < 0.0004 * t + 0.0015) { mat = m; break; }
    t += min(d, gLim);
    if (t > TMAX) break;
  }
  float tHit = mat >= 0.0 ? t : TMAX;
  int what = mat < 0.0 ? -1 : int(mat + 0.5);   // -1 sky, 0 terrain, 1 object, 2 orb, 3 showcase

  int oi;
  float to = orbHit(ro, rd, oi);
  if (to < tHit) { tHit = to; what = 2; }
  vec4 nb;
  float tb = boxHit(ro, rd, nb);
  if (tb > 0.0 && tb < tHit) { tHit = tb; what = 3; }

  vec3 sky = skyColor(rd);
  vec3 col = sky;
  if (what >= 0) {
    vec4 p = ro + rd * tHit;
    if (what == 2) {
      col = orbColor((p - uOrb[oi]) / ORB_R, rd);
    } else {
      vec4 n;
      vec3 alb;
      if (what == 3) {
        n = transpose(uSpinM) * nb;
        alb = AXIS_COL[dominantAxis(abs(uSpinM * (p - uSpinC)))];
      } else {
        // calcNormal leaves the cell cache on the hit object (it sits well inside its
        // cell), so cellColor can read it. Shading moves the cache, so pick colors first.
        n = calcNormal(p, tHit);
        alb = what == 0 ? terrainColor(p, n, tHit, rd) : cellColor(p);
      }
      col = shadeSurface(alb, p, n, rd);
    }
    if (uMode == 0) col = mix(col, sky, 1.0 - exp(-tHit * 0.006));
  }
  if (uMode == 1) {
    // Retina voxel: its colour, and in alpha the square root of its opacity per voxel, in
    // two bands so the edge pass can tell them apart: [0, 0.5) ground, [0.5, 1] objects.
    // Sky is empty, the ground is faint apart from its grid lines, and opacity fades with
    // distance instead of fog.
    float a = 0.0;
    if (what == 0) a = 0.5 * sqrt((0.004 + 0.14 * gGrid * gGrid) * exp(-tHit * 0.03));
    else if (what > 0) a = 0.5 + 0.5 * sqrt(what == 2 ? 0.65 : 0.015 * exp(-tHit * 0.008));
    fragColor = vec4(pow(aces(col), vec3(1.0 / 2.2)), a);
    fragNear = what >= 0 ? 1.0 / (1.0 + tHit * dot(rd, uFwd)) : 0.0;
    return;
  }
  if ((uFlags & 1) != 0) col = applyGhosts(col, ro, rd, tHit);
  fragColor = vec4(pow(aces(col), vec3(1.0 / 2.2)), 1.0);
}`;

  return { vs, fs };
}
