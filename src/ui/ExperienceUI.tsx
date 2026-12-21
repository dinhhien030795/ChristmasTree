import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Experience, UIState } from '../core/Experience';
import type { ExperienceState } from '../core/ExperienceStateManager';
import { CameraPreview } from './CameraPreview';
import { Icon } from './icons';

function useUI(exp: Experience): UIState {
  return useSyncExternalStore(exp.ui.subscribe, exp.ui.get, exp.ui.get);
}

const STEPS: { icon: 'fist' | 'palm' | 'rotate' | 'up'; label: string }[] = [
  { icon: 'fist', label: 'Charge' },
  { icon: 'palm', label: 'Release' },
  { icon: 'rotate', label: 'Gather' },
  { icon: 'up', label: 'Reveal' },
];

function instructionFor(phase: ExperienceState, pointer: boolean, giftStep: 'close' | 'open' = 'close'): { icon?: 'fist' | 'palm' | 'rotate' | 'up'; text: string; emphasis?: boolean } | null {
  switch (phase) {
    case 'CAMERA_INITIALIZING':
      return { text: 'Waking up the camera…' };
    case 'READY':
      return { icon: 'fist', text: pointer ? 'Press and hold to charge the magic' : 'Make a fist to charge the magic' };
    case 'CHARGING':
      return { icon: 'fist', text: pointer ? 'Keep holding…' : 'Keep your fist closed…' };
    case 'WAITING_FOR_OPEN_PALM':
      return { icon: 'palm', text: pointer ? 'LET GO TO RELEASE THE MAGIC' : 'OPEN YOUR HAND TO RELEASE THE MAGIC', emphasis: true };
    case 'WAITING_FOR_CLOCKWISE_ROTATION':
      return { icon: 'rotate', text: pointer ? 'Draw a clockwise circle to gather the snow' : 'Draw a small clockwise circle with your open palm' };
    case 'WAITING_FOR_UPWARD_SWIPE':
      return { icon: 'up', text: pointer ? 'Swipe up to reveal your gift' : 'Swipe your open hand upward' };
    case 'WAITING_FOR_GIFT_OPEN':
      if (pointer) return { icon: 'palm', text: 'Tap to unwrap your gift' };
      return giftStep === 'close'
        ? { icon: 'fist', text: 'Close your hand around the gift…' }
        : { icon: 'palm', text: 'NOW OPEN YOUR HAND TO UNWRAP IT', emphasis: true };
    default:
      return null;
  }
}

export function ExperienceUI({ exp }: { exp: Experience }) {
  const ui = useUI(exp);
  const pointerMode = ui.inputMode === 'pointer';
  const inStory = ui.phase !== 'IDLE';
  const instr = instructionFor(ui.phase, pointerMode, ui.giftStep);

  return (
    <div className="ui-layer">
      {!inStory && <IntroScreen exp={exp} loading={ui.loading} />}

      {inStory && (
        <>
          <header className="hud-top">
            <StatusPill ui={ui} />
            {ui.debug && <PerfOverlay exp={exp} />}
            <div className="hud-actions">
              <IconButton label={ui.muted ? 'Unmute sound' : 'Mute sound'} onClick={() => exp.toggleMute()} icon={ui.muted ? 'muted' : 'sound'} />
              {ui.cameraStatus === 'live' && (
                <IconButton label={ui.previewOn ? 'Hide camera preview' : 'Show camera preview'} onClick={() => exp.togglePreview()} icon="camera" active={ui.previewOn} />
              )}
              {ui.phase !== 'CAMERA_INITIALIZING' && ui.phase !== 'READY' && (
                <IconButton label="Replay from the tree" onClick={() => exp.restart()} icon="replay" />
              )}
              <IconButton label="Exit to start screen" onClick={() => exp.exit()} icon="close" />
            </div>
          </header>

          {ui.cameraError && <Notice exp={exp} message={ui.cameraError} />}

          {ui.recognized && (
            <div className="toast" key={ui.recognized} role="status" aria-live="polite">
              <Icon name="spark" /> {ui.recognized}
            </div>
          )}

          <footer className="hud-bottom">
            {instr && (
              <div className={`instruction ${instr.emphasis ? 'emphasis' : ''}`} key={ui.phase + ui.inputMode + ui.giftStep} aria-live="polite">
                {instr.icon && (
                  <span className="instruction-icon">
                    <Icon name={instr.icon} />
                  </span>
                )}
                <span>{instr.text}</span>
              </div>
            )}
            {(ui.phase === 'CHARGING' || ui.phase === 'WAITING_FOR_OPEN_PALM') && <ChargeBar exp={exp} />}
            {ui.phase === 'WAITING_FOR_CLOCKWISE_ROTATION' && <CircleProgress exp={exp} pointer={pointerMode} />}
            {ui.phase === 'WAITING_FOR_UPWARD_SWIPE' && !pointerMode && <SwipeMeter exp={exp} />}
            {showHandFeedback(ui) && <HandFeedback exp={exp} ui={ui} />}
            {pointerMode && ui.gesture && <div className="gesture-chip">{ui.gesture}</div>}
          </footer>

          {ui.previewOn && ui.cameraStatus === 'live' && <CameraPreview exp={exp} />}

          {ui.phase === 'COMPLETED' && <FinalMessage exp={exp} />}
        </>
      )}
    </div>
  );
}

