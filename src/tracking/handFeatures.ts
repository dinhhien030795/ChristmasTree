/**
 * Landmark-based hand pose features (pure functions, unit-tested).
 *
 * Coordinates are expected in an isotropic, mirrored, y-down space:
 *   x' = (1 - x) * aspect   (mirrored so it matches what the user sees)
 *   y' = y
 * MediaPipe landmark indices: 0 wrist, 1-4 thumb, 5-8 index, 9-12 middle,
 * 13-16 ring, 17-20 pinky (MCP, PIP, DIP, TIP).
 *
 * The classifier is built for ordinary people, not perfect poses:
 *  - every finger gets a continuous curl score (distance ratio + joint bend),
 *    so a loose, natural fist and a relaxed open hand are both recognised;
 *  - the thumb is judged with an adaptive threshold that relaxes when the palm
 *    is seen side-on (where thumb geometry is unreliable);
 *  - hands that are partly outside the frame, or low-confidence detections,
 *    are reported as 'occluded' and never count as a fist or an open palm;
 *  - enter/exit thresholds differ (hysteresis) so a hand near a boundary does
 *    not flicker between poses.
 */

export interface P3 {
  x: number;
  y: number;
  z: number;
}

/**
 * none     – no hand
 * fist     – four fingers curled (thumb ignored)
 * open     – four fingers extended and the thumb not tucked
 * partial  – a hand in between (some fingers folded, half-open)
 * occluded – hand partly outside the frame or low tracking confidence
 */
export type HandPose = 'none' | 'fist' | 'open' | 'partial' | 'occluded';

export interface HandMeasurements {
  /** Curl per finger (index, middle, ring, pinky): 0 straight .. 1 fully curled. */
  curl: number[];
  /** Thumb extension: 0 tucked across the palm .. 1 fully out. */
  thumb: number;
  /** 0 = palm seen edge-on, 1 = palm facing the camera. */
  palmVisibility: number;
  /** Fraction of the 21 landmarks inside the camera frame. */
  inFrame: number;
  /** Detection confidence (MediaPipe handedness score), 1 when unknown. */
  confidence: number;
  palmSize: number;
  palm: { x: number; y: number };
  /** Angle (rad) of wrist -> middle MCP, y-down: clockwise on screen = increasing. */
  roll: number;
}

export interface HandFeatures extends HandMeasurements {
  pose: HandPose;
  /** Per finger thumb..pinky, 0..1 (1 = extended). Used for HUD feedback. */
  extension: number[];
  extended: boolean[]; // thumb, index, middle, ring, pinky
  curledCount: number; // of the 4 fingers
  extendedCount: number; // of all 5
  fistScore: number; // 0..1
  openScore: number; // 0..1
}

export interface FeatureOptions {
  /** Video width / height; enables the in-frame check (mirrored x spans 0..aspect). */
  aspect?: number;
  confidence?: number;
  /** Previous classified pose, for hysteresis. */
  prevPose?: HandPose;
}

/** Thresholds, exported so tests and tuning share one source of truth. */
export const POSE_THRESHOLDS = {
  fistEnterMin: 0.5, // every finger at least this curled to enter 'fist'
  fistEnterAvg: 0.6,
  fistExitMin: 0.36, // ... and may relax to this before leaving it
  fistExitAvg: 0.48,
  openEnterMin: 0.6, // every finger at least this extended (1 - curl) to enter 'open'
  openExitMin: 0.45,
  thumbFacing: 0.4, // thumb threshold with the palm facing the camera
  thumbSideOn: 0.15, // ... relaxed when the palm is edge-on
  thumbHysteresis: 0.12,
  minInFrame: 0.86,
  minConfidence: 0.5,
};

const FINGERS: [number, number, number, number][] = [
  [5, 6, 7, 8],
  [9, 10, 11, 12],
  [13, 14, 15, 16],
  [17, 18, 19, 20],
];

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const d3 = (a: P3, b: P3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const d2 = (a: P3, b: P3) => Math.hypot(a.x - b.x, a.y - b.y);

/** Cosine of the bend angle at joint b (1 = straight, -1 = folded back). */
function straightness(a: P3, b: P3, c: P3): number {
  const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
  const vx = c.x - b.x, vy = c.y - b.y, vz = c.z - b.z;
  const lu = Math.hypot(ux, uy, uz) || 1e-6;
  const lv = Math.hypot(vx, vy, vz) || 1e-6;
  return Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (lu * lv)));
}
const bend = (a: P3, b: P3, c: P3) => Math.acos(straightness(a, b, c));

/** Converts raw MediaPipe normalized landmarks into the mirrored isotropic space. */
export function toMirroredSpace(raw: P3[], aspect: number): P3[] {
  return raw.map((p) => ({ x: (1 - p.x) * aspect, y: p.y, z: p.z * aspect }));
}

