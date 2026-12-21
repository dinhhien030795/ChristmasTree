import { describe, expect, it } from 'vitest';
import { CircleGestureTracker } from '../tracking/gestureDetectors';
import { GestureRecognizer } from '../tracking/GestureRecognizer';
import { circlePath, gaussian, makeHand, seeded, type Frame } from './handModel';
import { count, replayReal, replaySynthetic } from './replay';

/** A stable open palm for `ms` at (cx, cy) so the circle tracker is armed. */
const settle = (ms = 500, cx = 0.66, cy = 0.5, t0 = 0, rand = seeded(3)): Frame[] =>
  Array.from({ length: Math.round(ms / 33) }, (_, i) => ({ t: t0 + i * 33, lm: makeHand({ cx, cy, noise: 0.003, rand }) }));

function circleGesture(opts: Parameters<typeof circlePath>[0]): Frame[] {
  const s = settle(500, (opts.cx ?? 0.66) + Math.cos(opts.startAngle ?? -Math.PI / 2) * (opts.radius ?? 0.08), (opts.cy ?? 0.5) + Math.sin(opts.startAngle ?? -Math.PI / 2) * (opts.radius ?? 0.08) * (opts.ellipse ?? 1));
  return [...s, ...circlePath({ ...opts, t0: 520 })];
}

/** Hand darting between random points with natural velocity profiles (minimum-jerk strokes). */
function randomDarts(seed: number, strokes = 10, fps = 30): Frame[] {
  const rand = seeded(seed);
  const frames: Frame[] = settle(400, 0.66, 0.5, 0, rand);
  let t = 420, x = 0.66, y = 0.5;
  for (let s = 0; s < strokes; s++) {
    const nx = 0.35 + rand() * 0.6, ny = 0.25 + rand() * 0.5;
    const dur = 250 + rand() * 450;
    const n = Math.max(2, Math.round((dur / 1000) * fps));
    for (let i = 1; i <= n; i++) {
      const u = i / n;
      const k = u * u * u * (10 - 15 * u + 6 * u * u); // minimum jerk
      frames.push({ t, lm: makeHand({ cx: x + (nx - x) * k, cy: y + (ny - y) * k, noise: 0.003, rand }) });
      t += 1000 / fps;
    }
    x = nx;
    y = ny;
    // brief hesitation
    const hold = Math.round(rand() * 6);
    for (let i = 0; i < hold; i++) {
      frames.push({ t, lm: makeHand({ cx: x, cy: y, noise: 0.003, rand }) });
      t += 1000 / fps;
    }
  }
  return frames;
}

/** Smooth random wandering (low-pass filtered noise velocity, no momentum loops). */
function jitterWalk(seed: number, ms = 5000): Frame[] {
  const rand = seeded(seed);
  const frames: Frame[] = settle(400, 0.66, 0.5, 0, rand);
  let x = 0.66, y = 0.5, vx = 0, vy = 0;
  for (let t = 420; t < ms; t += 33) {
    vx = vx * 0.6 + gaussian(rand) * 0.006;
    vy = vy * 0.6 + gaussian(rand) * 0.006;
    x = Math.min(1.0, Math.max(0.35, x + vx));
    y = Math.min(0.75, Math.max(0.25, y + vy));
    frames.push({ t, lm: makeHand({ cx: x, cy: y, noise: 0.003, rand }) });
  }
  return frames;
}

