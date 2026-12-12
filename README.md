# 4D walk: slice view and 4D eye

A small browser game set in a 4D world. One direction is vertical, and gravity pulls along it.
The other three are horizontal: forward/back, left/right and **ana/kata**, a name coined by
Charles Hinton. The ground is a 3D hypersurface `y = h(x, z, w)`.

Your screen shows the 3D slice of the world that passes through your body. Things just ana or
kata of you appear as orange and blue ghosts. A window at the top left shows what a real 4D eye
would record instead: a 3D retina, drawn as a translucent cube you look at from outside. The goal
is to find 12 glowing orbs scattered through the 4D space. Many of them are outside your slice
at first, so you have to turn or step along ana to bring them into view.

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
| I | 4D eye: in the corner, full view (slice view in the corner), off |
| Arrows | Turn the 4D eye view (it rocks slowly on its own until you do) |
| G, B, V | Toggle ghosts, shadows, fly mode (in fly mode Space goes up and Ctrl down) |
| O, H, [ ] | Reset orientation, toggle help, lower/raise resolution |

Click the page to capture the mouse. Esc releases it. If the browser refuses pointer lock, as
some embedded previews do, the game switches to dragging with the left button to look around.

The panel at the top right tracks the nearest orb: its offset ahead, right, up and ana of you.
Its gauge shows the ana offset. An orb in the middle band is in your slice; in the wider band it
shows up as a ghost.

## How it works

**The slice view.** A pinhole camera in 4D projects onto a 3D sensor. That is what a 4D
creature's retina would be, and it can't go on a flat screen as it is. The main view is a slice
instead: camera rays are confined to the 3D hyperplane through your eye spanned by the
*right*, *up* and *forward* vectors, so the screen shows an ordinary perspective view of a
3D cross-section. Its normal, *ana*, is the direction you can't see.

**The 4D eye.** The window at the top left shows the whole 3D retina. Retina voxel (u, v, s),
each coordinate between −1 and 1, looks along `forward + tan(fov/2) · (u·right + v·up + s·ana)`.
So the retina is a stack of sheets, each one a slice tilted toward ana, and the middle sheet
(s = 0, the white square) is exactly the slice view. It takes four passes:

1. The ray marcher, in retina mode, fills an atlas of N sheets of N × N voxels: one 4D ray per
   voxel. N is 64 in the corner and 112 in full view, scaled with the render resolution. Each
   frame the rays go through a different point of their voxel (a Halton sequence). It also
   records how far away each ray's hit is, which step 3 uses to follow you as you move.
2. An edge pass makes each object's silhouette, and the boundaries between its differently
   coloured faces, denser than its inside, in a shell two voxels thick. So a tesseract's 3D
   image shows the cubic cells it is made of. Sky is empty and the ground is faint apart from
   its grid lines.
3. A running average over frames (temporal anti-aliasing) turns those point samples into a
   smoothly filtered retina. Without it, slanted surfaces show a voxel staircase. Details below.
4. A volume renderer marches through the cube from a viewpoint that orbits it, compositing
   front to back. The edges along s run from blue (kata) to orange (ana), like the ghosts.

**The running average.** Each frame's estimate for a voxel weights the 27 samples around it by
a Gaussian (σ = 0.5 voxel) of their distance to the voxel's centre, this frame's offset
included. Over frames, that's a Gaussian pre-filter. Averaging only each voxel's own samples
isn't enough: once interpolated by the volume renderer, thin slanted shells still band with
the grid. The shell is two voxels thick for the same reason. A model of the pipeline put the
bands at 9–17% of the brightness before this work and at 1.4–3.5% after it.

Before blending, last frame's average is moved to where things are now. Turning needs no
depth, because the eye turns about its own position, so near and far shift alike. A step
shifts near things more than far ones, so the ray marcher writes each voxel's depth to a
second, 8-bit target, as 1 / (1 + depth). Two details matter:

- The depth is taken at the voxel's centre, not where this frame's ray went. On a flat
  surface, 1 / depth varies linearly across the retina, so the voxel's own sample is moved
  along the local slope. At a silhouette the nearest depth wins, so the edge moves with its
  object rather than with what is behind it.
