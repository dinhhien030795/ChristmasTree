import type { HandLandmarker, HandLandmarkerResult } from '@mediapipe/tasks-vision';
import { toMirroredSpace, type P3 } from './handFeatures';

/**
 * HandTrackingManager
 * -------------------
 * Owns the camera stream and the MediaPipe Hand Landmarker. Runs its own
 * detection loop (throttled) and publishes landmark frames. Knows nothing
 * about Three.js or the experience state.
 */

export type CameraErrorKind = 'insecure' | 'unsupported' | 'denied' | 'not-found' | 'in-use' | 'model' | 'unknown';

export class CameraError extends Error {
  constructor(
    public kind: CameraErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export interface HandFrame {
  time: number;
  /** Mirrored, aspect-corrected landmarks of the primary hand, or null. */
  landmarks: P3[] | null;
  /** Raw normalized landmarks (for drawing the preview overlay). */
  raw: P3[] | null;
  aspect: number;
}

const BASE = import.meta.env.BASE_URL;
const WASM_PATH = `${BASE}mediapipe/wasm`;
const MODEL_PATH = `${BASE}mediapipe/models/hand_landmarker.task`;

export class HandTrackingManager {
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private landmarker: HandLandmarker | null = null;
  private running = false;
  private rafId = 0;
  private lastDetect = 0;
  private lastVideoTime = -1;
  private listeners = new Set<(f: HandFrame) => void>();
  private consecutiveErrors = 0;
  delegate: 'GPU' | 'CPU' = 'GPU';
  onFailure: ((err: CameraError) => void) | null = null;

  constructor(private detectionFps = 30) {
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
    this.video.setAttribute('playsinline', '');
    this.video.setAttribute('muted', '');
    this.parkVideo();
  }

  /**
   * iOS Safari only decodes frames for a video that is in the document, so the
   * element stays attached (invisible) whenever the preview isn't showing it.
   */
  parkVideo() {
    const v = this.video;
    v.className = 'tracking-video-parked';
    v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.01;pointer-events:none;z-index:-1;';
    if (v.parentElement !== document.body) document.body.appendChild(v);
  }

  onFrame(l: (f: HandFrame) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  get isRunning() {
    return this.running;
  }

  /** Must be called from a user gesture (button click). */
  async start(): Promise<void> {
    if (!window.isSecureContext) {
      throw new CameraError('insecure', 'Camera access needs HTTPS or localhost.');
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new CameraError('unsupported', 'This browser does not support camera access.');
    }

    // Load the model in parallel with the permission prompt.
    const modelPromise = this.createLandmarker();

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: 'user',
          // modest resolution: plenty for landmarks, cheaper on phones
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30, max: 30 },
        },
      });
    } catch (e) {
      modelPromise.then((l) => l?.close()).catch(() => {});
      throw mapGetUserMediaError(e);
    }

    this.parkVideo();
    this.video.srcObject = this.stream;
    try {
      await this.video.play();
    } catch {
      /* autoplay may resolve later; loadeddata handles it */
    }
    await waitForVideo(this.video);

    try {
      this.landmarker = await modelPromise;
    } catch (e) {
      this.stop();
      throw new CameraError('model', `Hand tracking model failed to load: ${(e as Error).message}`);
    }

    this.running = true;
    this.loop();
  }

  private async createLandmarker(): Promise<HandLandmarker> {
    const { FilesetResolver, HandLandmarker } = await import('@mediapipe/tasks-vision');
    const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
    const make = (delegate: 'GPU' | 'CPU') =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_PATH, delegate },
        runningMode: 'VIDEO',
        numHands: 1,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    try {
      const l = await make('GPU');
      this.delegate = 'GPU';
      return l;
    } catch (e) {
      console.warn('[HandTracking] GPU delegate unavailable, falling back to CPU', e);
      this.delegate = 'CPU';
      return make('CPU');
    }
  }

  private loop = () => {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.loop);
    if (document.hidden) return;
    const now = performance.now();
    if (now - this.lastDetect < 1000 / this.detectionFps - 2) return;
    const v = this.video;
    if (v.readyState < 2 || v.videoWidth === 0) return;
    if (v.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = v.currentTime;
    this.lastDetect = now;

    let result: HandLandmarkerResult;
    try {
      result = this.landmarker!.detectForVideo(v, now);
      this.consecutiveErrors = 0;
    } catch (e) {
      if (++this.consecutiveErrors > 30) {
        console.error('[HandTracking] detection keeps failing', e);
        this.stop();
        this.onFailure?.(new CameraError('model', 'Hand tracking stopped working.'));
      }
      return;
    }
    const aspect = v.videoWidth / v.videoHeight;
    const raw = (result.landmarks?.[0] as P3[] | undefined) ?? null;
    const frame: HandFrame = {
      time: now,
      raw,
      landmarks: raw ? toMirroredSpace(raw, aspect) : null,
      aspect,
    };
    for (const l of this.listeners) l(frame);
  };

  setDetectionFps(fps: number) {
    this.detectionFps = fps;
  }

  /** Stops camera tracks and frees MediaPipe resources. Safe to call repeatedly. */
  stop() {
    this.running = false;
    cancelAnimationFrame(this.rafId);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.video.remove();
    try {
      this.landmarker?.close();
    } catch {
      /* ignore */
    }
    this.landmarker = null;
    this.lastVideoTime = -1;
  }
}

function waitForVideo(v: HTMLVideoElement): Promise<void> {
  if (v.readyState >= 2 && v.videoWidth > 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new CameraError('unknown', 'Camera did not start in time.')), 10000);
    v.addEventListener(
      'loadeddata',
      () => {
        clearTimeout(t);
        v.play().catch(() => {});
        resolve();
      },
      { once: true },
    );
  });
}

function mapGetUserMediaError(e: unknown): CameraError {
  const name = (e as DOMException)?.name ?? '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return new CameraError('denied', 'Camera permission was denied.');
    case 'NotFoundError':
    case 'OverconstrainedError':
      return new CameraError('not-found', 'No camera was found on this device.');
    case 'NotReadableError':
    case 'AbortError':
      return new CameraError('in-use', 'The camera is being used by another app.');
    default:
      return new CameraError('unknown', `Camera error: ${(e as Error)?.message ?? name}`);
  }
}
