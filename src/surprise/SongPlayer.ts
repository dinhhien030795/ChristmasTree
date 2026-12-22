import { Store } from '../core/store';

/**
 * The troll song: one HTMLAudioElement, created lazily (never at page load), metadata-only
 * preload, played only from a user gesture. It reports the real media state; nothing here ever
 * pretends the song played. The 'ended' event is the only way it reports "finished".
 */

export type SongStatus =
  | 'idle' //      nothing created yet
  | 'loading' //   fetching metadata
  | 'ready' //     metadata known, waiting for PLAY
  | 'playing'
  | 'paused' //    paused by the user, or because the page was hidden
  | 'blocked' //   the browser refused to start playback (autoplay rules): tap play again
  | 'ended'
  | 'error'; //    file missing / unsupported / network: show the fallback

export interface SongState {
  status: SongStatus;
  current: number; // seconds
  duration: number; // seconds, 0 when unknown
  muted: boolean;
  error: string | null;
}

export const SONG_URL = `${import.meta.env.BASE_URL}audio/thank-you-santa-man.mp3`;
export const SONG_TITLE = 'Thank You Santa Man';

/** What the surprise needs from a song source (a local file, or the YouTube embed). */
export interface SongSource {
  readonly kind: 'file' | 'youtube';
  readonly state: Store<SongState>;
  /** Where the visitor can hear the song if it cannot play here. */
  readonly link: { href: string; label: string } | null;
  onEnded: (() => void) | null;
  prepare(): void;
  play(): Promise<SongStatus>;
  pause(): void;
  setMuted(m: boolean): void;
  setGlobal(muted: boolean, volume: number): void;
  /** Visible host for players that must be shown (YouTube); null when the UI unmounts. */
  attach(host: HTMLElement | null): void;
  dispose(): void;
}

const INITIAL: SongState = { status: 'idle', current: 0, duration: 0, muted: false, error: null };

export class SongPlayer implements SongSource {
  readonly kind = 'file' as const;
  readonly link: SongSource['link'] = null;
  readonly state = new Store<SongState>({ ...INITIAL });
  /** Called once per load when the media fires 'ended'. */
  onEnded: (() => void) | null = null;
  private el: HTMLAudioElement | null = null;
  private off: (() => void)[] = [];
  private volume = 1;
  private globalMuted = false;
  private lastTimeUpdate = 0;

  constructor(private url = SONG_URL) {}

  /** Creates the element and fetches metadata only. Safe to call more than once. */
  prepare() {
    if (this.el) return;
    const el = new Audio();
    el.preload = 'metadata';
    el.volume = this.volume;
    el.muted = this.globalMuted || this.state.get().muted;
    this.el = el;
    const on = <K extends keyof HTMLMediaElementEventMap>(type: K, fn: (e: HTMLMediaElementEventMap[K]) => void) => {
      el.addEventListener(type, fn as EventListener);
      this.off.push(() => el.removeEventListener(type, fn as EventListener));
    };
    on('loadedmetadata', () => {
      const d = Number.isFinite(el.duration) ? el.duration : 0;
      const s = this.state.get().status;
      this.state.set({ duration: d, status: s === 'loading' ? 'ready' : s });
    });
    on('durationchange', () => {
      if (Number.isFinite(el.duration)) this.state.set({ duration: el.duration });
    });
    on('timeupdate', () => {
      const now = performance.now();
      if (now - this.lastTimeUpdate < 200) return; // ~5 UI updates a second is plenty
      this.lastTimeUpdate = now;
      this.state.set({ current: el.currentTime });
    });
    on('playing', () => this.state.set({ status: 'playing', error: null }));
    on('pause', () => {
      const s = this.state.get().status;
      if (s === 'playing') this.state.set({ status: 'paused', current: el.currentTime });
    });
    on('ended', () => {
      this.state.set({ status: 'ended', current: this.state.get().duration || el.currentTime });
      this.onEnded?.();
    });
    on('error', () => {
      const code = el.error?.code;
      const msg =
        code === 4 || code === undefined
          ? 'The song file is not available.'
          : code === 2
            ? 'The song could not be downloaded.'
            : 'This browser could not play the song.';
      this.state.set({ status: 'error', error: msg });
    });
    this.state.set({ status: 'loading', error: null });
    el.src = this.url;
    document.addEventListener('visibilitychange', this.onVisibility);
    this.off.push(() => document.removeEventListener('visibilitychange', this.onVisibility));
  }

  /**
   * Starts playback. Must be called synchronously from a user gesture (iOS). Resolves to the
   * resulting status; a refusal (autoplay rules) becomes 'blocked', never a silent success.
   */
  async play(): Promise<SongStatus> {
    this.prepare();
    const el = this.el!;
    const st = this.state.get().status;
    if (st === 'error') return 'error';
    if (st === 'ended') el.currentTime = 0;
    try {
      await el.play();
      return this.state.get().status;
    } catch (e) {
      // AbortError happens when a pause() / dispose() interrupted play(): not a failure
      const name = (e as DOMException)?.name;
      if (name === 'AbortError' || !this.el) return this.state.get().status;
      if (name === 'NotAllowedError') this.state.set({ status: 'blocked' });
      else if (this.state.get().status !== 'error') this.state.set({ status: 'error', error: 'This browser could not play the song.' });
      return this.state.get().status;
    }
  }

  pause() {
    this.el?.pause();
  }

  toggle() {
    const s = this.state.get().status;
    if (s === 'playing') this.pause();
    else void this.play();
  }

  setMuted(m: boolean) {
    this.state.set({ muted: m });
    if (this.el) this.el.muted = m || this.globalMuted;
  }

  /** The site-wide sound switch and music volume also govern the song. */
  setGlobal(muted: boolean, volume: number) {
    this.globalMuted = muted;
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.el) {
      this.el.muted = muted || this.state.get().muted;
      this.el.volume = this.volume;
    }
  }

  /** Hidden page: pause and stay paused (the visitor resumes with play), so the state stays coherent. */
  private onVisibility = () => {
    if (document.hidden && this.state.get().status === 'playing') this.pause();
  };

  /** Stops playback, releases the element and every listener. The player can be prepared again. */
  dispose() {
    const el = this.el;
    this.el = null;
    for (const f of this.off) f();
    this.off = [];
    if (el) {
      el.pause();
      el.removeAttribute('src');
      el.load(); // aborts any download
    }
    this.state.set({ ...INITIAL, muted: this.state.get().muted });
  }

  attach() {
    /* audio needs no visible element */
  }

  get created() {
    return !!this.el;
  }
}
