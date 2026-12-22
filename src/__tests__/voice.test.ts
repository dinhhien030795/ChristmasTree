import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExperienceStateManager, type ExperienceEvent } from '../core/ExperienceStateManager';
import { checkAnswer, normalizeAnswer } from '../surprise/answers';
import { Narrator, pickVoice } from '../surprise/Narrator';
import { SANTA_CLIPS } from '../surprise/santaClips';
import { FINAL_RIDDLE, FIRST_RIDDLE } from '../ui/Surprise';
import { ENTRANCE_MS, RiddleController, SUCCESS_HOLD_MS } from '../surprise/RiddleController';
import { LISTEN_LIMIT_MS, VoiceAnswer, type Recognition } from '../surprise/VoiceAnswer';
import type { AudioManager } from '../audio/AudioManager';

/* ------------------------------------------------------------------ fakes */

class FakeUtterance {
  voice: SpeechSynthesisVoice | null = null;
  lang = '';
  rate = 1;
  pitch = 1;
  volume = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  constructor(public text: string) {}
}

class FakeSynth {
  spoken: FakeUtterance[] = [];
  current: FakeUtterance | null = null;
  cancels = 0;
  voices: Partial<SpeechSynthesisVoice>[] = [{ name: 'Samantha', lang: 'en-US', localService: true }];
  getVoices() {
    return this.voices as SpeechSynthesisVoice[];
  }
  speak(u: FakeUtterance) {
    if (!u.text.trim()) return;
    expect(this.current, 'only one utterance at a time').toBeNull();
    this.spoken.push(u);
    this.current = u;
    u.onstart?.();
  }
  /** The engine finishes the current line. */
  finish() {
    const u = this.current;
    this.current = null;
    u?.onend?.();
  }
  cancel() {
    this.cancels++;
    const u = this.current;
    this.current = null;
    u?.onerror?.({ error: 'interrupted' });
  }
  pause() {}
  resume() {}
}

class FakeRecognition implements Recognition {
  static last: FakeRecognition | null = null;
  static count = 0;
  lang = '';
  interimResults = false;
  continuous = true;
  maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onresult: Recognition['onresult'] = null;
  onerror: Recognition['onerror'] = null;
  onend: (() => void) | null = null;
  started = false;
  aborted = false;
  stopped = false;
  constructor() {
    FakeRecognition.last = this;
    FakeRecognition.count++;
  }
  start() {
    this.started = true;
    this.onstart?.();
  }
  stop() {
    this.stopped = true;
    this.onend?.();
  }
  abort() {
    this.aborted = true;
  }
  /** Emits a result: alternatives of one result, final or interim. */
  say(alts: string[], final = true) {
    const r = Object.assign(
      alts.map((t) => ({ transcript: t })),
      { isFinal: final },
    );
    this.onresult?.({ resultIndex: 0, results: { length: 1, 0: r } as never });
  }
  fail(error: string) {
    this.onerror?.({ error });
    this.onend?.();
  }
}

const store = new Map<string, string>();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask'] });
  vi.stubGlobal('window', globalThis);
  store.clear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  FakeRecognition.last = null;
  FakeRecognition.count = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const LINES = ['Line one is here.', 'Line two.', 'Who am I?'];
const newNarrator = (synth = new FakeSynth()) => ({ synth, n: new Narrator(synth as unknown as SpeechSynthesis, FakeUtterance as never) });

/* ------------------------------------------------------------------ narration */

