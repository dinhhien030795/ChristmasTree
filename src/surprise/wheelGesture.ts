/**
 * Santa's Magic Spin: the hand gesture that spins the Lucky Wheel.
 *
 *   1. SHOW YOUR HAND      a stable open palm for CONFIRM_MS arms the gesture
 *   2. CHARGE YOUR LUCK    a stable fist fills the golden ring over CHARGE_MS;
 *                          letting go early drains it gently (no spin)
 *   3. RELEASE THE MAGIC   once full, a stable open palm for RELEASE_MS releases the spin, once
 *
 * Pure logic, fed once per frame with the existing recognizer's output (no extra detection).
 * "open" / "fist" are the recognizer's *stable* poses, which already need ~200 ms of agreement;
 * the timers here add the deliberate-gesture windows on top, and stale or recovering tracking
 * never advances anything. After a cancelled charge a short cooldown stops a jittery fist from
 * restarting at once. Once released it ignores all input until reset().
 */

export const CONFIRM_MS = 500;
export const CHARGE_MS = 1500;
export const RELEASE_MS = 400;
/** Ring drain speed when the fist opens early (full ring empties in this long). */
export const DRAIN_MS = 700;
/** After a cancelled charge, wait this long before a new fist can start charging. */
export const COOLDOWN_MS = 350;
/** A hand missing for less than this (one or two missed detections) pauses the charge. */
export const DROPOUT_MS = 250;
/** Hand out of sight this long: the "hand confirmed" step must be shown again. */
export const LOST_RESET_MS = 1500;

export type WheelStep = 'show' | 'armed' | 'charging' | 'charged' | 'released';
export type WheelGestureEvent = 'armed' | 'chargeStart' | 'chargeCancel' | 'charged' | 'release' | 'disarmed';

export interface WheelHandInput {
  /** A hand is in view and its data is fresh (not a stale frame or a recovery after a dropout). */
  present: boolean;
  /** The recognizer's stable pose. */
  pose: 'open' | 'fist' | 'other';
}

export class WheelGesture {
  step: WheelStep = 'show';
  /** 0..1 progress of the current step (confirm, charge or release). */
  confirm = 0;
  charge = 0;
  release = 0;
  private lostMs = 0;
  private cooldownMs = 0;

  /** Advances by dtMs; returns the one event this frame produced, if any. */
  update(dtMs: number, input: WheelHandInput): WheelGestureEvent | null {
    if (this.step === 'released' || dtMs <= 0) return null;
    const open = input.present && input.pose === 'open';
    const fist = input.present && input.pose === 'fist';
    this.cooldownMs = Math.max(0, this.cooldownMs - dtMs);
    this.lostMs = input.present ? 0 : this.lostMs + dtMs;

    switch (this.step) {
      case 'show':
        this.confirm = open ? Math.min(1, this.confirm + dtMs / CONFIRM_MS) : Math.max(0, this.confirm - dtMs / CONFIRM_MS);
        if (this.confirm >= 1) {
          this.step = 'armed';
          return 'armed';
        }
        return null;

      case 'armed':
        if (this.lostMs > LOST_RESET_MS) return this.disarm();
        if (fist && this.cooldownMs === 0) {
          this.step = 'charging';
          this.charge = 0;
          return 'chargeStart';
        }
        return null;

      case 'charging':
        if (fist) this.charge = Math.min(1, this.charge + dtMs / CHARGE_MS);
        else if (input.present || this.lostMs > DROPOUT_MS) this.charge = Math.max(0, this.charge - dtMs / DRAIN_MS);
        // (a detection dropout shorter than DROPOUT_MS pauses the ring instead of draining it)
        if (this.charge >= 1) {
          this.step = 'charged';
          this.release = 0;
          return 'charged';
        }
        if (this.charge <= 0 && !fist && (input.present || this.lostMs > DROPOUT_MS)) {
          this.step = 'armed';
          this.cooldownMs = COOLDOWN_MS;
          return 'chargeCancel';
        }
        return null;

      case 'charged':
        // the charge is kept while the visitor gets ready; only an open palm held still releases it
        this.release = open ? Math.min(1, this.release + dtMs / RELEASE_MS) : 0;
        if (this.release >= 1) {
          this.step = 'released';
          return 'release';
        }
        return null;
    }
    return null;
  }

  private disarm(): WheelGestureEvent {
    this.step = 'show';
    this.confirm = 0;
    return 'disarmed';
  }

  reset() {
    this.step = 'show';
    this.confirm = this.charge = this.release = 0;
    this.lostMs = this.cooldownMs = 0;
  }
}
