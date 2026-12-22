import { Store } from '../core/store';

/**
 * Santa's voice: reads a riddle aloud. Lines with a recording (see santaClips.ts) play that clip; any
 * other line, or a clip that cannot play, uses the browser's own speech synthesis.
 *
 * - Each line of the riddle is its own utterance, spoken in order, so the line being read can be
 *   highlighted exactly (boundary events are unreliable across browsers) and a pause can stop
 *   cleanly. PAUSE stops after cancelling the current line and RESUME restarts that line: native
 *   pause()/resume() is broken on several mobile browsers.
 * - Only one utterance exists at a time; every new start, cancel or mute bumps a generation so
 *   late callbacks from an old utterance are ignored.
 * - A watchdog moves on if a browser never reports the end of a line.
 * - Voices are chosen at speak time from what the device offers (they load asynchronously).
 */

export type NarrationStatus = 'unsupported' | 'idle' | 'speaking' | 'paused' | 'done';

export interface NarrationState {
  status: NarrationStatus;
  /** Index of the line being spoken (or paused on), -1 when none. */
  line: number;
  muted: boolean;
  voice: string | null;
}

export const RATE = 0.9;
export const PITCH = 0.98;
/** Short silence between lines, and after the last one before the answer controls appear. */
export const LINE_GAP_MS = 260;
export const END_PAUSE_MS = 650;
const MUTE_KEY = 'xmas.voiceMuted';

/** Novelty and effect voices that would turn Santa into a robot. */
const NOVELTY = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|deranged|hysterical|pipe organ|junior|grandma|grandpa|eddy|flo|reed|rocko|sandy|shelley|fred|ralph)\b/i;
/** Hints of a warm, mature or high-quality voice; the scores only order what the device has. */
const QUALITY = /natural|neural|premium|enhanced|online/i;
const MATURE = /\b(guy|davis|andrew|christopher|eric|roger|steffan|brian|aaron|arthur|daniel|tom|evan|nathan|male)\b/i;

/** Picks the best English voice available (en-US preferred); null when there is none. */
export function pickVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -Infinity;
  for (const v of voices) {
    const lang = (v.lang || '').toLowerCase().replace('_', '-');
    if (!lang.startsWith('en')) continue;
    if (NOVELTY.test(v.name)) continue;
    let score = 0;
    if (lang === 'en-us') score += 10;
    else if (lang === 'en-gb') score += 6;
    else score += 4;
    if (QUALITY.test(v.name)) score += 5;
    if (/google us english/i.test(v.name)) score += 3;
    if (MATURE.test(v.name)) score += 2;
    if (v.localService) score += 1; // works offline and starts faster
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return best;
}

/** Plays the recording of a line. Returns a stop function, or null when there is nothing to play. */
export interface ClipSource {
  play(text: string, onEnd: (ok: boolean) => void): (() => void) | null;
}

type UtteranceCtor = new (text: string) => SpeechSynthesisUtterance;

export class Narrator {
  readonly state: Store<NarrationState>;
  /** Called once when every line has been read (not on pause, cancel or mute). */
  onDone: (() => void) | null = null;
  /** Called just before the first line of a reading (for the notification bell). */
  onStart: (() => void) | null = null;

  private synth: SpeechSynthesis | null;
  private Utterance: UtteranceCtor | null;
  private lines: string[] = [];
  private generation = 0;
  private current: SpeechSynthesisUtterance | null = null; // kept alive (Chrome drops unreferenced ones)
  private timers: number[] = [];
  private unlocked = false;
  private stopClip: (() => void) | null = null;

  constructor(
    synth: SpeechSynthesis | null = typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null,
    Utterance: UtteranceCtor | null = typeof window !== 'undefined' && 'SpeechSynthesisUtterance' in window ? window.SpeechSynthesisUtterance : null,
    private clips: ClipSource | null = null,
  ) {
    this.synth = synth && Utterance ? synth : null;
    this.Utterance = this.synth ? Utterance : null;
    let muted = false;
    try {
      muted = localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      /* private mode */
    }
    this.state = new Store<NarrationState>({ status: this.supported ? 'idle' : 'unsupported', line: -1, muted, voice: null });
  }

  get supported() {
    return !!this.synth || !!this.clips;
  }