describe('Narrator (speech synthesis)', () => {
  it('reads line by line, highlighting each line in turn, then reports done once', () => {
    const { synth, n } = newNarrator();
    const done = vi.fn();
    const bell = vi.fn();
    n.onDone = done;
    n.onStart = bell;
    expect(n.speak(LINES)).toBe(true);
    expect(bell).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(500);
    const seen: number[] = [];
    for (let i = 0; i < LINES.length; i++) {
      expect(synth.current?.text).toBe(LINES[i]);
      seen.push(n.state.get().line);
      synth.finish();
      vi.advanceTimersByTime(300);
    }
    expect(seen).toEqual([0, 1, 2]);
    expect(done).not.toHaveBeenCalled(); // the short pause after the last line
    vi.advanceTimersByTime(700);
    expect(done).toHaveBeenCalledTimes(1);
    expect(n.state.get()).toMatchObject({ status: 'done', line: -1 });
  });

  it('uses a calm rate and pitch and an English voice', () => {
    const { synth, n } = newNarrator();
    n.speak(LINES);
    vi.advanceTimersByTime(500);
    const u = synth.current!;
    expect(u.rate).toBeGreaterThanOrEqual(0.88);
    expect(u.rate).toBeLessThanOrEqual(0.95);
    expect(u.pitch).toBeGreaterThanOrEqual(0.95);
    expect(u.pitch).toBeLessThanOrEqual(1.05);
    expect(u.voice?.name).toBe('Samantha');
    expect(u.lang).toBe('en-US');
  });

  it('picks the best available English voice and skips novelty voices', () => {
    const v = (name: string, lang: string, localService = true) => ({ name, lang, localService }) as SpeechSynthesisVoice;
    expect(pickVoice([v('Zarvox', 'en-US'), v('Thomas', 'fr-FR'), v('Karen', 'en-AU')])?.name).toBe('Karen');
    expect(pickVoice([v('Daniel', 'en-GB'), v('Microsoft Guy Online (Natural)', 'en-US', false)])?.name).toBe('Microsoft Guy Online (Natural)');
    expect(pickVoice([v('Google US English', 'en-US', false), v('Fred', 'en-US')])?.name).toBe('Google US English');
    expect(pickVoice([v('Thomas', 'fr-FR')])).toBeNull();
    expect(pickVoice([])).toBeNull();
  });

  it('pause stops the voice, resume re-reads the paused line, replay starts over', () => {
    const { synth, n } = newNarrator();
    n.speak(LINES);
    vi.advanceTimersByTime(500);
    synth.finish();
    vi.advanceTimersByTime(300);
    expect(n.state.get().line).toBe(1);
    n.pause();
    expect(synth.current).toBeNull();
    expect(n.state.get()).toMatchObject({ status: 'paused', line: 1 });
    vi.advanceTimersByTime(10_000); // nothing continues while paused
    expect(synth.spoken).toHaveLength(2);
    n.resume();
    vi.advanceTimersByTime(100);
    expect(synth.current?.text).toBe(LINES[1]);
    n.speak(LINES); // replay
    vi.advanceTimersByTime(500);
    expect(synth.current?.text).toBe(LINES[0]);
  });

  it('cancel and mute silence it; a muted narrator does not speak', () => {
    const { synth, n } = newNarrator();
    n.speak(LINES);
    vi.advanceTimersByTime(500);
    n.cancel();
    expect(synth.current).toBeNull();
    expect(n.state.get()).toMatchObject({ status: 'idle', line: -1 });
    vi.advanceTimersByTime(10_000);
    expect(synth.spoken).toHaveLength(1);
    n.setMuted(true);
    expect(n.speak(LINES)).toBe(false);
    expect(store.get('xmas.voiceMuted')).toBe('1');
    expect(newNarrator().n.state.get().muted).toBe(true); // remembered
  });

  it('moves on if the engine never reports the end of a line', () => {
    const { synth, n } = newNarrator();
    n.speak(LINES);
    vi.advanceTimersByTime(500);
    synth.current = null; // the engine went quiet without an 'end'
    vi.advanceTimersByTime(6000);
    expect(n.state.get().line).toBe(1);
  });

  it('without speech synthesis it reports unsupported and the text stays the fallback', () => {
    const n = new Narrator(null, null);
    expect(n.supported).toBe(false);
    expect(n.state.get().status).toBe('unsupported');
    expect(n.speak(LINES)).toBe(false);
  });
});

/* ------------------------------------------------------------------ recorded lines */

