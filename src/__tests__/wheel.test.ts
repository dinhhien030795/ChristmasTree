import { describe, expect, it } from 'vitest';
import { angleUnderPointer, bezierEase, planSpin, SEGMENTS, segmentAt, spinAngleAt, SPIN_BEZIER } from '../surprise/wheel';
import { rng } from '../core/math';

describe('lucky wheel', () => {
  it('always lands on the song, for any random sequence, with several turns', () => {
    const r = rng(7);
    const durations = new Set<number>();
    for (let i = 0; i < 2000; i++) {
      const p = planSpin(r);
      expect(p.winner).toBe('song');
      expect(segmentAt(angleUnderPointer(p.rotation)).id).toBe('song');
      expect(p.rotation).toBeGreaterThanOrEqual(5 * 360);
      expect(p.durationMs).toBeGreaterThanOrEqual(4600);
      expect(p.durationMs).toBeLessThanOrEqual(6000);
      durations.add(p.durationMs);
    }
    expect(durations.size).toBeGreaterThan(100); // it does not look the same every time
  });

  it('keeps the pointer clear of the dividers, even with extreme random values', () => {
    for (const v of [0, 0.999999]) {
      const p = planSpin(() => v);
      const a = angleUnderPointer(p.rotation);
      expect(a).toBeGreaterThan(SEGMENTS[1].from + 5);
      expect(a).toBeLessThan(SEGMENTS[1].to - 5);
    }
  });

  it('reduced motion spins once, quickly, and still lands on the song', () => {
    const p = planSpin(Math.random, true);
    expect(p.durationMs).toBeLessThanOrEqual(1500);
    expect(p.winner).toBe('song');
  });

  it('the JS easing matches CSS ends and is monotonic, so the wheel stops exactly at the plan', () => {
    expect(bezierEase(SPIN_BEZIER, 0)).toBe(0);
    expect(bezierEase(SPIN_BEZIER, 1)).toBe(1);
    let prev = 0;
    for (let x = 0.01; x <= 1; x += 0.01) {
      const y = bezierEase(SPIN_BEZIER, x);
      expect(y).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = y;
    }
    const p = planSpin(rng(3));
    expect(spinAngleAt(p, p.durationMs)).toBeCloseTo(p.rotation, 6);
    expect(spinAngleAt(p, p.durationMs * 0.5)).toBeGreaterThan(p.rotation * 0.7); // fast start, long gentle stop
  });
});
