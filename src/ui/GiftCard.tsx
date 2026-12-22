import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Experience } from '../core/Experience';
import { cardText, cleanField, LIMITS, MAX_PAYLOAD, preparePhoto, shareUrl, type GiftConfig, type GiftText } from '../core/giftConfig';
import { Icon } from './icons';

export function useGift(exp: Experience): GiftConfig {
  return useSyncExternalStore(exp.gift.subscribe, exp.gift.get, exp.gift.get);
}

/** The card itself: used inside the gift reveal and as the live preview while personalising. */
export function CardFace({ gift, preview = false }: { gift: GiftText & { photo: string | null }; preview?: boolean }) {
  const t = cardText(gift);
  return (
    <article className={`card-face ${gift.photo ? 'with-photo' : ''} ${preview ? 'is-preview' : ''}`}>
      {gift.photo && (
        <div className="card-photo">
          <img src={gift.photo} alt="" />
        </div>
      )}
      <div className="card-body">
        <p className="card-eyebrow">Merry Christmas</p>
        <p className="card-greeting">{t.greeting}</p>
        <p className="card-message">{t.message}</p>
        <p className="card-closing">
          {t.closing}
          {t.sender && (
            <>
              <br />
              <span className="card-sender">{t.sender}</span>
            </>
          )}
        </p>
      </div>
    </article>
  );
}

