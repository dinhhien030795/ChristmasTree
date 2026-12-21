import type { HandLandmarker, HandLandmarkerResult } from '@mediapipe/tasks-vision';
import { toMirroredSpace, type P3 } from './handFeatures';

/**
 * HandTrackingManager
 * -------------------
 * Owns the camera stream and the MediaPipe Hand Landmarker. Runs its own
 * detection loop (throttled) and publishes landmark frames. Knows nothing
 * about Three.js or the experience state. Frames never leave the device.
 *
 * Lifecycle guarantees:
 *  - only one start() is in flight; stop() during start() cancels it
 *  - every failure path stops the MediaStream tracks and closes the model
 *  - video playback and model creation have timeouts
 *  - GPU delegate failure falls back to CPU, at init and at runtime
 *  - a camera that ends (unplugged, permission revoked) or stalls is reported
 */

export type CameraErrorKind = 'insecure' | 'unsupported' | 'denied' | 'not-found' | 'in-use' | 'model' | 'timeout' | 'ended' | 'unknown';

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
  /** Handedness classification score of the detection (0..1), 1 when unknown. */
  confidence: number;
  aspect: number;
}

export interface TrackingStats {
  delegate: 'GPU' | 'CPU';
  detectHz: number; // detections actually run per second
  detectMs: number; // average detectForVideo duration
  stalled: boolean; // camera stopped delivering new frames
}

export type TrackingStatus = 'live' | 'stalled';

const BASE = import.meta.env.BASE_URL;
const WASM_PATH = `${BASE}mediapipe/wasm`;
const MODEL_PATH = `${BASE}mediapipe/models/hand_landmarker.task`;
const VIDEO_TIMEOUT_MS = 8000;
const MODEL_TIMEOUT_MS = 25000;
const STALL_MS = 2000;
const SLOW_GPU_MS = 120;

class Cancelled extends Error {}

export class HandTrackingManager {
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private landmarker: HandLandmarker | null = null;
  private running = false;
  private rafId = 0;
  private lastDetect = 0;
  private lastVideoTime = -1;
  private lastNewFrameAt = 0;
  private listeners = new Set<(f: HandFrame) => void>();
  private consecutiveErrors = 0;
  private generation = 0;
  private startPromise: Promise<void> | null = null;
  private switchingDelegate = false;
  private detectCount = 0;
  private detectMsSum = 0;
  private statsWindowStart = 0;
  private slowGpuWindows = 0;
  delegate: 'GPU' | 'CPU' = 'GPU';
  stats: TrackingStats = { delegate: 'GPU', detectHz: 0, detectMs: 0, stalled: false };
  onFailure: ((err: CameraError) => void) | null = null;
  onStatus: ((s: TrackingStatus) => void) | null = null;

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

  /** Must be called from a user gesture (button click). Repeated calls share one start. */
  start(): Promise<void> {
    if (this.running) return Promise.resolve();
    if (!this.startPromise) {
      this.startPromise = this.doStart().finally(() => {
        this.startPromise = null;
      });
    }
    return this.startPromise;
  }

  private async doStart(): Promise<void> {
    if (!window.isSecureContext) {
      throw new CameraError('insecure', 'Camera access needs HTTPS or localhost.');
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new CameraError('unsupported', 'This browser does not support camera access.');
    }
    const gen = ++this.generation;
    const check = () => {
      if (gen !== this.generation) throw new Cancelled();
    };

    // Load the model in parallel with the permission prompt. ?delegate=cpu forces the CPU path.
    const prefer = new URLSearchParams(location.search).get('delegate') === 'cpu' ? 'CPU' : 'GPU';
    const modelPromise = withTimeout(this.createLandmarker(prefer), MODEL_TIMEOUT_MS, () => new CameraError('model', 'Hand tracking model took too long to load.'));
    modelPromise.catch(() => {}); // handled below; avoid unhandled rejection if we bail early
    let stream: MediaStream | null = null;
    let landmarker: HandLandmarker | null = null;

    try {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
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
        throw mapGetUserMediaError(e);
      }
      check();

      this.parkVideo();
      this.video.srcObject = stream;
      this.video.play().catch(() => {
        /* autoplay may resolve later; waitForVideo handles it */
      });
      await waitForVideo(this.video, VIDEO_TIMEOUT_MS);
      check();

      try {
        landmarker = await modelPromise;
      } catch (e) {
        throw e instanceof CameraError ? e : new CameraError('model', `Hand tracking model failed to load: ${(e as Error).message}`);
      }
      check();
    } catch (e) {
      // Every failure path releases what it acquired.
      stream?.getTracks().forEach((t) => t.stop());
      if (this.video.srcObject === stream) this.video.srcObject = null;
      if (landmarker) safeClose(landmarker);
      else modelPromise.then(safeClose, () => {});
      if (e instanceof Cancelled) return;
      throw e;
    }

