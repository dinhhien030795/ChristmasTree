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
      return { icon: 'rotate', text: pointer ? 'Draw a clockwise circle to gather the snow' : 'Rotate your open hand clockwise' };
    case 'FORMING_FAMILY':
      return { text: 'The snow gathers into the people we love…' };
    case 'WAITING_FOR_UPWARD_SWIPE':
      return { icon: 'up', text: pointer ? 'Swipe up to reveal your gift' : 'Swipe your hand upward' };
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
            {ui.phase === 'WAITING_FOR_CLOCKWISE_ROTATION' && <RotationRing exp={exp} />}
            {ui.gesture && ui.phase !== 'COMPLETED' && ui.phase !== 'REVEALING_GIFT' && ui.phase !== 'OPENING_GIFT' && <div className="gesture-chip">{ui.gesture}</div>}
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
  let cls = 'off';
  let text = 'Camera off';
  if (ui.cameraStatus === 'starting') {
    cls = 'starting';
    text = 'Starting camera';
  } else if (ui.cameraStatus === 'live') {
    cls = ui.handPresent ? 'live' : 'searching';
    text = ui.handPresent ? 'Hand tracked' : 'Camera on';
  } else if (ui.cameraStatus === 'unavailable') {
    cls = 'pointer';
    text = 'Touch & mouse mode';
  }
  return (
    <div className={`status-pill ${cls}`}>
      <span className="dot" />
      {text}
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

function RotationRing({ exp }: { exp: Experience }) {
  const arc = useRef<SVGCircleElement>(null);
  const C = 2 * Math.PI * 22;
  useEffect(() => {
    let id = 0;
    const loop = () => {
      if (arc.current) arc.current.style.strokeDashoffset = String(C * (1 - exp.live.rotation));
      id = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(id);
  }, [exp, C]);
  return (
    <svg className="rotation-ring" viewBox="0 0 56 56" aria-hidden>
      <circle cx="28" cy="28" r="22" className="ring-track" />
      <circle cx="28" cy="28" r="22" className="ring-fill" ref={arc} strokeDasharray={C} strokeDashoffset={C} transform="rotate(-90 28 28)" />
      <path d="M28 14 l4 -3 M28 14 l4 3" className="ring-arrow" />
    </svg>
  );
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
