# Christmas Magic

An interactive, real-time 3D Christmas gift you conduct with your hand through the device camera (or touch / mouse),
ending in Santa's (slightly evil) Christmas surprise and a hunt for a real present. React + TypeScript + Vite + Three.js (custom GLSL) + MediaPipe Tasks Vision.

V4 "The Gift of Wonder": a cinematic opening that asks for nothing (the camera is requested only after the visitor
chooses it), three depth layers (snowy boughs, the village, hazed ridges and a distant village), a snow globe, golden
light trails behind the hand, three-layer snow, a velvet gift that opens with a held open palm, a personalised card,
an original score and share links.

V5 "Santa's Evil Christmas Surprise": after the lid opens (now a slower, warmer, held-breath opening), the story goes
on in DOM/CSS overlays while the 3D scene idles behind them: a riddle on parchment → Santa's Lucky Wheel (always lands
on "A Special Song", but spins like it's random) → the troll song from YouTube → "YOU'VE BEEN TROLLED!" → a final
riddle about a little white cube → the hunt for the physical present.

V5.1 "The Voice of Santa": the Lucky Wheel can be spun by hand (Santa's Magic Spin: show an open palm, make a fist
to charge the golden ring, open the hand to release), Santa reads each riddle aloud in a recorded
Santa voice while the line being read is highlighted, and riddles are answered by voice (browser speech recognition)
or by typing, with friendly hints. Touch and keyboard still complete everything.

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
The one exception is the troll song, which plays from YouTube (see *Santa's surprise*).

## Family edition

`npm run build:family` builds the same experience into `dist-family/` with another ending: the clockwise circle
gathers the snow into the family photo (a 2.5D scene built from the real picture, `src/scene/PhotoDiorama.ts`), the
photo stays about 10 seconds, then melts into the greeting, and the story ends there. No gift, riddles, wheel, song or hunt,
and no *Personalize this gift*. If the photo cannot load, the story goes straight on to the greeting.

The photo layers are personal, so they live in the git-ignored `private/family/` and only the family build copies
them (`scripts/family-diorama/` makes them from a photo). Never commit them: this repository is public.

## Opening and personalisation

- Opening: "A little Christmas magic, just for you." with *Start the Experience*, sound settings and full screen.
  *Start* shows why the camera is needed, how to hold the hand (illustration) and a *Play with touch or mouse* path.
- *Personalize this gift*: for (40), message (280), from (40), optional photo. Everything is optional and stays on
  the device: text in `localStorage`, the photo downscaled in the browser to ≤ 1024 px and kept in memory only.
- Share (on the card): the link holds only the three text fields, base64url JSON in the URL **fragment**
  (`#gift=…`, never sent to a server), ≤ 1500 characters, validated and length-limited when read, rendered as plain
  text. A photo is never put in a link; the share sheet says so before anything is shared.
- The share link is made from *Personalize this gift → Share as a link*. The final screen shows the message and
  sender, if any, and *Replay the magic* restarts from the tree.

## Sound

Original score (`src/audio/music.ts`, written for this project): a slow lullaby in C for felt piano, celesta and
strings, synthesized with Web Audio. Each instrument has its own bus that follows the stage (sparse piano and strings
on the opening, celesta joins when the snow gathers, full at the gift). Effects per stage: wind and distant bells,
a crystalline charge, a soft release bloom, celesta notes that climb with the clockwise circle, the gift's ribbon,
lid and light. Music and effects volumes are separate and remembered; audio starts only after a user gesture.

## The story

| Stage | Gesture (camera) | Fallback (mouse / touch) | Keyboard |
| --- | --- | --- | --- |
| 01 The Christmas Tree | Make a natural **fist** (~0.2 s), keep it closed to charge 0 → 100% (2.8 s) | Press and hold | Hold Space |
| 02 The Explosion | **Open your hand** (four fingers out, thumb relaxed is fine, ~0.22 s) | Let go | Release Space |
| 03 The Miracle | **Draw a small clockwise circle with your open palm** (~210°, no full circle needed) | Draw a clockwise circle | → (×5) |
| 04 The Gift | **Swipe your open hand upward** | Quick upward drag | ↑ |
| Unwrap | **Hold an open palm toward the gift** (~0.8 s after it settles; a ring fills) | Tap | Space |

## Santa's surprise (V5)

Mouse, touch and keyboard only (gestures are ignored here); every step is a button with a visible focus ring, and
reduced motion turns the wheel into one short turn and drops confetti and wobbles.

| State | Screen | Leaves on |
| --- | --- | --- |
| `SHOWING_FIRST_RIDDLE` / `READING_FIRST_RIDDLE` / `LISTENING_FIRST_ANSWER` | the reindeer riddle, read aloud; answer by voice or typing (reindeer, deer, Rudolph, tuần lộc) | a right answer, or *Reveal the answer* → CONTINUE |
| `WAITING_FOR_WHEEL_HAND` / `CHARGING_WHEEL` / `WAITING_FOR_SPIN_RELEASE` | Santa's Magic Spin guide and golden ring; *Spin with touch* | an open hand after a full charge, or the touch button |
| `SPINNING_WHEEL` | Santa's Lucky Wheel (SVG + one CSS transition), once per round | the wheel coming to rest |
| `SHOWING_SONG_PRIZE` | CONGRATULATIONS! A Special Song | PLAY MY PRIZE |
| `PLAYING_TROLL_SONG` | YouTube player + controls | the player's **ENDED** event, or a confirmed SKIP |
| `REVEALING_TROLL` | YOU'VE BEEN TROLLED! | GET MY CLUE |
| `SHOWING_FINAL_RIDDLE` / `READING_…` / `LISTENING_…` | sealed envelope → the white-cube riddle, read aloud and answered like the first | a right answer, or *Reveal the answer* → GO FIND YOUR PRESENT |
| `TREASURE_HUNT_READY` | The hunt is on! | REPLAY |

- The wheel is rigged in `src/surprise/wheel.ts`: the landing angle is drawn inside the song half (clear of the
  dividers), with 5–7 turns over 4.6–6 s on a cubic-bezier that the CSS transition and the ratchet sound share.
- The song (`src/surprise/YouTubeSongPlayer.ts`) uses YouTube's official IFrame Player API, loaded only when PLAY MY
  PRIZE is pressed, into a visible player (youtube-nocookie). The score fades out for it and does not come back by
  itself. If YouTube can't be reached (12 s), the video can't be embedded, or the browser refuses to start it, the
  card says so and offers *Open on YouTube* and CONTINUE TO THE REVEAL; nothing pretends the song played.
  `?song=file` plays `public/audio/thank-you-santa-man.mp3` instead (not included: add a licensed copy).
- Santa's Magic Spin (`src/surprise/wheelGesture.ts`) reuses the existing recognizer's stable poses (no second
  detector): open palm ~0.5 s, fist charges 1.5 s (opening early drains the ring, a short cooldown follows, a
  one-frame dropout pauses rather than drains), then an open palm ~0.4 s releases exactly one spin. Detection runs at
  the normal rate only in the wheel's hand states (4 Hz in the other surprise screens). Without a camera the wheel
  says so, offers *Use my hand instead* (never forced) and *Spin with touch*.
- Santa's voice (`src/surprise/santaClips.ts`): one recorded clip per riddle line, made offline with the open-source
  Kokoro-82M model (Apache-2.0) by `scripts/santa-voice/generate.py`. After changing a line, run the script again;
  a line without a clip uses the browser's voice.
- Narration (`src/surprise/Narrator.ts`): plays the clips; the fallback is `speechSynthesis`, one utterance per line (exact highlighting, clean
  pause), en-US voice chosen from what the device offers (novelty voices skipped), rate 0.9, pitch 0.98, a soft
  bell first. Read aloud / Pause / Resume / Replay / Mute voice (remembered). Read once by itself after the card's
  entrance; never re-read by a re-render. iOS is unlocked with a silent utterance on the first tap.
- Voice answers (`src/surprise/VoiceAnswer.ts`): `SpeechRecognition` / `webkitSpeechRecognition`, en-US, interim
  results, not continuous, 3 alternatives, 9 s limit, started only by *Answer by voice*, stopped after one answer and
  on every screen change. Errors (blocked, no microphone, no speech, network, unsupported) become messages and open
  the typed answer. Answers are checked by `src/surprise/answers.ts`: normalisation, filler words, known
  recogniser spellings and a fixed alias list; no fuzzy matching.
- Audio priority: troll song > Santa's voice > effects > score. The score ducks to 30% while Santa speaks and 8%
  while the microphone listens (effects to 30%); speech and listening are cancelled before the troll song.
- `src/surprise/SurpriseController.ts` reacts only to state-machine transitions and buttons; replay or exit from any
  surprise state disposes the player and the wheel plan.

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
    ChristmasGift.ts           velvet gift, satin bow, snow on the lid, seam light, smooth lid lift, light and sparkles
    SnowGlobe.ts               opening snow globe (fresnel glass, baked miniature village, GPU snow, tilt)
    ForegroundLayer.ts         defocused snowy boughs framing the shot (camera-attached cards)
    LightTrail.ts              golden ribbon + spark pool behind the hand (ring buffers, no per-frame allocation)
    SnowParticleSystem.ts      three snow layers (background / midground / defocused foreground), thinned for reading
    CinematicCamera.ts         per-state shots, damping, parallax, shake, aspect-aware framing
  audio/AudioManager.ts        Web Audio: original score with stage mix, per-stage effects, music / effects volumes
  core/giftConfig.ts           card text: validation, share-link encode/decode, local storage, local photo
  core/giftHold.ts             open-palm hold that unwraps the gift
  tracking/handFraming.ts      too close / too far / partly out of frame advice
  ui/                          React HUD (re-renders only on state changes; progress via refs + rAF), card, share,
                               personalise sheet; Surprise.tsx + surprise.css for V5
  surprise/                    wheel maths, SongPlayer (file), YouTubeSongPlayer, SurpriseController
```

State flow: `IDLE → CAMERA_INITIALIZING → READY → CHARGING → WAITING_FOR_OPEN_PALM → EXPLODING →
WAITING_FOR_CLOCKWISE_ROTATION → FORMING_MESSAGE → WAITING_FOR_UPWARD_SWIPE → REVEALING_GIFT → WAITING_FOR_GIFT_OPEN → OPENING_GIFT → SHOWING_FIRST_RIDDLE → WAITING_FOR_WHEEL → SPINNING_WHEEL →
SHOWING_SONG_PRIZE → PLAYING_TROLL_SONG → REVEALING_TROLL → SHOWING_FINAL_RIDDLE → TREASURE_HUNT_READY`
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
- V4 adds no particles (160k / 90k / 45k unchanged; snow total unchanged, split into three layers) and no post
  passes. The first ladder step on a struggling device drops the V4 extras (foreground boughs, trail sparks, globe
  snow). The greeting card is DOM, not geometry. Replaying and exiting repeatedly keeps geometry, texture and
  program counts flat (checked with `renderer.info`).
- V5.1 adds no 3D objects, passes or loops: the wheel gesture reads the existing recognizer output in the existing
  logic tick, the golden ring is a CSS variable written in one rAF that runs only while the wheel waits for a hand,
  and speech runs in the browser. Measured like V5 (software renderer, 1280×720, low): tree 180 → 176 ms, gift
  161 → 152 ms, riddle 130 → 126 ms, wheel 131 → 134 ms per frame (noise), heap 26 → 28 MB, geometries 143 both;
  five replay/exit rounds through every V5.1 state keep geometry, texture and program counts flat and leave no
  speech, recognition, iframe or audio element behind.
- V5 adds no 3D objects, particles or passes (geometry count went down: the 3D greeting is gone). During the surprise
  the scene renders as a backdrop capped at 24 fps, hand detection drops to 4 Hz, and the UI is DOM/CSS (the wheel
  is one SVG with one CSS transform transition). Measured on this sandbox's software renderer (1280×720, low
  quality), V4 → V5 per-frame render cost is unchanged within noise (tree 207 → 211 ms, gift 206 → 202 ms), heap 26 MB
  both, geometries 153 → 143. These are software-renderer numbers, not device numbers.
- Overrides for testing: `?quality=low|medium|high`, `?particles=500000`, `?delegate=cpu`, `?debug=1`.

## Testing

- `npm test`: 158 unit tests (V5.1: the Magic Spin gesture, including a real-MediaPipe recording driving it; the
  narrator with a fake speech engine; voice answers with a fake recogniser; the alias checker; the riddle flow and
  its cancellation), 120 of them from V5: (V5: the rigged wheel, the surprise state flow, the file and YouTube players with a fake
  IFrame API, and the controller: one spin, one reward, no song before PLAY, ended/skip/failure paths, replay/exit
  cleanup), plus gift text / share link validation, gift hold and hand framing. Hand poses use a kinematic hand model (joint angles, thumb, yaw/pitch/roll, size,
  left/right, sensor noise) and **real MediaPipe output**: `src/__tests__/fixtures/mediapipe-landmarks.json`, recorded
  by `scripts/record-landmarks/run.mjs` running the actual Hand Landmarker on MediaPipe's sample hand photos moved
  along gesture paths (circles of different speeds/sizes/frame rates, counter-clockwise, lines, random movement,
  swipes, occlusion, dropouts). A full story is replayed from those recordings through the state machine.
- `node scripts/e2e-fake-camera.mjs <images-dir>` (after `npm run build`): the production build in headless Chromium
  with the real model and a scripted camera; checks every stage, wrong-stage gestures, counter-clockwise rejection,
  charge drain, that the camera is not requested before the visitor chooses it, that a fist or a brief open hand
  does not open the gift while a held open palm does, the whole surprise (riddle, one spin, the song only after PLAY
  with a stand-in YouTube API, ENDED → reveal, final riddle, hunt, replay reset, and the real failure path with
  YouTube blocked), restart, exit (all camera tracks stopped),
  camera restart and console errors. On slow software renderers run it with `XMAS_SLOW=3` (5 on very slow machines); `XMAS_DIST=<dir>` tests another
  build.
- Real devices: see the device checklist in the V2 notes; synthetic tests do not replace a real camera.

## Known limitations

- "Millions" of particles: the default caps are 45k–160k so phones stay at 30 fps+; desktops with strong GPUs can try
  `?particles=1000000`.
- Hand detection runs on the main thread (GPU delegate, CPU fallback) at 12–24 Hz. A Web Worker would free more
  frame time but MediaPipe's GPU delegate in workers is not reliable on iOS Safari yet.
- Voice answers depend on the browser: Chrome and Edge send the audio to their online recognition services, Safari
  uses Siri / Dictation (it must be enabled), Firefox has no speech recognition (the typed answer is shown instead).
  Narration voices differ per device; where none is available the riddle is simply read on screen.
- The troll song needs YouTube to be reachable and the video to allow embedding; some school or office networks
  block it, and then the fallback appears.
- Very low light or a hand partially outside the frame reduces tracking accuracy; the touch fallback is always active.
