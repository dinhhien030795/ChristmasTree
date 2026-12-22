import { AudioManager } from '../audio/AudioManager';
import { ChristmasScene, PRE_EXPLOSION } from '../scene/ChristmasScene';
import { GestureRecognizer, type GestureEvent, type TrackingState } from '../tracking/GestureRecognizer';
import type { CircleDirection } from '../tracking/gestureDetectors';
import type { HandPose } from '../tracking/handFeatures';
import { CameraError, HandTrackingManager, type HandFrame } from '../tracking/HandTrackingManager';
import { PointerGestureInput } from '../tracking/PointerGestureInput';
import { GiftOpenHold } from './giftHold';
import { handFraming, type FramingHint } from '../tracking/handFraming';
import { SurpriseController } from '../surprise/SurpriseController';
import { ExperienceStateManager, isSurprise, isWheelHand, gestureToEvent, stateIndex, type ExperienceState } from './ExperienceStateManager';
import { EDITION, IS_FAMILY } from './edition';
import { clamp, damp, easeInOutCubic, smoothstep } from './math';
import type { PerfSnapshot } from './PerformanceMonitor';
import { initialGift, saveLocalGift, type GiftConfig, type GiftText } from './giftConfig';
import { detectQuality, rememberSafeGraphics, type QualitySettings } from './quality';
import { Store } from './store';

export type CameraStatus = 'off' | 'starting' | 'live' | 'stalled' | 'unavailable';
export type InputMode = 'hand' | 'pointer';

export interface UIState {
  phase: ExperienceState;
  loading: boolean;
  cameraStatus: CameraStatus;
  cameraError: string | null;
  inputMode: InputMode;
  handPresent: boolean;
  tracking: TrackingState;
  pose: HandPose;
  gesture: string; // human label of the currently recognized gesture
  recognized: string | null; // short-lived "recognized!" toast
  muted: boolean;
  framing: FramingHint; // too close / too far / partly out of frame (hand mode)
  previewOn: boolean;
  quality: string;
  debug: boolean;
  graphics: 'ok' | 'recovering' | 'failed'; // WebGL context health
}

/** Live high-frequency values read by the UI in its own rAF (no React re-render). */
export interface LiveValues {
  charge: number;
  rotation: number;
  swipe: number;
  formation: number;
  fps: number;
  lastFrame: HandFrame | null;
  rotationDir: CircleDirection;
  rotationAcceptedAt: number; // performance.now() of the last accepted clockwise movement
  rotationTracking: boolean; // open palm is stable and the circle is being followed
  extension: number[]; // thumb..pinky 0..1
  giftHold: number; // 0..1 open-palm hold that unwraps the gift
  perf: PerfSnapshot;
}

/** How often a lost WebGL context is replaced before giving up, and the pause before each try. */
const MAX_REBUILDS = 3;
const REBUILD_DELAY_MS = 400;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const untilVisible = () =>
  new Promise<void>((r) => {
    if (!document.hidden) return r();
    const check = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', check);
      r();
    };
    document.addEventListener('visibilitychange', check);
  });
const CHARGE_SECONDS = 2.8;
const DISCHARGE_SECONDS = 1.6;
const EXPLOSION_SECONDS = 4.2 + PRE_EXPLOSION;
/** How far the hand's circle alone forms the greeting; the rest finishes after the gesture. */
const GESTURE_FORMATION = 0.85;
/** Time to finish the remaining formation once the circle completes. */
const FORMATION_FINISH_SECONDS = 2.2;
/** Family edition: how much of the photo's snow the circle alone gathers, then the rest, then time to look at it. */
const GESTURE_FAMILY = 0.6;
const FAMILY_FINISH_SECONDS = 3;
const FAMILY_HOLD_SECONDS = 9;
/** Without the photo by now (slow network), the story goes on to the greeting. */
const FAMILY_WAIT_SECONDS = 12;
/** The photo melts into the greeting more slowly than a circle finishes it. */
const FAMILY_TO_GREETING_SECONDS = 4.5;
const TEXT_LIFT = 11;
/** A hand frame older than this is stale: the camera or detector stopped delivering. */
const STALE_FRAME_MS = 400;

/**
 * Experience — the orchestrator. Wires the hand tracker, gesture recognizer,
 * pointer fallback, state machine, 3D scene and audio together. All per-frame
 * logic runs inside the scene's render loop; React only sees `ui` changes.
 */
