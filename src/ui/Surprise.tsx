import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Experience, UIState } from '../core/Experience';
import type { ExperienceState } from '../core/ExperienceStateManager';
import { SONG_TITLE, type SongState } from '../surprise/SongPlayer';
import { SEGMENTS, SPIN_BEZIER } from '../surprise/wheel';
import { useGift } from './GiftCard';
import { Icon } from './icons';

/** Apple Music page Hien gave for the song: offered when the song source has no link of its own. */
export const SONG_LINK = 'https://music.apple.com/vn/album/thank-you-santa-man/6847371550?i=6847371567';

export const FIRST_RIDDLE = ['I come once a year, dressed in red and white.', 'I travel the world in one magical night.', 'I leave little surprises under the tree.', 'Who could I be?'];
export const FINAL_RIDDLE = [
  'I’m not dressed in red, nor wrapped in gold,',
  'I’m a little white secret waiting to unfold.',
  'Four equal sides, a tiny square,',
  'A lovely surprise is waiting there.',
  'Find me, and Christmas magic becomes real.',
];
export const FINAL_HINT = 'Small enough to hold in one hand, white as fresh snow, tied with a white ribbon.';
export const FINAL_ANSWER = 'A little white gift box: a perfect cube, wrapped in white paper and a white ribbon.';

function useStore<T extends object>(store: { subscribe: (l: () => void) => () => void; get: () => T }) {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** Focus the stage's main action when it appears (keyboard and screen-reader friendly). */
function useAutoFocus<T extends HTMLElement>(delay = 0) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const id = window.setTimeout(() => ref.current?.focus({ preventScroll: true }), delay);
    return () => clearTimeout(id);
  }, [delay]);
  return ref;
}

/** Everything after the gift: one overlay per stage, keyed by stage so each enters cleanly. */
export function SurpriseLayer({ exp, ui }: { exp: Experience; ui: UIState }) {
  const p = ui.phase;
  const wheelStage = p === 'WAITING_FOR_WHEEL' || p === 'SPINNING_WHEEL' || p === 'SHOWING_SONG_PRIZE';
  return (
    <div className={`surprise-layer stage-${p.toLowerCase()}`}>
      <Snowfall />
      {p === 'SHOWING_FIRST_RIDDLE' && <FirstRiddle exp={exp} />}
      {wheelStage && <LuckyWheel exp={exp} phase={p} />}
      {p === 'PLAYING_TROLL_SONG' && <SongStage exp={exp} />}
      {p === 'REVEALING_TROLL' && <TrollReveal exp={exp} />}
      {p === 'SHOWING_FINAL_RIDDLE' && <FinalRiddle exp={exp} />}
      {p === 'TREASURE_HUNT_READY' && <HuntReady exp={exp} />}
    </div>
  );
}

