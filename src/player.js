'use strict';
// Input and the player: a 4D body with gravity, walking on the 3D ground.
//
// Orientation is a horizontal frame (right, fwd, ana), three orthonormal vectors with
// y = 0, plus a pitch angle. Up is always world Y, so of the 6 rotation planes we use 4:
//   yaw          fwd <-> right   (mouse X)
//   turn ana     fwd <-> ana     (right-drag, or Z / C)
//   twist        right <-> ana   (wheel, R / F, Tab = 90 degrees)
//   pitch        fwd <-> up      (mouse Y)
// The two rolls (right <-> up, ana <-> up) stay locked, like roll in a shooter.
// The visible slice is spanned by right, up and fwd: its normal is ana.

const PLAYER = {
  EYE: 1.6,        // eye height above the feet
  RADIUS: 0.35,    // body radius
  SENS: 0.0022,    // radians per mouse pixel
  KEY_TURN: 1.6,   // radians per second for keyboard turning
  WALK: 6,
  SPRINT: 11,
  GRAVITY: 20,
  JUMP: 7.5,
  FOV: 75 * Math.PI / 180,
};

class Input {
  constructor(target) {
    this.down = new Set();
    this.pressed = new Set(); // keys that went down since the last consume()
    this.dx = 0; this.dy = 0; this.wheel = 0;
    this.rmb = false;
    this.lmb = false;
    this.locked = false;      // pointer lock active
    this.dragLook = false;    // fallback when pointer lock is refused: look by dragging
    this.alwaysOn = false;    // debug: accept keys without pointer lock
    const active = () => this.locked || this.dragLook || this.alwaysOn;
    const swallow = new Set(['Tab', 'Space', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE',
      'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

    window.addEventListener('keydown', (e) => {
      if (!active()) return;
      if (!e.repeat) this.pressed.add(e.code);
      this.down.add(e.code);
      if (swallow.has(e.code)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    this.lastX = 0; this.lastY = 0;
    document.addEventListener('mousemove', (e) => {
      if (this.locked) {
        this.dx += e.movementX; this.dy += e.movementY;
      } else if (this.dragLook && (this.lmb || this.rmb)) {
        // Without pointer lock, movementX is unreliable: use the cursor position.
        this.dx += e.clientX - this.lastX; this.dy += e.clientY - this.lastY;
      }
      this.lastX = e.clientX; this.lastY = e.clientY;
    });
    target.addEventListener('mousedown', (e) => {
      this.lastX = e.clientX; this.lastY = e.clientY;
      if (e.button === 0) this.lmb = true;
      if (e.button === 2) this.rmb = true;
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.lmb = false;
      if (e.button === 2) this.rmb = false;
    });
    target.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('wheel', (e) => {
      if (!active()) return;
      let d = e.deltaY;
      if (e.deltaMode === 1) d *= 33; else if (e.deltaMode === 2) d *= 800;
      this.wheel += d;
      e.preventDefault();
    }, { passive: false });
    window.addEventListener('blur', () => { this.down.clear(); this.rmb = false; this.lmb = false; });
  }

  isDown(code) { return this.down.has(code); }

  consume() {
    const frame = { dx: this.dx, dy: this.dy, wheel: this.wheel, pressed: this.pressed };
    this.dx = 0; this.dy = 0; this.wheel = 0;
    this.pressed = new Set();
    return frame;
  }
}

const NO_INPUT = { isDown: () => false, rmb: false };
const EMPTY_FRAME = { dx: 0, dy: 0, wheel: 0, pressed: new Set() };

class Player {
  constructor() { this.respawn(); }

  respawn() {
    const x = 0, z = -7, w = 0;
    this.pos = [x, WORLD.terrainHeight(x, z, w) + PLAYER.EYE, z, w];
    this.vel = [0, 0, 0, 0];
    this.grounded = false;
    this.fly = false;
    this.resetOrientation();
  }

  resetOrientation() {
    this.right = [1, 0, 0, 0];
    this.fwd = [0, 0, 1, 0];
    this.ana = [0, 0, 0, 1];
    this.pitch = -0.05;
    this.pendingTwist = 0;
  }

  update(dt, input, frame, spinM) {
    const key = (c) => (input.isDown(c) ? 1 : 0);

    // ---- Turning ----
    let yaw = frame.dx * PLAYER.SENS;
    let turnAna = 0;
    if (input.rmb) { turnAna = yaw; yaw = 0; }
    turnAna += (key('KeyC') - key('KeyZ')) * PLAYER.KEY_TURN * dt;
    this.pendingTwist += frame.wheel * 0.0015;
    if (frame.pressed.has('Tab')) this.pendingTwist += Math.PI / 2;
    const eased = Math.abs(this.pendingTwist) < 1e-5 ? this.pendingTwist : this.pendingTwist * Math.min(1, dt * 10);
    this.pendingTwist -= eased;
    const twist = eased + (key('KeyR') - key('KeyF')) * PLAYER.KEY_TURN * dt;

    if (yaw) [this.fwd, this.right] = rotatePair(this.fwd, this.right, yaw);
    if (turnAna) [this.fwd, this.ana] = rotatePair(this.fwd, this.ana, turnAna);
    if (twist) [this.right, this.ana] = rotatePair(this.right, this.ana, twist);
    [this.fwd, this.right, this.ana] = orthonormalize([this.fwd, this.right, this.ana]);
    this.pitch = Math.max(-1.5, Math.min(1.5, this.pitch - frame.dy * PLAYER.SENS));

    // ---- Moving: three horizontal directions ----
    const fwdIn = key('KeyW') - key('KeyS');
    const sideIn = key('KeyD') - key('KeyA');
    const anaIn = key('KeyE') - key('KeyQ');
    const sprint = input.isDown('ShiftLeft') || input.isDown('ShiftRight');
    const speed = sprint ? PLAYER.SPRINT : PLAYER.WALK;

    if (this.fly) {
      const upIn = key('Space') - (input.isDown('ControlLeft') ? 1 : 0);
      let wish = V4.add(V4.add(V4.scale(this.view().fwd, fwdIn), V4.scale(this.right, sideIn)),
        V4.add(V4.scale(this.ana, anaIn), [0, upIn, 0, 0]));
      const wl = V4.length(wish);
      if (wl > 0) wish = V4.scale(wish, (speed * 1.6) / wl);
      const k = 1 - Math.exp(-dt * 8);
      this.vel = V4.add(this.vel, V4.scale(V4.sub(wish, this.vel), k));
      this.pos = V4.addScaled(this.pos, this.vel, dt);
      this.grounded = false;
      return;
    }

    let wish = V4.add(V4.add(V4.scale(this.fwd, fwdIn), V4.scale(this.right, sideIn)), V4.scale(this.ana, anaIn));
    const wl = V4.length(wish);
    if (wl > 0) wish = V4.scale(wish, speed / wl);
    const k = 1 - Math.exp(-dt * (this.grounded ? 12 : 2.5));
    for (const i of [0, 2, 3]) this.vel[i] += (wish[i] - this.vel[i]) * k;
    this.vel[1] -= PLAYER.GRAVITY * dt;
    if (this.grounded && input.isDown('Space')) { this.vel[1] = PLAYER.JUMP; this.grounded = false; }

    const wasGrounded = this.grounded;
    this.pos = V4.addScaled(this.pos, this.vel, dt);
    this.collideTerrain(wasGrounded);
    this.collideObjects(spinM);
  }

  collideTerrain(wasGrounded) {
    const g = WORLD.terrainHeight(this.pos[0], this.pos[2], this.pos[3]);
    const feet = this.pos[1] - PLAYER.EYE;
    if (feet < g) {
      this.pos[1] = g + PLAYER.EYE;
      if (this.vel[1] < 0) this.vel[1] = 0;
      this.grounded = true;
    } else if (wasGrounded && this.vel[1] <= 0 && feet - g < 0.35) {
      this.pos[1] = g + PLAYER.EYE; // stick to the ground when walking downhill
      this.vel[1] = 0;
      this.grounded = true;
    } else {
      this.grounded = false;
    }
  }

  // The body is three spheres stacked along Y. Push them out of any 4D object.
  collideObjects(spinM) {
    const R = PLAYER.RADIUS, reach = R + 0.1;
    for (let iter = 0; iter < 3; iter++) {
      let pushed = false;
      for (const h of [R, 0.95, 1.45]) {
        const c = [this.pos[0], this.pos[1] - PLAYER.EYE + h, this.pos[2], this.pos[3]];
        const d = WORLD.objectsSDF(c, spinM, reach);
        if (d >= R) continue;
        const n = WORLD.objectsGradient(c, spinM, reach);
        this.pos = V4.addScaled(this.pos, n, R - d + 1e-3);
        const vn = V4.dot(this.vel, n);
        if (vn < 0) this.vel = V4.addScaled(this.vel, n, -vn);
        if (n[1] > 0.6) this.grounded = true; // standing on top of something
        pushed = true;
      }
      if (!pushed) break;
    }
  }

  view() {
    const c = Math.cos(this.pitch), s = Math.sin(this.pitch);
    const Y = [0, 1, 0, 0];
    return {
      pos: this.pos.slice(),
      right: this.right,
      up: V4.lin2(this.fwd, -s, Y, c),
      fwd: V4.lin2(this.fwd, c, Y, s),
      ana: this.ana,
      tanHalfFov: Math.tan(PLAYER.FOV / 2),
    };
  }
}
