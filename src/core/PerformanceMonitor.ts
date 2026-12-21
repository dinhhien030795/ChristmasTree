/**
 * PerformanceMonitor
 * ------------------
 * Measures what actually happens on the device (not what the GPU name suggests):
 *  - rendering FPS and frame time (average and 95th percentile)
 *  - hand detection frequency and detectForVideo duration
 *  - tracking latency: camera frame timestamp -> processed by the experience
 *  - gesture recognition latency: pose first seen -> gesture event
 * and turns sustained slowness into quality steps (see `advise`).
 */

export interface PerfSnapshot {
  fps: number;
  frameMs: number;
  frameP95: number;
  detectHz: number;
  detectMs: number;
  trackingLatency: number;
  gestureLatency: number;
  qualityLevel: number;
  pixelRatio: number;
  delegate: string;
}

export type QualityAdvice = 'down' | 'up' | 'hold';

export class PerformanceMonitor {
  private frames: number[] = [];
  private slowWindows = 0;
  private fastWindows = 0;
  snapshot: PerfSnapshot = {
    fps: 60,
    frameMs: 16.7,
    frameP95: 16.7,
    detectHz: 0,
    detectMs: 0,
    trackingLatency: 0,
    gestureLatency: 0,
    qualityLevel: 0,
    pixelRatio: 1,
    delegate: '-',
  };

  constructor(
    private budgetSlowMs: number, // sustained average above this -> step down
    private budgetFastMs: number, // sustained average below this -> may step up
    private windowSize = 60,
  ) {}

  /** Records one rendered frame. Returns true when a measurement window completed. */
  frame(dtMs: number): boolean {
    this.frames.push(dtMs);
    if (this.frames.length < this.windowSize) return false;
    const sorted = [...this.frames].sort((a, b) => a - b);
    const avg = this.frames.reduce((a, b) => a + b, 0) / this.frames.length;
    this.snapshot.frameMs = avg;
    this.snapshot.frameP95 = sorted[Math.floor(sorted.length * 0.95)];
    this.snapshot.fps = 1000 / avg;
    this.frames.length = 0;
    if (avg > this.budgetSlowMs) {
      this.slowWindows++;
      this.fastWindows = 0;
    } else if (avg < this.budgetFastMs) {
      this.fastWindows++;
      this.slowWindows = 0;
    } else {
      this.slowWindows = Math.max(0, this.slowWindows - 1);
      this.fastWindows = 0;
    }
    return true;
  }

  /** Quality advice after a window: step down quickly, step up cautiously. */
  advise(): QualityAdvice {
    if (this.slowWindows >= 2) {
      this.slowWindows = 0;
      return 'down';
    }
    if (this.fastWindows >= 6) {
      this.fastWindows = 0;
      return 'up';
    }
    return 'hold';
  }

  trackingLatency(ms: number) {
    // exponential average: one slow frame shouldn't dominate the readout
    this.snapshot.trackingLatency += (ms - this.snapshot.trackingLatency) * 0.1;
  }

  gestureLatency(ms: number) {
    this.snapshot.gestureLatency = ms;
  }
}
