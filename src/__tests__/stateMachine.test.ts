import { describe, expect, it } from 'vitest';
import { WheelGesture } from '../surprise/wheelGesture';
import { GiftOpenHold } from '../core/giftHold';
import { ExperienceStateManager, gestureToEvent, STATE_ORDER, type ExperienceEvent, type ExperienceState, type GestureName } from '../core/ExperienceStateManager';
import { GestureRecognizer } from '../tracking/GestureRecognizer';
import { realFrames } from './replay';

/** Every state of the classic story (the family edition has two of its own, tested at the end). */
const CLASSIC_STATES = STATE_ORDER.filter((s) => s !== 'FORMING_FAMILY' && s !== 'GREETING');

const HAPPY: ExperienceEvent[] = ['START', 'CAMERA_READY', 'FIST_DETECTED', 'CHARGE_COMPLETE', 'OPEN_PALM', 'EXPLOSION_COMPLETE', 'CLOCKWISE_ROTATION', 'FORMATION_COMPLETE', 'SWIPE_UP', 'GIFT_REVEALED', 'OPEN_GIFT', 'GIFT_OPENED', 'READ_RIDDLE', 'LISTEN', 'CONTINUE_RIDDLE', 'WHEEL_CHARGE_START', 'WHEEL_CHARGED', 'SPIN', 'SPIN_COMPLETE', 'PLAY_SONG', 'AUDIO_ENDED', 'CONTINUE_TO_CLUE', 'READ_RIDDLE', 'LISTEN', 'START_TREASURE_HUNT'];
const SURPRISE_EVENTS: ExperienceEvent[] = ['READ_RIDDLE', 'NARRATION_DONE', 'LISTEN', 'LISTEN_END', 'CONTINUE_RIDDLE', 'WHEEL_CHARGE_START', 'WHEEL_CHARGE_CANCELLED', 'WHEEL_CHARGED', 'SPIN', 'SPIN_COMPLETE', 'PLAY_SONG', 'AUDIO_ENDED', 'SKIP_SONG', 'CONTINUE_TO_CLUE', 'START_TREASURE_HUNT'];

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
    expect(states).toEqual(CLASSIC_STATES.slice(1));
  });

  it('accepts each gesture event only in its own stage', () => {
    const owner: Record<string, ExperienceState> = {
      FIST_DETECTED: 'READY',
      OPEN_PALM: 'WAITING_FOR_OPEN_PALM',
      CLOCKWISE_ROTATION: 'WAITING_FOR_CLOCKWISE_ROTATION',
      SWIPE_UP: 'WAITING_FOR_UPWARD_SWIPE',
      OPEN_GIFT: 'WAITING_FOR_GIFT_OPEN',
    };
    for (const state of CLASSIC_STATES) {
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
    for (const s of CLASSIC_STATES.slice(CLASSIC_STATES.indexOf('READY'))) {
      const m = at(s);
      expect(m.dispatch('RESTART'), s).toBe(true);
      expect(m.state).toBe('READY');
    }
    expect(at('IDLE').dispatch('RESTART')).toBe(false);
    expect(at('CAMERA_INITIALIZING').dispatch('RESTART')).toBe(false);
  });

  it('exit works from every stage, including while the camera starts', () => {
    for (const s of CLASSIC_STATES.slice(1)) {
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
    expect(m.state).toBe('TREASURE_HUNT_READY');
  });
});

