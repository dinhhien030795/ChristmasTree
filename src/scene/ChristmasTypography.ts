import * as THREE from 'three';
import { MeshSurfaceSampler } from 'three/examples/jsm/math/MeshSurfaceSampler.js';
import { parse as parseFont, type Font } from 'opentype.js';
import fontUrl from '@fontsource/great-vibes/files/great-vibes-latin-400-normal.woff?url';
import { rng, smoothstep } from '../core/math';
import type { QualitySettings } from '../core/quality';
import { PALETTE } from './Environment';
import { NOISE_GLSL } from './shaders/common';

export const TEXT_CENTER_Y = 5.4;

export interface TypographyTargets {
  positions: Float32Array; // n * 3, world space (before lift)
  kinds: Float32Array; // 0 = text surface, 1 = golden spiral, 2 = halo
  width: number;
  height: number;
}

/**
 * ChristmasTypography — real 3D "Merry Christmas" in an elegant script.
 * The font outlines are extruded with a bevel into an icy, snow-covered mesh
 * (with golden under-light). The same geometry is surface-sampled to produce
 * particle targets, so the snow particles literally assemble the letters.
 * A golden helix of lights spirals around the typography.
 */
export class ChristmasTypography {
  readonly group = new THREE.Group();
  private font: Font | null = null;
  private mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial> | null = null;
  private material: THREE.MeshPhysicalMaterial;
  private uniforms = {
    uReveal: { value: 0 },
    uTime: { value: 0 },
    uGold: { value: PALETTE.gold.clone() },
    uIce: { value: PALETTE.ice.clone() },
  };
  private layoutKey = '';
  private spiral: GoldenSpiral;
  private lift = 0;
  private backdrop: THREE.Mesh;
  private backdropMat: THREE.MeshBasicMaterial;
  width = 12;
  height = 2.5;

