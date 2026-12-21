import * as THREE from 'three';
import { rng } from '../core/math';
import { NOISE_GLSL, SPRITE_FRAG } from './shaders/common';

/**
 * Realistic falling snow, fully GPU-animated: each flake wraps inside a box
 * that follows the camera, with wind gusts, flutter and depth-based size.
 * A second sparse layer of large out-of-focus flakes sells depth of field.
 */
export class SnowParticleSystem {
  readonly group = new THREE.Group();
  private mats: THREE.ShaderMaterial[] = [];

  constructor(count: number, reducedMotion: boolean) {
    this.group.add(this.makeLayer(count, 70, 32, 70, 1.0, 0.85, false, reducedMotion));
    this.group.add(this.makeLayer(Math.max(60, Math.floor(count / 60)), 14, 10, 10, 6.5, 0.22, true, reducedMotion));
  }

  private makeLayer(n: number, bx: number, by: number, bz: number, size: number, opacity: number, bokeh: boolean, reduced: boolean) {
    const r = rng(bokeh ? 99 : 41);
    const geo = new THREE.BufferGeometry();
    const p = new Float32Array(n * 3);
    const a = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      p.set([(r() - 0.5) * bx, r() * by, (r() - 0.5) * bz], i * 3);
      a.set([0.5 + r(), r() * 100, r(), r()], i * 4);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(p, 3));
    geo.setAttribute('aRand', new THREE.BufferAttribute(a, 4));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uBox: { value: new THREE.Vector3(bx, by, bz) },
        uCenter: { value: new THREE.Vector3() },
        uSize: { value: size },
        uOpacity: { value: opacity },
        uPixelRatio: { value: 1 },
        uSpeed: { value: reduced ? 0.35 : 1 },
        uWind: { value: new THREE.Vector2(0.35, 0.05) },
        uBokeh: { value: bokeh ? 1 : 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec4 aRand;
        uniform float uTime, uSize, uPixelRatio, uSpeed, uBokeh;
        uniform vec3 uBox, uCenter;
        uniform vec2 uWind;
        varying float vAlpha; varying float vKind; varying float vRot;
        ${NOISE_GLSL}
        void main(){
          float t = uTime * uSpeed;
          vec3 p = position;
          float fall = (0.55 + aRand.x * 0.6) * (uBokeh > 0.5 ? 0.6 : 1.0);
          p.y -= t * fall;
          float gust = 0.6 + 0.4 * sin(t * 0.21 + aRand.y);
          p.x += t * uWind.x * gust + sin(t * (0.6 + aRand.z) + aRand.y) * 0.45;
          p.z += t * uWind.y + cos(t * (0.5 + aRand.w) + aRand.y * 1.3) * 0.35;
          // wrap inside a box centred on the camera
          vec3 rel = p - uCenter;
          rel.x = mod(rel.x + uBox.x * 0.5, uBox.x) - uBox.x * 0.5;
          rel.z = mod(rel.z + uBox.z * 0.5, uBox.z) - uBox.z * 0.5;
          rel.y = uBokeh > 0.5 ? mod(p.y - uCenter.y + uBox.y * 0.5, uBox.y) : mod(p.y, uBox.y);
          vec3 wp = vec3(uCenter.x + rel.x, rel.y - 1.0, uCenter.z + rel.z);
          if (uBokeh > 0.5) wp.y = uCenter.y - uBox.y * 0.5 + rel.y;
          vec4 mv = viewMatrix * vec4(wp, 1.0);
          gl_Position = projectionMatrix * mv;
          float dist = -mv.z;
          gl_PointSize = uSize * (0.6 + aRand.z * 0.9) * uPixelRatio * 40.0 / max(0.5, dist);
          float edge = smoothstep(0.0, 2.0, rel.y) * smoothstep(uBox.y, uBox.y - 3.0, rel.y);
          vAlpha = edge * (uBokeh > 0.5 ? smoothstep(0.8, 3.0, dist) : smoothstep(0.3, 2.5, dist) * exp(-dist * 0.025));
          vKind = uBokeh > 0.5 ? 0.0 : aRand.w;
          vRot = t * (aRand.z - 0.5) * 2.0 + aRand.y;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uOpacity, uBokeh;
        varying float vAlpha; varying float vKind; varying float vRot;
        ${SPRITE_FRAG}
        void main(){
          float a;
          if (uBokeh > 0.5) {
            vec2 p = gl_PointCoord * 2.0 - 1.0; float r = length(p); if (r > 1.0) discard;
            a = smoothstep(1.0, 0.75, r) * (0.55 + 0.45 * smoothstep(0.5, 0.95, r));
          } else {
            a = spriteShape(gl_PointCoord, vKind, vRot);
          }
          gl_FragColor = vec4(vec3(0.86, 0.93, 1.0) * a * vAlpha * uOpacity, 1.0);
        }`,
    });
    this.mats.push(mat);
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = 5;
    return pts;
  }

  update(time: number, pixelRatio: number, camera: THREE.Camera) {
    for (const m of this.mats) {
      m.uniforms.uTime.value = time;
      m.uniforms.uPixelRatio.value = pixelRatio;
      m.uniforms.uCenter.value.copy(camera.position);
    }
  }

  /** Runtime quality adaptation: draw only a fraction of the flakes (their order is random). */
  setFraction(f: number) {
    for (const o of this.group.children) {
      const pts = o as THREE.Points;
      const n = pts.geometry?.attributes.position?.count;
      if (n) pts.geometry.setDrawRange(0, Math.max(1, Math.floor(n * f)));
    }
  }

  setIntensity(v: number) {
    this.mats[0].uniforms.uOpacity.value = 0.85 * v;
    this.mats[1].uniforms.uOpacity.value = 0.22 * v;
  }
}
