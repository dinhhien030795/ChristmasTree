import type { AudioManager } from '../audio/AudioManager';
import type { ExperienceEvent, ExperienceState, ExperienceStateManager, RiddleId } from '../core/ExperienceStateManager';
import { riddleOf } from '../core/ExperienceStateManager';
import { Store } from '../core/store';
import { checkAnswer, HINTS } from './answers';
import { Narrator } from './Narrator';
import { santaClips } from './santaClips';
import { VoiceAnswer } from './VoiceAnswer';

/** Wait for the card's entrance animation before Santa starts reading. */
export const ENTRANCE_MS = 1500;
/** "THAT'S RIGHT!" stays this long before the story moves on. */
export const SUCCESS_HOLD_MS = 1900;

export type Verdict = 'none' | 'wrong' | 'right';

export interface RiddleUI {
  riddle: RiddleId | null;
  verdict: Verdict;
  /** Friendly hint after a wrong answer, or a nudge for an empty one. */
  message: string | null;
  attempts: number;
  /** What was understood last (shown back to the visitor). */
  lastAnswer: string | null;
  revealed: boolean;
}

const EMPTY: RiddleUI = { riddle: null, verdict: 'none', message: null, attempts: 0, lastAnswer: null, revealed: false };

/**
 * Both riddles: Santa's narration, voice and typed answers, and moving on when solved.
 * It reacts to state-machine transitions; every timer, utterance and recognition it starts is
 * cancelled when its riddle's screen is left (next stage, replay or exit).
 */
export class RiddleController {
  readonly ui = new Store<RiddleUI>({ ...EMPTY });
  readonly narrator: Narrator;
  readonly voice: VoiceAnswer;
  private lines: Record<RiddleId, readonly string[]> = { first: [], final: [] };
  private autoRead = new Set<RiddleId>(); // each riddle is read by itself once per round
  private timers: number[] = [];

  constructor(
    private fsm: ExperienceStateManager,
    private audio: AudioManager,
    narrator?: Narrator,
    voice?: VoiceAnswer,
  ) {
    this.narrator = narrator ?? new Narrator(undefined, undefined, santaClips(audio));
    this.voice = voice ?? new VoiceAnswer();
    this.narrator.onStart = () => this.audio.riddleBell();
    this.narrator.onDone = () => {
      if (this.state.startsWith('READING_')) this.send('NARRATION_DONE');
    };
    this.voice.onAnswer = (alts) => this.evaluate(alts);
    this.voice.onEnd = () => {
      if (this.state.startsWith('LISTENING_')) this.send('LISTEN_END');
    };
  }

  /** The riddle text, owned by the UI module (the single source of truth for display and voice). */
  setLines(riddle: RiddleId, lines: readonly string[]) {
    this.lines[riddle] = lines;
  }

  private get state(): ExperienceState {
    return this.fsm.state;
  }

  private send(e: ExperienceEvent) {
    return this.fsm.dispatch(e);
  }

  // ---- buttons ----
  /** READ ALOUD / REPLAY. */
  read = () => {
    const r = riddleOf(this.state);
    if (!r || !this.narrator.supported) return false;
    if (this.narrator.state.get().muted) this.narrator.setMuted(false);
    if (this.state.startsWith('READING_')) {
      this.narrator.speak(this.lines[r]); // replay from the top
      return true;
    }
    return this.send('READ_RIDDLE');
  };
  pause = () => this.narrator.pause();
  resume = () => this.narrator.resume();
  /** Stop reading and go to the answer (also what MUTE VOICE does mid-riddle). */
  stopReading = () => {
    this.narrator.cancel();
    if (this.state.startsWith('READING_')) this.send('NARRATION_DONE');
  };
  toggleMute = () => {
    const m = !this.narrator.state.get().muted;
    this.narrator.setMuted(m);
    if (m) this.stopReading();
  };
  /** ANSWER BY VOICE: must run inside the click (the microphone prompt needs the gesture). */
  listen = () => {
    if (!this.voice.supported) return false;
    return this.send('LISTEN');
  };
  stopListening = () => {
    this.voice.cancel();
    if (this.state.startsWith('LISTENING_')) this.send('LISTEN_END');
  };
  submitTyped = (text: string) => {
    if (!riddleOf(this.state) || this.ui.get().verdict === 'right') return;
    if (!text.trim()) {
      this.ui.set({ message: 'Type your answer first, then press Enter.', verdict: 'none' });
      return;
    }
    if (this.state.startsWith('READING_')) this.stopReading();
    this.evaluate([text]);
  };
  reveal = () => {
    if (!riddleOf(this.state)) return;
    this.stopReading();
    this.ui.set({ revealed: true, message: null });
  };

