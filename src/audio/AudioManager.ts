/**
 * AudioManager — fully synthesized (Web Audio) so the experience ships with no
 * audio assets: music-box "Silent Night" (public domain) over a soft pad,
 * wind ambience, a charging hum, a cinematic explosion, sparkles and a gift
 * reveal chord. Starts only after a user gesture; nothing depends on it.
 */

const NOTE: Record<string, number> = {};
(() => {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  for (let o = 2; o <= 7; o++) names.forEach((n, i) => (NOTE[`${n}${o}`] = 440 * Math.pow(2, (o - 4) + (i - 9) / 12)));
})();

// Silent Night (Franz Gruber, 1818) — [note, eighths]
const MELODY: [string, number][] = [
  ['G4', 3], ['A4', 1], ['G4', 2], ['E4', 6],
  ['G4', 3], ['A4', 1], ['G4', 2], ['E4', 6],
  ['D5', 4], ['D5', 2], ['B4', 6],
  ['C5', 4], ['C5', 2], ['G4', 6],
  ['A4', 4], ['A4', 2], ['C5', 3], ['B4', 1], ['A4', 2],
  ['G4', 3], ['A4', 1], ['G4', 2], ['E4', 6],
  ['A4', 4], ['A4', 2], ['C5', 3], ['B4', 1], ['A4', 2],
  ['G4', 3], ['A4', 1], ['G4', 2], ['E4', 6],
  ['D5', 4], ['D5', 2], ['F5', 3], ['D5', 1], ['B4', 2],
  ['C5', 6], ['E5', 6],
  ['C5', 3], ['G4', 1], ['E4', 2], ['G4', 3], ['F4', 1], ['D4', 2],
  ['C4', 12],
];
const CHORDS: string[][] = [
  ['C3', 'G3', 'E4'], ['C3', 'G3', 'E4'], ['G2', 'D3', 'B3'], ['C3', 'G3', 'E4'],
  ['F2', 'C3', 'A3'], ['C3', 'G3', 'E4'], ['F2', 'C3', 'A3'], ['C3', 'G3', 'E4'],
  ['G2', 'D3', 'B3'], ['C3', 'G3', 'E4'], ['G2', 'F3', 'B3'], ['C3', 'G3', 'E4'],
];
const EIGHTH = 0.42; // slow, lullaby tempo
const PENTA = ['C6', 'D6', 'E6', 'G6', 'A6', 'C7', 'E6', 'G6'];

export class AudioManager {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private music!: GainNode;
  private sfx!: GainNode;
  private reverb!: ConvolverNode;
  private noise!: AudioBuffer;
  private musicTimer = 0;
  private nextLoopAt = 0;
  private charge: { osc: OscillatorNode; osc2: OscillatorNode; filter: BiquadFilterNode; gain: GainNode } | null = null;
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
    wet.gain.value = 0.65;
    this.reverb.connect(wet).connect(this.master);
    this.music = ctx.createGain();
    this.music.gain.value = 0.32;
    // soften the whole music bus: no harsh highs
    const musicTone = ctx.createBiquadFilter();
    musicTone.type = 'lowpass';
    musicTone.frequency.value = 3200;
    musicTone.Q.value = 0.5;
    this.music.connect(musicTone).connect(this.master);
    this.music.connect(this.reverb);
    this.sfx = ctx.createGain();
    this.sfx.gain.value = 0.8;
    this.sfx.connect(this.master);
    this.sfx.connect(this.reverb);
    this.noise = this.makeNoise(4);
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
    this.startWind();
    this.nextLoopAt = ctx.currentTime + 1.2;
    this.scheduleMusic();
    this.musicTimer = window.setInterval(() => this.scheduleMusic(), 1000);
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  private onVisibility = () => {
    if (!this.ctx) return;
    if (document.hidden) this.ctx.suspend().catch(() => {});
    else this.ctx.resume().catch(() => {});
  };