export class Experience {
  quality: QualitySettings;
  readonly fsm = new ExperienceStateManager(EDITION);
  /** Replaced by a lighter one when the browser loses the WebGL context (see recoverGraphics). */
  scene: ChristmasScene;
  readonly tracking: HandTrackingManager;
  readonly recognizer = new GestureRecognizer();
  readonly pointer: PointerGestureInput;
  readonly audio = new AudioManager();
  readonly ui: Store<UIState>;
  /** Personalisation for the card (local only; see giftConfig.ts). */
  readonly gift: Store<GiftConfig>;
  /** Santa's surprise after the gift (riddles, wheel, song, treasure hunt): DOM + audio only. */
  readonly surprise: SurpriseController;
  readonly live: LiveValues = {
    charge: 0,
    rotation: 0,
    swipe: 0,
    formation: 0,
    fps: 60,
    lastFrame: null,
    rotationDir: 'none',
    rotationAcceptedAt: -Infinity,
    rotationTracking: false,
    extension: [0, 0, 0, 0, 0],
    giftHold: 0,
    perf: null as unknown as PerfSnapshot,
  };

  private charge = 0;
  private formation = 0;
  /** Family edition: 0..1 snow gathered into the photo, seconds it has been complete, and the tree presents' size. */
  private family = 0;
  private familyHold = 0;
  private presents = 1;
  private stageTime = 0;
  private toastTimer = 0;
  private disposers: (() => void)[] = [];
  private pendingHandFrame: HandFrame | null = null;
  private lastGestureLabelAt = 0;
  lastPointerUse = 0;
  private lastTick = 0;
  private snowReadability = 0;
  private trailActive = false;
  private giftHold = new GiftOpenHold();
  private framingCandidate: FramingHint = null;
  private framingSince = 0;
  private lastHandFrameAt = 0;
  private spin = 0;
  private finishRate = 0.1;
  private baseDetectionFps: number;