  constructor(
    private q: QualitySettings,
    envMap: THREE.Texture,
  ) {
    this.material = new THREE.MeshPhysicalMaterial({
      color: PALETTE.warmWhite,
      roughness: 0.3,
      metalness: 0.0,
      clearcoat: 1,
      clearcoatRoughness: 0.15,
      envMap,
      envMapIntensity: 1.1,
      transparent: false,
    });
    this.patchMaterial(this.material);
    // soft dark backdrop behind the words to lift contrast against the scene
    const bd = document.createElement('canvas');
    bd.width = bd.height = 128;
    const g = bd.getContext('2d')!;
    const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grd.addColorStop(0, 'rgba(4,10,24,0.85)');
    grd.addColorStop(0.55, 'rgba(4,10,24,0.45)');
    grd.addColorStop(1, 'rgba(4,10,24,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
    this.backdropMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(bd), transparent: true, opacity: 0, depthWrite: false, fog: false });
    this.backdrop = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.backdropMat);
    this.backdrop.position.z = -2.5;
    this.backdrop.renderOrder = -1;
    this.group.add(this.backdrop);
    this.spiral = new GoldenSpiral(q);
    this.group.add(this.spiral.group);
    this.group.position.y = TEXT_CENTER_Y;
    this.group.visible = false;
  }

  async init(): Promise<void> {
    try {
      const buf = await (await fetch(fontUrl)).arrayBuffer();
      this.font = parseFont(buf);
    } catch (e) {
      console.warn('[Typography] script font failed to load; using canvas fallback', e);
      this.font = null;
    }
  }

  /** Chooses one or two lines depending on screen shape. */
  static linesFor(aspect: number): string[] {
    return aspect < 1.05 ? ['Merry', 'Christmas'] : ['Merry Christmas'];
  }

  /** Builds (or reuses) the text geometry for this aspect and samples `n` particle targets. */
  prepare(aspect: number, n: number): TypographyTargets {
    const lines = ChristmasTypography.linesFor(aspect);
    const key = lines.join('|');
    if (key !== this.layoutKey || !this.mesh) {
      this.layoutKey = key;
      this.buildMesh(lines);
    }
    return this.sample(n);
  }

  private buildMesh(lines: string[]) {
    if (this.mesh) {
      this.group.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
    let geo: THREE.BufferGeometry;
    if (this.font) {
      geo = this.extrudeLines(this.font, lines);
    } else {
      geo = canvasFallbackGeometry(lines);
    }
    geo.computeBoundingBox();
    const bb = geo.boundingBox!;
    this.width = bb.max.x - bb.min.x;
    this.height = bb.max.y - bb.min.y;
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.castShadow = false;
    this.group.add(this.mesh);
    this.spiral.setSize(this.width, this.height);
    this.backdrop.scale.set(this.width * 1.6, this.height * 2.6, 1);
  }

  private extrudeLines(font: Font, lines: string[]): THREE.BufferGeometry {
    const lineWidth = lines.length === 1 ? 13 : 8.2;
    const lineGap = lines.length === 1 ? 0 : 2.1;
    const shapes: THREE.Shape[] = [];
    lines.forEach((line, li) => {
      const adv = font.getAdvanceWidth(line, 1, { kerning: true });
      const size = lineWidth / adv;
      const offsetX = -lineWidth / 2 + (li === 1 ? 0.4 : li === 0 && lines.length > 1 ? -0.5 : 0);
      const offsetY = lines.length === 1 ? 0 : (li === 0 ? 1 : -1) * lineGap * 0.5;
      const path = font.getPath(line, 0, 0, size, { kerning: true });
      shapes.push(...commandsToShapes(path.commands, offsetX, offsetY));
    });
    const geo = new THREE.ExtrudeGeometry(shapes, {
      depth: 0.34,
      curveSegments: this.q.tier === 'low' ? 5 : 9,
      bevelEnabled: true,
      bevelThickness: 0.06,
      bevelSize: 0.016,
      bevelSegments: this.q.tier === 'low' ? 1 : 3,
    });
    geo.center();
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Gold-lit 3D greeting that rises out of the gift. Lines are centred and share
   * one font size. Returns null if the script font couldn't be loaded.
   */
  createGreeting(aspect: number, envMap: THREE.Texture | null): THREE.Mesh | null {
    const font = this.font;
    if (!font) return null;
    const lines = ['Merry Christmas', '& Happy New Year'];
    const maxWidth = aspect < 1.05 ? 4.6 : 6.4;
    const maxAdv = Math.max(...lines.map((l) => font.getAdvanceWidth(l, 1, { kerning: true })));
    const size = maxWidth / maxAdv;
    const gap = size * 1.05;
    const shapes: THREE.Shape[] = [];
    lines.forEach((line, i) => {
      const w = font.getAdvanceWidth(line, size, { kerning: true });
      const path = font.getPath(line, 0, 0, size, { kerning: true });
      shapes.push(...commandsToShapes(path.commands, -w / 2, (lines.length - 1 - i) * gap));
    });
    const geo = new THREE.ExtrudeGeometry(shapes, {
      depth: 0.14,
      curveSegments: this.q.tier === 'low' ? 4 : 7,
      bevelEnabled: true,
      bevelThickness: 0.03,
      bevelSize: 0.01,
      bevelSegments: 2,
    });
    geo.center();
    const mat = new THREE.MeshStandardMaterial({
      color: PALETTE.warmWhite,
      emissive: PALETTE.gold,
      emissiveIntensity: 0.75,
      metalness: 0.2,
      roughness: 0.35,
      envMap,
      envMapIntensity: 1.0,
    });
    return new THREE.Mesh(geo, mat);
  }

  private sample(n: number): TypographyTargets {
    const positions = new Float32Array(n * 3);
    const kinds = new Float32Array(n);
    const r = rng(1234);
    const sampler = new MeshSurfaceSampler(this.mesh!);
    (sampler as unknown as { setRandomGenerator(f: () => number): void }).setRandomGenerator(r);
    sampler.build();
    const p = new THREE.Vector3();
    const nn = new THREE.Vector3();
    const textCount = Math.floor(n * 0.86);
    const spiralCount = Math.floor(n * 0.1);
    for (let i = 0; i < n; i++) {
      if (i < textCount) {
        sampler.sample(p, nn);
        p.addScaledVector(nn, r() * 0.05);
        kinds[i] = 0;
      } else if (i < textCount + spiralCount) {
        this.spiral.pointAt(r(), p);
        p.x += (r() - 0.5) * 0.16;
        p.y += (r() - 0.5) * 0.16;
        p.z += (r() - 0.5) * 0.16;
        kinds[i] = 1;
      } else {
        // sparse glittering halo around the words
        const a = r() * Math.PI * 2;
        const b = Math.acos(2 * r() - 1);
        const rad = 1 + Math.pow(r(), 0.5) * 1.6;
        p.set(
          Math.sin(b) * Math.cos(a) * (this.width * 0.5 + 1.2) * rad * 0.75,
          Math.cos(b) * (this.height * 0.5 + 1.0) * rad,
          Math.sin(b) * Math.sin(a) * 2.6 * rad,
        );
        kinds[i] = 2;
      }
      positions[i * 3] = p.x;
      positions[i * 3 + 1] = p.y + TEXT_CENTER_Y;
      positions[i * 3 + 2] = p.z;
    }
    return { positions, kinds, width: this.width, height: this.height };
  }

  /** p: formation progress 0..1. The solid icy mesh crystallises during the last part. */
  setFormation(p: number) {
    this.group.visible = p > 0;
    this.uniforms.uReveal.value = smoothstep(0.62, 1.0, p);
    this.spiral.setProgress(smoothstep(0.2, 0.9, p)); // golden trails appear from ~20% of the circle
    this.backdropMat.opacity = smoothstep(0.2, 0.9, p) * 0.9;
  }

  setLift(v: number) {
    this.lift = v;
    this.group.position.y = TEXT_CENTER_Y + v;
  }

  get currentLift() {
    return this.lift;
  }

  update(time: number, pixelRatio: number) {
    this.uniforms.uTime.value = time;
    this.spiral.update(time, pixelRatio);
    if (this.mesh) this.mesh.rotation.y = Math.sin(time * 0.35) * 0.06;
  }

  private patchMaterial(mat: THREE.MeshPhysicalMaterial) {
    const u = this.uniforms;
    mat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nvarying vec3 vObjPos;\nvarying vec3 vWN;`)
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>\nvObjPos = position;\nvWN = normalize(mat3(modelMatrix) * objectNormal);`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
           uniform float uReveal, uTime; uniform vec3 uGold, uIce;
           varying vec3 vObjPos; varying vec3 vWN;
           ${NOISE_GLSL}`,
        )
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
           float dn = vnoise(vObjPos * 2.3) * 0.65 + vnoise(vObjPos * 7.0) * 0.35;
           float threshold = uReveal * 1.25 - 0.12;
           if (dn > threshold) discard;
           float edgeGlow = 1.0 - smoothstep(0.0, 0.09, threshold - dn);`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           float snowM = smoothstep(0.25, 0.7, vWN.y + (vnoise(vObjPos * 6.0) - 0.5) * 0.6);
           diffuseColor.rgb = mix(diffuseColor.rgb * vec3(0.92, 0.97, 1.05), vec3(1.0), snowM);`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
           vec3 Vd = normalize(vViewPosition);
           float fres = pow(1.0 - abs(dot(normalize(vNormal), -Vd)), 2.5);
           float under = smoothstep(0.2, -0.8, vWN.y);
           float shimmer = 0.75 + 0.25 * sin(uTime * 1.6 + vObjPos.x * 1.7);
           vec3 cell = floor(vObjPos * 55.0);
           float glint = step(0.992, fract(sin(dot(cell, vec3(12.9898, 78.233, 37.719))) * 43758.5453)) * (0.5 + 0.5 * sin(uTime * 4.0 + cell.x));
           totalEmissiveRadiance += vec3(1.0, 0.97, 0.9) * 0.55 * uReveal + uIce * fres * 0.7 + uGold * (under * 0.7 + 0.18) * shimmer + vec3(1.6) * glint * snowM + uGold * edgeGlow * 4.0;`,
        );
    };
    mat.customProgramCacheKey = () => 'xmas-typography';
  }
}

