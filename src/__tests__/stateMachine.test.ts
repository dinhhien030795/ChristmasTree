import { describe, expect, it } from 'vitest';
import { ExperienceStateManager, gestureToEvent, STATE_ORDER, type ExperienceEvent, type ExperienceState, type GestureName } from '../core/ExperienceStateManager';
import { GestureRecognizer } from '../tracking/GestureRecognizer';
import { realFrames } from './replay';

const HAPPY: ExperienceEvent[] = ['START', 'CAMERA_READY', 'FIST_DETECTED', 'CHARGE_COMPLETE', 'OPEN_PALM', 'EXPLOSION_COMPLETE', 'CLOCKWISE_ROTATION', 'FORMATION_COMPLETE', 'SWIPE_UP', 'GIFT_REVEALED', 'OPEN_GIFT', 'GIFT_OPENED'];

/** A state machine driven to `target` along the happy path. */
function at(target: ExperienceState): ExperienceStateManager {
  const m = new ExperienceStateManager();
  for (const e of HAPPY) {
    if (m.state === target) break;
    m.dispatch(e);
  }
  expect(m.state).toBe(target);
  return m;
}

describe('ExperienceStateManager', () => {
  it('walks the full happy path in order', () => {
    const m = new ExperienceStateManager();
    const states: string[] = [];
    m.onTransition((to) => states.push(to));
    for (const e of HAPPY) expect(m.dispatch(e)).toBe(true);
    expect(states).toEqual(STATE_ORDER.slice(1));
  });

  it('accepts each gesture event only in its own stage', () => {
    const owner: Record<string, ExperienceState> = {
      FIST_DETECTED: 'READY',
      OPEN_PALM: 'WAITING_FOR_OPEN_PALM',
      CLOCKWISE_ROTATION: 'WAITING_FOR_CLOCKWISE_ROTATION',
      SWIPE_UP: 'WAITING_FOR_UPWARD_SWIPE',
      OPEN_GIFT: 'WAITING_FOR_GIFT_OPEN',
    };
    for (const state of STATE_ORDER) {
      for (const [ev, home] of Object.entries(owner)) {
        expect(at(state).can(ev as ExperienceEvent), `${ev} in ${state}`).toBe(state === home);
      }
    }
  });

  it('rejects duplicate gestures', () => {
    const m = at('WAITING_FOR_OPEN_PALM');
    expect(m.dispatch('OPEN_PALM')).toBe(true);
    expect(m.dispatch('OPEN_PALM')).toBe(false);
    const c = at('WAITING_FOR_CLOCKWISE_ROTATION');
    expect(c.dispatch('CLOCKWISE_ROTATION')).toBe(true);
    expect(c.dispatch('CLOCKWISE_ROTATION')).toBe(false);
    const s = at('WAITING_FOR_UPWARD_SWIPE');
    expect(s.dispatch('SWIPE_UP')).toBe(true);
    expect(s.dispatch('SWIPE_UP')).toBe(false);
  });

  it('a released fist cancels charging only while charging', () => {
    const m = at('CHARGING');
    expect(m.dispatch('OPEN_PALM')).toBe(false); // must reach 100% first
    expect(m.dispatch('CHARGE_CANCELLED')).toBe(true);
    expect(m.state).toBe('READY');
    expect(at('WAITING_FOR_OPEN_PALM').dispatch('CHARGE_CANCELLED')).toBe(false);
  });

  it('restart works from every stage after the camera step and returns to the tree', () => {
    for (const s of STATE_ORDER.slice(STATE_ORDER.indexOf('READY'))) {
      const m = at(s);
      expect(m.dispatch('RESTART'), s).toBe(true);
      expect(m.state).toBe('READY');
    }
    expect(at('IDLE').dispatch('RESTART')).toBe(false);
    expect(at('CAMERA_INITIALIZING').dispatch('RESTART')).toBe(false);
  });

  it('exit works from every stage, including while the camera starts', () => {
    for (const s of STATE_ORDER.slice(1)) {
      const m = at(s);
      expect(m.dispatch('EXIT'), s).toBe(true);
      expect(m.state).toBe('IDLE');
    }
  });

  it('camera failure still reaches the tree (touch fallback) and the story is unchanged', () => {
    const m = new ExperienceStateManager();
    m.dispatch('START');
    expect(m.dispatch('CAMERA_UNAVAILABLE')).toBe(true);
    expect(m.state).toBe('READY');
    for (const e of HAPPY.slice(2)) expect(m.dispatch(e)).toBe(true);
    expect(m.state).toBe('COMPLETED');
  });
});