  /**
   * iOS only speaks after a first utterance made inside a user gesture: call from a tap (the
   * experience's Start button). Silent and harmless elsewhere.
   */
  unlock() {
    if (!this.synth || !this.Utterance || this.unlocked) return;
    this.unlocked = true;
    try {
      const u = new this.Utterance(' ');
      u.volume = 0;
      this.synth.speak(u);
    } catch {
      /* ignore */
    }
  }

  /** Reads `lines` from `from` (0 = from the top). Cancels anything already being read. */
  speak(lines: readonly string[], from = 0) {
    if (!this.supported || this.state.get().muted) return false;
    this.stopSpeech();
    this.lines = [...lines];
    const gen = ++this.generation;
    if (from === 0) this.onStart?.();
    this.state.set({ status: 'speaking', line: from });
    // a short beat after the bell before the voice comes in
    this.later(gen, () => this.sayLine(gen, from), from === 0 ? 450 : 80);
    return true;
  }

  private sayLine(gen: number, i: number) {
    if (gen !== this.generation) return;
    if (i >= this.lines.length) {
      this.later(gen, () => {
        this.state.set({ status: 'done', line: -1 });
        this.onDone?.();
      }, END_PAUSE_MS);
      return;
    }
    const stop = this.clips?.play(this.lines[i], (ok) => {
      if (gen !== this.generation || !this.stopClip) return;
      this.stopClip = null;
      if (ok) this.later(gen, () => this.sayLine(gen, i + 1), LINE_GAP_MS);
      else this.synthLine(gen, i);
    });
    if (stop) {
      this.stopClip = stop;
      this.state.set({ line: i, voice: 'Santa' });
    } else this.synthLine(gen, i);
  }

  private synthLine(gen: number, i: number) {
    if (!this.synth || !this.Utterance) {
      this.state.set({ line: i });
      this.later(gen, () => this.sayLine(gen, i + 1), 2500); // no voice at all: leave time to read the line
      return;
    }
    const u = new this.Utterance(this.lines[i]);
    const voice = pickVoice(this.synth.getVoices());
    if (voice) u.voice = voice;
    u.lang = voice?.lang || 'en-US';
    u.rate = RATE;
    u.pitch = PITCH;
    let finished = false;
    const next = () => {
      if (finished || gen !== this.generation) return;
      finished = true;
      this.later(gen, () => this.sayLine(gen, i + 1), LINE_GAP_MS);
    };
    u.onstart = () => {
      if (gen === this.generation) this.state.set({ line: i });
    };
    u.onend = next;
    u.onerror = (e) => {
      // 'interrupted' / 'canceled' come from our own cancel(): nothing to do
      const err = (e as SpeechSynthesisErrorEvent).error;
      if (err === 'interrupted' || err === 'canceled') return;
      next(); // skip a line the engine could not say rather than stalling the riddle
    };
    this.current = u;
    this.state.set({ line: i, voice: voice?.name ?? null });
    this.synth.speak(u);
    // watchdog: some engines never fire 'end' (or never start without a voice list)
    const words = this.lines[i].split(/\s+/).length;
    this.later(gen, next, (words * 430) / RATE + 2500);
  }

  /** Stops after the current line is cut; resume() reads that line again. */
  pause() {
    const s = this.state.get();
    if (s.status !== 'speaking') return;
    this.stopSpeech();
    this.generation++;
    this.state.set({ status: 'paused' });
  }

  resume() {
    const s = this.state.get();
    if (s.status !== 'paused') return;
    this.speak(this.lines, Math.max(0, s.line));
  }

  /** Stops reading and forgets the position. */
  cancel() {
    this.generation++;
    this.stopSpeech();
    const st = this.state.get().status;
    this.state.set({ status: st === 'unsupported' ? st : 'idle', line: -1 });
  }

  setMuted(m: boolean) {
    try {
      localStorage.setItem(MUTE_KEY, m ? '1' : '0');
    } catch {
      /* private mode */
    }
    if (m) this.cancel();
    this.state.set({ muted: m });
  }

  private stopSpeech() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    this.stopClip?.();
    this.stopClip = null;
    if (this.current) {
      this.current.onend = this.current.onerror = this.current.onstart = null;
      this.current = null;
    }
    try {
      this.synth?.cancel();
    } catch {
      /* ignore */
    }
  }

  private later(gen: number, fn: () => void, ms: number) {
    const id = window.setTimeout(() => {
      this.timers = this.timers.filter((t) => t !== id);
      if (gen === this.generation) fn();
    }, ms);
    this.timers.push(id);
  }

  dispose() {
    this.cancel();
    this.onDone = this.onStart = null;
  }
}
