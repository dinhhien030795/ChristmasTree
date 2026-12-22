import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExperienceStateManager, type ExperienceEvent, type ExperienceState } from '../core/ExperienceStateManager';
import { SongPlayer, type SongSource } from '../surprise/SongPlayer';
import { SurpriseController } from '../surprise/SurpriseController';
import { YouTubeSongPlayer } from '../surprise/YouTubeSongPlayer';
import type { AudioManager } from '../audio/AudioManager';

/* ------------------------------------------------------------------ minimal browser fakes */

/** EventTarget that counts its listeners, so the tests can check nothing is left behind. */
class Target {
  listeners = new Map<string, Set<(e?: unknown) => void>>();
  addEventListener(t: string, f: (e?: unknown) => void) {
    if (!this.listeners.has(t)) this.listeners.set(t, new Set());
    this.listeners.get(t)!.add(f);
  }
  removeEventListener(t: string, f: (e?: unknown) => void) {
    this.listeners.get(t)?.delete(f);
  }
  emit(t: string) {
    for (const f of [...(this.listeners.get(t) ?? [])]) f({ type: t });
  }
  get count() {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }
}

class FakeAudio extends Target {
  static all: FakeAudio[] = [];
  static playResult: () => Promise<void> = () => Promise.resolve();
  preload = '';
  volume = 1;
  muted = false;
  duration = NaN;
  currentTime = 0;
  error: { code: number } | null = null;
  src = '';
  paused = true;
  constructor() {
    super();
    FakeAudio.all.push(this);
  }
  play() {
    const r = FakeAudio.playResult();
    return r.then(() => {
      this.paused = false;
      this.emit('playing');
    });
  }
  pause() {
    if (!this.paused) {
      this.paused = true;
      this.emit('pause');
    }
  }
  removeAttribute(a: string) {
    if (a === 'src') this.src = '';
  }
  load() {}
}

class FakeEl {
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  src = '';
  async = false;
  onerror: (() => void) | null = null;
  constructor(public tag: string) {}
  appendChild(c: FakeEl) {
    c.parent = this;
    this.children.push(c);
    return c;
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
}

let doc: Target & { hidden: boolean; head: FakeEl; createElement: (t: string) => FakeEl };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  FakeAudio.all = [];
  FakeAudio.playResult = () => Promise.resolve();
  doc = Object.assign(new Target(), {
    hidden: false,
    head: new FakeEl('head'),
    createElement: (t: string) => new FakeEl(t),
  });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('location', { origin: 'https://example.test', search: '' });
  vi.stubGlobal('window', globalThis);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (globalThis as { YT?: unknown }).YT;
});

/* ------------------------------------------------------------------ fake YouTube IFrame API */

interface FakePlayer {
  events: Record<string, (e: { data: number; target: FakePlayer }) => void>;
  videoId: string;
  state: number;
  t: number;
  destroyed: boolean;
  playVideo(): void;
  pauseVideo(): void;
  mute(): void;
  unMute(): void;
  setVolume(): void;
  getDuration(): number;
  getCurrentTime(): number;
  getPlayerState(): number;
  destroy(): void;
  fire(name: string, data: number): void;
}

