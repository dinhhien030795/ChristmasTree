/**
 * Device capability detection -> quality tier.
 * The tier drives particle counts, shadow maps, depth of field and the
 * maximum render resolution. Dynamic resolution scaling refines it at runtime.
 */

export type QualityTier = 'low' | 'medium' | 'high';

export interface QualitySettings {
  tier: QualityTier;
  isMobile: boolean;
  reducedMotion: boolean;
  magicParticles: number; // tree -> explosion -> typography particles
  snowflakes: number;
  treeBranches: number;
  forestTrees: number;
  shadows: boolean;
  depthOfField: boolean;
  bloomResolutionScale: number;
  maxPixelRatio: number;
  minPixelRatio: number;
  handDetectionFps: number;
}

function detectGpuName(): string {
  try {
    const c = document.createElement('canvas');
    const gl = (c.getContext('webgl2') || c.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) return 'none';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name.toLowerCase();
  } catch {
    return 'unknown';
  }
}

const SAFE_KEY = 'xmas.safeGraphics';

/** Remembers (for this tab only) that the graphics card gave up, so a reload starts light. */
export function rememberSafeGraphics() {
  try {
    sessionStorage.setItem(SAFE_KEY, '1');
  } catch {
    /* storage blocked: the next load simply starts at the detected tier */
  }
}

function safeGraphicsRemembered(): boolean {
  try {
    return sessionStorage.getItem(SAFE_KEY) === '1';
  } catch {
    return false;
  }
}

/** `safe` picks the lightest tier: used after the browser lost the WebGL context. */
export function detectQuality(safe = safeGraphicsRemembered()): QualitySettings {
  const ua = navigator.userAgent;
  const isMobile =
    /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua)); // iPadOS reports as Mac
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const cores = navigator.hardwareConcurrency || 4;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  const gpu = detectGpuName();
  const weakGpu = /swiftshader|llvmpipe|software|mali-4|adreno \(tm\) [34]\d\d|powervr|intel\(r\) hd graphics [2-5]/.test(gpu);
  const strongGpu = /nvidia|geforce|rtx|radeon rx|apple m\d|apple gpu/.test(gpu);

  let tier: QualityTier;
  if (weakGpu || cores <= 2 || memory <= 2) tier = 'low';
  else if (isMobile) tier = cores >= 8 && memory >= 6 ? 'medium' : 'low';
  else if (strongGpu) tier = 'high'; // integrated laptop GPUs get 'medium'
  else tier = 'medium';

  if (safe) tier = 'low';

  const params = new URLSearchParams(location.search);
  const forced = params.get('quality');
  if (!safe && (forced === 'low' || forced === 'medium' || forced === 'high')) tier = forced;

  const base: Record<QualityTier, Omit<QualitySettings, 'tier' | 'isMobile' | 'reducedMotion'>> = {
    high: {
      magicParticles: 160_000,
      snowflakes: 9_000,
      treeBranches: 1300,
      forestTrees: 200,
      shadows: true,
      depthOfField: false, // opt in with ?dof=1 (expensive full-screen pass)
      bloomResolutionScale: 0.4,
      maxPixelRatio: 1.5,
      minPixelRatio: 0.75,
      handDetectionFps: 24,
    },
    medium: {
      magicParticles: 90_000,
      snowflakes: 5_000,
      treeBranches: 900,
      forestTrees: 140,
      shadows: false,
      depthOfField: false,
      bloomResolutionScale: 0.35,
      maxPixelRatio: 1.25,
      minPixelRatio: 0.65,
      handDetectionFps: 20,
    },
    low: {
      magicParticles: 45_000,
      snowflakes: 2_500,
      treeBranches: 600,
      forestTrees: 90,
      shadows: false,
      depthOfField: false,
      bloomResolutionScale: 0.3,
      maxPixelRatio: 1.0,
      minPixelRatio: 0.55,
      handDetectionFps: 15,
    },
  };

  const s: QualitySettings = { tier, isMobile, reducedMotion, ...base[tier] };
  if (reducedMotion) {
    s.magicParticles = Math.round(s.magicParticles * 0.6);
    s.snowflakes = Math.round(s.snowflakes * 0.5);
    s.depthOfField = false;
  }
  if (params.get('dof') === '1') s.depthOfField = true;
  const forcedCount = Number(params.get('particles'));
  if (forcedCount > 1000) s.magicParticles = Math.min(forcedCount, 2_000_000);
  return s;
}
