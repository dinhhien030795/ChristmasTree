import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Experience, UIState } from '../core/Experience';
import { IS_FAMILY } from '../core/edition';
import { isSurprise, type ExperienceState } from '../core/ExperienceStateManager';
import { CameraPreview } from './CameraPreview';
import { fullscreenSupported, isFullscreen, onFullscreenChange, toggleFullscreen } from './fullscreen';
import { GiftHoldRing, PersonalizeSheet, useGift } from './GiftCard';
import { SurpriseLayer } from './Surprise';
import { Icon } from './icons';

function useUI(exp: Experience): UIState {
  return useSyncExternalStore(exp.ui.subscribe, exp.ui.get, exp.ui.get);
}

function instructionFor(phase: ExperienceState, pointer: boolean): { icon?: 'fist' | 'palm' | 'rotate' | 'up'; text: string; emphasis?: boolean } | null {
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
      return pointer ? { icon: 'palm', text: 'Tap to unwrap your gift' } : { icon: 'palm', text: 'Hold your open palm toward the gift' };
    default:
      return null;
  }
}

/** Stages that play on their own: the HUD steps back so nothing distracts from the moment. */
const CINEMATIC: ExperienceState[] = ['EXPLODING', 'FORMING_FAMILY', 'FORMING_MESSAGE', 'REVEALING_GIFT', 'OPENING_GIFT'];

const FRAMING_TEXT: Record<string, string> = {
  close: 'A little farther from the camera',
  far: 'Come a little closer to the camera',
  edge: 'Keep your whole hand in view',
};

export function ExperienceUI({ exp }: { exp: Experience }) {
  const ui = useUI(exp);
  const pointerMode = ui.inputMode === 'pointer';
  const inStory = ui.phase !== 'IDLE';
  const instr = instructionFor(ui.phase, pointerMode);

  return (
    <div className={`ui-layer ${CINEMATIC.includes(ui.phase) ? 'cinematic' : ''} ${isSurprise(ui.phase) ? 'surprise' : ''}`}>
      {!inStory && <IntroScreen exp={exp} ui={ui} />}
      {ui.graphics !== 'ok' && <GraphicsNotice failed={ui.graphics === 'failed'} />}

      {inStory && (
        <>
          <header className="hud-top">
            <StatusPill ui={ui} />
            {ui.debug && <PerfOverlay exp={exp} />}
            <div className="hud-actions">
              <SoundControl exp={exp} ui={ui} />
              {ui.cameraStatus === 'live' && (
                <IconButton label={ui.previewOn ? 'Hide camera preview' : 'Show camera preview'} onClick={() => exp.togglePreview()} icon="camera" active={ui.previewOn} />
              )}
              {(ui.cameraStatus === 'off' || ui.cameraStatus === 'unavailable') && ui.phase !== 'CAMERA_INITIALIZING' && (
                <IconButton label="Use the camera (hand gestures)" onClick={() => void exp.retryCamera()} icon="camera" />
              )}
              <FullscreenButton />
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
              <div className={`instruction ${instr.emphasis ? 'emphasis' : ''}`} key={ui.phase + ui.inputMode} aria-live="polite">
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
            {ui.phase === 'WAITING_FOR_GIFT_OPEN' && !pointerMode && <GiftHoldRing exp={exp} />}
            {ui.phase === 'GREETING' && (
              <button className="primary-btn" onClick={() => exp.restart()}>
                <Icon name="replay" /> Replay the magic
              </button>
            )}
            {ui.framing && ui.inputMode === 'hand' && FRAMING_TEXT[ui.framing] && (
              <div className="framing-hint" role="status" key={ui.framing}>
                {FRAMING_TEXT[ui.framing]}
              </div>
            )}
            {showHandFeedback(ui) && <HandFeedback exp={exp} ui={ui} />}
            {pointerMode && ui.gesture && <div className="gesture-chip">{ui.gesture}</div>}
          </footer>

          {ui.previewOn && ui.cameraStatus === 'live' && <CameraPreview exp={exp} />}

          {!IS_FAMILY && isSurprise(ui.phase) && <SurpriseLayer exp={exp} ui={ui} />}
        </>
      )}
    </div>
  );
}

