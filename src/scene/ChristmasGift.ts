import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { clamp, easeOutBack, easeOutCubic, rng, smoothstep } from '../core/math';
import type { QualitySettings } from '../core/quality';
import { PALETTE } from './Environment';
import { addSnowCover } from './materials';
import { NOISE_GLSL } from './shaders/common';
import { makeShadowTexture, makeWrappingTexture, sharedGlow } from './textures';

type GiftStyle = 'red' | 'gold' | 'ice' | 'white';

let wrapTex: THREE.Texture | null = null;

/** Builds a wrapped gift box (body, lid, 3D ribbons, bow). Unit: `size` = box width. */
export function buildGiftBox(opts: { size: number; style: GiftStyle; envMap: THREE.Texture; shadows: boolean; detail: 'low' | 'high'; hero?: boolean }) {
  const s = opts.size;
  const seg = opts.detail === 'high' ? 4 : 2;
  const group = new THREE.Group();
  const lid = new THREE.Group();

  if (opts.style === 'red' && !wrapTex) wrapTex = makeWrappingTexture();
  const paperColor: Record<GiftStyle, THREE.Color> = {
    red: new THREE.Color('#ffffff'),
    gold: new THREE.Color('#d8b06a'),
    ice: new THREE.Color('#cfe6fb'),
    white: PALETTE.warmWhite.clone(),
  };
  const ribbonColor: Record<GiftStyle, THREE.Color> = {
    red: PALETTE.gold.clone(),
    gold: PALETTE.red.clone(),
    ice: new THREE.Color('#e9eef5'),
    white: PALETTE.red.clone(),
  };
  const paper = addSnowCover(
    new THREE.MeshPhysicalMaterial({
      color: paperColor[opts.style],
      map: opts.style === 'red' ? wrapTex : null,
      roughness: opts.style === 'gold' ? 0.3 : 0.48,
      metalness: opts.style === 'gold' ? 0.6 : 0.05,
      sheen: 0.7,
      sheenColor: new THREE.Color('#ffd7a0'),
      clearcoat: 0.35,
      clearcoatRoughness: 0.4,
      envMap: opts.envMap,
      envMapIntensity: 0.9,
    }),
    { amount: 0.3, scale: 5 / s, sparkle: 1.5 },
  );
  if (wrapTex && opts.style === 'red') {
    paper.map = wrapTex;
  }
  const ribbon = new THREE.MeshStandardMaterial({
    color: ribbonColor[opts.style],
    metalness: opts.style === 'red' ? 0.95 : 0.4,
    roughness: 0.22,
    emissive: ribbonColor[opts.style],
    emissiveIntensity: opts.hero ? 0.35 : 0.08,
    envMap: opts.envMap,
    envMapIntensity: 1.4,
  });

  const bodyH = s * 0.82;
  const body = new THREE.Mesh(new RoundedBoxGeometry(s, bodyH, s, seg, s * 0.03), paper);
  body.position.y = bodyH / 2;
  const lidH = s * 0.18;
  const lidMesh = new THREE.Mesh(new RoundedBoxGeometry(s * 1.06, lidH, s * 1.06, seg, s * 0.03), paper);
  lid.position.y = bodyH + lidH / 2 - s * 0.02;
  lid.add(lidMesh);

  const rw = s * 0.15;
  const band1 = new THREE.Mesh(new THREE.BoxGeometry(rw, bodyH * 0.999, s * 1.012), ribbon);
  band1.position.y = bodyH / 2;
  const band2 = band1.clone();
  band2.rotation.y = Math.PI / 2;
  const lidBand1 = new THREE.Mesh(new THREE.BoxGeometry(rw, lidH * 1.02, s * 1.072), ribbon);
  const lidBand2 = lidBand1.clone();
  lidBand2.rotation.y = Math.PI / 2;
  lid.add(lidBand1, lidBand2);

  // Bow: two looped ribbons + tails + knot
  const loopGeo = new THREE.TorusGeometry(s * 0.2, s * 0.04, 10, opts.detail === 'high' ? 40 : 20);
  loopGeo.scale(1, 0.62, 2.0);
  for (const side of [-1, 1]) {
    const loop = new THREE.Mesh(loopGeo, ribbon);
    loop.position.set(side * s * 0.17, lidH / 2 + s * 0.11, 0);
    loop.rotation.set(0, 0, side * 0.55);
    lid.add(loop);
    const tail = new THREE.Mesh(new THREE.BoxGeometry(s * 0.09, s * 0.012, s * 0.34), ribbon);
    tail.position.set(side * s * 0.09, lidH / 2 + s * 0.01, s * 0.2);
    tail.rotation.set(0.15, side * 0.5, 0);
    lid.add(tail);
  }
  const knot = new THREE.Mesh(new THREE.SphereGeometry(s * 0.075, 16, 12), ribbon);
  knot.scale.set(1, 0.8, 1.1);
  knot.position.y = lidH / 2 + s * 0.05;
  lid.add(knot);

  group.add(body, band1, band2, lid);
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = opts.shadows;
      m.receiveShadow = opts.shadows;
    }
  });
  return { group, lid, ribbon, paper, height: bodyH + lidH };
}

