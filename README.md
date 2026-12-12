# 4D walk: slice view prototype

A small browser game set in a 4D world. One direction is vertical, and gravity pulls along it.
The other three are horizontal: forward/back, left/right and **ana/kata**, a name coined by
Charles Hinton. The ground is a 3D hypersurface `y = h(x, z, w)`.

Your screen shows the 3D slice of the world that passes through your body. Things just ana or
kata of you appear as orange and blue ghosts. The goal is to find 12 glowing orbs scattered
through the 4D space. Many of them are outside your slice at first, so you have to turn or step
along ana to bring them into view.

## Running it

It needs a browser with WebGL2 (Chrome, Edge or Firefox). There is nothing to install or build.

- Open `index.html` directly, or
- serve the folder and open http://localhost:5173/:

```powershell
python tools/serve.py
```

`tools/serve.py` works like `python -m http.server`, but it disables caching, so a reload
always picks up your edits.

The first load compiles the shader. On Windows this takes about 2–3 s; reloads after that come
from the browser's shader cache.

## Controls

Keys are bound by physical position. The list below uses QWERTY names (on AZERTY, W A S D is
Z Q S D). In Chrome and Edge, the in-game help shows your keyboard's own labels.

| Input | Action |
| --- | --- |
| W A S D | Move inside your slice |
| Q / E | Step kata / ana (out of your slice) |
| Space, Shift | Jump, sprint |
| Mouse | Look around (yaw and pitch) |
| Right-drag, or Z / C | Turn toward kata / ana |
| Wheel, or R / F | Twist the slice around your view direction |
| Tab | Swap to the perpendicular slice (a 90° twist) |
| G, B, V | Toggle ghosts, shadows, fly mode (in fly mode Space goes up and Ctrl down) |
| O, H, [ ] | Reset orientation, toggle help, lower/raise resolution |

Click the page to capture the mouse. Esc releases it. If the browser refuses pointer lock, as
some embedded previews do, the game switches to dragging with the left button to look around.

The panel at the top right tracks the nearest orb: its offset ahead, right, up and ana of you.
Its gauge shows the ana offset. An orb in the middle band is in your slice; in the wider band it
shows up as a ghost.

## How it works

**The camera.** A pinhole camera in 4D projects onto a 3D sensor. That is what a 4D creature's
retina would be, and it can't be shown on a flat screen. This prototype uses a slice view
instead: camera rays are confined to the 3D hyperplane through your eye spanned by the
*right*, *up* and *forward* vectors, so the screen shows an ordinary perspective view of a
3D cross-section. Its normal, *ana*, is the direction you can't see.

**Orientation.** The player keeps four orthonormal 4D vectors: right, up, forward and ana.
4D rotations happen in planes, and there are six of them. Because of gravity, the two rolls
that would tilt *up* are locked. That leaves three heading rotations: yaw (forward–right),
turning toward ana (forward–ana) and twist (right–ana). Pitch is applied only when the view is
built.

**Rendering.** A single fragment shader ray-marches 4D signed distance functions. The shapes
are tesseracts, glomes (4-spheres), pillars, duocylinders, spheritori, torispheres and tigers.
The orbs and the showcase tesseract that spins over the spawn point are hit analytically. The
sun's direction has a *w* component, and shadow rays are marched in 4D, so an object that sits
entirely outside your slice can still cast a shadow into it.

**Ghosts.** The scene is marched again in four slices offset 1 m and 2 m along ana and kata.
Those hits are blended over the image, orange for ana and blue for kata. They show what you
would see after a step out of your slice.

**An infinite world.** Space is divided into 16 m cells over (x, z, w). An integer hash (PCG3D)
picks each cell's object, its size, its position and its 4D rotation. The same hash runs in
JavaScript and in GLSL. A GPU readback test over 576 cells found identical objects, with
positions matching to float precision. This matters because the JS side uses the same distance
functions for collisions, so what you bump into is what you see.

**Physics.** The body is three spheres stacked at foot, waist and head height. They are pushed
out along the distance-field gradient. Walking snaps you to the terrain, and you can stand on
objects whose surface is flat enough.

**Performance.** On Windows, WebGL runs on Direct3D through ANGLE, whose compiler unrolls loops
and inlines every function call. The shader keeps compile times sane by starting every loop
from a uniform that is always 0, which can't be unrolled, and by giving each heavy function a
single call site. Resolution adapts to hold 45–58 fps. Pressing `[` or `]` switches to manual
resolution.

## Code map

| File | Contents |
| --- | --- |
| `index.html` | Page, HUD panels, start overlay |
| `src/math4.js` | 4D vectors, plane rotations, 4×4 matrices, PCG3D hash |
| `src/world.js` | Terrain, cell objects, distance functions, orb placement (the CPU mirror of the shader) |
| `src/shaders.js` | Builds the GLSL ray marcher from the world's constants |
| `src/renderer.js` | WebGL2 setup, shader compile/link, uniforms, draw |
| `src/player.js` | Input, 4D orientation frame, movement and collisions |
| `src/main.js` | Game loop, orbs, HUD, toggles, pointer lock |
| `src/style.css` | HUD and overlay styles |
| `tools/serve.py` | No-cache static server for development |

Constants that the shader and the physics must agree on live in `src/world.js`. The shader
source is generated from them, so changing a value there changes both sides.

## Ideas for next steps

- A "4D eye" inset that renders a stack of tilted slices as a volume. That is closer to what a
  creature with a 3D retina would see.
- Objects that move and tumble. Rigid-body physics in 4D uses angular velocity as a bivector,
  since rotations happen in planes, not around axes.
- Mesh objects built from tetrahedra, sliced on the GPU.
- Puzzles built on the extra direction: walls you go around through ana, doors that are only
  open in some slices, keys hidden kata of where you are looking.
- An orbit toy: gravity falls off as 1/r³ in 4D, so no orbit is stable.