/** The browser lost the WebGL context: never leave the visitor in front of an empty blue page. */
function GraphicsNotice({ failed }: { failed: boolean }) {
  if (!failed) {
    return (
      <div className="graphics-notice" role="status">
        Bringing the magic back…
      </div>
    );
  }
  return (
    <div className="graphics-notice failed" role="alert">
      <p>Your browser stopped drawing the 3D scene. Close a few heavy tabs, make sure hardware acceleration is on, then reload.</p>
      <button className="primary-btn" onClick={() => location.reload()}>
        <Icon name="replay" /> Reload in light mode
      </button>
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

type IntroStep = 'opening' | 'camera' | 'personalize';

/**
 * The opening: an establishing shot of the village with one line of text, nothing asked of the
 * user yet. The camera is never requested here; "Start" first explains why it is needed and
 * offers touch / mouse instead.
 */
function IntroScreen({ exp, ui }: { exp: Experience; ui: UIState }) {
  const gift = useGift(exp);
  const [step, setStep] = useState<IntroStep>('opening');
  const fromLink = gift.source === 'link';
  return (
    <div className={`intro step-${step}`}>
      <div className="intro-top-actions">
        <SoundControl exp={exp} ui={ui} />
        <FullscreenButton />
      </div>
      {step === 'opening' && (
        <div className="opening">
          <div className="opening-message">
            <p className="eyebrow">Christmas Magic</p>
            <h1 className="opening-title">
              <span>A little Christmas magic,</span>{' '}
              <span>
                just for you{gift.recipient ? <>, <em className="name">{gift.recipient}</em></> : null}.
              </span>
            </h1>
            {fromLink && gift.sender && <p className="opening-from">with love from {gift.sender}</p>}
          </div>
          <div className="opening-actions">
            <button className="primary-btn" disabled={ui.loading} onClick={() => setStep('camera')}>
              {ui.loading ? 'Preparing the magic…' : 'Start the Experience'}
            </button>
            {!fromLink && !IS_FAMILY && (
              <button className="link-btn quiet" onClick={() => setStep('personalize')}>
                <Icon name="pen" /> {gift.source === 'local' ? 'Edit your personal gift' : 'Personalize this gift'}
              </button>
            )}
          </div>
        </div>
      )}
      {step === 'camera' && <CameraStep exp={exp} onBack={() => setStep('opening')} />}
      {step === 'personalize' && <PersonalizeSheet exp={exp} onDone={() => setStep('opening')} />}
    </div>
  );
}

/** Why the camera is needed, how to hold the hand, and a no-camera path. */
function CameraStep({ exp, onBack }: { exp: Experience; onBack: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  return (
    <div className="sheet camera-step" role="dialog" aria-modal="true" aria-labelledby="cam-title">
      <HandIllustration />
      <h2 id="cam-title">Conduct the magic with your hand</h2>
      <p className="sheet-text">
        Your camera follows one hand so you can charge, release and gather the magic. The video is processed on this device and is
        never recorded or uploaded.
      </p>
      <ul className="tips">
        <li>Hold your hand about an arm’s length from the screen</li>
        <li>Keep your whole hand in view, with some light on it</li>
      </ul>
      <div className="sheet-actions">
        <button className="primary-btn" ref={first} onClick={() => exp.start()}>
          <Icon name="camera" /> Use my camera
        </button>
        <button className="ghost-btn" onClick={() => exp.startWithoutCamera()}>
          <Icon name="touch" /> Play with touch or mouse
        </button>
      </div>
      <button className="link-btn quiet back" onClick={onBack}>
        <Icon name="back" /> Back
      </button>
    </div>
  );
}

/** A screen with a hand inside a dashed frame at arm's length. */
function HandIllustration() {
  return (
    <svg className="hand-illustration" viewBox="0 0 220 120" aria-hidden>
      <rect x="54" y="6" width="112" height="76" rx="8" className="hi-screen" />
      <rect x="64" y="14" width="92" height="60" rx="4" className="hi-frame" />
      <g transform="translate(92 22) scale(1.5)" className="hi-hand">
        <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V12" />
        <path d="M11 11.5V4a1.5 1.5 0 0 1 3 0v7.5" />
        <path d="M14 11.5V5.5a1.5 1.5 0 0 1 3 0V13" />
        <path d="M17 12.5V9a1.5 1.5 0 0 1 3 0v5a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-2.7L4.3 14.6a1.5 1.5 0 0 1 2.4-1.8L8 14.5" />
      </g>
      <path d="M96 82 l-6 14 h40 l-6 -14" className="hi-screen" />
      <path d="M30 108 H190" className="hi-arrow" />
      <path d="M30 108 l7 -4 M30 108 l7 4 M190 108 l-7 -4 M190 108 l-7 4" className="hi-arrow" />
      <text x="110" y="104" textAnchor="middle" className="hi-label">
        about an arm’s length
      </text>
    </svg>
  );
}

function FullscreenButton() {
  const [fs, setFs] = useState(isFullscreen());
  useEffect(() => onFullscreenChange(() => setFs(isFullscreen())), []);
  if (!fullscreenSupported()) return null;
  return <IconButton label={fs ? 'Exit full screen' : 'Full screen'} onClick={() => void toggleFullscreen()} icon={fs ? 'shrink' : 'expand'} />;
}

/** Sound: on/off plus independent music and effects volumes, in a small popover. */
function SoundControl({ exp, ui }: { exp: Experience; ui: UIState }) {
  const [open, setOpen] = useState(false);
  const [vol, setVol] = useState(exp.audio.volumes);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const set = (kind: 'music' | 'sfx', v: number) => {
    exp.setVolume(kind, v);
    setVol({ ...exp.audio.volumes });
  };
  return (
    <div className="sound-control" ref={root}>
      <IconButton label="Sound settings" onClick={() => setOpen(!open)} icon={ui.muted ? 'muted' : 'sound'} active={!ui.muted} />
      {open && (
        <div className="sound-pop" role="dialog" aria-label="Sound">
          <button className={`sound-toggle ${ui.muted ? '' : 'on'}`} onClick={() => exp.toggleMute()} aria-pressed={!ui.muted}>
            <Icon name={ui.muted ? 'muted' : 'sound'} /> {ui.muted ? 'Sound off' : 'Sound on'}
          </button>
          <label className="vol">
            <span>Music</span>
            <input type="range" min={0} max={1} step={0.05} value={vol.music} disabled={ui.muted} onChange={(e) => set('music', Number(e.target.value))} />
          </label>
          <label className="vol">
            <span>Effects</span>
            <input type="range" min={0} max={1} step={0.05} value={vol.sfx} disabled={ui.muted} onChange={(e) => set('sfx', Number(e.target.value))} />
          </label>
        </div>
      )}
    </div>
  );
}

function StatusPill({ ui }: { ui: UIState }) {
  if (ui.cameraStatus === 'unavailable' || ui.cameraStatus === 'off') {
    return (
      <div className="status-pill pointer" role="status">
        <span className="dot" />
        {ui.cameraStatus === 'off' ? 'Touch & mouse' : 'Touch & mouse mode'}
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
  if (isSurprise(ui.phase)) return false;
  return !['REVEALING_GIFT', 'OPENING_GIFT', 'EXPLODING', 'FORMING_MESSAGE', 'CAMERA_INITIALIZING'].includes(ui.phase);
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
        `quality L${p.qualityLevel} · pr ${p.pixelRatio.toFixed(2)} · ${exp.quality.tier} ${exp.quality.magicParticles / 1000}k\n` +
        `picture ${exp.scene.pictureStatus}\n${exp.scene.gpuName.slice(0, 60)}`;
    }, 500);
    return () => clearInterval(t);
  }, [exp]);
  return <pre className="perf-overlay" ref={el} />;
}