describe('clockwise circle: synthetic hands', () => {
  it('slow clockwise circle triggers once', () => {
    const r = replaySynthetic(circleGesture({ clockwise: true, degrees: 300, durationMs: 3000 }));
    expect(count(r, 'clockwise')).toBe(1);
  });
  it('fast clockwise circle triggers once', () => {
    const r = replaySynthetic(circleGesture({ clockwise: true, degrees: 300, durationMs: 700 }));
    expect(count(r, 'clockwise')).toBe(1);
  });
  it('does not need a full 360°: ~250° is enough', () => {
    const r = replaySynthetic(circleGesture({ clockwise: true, degrees: 250, durationMs: 1400 }));
    expect(count(r, 'clockwise')).toBe(1);
  });
  it('works for small and large circles, ellipses, any start angle and 15 fps', () => {
    for (const radius of [0.045, 0.08, 0.16]) expect(count(replaySynthetic(circleGesture({ clockwise: true, degrees: 300, durationMs: 1500, radius })), 'clockwise')).toBe(1);
    expect(count(replaySynthetic(circleGesture({ clockwise: true, degrees: 300, durationMs: 1500, ellipse: 0.6 })), 'clockwise')).toBe(1);
    for (const startAngle of [0, Math.PI / 2, Math.PI]) expect(count(replaySynthetic(circleGesture({ clockwise: true, degrees: 300, durationMs: 1500, startAngle })), 'clockwise')).toBe(1);
    expect(count(replaySynthetic(circleGesture({ clockwise: true, degrees: 300, durationMs: 1500, fps: 15 })), 'clockwise')).toBe(1);
  });
  it('adapts to hand size (near / far from the camera)', () => {
    for (const size of [0.1, 0.25]) {
      const r = replaySynthetic(circleGesture({ clockwise: true, degrees: 300, durationMs: 1500, radius: size * 0.5, hand: { size } }));
      expect(count(r, 'clockwise')).toBe(1);
    }
  });
  it('counter-clockwise circles never trigger', () => {
    for (const durationMs of [700, 1500, 3000]) {
      const r = replaySynthetic(circleGesture({ clockwise: false, degrees: 720, durationMs }));
      expect(count(r, 'clockwise')).toBe(0);
      expect(r.maxRotation).toBeLessThan(0.1);
    }
  });
  it('an incomplete circle shows progress but does not trigger', () => {
    const r = replaySynthetic(circleGesture({ clockwise: true, degrees: 140, durationMs: 800 }));
    expect(count(r, 'clockwise')).toBe(0);
    expect(r.maxRotation).toBeGreaterThan(0.3);
  });
  it('a sharp corner leading into a partial arc does not complete the circle', () => {
    // straight stroke up, a 65° corner, then a 160° clockwise arc: 225° of heading change,
    // but the corner is capped, so the arc alone (+ a little) stays below the 210° target
    const tr = new CircleGestureTracker();
    let t = 0, x = 0.5, y = 0.7;
    for (let i = 0; i < 6; i++) tr.update(x, (y -= 0.03), 0.16, (t += 33), true);
    let h = -Math.PI / 2 + (65 * Math.PI) / 180;
    x += Math.cos(h) * 0.03;
    y += Math.sin(h) * 0.03;
    tr.update(x, y, 0.16, (t += 33), true);
    const dA = (160 * Math.PI) / 180 / 16;
    for (let i = 0; i < 16; i++) {
      h += dA;
      x += Math.cos(h) * 0.08 * dA;
      y += Math.sin(h) * 0.08 * dA;
      tr.update(x, y, 0.16, (t += 33), true);
    }
    expect(tr.state.progress).toBeLessThan(1);
    expect(tr.state.progress).toBeGreaterThan(0.6); // the arc itself still shows progress
  });
  it('random darting movement never triggers', () => {
    let worst = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const r = replaySynthetic(randomDarts(seed));
      expect(count(r, 'clockwise')).toBe(0);
      worst = Math.max(worst, r.maxRotation);
    }
    expect(worst).toBeLessThan(0.9);
  });
  it('random wandering never triggers', () => {
    for (let seed = 1; seed <= 40; seed++) expect(count(replaySynthetic(jitterWalk(seed)), 'clockwise')).toBe(0);
  });
  it('a static open palm and straight lines never accumulate', () => {
    const still = replaySynthetic(settle(4000));
    expect(still.maxRotation).toBe(0);
    const line: Frame[] = [...settle(500, 0.4, 0.5)];
    for (let i = 0; i < 120; i++) line.push({ t: 520 + i * 33, lm: makeHand({ cx: 0.66 + Math.sin(i / 10) * 0.25, cy: 0.5, noise: 0.003, rand: seeded(i) }) });
    const r = replaySynthetic(line);
    expect(r.maxRotation).toBeLessThan(0.05);
  });
  it('a partly open hand does not accumulate rotation', () => {
    const frames = circleGesture({ clockwise: true, degrees: 400, durationMs: 1800, hand: { curl: 0.45 } });
    expect(replaySynthetic(frames).maxRotation).toBe(0);
  });
  it('the palm must be stable before tracking starts (no settle = later start)', () => {
    // circle starts immediately with an open hand: the first ~220 ms are not counted, still triggers
    const r = replaySynthetic(circlePath({ clockwise: true, degrees: 330, durationMs: 1500 }));
    expect(count(r, 'clockwise')).toBe(1);
  });
});