  setMuted(m: boolean) {
    this.muted = m;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(m ? 0 : 0.9, t, 0.15);
    if (!m) this.ctx.resume().catch(() => {});
  }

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
    g.gain.value = 0.03;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 260;
    lfo.connect(lfoGain).connect(bp.frequency);
    const lfo2 = ctx.createOscillator();
    lfo2.frequency.value = 0.043;
    const lfo2g = ctx.createGain();
    lfo2g.gain.value = 0.015;
    lfo2.connect(lfo2g).connect(g.gain);
    src.connect(bp).connect(g).connect(this.master);
    src.start();
    lfo.start();
    lfo2.start();
  }

  /** Schedules the next loop of the music box ahead of time. */
  private scheduleMusic() {
    const ctx = this.ctx;
    if (!ctx) return;
    if (ctx.currentTime + 3 < this.nextLoopAt) return;
    let t = this.nextLoopAt;
    let eighths = 0;
    for (const [n, d] of MELODY) {
      this.bell(NOTE[n], t, 0.075, 3.0, this.music, true);
      t += d * EIGHTH;
      eighths += d;
    }
    // pad chords: one per 6/8 bar
    const bars = Math.ceil(eighths / 6);
    for (let b = 0; b < bars; b++) {
      const chord = CHORDS[b % CHORDS.length];
      this.pad(chord.map((c) => NOTE[c]), this.nextLoopAt + b * 6 * EIGHTH, 6 * EIGHTH + 0.6);
    }
    this.nextLoopAt = t + 10 * EIGHTH;
  }

  private bell(freq: number, when: number, vol: number, decay: number, dest: AudioNode, soft = false) {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(vol, when + (soft ? 0.018 : 0.006));
    g.gain.exponentialRampToValueAtTime(0.0001, when + decay);
    g.connect(dest);
    // soft = warm celesta-like tone (mostly fundamental); otherwise a brighter glockenspiel
    const partials: [number, number][] = soft
      ? [
          [1, 1],
          [2.0, 0.1],
          [3.0, 0.03],
        ]
      : [
          [1, 1],
          [2.0, 0.22],
          [3.01, 0.08],
          [4.17, 0.03],
        ];
    for (const [m, a] of partials) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = freq * m;
      const og = ctx.createGain();
      og.gain.value = a;
      o.connect(og).connect(g);
      o.start(when);
      o.stop(when + decay + 0.05);
    }
  }

  private pad(freqs: number[], when: number, dur: number) {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(0.03, when + 1.2);
    g.gain.setValueAtTime(0.03, when + dur - 0.6);
    g.gain.linearRampToValueAtTime(0, when + dur + 0.8);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 650;
    lp.connect(g).connect(this.music);
    for (const f of freqs) {
      for (const det of [-4, 4]) {
        const o = ctx.createOscillator();
        o.type = 'sine';
        o.frequency.value = f;
        o.detune.value = det;
        o.connect(lp);
        o.start(when);
        o.stop(when + dur + 0.9);
      }
    }
  }

  // ------------------------------------------------------------------ SFX

  chargeStart() {
    const ctx = this.ctx;
    if (!ctx || this.charge) return;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = 130;
    const osc2 = ctx.createOscillator();
    osc2.type = 'sine';
    osc2.frequency.value = 520;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 200;
    filter.Q.value = 1;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.gain.setTargetAtTime(0.03, ctx.currentTime, 0.3);
    const g2 = ctx.createGain();
    g2.gain.value = 0.25;
    osc.connect(filter);
    osc2.connect(g2).connect(filter);
    filter.connect(gain).connect(this.sfx);
    osc.start();
    osc2.start();
    this.charge = { osc, osc2, filter, gain };
  }

  setCharge(v: number) {
    if (!this.ctx || !this.charge) return;
    const t = this.ctx.currentTime;
    this.charge.filter.frequency.setTargetAtTime(600 + v * 2400, t, 0.1);
    this.charge.osc.frequency.setTargetAtTime(130 + v * 132, t, 0.1); // C3 -> C4
    this.charge.osc2.frequency.setTargetAtTime(523 + v * 523, t, 0.1); // C5 -> C6
    this.charge.gain.gain.setTargetAtTime(0.025 + v * 0.035, t, 0.12);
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

  explosion() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    // noise whoosh
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(3800, t);
    lp.frequency.exponentialRampToValueAtTime(180, t + 2.8);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.4, t + 0.05);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.2);
    src.connect(lp).connect(g).connect(this.sfx);
    src.start(t);
    src.stop(t + 3.3);
    // sub boom
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(95, t);
    o.frequency.exponentialRampToValueAtTime(30, t + 1.6);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, t);
    og.gain.exponentialRampToValueAtTime(0.6, t + 0.03);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 1.8);
    o.connect(og).connect(this.sfx);
    o.start(t);
    o.stop(t + 1.9);
    // glittering tail
    for (let i = 0; i < 26; i++) {
      const n = PENTA[Math.floor(Math.random() * PENTA.length)];
      this.bell(NOTE[n] * (Math.random() < 0.3 ? 0.5 : 1), t + 0.15 + Math.random() * 2.4, 0.03 + Math.random() * 0.03, 1.2, this.sfx);
    }
  }

  sparkle(count = 5) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    for (let i = 0; i < count; i++) {
      const n = PENTA[Math.floor(Math.random() * PENTA.length)];
      this.bell(NOTE[n], t + i * 0.07 + Math.random() * 0.05, 0.04, 0.9, this.sfx);
    }
  }

  formationChime() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const arp = ['C5', 'E5', 'G5', 'B5', 'D6', 'E6', 'G6', 'B6', 'C7'];
    arp.forEach((n, i) => this.bell(NOTE[n], t + i * 0.28, 0.06, 2.4, this.sfx));
    // reverse swell
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(800, t);
    bp.frequency.exponentialRampToValueAtTime(5000, t + 3);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.12, t + 2.8);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.6);
    src.connect(bp).connect(g).connect(this.sfx);
    src.start(t);
    src.stop(t + 3.7);
  }

  giftReveal() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.pad([NOTE.C3, NOTE.G3, NOTE.E4, NOTE.C4], t + 0.2, 4.5);
    ['C5', 'E5', 'G5', 'C6', 'E6', 'G6', 'C7'].forEach((n, i) => this.bell(NOTE[n], t + 0.6 + i * 0.16, 0.07, 3, this.sfx));
    setTimeout(() => this.sparkle(9), 3200);
  }

  giftOpen() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    // paper rustle: a few short filtered noise bursts
    for (let i = 0; i < 5; i++) {
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2200 + Math.random() * 1800;
      bp.Q.value = 1.2;
      const g = ctx.createGain();
      const st = t + i * 0.09;
      g.gain.setValueAtTime(0.0001, st);
      g.gain.exponentialRampToValueAtTime(0.08, st + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, st + 0.12);
      src.connect(bp).connect(g).connect(this.sfx);
      src.start(st, Math.random() * 2);
      src.stop(st + 0.15);
    }
    // soft pop as the lid comes off
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(320, t + 0.55);
    o.frequency.exponentialRampToValueAtTime(90, t + 0.75);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, t + 0.55);
    og.gain.exponentialRampToValueAtTime(0.25, t + 0.57);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.85);
    o.connect(og).connect(this.sfx);
    o.start(t + 0.55);
    o.stop(t + 0.9);
    // joyful rising bells
    ['G5', 'C6', 'E6', 'G6', 'C7', 'E7'].forEach((n, i) => this.bell(NOTE[n], t + 0.6 + i * 0.12, 0.06, 2.6, this.sfx, true));
    this.pad([NOTE.C3, NOTE.G3, NOTE.E4], t + 0.6, 4);
    setTimeout(() => this.sparkle(10), 1400);
  }

  dispose() {
    clearInterval(this.musicTimer);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.charge = null;
  }
}