  constructor(private container: HTMLElement) {
    this.quality = detectQuality();
    this.scene = new ChristmasScene(container, this.quality);
    this.tracking = new HandTrackingManager(this.quality.handDetectionFps);
    this.baseDetectionFps = this.quality.handDetectionFps;
    this.surprise = new SurpriseController(this.fsm, this.audio, () => this.quality.reducedMotion);
    this.surprise.setSound(localStorage.getItem('xmas-muted') === '1', this.audio.volumes.music);
    this.live.perf = this.scene.perf.snapshot;
    this.pointer = new PointerGestureInput(container) /* not the canvas: that one can be replaced */;
    const muted = localStorage.getItem('xmas-muted') === '1';
    this.ui = new Store<UIState>({
      phase: 'IDLE',
      loading: true,
      cameraStatus: 'off',
      cameraError: null,
      inputMode: 'hand',
      handPresent: false,
      tracking: 'searching',
      pose: 'none',
      gesture: '',
      recognized: null,
      muted,
      framing: null,
      previewOn: false,
      quality: this.quality.tier,
      debug: new URLSearchParams(location.search).get('debug') === '1',
      graphics: 'ok',
    });

    this.disposers.push(
      this.fsm.onTransition((to, from) => this.onEnter(to, from)),
      this.recognizer.on((e) => this.onGesture(e, 'hand')),
      this.pointer.on((e) => this.onGesture(e, 'pointer')),
      this.tracking.onFrame((f) => {
        this.pendingHandFrame = f;
        this.live.lastFrame = f;
      }),
    );
    this.tracking.onFailure = (err) => this.fallbackToPointer(err);
    this.tracking.onStatus = (st) => this.ui.set({ cameraStatus: st === 'stalled' ? 'stalled' : 'live' });
    this.gift = new Store<GiftConfig>(initialGift());
    // Audio may only start after a user gesture: the first tap / key anywhere unlocks it.
    const unlock = () => {
      if (!this.audio.started && !this.ui.get().muted) void this.audio.start(false);
      this.surprise.riddles.narrator.unlock(); // iOS speaks only after a first utterance inside a tap
    };
    window.addEventListener('pointerdown', unlock, { once: true, capture: true });
    window.addEventListener('keydown', unlock, { once: true, capture: true });
    // Opening: the pointer gives a gentle parallax (the hand does this once tracking runs).
    const onMove = (e: PointerEvent) => {
      if (this.fsm.state !== 'IDLE') return;
      this.scene.setParallax((e.clientX / window.innerWidth - 0.5) * 2, (e.clientY / window.innerHeight - 0.5) * 2);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    this.disposers.push(
      () => window.removeEventListener('pointerdown', unlock, { capture: true }),
      () => window.removeEventListener('keydown', unlock, { capture: true }),
      () => window.removeEventListener('pointermove', onMove),
    );
    (window as unknown as { __xmasPerf?: () => PerfSnapshot }).__xmasPerf = () => ({ ...this.scene.perf.snapshot });
    // ?debug=1 exposes the engine for console inspection and automated browser checks
    if (this.ui.get().debug) (window as unknown as { __xmas?: Experience }).__xmas = this;
    this.connectScene();
  }

  private connectScene() {
    const scene = this.scene;
    scene.onFrame((dt) => this.tick(dt));
    scene.onContextLost = () => void this.recoverGraphics();
    this.live.perf = scene.perf.snapshot;
    scene.start();
    void this.load(scene);
  }

  private rebuilds = 0;
  private recovering = false;
  private disposed = false;

  /**
   * The graphics card gave up: build a new, lighter scene on a new canvas and carry on where the story
   * can carry on. Gestures before the gift start again from the tree; the surprise keeps its place.
   */
  private async recoverGraphics() {
    if (this.recovering || this.disposed) return;
    this.recovering = true;
    console.warn('[Experience] WebGL context lost, rebuilding the scene in light mode');
    rememberSafeGraphics();
    this.ui.set({ graphics: 'recovering' });
    this.scene.onContextLost = null;
    this.scene.dispose();
    let rebuilt = false;
    while (!rebuilt && this.rebuilds < MAX_REBUILDS) {
      await wait(REBUILD_DELAY_MS * ++this.rebuilds); // the GPU process may need a moment
      await untilVisible();
      if (this.disposed) return;
      try {
        this.quality = detectQuality(true);
        this.scene = new ChristmasScene(this.container, this.quality);
        rebuilt = true;
      } catch (e) {
        console.warn('[Experience] WebGL is not back yet', e);
      }
    }
    this.recovering = false;
    if (!rebuilt) {
      this.ui.set({ graphics: 'failed' });
      return;
    }
    const s = this.fsm.state;
    if (isSurprise(s)) this.scene.showOpenGift();
    this.scene.setState(s);
    this.scene.setBackdrop(isSurprise(s));
    this.presents = 1;
    this.connectScene();
    if (!isSurprise(s) && !['IDLE', 'CAMERA_INITIALIZING', 'READY'].includes(s)) this.fsm.dispatch('RESTART');
    this.ui.set({ graphics: 'ok', quality: this.quality.tier });
  }

  private async load(scene: ChristmasScene) {
    await scene.typography.init();
    if (scene !== this.scene) return; // replaced while loading
    scene.prepareTypography();
    await scene.warmup();
    if (scene === this.scene) this.ui.set({ loading: false });
    void scene.loadFamilyPhoto(); // after the first frames, so it never delays the opening
  }

  // ------------------------------------------------------------------ lifecycle

  /** Called from the Start button (a user gesture). */
  async start() {
    if (!this.fsm.dispatch('START')) return;
    void this.audio.start(this.ui.get().muted);
    this.ui.set({ cameraStatus: 'starting', cameraError: null });
    try {
      await this.tracking.start();
      if (this.fsm.state !== 'CAMERA_INITIALIZING') {
        this.tracking.stop(); // user exited while we were waiting
        return;
      }
      // On phones the preview is on by default so people can see their hand is in frame.
      this.ui.set({ cameraStatus: 'live', inputMode: 'hand', previewOn: this.quality.isMobile });
      this.fsm.dispatch('CAMERA_READY');
    } catch (e) {
      const err = e instanceof CameraError ? e : new CameraError('unknown', String(e));
      console.warn('[Experience] camera unavailable:', err.kind, err.message);
      this.fallbackToPointer(err);
      this.fsm.dispatch('CAMERA_UNAVAILABLE');
    }
  }

  /** Start without the camera (the user chose touch / mouse): the whole story works with the pointer. */
  startWithoutCamera() {
    if (!this.fsm.dispatch('START')) return;
    void this.audio.start(this.ui.get().muted);
    this.ui.set({ cameraStatus: 'off', cameraError: null, inputMode: 'pointer', previewOn: false, handPresent: false });
    this.fsm.dispatch('CAMERA_UNAVAILABLE');
  }

  /** Updates the card text (and keeps it on this device only). */
  setGiftText(t: GiftText) {
    this.gift.set({ ...t, source: 'local' });
    saveLocalGift(t);
  }

  /** Sets or clears the local photo; the previous object URL is released. */
  setGiftPhoto(url: string | null) {
    const prev = this.gift.get().photo;
    if (prev && prev !== url) URL.revokeObjectURL(prev);
    this.gift.set({ photo: url });
  }

  private fallbackToPointer(err: CameraError) {
    const friendly: Record<string, string> = {
      denied: 'Camera access was blocked. You can still play with touch or mouse.',
      'not-found': 'No camera found. Play with touch or mouse instead.',
      'in-use': 'Your camera is busy in another app. Play with touch or mouse instead.',
      insecure: 'Camera needs a secure (https) connection. Play with touch or mouse instead.',
      unsupported: 'This browser can’t use the camera. Play with touch or mouse instead.',
      model: 'Hand tracking couldn’t start on this device. Play with touch or mouse instead.',
      timeout: 'The camera took too long to start. Play with touch or mouse, or try the camera again.',
      ended: 'The camera was disconnected. Play with touch or mouse, or try the camera again.',
      unknown: 'The camera couldn’t start. Play with touch or mouse instead.',
    };
    this.ui.set({ cameraStatus: 'unavailable', cameraError: friendly[err.kind] ?? friendly.unknown, inputMode: 'pointer', previewOn: false, handPresent: false });
    this.recognizer.clearHand(); // drop any held pose immediately
  }

  restart() {
    if (!this.fsm.dispatch('RESTART')) return;
  }

  exit() {
    this.tracking.stop();
    this.recognizer.clearHand();
    this.audio.chargeStop();
    this.fsm.dispatch('EXIT');
    this.ui.set({ cameraStatus: 'off', previewOn: false, handPresent: false });
  }

  async retryCamera() {
    if (this.tracking.isRunning) return;
    this.ui.set({ cameraStatus: 'starting', cameraError: null });
    try {
      await this.tracking.start();
      if (!this.tracking.isRunning || this.fsm.state === 'IDLE') {
        if (this.fsm.state === 'IDLE') this.tracking.stop();
        return; // cancelled (exit during start)
      }
      this.recognizer.reset();
      this.ui.set({ cameraStatus: 'live', inputMode: 'hand', cameraError: null });
    } catch (e) {
      this.fallbackToPointer(e instanceof CameraError ? e : new CameraError('unknown', String(e)));
    }
  }

  toggleMute() {
    const muted = !this.ui.get().muted;
    localStorage.setItem('xmas-muted', muted ? '1' : '0');
    this.ui.set({ muted });
    if (!this.audio.started && !muted) void this.audio.start(false);
    this.audio.setMuted(muted);
    this.surprise.setSound(muted, this.audio.volumes.music);
  }

  /** Independent music / effects volume (0..1), remembered on this device. */
  setVolume(kind: 'music' | 'sfx', v: number) {
    this.audio.setVolumes({ [kind]: clamp(v) });
    this.surprise.setSound(this.ui.get().muted, this.audio.volumes.music);
  }

  togglePreview() {
    this.ui.set({ previewOn: !this.ui.get().previewOn });
  }

  // ------------------------------------------------------------------ state entry

  private onEnter(to: ExperienceState, from: ExperienceState) {
    this.stageTime = 0;
    this.ui.set({ phase: to });
    this.scene.setState(to);
    this.scene.setBackdrop(isSurprise(to));
    this.audio.setStage(to);
    switch (to) {
      case 'IDLE':
      case 'READY':
        if (from !== 'CAMERA_INITIALIZING' && from !== 'CHARGING') this.resetStory();
        if (from === 'CHARGING') this.audio.chargeStop();
        break;
      case 'CHARGING':
        this.audio.chargeStart();
        this.toast('Fist detected — charging the magic');
        break;
      case 'WAITING_FOR_OPEN_PALM':
        this.audio.sparkle(4);
        break;
      case 'EXPLODING':
        this.audio.chargeStop();
        this.audio.explosion();
        this.scene.explode();
        this.toast('Magic released!');
        break;
      case 'WAITING_FOR_CLOCKWISE_ROTATION':
        this.recognizer.resetRotation();
        this.pointer.resetRotation();
        this.spin = 0;
        this.scene.prepareTypography(); // match the current screen shape
        break;
      case 'FORMING_FAMILY':
        this.audio.formationChime();
        this.familyHold = 0;
        this.toast('Clockwise circle — the snow is gathering');
        break;
      case 'FORMING_MESSAGE':
        if (IS_FAMILY) {
          this.audio.sparkle(8);
          this.spin = 0; // the greeting starts from the photo, not from the hand's circle
          this.finishRate = 1 / FAMILY_TO_GREETING_SECONDS;
          break;
        }
        this.audio.formationChime();
        this.scene.formationBurst();
        // finish the remaining formation smoothly from wherever the hand left it
        this.finishRate = Math.max(0.12, (1 - this.formation) / FORMATION_FINISH_SECONDS);
        this.toast('Clockwise circle — the snow is gathering');
        break;
      case 'WAITING_FOR_UPWARD_SWIPE':
        this.recognizer.resetSwipe();
        break;
      case 'REVEALING_GIFT':
        this.toast('Swipe up — your gift is arriving');
        this.audio.giftReveal();
        break;
      case 'WAITING_FOR_GIFT_OPEN':
        this.giftHold.reset();
        break;
      case 'OPENING_GIFT':
        this.live.giftHold = 0;
        this.scene.cam.setCharge(0);
        this.scene.openGift();
        this.audio.giftOpen();
        break;
    }
    this.surprise.enter(to, from);
  }

  private resetStory() {
    this.charge = 0;
    this.formation = 0;
    this.family = 0;
    this.live.charge = 0;
    this.live.rotation = 0;
    this.live.formation = 0;
    this.spin = 0;
    this.scene.reset();
    this.recognizer.reset();
    this.pointer.resetRotation();
  }

  private toast(msg: string) {
    this.ui.set({ recognized: msg });
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.ui.set({ recognized: null }), 2200);
  }

