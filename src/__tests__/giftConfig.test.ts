import { describe, expect, it } from 'vitest';
import { cardText, cleanField, decodeGift, DEFAULT_MESSAGE, encodeGift, giftFromHash, LIMITS, MAX_PAYLOAD, shareUrl } from '../core/giftConfig';

describe('gift personalisation: share links', () => {
  it('round-trips names and message, including Vietnamese and emoji', () => {
    const t = { recipient: 'Bà Ngoại', message: 'Chúc mừng Giáng sinh! 🎄\nYêu bà nhiều.', sender: 'Hiển & cả nhà' };
    const enc = encodeGift(t)!;
    expect(enc).toMatch(/^[A-Za-z0-9_-]+$/); // URL-safe, no padding
    expect(decodeGift(enc)).toEqual(t);
  });

  it('puts the data only in the fragment (never sent to the server)', () => {
    const url = shareUrl({ recipient: 'An', message: '', sender: 'Bo' }, 'https://example.com/ChristmasTree/')!;
    expect(url.startsWith('https://example.com/ChristmasTree/#gift=')).toBe(true);
    expect(url).not.toContain('?');
    expect(giftFromHash(new URL(url).hash)).toEqual({ recipient: 'An', message: '', sender: 'Bo' });
  });

  it('enforces field limits so the worst case still fits the payload limit', () => {
    const long = 'ữ'.repeat(500); // 3 bytes per character in UTF-8
    const enc = encodeGift({ recipient: long, message: long, sender: long })!;
    expect(enc).not.toBeNull();
    expect(enc.length).toBeLessThanOrEqual(MAX_PAYLOAD);
    const d = decodeGift(enc)!;
    expect(Array.from(d.recipient)).toHaveLength(LIMITS.recipient);
    expect(Array.from(d.message)).toHaveLength(LIMITS.message);
  });

  it('rejects malformed, oversized or wrong-version payloads', () => {
    expect(decodeGift('')).toBeNull();
    expect(decodeGift('%%%')).toBeNull();
    expect(decodeGift('A'.repeat(MAX_PAYLOAD + 1))).toBeNull();
    const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    expect(decodeGift(b64({ v: 2, r: 'x' }))).toBeNull();
    expect(decodeGift(b64([1, 2]))).toBeNull();
    expect(decodeGift(b64({ v: 1 }))).toBeNull(); // nothing personal -> default card
    expect(decodeGift(b64({ v: 1, r: { evil: true }, m: 42, s: 'Ok' }))).toEqual({ recipient: '', message: '', sender: 'Ok' });
  });

  it('strips control and bidi-override characters, keeps message line breaks', () => {
    expect(cleanField('A\u0000B\u202Ec\tD', 40)).toBe('ABc D');
    expect(cleanField('line1\r\n\n\n\nline2', 280, true)).toBe('line1\n\nline2');
    expect(cleanField('<img src=x onerror=alert(1)>', 40)).toBe('<img src=x onerror=alert(1)>'); // rendered as text, never HTML
  });

  it('fills the card with a beautiful default when fields are empty', () => {
    expect(cardText({ recipient: '', message: '', sender: '' })).toEqual({ greeting: 'Dear friend,', message: DEFAULT_MESSAGE, closing: 'With love,', sender: '' });
    expect(cardText({ recipient: 'Mai', message: 'Hi', sender: 'Tom' }).greeting).toBe('Dear Mai,');
  });
});
