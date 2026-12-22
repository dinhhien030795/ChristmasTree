import * as THREE from 'three';
import type { ExperienceState } from '../core/ExperienceStateManager';
import { IS_FAMILY } from '../core/edition';
import { damp } from '../core/math';
import { PhotoDiorama } from './PhotoDiorama';
import { TEXT_CENTER_Y } from './ChristmasTypography';

/**
 * A window can report a zero size while it is opening in the background or being minimised. An aspect
 * of 0 would push the framing distance to infinity, and the damped camera could never come back.
 */
export function usableAspect(aspect: number): number {
  return Number.isFinite(aspect) && aspect > 0 ? Math.min(6, Math.max(0.2, aspect)) : 16 / 9;
}

interface Shot {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
  lambda: number; // how fast to move to the shot
}

/**
 * CinematicCamera — shot-based camera direction. Each experience state maps
 * to a framed shot; the camera glides between them with critically-damped
 * smoothing. The opening is one slow dolly toward the village (no orbit);
 * during gestures the composition holds still (parallax and breathing are
 * reduced) so the user's hand has a stable reference. Impulse-based shake for
 * the explosion, and the typography is auto-fitted to any aspect ratio.
 */
export class CinematicCamera {
  readonly camera: THREE.PerspectiveCamera;
  private pos = new THREE.Vector3(0, 6, 26);
  private target = new THREE.Vector3(0, 5, 0);
  private fov = 45;
  private shot: Shot;
  private shake = 0;
  private parallax = new THREE.Vector2();
  private parallaxTarget = new THREE.Vector2();
  private state: ExperienceState = 'IDLE';
  private charge = 0;
  /** Seconds since the family photo came on stage (slow drift). */
  private familyTime = 0;
  /** Seconds since the opening shot started (slow dolly toward the village). */
  private openingTime = 0;
  // scratch vectors: no allocation in the per-frame update
  private goalPos = new THREE.Vector3();
  private goalTarget = new THREE.Vector3();
  textWidth = 13;
  textHeight = 2.4;

