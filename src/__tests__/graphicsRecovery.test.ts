import { describe, expect, it, vi, afterEach } from 'vitest';
import { CinematicCamera, usableAspect } from '../scene/CinematicCamera';
import { detectQuality, rememberSafeGraphics } from '../core/quality';

describe('camera framing with an unusable window size', () => {
  it('never accepts a zero, infinite or NaN aspect', () => {
    for (const a of [0, -1, NaN, Infinity]) expect(usableAspect(a)).toBeCloseTo(16 / 9);
    expect(usableAspect(2)).toBe(2);
  });

  it('stays finite when the page starts at, or shrinks to, zero size', () => {
    const cam = new CinematicCamera(0, false);
    cam.setState('READY');
    for (let i = 0; i < 60; i++) cam.update(1 / 30, i / 30);
    cam.resize(0);
    for (let i = 0; i < 60; i++) cam.update(1 / 30, 2 + i / 30);
    cam.resize(2);
    for (let i = 0; i < 300; i++) cam.update(1 / 30, 4 + i / 30);
    expect(cam.camera.position.z).toBeGreaterThan(16);
    expect(cam.camera.position.z).toBeLessThan(18);
  });
});

describe('light mode after a lost WebGL context', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stub(search: string) {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    vi.stubGlobal('location', { search });
    vi.stubGlobal('navigator', { userAgent: 'Windows NT 10.0 Chrome', hardwareConcurrency: 8, maxTouchPoints: 0 });
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  }

  it('starts at the detected tier, then light once a loss was remembered', () => {
    stub('');
    expect(detectQuality().tier).toBe('medium');
    rememberSafeGraphics();
    expect(detectQuality().tier).toBe('low');
  });

  it('light mode wins over a forced heavier tier', () => {
    stub('?quality=high');
    expect(detectQuality().tier).toBe('high');
    expect(detectQuality(true).tier).toBe('low');
  });
});
