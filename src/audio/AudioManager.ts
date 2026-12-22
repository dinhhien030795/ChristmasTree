/**
 * AudioManager: everything is synthesized with Web Audio, so the site ships no audio files.
 *
 * - Music: an original lullaby (see music.ts) for piano, celesta and strings. Each instrument has
 *   its own bus whose level follows the story stage, so the score grows from a quiet opening to a
 *   full ending without changing tempo or restarting.
 * - Effects: opening wind with distant bells, a crystalline charge, an elegant release, celesta
 *   accents that climb with the clockwise circle, and the gift's ribbon, lid and light.
 * - Music and effects have independent volumes (kept in localStorage). Audio starts only after a
 *   user gesture (autoplay rules); nothing in the experience depends on it.
 */
import type { ExperienceState } from '../core/ExperienceStateManager';
import { ARPEGGIO, BAR, BEAT, CIRCLE_NOTES, freq, PENTA, SCORE } from './music';

export interface Volumes {
  music: number; // 0..1
  sfx: number; // 0..1
}

const VOLUME_KEY = 'xmas-audio-v1';
const MUSIC_LEVEL = 0.34;
const SFX_LEVEL = 0.8;

export function loadVolumes(): Volumes {
  try {
    const v = JSON.parse(localStorage.getItem(VOLUME_KEY) ?? 'null') as Partial<Volumes> | null;
    const ok = (x: unknown, d: number) => (typeof x === 'number' && x >= 0 && x <= 1 ? x : d);
    return { music: ok(v?.music, 0.8), sfx: ok(v?.sfx, 0.9) };
  } catch {
    return { music: 0.8, sfx: 0.9 };
  }
}

function saveVolumes(v: Volumes) {
  try {
    localStorage.setItem(VOLUME_KEY, JSON.stringify(v));
  } catch {
    /* private mode: volumes still apply for this visit */
  }
}

export type Duck = 'none' | 'narration' | 'listening';
/** Music / effects multipliers while Santa speaks or the microphone listens. */
export const DUCK: Record<Duck, { music: number; sfx: number }> = {
  none: { music: 1, sfx: 1 },
  narration: { music: 0.3, sfx: 1 },
  listening: { music: 0.08, sfx: 0.3 },
};

/** Level of each instrument (0..1) and the overall music level for a story stage. */
interface StageMix {
  piano: number;
  celesta: number;
  strings: number;
  music: number;
  wind: number;
}

export function stageMix(s: ExperienceState): StageMix {
  switch (s) {
    case 'IDLE':
    case 'CAMERA_INITIALIZING':
      return { piano: 0.55, celesta: 0, strings: 0.6, music: 0.85, wind: 1 };
    case 'READY':
      return { piano: 0.8, celesta: 0, strings: 0.7, music: 0.9, wind: 0.8 };
    case 'CHARGING':
    case 'WAITING_FOR_OPEN_PALM':
      return { piano: 0.5, celesta: 0, strings: 0.8, music: 0.55, wind: 0.5 }; // make room for the charge
    case 'EXPLODING':
      return { piano: 0.3, celesta: 0, strings: 0.9, music: 0.45, wind: 0.3 };
    case 'WAITING_FOR_CLOCKWISE_ROTATION':
    case 'FORMING_MESSAGE':
    case 'WAITING_FOR_UPWARD_SWIPE':
      return { piano: 0.8, celesta: 0.8, strings: 0.8, music: 0.9, wind: 0.4 };
    case 'FORMING_FAMILY':
    case 'GREETING':
    case 'REVEALING_GIFT':
    case 'WAITING_FOR_GIFT_OPEN':
      return { piano: 0.85, celesta: 0.9, strings: 1, music: 0.95, wind: 0.3 };
    case 'OPENING_GIFT':
    case 'SHOWING_FIRST_RIDDLE':
    case 'READING_FIRST_RIDDLE':
    case 'LISTENING_FIRST_ANSWER':
      return { piano: 0.9, celesta: 1, strings: 1, music: 1, wind: 0.25 };
    case 'WAITING_FOR_WHEEL_HAND':
    case 'CHARGING_WHEEL':
    case 'WAITING_FOR_SPIN_RELEASE':
    case 'SPINNING_WHEEL':
    case 'SHOWING_SONG_PRIZE':
      return { piano: 0.8, celesta: 0.9, strings: 0.7, music: 0.75, wind: 0.2 };
    // the troll song is the only music from here on; the score never auto-resumes after it
    case 'PLAYING_TROLL_SONG':
    case 'REVEALING_TROLL':
    case 'SHOWING_FINAL_RIDDLE':
    case 'READING_FINAL_RIDDLE':
    case 'LISTENING_FINAL_ANSWER':
    case 'TREASURE_HUNT_READY':
      return { piano: 0, celesta: 0, strings: 0, music: 0, wind: 0.12 };
    default:
      return { piano: 0.7, celesta: 0.5, strings: 0.7, music: 0.9, wind: 0.6 };
  }
}