describe('Santa’s surprise (after the gift)', () => {
  it('starts only once the gift has opened', () => {
    expect(at('OPENING_GIFT').dispatch('GIFT_OPENED')).toBe(true);
    for (const s of CLASSIC_STATES.slice(0, CLASSIC_STATES.indexOf('SHOWING_FIRST_RIDDLE'))) {
      for (const e of SURPRISE_EVENTS) expect(at(s).can(e), `${e} in ${s}`).toBe(false);
    }
  });

  it('accepts each button only in its own stage (no skipping ahead)', () => {
    const owner: Record<string, ExperienceState[]> = {
      READ_RIDDLE: ['SHOWING_FIRST_RIDDLE', 'LISTENING_FIRST_ANSWER', 'SHOWING_FINAL_RIDDLE', 'LISTENING_FINAL_ANSWER'],
      NARRATION_DONE: ['READING_FIRST_RIDDLE', 'READING_FINAL_RIDDLE'],
      LISTEN: ['SHOWING_FIRST_RIDDLE', 'READING_FIRST_RIDDLE', 'SHOWING_FINAL_RIDDLE', 'READING_FINAL_RIDDLE'],
      LISTEN_END: ['LISTENING_FIRST_ANSWER', 'LISTENING_FINAL_ANSWER'],
      CONTINUE_RIDDLE: ['SHOWING_FIRST_RIDDLE', 'READING_FIRST_RIDDLE', 'LISTENING_FIRST_ANSWER'],
      WHEEL_CHARGE_START: ['WAITING_FOR_WHEEL_HAND'],
      WHEEL_CHARGE_CANCELLED: ['CHARGING_WHEEL'],
      WHEEL_CHARGED: ['CHARGING_WHEEL'],
      SPIN: ['WAITING_FOR_WHEEL_HAND', 'CHARGING_WHEEL', 'WAITING_FOR_SPIN_RELEASE'],
      SPIN_COMPLETE: ['SPINNING_WHEEL'],
      PLAY_SONG: ['SHOWING_SONG_PRIZE'],
      AUDIO_ENDED: ['PLAYING_TROLL_SONG'],
      SKIP_SONG: ['SHOWING_SONG_PRIZE', 'PLAYING_TROLL_SONG'],
      CONTINUE_TO_CLUE: ['REVEALING_TROLL'],
      START_TREASURE_HUNT: ['SHOWING_FINAL_RIDDLE', 'READING_FINAL_RIDDLE', 'LISTENING_FINAL_ANSWER'],
    };
    for (const state of CLASSIC_STATES) {
      for (const [ev, homes] of Object.entries(owner)) {
        expect(at(state).can(ev as ExperienceEvent), `${ev} in ${state}`).toBe(homes.includes(state));
      }
    }
  });

  it('spins once: a second SPIN (double click) is rejected and the prize comes once', () => {
    const m = at('WAITING_FOR_WHEEL_HAND');
    const seen: string[] = [];
    m.onTransition((to) => seen.push(to));
    expect(m.dispatch('SPIN')).toBe(true);
    expect(m.dispatch('SPIN')).toBe(false);
    expect(m.dispatch('SPIN_COMPLETE')).toBe(true);
    expect(m.dispatch('SPIN_COMPLETE')).toBe(false);
    expect(m.dispatch('SPIN')).toBe(false);
    expect(seen).toEqual(['SPINNING_WHEEL', 'SHOWING_SONG_PRIZE']);
  });

  it('the hand charges, may cancel back, and releases one spin; touch can spin at any wheel step', () => {
    const m = at('WAITING_FOR_WHEEL_HAND');
    expect(m.dispatch('WHEEL_CHARGED')).toBe(false); // must charge first
    expect(m.dispatch('WHEEL_CHARGE_START')).toBe(true);
    expect(m.dispatch('WHEEL_CHARGE_START')).toBe(false);
    expect(m.dispatch('WHEEL_CHARGE_CANCELLED')).toBe(true);
    expect(m.state).toBe('WAITING_FOR_WHEEL_HAND');
    m.dispatch('WHEEL_CHARGE_START');
    expect(m.dispatch('WHEEL_CHARGED')).toBe(true);
    expect(m.dispatch('WHEEL_CHARGE_CANCELLED')).toBe(false); // a full ring is kept
    expect(m.dispatch('SPIN')).toBe(true);
    expect(m.dispatch('SPIN')).toBe(false);
    for (const s of ['WAITING_FOR_WHEEL_HAND', 'CHARGING_WHEEL', 'WAITING_FOR_SPIN_RELEASE'] as const) {
      const t = at(s);
      expect(t.dispatch('SPIN'), s).toBe(true);
      expect(t.state).toBe('SPINNING_WHEEL');
    }
  });

  it('the song stage ends only on AUDIO_ENDED or a confirmed skip', () => {
    const m = at('PLAYING_TROLL_SONG');
    expect(m.dispatch('CONTINUE_TO_CLUE')).toBe(false);
    expect(m.dispatch('AUDIO_ENDED')).toBe(true);
    expect(m.state).toBe('REVEALING_TROLL');
    const k = at('PLAYING_TROLL_SONG');
    expect(k.dispatch('SKIP_SONG')).toBe(true);
    expect(k.state).toBe('REVEALING_TROLL');
    // the song could not even load: continue straight from the prize
    const f = at('SHOWING_SONG_PRIZE');
    expect(f.dispatch('SKIP_SONG')).toBe(true);
    expect(f.state).toBe('REVEALING_TROLL');
    expect(at('REVEALING_TROLL').dispatch('AUDIO_ENDED')).toBe(false);
  });

  it('replay and exit leave every surprise stage', () => {
    for (const s of CLASSIC_STATES.slice(CLASSIC_STATES.indexOf('SHOWING_FIRST_RIDDLE'))) {
      const r = at(s);
      expect(r.dispatch('RESTART'), s).toBe(true);
      expect(r.state).toBe('READY');
      const x = at(s);
      expect(x.dispatch('EXIT'), s).toBe(true);
      expect(x.state).toBe('IDLE');
    }
  });
});