    this.stream = stream;
    this.landmarker = landmarker;
    for (const t of stream.getVideoTracks()) {
      t.addEventListener('ended', this.onTrackEnded);
    }
    this.running = true;
    this.consecutiveErrors = 0;
    this.lastNewFrameAt = performance.now();
    this.statsWindowStart = performance.now();
    this.stats = { delegate: this.delegate, detectHz: 0, detectMs: 0, stalled: false };
    this.loop();
  }

  private onTrackEnded = () => {
    if (!this.running) return;
    console.warn('[HandTracking] camera track ended');
    this.stop();
    this.onFailure?.(new CameraError('ended', 'The camera was disconnected.'));
  };

  private async createLandmarker(prefer: 'GPU' | 'CPU' = 'GPU'): Promise<HandLandmarker> {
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
    if (prefer === 'GPU') {
      try {
        const l = await make('GPU');
        this.delegate = 'GPU';
        return l;
      } catch (e) {
        console.warn('[HandTracking] GPU delegate unavailable, falling back to CPU', e);
      }
    }
    this.delegate = 'CPU';
    return make('CPU');
  }

  /** Runtime GPU failure (context lost, driver issue): rebuild the landmarker on the CPU once. */
  private async fallbackToCpu() {
    if (this.switchingDelegate) return;
    this.switchingDelegate = true;
    const gen = this.generation;
    try {
      safeClose(this.landmarker);
      this.landmarker = null;
      const l = await this.createLandmarker('CPU');
      if (gen !== this.generation || !this.running) {
        safeClose(l);
        return;
      }
      this.landmarker = l;
      this.consecutiveErrors = 0;
      this.slowGpuWindows = 0;
      this.stats.delegate = 'CPU';
      console.warn('[HandTracking] switched to CPU delegate after GPU errors');
    } catch (e) {
      console.error('[HandTracking] CPU fallback failed', e);
      this.stop();
      this.onFailure?.(new CameraError('model', 'Hand tracking stopped working.'));
    } finally {
      this.switchingDelegate = false;
    }
  }

  private loop = () => {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.loop);
    if (document.hidden || !this.landmarker) return;
    const now = performance.now();
    if (now - this.lastDetect < 1000 / this.detectionFps - 2) return;
    const v = this.video;
    if (v.readyState < 2 || v.videoWidth === 0 || v.currentTime === this.lastVideoTime) {
      // camera stopped delivering frames: report and try to resume playback
      if (now - this.lastNewFrameAt > STALL_MS && !this.stats.stalled) {
        this.stats.stalled = true;
        this.onStatus?.('stalled');
        v.play().catch(() => {});
      }
      return;
    }
    this.lastVideoTime = v.currentTime;
    this.lastNewFrameAt = now;
    if (this.stats.stalled) {
      this.stats.stalled = false;
      this.onStatus?.('live');
    }
    this.lastDetect = now;

    let result: HandLandmarkerResult;
    const t0 = performance.now();
    try {
      result = this.landmarker.detectForVideo(v, now);
      this.consecutiveErrors = 0;
    } catch (e) {
      this.consecutiveErrors++;
      if (this.delegate === 'GPU' && this.consecutiveErrors > 8) void this.fallbackToCpu();
      else if (this.consecutiveErrors > 30) {
        console.error('[HandTracking] detection keeps failing', e);
        this.stop();
        this.onFailure?.(new CameraError('model', 'Hand tracking stopped working.'));
      }
      return;
    }
    this.recordStats(now, performance.now() - t0);

    const aspect = v.videoWidth / v.videoHeight;
    const raw = (result.landmarks?.[0] as P3[] | undefined) ?? null;
    const frame: HandFrame = {
      time: now,
      raw,
      landmarks: raw ? toMirroredSpace(raw, aspect) : null,
      confidence: result.handedness?.[0]?.[0]?.score ?? 1,
      aspect,
    };
    for (const l of this.listeners) l(frame);
  };

  private recordStats(now: number, ms: number) {
    this.detectCount++;
    this.detectMsSum += ms;
    const span = now - this.statsWindowStart;
    if (span >= 1000) {
      this.stats.detectHz = (this.detectCount * 1000) / span;
      this.stats.detectMs = this.detectMsSum / this.detectCount;
      // A "GPU" delegate on a software renderer (or a struggling mobile GPU) can take hundreds
      // of ms per frame, which makes gestures impossible. The CPU (XNNPACK) path is far faster
      // there, so switch after two consistently slow seconds.
      if (this.delegate === 'GPU' && this.stats.detectMs > SLOW_GPU_MS) {
        if (++this.slowGpuWindows >= 2) {
          console.warn(`[HandTracking] GPU delegate too slow (${this.stats.detectMs.toFixed(0)} ms/frame), switching to CPU`);
          void this.fallbackToCpu();
        }
      } else this.slowGpuWindows = 0;
      this.detectCount = 0;
      this.detectMsSum = 0;
      this.statsWindowStart = now;
    }
  }

  setDetectionFps(fps: number) {
    this.detectionFps = fps;
  }

  get detectionRate() {
    return this.detectionFps;
  }

  /** Stops camera tracks and frees MediaPipe resources. Safe to call repeatedly, also during start(). */
  stop() {
    this.generation++; // cancels an in-flight start()
    this.running = false;
    cancelAnimationFrame(this.rafId);
    this.stream?.getTracks().forEach((t) => {
      t.removeEventListener('ended', this.onTrackEnded);
      t.stop();
    });
    this.stream = null;
    this.video.srcObject = null;
    this.video.remove();
    safeClose(this.landmarker);
    this.landmarker = null;
    this.lastVideoTime = -1;
    this.stats.stalled = false;
  }
}

function safeClose(l: HandLandmarker | null | undefined) {
  try {
    l?.close();
  } catch {
    /* ignore */
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, err: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(err()), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function waitForVideo(v: HTMLVideoElement, timeoutMs: number): Promise<void> {
  if (v.readyState >= 2 && v.videoWidth > 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(t);
      clearInterval(poll);
      v.removeEventListener('loadeddata', onReady);
      v.removeEventListener('canplay', onReady);
    };
    const onReady = () => {
      if (v.readyState < 2 || v.videoWidth === 0) return;
      done();
      v.play().catch(() => {});
      resolve();
    };
    const t = setTimeout(() => {
      done();
      reject(new CameraError('timeout', 'Camera did not start in time.'));
    }, timeoutMs);
    // Some mobile browsers skip events when autoplay is deferred: poll as well.
    const poll = setInterval(onReady, 250);
    v.addEventListener('loadeddata', onReady);
    v.addEventListener('canplay', onReady);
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