  // ------------------------------------------------------------------ gestures

  private onGesture(e: GestureEvent, source: 'hand' | 'pointer') {
    if (source === 'pointer' && e !== 'fist') this.lastPointerUse = performance.now();
    const ev = gestureToEvent(this.fsm.state, e, this.fsm.timeInState, source);
    if (ev) this.fsm.dispatch(ev);
  }

  // ------------------------------------------------------------------ per frame

  private tick(_renderDt: number) {
    // Logic runs on wall-clock time (capped), so gesture timing is identical on
    // slow devices where the render delta is clamped for animation stability.
    const now = performance.now();
    const dt = this.lastTick ? Math.min(0.25, (now - this.lastTick) / 1000) : 1 / 60;
    this.lastTick = now;
    this.stageTime += dt;

    // feed the newest hand frame (tracking runs at its own rate)
    const frame = this.pendingHandFrame;
    this.pendingHandFrame = null;
    let snap = this.recognizer.snapshot;
    if (frame) {
      this.lastHandFrameAt = frame.time;
      snap = this.recognizer.update(frame.landmarks, frame.time, frame.aspect, frame.confidence);
      this.scene.perf.trackingLatency(now - frame.time);
    } else if (snap.handPresent && now - this.lastHandFrameAt > STALE_FRAME_MS) {
      // Stale landmarks must never keep a gesture alive (camera stalled, tab throttled, detector died).
      snap = this.recognizer.update(null, now);
    }
    if (frame || !snap.handPresent) {
      const ui = this.ui.get();
      if (snap.handPresent !== ui.handPresent || snap.tracking !== ui.tracking || snap.pose !== ui.pose) {
        this.ui.set({ handPresent: snap.handPresent, tracking: snap.tracking, pose: snap.pose });
      }
      if (snap.palm) this.scene.setParallax((snap.palm.x - 0.5) * 2, (snap.palm.y - 0.5) * 2);
    }
    this.live.extension = snap.features?.extension ?? [0, 0, 0, 0, 0];
    if (snap.lastGestureLatency) this.scene.perf.gestureLatency(snap.lastGestureLatency);

    const s = this.fsm.state;
    const fistHeld = snap.fistHeld || this.pointer.held;
    // During a brief detection dropout the stable fist is kept (no flicker), but it must not keep
    // charging on stale data: the charge pauses until the hand is seen again or is declared lost.
    // "Fresh" scales with the measured detection interval (slow devices detect at 12-15 Hz).
    const detectHz = this.tracking.stats.detectHz || this.tracking.detectionRate;
    const freshMs = Math.max(180, 2.5 * (1000 / Math.max(1, detectHz)));
    const handFresh = this.pointer.held || now - snap.lastSeenAt < freshMs;

    // ---- charging ----
    if (s === 'READY' && fistHeld && handFresh && this.fsm.timeInState > 300) this.fsm.dispatch('FIST_DETECTED');
    if (this.fsm.state === 'CHARGING') {
      const rate = fistHeld ? (handFresh ? 1 / CHARGE_SECONDS : 0) : -1 / DISCHARGE_SECONDS;
      this.charge = clamp(this.charge + dt * rate);
      this.audio.setCharge(this.charge);
      if (this.charge >= 1) this.fsm.dispatch('CHARGE_COMPLETE');
      else if (this.charge <= 0 && !fistHeld) this.fsm.dispatch('CHARGE_CANCELLED');
    }
    if (this.fsm.state === 'WAITING_FOR_OPEN_PALM') this.charge = 1;
    // keep the tree fully charged through the energy pulse, then hand over to the particles
    this.scene.setCharge(this.fsm.state === 'EXPLODING' ? (this.stageTime < PRE_EXPLOSION ? 1 : 0) : this.charge);
    this.live.charge = this.charge;

    // ---- explosion settles ----
    if (this.fsm.state === 'EXPLODING' && this.stageTime > EXPLOSION_SECONDS) this.fsm.dispatch('EXPLOSION_COMPLETE');

    // ---- clockwise circle: the hand's progress directly drives the formation ----
    const usePointer = this.pointer.rotationProgress > snap.rotationProgress;
    const rot = usePointer ? this.pointer.rotationProgress : snap.rotationProgress;
    const circle = usePointer ? this.pointer.circleState : snap.circle;
    if (this.fsm.state === 'WAITING_FOR_CLOCKWISE_ROTATION') {
      this.live.rotation = rot;
      this.audio.circleProgress(rot);
      this.live.rotationDir = circle.direction;
      this.live.rotationAcceptedAt = circle.lastAcceptedAt;
      this.live.rotationTracking = circle.tracking || this.pointer.held;
      // Follow the gesture smoothly: quick to advance, slow to recede when the hand pauses,
      // so particles settle instead of snapping back.
      const now = IS_FAMILY ? this.family : this.formation;
      const goal = rot * (IS_FAMILY ? GESTURE_FAMILY : GESTURE_FORMATION);
      const next = now + (goal - now) * (goal > now ? damp(6, dt) : damp(0.6, dt));
      this.spin += (rot * 3.6 - this.spin) * damp(5, dt);
      if (IS_FAMILY) {
        // the snow has nowhere to land until the photo has loaded
        this.family = this.scene.familyPhoto === 'ready' ? next : 0;
        this.scene.setFamily(this.family, 0);
      } else {
        this.formation = next;
        this.scene.setFormation(next);
      }
      this.scene.setSwirl(this.spin);
    }

    // ---- golden light trail follows the palm (or the pointer) while the circle is drawn ----
    if (this.fsm.state === 'WAITING_FOR_CLOCKWISE_ROTATION' || ((this.fsm.state === 'FORMING_MESSAGE' || this.fsm.state === 'FORMING_FAMILY') && this.stageTime < 0.8)) {
      if (this.pointer.held) this.scene.setTrailPoint(this.pointer.screen.x, this.pointer.screen.y);
      else if (frame && snap.handPresent && snap.palm && (snap.pose === 'open' || snap.circle.tracking)) this.scene.setTrailPoint(snap.palm.x, snap.palm.y);
      else if (!snap.handPresent || (frame && snap.pose !== 'open' && !snap.circle.tracking)) this.scene.setTrailPoint(null);
    } else if (this.trailActive) this.scene.setTrailPoint(null);
    this.trailActive = this.fsm.state === 'WAITING_FOR_CLOCKWISE_ROTATION' || this.fsm.state === 'FORMING_MESSAGE' || this.fsm.state === 'FORMING_FAMILY';

    if (IS_FAMILY) this.tickFamily(dt);

    // ---- typography formation finishes after the gesture ----
    if (this.fsm.state === 'FORMING_MESSAGE') {
      this.formation = clamp(this.formation + dt * this.finishRate);
      this.spin += (3.6 * 1.25 - this.spin) * damp(2, dt);
      this.scene.setFormation(this.formation);
      this.scene.setSwirl(this.spin);
      if (this.formation >= 1 && this.stageTime > 0.5) this.fsm.dispatch('FORMATION_COMPLETE');
    }
    // thin and dim the snowfall while the greeting forms and is read (readability + frame time)
    const light = this.fsm.state === 'WAITING_FOR_CLOCKWISE_ROTATION' || this.fsm.state === 'FORMING_FAMILY';
    const textStage = this.fsm.state === 'FORMING_MESSAGE' || this.fsm.state === 'WAITING_FOR_UPWARD_SWIPE' || this.fsm.state === 'GREETING';
    const goal = textStage ? 1 : light ? 0.5 : 0;
    const next = this.snowReadability + (goal - this.snowReadability) * Math.min(1, dt * 1.5);
    if (Math.abs(next - this.snowReadability) > 1e-3) this.scene.snow.setReadability(next);
    this.snowReadability = next;
    this.live.formation = this.formation;
    this.live.swipe = snap.swipeProgress;

    // ---- gift reveal ----
    if (stateIndex(this.fsm.state) >= stateIndex('REVEALING_GIFT')) {
      const t = this.fsm.state === 'REVEALING_GIFT' ? this.stageTime : 99;
      const lift = easeInOutCubic(t / 2.6) * TEXT_LIFT;
      this.scene.setTextLift(lift, 1 - clamp((t - 1.2) / 1.6));
      if (this.fsm.state === 'REVEALING_GIFT') {
        if (this.stageTime > 0.6 && this.scene.gift.progress(this.scene.time) === 0) this.scene.revealGift();
        if (this.scene.gift.progress(this.scene.time) >= 1) this.fsm.dispatch('GIFT_REVEALED');
      }
    }

    // ---- unwrap: hold a still open palm (a tap is routed in onGesture) ----
    if (this.fsm.state === 'WAITING_FOR_GIFT_OPEN') {
      const open = !this.pointer.held && snap.handPresent && snap.pose === 'open';
      const prev = this.giftHold.progress;
      const fire = this.giftHold.update(dt * 1000, this.fsm.timeInState, open, handFresh, snap.palm);
      const p = this.giftHold.progress;
      if (prev === 0 && p > 0) this.audio.sparkle(2);
      this.live.giftHold = p;
      this.scene.gift.setTension(p);
      this.scene.cam.setCharge(p * 0.6);
      if (fire) this.fsm.dispatch('OPEN_GIFT');
    }
    if (this.fsm.state === 'OPENING_GIFT' && this.scene.gift.openProgress(this.scene.time) >= 1) this.fsm.dispatch('GIFT_OPENED');
    // Santa's Magic Spin reuses this frame's recognizer result (no second detector); fresh,
    // confidently tracked frames only, and only while the camera is the input
    const wheelHand = isWheelHand(this.fsm.state) && this.tracking.isRunning
      ? { present: snap.handPresent && handFresh && !this.pointer.held && snap.tracking === 'tracking', pose: snap.pose === 'open' ? ('open' as const) : snap.pose === 'fist' ? ('fist' as const) : ('other' as const) }
      : null;
    this.surprise.tick(now, dt * 1000, wheelHand);

    // ---- gesture label for UI feedback (throttled) ----
    if (now - this.lastGestureLabelAt > 120) {
      this.lastGestureLabelAt = now;
      this.ui.set({ gesture: this.gestureLabel(snap.handPresent, snap.pose, fistHeld, rot) });
      this.updateFraming(now);
      this.live.fps = this.scene.fps;
      this.adaptTracking();
    }
  }