function Notice({ exp, message }: { exp: Experience; message: string }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    setVisible(true);
    const t = setTimeout(() => setVisible(false), 9000);
    return () => clearTimeout(t);
  }, [message]);
  if (!visible) return null;
  return (
    <div className="notice" role="status">
      <span>{message}</span>
      <button className="link-btn" onClick={() => exp.retryCamera()}>
        Try camera again
      </button>
    </div>
  );
}

function IntroScreen({ exp, loading }: { exp: Experience; loading: boolean }) {
  return (
    <div className="intro">
      <div className="intro-inner">
        <p className="eyebrow">An interactive winter tale</p>
        <h1 className="title">
          <span>CHRISTMAS</span> <span>MAGIC</span>
        </h1>
        <p className="subtitle">Make a little magic with your hands.</p>
        <button className="primary-btn" disabled={loading} onClick={() => exp.start()}>
          {loading ? 'Preparing the magic…' : 'START THE MAGIC'}
        </button>
        <ol className="steps" aria-label="How it works">
          {STEPS.map((s) => (
            <li key={s.label}>
              <Icon name={s.icon} />
              <span>{s.label}</span>
            </li>
          ))}
        </ol>
        <p className="privacy">Uses your camera for hand tracking. Video stays on your device. No camera? Touch and mouse work too.</p>
      </div>
    </div>
  );
}

function StatusPill({ ui }: { ui: UIState }) {
  if (ui.cameraStatus === 'unavailable' || ui.cameraStatus === 'off') {
    return (
      <div className="status-pill pointer" role="status">
        <span className="dot" />
        {ui.cameraStatus === 'off' ? 'Camera off' : 'Touch & mouse mode'}
      </div>
    );
  }
  const cam = ui.cameraStatus === 'live' ? 'on' : ui.cameraStatus === 'stalled' ? 'stalled' : 'starting';
  const camText = cam === 'on' ? 'Camera' : cam === 'stalled' ? 'Camera paused' : 'Starting camera';
  const hand = ui.handPresent ? (ui.tracking === 'recovering' ? 'recovering' : 'tracked') : 'searching';
  const handText = hand === 'tracked' ? 'Hand' : hand === 'recovering' ? 'Hand found' : 'Searching';
  return (
    <div className="status-pill duo" role="status" aria-live="polite">
      <span className={`seg cam-${cam}`}>
        <span className="dot" />
        {camText}
      </span>
      {cam === 'on' && (
        <span className={`seg hand-${hand}`}>
          <span className="dot" />
          {handText}
        </span>
      )}
    </div>
  );
}

