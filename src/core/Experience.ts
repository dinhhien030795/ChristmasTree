import { AudioManager } from '../audio/AudioManager';
import { ChristmasScene } from '../scene/ChristmasScene';
import { GestureRecognizer, type GestureEvent } from '../tracking/GestureRecognizer';
import { CameraError, HandTrackingManager, type HandFrame } from '../tracking/HandTrackingManager';
import { PointerGestureInput } from '../tracking/PointerGestureInput';
import { ExperienceStateManager, stateIndex, type ExperienceState } from './ExperienceStateManager';
import { clamp, easeInOutCubic } from './math';
import { detectQuality, type QualitySettings } from './quality';
import { Store } from './store';

export type CameraStatus = 'off' | 'starting' | 'live' | 'unavailable';
export type InputMode = 'hand' | 'pointer';

export interface UIState {
  phase: ExperienceState;
  loading: boolean;
  cameraStatus: CameraStatus;
  cameraError: string | null;
  inputMode: InputMode;
  handPresent: boolean;
  gesture: string; // human label of the currently recognized gesture
  recognized: string | null; // short-lived "recognized!" toast
  giftStep: 'close' | 'open'; // unwrap gesture: close the hand, then open it
  muted: boolean;
  previewOn: boolean;
  quality: string;
}

/** Live high-frequency values read by the UI in its own rAF (no React re-render). */
export interface LiveValues {
  charge: number;
  rotation: number;
  swipe: number;
  formation: number;
  fps: number;
  lastFrame: HandFrame | null;
}

