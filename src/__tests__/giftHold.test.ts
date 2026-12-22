import { describe, expect, it } from 'vitest';
import { GIFT_HOLD_MS, GIFT_SETTLE_MS, GiftOpenHold } from '../core/giftHold';

const run = (h: GiftOpenHold, ms: number, t0: number, open: boolean, fresh = true, palm: (t: number) => { x: number; y: number } | null = () => ({ x: 0.5, y: 0.5 })) => {
  let fired = 0;
  for (let t = 0; t < ms; t += 33) if (h.update(33, t0 + t, open, fresh, palm(t))) fired++;
  return fired;
};

describe('GiftOpenHold', () => {
  it('ignores an open palm until the gift has settled', () => {
    const h = new GiftOpenHold();
    expect(run(h, GIFT_SETTLE_MS - 50, 0, true)).toBe(0);
    expect(h.progress).toBe(0);
  });

  it('opens after a steady open palm is held, exactly once', () => {
    const h = new GiftOpenHold();
    const fired = run(h, GIFT_HOLD_MS + 200, GIFT_SETTLE_MS, true);
    expect(fired).toBe(1);
    expect(run(h, 500, 3000, true)).toBe(0);
  });

  it('does not open while the hand is moving fast', () => {
    const h = new GiftOpenHold();
    expect(run(h, 2000, GIFT_SETTLE_MS, true, true, (t) => ({ x: 0.5 + 0.3 * Math.sin(t / 60), y: 0.5 }))).toBe(0);
  });

  it('falls back when the hand closes or the frame is stale', () => {
    const h = new GiftOpenHold();
    run(h, GIFT_HOLD_MS * 0.6, GIFT_SETTLE_MS, true);
    const mid = h.progress;
    expect(mid).toBeGreaterThan(0.4);
    run(h, 300, 2000, false);
    expect(h.progress).toBeLessThan(mid);
    run(h, 600, 2400, true, false);
    expect(h.progress).toBe(0);
  });
});
