import type { P3 } from './handFeatures';

export type FramingHint = 'close' | 'far' | 'edge' | null;

/** Wrist-to-middle-knuckle length (in image heights) beyond which the hand is too close. */
export const TOO_CLOSE = 0.36;
/** ...and below which it is too far to read the fingers reliably. */
export const TOO_FAR = 0.065;
const EDGE = 0.005;

/**
 * Framing advice from one detection's raw normalized landmarks (x by width, y by height):
 * part of the hand outside the image, too close, or too far. null when the framing is fine.
 */
export function handFraming(raw: P3[] | null, aspect: number): FramingHint {
  if (!raw || raw.length < 21) return null;
  for (const p of raw) if (p.x < EDGE || p.x > 1 - EDGE || p.y < EDGE || p.y > 1 - EDGE) return 'edge';
  const w = raw[0];
  const m = raw[9];
  const len = Math.hypot((m.x - w.x) * aspect, m.y - w.y);
  if (len > TOO_CLOSE) return 'close';
  if (len < TOO_FAR) return 'far';
  return null;
}
