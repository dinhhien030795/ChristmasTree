import * as THREE from 'three';
import { rng } from '../core/math';
import type { QualitySettings } from '../core/quality';
import { buildGiftBox } from './ChristmasGift';
import { PALETTE } from './Environment';
import { GlowPoints } from './GlowPoints';
import { addSnowCover } from './materials';
import { sharedGlow } from './textures';

export const TREE = {
  baseY: 1.05,
  height: 9.6,
  radius: 3.9,
  tiers: 7,
  get topY() {
    return this.baseY + this.height;
  },
};

/** Tree silhouette: tiered, scalloped cone. */
export function treeRadius(y: number): number {
  const t = THREE.MathUtils.clamp((y - TREE.baseY) / TREE.height, 0, 1);
  const envelope = TREE.radius * Math.pow(1 - t, 1.05);
  const tierH = 1 / TREE.tiers;
  const inTier = ((1 - t) % tierH) / tierH; // 0 at tier top -> 1 at tier bottom
  return envelope * (0.7 + 0.3 * Math.pow(inTier, 0.8)) + 0.05;
}

/** Points distributed through the tree's volume (biased to the surface) for particle spawn. */
export function sampleTreePoints(n: number, seed = 3): Float32Array {
  const r = rng(seed);
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const k = r();
    let x: number, y: number, z: number;
    if (k < 0.04) {
      // star
      const a = r() * Math.PI * 2;
      const rr = Math.sqrt(r()) * 0.7;
      x = Math.cos(a) * rr;
      y = TREE.topY + 0.45 + (r() - 0.5) * 1.1;
      z = Math.sin(a) * rr * 0.4;
    } else {
      y = TREE.baseY + TREE.height * (1 - Math.sqrt(r())) * 0.98;
      const R = treeRadius(y);
      const a = r() * Math.PI * 2;
      const rr = k < 0.8 ? R * (0.78 + r() * 0.26) : R * Math.sqrt(r());
      x = Math.cos(a) * rr;
      z = Math.sin(a) * rr;
      y -= (rr / Math.max(0.1, R)) * 0.25; // branches droop at the tips
    }
    out[i * 3] = x;
    out[i * 3 + 1] = y;
    out[i * 3 + 2] = z;
  }
  return out;
}

/**
 * ChristmasTree — the visual centerpiece: snowy instanced branches, tier
 * cones, garlands, ornaments with soft reflections, multi-layer lights,
 * a glowing star and gifts around the base. `setCharge` drives the glow.
 */
export class ChristmasTree {
  readonly group = new THREE.Group();
  readonly treeBody = new THREE.Group();
  private lights: GlowPoints;
  private innerLights: GlowPoints;
  private star: THREE.Mesh;
  private burst = 0;
  private starGlow: THREE.Sprite;
  private halo: THREE.Sprite;
  private warmLight: THREE.PointLight;
  private starMat: THREE.MeshStandardMaterial;
  private garlandMat: THREE.MeshStandardMaterial;
  private charge = 0;
  /** 0..1 how lit the tree is; eased toward `illumTarget` (lights come up gradually in Stage 1). */
  private illum = 0.35;
  private illumTarget = 0.35;
  readonly gifts = new THREE.Group();

