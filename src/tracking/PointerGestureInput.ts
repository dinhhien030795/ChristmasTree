import { OrbitRotationTracker, SwipeUpDetector } from './gestureDetectors';
import type { GestureEvent } from './GestureRecognizer';

/**
 * Mouse / touch / keyboard fallback that produces the same gesture vocabulary
 * as the hand recognizer, so the full story can be played without a camera:
 *   press & hold       -> fist (charging)
 *   release            -> open palm
 *   drag in a circle   -> clockwise rotation (same orbit detector as the hand)
 *   quick upward drag  -> swipe up
 * Keyboard: hold Space to charge, release Space to open, → to rotate, ↑ to swipe.
 */
export class PointerGestureInput {
  held = false;
  rotationProgress = 0;
  private keyRotation = 0;
  private orbit = new OrbitRotationTracker(320, 0.03, 0.6);
  private swipe = new SwipeUpDetector(0.14, 0.5, 700, 1000);
  private pointerId: number | null = null;
  private lastMoveT = 0;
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
    this.orbit.break();
    this.swipe.reset();
    const p = this.norm(e);
    this.swipe.update(p.x, p.y, e.timeStamp);
    this.lastMoveT = e.timeStamp;
    this.emit('fist');
    this.onActivity?.();
  };

  private move = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    const now = e.timeStamp; // event time, robust to busy main-thread frames
    const dt = this.lastMoveT ? Math.min(0.1, (now - this.lastMoveT) / 1000) : 1 / 60;
    this.lastMoveT = now;
    const p = this.norm(e);
    this.orbit.update(p.x, p.y, now, dt);
    this.updateRotation();
    if (this.swipe.update(p.x, p.y, now)) this.emit('swipeUp');
  };

  private up = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId) return;
    this.pointerId = null;
    this.held = false;
    this.orbit.break();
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
    this.rotationProgress = Math.max(this.orbit.acc.progress, this.keyRotation);
    if (this.rotationProgress >= 1 && this.rotationArmed) {
      this.rotationArmed = false;
      this.emit('clockwise');
    }
  }

  resetRotation() {
    this.orbit.reset();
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
