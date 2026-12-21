import { AudioManager } from '../audio/AudioManager';
import { ChristmasScene, PRE_EXPLOSION } from '../scene/ChristmasScene';
import { GestureRecognizer, type GestureEvent, type TrackingState } from '../tracking/GestureRecognizer';
import type { CircleDirection } from '../tracking/gestureDetectors';
import type { HandPose } from '../tracking/handFeatures';
import { CameraError, HandTrackingManager, type HandFrame } from '../tracking/HandTrackingManager';
import { PointerGestureInput } from '../tracking/PointerGestureInput';
import { ExperienceStateManager, gestureToEvent, stateIndex, type ExperienceState } from './ExperienceStateManager';
import { clamp, damp, easeInOutCubic } from './math';
import type { PerfSnapshot } from './PerformanceMonitor';
import { detectQuality, type QualitySettings } from './quality';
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
  giftStep: 'close' | 'open'; // unwrap gesture: close the hand, then open it
  muted: boolean;
  previewOn: boolean;
  quality: string;
  debug: boolean;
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
  perf: PerfSnapshot;
}

const CHARGE_SECONDS = 2.8;
const DISCHARGE_SECONDS = 1.6;
const EXPLOSION_SECONDS = 4.2 + PRE_EXPLOSION;
/** How far the hand's circle alone forms the greeting; the rest finishes after the gesture. */
const GESTURE_FORMATION = 0.85;
/** Time to finish the remaining formation once the circle completes. */
const FORMATION_FINISH_SECONDS = 2.2;
const TEXT_LIFT = 11;
/** A hand frame older than this is stale: the camera or detector stopped delivering. */
const STALE_FRAME_MS = 400;

/**
 * Experience — the orchestrator. Wires the hand tracker, gesture recognizer,
 * pointer fallback, state machine, 3D scene and audio together. All per-frame
 * logic runs inside the scene's render loop; React only sees `ui` changes.
 */