/** A few slow, soft flakes in front of the backdrop (CSS only; none with reduced motion). */
function Snowfall() {
  return (
    <div className="surprise-snow" aria-hidden>
      {Array.from({ length: 14 }, (_, i) => (
        <span key={i} style={{ left: `${(i * 37) % 100}%`, animationDelay: `${-(i * 1.7) % 11}s`, animationDuration: `${9 + (i % 5) * 1.6}s`, opacity: 0.35 + (i % 4) * 0.12 }} />
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ parchment card

function WaxSeal({ broken = false }: { broken?: boolean }) {
  return (
    <svg className={`wax-seal ${broken ? 'broken' : ''}`} viewBox="0 0 64 64" aria-hidden>
      <defs>
        <radialGradient id="wax" cx="40%" cy="35%" r="70%">
          <stop offset="0" stopColor="#b3283a" />
          <stop offset="0.6" stopColor="#7d1222" />
          <stop offset="1" stopColor="#4d0812" />
        </radialGradient>
      </defs>
      <path
        className="wax-blob"
        d="M32 3c5 0 6 3 10 4s8-1 10 3 0 7 3 10 5 6 3 10-3 6-2 10-2 8-6 9-6 4-10 6-7 0-10 1-6 4-10 2-3-5-7-7-8-2-9-6 1-7-1-10-5-6-3-10 4-5 4-9-2-8 2-10 7 0 10-2 4-6 9-6z"
        fill="url(#wax)"
      />
      <circle cx="32" cy="33" r="16" fill="none" stroke="#5b0b17" strokeWidth="2" opacity="0.7" />
      <path
        d="M32 21v24M21.6 27l20.8 12M21.6 39l20.8-12M32 21l-3 3M32 21l3 3M32 45l-3-3M32 45l3-3"
        stroke="#e4b9a0"
        strokeWidth="1.6"
        strokeLinecap="round"
        opacity="0.75"
      />
    </svg>
  );
}

function Parchment({ children, className = '', seal = true, label }: { children: ReactNode; className?: string; seal?: boolean; label: string }) {
  return (
    <section className={`parchment ${className}`} role="dialog" aria-label={label}>
      <span className="parchment-corner tl" aria-hidden />
      <span className="parchment-corner tr" aria-hidden />
      <span className="parchment-corner bl" aria-hidden />
      <span className="parchment-corner br" aria-hidden />
      {seal && <WaxSeal />}
      {children}
    </section>
  );
}

function Verse({ lines }: { lines: string[] }) {
  return (
    <p className="verse">
      {lines.map((l, i) => (
        <span key={i} className="verse-line" style={{ animationDelay: `${0.5 + i * 0.35}s` }}>
          {l}
        </span>
      ))}
    </p>
  );
}

// ------------------------------------------------------------------ stage: first riddle

function FirstRiddle({ exp }: { exp: Experience }) {
  const gift = useGift(exp);
  const [answer, setAnswer] = useState(false);
  const cont = useAutoFocus<HTMLButtonElement>(1600);
  return (
    <Parchment label="A Christmas riddle" className="riddle-first">
      <p className="parchment-eyebrow">{gift.recipient ? `For ${gift.recipient}` : 'A Christmas riddle'}</p>
      <h2 className="parchment-title">Who could I be?</h2>
      <Verse lines={FIRST_RIDDLE} />
      <div className={`riddle-answer ${answer ? 'show' : ''}`} aria-live="polite">
        {answer && (
          <>
            <SantaHat /> It’s <strong>Santa Claus</strong>!
          </>
        )}
      </div>
      <div className="parchment-actions">
        <button className="gold-btn" ref={cont} onClick={exp.surprise.continueRiddle}>
          Continue
        </button>
        {!answer && (
          <button className="quiet-btn" onClick={() => setAnswer(true)}>
            <Icon name="eye" /> Reveal answer
          </button>
        )}
      </div>
    </Parchment>
  );
}

function SantaHat() {
  return (
    <svg className="santa-hat" viewBox="0 0 32 24" aria-hidden>
      <path d="M4 19c3-9 9-15 17-14 4 .5 6 4 6 9l-3 1c0-3-1-5-3-5-5 0-9 4-12 10z" fill="#a51d2d" />
      <rect x="2" y="17" width="22" height="5" rx="2.5" fill="#f6efe2" />
      <circle cx="26" cy="16" r="3" fill="#f6efe2" />
    </svg>
  );
}

// ------------------------------------------------------------------ stage: lucky wheel

const BULBS = 20;

function LuckyWheel({ exp, phase }: { exp: Experience; phase: ExperienceState }) {
  const wheel = useStore(exp.surprise.wheel);
  const song = useStore(exp.surprise.song.state);
  const spinRef = useAutoFocus<HTMLButtonElement>(300);
  const playRef = useRef<HTMLButtonElement>(null);
  const rotor = useRef<SVGGElement>(null);
  const spinning = phase === 'SPINNING_WHEEL';
  const won = phase === 'SHOWING_SONG_PRIZE';
  const plan = wheel.plan;

  // Start the CSS transition one frame after the plan arrives so the browser sees the change.
  const [rot, setRot] = useState(0);
  useEffect(() => {
    if (!plan) return;
    const id = requestAnimationFrame(() => setRot(plan.rotation));
    return () => cancelAnimationFrame(id);
  }, [plan]);
  useEffect(() => {
    if (won) {
      const id = window.setTimeout(() => playRef.current?.focus({ preventScroll: true }), 1400);
      return () => clearTimeout(id);
    }
  }, [won]);

  const ease = `cubic-bezier(${SPIN_BEZIER.join(',')})`;
  const style = plan ? { transform: `rotate(${rot}deg)`, transition: spinning || won ? `transform ${plan.durationMs}ms ${ease}` : 'none' } : undefined;
  const failed = song.status === 'error';

  return (
    <div className={`wheel-stage ${spinning ? 'is-spinning' : ''} ${won ? 'is-won' : ''}`}>
      <header className="wheel-header">
        <p className="parchment-eyebrow light">Santa’s</p>
        <h2 className="wheel-title">Lucky Wheel</h2>
      </header>
      <div className="wheel-wrap">
        <svg className="wheel" viewBox="-210 -210 420 420" role="img" aria-label={won ? 'The wheel stopped on A Special Song' : 'Santa’s Lucky Wheel: Real Present or A Special Song'}>
          <defs>
            <radialGradient id="seg-present" cx="0" cy="0" r="200" gradientUnits="userSpaceOnUse">
              <stop offset="0.25" stopColor="#9b1d31" />
              <stop offset="1" stopColor="#5e0f1d" />
            </radialGradient>
            <radialGradient id="seg-song" cx="0" cy="0" r="200" gradientUnits="userSpaceOnUse">
              <stop offset="0.25" stopColor="#1f3a6b" />
              <stop offset="1" stopColor="#0d1c3a" />
            </radialGradient>
            <linearGradient id="gold" x1="0" y1="-1" x2="0" y2="1">
              <stop offset="0" stopColor="#f6dfa8" />
              <stop offset="0.5" stopColor="#c99a4b" />
              <stop offset="1" stopColor="#f0d394" />
            </linearGradient>
            <path id="arc-present" d="M -150 0 A 150 150 0 0 1 150 0" />
            <path id="arc-song" d="M 150 0 A 150 150 0 0 1 -150 0" />
          </defs>
          <circle r="204" fill="url(#gold)" />
          <circle r="196" fill="#3a0a12" />
          <g className="wheel-rotor" ref={rotor} style={style}>
            {/* REAL PRESENT: right half (0..180 deg clockwise from the top); A SPECIAL SONG: left half */}
            <path d="M0 0 L0 -190 A190 190 0 0 1 0 190 Z" fill="url(#seg-present)" className={`seg seg-present`} />
            <path d="M0 0 L0 190 A190 190 0 0 1 0 -190 Z" fill="url(#seg-song)" className={`seg seg-song ${won ? 'winner' : ''}`} />
            <path d="M0 -190 V190" stroke="url(#gold)" strokeWidth="4" />
            <g transform="rotate(90)">
              <text className="seg-label">
                <textPath href="#arc-present" startOffset="50%" textAnchor="middle">
                  {SEGMENTS[0].label}
                </textPath>
              </text>
            </g>
            <g transform="rotate(90)">
              <text className="seg-label">
                <textPath href="#arc-song" startOffset="50%" textAnchor="middle">
                  {SEGMENTS[1].label}
                </textPath>
              </text>
            </g>
            <g className="seg-icon" transform="translate(95 0)">
              <rect x="-17" y="-14" width="34" height="28" rx="3" fill="#f2e4c4" />
              <path d="M0 -14v28M-17 -2h34" stroke="#b8862f" strokeWidth="4" />
              <path d="M0 -14c-8-10-16-4-8 0M0 -14c8-10 16-4 8 0" stroke="#e0b25c" strokeWidth="3" fill="none" />
            </g>
            <g className="seg-icon" transform="translate(-95 0)">
              <path d="M-6 12V-12l18-4v24" stroke="#f2d69a" strokeWidth="3.5" fill="none" strokeLinejoin="round" />
              <circle cx="-10" cy="12" r="5.5" fill="#f2d69a" />
              <circle cx="8" cy="8" r="5.5" fill="#f2d69a" />
            </g>
          </g>
          {Array.from({ length: BULBS }, (_, i) => {
            const a = (i / BULBS) * Math.PI * 2;
            return <circle key={i} className={`bulb ${i % 2 ? 'odd' : 'even'}`} cx={Math.sin(a) * 200} cy={-Math.cos(a) * 200} r="5" />;
          })}
          {/* Santa ornament hub */}
          <g className="wheel-hub">
            <circle r="40" fill="url(#gold)" />
            <circle r="34" fill="#a51d2d" />
            <circle cx="0" cy="4" r="17" fill="#f3d2b8" />
            <path d="M-19 4c2 18 36 18 38 0-4 6-10 8-19 8s-15-2-19-8z" fill="#f7f2ea" />
            <path d="M-20 -6c4-16 30-22 38-6l4 -2c-2 8-8 10-14 10z" fill="#c62b3d" />
            <rect x="-22" y="-8" width="42" height="8" rx="4" fill="#f7f2ea" />
            <circle cx="-6" cy="3" r="2" fill="#3a2418" />
            <circle cx="6" cy="3" r="2" fill="#3a2418" />
            <circle cx="22" cy="-12" r="5" fill="#f7f2ea" />
          </g>
          <path className="wheel-pointer" d="M0 -186 L-16 -222 Q0 -232 16 -222 Z" fill="url(#gold)" stroke="#7a5a22" strokeWidth="2" />
        </svg>
      </div>

      {!won && (
        <div className="wheel-actions">
          <button className="gold-btn spin-btn" ref={spinRef} onClick={exp.surprise.spin} disabled={spinning} aria-disabled={spinning}>
            {spinning ? 'Spinning…' : 'Spin'}
          </button>
          <p className="wheel-note">{spinning ? 'Good luck!' : 'One spin. Whatever it lands on is yours.'}</p>
        </div>
      )}

      {won && (
        <div className="prize-card" role="status" aria-live="polite">
          <p className="congrats">Congratulations!</p>
          <p className="prize-line">
            You won <strong>A Special Song</strong>
          </p>
          <p className="prize-sub">
            <Icon name="music" /> “{SONG_TITLE}”
          </p>
          {failed ? (
            <SongFallback exp={exp} message={song.error} />
          ) : (
            <button className="gold-btn" ref={playRef} onClick={exp.surprise.playSong}>
              <Icon name="play" /> Play my prize
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ stage: the song

const fmt = (s: number) => {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

function SongFallback({ exp, message }: { exp: Experience; message: string | null }) {
  const ref = useAutoFocus<HTMLButtonElement>(100);
  const link = exp.surprise.song.link ?? { href: SONG_LINK, label: 'Open on Apple Music' };
  return (
    <div className="song-fallback" role="alert">
      <p>
        {message ?? 'The song could not be played.'} Nothing played, so here is where to hear it, and the surprise continues
        without it.
      </p>
      <div className="parchment-actions">
        <a className="quiet-btn" href={link.href} target="_blank" rel="noopener noreferrer">
          <Icon name="external" /> {link.label}
        </a>
        <button className="gold-btn" ref={ref} onClick={exp.surprise.skipSong}>
          Continue to the reveal
        </button>
      </div>
    </div>
  );
}

function SongStage({ exp }: { exp: Experience }) {
  const s: SongState = useStore(exp.surprise.song.state);
  const [confirm, setConfirm] = useState(false);
  const video = exp.surprise.song.kind === 'youtube';
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const song = exp.surprise.song;
    song.attach(hostRef.current);
    return () => song.attach(null);
  }, [exp]);
  const toggleRef = useAutoFocus<HTMLButtonElement>(50);
  const playing = s.status === 'playing';
  const pct = s.duration > 0 ? Math.min(100, (s.current / s.duration) * 100) : 0;
  useEffect(() => {
    if (!confirm) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setConfirm(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirm]);

  if (s.status === 'error') {
    return (
      <div className="song-stage">
        <div className="player">
          <PlayerTitle />
          <SongFallback exp={exp} message={s.error} />
        </div>
      </div>
    );
  }
  return (
    <div className={`song-stage ${playing ? 'is-playing' : ''}`}>
      <div className="player" role="region" aria-label={`Music player: ${SONG_TITLE}`}>
        <PlayerTitle />
        {video && <div className={`yt-frame ${s.status === 'loading' ? 'is-loading' : ''}`} ref={hostRef} />}
        <div className="player-row">
          <button
            className="player-toggle"
            ref={toggleRef}
            onClick={() => (playing ? exp.surprise.song.pause() : exp.surprise.playSong())}
            aria-label={playing ? 'Pause' : 'Play'}
            disabled={s.status === 'loading' && !playing}
          >
            <Icon name={playing ? 'pause' : 'play'} />
          </button>
          <div className="player-progress">
            <div className="player-bar" role="progressbar" aria-label="Song progress" aria-valuemin={0} aria-valuemax={Math.round(s.duration)} aria-valuenow={Math.round(s.current)}>
              <span style={{ transform: `scaleX(${pct / 100})` }} />
            </div>
            <div className="player-times">
              <span>{fmt(s.current)}</span>
              <span>{s.duration ? fmt(s.duration) : '–:––'}</span>
            </div>
          </div>
          <button className="player-mute" onClick={() => exp.surprise.song.setMuted(!s.muted)} aria-label={s.muted ? 'Unmute song' : 'Mute song'} aria-pressed={s.muted}>
            <Icon name={s.muted ? 'muted' : 'sound'} />
          </button>
        </div>
        <p className="player-status" aria-live="polite">
          {s.status === 'loading' && (video ? 'Loading the video…' : 'Loading the song…')}
          {s.status === 'blocked' && (video ? 'Tap ▶ on the video to start the song.' : 'Your browser paused the start. Tap play to listen.')}
          {s.status === 'paused' && 'Paused.'}
          {playing && 'Listen closely…'}
        </p>
        {!confirm ? (
          <button className="quiet-btn skip" onClick={() => setConfirm(true)}>
            <Icon name="skip" /> Skip
          </button>
        ) : (
          <div className="skip-confirm" role="alertdialog" aria-label="Skip the song?">
            <span>Skip the rest of the song?</span>
            <button className="quiet-btn" onClick={() => setConfirm(false)} autoFocus>
              Keep listening
            </button>
            <button className="gold-btn small" onClick={exp.surprise.skipSong}>
              Yes, skip
            </button>
          </div>
        )}
      </div>
      <div className={`eq ${playing ? 'on' : ''}`} aria-hidden>
        {Array.from({ length: 5 }, (_, i) => (
          <span key={i} style={{ animationDelay: `${i * -0.23}s` }} />
        ))}
      </div>
    </div>
  );
}

function PlayerTitle() {
  return (
    <div className="player-title">
      <span className="player-badge">
        <Icon name="music" />
      </span>
      <div>
        <p className="player-kicker">Your prize</p>
        <p className="player-name">{SONG_TITLE}</p>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ stage: you've been trolled

function TrollReveal({ exp }: { exp: Experience }) {
  const ref = useAutoFocus<HTMLButtonElement>(2200);
  return (
    <div className="troll-stage" role="dialog" aria-label="You've been trolled">
      <Confetti />
      <MischievousSanta />
      <h2 className="troll-title">
        <span>You’ve been</span> <strong>trolled!</strong>
      </h2>
      <p className="troll-sub">To get your real present, you must find it.</p>
      <button className="gold-btn" ref={ref} onClick={exp.surprise.continueToClue}>
        Get my clue
      </button>
    </div>
  );
}

function Confetti() {
  return (
    <div className="confetti" aria-hidden>
      {Array.from({ length: 26 }, (_, i) => (
        <span
          key={i}
          className={`c${i % 4}`}
          style={{ left: `${(i * 41 + 7) % 100}%`, animationDelay: `${(i % 9) * 0.09}s`, animationDuration: `${2.6 + (i % 5) * 0.35}s`, ['--r' as string]: `${(i * 67) % 360}deg` }}
        />
      ))}
    </div>
  );
}

function MischievousSanta() {
  return (
    <svg className="troll-santa" viewBox="0 0 200 200" aria-hidden>
      <defs>
        <radialGradient id="ts-face" cx="45%" cy="40%" r="60%">
          <stop offset="0" stopColor="#f8dcc6" />
          <stop offset="1" stopColor="#e7b896" />
        </radialGradient>
      </defs>
      <g className="ts-hat">
        <path d="M44 80c6-40 40-66 82-60 26 4 40 24 40 52l-14 6c-2-20-10-32-28-32-34 0-58 18-68 40z" fill="#b01e31" />
        <path d="M150 74c12 2 22 12 24 26" stroke="#b01e31" strokeWidth="16" strokeLinecap="round" fill="none" />
        <circle cx="176" cy="104" r="11" fill="#fbf6ee" />
        <rect x="36" y="72" width="128" height="22" rx="11" fill="#fbf6ee" />
      </g>
      <circle cx="100" cy="112" r="38" fill="url(#ts-face)" />
      {/* one raised brow, one squint: up to something */}
      <path d="M74 98q10-10 20-4" stroke="#7a5a3a" strokeWidth="4" strokeLinecap="round" fill="none" />
      <path d="M108 99q10-2 18 4" stroke="#7a5a3a" strokeWidth="4" strokeLinecap="round" fill="none" />
      <circle cx="85" cy="108" r="4" fill="#2f2018" />
      <path className="ts-wink" d="M110 109q7 5 14 0" stroke="#2f2018" strokeWidth="3.5" strokeLinecap="round" fill="none" />
      <circle cx="74" cy="122" r="7" fill="#f2a3a0" opacity="0.55" />
      <circle cx="126" cy="122" r="7" fill="#f2a3a0" opacity="0.55" />
      <path d="M58 124c-6 40 24 66 42 66s48-26 42-66c-10 10-24 14-42 14s-32-4-42-14z" fill="#fbf6ee" />
      <path d="M78 128q22-14 44 0" stroke="#fbf6ee" strokeWidth="12" strokeLinecap="round" fill="none" />
      <path className="ts-grin" d="M86 138q14 12 30-2" stroke="#8a2a2a" strokeWidth="4" strokeLinecap="round" fill="none" />
      <circle cx="100" cy="122" r="6" fill="#e99c8c" />
    </svg>
  );
}

// ------------------------------------------------------------------ stage: the final riddle

function FinalRiddle({ exp }: { exp: Experience }) {
  const [open, setOpen] = useState(false);
  const [hint, setHint] = useState(false);
  const [reveal, setReveal] = useState(false);
  const readRef = useAutoFocus<HTMLButtonElement>(600);
  const goRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) {
      const id = window.setTimeout(() => goRef.current?.focus({ preventScroll: true }), 2400);
      return () => clearTimeout(id);
    }
  }, [open]);

  if (!open) {
    return (
      <div className="envelope-stage">
        <div className="envelope" aria-hidden>
          <span className="env-flap" />
          <WaxSeal />
        </div>
        <p className="envelope-text">A clue, sealed just for you.</p>
        <button className="gold-btn" ref={readRef} onClick={() => setOpen(true)}>
          Read the clue
        </button>
      </div>
    );
  }
  return (
    <Parchment label="The final clue" className="riddle-final" seal={false}>
      <WhiteCube />
      <p className="parchment-eyebrow">The final clue</p>
      <Verse lines={FINAL_RIDDLE} />
      <div className="clue-extras" aria-live="polite">
        {hint && (
          <p className="clue-hint">
            <Icon name="bulb" /> {FINAL_HINT}
          </p>
        )}
        {reveal && <p className="clue-reveal">{FINAL_ANSWER}</p>}
      </div>
      <div className="parchment-actions">
        <button className="gold-btn" ref={goRef} onClick={exp.surprise.startHunt}>
          Go find your present
        </button>
        <div className="clue-helpers">
          {!hint && (
            <button className="quiet-btn" onClick={() => setHint(true)}>
              <Icon name="bulb" /> Hint
            </button>
          )}
          {hint && !reveal && (
            <button className="quiet-btn" onClick={() => setReveal(true)}>
              <Icon name="eye" /> Still stuck? Reveal the clue
            </button>
          )}
        </div>
      </div>
    </Parchment>
  );
}

/** The real present: a small white cube with a white ribbon, and a question mark. */
function WhiteCube({ big = false }: { big?: boolean }) {
  return (
    <svg className={`white-cube ${big ? 'big' : ''}`} viewBox="0 0 120 120" aria-hidden>
      <defs>
        <linearGradient id="cube-top" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#ece6da" />
        </linearGradient>
        <linearGradient id="cube-left" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#e2dccf" />
          <stop offset="1" stopColor="#f4f0e8" />
        </linearGradient>
      </defs>
      <ellipse cx="60" cy="104" rx="34" ry="6" fill="#000" opacity="0.12" />
      <path d="M60 30l32 14v36L60 96 28 80V44z" fill="url(#cube-left)" />
      <path d="M60 30l32 14-32 15-32-15z" fill="url(#cube-top)" />
      <path d="M60 59v37l32-16V44z" fill="#ddd6c8" />
      <path d="M44 37l32 15v38M76 37L44 52v38" stroke="#fbfaf7" strokeWidth="5" fill="none" />
      <path d="M44 37l32 15v38M76 37L44 52v38" stroke="#d8cfbf" strokeWidth="1" fill="none" opacity="0.6" />
      <path d="M60 44c-10-14-24-8-14 0M60 44c10-14 24-8 14 0" stroke="#fbfaf7" strokeWidth="4.5" fill="none" strokeLinecap="round" />
      <path d="M60 44c-10-14-24-8-14 0M60 44c10-14 24-8 14 0" stroke="#d8cfbf" strokeWidth="1" fill="none" />
      <text x="98" y="30" className="cube-q">
        ?
      </text>
      <path className="cube-spark" d="M18 26l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#e9c98c" />
      <path className="cube-spark" d="M100 86l1.5 3.5 3.5 1.5-3.5 1.5-1.5 3.5-1.5-3.5-3.5-1.5 3.5-1.5z" fill="#e9c98c" />
    </svg>
  );
}

// ------------------------------------------------------------------ stage: the hunt is on

function HuntReady({ exp }: { exp: Experience }) {
  const gift = useGift(exp);
  const ref = useAutoFocus<HTMLButtonElement>(1200);
  return (
    <div className="hunt-stage" role="dialog" aria-label="The treasure hunt begins">
      <WhiteCube big />
      <h2 className="hunt-title">The hunt is on!</h2>
      <p className="hunt-sub">Somewhere close by, a little white cube is waiting for you. Look carefully… and happy hunting.</p>
      {(gift.message || gift.sender) && (
        <p className="hunt-note">
          {gift.message && <span className="hunt-note-msg">“{gift.message}”</span>}
          {gift.sender && <span className="hunt-note-from">— {gift.sender}</span>}
        </p>
      )}
      <div className="parchment-actions">
        <button className="quiet-btn" ref={ref} onClick={() => exp.restart()}>
          <Icon name="replay" /> Replay the magic
        </button>
      </div>
    </div>
  );
}