/**
 * ChristmasGift — the final reward. Emerges from beneath the snow, floats,
 * opens its lid with a burst of golden light and emits sparkles.
 */
export class ChristmasGift {
  readonly group = new THREE.Group();
  private box: ReturnType<typeof buildGiftBox>;
  private holder = new THREE.Group();
  private sparkles: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private beamMat: THREE.ShaderMaterial;
  private halo: THREE.Sprite;
  private light: THREE.PointLight;
  private shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private edges: THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial>;
  private revealStart = -1;
  readonly size = 2.3;

  constructor(q: QualitySettings, envMap: THREE.Texture) {
    this.box = buildGiftBox({ size: this.size, style: 'red', envMap, shadows: q.shadows, detail: 'high', hero: true });
    this.box.group.position.y = 0;
    this.holder.add(this.box.group);
    this.group.add(this.holder);

    // glowing edges on the lid rim
    const edgeGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(this.size * 1.065, this.size * 0.185, this.size * 1.065));
    this.edges = new THREE.LineSegments(
      edgeGeo,
      new THREE.LineBasicMaterial({ color: new THREE.Color(2.2, 1.6, 0.7), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.box.lid.add(this.edges);

    // sparkles (GPU-animated orbit + rise + ground burst)
    const n = q.tier === 'low' ? 1500 : 4000;
    const r = rng(77);
    const geo = new THREE.BufferGeometry();
    const seeds = new Float32Array(n * 4);
    const cols = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      seeds.set([r() * Math.PI * 2, 0.9 + Math.pow(r(), 0.6) * 3.2, r(), r()], i * 4);
      const c = r() < 0.6 ? PALETTE.gold : r() < 0.7 ? PALETTE.warmWhite : PALETTE.ice;
      cols.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    geo.setAttribute('aColor', new THREE.BufferAttribute(cols, 3));
    this.sparkles = new THREE.Points(
      geo,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uTime: { value: 0 }, uReveal: { value: -1 }, uPixelRatio: { value: 1 }, uStrength: { value: 0 } },
        vertexShader: /* glsl */ `
          attribute vec4 aSeed; attribute vec3 aColor;
          uniform float uTime, uReveal, uPixelRatio, uStrength;
          varying vec3 vColor; varying float vAlpha;
          void main(){
            float t = uTime;
            float life = fract(aSeed.z + t * (0.08 + aSeed.w * 0.12));
            float ang = aSeed.x + t * (0.25 + aSeed.w * 0.5) + life * 2.0;
            float rad = aSeed.y * (0.6 + 0.4 * life);
            vec3 p = vec3(cos(ang) * rad, life * 6.0, sin(ang) * rad);
            // burst ring of snow when the gift breaks the surface
            float bt = uReveal;
            if (bt >= 0.0 && bt < 2.5 && aSeed.w < 0.5) {
              float k = 1.0 - exp(-bt * 3.0);
              vec3 b = vec3(cos(aSeed.x) * (1.5 + aSeed.y * 2.2) * k, (aSeed.z * 3.5) * k - 2.2 * bt * bt, sin(aSeed.x) * (1.5 + aSeed.y * 2.2) * k);
              b.y = max(b.y, 0.0);
              p = mix(b, p, smoothstep(1.4, 2.5, bt));
            }
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            float tw = 0.6 + 0.4 * sin(t * 9.0 + aSeed.x * 40.0);
            vAlpha = uStrength * smoothstep(0.0, 0.1, life) * smoothstep(1.0, 0.6, life) * tw;
            vColor = aColor * 1.3;
            gl_PointSize = (2.0 + aSeed.w * 4.0) * uPixelRatio * 26.0 / -mv.z;
          }`,
        fragmentShader: /* glsl */ `
          varying vec3 vColor; varying float vAlpha;
          void main(){ vec2 p = gl_PointCoord*2.0-1.0; float r2 = dot(p,p); if(r2>1.0) discard;
            float a = exp(-r2*5.0) + pow(max(0.0, 1.0 - abs(p.x)*8.0), 2.0) * (1.0 - abs(p.y)) * 0.6 + pow(max(0.0, 1.0 - abs(p.y)*8.0), 2.0) * (1.0 - abs(p.x)) * 0.6;
            gl_FragColor = vec4(vColor * a * vAlpha, 1.0); }`,
      }),
    );
    this.sparkles.frustumCulled = false;
    this.group.add(this.sparkles);

