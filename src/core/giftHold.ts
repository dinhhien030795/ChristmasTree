/**
 * Hold-an-open-palm gesture that unwraps the gift. The palm must be open, seen recently and
 * roughly still for HOLD_MS; moving the hand pauses the progress, closing or losing it lets
 * the progress fall back. Nothing counts until the gift has settled for SETTLE_MS, so the
 * open hand left over from the swipe can't open the gift by accident.
 */
export const GIFT_SETTLE_MS = 700;
export const GIFT_HOLD_MS = 800;
/** Faster than this (palm widths of the screen per second) is "moving", not holding. */
export const GIFT_MAX_PALM_SPEED = 0.55;
const RELEASE_MS = 450;

export class GiftOpenHold {
  progress = 0;
  private speed = 0;
  private lastX = NaN;
  private lastY = NaN;
  private done = false;

  /** Advances by dtMs. Returns true exactly once, when the hold completes. */
  update(dtMs: number, timeInState: number, open: boolean, fresh: boolean, palm: { x: number; y: number } | null): boolean {
    if (this.done) return false;
    if (palm && !Number.isNaN(this.lastX) && dtMs > 0) {
      const v = Math.hypot(palm.x - this.lastX, palm.y - this.lastY) / (dtMs / 1000);
      this.speed += (v - this.speed) * Math.min(1, dtMs / 120);
    }
    if (palm) {
      this.lastX = palm.x;
      this.lastY = palm.y;
    } else {
      this.lastX = this.lastY = NaN;
      this.speed = 0;
    }
    if (timeInState < GIFT_SETTLE_MS) {
      this.progress = 0;
      return false;
    }
    if (open && fresh) {
      if (this.speed < GIFT_MAX_PALM_SPEED) this.progress = Math.min(1, this.progress + dtMs / GIFT_HOLD_MS);
    } else {
      this.progress = Math.max(0, this.progress - dtMs / RELEASE_MS);
    }
    if (this.progress >= 1) {
      this.done = true;
      return true;
    }
    return false;
  }

  reset() {
    this.progress = 0;
    this.speed = 0;
    this.lastX = this.lastY = NaN;
    this.done = false;
  }
}