class FakeClips {
  playing: string | null = null;
  played: string[] = [];
  private end: ((ok: boolean) => void) | null = null;
  constructor(private missing: string[] = []) {}
  play = (text: string, onEnd: (ok: boolean) => void) => {
    if (this.missing.includes(text)) return null;
    expect(this.playing, 'only one clip at a time').toBeNull();
    this.playing = text;
    this.played.push(text);
    this.end = onEnd;
    return () => {
      this.playing = null;
      this.end = null;
    };
  };
  finish(ok = true) {
    this.playing = null;
    this.end?.(ok);
  }
}

describe('Narrator (Santa recordings)', () => {
  const setup = (missing: string[] = [], speech = true) => {
    const synth = new FakeSynth();
    const clips = new FakeClips(missing);
    const n = new Narrator(speech ? (synth as unknown as SpeechSynthesis) : null, speech ? (FakeUtterance as never) : null, clips);
    return { synth, clips, n };
  };

  it('has a recording for every riddle line on screen', () => {
    for (const l of [...FIRST_RIDDLE, ...FINAL_RIDDLE]) expect(SANTA_CLIPS[l], l).toBeTruthy();
    expect(Object.keys(SANTA_CLIPS)).toHaveLength(FIRST_RIDDLE.length + FINAL_RIDDLE.length);
  });

  it('plays the lines in order with highlighting, without the browser voice, even where speech is unsupported', () => {
    for (const speech of [true, false]) {
      const { synth, clips, n } = setup([], speech);
      const done = vi.fn();
      n.onDone = done;
      expect(n.speak(LINES)).toBe(true);
      vi.advanceTimersByTime(500);
      LINES.forEach((l, i) => {
        expect(clips.playing).toBe(l);
        expect(n.state.get().line).toBe(i);
        clips.finish();
        vi.advanceTimersByTime(300);
      });
      vi.advanceTimersByTime(700);
      expect(done).toHaveBeenCalledTimes(1);
      expect(synth.spoken).toHaveLength(0);
    }
  });

  it('falls back to the browser voice for a missing or broken clip only', () => {
    const { synth, clips, n } = setup([LINES[1]]);
    n.speak(LINES);
    vi.advanceTimersByTime(500);
    clips.finish(false); // could not load
    expect(synth.current?.text).toBe(LINES[0]);
    synth.finish();
    vi.advanceTimersByTime(300);
    expect(synth.current?.text).toBe(LINES[1]); // no recording
    synth.finish();
    vi.advanceTimersByTime(300);
    expect(clips.playing).toBe(LINES[2]);
  });

  it('pause, resume, replay, mute and cancel never leave a clip playing', () => {
    const { clips, n } = setup();
    n.speak(LINES);
    vi.advanceTimersByTime(500);
    n.pause();
    expect(clips.playing).toBeNull();
    n.resume();
    vi.advanceTimersByTime(500);
    expect(clips.playing).toBe(LINES[0]);
    n.speak(LINES); // replay while playing
    expect(clips.playing).toBeNull();
    vi.advanceTimersByTime(500);
    n.setMuted(true);
    expect(clips.playing).toBeNull();
    vi.advanceTimersByTime(10_000);
    expect(clips.played).toHaveLength(3);
  });
});

/* ------------------------------------------------------------------ answers */

describe('riddle answers', () => {
  it('accepts every way to say reindeer, however it is said or typed', () => {
    for (const a of ['Reindeer', 'a reindeer', 'reindeers', 'rain deer', 'raindeer', 'reign deer', 'REINDEER!', "it's a reindeer", "Santa's reindeer", 'I think it is a reindeer', 'um, deer', 'Rudolph', 'rudolf', 'the answer is Rudolph the red-nosed reindeer', 'tuần lộc', 'con tuần lộc']) {
      expect(checkAnswer('first', [a]), a).toBe(true);
    }
  });

  it('accepts the white box answers', () => {
    for (const a of ['white gift', 'A white present', 'white box', 'small white box', 'white square box', 'little white present', 'A small white square gift box', 'a white gift box', 'tiny white box', 'white cube']) {
      expect(checkAnswer('final', [a]), a).toBe(true);
    }
  });

  it('rejects unrelated or partial answers (no fuzzy matching)', () => {
    for (const a of ['Santa', 'santa claus', 'sleigh', 'elf', 'king', 'rain', 'dear me', 'a reindeer sweater', '', '   ']) expect(checkAnswer('first', [a]), a).toBe(false);
    for (const a of ['box', 'white', 'red box', 'big white box', 'a white house', 'santa', 'gold present']) expect(checkAnswer('final', [a]), a).toBe(false);
  });

  it('uses any of the recognizer alternatives', () => {
    expect(checkAnswer('first', ['rain here', 'range ear', 'rain dear'])).toBe(true);
    expect(checkAnswer('first', ['rain here', 'range ear'])).toBe(false);
  });

  it('normalises case, punctuation, spaces and filler words', () => {
    expect(normalizeAnswer('  Um...  It’s   a  Rain-Deer!! ')).toBe('reindeer');
    expect(normalizeAnswer('A little white present')).toBe('small white present');
  });
});

