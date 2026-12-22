import * as THREE from 'three';
import { rng } from '../core/math';

const POINTS = 64; // ribbon samples kept (ring buffer)
const LIFE = 1.1; // seconds a ribbon sample lives
const SPARK_LIFE = 1.3;

/**
 * LightTrail — a golden ribbon of light that follows the palm (or the pointer)
 * while the user draws the circle, shedding small sparks that rise and fade.
 * It lives in camera space, so it stays exactly under the hand even while the
 * camera is still settling into its shot.
 *
 * Everything is allocated once: the ribbon is a fixed 2×64-vertex strip whose
 * positions are rewritten in place from a ring buffer each frame (camera-facing,
 * tapering with age), and the sparks are a 256-slot pool whose motion is
 * closed-form in the vertex shader; emitting a spark rewrites one slot. Two draw
 * calls, additive, no per-frame allocation.
 */
export class LightTrail {
  readonly group = new THREE.Group();
  private pts = new Float32Array(POINTS * 3);
  private born = new Float64Array(POINTS).fill(-1e9);
  private head = -1;
  private count = 0;
  private ribbonPos: THREE.BufferAttribute;
  private ribbonAge: THREE.BufferAttribute;
  private ribbon: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private sparks: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private sparkOrigin: THREE.BufferAttribute | null = null;
  private sparkData: THREE.BufferAttribute | null = null;
  private sparkSlot = 0;
  private sparkCount: number;
  private r = rng(808);
  private last = new THREE.Vector3();
  private hasLast = false;
  private tmpA = new THREE.Vector3();
  private tmpB = new THREE.Vector3();
  private tmpC = new THREE.Vector3();
  private camP = new THREE.Vector3();
  private view = new THREE.Vector3();
  /** Camera-space position and velocity of the hand (the scene maps them into the snow field). */
  readonly hand = new THREE.Vector3();
  readonly handVel = new THREE.Vector3();
  private lastPushAt = 0;
  width = 0.26;

