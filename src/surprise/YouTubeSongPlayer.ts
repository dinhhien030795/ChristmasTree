import { Store } from '../core/store';
import type { SongSource, SongState, SongStatus } from './SongPlayer';

/**
 * The troll song from YouTube, through the official IFrame Player API.
 *
 * - Nothing is fetched from YouTube until PLAY MY PRIZE: the API script and the player are created
 *   on the first play() (which runs inside that click), into a visible host the song card provides
 *   (YouTube players may not be hidden).
 * - The stage moves on only when the player reports ENDED. There is no duration timer.
 * - Every failure (YouTube unreachable, embedding disabled, video removed) becomes 'error', and the
 *   card offers "Open on YouTube" plus CONTINUE TO THE REVEAL. Nothing pretends the song played.
 */

export const YOUTUBE_VIDEO_ID = '0BikBZ01xzU';
export const YOUTUBE_LINK = `https://youtu.be/${YOUTUBE_VIDEO_ID}`;
const API_URL = 'https://www.youtube.com/iframe_api';
/** How long to wait for YouTube's script before offering the fallback (network, not song length). */
const API_TIMEOUT_MS = 12000;
/** If the video has not started this long after the player is ready, ask for a tap on the video. */
const START_HINT_MS = 3500;

// ---- minimal typings for the parts of the IFrame API we use
interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  mute(): void;
  unMute(): void;
  setVolume(v: number): void;
  getDuration(): number;
  getCurrentTime(): number;
  getPlayerState(): number;
  destroy(): void;
}
interface YTNamespace {
  Player: new (
    el: HTMLElement,
    opts: {
      videoId: string;
      width?: string | number;
      height?: string | number;
      host?: string;
      playerVars?: Record<string, string | number>;
      events?: Record<string, (e: { data: number; target: YTPlayer }) => void>;
    },
  ) => YTPlayer;
}
declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const ST = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };

let apiPromise: Promise<YTNamespace> | null = null;

/** Loads the IFrame API once per page; a failed or slow load can be retried later. */
function loadApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise<YTNamespace>((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    const timer = window.setTimeout(() => fail(new Error('timeout')), API_TIMEOUT_MS);
    const script = document.createElement('script');
    const done = () => {
      clearTimeout(timer);
      script.onerror = null;
    };
    const fail = (e: Error) => {
      done();
      script.remove();
      apiPromise = null; // allow a retry
      reject(e);
    };
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      done();
      if (window.YT?.Player) resolve(window.YT);
      else fail(new Error('api'));
    };
    script.src = API_URL;
    script.async = true;
    script.onerror = () => fail(new Error('network'));
    document.head.appendChild(script);
  });
  return apiPromise;
}

const ERRORS: Record<number, string> = {
  2: 'The video link is not valid.',
  5: 'This browser could not play the video.',
  100: 'The video is no longer available.',
  101: 'The video’s owner does not allow it to play on other sites.',
  150: 'The video’s owner does not allow it to play on other sites.',
};

export class YouTubeSongPlayer implements SongSource {
  readonly kind = 'youtube' as const;
  readonly link = { href: YOUTUBE_LINK, label: 'Open on YouTube' };
  readonly state = new Store<SongState>({ status: 'idle', current: 0, duration: 0, muted: false, error: null });
  onEnded: (() => void) | null = null;

  private player: YTPlayer | null = null;
  private host: HTMLElement | null = null;
  private mount: HTMLElement | null = null;
  private waitingForHost: (() => void) | null = null;
  private poll = 0;
  private startHint = 0;
  private generation = 0; // bumps on dispose: late callbacks from an old player are ignored
  private volume = 1;
  private globalMuted = false;
  private wantPlay = false;

  constructor(private videoId = YOUTUBE_VIDEO_ID) {}

  /** Nothing to fetch ahead of time: YouTube is contacted only when the visitor presses play. */
  prepare() {
    if (this.state.get().status === 'idle') this.state.set({ status: 'ready' });
  }

  attach(host: HTMLElement | null) {
    this.host = host;
    if (host && this.waitingForHost) {
      const go = this.waitingForHost;
      this.waitingForHost = null;
      go();
    }
  }

