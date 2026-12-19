import * as THREE from 'three';
import { clamp, rng } from '../core/math';
import { PALETTE } from './Environment';
import { NOISE_GLSL, SPRITE_FRAG } from './shaders/common';
import { sampleTreePoints, TREE } from './ChristmasTree';
import { sharedGlow } from './textures';
import type { TypographyTargets } from './ChristmasTypography';
import type { FamilyTargets } from './FamilyScene';

/**
 * ParticleExplosion — the "magic" particle system that carries the story:
 *   tree energy  ->  spherical explosion  ->  floating snow field  ->  typography.
 *
 * Hundreds of thousands of particles live in one BufferGeometry and are
 * animated entirely in the vertex shader from closed-form motion equations
 * (explosive impulse + air drag + gravity/buoyancy + curl-like turbulence),
 * so the CPU does no per-particle work per frame.
 */
export class ParticleExplosion {
  readonly group = new THREE.Group();
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private targetAttr: THREE.BufferAttribute;
  private familyAttr: THREE.BufferAttribute;
  private familyColAttr: THREE.BufferAttribute;
  private flash: THREE.Sprite;
  private ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  readonly count: number;

  constructor(count: number, reducedMotion: boolean) {
    this.count = count;
    const r = rng(2024);
    const pos = sampleTreePoints(count, 9);
    const vel = new Float32Array(count * 3);
    const rnd = new Float32Array(count * 4);
    const col = new Float32Array(count * 3);
    const tgt = new Float32Array(count * 4);
    const center = new THREE.Vector3(0, TREE.baseY + TREE.height * 0.4, 0);
    const d = new THREE.Vector3();
    const jitter = new THREE.Vector3();
    const snow = new THREE.Color(0.82, 0.9, 1.0);
    const warm = PALETTE.warmWhite;
    const intensity = reducedMotion ? 0.6 : 1;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      d.set(pos[i3] - center.x, pos[i3 + 1] - center.y, pos[i3 + 2] - center.z);
      randomInSphere(r, jitter);
      d.normalize().multiplyScalar(0.55).add(jitter.normalize());
      d.y += 0.25;
      d.normalize();
      const kindRoll = r();
      const isGold = kindRoll < 0.18;
      const speed = (4 + Math.pow(r(), 1.6) * 21) * (isGold ? 1.3 : 1) * intensity;
      vel[i3] = d.x * speed;
      vel[i3 + 1] = d.y * speed;
      vel[i3 + 2] = d.z * speed;

      let c: THREE.Color;
      if (isGold) c = PALETTE.gold;
      else if (kindRoll < 0.25) c = warm;
      else if (kindRoll < 0.28) c = PALETTE.red;
      else if (kindRoll < 0.3) c = PALETTE.ice;
      else c = snow;
      col[i3] = c.r;
      col[i3 + 1] = c.g;
      col[i3 + 2] = c.b;

      rnd[i * 4] = r(); // size / drag
      rnd[i * 4 + 1] = r(); // phase / tree visibility
      rnd[i * 4 + 2] = r(); // delay / turbulence
      rnd[i * 4 + 3] = r(); // sprite kind / rotation
      tgt[i * 4] = pos[i3];
      tgt[i * 4 + 1] = pos[i3 + 1] + 4;
      tgt[i * 4 + 2] = pos[i3 + 2];
      tgt[i * 4 + 3] = 2;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aVel', new THREE.BufferAttribute(vel, 3));
    geo.setAttribute('aRand', new THREE.BufferAttribute(rnd, 4));
    geo.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    this.targetAttr = new THREE.BufferAttribute(tgt, 4);
    geo.setAttribute('aTarget', this.targetAttr);
    // family portrait targets (filled by setFamily; zero until then)
    this.familyAttr = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    this.familyColAttr = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
    geo.setAttribute('aFamily', this.familyAttr);
    geo.setAttribute('aFamCol', this.familyColAttr);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 5, 0), 60);

    const density = clamp(22000 / count, 0.08, 0.6);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uCharge: { value: 0 },
        uExplode: { value: -1 },
        uForm: { value: 0 },
        uFamily: { value: 0 },
        uFamDensity: { value: clamp(60000 / count, 0.45, 1) },
        uLift: { value: 0 },
        uFade: { value: 1 },
        uPixelRatio: { value: 1 },
        uSize: { value: 1 },
        uDensity: { value: density },
        uCenter: { value: center },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aVel;
        attribute vec4 aRand;
        attribute vec3 aColor;
        attribute vec4 aTarget;
        attribute vec3 aFamily;
        attribute vec3 aFamCol;
        uniform float uFamily, uFamDensity;
        uniform float uTime, uCharge, uExplode, uForm, uLift, uFade, uPixelRatio, uSize, uDensity;
        uniform vec3 uCenter;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vKind;
        varying float vRot;
        ${NOISE_GLSL}
        vec2 rot2(vec2 v, float a){ float c = cos(a), s = sin(a); return vec2(c*v.x - s*v.y, s*v.x + c*v.y); }
        void main(){
          vec3 p = position;
          vec3 col = aColor;
          float alpha;
          float size = 0.35 + aRand.x * 1.25;
          float bright = 1.0;

          if (uExplode < 0.0) {
            // ---- energy gathering around the tree while charging ----
            vec3 radial = normalize(vec3(p.x, 0.0, p.z) + 1e-4);
            float sw = sin(uTime * (1.5 + aRand.z * 2.0) + aRand.y * 40.0);
            p += radial * (0.12 + 0.35 * uCharge) * (0.5 + 0.5 * sw);
            p.xz = rot2(p.xz, uTime * 0.15 * uCharge * (0.5 + aRand.w));
            p.y += sin(uTime * 2.0 + aRand.y * 30.0) * 0.06 + uCharge * fract(uTime * 0.15 + aRand.z) * 0.6;
            float visible = step(aRand.y, 0.025 + uCharge * 0.07);
            alpha = visible * (0.15 + uCharge * 0.45);
            col = mix(col, vec3(1.0, 0.82, 0.5), 0.5 * uCharge);
            size *= 0.6;
          } else {
            // ---- explosion: impulse + drag + gentle gravity, then floating turbulence ----
            float t = uExplode;
            float k = 1.0 + aRand.x * 1.4;
            float e = 1.0 - exp(-k * t);
            vec3 disp = aVel * e / k;
            disp.y -= (1.2 + aRand.z) * (1.0 - exp(-t * 0.22)) * 1.6;
            float settle = smoothstep(0.3, 4.0, t);
            disp += curlish(position * 0.35 + disp * 0.12 + aRand.y * 3.0, uTime * 0.5) * settle * (0.4 + aRand.z * 0.9);
            vec3 q = position + disp - uCenter;
            q.xz = rot2(q.xz, t * 0.025 * (0.4 + aRand.w));
            vec3 pExpl = q + uCenter;

            // golden sparks glow hot at the start, everything flashes
            float flash = exp(-t * 2.6);
            bright = 1.0 + flash * 2.5;
            col = mix(col, vec3(1.0, 0.86, 0.6), flash * 0.7);
            alpha = 0.6;

            // ---- snow gathers into the family portrait ----
            if (uFamily > 0.0) {
              float fd = aRand.z * 0.5;
              float ff = clamp((uFamily - fd) / 0.5, 0.0, 1.0);
              float sf = ff * ff * ff * (ff * (ff * 6.0 - 15.0) + 10.0);
              vec3 dl = pExpl - aFamily;
              // a snow vortex: spiral in around the vertical axis
              float sw = (1.0 - sf) * (3.0 + aRand.w * 2.0);
              dl.xz = rot2(dl.xz, sw * sf * 1.6);
              vec3 pf = aFamily + dl * (1.0 - sf);
              pf += vec3(sin(uTime * 1.3 + aRand.y * 60.0), cos(uTime * 1.1 + aRand.x * 50.0), sin(uTime * 0.9 + aRand.w * 40.0)) * 0.012 * sf;
              pExpl = pf;
              col = mix(col, aFamCol, sf);
              alpha = mix(alpha, uFamDensity, sf);
              bright = mix(bright, 0.85 + 0.25 * (0.5 + 0.5 * sin(uTime * 2.4 + aRand.y * 70.0)) * step(0.9, aRand.w), sf);
              size = mix(size, size * 0.55, sf);
            }
            // ---- formation into the typography ----
            p = pExpl;
            if (uForm > 0.0) {
              float kind = aTarget.w;
              float delay = aRand.z * 0.45;
              float f = clamp((uForm - delay) / 0.55, 0.0, 1.0);
              float s = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
              vec3 tgt = aTarget.xyz + vec3(0.0, uLift, 0.0);
              vec3 dl = pExpl - tgt;
              float swirl = sin(s * 3.14159) * (1.4 + aRand.w);
              dl.xz = rot2(dl.xz, swirl * 0.8);
              dl.xy = rot2(dl.xy, -swirl);
              p = tgt + dl * (1.0 - s);
              p += vec3(sin(uTime * 1.7 + aRand.y * 60.0), cos(uTime * 1.3 + aRand.x * 50.0), sin(uTime * 1.1 + aRand.w * 40.0)) * 0.018 * s;
              vec3 kindCol = kind < 0.5 ? mix(vec3(0.88, 0.94, 1.0), vec3(1.0, 0.85, 0.55), step(0.82, aRand.w)) : kind < 1.5 ? vec3(1.0, 0.78, 0.4) : col;
              col = mix(col, kindCol, s);
              float dens = kind < 0.5 ? uDensity : 1.0;
              alpha = mix(alpha, (kind < 0.5 ? 0.85 : kind < 1.5 ? 0.3 : 0.07) * dens, s);
              bright = mix(bright, kind > 0.5 && kind < 1.5 ? 0.9 : 0.8 + 0.35 * (0.5 + 0.5 * sin(uTime * 3.0 + aRand.y * 80.0)), s);
              size = mix(size, kind < 0.5 ? size * 0.42 : size * 0.6, s);
            }
          }

          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          float dist = -mv.z;
          gl_PointSize = min(64.0, uSize * size * uPixelRatio * 32.0 / max(0.1, dist));
          alpha *= smoothstep(0.4, 2.6, dist) * uFade;
          vColor = col * bright;
          vAlpha = alpha;
          vKind = aRand.w;
          vRot = uTime * (aRand.y - 0.5) * 2.0 + aRand.x * 6.28;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        varying float vKind;
        varying float vRot;
        ${SPRITE_FRAG}
        void main(){
          if (vAlpha < 0.003) discard;
          float a = spriteShape(gl_PointCoord, vKind, vRot);
          gl_FragColor = vec4(vColor * a * vAlpha, 1.0);
        }`,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.renderOrder = 10;
    this.group.add(this.points);

    // explosion flash + shockwave
    this.flash = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: sharedGlow(), color: new THREE.Color(1.0, 0.85, 0.6), opacity: 0, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.flash.position.copy(center);
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.92, 1, 96),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.2, 0.7), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.15;
    this.group.add(this.flash, this.ring);
  }

  get uniforms() {
    return this.points.material.uniforms;
  }

  setTargets(t: TypographyTargets) {
    const arr = this.targetAttr.array as Float32Array;
    const n = Math.min(this.count, t.kinds.length);
    for (let i = 0; i < n; i++) {
      arr[i * 4] = t.positions[i * 3];
      arr[i * 4 + 1] = t.positions[i * 3 + 1];
      arr[i * 4 + 2] = t.positions[i * 3 + 2];
      arr[i * 4 + 3] = t.kinds[i];
    }
    this.targetAttr.needsUpdate = true;
  }

  setFamily(t: FamilyTargets) {
    const a = this.familyAttr.array as Float32Array;
    const c = this.familyColAttr.array as Float32Array;
    a.set(t.positions.subarray(0, a.length));
    c.set(t.colors.subarray(0, c.length));
    this.familyAttr.needsUpdate = true;
    this.familyColAttr.needsUpdate = true;
  }

  reset() {
    const u = this.uniforms;
    u.uFamily.value = 0;
    u.uExplode.value = -1;
    u.uForm.value = 0;
    u.uLift.value = 0;
    u.uFade.value = 1;
    u.uCharge.value = 0;
  }

  update(time: number, pixelRatio: number, explodeT: number) {
    const u = this.uniforms;
    u.uTime.value = time;
    u.uPixelRatio.value = pixelRatio;
    u.uExplode.value = explodeT;
    // flash & shockwave in the first second
    const fm = this.flash.material as THREE.SpriteMaterial;
    if (explodeT >= 0 && explodeT < 3) {
      fm.opacity = Math.exp(-explodeT * 4.0) * 0.9;
      this.flash.scale.setScalar(4 + explodeT * 22);
      const rs = 1 + explodeT * 28;
      this.ring.scale.setScalar(rs);
      this.ring.material.opacity = Math.max(0, Math.exp(-explodeT * 2.4) - 0.02) * 0.9;
    } else {
      fm.opacity = 0;
      this.ring.material.opacity = 0;
    }
  }
}

function randomInSphere(r: () => number, out: THREE.Vector3) {
  const u = r() * 2 - 1;
  const th = r() * Math.PI * 2;
  const s = Math.sqrt(1 - u * u);
  return out.set(s * Math.cos(th), u, s * Math.sin(th));
}
