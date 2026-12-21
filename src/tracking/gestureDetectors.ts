import { wrapAngle } from '../core/math';

/* ------------------------------------------------------------------------------------------------
 * Clockwise circle
 * ------------------------------------------------------------------------------------------------
 * ONE gesture: "draw a small clockwise circle with your open palm".
 *
 * Instead of measuring angles around an estimated centre (which needs a good centre and
 * overestimates short arcs), the tracker measures how much the DIRECTION OF TRAVEL of the palm
 * turns. For any closed loop that is 360° no matter where the centre is, a straight line turns
 * 0°, and a back-and-forth line reverses (dropped as a glitch). The path is resampled by arc
 * length (step scales with palm size), so a still or trembling hand produces no samples at all.
 *
 * Rejections:
 *  - counter-clockwise turning cancels progress 1:1
 *  - clockwise turning only counts once it is SUSTAINED over several segments: random wiggle,
 *    zig-zags and the rounded corners of darting between random points earn nothing
 *  - too-straight segments (curvature radius above a palm-relative limit) earn nothing
 *  - too-tight loops (radius below a frame-relative minimum) earn nothing
 *  - huge per-sample jumps (tracking glitches) break the chain
 * Screen space is y-down, so clockwise == increasing atan2 heading.
 */

export type CircleDirection = 'cw' | 'ccw' | 'none';

export interface CircleState {
  progress: number; // 0..1 of the target (earned, drives the trigger)
  display: number; // 0..1 incl. tentative turning not yet confirmed (HUD / particles feedback)
  angle: number; // accumulated clockwise turn (rad), >= 0
  direction: CircleDirection; // recent turning direction, for HUD feedback
  /** performance.now() of the last accepted clockwise segment. */
  lastAcceptedAt: number;
  tracking: boolean; // eligible and following the palm
}

export interface CircleOptions {
  targetDeg: number; // turn needed to complete
  minStep: number; // resampling step floor (frame heights)
  stepPalmFactor: number; // resampling step = max(minStep, palmSize * factor)
  maxTurn: number; // rad per segment; above that it's a reversal / glitch
  maxCredit: number; // rad credited per segment at most: a sharp corner is not a circle
  maxJump: number; // frame heights per sample; above that the chain breaks
  minRadius: number; // frame heights: tighter loops are jitter
  maxRadiusFloor: number; // frame heights
  maxRadiusPalm: number; // x palmSize: straighter than this earns nothing
  pauseMs: number; // progress holds this long without clockwise movement...
  decayPerSec: number; // ...then decays at this fraction of the target per second
  ccwFactor: number; // counter-clockwise cancels progress by this factor
}

/** Clockwise credit is paid once SUSTAIN_HITS of the last SUSTAIN_WINDOW segments turned clockwise. */
const SUSTAIN_WINDOW = 5;
const SUSTAIN_HITS = 4;
/** ...and once the current run of turning exceeds this (rad): longer than a typical corner. */
const RUN_MIN = 1.4;

export const DEFAULT_CIRCLE: CircleOptions = {
  targetDeg: 210,
  minStep: 0.01,
  stepPalmFactor: 0.08,
  maxTurn: 1.25,
  maxCredit: 0.5,
  maxJump: 0.3,
  minRadius: 0.022,
  maxRadiusFloor: 0.2,
  maxRadiusPalm: 1.8,
  pauseMs: 1200,
  decayPerSec: 0.18,
  ccwFactor: 1.0,
};

export class CircleGestureTracker {
  readonly opts: CircleOptions;
  private acc = 0;
  private pending = 0;
  private run = 0; // clockwise turn of the current sustained run (rad)
  private window: (-1 | 0 | 1)[] = [];
  private anchor: { x: number; y: number } | null = null;
  private lastSample: { x: number; y: number } | null = null;
  private prevHeading: number | null = null;
  private prevSegLen = 0;
  private dirEma = 0;
  private lastCwAt = -Infinity;
  private lastT = 0;
  private eligible = false;

  constructor(opts: Partial<CircleOptions> = {}) {
    this.opts = { ...DEFAULT_CIRCLE, ...opts };
  }

  get target(): number {
    return (this.opts.targetDeg * Math.PI) / 180;
  }

  get state(): CircleState {
    const direction: CircleDirection = this.dirEma > 0.3 ? 'cw' : this.dirEma < -0.3 ? 'ccw' : 'none';
    return {
      progress: Math.min(1, this.acc / this.target),
      display: Math.min(1, (this.acc + this.pending * 0.6) / this.target),
      angle: this.acc,
      direction,
      lastAcceptedAt: this.lastCwAt,
      tracking: this.eligible,
    };
  }

