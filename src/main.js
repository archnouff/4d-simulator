'use strict';
// Boot, game loop and HUD.

(function main() {
  const $ = (id) => document.getElementById(id);
  const canvas = $('view'), overlay = $('overlay'), errorBox = $('error');

  function fail(err) {
    console.error(err);
    errorBox.textContent = String(err && err.message ? err.message : err);
    errorBox.hidden = false;
    overlay.hidden = true;
  }

  let renderer;
  try {
    renderer = new Renderer(canvas, buildShaders(WORLD));
  } catch (e) {
    fail(e);
    return;
  }

  // The 4D eye is a bonus: if its shaders fail somewhere, the game runs without it.
  let eye = null;
  try {
    eye = new EyeView(renderer);
  } catch (e) {
    console.warn('4D eye view disabled:', e);
  }

  const input = new Input(canvas);
  const player = new Player();
  const EYE_INSET = 0, EYE_MAIN = 1, EYE_OFF = 2;
  const state = {
    seed: 1, orbs: [], mask: 0, collected: 0,
    ghosts: true, shadows: true, showHelp: true, autoScale: true, time: 0, fps: 0,
    eye: eye ? EYE_INSET : EYE_OFF,
  };

  function newOrbs() {
    state.orbs = WORLD.makeOrbs(state.seed);
    state.mask = (1 << state.orbs.length) - 1;
    state.collected = 0;
  }
  newOrbs();

  // ---- Toast -------------------------------------------------------------------------
  let toastTimer = 0;
  function toast(msg, ms = 2200) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }

  // ---- Pointer lock, with a drag-to-look fallback when the browser refuses it --------
  function startDragMode() {
    input.dragLook = true;
    overlay.hidden = true;
    toast('Pointer lock is not available here: hold the left mouse button and drag to look. Esc shows the menu.', 6000);
  }
  let everLocked = false;
  function lockFailed() {
    // Chrome refuses a re-lock requested within about a second of pressing Esc: that is not
    // a reason to give up on pointer lock if it has already worked once.
    if (everLocked) { toast('Click again to resume'); return; }
    if (!input.dragLook) startDragMode();
  }
  function lock() {
    try {
      const r = canvas.requestPointerLock();
      if (r && r.catch) r.catch(lockFailed);
    } catch (e) {
      lockFailed();
    }
  }
  overlay.addEventListener('click', lock);
  canvas.addEventListener('click', () => { if (!input.locked && !input.dragLook) lock(); });
  document.addEventListener('pointerlockchange', () => {
    input.locked = document.pointerLockElement === canvas;
    if (input.locked) everLocked = true;
    overlay.hidden = input.locked || input.dragLook;
    if (!input.locked) { input.down.clear(); input.rmb = false; }
  });
  document.addEventListener('pointerlockerror', lockFailed);
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && input.dragLook) {
      input.dragLook = false;
      input.down.clear();
      overlay.hidden = false;
    }
  });

  // ---- Help, with key names from the user's keyboard layout (AZERTY shows Z Q S D) ----
  const L = {
    KeyW: 'W', KeyA: 'A', KeyS: 'S', KeyD: 'D', KeyQ: 'Q', KeyE: 'E', KeyZ: 'Z', KeyC: 'C',
    KeyR: 'R', KeyF: 'F', KeyG: 'G', KeyB: 'B', KeyV: 'V', KeyO: 'O', KeyH: 'H', KeyI: 'I',
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function renderHelp() {
    const rows = [
      [`${L.KeyW} ${L.KeyA} ${L.KeyS} ${L.KeyD}`, 'Move inside your slice'],
      [`${L.KeyQ} / ${L.KeyE}`, 'Step kata / ana (out of your slice)'],
      ['Space, Shift', 'Jump, sprint'],
      ['Mouse', 'Look around'],
      [`Right-drag, ${L.KeyZ} / ${L.KeyC}`, 'Turn toward kata / ana'],
      [`Wheel, ${L.KeyR} / ${L.KeyF}`, 'Twist the slice around your view'],
      ['Tab', 'Swap to the perpendicular slice'],
      [L.KeyI, '4D eye: inset, full view, off'],
      ['Arrows', 'Turn the 4D eye view'],
      [`${L.KeyG}, ${L.KeyB}, ${L.KeyV}`, 'Ghosts, shadows, fly'],
      [`${L.KeyO}, ${L.KeyH}, [ ]`, 'Reset view, help, resolution'],
    ];
    const html = rows.map(([k, d]) => `<span class="k">${esc(k)}</span><span>${esc(d)}</span>`).join('');
    $('help').innerHTML = `<div class="keys">${html}</div>`;
    $('overlay-help').innerHTML = html;
  }
  renderHelp();
  if (navigator.keyboard && navigator.keyboard.getLayoutMap) {
    navigator.keyboard.getLayoutMap().then((map) => {
      for (const code of Object.keys(L)) {
        const k = map.get(code);
        if (k) L[code] = k.toUpperCase();
      }
      renderHelp();
    }).catch(() => {});
  }

  // ---- Toggles -----------------------------------------------------------------------
  function handleToggles(pressed) {
    if (pressed.has('KeyG')) {
      state.ghosts = !state.ghosts;
      toast(state.ghosts ? 'Ghosts on' : 'Ghosts off');
    }
    if (pressed.has('KeyB')) {
      state.shadows = !state.shadows;
      toast(state.shadows ? 'Shadows on' : 'Shadows off');
    }
    if (pressed.has('KeyV')) {
      player.fly = !player.fly;
      player.vel = [0, 0, 0, 0];
      toast(player.fly ? 'Flying: Space goes up, Ctrl goes down' : 'Walking');
    }
    if (pressed.has('KeyO')) {
      player.resetOrientation();
      if (eye) eye.resetOrbit();
      toast('View aligned with the world axes');
    }
    if (pressed.has('KeyI') && eye) {
      state.eye = (state.eye + 1) % 3;
      applyEyeMode();
      toast(['4D eye in the corner', '4D eye full view, slice view in the corner', '4D eye off'][state.eye]);
    }
    if (pressed.has('KeyH')) {
      state.showHelp = !state.showHelp;
      $('help').hidden = !state.showHelp;
    }
    if (pressed.has('BracketLeft') || pressed.has('BracketRight')) {
      state.autoScale = false;
      const s = renderer.scale + (pressed.has('BracketRight') ? 0.1 : -0.1);
      renderer.scale = Math.max(0.3, Math.min(1.5, Math.round(s * 10) / 10));
      toast(`Resolution ${Math.round(renderer.scale * 100)}%, automatic adjustment off`);
    }
  }

  // ---- Orbs --------------------------------------------------------------------------
  function collectOrbs() {
    const body = V4.add(player.pos, [0, -0.6, 0, 0]);
    for (let i = 0; i < state.orbs.length; i++) {
      if (!(state.mask & (1 << i))) continue;
      if (V4.length(V4.sub(state.orbs[i], body)) > WORLD.ORB_R + 0.75) continue;
      state.mask &= ~(1 << i);
      state.collected++;
      if (state.collected === state.orbs.length) {
        toast(`All ${state.orbs.length} orbs found. A new set is out there.`);
        state.seed++;
        newOrbs();
        return;
      }
      toast(`Orb ${state.collected} of ${state.orbs.length}`);
    }
  }

  function nearestOrb() {
    let best = null, bestD = Infinity;
    state.orbs.forEach((o, i) => {
      if (!(state.mask & (1 << i))) return;
      const d = V4.length(V4.sub(o, player.pos));
      if (d < bestD) { bestD = d; best = o; }
    });
    return best;
  }

  // ---- 4D eye layout -----------------------------------------------------------------
  // The inset sits under the stats line. In inset mode it shows the 4D eye; in full mode
  // the 4D eye fills the screen and the inset shows the slice view.
  let insetCss = { left: 12, top: 56, w: 300, h: 300 };
  function layoutInset() {
    const size = Math.round(Math.max(160, Math.min(innerHeight * 0.4, innerWidth * 0.34, 420)));
    const top = Math.round($('stats').getBoundingClientRect().bottom + 8);
    insetCss = { left: 12, top, w: size, h: size };
    const s = $('eye-frame').style;
    s.left = insetCss.left + 'px';
    s.top = top + 'px';
    s.width = size + 'px';
    s.height = size + 'px';
    $('eye-main-caption').style.top = top + 'px';
  }
  function insetCanvasRect() {
    const sx = canvas.width / canvas.clientWidth, sy = canvas.height / canvas.clientHeight;
    const h = Math.round(insetCss.h * sy);
    return {
      x: Math.round(insetCss.left * sx), y: Math.round(canvas.height - (insetCss.top + insetCss.h) * sy),
      w: Math.round(insetCss.w * sx), h,
    };
  }
  function applyEyeMode() {
    const m = state.eye;
    if (eye) eye.invalidate();   // its history is stale after time away
    $('eye-frame').hidden = m === EYE_OFF;
    $('eye-caption').innerHTML = m === EYE_INSET ? '<b>4D eye</b> · 3D retina' : 'Slice view';
    $('eye-main-caption').hidden = m !== EYE_MAIN;
    $('eye-ana').hidden = $('eye-kata').hidden = m === EYE_OFF;
    $('crosshair').hidden = m === EYE_MAIN;
    layoutInset();
  }
  // "ana" and "kata" at the two ends of one edge of the retina cube.
  function placeEyeLabels(box) {
    const ka = eye.project([1, -1, -1], box), an = eye.project([1, -1, 1], box);
    const dx = an[0] - ka[0], dy = an[1] - ka[1], l = Math.hypot(dx, dy) || 1;
    const ox = (dx / l) * 18, oy = (dy / l) * 18;
    $('eye-ana').style.transform = `translate(${an[0] + ox}px, ${an[1] + oy}px) translate(-50%, -50%)`;
    $('eye-kata').style.transform = `translate(${ka[0] - ox}px, ${ka[1] - oy}px) translate(-50%, -50%)`;
  }
  // Retina resolution follows the render scale, so the automatic adjustment covers it too.
  const retinaN = (base, lo, hi) => Math.max(lo, Math.min(hi, Math.round((base * renderer.scale) / 8) * 8));
  window.addEventListener('resize', layoutInset);

  // ---- HUD ---------------------------------------------------------------------------
  const GAUGE_RANGE = 8; // meters of ana offset shown on each side
  const pct = (m) => (Math.min(1, m / GAUGE_RANGE) * 50).toFixed(2) + '%';
  const ghostReach = 2 + WORLD.ORB_R; // the farthest ghost slice is 2 m away
  $('g-slice').style.left = `calc(50% - ${pct(WORLD.ORB_R)})`;
  $('g-slice').style.width = `calc(2 * ${pct(WORLD.ORB_R)})`;
  $('g-ghost').style.left = `calc(50% - ${pct(ghostReach)})`;
  $('g-ghost').style.width = `calc(2 * ${pct(ghostReach)})`;

  const signed = (v, d = 1) => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d);
  const pad = (s, n) => s.padStart(n);
  const vec3 = (v) => `x ${pad(signed(v[0], 2), 6)}  z ${pad(signed(v[2], 2), 6)}  w ${pad(signed(v[3], 2), 6)}`;

  function updateHud() {
    const o = nearestOrb();
    $('target').hidden = !o;
    if (o) {
      const diff = V4.sub(o, player.pos);
      const ana = V4.dot(diff, player.ana);
      $('t-dist').textContent = V4.length(diff).toFixed(1) + ' m';
      $('t-ahead').textContent = signed(V4.dot(diff, player.fwd));
      $('t-right').textContent = signed(V4.dot(diff, player.right));
      $('t-up').textContent = signed(diff[1]);
      $('t-ana').textContent = signed(ana);
      const x = Math.max(-1, Math.min(1, ana / GAUGE_RANGE));
      $('t-marker').style.left = (50 + 50 * x).toFixed(2) + '%';
      const a = Math.abs(ana);
      $('t-state').textContent = a < WORLD.ORB_R ? 'in your slice' : a < ghostReach ? 'ghost' : '';
    }
    const flags = [state.ghosts ? 'ghosts' : null, state.shadows ? 'shadows' : null, player.fly ? 'flying' : null,
      state.eye !== EYE_OFF ? (eye.N ? `eye ${eye.N}³` : 'eye') : null].filter(Boolean).join(', ');
    $('stats').textContent = `Orbs ${state.collected} / ${state.orbs.length}   |   ${Math.round(state.fps)} fps, `
      + `${Math.round(renderer.scale * 100)}% resolution   |   ${flags || 'no effects'}`;
    const p = player.pos;
    $('frame').textContent =
      `Facing    ${vec3(player.fwd)}\n`
      + `Ana       ${vec3(player.ana)}\n`
      + `Position  x ${pad(p[0].toFixed(1), 6)}  z ${pad(p[2].toFixed(1), 6)}  w ${pad(p[3].toFixed(1), 6)}`;
  }

  // ---- Loop --------------------------------------------------------------------------
  let last = performance.now(), frameTimes = [], fpsTime = 0, hudTime = 0;
  function frame(now) {
    const raw = Math.max(0, (now - last) / 1000);
    last = now;
    const dt = Math.min(0.05, raw);
    state.time += dt;

    const active = input.locked || input.dragLook || input.alwaysOn;
    const f = input.consume();
    if (active) handleToggles(f.pressed);

    const spinM = WORLD.spinMatrix(state.time);
    player.update(dt, active ? input : NO_INPUT, active ? f : EMPTY_FRAME, spinM);
    if (!player.fly && player.pos[1] < WORLD.terrainHeight(player.pos[0], player.pos[2], player.pos[3]) - 20) {
      player.respawn();
    }
    collectOrbs();
    if (eye) eye.update(dt, active ? input : NO_INPUT);

    renderer.resize();
    const view = player.view();
    const scene = {
      time: state.time, orbs: state.orbs, orbMask: state.mask, spinM,
      ghosts: state.ghosts, shadows: state.shadows,
    };
    const full = renderer.fullRect();
    if (state.eye === EYE_INSET) {
      renderer.drawSlice(view, scene, full);
      eye.render(view, scene, insetCanvasRect(), retinaN(64, 40, 96), 0.86);
      placeEyeLabels(insetCss);
    } else if (state.eye === EYE_MAIN) {
      eye.render(view, scene, full, retinaN(112, 48, 128), 1);
      renderer.drawSlice(view, scene, insetCanvasRect());
      placeEyeLabels({ left: 0, top: 0, w: canvas.clientWidth, h: canvas.clientHeight });
    } else {
      renderer.drawSlice(view, scene, full);
    }

    frameTimes.push(raw);
    fpsTime += raw;
    if (fpsTime >= 1) {
      state.fps = frameTimes.length / fpsTime;
      // Adapt to the typical (median) frame, leaving out frames over 0.4 s: those are hitches
      // (a shader compile) or a window the browser is throttling, not a sign of GPU load.
      // A GPU that is slow on every frame still gets a lighter load.
      const usable = frameTimes.filter((t) => t < 0.4).sort((a, b) => a - b);
      frameTimes = [];
      fpsTime = 0;
      if (state.autoScale && !document.hidden && usable.length >= 3) {
        const typicalFps = 1 / Math.max(1e-3, usable[usable.length >> 1]);
        if (typicalFps < 45 && renderer.scale > 0.35) renderer.scale = Math.max(0.35, renderer.scale - 0.1);
        else if (typicalFps > 58 && renderer.scale < 1) renderer.scale = Math.min(1, renderer.scale + 0.05);
      }
    }
    hudTime += raw;
    if (hudTime > 0.1) { hudTime = 0; updateHud(); }
    requestAnimationFrame(frame);
  }
  updateHud();
  applyEyeMode();
  requestAnimationFrame(frame);

  // Handy from the dev tools console.
  window.game = { WORLD, player, state, input, renderer, eye, toast, applyEyeMode };
})();