describe('gestureToEvent (gesture routing)', () => {
  const G: GestureName[] = ['openPalm', 'clockwise', 'swipeUp', 'fist'];
  it('maps every gesture only in its own stage', () => {
    for (const s of CLASSIC_STATES) {
      for (const g of G) {
        const ev = gestureToEvent(s, g, 10_000, 'pointer');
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
  it('a tap opens the gift once it has settled; a hand opening alone does not', () => {
    expect(gestureToEvent('WAITING_FOR_GIFT_OPEN', 'openPalm', 5000, 'hand')).toBeNull();
    expect(gestureToEvent('WAITING_FOR_GIFT_OPEN', 'openPalm', 300, 'pointer')).toBeNull();
    expect(gestureToEvent('WAITING_FOR_GIFT_OPEN', 'openPalm', 5000, 'pointer')).toBe('OPEN_GIFT');
  });
});

describe('full story from real MediaPipe landmarks', () => {
  /**
   * Plays recorded camera sessions through recognizer -> routing -> state machine, with the
   * timed transitions (charge, explosion, formation, reveal) dispatched as the app does.
   * Every gesture is also played in the WRONG stage first, which must change nothing.
   */
  it('reaches the surprise, and wrong-stage gestures are ignored', () => {
    const m = new ExperienceStateManager();
    m.dispatch('START');
    m.dispatch('CAMERA_READY');
    const g = new GestureRecognizer();
    let fsmTime = 0;
    let lastState = m.state;
    const hold = new GiftOpenHold();
    g.on((e) => {
      const ev = gestureToEvent(m.state, e, fsmTime);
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
        // hold a still open palm -> unwrap (as Experience.tick does)
        const sn = g.snapshot;
        if (m.state === 'WAITING_FOR_GIFT_OPEN' && hold.update(33, fsmTime, sn.pose === 'open', t - sn.lastSeenAt < 180, sn.palm)) m.dispatch('OPEN_GIFT');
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
    play('fist_static'); // a fist does not unwrap
    play('swipe_up_exit'); // a fast-moving open hand does not
    play('open_static'); // a brief open palm (< hold time) does not
    expect(m.state).toBe('WAITING_FOR_GIFT_OPEN');
    play('circle_cw'); // an open palm held up for ~2 s (moving gently) does
    expect(m.state).toBe('OPENING_GIFT');
    m.dispatch('GIFT_OPENED');
    expect(m.state).toBe('SHOWING_FIRST_RIDDLE');
    // hand gestures mean nothing during the surprise
    lastState = m.state;
    fsmTime = 0;
    play('fist_then_open');
    play('circle_cw');
    play('swipe_up_exit');
    expect(m.state).toBe('SHOWING_FIRST_RIDDLE');

    // Santa's Magic Spin from the same real recordings: open palm, fist, open palm
    m.dispatch('CONTINUE_RIDDLE');
    const wheel = new WheelGesture();
    const events: string[] = [];
    const playWheel = (name: string) => {
      const { aspect, frames } = realFrames(name);
      const t0 = frames[0].t;
      for (const f of frames) {
        const t = clock + (f.t - t0);
        const sn = g.update(f.lm, t, aspect, f.score);
        const pose = sn.pose === 'open' ? 'open' : sn.pose === 'fist' ? 'fist' : 'other';
        const ev = wheel.update(33, { present: sn.handPresent && sn.tracking === 'tracking', pose });
        if (ev) events.push(ev);
        if (ev === 'chargeStart') m.dispatch('WHEEL_CHARGE_START');
        if (ev === 'chargeCancel') m.dispatch('WHEEL_CHARGE_CANCELLED');
        if (ev === 'charged') m.dispatch('WHEEL_CHARGED');
        if (ev === 'release') m.dispatch('SPIN');
      }
      clock += frames[frames.length - 1].t - t0 + 33;
    };
    playWheel('fist_static'); // a fist before showing the hand does nothing
    expect(m.state).toBe('WAITING_FOR_WHEEL_HAND');
    playWheel('open_static');
    expect(wheel.step).toBe('armed');
    playWheel('fist_static');
    expect(['CHARGING_WHEEL', 'WAITING_FOR_SPIN_RELEASE']).toContain(m.state);
    while (m.state === 'CHARGING_WHEEL') playWheel('fist_static');
    expect(m.state).toBe('WAITING_FOR_SPIN_RELEASE');
    playWheel('open_static');
    expect(m.state).toBe('SPINNING_WHEEL');
    playWheel('fist_then_open'); // nothing more once released
    expect(events.filter((e) => e === 'release')).toHaveLength(1);
    expect(m.state).toBe('SPINNING_WHEEL');
  });
});

describe('family edition', () => {
  const toCircle: ExperienceEvent[] = ['START', 'CAMERA_READY', 'FIST_DETECTED', 'CHARGE_COMPLETE', 'OPEN_PALM', 'EXPLOSION_COMPLETE', 'CLOCKWISE_ROTATION'];

  it('goes from the circle to the family photo, then ends on the greeting', () => {
    const fsm = new ExperienceStateManager('family');
    for (const e of toCircle) expect(fsm.dispatch(e)).toBe(true);
    expect(fsm.state).toBe('FORMING_FAMILY');
    fsm.dispatch('FAMILY_SHOWN');
    expect(fsm.state).toBe('FORMING_MESSAGE');
    fsm.dispatch('FORMATION_COMPLETE');
    expect(fsm.state).toBe('GREETING');
  });

  it('has no way to the gift or the surprise', () => {
    const fsm = new ExperienceStateManager('family');
    for (const e of [...toCircle, 'FAMILY_SHOWN', 'FORMATION_COMPLETE'] as ExperienceEvent[]) fsm.dispatch(e);
    for (const e of ['SWIPE_UP', 'GIFT_REVEALED', 'OPEN_GIFT', 'GIFT_OPENED', 'SPIN', 'PLAY_SONG', 'START_TREASURE_HUNT'] as ExperienceEvent[]) expect(fsm.dispatch(e)).toBe(false);
    expect(fsm.state).toBe('GREETING');
    expect(fsm.dispatch('RESTART')).toBe(true);
    expect(fsm.state).toBe('READY');
  });

  it('leaves the classic story unchanged', () => {
    const fsm = new ExperienceStateManager();
    for (const e of toCircle) fsm.dispatch(e);
    expect(fsm.state).toBe('FORMING_MESSAGE');
  });
});