  /**
   * @param x,y palm centre in frame-height units (mirrored, y-down), ideally lightly filtered
   * @param palmSize wrist -> middle MCP length in the same units
   * @param eligible true only while a stable open palm faces the camera
   */
  update(x: number, y: number, palmSize: number, now: number, eligible: boolean): CircleState {
    const dt = this.lastT ? Math.min(0.25, Math.max(0, (now - this.lastT) / 1000)) : 0;
    this.lastT = now;
    this.eligible = eligible;
    this.dirEma *= Math.exp(-dt * 1.5);

    if (!eligible) {
      this.break();
      this.decay(now, dt);
      return this.state;
    }
    const o = this.opts;
    if (this.lastSample && Math.hypot(x - this.lastSample.x, y - this.lastSample.y) > o.maxJump) {
      this.break(); // tracking glitch / hand swapped: start a new chain
    }
    this.lastSample = { x, y };
    if (!this.anchor) {
      this.anchor = { x, y };
      this.decay(now, dt);
      return this.state;
    }
    const dx = x - this.anchor.x;
    const dy = y - this.anchor.y;
    const len = Math.hypot(dx, dy);
    const step = Math.max(o.minStep, palmSize * o.stepPalmFactor);
    if (len < step) {
      this.decay(now, dt);
      return this.state;
    }

    const heading = Math.atan2(dy, dx);
    if (this.prevHeading !== null) this.segment(wrapAngle(heading - this.prevHeading), len, palmSize, now);
    this.prevHeading = heading;
    this.prevSegLen = len;
    this.anchor = { x, y };
    this.decay(now, dt);
    return this.state;
  }

  /**
   * One resampled path segment turned by `turn` radians. Clockwise turning is held as PENDING
   * credit and only paid out once turning is SUSTAINED (SUSTAIN_HITS of the last SUSTAIN_WINDOW
   * segments turn clockwise with a plausible circle radius). The rounded corner of a dart
   * between two points turns for only 2-3 segments, so it is discarded; a circle keeps turning,
   * so it is paid in full (including its first segments).
   */
  private segment(turn: number, len: number, palmSize: number, now: number) {
    const o = this.opts;
    if (Math.abs(turn) > o.maxTurn) {
      // reversal or glitch: no credit, forget the pending turn
      this.window.length = 0;
      this.pending = 0;
      this.run = 0;
      return;
    }
    const segLen = (len + this.prevSegLen) * 0.5;
    const radius = Math.abs(turn) > 1e-6 ? segLen / Math.abs(turn) : Infinity;
    const maxRadius = Math.max(o.maxRadiusFloor, palmSize * o.maxRadiusPalm);
    let kind: -1 | 0 | 1 = 0;
    if (radius <= maxRadius && radius >= o.minRadius) kind = turn > 0 ? 1 : -1;

    this.window.push(kind);
    if (this.window.length > SUSTAIN_WINDOW) this.window.shift();
    if (kind === 1) {
      // A circle turns a little on every segment (~0.1-0.45 rad even when fast); one big turn
      // is a corner joining two strokes, so its credit is capped.
      const credit = Math.min(turn, o.maxCredit);
      this.pending += credit;
      this.run += credit;
      this.dirEma += (1 - this.dirEma) * 0.35;
    } else if (kind === -1) {
      // counter-clockwise cancels pending credit first, then earned progress
      const t = -turn * o.ccwFactor;
      const fromPending = Math.min(this.pending, t);
      this.pending -= fromPending;
      this.run = Math.max(0, this.run - t);
      this.acc = Math.max(0, this.acc - (t - fromPending));
      this.dirEma += (-1 - this.dirEma) * 0.35;
    }
    let hits = 0;
    for (const k of this.window) if (k === 1) hits++;
    if (hits >= SUSTAIN_HITS && this.run >= RUN_MIN) {
      if (this.pending > 0) {
        this.acc += this.pending;
        this.lastCwAt = now;
      }
      this.pending = 0;
    } else if (!this.window.slice(-3).includes(1)) {
      // the turning stopped before it was sustained: it was a corner
      this.pending = 0;
      this.run = 0;
    }
  }

  private decay(now: number, dt: number) {
    if (now - this.lastCwAt > this.opts.pauseMs) {
      this.acc = Math.max(0, this.acc - this.opts.decayPerSec * this.target * dt);
    }
  }

  /** Advances the pause/decay clock without a new sample (brief detection dropout). */
  tick(now: number) {
    const dt = this.lastT ? Math.min(0.25, Math.max(0, (now - this.lastT) / 1000)) : 0;
    this.lastT = now;
    this.decay(now, dt);
  }

  /** Breaks the path chain (tracking loss, pose change) but keeps the progress. */
  break() {
    this.window.length = 0;
    this.pending = 0;
    this.run = 0;
    this.anchor = null;
    this.lastSample = null;
    this.prevHeading = null;
    this.prevSegLen = 0;
  }

  reset() {
    this.break();
    this.acc = 0;
    this.dirEma = 0;
    this.lastCwAt = -Infinity;
    this.lastT = 0;
    this.eligible = false;
  }
}

/* ------------------------------------------------------------------------------------------------
 * Swipe up
 * ------------------------------------------------------------------------------------------------ */

interface Sample {
  t: number;
  x: number;
  y: number;
  palm: number;
}