/* ------------------------------------------------------------------ speech recognition */

describe('VoiceAnswer (speech recognition)', () => {
  it('listens once, in US English, with interim results and three alternatives', () => {
    const v = new VoiceAnswer(FakeRecognition);
    const answers: string[][] = [];
    v.onAnswer = (a) => answers.push(a);
    expect(v.start()).toBe(true);
    const r = FakeRecognition.last!;
    expect([r.lang, r.interimResults, r.continuous, r.maxAlternatives]).toEqual(['en-US', true, false, 3]);
    expect(v.state.get().status).toBe('listening');
    expect(v.start()).toBe(false); // never two listens
    r.say(['santa'], false);
    expect(v.state.get().heard).toBe('santa');
    r.say(['santa claus', 'santa clause'], true);
    expect(answers).toEqual([['santa claus', 'santa clause']]);
    expect(r.stopped).toBe(true); // stops at the first final result
    expect(v.state.get().status).toBe('idle');
    expect(v.listening).toBe(false);
  });

  it('turns every failure into a friendly message, never silence', () => {
    for (const [code, re] of [
      ['not-allowed', /blocked/],
      ['audio-capture', /No microphone/],
      ['no-speech', /didn’t hear/],
      ['network', /internet/],
    ] as const) {
      const v = new VoiceAnswer(FakeRecognition);
      v.start();
      FakeRecognition.last!.fail(code);
      expect(v.state.get().status, code).toBe('error');
      expect(v.state.get().error, code).toMatch(re);
    }
    const v = new VoiceAnswer(FakeRecognition);
    v.start();
    FakeRecognition.last!.stop(); // ended without hearing anything
    expect(v.state.get().error).toMatch(/didn’t catch/);
  });

  it('a user cancel aborts quietly and ignores late results', () => {
    const v = new VoiceAnswer(FakeRecognition);
    const onAnswer = vi.fn();
    v.onAnswer = onAnswer;
    v.start();
    const r = FakeRecognition.last!;
    v.cancel();
    expect(r.aborted).toBe(true);
    r.say(['santa']);
    expect(onAnswer).not.toHaveBeenCalled();
    expect(v.state.get()).toMatchObject({ status: 'idle', error: null });
  });

  it('stops by itself after the time limit', () => {
    const v = new VoiceAnswer(FakeRecognition);
    v.start();
    vi.advanceTimersByTime(LISTEN_LIMIT_MS + 10);
    expect(FakeRecognition.last!.stopped).toBe(true);
  });

  it('reports unsupported browsers', () => {
    const v = new VoiceAnswer(null);
    expect(v.supported).toBe(false);
    expect(v.state.get().status).toBe('unsupported');
    expect(v.start()).toBe(false);
  });
});

/* ------------------------------------------------------------------ riddle flow */

function audioSpy() {
  const calls: string[] = [];
  const handler = { get: (_: unknown, k: string) => (...a: unknown[]) => calls.push(k === 'setDuck' ? `duck:${a[0]}` : k) };
  return { audio: new Proxy({}, handler) as unknown as AudioManager, calls };
}

