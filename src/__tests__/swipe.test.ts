import { describe, expect, it } from 'vitest';
import { SwipeUpDetector } from '../tracking/gestureDetectors';
import { makeHand, seeded, type Frame } from './handModel';
import { count, replayReal, replaySynthetic } from './replay';

/** Palm path samples (x, y) at 30 fps for a stroke from (x0,y0) to (x1,y1) over ms. */
function stroke(det: SwipeUpDetector, x0: number, y0: number, x1: number, y1: number, ms: number, t0 = 0, palm = 0.15, fps = 30): { fired: number; t: number } {
  let fired = 0;
  const n = Math.max(2, Math.round((ms / 1000) * fps));
  let t = t0;
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const k = u * u * (3 - 2 * u);
    t = t0 + (u * ms);
    if (det.update(x0 + (x1 - x0) * k, y0 + (y1 - y0) * k, t, palm)) fired++;
  }
  return { fired, t };
}

describe('swipe up detector', () => {
  it('detects a normal upward swipe exactly once', () => {
    const d = new SwipeUpDetector();
    const r = stroke(d, 0.6, 0.75, 0.6, 0.35, 350);
    expect(r.fired).toBe(1);
  });
  it('ignores slow upward movement', () => {
    const d = new SwipeUpDetector();
    expect(stroke(d, 0.6, 0.8, 0.6, 0.3, 2500).fired).toBe(0);
  });
  it('rejects diagonal and horizontal movement', () => {
    const d = new SwipeUpDetector();
    expect(stroke(d, 0.3, 0.75, 0.75, 0.35, 350).fired).toBe(0); // ~48° from vertical
    expect(stroke(d, 0.3, 0.5, 0.9, 0.48, 300, 1000).fired).toBe(0);
  });
  it('accepts a slightly slanted swipe', () => {
    const d = new SwipeUpDetector();
    expect(stroke(d, 0.55, 0.78, 0.68, 0.35, 350).fired).toBe(1); // ~17°
  });
  it('rejects downward movement', () => {
    const d = new SwipeUpDetector();
    expect(stroke(d, 0.6, 0.3, 0.6, 0.8, 300).fired).toBe(0);
  });
  it('requires more travel when the hand is close to the camera (adaptive distance)', () => {
    const d = new SwipeUpDetector();
    // 0.16 of the frame is enough for a far hand ...
    expect(stroke(d, 0.6, 0.6, 0.6, 0.44, 200, 0, 0.12).fired).toBe(1);
    // ... but not for a big, close hand (palm 0.3 -> needs ~0.26)
    const d2 = new SwipeUpDetector();
    expect(stroke(d2, 0.6, 0.6, 0.6, 0.44, 200, 0, 0.3).fired).toBe(0);
  });
  it('applies a cooldown', () => {
    const d = new SwipeUpDetector();
    expect(stroke(d, 0.6, 0.75, 0.6, 0.35, 300, 0).fired).toBe(1);
    expect(stroke(d, 0.6, 0.75, 0.6, 0.35, 300, 400).fired).toBe(0);
    expect(stroke(d, 0.6, 0.75, 0.6, 0.35, 300, 2500).fired).toBe(1);
  });
});

