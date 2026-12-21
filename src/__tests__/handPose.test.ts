import { describe, expect, it } from 'vitest';
import { classifyPose, computeHandFeatures, measureHand, type HandPose } from '../tracking/handFeatures';
import { makeHand, seeded, type HandParams } from './handModel';
import { realFrames } from './replay';

const pose = (p: HandParams, opts: { aspect?: number; confidence?: number; prev?: HandPose } = {}) =>
  computeHandFeatures(makeHand(p), { aspect: opts.aspect, confidence: opts.confidence, prevPose: opts.prev }).pose;

/** Fraction of noisy samples classified as `expected`. */
// Real MediaPipe jitter on the sample photos is ~0.002-0.003 frame heights; test above that.
function robustness(p: HandParams, expected: HandPose, noise = 0.0035, n = 300): number {
  const rand = seeded(42);
  let ok = 0;
  for (let i = 0; i < n; i++) if (pose({ ...p, noise, rand }) === expected) ok++;
  return ok / n;
}

describe('hand pose: open palm', () => {
  it('recognises a natural open palm', () => {
    expect(pose({})).toBe('open');
    expect(pose({ curl: 0.12, spread: 0.3 })).toBe('open'); // relaxed, slightly bent fingers
  });
  it('does not require a perfectly extended thumb', () => {
    expect(pose({ thumb: 0.5 })).toBe('open'); // thumb resting along the index finger
    expect(pose({ thumb: 0.75 })).toBe('open');
  });
  it('rejects a partially open hand', () => {
    expect(pose({ curl: 0.45 })).toBe('partial');
    expect(pose({ curl: [0, 0, 1, 1] })).toBe('partial'); // victory
    expect(pose({ curl: [0, 1, 1, 1], thumb: 0.2 })).toBe('partial'); // pointing
  });
  it('is invariant to in-plane rotation, tilt and hand size', () => {
    for (const roll of [-1.2, -0.5, 0, 0.6, 1.3, Math.PI]) expect(pose({ roll })).toBe('open');
    for (const pitch of [-0.6, 0.6]) expect(pose({ pitch })).toBe('open');
    for (const size of [0.08, 0.12, 0.2, 0.32]) expect(pose({ size })).toBe('open');
    expect(pose({ left: true })).toBe('open');
  });
  it('relaxes the thumb threshold when the palm is seen side-on', () => {
    const facing = measureHand(makeHand({ thumb: 0.42 }));
    const sideOn = measureHand(makeHand({ thumb: 0.42, yaw: 1.3 }));
    expect(sideOn.palmVisibility).toBeLessThan(0.2);
    expect(facing.palmVisibility).toBeGreaterThan(0.9);
    expect(pose({ yaw: 1.3, thumb: 0.5 })).toBe('open');
    expect(pose({ yaw: 1.0 })).toBe('open');
  });
  it('stays stable under landmark noise', () => {
    expect(robustness({}, 'open')).toBeGreaterThan(0.97);
    expect(robustness({ thumb: 0.6, size: 0.12 }, 'open')).toBeGreaterThan(0.9);
  });
});

describe('hand pose: fist', () => {
  it('recognises a natural (not tight) fist', () => {
    expect(pose({ curl: 0.6, thumb: 0.3 })).toBe('fist');
    expect(pose({ curl: 0.75, thumb: 0.2 })).toBe('fist');
    expect(pose({ curl: 1, thumb: 0 })).toBe('fist');
  });
  it('ignores the thumb (thumb tucked or out)', () => {
    expect(pose({ curl: 0.7, thumb: 0 })).toBe('fist');
    expect(pose({ curl: 0.7, thumb: 1 })).toBe('fist');
  });
  it('is invariant to rotation, tilt, size and handedness', () => {
    for (const roll of [-1.2, 0, 1.3]) expect(pose({ curl: 0.7, roll })).toBe('fist');
    for (const yaw of [-1.0, 1.0]) expect(pose({ curl: 0.7, yaw })).toBe('fist');
    for (const size of [0.08, 0.3]) expect(pose({ curl: 0.7, size })).toBe('fist');
    expect(pose({ curl: 0.7, left: true })).toBe('fist');
  });
  it('a half-closed hand is not a fist', () => {
    expect(pose({ curl: 0.35 })).not.toBe('fist');
    expect(pose({ curl: [1, 1, 1, 0] })).not.toBe('fist'); // pinky out
  });
  it('stays stable under landmark noise', () => {
    expect(robustness({ curl: 0.7, thumb: 0.3 }, 'fist')).toBeGreaterThan(0.97);
  });
});

describe('hand pose: occlusion, confidence, hysteresis', () => {
  it('a hand partly outside the frame never counts as fist or open', () => {
    expect(pose({ cy: 0.97, size: 0.2 }, { aspect: 4 / 3 })).toBe('occluded');
    expect(pose({ curl: 0.7, cx: 1.32, size: 0.2 }, { aspect: 4 / 3 })).toBe('occluded');
    expect(pose({ cy: 0.5 }, { aspect: 4 / 3 })).toBe('open');
  });
  it('low-confidence detections are occluded', () => {
    expect(pose({}, { confidence: 0.3 })).toBe('occluded');
    expect(pose({ curl: 0.7 }, { confidence: 0.3 })).toBe('occluded');
  });
  it('uses hysteresis around the open/partial boundary', () => {
    // not extended enough to ENTER 'open' (needs >= 0.6), but enough to STAY open (>= 0.45)
    const m = measureHand(makeHand({ curl: 0.38 }));
    const ext = 1 - Math.max(...m.curl);
    expect(ext).toBeGreaterThan(0.45);
    expect(ext).toBeLessThan(0.6);
    expect(classifyPose(m, 'partial')).toBe('partial');
    expect(classifyPose(m, 'open')).toBe('open');
  });
  it('uses hysteresis around the fist boundary', () => {
    const m = measureHand(makeHand({ curl: 0.43 }));
    expect(Math.min(...m.curl)).toBeLessThan(0.5);
    expect(Math.min(...m.curl)).toBeGreaterThan(0.36);
    expect(classifyPose(m, 'partial')).not.toBe('fist');
    expect(classifyPose(m, 'fist')).toBe('fist');
  });
});

describe('hand pose on real MediaPipe landmarks', () => {
  const expectAll = (name: string, expected: HandPose, min = 1) => {
    const { aspect, frames } = realFrames(name);
    const withHand = frames.filter((f) => f.lm);
    const ok = withHand.filter((f) => computeHandFeatures(f.lm!, { aspect, confidence: f.score }).pose === expected).length;
    expect(withHand.length).toBeGreaterThan(10);
    expect(ok / withHand.length).toBeGreaterThanOrEqual(min);
  };
  it('open palms (sizes, rotations, pointing down)', () => {
    for (const n of ['open_static', 'open_small', 'open_large', 'open_rot_left', 'open_rot_right', 'open_pointing_down']) expectAll(n, 'open');
  });
  it('fists', () => {
    for (const n of ['fist_static', 'fist_small', 'fist_rot']) expectAll(n, 'fist');
  });
  it('partial hands', () => {
    expectAll('victory', 'partial');
    expectAll('pointing', 'partial');
  });
});