  /** Family edition: the snow finishes the photo, the photo stays a while, then melts into the greeting. */
  private tickFamily(dt: number) {
    const s = this.fsm.state;
    if (s === 'FORMING_FAMILY') {
      const photo = this.scene.familyPhoto;
      if (photo === 'ready') this.family = clamp(this.family + dt * ((1 - GESTURE_FAMILY) / FAMILY_FINISH_SECONDS));
      if (this.family >= 1) this.familyHold += dt;
      this.scene.setSwirl(this.spin);
      this.scene.setFamily(this.family, smoothstep(0.72, 1, this.family));
      if (this.familyHold > FAMILY_HOLD_SECONDS || photo === 'failed' || (photo === 'loading' && this.stageTime > FAMILY_WAIT_SECONDS)) this.fsm.dispatch('FAMILY_SHOWN');
    } else if (s === 'FORMING_MESSAGE') this.scene.setFamily(this.family, this.family * (1 - smoothstep(0, 0.35, this.formation)));
    // the presents around the tree make room for the photo and stay away: this story has no gift
    const presents = stateIndex(s) >= stateIndex('WAITING_FOR_CLOCKWISE_ROTATION') ? 0 : 1;
    if (presents !== this.presents) {
      const next = this.presents + (presents - this.presents) * damp(1.8, dt);
      this.presents = Math.abs(presents - next) < 0.002 ? presents : next;
      this.scene.tree.setGiftScale(this.presents);
    }
  }

