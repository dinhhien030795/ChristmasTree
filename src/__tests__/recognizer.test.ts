import { describe, expect, it } from 'vitest';
import { GestureRecognizer, HOLD_MS, LOST_MS, RECOVERY_MS, type GestureEvent } from '../tracking/GestureRecognizer';
import { makeHand, seeded, type HandParams } from './handModel';
import { count, replayReal } from './replay';

function run(g: GestureRecognizer, p: HandParams | null, from: number, ms: number, rand = seeded(1), step = 33) {
  let t = from;
  for (; t < from + ms; t += step) g.update(p ? makeHand({ noise: 0.003, rand, ...p }) : null, t);
  return t;
}
function recorder(g: GestureRecognizer) {
  const ev: { e: GestureEvent; t: number }[] = [];
  let now = 0;
  const orig = g.update.bind(g);
  g.update = (lm, t, a, c) => {
    now = t;
    return orig(lm, t, a, c);
  };
  g.on((e) => ev.push({ e, t: now }));
  return ev;
}

describe('GestureRecognizer: poses', () => {
  it('fist becomes stable after ~200 ms, not before', () => {
    const g = new GestureRecognizer();
    const ev = recorder(g);
    let t = run(g, { thumb: 0.8 }, 1000, 500); // hand already in view (past the recovery grace)
    const closeAt = t;
    t = run(g, { curl: 0.7 }, t, 150);
    expect(g.snapshot.fistHeld).toBe(false);
    run(g, { curl: 0.7 }, t, 200);
    expect(g.snapshot.fistHeld).toBe(true);
    const fist = ev.find((e) => e.e === 'fist')!;
    expect(fist.t - closeAt).toBeGreaterThanOrEqual(HOLD_MS.fist);
    expect(fist.t - closeAt).toBeLessThanOrEqual(270);
  });
  it('a fist shown as the hand enters the frame waits for the recovery grace too', () => {
    const g = new GestureRecognizer();
    run(g, { curl: 0.7 }, 1000, RECOVERY_MS + HOLD_MS.fist - 40);
    expect(g.snapshot.fistHeld).toBe(false);
    run(g, { curl: 0.7 }, 1000 + RECOVERY_MS + HOLD_MS.fist, 120);
    expect(g.snapshot.fistHeld).toBe(true);
  });
  it('open palm fires once after ~220 ms of a stable open hand', () => {
    const g = new GestureRecognizer();
    const ev = recorder(g);
    let t = run(g, { curl: 0.7 }, 1000, 600);
    const openAt = t;
    t = run(g, {}, t, 150);
    expect(count({ events: ev } as never, 'openPalm')).toBe(0);
    t = run(g, {}, t, 1500);
    const opens = ev.filter((e) => e.e === 'openPalm');
    expect(opens).toHaveLength(1);
    expect(opens[0].t - openAt).toBeGreaterThanOrEqual(HOLD_MS.open);
    expect(opens[0].t - openAt).toBeLessThanOrEqual(300);
  });
  it('a natural open hand with a relaxed thumb releases', () => {
    const g = new GestureRecognizer();
    const ev = recorder(g);
    run(g, { thumb: 0.55, curl: 0.1, yaw: 0.5 }, 1000, 600);
    expect(ev.filter((e) => e.e === 'openPalm')).toHaveLength(1);
  });
  it('flickering between open and partial does not fire', () => {
    const g = new GestureRecognizer();
    const ev = recorder(g);
    let t = 1000;
    for (let i = 0; i < 40; i++) t = run(g, i % 2 ? {} : { curl: 0.5 }, t, 100);
    expect(ev.filter((e) => e.e === 'openPalm')).toHaveLength(0);
  });
  it('noisy landmarks do not make the stable pose flicker', () => {
    const g = new GestureRecognizer();
    let changes = 0;
    let prev = g.snapshot.pose;
    const rand = seeded(9);
    for (let t = 1000; t < 6000; t += 33) {
      g.update(makeHand({ noise: 0.005, rand }), t);
      if (g.snapshot.pose !== prev) changes++;
      prev = g.snapshot.pose;
    }
    expect(changes).toBe(1); // none -> open, once
  });
  it('a hand partly outside the frame never becomes a fist', () => {
    const g = new GestureRecognizer();
    for (let t = 1000; t < 2000; t += 33) g.update(makeHand({ curl: 0.7, cy: 0.98, size: 0.2 }), t, 4 / 3);
    expect(g.snapshot.fistHeld).toBe(false);
    expect(g.snapshot.rawPose).toBe('occluded');
  });
});

describe('GestureRecognizer: tracking loss and recovery', () => {
  it('losing the hand releases a held fist (charging drains)', () => {
    const g = new GestureRecognizer();
    let t = run(g, { curl: 0.7 }, 1000, 500);
    expect(g.snapshot.fistHeld).toBe(true);
    t = run(g, null, t, LOST_MS + HOLD_MS.none + 100);
    expect(g.snapshot.fistHeld).toBe(false);
    expect(g.snapshot.handPresent).toBe(false);
    expect(g.snapshot.tracking).toBe('searching');
  });
  it('a brief dropout does not drop a held fist', () => {
    const g = new GestureRecognizer();
    let t = run(g, { curl: 0.7 }, 1000, 500);
    t = run(g, null, t, 100);
    expect(g.snapshot.fistHeld).toBe(true);
    run(g, { curl: 0.7 }, t, 200);
    expect(g.snapshot.fistHeld).toBe(true);
  });
  it('a hand reappearing open does not fire before the recovery grace + stability window', () => {
    const g = new GestureRecognizer();
    const ev = recorder(g);
    let t = run(g, { curl: 0.7 }, 1000, 500);
    t = run(g, null, t, 800);
    const back = t;
    run(g, {}, t, 1200);
    const open = ev.find((e) => e.e === 'openPalm')!;
    expect(open).toBeDefined();
    expect(open.t - back).toBeGreaterThanOrEqual(RECOVERY_MS + HOLD_MS.open - 40);
  });
  it('reports the recovering state right after the hand returns', () => {
    const g = new GestureRecognizer();
    let t = run(g, {}, 1000, 400);
    t = run(g, null, t, 600);
    g.update(makeHand({}), t);
    expect(g.snapshot.tracking).toBe('recovering');
    run(g, {}, t + 33, RECOVERY_MS + 50);
    expect(g.snapshot.tracking).toBe('tracking');
  });
  it('clearHand() forgets everything immediately', () => {
    const g = new GestureRecognizer();
    run(g, { curl: 0.7 }, 1000, 500);
    g.clearHand();
    expect(g.snapshot.fistHeld).toBe(false);
    expect(g.snapshot.handPresent).toBe(false);
  });
});

describe('GestureRecognizer on real MediaPipe landmarks', () => {
  it('fist then open palm: one fist event, then one open palm event', () => {
    const r = replayReal('fist_then_open');
    expect(r.events.map((e) => e.e)).toEqual(['fist', 'openPalm']);
  });
  it('partial hands and out-of-frame hands never fire', () => {
    for (const n of ['victory', 'pointing', 'open_half_out_of_frame']) expect(replayReal(n).events, n).toHaveLength(0);
  });
});
