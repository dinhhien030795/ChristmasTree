import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Experience, UIState } from '../core/Experience';
import { isWheelHand, riddleOf, type ExperienceState, type RiddleId } from '../core/ExperienceStateManager';
import { EXPECTED } from '../surprise/answers';
import type { WheelStep } from '../surprise/wheelGesture';
import { SONG_TITLE, type SongState } from '../surprise/SongPlayer';
import { SEGMENTS, SPIN_BEZIER } from '../surprise/wheel';
import { useGift } from './GiftCard';
import { Icon } from './icons';

/** Apple Music page Hien gave for the song: offered when the song source has no link of its own. */
export const SONG_LINK = 'https://music.apple.com/vn/album/thank-you-santa-man/6847371550?i=6847371567';

export const FIRST_RIDDLE = ['I wear a crown, but I am no king.', 'I fly through the night without a wing.', 'I work one night a year, when the sleigh bells ring.', 'Who could I be?'];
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
  const wheelStage = isWheelHand(p) || p === 'SPINNING_WHEEL' || p === 'SHOWING_SONG_PRIZE';
  // The layer persists across stages: each new screen starts scrolled to its top (a long card on a
  // phone held sideways must not leave the next screen half-scrolled). The wheel's sub-stages are one screen.
  const layer = useRef<HTMLDivElement>(null);
  const screen = wheelStage ? 'wheel' : (riddleOf(p) ?? p);
  useLayoutEffect(() => {
    if (layer.current) layer.current.scrollTop = 0;
  }, [screen]);
  return (
    <div ref={layer} className={`surprise-layer stage-${p.toLowerCase()}`}>
      <Snowfall />
      {riddleOf(p) === 'first' && <FirstRiddle exp={exp} phase={p} />}
      {wheelStage && <LuckyWheel exp={exp} phase={p} ui={ui} />}
      {p === 'PLAYING_TROLL_SONG' && <SongStage exp={exp} />}
      {p === 'REVEALING_TROLL' && <TrollReveal exp={exp} />}
      {riddleOf(p) === 'final' && <FinalRiddle exp={exp} phase={p} />}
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

/** The riddle's lines; the one Santa is reading is highlighted (and announced to screen readers). */
function Verse({ lines, active = -1 }: { lines: readonly string[]; active?: number }) {
  return (
    <p className={`verse ${active >= 0 ? 'is-reading' : ''}`}>
      {lines.map((l, i) => (
        <span key={i} className={`verse-line ${i === active ? 'is-spoken' : ''}`} style={{ animationDelay: `${0.5 + i * 0.35}s` }} aria-current={i === active ? 'true' : undefined}>
          {l}
        </span>
      ))}
    </p>
  );
}

/** The line being read, or -1 (only while this riddle is being narrated). */
function useSpokenLine(exp: Experience, phase: ExperienceState): number {
  const n = useStore(exp.surprise.riddles.narrator.state);
  return phase.startsWith('READING_') && (n.status === 'speaking' || n.status === 'paused') ? n.line : -1;
}

/** READ ALOUD / PAUSE / RESUME / REPLAY / MUTE VOICE. Hidden where the browser cannot speak. */
function NarrationBar({ exp, phase }: { exp: Experience; phase: ExperienceState }) {
  const r = exp.surprise.riddles;
  const n = useStore(r.narrator.state);
  const solved = useStore(r.ui).verdict === 'right';
  if (n.status === 'unsupported' || solved) return null;
  const reading = phase.startsWith('READING_');
  return (
    <div className="narration-bar" role="group" aria-label="Santa's voice">
      {!reading && (
        <button className="chip-btn" onClick={r.read}>
          <Icon name="sound" /> Read aloud
        </button>
      )}
      {reading && n.status === 'speaking' && (
        <button className="chip-btn" onClick={r.pause}>
          <Icon name="pause" /> Pause
        </button>
      )}
      {reading && n.status === 'paused' && (
        <button className="chip-btn" onClick={r.resume}>
          <Icon name="play" /> Resume
        </button>
      )}
      {reading && (
        <button className="chip-btn" onClick={r.read}>
          <Icon name="replay" /> Replay
        </button>
      )}
      <button className="chip-btn" onClick={r.toggleMute} aria-pressed={n.muted}>
        <Icon name={n.muted ? 'muted' : 'sound'} /> {n.muted ? 'Voice off' : 'Mute voice'}
      </button>
    </div>
  );
}

/**
 * YOUR TURN: answer by voice (only when pressed; one short listen) or by typing. The typed answer
 * is always available, and is opened by itself when voice answers can't be used.
 */
function AnswerPanel({ exp, phase, riddle }: { exp: Experience; phase: ExperienceState; riddle: RiddleId }) {
  const r = exp.surprise.riddles;
  const ui = useStore(r.ui);
  const listen = useStore(r.voice.state);
  const voiceOk = listen.status !== 'unsupported';
  const [typing, setTyping] = useState(!voiceOk);
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const listening = phase.startsWith('LISTENING_');
  const reading = phase.startsWith('READING_');
  useEffect(() => {
    if (listen.status === 'error') setTyping(true);
  }, [listen.status]);
  useEffect(() => {
    if (typing && voiceOk) input.current?.focus({ preventScroll: true });
  }, [typing, voiceOk]);

  if (ui.verdict === 'right') {
    return (
      <div className="answer-result right" role="status" aria-live="assertive">
        <p className="answer-right">That’s right!</p>
        {ui.lastAnswer && <p className="answer-heard">“{ui.lastAnswer}”</p>}
      </div>
    );
  }
  if (reading) {
    return (
      <div className="answer-panel is-reading">
        <button className="quiet-btn" onClick={r.stopReading}>
          Skip to my answer
        </button>
      </div>
    );
  }
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    r.submitTyped(text);
  };
  return (
    <div className="answer-panel">
      <p className="answer-prompt">Your turn — what’s your answer?</p>
      {listening ? (
        <div className="listening" role="status" aria-live="polite">
          <span className="mic-pulse" aria-hidden>
            <Icon name="mic" />
          </span>
          <p className="listening-text">{listen.heard ? `“${listen.heard}”` : 'Listening…'}</p>
          <button className="quiet-btn" onClick={r.stopListening}>
            Stop
          </button>
        </div>
      ) : (
        <div className="answer-actions">
          {voiceOk && (
            <button className="gold-btn" onClick={r.listen}>
              <Icon name="mic" /> Answer by voice
            </button>
          )}
          {voiceOk && !typing && (
            <button className="quiet-btn" onClick={() => setTyping(true)}>
              <Icon name="keyboard" /> Type your answer
            </button>
          )}
        </div>
      )}
      {typing && !listening && (
        <form className="answer-form" onSubmit={submit}>
          <label className="visually-hidden" htmlFor={`answer-${riddle}`}>
            Your answer
          </label>
          <input
            id={`answer-${riddle}`}
            ref={input}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Type your answer"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="send"
            maxLength={80}
          />
          <button className={voiceOk ? 'quiet-btn answer-submit' : 'gold-btn answer-submit'} type="submit">
            Answer
          </button>
        </form>
      )}
      <div className="answer-feedback" aria-live="polite">
        {listen.status === 'error' && listen.error && <p className="answer-error">{listen.error}</p>}
        {ui.verdict === 'wrong' && ui.lastAnswer && <p className="answer-heard">You said “{ui.lastAnswer}”.</p>}
        {ui.message && <p className="answer-hint">{ui.message}</p>}
      </div>
      {voiceOk && !listening && (
        <p className="privacy-note">Your browser turns your voice into text (some browsers use their own online service for this). This page never records or keeps it.</p>
      )}
      {!voiceOk && <p className="privacy-note">Voice answers aren’t available in this browser, so type your answer instead.</p>}
      {!ui.revealed && (
        <button className="link-btn reveal-link" onClick={r.reveal}>
          <Icon name="eye" /> Reveal the answer
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ stage: first riddle

function FirstRiddle({ exp, phase }: { exp: Experience; phase: ExperienceState }) {
  const gift = useGift(exp);
  const r = exp.surprise.riddles;
  const ui = useStore(r.ui);
  const line = useSpokenLine(exp, phase);
  const cont = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    r.setLines('first', FIRST_RIDDLE);
    r.cardShown('first');
  }, [r]);
  useEffect(() => {
    if (ui.revealed) cont.current?.focus({ preventScroll: true });
  }, [ui.revealed]);
  return (
    <Parchment label="A Christmas riddle" className="riddle-first">
      <p className="parchment-eyebrow">{gift.recipient ? `For ${gift.recipient}` : 'A Christmas riddle'}</p>
      <h2 className="parchment-title">Who could I be?</h2>
      <Verse lines={FIRST_RIDDLE} active={line} />
      <NarrationBar exp={exp} phase={phase} />
      {ui.revealed ? (
        <div className="riddle-answer show" aria-live="polite">
          <p>
            <ReindeerHead /> It’s a <strong>{EXPECTED.first}</strong>!
          </p>
          <button className="gold-btn" ref={cont} onClick={exp.surprise.continueRiddle}>
            Continue
          </button>
        </div>
      ) : (
        <AnswerPanel exp={exp} phase={phase} riddle="first" />
      )}
    </Parchment>
  );
}

function ReindeerHead() {
  return (
    <svg className="riddle-emblem" viewBox="0 0 32 32" aria-hidden>
      <g fill="none" stroke="#8a5a2b" strokeWidth="2" strokeLinecap="round">
        <path d="M12 13C8 11 6 8 6 3M8 9 3.5 7M20 13c4-2 6-5 6-10M24 9l4.5-2" />
      </g>
      <path d="M10 15 4 14c0 3 3 5 6 4zM22 15l6-1c0 3-3 5-6 4z" fill="#a8743d" />
      <path d="M16 11c5 0 7 3 7 7 0 5-3 11-7 11s-7-6-7-11c0-4 2-7 7-7z" fill="#a8743d" />
      <circle cx="13" cy="18" r="1.2" fill="#2a1a10" />
      <circle cx="19" cy="18" r="1.2" fill="#2a1a10" />
      <circle cx="16" cy="24.5" r="2.8" fill="#c02a37" />
    </svg>
  );
}

// ------------------------------------------------------------------ stage: lucky wheel

const BULBS = 20;

function LuckyWheel({ exp, phase, ui }: { exp: Experience; phase: ExperienceState; ui: UIState }) {
  const wheel = useStore(exp.surprise.wheel);
  const handStage = isWheelHand(phase);
  const camera = ui.cameraStatus === 'live' && ui.inputMode === 'hand';
  const wrap = useRef<HTMLDivElement>(null);
  // The golden ring follows the gesture through CSS variables written in this component's own
  // rAF while the hand can spin the wheel: no React render per frame.
  useEffect(() => {
    if (!handStage || !camera) return;
    let id = 0;
    const g = exp.surprise.gesture;
    const loop = () => {
      const el = wrap.current;
      if (el) {
        const ring = g.step === 'show' ? g.confirm * 0.25 : g.step === 'armed' ? 0.25 : g.step === 'charging' ? 0.25 + g.charge * 0.75 : 1;
        el.style.setProperty('--ring', ring.toFixed(3));
        el.style.setProperty('--release', g.release.toFixed(3));
      }
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(id);
      wrap.current?.style.removeProperty('--ring');
      wrap.current?.style.removeProperty('--release');
    };
  }, [handStage, camera, exp]);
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
    <div className={`wheel-stage ${spinning ? 'is-spinning' : ''} ${won ? 'is-won' : ''} ${handStage && camera ? 'is-hand' : ''} stage-${phase.toLowerCase()}`}>
      <header className="wheel-header">
        <p className="parchment-eyebrow light">Santa’s</p>
        <h2 className="wheel-title">Lucky Wheel</h2>
      </header>
      <div className="wheel-wrap" ref={wrap}>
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
          {handStage && camera && <circle className="charge-ring" r="214" pathLength="100" transform="rotate(-90)" />}
          <path className="wheel-pointer" d="M0 -186 L-16 -222 Q0 -232 16 -222 Z" fill="url(#gold)" stroke="#7a5a22" strokeWidth="2" />
        </svg>
      </div>

      {!won && (
        <div className="wheel-actions">
          {handStage && camera && <MagicSpinGuide exp={exp} />}
          {handStage && !camera && <CameraOffNote exp={exp} status={ui.cameraStatus} />}
          <button
            className={`${handStage && camera ? 'quiet-btn' : 'gold-btn'} spin-btn`}
            ref={spinRef}
            onClick={exp.surprise.spin}
            disabled={spinning}
            aria-disabled={spinning}
          >
            {spinning ? 'Spinning…' : handStage && camera ? 'Or spin with touch' : 'Spin with touch'}
          </button>
          {!(handStage && camera) && <p className="wheel-note">{spinning ? 'Good luck!' : 'One spin. Whatever it lands on is yours.'}</p>}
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

const STEP_TEXT: Record<WheelStep, { title: string; sub: string }> = {
  show: { title: 'Show your hand', sub: 'Hold an open palm up to the camera.' },
  armed: { title: 'Make a fist to charge', sub: 'Close your hand and keep it closed.' },
  charging: { title: 'Charging your luck…', sub: 'Keep your fist closed until the ring is full.' },
  charged: { title: 'Open your hand to spin', sub: 'Release the magic!' },
  released: { title: 'Here it goes!', sub: '' },
};

/** Santa's Magic Spin guide: the current step, a hand-detected light and the step's ring. */
function MagicSpinGuide({ exp }: { exp: Experience }) {
  const h = useStore(exp.surprise.wheelHand);
  const t = STEP_TEXT[h.step];
  return (
    <div className={`spin-guide step-${h.step}`} role="status" aria-live="polite">
      <span className={`hand-light ${h.present ? 'on' : ''}`} aria-hidden />
      <HandGlyph fist={h.step === 'armed' || h.step === 'charging'} />
      <div className="spin-guide-text">
        <p className="spin-guide-title">{t.title}</p>
        <p className="spin-guide-sub">{h.note ?? (h.present || h.step !== 'show' ? t.sub : 'No hand in view yet.')}</p>
      </div>
      <span className="visually-hidden">{h.present ? 'Hand detected.' : 'No hand detected.'}</span>
    </div>
  );
}

function HandGlyph({ fist }: { fist: boolean }) {
  return (
    <span className="hand-glyph" aria-hidden>
      <Icon name={fist ? 'fist' : 'palm'} />
    </span>
  );
}

/** Without a camera the wheel is spun by touch; the camera can be tried again, never forced. */
function CameraOffNote({ exp, status }: { exp: Experience; status: UIState['cameraStatus'] }) {
  const starting = status === 'starting';
  return (
    <p className="camera-off-note">
      {starting ? 'Starting the camera…' : 'Camera is off, so spin with touch.'}{' '}
      {!starting && (
        <button className="link-btn" onClick={() => void exp.retryCamera()}>
          Use my hand instead
        </button>
      )}
    </p>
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

function FinalRiddle({ exp, phase }: { exp: Experience; phase: ExperienceState }) {
  const [open, setOpen] = useState(false);
  const r = exp.surprise.riddles;
  const ui = useStore(r.ui);
  const line = useSpokenLine(exp, phase);
  const readRef = useAutoFocus<HTMLButtonElement>(600);
  const goRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    r.setLines('final', FINAL_RIDDLE);
    r.cardShown('final');
  }, [open, r]);
  useEffect(() => {
    if (ui.revealed) goRef.current?.focus({ preventScroll: true });
  }, [ui.revealed]);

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
      <Verse lines={FINAL_RIDDLE} active={line} />
      <NarrationBar exp={exp} phase={phase} />
      {ui.revealed ? (
        <div className="clue-extras" aria-live="polite">
          <p className="clue-hint">
            <Icon name="bulb" /> {FINAL_HINT}
          </p>
          <p className="clue-reveal">{FINAL_ANSWER}</p>
          <button className="gold-btn" ref={goRef} onClick={exp.surprise.startHunt}>
            Go find your present
          </button>
        </div>
      ) : (
        <AnswerPanel exp={exp} phase={phase} riddle="final" />
      )}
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
      <ellipse cx="60" cy="104" rx="34" ry="6" fill="#3b2a17" opacity="0.2" />
      <path d="M60 30l32 14v36L60 96 28 80V44z" fill="url(#cube-left)" />
      <path d="M60 30l32 14-32 15-32-15z" fill="url(#cube-top)" />
      <path d="M60 59v37l32-16V44z" fill="#d3cab8" />
      <path d="M60 30l32 14v36L60 96 28 80V44zM28 44l32 15 32-15M60 59v37" stroke="#b9a988" strokeWidth="1.2" strokeLinejoin="round" fill="none" opacity="0.75" />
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
