'use strict';
// The 4D world: terrain, an infinite grid of 4D objects, a spinning showcase tesseract
// and the orbs to collect. Everything here is mirrored in GLSL by shaders.js, so what you
// collide with is exactly what you see.
//
// Axes: X, Z, W are horizontal, Y is vertical. The ground is a 3D hypersurface
// y = h(x, z, w); objects live in cells of a grid over the horizontal space (x, z, w).

const WORLD = (() => {
  const CELL = 16;          // cell size in meters, along x, z and w
  const HALF = CELL / 2;
  const MARGIN = 0.75;      // every object stays this far inside its cell
  const EMPTY_ABOVE = 0.62; // fraction of cells that hold an object
  const OBJ_YMAX = 18;      // no object reaches higher than this
  const ORB_R = 0.6;        // orb (hypersphere) radius
  const ORB_COUNT = 12;
  const SPIN_HALF = 1.3;    // half-size of the showcase tesseract
  const SUN = V4.normalize([0.4, 0.75, 0.3, 0.45]); // the sun has a W component too

  const r6 = (x) => Math.round(x * 1e6) / 1e6;

  // Terrain: a sum of sines along directions of the horizontal 3D space. Cheap, smooth,
  // and bit-for-bit the same formula in JS and GLSL.
  const TERRAIN = [
    [2.6, 0.045, [1, 0.3, 0.5], 0.7],
    [1.7, 0.07, [-0.4, 1, 0.6], 2.1],
    [1.1, 0.12, [0.7, -0.5, 1], 4.0],
    [0.55, 0.23, [1, 0.9, -0.8], 1.3],
    [0.3, 0.41, [-0.6, 0.4, -1], 5.2],
    [0.18, 0.73, [0.2, -1, 0.5], 3.3],
  ].map(([a, freq, dir, phase]) => {
    const l = Math.hypot(dir[0], dir[1], dir[2]);
    return { a: r6(a), k: dir.map((c) => r6((c / l) * freq)), p: r6(phase) };
  });
  // Steepest possible slope, so the shader can turn the height field into a safe distance.
  const SLOPE = TERRAIN.reduce((s, t) => s + t.a * Math.hypot(t.k[0], t.k[1], t.k[2]), 0);
  const TERRAIN_K = r6(0.95 / Math.sqrt(1 + SLOPE * SLOPE));

  function terrainHeight(x, z, w) {
    let h = 0;
    for (const t of TERRAIN) h += t.a * Math.sin(t.k[0] * x + t.k[1] * z + t.k[2] * w + t.p);
    return h;
  }

  // ---- Cell objects -------------------------------------------------------------------
  const TYPE_NAMES = ['tesseract', 'glome', 'pillar', 'duocylinder', 'spheritorus', 'torisphere', 'tiger'];
  const cellCache = new Map();

  function cellObject(ix, iz, iw) {
    const key = ix + ',' + iz + ',' + iw;
    let o = cellCache.get(key);
    if (o === undefined) {
      if (cellCache.size > 20000) cellCache.clear();
      o = buildCell(ix, iz, iw);
      cellCache.set(key, o);
    }
    return o;
  }

  // Must match loadCell() in shaders.js line for line.
  function buildCell(ix, iz, iw) {
    if (ix === 0 && iz === 0 && iw === 0) return null; // the spawn cell stays clear
    const ux = ix >>> 0, uz = iz >>> 0, uw = iw >>> 0;
    const h = (ox, oz, ow) => pcg3d((ux + ox) >>> 0, (uz + oz) >>> 0, (uw + ow) >>> 0);
    const h1 = h(0, 0, 0), h2 = h(101, 211, 307), h3 = h(401, 503, 601);
    const h4 = h(701, 809, 907), h5 = h(1009, 1103, 1201);
    const a = h1.map(hashToFloat), b = h2.map(hashToFloat), c = h3.map(hashToFloat);
    const d = h4.map(hashToFloat), e = h5.map(hashToFloat);
    if (a[0] > EMPTY_ABOVE) return null;

    const type = (h1[1] >>> 8) % 7;
    const s = a[2];
    let P, ext, yoff; // shape parameters, horizontal extent, height of center above ground
    switch (type) {
      case 0: { // tesseract resting on the ground
        const hs = 1.0 + 1.3 * s;
        P = [hs, hs, hs, hs]; ext = hs * 1.7320508; yoff = hs - 0.25; break;
      }
      case 1: { // glome (hypersphere), half buried like a boulder
        const r = 1.2 + 1.6 * s;
        P = [r, 0, 0, 0]; ext = r; yoff = 0.55 * r; break;
      }
      case 2: { // pillar: a 3-ball (horizontal) times a vertical segment
        const r = 0.5 + 0.7 * s, hh = 2.5 + 3.0 * d[0];
        P = [r, hh, 0, 0]; ext = r; yoff = hh - 0.5; break;
      }
      case 3: { // duocylinder: disk in the XY plane times disk in the ZW plane
        const r1 = 1.0 + 1.0 * s, r2 = 1.0 + 1.2 * d[0];
        P = [r1, r2, 0, 0]; ext = Math.sqrt(r1 * r1 + r2 * r2); yoff = r1 - 0.2; break;
      }
      case 4: { // spheritorus: a 2-sphere in the horizontal space, thickened by a circle
        const R = 1.5 + 1.2 * s, r = 0.35 + 0.35 * d[0];
        P = [R, r, 0, 0]; ext = R + r; yoff = r + 0.8 * d[1]; break;
      }
      case 5: { // torisphere: a circle thickened by a 3-ball
        const R = 1.5 + 1.2 * s, r = 0.4 + 0.4 * d[0];
        P = [R, r, 0, 0]; ext = R + r; yoff = r + 0.5; break;
      }
      default: { // tiger: floating, freely rotated in all six planes
        const R1 = 1.2 + 0.8 * s, R2 = 1.2 + 0.8 * d[0], r = 0.3 + 0.2 * d[1];
        P = [R1, R2, r, 0]; ext = Math.sqrt((R1 + r) * (R1 + r) + (R2 + r) * (R2 + r)); yoff = 4.5; break;
      }
    }
    const range = HALF - ext - MARGIN;
    const hx = ix * CELL + (b[0] * 2 - 1) * range;
    const hz = iz * CELL + (b[1] * 2 - 1) * range;
    const hw = iw * CELL + (b[2] * 2 - 1) * range;
    const ang = (u) => { const t = u * 6.2831853; return [Math.cos(t), Math.sin(t)]; };
    // Rotations in the horizontal planes keep "up" up; only tigers also tilt.
    const R = [ang(c[0]), ang(c[1]), ang(c[2])];
    if (type === 6) R.push(ang(e[0]), ang(e[1]), ang(e[2]));
    return {
      type, name: TYPE_NAMES[type], P, ext, R, tint: d[2],
      center: [hx, terrainHeight(hx, hz, hw) + yoff, hz, hw],
    };
  }

  function toObjectSpace(v, o) {
    let q = ROT.ZW(v, o.R[2][0], o.R[2][1]);
    q = ROT.XW(q, o.R[1][0], o.R[1][1]);
    q = ROT.XZ(q, o.R[0][0], o.R[0][1]);
    if (o.type === 6) {
      q = ROT.YW(q, o.R[5][0], o.R[5][1]);
      q = ROT.YZ(q, o.R[4][0], o.R[4][1]);
      q = ROT.XY(q, o.R[3][0], o.R[3][1]);
    }
    return q;
  }

  // "Rounded intersection" used by the capped shapes: length(max(d, 0)) + min(max(d), 0).
  const capped = (dx, dy) =>
    Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0);

  function sdBox4(q, b) {
    const dx = Math.abs(q[0]) - b, dy = Math.abs(q[1]) - b;
    const dz = Math.abs(q[2]) - b, dw = Math.abs(q[3]) - b;
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0), Math.max(dz, 0), Math.max(dw, 0))
      + Math.min(Math.max(dx, dy, dz, dw), 0);
  }

  function sdObject(p, o) {
    const q = toObjectSpace(V4.sub(p, o.center), o);
    const P = o.P;
    switch (o.type) {
      case 0: return sdBox4(q, P[0]);
      case 1: return V4.length(q) - P[0];
      case 2: return capped(Math.hypot(q[0], q[2], q[3]) - P[0], Math.abs(q[1]) - P[1]);
      case 3: return capped(Math.hypot(q[0], q[1]) - P[0], Math.hypot(q[2], q[3]) - P[1]);
      case 4: return Math.hypot(Math.hypot(q[0], q[2], q[3]) - P[0], q[1]) - P[1];
      case 5: return Math.hypot(Math.hypot(q[0], q[2]) - P[0], q[1], q[3]) - P[1];
      default: return Math.hypot(Math.hypot(q[0], q[1]) - P[0], Math.hypot(q[2], q[3]) - P[1]) - P[2];
    }
  }

  // ---- Showcase tesseract: floats over the spawn point, turning in a double rotation ----
  const SPIN_C = [0, terrainHeight(0, 0, 0) + 3.4, 0, 0];

  function spinMatrix(t) { // world -> object rotation at time t (seconds)
    return mul4(mul4(planeRotation(0, 1, 0.31 * t), planeRotation(2, 3, 0.53 * t)), planeRotation(0, 3, 0.11 * t));
  }

  // Distance to the nearest object (cells + showcase), exact within `reach` of p.
  function objectsSDF(p, spinM, reach = 0.6) {
    let d = Infinity;
    const lo = (v) => Math.floor((v - reach + HALF) / CELL);
    const hi = (v) => Math.floor((v + reach + HALF) / CELL);
    for (let ix = lo(p[0]); ix <= hi(p[0]); ix++)
      for (let iz = lo(p[2]); iz <= hi(p[2]); iz++)
        for (let iw = lo(p[3]); iw <= hi(p[3]); iw++) {
          const o = cellObject(ix, iz, iw);
          if (o) d = Math.min(d, sdObject(p, o));
        }
    if (spinM) d = Math.min(d, sdBox4(apply4(spinM, V4.sub(p, SPIN_C)), SPIN_HALF));
    return d;
  }

  function objectsGradient(p, spinM, reach) {
    const e = 1e-3, g = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      const a = p.slice(), b = p.slice();
      a[i] += e; b[i] -= e;
      g[i] = objectsSDF(a, spinM, reach) - objectsSDF(b, spinM, reach);
    }
    return V4.normalize(g);
  }

  // ---- Orbs -----------------------------------------------------------------------------
  function makeOrbs(seed) {
    const rng = mulberry32(seed);
    const spin0 = spinMatrix(0);
    const orbs = [];
    const tryPlace = (x, z, w) => {
      const p = [x, terrainHeight(x, z, w) + 1.4, z, w];
      if (objectsSDF(p, spin0, 1.6) < 1.5) return;
      if (orbs.some((o) => V4.length(V4.sub(o, p)) < 4)) return;
      orbs.push(p);
    };
    if (seed === 1) {
      // A gentle start: one orb in your slice, one a little ana, one a little kata.
      tryPlace(3.5, 6, 0);
      tryPlace(-4, 6.5, 1.5);
      tryPlace(5.5, 1.5, -2.5);
    }
    let guard = 0;
    while (orbs.length < ORB_COUNT && guard++ < 5000) {
      let dx, dz, dw, l;
      do {
        dx = rng() * 2 - 1; dz = rng() * 2 - 1; dw = rng() * 2 - 1;
        l = Math.hypot(dx, dz, dw);
      } while (l > 1 || l < 0.2);
      const r = 8 + rng() * 32;
      tryPlace((dx / l) * r, (dz / l) * r, (dw / l) * r);
    }
    return orbs;
  }

  return {
    CELL, HALF, MARGIN, EMPTY_ABOVE, OBJ_YMAX, ORB_R, ORB_COUNT, SPIN_HALF, SPIN_C, SUN,
    TERRAIN, TERRAIN_K, TYPE_NAMES,
    terrainHeight, cellObject, sdObject, objectsSDF, objectsGradient, spinMatrix, makeOrbs,
  };
})();
