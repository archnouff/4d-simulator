'use strict';
// The 4D eye: what a 4D pinhole camera actually records.
//
// A 4D camera's sensor is 3D. Retina voxel (u, v, s) in [-1, 1]^3 sees along
//     fwd + tan(fov / 2) * (u * right + v * up + s * ana)
// so the retina is a stack of sheets, each one a slice tilted toward ana by atan(s * tan).
// Its middle sheet (s = 0) is exactly the slice view. A 3D image can't go on a 2D screen
// as it is, so we do what a 3D creature does with any 3D object: look at it from outside.
//   1. The main shader, in retina mode, fills an atlas of N sheets of N x N voxels, and a
//      second one with the depth of what each voxel sees. Each frame the rays go through a
//      different point of their voxel.
//   2. An edge pass makes silhouettes and boundaries between surfaces stand out, and
//      leaves the inside of each region faint.
//   3. A running average over frames turns those point samples into a smoothly filtered
//      retina, which removes the voxel staircase on slanted surfaces (temporal anti-aliasing).
//      Last frame's average is moved to where things are now first, using those depths, so
//      it stays smooth while you turn and walk.
//   4. A volume renderer draws the retina as a translucent cube that slowly rocks, so its
//      depth reads. Blue end: kata. Orange end: ana. White square: the middle sheet.

const EYE_CLASSIFY_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uSrc;   // raw retina atlas: rgb colour, a = material band + sqrt(opacity)
uniform int uN;
uniform int uCols;
uniform int uZero;
out vec4 fragColor;

vec4 voxel(ivec3 v) {
  v = clamp(v, ivec3(0), ivec3(uN - 1));
  ivec2 tile = ivec2(v.z % uCols, v.z / uCols);
  return texelFetch(uSrc, tile * uN + v.xy, 0);
}

// Raw alpha -> (material: 0 sky, 1 ground, 2 object; sqrt of the opacity per voxel).
vec2 decode(float a) {
  if (a <= 0.0) return vec2(0.0);
  return a < 0.499 ? vec2(1.0, 2.0 * a) : vec2(2.0, 2.0 * a - 1.0);
}