/** Ring that fills while an open palm is held toward the gift (live value, no re-render). */
export function GiftHoldRing({ exp }: { exp: Experience }) {
  const arc = useRef<SVGCircleElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const R = 26;
  const C = 2 * Math.PI * R;
  useEffect(() => {
    let id = 0;
    const loop = () => {
      const v = exp.live.giftHold;
      if (arc.current) arc.current.style.strokeDashoffset = String(C * (1 - v));
      root.current?.classList.toggle('active', v > 0.01);
      id = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(id);
  }, [exp, C]);
  return (
    <div className="gift-hold" ref={root} aria-hidden>
      <svg viewBox="0 0 64 64">
        <circle cx="32" cy="32" r={R} className="ring-track" />
        <circle cx="32" cy="32" r={R} className="ring-fill" ref={arc} strokeDasharray={C} strokeDashoffset={C} transform="rotate(-90 32 32)" />
      </svg>
      <span className="gift-hold-icon">
        <Icon name="palm" />
      </span>
    </div>
  );
}

/**
 * Personalise the gift: recipient, message, sender and an optional photo. Everything stays on this
 * device; skipping keeps the default card.
 */
export function PersonalizeSheet({ exp, onDone }: { exp: Experience; onDone: () => void }) {
  const gift = useGift(exp);
  const [recipient, setRecipient] = useState(gift.recipient);
  const [message, setMessage] = useState(gift.message);
  const [sender, setSender] = useState(gift.sender);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const firstRef = useRef<HTMLInputElement>(null);
  useEffect(() => firstRef.current?.focus(), []);

  const draft = { recipient: cleanField(recipient, LIMITS.recipient), message: cleanField(message, LIMITS.message, true), sender: cleanField(sender, LIMITS.sender), photo: gift.photo };

  const save = () => {
    exp.setGiftText(draft);
    onDone();
  };
  const choosePhoto = async (file: File | undefined) => {
    if (!file) return;
    setPhotoError(null);
    setBusy(true);
    try {
      exp.setGiftPhoto(await preparePhoto(file));
    } catch (e) {
      setPhotoError((e as Error).message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className="sheet personalize" role="dialog" aria-modal="true" aria-labelledby="pz-title">
      <div className="pz-form">
        <h2 id="pz-title">Personalize your gift</h2>
        <p className="sheet-text">Everything is optional. Leave a field empty to keep the default words.</p>
        <Field label="For" value={recipient} onChange={setRecipient} max={LIMITS.recipient} placeholder="Their name" inputRef={firstRef} />
        <Field label="Message" value={message} onChange={setMessage} max={LIMITS.message} placeholder="May your days be filled with warmth…" multiline />
        <Field label="From" value={sender} onChange={setSender} max={LIMITS.sender} placeholder="Your name" />
        <div className="pz-photo">
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void choosePhoto(e.target.files?.[0])} />
          <button className="ghost-btn small" disabled={busy} onClick={() => fileRef.current?.click()}>
            <Icon name="image" /> {busy ? 'Preparing…' : gift.photo ? 'Change photo' : 'Add a photo (optional)'}
          </button>
          {gift.photo && (
            <button className="link-btn quiet" onClick={() => exp.setGiftPhoto(null)}>
              Remove photo
            </button>
          )}
        </div>
        {photoError && <p className="pz-error" role="alert">{photoError}</p>}
        <p className="pz-privacy">
          Nothing is uploaded. Your words are kept only in this browser; a photo stays on this device for this visit and is never put in a
          share link.
        </p>
        <div className="sheet-actions">
          <button className="primary-btn" onClick={save}>
            Save my gift
          </button>
          <button className="ghost-btn" onClick={() => setSharing(true)}>
            <Icon name="share" /> Share as a link
          </button>
          <button className="ghost-btn" onClick={onDone}>
            Skip
          </button>
        </div>
      </div>
      <div className="pz-preview" aria-label="Card preview">
        <CardFace gift={draft} preview />
      </div>
      {sharing && (
        <ShareSheet
          gift={{ ...draft, source: 'local' }}
          onClose={() => {
            exp.setGiftText(draft); // what is shared is what is saved
            setSharing(false);
          }}
        />
      )}
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  max,
  placeholder,
  multiline,
  inputRef,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  max: number;
  placeholder: string;
  multiline?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  const count = Array.from(value).length;
  const set = (v: string) => onChange(Array.from(v).slice(0, max).join(''));
  return (
    <label className="pz-field">
      <span className="pz-label">
        {label}
        <span className={`pz-count ${count > max * 0.9 ? 'near' : ''}`}>
          {count}/{max}
        </span>
      </span>
      {multiline ? (
        <textarea value={value} rows={3} placeholder={placeholder} onChange={(e) => set(e.target.value)} />
      ) : (
        <input ref={inputRef} value={value} placeholder={placeholder} onChange={(e) => set(e.target.value)} autoComplete="off" />
      )}
    </label>
  );
}

/**
 * Share link: only the three text fields go into the link (in the #fragment, never sent to a
 * server). The sender sees exactly what is shared before anything leaves the page.
 */
function ShareSheet({ gift, onClose }: { gift: GiftConfig; onClose: () => void }) {
  const url = shareUrl(gift);
  const [copied, setCopied] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const canShare = typeof navigator.share === 'function';
  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      (document.getElementById('share-url') as HTMLInputElement | null)?.select();
    }
  };
  const share = async () => {
    if (!url) return;
    try {
      await navigator.share({ title: 'A little Christmas magic', text: 'A little Christmas magic, just for you.', url });
    } catch {
      /* cancelled */
    }
  };
  return (
    <div className="share-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet share-sheet" role="dialog" aria-modal="true" aria-labelledby="share-title">
        <h2 id="share-title">Share this gift</h2>
        {url ? (
          <>
            <p className="sheet-text">
              The link carries only the words on the card{gift.recipient || gift.message || gift.sender ? '' : ' (the default greeting)'}. Anyone with
              the link can read them. Nothing is uploaded or stored on a server.
            </p>
            {gift.photo && (
              <p className="pz-privacy share-photo-note">
                <Icon name="image" />
                <span>
                  Your photo is <strong>not</strong> included in the link. To share it, use “Save card” and send the image yourself.
                </span>
              </p>
            )}
            <input id="share-url" className="share-url" readOnly value={url} onFocus={(e) => e.currentTarget.select()} aria-label="Share link" />
            <div className="sheet-actions row">
              {canShare && (
                <button className="primary-btn" onClick={() => void share()}>
                  <Icon name="share" /> Share…
                </button>
              )}
              <button className={canShare ? 'ghost-btn' : 'primary-btn'} onClick={() => void copy()}>
                {copied ? 'Copied ✓' : 'Copy link'}
              </button>
            </div>
          </>
        ) : (
          <p className="pz-error" role="alert">
            This message is too long for a link (limit {MAX_PAYLOAD} encoded characters). Please shorten it, or save the card as an image.
          </p>
        )}
        <button className="link-btn quiet back" ref={closeRef} onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
