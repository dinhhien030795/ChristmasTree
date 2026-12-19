import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MeshSurfaceSampler } from 'three/examples/jsm/math/MeshSurfaceSampler.js';
import { rng } from '../core/math';

/**
 * FamilyScene — a stylised family portrait in a snowy elf village, used only
 * as particle targets: the drifting snow gathers onto these surfaces.
 *
 * Built from simple primitives (capsules, spheres, cones) with vertex colours
 * and a per-surface weight so the figures get far more snowflakes than the
 * ground. Faces are deliberately not modelled: the figures read as a family
 * by pose, clothing and hair, like a snow sculpture.
 *
 * Layout (ground at y = 0, camera looking down -z):
 *   gnome · mushrooms · birch · sign · [dad+baby on a bench, mom behind, girl] · mushroom house · gnome
 */

export interface FamilyTargets {
  positions: Float32Array;
  colors: Float32Array;
}

type ColorFn = (p: THREE.Vector3) => THREE.Color;

const C = {
  red: new THREE.Color(1.0, 0.13, 0.12),
  deepRed: new THREE.Color(0.75, 0.06, 0.08),
  skin: new THREE.Color(1.0, 0.74, 0.58),
  hair: new THREE.Color(0.16, 0.09, 0.06),
  cream: new THREE.Color(1.0, 0.95, 0.84),
  snow: new THREE.Color(0.78, 0.87, 1.0),
  green: new THREE.Color(0.22, 0.72, 0.4),
  gold: new THREE.Color(1.0, 0.78, 0.38),
  brown: new THREE.Color(0.62, 0.36, 0.2),
  glow: new THREE.Color(1.5, 1.05, 0.5),
  eye: new THREE.Color(0.05, 0.03, 0.03),
  cheek: new THREE.Color(1.0, 0.55, 0.5),
  smile: new THREE.Color(0.75, 0.25, 0.25),
};

export class FamilyScene {
  private parts: THREE.BufferGeometry[] = [];
  private solidParts: THREE.BufferGeometry[] = [];
  private tmpColor = new THREE.Color();

  /** Width of the whole tableau in world units (for camera framing). */
  /** Placement in the world: a bit larger than life-size props, in front of the tree spot. */
  static readonly SCALE = 1.25;
  static readonly OFFSET_Z = 1.4;
  static readonly WIDTH = 13.6 * FamilyScene.SCALE;
  static readonly HEIGHT = 4.0 * FamilyScene.SCALE;
  static readonly CENTER = new THREE.Vector3(0.2 * FamilyScene.SCALE, 1.75 * FamilyScene.SCALE, FamilyScene.OFFSET_Z);

  constructor() {
    this.buildFamily();
    this.buildVillage();
  }

  // ------------------------------------------------------------------ primitives

  private add(geo: THREE.BufferGeometry, color: THREE.Color | ColorFn, weight: number, solid = true) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const col = new Float32Array(pos.count * 3);
    const w = new Float32Array(pos.count).fill(weight);
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const c = typeof color === 'function' ? color(v) : color;
      col[i * 3] = c.r;
      col[i * 3 + 1] = c.g;
      col[i * 3 + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('weight', new THREE.BufferAttribute(w, 1));
    this.parts.push(g);
    if (solid) this.solidParts.push(g);
  }

  /** Capsule from a to b. */
  private limb(a: THREE.Vector3, b: THREE.Vector3, r: number, color: THREE.Color | ColorFn, weight = 4) {
    const dir = b.clone().sub(a);
    const len = dir.length();
    const geo = new THREE.CapsuleGeometry(r, Math.max(0.001, len), 3, 10);
    geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
    geo.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    this.add(geo, color, weight);
  }

  private ball(c: THREE.Vector3, r: number, color: THREE.Color | ColorFn, weight = 4, scale = new THREE.Vector3(1, 1, 1), phiLen = Math.PI * 2, thetaLen = Math.PI) {
    const geo = new THREE.SphereGeometry(r, 18, 12, 0, phiLen, 0, thetaLen);
    geo.scale(scale.x, scale.y, scale.z);
    geo.translate(c.x, c.y, c.z);
    this.add(geo, color, weight);
  }

