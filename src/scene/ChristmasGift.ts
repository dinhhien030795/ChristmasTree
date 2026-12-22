import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { clamp, easeInOutCubic, easeOutBack, easeOutCubic, rng, smoothstep } from '../core/math';
import type { QualitySettings } from '../core/quality';
import { PALETTE } from './Environment';
import { addSnowCover } from './materials';
import { NOISE_GLSL } from './shaders/common';
import { makeShadowTexture, makeWrappingTexture, sharedGlow } from './textures';

/** Held breath before the lid lets go (s), and the whole unwrap (s) until the next stage may begin. */
export const ANTICIPATION = 0.7;
export const OPEN_SECONDS = 3.8;

type GiftStyle = 'red' | 'gold' | 'ice' | 'white' | 'velvet';

let wrapTex: THREE.Texture | null = null;

/** Builds a wrapped gift box (body, lid, 3D ribbons, bow). Unit: `size` = box width. */
export function buildGiftBox(opts: { size: number; style: GiftStyle; envMap: THREE.Texture; shadows: boolean; detail: 'low' | 'high'; hero?: boolean }) {
  const s = opts.size;
  const seg = opts.detail === 'high' ? 4 : 2;
  const group = new THREE.Group();
  const lid = new THREE.Group();

  if (opts.style === 'red' && !wrapTex) wrapTex = makeWrappingTexture();
  const velvet = opts.style === 'velvet';
  const paperColor: Record<GiftStyle, THREE.Color> = {
    red: new THREE.Color('#ffffff'),
    gold: new THREE.Color('#d8b06a'),
    ice: new THREE.Color('#cfe6fb'),
    white: PALETTE.warmWhite.clone(),
    velvet: new THREE.Color('#6a0b1a'),
  };
  const ribbonColor: Record<GiftStyle, THREE.Color> = {
    red: PALETTE.gold.clone(),
    gold: PALETTE.red.clone(),
    ice: new THREE.Color('#e9eef5'),
    white: PALETTE.red.clone(),
    velvet: new THREE.Color('#e6c68c'), // champagne gold satin
  };
  const paper = addSnowCover(
    velvet
      ? // deep red velvet: matte body, soft sheen that brightens at grazing angles
        new THREE.MeshPhysicalMaterial({
          color: paperColor.velvet,
          roughness: 0.86,
          metalness: 0,
          sheen: 1,
          sheenRoughness: 0.42,
          sheenColor: new THREE.Color('#ff6d7c'),
          envMap: opts.envMap,
          envMapIntensity: 0.5,
        })
      : new THREE.MeshPhysicalMaterial({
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
    velvet ? { amount: 0.42, scale: 4 / s, sparkle: 1.2 } : { amount: 0.3, scale: 5 / s, sparkle: 1.5 },
  );
  if (wrapTex && opts.style === 'red') {
    paper.map = wrapTex;
  }
  const ribbon = new THREE.MeshStandardMaterial({
    color: ribbonColor[opts.style],
    metalness: velvet ? 0.6 : opts.style === 'red' ? 0.95 : 0.4,
    roughness: velvet ? 0.3 : 0.22,
    emissive: ribbonColor[opts.style],
    emissiveIntensity: velvet ? 0.1 : opts.hero ? 0.35 : 0.08,
    envMap: opts.envMap,
    envMapIntensity: velvet ? 1.2 : 1.4,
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

  if (velvet) {
    addSatinBow(lid, ribbon, s, lidH, rw);
  } else {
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
  }

  group.add(body, band1, band2, lid);
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.castShadow = opts.shadows;
      m.receiveShadow = opts.shadows;
    }
  });
  return { group, lid, ribbon, paper, bands: [band1, band2], height: bodyH + lidH };
}

/**
 * A detailed satin bow: four flat ribbon loops (two large, two small) and two tails with
 * notched-looking tapered ends, each a thin rectangle swept along a curve, plus a wrapped knot.
 * ~5k triangles.
 */
function addSatinBow(lid: THREE.Group, mat: THREE.Material, s: number, lidH: number, rw: number) {
  const bow = new THREE.Group();
  bow.position.y = lidH / 2 + s * 0.012;
  const band = (w: number, t: number) => {
    const sh = new THREE.Shape();
    sh.moveTo(-t / 2, -w / 2);
    sh.lineTo(t / 2, -w / 2);
    sh.lineTo(t / 2, w / 2);
    sh.lineTo(-t / 2, w / 2);
    sh.closePath();
    return sh;
  };
  // a teardrop loop leaving the knot, rising and coming back
  const loop = (len: number, rise: number, steps: number) =>
    new THREE.CatmullRomCurve3(
      [
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(len * 0.35, rise * 0.75, len * 0.12),
        new THREE.Vector3(len * 0.85, rise * 1.0, len * 0.05),
        new THREE.Vector3(len * 1.0, rise * 0.55, -len * 0.04),
        new THREE.Vector3(len * 0.7, rise * 0.12, -len * 0.06),
        new THREE.Vector3(len * 0.25, rise * 0.05, -len * 0.02),
      ],
      true,
      'centripetal',
    ).getSpacedPoints(steps);
  const sweep = (pts: THREE.Vector3[], closed: boolean, w: number) => {
    const curve = new THREE.CatmullRomCurve3(pts, closed, 'centripetal');
    return new THREE.ExtrudeGeometry(band(w, s * 0.014), { steps: closed ? 56 : 28, bevelEnabled: false, extrudePath: curve });
  };
  const loops: [number, number, number, number, number][] = [
    // side, length, rise, yaw, width
    [1, s * 0.36, s * 0.2, 0.18, rw * 0.92],
    [-1, s * 0.36, s * 0.2, -0.18, rw * 0.92],
    [1, s * 0.24, s * 0.17, -0.55, rw * 0.8],
    [-1, s * 0.24, s * 0.17, 0.55, rw * 0.8],
  ];
  for (const [side, len, rise, yaw, w] of loops) {
    const g = sweep(loop(len, rise, 24), true, w);
    const m = new THREE.Mesh(g, mat);
    m.rotation.y = side < 0 ? Math.PI + yaw : yaw;
    bow.add(m);
  }
  // tails: fall from the knot across the lid and over its front edge
  for (const side of [-1, 1]) {
    const pts = [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(side * s * 0.06, -s * 0.01, s * 0.16),
      new THREE.Vector3(side * s * 0.13, -s * 0.015, s * 0.38),
      new THREE.Vector3(side * s * 0.17, -s * 0.06, s * 0.53),
      new THREE.Vector3(side * s * 0.19, -s * 0.2, s * 0.56),
    ];
    const g = sweep(pts, false, rw * 0.78);
    bow.add(new THREE.Mesh(g, mat));
  }
  // knot: a short wrapped band
  const knot = new THREE.Mesh(new THREE.CylinderGeometry(s * 0.06, s * 0.065, rw * 0.95, 20, 1), mat);
  knot.rotation.z = Math.PI / 2;
  knot.scale.set(1, 1, 0.75);
  knot.position.y = s * 0.035;
  bow.add(knot);
  lid.add(bow);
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
  private seam: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
  private revealStart = -1;
  private openStart = -1;
  private tension = 0;
  private flash: THREE.Sprite;
  private minis: { obj: THREE.Object3D; end: THREE.Vector3; delay: number; spin: number; scale: number }[] = [];
  private miniGroup = new THREE.Group();
  readonly size = 2.3;

  constructor(q: QualitySettings, envMap: THREE.Texture) {
    this.box = buildGiftBox({ size: this.size, style: 'velvet', envMap, shadows: q.shadows, detail: 'high', hero: true });
    this.box.group.position.y = 0;
    this.holder.add(this.box.group);
    this.group.add(this.holder);

    // warm light escaping through the seam under the lid (brightens as the user opens it)
    this.seam = new THREE.Mesh(
      new THREE.BoxGeometry(this.size * 1.004, this.size * 0.05, this.size * 1.004),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.6, 0.75), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.seam.position.y = this.size * 0.82;
    this.box.group.add(this.seam);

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
        uniforms: { uTime: { value: 0 }, uReveal: { value: -1 }, uPixelRatio: { value: 1 }, uStrength: { value: 0 }, uOpen: { value: -1 }, uTop: { value: 2.4 } },
        vertexShader: /* glsl */ `
          attribute vec4 aSeed; attribute vec3 aColor;
          uniform float uTime, uReveal, uPixelRatio, uStrength, uOpen, uTop;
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
            // fountain of light when the gift is unwrapped
            float ot = uOpen;
            float burst = 0.0;
            if (ot >= 0.0 && ot < 4.0) {
              float k = 1.0 - exp(-ot * 2.4);
              float el = 0.35 + aSeed.z * 1.1;
              vec3 dir = vec3(cos(aSeed.x) * cos(el), sin(el), sin(aSeed.x) * cos(el));
              vec3 b = vec3(0.0, uTop, 0.0) + dir * k * (2.0 + aSeed.y * 2.2);
              b.y -= 0.35 * ot * ot;
              float back = smoothstep(2.4, 4.0, ot);
              p = mix(b, p, back);
              burst = 1.0 - back;
            }
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            float tw = 0.6 + 0.4 * sin(t * 9.0 + aSeed.x * 40.0) + burst * 0.6;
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

    // burst flash for the unwrap moment
    this.flash = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: sharedGlow(), color: new THREE.Color(1.0, 0.85, 0.55), opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
    );
    this.group.add(this.flash);

    // small presents, ornaments and stars that fly out of the box
    const rr = rng(4242);
    const styles: GiftStyle[] = ['gold', 'ice', 'white', 'red'];
    const ornMat = (c: THREE.Color) => new THREE.MeshPhysicalMaterial({ color: c, metalness: 0.7, roughness: 0.15, clearcoat: 1, envMap, envMapIntensity: 1.6 });
    const starShape = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
      const rad = i % 2 === 0 ? 0.32 : 0.14;
      const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
      if (i === 0) starShape.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
      else starShape.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
    }
    const starGeo = new THREE.ExtrudeGeometry(starShape, { depth: 0.08, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.02, bevelSegments: 2 });
    starGeo.center();
    const starMat = new THREE.MeshStandardMaterial({ color: PALETTE.gold, emissive: new THREE.Color('#ffc861'), emissiveIntensity: 1.4, metalness: 0.8, roughness: 0.3, envMap });
    const N = q.tier === 'low' ? 5 : 7; // a few keepsakes float out, not a shower
    for (let i = 0; i < N; i++) {
      let obj: THREE.Object3D;
      const kind = i % 3;
      if (kind === 0) {
        obj = buildGiftBox({ size: 0.42 + rr() * 0.14, style: styles[i % styles.length], envMap, shadows: false, detail: 'low', hero: true }).group;
        obj.children.forEach((c) => (c.position.y -= 0.25));
      } else if (kind === 1) {
        const colors = [PALETTE.red, PALETTE.gold, PALETTE.ice, new THREE.Color('#d9a441')];
        const m = new THREE.Mesh(new THREE.SphereGeometry(0.2, 20, 14), ornMat(colors[i % colors.length]));
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.07, 10), ornMat(PALETTE.gold));
        cap.position.y = 0.21;
        obj = new THREE.Group();
        obj.add(m, cap);
      } else {
        obj = new THREE.Mesh(starGeo, starMat);
      }
      const a = -Math.PI / 2 + ((i + 0.5) / N - 0.5) * Math.PI * 1.7 + (rr() - 0.5) * 0.2;
      const rad = 2.2 + rr() * 1.6;
      const end = new THREE.Vector3(Math.cos(a) * rad * 1.15, 1.6 + rr() * 2.6, -Math.sin(a) * rad * 0.55 + 0.6);
      this.minis.push({ obj, end, delay: i * 0.14, spin: (rr() - 0.5) * 1.2, scale: 0.9 + rr() * 0.3 });
      obj.visible = false;
      this.miniGroup.add(obj);
    }
    this.group.add(this.miniGroup);

    this.reset();
  }

  /** 0..1 light pouring out of the box right now (drives a gentle bloom lift). */
  glow = 0;

  reset() {
    this.glow = 0;
    this.revealStart = -1;
    this.openStart = -1;
    this.tension = 0;
    this.group.visible = false;
    this.holder.position.set(0, -3.6, 0);
    this.holder.scale.setScalar(1);
    this.box.lid.visible = true;
    this.box.lid.position.set(0, this.size * 0.82 + this.size * 0.07, 0);
    this.box.lid.rotation.set(0, 0, 0);
    this.box.lid.scale.setScalar(1);
    this.box.bands.forEach((b) => (b.scale.y = 1));
    for (const m of this.minis) m.obj.visible = false;
  }

  reveal(time: number) {
    this.revealStart = time;
    this.group.visible = true;
  }

  open(time: number) {
    this.openStart = time;
  }

  /** 0..1 while the user holds their open palm toward the gift: light leaks out, the lid lifts a little. */
  setTension(v: number) {
    this.tension = v;
  }

  /** 0..1 progress of the reveal sequence (for the state machine). */
  progress(time: number): number {
    if (this.revealStart < 0) return 0;
    return clamp((time - this.revealStart) / 4.2);
  }

  /** 0..1 progress of the unwrap sequence. */
  openProgress(time: number): number {
    if (this.openStart < 0) return 0;
    return clamp((time - this.openStart) / OPEN_SECONDS);
  }

  update(time: number, pixelRatio: number) {
    if (this.revealStart < 0) return;
    const t = time - this.revealStart;
    const ot = this.openStart >= 0 ? time - this.openStart : -1;
    const rise = easeOutBack(clamp((t - 0.5) / 2.4), 1.2);
    const float = smoothstep(2.9, 4.0, t);
    const bob = Math.sin(time * 1.3) * 0.12 * float;
    // anticipation: no jitter, just a held breath. The box leans in slowly as the palm holds,
    // then gives one soft shiver (low frequency, small, decaying) right before the lid lets go.
    const shiver = ot >= 0 && ot < ANTICIPATION ? Math.sin(ot * 26) * 0.018 * Math.sin((ot / ANTICIPATION) * Math.PI) : 0;
    this.holder.position.set(
      shiver,
      -3.6 + rise * 3.6 + float * 0.45 + bob - smoothstep(0, ANTICIPATION, ot) * 0.06 * (1 - smoothstep(ANTICIPATION, ANTICIPATION + 0.5, ot)),
      0,
    );
    this.holder.rotation.y = -1.6 + easeOutCubic(clamp((t - 0.5) / 3.0)) * 1.95 + Math.sin(time * 0.4) * 0.08 * float;
    // gather (slight squash) during the held breath, release as the lid lifts
    const squash = ot >= 0 ? Math.sin(clamp(ot / (ANTICIPATION + 0.3)) * Math.PI) * 0.035 : this.tension * 0.012;
    this.holder.scale.set(1 + squash, 1 - squash, 1 + squash);
    const top = this.holder.position.y + this.size * 1.0;

    // controlled glow: the satin catches a little light; the seam glows as the gift is about to open
    this.box.ribbon.emissiveIntensity = 0.08 + smoothstep(2.5, 4, t) * 0.08 + this.tension * 0.25;
    const breathe = 0.85 + Math.sin(time * 2.2) * 0.15;
    // the seam brightens through the held breath, then hands over to the light from inside
    const seamOpen = ot >= 0 ? smoothstep(0, ANTICIPATION, ot) * (1 - smoothstep(ANTICIPATION + 0.2, ANTICIPATION + 0.9, ot)) : 0;
    this.seam.material.opacity = (smoothstep(3, 4.2, t) * 0.25 + this.tension * 0.75) * breathe * (1 - seamOpen) + seamOpen * 0.7;

    // ---- unwrap: ribbons untie, lid flies off, burst of light, presents + greeting come out ----
    let beam = 0;
    let flash = 0;
    if (ot >= 0) {
      // the ribbon stays on the box (it was tied around the lid's bow); only the lid comes away
      // the lid: a small lift ("unsticking"), then it rises on a slow arc, tilting back like a
      // hinge giving way, and drifts up and behind; it fades only once it is out of the way
      const unstick = smoothstep(ANTICIPATION - 0.25, ANTICIPATION, ot) * 0.06;
      const lt = clamp((ot - ANTICIPATION) / 2.4);
      const e = easeInOutCubic(lt);
      const lid = this.box.lid;
      lid.position.set(e * 1.1, this.size * 0.89 + unstick + e * 2.4 + Math.sin(e * Math.PI) * 0.4, -e * 2.2);
      lid.rotation.set(-easeOutCubic(lt) * 1.05, e * 0.3, e * 0.22);
      lid.scale.setScalar(Math.max(0.001, 1 - smoothstep(0.75, 1, lt)));
      lid.visible = lt < 1;
      // warm light from inside: a soft bloom (never a white-out), then a beam that settles low
      const lightIn = ot - ANTICIPATION;
      flash = smoothstep(0, 0.35, lightIn) * Math.exp(-Math.max(0, lightIn - 0.35) * 1.6);
      beam = smoothstep(0.05, 1.2, lightIn) * (0.42 - smoothstep(1.8, 3.6, lightIn) * 0.24);

      for (const m of this.minis) {
        const k = clamp((ot - ANTICIPATION - 0.5 - m.delay) / 2.0);
        m.obj.visible = k > 0;
        if (k <= 0) continue;
        const e = easeOutCubic(k);
        const sx = 0, sy = top - 0.3, sz = 0;
        m.obj.position.set(
          sx + (m.end.x - sx) * e,
          sy + (m.end.y - sy) * e + Math.sin(k * Math.PI) * 1.6 + Math.sin(time * 1.4 + m.delay * 20) * 0.12 * k,
          sz + (m.end.z - sz) * e,
        );
        m.obj.rotation.set(time * 0.4 * m.spin + k * 4, time * 0.7 * m.spin + k * 6, 0);
        m.obj.scale.setScalar(m.scale * (0.15 + 0.85 * easeOutBack(k, 1.6)));
      }

    }
    this.flash.position.set(0, top, 0.4);
    this.glow = flash;
    (this.flash.material as THREE.SpriteMaterial).opacity = flash * 0.55;
    this.flash.scale.setScalar(3 + flash * 4.5);

    this.beamMat.uniforms.uTime.value = time;
    this.beamMat.uniforms.uOpacity.value = beam;
    (this.halo.material as THREE.SpriteMaterial).opacity = smoothstep(1.5, 4, t) * 0.14 + this.tension * 0.1 + beam * 0.2;
    this.light.intensity = smoothstep(0.8, 3.8, t) * 14 + this.tension * 8 + beam * 16 + flash * 6;
    this.shadow.material.opacity = smoothstep(0.6, 2.2, t) * (0.65 - float * 0.2);
    this.shadow.scale.setScalar(1 + float * 0.15);
    const u = this.sparkles.material.uniforms;
    u.uTime.value = time;
    u.uReveal.value = t - 0.6;
    u.uPixelRatio.value = pixelRatio;
    // once unwrapped, calm the fountain so the greeting reads clearly
    // a light drift of sparkles while waiting (not a shower), a little more as it opens, then calm
    u.uStrength.value = smoothstep(0.4, 1.0, t) * (ot >= 0 ? 0.55 : 0.35) * (ot >= 0 ? 1 - smoothstep(ANTICIPATION + 1.8, ANTICIPATION + 3.4, ot) * 0.75 : 1);
    // the sparkle fountain answers the light, a beat after the lid lets go
    u.uOpen.value = ot >= ANTICIPATION + 0.15 ? ot - ANTICIPATION - 0.15 : -1;
    u.uTop.value = top;
  }
}
