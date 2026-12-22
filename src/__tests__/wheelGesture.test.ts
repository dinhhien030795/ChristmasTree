import { describe, expect, it } from 'vitest';
import { CHARGE_MS, CONFIRM_MS, COOLDOWN_MS, LOST_RESET_MS, RELEASE_MS, WheelGesture, type WheelGestureEvent, type WheelHandInput } from '../surprise/wheelGesture';

const OPEN: WheelHandInput = { present: true, pose: 'open' };
const FIST: WheelHandInput = { present: true, pose: 'fist' };
const OTHER: WheelHandInput = { present: true, pose: 'other' };
const NONE: WheelHandInput = { present: false, pose: 'other' };

/** Feeds `input` for `ms` at 30 Hz; returns the events produced. */
function feed(g: WheelGesture, input: WheelHandInput, ms: number): WheelGestureEvent[] {
  const out: WheelGestureEvent[] = [];
  for (let t = 0; t < ms; t += 33) {
    const e = g.update(33, input);
    if (e) out.push(e);
  }
  return out;
}

function armed() {
  const g = new WheelGesture();
  feed(g, OPEN, CONFIRM_MS + 50);
  expect(g.step).toBe('armed');
  return g;
}

describe("Santa's Magic Spin gesture", () => {
  it('needs a stable open palm (~0.5 s) before anything else counts', () => {
    const g = new WheelGesture();
    expect(feed(g, FIST, 3000)).toEqual([]); // a fist first does nothing
    expect(feed(g, OPEN, CONFIRM_MS - 120)).toEqual([]);
    expect(g.step).toBe('show');
    expect(feed(g, OPEN, 200)).toEqual(['armed']);
  });

  it('a flickering open palm does not confirm', () => {
    const g = new WheelGesture();
    for (let i = 0; i < 20; i++) {
      feed(g, OPEN, 150);
      feed(g, OTHER, 200);
    }
    expect(g.step).toBe('show');
  });

  it('a held fist charges over ~1.5 s with smooth progress', () => {
    const g = armed();
    expect(feed(g, FIST, 33)).toEqual(['chargeStart']);
    const samples: number[] = [];
    for (let t = 0; t < CHARGE_MS - 100; t += 33) {
      g.update(33, FIST);
      samples.push(g.charge);
    }
    expect(samples.every((v, i) => i === 0 || v >= samples[i - 1])).toBe(true);
    expect(g.charge).toBeGreaterThan(0.85);
    expect(g.charge).toBeLessThan(1);
    expect(feed(g, FIST, 200)).toEqual(['charged']);
  });

  it('opening early drains the ring and cancels without spinning, then cools down', () => {
    const g = armed();
    feed(g, FIST, 700);
    expect(g.step).toBe('charging');
    const ev: WheelGestureEvent[] = [];
    for (let i = 0; i < 60 && !ev.length; i++) {
      const e = g.update(33, OPEN);
      if (e) ev.push(e);
    }
    expect(ev).toEqual(['chargeCancel']);
    expect(ev).not.toContain('release');
    expect(g.step).toBe('armed');
    expect(feed(g, FIST, COOLDOWN_MS - 100)).toEqual([]); // cooldown: no instant restart
    expect(feed(g, FIST, 200)).toEqual(['chargeStart']);
  });

  it('a hand lost while charging pauses briefly, then drains', () => {
    const g = armed();
    feed(g, FIST, 600);
    const c = g.charge;
    feed(g, NONE, 165); // one or two missed detections
    expect(g.charge).toBeCloseTo(c, 5);
    expect(feed(g, NONE, 1000)).toEqual(['chargeCancel']);
  });

  it('a hand gone for a while must be shown again', () => {
    const g = armed();
    expect(feed(g, NONE, LOST_RESET_MS + 100)).toEqual(['disarmed']);
    expect(g.step).toBe('show');
  });

  it('once charged, a stable open palm (~0.4 s) releases exactly one spin', () => {
    const g = armed();
    feed(g, FIST, CHARGE_MS + 100);
    expect(g.step).toBe('charged');
    feed(g, NONE, 3000); // the full ring waits
    expect(g.step).toBe('charged');
    feed(g, OPEN, RELEASE_MS - 120);
    feed(g, FIST, 100); // an interrupted release starts over
    expect(g.release).toBe(0);
    expect(feed(g, OPEN, RELEASE_MS + 50)).toEqual(['release']);
    // everything afterwards is ignored
    expect(feed(g, FIST, 3000)).toEqual([]);
    expect(feed(g, OPEN, 3000)).toEqual([]);
    expect(g.step).toBe('released');
  });

  it('reset starts a new round', () => {
    const g = armed();
    feed(g, FIST, CHARGE_MS + 100);
    feed(g, OPEN, RELEASE_MS + 50);
    g.reset();
    expect(g.step).toBe('show');
    expect([g.confirm, g.charge, g.release]).toEqual([0, 0, 0]);
  });
});