describe('gestureToEvent (gesture routing)', () => {
  const G: GestureName[] = ['openPalm', 'clockwise', 'swipeUp', 'fist'];
  it('maps every gesture only in its own stage', () => {
    for (const s of STATE_ORDER) {
      for (const g of G) {
        const ev = gestureToEvent(s, g, 10_000, true);
        const expected =
          (g === 'openPalm' && s === 'WAITING_FOR_OPEN_PALM' && 'OPEN_PALM') ||
          (g === 'openPalm' && s === 'WAITING_FOR_GIFT_OPEN' && 'OPEN_GIFT') ||
          (g === 'clockwise' && s === 'WAITING_FOR_CLOCKWISE_ROTATION' && 'CLOCKWISE_ROTATION') ||
          (g === 'swipeUp' && s === 'WAITING_FOR_UPWARD_SWIPE' && 'SWIPE_UP') ||
          null;
        expect(ev, `${g} in ${s}`).toBe(expected);
      }
    }
  });
  it('ignores carry-over motion right after a stage starts', () => {
    expect(gestureToEvent('WAITING_FOR_CLOCKWISE_ROTATION', 'clockwise', 200)).toBeNull();
    expect(gestureToEvent('WAITING_FOR_UPWARD_SWIPE', 'swipeUp', 300)).toBeNull();
  });
  it('opens the gift only after the hand closed first', () => {
    expect(gestureToEvent('WAITING_FOR_GIFT_OPEN', 'openPalm', 5000, false)).toBeNull();
    expect(gestureToEvent('WAITING_FOR_GIFT_OPEN', 'openPalm', 5000, true)).toBe('OPEN_GIFT');
  });
});

describe('full story from real MediaPipe landmarks', () => {
  /**
   * Plays recorded camera sessions through recognizer -> routing -> state machine, with the
   * timed transitions (charge, explosion, formation, reveal) dispatched as the app does.
   * Every gesture is also played in the WRONG stage first, which must change nothing.
   */
  it('reaches COMPLETED, and wrong-stage gestures are ignored', () => {
    const m = new ExperienceStateManager();
    m.dispatch('START');
    m.dispatch('CAMERA_READY');
    const g = new GestureRecognizer();
    let fsmTime = 0;
    let lastState = m.state;
    let giftArmed = false;
    g.on((e) => {
      const ev = gestureToEvent(m.state, e, fsmTime, giftArmed);
      if (ev) m.dispatch(ev);
    });
    let clock = 0;
    const play = (name: string) => {
      const { aspect, frames } = realFrames(name);
      const t0 = frames[0].t;
      for (const f of frames) {
        const t = clock + (f.t - t0);
        g.update(f.lm, t, aspect, f.score);
        if (m.state !== lastState) {
          lastState = m.state;
          fsmTime = 0;
        } else fsmTime += 33;
        // stage entry resets, as Experience.onEnter does
        if (fsmTime === 0 && m.state === 'WAITING_FOR_CLOCKWISE_ROTATION') g.resetRotation();
        if (fsmTime === 0 && m.state === 'WAITING_FOR_UPWARD_SWIPE') g.resetSwipe();
        // continuous fist -> charging (as Experience.tick does)
        if (m.state === 'READY' && g.snapshot.fistHeld) m.dispatch('FIST_DETECTED');
        if (m.state === 'WAITING_FOR_GIFT_OPEN' && g.snapshot.fistHeld) giftArmed = true;
      }
      clock += frames[frames.length - 1].t - t0 + 33;
      // hand leaves between takes
      for (let i = 0; i < 20; i++) g.update(null, (clock += 33), aspect);
    };

    // wrong stage: circle and swipe while the tree waits for a fist
    play('circle_cw');
    play('swipe_up_exit');
    expect(m.state).toBe('READY');
    play('fist_static');
    expect(m.state).toBe('CHARGING');
    m.dispatch('CHARGE_COMPLETE');
    lastState = m.state;
    fsmTime = 0;
    play('circle_cw'); // open palm is the only valid gesture here: its open palm releases
    expect(m.state).toBe('EXPLODING');
    m.dispatch('EXPLOSION_COMPLETE');
    lastState = m.state;
    fsmTime = 0;
    g.resetRotation();
    play('swipe_up_exit'); // wrong stage
    play('circle_ccw'); // wrong direction
    play('wander');
    expect(m.state).toBe('WAITING_FOR_CLOCKWISE_ROTATION');
    play('circle_cw');
    expect(m.state).toBe('FORMING_MESSAGE');
    m.dispatch('FORMATION_COMPLETE');
    lastState = m.state;
    fsmTime = 0;
    g.resetSwipe();
    play('circle_cw'); // wrong stage
    play('occluded_mid_frame');
    play('vanish_static');
    expect(m.state).toBe('WAITING_FOR_UPWARD_SWIPE');
    play('swipe_up_exit');
    expect(m.state).toBe('REVEALING_GIFT');
    m.dispatch('GIFT_REVEALED');
    lastState = m.state;
    fsmTime = 0;
    play('open_static'); // open alone does not unwrap
    expect(m.state).toBe('WAITING_FOR_GIFT_OPEN');
    play('fist_then_open');
    expect(m.state).toBe('OPENING_GIFT');
    m.dispatch('GIFT_OPENED');
    expect(m.state).toBe('COMPLETED');
  });
});
