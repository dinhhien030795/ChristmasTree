import type { AudioManager } from '../audio/AudioManager';
import type { ExperienceEvent, ExperienceState, ExperienceStateManager } from '../core/ExperienceStateManager';
import { isSurprise } from '../core/ExperienceStateManager';
import { Store } from '../core/store';
import { SongPlayer, type SongSource } from './SongPlayer';
import { YouTubeSongPlayer } from './YouTubeSongPlayer';
import { planSpin, spinAngleAt, type SpinPlan } from './wheel';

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
export class SurpriseController {
  readonly wheel = new Store<WheelState>({ plan: null, startedAt: 0 });
  readonly song: SongSource;

  constructor(
    private fsm: ExperienceStateManager,
    private audio: AudioManager,
    private reducedMotion: () => boolean,
    song: SongSource = defaultSongSource(),
  ) {
    this.song = song;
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
    switch (to) {
      case 'SHOWING_FIRST_RIDDLE':
        this.audio.paper();
        break;
      case 'SPINNING_WHEEL': {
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
        this.audio.paper();
        break;
      case 'TREASURE_HUNT_READY':
        this.audio.clueChime(true);
        break;
    }
  }

  /** Logic tick: ends the spin when the wheel has come to rest (same clock as the CSS transition). */
  tick(now: number) {
    if (this.fsm.state !== 'SPINNING_WHEEL') return;
    const { plan, startedAt } = this.wheel.get();
    if (plan && startedAt && now - startedAt >= plan.durationMs + 120) this.send('SPIN_COMPLETE');
  }

  /** Global sound settings also apply to the song. */
  setSound(muted: boolean, musicVolume: number) {
    this.song.setGlobal(muted, musicVolume);
  }

  reset() {
    this.song.dispose();
    this.wheel.set({ plan: null, startedAt: 0 });
  }

  dispose() {
    this.reset();
    this.song.onEnded = null;
  }
}

/** YouTube (Hien's choice) by default; `?song=file` uses public/audio/thank-you-santa-man.mp3 instead. */
export function defaultSongSource(): SongSource {
  const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('song') : null;
  return q === 'file' ? new SongPlayer() : new YouTubeSongPlayer();
}