function showHandFeedback(ui: UIState) {
  if (ui.inputMode !== 'hand' || ui.cameraStatus !== 'live') return false;
  return !['COMPLETED', 'REVEALING_GIFT', 'OPENING_GIFT', 'EXPLODING', 'FORMING_MESSAGE', 'CAMERA_INITIALIZING'].includes(ui.phase);
}

const POSE_LABEL: Record<string, string> = {
  none: 'Show your hand',
  fist: 'Fist',
  open: 'Open palm',
  partial: 'Partly open',
  occluded: 'Hand partly out of view',
};
const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];

/** Live finger extension bars + recognised pose, so people see what the camera sees. */
function HandFeedback({ exp, ui }: { exp: Experience; ui: UIState }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([]);
  useEffect(() => {
    let id = 0;
    const loop = () => {
      const ext = exp.live.extension;
      bars.current.forEach((b, i) => {
        if (!b) return;
        const v = ext[i] ?? 0;
        b.style.transform = `scaleY(${0.15 + 0.85 * v})`;
        b.classList.toggle('on', v > 0.6);
      });
      id = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(id);
  }, [exp]);
  const label = ui.handPresent ? (ui.tracking === 'recovering' ? 'Hand found' : POSE_LABEL[exp.recognizer.snapshot.rawPose] ?? 'Hand') : ui.gesture || POSE_LABEL.none;
  return (
    <div className={`hand-feedback ${ui.handPresent ? 'present' : ''} pose-${ui.pose}`} aria-label={`Recognised: ${label}`}>
      <span className="fingers" aria-hidden>
        {FINGERS.map((f, i) => (
          <span className="finger" key={f} title={f}>
            <span className="finger-fill" ref={(el) => void (bars.current[i] = el)} />
          </span>
        ))}
      </span>
      <span className="pose-label">{label}</span>
    </div>
  );
}

function IconButton({ label, onClick, icon, active }: { label: string; onClick: () => void; icon: Parameters<typeof Icon>[0]['name']; active?: boolean }) {
  return (
    <button className={`icon-btn ${active ? 'active' : ''}`} aria-label={label} title={label} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );
}

/** Reads the live charge value every frame and writes styles directly (no React re-render). */
function ChargeBar({ exp }: { exp: Experience }) {
  const fill = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let id = 0;
    const loop = () => {
      const c = exp.live.charge;
      if (fill.current) fill.current.style.transform = `scaleX(${c})`;
      if (label.current) label.current.textContent = `${Math.round(c * 100)}%`;
      id = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(id);
  }, [exp]);
  return (
    <div className="charge" role="progressbar" aria-label="Magic charge">
      <div className="charge-track">
        <div className="charge-fill" ref={fill} />
      </div>
      <span className="charge-label" ref={label}>
        0%
      </span>
    </div>
  );
}

/**
 * Circular progress for the clockwise gesture: the arc fills in real time, an arrow
 * rides the arc tip, accepted clockwise movement pulses, counter-clockwise warns.
 */
