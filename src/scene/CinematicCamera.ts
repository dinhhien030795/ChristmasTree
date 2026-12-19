import * as THREE from 'three';
import { FamilyScene } from './FamilyScene';
import type { ExperienceState } from '../core/ExperienceStateManager';
import { damp } from '../core/math';
import { TEXT_CENTER_Y } from './ChristmasTypography';

interface Shot {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
  lambda: number; // how fast to move to the shot
}

/**
 * CinematicCamera — shot-based camera direction. Each experience state maps
 * to a framed shot; the camera glides between them with critically-damped
 * smoothing, adds handheld breathing, parallax from the user's hand/pointer,
 * impulse-based shake for the explosion and auto-fits the typography to any
 * aspect ratio (portrait phones included).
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
  private orbitAngle = 0;
  private familyArc = 0;
  private state: ExperienceState = 'IDLE';
  private charge = 0;
  textWidth = 13;
  textHeight = 2.4;

  constructor(
    aspect: number,
    private reducedMotion: boolean,
  ) {
    this.camera = new THREE.PerspectiveCamera(45, aspect, 0.1, 1200);
    this.shot = this.shotFor('IDLE');
    this.camera.position.copy(this.pos);
  }

  setState(s: ExperienceState) {
    this.state = s;
    this.shot = this.shotFor(s);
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
      case 'CAMERA_INITIALIZING':
        return { pos: new THREE.Vector3(0, 6.5, treeFit + 9), target: new THREE.Vector3(0, 5.2, 0), fov: 45, lambda: 0.8 };
      case 'READY':
        return { pos: new THREE.Vector3(0, 3.6, treeFit + 1), target: new THREE.Vector3(0, 5.2, 0), fov: portrait ? 52 : 45, lambda: 1.2 };
      case 'CHARGING':
      case 'WAITING_FOR_OPEN_PALM':
        return { pos: new THREE.Vector3(0, 3.3, treeFit - 1.5), target: new THREE.Vector3(0, 5.6, 0), fov: portrait ? 52 : 44, lambda: 1.0 };
      case 'EXPLODING':
        return { pos: new THREE.Vector3(0, 5, treeFit + 5), target: new THREE.Vector3(0, 5.5, 0), fov: portrait ? 58 : 50, lambda: 1.6 };
      case 'WAITING_FOR_CLOCKWISE_ROTATION':
        return { pos: new THREE.Vector3(0, 5.2, treeFit + 2), target: new THREE.Vector3(0, 5.5, 0), fov: portrait ? 56 : 48, lambda: 0.5 };
      case 'FORMING_FAMILY': {
        // eye-level portrait of the family tableau
        const fov = portrait ? 50 : 38;
        const d = this.fitDistance(FamilyScene.WIDTH * (portrait ? 0.42 : 1.0), FamilyScene.HEIGHT + 2.5, fov);
        const c = FamilyScene.CENTER;
        return { pos: new THREE.Vector3(c.x, c.y + 1.4, c.z + d), target: new THREE.Vector3(portrait ? 0 : c.x, c.y, c.z), fov, lambda: 0.55 };
      }
      case 'FORMING_MESSAGE':
      case 'WAITING_FOR_UPWARD_SWIPE': {
        const fov = portrait ? 50 : 42;
        const d = this.fitDistance(this.textWidth + (portrait ? 2.8 : 4.5), this.textHeight + (portrait ? 3.5 : 5.5), fov) + 1.2;
        // low angle so the letters sit against the dark sky instead of lit windows
        return { pos: new THREE.Vector3(0, TEXT_CENTER_Y - 2.2, d), target: new THREE.Vector3(0, TEXT_CENTER_Y + 0.4, 0), fov, lambda: 0.7 };
      }
      case 'OPENING_GIFT':
      case 'COMPLETED': {
        // pull back so the presents and the greeting above the box are in frame
        const fov = portrait ? 56 : 44;
        const d = portrait ? Math.max(13, this.fitDistance(7.5, 9.5, fov)) : 12.5;
        return { pos: new THREE.Vector3(0, 3.0, d), target: new THREE.Vector3(0, 3.2, 0), fov, lambda: 0.9 };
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
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.shot = this.shotFor(this.state);
  }

  update(dt: number, time: number) {
    const shot = this.shot;
    const goalPos = shot.pos.clone();
    const goalTarget = shot.target.clone();

    // slow establishing orbit on the intro screen
    if (this.state === 'IDLE' || this.state === 'CAMERA_INITIALIZING') {
      this.orbitAngle += dt * (this.reducedMotion ? 0.02 : 0.06);
      const r = goalPos.z;
      goalPos.set(Math.sin(this.orbitAngle) * r * 0.45, goalPos.y, Math.cos(this.orbitAngle * 0.8) * r * 0.15 + r * 0.9);
    } else {
      this.orbitAngle *= 1 - damp(0.5, dt);
    }
    if (this.state === 'CHARGING' || this.state === 'WAITING_FOR_OPEN_PALM') goalPos.z -= this.charge * 1.5;
    if (this.state === 'WAITING_FOR_CLOCKWISE_ROTATION') {
      goalPos.x += Math.sin(time * 0.12) * 1.2;
      goalPos.y += Math.sin(time * 0.17) * 0.4;
    }
    if (this.state === 'FORMING_FAMILY' && !this.reducedMotion) {
      // slow arc around the portrait
      this.familyArc += dt * 0.16;
      goalPos.x += Math.sin(this.familyArc) * 3.2;
      goalPos.z -= (1 - Math.cos(this.familyArc)) * 1.2;
    } else this.familyArc = 0;
    if (this.state === 'WAITING_FOR_GIFT_OPEN') goalPos.z -= 0.9 + this.charge * 0.8; // push in, more while the fist is closed

    // parallax from hand / pointer
    this.parallax.lerp(this.parallaxTarget, damp(2, dt));
    const par = this.reducedMotion ? 0.2 : 1;
    goalPos.x += this.parallax.x * 0.9 * par;
    goalPos.y += -this.parallax.y * 0.45 * par;

    const k = damp(shot.lambda, dt);
    this.pos.lerp(goalPos, k);
    this.target.lerp(goalTarget, k);
    this.fov += (shot.fov - this.fov) * k;

    // breathing handheld motion
    const breath = this.reducedMotion ? 0 : 1;
    const bx = Math.sin(time * 0.6) * 0.06 * breath;
    const by = Math.sin(time * 0.43 + 1.3) * 0.05 * breath;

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
