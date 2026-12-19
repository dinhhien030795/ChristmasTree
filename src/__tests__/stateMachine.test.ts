import { describe, expect, it } from 'vitest';
import { ExperienceStateManager } from '../core/ExperienceStateManager';

describe('ExperienceStateManager', () => {
  it('walks the full happy path in order', () => {
    const m = new ExperienceStateManager();
    const seq = ['START', 'CAMERA_READY', 'FIST_DETECTED', 'CHARGE_COMPLETE', 'OPEN_PALM', 'EXPLOSION_COMPLETE', 'CLOCKWISE_ROTATION', 'FAMILY_SHOWN', 'FORMATION_COMPLETE', 'SWIPE_UP', 'GIFT_REVEALED', 'OPEN_GIFT', 'GIFT_OPENED'] as const;
    const states: string[] = [];
    m.onTransition((to) => states.push(to));
    for (const e of seq) expect(m.dispatch(e)).toBe(true);
    expect(states).toEqual([
      'CAMERA_INITIALIZING', 'READY', 'CHARGING', 'WAITING_FOR_OPEN_PALM', 'EXPLODING',
      'WAITING_FOR_CLOCKWISE_ROTATION', 'FORMING_FAMILY', 'FORMING_MESSAGE', 'WAITING_FOR_UPWARD_SWIPE', 'REVEALING_GIFT', 'WAITING_FOR_GIFT_OPEN', 'OPENING_GIFT', 'COMPLETED',
    ]);
  });

  it('rejects out-of-order gestures', () => {
    const m = new ExperienceStateManager();
    m.dispatch('START');
    m.dispatch('CAMERA_UNAVAILABLE');
    expect(m.state).toBe('READY');
    expect(m.dispatch('OPEN_PALM')).toBe(false);
    expect(m.dispatch('SWIPE_UP')).toBe(false);
    expect(m.dispatch('CLOCKWISE_ROTATION')).toBe(false);
    m.dispatch('FIST_DETECTED');
    expect(m.dispatch('OPEN_PALM')).toBe(false); // must reach 100% first
    expect(m.dispatch('CHARGE_CANCELLED')).toBe(true);
    expect(m.state).toBe('READY');
  });

  it('supports restart and exit but not before the camera step', () => {
    const m = new ExperienceStateManager();
    expect(m.dispatch('RESTART')).toBe(false);
    m.dispatch('START');
    expect(m.dispatch('RESTART')).toBe(false);
    m.dispatch('CAMERA_READY');
    m.dispatch('FIST_DETECTED');
    expect(m.dispatch('RESTART')).toBe(true);
    expect(m.state).toBe('READY');
    expect(m.dispatch('EXIT')).toBe(true);
    expect(m.state).toBe('IDLE');
  });
});
