import { OneEuroFilter } from '../core/math';
import { computeHandFeatures, type HandFeatures, type HandPose, type P3 } from './handFeatures';
import { OrbitRotationTracker, RollRotationTracker, SwipeUpDetector } from './gestureDetectors';

/**
 * GestureRecognizer
 * -----------------
 * Turns a stream of hand landmarks into stable gestures:
 *  - fist / open palm with temporal stability windows (no flicker triggers)
 *  - clockwise rotation from hand roll AND palm trajectory (whichever is larger)
 *  - upward swipe from palm position history
 * It is independent from rendering: it only consumes landmarks and emits events.
 */

export type GestureEvent = 'fist' | 'openPalm' | 'clockwise' | 'swipeUp';

export interface GestureSnapshot {
  handPresent: boolean;
  rawPose: HandPose;
  pose: HandPose; // stable pose
  fistHeld: boolean;
  rotationProgress: number; // 0..1
  swipeProgress: number; // 0..1
  palm: { x: number; y: number } | null; // 0..1 mirrored screen coords
  features: HandFeatures | null;
}

const HOLD_MS: Record<HandPose, number> = { none: 250, fist: 160, open: 260, other: 140 };

export class GestureRecognizer {
  private stablePose: HandPose = 'none';
  private candidate: HandPose = 'none';
  private candidateSince = 0;
  private lastSeen = -Infinity;
  private lastT = 0;
  private filterX = new OneEuroFilter(1.0, 0.8);
  private filterY = new OneEuroFilter(1.0, 0.8);
  private filterRoll = new OneEuroFilter(1.5, 0.3);
  private roll = new RollRotationTracker(70);
  private orbit = new OrbitRotationTracker(270, 0.035);
  private swipe = new SwipeUpDetector(0.16, 0.55);
  private rotationArmed = true;
  private lastEventAt: Partial<Record<GestureEvent, number>> = {};
  private listeners = new Set<(e: GestureEvent) => void>();

  snapshot: GestureSnapshot = {
    handPresent: false,
    rawPose: 'none',
    pose: 'none',
    fistHeld: false,
    rotationProgress: 0,
    swipeProgress: 0,
    palm: null,
    features: null,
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

  /**
   * @param landmarks mirrored isotropic landmarks (see toMirroredSpace) or null if no hand
   * @param aspect video width / height (used to normalise palm x back to 0..1)
   */
  update(landmarks: P3[] | null, now: number, aspect = 1): GestureSnapshot {
    const dt = this.lastT ? Math.min(0.2, (now - this.lastT) / 1000) : 1 / 30;
    this.lastT = now;
    const s = this.snapshot;

    if (!landmarks) {
      if (this.snapshot.handPresent && this.swipe.onLost(now)) this.emit('swipeUp', now, 1200);
      if (now - this.lastSeen > 300) {
        s.handPresent = false;
        s.features = null;
        s.palm = null;
        s.rawPose = 'none';
        this.setCandidate('none', now);
        this.roll.break();
        this.orbit.break();
        this.filterX.reset();
        this.filterY.reset();
        this.filterRoll.reset();
      }
      this.resolveStable(now);
      s.rotationProgress = Math.max(this.roll.acc.progress, this.orbit.acc.progress);
      return s;
    }

    this.lastSeen = now;
    const f = computeHandFeatures(landmarks);
    const px = this.filterX.filter(f.palm.x / aspect, dt);
    const py = this.filterY.filter(f.palm.y, dt);
    const roll = this.filterRoll.filter(unwrapNear(f.roll, this.filterRollPrev), dt);
    this.filterRollPrev = roll;

    s.handPresent = true;
    s.features = f;
    s.rawPose = f.pose;
    s.palm = { x: px, y: py };
    this.setCandidate(f.pose, now);
    this.resolveStable(now);

    // Rotation: only while the hand is open-ish (fingers mostly extended).
    if (f.extendedCount >= 3 && f.pose !== 'fist') {
      this.roll.update(roll, now, dt);
      this.orbit.update(px, py, now, dt);
    } else {
      this.roll.break();
      this.orbit.break();
    }
    s.rotationProgress = Math.max(this.roll.acc.progress, this.orbit.acc.progress);
    if (s.rotationProgress >= 1 && this.rotationArmed) {
      this.rotationArmed = false;
      this.emit('clockwise', now, 0);
    }

    // Swipes use the raw palm position: filtering would add lag to a fast motion.
    if (this.swipe.update(f.palm.x / aspect, f.palm.y, now)) this.emit('swipeUp', now, 1200);
    s.swipeProgress = this.swipe.progress();
    return s;
  }

  private filterRollPrev = 0;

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
      if (this.stablePose === 'open' && prev !== 'open') this.emit('openPalm', now, 900);
      if (this.stablePose === 'fist' && prev !== 'fist') this.emit('fist', now, 400);
    }
    s.pose = this.stablePose;
    s.fistHeld = this.stablePose === 'fist';
  }

  /** Call when entering the rotation stage so earlier movement doesn't count. */
  resetRotation() {
    this.roll.reset();
    this.orbit.reset();
    this.rotationArmed = true;
    this.snapshot.rotationProgress = 0;
  }

  resetSwipe() {
    this.swipe.reset();
  }

  reset() {
    this.resetRotation();
    this.resetSwipe();
    this.stablePose = 'none';
    this.candidate = 'none';
    this.lastEventAt = {};
  }
}

/** Keeps an angle continuous with the previous filtered value (avoids filter jumps at ±PI). */
function unwrapNear(a: number, ref: number): number {
  while (a - ref > Math.PI) a -= Math.PI * 2;
  while (a - ref < -Math.PI) a += Math.PI * 2;
  return a;
}
