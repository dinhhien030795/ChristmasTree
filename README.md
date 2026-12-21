# Christmas Magic

An interactive, real-time 3D Christmas greeting you control with your hands through the device camera.
React + TypeScript + Vite + Three.js (custom GLSL) + MediaPipe Tasks Vision (Hand Landmarker).

```
npm install      # also copies the MediaPipe WASM runtime into public/
npm run dev      # http://localhost:5173  (camera needs https or localhost)
npm run build    # type-check + production build into dist/
npm test         # unit tests: hand pose, circle, swipe, recognizer, state machine (incl. real MediaPipe fixtures)
```

Debugging: add `?debug=1` for a live performance overlay (FPS, frame time, detection rate and latency,
quality level) and `window.__xmas` in the console; `?delegate=cpu` forces MediaPipe's CPU path.

Deploy `dist/` to any static HTTPS host (Vercel, Netlify, GitHub Pages, Cloudflare Pages).
Everything is self-hosted: the hand model, WASM runtime and fonts ship with the build; audio is synthesized.

## The story

| Stage | Gesture (camera) | Fallback (mouse / touch) | Keyboard |
| --- | --- | --- | --- |
| 01 The Christmas Tree | Make a natural **fist** (~0.2 s), keep it closed to charge 0 → 100% (2.8 s) | Press and hold | Hold Space |
| 02 The Explosion | **Open your hand** (four fingers out, thumb relaxed is fine, ~0.22 s) | Let go | Release Space |
| 03 The Miracle | **Draw a small clockwise circle with your open palm** (~210°, no full circle needed) | Draw a clockwise circle | → (×5) |
| 04 The Gift | **Swipe your open hand upward** | Quick upward drag | ↑ |
| Unwrap | Close your hand around the gift, then open it | Tap | Space |

## Architecture

```
src/
  core/
    ExperienceStateManager.ts  explicit FSM: every state lists the only events it accepts
    Experience.ts              orchestrator: tracking → gestures → FSM → scene + audio + UI store
    quality.ts                 device capability detection → starting quality tier
    PerformanceMonitor.ts      measured FPS / frame time / detection rate / latencies → quality advice
    store.ts, math.ts          tiny observable store, easing, One-Euro filter, seeded RNG
  tracking/                    (no Three.js imports — independent of rendering)
    HandTrackingManager.ts     camera stream + MediaPipe Hand Landmarker, own throttled loop, cleanup
    handFeatures.ts            landmark geometry: finger curl scores, adaptive thumb, palm visibility, occlusion
    gestureDetectors.ts        clockwise circle tracker (path heading turn), swipe detector (trajectory-validated)
    GestureRecognizer.ts       smoothing, hysteresis, stability windows, tracking loss / recovery, events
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
WAITING_FOR_CLOCKWISE_ROTATION → FORMING_MESSAGE → WAITING_FOR_UPWARD_SWIPE → REVEALING_GIFT → WAITING_FOR_GIFT_OPEN → OPENING_GIFT → COMPLETED`
(`CHARGING → READY` if the fist is released and the charge drains; `RESTART`/`EXIT` from any state after the camera step).

## Gesture recognition details

- **Space**: landmarks are mirrored and aspect-corrected so "clockwise" and "up" match what the user sees.
- **Hand pose** (`handFeatures.ts`): each finger gets a continuous curl score (tip-to-wrist vs PIP-to-wrist ratio +
  total joint flexion), smoothed over ~60 ms. *Fist* = all four fingers at least moderately curled (a relaxed fist
  works, the thumb is ignored). *Open* = four fingers extended and the thumb not folded across the palm; the thumb
  threshold relaxes when the palm is seen edge-on. Hands partly outside the frame or with low detection confidence
  are *occluded* and never count. Enter/exit thresholds differ (hysteresis), poses must hold 200 ms (fist) /
  220 ms (open), and events are edge-triggered with cooldowns.