describe('swipe up on tracking loss', () => {
  it('accepts a fast swipe that leaves through the top of the frame', () => {
    const d = new SwipeUpDetector();
    // only 0.1 of upward travel is seen (less than the 0.14 needed) before the hand leaves the frame
    expect(d.update(0.6, 0.36, 0, 0.15)).toBe(false);
    expect(d.update(0.6, 0.31, 33, 0.15)).toBe(false);
    expect(d.update(0.6, 0.26, 66, 0.15)).toBe(false);
    // hand top = 0.26 - 1.4*0.15 = 0.05 -> at the top edge
    expect(d.onLost(110)).toBe(true);
  });
  it('rejects a hand that disappears mid-frame (occlusion)', () => {
    const d = new SwipeUpDetector();
    d.update(0.6, 0.66, 0, 0.15);
    d.update(0.6, 0.6, 33, 0.15);
    d.update(0.6, 0.55, 66, 0.15);
    expect(d.onLost(100)).toBe(false);
  });
  it('rejects disappearing without an upward trajectory', () => {
    const d = new SwipeUpDetector();
    for (let i = 0; i < 10; i++) d.update(0.6 + (i % 2) * 0.002, 0.3, i * 33, 0.15);
    expect(d.onLost(340)).toBe(false);
    const d2 = new SwipeUpDetector();
    for (let i = 0; i < 6; i++) d2.update(0.6 + i * 0.06, 0.3, i * 33, 0.15); // sideways exit
    expect(d2.onLost(200)).toBe(false);
  });
  it('rejects a stale trajectory (loss reported long after the last sample)', () => {
    const d = new SwipeUpDetector();
    d.update(0.6, 0.36, 0, 0.15);
    d.update(0.6, 0.31, 33, 0.15);
    d.update(0.6, 0.26, 66, 0.15);
    expect(d.onLost(500)).toBe(false);
  });
  it('rejects a slow drift that ends near the top', () => {
    const d = new SwipeUpDetector();
    for (let i = 0; i < 20; i++) d.update(0.6, 0.35 - i * 0.004, i * 33, 0.15);
    expect(d.onLost(680)).toBe(false);
  });
});

describe('swipe through the recognizer', () => {
  const hand = (cx: number, cy: number, t: number, rand: () => number): Frame => ({ t, lm: makeHand({ cx, cy, size: 0.15, noise: 0.003, rand }) });
  it('a hand vanishing while still never counts as a swipe', () => {
    const rand = seeded(5);
    const frames: Frame[] = [];
    for (let i = 0; i < 30; i++) frames.push(hand(0.66, 0.4, i * 33, rand));
    for (let i = 30; i < 50; i++) frames.push({ t: i * 33, lm: null });
    expect(count(replaySynthetic(frames), 'swipeUp')).toBe(0);
  });
  it('temporary occlusion during an upward move does not count', () => {
    const rand = seeded(6);
    const frames: Frame[] = [];
    for (let i = 0; i < 15; i++) frames.push(hand(0.66, 0.7, i * 33, rand));
    for (let i = 0; i < 4; i++) frames.push(hand(0.66, 0.7 - i * 0.03, (15 + i) * 33, rand));
    for (let i = 19; i < 25; i++) frames.push({ t: i * 33, lm: null });
    for (let i = 25; i < 40; i++) frames.push(hand(0.66, 0.6, i * 33, rand)); // comes back
    expect(count(replaySynthetic(frames), 'swipeUp')).toBe(0);
  });
  it('a real swipe fires once', () => {
    const rand = seeded(7);
    const frames: Frame[] = [];
    for (let i = 0; i < 15; i++) frames.push(hand(0.66, 0.72, i * 33, rand));
    for (let i = 0; i <= 10; i++) frames.push(hand(0.66, 0.72 - i * 0.045, (15 + i) * 33, rand));
    for (let i = 26; i < 40; i++) frames.push(hand(0.66, 0.27, i * 33, rand));
    expect(count(replaySynthetic(frames), 'swipeUp')).toBe(1);
  });
});

describe('swipe on real MediaPipe landmarks', () => {
  it('upward swipes fire once (leaving the frame, and inside the frame)', () => {
    expect(count(replayReal('swipe_up_exit'), 'swipeUp')).toBe(1);
    expect(count(replayReal('swipe_up_in_frame'), 'swipeUp')).toBe(1);
  });
  it('slow, diagonal, downward, occluded, vanishing and sideways exits never fire', () => {
    for (const n of ['swipe_up_slow', 'swipe_diagonal', 'swipe_down', 'occluded_mid_frame', 'vanish_static', 'exit_sideways', 'line_vertical', 'circle_cw', 'wander', 'wander_2']) {
      expect(count(replayReal(n), 'swipeUp'), n).toBe(0);
    }
  });
});
