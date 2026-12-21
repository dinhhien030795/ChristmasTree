import { OneEuroFilter } from '../core/math';
import { featuresFrom, measureHand, type HandFeatures, type HandMeasurements, type HandPose, type P3 } from './handFeatures';
import { CircleGestureTracker, SwipeUpDetector, type CircleState } from './gestureDetectors';

/**
 * GestureRecognizer
 * -----------------
 * Turns a stream of hand landmarks into stable gestures:
 *  - fist / open palm: smoothed curl scores, hysteresis and stability windows
 *  - clockwise: ONE gesture, a small clockwise circle drawn with a stable open palm
 *  - upward swipe from palm motion history (validated on tracking loss)
 * Tracking loss resets gesture history, and a short recovery grace after the hand
 * reappears prevents accidental triggers from the first (often poor) frames.
 * It is independent from rendering: it only consumes landmarks and emits events.
 */

export type GestureEvent = 'fist' | 'openPalm' | 'clockwise' | 'swipeUp';
export type TrackingState = 'searching' | 'tracking' | 'recovering';

export interface GestureSnapshot {
  handPresent: boolean;
  tracking: TrackingState;
  rawPose: HandPose;
  pose: HandPose; // stable pose
  fistHeld: boolean;
  rotationProgress: number; // 0..1
  circle: CircleState;
  swipeProgress: number; // 0..1
  palm: { x: number; y: number } | null; // 0..1 mirrored screen coords
  features: HandFeatures | null;
  /** Time (ms) from the pose first appearing to its event firing, for the last pose event. */
  lastGestureLatency: number;
  /** Timestamp of the last frame that contained the hand. */
  lastSeenAt: number;
}

/** Stability windows (ms) a raw pose must hold before it becomes the stable pose. */
export const HOLD_MS: Record<HandPose, number> = { none: 250, fist: 200, open: 220, partial: 120, occluded: 120 };
/** Hand missing for longer than this counts as tracking loss. */
export const LOST_MS = 220;
/** After the hand reappears, gestures are ignored for this long. */
export const RECOVERY_MS = 160;
/** Minimum palm visibility (facing the camera) for the circle gesture. */
const CIRCLE_MIN_VISIBILITY = 0.3;
/** Curl smoothing time constant (s): removes single-frame landmark noise, adds ~1 frame of lag. */
const CURL_TAU = 0.06;

export class GestureRecognizer {
  private stablePose: HandPose = 'none';
  private candidate: HandPose = 'none';
  private candidateSince = 0;
  private lastRawPose: HandPose = 'none';
  private lastSeen = -Infinity;
  private recoveredAt = -Infinity;
  private lostHandled = true;
  private lastT = 0;
  private smooth: HandMeasurements | null = null;
  private filterX = new OneEuroFilter(1.2, 1.2);
  private filterY = new OneEuroFilter(1.2, 1.2);
  readonly circle = new CircleGestureTracker();
  readonly swipe = new SwipeUpDetector();
  private rotationArmed = true;
  private lastEventAt: Partial<Record<GestureEvent, number>> = {};
  private listeners = new Set<(e: GestureEvent) => void>();

  snapshot: GestureSnapshot = {
    handPresent: false,
    tracking: 'searching',
    rawPose: 'none',
    pose: 'none',
    fistHeld: false,
    rotationProgress: 0,
    circle: this.circle.state,
    swipeProgress: 0,
    palm: null,
    features: null,
    lastGestureLatency: 0,
    lastSeenAt: -Infinity,
  };