  constructor(
    aspect: number,
    private reducedMotion: boolean,
  ) {
    aspect = usableAspect(aspect);
    this.camera = new THREE.PerspectiveCamera(45, aspect, 0.1, 1200);
    this.shot = this.shotFor('IDLE');
    // start where the opening dolly begins, so the first frame doesn't jump
    this.pos.copy(this.shot.pos).add(new THREE.Vector3(0, this.reducedMotion ? 0 : 3.2, this.reducedMotion ? 0 : 22));
    this.target.copy(this.shot.target);
    this.fov = this.shot.fov;
    this.camera.fov = this.fov;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.pos);
    this.camera.lookAt(this.target);
  }

  setState(s: ExperienceState) {
    if (s === 'IDLE' && this.state !== 'IDLE') this.openingTime = 0;
    this.state = s;
    this.shot = this.shotFor(s);
  }

  /** True while the user performs a gesture: the composition stays still so the hand has a stable reference. */
  private gestureStage(): boolean {
    const s = this.state;
    return s === 'READY' || s === 'CHARGING' || s === 'WAITING_FOR_OPEN_PALM' || s === 'WAITING_FOR_CLOCKWISE_ROTATION' || s === 'WAITING_FOR_UPWARD_SWIPE' || s === 'WAITING_FOR_GIFT_OPEN';
  }

  setCharge(c: number) {
    this.charge = c;
  }

  /** -1..1 normalized hand or pointer position for subtle parallax. */
  setParallax(x: number, y: number) {
    this.parallaxTarget.set(x, y);
  }

  impulse(strength: number) {
    if (!this.reducedMotion) this.shake = Math.max(this.shake, strength);
  }

  private portrait(): boolean {
    return this.camera.aspect < 1;
  }

  /** Distance needed to fit a box of width w and height h with margins. */
  private fitDistance(w: number, h: number, fovDeg: number) {
    const vf = THREE.MathUtils.degToRad(fovDeg);
    const hf = 2 * Math.atan(Math.tan(vf / 2) * this.camera.aspect);
    const dW = w / 2 / Math.tan(hf / 2);
    const dH = h / 2 / Math.tan(vf / 2);
    return Math.max(dW, dH);
  }

  private shotFor(s: ExperienceState): Shot {
    const portrait = this.portrait();
    const treeFit = portrait ? Math.max(17, this.fitDistance(9.5, 14, 50)) : 16;
    switch (s) {
      case 'IDLE':
        // opening: the end of a slow dolly toward the village square (see update)
        return { pos: new THREE.Vector3(0, 5.0, treeFit + 13), target: new THREE.Vector3(0, 5.9, 0), fov: portrait ? 50 : 42, lambda: 0.8 };
      case 'CAMERA_INITIALIZING':
        return { pos: new THREE.Vector3(0, 5.2, treeFit + 6), target: new THREE.Vector3(0, 5.2, 0), fov: portrait ? 50 : 44, lambda: 0.9 };
      case 'READY':
        return { pos: new THREE.Vector3(0, 3.6, treeFit + 1), target: new THREE.Vector3(0, 5.2, 0), fov: portrait ? 52 : 45, lambda: 1.2 };
      case 'CHARGING':
      case 'WAITING_FOR_OPEN_PALM':
        return { pos: new THREE.Vector3(0, 3.3, treeFit - 1.5), target: new THREE.Vector3(0, 5.6, 0), fov: portrait ? 52 : 44, lambda: 1.0 };
      case 'EXPLODING':
        return { pos: new THREE.Vector3(0, 5, treeFit + 5), target: new THREE.Vector3(0, 5.5, 0), fov: portrait ? 58 : 50, lambda: 1.6 };
      case 'FORMING_FAMILY': {
        // stand where the photographer stood, so the portrait reads exactly as shot
        const f = PhotoDiorama.framing(this.camera.aspect);
        return { pos: f.pos, target: f.target, fov: f.fov, lambda: 0.75 };
      }
      case 'WAITING_FOR_CLOCKWISE_ROTATION':
        // family edition: lower and closer, toward the spot where the photo appears
        if (IS_FAMILY) return { pos: new THREE.Vector3(0, 2.8, treeFit - 1), target: new THREE.Vector3(0, 2.3, 0), fov: portrait ? 56 : 46, lambda: 0.6 };
        return { pos: new THREE.Vector3(0, 5.2, treeFit + 2), target: new THREE.Vector3(0, 5.5, 0), fov: portrait ? 56 : 48, lambda: 0.5 };
      case 'FORMING_MESSAGE':
      case 'WAITING_FOR_UPWARD_SWIPE':
      case 'GREETING': {
        const fov = portrait ? 50 : 42;
        const d = this.fitDistance(this.textWidth + (portrait ? 2.8 : 4.5), this.textHeight + (portrait ? 3.5 : 5.5), fov) + 1.2;
        // low angle so the letters sit against the dark sky instead of lit windows
        return { pos: new THREE.Vector3(0, TEXT_CENTER_Y - 2.2, d), target: new THREE.Vector3(0, TEXT_CENTER_Y + 0.4, 0), fov, lambda: 0.7 };
      }
      case 'OPENING_GIFT': {
        // stay with the box: a slow rise that follows the lid and the light up, no cut, no jolt
        const fov = portrait ? 54 : 42;
        const d = portrait ? Math.max(10.5, this.fitDistance(6, 8.5, fov)) : 10.4;
        return { pos: new THREE.Vector3(0, 3.1, d), target: new THREE.Vector3(0, 1.9, 0), fov, lambda: 0.45 };
      }
      default: {
        // surprise overlays: a quiet backdrop. The open gift and its light sit high in the frame,
        // leaving the centre and lower half calm for the DOM cards
        const fov = portrait ? 56 : 44;
        const d = portrait ? Math.max(13, this.fitDistance(7.5, 9.5, fov)) : 12.5;
        return { pos: new THREE.Vector3(0, 2.4, d), target: new THREE.Vector3(0, portrait ? -1.2 : -0.9, 0), fov, lambda: 0.35 };
      }
      case 'REVEALING_GIFT':
      case 'WAITING_FOR_GIFT_OPEN': {
        const fov = portrait ? 52 : 40;
        const d = portrait ? Math.max(9.5, this.fitDistance(5.5, 7, fov)) : 9.2;
        return { pos: new THREE.Vector3(0, 2.6, d), target: new THREE.Vector3(0, portrait ? 0.7 : 0.8, 0), fov, lambda: 0.6 };
      }
    }
  }

  resize(aspect: number) {
    this.camera.aspect = usableAspect(aspect);
    this.camera.updateProjectionMatrix();
    this.shot = this.shotFor(this.state);
  }

  update(dt: number, time: number) {
    const shot = this.shot;
    const goalPos = this.goalPos.copy(shot.pos);
    const goalTarget = this.goalTarget.copy(shot.target);

    // Opening: one slow, intentional dolly from the forest edge toward the square, then hold.
    // No orbit: the camera moves forward only, easing to a stop.
    if (this.state === 'IDLE') {
      this.openingTime += dt;
      const k = this.reducedMotion ? 1 : 1 - Math.pow(1 - Math.min(1, this.openingTime / 16), 3);
      goalPos.z += (1 - k) * 22;
      goalPos.y += (1 - k) * 3.2;
      goalTarget.y += (1 - k) * 0.6;
    }
    if (this.state === 'CHARGING' || this.state === 'WAITING_FOR_OPEN_PALM') goalPos.z -= this.charge * 1.5;
    if (this.state === 'WAITING_FOR_GIFT_OPEN') goalPos.z -= 0.9 + this.charge * 0.8; // gentle push-in while opening

    if (this.state === 'FORMING_FAMILY') {
      this.familyTime += dt;
      if (!this.reducedMotion) {
        // a slow, small drift: enough parallax to feel the depth, never enough to distort a face
        goalPos.x += Math.sin(this.familyTime * 0.35) * 0.2;
        goalPos.y += Math.sin(this.familyTime * 0.27 + 0.6) * 0.08;
        goalPos.z -= Math.min(1, this.familyTime / 10) * 0.3;
      }
    } else this.familyTime = 0;

    // Parallax from hand / pointer: full on the opening, subtle while a gesture is being made
    // (a moving camera would fight the user's hand), none for reduced motion.
    this.parallax.lerp(this.parallaxTarget, damp(this.state === 'IDLE' ? 1.6 : 2, dt));
    const par = this.reducedMotion ? 0 : this.state === 'IDLE' ? 1.1 : this.state === 'FORMING_FAMILY' ? 0.15 : this.gestureStage() ? 0.25 : 0.6;
    goalPos.x += this.parallax.x * 0.9 * par;
    goalPos.y += -this.parallax.y * 0.45 * par;

    // the opening dolly is applied directly (it is already smooth); shots glide with damping
    const k = this.state === 'IDLE' && this.openingTime > 0.05 && this.pos.distanceToSquared(goalPos) < 900 ? damp(2.5, dt) : damp(shot.lambda, dt);
    this.pos.lerp(goalPos, k);
    this.target.lerp(goalTarget, k);
    this.fov += (shot.fov - this.fov) * k;

    // barely-there handheld breathing (none for reduced motion)
    const breath = this.reducedMotion ? 0 : this.gestureStage() ? 0.5 : 1;
    const bx = Math.sin(time * 0.6) * 0.05 * breath;
    const by = Math.sin(time * 0.43 + 1.3) * 0.04 * breath;

    // shake
    this.shake *= Math.exp(-dt * 3.5);
    const sx = (Math.random() - 0.5) * this.shake * 0.6;
    const sy = (Math.random() - 0.5) * this.shake * 0.6;

    this.camera.position.set(this.pos.x + bx + sx, this.pos.y + by + sy, this.pos.z);
    if (Math.abs(this.camera.fov - this.fov) > 0.01) {
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.lookAt(this.target.x + sx * 0.3, this.target.y + sy * 0.3, this.target.z);
  }

  /** Distance from camera to its look-at target (for depth of field focus). */
  get focusDistance(): number {
    return this.camera.position.distanceTo(this.target);
  }

  refit() {
    this.shot = this.shotFor(this.state);
  }
}
