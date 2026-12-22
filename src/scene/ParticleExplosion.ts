import * as THREE from 'three';
import { clamp, rng } from '../core/math';
import { PALETTE } from './Environment';
import { NOISE_GLSL, SPRITE_FRAG } from './shaders/common';
import { sampleTreePoints, TREE } from './ChristmasTree';
import { sharedGlow } from './textures';
import type { TypographyTargets } from './ChristmasTypography';
import { IS_FAMILY } from '../core/edition';
import type { FamilyTargets } from './PhotoDiorama';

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
  private familyAttr: THREE.BufferAttribute | null = null;
  private familyColAttr: THREE.BufferAttribute | null = null;
  private flash: THREE.Sprite;
  private ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private burstSprite: THREE.Sprite;
  private burstStart = -100;
  private center: THREE.Vector3;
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

    const grp = new Float32Array(count);
    const starY = TREE.topY - 0.1;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const isStar = pos[i3 + 1] > starY;
      d.set(pos[i3] - center.x, pos[i3 + 1] - center.y, pos[i3 + 2] - center.z);
      randomInSphere(r, jitter);
      // Mostly horizontal-outward from the trunk axis (not a sphere around one point),
      // so the cloud keeps the memory of the tree's cone as it dissolves.
      const radial = new THREE.Vector3(pos[i3], 0, pos[i3 + 2]);
      if (radial.lengthSq() < 1e-4) radial.set(jitter.x, 0, jitter.z);
      radial.normalize();
      d.copy(radial).multiplyScalar(0.75).add(jitter.multiplyScalar(0.6));
      d.y += 0.35;
      d.normalize();

      // velocity groups: 0 = golden sparks (fast), 1 = snow (medium), 2 = floaters (slow, buoyant)
      const kindRoll = r();
      const g = isStar ? 0 : kindRoll < 0.16 ? 0 : kindRoll < 0.72 ? 1 : 2;
      const base = g === 0 ? 9 + Math.pow(r(), 1.4) * 15 : g === 1 ? 3.5 + Math.pow(r(), 1.6) * 9 : 0.8 + r() * 2.4;
      let speed = base * intensity;
      if (isStar) {
        // the star releases first, rising in a soft golden fountain
        d.set(jitter.x * 0.5, 1.0, jitter.z * 0.5).normalize();
        speed = (2.5 + r() * 5) * intensity;
      }
      vel[i3] = d.x * speed;
      vel[i3 + 1] = d.y * speed;
      vel[i3 + 2] = d.z * speed;
      grp[i] = isStar ? 3 : g;

      let c: THREE.Color;
      if (isStar || g === 0) c = PALETTE.gold;
      else if (kindRoll < 0.22) c = warm;
      else if (kindRoll < 0.25) c = PALETTE.red;
      else if (kindRoll < 0.28) c = PALETTE.ice;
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
    geo.setAttribute('aGroup', new THREE.BufferAttribute(grp, 1));
    this.targetAttr = new THREE.BufferAttribute(tgt, 4);
    geo.setAttribute('aTarget', this.targetAttr);
    if (IS_FAMILY) {
      // where each flake lands in the family photo (filled by setFamily once the photo has loaded)
      this.familyAttr = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
      this.familyColAttr = new THREE.BufferAttribute(new Float32Array(count * 3), 3);
      geo.setAttribute('aFamily', this.familyAttr);
      geo.setAttribute('aFamCol', this.familyColAttr);
    }
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 5, 0), 60);

    const density = clamp(22000 / count, 0.08, 0.6);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      defines: IS_FAMILY ? { FAMILY: '' } : {},
      uniforms: {
        uFamily: { value: 0 }, // 0..1: the snow gathers into the family photo
        uFamSolid: { value: 0 }, // opacity of the photo itself; its flakes melt into it
        uFamDensity: { value: clamp(60000 / count, 0.45, 1) },
        uTime: { value: 0 },
        uCharge: { value: 0 },
        uExplode: { value: -1 },
        uForm: { value: 0 },
        uLift: { value: 0 },
        uFade: { value: 1 },
        uPixelRatio: { value: 1 },
        uSize: { value: 1 },
        uDensity: { value: density },
        uCenter: { value: center },
        uPre: { value: 0 }, // energy pulse before release, 0..1
        uKeep: { value: 1 }, // runtime quality: fraction of particles drawn
        uSpin: { value: 0 }, // accumulated clockwise hand rotation (rad)
        uTextCenter: { value: new THREE.Vector3(0, 5, 0) },
        uTop: { value: TREE.topY },
        uHeight: { value: TREE.height },
        uStarY: { value: starY },
        uHand: { value: new THREE.Vector3(0, -100, 0) }, // palm in the scene (light-trail stage)
        uHandVel: { value: new THREE.Vector3() },
        uHandStr: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aVel;
        attribute vec4 aRand;
        attribute vec3 aColor;
        attribute vec4 aTarget;
        attribute float aGroup;
        #ifdef FAMILY
        attribute vec3 aFamily;
        attribute vec3 aFamCol;
        uniform float uFamily, uFamDensity, uFamSolid;
        #endif
        uniform float uTime, uCharge, uExplode, uForm, uLift, uFade, uPixelRatio, uSize, uDensity;
        uniform float uPre, uKeep, uSpin, uTop, uHeight, uStarY;
        uniform vec3 uCenter, uTextCenter, uHand, uHandVel;
        uniform float uHandStr;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vKind;
        varying float vRot;
        ${NOISE_GLSL}
        vec2 rot2(vec2 v, float a){ float c = cos(a), s = sin(a); return vec2(c*v.x - s*v.y, s*v.x + c*v.y); }
        void main(){
          // runtime quality adaptation: drop a stable random subset (no popping order)
          if (fract(aRand.w * 7.13 + aRand.x * 3.7) > uKeep) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            gl_PointSize = 0.0;
            vColor = vec3(0.0); vAlpha = 0.0; vKind = 0.0; vRot = 0.0;
            return;
          }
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
            // the energy pulse lights up more and more of the tree's particles
            float visible = step(aRand.y, 0.025 + uCharge * 0.07 + uPre * uPre * 0.6);
            alpha = visible * (0.15 + uCharge * 0.45 + uPre * 0.25);
            col = mix(col, vec3(1.0, 0.82, 0.5), 0.5 * uCharge + 0.3 * uPre);
            bright = 1.0 + uPre * 1.5;
            size *= 0.6 + uPre * 0.3;
          } else {
            // ---- dissolve: the star goes first, then a wave runs down the tree ----
            float isStar = step(2.5, aGroup);
            float h01 = clamp((uTop - position.y) / uHeight, 0.0, 1.0);
            float release = mix(0.1 + h01 * 0.6 + aRand.z * 0.16, aRand.z * 0.08, isStar);
            float t = max(0.0, uExplode - release);
            float waiting = 1.0 - step(release, uExplode); // still part of the glowing tree
            // impulse + drag, group-specific gravity / buoyancy, then floating turbulence
            float k = aGroup < 0.5 ? 1.5 + aRand.x * 1.2 : aGroup < 1.5 ? 1.0 + aRand.x * 1.2 : 0.8 + aRand.x * 0.5;
            float e = 1.0 - exp(-k * t);
            vec3 disp = aVel * e / k;
            float grav = aGroup < 0.5 ? 1.5 : aGroup < 1.5 ? 0.9 : aGroup < 2.5 ? -0.35 : -0.15;
            disp.y -= grav * (1.0 + aRand.z) * (1.0 - exp(-t * 0.25)) * 1.4;
            float settle = smoothstep(0.3, 4.0, t);
            disp += curlish(position * 0.35 + disp * 0.12 + aRand.y * 3.0, uTime * 0.5) * settle * (0.4 + aRand.z * 0.9);
            vec3 q = position + disp - uCenter;
            q.xz = rot2(q.xz, t * 0.025 * (0.4 + aRand.w));
            vec3 pExpl = q + uCenter;
            // shimmer in place while waiting for the wave
            pExpl += waiting * vec3(sin(uTime * 3.0 + aRand.y * 40.0), sin(uTime * 2.3 + aRand.x * 30.0), 0.0) * 0.03;

            // each particle flashes as it is released (the flash travels down the tree)
            float flash = (1.0 - waiting) * exp(-t * 2.4);
            float groupBright = aGroup < 0.5 ? 1.5 : aGroup < 1.5 ? 1.0 : 0.75;
            groupBright = mix(groupBright, 2.0, isStar);
            bright = groupBright * (1.0 + flash * 2.2) + waiting * 0.9;
            col = mix(col, vec3(1.0, 0.86, 0.6), max(flash * 0.7, waiting * 0.55));
            alpha = mix(0.6, 0.75, waiting) * (aGroup > 1.5 && aGroup < 2.5 ? 0.7 : 1.0);
            size *= aGroup < 0.5 ? 0.8 : aGroup < 1.5 ? 1.0 : 1.3;
            size *= 1.0 + isStar * 0.5;

            // ---- the floating snow parts around the moving hand and is swept along its path ----
            if (uHandStr > 0.001) {
              vec3 dh = pExpl - uHand;
              float near = exp(-dot(dh, dh) / 2.4) * uHandStr;
              pExpl += (uHandVel * 0.05 + normalize(dh + vec3(1e-4)) * 0.45) * near;
            }

            #ifdef FAMILY
            // ---- the snow spirals in and becomes the family photo ----
            if (uFamily > 0.0) {
              float ff = clamp((uFamily - aRand.z * 0.5) / 0.5, 0.0, 1.0);
              float sf = ff * ff * ff * (ff * (ff * 6.0 - 15.0) + 10.0);
              vec3 df = pExpl - aFamily;
              df.xz = rot2(df.xz, (1.0 - sf) * (3.0 + aRand.w * 2.0) * sf * 1.6);
              df.xy = rot2(df.xy, -uSpin * (0.2 + 0.35 * aRand.w) * (1.0 - sf)); // clockwise with the hand
              pExpl = aFamily + df * (1.0 - sf);
              pExpl += vec3(sin(uTime * 1.3 + aRand.y * 60.0), cos(uTime * 1.1 + aRand.x * 50.0), sin(uTime * 0.9 + aRand.w * 40.0)) * 0.012 * sf;
              float twinkle = (0.5 + 0.5 * sin(uTime * 2.4 + aRand.y * 70.0)) * step(0.9, aRand.w);
              col = mix(col, aFamCol, sf);
              alpha = mix(alpha, uFamDensity * (1.0 - uFamSolid * 0.985), sf);
              bright = mix(bright, 0.85 + 0.25 * twinkle, sf);
              size = mix(size, size * 0.55, sf);
            }
            #endif

            // ---- formation into the typography ----
            p = pExpl;
            if (uForm > 0.0) {
              float kind = aTarget.w;
              // 0-20%: snow drifts toward the centre; 20-40% circular motion following the hand
              float gather = smoothstep(0.0, 0.4, uForm);
              // text strokes form from ~18% to 100% (staggered), the golden helix earlier
              float delay = aRand.z * (kind > 0.5 && kind < 1.5 ? 0.2 : 0.4);
              float start = kind > 0.5 && kind < 1.5 ? 0.12 : 0.18;
              float f = clamp((uForm - start - delay) / (1.0 - start - (kind > 0.5 && kind < 1.5 ? 0.2 : 0.4)), 0.0, 1.0);
              float s = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
              vec3 rel = pExpl - uTextCenter;
              rel *= 1.0 - 0.38 * gather * (1.0 - s);
              // clockwise on screen = negative rotation about +z; driven by the hand's turn
              rel.xy = rot2(rel.xy, -uSpin * (0.3 + 0.5 * aRand.w) * (1.0 - s));
              vec3 drifted = uTextCenter + rel;
              vec3 tgt = aTarget.xyz + vec3(0.0, uLift, 0.0);
              vec3 dl = drifted - tgt;
              float swirl = sin(s * 3.14159) * (1.4 + aRand.w);
              dl.xz = rot2(dl.xz, swirl * 0.8);
              dl.xy = rot2(dl.xy, -swirl);
              p = tgt + dl * (1.0 - s);
              p += vec3(sin(uTime * 1.7 + aRand.y * 60.0), cos(uTime * 1.3 + aRand.x * 50.0), sin(uTime * 1.1 + aRand.w * 40.0)) * 0.018 * s;
              vec3 kindCol = kind < 0.5 ? mix(vec3(0.88, 0.94, 1.0), vec3(1.0, 0.85, 0.55), step(0.82, aRand.w)) : kind < 1.5 ? vec3(1.0, 0.78, 0.4) : col;
              col = mix(col, kindCol, s);
              float dens = kind < 0.5 ? uDensity : 1.0;
              alpha = mix(alpha, (kind < 0.5 ? 0.85 : kind < 1.5 ? 0.3 : 0.07) * dens, s);
              // golden lights intensify toward completion
              float goldBoost = kind > 0.5 && kind < 1.5 ? 0.9 + 0.6 * smoothstep(0.7, 1.0, uForm) : 0.8 + 0.35 * (0.5 + 0.5 * sin(uTime * 3.0 + aRand.y * 80.0));
              bright = mix(bright, goldBoost, s);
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
    // light burst when the greeting completes
    this.burstSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: sharedGlow(), color: new THREE.Color(1.0, 0.86, 0.55), opacity: 0, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.center = center;
    this.group.add(this.flash, this.ring, this.burstSprite);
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
    // centre of the lettering: the point the snow gathers around while the hand circles
    let cx = 0, cy = 0, cz = 0, m = 0;
    for (let i = 0; i < n; i += 7) {
      if (t.kinds[i] !== 0) continue;
      cx += t.positions[i * 3];
      cy += t.positions[i * 3 + 1];
      cz += t.positions[i * 3 + 2];
      m++;
    }
    if (m) (this.uniforms.uTextCenter.value as THREE.Vector3).set(cx / m, cy / m, cz / m);
  }

  setFamily(t: FamilyTargets) {
    if (!this.familyAttr || !this.familyColAttr) return;
    (this.familyAttr.array as Float32Array).set(t.positions);
    (this.familyColAttr.array as Float32Array).set(t.colors);
    this.familyAttr.needsUpdate = true;
    this.familyColAttr.needsUpdate = true;
  }

  reset() {
    const u = this.uniforms;
    u.uFamily.value = 0;
    u.uFamSolid.value = 0;
    u.uExplode.value = -1;
    u.uForm.value = 0;
    u.uLift.value = 0;
    u.uFade.value = 1;
    u.uCharge.value = 0;
    u.uPre.value = 0;
    u.uSpin.value = 0;
    this.burstStart = -100;
  }

  burst(time: number) {
    this.burstStart = time;
  }

  update(time: number, pixelRatio: number, explodeT: number) {
    const u = this.uniforms;
    u.uTime.value = time;
    u.uPixelRatio.value = pixelRatio;
    u.uExplode.value = explodeT;
    // flash & shockwave in the first second
    const fm = this.flash.material as THREE.SpriteMaterial;
    if (explodeT >= 0 && explodeT < 3) {
      // brief golden flash that rises with the star, and a soft ground ripple
      fm.opacity = Math.exp(-explodeT * 5.0) * 0.7;
      this.flash.scale.setScalar(5 + explodeT * 16);
      this.flash.position.set(this.center.x, this.center.y + 2.5 + explodeT * 1.5, this.center.z);
      const rs = 1 + explodeT * 22;
      this.ring.scale.setScalar(rs);
      this.ring.material.opacity = Math.max(0, Math.exp(-explodeT * 2.8) - 0.02) * 0.55;
    } else {
      fm.opacity = 0;
      this.ring.material.opacity = 0;
    }
    const bt = time - this.burstStart;
    const bm = this.burstSprite.material as THREE.SpriteMaterial;
    if (bt >= 0 && bt < 2.5) {
      const c = u.uTextCenter.value as THREE.Vector3;
      this.burstSprite.position.set(c.x, c.y + (u.uLift.value as number), c.z + 0.5);
      bm.opacity = Math.sin(Math.min(1, bt / 0.15) * Math.PI * 0.5) * Math.exp(-bt * 2.2) * 0.85;
      this.burstSprite.scale.setScalar(3 + bt * 14);
    } else bm.opacity = 0;
  }
}

function randomInSphere(r: () => number, out: THREE.Vector3) {
  const u = r() * 2 - 1;
  const th = r() * Math.PI * 2;
  const s = Math.sqrt(1 - u * u);
  return out.set(s * Math.cos(th), u, s * Math.sin(th));
}
