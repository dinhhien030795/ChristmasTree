import type { AudioManager } from '../audio/AudioManager';
import type { ExperienceEvent, ExperienceState, ExperienceStateManager } from '../core/ExperienceStateManager';
import { isSurprise, isWheelHand, riddleOf } from '../core/ExperienceStateManager';
import { RiddleController } from './RiddleController';
import { Store } from '../core/store';
import { SongPlayer, type SongSource } from './SongPlayer';
import { YouTubeSongPlayer } from './YouTubeSongPlayer';
import { planSpin, spinAngleAt, type SpinPlan } from './wheel';
import { WheelGesture, type WheelHandInput, type WheelStep } from './wheelGesture';

export interface WheelState {
  plan: SpinPlan | null;
  /** performance.now() when the spin started, 0 when not spinning. */
  startedAt: number;
}

/**
 * Santa's surprise: everything after the gift has opened. It only reacts to state-machine
 * transitions and to buttons (which dispatch events); timing that ends a stage (the wheel coming
 * to rest) is read from the logic tick, and the song only ends on its real 'ended' event.
 * Nothing here touches the 3D scene, and reset() releases every timer, listener and the audio.
 */
/** What the wheel guide shows; changes only when the gesture moves to another step. */
export interface WheelHandUI {
  step: WheelStep;
  /** A hand is in view right now (for the small "hand detected" light). */
  present: boolean;
  /** Friendly note after an early release, cleared when charging starts again. */
  note: string | null;
}

export class SurpriseController {
  readonly wheel = new Store<WheelState>({ plan: null, startedAt: 0 });
  readonly wheelHand = new Store<WheelHandUI>({ step: 'show', present: false, note: null });
  /** Per-frame progress for the golden ring (read by the UI in its own rAF, never through React). */
  readonly gesture = new WheelGesture();
  /** Both riddles: narration, voice / typed answers. */
  readonly riddles: RiddleController;
  readonly song: SongSource;

  constructor(
    private fsm: ExperienceStateManager,
    private audio: AudioManager,
    private reducedMotion: () => boolean,
    song: SongSource = defaultSongSource(),
  ) {
    this.song = song;
    this.riddles = new RiddleController(fsm, audio);
    this.song.onEnded = () => this.send('AUDIO_ENDED');
  }

  private send(e: ExperienceEvent): boolean {
    return this.fsm.dispatch(e);
  }

  // ---- buttons (each one is only accepted in its own stage, by the state machine) ----
  continueRiddle = () => this.send('CONTINUE_RIDDLE');
  spin = () => this.send('SPIN');
  /** Call from the click handler itself: playback must start inside the user gesture. */
  playSong = () => {
    if (this.fsm.state === 'PLAYING_TROLL_SONG') {
      // already in the song stage (e.g. resumed after a pause or a blocked start)
      void this.song.play();
      return true;
    }
    return this.send('PLAY_SONG');
  };
  /** Confirmed SKIP, or CONTINUE TO THE REVEAL when the song could not play. */
  skipSong = () => this.send('SKIP_SONG');
  continueToClue = () => this.send('CONTINUE_TO_CLUE');
  startHunt = () => this.send('START_TREASURE_HUNT');

  /** State-machine entry hook. */
  enter(to: ExperienceState, from: ExperienceState) {
    if (!isSurprise(to)) {
      if (isSurprise(from)) this.reset();
      return;
    }
    this.riddles.enter(to, from);
    switch (to) {
      case 'SHOWING_FIRST_RIDDLE':
        if (riddleOf(from) !== 'first') this.audio.paper();
        break;
      case 'WAITING_FOR_WHEEL_HAND':
        // a fresh round, or back here after a cancelled charge (the gesture keeps its own step then)
        if (from !== 'CHARGING_WHEEL') {
          this.gesture.reset();
          this.wheelHand.set({ step: 'show', note: null });
        }
        break;
      case 'SPINNING_WHEEL': {
        this.audio.chargeStop();
        this.wheelHand.set({ step: 'released', note: null });
        const plan = planSpin(Math.random, this.reducedMotion());
        this.wheel.set({ plan, startedAt: performance.now() });
        this.audio.wheelSpin(plan.durationMs, (ms) => spinAngleAt(plan, ms));
        break;
      }
      case 'SHOWING_SONG_PRIZE':
        this.wheel.set({ startedAt: 0 });
        this.audio.wheelWin();
        this.song.prepare(); // metadata only: duration, or an early "file missing"
        break;
      case 'PLAYING_TROLL_SONG':
        void this.song.play();
        break;
      case 'REVEALING_TROLL':
        this.song.dispose(); // stop and release; the score does not come back on its own
        this.audio.trollSting();
        break;
      case 'SHOWING_FINAL_RIDDLE':
        if (riddleOf(from) !== 'final') this.audio.paper();
        break;
      case 'TREASURE_HUNT_READY':
        this.audio.clueChime(true);
        break;
    }
  }

  /**
   * Logic tick. In the wheel's hand states it feeds the existing hand recognizer's output to the
   * Magic Spin gesture (nothing else listens to the hand here); in SPINNING_WHEEL it ends the spin
   * when the wheel has come to rest (same clock as the CSS transition).
   */
  tick(now: number, dtMs = 0, hand: WheelHandInput | null = null) {
    if (isWheelHand(this.fsm.state)) {
      this.tickHand(dtMs, hand ?? { present: false, pose: 'other' });
      return;
    }
    if (this.fsm.state !== 'SPINNING_WHEEL') return;
    const { plan, startedAt } = this.wheel.get();
    if (plan && startedAt && now - startedAt >= plan.durationMs + 120) this.send('SPIN_COMPLETE');
  }

  private tickHand(dtMs: number, hand: WheelHandInput) {
    const g = this.gesture;
    const ev = g.update(dtMs, hand);
    if (hand.present !== this.wheelHand.get().present) this.wheelHand.set({ present: hand.present });
    if (g.step === 'charging') this.audio.setCharge(g.charge);
    switch (ev) {
      case 'armed':
        this.audio.wheelArmed();
        break;
      case 'chargeStart':
        this.audio.chargeStart();
        this.send('WHEEL_CHARGE_START');
        break;
      case 'chargeCancel':
        this.audio.chargeStop();
        this.send('WHEEL_CHARGE_CANCELLED');
        this.wheelHand.set({ note: 'Keep your fist closed until the ring is full.' });
        break;
      case 'charged':
        this.audio.chargeStop();
        this.audio.sparkle(4);
        this.send('WHEEL_CHARGED');
        break;
      case 'release':
        this.audio.wheelRelease();
        this.send('SPIN'); // exactly once: the gesture ignores everything after a release
        break;
    }
    if (ev && ev !== 'release') this.wheelHand.set({ step: g.step, ...(ev === 'chargeStart' ? { note: null } : {}) });
  }

  /** Global sound settings also apply to the song. */
  setSound(muted: boolean, musicVolume: number) {
    this.song.setGlobal(muted, musicVolume);
  }

  reset() {
    this.riddles.reset();
    this.song.dispose();
    this.audio.chargeStop();
    this.gesture.reset();
    this.wheelHand.set({ step: 'show', present: false, note: null });
    this.wheel.set({ plan: null, startedAt: 0 });
  }

  dispose() {
    this.reset();
    this.riddles.dispose();
    this.song.onEnded = null;
  }
}

/** YouTube (Hien's choice) by default; `?song=file` uses public/audio/thank-you-santa-man.mp3 instead. */
export function defaultSongSource(): SongSource {
  const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('song') : null;
  return q === 'file' ? new SongPlayer() : new YouTubeSongPlayer();
}