void main() {
  ivec2 fc = ivec2(gl_FragCoord.xy);
  ivec2 tile = fc / uN;
  int k = tile.y * uCols + tile.x;
  if (k >= uN) { fragColor = vec4(0.0); return; }
  ivec3 v = ivec3(fc - tile * uN, k);
  vec4 c = voxel(v);
  vec2 m0 = decode(c.a);
  float edge = 0.0, nw = 0.0;
  vec3 nrgb = vec3(0.0);
  for (int i = uZero; i < 12; i++) {   // the neighbours 1 and 2 voxels away along each axis
    int r = 1 + i / 6, j = i % 6;
    ivec3 o = ivec3(equal(ivec3(j >> 1), ivec3(0, 1, 2))) * ((j & 1) == 0 ? r : -r);
    vec4 n = voxel(v + o);
    vec2 mn = decode(n.a);
    if (r == 1 && mn.x > 0.0) { nrgb += n.rgb; nw += 1.0; }
    edge = max(edge, (mn.x != m0.x ? 0.6 : 0.0) + length(n.rgb - c.rgb));
  }
  if (m0.x == 0.0) {
    // Empty voxel: borrow the neighbours' colour, so filtering doesn't fringe silhouettes.
    fragColor = vec4(nw > 0.0 ? nrgb / nw : c.rgb, 0.0);
    return;
  }
  // Objects get a denser shell where they meet something else: their silhouette, or the
  // boundary between two cells of different colour, which is how a tesseract's 3D image
  // shows the cells it is made of. The ground stays as it is. The shell is two voxels
  // thick: a one-voxel shell is too thin for the volume renderer's interpolation, and
  // shows faint bands on slanted faces even once anti-aliased.
  float sigma = m0.y * m0.y;
  if (m0.x == 2.0) sigma += 0.21 * smoothstep(0.25, 0.8, edge) * clamp(sigma / 0.004, 0.0, 1.0);
  fragColor = vec4(c.rgb, sqrt(min(sigma, 1.0)));
}`;

const EYE_ACCUM_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uCur;   // this frame's classified retina: rgb, sqrt(opacity)
uniform sampler2D uRaw;   // this frame's raw retina, for its material bands
uniform sampler2D uNear;  // this frame's depth per voxel, as 1 / (1 + depth); 0 for sky
uniform sampler2D uHist;  // the running average up to last frame, same layout as uCur
uniform int uN;
uniform int uCols;
uniform vec2 uAtlas;      // atlas size in texels
uniform mat4 uReproj;     // this frame's retina coordinates -> last frame's (homogeneous),
uniform vec4 uMove;       // plus this over the depth: the eye's own step since last frame
uniform vec4 uStep;       // that step in this frame's (right, up, ana, fwd)
uniform float uTan;       // tan(fov / 2)
uniform float uAlpha;     // least weight of this frame in the average
uniform vec3 uJitter;     // where this frame's rays went inside their voxels, in voxels
uniform int uZero;
out vec4 fragColor;

ivec2 texel(ivec3 v) {
  v = clamp(v, ivec3(0), ivec3(uN - 1));
  return ivec2(v.z % uCols, v.z / uCols) * uN + v.xy;
}
// 1 / depth of what voxel v sees, depth along fwd; 0 for sky.
float invDepthAt(ivec3 v) {
  float m = texelFetch(uNear, texel(v), 0).r;
  return m / max(1.0 - m, 1e-3);
}
// One sheet of the history, bilinear inside its own tile only.
vec4 histSheet(vec2 xy, int k) {
  vec2 tile = vec2(float(k % uCols), float(k / uCols)) * float(uN);
  return textureLod(uHist, (tile + clamp(xy, vec2(0.5), vec2(float(uN) - 0.5))) / uAtlas, 0.0);
}
// The history at p (in voxels), with a Catmull-Rom spline along each axis. Linear
// interpolation would blur a little at every frame, and that builds up. In each sheet the
// middle two taps of each axis share one bilinear fetch: 9 fetches a sheet, 4 sheets.
vec4 history(vec3 p) {
  vec3 s = p - 0.5, i0 = floor(s), f = s - i0;
  vec3 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec3 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec3 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec3 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1.xy + w2.xy;
  vec2 a = i0.xy - 0.5, m = i0.xy + 0.5 + w2.xy / w12, b = i0.xy + 2.5;   // where the taps go
  vec4 acc = vec4(0.0);
  for (int dz = uZero; dz < 4; dz++) {
    int k = clamp(int(i0.z) - 1 + dz, 0, uN - 1);
    float wz = dz == 0 ? w0.z : (dz == 1 ? w1.z : (dz == 2 ? w2.z : w3.z));
    vec4 r0 = histSheet(vec2(a.x, a.y), k) * w0.x + histSheet(vec2(m.x, a.y), k) * w12.x + histSheet(vec2(b.x, a.y), k) * w3.x;
    vec4 r1 = histSheet(vec2(a.x, m.y), k) * w0.x + histSheet(vec2(m.x, m.y), k) * w12.x + histSheet(vec2(b.x, m.y), k) * w3.x;
    vec4 r2 = histSheet(vec2(a.x, b.y), k) * w0.x + histSheet(vec2(m.x, b.y), k) * w12.x + histSheet(vec2(b.x, b.y), k) * w3.x;
    acc += wz * (r0 * w0.y + r1 * w12.y + r2 * w3.y);
  }
  return acc;
}

void main() {
  ivec2 fc = ivec2(gl_FragCoord.xy);
  ivec2 tile = fc / uN;
  int k = tile.y * uCols + tile.x;
  if (k >= uN) { fragColor = vec4(0.0); return; }
  ivec3 v = ivec3(fc - tile * uN, k);

  // This frame's estimate for the voxel: the 27 samples around it, each weighted by a
  // Gaussian (sigma 0.5 voxel) of its actual distance to the voxel's centre, jitter included.
  // Averaged over frames, that's a Gaussian pre-filter. Averaging only the voxel's own
  // samples (a one-voxel box) leaves thin slanted shells stepping with the grid once the
  // volume renderer interpolates them: faint bands, a few voxels apart. Opacities are
  // averaged as such (they're stored as square roots), colours weighted by opacity.
  vec4 lo = vec4(1e9), hi = vec4(-1e9);
  vec3 rgb = vec3(0.0);
  float sig = 0.0, wsig = 0.0, wrgb = 0.0;
  float idMin = 1e9, idMax = 0.0;   // and the range of their inverse depths
  for (int i = uZero; i < 27; i++) {
    ivec3 o = ivec3(i % 3, (i / 3) % 3, i / 9) - 1;
    vec4 n = texelFetch(uCur, texel(v + o), 0);
    float id = invDepthAt(v + o);
    idMin = min(idMin, id);
    idMax = max(idMax, id);
    lo = min(lo, n);
    hi = max(hi, n);
    vec3 d = vec3(o) + uJitter;
    float w = exp(-2.0 * dot(d, d)), s = n.a * n.a;
    sig += w * s;
    wsig += w;
    rgb += w * (s + 1e-4) * n.rgb;
    wrgb += w * (s + 1e-4);
  }
  vec4 c = vec4(rgb / wrgb, sqrt(sig / wsig));
  if (uAlpha >= 1.0) { fragColor = c; return; }

  // How far away what this voxel sees is: 1 / depth, depth along fwd. On a flat surface
  // that varies linearly across the retina, so the voxel's own sample is moved to its centre
  // along the local slope (all 27 samples share this frame's offset). Where the neighbourhood
  // spans two surfaces, the nearest wins, so a silhouette moves with its object rather than
  // with what is behind it.
  float invDepth = idMax;
  if (idMin > 0.0 && idMax < 1.15 * idMin) {
    ivec3 x = ivec3(1, 0, 0), y = ivec3(0, 1, 0), z = ivec3(0, 0, 1);
    vec3 slope = 0.5 * vec3(invDepthAt(v + x) - invDepthAt(v - x), invDepthAt(v + y) - invDepthAt(v - y),
                            invDepthAt(v + z) - invDepthAt(v - z));
    invDepth = invDepthAt(v) - dot(slope, uJitter);
  }

  // Where that was on last frame's retina. Turning needs no depth: the eye turns about its
  // own position, so near and far shift alike. A step shifts near things more, by uMove
  // over their depth.
  vec3 q = (vec3(v) + 0.5) / float(uN) * 2.0 - 1.0;   // this voxel's retina coordinates
  vec4 pq = uReproj * vec4(q, 1.0) + uMove * invDepth;
  vec3 p = (pq.xyz / pq.w * 0.5 + 0.5) * float(uN);   // in voxels
  if (pq.w <= 0.0 || any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(float(uN))))) {
    fragColor = c;   // it was off the retina
    return;
  }

  // Keep only history this frame's neighbourhood could have produced. What moved or
  // changed is then forgotten instead of leaving a trail.
  vec4 h = clamp(history(p), lo, hi);

  // How much this frame counts. Resampling still blurs a little, so a voxel whose content
  // slid far keeps less history. And the ground's grid lines are drawn at least half a voxel
  // wide (see lineMask in the main shader), so they are wider in the world the farther away
  // they are. As you walk, older frames show them at the wrong width. So the ground keeps
  // less history the faster its distance changes: 16 x the relative change per frame keeps
  // the width error to a few percent at any speed.
  float alpha = max(uAlpha, 1.0 - exp(-0.2 * length(p - (vec3(v) + 0.5))));
  float raw = texelFetch(uRaw, texel(v), 0).a;
  if (raw > 0.0 && raw < 0.499) {
    vec4 D = vec4(uTan * q, 1.0);   // the voxel's ray, in (right, up, ana, fwd)
    alpha = max(alpha, min(1.0, 16.0 * abs(dot(uStep, D)) * invDepth / dot(D, D)));
  }

  // Blend, again averaging opacities and weighting colours by opacity.
  float sh = h.a * h.a, sc = c.a * c.a;
  float wh = (1.0 - alpha) * (sh + 1e-4), wc = alpha * (sc + 1e-4);
  fragColor = vec4((h.rgb * wh + c.rgb * wc) / (wh + wc), sqrt(mix(sh, sc, alpha)));
}`;