export interface SwipeOptions {
  minDistance: number; // frame heights
  palmDistance: number; // or this many palm sizes, whichever is larger
  minVelocity: number; // frame heights per second (average over the stroke)
  windowMs: number;
  cooldownMs: number;
  maxSlope: number; // |dx| / dy, ~32°
  minMonotonic: number; // fraction of steps that move up
  lostMaxAgeMs: number; // tracking loss must follow the last sample within this
  lostDistanceFactor: number; // relaxed distance when the hand left through the top
  topMargin: number; // hand top must be within this of the upper edge
}

export const DEFAULT_SWIPE: SwipeOptions = {
  minDistance: 0.14,
  palmDistance: 0.85,
  minVelocity: 0.6,
  windowMs: 650,
  cooldownMs: 1200,
  maxSlope: 0.62,
  minMonotonic: 0.7,
  lostMaxAgeMs: 160,
  lostDistanceFactor: 0.55,
  topMargin: 0.08,
};

/** Detects a clear upward swipe from a palm-position history (y-down, frame-height units). */
export class SwipeUpDetector {
  readonly opts: SwipeOptions;
  private samples: Sample[] = [];
  private lastFire = -Infinity;

  constructor(opts: Partial<SwipeOptions> = {}) {
    this.opts = { ...DEFAULT_SWIPE, ...opts };
  }

  private requiredDistance(palm: number) {
    return Math.max(this.opts.minDistance, palm * this.opts.palmDistance);
  }

  /** Lowest point of the window and the upward stroke that follows it. */
  private stroke() {
    const s = this.samples;
    if (s.length < 2) return null;
    let lowIdx = 0;
    for (let i = 1; i < s.length; i++) if (s[i].y >= s[lowIdx].y) lowIdx = i;
    const last = s[s.length - 1];
    const low = s[lowIdx];
    const n = s.length - 1 - lowIdx;
    let up = 0;
    for (let i = lowIdx + 1; i < s.length; i++) if (s[i].y < s[i - 1].y + 0.002) up++;
    const dy = low.y - last.y;
    const dx = Math.abs(last.x - low.x);
    const dt = (last.t - low.t) / 1000;
    return { low, last, n, monotonic: n ? up / n : 0, dy, dx, dt };
  }

  /** Least-squares vertical velocity over the last few samples (frame heights / s, negative = up). */
  velocity(count = 4): number {
    const s = this.samples.slice(-count);
    if (s.length < 2) return 0;
    const t0 = s[0].t;
    let st = 0, sy = 0, stt = 0, sty = 0;
    for (const p of s) {
      const t = (p.t - t0) / 1000;
      st += t; sy += p.y; stt += t * t; sty += t * p.y;
    }
    const n = s.length;
    const den = n * stt - st * st;
    return den > 1e-9 ? (n * sty - st * sy) / den : 0;
  }

  /** Returns true exactly once per detected swipe. */
  update(x: number, y: number, now: number, palmSize = 0.15): boolean {
    this.samples.push({ t: now, x, y, palm: palmSize });
    while (this.samples.length && now - this.samples[0].t > this.opts.windowMs) this.samples.shift();
    if (now - this.lastFire < this.opts.cooldownMs) return false;
    const st = this.stroke();
    if (!st || st.dt < 0.08 || st.n < 2) return false;
    const o = this.opts;
    if (
      st.dy >= this.requiredDistance(palmSize) &&
      st.dy / st.dt >= o.minVelocity &&
      st.dx <= st.dy * o.maxSlope &&
      st.monotonic >= o.minMonotonic
    ) {
      this.fire(now);
      return true;
    }
    return false;
  }

  /**
   * The hand vanished. Fast swipes often leave the top of the frame before the full distance
   * is observed, so accept ONLY when the trajectory proves it: recent, clearly upward, fast,
   * mostly vertical, and the top of the hand had reached the upper frame edge. A hand that is
   * occluded mid-frame, drifts out sideways or simply disappears never counts.
   */
  onLost(now: number): boolean {
    const o = this.opts;
    const st = this.stroke();
    const vy = this.velocity(3);
    this.samples.length = 0;
    if (!st || now - this.lastFire < o.cooldownMs) return false;
    const age = now - st.last.t;
    if (age > o.lostMaxAgeMs || st.n < 2) return false;
    const handTop = st.last.y - 1.4 * st.last.palm + vy * (age / 1000);
    const ok =
      vy <= -o.minVelocity * 1.1 &&
      st.dy >= this.requiredDistance(st.last.palm) * o.lostDistanceFactor &&
      st.dy / Math.max(0.03, st.dt) >= o.minVelocity &&
      st.dx <= st.dy * o.maxSlope &&
      st.monotonic >= o.minMonotonic &&
      handTop <= o.topMargin;
    if (ok) this.lastFire = now;
    return ok;
  }

  private fire(now: number) {
    this.lastFire = now;
    this.samples.length = 0;
  }

  /** Upward travel of the current stroke (0..1 of the threshold) while the hand moves up. */
  progress(): number {
    const st = this.stroke();
    if (!st || st.n < 1) return 0;
    if (this.velocity(3) > -0.15) return 0;
    return Math.min(1, Math.max(0, st.dy / this.requiredDistance(st.last.palm)));
  }

  reset() {
    this.samples.length = 0;
  }
}