/** Raw geometric measurements (no classification). */
export function measureHand(lm: P3[], opts: FeatureOptions = {}): HandMeasurements {
  const wrist = lm[0];
  const palmSize = Math.max(1e-4, d3(wrist, lm[9]));

  const curl = FINGERS.map(([mcp, pip, dip, tip]) => {
    // (a) how far the tip is from the wrist compared with the PIP joint:
    //     straight ~1.3+, natural fist ~0.8-1.05
    const ratio = d3(wrist, lm[tip]) / Math.max(1e-4, d3(wrist, lm[pip]));
    const ratioCurl = clamp01((1.27 - ratio) / 0.32);
    // (b) total flexion along the finger (MCP + PIP + DIP), ~0.2 rad straight, 3-4 rad in a fist
    const flex = bend(wrist, lm[mcp], lm[pip]) + bend(lm[mcp], lm[pip], lm[dip]) + bend(lm[pip], lm[dip], lm[tip]);
    const bendCurl = clamp01((flex - 0.6) / 1.9);
    return 0.55 * ratioCurl + 0.45 * bendCurl;
  });

  // Thumb: mainly "is it folded across the palm?" (tip close to the pinky side), plus how far it
  // is from the index knuckle and how straight it is. A thumb resting along the index finger is fine.
  const thumbOut = d3(lm[4], lm[5]) / palmSize;
  const thumbAcross = d3(lm[4], lm[17]) / Math.max(1e-4, d3(lm[2], lm[17]));
  const thumbStraight = straightness(lm[2], lm[3], lm[4]);
  const thumb =
    0.6 * clamp01((thumbAcross - 0.7) / 0.45) + 0.25 * clamp01((thumbOut - 0.2) / 0.5) + 0.15 * clamp01((thumbStraight - 0.2) / 0.6);

  // Palm visibility: knuckle width vs palm length in the image plane.
  const widthRatio = d2(lm[5], lm[17]) / Math.max(1e-4, d2(lm[0], lm[9]));
  const palmVisibility = clamp01((widthRatio - 0.2) / 0.4);

  let inFrame = 1;
  if (opts.aspect) {
    const m = 0.01;
    let inside = 0;
    for (const p of lm) if (p.x >= -m && p.x <= opts.aspect + m && p.y >= -m && p.y <= 1 + m) inside++;
    inFrame = inside / lm.length;
  }

  const palm = {
    x: (lm[0].x + lm[5].x + lm[9].x + lm[13].x + lm[17].x) / 5,
    y: (lm[0].y + lm[5].y + lm[9].y + lm[13].y + lm[17].y) / 5,
  };
  const roll = Math.atan2(lm[9].y - lm[0].y, lm[9].x - lm[0].x);

  return { curl, thumb, palmVisibility, inFrame, confidence: opts.confidence ?? 1, palmSize, palm, roll };
}

/** Thumb threshold adapts to the palm orientation. */
export function thumbThreshold(palmVisibility: number): number {
  const T = POSE_THRESHOLDS;
  return T.thumbSideOn + (T.thumbFacing - T.thumbSideOn) * clamp01(palmVisibility);
}

/** Classifies a (possibly smoothed) measurement, with hysteresis against `prev`. */
export function classifyPose(m: HandMeasurements, prev: HandPose = 'none'): HandPose {
  const T = POSE_THRESHOLDS;
  if (m.inFrame < T.minInFrame || m.confidence < T.minConfidence) return 'occluded';
  let minCurl = 1, maxCurl = 0, sum = 0;
  for (const c of m.curl) {
    minCurl = Math.min(minCurl, c);
    maxCurl = Math.max(maxCurl, c);
    sum += c;
  }
  const avgCurl = sum / m.curl.length;
  const minExt = 1 - maxCurl;

  const isFist = prev === 'fist' ? minCurl >= T.fistExitMin && avgCurl >= T.fistExitAvg : minCurl >= T.fistEnterMin && avgCurl >= T.fistEnterAvg;
  if (isFist) return 'fist';

  const thr = thumbThreshold(m.palmVisibility);
  const isOpen = prev === 'open' ? minExt >= T.openExitMin && m.thumb >= thr - T.thumbHysteresis : minExt >= T.openEnterMin && m.thumb >= thr;
  if (isOpen) return 'open';
  return 'partial';
}

/** Derives the full feature set (scores, booleans, pose) from measurements. */
export function featuresFrom(m: HandMeasurements, prevPose: HandPose = 'none'): HandFeatures {
  const pose = classifyPose(m, prevPose);
  const thr = thumbThreshold(m.palmVisibility);
  const fingerExt = m.curl.map((c) => 1 - c);
  const extension = [clamp01(m.thumb / Math.max(0.01, thr * 2)), ...fingerExt];
  const extended = [m.thumb >= thr, ...fingerExt.map((e) => e >= POSE_THRESHOLDS.openEnterMin)];
  const curledCount = m.curl.filter((c) => c >= POSE_THRESHOLDS.fistEnterMin).length;
  const extendedCount = extended.filter(Boolean).length;
  const fistScore = m.curl.reduce((a, b) => a + b, 0) / 4;
  const openScore = (fingerExt.reduce((a, b) => a + b, 0) / 4) * (0.75 + 0.25 * clamp01(m.thumb / Math.max(0.01, thr)));
  return { ...m, pose, extension, extended, curledCount, extendedCount, fistScore, openScore };
}

export function computeHandFeatures(lm: P3[], opts: FeatureOptions = {}): HandFeatures {
  return featuresFrom(measureHand(lm, opts), opts.prevPose ?? 'none');
}
