import { wrapAngle } from '../core/math';

/**
 * Accumulates clockwise angular movement with dead-zones, counter-rotation
 * penalty and slow decay, so jitter or small wobbles never add up to a gesture.
 * Screen space is y-down, so clockwise == increasing atan2 angle.
 */
export class ClockwiseAccumulator {
  private acc = 0;
  private lastForward = 0;

  constructor(
    private target: number, // radians required
    private deadZone = 0.006, // ignore per-sample deltas smaller than this
    private maxStep = 0.7, // reject tracking glitches larger than this
    private backFactor = 0.9, // counter-clockwise movement cancels progress
    private decayPerSec = 0.3, // rad/s lost after ~0.7s without clockwise progress
  ) {}

  push(delta: number, now: number, dt: number): number {
    if (Math.abs(delta) > this.maxStep) delta = 0;
    if (delta > this.deadZone) {
      this.acc += delta;
      this.lastForward = now;
    } else if (delta < -this.deadZone) {
      this.acc += delta * this.backFactor;
    }
    if (now - this.lastForward > 700) this.acc -= this.decayPerSec * dt;
    this.acc = Math.max(0, this.acc);
    return this.progress;
  }

  get progress(): number {
    return Math.min(1, this.acc / this.target);
  }

  reset() {
    this.acc = 0;
    this.lastForward = 0;
  }
}

/** Tracks in-plane hand roll (e.g. wrist -> middle finger axis). */
export class RollRotationTracker {
  private prev: number | null = null;
  readonly acc: ClockwiseAccumulator;
  constructor(targetDeg = 70) {
    this.acc = new ClockwiseAccumulator((targetDeg * Math.PI) / 180, 0.008, 0.6);
  }
  update(angle: number, now: number, dt: number): number {
    if (this.prev === null) {
      this.prev = angle;
      return this.acc.progress;
    }
    const d = wrapAngle(angle - this.prev);
    this.prev = angle;
    return this.acc.push(d, now, dt);
  }
  break() {
    this.prev = null;
  }
  reset() {
    this.prev = null;
    this.acc.reset();
  }
}

/** Tracks circular motion of a point (palm or pointer) around its running centroid. */
export class OrbitRotationTracker {
  private cx: number | null = null;
  private cy = 0;
  private prevAngle: number | null = null;
  readonly acc: ClockwiseAccumulator;
  constructor(
    targetDeg = 270,
    private minRadius = 0.035,
    private centroidTau = 0.7,
  ) {
    this.acc = new ClockwiseAccumulator((targetDeg * Math.PI) / 180, 0.01, 1.0, 0.9, 0.5);
  }
  update(x: number, y: number, now: number, dt: number): number {
    if (this.cx === null) {
      this.cx = x;
      this.cy = y;
      return this.acc.progress;
    }
    const k = 1 - Math.exp(-dt / this.centroidTau);
    this.cx += (x - this.cx) * k;
    this.cy += (y - this.cy) * k;
    const dx = x - this.cx;
    const dy = y - this.cy;
    if (Math.hypot(dx, dy) < this.minRadius) {
      this.prevAngle = null;
      return this.acc.push(0, now, dt);
    }
    const a = Math.atan2(dy, dx);
    if (this.prevAngle === null) {
      this.prevAngle = a;
      return this.acc.progress;
    }
    const d = wrapAngle(a - this.prevAngle);
    this.prevAngle = a;
    return this.acc.push(d, now, dt);
  }
  break() {
    this.cx = null;
    this.prevAngle = null;
  }
  reset() {
    this.break();
    this.acc.reset();
  }
}

interface Sample {
  t: number;
  x: number;
  y: number;
}

/** Detects a clear upward swipe from a position history (y-down, units of screen height). */
export class SwipeUpDetector {
  private samples: Sample[] = [];
  private lastFire = -Infinity;

  constructor(
    private minDistance = 0.16,
    private minVelocity = 0.55, // units per second
    private windowMs = 650,
    private cooldownMs = 1200,
  ) {}

  /** Returns true exactly once per detected swipe. */
  update(x: number, y: number, now: number): boolean {
    this.samples.push({ t: now, x, y });
    while (this.samples.length && now - this.samples[0].t > this.windowMs) this.samples.shift();
    if (now - this.lastFire < this.cooldownMs) return false;
    let low: Sample | null = null;
    for (const s of this.samples) if (!low || s.y > low.y) low = s;
    if (!low) return false;
    const dy = low.y - y;
    const dt = (now - low.t) / 1000;
    if (dt < 0.06) return false;
    const dx = Math.abs(x - low.x);
    if (dy > this.minDistance && dy / dt > this.minVelocity && dx < dy * 0.9) {
      this.lastFire = now;
      this.samples.length = 0;
      return true;
    }
    return false;
  }

  /**
   * Fast swipes often leave the frame (or motion-blur kills tracking) before the
   * full distance is observed. When the hand vanishes while travelling upward
   * near the top of the frame, accept it as a swipe with a relaxed distance.
   */
  onLost(now: number): boolean {
    if (now - this.lastFire < this.cooldownMs || this.samples.length < 2) return false;
    const last = this.samples[this.samples.length - 1];
    if (now - last.t > 350) return false;
    let low = last;
    for (const s of this.samples) if (s.y > low.y) low = s;
    const dy = low.y - last.y;
    const dt = Math.max(0.03, (last.t - low.t) / 1000);
    const fired = dy > this.minDistance * 0.55 && dy / dt > this.minVelocity && last.y < 0.5;
    this.samples.length = 0;
    if (fired) this.lastFire = now;
    return fired;
  }

  /** Current upward travel within the window (0..1 of the threshold), for UI feedback. */
  progress(): number {
    if (this.samples.length < 2) return 0;
    const last = this.samples[this.samples.length - 1];
    let maxY = last.y;
    for (const s of this.samples) maxY = Math.max(maxY, s.y);
    return Math.min(1, Math.max(0, (maxY - last.y) / this.minDistance));
  }

  reset() {
    this.samples.length = 0;
  }
}