export class AudioManager {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private music!: GainNode; // user volume x stage level x duck
  private duck: Duck = 'none';
  private sfx!: GainNode;
  private piano!: GainNode;
  private celesta!: GainNode;
  private strings!: GainNode;
  private wind!: GainNode;
  private reverb!: ConvolverNode;
  private noise!: AudioBuffer;
  private timer = 0;
  private nextBarAt = 0;
  private bar = 0;
  private nextBellAt = 0;
  private nextTickAt = 0;
  private circleStep = 0;
  private stage: ExperienceState = 'IDLE';
  private charge: { osc: OscillatorNode; osc2: OscillatorNode; filter: BiquadFilterNode; gain: GainNode; level: number } | null = null;
  private timeouts = new Set<number>();
  volumes: Volumes = loadVolumes();
  muted = false;

  get started() {
    return !!this.ctx;
  }

  /** Must be called inside a user gesture handler. */
  async start(muted: boolean) {
    this.muted = muted;
    if (this.ctx) return;
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = muted ? 0 : 0.9;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 3;
    this.master.connect(comp).connect(ctx.destination);

    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this.makeImpulse(4.2);
    const wet = ctx.createGain();
    wet.gain.value = 0.6;
    this.reverb.connect(wet).connect(this.master);

    const mix = stageMix(this.stage);
    this.music = ctx.createGain();
    this.music.gain.value = MUSIC_LEVEL * this.volumes.music * mix.music;
    const musicTone = ctx.createBiquadFilter(); // no harsh highs anywhere in the score
    musicTone.type = 'lowpass';
    musicTone.frequency.value = 4200;
    musicTone.Q.value = 0.5;
    this.music.connect(musicTone).connect(this.master);
    this.music.connect(this.reverb);
    const bus = (level: number) => {
      const g = ctx.createGain();
      g.gain.value = level;
      g.connect(this.music);
      return g;
    };
    this.piano = bus(mix.piano);
    this.celesta = bus(mix.celesta);
    this.strings = bus(mix.strings);

    this.sfx = ctx.createGain();
    this.sfx.gain.value = SFX_LEVEL * this.volumes.sfx;
    this.sfx.connect(this.master);
    this.sfx.connect(this.reverb);
    this.wind = ctx.createGain();
    this.wind.gain.value = mix.wind;
    this.wind.connect(this.sfx);

    this.noise = this.makeNoise(4);
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
    this.startWind();
    this.nextBarAt = ctx.currentTime + 0.8;
    this.nextBellAt = ctx.currentTime + 3;
    this.schedule();
    this.timer = window.setInterval(() => this.schedule(), 500);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  private onVisibility = () => {
    if (!this.ctx) return;
    if (document.hidden) this.ctx.suspend().catch(() => {});
    else if (!this.muted) this.ctx.resume().catch(() => {});
  };

  setMuted(m: boolean) {
    this.muted = m;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(m ? 0 : 0.9, t, 0.15);
    if (!m) this.ctx.resume().catch(() => {});
  }

  setVolumes(v: Partial<Volumes>) {
    this.volumes = { ...this.volumes, ...v };
    saveVolumes(this.volumes);
    this.applyMix(0.08);
  }

  /**
   * Audio priority under the score: Santa's voice ducks the music, listening to the microphone
   * ducks it further and quietens effects (speech synthesis itself plays outside Web Audio).
   */
  setDuck(d: Duck) {
    if (d === this.duck) return;
    this.duck = d;
    this.applyMix(0.25);
  }

  private clips = new Map<string, Promise<AudioBuffer>>();

  /**
   * Plays a recorded line beside the music and effects buses, so ducking never touches it.
   * Returns a stop function, or null when audio has not been started. `onEnd(false)` = could not play.
   */
  playClip(url: string, onEnd: (ok: boolean) => void): (() => void) | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    let src: AudioBufferSourceNode | null = null;
    let over = false;
    const finish = (ok: boolean) => {
      if (over) return;
      over = true;
      onEnd(ok);
    };
    if (ctx.state === 'suspended' && !document.hidden) ctx.resume().catch(() => {});
    this.loadClip(url).then(
      (buffer) => {
        if (over) return;
        src = ctx.createBufferSource();
        src.buffer = buffer;
        src.onended = () => finish(true);
        src.connect(this.master); // SOUND OFF silences it too
        src.start();
      },
      () => finish(false),
    );
    return () => {
      over = true;
      if (src) {
        src.onended = null;
        src.stop();
        src.disconnect();
      }
    };
  }

