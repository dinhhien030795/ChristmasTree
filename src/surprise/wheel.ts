/**
 * Santa's Lucky Wheel. Two segments; the result is decided before the spin starts and is always
 * the song (the joke). Only the look of the spin varies: duration, number of turns and where
 * inside the song segment the pointer comes to rest.
 *
 * Geometry: the pointer is at the top. Segment angles are measured clockwise from the top of the
 * wheel at rotation 0. Rotating the wheel clockwise by R degrees brings wheel angle (360 - R) mod 360
 * under the pointer.
 */

export interface WheelSegment {
  id: 'present' | 'song';
  label: string;
  from: number; // degrees, clockwise from the top
  to: number;
}

export const SEGMENTS: readonly WheelSegment[] = [
  { id: 'present', label: 'REAL PRESENT', from: 0, to: 180 },
  { id: 'song', label: 'A SPECIAL SONG', from: 180, to: 360 },
];

/** CSS easing of the spin; spinAngleAt() evaluates the same curve in JS. */
export const SPIN_BEZIER: [number, number, number, number] = [0.12, 0.62, 0.08, 1];

export interface SpinPlan {
  /** Total clockwise rotation in degrees (several full turns + the landing offset). */
  rotation: number;
  durationMs: number;
  /** Wheel angle that ends under the pointer (inside the song segment). */
  landing: number;
  winner: WheelSegment['id'];
}

/** Keeps the pointer clear of the dividers so the result is never ambiguous to the eye. */
const EDGE_MARGIN = 9;

export function planSpin(random: () => number = Math.random, reducedMotion = false): SpinPlan {
  const song = SEGMENTS[1];
  // land anywhere in the song half, sometimes teasingly close to REAL PRESENT
  const landing = song.from + EDGE_MARGIN + random() * (song.to - song.from - 2 * EDGE_MARGIN);
  const turns = reducedMotion ? 1 : 5 + Math.floor(random() * 3); // 5..7 full turns
  const durationMs = reducedMotion ? 1400 : Math.round(4600 + random() * 1400); // 4.6..6.0 s
  const rotation = turns * 360 + ((360 - landing) % 360);
  return { rotation, durationMs, landing, winner: segmentAt(landing).id };
}

/** Which segment sits under the pointer for a given wheel angle. */
export function segmentAt(angle: number): WheelSegment {
  const a = ((angle % 360) + 360) % 360;
  return SEGMENTS.find((s) => a >= s.from && a < s.to) ?? SEGMENTS[0];
}

/** Wheel angle under the pointer after rotating by R degrees. */
export function angleUnderPointer(rotation: number): number {
  return (((360 - rotation) % 360) + 360) % 360;
}

/** Cubic bezier easing (same as CSS cubic-bezier) solved for x by Newton iterations. */
export function bezierEase([x1, y1, x2, y2]: [number, number, number, number], x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  let t = x;
  for (let i = 0; i < 8; i++) {
    const fx = ((ax * t + bx) * t + cx) * t - x;
    const d = (3 * ax * t + 2 * bx) * t + cx;
    if (Math.abs(fx) < 1e-6 || Math.abs(d) < 1e-6) break;
    t -= fx / d;
  }
  t = Math.min(1, Math.max(0, t));
  return ((ay * t + by) * t + cy) * t;
}

/** Rotation at elapsed time (ms) of a plan, matching the CSS transition. */
export function spinAngleAt(plan: SpinPlan, elapsedMs: number): number {
  return plan.rotation * bezierEase(SPIN_BEZIER, elapsedMs / plan.durationMs);
}