const TO_RIDDLE: ExperienceEvent[] = ['START', 'CAMERA_READY', 'FIST_DETECTED', 'CHARGE_COMPLETE', 'OPEN_PALM', 'EXPLOSION_COMPLETE', 'CLOCKWISE_ROTATION', 'FORMATION_COMPLETE', 'SWIPE_UP', 'GIFT_REVEALED', 'OPEN_GIFT', 'GIFT_OPENED'];

function riddleSetup({ speech = true, recognition = true } = {}) {
  const fsm = new ExperienceStateManager();
  const { audio, calls } = audioSpy();
  const synth = new FakeSynth();
  const narrator = new Narrator(speech ? (synth as unknown as SpeechSynthesis) : null, speech ? (FakeUtterance as never) : null);
  const voice = new VoiceAnswer(recognition ? FakeRecognition : null);
  const r = new RiddleController(fsm, audio, narrator, voice);
  r.setLines('first', LINES);
  r.setLines('final', LINES);
  fsm.onTransition((to, from) => r.enter(to, from));
  for (const e of TO_RIDDLE) fsm.dispatch(e);
  return { fsm, r, synth, calls, narrator, voice };
}

/** Reads the whole riddle through the fake engine. */
function readAll(synth: FakeSynth) {
  vi.advanceTimersByTime(500);
  for (let i = 0; i < LINES.length; i++) {
    synth.finish();
    vi.advanceTimersByTime(300);
  }
  vi.advanceTimersByTime(700);
}

