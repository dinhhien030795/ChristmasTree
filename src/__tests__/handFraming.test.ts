import { describe, expect, it } from 'vitest';
import fx from './fixtures/mediapipe-landmarks.json';
import { handFraming } from '../tracking/handFraming';
import type { P3 } from '../tracking/handFeatures';

const SC = (fx as unknown as { scenarios: Record<string, { aspect: number; frames: { lm: number[][] | null }[] }> }).scenarios;
const rawOf = (lm: number[][]): P3[] => lm.map(([x, y, z]) => ({ x, y, z }));

describe('handFraming', () => {
  it('says nothing for the recorded hands at a normal distance', () => {
    const sc = SC.open_static;
    const hints = sc.frames.filter((f) => f.lm).map((f) => handFraming(rawOf(f.lm!), sc.aspect));
    expect(hints.filter((h) => h !== null).length).toBe(0);
  });

  it('detects a hand that is too close, too far, or cut off by the frame', () => {
    const sc = SC.open_static;
    const base = rawOf(sc.frames.find((f) => f.lm)!.lm!);
    const cx = base.reduce((a, p) => a + p.x, 0) / base.length;
    const cy = base.reduce((a, p) => a + p.y, 0) / base.length;
    const scaled = (k: number, dx = 0) => base.map((p) => ({ x: cx + (p.x - cx) * k + dx, y: cy + (p.y - cy) * k, z: p.z }));
    expect(handFraming(scaled(0.25), sc.aspect)).toBe('far');
    expect(handFraming(base.map((p) => ({ ...p, x: p.x + 0.6 })), sc.aspect)).toBe('edge');
    // too close: large enough that the palm length exceeds the limit but still inside the image
    const big = scaled(2.4).map((p) => ({ x: Math.min(0.99, Math.max(0.01, p.x)), y: Math.min(0.99, Math.max(0.01, p.y)), z: p.z }));
    expect(['close', 'edge']).toContain(handFraming(big, sc.aspect));
    expect(handFraming(null, 1)).toBeNull();
  });
});