const CHARGE_SECONDS = 2.8;
const DISCHARGE_SECONDS = 1.6;
const EXPLOSION_SECONDS = 4.2;
const FORMATION_SECONDS = 6.0;
const smooth01 = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };
const FAMILY_FORM_SECONDS = 4.0; // snow spirals into the family portrait
const FAMILY_HOLD_SECONDS = 6.0; // time to admire it before it becomes the greeting
const TEXT_LIFT = 11;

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
  readonly live: LiveValues = { charge: 0, rotation: 0, swipe: 0, formation: 0, fps: 60, lastFrame: null };

  private charge = 0;
  private formation = 0;
  private family = 0;
  private giftHide = 0;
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

  constructor(container: HTMLElement) {
    this.quality = detectQuality();
    this.scene = new ChristmasScene(container, this.quality);
    this.tracking = new HandTrackingManager(this.quality.handDetectionFps);
    this.pointer = new PointerGestureInput(this.scene.renderer.domElement);
    const muted = localStorage.getItem('xmas-muted') === '1';
    this.ui = new Store<UIState>({
      phase: 'IDLE',
      loading: true,
      cameraStatus: 'off',
      cameraError: null,
      inputMode: 'hand',
      handPresent: false,
      gesture: '',
      recognized: null,
      giftStep: 'close',
      muted,
      previewOn: false,
      quality: this.quality.tier,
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
      unknown: 'The camera couldn’t start. Play with touch or mouse instead.',
    };
    this.ui.set({ cameraStatus: 'unavailable', cameraError: friendly[err.kind] ?? friendly.unknown, inputMode: 'pointer', previewOn: false });
  }

  restart() {
    if (!this.fsm.dispatch('RESTART')) return;
  }

  exit() {
    this.tracking.stop();
    this.audio.chargeStop();
    this.fsm.dispatch('EXIT');
    this.ui.set({ cameraStatus: 'off', previewOn: false, handPresent: false });
  }

  async retryCamera() {
    if (this.tracking.isRunning) return;
    this.ui.set({ cameraStatus: 'starting', cameraError: null });
    try {
      await this.tracking.start();
      this.ui.set({ cameraStatus: 'live', inputMode: 'hand' });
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
        this.scene.prepareTypography(); // match the current screen shape
        break;
      case 'FORMING_FAMILY':
        this.audio.formationChime();
        this.toast('Clockwise rotation — gathering the snow');
        break;
      case 'FORMING_MESSAGE':
        this.audio.sparkle(6);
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
    this.family = 0;
    this.live.charge = 0;
    this.live.rotation = 0;
    this.live.formation = 0;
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
    const s = this.fsm.state;
    switch (e) {
      case 'openPalm':
        if (s === 'WAITING_FOR_OPEN_PALM') this.fsm.dispatch('OPEN_PALM');
        else if (s === 'WAITING_FOR_GIFT_OPEN' && this.giftArmed) this.fsm.dispatch('OPEN_GIFT');
        break;
      case 'clockwise':
        if (s === 'WAITING_FOR_CLOCKWISE_ROTATION' && this.fsm.timeInState > 400) this.fsm.dispatch('CLOCKWISE_ROTATION');
        break;
      case 'swipeUp':
        if (s === 'WAITING_FOR_UPWARD_SWIPE' && this.fsm.timeInState > 500) this.fsm.dispatch('SWIPE_UP');
        break;
      case 'fist':
        break; // handled continuously in tick() via fistHeld
    }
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
    const snap = frame ? this.recognizer.update(frame.landmarks, frame.time, frame.aspect) : this.recognizer.snapshot;
    if (frame) {
      const present = snap.handPresent;
      if (present !== this.ui.get().handPresent) this.ui.set({ handPresent: present });
      if (snap.palm) this.scene.setParallax((snap.palm.x - 0.5) * 2, (snap.palm.y - 0.5) * 2);
    }

    const s = this.fsm.state;
    const fistHeld = snap.fistHeld || this.pointer.held;

    // ---- charging ----
    if (s === 'READY' && fistHeld && this.fsm.timeInState > 300) this.fsm.dispatch('FIST_DETECTED');
    if (this.fsm.state === 'CHARGING') {
      this.charge = clamp(this.charge + (fistHeld ? dt / CHARGE_SECONDS : -dt / DISCHARGE_SECONDS));
      this.audio.setCharge(this.charge);
      if (this.charge >= 1) this.fsm.dispatch('CHARGE_COMPLETE');
      else if (this.charge <= 0 && !fistHeld) this.fsm.dispatch('CHARGE_CANCELLED');
    }
    if (this.fsm.state === 'WAITING_FOR_OPEN_PALM') this.charge = 1;
    this.scene.setCharge(this.fsm.state === 'EXPLODING' ? 0 : this.charge);
    this.live.charge = this.charge;

    // ---- explosion settles ----
    if (this.fsm.state === 'EXPLODING' && this.stageTime > EXPLOSION_SECONDS) this.fsm.dispatch('EXPLOSION_COMPLETE');

    // ---- rotation: progress pre-pulls particles a little as feedback ----
    const rot = Math.max(snap.rotationProgress, this.pointer.rotationProgress);
    if (this.fsm.state === 'WAITING_FOR_CLOCKWISE_ROTATION') {
      this.live.rotation = rot;
      const pre = rot * 0.1;
      this.family += (pre - this.family) * Math.min(1, dt * 3);
      this.scene.setFamily(this.family);
    }

    // presents around the tree sink into the snow while the family portrait is up
    const hideGifts = this.fsm.state === 'FORMING_FAMILY' ? 1 : 0;
    if (Math.abs(hideGifts - this.giftHide) > 0.001) {
      this.giftHide += (hideGifts - this.giftHide) * Math.min(1, dt * 1.8);
      this.scene.tree.setGiftScale(1 - this.giftHide);
    }

    // ---- family portrait made of snow ----
    if (this.fsm.state === 'FORMING_FAMILY') {
      this.family = clamp(this.family + dt / FAMILY_FORM_SECONDS);
      this.scene.setFamily(this.family);
      if (this.family >= 1 && this.stageTime > FAMILY_FORM_SECONDS * 0.5 + FAMILY_HOLD_SECONDS) this.fsm.dispatch('FAMILY_SHOWN');
    }
    // the solid sculpture condenses as the last flakes land, and melts as the greeting forms
    const famSolid = this.fsm.state === 'FORMING_FAMILY' ? smooth01((this.family - 0.75) / 0.25) * 0.9 : this.fsm.state === 'FORMING_MESSAGE' ? 0.9 * (1 - smooth01(this.formation / 0.25)) : 0;
    this.scene.setFamilySolid(famSolid);

    // ---- typography formation ----
    if (this.fsm.state === 'FORMING_MESSAGE') {
      this.formation = clamp(this.formation + dt / FORMATION_SECONDS);
      this.scene.setFormation(this.formation);
      if (this.formation >= 1 && this.stageTime > 0.5) this.fsm.dispatch('FORMATION_COMPLETE');
    }
    // dim falling snow while the greeting is on screen so the letters stay readable
    const textStage = this.fsm.state === 'FORMING_FAMILY' || this.fsm.state === 'FORMING_MESSAGE' || this.fsm.state === 'WAITING_FOR_UPWARD_SWIPE';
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
    }
  }

  private gestureLabel(present: boolean, pose: string, fistHeld: boolean, rot: number): string {
    const s = this.fsm.state;
    if (this.pointer.held && !present) return s === 'WAITING_FOR_CLOCKWISE_ROTATION' ? 'Circling' : 'Holding';
    if (!present) return this.ui.get().inputMode === 'hand' ? (this.quality.isMobile ? 'Hold the phone at arm’s length · show your hand' : 'Show your hand') : '';
    if (s === 'WAITING_FOR_CLOCKWISE_ROTATION' && rot > 0.05) return `Rotating ${Math.round(rot * 100)}%`;
    if (fistHeld) return 'Fist';
    if (pose === 'open') return 'Open palm';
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