const EYE_VOLUME_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uVol;   // classified retina atlas
uniform int uN;
uniform int uCols;
uniform vec2 uAtlas;      // atlas size in texels
uniform vec2 uOrigin;     // viewport, in pixels
uniform vec2 uSize;
uniform vec3 uCamPos;     // the viewer, in retina coordinates (the retina is the cube [-1, 1]^3)
uniform mat3 uCamRot;     // the viewer's right, up and forward
uniform float uCamTan;
uniform float uBgAlpha;
uniform int uZero;
out vec4 fragColor;

const vec3 ANA_COL = vec3(1.0, 0.50, 0.15);
const vec3 KATA_COL = vec3(0.20, 0.55, 1.0);
const vec2 SQ[4] = vec2[](vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(1.0, 1.0), vec2(-1.0, 1.0));
const float STEP = 0.8;   // march step, in voxels

// One sheet, bilinear inside its own tile only.
vec4 sheet(vec2 xy, int k) {
  vec2 tile = vec2(float(k % uCols), float(k / uCols)) * float(uN);
  return textureLod(uVol, (tile + clamp(xy, vec2(0.5), vec2(float(uN) - 0.5))) / uAtlas, 0.0);
}
vec4 retina(vec3 q) {
  vec3 v = (q * 0.5 + 0.5) * float(uN);
  float z = v.z - 0.5, k0 = floor(z);
  int ka = clamp(int(k0), 0, uN - 1), kb = clamp(int(k0) + 1, 0, uN - 1);
  return mix(sheet(v.xy, ka), sheet(v.xy, kb), z - k0);
}