function CircleProgress({ exp, pointer }: { exp: Experience; pointer: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const arc = useRef<SVGCircleElement>(null);
  const tip = useRef<SVGGElement>(null);
  const hint = useRef<HTMLSpanElement>(null);
  const R = 26;
  const C = 2 * Math.PI * R;
  useEffect(() => {
    let id = 0;
    let shown = 0;
    let lastHint = '';
    const loop = () => {
      const L = exp.live;
      shown += (L.rotation - shown) * 0.35; // tiny smoothing for the display only
      if (arc.current) arc.current.style.strokeDashoffset = String(C * (1 - shown));
      if (tip.current) tip.current.setAttribute('transform', `rotate(${shown * 360} 32 32)`);
      const now = performance.now();
      const el = root.current;
      if (el) {
        el.classList.toggle('accepted', now - L.rotationAcceptedAt < 160);
        el.classList.toggle('ccw', L.rotationDir === 'ccw');
        el.classList.toggle('idle', !pointer && !L.rotationTracking);
      }
      let text: string;
      if (L.rotationDir === 'ccw') text = 'Other way — clockwise ↻';
      else if (!pointer && !L.rotationTracking) text = exp.ui.get().handPresent ? 'Open your palm to the camera' : 'Show your open hand';
      else if (shown < 0.05) text = 'Small circle, like stirring';
      else if (shown < 0.95) text = `${Math.round(shown * 100)}%`;
      else text = 'Magic!';
      if (text !== lastHint && hint.current) {
        hint.current.textContent = text;
        lastHint = text;
      }
      id = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(id);
  }, [exp, C, pointer]);
  return (
    <div className="circle-progress" ref={root}>
      <svg viewBox="0 0 64 64" aria-hidden>
        <circle cx="32" cy="32" r={R} className="ring-track" />
        <circle cx="32" cy="32" r={R} className="ring-fill" ref={arc} strokeDasharray={C} strokeDashoffset={C} transform="rotate(-90 32 32)" />
        {/* arrow head at the arc tip, pointing clockwise */}
        <g ref={tip}>
          <path d="M32 6 l-4.5 -3.5 M32 6 l-4.5 3.5" className="ring-arrow" transform="translate(4 0)" />
          <circle cx="32" cy="6" r="2.2" className="ring-dot" />
        </g>
        <path d="M24 32 a8 8 0 1 1 8 8" className="ring-glyph" />
        <path d="M32 40 l-3 -3 M32 40 l-3 3" className="ring-glyph" />
      </svg>
      <span className="circle-hint" ref={hint} aria-live="polite" />
    </div>
  );
}

/** Small upward arrow that fills as the hand starts moving up. */
function SwipeMeter({ exp }: { exp: Experience }) {
  const fill = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let id = 0;
    let shown = 0;
    const loop = () => {
      const v = exp.live.swipe;
      shown = v > shown ? v : shown + (v - shown) * 0.08;
      if (fill.current) fill.current.style.transform = `scaleY(${shown})`;
      id = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(id);
  }, [exp]);
  return (
    <div className="swipe-meter" aria-hidden>
      <span className="swipe-track">
        <span className="swipe-fill" ref={fill} />
      </span>
      <svg viewBox="0 0 24 24" className="swipe-arrow">
        <path d="M12 19V6" />
        <path d="M6 11l6-6 6 6" />
      </svg>
    </div>
  );
}

/** ?debug=1: live performance numbers used by the runtime quality adaptation. */
function PerfOverlay({ exp }: { exp: Experience }) {
  const el = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const t = setInterval(() => {
      const p = exp.live.perf;
      if (!el.current || !p) return;
      el.current.textContent =
        `${p.fps.toFixed(0)} fps · ${p.frameMs.toFixed(1)} ms (p95 ${p.frameP95.toFixed(1)})\n` +
        `detect ${p.detectHz.toFixed(0)} Hz · ${p.detectMs.toFixed(1)} ms · ${p.delegate}\n` +
        `track lat ${p.trackingLatency.toFixed(0)} ms · gesture ${p.gestureLatency.toFixed(0)} ms\n` +
        `quality L${p.qualityLevel} · pr ${p.pixelRatio.toFixed(2)} · ${exp.quality.tier} ${exp.quality.magicParticles / 1000}k`;
    }, 500);
    return () => clearInterval(t);
  }, [exp]);
  return <pre className="perf-overlay" ref={el} />;
}

function FinalMessage({ exp }: { exp: Experience }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), 200);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className={`final ${show ? 'show' : ''}`}>
      <h2 className="sr-only">Merry Christmas &amp; Happy New Year</h2>
      <p className="final-sub">May your world be filled with magic and happiness.</p>
      <div className="final-actions">
        <button className="ghost-btn" onClick={() => exp.restart()}>
          <Icon name="replay" /> Make magic again
        </button>
      </div>
    </div>
  );
}
