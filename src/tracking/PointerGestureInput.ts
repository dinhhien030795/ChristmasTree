import { CircleGestureTracker, SwipeUpDetector } from './gestureDetectors';
import type { GestureEvent } from './GestureRecognizer';

/**
 * Mouse / touch / keyboard fallback that produces the same gesture vocabulary
 * as the hand recognizer, so the full story can be played without a camera:
 *   press & hold       -> fist (charging)
 *   release            -> open palm
 *   drag in a circle   -> clockwise rotation (same circle detector as the hand)
 *   quick upward drag  -> swipe up
 * Keyboard: hold Space to charge, release Space to open, → to rotate, ↑ to swipe.
 */
export class PointerGestureInput {
  held = false;
  rotationProgress = 0;
  /** Last pointer position while pressed, 0..1 of the viewport (for the light trail). */
  readonly screen = { x: 0.5, y: 0.5 };
  private keyRotation = 0;
  // A pointer is precise, so ask for a slightly longer arc than the hand does.
  private circle = new CircleGestureTracker({ targetDeg: 300, minStep: 0.01 });
  private swipe = new SwipeUpDetector({ minDistance: 0.14, palmDistance: 0, minVelocity: 0.5, windowMs: 700, cooldownMs: 1000, maxSlope: 0.8 });
  private pointerId: number | null = null;
  private listeners = new Set<(e: GestureEvent) => void>();
  private rotationArmed = true;
  /** Set by the owner on any pointer activity, to show touch hints. */
  onActivity: (() => void) | null = null;

  constructor(private el: HTMLElement) {
    el.addEventListener('pointerdown', this.down);
    window.addEventListener('pointermove', this.move, { passive: true });
    window.addEventListener('pointerup', this.up);
    window.addEventListener('pointercancel', this.up);
    window.addEventListener('keydown', this.keydown);
    window.addEventListener('keyup', this.keyup);
  }

  on(l: (e: GestureEvent) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private emit(e: GestureEvent) {
    for (const l of this.listeners) l(e);
  }

  private norm(e: PointerEvent) {
    const h = window.innerHeight;
    return { x: e.clientX / h, y: e.clientY / h };
  }

  private down = (e: PointerEvent) => {
    if (this.pointerId !== null) return;
    this.pointerId = e.pointerId;
    this.held = true;
    this.circle.break();
    this.swipe.reset();
    this.screen.x = e.clientX / window.innerWidth;
    this.screen.y = e.clientY / window.innerHeight;
    const p = this.norm(e);
    this.swipe.update(p.x, p.y, e.timeStamp, 0);
    this.emit('fist');
    this.onActivity?.();
  };

  private move = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    const now = e.timeStamp; // event time, robust to busy main-thread frames
    this.screen.x = e.clientX / window.innerWidth;
    this.screen.y = e.clientY / window.innerHeight;
    const p = this.norm(e);
    this.circle.update(p.x, p.y, 0.1, now, true);
    this.updateRotation();
    if (this.swipe.update(p.x, p.y, now, 0)) this.emit('swipeUp');
  };

  private up = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    this.pointerId = null;
    this.held = false;
    this.circle.break();
    this.emit('openPalm');
  };

  private keydown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement)?.closest?.('button, input')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat && !this.held) {
        this.held = true;
        this.emit('fist');
      }
    } else if (e.code === 'ArrowRight') {
      this.keyRotation = Math.min(1, this.keyRotation + 0.2);
      this.updateRotation();
    } else if (e.code === 'ArrowUp') {
      this.emit('swipeUp');
    }
  };

  private keyup = (e: KeyboardEvent) => {
    if (e.code === 'Space' && this.held && this.pointerId === null) {
      this.held = false;
      this.emit('openPalm');
    }
  };

  private updateRotation() {
    this.rotationProgress = Math.max(this.circle.state.progress, this.keyRotation);
    if (this.rotationProgress >= 1 && this.rotationArmed) {
      this.rotationArmed = false;
      this.emit('clockwise');
    }
  }

  get circleState() {
    return this.circle.state;
  }

  resetRotation() {
    this.circle.reset();
    this.keyRotation = 0;
    this.rotationProgress = 0;
    this.rotationArmed = true;
  }

  dispose() {
    this.el.removeEventListener('pointerdown', this.down);
    window.removeEventListener('pointermove', this.move);
    window.removeEventListener('pointerup', this.up);
    window.removeEventListener('pointercancel', this.up);
    window.removeEventListener('keydown', this.keydown);
    window.removeEventListener('keyup', this.keyup);
  }
}