/** Converts opentype path commands (y-down) into THREE shapes (y-up), choosing hole winding automatically. */
function commandsToShapes(cmds: { type: string; x?: number; y?: number; x1?: number; y1?: number; x2?: number; y2?: number }[], ox: number, oy: number): THREE.Shape[] {
  const sp = new THREE.ShapePath();
  const X = (v?: number) => (v ?? 0) + ox;
  const Y = (v?: number) => -(v ?? 0) + oy;
  for (const c of cmds) {
    switch (c.type) {
      case 'M':
        sp.moveTo(X(c.x), Y(c.y));
        break;
      case 'L':
        sp.lineTo(X(c.x), Y(c.y));
        break;
      case 'C':
        sp.bezierCurveTo(X(c.x1), Y(c.y1), X(c.x2), Y(c.y2), X(c.x), Y(c.y));
        break;
      case 'Q':
        sp.quadraticCurveTo(X(c.x1), Y(c.y1), X(c.x), Y(c.y));
        break;
      case 'Z':
        sp.currentPath?.closePath();
        break;
    }
  }
  // three's ShapePath resolves holes with the non-zero winding rule, independent of font winding.
  return sp.toShapes();
}

/** Fallback when the font file cannot be parsed: rasterise text and build thin extruded voxels. */
function canvasFallbackGeometry(lines: string[]): THREE.BufferGeometry {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = lines.length * 220;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = 'italic 170px "Great Vibes", "Brush Script MT", cursive';
  lines.forEach((l, i) => g.fillText(l, 512, 110 + i * 220));
  const data = g.getImageData(0, 0, c.width, c.height).data;
  const boxes: THREE.BufferGeometry[] = [];
  const step = 6;
  const scale = (lines.length === 1 ? 13 : 8.2) / 1024;
  for (let y = 0; y < c.height; y += step)
    for (let x = 0; x < c.width; x += step)
      if (data[(y * c.width + x) * 4 + 3] > 128) {
        const b = new THREE.BoxGeometry(step * scale, step * scale, 0.3);
        b.translate((x - 512) * scale, (c.height / 2 - y) * scale, 0);
        boxes.push(b);
      }
  const merged = new THREE.BufferGeometry();
  const pos: number[] = [];
  const nor: number[] = [];
  for (const b of boxes) {
    const nb = b.toNonIndexed();
    pos.push(...(nb.attributes.position.array as Float32Array));
    nor.push(...(nb.attributes.normal.array as Float32Array));
  }
  merged.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  merged.center();
  return merged;
}

