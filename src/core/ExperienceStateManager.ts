/**
 * ExperienceStateManager
 * ----------------------
 * Explicit finite state machine for the whole experience. Every state lists the
 * only events it accepts; anything else is rejected, so gestures can never
 * trigger an out-of-order transition (e.g. a swipe while the tree is charging).
 */

export type ExperienceState =
  | 'IDLE'
  | 'CAMERA_INITIALIZING'
  | 'READY'
  | 'CHARGING'
  | 'WAITING_FOR_OPEN_PALM'
  | 'EXPLODING'
  | 'WAITING_FOR_CLOCKWISE_ROTATION'
  | 'FORMING_MESSAGE'
  | 'WAITING_FOR_UPWARD_SWIPE'
  | 'REVEALING_GIFT'
  | 'WAITING_FOR_GIFT_OPEN'
  | 'OPENING_GIFT'
  | 'COMPLETED';

export type ExperienceEvent =
  | 'START' //               user pressed "Start the magic"
  | 'CAMERA_READY' //        camera + hand landmarker running
  | 'CAMERA_UNAVAILABLE' //  permission denied / no camera / model failed -> pointer fallback
  | 'FIST_DETECTED' //       stable closed fist (or press-and-hold)
  | 'CHARGE_CANCELLED' //    fist released before 100% and charge decayed to 0
  | 'CHARGE_COMPLETE' //     charge reached 100%
  | 'OPEN_PALM' //           stable open palm with 5 extended fingers (or release)
  | 'EXPLOSION_COMPLETE' //  explosion animation settled
  | 'CLOCKWISE_ROTATION' //  accumulated clockwise rotation passed threshold
  | 'FORMATION_COMPLETE' //  typography fully formed
  | 'SWIPE_UP' //            upward swipe detected
  | 'GIFT_REVEALED' //       gift reveal animation finished
  | 'OPEN_GIFT' //           fist closed, then hand opened again (or tap)
  | 'GIFT_OPENED' //         unwrap animation finished
  | 'RESTART' //             replay from the tree (camera stays on)
  | 'EXIT'; //               back to the intro screen, camera released

const FLOW: Record<ExperienceState, Partial<Record<ExperienceEvent, ExperienceState>>> = {
  IDLE: { START: 'CAMERA_INITIALIZING' },
  CAMERA_INITIALIZING: { CAMERA_READY: 'READY', CAMERA_UNAVAILABLE: 'READY' },
  READY: { FIST_DETECTED: 'CHARGING' },
  CHARGING: { CHARGE_COMPLETE: 'WAITING_FOR_OPEN_PALM', CHARGE_CANCELLED: 'READY' },
  WAITING_FOR_OPEN_PALM: { OPEN_PALM: 'EXPLODING' },
  EXPLODING: { EXPLOSION_COMPLETE: 'WAITING_FOR_CLOCKWISE_ROTATION' },
  WAITING_FOR_CLOCKWISE_ROTATION: { CLOCKWISE_ROTATION: 'FORMING_MESSAGE' },
  FORMING_MESSAGE: { FORMATION_COMPLETE: 'WAITING_FOR_UPWARD_SWIPE' },
  WAITING_FOR_UPWARD_SWIPE: { SWIPE_UP: 'REVEALING_GIFT' },
  REVEALING_GIFT: { GIFT_REVEALED: 'WAITING_FOR_GIFT_OPEN' },
  WAITING_FOR_GIFT_OPEN: { OPEN_GIFT: 'OPENING_GIFT' },
  OPENING_GIFT: { GIFT_OPENED: 'COMPLETED' },
  COMPLETED: {},
};

/** Events accepted from every state once the camera step is over. */
const GLOBAL_AFTER_INIT: Partial<Record<ExperienceEvent, ExperienceState>> = {
  RESTART: 'READY',
  EXIT: 'IDLE',
};

export type TransitionListener = (to: ExperienceState, from: ExperienceState, event: ExperienceEvent) => void;

export class ExperienceStateManager {
  private current: ExperienceState = 'IDLE';
  private enteredAt = performance.now();
  private listeners = new Set<TransitionListener>();

  get state(): ExperienceState {
    return this.current;
  }

  /** Milliseconds spent in the current state. */
  get timeInState(): number {
    return performance.now() - this.enteredAt;
  }

  /** Which state an event would lead to, or null if the event is invalid now. */
  peek(event: ExperienceEvent): ExperienceState | null {
    const local = FLOW[this.current][event];
    if (local) return local;
    if (this.current !== 'IDLE' && this.current !== 'CAMERA_INITIALIZING') {
      return GLOBAL_AFTER_INIT[event] ?? null;
    }
    if (this.current === 'CAMERA_INITIALIZING' && event === 'EXIT') return 'IDLE';
    return null;
  }

  can(event: ExperienceEvent): boolean {
    return this.peek(event) !== null;
  }

  /** Attempts a transition. Returns true when it happened. */
  dispatch(event: ExperienceEvent): boolean {
    const next = this.peek(event);
    if (!next) return false;
    const prev = this.current;
    this.current = next;
    this.enteredAt = performance.now();
    for (const l of this.listeners) l(next, prev, event);
    return true;
  }

  onTransition(listener: TransitionListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** States in which the 3D story has progressed past the tree. */
export const STATE_ORDER: ExperienceState[] = [
  'IDLE',
  'CAMERA_INITIALIZING',
  'READY',
  'CHARGING',
  'WAITING_FOR_OPEN_PALM',
  'EXPLODING',
  'WAITING_FOR_CLOCKWISE_ROTATION',
  'FORMING_MESSAGE',
  'WAITING_FOR_UPWARD_SWIPE',
  'REVEALING_GIFT',
  'WAITING_FOR_GIFT_OPEN',
  'OPENING_GIFT',
  'COMPLETED',
];

export function stateIndex(s: ExperienceState): number {
  return STATE_ORDER.indexOf(s);
}

/** Gestures as produced by the hand recognizer and the pointer fallback. */
export type GestureName = 'fist' | 'openPalm' | 'clockwise' | 'swipeUp';

/** Minimum time in a waiting state before its gesture is accepted (ignores carry-over motion). */
export const GESTURE_SETTLE_MS: Partial<Record<ExperienceState, number>> = {
  WAITING_FOR_CLOCKWISE_ROTATION: 400,
  WAITING_FOR_UPWARD_SWIPE: 500,
};

/**
 * Maps a discrete gesture to the state machine event it means in the current state, or null
 * when the gesture means nothing right now (wrong stage, too early, gift not armed yet).
 * The fist is continuous (held -> charging) and handled per frame, not here.
 */
export function gestureToEvent(state: ExperienceState, gesture: GestureName, timeInState: number, giftArmed = false): ExperienceEvent | null {
  const settled = timeInState > (GESTURE_SETTLE_MS[state] ?? 0);
  switch (gesture) {
    case 'openPalm':
      if (state === 'WAITING_FOR_OPEN_PALM') return 'OPEN_PALM';
      if (state === 'WAITING_FOR_GIFT_OPEN' && giftArmed) return 'OPEN_GIFT';
      return null;
    case 'clockwise':
      return state === 'WAITING_FOR_CLOCKWISE_ROTATION' && settled ? 'CLOCKWISE_ROTATION' : null;
    case 'swipeUp':
      return state === 'WAITING_FOR_UPWARD_SWIPE' && settled ? 'SWIPE_UP' : null;
    default:
      return null;
  }
}
