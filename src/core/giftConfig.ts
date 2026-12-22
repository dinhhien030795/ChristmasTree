/**
 * Gift personalisation: who the gift is for, the message on the card and who it's from.
 *
 * Privacy model
 * - Nothing is uploaded. The sender's text is kept in localStorage on their own device.
 * - A share link carries ONLY the three text fields, base64url-encoded in the URL *fragment*
 *   (`#gift=…`), which browsers never send to the web server.
 * - A photo is never put in a link (too large, and private by default). It stays in memory on
 *   the sender's device; the card can be saved locally as an image instead.
 * - Everything read from a link is validated and length-limited, and rendered as plain text.
 */

export interface GiftText {
  recipient: string;
  message: string;
  sender: string;
}

export interface GiftConfig extends GiftText {
  /** Object URL of a locally chosen, downscaled photo (memory only), or null. */
  photo: string | null;
  /** Where the text came from: the built-in default, the sender's own device, or a share link. */
  source: 'default' | 'local' | 'link';
}

export const LIMITS = { recipient: 40, sender: 40, message: 280 } as const;
/** Longest fragment we create or accept (characters after `#gift=`). */
export const MAX_PAYLOAD = 1500;
const STORAGE_KEY = 'xmas-gift-v1';
const HASH_KEY = 'gift';

export const DEFAULT_MESSAGE = 'May your days be filled with warmth, happiness, and beautiful little moments.';

export function defaultGift(): GiftConfig {
  return { recipient: '', message: '', sender: '', photo: null, source: 'default' };
}

/** Strips control characters, normalises whitespace and enforces the length limit. */
export function cleanField(value: unknown, max: number, multiline = false): string {
  if (typeof value !== 'string') return '';
  let s = value.normalize('NFC').replace(multiline ? /\t/g : /[\t\n\r]/g, ' ');
  // remove control characters (keep newlines in the message), and bidi overrides that could disguise text
  s = s.replace(multiline ? /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g : /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, '');
  if (multiline) s = s.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n');
  else s = s.replace(/\s+/g, ' ');
  s = s.trim();
  // limit by user-perceived characters (code points), never splitting a surrogate pair
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('').trim() : s;
}

export function cleanGiftText(t: Partial<GiftText>): GiftText {
  return {
    recipient: cleanField(t.recipient, LIMITS.recipient),
    message: cleanField(t.message, LIMITS.message, true),
    sender: cleanField(t.sender, LIMITS.sender),
  };
}

export function hasPersonalText(t: GiftText): boolean {
  return !!(t.recipient || t.message || t.sender);
}

// ------------------------------------------------------------------ share link

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/** Encodes the text fields for a share link. Returns null if the result would be too long. */
export function encodeGift(t: GiftText): string | null {
  const c = cleanGiftText(t);
  const payload: Record<string, string | number> = { v: 1 };
  if (c.recipient) payload.r = c.recipient;
  if (c.message) payload.m = c.message;
  if (c.sender) payload.s = c.sender;
  const encoded = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  return encoded.length <= MAX_PAYLOAD ? encoded : null;
}

/** Decodes and validates a share payload. Anything malformed yields null (the default card is used). */
export function decodeGift(encoded: string): GiftText | null {
  if (!encoded || encoded.length > MAX_PAYLOAD) return null;
  const bytes = fromBase64Url(encoded);
  if (!bytes) return null;
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (d.v !== 1) return null;
  const t = cleanGiftText({ recipient: d.r as string, message: d.m as string, sender: d.s as string });
  return hasPersonalText(t) ? t : null;
}

/** Full share URL for the current page (no query string, no other fragment). */
export function shareUrl(t: GiftText, base = location.origin + location.pathname): string | null {
  const enc = encodeGift(t);
  return enc === null ? null : `${base}#${HASH_KEY}=${enc}`;
}

/** Reads `#gift=…` from a URL fragment. */
export function giftFromHash(hash: string): GiftText | null {
  const m = new RegExp(`(?:^#|&)${HASH_KEY}=([^&]*)`).exec(hash);
  return m ? decodeGift(m[1]) : null;
}

// ------------------------------------------------------------------ local storage (sender's device)

export function loadLocalGift(): GiftText | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const t = cleanGiftText(JSON.parse(raw));
    return hasPersonalText(t) ? t : null;
  } catch {
    return null;
  }
}

export function saveLocalGift(t: GiftText) {
  try {
    const c = cleanGiftText(t);
    if (hasPersonalText(c)) localStorage.setItem(STORAGE_KEY, JSON.stringify(c));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage may be unavailable (private mode): personalisation still works for this visit */
  }
}

/** Initial gift for this visit: a share link wins, then the sender's saved text, then the default. */
export function initialGift(hash = location.hash): GiftConfig {
  const fromLink = giftFromHash(hash);
  if (fromLink) return { ...fromLink, photo: null, source: 'link' };
  const local = loadLocalGift();
  if (local) return { ...local, photo: null, source: 'local' };
  return defaultGift();
}

/** The words shown on the card, with the default greeting filling any empty field. */
export function cardText(g: GiftText) {
  return {
    greeting: g.recipient ? `Dear ${g.recipient},` : 'Dear friend,',
    message: g.message || DEFAULT_MESSAGE,
    closing: 'With love,',
    sender: g.sender,
  };
}

// ------------------------------------------------------------------ photo (local only)

/**
 * Downscales a chosen image to at most `maxSide` px (JPEG) entirely in the browser and returns an
 * object URL. The original file is never stored or sent anywhere.
 */
export async function preparePhoto(file: File, maxSide = 1024): Promise<string> {
  if (!/^image\//.test(file.type)) throw new Error('Please choose an image file.');
  if (file.size > 25 * 1024 * 1024) throw new Error('That image is too large (max 25 MB).');
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('This image format is not supported by your browser.');
  });
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.88));
  if (!blob) throw new Error('Could not process the image.');
  return URL.createObjectURL(blob);
}
