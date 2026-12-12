'use strict';
// WebGL2 wrapper: compiles the generated shaders and draws one full-screen triangle.
// The canvas renders below screen resolution (`scale`) and the browser upscales it.

class Renderer {
  constructor(canvas, sources) {
    const gl = canvas.getContext('webgl2', {
      antialias: false, alpha: false, depth: false, stencil: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.canvas = canvas;
    this.program = Renderer.link(gl, sources.vs, sources.fs);
    this.vao = gl.createVertexArray();
    this.scale = 0.75;
    this.u = {};
    for (const name of ['uRes', 'uPos', 'uRight', 'uUp', 'uFwd', 'uAna', 'uTan', 'uTime', 'uSun',
      'uOrb', 'uOrbMask', 'uSpinM', 'uSpinC', 'uFlags', 'uGhostStep', 'uZero']) {
      this.u[name] = gl.getUniformLocation(this.program, name);
    }
  }

  static compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      const numbered = src.split('\n').map((l, i) => String(i + 1).padStart(4) + '  ' + l).join('\n');
      throw new Error('Shader compile error:\n' + log + '\n' + numbered);
    }
    return sh;
  }

  static link(gl, vsSrc, fsSrc) {
    const p = gl.createProgram();
    gl.attachShader(p, Renderer.compile(gl, gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, Renderer.compile(gl, gl.FRAGMENT_SHADER, fsSrc));
    const t0 = performance.now();
    gl.linkProgram(p);
    const ok = gl.getProgramParameter(p, gl.LINK_STATUS);
    console.info(`Shader linked in ${Math.round(performance.now() - t0)} ms`);
    if (!ok) {
      const log = gl.getProgramInfoLog(p) || '(empty log: the driver probably gave up on a shader too large to compile)';
      throw new Error('Shader link error:\n' + log);
    }
    return p;
  }

  resize() {
    const c = this.canvas;
    const w = Math.max(1, Math.round(c.clientWidth * this.scale));
    const h = Math.max(1, Math.round(c.clientHeight * this.scale));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  }

  // view: { pos, right, up, fwd, ana, tanHalfFov }, scene: { time, orbs, orbMask, spinM, ghosts, shadows }
  render(view, scene) {
    const gl = this.gl, u = this.u;
    this.resize();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);
    gl.uniform2f(u.uRes, this.canvas.width, this.canvas.height);
    gl.uniform4fv(u.uPos, view.pos);
    gl.uniform4fv(u.uRight, view.right);
    gl.uniform4fv(u.uUp, view.up);
    gl.uniform4fv(u.uFwd, view.fwd);
    gl.uniform4fv(u.uAna, view.ana);
    gl.uniform1f(u.uTan, view.tanHalfFov);
    gl.uniform1f(u.uTime, scene.time);
    gl.uniform4fv(u.uSun, WORLD.SUN);
    const orbData = new Float32Array(4 * WORLD.ORB_COUNT);
    scene.orbs.forEach((o, i) => orbData.set(o, 4 * i));
    gl.uniform4fv(u.uOrb, orbData);
    gl.uniform1i(u.uOrbMask, scene.orbMask);
    gl.uniformMatrix4fv(u.uSpinM, false, toGLMatrix(scene.spinM));
    gl.uniform4fv(u.uSpinC, WORLD.SPIN_C);
    gl.uniform1i(u.uFlags, (scene.ghosts ? 1 : 0) | (scene.shadows ? 2 : 0));
    gl.uniform1f(u.uGhostStep, 1.0);
    gl.uniform1i(u.uZero, 0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
