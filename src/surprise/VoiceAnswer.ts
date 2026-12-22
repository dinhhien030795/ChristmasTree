import { Store } from '../core/store';

/**
 * Answer a riddle out loud, through the browser's SpeechRecognition (webkitSpeechRecognition on
 * Safari). Only ever started by the ANSWER BY VOICE button: one short, non-continuous listen that
 * stops at the first final result, after a time limit, or when the screen changes. Nothing is
 * recorded or stored here; the browser decides where recognition runs (several send the audio
 * to their own online service), which the UI says plainly.
 */

export type ListenStatus = 'unsupported' | 'idle' | 'listening' | 'error';

export interface ListenState {
  status: ListenStatus;
  /** Words heard so far (interim results), for live feedback. */
  heard: string;
  error: string | null;
}

// minimal typings for the parts of the Web Speech API we use
interface RecognitionAlternative {
  transcript: string;
}
interface RecognitionResult {
  isFinal: boolean;
  length: number;
  [i: number]: RecognitionAlternative;
}
interface RecognitionEvent {
  resultIndex: number;
  results: { length: number; [i: number]: RecognitionResult };
}
export interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
export type RecognitionCtor = new () => Recognition;

/** Longest single listen; recognition normally ends by itself on silence well before this. */
export const LISTEN_LIMIT_MS = 9000;

const MESSAGES: Record<string, string> = {
  'not-allowed': 'Microphone access is blocked. You can allow it in the browser settings, or type your answer below.',
  'service-not-allowed': 'Voice answers are turned off in this browser. Please type your answer below.',
  'audio-capture': 'No microphone was found. Please type your answer below.',
  'no-speech': 'I didn’t hear anything. Try again a little closer to the microphone, or type your answer.',
  network: 'Voice answers need an internet connection in this browser. Please type your answer below.',
  'language-not-supported': 'This browser can’t listen in English. Please type your answer below.',
  nothing: 'I didn’t catch that. Try again, or type your answer.',
};

export function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export class VoiceAnswer {
  readonly state: Store<ListenState>;
  /** Called with up to three alternatives for the final result. */
  onAnswer: ((alternatives: string[]) => void) | null = null;
  /** Called once each listen ends, whatever the outcome. */
  onEnd: (() => void) | null = null;

  private rec: Recognition | null = null;
  private timer = 0;
  private generation = 0;

  constructor(private Ctor: RecognitionCtor | null = recognitionCtor()) {
    this.state = new Store<ListenState>({ status: Ctor ? 'idle' : 'unsupported', heard: '', error: null });
  }

  get supported() {
    return !!this.Ctor;
  }

  /** Starts one listen (asks for the microphone the first time). Returns false if it can't. */
  start(): boolean {
    if (!this.Ctor || this.rec) return false;
    const gen = ++this.generation;
    let rec: Recognition;
    try {
      rec = new this.Ctor();
    } catch {
      this.fail(gen, 'service-not-allowed');
      return false;
    }
    rec.lang = 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 3;
    let answered = false;
    let errored = false;
    rec.onstart = () => {
      if (gen === this.generation) this.state.set({ status: 'listening' });
    };
    rec.onresult = (e) => {
      if (gen !== this.generation) return;
      let heard = '';
      for (let i = 0; i < e.results.length; i++) heard += e.results[i][0]?.transcript ?? '';
      this.state.set({ heard: heard.trim() });
      const last = e.results[e.results.length - 1];
      if (last?.isFinal && !answered) {
        answered = true;
        const alts: string[] = [];
        for (let i = 0; i < last.length; i++) if (last[i]?.transcript) alts.push(last[i].transcript);
        try {
          rec.stop();
        } catch {
          /* already stopping */
        }
        this.onAnswer?.(alts);
      }
    };
    rec.onerror = (e) => {
      if (gen !== this.generation) return;
      errored = true;
      if (e.error !== 'aborted') this.fail(gen, e.error);
    };
    rec.onend = () => {
      if (gen !== this.generation) return;
      clearTimeout(this.timer);
      this.rec = null;
      if (!answered && !errored) this.fail(gen, 'nothing');
      else if (!errored) this.state.set({ status: 'idle' });
      this.onEnd?.();
    };
    this.rec = rec;
    this.state.set({ status: 'listening', heard: '', error: null });
    try {
      rec.start();
    } catch {
      this.rec = null;
      this.fail(gen, 'service-not-allowed');
      this.onEnd?.();
      return false;
    }
    this.timer = window.setTimeout(() => {
      if (gen === this.generation) {
        try {
          rec.stop();
        } catch {
          /* ignore */
        }
      }
    }, LISTEN_LIMIT_MS);
    return true;
  }

  private fail(gen: number, code: string) {
    if (gen !== this.generation) return;
    this.state.set({ status: 'error', error: MESSAGES[code] ?? 'Voice answers didn’t work this time. Please type your answer below.' });
  }

  /** Stops listening immediately (screen change, cancel, exit). No result is reported. */
  cancel() {
    this.generation++;
    clearTimeout(this.timer);
    const rec = this.rec;
    this.rec = null;
    if (rec) {
      rec.onstart = rec.onresult = rec.onerror = rec.onend = null;
      try {
        rec.abort();
      } catch {
        /* ignore */
      }
    }
    const st = this.state.get().status;
    this.state.set({ status: st === 'unsupported' ? st : 'idle', heard: '', error: null });
  }

  get listening() {
    return !!this.rec;
  }

  dispose() {
    this.cancel();
    this.onAnswer = this.onEnd = null;
  }
}