  /** Vertical frustum (open-ended cylinder) from y0 to y1. */
  private tube(x: number, z: number, y0: number, y1: number, r0: number, r1: number, color: THREE.Color | ColorFn, weight = 4, capTop = false) {
    const geo = new THREE.CylinderGeometry(r1, r0, y1 - y0, 22, 3, !capTop);
    geo.translate(x, (y0 + y1) / 2, z);
    this.add(geo, color, weight);
  }

  /** Body of revolution from a [radius, y] profile, flattened front-to-back. */
  private lathe(x: number, z: number, profile: [number, number][], color: THREE.Color | ColorFn, weight = 4, depth = 0.72) {
    const geo = new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 28);
    geo.scale(1, 1, depth);
    geo.translate(x, 0, z);
    this.add(geo, color, weight);
  }

  /** Knit texture: vertical ribs + soft cable shading on a base colour. */
  private knit(base: THREE.Color, cx: number, freq = 26, band?: [number, number]): ColorFn {
    return (p) => {
      const rib = 0.82 + 0.18 * Math.abs(Math.sin((p.x - cx) * freq));
      const cable = 0.92 + 0.08 * Math.sin(p.y * 22 + Math.sin((p.x - cx) * 9) * 2);
      this.tmpColor.copy(base).multiplyScalar(rib * cable);
      if (band && p.y > band[0] && p.y < band[1]) {
        // fair-isle zigzag band across the chest
        const zz = Math.abs(((p.x - cx) * 7 + 100) % 2 - 1);
        const t = (p.y - band[0]) / (band[1] - band[0]);
        if (Math.abs(t - zz) < 0.28) this.tmpColor.copy(C.cream);
      }
      return this.tmpColor;
    };
  }

  private box(c: THREE.Vector3, s: THREE.Vector3, color: THREE.Color | ColorFn, weight = 1.5, rotZ = 0) {
    const geo = new THREE.BoxGeometry(s.x, s.y, s.z);
    if (rotZ) geo.rotateZ(rotZ);
    geo.translate(c.x, c.y, c.z);
    this.add(geo, color, weight);
  }

  private v(x: number, y: number, z: number) {
    return new THREE.Vector3(x, y, z);
  }

  /** Head with jaw, nose, ears and a hair style; faces stay abstract. */
  private head(x: number, y: number, z: number, r: number, hair: 'short' | 'long' | 'curly' | 'baby') {
    const v = this.v.bind(this);
    this.ball(v(x, y, z), r, C.skin, 4, v(0.9, 1.08, 0.95));
    this.ball(v(x, y - r * 0.45, z + r * 0.15), r * 0.62, C.skin, 3, v(1, 0.75, 1)); // jaw / cheeks
    this.ball(v(x, y - r * 0.05, z + r * 0.92), r * 0.13, C.skin, 4, v(0.8, 1.1, 1)); // nose
    for (const s of [-1, 1]) {
      this.ball(v(x + s * r * 0.9, y - r * 0.05, z), r * 0.17, C.skin, 3, v(0.5, 1, 0.8)); // ears
      this.ball(v(x + s * r * 0.33, y + r * 0.12, z + r * 0.86), r * 0.085, C.eye, 2, v(1, 1.15, 0.6)); // eyes
      this.ball(v(x + s * r * 0.48, y - r * 0.3, z + r * 0.78), r * 0.16, C.cheek, 1.5, v(1, 0.7, 0.4)); // rosy cheeks
    }
    this.ball(v(x, y - r * 0.5, z + r * 0.86), r * 0.16, C.smile, 1.5, v(1.4, 0.35, 0.4)); // smile
    const crown = (k: number, theta: number, sx = 1.04, sy = 1.04) =>
      this.ball(v(x, y + r * 0.06, z - r * 0.05), r * k, C.hair, 3, v(sx, sy, 1.04), Math.PI * 2, theta);
    switch (hair) {
      case 'short':
        crown(1.02, Math.PI * 0.42, 0.95, 1.12);
        this.ball(v(x, y + r * 0.05, z - r * 0.25), r * 0.95, C.hair, 2, v(0.95, 1, 0.85), Math.PI, Math.PI * 0.6); // back
        break;
      case 'baby':
        crown(1.0, Math.PI * 0.3);
        break;
      case 'long':
        crown(1.08, Math.PI * 0.5);
        for (const s of [-1, 1]) {
          this.limb(v(x + s * r * 0.85, y - r * 0.1, z + r * 0.15), v(x + s * r * 1.25, y - r * 2.1, z), r * 0.42, C.hair, 3);
          this.ball(v(x + s * r * 1.3, y - r * 2.2, z + r * 0.1), r * 0.5, C.hair, 3, v(1, 0.8, 1)); // soft waves at the ends
        }
        this.limb(v(x, y, z - r * 0.6), v(x, y - r * 2.0, z - r * 0.8), r * 0.85, C.hair, 2);
        {
          const geo = new THREE.SphereGeometry(r * 1.15, 18, 8, 0, Math.PI * 2, 0, Math.PI * 0.5);
          geo.scale(1.12, 0.45, 1.12);
          geo.rotateZ(-0.18);
          geo.translate(x + r * 0.08, y + r * 0.78, z - r * 0.08);
          this.add(geo, this.knit(C.red, x, 40), 4); // red beret
        }
        break;
      case 'curly': {
        crown(1.1, Math.PI * 0.55);
        const rr = rng(Math.floor(x * 1000));
        for (let i = 0; i < 16; i++) {
          const s = i % 2 ? 1 : -1;
          const t = rr();
          this.ball(v(x + s * r * (0.95 + t * 0.45), y - r * (0.2 + rr() * 2.0), z - r * (rr() * 0.6)), r * (0.32 + rr() * 0.12), C.hair, 2.5); // curls
        }
        for (const s of [-1, 1]) this.ball(v(x + s * r * 0.75, y + r * 1.0, z), r * 0.3, C.red, 3, v(1.6, 0.9, 0.9)); // red bows
        break;
      }
    }
  }

  // ------------------------------------------------------------------ the family

  private buildFamily() {
    const v = this.v.bind(this);

    // snow-covered bench
    this.box(v(-0.55, 0.42, 0.25), v(1.9, 0.84, 1.0), C.cream, 1.2);

    // ---- dad, sitting (x ≈ -0.6) ----
    const dx = -0.6, dz = 0.25;
    this.lathe(dx, dz, [[0.001, 0.9], [0.44, 0.92], [0.47, 1.1], [0.45, 1.4], [0.49, 1.75], [0.5, 1.98], [0.42, 2.14], [0.22, 2.24], [0.12, 2.27], [0.001, 2.28]], this.knit(C.red, dx, 26, [1.55, 1.75]), 4, 0.68); // sweater torso
    this.tube(dx, dz, 2.2, 2.32, 0.14, 0.13, this.knit(C.red, dx, 40), 4); // turtleneck
    for (const s of [-1, 1]) {
      this.limb(v(dx + s * 0.22, 0.98, dz + 0.05), v(dx + s * 0.3, 0.98, dz + 0.85), 0.19, C.cream); // shorts / thighs
      this.limb(v(dx + s * 0.32, 0.95, dz + 0.9), v(dx + s * 0.42, 0.38, dz + 1.05), 0.13, C.skin); // shins
      this.limb(v(dx + s * 0.42, 0.42, dz + 1.05), v(dx + s * 0.45, 0.08, dz + 1.1), 0.135, C.red); // socks
      this.box(v(dx + s * 0.45, 0.06, dz + 1.25), v(0.22, 0.12, 0.38), C.red, 3);
    }
    // arms wrapped around the baby
    this.limb(v(dx - 0.46, 2.0, dz), v(dx - 0.5, 1.45, dz + 0.35), 0.12, C.red);
    this.limb(v(dx - 0.5, 1.45, dz + 0.35), v(dx + 0.05, 1.35, dz + 0.75), 0.11, C.red);
    this.limb(v(dx + 0.46, 2.0, dz), v(dx + 0.55, 1.5, dz + 0.3), 0.12, C.red);
    this.limb(v(dx + 0.55, 1.5, dz + 0.3), v(dx + 0.25, 1.75, dz + 0.72), 0.11, C.red);
    this.limb(v(dx, 2.25, dz), v(dx, 2.38, dz), 0.1, C.skin); // neck
    this.head(dx, 2.6, dz, 0.24, 'short');
    for (const s of [-1, 1]) this.ball(v(dx + s * 0.05, 1.37 + (s > 0 ? 0.35 : 0), dz + (s > 0 ? 0.74 : 0.77)), 0.08, C.skin, 4, v(1.2, 0.8, 1)); // hands

    // ---- baby on dad's lap ----
    const bx = dx + 0.1, bz = dz + 0.75;
    this.ball(v(bx, 1.55, bz), 0.26, this.knit(C.red, bx, 34), 4, v(1.05, 1.3, 0.95));
    this.head(bx, 2.0, bz + 0.02, 0.18, 'baby');
    this.ball(v(bx, 1.82, bz + 0.12), 0.11, C.cream, 3, v(1.2, 0.5, 1)); // collar
    for (const s of [-1, 1]) {
      this.limb(v(bx + s * 0.12, 1.3, bz + 0.1), v(bx + s * 0.16, 1.02, bz + 0.38), 0.085, C.cream);
      this.ball(v(bx + s * 0.17, 0.95, bz + 0.42), 0.09, C.red, 3, v(1, 1, 1.4));
      this.limb(v(bx + s * 0.22, 1.72, bz + 0.05), v(bx + s * 0.3, 1.5, bz + 0.22), 0.07, C.red);
    }

    // ---- mom, standing behind (x ≈ 0.4) ----
    const mx = 0.45, mz = -0.55;
    for (const s of [-1, 1]) this.limb(v(mx + s * 0.13, 0.05, mz), v(mx + s * 0.13, 1.05, mz), 0.1, C.skin);
    this.lathe(mx, mz, [[0.001, 0.98], [0.47, 0.98], [0.5, 1.05], [0.46, 1.2]], C.cream, 4, 0.75); // white skirt hem
    this.lathe(mx, mz, [[0.44, 1.15], [0.47, 1.35], [0.43, 1.6], [0.36, 1.85], [0.4, 2.1], [0.44, 2.35], [0.46, 2.52], [0.36, 2.66], [0.16, 2.72], [0.001, 2.73]], this.knit(C.red, mx, 18), 4, 0.66); // chunky knit sweater dress
    this.lathe(mx, mz + 0.02, [[0.3, 2.55], [0.5, 2.6], [0.47, 2.7], [0.2, 2.74]], this.knit(C.deepRed, mx, 30), 3.5, 0.7); // folded collar
    // left hand on dad's shoulder, right hand holding the girl
    this.limb(v(mx - 0.44, 2.5, mz), v(mx - 0.7, 2.15, mz + 0.4), 0.12, C.red);
    this.limb(v(mx - 0.7, 2.15, mz + 0.4), v(dx + 0.4, 2.15, dz - 0.05), 0.105, C.red);
    this.limb(v(mx + 0.44, 2.5, mz), v(mx + 0.7, 2.0, mz + 0.3), 0.12, C.red);
    this.limb(v(mx + 0.7, 2.0, mz + 0.3), v(1.05, 1.62, 0.25), 0.105, C.red);
    this.limb(v(mx, 2.7, mz), v(mx, 2.86, mz), 0.085, C.skin);
    this.head(mx, 3.06, mz, 0.23, 'long');
    this.ball(v(dx + 0.38, 2.17, dz - 0.03), 0.075, C.skin, 4, v(1.3, 0.7, 1)); // hand on dad's shoulder
    this.ball(v(1.06, 1.6, 0.26), 0.075, C.skin, 4); // hands joined with the girl

    // ---- girl, standing right (x ≈ 1.3) ----
    const gx = 1.32, gz = 0.35;
    for (const s of [-1, 1]) this.limb(v(gx + s * 0.1, 0.05, gz), v(gx + s * 0.1, 0.78, gz), 0.075, C.red); // red stockings
    // pleated plaid skirt
    const plaid: ColorFn = (p) => {
      const a = Math.atan2(p.z - gz, p.x - gx);
      const check = (Math.floor(a * 6) + Math.floor(p.y * 14)) & 1;
      return this.tmpColor.copy(check ? C.red : C.cream).lerp(C.red, 0.35);
    };
    this.tube(gx, gz, 0.72, 1.12, 0.4, 0.22, plaid, 4);
    this.lathe(gx, gz, [[0.001, 1.08], [0.22, 1.08], [0.23, 1.3], [0.21, 1.45], [0.24, 1.62], [0.2, 1.72], [0.08, 1.76], [0.001, 1.77]], this.knit(C.red, gx, 30), 4, 0.7); // cable knit vest
    this.ball(v(gx - 0.02, 1.62, gz + 0.16), 0.055, C.cream, 4, v(1, 1, 0.5)); // little bear brooch
    this.ball(v(gx, 1.7, gz), 0.24, C.cream, 3, v(1.1, 0.35, 0.8)); // blouse shoulders
    this.limb(v(gx - 0.24, 1.66, gz), v(1.07, 1.62, 0.28), 0.075, C.cream); // reaching for mom's hand
    this.limb(v(gx + 0.24, 1.66, gz), v(gx + 0.3, 1.18, gz + 0.05), 0.075, C.cream);
    this.limb(v(gx, 1.74, gz), v(gx, 1.84, gz), 0.065, C.skin);
    this.head(gx, 1.98, gz, 0.19, 'curly');
    this.ball(v(gx + 0.31, 1.15, gz + 0.06), 0.06, C.skin, 4);
  }

  // ------------------------------------------------------------------ the village

  private gnome(x: number, z: number, h: number) {
    const v = this.v.bind(this);
    const geo = new THREE.ConeGeometry(h * 0.27, h, 22, 4, true);
    geo.translate(x, h / 2 + h * 0.18, z);
    this.add(geo, C.red, 1.3);
    this.ball(v(x, h * 0.2, z + h * 0.06), h * 0.22, C.cream, 1.3, v(1.05, 1.1, 0.8)); // beard
    this.ball(v(x, h * 0.33, z + h * 0.26), h * 0.08, C.gold, 1.8); // nose
    this.tube(x, z, 0, h * 0.2, h * 0.25, h * 0.25, C.deepRed, 1.0); // body
  }

  private mushroom(x: number, z: number, s: number) {
    const v = this.v.bind(this);
    this.tube(x, z, 0, 1.3 * s, 0.22 * s, 0.16 * s, C.cream, 1.2);
    this.ball(v(x, 1.25 * s, z), 0.75 * s, C.red, 1.6, v(1, 0.55, 1), Math.PI * 2, Math.PI * 0.5);
    const r = rng(Math.floor(x * 100 + 7));
    for (let i = 0; i < 9; i++) {
      const a = r() * Math.PI * 2;
      const el = 0.25 + r() * 1.0;
      const px = Math.cos(a) * Math.cos(el) * 0.75 * s;
      const pz = Math.sin(a) * Math.cos(el) * 0.75 * s;
      const py = Math.sin(el) * 0.75 * s * 0.55;
      this.ball(v(x + px, 1.25 * s + py, z + pz), 0.09 * s, C.cream, 2.5);
    }
  }

  private buildVillage() {
    const v = this.v.bind(this);

    // snowy ground: a gently bumped disc, few flakes per area
    {
      const geo = new THREE.CircleGeometry(7.4, 64, 0, Math.PI * 2);
      geo.rotateX(-Math.PI / 2);
      geo.scale(1, 1, 0.42);
      const p = geo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) p.setY(i, 0.04 * Math.sin(p.getX(i) * 1.7) * Math.cos(p.getZ(i) * 2.3));
      geo.translate(0.2, 0, 0.1);
      this.add(geo, C.snow, 0.07, false); // ground stays pure sparkle
    }

    this.gnome(-5.6, -0.2, 2.4);
    this.gnome(6.1, -0.2, 2.2);
    this.mushroom(-4.1, -0.5, 1.15);
    this.mushroom(-4.35, 0.9, 0.55);

    // birch tree
    this.limb(v(-3.0, 0, -1.3), v(-3.0, 3.4, -1.3), 0.06, C.cream, 1.2);
    for (const [y, dx, dy] of [[2.0, -0.6, 0.6], [2.4, 0.55, 0.75], [2.9, -0.45, 0.5], [1.6, 0.5, 0.45]]) {
      this.limb(v(-3.0, y, -1.3), v(-3.0 + dx, y + dy, -1.3), 0.025, C.cream, 1.2);
    }

    // "Elf Village" signpost
    this.limb(v(-2.35, 0, -0.4), v(-2.35, 2.5, -0.4), 0.05, C.gold, 1.6);
    this.box(v(-2.25, 2.15, -0.38), v(1.3, 0.32, 0.06), C.green, 2.4, 0.04);
    this.box(v(-2.5, 1.7, -0.38), v(1.0, 0.26, 0.06), C.red, 2.4, -0.05);
    this.box(v(-2.25, 2.33, -0.38), v(1.32, 0.06, 0.12), C.snow, 2); // snow on the board

    // big red bauble + white cone gnome in front
    this.ball(v(-1.85, 0.45, 0.85), 0.45, C.red, 1.4);
    {
      const geo = new THREE.ConeGeometry(0.32, 1.25, 18, 2, true);
      geo.translate(-2.8, 0.62, 0.95);
      this.add(geo, (p) => (Math.abs(p.x + 2.8) < 0.06 ? C.red : C.cream), 1.4);
    }

    // ---- mushroom house ----
    const hx = 3.95, hz = -0.75;
    this.tube(hx, hz, 0, 2.5, 1.12, 0.92, C.red, 1.1);
    this.ball(v(hx, 2.45, hz), 1.55, C.cream, 1.4, v(1.1, 0.62, 1.1), Math.PI * 2, Math.PI * 0.5); // snow cap
    // green pennants hanging under the cap
    for (let i = 0; i < 9; i++) {
      const a = -Math.PI * 0.05 + (i / 8) * Math.PI * 1.1;
      const px = hx + Math.cos(a) * 1.15;
      const pz = hz + Math.sin(a) * 1.15;
      const geo = new THREE.ConeGeometry(0.18, 0.55, 3, 1, true);
      geo.rotateX(Math.PI);
      geo.translate(px, 2.2, pz);
      this.add(geo, C.green, 1.6);
      this.ball(v(px, 1.9, pz), 0.06, C.cream, 2);
    }
    // round window + warm doorway
    {
      const geo = new THREE.CircleGeometry(0.33, 24);
      geo.translate(hx - 0.42, 1.65, hz + 1.03);
      this.add(geo, C.glow, 3);
      const door = new THREE.CircleGeometry(0.42, 24, 0, Math.PI);
      door.translate(hx + 0.32, 1.0, hz + 1.06);
      this.add(door, C.glow, 3.4);
      const doorLow = new THREE.PlaneGeometry(0.84, 1.0);
      doorLow.translate(hx + 0.32, 0.5, hz + 1.06);
      this.add(doorLow, C.glow, 3.4);
    }
    this.box(v(hx + 0.95, 0.65, hz + 1.0), v(0.5, 1.3, 0.08), C.brown, 2, 0.15); // door leaf ajar

    // peppermint candy
    {
      const geo = new THREE.CylinderGeometry(0.36, 0.36, 0.12, 32, 1);
      geo.rotateX(Math.PI / 2);
      geo.translate(2.55, 0.38, 1.1);
      this.add(geo, (p) => {
        const a = Math.atan2(p.y - 0.38, p.x - 2.55);
        return Math.floor((a / Math.PI) * 4 + 8) % 2 ? C.red : C.cream;
      }, 2);
    }
  }

  // ------------------------------------------------------------------ sampling

  /** The solid parts (figures + props, no ground) as one vertex-coloured geometry. */
  solidGeometry(): THREE.BufferGeometry {
    return mergeGeometries(this.solidParts, false)!;
  }

  sample(count: number, seed = 77): FamilyTargets {
    const merged = mergeGeometries(this.parts, false)!;
    const mesh = new THREE.Mesh(merged);
    const sampler = new MeshSurfaceSampler(mesh).setWeightAttribute('weight');
    (sampler as unknown as { setRandomGenerator(f: () => number): void }).setRandomGenerator(rng(seed));
    sampler.build();
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const p = new THREE.Vector3();
    const n = new THREE.Vector3();
    const c = new THREE.Color();
    for (let i = 0; i < count; i++) {
      sampler.sample(p, n, c);
      p.multiplyScalar(FamilyScene.SCALE);
      p.z += FamilyScene.OFFSET_Z;
      positions[i * 3] = p.x;
      positions[i * 3 + 1] = p.y;
      positions[i * 3 + 2] = p.z;
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    merged.dispose();
    return { positions, colors };
  }
}
