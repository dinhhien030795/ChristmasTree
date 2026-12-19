/**
 * Landmark-based hand pose features (pure functions, unit-tested).
 *
 * Coordinates are expected in an isotropic, mirrored, y-down space:
 *   x' = (1 - x) * aspect   (mirrored so it matches what the user sees)
 *   y' = y
 * MediaPipe landmark indices: 0 wrist, 1-4 thumb, 5-8 index, 9-12 middle,
 * 13-16 ring, 17-20 pinky (MCP, PIP, DIP, TIP).
 */

export interface P3 {
  x: number;
  y: number;
  z: number;
}

export type HandPose = 'none' | 'fist' | 'open' | 'other';

export interface HandFeatures {
  pose: HandPose;
  extended: boolean[]; // thumb, index, middle, ring, pinky
  curledCount: number; // of the 4 fingers
  extendedCount: number; // of all 5
  fistScore: number; // 0..1
  openScore: number; // 0..1
  palmSize: number;
  palm: { x: number; y: number }; // palm centre
  roll: number; // angle (rad) of wrist -> middle MCP, y-down: clockwise on screen = increasing
}

const FINGERS: [number, number, number, number][] = [
  [5, 6, 7, 8],
  [9, 10, 11, 12],
  [13, 14, 15, 16],
  [17, 18, 19, 20],
];

const d3 = (a: P3, b: P3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Cosine of the bend angle at joint b (1 = straight, -1 = folded back). */
function straightness(a: P3, b: P3, c: P3): number {
  const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
  const vx = c.x - b.x, vy = c.y - b.y, vz = c.z - b.z;
  const lu = Math.hypot(ux, uy, uz) || 1e-6;
  const lv = Math.hypot(vx, vy, vz) || 1e-6;
  return (ux * vx + uy * vy + uz * vz) / (lu * lv);
}

/** Converts raw MediaPipe normalized landmarks into the mirrored isotropic space. */
export function toMirroredSpace(raw: P3[], aspect: number): P3[] {
  return raw.map((p) => ({ x: (1 - p.x) * aspect, y: p.y, z: p.z * aspect }));
}

export function computeHandFeatures(lm: P3[]): HandFeatures {
  const wrist = lm[0];
  const palmSize = Math.max(1e-4, d3(wrist, lm[9]));

  const extended: boolean[] = [false, false, false, false, false];
  let curledCount = 0;
  let extendedFingers = 0;
  let fistAccum = 0;
  let openAccum = 0;

  FINGERS.forEach(([mcp, pip, dip, tip], i) => {
    const ratio = d3(wrist, lm[tip]) / Math.max(1e-4, d3(wrist, lm[pip]));
    const straight = (straightness(lm[mcp], lm[pip], lm[dip]) + straightness(lm[pip], lm[dip], lm[tip])) * 0.5;
    const tipToMcp = d3(lm[tip], lm[mcp]) / palmSize;
    const isExtended = ratio > 1.12 && straight > 0.55 && tipToMcp > 0.55;
    const isCurled = ratio < 1.02 || straight < 0.05 || tipToMcp < 0.42;
    extended[i + 1] = isExtended;
    if (isExtended) extendedFingers++;
    if (isCurled) curledCount++;
    // Continuous scores for smoothing / UI feedback.
    fistAccum += Math.min(1, Math.max(0, (1.15 - ratio) / 0.25));
    openAccum += Math.min(1, Math.max(0, (ratio - 1.0) / 0.3)) * Math.min(1, Math.max(0, straight));
  });

  // Thumb: tip far from index MCP and pinky MCP, and roughly straight.
  const thumbOut = d3(lm[4], lm[5]) / palmSize;
  const thumbAcross = d3(lm[4], lm[17]) / Math.max(1e-4, d3(lm[2], lm[17]));
  const thumbStraight = straightness(lm[2], lm[3], lm[4]);
  extended[0] = thumbOut > 0.55 && thumbAcross > 1.05 && thumbStraight > 0.5;

  const extendedCount = extendedFingers + (extended[0] ? 1 : 0);
  const fistScore = fistAccum / 4;
  const openScore = (openAccum / 4) * (extended[0] ? 1 : 0.75);

  let pose: HandPose = 'other';
  if (curledCount >= 4 || (curledCount >= 3 && extendedFingers === 0 && fistScore > 0.6)) pose = 'fist';
  else if (extendedCount === 5) pose = 'open';

  const palm = {
    x: (lm[0].x + lm[5].x + lm[9].x + lm[13].x + lm[17].x) / 5,
    y: (lm[0].y + lm[5].y + lm[9].y + lm[13].y + lm[17].y) / 5,
  };
  const roll = Math.atan2(lm[9].y - lm[0].y, lm[9].x - lm[0].x);

  return { pose, extended, curledCount, extendedCount, fistScore, openScore, palmSize, palm, roll };
}