function installFakeYT() {
  const players: FakePlayer[] = [];
  (globalThis as unknown as { YT: unknown }).YT = {
    Player: function (_el: unknown, o: { videoId: string; events: FakePlayer['events'] }) {
      const p: FakePlayer = {
        events: o.events,
        videoId: o.videoId,
        state: -1,
        t: 0,
        destroyed: false,
        playVideo() {
          p.state = 1;
          p.fire('onStateChange', 1);
        },
        pauseVideo() {
          p.state = 2;
          p.fire('onStateChange', 2);
        },
        mute() {},
        unMute() {},
        setVolume() {},
        getDuration: () => 182,
        getCurrentTime: () => p.t,
        getPlayerState: () => p.state,
        destroy() {
          p.destroyed = true;
        },
        fire(name, data) {
          p.events[name]?.({ data, target: p });
        },
      };
      players.push(p);
      return p;
    },
  };
  return players;
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/* ------------------------------------------------------------------ HTMLAudioElement player */

describe('SongPlayer (local file)', () => {
  it('creates no audio element until it is prepared, and only one after that', () => {
    const s = new SongPlayer('/song.mp3');
    expect(FakeAudio.all).toHaveLength(0);
    s.prepare();
    s.prepare();
    expect(FakeAudio.all).toHaveLength(1);
    expect(FakeAudio.all[0].preload).toBe('metadata');
    expect(s.state.get().status).toBe('loading');
  });

  it('reports ended exactly when the media fires ended', async () => {
    const s = new SongPlayer('/song.mp3');
    const ended = vi.fn();
    s.onEnded = ended;
    await s.play();
    expect(s.state.get().status).toBe('playing');
    vi.advanceTimersByTime(10 * 60 * 1000); // no timer ends the song
    expect(ended).not.toHaveBeenCalled();
    FakeAudio.all[0].emit('ended');
    expect(ended).toHaveBeenCalledTimes(1);
    expect(s.state.get().status).toBe('ended');
  });

  it('turns an autoplay refusal into "blocked", never a silent success', async () => {
    FakeAudio.playResult = () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    const s = new SongPlayer('/song.mp3');
    expect(await s.play()).toBe('blocked');
  });

  it('turns a missing file into an error with a message', () => {
    const s = new SongPlayer('/missing.mp3');
    s.prepare();
    FakeAudio.all[0].error = { code: 4 };
    FakeAudio.all[0].emit('error');
    expect(s.state.get()).toMatchObject({ status: 'error', error: 'The song file is not available.' });
  });

  it('pauses when the page is hidden', async () => {
    const s = new SongPlayer('/song.mp3');
    await s.play();
    doc.hidden = true;
    doc.emit('visibilitychange');
    expect(s.state.get().status).toBe('paused');
  });

  it('dispose releases the element and every listener', async () => {
    const s = new SongPlayer('/song.mp3');
    await s.play();
    const el = FakeAudio.all[0];
    expect(el.count).toBeGreaterThan(0);
    expect(doc.count).toBe(1);
    s.dispose();
    expect(el.count).toBe(0);
    expect(doc.count).toBe(0);
    expect(el.src).toBe('');
    expect(s.state.get().status).toBe('idle');
  });
});

/* ------------------------------------------------------------------ YouTube player */

describe('YouTubeSongPlayer', () => {
  it('contacts YouTube only when play is pressed', () => {
    const s = new YouTubeSongPlayer();
    s.prepare();
    expect(s.state.get().status).toBe('ready');
    expect(doc.head.children).toHaveLength(0);
  });

  it('creates one player in the visible host, and ends only on ENDED', async () => {
    const players = installFakeYT();
    const s = new YouTubeSongPlayer('abc');
    const ended = vi.fn();
    s.onEnded = ended;
    const host = new FakeEl('div') as unknown as HTMLElement;
    s.attach(host);
    await s.play();
    await s.play(); // a second press does not create a second player
    expect(players).toHaveLength(1);
    expect(players[0].videoId).toBe('abc');
    players[0].fire('onReady', 0);
    expect(s.state.get()).toMatchObject({ status: 'playing', duration: 182 });
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(ended).not.toHaveBeenCalled();
    players[0].fire('onStateChange', 0);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(s.state.get().status).toBe('ended');
  });

  it('waits for the host before creating the player', async () => {
    const players = installFakeYT();
    const s = new YouTubeSongPlayer();
    const p = s.play();
    await flush();
    expect(players).toHaveLength(0);
    s.attach(new FakeEl('div') as unknown as HTMLElement);
    await p;
    expect(players).toHaveLength(1);
  });

  it('shows an error when YouTube cannot be reached, and when the video may not be embedded', async () => {
    const s = new YouTubeSongPlayer();
    s.attach(new FakeEl('div') as unknown as HTMLElement);
    const p = s.play();
    const script = doc.head.children[0];
    expect(script.src).toBe('https://www.youtube.com/iframe_api');
    script.onerror!();
    expect(await p).toBe('error');
    expect(s.state.get().error).toMatch(/could not be reached/);

    const players = installFakeYT();
    const t = new YouTubeSongPlayer();
    t.attach(new FakeEl('div') as unknown as HTMLElement);
    await t.play();
    players[0].fire('onError', 150);
    expect(t.state.get()).toMatchObject({ status: 'error' });
    expect(t.state.get().error).toMatch(/does not allow/);
  });

  it('times out instead of waiting forever for the API', async () => {
    const s = new YouTubeSongPlayer();
    s.attach(new FakeEl('div') as unknown as HTMLElement);
    const p = s.play();
    vi.advanceTimersByTime(12000);
    expect(await p).toBe('error');
  });

  it('asks for a tap on the video when the start is refused', async () => {
    const players = installFakeYT();
    const s = new YouTubeSongPlayer();
    s.attach(new FakeEl('div') as unknown as HTMLElement);
    await s.play();
    players[0].playVideo = () => {}; // browser refuses to start with sound
    players[0].fire('onReady', 0);
    vi.advanceTimersByTime(3500);
    expect(s.state.get().status).toBe('blocked');
  });

  it('dispose destroys the player and ignores its late events', async () => {
    const players = installFakeYT();
    const s = new YouTubeSongPlayer();
    const ended = vi.fn();
    s.onEnded = ended;
    s.attach(new FakeEl('div') as unknown as HTMLElement);
    await s.play();
    players[0].fire('onReady', 0);
    expect(doc.count).toBe(1); // visibility listener while playing
    s.dispose();
    expect(players[0].destroyed).toBe(true);
    expect(doc.count).toBe(0);
    players[0].fire('onStateChange', 0);
    expect(ended).not.toHaveBeenCalled();
    expect(s.state.get().status).toBe('idle');
  });
});

/* ------------------------------------------------------------------ controller + state machine */

class FakeSong implements SongSource {
  readonly kind = 'file' as const;
  readonly link = null;
  readonly state = new SongPlayer('/x').state;
  onEnded: (() => void) | null = null;
  calls: string[] = [];
  prepare() {
    this.calls.push('prepare');
  }
  async play() {
    this.calls.push('play');
    return 'playing' as const;
  }
  pause() {
    this.calls.push('pause');
  }
  setMuted() {}
  setGlobal() {}
  attach() {}
  dispose() {
    this.calls.push('dispose');
  }
}

function audioSpy() {
  const calls: string[] = [];
  const handler = { get: (_: unknown, k: string) => (...a: unknown[]) => calls.push(k + (k === 'wheelSpin' ? `:${a[0]}` : '')) };
  return { audio: new Proxy({}, handler) as unknown as AudioManager, calls };
}

const TO_GIFT: ExperienceEvent[] = ['START', 'CAMERA_READY', 'FIST_DETECTED', 'CHARGE_COMPLETE', 'OPEN_PALM', 'EXPLOSION_COMPLETE', 'CLOCKWISE_ROTATION', 'FORMATION_COMPLETE', 'SWIPE_UP', 'GIFT_REVEALED', 'OPEN_GIFT'];

function setup() {
  const fsm = new ExperienceStateManager();
  const { audio, calls } = audioSpy();
  const song = new FakeSong();
  const c = new SurpriseController(fsm, audio, () => false, song);
  const states: ExperienceState[] = [];
  fsm.onTransition((to, from) => {
    states.push(to);
    c.enter(to, from);
  });
  for (const e of TO_GIFT) fsm.dispatch(e);
  return { fsm, c, song, calls, states };
}

describe('SurpriseController', () => {
  it('runs gift → riddle → wheel → song → troll → clue → hunt', () => {
    const { fsm, c, song } = setup();
    expect(c.continueRiddle()).toBe(false); // gift not open yet
    fsm.dispatch('GIFT_OPENED');
    expect(fsm.state).toBe('SHOWING_FIRST_RIDDLE');
    expect(c.continueRiddle()).toBe(true);
    expect(c.spin()).toBe(true);
    expect(fsm.state).toBe('SPINNING_WHEEL');
    const { plan, startedAt } = c.wheel.get();
    expect(plan!.winner).toBe('song');
    c.tick(startedAt + plan!.durationMs - 10);
    expect(fsm.state).toBe('SPINNING_WHEEL'); // still turning
    c.tick(startedAt + plan!.durationMs + 200);
    expect(fsm.state).toBe('SHOWING_SONG_PRIZE');
    expect(song.calls).toEqual(['prepare']); // nothing plays before the visitor asks
    expect(c.playSong()).toBe(true);
    expect(song.calls).toEqual(['prepare', 'play']);
    song.onEnded!();
    expect(fsm.state).toBe('REVEALING_TROLL');
    expect(song.calls).toContain('dispose');
    expect(c.continueToClue()).toBe(true);
    expect(c.startHunt()).toBe(true);
    expect(fsm.state).toBe('TREASURE_HUNT_READY');
  });

  it('spins once per round and gives one reward', () => {
    const { fsm, c, calls } = setup();
    fsm.dispatch('GIFT_OPENED');
    c.continueRiddle();
    expect(c.spin()).toBe(true);
    expect(c.spin()).toBe(false);
    expect(c.spin()).toBe(false);
    expect(calls.filter((k) => k.startsWith('wheelSpin'))).toHaveLength(1);
    const { plan, startedAt } = c.wheel.get();
    c.tick(startedAt + plan!.durationMs + 200);
    c.tick(startedAt + plan!.durationMs + 400);
    expect(calls.filter((k) => k === 'wheelWin')).toHaveLength(1);
  });

  it('skip and the failure path both continue to the reveal; a late ended is ignored', () => {
    const { fsm, c, song, states } = setup();
    fsm.dispatch('GIFT_OPENED');
    c.continueRiddle();
    c.spin();
    const { plan, startedAt } = c.wheel.get();
    c.tick(startedAt + plan!.durationMs + 200);
    c.playSong();
    expect(c.skipSong()).toBe(true);
    expect(fsm.state).toBe('REVEALING_TROLL');
    const n = states.length;
    song.onEnded!(); // the song ending afterwards changes nothing
    expect(states.length).toBe(n);
    expect(fsm.state).toBe('REVEALING_TROLL');
  });

  it('a song that never ends never moves the story on by itself', () => {
    const { fsm, c } = setup();
    fsm.dispatch('GIFT_OPENED');
    c.continueRiddle();
    c.spin();
    const { plan, startedAt } = c.wheel.get();
    c.tick(startedAt + plan!.durationMs + 200);
    c.playSong();
    for (let t = 0; t < 600; t++) c.tick(startedAt + plan!.durationMs + t * 1000);
    expect(fsm.state).toBe('PLAYING_TROLL_SONG');
  });

  it('replay and exit from the song stage release the song and the wheel', () => {
    for (const ev of ['RESTART', 'EXIT'] as const) {
      const { fsm, c, song } = setup();
      fsm.dispatch('GIFT_OPENED');
      c.continueRiddle();
      c.spin();
      const { plan, startedAt } = c.wheel.get();
      c.tick(startedAt + plan!.durationMs + 200);
      c.playSong();
      expect(fsm.dispatch(ev)).toBe(true);
      expect(fsm.state).toBe(ev === 'RESTART' ? 'READY' : 'IDLE');
      expect(song.calls.at(-1)).toBe('dispose');
      expect(c.wheel.get()).toEqual({ plan: null, startedAt: 0 });
      song.onEnded!(); // stale end from the old round
      expect(fsm.state).toBe(ev === 'RESTART' ? 'READY' : 'IDLE');
    }
  });

  it('the hand spins the wheel only in the wheel stages, exactly once', () => {
    const { fsm, c, calls } = setup();
    const hand = (pose: 'open' | 'fist', ms: number) => {
      for (let t = 0; t < ms; t += 33) c.tick(performance.now(), 33, { present: true, pose });
    };
    fsm.dispatch('GIFT_OPENED');
    hand('open', 800);
    hand('fist', 2000);
    expect(fsm.state).toBe('SHOWING_FIRST_RIDDLE'); // ignored outside the wheel
    expect(c.gesture.step).toBe('show');
    c.continueRiddle();
    hand('open', 600);
    expect(c.wheelHand.get().step).toBe('armed');
    hand('fist', 300);
    expect(fsm.state).toBe('CHARGING_WHEEL');
    hand('fist', 1500);
    expect(fsm.state).toBe('WAITING_FOR_SPIN_RELEASE');
    hand('open', 500);
    expect(fsm.state).toBe('SPINNING_WHEEL');
    hand('fist', 2000);
    hand('open', 2000);
    expect(calls.filter((k) => k.startsWith('wheelSpin'))).toHaveLength(1);
    expect(calls.filter((k) => k === 'wheelRelease')).toHaveLength(1);
    expect(c.wheel.get().plan!.winner).toBe('song');
  });

  it('an early release cancels the charge with a friendly note; touch still spins', () => {
    const { fsm, c } = setup();
    fsm.dispatch('GIFT_OPENED');
    c.continueRiddle();
    const hand = (pose: 'open' | 'fist', ms: number) => {
      for (let t = 0; t < ms; t += 33) c.tick(performance.now(), 33, { present: true, pose });
    };
    hand('open', 600);
    hand('fist', 700);
    hand('open', 1200);
    expect(fsm.state).toBe('WAITING_FOR_WHEEL_HAND');
    expect(c.wheelHand.get().note).toMatch(/until the ring is full/);
    hand('fist', 900); // charging again, then the visitor taps instead
    expect(fsm.state).toBe('CHARGING_WHEEL');
    expect(c.spin()).toBe(true);
    expect(fsm.state).toBe('SPINNING_WHEEL');
    expect(c.spin()).toBe(false);
  });

  it('replay resets the wheel gesture and its guide', () => {
    const { fsm, c } = setup();
    fsm.dispatch('GIFT_OPENED');
    c.continueRiddle();
    for (let t = 0; t < 900; t += 33) c.tick(performance.now(), 33, { present: true, pose: 'open' });
    expect(c.gesture.step).toBe('armed');
    fsm.dispatch('RESTART');
    expect(c.gesture.step).toBe('show');
    expect(c.wheelHand.get()).toEqual({ step: 'show', present: false, note: null });
  });

  it('pressing play again inside the song stage resumes instead of re-dispatching', () => {
    const { fsm, c, song, states } = setup();
    fsm.dispatch('GIFT_OPENED');
    c.continueRiddle();
    c.spin();
    const { plan, startedAt } = c.wheel.get();
    c.tick(startedAt + plan!.durationMs + 200);
    c.playSong();
    const n = states.length;
    c.playSong();
    expect(states.length).toBe(n);
    expect(song.calls.filter((k) => k === 'play')).toHaveLength(2);
  });
});
