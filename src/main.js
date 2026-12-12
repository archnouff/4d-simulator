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

  const input = new Input(canvas);
  const player = new Player();
  const state = {
    seed: 1, orbs: [], mask: 0, collected: 0,
    ghosts: true, shadows: true, showHelp: true, autoScale: true, time: 0, fps: 0,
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
    KeyR: 'R', KeyF: 'F', KeyG: 'G', KeyB: 'B', KeyV: 'V', KeyO: 'O', KeyH: 'H',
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
      toast('View aligned with the world axes');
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
    const flags = [state.ghosts ? 'ghosts' : null, state.shadows ? 'shadows' : null, player.fly ? 'flying' : null]
      .filter(Boolean).join(', ');
    $('stats').textContent = `Orbs ${state.collected} / ${state.orbs.length}   |   ${Math.round(state.fps)} fps, `
      + `${Math.round(renderer.scale * 100)}% resolution   |   ${flags || 'no effects'}`;
    const p = player.pos;
    $('frame').textContent =
      `Facing    ${vec3(player.fwd)}\n`
      + `Ana       ${vec3(player.ana)}\n`
      + `Position  x ${pad(p[0].toFixed(1), 6)}  z ${pad(p[2].toFixed(1), 6)}  w ${pad(p[3].toFixed(1), 6)}`;
  }

  // ---- Loop --------------------------------------------------------------------------
  let last = performance.now(), fpsFrames = 0, fpsTime = 0, hudTime = 0, longFrame = false;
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

    renderer.render(player.view(), {
      time: state.time, orbs: state.orbs, orbMask: state.mask, spinM,
      ghosts: state.ghosts, shadows: state.shadows,
    });

    fpsFrames++;
    fpsTime += raw;
    if (raw > 0.25) longFrame = true; // shader compile, tab switch: not a GPU-load signal
    if (fpsTime >= 1) {
      state.fps = fpsFrames / fpsTime;
      fpsFrames = 0;
      fpsTime = 0;
      const skip = longFrame;
      longFrame = false;
      if (state.autoScale && !skip && !document.hidden) {
        if (state.fps < 45 && renderer.scale > 0.35) renderer.scale = Math.max(0.35, renderer.scale - 0.1);
        else if (state.fps > 58 && renderer.scale < 1) renderer.scale = Math.min(1, renderer.scale + 0.05);
      }
    }
    hudTime += raw;
    if (hudTime > 0.1) { hudTime = 0; updateHud(); }
    requestAnimationFrame(frame);
  }
  updateHud();
  requestAnimationFrame(frame);

  // Handy from the dev tools console.
  window.game = { WORLD, player, state, input, renderer, toast };
})();