export class Experience {
  readonly quality: QualitySettings;
  readonly fsm = new ExperienceStateManager();
  readonly scene: ChristmasScene;
  readonly tracking: HandTrackingManager;
  readonly recognizer = new GestureRecognizer();
  readonly pointer: PointerGestureInput;
  readonly audio = new AudioManager();
  readonly ui: Store<UIState>;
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
    perf: null as unknown as PerfSnapshot,
  };

  private charge = 0;
  private formation = 0;
  private stageTime = 0;
  private toastTimer = 0;
  private disposers: (() => void)[] = [];
  private pendingHandFrame: HandFrame | null = null;
  private lastGestureLabelAt = 0;
  lastPointerUse = 0;
  private lastTick = 0;
  private snowLevel = 1;
  private giftArmed = false;
  private giftTension = 0;
  private lastHandFrameAt = 0;
  private spin = 0;
  private finishRate = 0.1;
  private baseDetectionFps: number;

  constructor(container: HTMLElement) {
    this.quality = detectQuality();
    this.scene = new ChristmasScene(container, this.quality);
    this.tracking = new HandTrackingManager(this.quality.handDetectionFps);
    this.baseDetectionFps = this.quality.handDetectionFps;
    this.live.perf = this.scene.perf.snapshot;
    this.pointer = new PointerGestureInput(this.scene.renderer.domElement);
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
      giftStep: 'close',
      muted,
      previewOn: false,
      quality: this.quality.tier,
      debug: new URLSearchParams(location.search).get('debug') === '1',
    });

    this.disposers.push(
      this.fsm.onTransition((to, from) => this.onEnter(to, from)),
      this.recognizer.on((e) => this.onGesture(e, 'hand')),
      this.pointer.on((e) => this.onGesture(e, 'pointer')),
      this.tracking.onFrame((f) => {
        this.pendingHandFrame = f;
        this.live.lastFrame = f;
      }),
      this.scene.onFrame((dt) => this.tick(dt)),
    );
    this.tracking.onFailure = (err) => this.fallbackToPointer(err);
    this.tracking.onStatus = (st) => this.ui.set({ cameraStatus: st === 'stalled' ? 'stalled' : 'live' });
    (window as unknown as { __xmasPerf?: () => PerfSnapshot }).__xmasPerf = () => ({ ...this.scene.perf.snapshot });
    // ?debug=1 exposes the engine for console inspection and automated browser checks
    if (this.ui.get().debug) (window as unknown as { __xmas?: Experience }).__xmas = this;
    this.scene.start();
    void this.load();
  }

  private async load() {
    await this.scene.typography.init();
    this.scene.prepareTypography();
    await this.scene.warmup();
    this.ui.set({ loading: false });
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
  }

  togglePreview() {
    this.ui.set({ previewOn: !this.ui.get().previewOn });
  }

  // ------------------------------------------------------------------ state entry

  private onEnter(to: ExperienceState, from: ExperienceState) {
    this.stageTime = 0;
    this.ui.set({ phase: to });
    this.scene.setState(to);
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
      case 'FORMING_MESSAGE':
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
        this.giftArmed = false;
        this.ui.set({ giftStep: 'close' });
        break;
      case 'OPENING_GIFT':
        this.giftTension = 0;
        this.scene.gift.setTension(0);
        this.scene.openGift();
        this.audio.giftOpen();
        this.toast('Unwrapping your gift!');
        break;
      case 'COMPLETED':
        this.audio.sparkle(8);
        break;
    }
  }

  private resetStory() {
    this.charge = 0;
    this.formation = 0;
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
    const ev = gestureToEvent(this.fsm.state, e, this.fsm.timeInState, this.giftArmed);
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
      this.live.rotationDir = circle.direction;
      this.live.rotationAcceptedAt = circle.lastAcceptedAt;
      this.live.rotationTracking = circle.tracking || this.pointer.held;
      // Follow the gesture smoothly: quick to advance, slow to recede when the hand pauses,
      // so particles settle instead of snapping back.
      const goal = rot * GESTURE_FORMATION;
      const rate = goal > this.formation ? damp(6, dt) : damp(0.6, dt);
      this.formation += (goal - this.formation) * rate;
      this.spin += (rot * 3.6 - this.spin) * damp(5, dt);
      this.scene.setFormation(this.formation);
      this.scene.setSwirl(this.spin);
    }

    // ---- typography formation finishes after the gesture ----
    if (this.fsm.state === 'FORMING_MESSAGE') {
      this.formation = clamp(this.formation + dt * this.finishRate);
      this.spin += (3.6 * 1.25 - this.spin) * damp(2, dt);
      this.scene.setFormation(this.formation);
      this.scene.setSwirl(this.spin);
      if (this.formation >= 1 && this.stageTime > 0.5) this.fsm.dispatch('FORMATION_COMPLETE');
    }
    // dim falling snow while the greeting is on screen so the letters stay readable
    const textStage = this.fsm.state === 'FORMING_MESSAGE' || this.fsm.state === 'WAITING_FOR_UPWARD_SWIPE';
    this.snowLevel += ((textStage ? 0.4 : 1) - this.snowLevel) * Math.min(1, dt * 1.5);
    this.scene.snow.setIntensity(this.snowLevel);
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

    // ---- unwrap: close the hand (arms it), then open it ----
    if (this.fsm.state === 'WAITING_FOR_GIFT_OPEN') {
      if (fistHeld && this.fsm.timeInState > 400 && !this.giftArmed) {
        this.giftArmed = true;
        this.ui.set({ giftStep: 'open' });
        this.audio.sparkle(3);
      }
      this.giftTension += ((fistHeld ? 1 : 0) - this.giftTension) * Math.min(1, dt * 4);
      this.scene.gift.setTension(this.giftTension);
      this.scene.cam.setCharge(this.giftTension);
    }
    if (this.fsm.state === 'OPENING_GIFT' && this.scene.gift.openProgress(this.scene.time) >= 1) this.fsm.dispatch('GIFT_OPENED');

    // ---- gesture label for UI feedback (throttled) ----
    if (now - this.lastGestureLabelAt > 120) {
      this.lastGestureLabelAt = now;
      this.ui.set({ gesture: this.gestureLabel(snap.handPresent, snap.pose, fistHeld, rot) });
      this.live.fps = this.scene.fps;
      this.adaptTracking();
    }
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
    this.disposers.forEach((d) => d());
    this.tracking.stop();
    this.pointer.dispose();
    this.audio.dispose();
    this.scene.dispose();
  }
}