  on(listener: (e: GestureEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: GestureEvent, now: number, cooldown = 700) {
    const last = this.lastEventAt[e] ?? -Infinity;
    if (now - last < cooldown) return;
    this.lastEventAt[e] = now;
    for (const l of this.listeners) l(e);
  }

  private get inRecovery() {
    return this.lastT - this.recoveredAt < RECOVERY_MS;
  }

  /**
   * @param landmarks mirrored isotropic landmarks (see toMirroredSpace) or null if no hand
   * @param aspect video width / height (used to normalise palm x back to 0..1 and for the in-frame check)
   * @param confidence MediaPipe handedness score of the detection (1 when unknown)
   */
  update(landmarks: P3[] | null, now: number, aspect = 1, confidence = 1): GestureSnapshot {
    const dt = this.lastT ? Math.min(0.2, Math.max(0, (now - this.lastT) / 1000)) : 1 / 30;
    this.lastT = now;
    const s = this.snapshot;

    if (!landmarks) {
      // Validate a swipe against the trajectory BEFORE the history is cleared.
      if (!this.lostHandled) {
        this.lostHandled = true;
        if (!this.inRecovery && this.swipe.onLost(now)) this.emit('swipeUp', now, 1200);
      }
      if (now - this.lastSeen > LOST_MS && s.handPresent) this.onTrackingLost();
      // A brief dropout keeps the circle's path (the next sample continues it; huge jumps are
      // rejected by the tracker). Real loss breaks the path in onTrackingLost().
      this.circle.tick(now);
      this.resolveStable(now);
      s.circle = this.circle.state;
      s.rotationProgress = s.circle.progress;
      s.swipeProgress = 0;
      return s;
    }

    if (!s.handPresent) {
      this.recoveredAt = now;
      this.candidate = 'none';
      this.candidateSince = now;
    }
    this.lastSeen = now;
    s.lastSeenAt = now;
    this.lostHandled = false;

    const m = measureHand(landmarks, { aspect, confidence });
    const sm = this.smoothMeasurements(m, dt);
    const f = featuresFrom(sm, this.lastRawPose);
    // Geometry that must not lag (position, size) comes straight from this frame.
    f.palm = m.palm;
    f.palmSize = m.palmSize;
    this.lastRawPose = f.pose;

    const px = this.filterX.filter(f.palm.x / aspect, dt);
    const py = this.filterY.filter(f.palm.y, dt);

    s.handPresent = true;
    s.tracking = this.inRecovery ? 'recovering' : 'tracking';
    s.features = f;
    s.rawPose = f.pose;
    s.palm = { x: px, y: py };
    // During recovery the pose cannot become stable: its timer starts afterwards.
    this.setCandidate(this.inRecovery ? 'none' : f.pose, now);
    this.resolveStable(now);

    // Circle: only a STABLE open palm, still open this frame, facing the camera.
    const eligible = !this.inRecovery && this.stablePose === 'open' && f.pose === 'open' && f.palmVisibility >= CIRCLE_MIN_VISIBILITY;
    s.circle = this.circle.update(px * aspect, py, f.palmSize, now, eligible);
    s.rotationProgress = s.circle.progress;
    if (s.rotationProgress >= 1 && this.rotationArmed) {
      this.rotationArmed = false;
      this.emit('clockwise', now, 0);
    }

    // Swipes use the raw palm position: filtering would add lag to a fast motion.
    if (!this.inRecovery) {
      if (this.swipe.update(m.palm.x, m.palm.y, now, m.palmSize)) this.emit('swipeUp', now, 1200);
      s.swipeProgress = this.swipe.progress();
    } else s.swipeProgress = 0;
    return s;
  }

  private smoothMeasurements(m: HandMeasurements, dt: number): HandMeasurements {
    const prev = this.smooth;
    if (!prev) {
      this.smooth = { ...m, curl: [...m.curl] };
      return this.smooth;
    }
    const k = 1 - Math.exp(-dt / CURL_TAU);
    prev.curl = prev.curl.map((c, i) => c + (m.curl[i] - c) * k);
    prev.thumb += (m.thumb - prev.thumb) * k;
    prev.palmVisibility += (m.palmVisibility - prev.palmVisibility) * k;
    // occlusion / confidence must react immediately
    prev.inFrame = m.inFrame;
    prev.confidence = m.confidence;
    prev.palm = m.palm;
    prev.palmSize = m.palmSize;
    prev.roll = m.roll;
    return prev;
  }

  private onTrackingLost() {
    const s = this.snapshot;
    s.handPresent = false;
    s.tracking = 'searching';
    s.features = null;
    s.palm = null;
    s.rawPose = 'none';
    this.setCandidate('none', this.lastT);
    this.lastRawPose = 'none';
    this.smooth = null;
    this.circle.break();
    this.swipe.reset();
    this.filterX.reset();
    this.filterY.reset();
  }

  private setCandidate(p: HandPose, now: number) {
    if (p !== this.candidate) {
      this.candidate = p;
      this.candidateSince = now;
    }
  }

  private resolveStable(now: number) {
    const s = this.snapshot;
    if (this.candidate !== this.stablePose && now - this.candidateSince >= HOLD_MS[this.candidate]) {
      const prev = this.stablePose;
      this.stablePose = this.candidate;
      if (this.stablePose === 'open' && prev !== 'open') {
        s.lastGestureLatency = now - this.candidateSince;
        this.emit('openPalm', now, 900);
      }
      if (this.stablePose === 'fist' && prev !== 'fist') {
        s.lastGestureLatency = now - this.candidateSince;
        this.emit('fist', now, 400);
      }
    }
    s.pose = this.stablePose;
    s.fistHeld = this.stablePose === 'fist';
  }

  /** Immediately forgets the hand (camera failed or was switched off). */
  clearHand() {
    this.onTrackingLost();
    this.stablePose = 'none';
    this.candidate = 'none';
    this.lostHandled = true;
    this.snapshot.pose = 'none';
    this.snapshot.fistHeld = false;
    this.snapshot.swipeProgress = 0;
  }

  /** Call when entering the rotation stage so earlier movement doesn't count. */
  resetRotation() {
    this.circle.reset();
    this.rotationArmed = true;
    this.snapshot.rotationProgress = 0;
    this.snapshot.circle = this.circle.state;
  }

  resetSwipe() {
    this.swipe.reset();
  }

  reset() {
    this.resetRotation();
    this.resetSwipe();
    this.stablePose = 'none';
    this.candidate = 'none';
    this.lastRawPose = 'none';
    this.smooth = null;
    this.lastEventAt = {};
  }
}