// Closest approach of the view ray to segment ab: (distance in pixels, depth, position on ab).
vec3 segment(vec3 ro, vec3 rd, vec3 a, vec3 b, float pix) {
  vec3 ba = b - a, oa = ro - a;
  float bb = dot(ba, ba), br = dot(ba, rd), bo = dot(ba, oa), ra = dot(rd, oa);
  float s = clamp((bo - ra * br) / max(bb - br * br, 1e-6), 0.0, 1.0);
  float t = max(s * br - ra, 1e-3);
  return vec3(length(oa + rd * t - ba * s) / (t * pix), t, s);
}

void main() {
  vec2 p = ((gl_FragCoord.xy - uOrigin) * 2.0 - uSize) / uSize.y;
  vec3 ro = uCamPos;
  vec3 rd = normalize(uCamRot * vec3(p * uCamTan, 1.0));
  float pix = 2.0 * uCamTan / uSize.y;

  // The retina's outline: its 12 edges (those along s run from blue to orange), kept two
  // at most per pixel and composited at their own depth. Then the middle sheet's square,
  // drawn on top so it never gets lost.
  vec4 L1 = vec4(0.0), L2 = vec4(0.0);
  float d1 = 1e9, d2 = 1e9, mid = 0.0;
  for (int i = uZero; i < 16; i++) {
    vec3 a, b;
    int ax = i >> 2;
    if (i < 12) {
      vec2 o = vec2(float(i & 1), float((i >> 1) & 1)) * 2.0 - 1.0;
      a = ax == 0 ? vec3(-1.0, o) : (ax == 1 ? vec3(o.x, -1.0, o.y) : vec3(o, -1.0));
      b = ax == 0 ? vec3(1.0, o) : (ax == 1 ? vec3(o.x, 1.0, o.y) : vec3(o, 1.0));
    } else {
      a = vec3(SQ[i - 12], 0.0);
      b = vec3(SQ[(i - 11) & 3], 0.0);
    }
    vec3 sg = segment(ro, rd, a, b, pix);
    float w = 1.0 - smoothstep(0.55, 1.5, sg.x);
    if (w <= 0.0) continue;
    if (i >= 12) { mid = max(mid, w); continue; }
    vec3 col;
    float k;
    if (ax == 2) { col = mix(KATA_COL, ANA_COL, sg.z); k = 0.95; }
    else { col = vec3(0.62, 0.68, 0.78); k = 0.45; }
    vec4 L = vec4(col, 1.0) * (w * k);
    if (sg.y < d1) { L2 = L1; d2 = d1; L1 = L; d1 = sg.y; }
    else if (sg.y < d2) { L2 = L; d2 = sg.y; }
  }

  // Front-to-back compositing through the cube.
  vec4 acc = vec4(0.0);
  vec3 sd = mix(rd, vec3(1e-6), lessThan(abs(rd), vec3(1e-6)));
  vec3 ta = (-1.0 - ro) / sd, tb = (1.0 - ro) / sd;
  vec3 tn = min(ta, tb), tf = max(ta, tb);
  float t0 = max(max(tn.x, tn.y), max(tn.z, 0.0));
  float t1 = min(min(tf.x, tf.y), tf.z);
  if (t1 > t0) {
    float dt = STEP * 2.0 / float(uN);
    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float t = t0 + dt * jit;
    for (int i = uZero; i < 400; i++) {
      if (t > t1 || acc.a > 0.99) break;
      if (t > d1) { acc += (1.0 - acc.a) * L1; d1 = 1e9; }
      if (t > d2) { acc += (1.0 - acc.a) * L2; d2 = 1e9; }
      vec4 s = retina(ro + rd * t);
      float a = 1.0 - pow(1.0 - min(s.a * s.a, 0.999), STEP);
      acc += (1.0 - acc.a) * vec4(s.rgb * a, a);
      t += dt;
    }
  }
  if (d1 < 1e9) acc += (1.0 - acc.a) * L1;
  if (d2 < 1e9) acc += (1.0 - acc.a) * L2;

  vec3 bg = mix(vec3(0.03, 0.04, 0.07), vec3(0.07, 0.09, 0.14), smoothstep(-1.0, 1.0, p.y));
  vec4 c = acc + (1.0 - acc.a) * vec4(bg * uBgAlpha, uBgAlpha);
  fragColor = mix(c, vec4(1.0, 0.96, 0.86, 1.0), mid * 0.7);
}`;

class EyeView {
  constructor(renderer) {
    const gl = renderer.gl;
    this.gl = gl;
    this.renderer = renderer;
    this.classifyProg = Renderer.link(gl, FULLSCREEN_VS, EYE_CLASSIFY_FS);
    this.accumProg = Renderer.link(gl, FULLSCREEN_VS, EYE_ACCUM_FS);
    this.volumeProg = Renderer.link(gl, FULLSCREEN_VS, EYE_VOLUME_FS);
    const locs = (prog, names) => Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(prog, n)]));
    this.uc = locs(this.classifyProg, ['uSrc', 'uN', 'uCols', 'uZero']);
    this.ua = locs(this.accumProg, ['uCur', 'uRaw', 'uNear', 'uHist', 'uN', 'uCols', 'uAtlas',
      'uReproj', 'uMove', 'uStep', 'uTan', 'uAlpha', 'uJitter', 'uZero']);
    this.uv = locs(this.volumeProg, ['uVol', 'uN', 'uCols', 'uAtlas', 'uOrigin', 'uSize',
      'uCamPos', 'uCamRot', 'uCamTan', 'uBgAlpha', 'uZero']);
    // The running average wants a float history: in 8 bits, small steps toward the target
    // round to nothing. Without float render targets it falls back to 8 bits and a shorter
    // memory.
    this.floatHistory = !!gl.getExtension('EXT_color_buffer_float');
    this.N = 0;
    this.textures = [];
    this.fbos = [];
    this.frame = 0;   // drives the jitter sequence
    this.age = 0;     // frames the history holds, roughly; 0 means no history
    this.prev = null; // the view the history was rendered with
    this.resetOrbit();
  }

  // Forget the history, e.g. when the eye was hidden for a while.
  invalidate() { this.age = 0; }

  // The viewer orbits the retina cube. It rocks slowly by default; the arrow keys take over.
  resetOrbit() {
    this.baseYaw = 30;
    this.basePitch = 18;
    this.rocking = true;
    this.rockT = 0;
    this.yaw = this.baseYaw;
    this.pitch = this.basePitch;
  }

  update(dt, input) {
    const key = (c) => (input.isDown(c) ? 1 : 0);
    const turn = key('ArrowLeft') - key('ArrowRight');
    const tilt = key('ArrowUp') - key('ArrowDown');
    if ((turn || tilt) && this.rocking) {
      this.rocking = false;
      this.baseYaw = this.yaw;
      this.basePitch = this.pitch;
    }
    this.baseYaw += turn * 70 * dt;
    this.basePitch = Math.max(-80, Math.min(80, this.basePitch + tilt * 50 * dt));
    if (this.rocking) this.rockT += dt;
    const r = this.rocking ? 1 : 0;
    this.yaw = this.baseYaw + r * 20 * Math.sin((this.rockT * 2 * Math.PI) / 14);
    this.pitch = this.basePitch + r * 5 * Math.sin((this.rockT * 2 * Math.PI) / 23);
  }

  camera() {
    const D = 5.6, deg = Math.PI / 180;
    const y = this.yaw * deg, p = this.pitch * deg;
    const pos = [D * Math.cos(p) * Math.sin(y), D * Math.sin(p), -D * Math.cos(p) * Math.cos(y)];
    const f = norm3([-pos[0], -pos[1], -pos[2]]);
    const r = norm3(cross3([0, 1, 0], f));
    const u = cross3(f, r);
    return { pos, r, u, f, tan: 0.35 };   // fits the cube from any angle, with a 6% margin
  }

  // The atlases for an N x N x N retina: the raw voxels and their depths (the retina pass
  // writes both), the classified voxels, and two for the running average (read last frame's,
  // write this frame's).
  ensure(N) {
    if (N === this.N) return;
    const gl = this.gl;
    for (const t of this.textures) gl.deleteTexture(t);
    for (const f of this.fbos) gl.deleteFramebuffer(f);
    this.textures = [];
    this.fbos = [];
    this.N = N;
    this.cols = Math.ceil(Math.sqrt(N));
    this.rows = Math.ceil(N / this.cols);
    const w = this.cols * N, h = this.rows * N;
    const tex = (format, filter) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.textures.push(t);
      return t;
    };
    // A framebuffer drawing into these textures, one per shader output, or null if it can't.
    const fbo = (...ts) => {
      const f = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      ts.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
      gl.drawBuffers(ts.map((t, i) => gl.COLOR_ATTACHMENT0 + i));
      this.fbos.push(f);
      return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE ? f : null;
    };
    this.rawTex = tex(gl.RGBA8, gl.NEAREST);
    this.nearTex = tex(gl.R8, gl.NEAREST);
    this.rawFbo = fbo(this.rawTex, this.nearTex);
    this.curTex = tex(gl.RGBA8, gl.NEAREST);
    this.curFbo = fbo(this.curTex);
    if (!this.rawFbo || !this.curFbo) throw new Error('The retina framebuffer is incomplete');
    const pair = (format) => {
      const a = tex(format, gl.LINEAR), b = tex(format, gl.LINEAR);
      const fa = fbo(a), fb = fbo(b);
      return fa && fb ? [[a, fa], [b, fb]] : null;
    };
    let hist = this.floatHistory ? pair(gl.RGBA16F) : null;
    if (!hist) {
      this.floatHistory = false;
      hist = pair(gl.RGBA8);
      if (!hist) throw new Error('The retina framebuffer is incomplete');
    }
    this.hist = hist;
    this.histIdx = 0;
    this.age = 0;
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // Renders the retina and draws it into `rect` (canvas pixels) of the screen.
  render(view, scene, rect, N, bgAlpha) {
    const gl = this.gl;
    this.ensure(N);
    const w = this.cols * N, h = this.rows * N;

    // Where inside its voxel each ray goes this frame: a Halton (2, 3, 5) sequence, so the
    // running average covers the voxel evenly.
    const n = (this.frame++ % 64) + 1;
    const jitter = [halton(n, 2) - 0.5, halton(n, 3) - 0.5, halton(n, 5) - 0.5];
    const fresh = this.age === 0 || !this.prev;
    const reproj = fresh ? IDENTITY4 : reprojection(view, this.prev);
    const move = fresh ? [0, 0, 0, 0] : movement(view, this.prev);
    const d = fresh ? [0, 0, 0, 0] : view.pos.map((x, k) => x - this.prev.pos[k]);
    const step = [view.right, view.up, view.ana, view.fwd].map((b) => V4.dot(d, b));
    // This frame's least weight in the average: an exact mean over the first frames, then a
    // floor. The running average raises it voxel by voxel where things moved.
    const alpha = fresh ? 1 : Math.max(1 / (this.age + 1), this.floatHistory ? 0.08 : 0.2);
    this.age = Math.min(this.age + 1, 1000);
    this.prev = {
      pos: view.pos.slice(), right: view.right.slice(), up: view.up.slice(),
      fwd: view.fwd.slice(), ana: view.ana.slice(), tanHalfFov: view.tanHalfFov,
    };

    // 1. Retina: one 4D ray per voxel.
    this.renderer.drawRetina(this.rawFbo, N, this.cols, this.rows, view, scene, jitter);

    // 2. Edges.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.curFbo);
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.classifyProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.rawTex);
    gl.uniform1i(this.uc.uSrc, 0);
    gl.uniform1i(this.uc.uN, N);
    gl.uniform1i(this.uc.uCols, this.cols);
    gl.uniform1i(this.uc.uZero, 0);
    gl.bindVertexArray(this.renderer.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 3. Running average.
    const [histIn] = this.hist[this.histIdx];
    const [histOut, histFbo] = this.hist[1 - this.histIdx];
    this.histIdx = 1 - this.histIdx;
    gl.bindFramebuffer(gl.FRAMEBUFFER, histFbo);
    gl.useProgram(this.accumProg);
    gl.bindTexture(gl.TEXTURE_2D, this.curTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, histIn);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.nearTex);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.rawTex);
    const ua = this.ua;
    gl.uniform1i(ua.uCur, 0);
    gl.uniform1i(ua.uHist, 1);
    gl.uniform1i(ua.uNear, 2);
    gl.uniform1i(ua.uRaw, 3);
    gl.uniform1i(ua.uN, N);
    gl.uniform1i(ua.uCols, this.cols);
    gl.uniform2f(ua.uAtlas, w, h);
    gl.uniformMatrix4fv(ua.uReproj, false, reproj);
    gl.uniform4fv(ua.uMove, move);
    gl.uniform4fv(ua.uStep, step);
    gl.uniform1f(ua.uTan, view.tanHalfFov);
    gl.uniform1f(ua.uAlpha, alpha);
    gl.uniform3fv(ua.uJitter, jitter);
    gl.uniform1i(ua.uZero, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    for (let unit = 3; unit >= 0; unit--) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }

    // 4. The cube, seen from outside.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(rect.x, rect.y, rect.w, rect.h);
    gl.useProgram(this.volumeProg);
    gl.bindTexture(gl.TEXTURE_2D, histOut);
    const cam = this.camera(), u = this.uv;
    gl.uniform1i(u.uVol, 0);
    gl.uniform1i(u.uN, N);
    gl.uniform1i(u.uCols, this.cols);
    gl.uniform2f(u.uAtlas, w, h);
    gl.uniform2f(u.uOrigin, rect.x, rect.y);
    gl.uniform2f(u.uSize, rect.w, rect.h);
    gl.uniform3fv(u.uCamPos, cam.pos);
    gl.uniformMatrix3fv(u.uCamRot, false, [...cam.r, ...cam.u, ...cam.f]);
    gl.uniform1f(u.uCamTan, cam.tan);
    gl.uniform1f(u.uBgAlpha, bgAlpha);
    gl.uniform1i(u.uZero, 0);
    if (bgAlpha < 1) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  // Where retina point q lands on screen, in CSS pixels, when the view fills `box`.
  project(q, box) {
    const cam = this.camera();
    const d = [q[0] - cam.pos[0], q[1] - cam.pos[1], q[2] - cam.pos[2]];
    const z = dot3(d, cam.f) * cam.tan;
    return [box.left + box.w / 2 + (dot3(d, cam.r) / z) * (box.h / 2),
      box.top + box.h / 2 - (dot3(d, cam.u) / z) * (box.h / 2)];
  }
}

// The reprojection matrix: retina coordinates (u, v, s, 1) under `view` -> homogeneous retina
// coordinates under `prev`. Voxel (u, v, s) looks along fwd + tan * (u right + v up + s ana),
// which last frame's eye saw at its own (right, up, ana) components over tan * fwd.
// Column-major, for uniformMatrix4fv.
function reprojection(view, prev) {
  const t = view.tanHalfFov, tp = prev.tanHalfFov;
  const scaled = (a, k) => a.map((x) => x * k);
  const cols = [scaled(view.right, t), scaled(view.up, t), scaled(view.ana, t), view.fwd];
  const rows = [scaled(prev.right, 1 / tp), scaled(prev.up, 1 / tp), scaled(prev.ana, 1 / tp), prev.fwd];
  const m = new Float32Array(16);
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      m[j * 4 + i] = rows[i][0] * cols[j][0] + rows[i][1] * cols[j][1] + rows[i][2] * cols[j][2] + rows[i][3] * cols[j][3];
    }
  }
  return m;
}
const IDENTITY4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

// The eye's own step since last frame, in the same terms. What voxel (u, v, s) sees, at depth
// z along fwd, is the point pos + z * (fwd + tan * (u right + v up + s ana)). Last frame's eye
// saw it at reprojection * (u, v, s, 1) + movement / z (homogeneous): the step d shows up as
// d's own (right, up, ana) components over tan * fwd, scaled by 1 / z.
function movement(view, prev) {
  const d = view.pos.map((x, k) => x - prev.pos[k]);
  const tp = prev.tanHalfFov;
  return [V4.dot(d, prev.right) / tp, V4.dot(d, prev.up) / tp, V4.dot(d, prev.ana) / tp, V4.dot(d, prev.fwd)];
}

// The i-th element (i >= 1) of the van der Corput sequence in base b: 1/2, 1/4, 3/4, ...
function halton(i, b) {
  let f = 1, r = 0;
  while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); }
  return r;
}

function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm3(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
