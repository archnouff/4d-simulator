'use strict';
// 4D vector helpers, plane rotations and the integer hash shared with the shader.
// Vectors are plain arrays [x, y, z, w]. Y is the vertical axis; X, Z, W are horizontal.

const V4 = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2], a[3] - b[3]],
  scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s, a[3] * s],
  addScaled: (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s, a[3] + b[3] * s],
  lin2: (a, ca, b, cb) => [
    a[0] * ca + b[0] * cb, a[1] * ca + b[1] * cb, a[2] * ca + b[2] * cb, a[3] * ca + b[3] * cb,
  ],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3],
  length: (a) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2] + a[3] * a[3]),
  normalize(a) {
    const l = V4.length(a);
    return l > 1e-12 ? V4.scale(a, 1 / l) : [0, 0, 0, 0];
  },
};

// Rotate the pair (a, b) by angle t inside the plane they span: a turns toward b.
// This is the only kind of rotation there is in 4D: it happens in a plane, and the
// plane perpendicular to it stays fixed.
function rotatePair(a, b, t) {
  const c = Math.cos(t), s = Math.sin(t);
  return [V4.lin2(a, c, b, s), V4.lin2(a, -s, b, c)];
}

// Gram-Schmidt: keeps a frame orthonormal despite floating point drift.
function orthonormalize(vectors) {
  const out = [];
  for (const v of vectors) {
    let u = v.slice();
    for (const o of out) u = V4.addScaled(u, o, -V4.dot(u, o));
    out.push(V4.normalize(u));
  }
  return out;
}

// Row-major 4x4 matrices, used for the spinning showcase tesseract.
function identity4() {
  return [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
}

function planeRotation(i, j, t) {
  const m = identity4();
  const c = Math.cos(t), s = Math.sin(t);
  m[i][i] = c; m[j][j] = c; m[i][j] = -s; m[j][i] = s;
  return m;
}

function mul4(a, b) {
  const m = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++)
      m[r][c] = a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c] + a[r][3] * b[3][c];
  return m;
}

function apply4(m, v) {
  return m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2] + r[3] * v[3]);
}

// Column-major Float32Array for gl.uniformMatrix4fv.
function toGLMatrix(m) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = m[r][c];
  return out;
}

// Plane rotations applied directly to a vector. The shader has the same six functions
// (rXZ, rXW, ...) so the physics and the picture agree. Plane (i, j): i turns toward j.
const ROT = {
  XZ: (q, c, s) => [c * q[0] - s * q[2], q[1], s * q[0] + c * q[2], q[3]],
  XW: (q, c, s) => [c * q[0] - s * q[3], q[1], q[2], s * q[0] + c * q[3]],
  ZW: (q, c, s) => [q[0], q[1], c * q[2] - s * q[3], s * q[2] + c * q[3]],
  XY: (q, c, s) => [c * q[0] - s * q[1], s * q[0] + c * q[1], q[2], q[3]],
  YZ: (q, c, s) => [q[0], c * q[1] - s * q[2], s * q[1] + c * q[2], q[3]],
  YW: (q, c, s) => [q[0], c * q[1] - s * q[3], q[2], s * q[1] + c * q[3]],
};

// PCG-style 3D integer hash. The GLSL version in shaders.js must stay identical:
// it decides which object lives in which cell of the infinite world.
function pcg3d(x, y, z) {
  x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
  y = (Math.imul(y, 1664525) + 1013904223) >>> 0;
  z = (Math.imul(z, 1664525) + 1013904223) >>> 0;
  x = (x + Math.imul(y, z)) >>> 0;
  y = (y + Math.imul(z, x)) >>> 0;
  z = (z + Math.imul(x, y)) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  y = (y ^ (y >>> 16)) >>> 0;
  z = (z ^ (z >>> 16)) >>> 0;
  x = (x + Math.imul(y, z)) >>> 0;
  y = (y + Math.imul(z, x)) >>> 0;
  z = (z + Math.imul(x, y)) >>> 0;
  return [x, y, z];
}

// Same conversion as the shader's u2f(): 24 bits, so it is exact in float32 too.
const hashToFloat = (u) => (u >>> 8) / 16777216;

// Small seeded RNG for things placed once (orbs).
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