  async play(): Promise<SongStatus> {
    const st = this.state.get().status;
    if (st === 'error') return st;
    this.wantPlay = true;
    if (this.player) {
      if (st === 'ended') this.state.set({ current: 0 });
      this.player.playVideo();
      return this.state.get().status;
    }
    if (st === 'loading') return st;
    const gen = this.generation;
    this.state.set({ status: 'loading', error: null });
    try {
      const YT = await loadApi();
      if (gen !== this.generation) return 'idle';
      if (!this.host) await new Promise<void>((r) => (this.waitingForHost = r));
      if (gen !== this.generation || !this.host) return 'idle';
      this.create(YT, gen);
    } catch {
      if (gen === this.generation) this.state.set({ status: 'error', error: 'YouTube could not be reached from this page.' });
    }
    return this.state.get().status;
  }

  private create(YT: YTNamespace, gen: number) {
    const mount = document.createElement('div'); // YouTube replaces this element with its iframe
    this.host!.appendChild(mount);
    this.mount = mount;
    const live = () => gen === this.generation;
    this.player = new YT.Player(mount, {
      videoId: this.videoId,
      width: '100%',
      height: '100%',
      host: 'https://www.youtube-nocookie.com',
      playerVars: { autoplay: 1, playsinline: 1, rel: 0, modestbranding: 1, controls: 1, fs: 0, origin: location.origin },
      events: {
        onReady: (e) => {
          if (!live()) return;
          this.applySound();
          const d = e.target.getDuration();
          this.state.set({ status: 'ready', duration: Number.isFinite(d) ? d : 0 });
          if (this.wantPlay) e.target.playVideo();
          clearTimeout(this.startHint);
          this.startHint = window.setTimeout(() => {
            // mobile browsers may refuse to start with sound: the visitor taps the video itself
            const s = this.state.get().status;
            if (live() && (s === 'ready' || s === 'loading')) this.state.set({ status: 'blocked' });
          }, START_HINT_MS);
        },
        onStateChange: (e) => {
          if (!live()) return;
          if (e.data === ST.PLAYING) {
            clearTimeout(this.startHint);
            const d = e.target.getDuration();
            this.state.set({ status: 'playing', error: null, duration: d > 0 ? d : this.state.get().duration });
            this.startPolling();
          } else if (e.data === ST.PAUSED) {
            this.stopPolling();
            this.state.set({ status: 'paused', current: e.target.getCurrentTime() });
          } else if (e.data === ST.ENDED) {
            this.stopPolling();
            this.wantPlay = false;
            this.state.set({ status: 'ended', current: this.state.get().duration });
            this.onEnded?.();
          }
        },
        onError: (e) => {
          if (!live()) return;
          this.stopPolling();
          clearTimeout(this.startHint);
          this.state.set({ status: 'error', error: ERRORS[e.data] ?? 'The video could not be played.' });
        },
      },
    });
  }

  private startPolling() {
    this.stopPolling();
    this.poll = window.setInterval(() => {
      if (this.player) this.state.set({ current: this.player.getCurrentTime() });
    }, 400);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  private stopPolling() {
    clearInterval(this.poll);
    this.poll = 0;
    document.removeEventListener('visibilitychange', this.onVisibility);
  }

  private onVisibility = () => {
    if (document.hidden && this.state.get().status === 'playing') this.pause();
  };

  pause() {
    this.wantPlay = false;
    this.player?.pauseVideo();
  }

  setMuted(m: boolean) {
    this.state.set({ muted: m });
    this.applySound();
  }

  setGlobal(muted: boolean, volume: number) {
    this.globalMuted = muted;
    this.volume = Math.max(0, Math.min(1, volume));
    this.applySound();
  }

  private applySound() {
    const p = this.player;
    if (!p) return;
    try {
      p.setVolume(Math.round(this.volume * 100));
      if (this.globalMuted || this.state.get().muted) p.mute();
      else p.unMute();
    } catch {
      /* player not ready yet: applied again in onReady */
    }
  }

  dispose() {
    this.generation++;
    this.stopPolling();
    clearTimeout(this.startHint);
    this.waitingForHost = null;
    this.wantPlay = false;
    try {
      this.player?.destroy();
    } catch {
      /* already gone */
    }
    this.player = null;
    this.mount?.remove();
    this.mount = null;
    this.state.set({ status: 'idle', current: 0, duration: 0, error: null });
  }
}