describe('clockwise circle: tracking loss and pauses', () => {
  it('heavy landmark jitter does not break a real circle', () => {
    const r = replaySynthetic(circleGesture({ clockwise: true, degrees: 300, durationMs: 1500, hand: { noise: 0.006 } }));
    expect(count(r, 'clockwise')).toBe(1);
  });
  it('a brief dropout mid-circle keeps the circle going', () => {
    const frames = circleGesture({ clockwise: true, degrees: 300, durationMs: 1500 }).map((f, i) => (i > 25 && i < 29 ? { ...f, lm: null } : f));
    expect(count(replaySynthetic(frames), 'clockwise')).toBe(1);
  });
  it('tracking loss mid-circle keeps progress but needs the palm to stabilise again', () => {
    const g = new GestureRecognizer();
    const a = circleGesture({ clockwise: true, degrees: 150, durationMs: 800 });
    const r1 = replaySynthetic(a, g);
    expect(count(r1, 'clockwise')).toBe(0);
    const kept = g.snapshot.rotationProgress;
    expect(kept).toBeGreaterThan(0.2);
    // hand returns ~0.6 s later (inside the 1.2 s pause window) and completes the circle
    const t0 = a[a.length - 1].t + 600;
    const b = [...settle(450, 0.66 + 0.08, 0.5, t0), ...circlePath({ clockwise: true, degrees: 200, durationMs: 1000, startAngle: 0, t0: t0 + 460 })];
    const r2 = replaySynthetic(b, g);
    expect(count(r2, 'clockwise')).toBe(1);
  });
  it('pausing holds progress, then it decays gracefully (never snaps to 0)', () => {
    const tr = new CircleGestureTracker();
    let t = 0;
    for (let i = 0; i <= 30; i++) {
      const a = -Math.PI / 2 + (i / 30) * Math.PI * 0.8;
      tr.update(0.5 + Math.cos(a) * 0.08, 0.5 + Math.sin(a) * 0.08, 0.16, (t += 33), true);
    }
    const p0 = tr.state.progress;
    expect(p0).toBeGreaterThan(0.3);
    for (let i = 0; i < 30; i++) tr.update(0.5, 0.42, 0.16, (t += 33), true); // still for 1 s
    expect(tr.state.progress).toBeCloseTo(p0, 5);
    tr.update(0.5, 0.42, 0.16, (t += 400), true);
    const p1 = tr.state.progress;
    expect(p1).toBeLessThan(p0);
    expect(p1).toBeGreaterThan(p0 - 0.1);
  });
  it('fires exactly once even if the user keeps circling', () => {
    const r = replaySynthetic(circleGesture({ clockwise: true, degrees: 1080, durationMs: 4000 }));
    expect(count(r, 'clockwise')).toBe(1);
  });
});

describe('clockwise circle on real MediaPipe landmarks', () => {
  it('clockwise circles trigger exactly once (normal, fast, slow, small, 15 fps, dropouts)', () => {
    for (const n of ['circle_cw', 'circle_cw_fast', 'circle_cw_slow', 'circle_cw_small', 'circle_cw_15fps', 'circle_cw_dropouts']) {
      expect(count(replayReal(n), 'clockwise'), n).toBe(1);
    }
  });
  it('counter-clockwise, incomplete, lines, wandering and a still palm never trigger', () => {
    for (const n of ['circle_ccw', 'circle_ccw_fast', 'circle_cw_incomplete', 'line_horizontal', 'line_vertical', 'wander', 'wander_2', 'open_still_long']) {
      expect(count(replayReal(n), 'clockwise'), n).toBe(0);
    }
    expect(replayReal('circle_ccw').maxRotation).toBeLessThan(0.1);
    expect(replayReal('open_still_long').maxRotation).toBe(0);
  });
});