  constructor(sparkCount: number) {
    this.sparkCount = sparkCount;
    // ---- ribbon ----
    const geo = new THREE.BufferGeometry();
    this.ribbonPos = new THREE.BufferAttribute(new Float32Array(POINTS * 2 * 3), 3);
    this.ribbonPos.setUsage(THREE.DynamicDrawUsage);
    this.ribbonAge = new THREE.BufferAttribute(new Float32Array(POINTS * 2), 1);
    this.ribbonAge.setUsage(THREE.DynamicDrawUsage);
    const side = new Float32Array(POINTS * 2);
    for (let i = 0; i < POINTS; i++) {
      side[i * 2] = -1;
      side[i * 2 + 1] = 1;
    }
    const index: number[] = [];
    for (let i = 0; i < POINTS - 1; i++) {
      const a = i * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    geo.setAttribute('position', this.ribbonPos);
    geo.setAttribute('aAge', this.ribbonAge);
    geo.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    geo.setIndex(index);
    geo.setDrawRange(0, 0);
    this.ribbon = new THREE.Mesh(
      geo,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: { uTime: { value: 0 }, uStrength: { value: 1 } },
        vertexShader: /* glsl */ `
          attribute float aAge; attribute float aSide;
          varying float vAge; varying float vSide;
          void main(){ vAge = aAge; vSide = aSide; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: /* glsl */ `
          uniform float uTime, uStrength;
          varying float vAge; varying float vSide;
          void main(){
            float life = clamp(1.0 - vAge, 0.0, 1.0);
            float core = exp(-vSide * vSide * 9.0);           // bright thin core
            float glow = exp(-vSide * vSide * 2.2) * 0.35;     // soft halo
            float shimmer = 0.85 + 0.15 * sin(vAge * 40.0 - uTime * 12.0);
            vec3 gold = vec3(1.0, 0.78, 0.42);
            vec3 col = mix(gold, vec3(1.0, 0.95, 0.85), core * life);
            gl_FragColor = vec4(col * (core + glow) * life * life * shimmer * uStrength, 1.0);
          }`,
      }),
    );
    this.ribbon.frustumCulled = false;
    this.ribbon.renderOrder = 12;
    this.group.add(this.ribbon);

    // ---- sparks ----
    if (sparkCount > 0) {
      const sg = new THREE.BufferGeometry();
      this.sparkOrigin = new THREE.BufferAttribute(new Float32Array(sparkCount * 3), 3);
      this.sparkOrigin.setUsage(THREE.DynamicDrawUsage);
      this.sparkData = new THREE.BufferAttribute(new Float32Array(sparkCount * 4).fill(-1e4), 4); // birth, vx, vy, vz
      this.sparkData.setUsage(THREE.DynamicDrawUsage);
      const seed = new Float32Array(sparkCount);
      for (let i = 0; i < sparkCount; i++) seed[i] = this.r();
      sg.setAttribute('position', this.sparkOrigin);
      sg.setAttribute('aData', this.sparkData);
      sg.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
      this.sparks = new THREE.Points(
        sg,
        new THREE.ShaderMaterial({
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          uniforms: { uTime: { value: 0 }, uPixelRatio: { value: 1 }, uStrength: { value: 1 } },
          vertexShader: /* glsl */ `
            attribute vec4 aData; attribute float aSeed;
            uniform float uTime, uPixelRatio;
            varying float vA; varying float vSeed;
            void main(){
              float t = uTime - aData.x;
              float k = clamp(t / ${SPARK_LIFE.toFixed(2)}, 0.0, 1.0);
              // drift outward, slow down, then float gently upward like embers
              vec3 p = position + aData.yzw * (1.0 - exp(-t * 2.5)) / 2.5 + vec3(sin(t * 3.0 + aSeed * 30.0) * 0.04, t * t * 0.18, 0.0);
              vec4 mv = modelViewMatrix * vec4(p, 1.0);
              gl_Position = projectionMatrix * mv;
              vA = (t >= 0.0 && t < ${SPARK_LIFE.toFixed(2)}) ? (1.0 - k) * (1.0 - k) : 0.0;
              vSeed = aSeed;
              gl_PointSize = vA > 0.0 ? (2.0 + aSeed * 3.0) * uPixelRatio * 22.0 / max(0.5, -mv.z) : 0.0;
            }`,
          fragmentShader: /* glsl */ `
            uniform float uStrength;
            varying float vA; varying float vSeed;
            void main(){
              vec2 p = gl_PointCoord * 2.0 - 1.0; float r2 = dot(p, p); if (r2 > 1.0 || vA <= 0.0) discard;
              float a = exp(-r2 * 6.0) + max(0.0, 1.0 - abs(p.x) * 7.0) * max(0.0, 1.0 - abs(p.y)) * 0.4;
              vec3 col = mix(vec3(1.0, 0.76, 0.38), vec3(1.0, 0.96, 0.86), vSeed);
              gl_FragColor = vec4(col * a * vA * uStrength, 1.0);
            }`,
        }),
      );
      this.sparks.frustumCulled = false;
      this.sparks.renderOrder = 13;
      this.group.add(this.sparks);
    }
  }

  /** Adds a sample at world position `p` (the palm projected into the scene). */
  push(p: THREE.Vector3, time: number) {
    if (this.hasLast && this.last.distanceToSquared(p) < 0.0004) return; // ignore a still hand
    // a new stroke far from the old one starts a fresh ribbon (the old one has its fade cut short)
    if (!this.hasLast && this.count > 0 && this.last.distanceToSquared(p) > 2.25) this.count = 0;
    const dt = Math.max(1 / 120, time - this.lastPushAt);
    if (this.hasLast) {
      this.handVel.subVectors(p, this.last).divideScalar(dt).clampLength(0, 30);
      // sparks: a few per sample, more for faster movement
      const speed = this.handVel.length();
      const n = Math.min(4, 1 + Math.floor(speed * 0.25));
      for (let i = 0; i < n; i++) this.emitSpark(p, time);
    }
    this.lastPushAt = time;
    this.hand.copy(p);
    this.last.copy(p);
    this.hasLast = true;
    this.head = (this.head + 1) % POINTS;
    this.pts[this.head * 3] = p.x;
    this.pts[this.head * 3 + 1] = p.y;
    this.pts[this.head * 3 + 2] = p.z;
    this.born[this.head] = time;
    this.count = Math.min(POINTS, this.count + 1);
  }

  /** The hand / pointer is gone: the ribbon stops growing and fades out on its own. */
  lift() {
    this.hasLast = false;
  }

  private emitSpark(p: THREE.Vector3, time: number) {
    if (!this.sparkOrigin || !this.sparkData) return;
    const i = this.sparkSlot;
    this.sparkSlot = (this.sparkSlot + 1) % this.sparkCount;
    const r = this.r;
    this.sparkOrigin.setXYZ(i, p.x + (r() - 0.5) * 0.15, p.y + (r() - 0.5) * 0.15, p.z + (r() - 0.5) * 0.15);
    // trail behind the hand, with a little spread
    this.sparkData.setXYZW(i, time, -this.handVel.x * 0.08 + (r() - 0.5) * 1.2, -this.handVel.y * 0.08 + (r() - 0.5) * 1.2, (r() - 0.5) * 1.0);
    this.sparkOrigin.addUpdateRange(i * 3, 3);
    this.sparkData.addUpdateRange(i * 4, 4);
    this.sparkOrigin.needsUpdate = true;
    this.sparkData.needsUpdate = true;
  }

  /** Positions are in camera space (the trail is attached to the camera), so it stays glued to the hand on screen. */
  update(time: number, pixelRatio: number) {
    this.ribbon.material.uniforms.uTime.value = time;
    if (this.sparks) {
      this.sparks.material.uniforms.uTime.value = time;
      this.sparks.material.uniforms.uPixelRatio.value = pixelRatio;
    }
    if (time - this.lastPushAt > 0.15) this.handVel.multiplyScalar(0.9); // hand paused: the wake calms

    // rebuild the strip oldest -> newest, dropping samples past their life
    const n = this.count;
    let used = 0;
    const pos = this.ribbonPos.array as Float32Array;
    const age = this.ribbonAge.array as Float32Array;
    const camPos = this.camP.set(0, 0, 0);
    for (let k = n - 1; k >= 0; k--) {
      const i = (this.head - k + POINTS) % POINTS;
      const a = (time - this.born[i]) / LIFE;
      if (a >= 1) continue;
      // tangent from neighbours, width perpendicular to tangent and view direction
      const iPrev = (i - 1 + POINTS) % POINTS;
      const iNext = (i + 1) % POINTS;
      const hasPrev = k < n - 1;
      const hasNext = k > 0;
      const P = this.tmpA.set(this.pts[i * 3], this.pts[i * 3 + 1], this.pts[i * 3 + 2]);
      const T = this.tmpB;
      if (hasNext) T.set(this.pts[iNext * 3], this.pts[iNext * 3 + 1], this.pts[iNext * 3 + 2]);
      else T.copy(P);
      if (hasPrev) T.sub(this.tmpC.set(this.pts[iPrev * 3], this.pts[iPrev * 3 + 1], this.pts[iPrev * 3 + 2]));
      else T.sub(P);
      const view = this.view.subVectors(camPos, P);
      T.cross(view).normalize().multiplyScalar(this.width * (1 - a) * (0.35 + 0.65 * Math.min(1, used / 6)));
      pos[used * 6] = P.x - T.x;
      pos[used * 6 + 1] = P.y - T.y;
      pos[used * 6 + 2] = P.z - T.z;
      pos[used * 6 + 3] = P.x + T.x;
      pos[used * 6 + 4] = P.y + T.y;
      pos[used * 6 + 5] = P.z + T.z;
      age[used * 2] = a;
      age[used * 2 + 1] = a;
      used++;
    }
    this.ribbon.geometry.setDrawRange(0, Math.max(0, used - 1) * 6);
    if (used > 1) {
      this.ribbonPos.addUpdateRange(0, used * 6);
      this.ribbonAge.addUpdateRange(0, used * 2);
      this.ribbonPos.needsUpdate = true;
      this.ribbonAge.needsUpdate = true;
    }
    this.ribbon.visible = used > 1;
  }

  /** Runtime quality: drop the sparks, keep the ribbon. */
  setSparks(on: boolean) {
    if (this.sparks) this.sparks.visible = on;
  }

  reset() {
    this.hasLast = false;
    this.count = 0;
    this.handVel.set(0, 0, 0);
    this.born.fill(-1e9);
  }

  dispose() {
    this.ribbon.geometry.dispose();
    this.ribbon.material.dispose();
    this.sparks?.geometry.dispose();
    this.sparks?.material.dispose();
  }
}