  /** Framing advice, shown only once it has held for a moment so it never flickers. */
  private updateFraming(now: number) {
    const f = this.live.lastFrame;
    const fresh = this.ui.get().inputMode === 'hand' && f && now - f.time < STALE_FRAME_MS;
    const hint = fresh ? handFraming(f.raw, f.aspect) : null;
    if (hint !== this.framingCandidate) {
      this.framingCandidate = hint;
      this.framingSince = now;
    }
    if (hint !== this.ui.get().framing && now - this.framingSince > (hint ? 600 : 350)) this.ui.set({ framing: hint });
  }

  /** Keeps hand tracking responsive without starving rendering on slow devices. */
  private adaptTracking() {
    const p = this.scene.perf.snapshot;
    const t = this.tracking.stats;
    p.detectHz = t.detectHz;
    p.detectMs = t.detectMs;
    p.delegate = t.delegate;
    if (!this.tracking.isRunning) return;
    // Detection runs on the main thread: when frames are slow AND detection is expensive,
    // detect less often (never below 12 Hz, which still tracks a swipe); restore when healthy.
    let fps = this.baseDetectionFps;
    // the surprise stages are button-driven (keep the camera warm for a replay but barely detect),
    // except the wheel, which can be spun by hand
    if (isSurprise(this.fsm.state) && !isWheelHand(this.fsm.state)) fps = 4;
    if (p.fps < 24 && t.detectMs > 12) fps = Math.max(12, this.baseDetectionFps - 6);
    else if (p.fps < 40 && t.detectMs > 20) fps = Math.max(12, this.baseDetectionFps - 4);
    if (fps !== this.tracking.detectionRate) this.tracking.setDetectionFps(fps);
  }

  private gestureLabel(present: boolean, pose: string, fistHeld: boolean, rot: number): string {
    const s = this.fsm.state;
    if (this.pointer.held && !present) return s === 'WAITING_FOR_CLOCKWISE_ROTATION' ? 'Circling' : 'Holding';
    if (!present) return this.ui.get().inputMode === 'hand' ? (this.quality.isMobile ? 'Hold the phone at arm’s length · show your hand' : 'Show your hand') : '';
    if (s === 'WAITING_FOR_CLOCKWISE_ROTATION' && rot > 0.05) return `Circling ${Math.round(rot * 100)}%`;
    if (fistHeld) return 'Fist';
    if (pose === 'open') return 'Open palm';
    if (pose === 'occluded') return 'Move your hand fully into view';
    if (pose === 'partial') return 'Partly open hand';
    return 'Hand detected';
  }

  dispose() {
    this.disposed = true;
    this.disposers.forEach((d) => d());
    this.setGiftPhoto(null);
    this.tracking.stop();
    this.pointer.dispose();
    this.surprise.dispose();
    this.audio.dispose();
    this.scene.dispose();
  }
}