  /** The riddle card finished mounting: Santa reads it once its entrance animation is over. */
  cardShown(riddle: RiddleId) {
    if (riddleOf(this.state) !== riddle || this.autoRead.has(riddle)) return;
    this.autoRead.add(riddle);
    if (!this.narrator.supported || this.narrator.state.get().muted) return;
    this.later(() => {
      if (this.state === (riddle === 'first' ? 'SHOWING_FIRST_RIDDLE' : 'SHOWING_FINAL_RIDDLE') && this.ui.get().verdict !== 'right') this.send('READ_RIDDLE');
    }, ENTRANCE_MS);
  }

  /** State-machine entry hook. */
  enter(to: ExperienceState, from: ExperienceState) {
    const rTo = riddleOf(to);
    const rFrom = riddleOf(from);
    if (rFrom && rTo !== rFrom) this.leave();
    if (!rTo) return;
    if (rTo !== rFrom) this.ui.set({ ...EMPTY, riddle: rTo });
    if (to.startsWith('READING_')) {
      this.voice.cancel();
      this.audio.setDuck('narration');
      const n = this.narrator.state.get();
      if (n.status !== 'speaking' && n.status !== 'paused') this.narrator.speak(this.lines[rTo]);
    } else if (to.startsWith('LISTENING_')) {
      this.narrator.cancel();
      this.audio.setDuck('listening');
      this.ui.set({ message: null });
      if (!this.voice.start()) queueMicrotask(() => this.state === to && this.send('LISTEN_END'));
    } else {
      // the card with its answer controls
      if (from.startsWith('LISTENING_') && this.voice.listening) this.voice.cancel(); // (keeps an error message)
      if (from.startsWith('READING_')) this.narrator.cancel();
      this.audio.setDuck('none');
    }
  }

  private evaluate(alternatives: string[]) {
    const r = riddleOf(this.state);
    if (!r || this.ui.get().verdict === 'right') return;
    const said = alternatives.find((a) => a.trim()) ?? '';
    if (!said) {
      this.ui.set({ message: 'I didn’t catch an answer. Try again?', verdict: 'none' });
      return;
    }
    if (checkAnswer(r, alternatives)) {
      this.ui.set({ verdict: 'right', message: null, lastAnswer: said });
      this.audio.riddleRight();
      this.later(() => {
        if (riddleOf(this.state) !== r) return;
        if (this.state.startsWith('LISTENING_')) this.voice.cancel();
        this.send(r === 'first' ? 'CONTINUE_RIDDLE' : 'START_TREASURE_HUNT');
      }, SUCCESS_HOLD_MS);
    } else {
      const attempts = this.ui.get().attempts + 1;
      const hints = HINTS[r];
      this.ui.set({ verdict: 'wrong', attempts, lastAnswer: said, message: hints[Math.min(attempts - 1, hints.length - 1)] });
      this.audio.riddleWrong();
    }
  }

  private later(fn: () => void, ms: number) {
    const id = window.setTimeout(() => {
      this.timers = this.timers.filter((t) => t !== id);
      fn();
    }, ms);
    this.timers.push(id);
  }

  /** Leaving a riddle's screen: silence the voice, close the microphone, drop pending steps. */
  private leave() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    this.narrator.cancel();
    this.voice.cancel();
    this.audio.setDuck('none');
  }

  reset() {
    this.leave();
    this.autoRead.clear();
    this.ui.set({ ...EMPTY });
  }

  dispose() {
    this.reset();
    this.narrator.dispose();
    this.voice.dispose();
  }
}