    // light beam from the opened lid
    this.beamMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 }, uOpacity: { value: 0 } },
      vertexShader: /* glsl */ `varying vec2 vUv; varying vec3 vN; varying vec3 vV;
        void main(){ vUv = uv; vec4 wp = modelMatrix * vec4(position,1.0); vN = normalize(mat3(modelMatrix)*normal); vV = normalize(cameraPosition - wp.xyz); gl_Position = projectionMatrix * viewMatrix * wp; }`,
      fragmentShader: /* glsl */ `uniform float uTime, uOpacity; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
        ${NOISE_GLSL}
        void main(){ float edge = pow(abs(dot(vN, vV)), 2.0);
          float fade = smoothstep(1.0, 0.0, vUv.y) * smoothstep(0.0, 0.06, vUv.y);
          float streak = 0.5 + 0.5 * vnoise(vec3(vUv.x * 24.0, vUv.y * 3.0 - uTime * 0.6, 0.0));
          gl_FragColor = vec4(vec3(1.0, 0.78, 0.42) * edge * fade * streak * uOpacity, 1.0); }`,
    });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 0.9, 9, 40, 1, true), this.beamMat);
    beam.position.y = this.box.height + 4.5;
    this.box.group.add(beam);

    this.halo = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: sharedGlow(), color: new THREE.Color(1.0, 0.7, 0.35), opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
    );
    this.halo.scale.set(9, 9, 1);
    this.halo.position.set(0, 1.8, -2.5);
    this.group.add(this.halo);

    this.light = new THREE.PointLight(new THREE.Color('#ffcf88'), 0, 30, 1.4);
    this.light.position.set(0, 5.5, 5.5);
    this.group.add(this.light);

    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(5, 5),
      new THREE.MeshBasicMaterial({ map: makeShadowTexture(), transparent: true, opacity: 0, depthWrite: false }),
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = 0.03;
    this.group.add(this.shadow);

    this.reset();
  }

  reset() {
    this.revealStart = -1;
    this.group.visible = false;
    this.holder.position.y = -3.6;
  }

  reveal(time: number) {
    this.revealStart = time;
    this.group.visible = true;
  }

  /** 0..1 progress of the reveal sequence (for the state machine). */
  progress(time: number): number {
    if (this.revealStart < 0) return 0;
    return clamp((time - this.revealStart) / 4.6);
  }

  update(time: number, pixelRatio: number) {
    if (this.revealStart < 0) return;
    const t = time - this.revealStart;
    const rise = easeOutBack(clamp((t - 0.5) / 2.4), 1.2);
    const float = smoothstep(2.9, 4.0, t);
    const bob = Math.sin(time * 1.3) * 0.12 * float;
    this.holder.position.y = -3.6 + rise * 3.6 + float * 0.45 + bob;
    this.holder.rotation.y = -1.6 + easeOutCubic(clamp((t - 0.5) / 3.0)) * 1.95 + Math.sin(time * 0.4) * 0.08 * float;
    // lid pops open slightly, releasing the light
    const lidT = easeOutBack(clamp((t - 3.2) / 0.9), 2.2);
    this.box.lid.position.y = this.size * 0.82 + this.size * 0.07 + lidT * 0.28;
    this.box.lid.rotation.z = lidT * 0.08;
    this.box.ribbon.emissiveIntensity = 0.35 + smoothstep(2.5, 4, t) * 0.5 + Math.sin(time * 2.4) * 0.1;
    this.edges.material.opacity = smoothstep(2.5, 4, t) * (0.8 + Math.sin(time * 3) * 0.2);
    this.beamMat.uniforms.uTime.value = time;
    this.beamMat.uniforms.uOpacity.value = smoothstep(3.2, 4.2, t) * (0.28 + Math.sin(time * 1.7) * 0.05);
    (this.halo.material as THREE.SpriteMaterial).opacity = smoothstep(1.5, 4, t) * 0.16;
    this.light.intensity = smoothstep(0.8, 3.8, t) * 14;
    this.shadow.material.opacity = smoothstep(0.6, 2.2, t) * (0.65 - float * 0.2);
    this.shadow.scale.setScalar(1 + float * 0.15);
    const u = this.sparkles.material.uniforms;
    u.uTime.value = time;
    u.uReveal.value = t - 0.6;
    u.uPixelRatio.value = pixelRatio;
    u.uStrength.value = smoothstep(0.4, 1.0, t);
  }
}
