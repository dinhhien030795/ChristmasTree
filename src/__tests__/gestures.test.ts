import { describe, expect, it } from 'vitest';
import { computeHandFeatures, type P3 } from '../tracking/handFeatures';
import { GestureRecognizer, type GestureEvent } from '../tracking/GestureRecognizer';
import { ClockwiseAccumulator, OrbitRotationTracker, SwipeUpDetector } from '../tracking/gestureDetectors';

/** Builds a synthetic hand (mirrored y-down space) with a given roll and finger state. */
function hand(opts: { open: boolean; roll?: number; cx?: number; cy?: number; scale?: number }): P3[] {
  const { open, roll = -Math.PI / 2, cx = 0.6, cy = 0.6, scale = 0.12 } = opts;
  const pts: [number, number][] = new Array(21);
  pts[0] = [0, 0];
  const mcpX = [-0.45, -0.15, 0.15, 0.42];
  const len = [0.75, 0.85, 0.8, 0.6];
  [5, 9, 13, 17].forEach((mcp, i) => {
    const x = mcpX[i];
    pts[mcp] = [x, 1];
    if (open) {
      pts[mcp + 1] = [x * 1.1, 1 + len[i] * 0.45];
      pts[mcp + 2] = [x * 1.15, 1 + len[i] * 0.75];
      pts[mcp + 3] = [x * 1.2, 1 + len[i]];
    } else {
      pts[mcp + 1] = [x, 1.35];
      pts[mcp + 2] = [x, 1.05];
      pts[mcp + 3] = [x, 0.8];
    }
  });
  if (open) {
    pts[1] = [-0.4, 0.25]; pts[2] = [-0.75, 0.45]; pts[3] = [-1.0, 0.65]; pts[4] = [-1.25, 0.85];
  } else {
    pts[1] = [-0.35, 0.25]; pts[2] = [-0.5, 0.5]; pts[3] = [-0.35, 0.75]; pts[4] = [-0.1, 0.85];
  }
  // local frame: fingers along +y -> rotate so the wrist->middle axis has angle `roll`
  const a = roll - Math.PI / 2;
  const c = Math.cos(a), s = Math.sin(a);
  return pts.map(([x, y]) => ({ x: cx + (x * c - y * s) * scale, y: cy + (x * s + y * c) * scale, z: 0 }));
}

describe('hand features', () => {
  it('classifies open palm and fist', () => {
    expect(computeHandFeatures(hand({ open: true })).pose).toBe('open');
    expect(computeHandFeatures(hand({ open: false })).pose).toBe('fist');
  });
  it('is rotation invariant', () => {
    for (const r of [-2.5, -1.2, 0, 0.8]) {
      expect(computeHandFeatures(hand({ open: true, roll: r })).pose).toBe('open');
      expect(computeHandFeatures(hand({ open: false, roll: r })).pose).toBe('fist');
    }
  });
  it('reports roll angle (y-down, clockwise increases)', () => {
    const a = computeHandFeatures(hand({ open: true, roll: -1.0 })).roll;
    const b = computeHandFeatures(hand({ open: true, roll: -0.4 })).roll;
    expect(b - a).toBeCloseTo(0.6, 2);
  });
});

describe('gesture detectors', () => {
  it('accumulates clockwise motion and ignores jitter', () => {
    const acc = new ClockwiseAccumulator(Math.PI / 2);
    let t = 0;
    for (let i = 0; i < 200; i++) acc.push(i % 2 ? 0.004 : -0.004, (t += 33), 0.033);
    expect(acc.progress).toBe(0);
    for (let i = 0; i < 30; i++) acc.push(0.06, (t += 33), 0.033);
    expect(acc.progress).toBe(1);
  });
  it('counter-clockwise motion does not trigger', () => {
    const orbit = new OrbitRotationTracker(270);
    let t = 0;
    for (let i = 0; i < 200; i++) {
      const a = -(i / 30) * Math.PI * 2;
      orbit.update(0.5 + Math.cos(a) * 0.1, 0.5 + Math.sin(a) * 0.1, (t += 33), 0.033);
    }
    expect(orbit.acc.progress).toBeLessThan(0.1);
  });
  it('detects an upward swipe once, not a slow drift', () => {
    const sw = new SwipeUpDetector(0.16, 0.55);
    let t = 0, fired = 0;
    for (let i = 0; i < 60; i++) if (sw.update(0.5, 0.8 - i * 0.002, (t += 33))) fired++;
    expect(fired).toBe(0);
    for (let i = 0; i < 12; i++) if (sw.update(0.5, 0.7 - i * 0.04, (t += 33))) fired++;
    expect(fired).toBe(1);
  });
  it('accepts a fast swipe that leaves the frame', () => {
    const sw = new SwipeUpDetector(0.16, 0.55);
    expect(sw.update(0.5, 0.58, 0)).toBe(false);
    expect(sw.update(0.5, 0.51, 60)).toBe(false);
    expect(sw.update(0.5, 0.45, 120)).toBe(false); // hand lost before full distance
    expect(sw.onLost(200)).toBe(true);
  });
});

describe('GestureRecognizer', () => {
  it('emits openPalm only after a stable open hand, once', () => {
    const g = new GestureRecognizer();
    const events: GestureEvent[] = [];
    g.on((e) => events.push(e));
    let t = 1000;
    for (let i = 0; i < 20; i++) g.update(hand({ open: false }), (t += 33));
    expect(g.snapshot.fistHeld).toBe(true);
    for (let i = 0; i < 4; i++) g.update(hand({ open: true }), (t += 33)); // ~130ms: too short
    expect(events.filter((e) => e === 'openPalm')).toHaveLength(0);
    for (let i = 0; i < 30; i++) g.update(hand({ open: true }), (t += 33));
    expect(events.filter((e) => e === 'openPalm')).toHaveLength(1);
  });
  it('recognizes clockwise hand rotation from roll', () => {
    const g = new GestureRecognizer();
    const events: GestureEvent[] = [];
    g.on((e) => events.push(e));
    let t = 1000;
    for (let i = 0; i <= 60; i++) g.update(hand({ open: true, roll: -Math.PI / 2 + (i / 60) * 1.7 }), (t += 33));
    expect(events).toContain('clockwise');
  });
  it('does not recognize counter-clockwise rotation', () => {
    const g = new GestureRecognizer();
    const events: GestureEvent[] = [];
    g.on((e) => events.push(e));
    let t = 1000;
    for (let i = 0; i <= 60; i++) g.update(hand({ open: true, roll: -Math.PI / 2 - (i / 60) * 1.7 }), (t += 33));
    expect(events).not.toContain('clockwise');
  });
});