  constructor(q: QualitySettings, envMap: THREE.Texture) {
    const r = rng(5);
    this.group.add(this.treeBody, this.gifts);

    // ---- trunk and snow mound ----
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.45, 1.6, 12),
      new THREE.MeshStandardMaterial({ color: '#3b2618', roughness: 0.95 }),
    );
    trunk.position.y = 0.8;
    trunk.castShadow = q.shadows;
    const moundMat = addSnowCover(new THREE.MeshStandardMaterial({ color: '#e7f0fb', roughness: 0.85 }), { amount: 1.2, sparkle: 2 });
    const mound = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 12, 0, Math.PI * 2, 0, Math.PI / 2), moundMat);
    mound.scale.set(3.4, 0.45, 3.4);
    mound.receiveShadow = q.shadows;
    this.treeBody.add(trunk, mound);

    // ---- foliage material ----
    const foliageMat = addSnowCover(
      new THREE.MeshStandardMaterial({ color: '#ffffff', vertexColors: true, roughness: 0.78, metalness: 0.0 }),
      { amount: 0.32, scale: 4.5, snowColor: '#eef4fc', sparkle: 1.4 },
    );

    // ---- tier cones (solid body so there are no see-through gaps) ----
    for (let t = 0; t < TREE.tiers; t++) {
      const top = TREE.topY - (t * TREE.height) / TREE.tiers - 0.2;
      const bottom = TREE.topY - ((t + 1) * TREE.height) / TREE.tiers - 0.35;
      const h = top - bottom;
      const rb = treeRadius(bottom + 0.4) * 0.94;
      const cone = new THREE.ConeGeometry(rb, h, 48, 4);
      const p = cone.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        const y = p.getY(i);
        if (y < -h / 2 + 0.01) {
          const a = Math.atan2(p.getZ(i), p.getX(i));
          const k = 1 + 0.09 * Math.sin(a * 11 + t) + 0.05 * Math.sin(a * 23);
          p.setX(i, p.getX(i) * k);
          p.setZ(i, p.getZ(i) * k);
          p.setY(i, y - 0.12 * Math.abs(Math.sin(a * 11 + t)));
        }
      }
      cone.computeVertexNormals();
      const c = new THREE.Color().setHSL(0.39 + r() * 0.02, 0.55, 0.11 + r() * 0.03);
      paintGeometry(cone, c);
      const mesh = new THREE.Mesh(cone, foliageMat);
      mesh.position.y = bottom + h / 2;
      mesh.castShadow = q.shadows;
      mesh.receiveShadow = q.shadows;
      this.treeBody.add(mesh);
    }

    // ---- instanced branches for a rich silhouette ----
    const branchGeo = new THREE.ConeGeometry(0.2, 1, 6, 2);
    branchGeo.rotateZ(-Math.PI / 2);
    branchGeo.translate(0.5, 0, 0);
    branchGeo.scale(1, 0.55, 1.7);
    paintGeometry(branchGeo, new THREE.Color(1, 1, 1));
    const branches = new THREE.InstancedMesh(branchGeo, foliageMat, q.treeBranches);
    const m = new THREE.Matrix4();
    const qy = new THREE.Quaternion();
    const qz = new THREE.Quaternion();
    const qx = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const col = new THREE.Color();
    for (let i = 0; i < q.treeBranches; i++) {
      const y = TREE.baseY + 0.15 + TREE.height * 0.93 * (1 - Math.sqrt(r()));
      const R = treeRadius(y);
      const a = r() * Math.PI * 2;
      const inner = R * (0.2 + r() * 0.25);
      pos.set(Math.cos(a) * inner, y, Math.sin(a) * inner);
      const L = (R - inner) * (0.95 + r() * 0.3) + 0.25;
      scl.set(L, 0.6 + L * 0.35, 0.6 + L * 0.3);
      qy.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a);
      qz.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -(0.22 + r() * 0.3));
      qx.setFromAxisAngle(new THREE.Vector3(1, 0, 0), (r() - 0.5) * 0.8);
      const qq = qy.clone().multiply(qz).multiply(qx);
      m.compose(pos, qq, scl);
      branches.setMatrixAt(i, m);
      col.setHSL(0.38 + r() * 0.05, 0.5 + r() * 0.15, 0.09 + r() * 0.07);
      branches.setColorAt(i, col);
    }
    branches.castShadow = q.shadows;
    branches.receiveShadow = q.shadows;
    this.treeBody.add(branches);

    // ---- garlands ----
    this.garlandMat = new THREE.MeshStandardMaterial({
      color: PALETTE.gold,
      metalness: 1,
      roughness: 0.3,
      emissive: PALETTE.gold,
      emissiveIntensity: 0.25,
      envMap,
      envMapIntensity: 1.2,
    });
    for (let s = 0; s < 2; s++) {
      const pts: THREE.Vector3[] = [];
      const turns = 5.5;
      for (let i = 0; i <= 400; i++) {
        const t = i / 400;
        const y = TREE.baseY + 0.4 + t * (TREE.height - 1.4);
        const a = t * turns * Math.PI * 2 + s * Math.PI;
        const R = treeRadius(y) * 0.93 + 0.12;
        pts.push(new THREE.Vector3(Math.cos(a) * R, y - 0.15 * Math.sin(a * 3), Math.sin(a) * R));
      }
      const tube = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 600, 0.035, 6), this.garlandMat);
      this.treeBody.add(tube);
    }

    // ---- ornaments ----
    const ornCount = q.tier === 'low' ? 90 : 160;
    const ornMat = new THREE.MeshPhysicalMaterial({
      metalness: 0.7,
      roughness: 0.16,
      clearcoat: 1,
      clearcoatRoughness: 0.08,
      envMap,
      envMapIntensity: 1.6,
    });
    const orn = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 20, 14), ornMat, ornCount);
    const ornColors = [PALETTE.red, new THREE.Color('#d9a441'), PALETTE.gold, PALETTE.ice, new THREE.Color('#8b1022'), PALETTE.warmWhite];
    for (let i = 0; i < ornCount; i++) {
      const y = TREE.baseY + 0.5 + TREE.height * 0.85 * (1 - Math.sqrt(r()));
      const a = r() * Math.PI * 2;
      const R = treeRadius(y) * 0.97;
      const s = 0.13 + r() * 0.12 * (1 - (y - TREE.baseY) / TREE.height + 0.4);
      pos.set(Math.cos(a) * R, y - 0.12, Math.sin(a) * R);
      m.compose(pos, new THREE.Quaternion(), scl.set(s, s, s));
      orn.setMatrixAt(i, m);
      orn.setColorAt(i, ornColors[Math.floor(r() * ornColors.length)]);
    }
    orn.castShadow = q.shadows;
    this.treeBody.add(orn);

    // ---- lights: outer strands + inner glow layer ----
    const nLights = q.tier === 'low' ? 650 : q.tier === 'medium' ? 950 : 1300;
    const lp = new Float32Array(nLights * 3);
    const lc = new Float32Array(nLights * 3);
    const ls = new Float32Array(nLights);
    const lightPalette: [THREE.Color, number][] = [
      [PALETTE.gold, 0.58],
      [PALETTE.warmWhite, 0.25],
      [PALETTE.red, 0.09],
      [PALETTE.ice, 0.08],
    ];
    for (let i = 0; i < nLights; i++) {
      let y: number, a: number;
      if (i < nLights * 0.7) {
        const strand = i % 4;
        const t = r();
        y = TREE.baseY + 0.3 + t * (TREE.height - 1.0);
        a = t * 7 * Math.PI * 2 + (strand * Math.PI) / 2 + (r() - 0.5) * 0.25;
      } else {
        y = TREE.baseY + 0.3 + TREE.height * 0.93 * (1 - Math.sqrt(r()));
        a = r() * Math.PI * 2;
      }
      const R = treeRadius(y) * (0.96 + r() * 0.06) + 0.05;
      lp.set([Math.cos(a) * R, y - 0.1, Math.sin(a) * R], i * 3);
      let pick = r();
      let c = PALETTE.gold;
      for (const [pc, w] of lightPalette) {
        if ((pick -= w) <= 0) {
          c = pc;
          break;
        }
      }
      const b = 1.2 + r() * 0.6;
      lc.set([c.r * b, c.g * b, c.b * b], i * 3);
      ls[i] = 0.9 + r() * 0.8;
    }
    this.lights = new GlowPoints(lp, lc, ls, { twinkle: 0.4, intensity: 1 });
    this.treeBody.add(this.lights);

    const nInner = Math.floor(nLights * 0.35);
    const ip = new Float32Array(nInner * 3);
    const ic = new Float32Array(nInner * 3);
    const is = new Float32Array(nInner);
    for (let i = 0; i < nInner; i++) {
      const y = TREE.baseY + 0.5 + TREE.height * 0.85 * (1 - Math.sqrt(r()));
      const a = r() * Math.PI * 2;
      const R = treeRadius(y) * (0.55 + r() * 0.3);
      ip.set([Math.cos(a) * R, y, Math.sin(a) * R], i * 3);
      ic.set([1.3, 0.85, 0.4], i * 3);
      is[i] = 1.6 + r() * 1.4;
    }
    this.innerLights = new GlowPoints(ip, ic, is, { twinkle: 0.2, intensity: 0.5 });
    this.treeBody.add(this.innerLights);

    // ---- star topper ----
    const shape = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 === 0 ? 0.78 : 0.33;
      const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
      const x = Math.cos(a) * rr;
      const y = Math.sin(a) * rr;
      if (i === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    }
    shape.closePath();
    const starGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.16, bevelEnabled: true, bevelThickness: 0.08, bevelSize: 0.05, bevelSegments: 3 });
    starGeo.center();
    this.starMat = new THREE.MeshStandardMaterial({
      color: PALETTE.gold,
      emissive: new THREE.Color('#ffc861'),
      emissiveIntensity: 1.8,
      metalness: 0.8,
      roughness: 0.25,
      envMap,
    });
    this.star = new THREE.Mesh(starGeo, this.starMat);
    this.star.position.y = TREE.topY + 0.5;
    this.starGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: sharedGlow(), color: new THREE.Color(1.0, 0.8, 0.45), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
    );
    this.starGlow.scale.setScalar(4.2);
    this.starGlow.position.copy(this.star.position);
    this.treeBody.add(this.star, this.starGlow);

    // ---- halo + warm light ----
    this.halo = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: sharedGlow(), color: new THREE.Color(1.0, 0.72, 0.38), opacity: 0.06, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }),
    );
    this.halo.scale.set(14, 16, 1);
    this.halo.position.set(0, 5.8, -1.5);
    this.treeBody.add(this.halo);

    this.warmLight = new THREE.PointLight(new THREE.Color('#ffc477'), 14, 40, 1.4);
    this.warmLight.position.set(0, 6.5, 7);
    this.group.add(this.warmLight);

    // ---- gifts around the base ----
    const giftDefs: [number, number, number, number, 'red' | 'gold' | 'ice' | 'white'][] = [
      // kept out of the centre-front corridor so the hero gift is never hidden
      [2.7, 1.1, 0.9, 0.3, 'red'],
      [-2.6, 1.4, 1.1, -0.4, 'gold'],
      [3.6, 2.3, 0.65, 0.8, 'ice'],
      [-3.7, 2.6, 0.75, -0.2, 'red'],
      [3.1, -1.4, 0.75, 1.1, 'white'],
      [-3.1, -0.9, 0.95, 0.6, 'red'],
      [0.6, -3.2, 0.6, 0.1, 'gold'],
    ];
    for (const [x, z, s, rot, style] of giftDefs) {
      const g = buildGiftBox({ size: s, style, envMap, shadows: q.shadows, detail: q.tier === 'low' ? 'low' : 'high' }).group;
      g.position.set(x, 0, z);
      g.rotation.y = rot;
      this.gifts.add(g);
    }
  }

  get starWorldPosition(): THREE.Vector3 {
    return this.star.getWorldPosition(new THREE.Vector3());
  }

  setCharge(v: number) {
    this.charge = v;
  }

  /** Target brightness of the tree's lights (0..1); the change is eased over a few seconds. */
  setIllumination(v: number) {
    this.illumTarget = v;
  }

  /** Energy pulse right before the explosion: 0..1, lights the whole tree up beyond full charge. */
  setBurst(v: number) {
    this.burst = v;
  }

  /** Presents around the base sink into the snow (0) while the family photo stands in their place. */
  setGiftScale(k: number) {
    this.gifts.visible = k > 0.01;
    for (const g of this.gifts.children) g.scale.setScalar(Math.max(0.001, k));
  }

  setVisible(v: boolean) {
    this.treeBody.visible = v;
    this.warmLight.visible = v;
  }

  update(time: number, pixelRatio: number, fog: THREE.FogExp2, dt = 1 / 60) {
    // lights come up one after another feeling: a slow ease, slower going up than down
    const rate = this.illumTarget > this.illum ? 0.45 : 1.5;
    this.illum += (this.illumTarget - this.illum) * (1 - Math.exp(-rate * dt));
    const lit = this.illum;
    const c = this.charge + this.burst * this.burst * 0.9;
    const pulse = 0.5 + 0.5 * Math.sin(time * (2 + c * 10));
    this.lights.material.uniforms.uIntensity.value = 0.9 * lit + c * 1.1 + c * pulse * 0.35;
    this.lights.material.uniforms.uTwinkle.value = 0.4 - c * 0.25;
    this.innerLights.material.uniforms.uIntensity.value = 0.3 * lit + c * 0.7;
    this.lights.update(time, pixelRatio, fog);
    this.innerLights.update(time, pixelRatio, fog);
    this.starMat.emissiveIntensity = (1.6 + Math.sin(time * 2) * 0.2) * (0.4 + 0.6 * lit) + c * 2.2;
    this.garlandMat.emissiveIntensity = 0.2 * lit + c * 0.6;
    this.star.rotation.y = time * 0.5;
    this.starGlow.scale.setScalar(3.2 + c * 2.5 + Math.sin(time * 3) * 0.2);
    (this.halo.material as THREE.SpriteMaterial).opacity = 0.05 + c * 0.16;
    this.warmLight.intensity = 14 * (0.5 + 0.5 * lit) + c * 30 + c * pulse * 6;
  }
}

export function paintGeometry(g: THREE.BufferGeometry, c: THREE.Color) {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}
