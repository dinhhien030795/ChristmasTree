import type { P3 } from '../tracking/handFeatures';

/**
 * Kinematic hand model for tests. Builds 21 MediaPipe-style landmarks from joint angles,
 * then applies orientation, scale, position and sensor noise, and returns them in the
 * mirrored, y-down, frame-height space used by the recognizer.
 *
 * Proportions follow typical adult hand anthropometry (palm length = 1).
 */

export interface HandParams {
  /** Flexion per finger (index..pinky), 0 = straight, 1 = full fist. Number = same for all. */
  curl?: number | number[];
  /** 0 = tucked across the palm, 1 = fully out. */
  thumb?: number;
  /** Finger spread 0..1. */
  spread?: number;
  /** In-plane rotation (rad); 0 = fingers pointing up. Positive = clockwise on screen. */
  roll?: number;
  /** Rotation about the vertical axis (rad): 0 palm faces camera, ±PI/2 edge-on. */
  yaw?: number;
  /** Tilt forward/back (rad). */
  pitch?: number;
  /** Palm length (wrist -> middle MCP) in frame heights. ~0.1 far .. 0.3 close. */
  size?: number;
  /** Palm centre in frame-height units (x 0..aspect, y 0..1). */
  cx?: number;
  cy?: number;
  /** Gaussian landmark noise (frame heights). */
  noise?: number;
  /** Mirror for a left hand. */
  left?: boolean;
  rand?: () => number;
}

type V = [number, number, number];

const MCP: V[] = [
  [0.3, 0.92, 0], // index
  [0.08, 1.0, 0], // middle
  [-0.13, 0.95, 0], // ring
  [-0.32, 0.83, 0], // pinky
];
const PHAL = [
  [0.45, 0.27, 0.2],
  [0.5, 0.31, 0.21],
  [0.46, 0.29, 0.2],
  [0.36, 0.21, 0.18],
];
// joint flexion at full curl (MCP, PIP, DIP) in radians — a natural fist
const FIST = [1.45, 1.65, 0.95];

export function gaussian(rand: () => number): number {
  const u = Math.max(1e-9, rand());
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Deterministic PRNG for reproducible noisy tests. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeHand(p: HandParams = {}): P3[] {
  const curl = Array.isArray(p.curl) ? p.curl : [p.curl ?? 0, p.curl ?? 0, p.curl ?? 0, p.curl ?? 0];
  const thumb = p.thumb ?? 1;
  const spread = p.spread ?? 0.5;
  const rand = p.rand ?? Math.random;
  const local: V[] = new Array(21);
  local[0] = [0, 0, 0];

  // Fingers: +y up the palm, +z toward the camera (fingers curl toward the camera).
  MCP.forEach((base, i) => {
    const idx = 5 + i * 4;
    local[idx] = base;
    const splay = (i - 1.2) * -0.12 * (0.4 + spread);
    let theta = 0;
    let pt: V = base;
    for (let j = 0; j < 3; j++) {
      theta += FIST[j] * curl[i];
      const L = PHAL[i][j];
      pt = [pt[0] + Math.sin(splay) * Math.cos(theta) * L, pt[1] + Math.cos(splay) * Math.cos(theta) * L, pt[2] + Math.sin(theta) * L];
      local[idx + 1 + j] = pt;
    }
  });

  // Thumb: CMC near the wrist on the index side. 1 = out (abducted), ~0.5 = resting along the
  // index finger, 0 = folded across the palm toward the ring finger.
  const cmc: V = [0.22, 0.2, 0.05];
  local[1] = cmc;
  const outTip: V = [0.95, 0.75, 0.05];
  const alongTip: V = [0.42, 0.95, 0.12];
  const tuckTip: V = [-0.08, 0.5, 0.3];
  const lerpV = (a: V, b: V, k: number): V => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
  const tip = thumb >= 0.5 ? lerpV(alongTip, outTip, (thumb - 0.5) * 2) : lerpV(tuckTip, alongTip, thumb * 2);
  // joints follow a gentle arc that bulges toward the index side / camera
  const bulge: V = [0.12, 0, 0.08 + 0.1 * (1 - thumb)];
  [0.4, 0.72, 1].forEach((k, j) => {
    const b = Math.sin(k * Math.PI) * 1.0;
    const q = lerpV(cmc, tip, k);
    local[2 + j] = [q[0] + bulge[0] * b, q[1] + bulge[1] * b, q[2] + bulge[2] * b];
  });

  // Orientation: yaw (about y), pitch (about x), then roll in the image plane.
  const yaw = p.yaw ?? 0, pitch = p.pitch ?? 0, roll = p.roll ?? 0;
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const size = p.size ?? 0.16;
  const mirror = p.left ? -1 : 1;
  const pts = local.map(([x, y, z]) => {
    x *= mirror;
    const x1 = x * cy + z * sy;
    const z1 = -x * sy + z * cy;
    const y2 = y * cp - z1 * sp;
    const z2 = y * sp + z1 * cp;
    return [x1, y2, z2] as V;
  });
  // palm centre (as the recognizer defines it) for positioning
  const pc = [0, 5, 9, 13, 17].reduce((acc, i) => [acc[0] + pts[i][0] / 5, acc[1] + pts[i][1] / 5], [0, 0]);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  const cxp = p.cx ?? 0.66, cyp = p.cy ?? 0.55;
  const n = p.noise ?? 0;
  return pts.map(([x, y, z]) => {
    // screen: x right, y DOWN (so local +y up maps to -y); roll positive = clockwise on screen
    const lx = (x - pc[0]) * size;
    const ly = -(y - pc[1]) * size;
    const rx = lx * cr - ly * sr;
    const ry = lx * sr + ly * cr;
    return {
      x: cxp + rx + (n ? gaussian(rand) * n : 0),
      y: cyp + ry + (n ? gaussian(rand) * n : 0),
      z: -z * size + (n ? gaussian(rand) * n * 1.2 : 0),
    };
  });
}

/** Moves a hand along a path; returns landmark frames with timestamps. */
export interface Frame {
  t: number;
  lm: P3[] | null;
}

export function circlePath(opts: {
  clockwise: boolean;
  degrees: number;
  durationMs: number;
  radius?: number; // frame heights
  ellipse?: number; // y radius factor
  fps?: number;
  startAngle?: number;
  cx?: number;
  cy?: number;
  hand?: HandParams;
  wobble?: number; // radius irregularity
  rand?: () => number;
  t0?: number;
}): Frame[] {
  const fps = opts.fps ?? 30;
  const n = Math.max(2, Math.round((opts.durationMs / 1000) * fps));
  const r = opts.radius ?? 0.08;
  const e = opts.ellipse ?? 1;
  const dir = opts.clockwise ? 1 : -1; // y-down: increasing angle = clockwise
  const start = opts.startAngle ?? -Math.PI / 2;
  const rand = opts.rand ?? seeded(7);
  const frames: Frame[] = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const ang = start + dir * u * (opts.degrees * Math.PI) / 180;
    const rr = r * (1 + (opts.wobble ?? 0) * Math.sin(u * 9.3 + 1.7));
    frames.push({
      t: (opts.t0 ?? 0) + (u * opts.durationMs),
      lm: makeHand({
        rand,
        noise: 0.003,
        ...opts.hand,
        cx: (opts.cx ?? 0.66) + Math.cos(ang) * rr,
        cy: (opts.cy ?? 0.5) + Math.sin(ang) * rr * e,
      }),
    });
  }
  return frames;
}