- **Clockwise circle** (`CircleGestureTracker`): one gesture, "draw a small clockwise circle with your open palm".
  It measures how much the palm's direction of travel turns along a path resampled by arc length (step = 8% of palm
  size), so it needs no circle centre, a still or trembling hand produces nothing, and straight lines turn 0°.
  Clockwise turning only counts once sustained (4 of the last 5 segments, and more than a typical corner), so
  random darting, zig-zags and wiggles earn nothing; counter-clockwise cancels 1:1; curvature limits scale with the
  palm (max radius 1.8 palms) and the frame (min radius 2.2%); a single sharp corner is capped. Only a *stable*
  open palm facing the camera is tracked. Completes at 210°; progress holds 1.2 s when you pause, then decays slowly.
- **Swipe up**: raw palm history (650 ms) with least-squares velocity; needs upward travel of max(14% of the frame,
  0.85 palm), ≥ 0.6 frame heights/s, within ~32° of vertical, mostly monotonic, 1.2 s cooldown. If the hand
  vanishes, it counts only when the last samples are recent, fast and upward, and the top of the hand had reached
  the upper frame edge; disappearing mid-frame, sideways or while still never counts.
- **Tracking loss**: after 220 ms without a hand, gesture history resets (circle path, swipe history, filters) and
  the stable pose drops; when the hand returns, gestures are ignored for 160 ms and poses need their full stability
  window again. Stale frames (camera stalled) are treated as loss; during short dropouts charging pauses.
- **Particles follow the gesture**: circle progress drives the formation directly (0 → 85%) and the snow orbits
  clockwise with your hand; the golden helix appears from ~20%; at completion a light burst plays and the rest of
  the greeting forms in ~2 s. Pausing settles the particles instead of resetting them.

## Camera lifecycle

One in-flight start (exit during start cancels it), MediaStream tracks stopped on every failure path, 8 s video
and 25 s model timeouts, GPU → CPU delegate fallback at init, on runtime errors, and when the GPU path is too slow
(> 120 ms per frame), camera-ended and stalled-video detection with a "Try camera again" path, and all tracks
stopped on exit. Frames are processed locally and never uploaded.

## Performance

- Particles (`magicParticles`): 160k (high) / 90k (medium) / 45k (low, most phones), ×0.6 with reduced motion.
  One `Points` draw call, closed-form motion in GLSL; no per-particle CPU work per frame.
- Hand detection: 24 / 20 / 15 Hz by tier; lowered at runtime (never below 12 Hz) when rendering is slow and
  detection is expensive, restored when healthy.
- Runtime quality from **measured** frame times (not GPU names): pixel ratio first, then a ladder that draws fewer
  particles (75% → 55% → 40%) and snowflakes, halves the bloom resolution and finally disables bloom; steps back
  up after sustained headroom. Mobile targets ~30 fps, desktop 60 fps.
- Instancing for branches, ornaments and forest; merged geometry for the village; shaders pre-compiled on load.
- Rendering pauses when the tab is hidden; the camera and MediaPipe are released on exit.
- Overrides for testing: `?quality=low|medium|high`, `?particles=500000`, `?delegate=cpu`, `?debug=1`.

## Testing

- `npm test`: 80 unit tests. Hand poses use a kinematic hand model (joint angles, thumb, yaw/pitch/roll, size,
  left/right, sensor noise) and **real MediaPipe output**: `src/__tests__/fixtures/mediapipe-landmarks.json`, recorded
  by `scripts/record-landmarks/run.mjs` running the actual Hand Landmarker on MediaPipe's sample hand photos moved
  along gesture paths (circles of different speeds/sizes/frame rates, counter-clockwise, lines, random movement,
  swipes, occlusion, dropouts). A full story is replayed from those recordings through the state machine.
- `node scripts/e2e-fake-camera.mjs <images-dir>` (after `npm run build`): the production build in headless Chromium
  with the real model and a scripted camera; checks every stage, wrong-stage gestures, counter-clockwise rejection,
  charge drain, restart, exit (all camera tracks stopped), camera restart and console errors.
- Real devices: see the device checklist in the V2 notes; synthetic tests do not replace a real camera.

## Known limitations

- "Millions" of particles: the default caps are 45k–160k so phones stay at 30 fps+; desktops with strong GPUs can try
  `?particles=1000000`.
- Hand detection runs on the main thread (GPU delegate, CPU fallback) at 12–24 Hz. A Web Worker would free more
  frame time but MediaPipe's GPU delegate in workers is not reliable on iOS Safari yet.
- Very low light or a hand partially outside the frame reduces tracking accuracy; the touch fallback is always active.