- Last frame's average is read with a Catmull-Rom spline. Linear interpolation blurs a little
  at every frame. While you walk, that blur builds up, the clamp below cuts the blurred halo,
  and objects grow dimmer.

Anything the current frame's neighbourhood couldn't have produced is clamped away. That keeps
the spinning tesseract from leaving trails: only the eye's own motion is followed, not the
objects'. Each voxel also sets its own blend weight. One whose content slid far keeps less
history, since resampling still blurs a little. The ground's grid lines are drawn at least half
a voxel wide, so their width in the world grows with distance, and walking changes it at every
frame. So the ground keeps less history the faster its distance changes.

The history is kept in half floats. GPUs that can't render to floats get an 8-bit history with
a higher minimum weight, since small weights would get lost in the rounding. Compared with the
image the eye settles on when you stand still, these are the shares of pixels off by more than
8 of 255 levels:

| Move | Now | Before steps were followed |
| --- | --- | --- |
| Walking 9 m | 0.3% | 0.75% |
| Strafing 9 m | 0.4% | 0.77% |
| Sprinting 11 m | 0.6% | 0.91% |
| Stepping 6 m along ana | 0.4% | 0.71% |
| Turning 62° | 0.1% | 0.23% |

A single frame, with no averaging, is about 0.85% off.

Looking at a 3D image from outside is a compromise. A 4D creature would take in its whole retina
at once, the way we see a whole photo at once, without looking through it. The slow rocking
helps your eyes read depth.

On the ground, the grid lines become sheets. Lines across your view direction turn into
horizontal sheets stacked toward the horizon, and the others fan out toward it: the 3D version
of grid lines converging on a horizon.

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
single call site. Resolution adapts to hold 45–58 fps. It follows the median frame time and
ignores frames over 0.4 s, so a one-off hitch or a throttled background window leaves it alone.
The retina's resolution follows the render resolution. Pressing `[` or `]` switches to manual
resolution.

Measured on an RTX 2070 Max-Q at full resolution, GPU time per frame (upper bounds, each
measured with a forced GPU sync):

- slice view, 839 × 711 canvas: about 6.5 ms;
- 4D eye in the corner, 64³: about 3.5 ms, 2.5 ms of it the retina's ray marching;
- 4D eye in full view, 112³ on a 987 × 837 canvas: 12–16 ms, 9–12 ms of it the retina. The
  edge pass, the running average and the volume renderer take 3–4 ms together, about half of it
  the running average.

Both layouts held 60 fps there. In full view the automatic resolution settled between 85% and 100%.

## Code map

| File | Contents |
| --- | --- |
| `index.html` | Page, HUD panels, start overlay |
| `src/math4.js` | 4D vectors, plane rotations, 4×4 matrices, PCG3D hash |
| `src/world.js` | Terrain, cell objects, distance functions, orb placement (the CPU mirror of the shader) |
| `src/shaders.js` | Builds the GLSL ray marcher from the world's constants |
| `src/renderer.js` | WebGL2 setup, shader compile/link, uniforms, slice and retina draws |
| `src/eye.js` | The 4D eye: retina atlas, edge pass, running average, volume renderer, orbiting viewpoint |
| `src/player.js` | Input, 4D orientation frame, movement and collisions |
| `src/main.js` | Game loop, orbs, HUD, toggles, pointer lock |
| `src/style.css` | HUD and overlay styles |
| `tools/serve.py` | No-cache static server for development |

Constants that the shader and the physics must agree on live in `src/world.js`. The shader
source is generated from them, so changing a value there changes both sides.

## Ideas for next steps

- Objects that move and tumble. Rigid-body physics in 4D uses angular velocity as a bivector,
  since rotations happen in planes, not around axes.
- Mesh objects built from tetrahedra, sliced on the GPU.
- Puzzles built on the extra direction: walls you go around through ana, doors that are only
  open in some slices, keys hidden kata of where you are looking.
- An orbit toy: gravity falls off as 1/r³ in 4D, so no orbit is stable.