  /** Fetches and decodes a clip once; a failure is forgotten so the next try can succeed. */
  loadClip(url: string): Promise<AudioBuffer> {
    const ctx = this.ctx;
    if (!ctx) return Promise.reject(new Error('audio not started'));
    let p = this.clips.get(url);
    if (!p) {
      p = fetch(url)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`clip ${r.status}`))))
        .then((b) => ctx.decodeAudioData(b));
      this.clips.set(url, p);
      p.catch(() => this.clips.delete(url));
    }
    return p;
  }

  /** Follows the story: the score's instruments fade in and out with the stage. */
  setStage(s: ExperienceState) {
    this.stage = s;
    if (s === 'WAITING_FOR_CLOCKWISE_ROTATION') this.circleStep = 0;
    this.applyMix(1.2);
  }

  private applyMix(tau: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const m = stageMix(this.stage);
    const to = (p: AudioParam, v: number) => {
      p.cancelScheduledValues(t);
      p.setTargetAtTime(v, t, tau);
    };
    to(this.music.gain, MUSIC_LEVEL * this.volumes.music * m.music * DUCK[this.duck].music);
    to(this.sfx.gain, SFX_LEVEL * this.volumes.sfx * DUCK[this.duck].sfx);
    to(this.piano.gain, m.piano);
    to(this.celesta.gain, m.celesta);
    to(this.strings.gain, m.strings);
    to(this.wind.gain, m.wind);
  }

  private later(fn: () => void, ms: number) {
    const id = window.setTimeout(() => {
      this.timeouts.delete(id);
      fn();
    }, ms);
    this.timeouts.add(id);
  }

  // ------------------------------------------------------------------ building blocks

  private makeImpulse(seconds: number) {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
    }
    return buf;
  }

  private makeNoise(seconds: number) {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.02 * w) / 1.02; // brown-ish
      d[i] = last * 3.5 * 0.6 + w * 0.4;
    }
    return buf;
  }

  private startWind() {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 420;
    bp.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.value = 0.035;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 260;
    lfo.connect(lfoGain).connect(bp.frequency);
    const lfo2 = ctx.createOscillator();
    lfo2.frequency.value = 0.043;
    const lfo2g = ctx.createGain();
    lfo2g.gain.value = 0.018;
    lfo2.connect(lfo2g).connect(g.gain);
    src.connect(bp).connect(g).connect(this.wind);
    src.start();
    lfo.start();
    lfo2.start();
  }

  /** Sine partials with an exponential decay: celesta (soft), glass (bright) or a church bell. */
  private bell(f: number, when: number, vol: number, decay: number, dest: AudioNode, kind: 'celesta' | 'glass' | 'church' = 'glass') {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(vol, when + (kind === 'celesta' ? 0.012 : 0.005));
    g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
    g.connect(dest);
    const partials: [number, number][] =
      kind === 'celesta'
        ? [
            [1, 1],
            [2, 0.12],
            [4.0, 0.025],
          ]
        : kind === 'church'
          ? [
              [0.5, 0.5],
              [1, 1],
              [1.19, 0.35],
              [1.5, 0.25],
              [2.0, 0.2],
              [2.74, 0.08],
            ]
          : [
              [1, 1],
              [2.0, 0.22],
              [3.01, 0.08],
              [4.17, 0.03],
            ];
    for (const [m, a] of partials) {
      const o = ctx.createOscillator();
      o.frequency.value = f * m;
      const og = ctx.createGain();
      og.gain.value = a;
      o.connect(og).connect(g);
      o.start(when);
      o.stop(when + decay + 0.05);
    }
  }

  /** Warm felt-piano tone: triangle + sine, a darkening filter and a natural decay. */
  private pianoNote(f: number, when: number, vol: number, decay = 2.6) {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(vol, when + 0.006);
    g.gain.exponentialRampToValueAtTime(vol * 0.35, when + 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.min(5000, f * 6), when);
    lp.frequency.exponentialRampToValueAtTime(Math.max(300, f * 1.5), when + decay);
    lp.connect(g).connect(this.piano);
    const o1 = ctx.createOscillator();
    o1.type = 'triangle';
    o1.frequency.value = f;
    const o2 = ctx.createOscillator();
    o2.frequency.value = f * 2;
    const o2g = ctx.createGain();
    o2g.gain.value = 0.18;
    o1.connect(lp);
    o2.connect(o2g).connect(lp);
    o1.start(when);
    o2.start(when);
    o1.stop(when + decay + 0.05);
    o2.stop(when + decay + 0.05);
  }

  /** String section: slightly detuned saws through a soft filter, slow bow in and out. */
  private stringChord(freqs: number[], when: number, dur: number, vol = 0.022, dest: AudioNode = this.strings) {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(vol, when + Math.min(1.6, dur * 0.4));
    g.gain.setValueAtTime(vol, when + dur - 0.4);
    g.gain.linearRampToValueAtTime(0, when + dur + 1.2);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1100;
    lp.Q.value = 0.3;
    lp.connect(g).connect(dest);
    for (const f of freqs) {
      for (const det of [-7, 6]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = f;
        o.detune.value = det;
        o.connect(lp);
        o.start(when);
        o.stop(when + dur + 1.3);
      }
    }
  }

  private noiseBurst(when: number, dur: number, f0: number, f1: number, vol: number, q = 1.2) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = q;
    bp.frequency.setValueAtTime(f0, when);
    bp.frequency.exponentialRampToValueAtTime(f1, when + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(vol, when + dur * 0.35);
    g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    src.connect(bp).connect(g).connect(this.sfx);
    src.start(when, Math.random() * 2);
    src.stop(when + dur + 0.05);
  }

  // ------------------------------------------------------------------ score

  /** Schedules whole bars a little ahead of time, plus the opening's distant bells. */
  private schedule() {
    const ctx = this.ctx;
    if (!ctx) return;
    const silent = stageMix(this.stage).music === 0;
    while (this.nextBarAt < ctx.currentTime + 2) {
      if (!silent) this.scheduleBar(SCORE[this.bar % SCORE.length], this.nextBarAt); // no hidden voices while silent
      this.bar++;
      this.nextBarAt += BAR;
    }
    const s = this.stage;
    if ((s === 'IDLE' || s === 'CAMERA_INITIALIZING' || s === 'READY') && ctx.currentTime > this.nextBellAt) {
      // a far-off church bell, heard through the snow
      const notes = ['G3', 'C4', 'E4'];
      this.bell(freq(notes[Math.floor(Math.random() * notes.length)]), ctx.currentTime + 0.05, 0.035, 6, this.reverb, 'church');
      this.nextBellAt = ctx.currentTime + 9 + Math.random() * 8;
    }
  }

  private scheduleBar(bar: (typeof SCORE)[number], t: number) {
    const tones = [bar.bass, ...bar.chord].map(freq);
    tones.push(tones[0] * 2);
    // strings hold the chord (bass an octave up so it stays soft)
    this.stringChord([tones[0] * 2, ...tones.slice(1, 4)], t, BAR);
    // piano: flowing eighths; in the opening only every other note sounds
    const sparse = this.stage === 'IDLE' || this.stage === 'CAMERA_INITIALIZING';
    ARPEGGIO.forEach((idx, i) => {
      if (sparse && i % 2 === 1) return;
      const swing = (Math.random() - 0.5) * 0.015; // tiny human timing
      this.pianoNote(tones[idx], t + i * (BEAT / 2) + swing, i === 0 ? 0.075 : 0.05);
    });
    // celesta melody (its bus is silent until the gathering stage)
    let beat = 0;
    for (const [n, d] of bar.melody) {
      if (n !== '-') this.bell(freq(n), t + beat * BEAT, 0.06, 1.6 + d * 0.8, this.celesta, 'celesta');
      beat += d;
    }
  }

  // ------------------------------------------------------------------ effects

  chargeStart() {
    const ctx = this.ctx;
    if (!ctx || this.charge) return;
    const osc = ctx.createOscillator();
    osc.frequency.value = 130;
    const osc2 = ctx.createOscillator();
    osc2.frequency.value = 520;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 200;
    filter.Q.value = 1;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(0.022, ctx.currentTime, 0.3);
    const g2 = ctx.createGain();
    g2.gain.value = 0.25;
    osc.connect(filter);
    osc2.connect(g2).connect(filter);
    filter.connect(gain).connect(this.sfx);
    osc.start();
    osc2.start();
    this.charge = { osc, osc2, filter, gain, level: 0 };
    this.nextTickAt = ctx.currentTime;
  }

  /** Called every frame while charging: the hum rises and glassy ticks quicken with the charge. */
  setCharge(v: number) {
    const ctx = this.ctx;
    if (!ctx || !this.charge) return;
    const t = ctx.currentTime;
    const c = this.charge;
    if (Math.abs(v - c.level) > 0.004) {
      c.level = v;
      c.filter.frequency.setTargetAtTime(500 + v * 1900, t, 0.1);
      c.osc.frequency.setTargetAtTime(130 + v * 132, t, 0.1); // C3 -> C4
      c.osc2.frequency.setTargetAtTime(523 + v * 523, t, 0.1); // C5 -> C6
      c.gain.gain.setTargetAtTime(0.018 + v * 0.026, t, 0.12);
    }
    if (t >= this.nextTickAt) {
      const n = PENTA[Math.floor(Math.random() * PENTA.length)];
      this.bell(freq(n) * (v > 0.6 ? 2 : 1), t + 0.01, 0.01 + v * 0.016, 0.35, this.sfx, 'glass');
      this.nextTickAt = t + 1 / (2.5 + v * 10);
    }
  }

  chargeStop() {
    if (!this.ctx || !this.charge) return;
    const c = this.charge;
    const t = this.ctx.currentTime;
    c.gain.gain.cancelScheduledValues(t);
    c.gain.gain.setTargetAtTime(0, t, 0.08);
    c.osc.stop(t + 0.6);
    c.osc2.stop(t + 0.6);
    this.charge = null;
  }

  /** The release: a soft air burst, a low warm bloom and a shower of glass, no harsh boom. */
  explosion() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2600, t);
    lp.frequency.exponentialRampToValueAtTime(160, t + 2.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.26, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.0);
    src.connect(lp).connect(g).connect(this.sfx);
    src.start(t);
    src.stop(t + 3.1);
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(72, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 1.4);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, t);
    og.gain.exponentialRampToValueAtTime(0.3, t + 0.06);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
    o.connect(og).connect(this.sfx);
    o.start(t);
    o.stop(t + 1.7);
    // warm major bloom in the strings
    this.stringChord([freq('C3'), freq('G3'), freq('E4'), freq('B4')], t + 0.1, 3.2, 0.03, this.sfx);
    for (let i = 0; i < 18; i++) {
      const n = PENTA[Math.floor(Math.random() * PENTA.length)];
      this.bell(freq(n) * (Math.random() < 0.3 ? 0.5 : 1), t + 0.2 + Math.random() * 2.4, 0.025 + Math.random() * 0.025, 1.3, this.sfx, 'celesta');
    }
  }

  sparkle(count = 5) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    for (let i = 0; i < count; i++) {
      const n = PENTA[Math.floor(Math.random() * PENTA.length)];
      this.bell(freq(n), t + i * 0.07 + Math.random() * 0.05, 0.035, 0.9, this.sfx);
    }
  }

  /** Celesta notes that climb as the clockwise circle progresses (one per eighth of the circle). */
  circleProgress(p: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const step = Math.min(CIRCLE_NOTES.length, Math.floor(p * CIRCLE_NOTES.length + 1e-6));
    while (this.circleStep < step) {
      this.bell(freq(CIRCLE_NOTES[this.circleStep]), ctx.currentTime + 0.01, 0.05, 1.6, this.sfx, 'celesta');
      this.circleStep++;
    }
  }

  formationChime() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    ['C5', 'E5', 'G5', 'B5', 'D6', 'E6', 'G6', 'B6', 'C7'].forEach((n, i) => this.bell(freq(n), t + i * 0.24, 0.05, 2.4, this.sfx, 'celesta'));
    this.noiseBurst(t, 3.4, 800, 5000, 0.08, 1);
  }

  giftReveal() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.stringChord([freq('C3'), freq('G3'), freq('E4'), freq('C5')], t + 0.2, 4.2, 0.026, this.sfx);
    ['C5', 'E5', 'G5', 'C6', 'E6', 'G6', 'C7'].forEach((n, i) => this.bell(freq(n), t + 0.6 + i * 0.16, 0.055, 3, this.sfx, 'celesta'));
  }

  /** The unwrap: a ribbon swish, the lid lifting with a soft breath, then light and a full chord. */
  giftOpen() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.noiseBurst(t, 0.55, 700, 4200, 0.1, 2.2); // satin ribbon sliding loose
    this.noiseBurst(t + 0.18, 0.4, 1200, 5200, 0.06, 2.6);
    this.noiseBurst(t + 0.5, 1.4, 300, 1400, 0.07, 0.8); // the lid lifts: a soft breath of air
    // climax: strings swell and a rising celesta / glass arpeggio as the light escapes
    this.stringChord([freq('C3'), freq('G3'), freq('E4'), freq('B4'), freq('D5')], t + 0.6, 5, 0.03, this.sfx);
    ['G5', 'C6', 'E6', 'G6', 'B6', 'C7', 'E7'].forEach((n, i) => this.bell(freq(n), t + 0.9 + i * 0.13, 0.05, 2.8, this.sfx, 'celesta'));
    this.later(() => this.sparkle(10), 1800);
  }

  // ------------------------------------------------------------------ surprise stages

  /** Parchment unfolding and a wax seal giving way. */
  paper() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.noiseBurst(t, 0.35, 1800, 3800, 0.05, 1.4);
    this.noiseBurst(t + 0.22, 0.28, 2400, 1500, 0.04, 1.6);
    this.bell(freq('E6'), t + 0.4, 0.035, 1.4, this.sfx, 'celesta');
  }

  /**
   * Ratchet ticks of the wheel, scheduled on the audio clock from the same easing the wheel uses,
   * so they slow down exactly as it does. `angleAt(ms)` returns the rotation in degrees.
   */
  wheelSpin(durationMs: number, angleAt: (ms: number) => number, pegEvery = 30) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t0 = ctx.currentTime + 0.02;
    this.noiseBurst(t0, 0.5, 500, 2400, 0.06, 0.9); // the push
    let lastPeg = 0;
    let lastTickAt = -1;
    for (let ms = 0; ms <= durationMs; ms += 8) {
      const peg = Math.floor(angleAt(ms) / pegEvery);
      if (peg === lastPeg) continue;
      lastPeg = peg;
      if (ms - lastTickAt < 28) continue; // at full speed the ticks blur into a purr
      lastTickAt = ms;
      const when = t0 + ms / 1000;
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = 1900;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(0.03, when + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, when + 0.035);
      o.connect(g).connect(this.sfx);
      o.start(when);
      o.stop(when + 0.04);
    }
  }

  /** Santa's Magic Spin released: a quick rising glass sweep over a warm chord (short, no boom). */
  wheelRelease() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.stringChord([freq('G3'), freq('D4'), freq('B4')], t, 1.4, 0.022, this.sfx);
    ['G5', 'B5', 'D6', 'G6', 'B6'].forEach((n, i) => this.bell(freq(n), t + i * 0.045, 0.03, 0.9, this.sfx, 'glass'));
  }

  /** The hand is confirmed at the wheel: one soft chime. */
  wheelArmed() {
    const ctx = this.ctx;
    if (!ctx) return;
    this.bell(freq('E6'), ctx.currentTime, 0.03, 1.1, this.sfx, 'celesta');
  }

  /** A riddle is about to be read: one soft, low notification bell. */
  riddleBell() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.bell(freq('A5'), t, 0.045, 2.4, this.sfx, 'glass');
    this.bell(freq('E6'), t + 0.16, 0.025, 1.8, this.sfx, 'glass');
  }

  /** "That's right!": a warm rising third and a sparkle. */
  riddleRight() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.bell(freq('C6'), t, 0.05, 1.6, this.sfx, 'celesta');
    this.bell(freq('E6'), t + 0.12, 0.05, 1.6, this.sfx, 'celesta');
    this.bell(freq('G6'), t + 0.24, 0.045, 2.0, this.sfx, 'celesta');
    this.later(() => this.sparkle(4), 380);
  }

  /** "Not quite": two soft falling notes, kind rather than a buzzer. */
  riddleWrong() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.bell(freq('E5'), t, 0.035, 0.9, this.sfx, 'celesta');
    this.bell(freq('C5'), t + 0.16, 0.035, 1.1, this.sfx, 'celesta');
  }

  /** The wheel stops: a clear bell and a little shimmer. */
  wheelWin() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.bell(freq('G5'), t, 0.07, 2.2, this.sfx, 'glass');
    this.bell(freq('D6'), t + 0.12, 0.05, 2.0, this.sfx, 'glass');
    ['G6', 'B6', 'D7'].forEach((n, i) => this.bell(freq(n), t + 0.3 + i * 0.09, 0.03, 1.2, this.sfx, 'celesta'));
  }

  /** A cheeky "wah-wah" and a jingle for the troll reveal: short and soft, not a meme horn. */
  trollSting() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + 0.05;
    const notes = [freq('G3'), freq('F#3'), freq('F3'), freq('E3')];
    notes.forEach((f, i) => {
      const when = t + i * 0.32;
      const len = i === notes.length - 1 ? 0.9 : 0.28;
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(f, when);
      if (i === notes.length - 1) o.frequency.linearRampToValueAtTime(f * 0.94, when + len);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.Q.value = 6;
      // the "wah": the filter opens and closes on every note
      lp.frequency.setValueAtTime(300, when);
      lp.frequency.linearRampToValueAtTime(1500, when + len * 0.35);
      lp.frequency.linearRampToValueAtTime(380, when + len);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, when);
      g.gain.exponentialRampToValueAtTime(0.06, when + 0.03);
      g.gain.setValueAtTime(0.06, when + len * 0.7);
      g.gain.exponentialRampToValueAtTime(0.0001, when + len);
      o.connect(lp).connect(g).connect(this.sfx);
      o.start(when);
      o.stop(when + len + 0.05);
    });
    // sleigh-bell shake to close it
    for (let i = 0; i < 7; i++) this.noiseBurst(t + 1.45 + i * 0.05, 0.08, 6500, 8000, 0.03, 3);
    this.bell(freq('C7'), t + 1.5, 0.03, 1.2, this.sfx, 'glass');
  }

  /** The final clue appears / the hunt begins: a warm rising chime. */
  clueChime(big = false) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const run = big ? ['C5', 'E5', 'G5', 'C6', 'E6', 'G6', 'C7'] : ['E5', 'G5', 'C6'];
    run.forEach((n, i) => this.bell(freq(n), t + i * 0.11, 0.045, 2.2, this.sfx, 'celesta'));
  }

  dispose() {
    clearInterval(this.timer);
    for (const id of this.timeouts) clearTimeout(id);
    this.timeouts.clear();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.charge = null;
  }
}