/** Spiral of golden lights winding around the typography. */
class GoldenSpiral {
  readonly group = new THREE.Group();
  private tubeMat: THREE.ShaderMaterial;
  private beadMat: THREE.ShaderMaterial;
  private tube: THREE.Mesh | null = null;
  private beads: THREE.Points;
  private rx = 7.5;
  private rz = 2.2;
  private h = 4.5;
  private turns = 2.6;

  constructor(q: QualitySettings) {
    const helixGLSL = /* glsl */ `
      uniform float uRx, uRz, uH, uTurns;
      vec3 helix(float u){ float a = u * uTurns * 6.2831853 - 1.2; return vec3(cos(a) * uRx, (u - 0.5) * uH + sin(a * 2.0) * 0.12, sin(a) * uRz); }`;
    const common = {
      uRx: { value: this.rx },
      uRz: { value: this.rz },
      uH: { value: this.h },
      uTurns: { value: this.turns },
      uProgress: { value: 0 },
      uTime: { value: 0 },
      uPixelRatio: { value: 1 },
    };
    this.tubeMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: common,
      vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `uniform float uProgress, uTime; varying vec2 vUv;
        void main(){
          float u = vUv.x;
          if (u > uProgress) discard;
          float head = smoothstep(uProgress - 0.08, uProgress, u) * 3.0;
          float pulses = pow(0.5 + 0.5 * sin(u * 90.0 - uTime * 6.0), 6.0);
          vec3 col = vec3(1.0, 0.78, 0.4) * (0.22 + pulses * 0.7 + head * 0.6);
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const n = q.tier === 'low' ? 500 : 1400;
    const g = new THREE.BufferGeometry();
    const us = new Float32Array(n);
    const rs = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      us[i] = i / n;
      rs[i] = Math.random();
    }
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('aU', new THREE.BufferAttribute(us, 1));
    g.setAttribute('aR', new THREE.BufferAttribute(rs, 1));
    this.beadMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: common,
      vertexShader: /* glsl */ `attribute float aU; attribute float aR; uniform float uProgress, uTime, uPixelRatio; varying float vA; varying vec3 vC;
        ${helixGLSL}
        void main(){
          float u = fract(aU + uTime * 0.025);
          vec3 p = helix(u) + vec3(sin(aR * 50.0 + uTime), cos(aR * 70.0 + uTime * 1.3), sin(aR * 90.0)) * 0.12 * aR;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          vA = step(u, uProgress) * (0.5 + 0.5 * sin(uTime * 5.0 + aR * 40.0));
          vC = mix(vec3(1.0, 0.8, 0.45), vec3(1.0, 0.95, 0.85), aR) * 0.6;
          gl_PointSize = (2.0 + aR * 4.0) * uPixelRatio * 50.0 / -mv.z;
        }`,
      fragmentShader: /* glsl */ `varying float vA; varying vec3 vC; void main(){ vec2 p = gl_PointCoord*2.0-1.0; float r2 = dot(p,p); if (r2 > 1.0) discard; gl_FragColor = vec4(vC * exp(-r2 * 5.0) * vA, 1.0); }`,
    });
    this.beads = new THREE.Points(g, this.beadMat);
    this.beads.frustumCulled = false;
    this.group.add(this.beads);
    this.rebuildTube();
  }

  setSize(w: number, h: number) {
    this.rx = w * 0.5 + 1.0;
    this.rz = 3.2;
    this.h = h + 3.6;
    const u = this.tubeMat.uniforms;
    u.uRx.value = this.rx;
    u.uRz.value = this.rz;
    u.uH.value = this.h;
    this.rebuildTube();
  }

  pointAt(u: number, out: THREE.Vector3) {
    const a = u * this.turns * Math.PI * 2 - 1.2;
    return out.set(Math.cos(a) * this.rx, (u - 0.5) * this.h + Math.sin(a * 2) * 0.12, Math.sin(a) * this.rz);
  }

  private rebuildTube() {
    if (this.tube) {
      this.group.remove(this.tube);
      this.tube.geometry.dispose();
    }
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 300; i++) pts.push(this.pointAt(i / 300, new THREE.Vector3()));
    this.tube = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 600, 0.022, 6), this.tubeMat);
    this.tube.frustumCulled = false;
    this.group.add(this.tube);
  }

  setProgress(p: number) {
    this.tubeMat.uniforms.uProgress.value = p;
    this.group.visible = p > 0;
  }

  update(time: number, pr: number) {
    this.tubeMat.uniforms.uTime.value = time;
    this.tubeMat.uniforms.uPixelRatio.value = pr;
  }
}