describe('RiddleController', () => {
  it('reads the riddle once after the card has entered, then offers the answer', () => {
    const { fsm, r, synth, calls } = riddleSetup();
    r.cardShown('first');
    r.cardShown('first'); // a re-render does not queue a second reading
    vi.advanceTimersByTime(ENTRANCE_MS - 100);
    expect(fsm.state).toBe('SHOWING_FIRST_RIDDLE');
    vi.advanceTimersByTime(200);
    expect(fsm.state).toBe('READING_FIRST_RIDDLE');
    expect(calls).toContain('riddleBell');
    expect(calls).toContain('duck:narration'); // the score steps back for Santa's voice
    readAll(synth);
    expect(fsm.state).toBe('SHOWING_FIRST_RIDDLE');
    expect(calls.at(-1)).toBe('duck:none'); // and comes back afterwards
    expect(synth.spoken.map((u) => u.text)).toEqual(LINES);
    // it never re-reads by itself
    r.cardShown('first');
    vi.advanceTimersByTime(5000);
    expect(fsm.state).toBe('SHOWING_FIRST_RIDDLE');
  });

  it('listens only when asked, accepts a correct answer and moves on', () => {
    const { fsm, r, calls } = riddleSetup();
    expect(FakeRecognition.count).toBe(0); // no microphone before the button
    expect(r.listen()).toBe(true);
    expect(fsm.state).toBe('LISTENING_FIRST_ANSWER');
    expect(calls).toContain('duck:listening');
    FakeRecognition.last!.say(['rain deer']);
    expect(r.ui.get().verdict).toBe('right');
    expect(calls).toContain('riddleRight');
    expect(fsm.state).toBe('SHOWING_FIRST_RIDDLE'); // the listen ended
    vi.advanceTimersByTime(SUCCESS_HOLD_MS + 10);
    expect(fsm.state).toBe('WAITING_FOR_WHEEL_HAND');
  });

  it('a wrong answer gives a hint and another try, without restarting anything', () => {
    const { fsm, r, calls } = riddleSetup();
    r.listen();
    FakeRecognition.last!.say(['santa claus']);
    expect(r.ui.get()).toMatchObject({ verdict: 'wrong', attempts: 1, lastAnswer: 'santa claus' });
    expect(r.ui.get().message).toMatch(/crown/);
    expect(calls).toContain('riddleWrong');
    vi.advanceTimersByTime(10_000);
    expect(fsm.state).toBe('SHOWING_FIRST_RIDDLE');
    r.submitTyped('an elf');
    expect(r.ui.get().attempts).toBe(2);
    r.submitTyped('Reindeer');
    expect(r.ui.get().verdict).toBe('right');
  });

  it('typing works without any speech support, and an empty answer only nudges', () => {
    const { fsm, r } = riddleSetup({ speech: false, recognition: false });
    r.cardShown('first');
    vi.advanceTimersByTime(ENTRANCE_MS + 100);
    expect(fsm.state).toBe('SHOWING_FIRST_RIDDLE'); // nothing to read with
    expect(r.listen()).toBe(false);
    r.submitTyped('   ');
    expect(r.ui.get()).toMatchObject({ verdict: 'none', attempts: 0 });
    expect(r.ui.get().message).toMatch(/Type your answer/);
    r.submitTyped('reindeer');
    vi.advanceTimersByTime(SUCCESS_HOLD_MS + 10);
    expect(fsm.state).toBe('WAITING_FOR_WHEEL_HAND');
  });

  it('a recognition error is shown and the riddle stays answerable', () => {
    const { fsm, r, voice } = riddleSetup();
    r.listen();
    FakeRecognition.last!.fail('not-allowed');
    expect(fsm.state).toBe('SHOWING_FIRST_RIDDLE');
    expect(voice.state.get().error).toMatch(/blocked/);
    r.submitTyped('reindeer');
    expect(r.ui.get().verdict).toBe('right');
  });

  it('answering while Santa reads stops the voice first (no overlap with the microphone)', () => {
    const { fsm, r, synth } = riddleSetup();
    r.read();
    vi.advanceTimersByTime(500);
    expect(synth.current).not.toBeNull();
    r.listen();
    expect(synth.current).toBeNull();
    expect(fsm.state).toBe('LISTENING_FIRST_ANSWER');
  });

  it('pause, resume and replay keep the riddle on the reading screen; mute goes to the answer', () => {
    const { fsm, r, synth, narrator } = riddleSetup();
    r.read();
    vi.advanceTimersByTime(500);
    r.pause();
    expect(narrator.state.get().status).toBe('paused');
    expect(fsm.state).toBe('READING_FIRST_RIDDLE');
    r.resume();
    vi.advanceTimersByTime(100);
    expect(narrator.state.get().status).toBe('speaking');
    r.read(); // replay
    vi.advanceTimersByTime(500);
    expect(synth.current?.text).toBe(LINES[0]);
    r.toggleMute();
    expect(synth.current).toBeNull();
    expect(fsm.state).toBe('SHOWING_FIRST_RIDDLE');
  });

  it('leaving the riddle (next stage, replay or exit) cancels speech, listening and timers', () => {
    for (const ev of ['RESTART', 'EXIT'] as const) {
      const { fsm, r, synth } = riddleSetup();
      r.read();
      vi.advanceTimersByTime(500);
      fsm.dispatch(ev);
      expect(synth.current, ev).toBeNull();
      vi.advanceTimersByTime(10_000);
      expect(synth.spoken, ev).toHaveLength(1);
    }
    const { fsm, r } = riddleSetup();
    r.listen();
    const rec = FakeRecognition.last!;
    fsm.dispatch('EXIT');
    expect(rec.aborted).toBe(true);
    // a correct answer's pending step does not fire after a replay
    const s = riddleSetup();
    s.r.submitTyped('reindeer');
    s.fsm.dispatch('RESTART');
    vi.advanceTimersByTime(SUCCESS_HOLD_MS + 10);
    expect(s.fsm.state).toBe('READY');
  });

  it('the final riddle works the same way and leads to the hunt', () => {
    const { fsm, r } = riddleSetup();
    for (const e of ['CONTINUE_RIDDLE', 'SPIN', 'SPIN_COMPLETE', 'SKIP_SONG', 'CONTINUE_TO_CLUE'] as const) fsm.dispatch(e);
    expect(fsm.state).toBe('SHOWING_FINAL_RIDDLE');
    expect(r.ui.get()).toMatchObject({ riddle: 'final', verdict: 'none', attempts: 0 });
    r.submitTyped('a red box');
    expect(r.ui.get().message).toMatch(/small, white and square/);
    r.submitTyped('little white present');
    vi.advanceTimersByTime(SUCCESS_HOLD_MS + 10);
    expect(fsm.state).toBe('TREASURE_HUNT_READY');
  });
});
