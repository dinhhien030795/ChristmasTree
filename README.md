# Christmas Magic

An interactive, real-time 3D Christmas greeting you control with your hands through the device camera.
React + TypeScript + Vite + Three.js (custom GLSL) + MediaPipe Tasks Vision (Hand Landmarker).

```
npm install      # also copies the MediaPipe WASM runtime into public/
npm run dev      # http://localhost:5173  (camera needs https or localhost)
npm run build    # type-check + production build into dist/
npm test         # unit tests: state machine + gesture recognition
```

Deploy `dist/` to any static HTTPS host (Vercel, Netlify, GitHub Pages, Cloudflare Pages).
Everything is self-hosted: the hand model, WASM runtime and fonts ship with the build; audio is synthesized.

## The story

| Stage | Gesture (camera) | Fallback (mouse / touch) | Keyboard |
| --- | --- | --- | --- |
| 01 The Christmas Tree | Make a **fist**, hold it to charge 0 → 100% | Press and hold | Hold Space |
| 02 The Explosion | **Open your hand** (5 fingers, held ~0.25 s) | Let go | Release Space |
| 03 The Miracle | **Rotate your open hand clockwise** (or circle it clockwise) | Draw a clockwise circle | → (×5) |
| 04 The Gift | **Swipe your hand upward** | Quick upward drag | ↑ |

## Architecture

```
src/
  core/
    ExperienceStateManager.ts  explicit FSM: every state lists the only events it accepts
    Experience.ts              orchestrator: tracking → gestures → FSM → scene + audio + UI store
    quality.ts                 device capability detection → quality tier
    store.ts, math.ts          tiny observable store, easing, One-Euro filter, seeded RNG
  tracking/                    (no Three.js imports — independent of rendering)
    HandTrackingManager.ts     camera stream + MediaPipe Hand Landmarker, own throttled loop, cleanup
    handFeatures.ts            landmark geometry: finger extension, fist/open scores, roll angle
    gestureDetectors.ts        clockwise accumulator, roll + orbit rotation trackers, swipe detector
    GestureRecognizer.ts       stability windows, smoothing, cooldowns, edge-triggered events
    PointerGestureInput.ts     mouse/touch/keyboard fallback producing the same gesture events
  scene/
    ChristmasScene.ts          renderer, single continuous scene, bloom/DOF/grade, dynamic resolution
    Environment.ts             sky, stars, moon, snow field, village, forest, lamps, moon shafts
    ChristmasTree.ts           instanced snowy branches, tiers, garlands, ornaments, lights, star, gifts
    ParticleExplosion.ts       tree → explosion → floating field → typography, all in the vertex shader
    ChristmasTypography.ts     script font → extruded icy mesh → surface-sampled particle targets + golden helix
    ChristmasGift.ts           hero gift: emerges from the snow, floats, lid opens, light beam, sparkles
    SnowParticleSystem.ts      GPU falling snow + out-of-focus foreground flakes
    CinematicCamera.ts         per-state shots, damping, parallax, shake, aspect-aware framing
  audio/AudioManager.ts        Web Audio: music-box Silent Night, wind, charge hum, explosion, chimes
  ui/                          React HUD (re-renders only on state changes; progress via refs + rAF)
```

State flow: `IDLE → CAMERA_INITIALIZING → READY → CHARGING → WAITING_FOR_OPEN_PALM → EXPLODING →
WAITING_FOR_CLOCKWISE_ROTATION → FORMING_MESSAGE → WAITING_FOR_UPWARD_SWIPE → REVEALING_GIFT → COMPLETED`
(`CHARGING → READY` if the fist is released and the charge drains; `RESTART`/`EXIT` from any state after the camera step).

## Gesture recognition details

- **Space**: landmarks are mirrored and aspect-corrected so "clockwise" and "up" match what the user sees.
- **Fist / open palm**: per finger, tip-to-wrist vs PIP-to-wrist ratio + joint straightness + tip-to-MCP distance;
  thumb uses distance from the index MCP. Pose must be stable for 160 ms (fist) / 260 ms (open) and events are
  edge-triggered with cooldowns, so holding a pose never re-fires.
- **Clockwise rotation**: two trackers run in parallel and the larger wins: in-plane hand roll (wrist → middle MCP,
  70° needed) and palm orbit around a running centroid (270° needed). Dead-zones, glitch rejection, a
  counter-rotation penalty and decay prevent jitter from adding up. Particles start drifting inward as you rotate.
- **Swipe up**: raw palm history in a 650 ms window; needs ≥ 16% of the frame height, ≥ 0.55 heights/s, mostly
  vertical, 1.2 s cooldown. A fast swipe that exits the top of the frame is also accepted.

## Performance

- Particles: 280k (high) / 150k (medium) / 70k (low, phones). One `Points` draw call, closed-form motion in GLSL
  (impulse, drag, gravity, curl-like turbulence, swirl into the targets). No per-particle CPU work per frame.
- Instancing for branches, ornaments and forest; merged geometry for the village.
- Dynamic resolution scaling keeps frame time on budget; shaders are pre-compiled on load.
- Rendering pauses when the tab is hidden; the camera and MediaPipe are released on exit.
- `prefers-reduced-motion` lowers particle counts, disables DOF/shake and slows snow.
- Overrides for testing: `?quality=low|medium|high`, `?particles=500000`.

## Known limitations

- "Millions" of particles: the default caps are 70k–280k so phones stay at 30 fps+; desktops with strong GPUs can try
  `?particles=1000000`.
- Hand detection runs on the main thread (GPU delegate, CPU fallback) at 20–30 Hz. A Web Worker would free more
  frame time but MediaPipe's GPU delegate in workers is not reliable on iOS Safari yet.
- Very low light or a hand partially outside the frame reduces tracking accuracy; the touch fallback is always active.
