import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp, easeInOutCubic, rng } from '../core/math';
import { GlowPoints } from './GlowPoints';

/**
 * SnowGlobe — the opening's keepsake: a glass globe with a miniature Christmas
 * village inside, resting on a snowy sill at the bottom of the frame.
 *
 * Cheap by design (≤ 6 draw calls, ~10k triangles):
 * - the miniature is one merged mesh with lighting baked into vertex colours (unlit);
 * - the glass is a single front-facing shell with a custom Fresnel / fake-reflection
 *   shader (no transmission pass, no refraction, no env-map sampling);
 * - the snow inside is a small GPU point set (none on low-tier devices);
 * - it tilts toward the pointer / device with a damped spring, and the tilt's
 *   velocity stirs the snow.
 * It is camera-attached and exists only on the opening; the scene disposes it once
 * the story starts.
 */
export class SnowGlobe {
  readonly group = new THREE.Group();
  private pivot = new THREE.Group();
  private disposables: { dispose(): void }[] = [];
  private glassMat: THREE.ShaderMaterial;
  private snowMat: THREE.ShaderMaterial | null = null;
  private lights: GlowPoints;
  private tilt = new THREE.Vector2();
  private tiltVel = new THREE.Vector2();
  private tiltTarget = new THREE.Vector2();
  private stir = 0;
  private swirl = 0;
  private enterT = 0;
  private leaveT = -1;
  private orientation: THREE.Vector2 | null = null;
  readonly R = 0.3;

  constructor(
    private camera: THREE.PerspectiveCamera,
    snowCount: number,
  ) {
    const R = this.R;
    this.group.add(this.pivot);

    // ---- base: dark walnut pedestal with a champagne-gold ring (baked shading, unlit) ----
    const profile = [
      new THREE.Vector2(0, 0),
      new THREE.Vector2(R * 1.02, 0),
      new THREE.Vector2(R * 1.06, R * 0.06),
      new THREE.Vector2(R * 0.98, R * 0.12),
      new THREE.Vector2(R * 0.9, R * 0.36),
      new THREE.Vector2(R * 0.84, R * 0.42),
      new THREE.Vector2(R * 0.76, R * 0.46),
      new THREE.Vector2(0, R * 0.46),
    ];
    const base = new THREE.LatheGeometry(profile, 48);
    bakeShade(base, new THREE.Color('#6a4430'), new THREE.Color('#140b07'), 0.55);
    const ring = new THREE.TorusGeometry(R * 0.94, R * 0.035, 8, 64);
    ring.rotateX(Math.PI / 2);
    ring.translate(0, R * 0.25, 0);
    bakeShade(ring, new THREE.Color('#ffe2a8'), new THREE.Color('#8a6428'), 0.9);

    // ---- the miniature inside: snow mound, cottages, a tree ----
    const cy = R * 0.46 + R * 0.78; // sphere centre (the globe sits in the base)
    const parts: THREE.BufferGeometry[] = [base.toNonIndexed(), ring.toNonIndexed()];
    base.dispose();
    ring.dispose();
    const mound = new THREE.SphereGeometry(R * 0.86, 40, 12, 0, Math.PI * 2, 0, Math.PI * 0.32);
    mound.scale(1, 0.35, 1);
    mound.translate(0, cy - R * 0.62, 0);
    bakeShade(mound, new THREE.Color('#cfdcf0'), new THREE.Color('#7f93b8'), 0.6); // below the bloom threshold
    parts.push(mound.toNonIndexed());
    mound.dispose();
    const r = rng(17);
    const ground = cy - R * 0.4;
    const housesAt: [number, number, number][] = [
      [-0.42, -0.18, 0.5],
      [0.4, -0.22, -0.6],
      [-0.12, -0.46, 0.15],
      [0.2, 0.32, -0.3],
      [-0.46, 0.22, 0.9],
    ];
    const winPos: number[] = [];
    for (const [hx, hz, yaw] of housesAt) {
      const w = R * (0.2 + r() * 0.06);
      const h = R * (0.15 + r() * 0.06);
      const m = new THREE.Matrix4().makeRotationY(yaw).setPosition(hx * R, ground, hz * R);
      const wall = new THREE.BoxGeometry(w, h, w * 0.8);
      wall.translate(0, h / 2, 0);
      bakeShade(wall, new THREE.Color(['#c98a66', '#b07a5e', '#a88a74'][Math.floor(r() * 3)]), new THREE.Color('#3a241a'), 0.6);
      const tri = new THREE.Shape();
      tri.moveTo(-w * 0.62, 0);
      tri.lineTo(0, h * 0.75);
      tri.lineTo(w * 0.62, 0);
      tri.closePath();
      const roof = new THREE.ExtrudeGeometry(tri, { depth: w * 0.9, bevelEnabled: false });
      roof.translate(0, h, -w * 0.45);
      bakeShade(roof, new THREE.Color('#d8e3f4'), new THREE.Color('#93a6c8'), 0.5);
      for (const g of [wall, roof]) {
        g.applyMatrix4(m);
        parts.push(g.index ? g.toNonIndexed() : g);
      }
      // two lit windows on the front
      const v = new THREE.Vector3();
      for (const s of [-1, 1]) {
        v.set(s * w * 0.22, h * 0.45, w * 0.41).applyMatrix4(m);
        winPos.push(v.x, v.y, v.z);
        const win = new THREE.PlaneGeometry(w * 0.16, h * 0.28);
        win.translate(s * w * 0.22, h * 0.45, w * 0.401);
        win.applyMatrix4(m);
        paint(win, new THREE.Color(1.3, 0.85, 0.36));
        parts.push(win.toNonIndexed());
        win.dispose();
      }
    }
    // tree in the centre
    const treeParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const c = new THREE.ConeGeometry(R * (0.17 - i * 0.035), R * 0.2, 10, 1);
      c.translate(0, ground + R * (0.12 + i * 0.1), R * 0.02);
      bakeShade(c, new THREE.Color('#4f9a72'), new THREE.Color('#123326'), 0.6, R * 0.25);
      treeParts.push(c.toNonIndexed());
      c.dispose();
    }
    parts.push(...treeParts);
    for (const g of parts) ensureColor(g);
    const merged = mergeGeometries(parts);
    parts.forEach((g) => g.dispose());
    const miniMat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false });
    const mini = new THREE.Mesh(merged, miniMat);
    this.disposables.push(merged, miniMat);
    this.pivot.add(mini);

    // tiny lights: windows + tree + star
    const lp: number[] = [...winPos];
    const lc: number[] = [];
    const ls: number[] = [];
    for (let i = 0; i < winPos.length / 3; i++) {
      lc.push(1.0, 0.62, 0.28);
      ls.push(5);
    }
    for (let i = 0; i < 26; i++) {
      const t = r();
      const y = ground + R * (0.08 + t * 0.4);
      const rad = R * 0.16 * (1 - t) + R * 0.01;
      const a = r() * Math.PI * 2;
      lp.push(Math.cos(a) * rad, y, Math.sin(a) * rad + R * 0.02);
      const gold = r() < 0.7;
      lc.push(gold ? 1.2 : 1.1, gold ? 0.86 : 0.35, gold ? 0.45 : 0.35);
      ls.push(3.5);
    }
    lp.push(0, ground + R * 0.53, R * 0.02);
    lc.push(1.6, 1.25, 0.65);
    ls.push(12);
    this.lights = new GlowPoints(new Float32Array(lp), new Float32Array(lc), new Float32Array(ls), { twinkle: 0.35 });
    this.lights.material.uniforms.uIntensity.value = 1.1;
    this.disposables.push(this.lights.geometry, this.lights.material);
    this.pivot.add(this.lights);

    // ---- snow inside the globe (GPU, bounded by the sphere) ----
    if (snowCount > 0) {
      const seeds = new Float32Array(snowCount * 4);
      for (let i = 0; i < snowCount; i++) seeds.set([r(), r(), r(), r()], i * 4);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(snowCount * 3), 3));
      geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
      this.snowMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uStir: { value: 0 },
          uSwirl: { value: 0 },
          uR: { value: R * 0.9 },
          uCenterY: { value: cy },
          uFloor: { value: ground + R * 0.02 },
          uPixelRatio: { value: 1 },
        },
        vertexShader: /* glsl */ `
          attribute vec4 aSeed;
          uniform float uTime, uStir, uSwirl, uR, uCenterY, uFloor, uPixelRatio;
          varying float vA;
          void main(){
            float H = uCenterY + uR - uFloor;
            float speed = 0.012 + aSeed.x * 0.018 + uStir * 0.05;
            float y = uFloor + H - mod(aSeed.y * H + uTime * speed, H);
            float ang = aSeed.z * 6.2832 + uSwirl * (0.6 + aSeed.w) + sin(uTime * 0.7 + aSeed.y * 9.0) * 0.2;
            float rad = sqrt(aSeed.w) * uR * 0.92;
            vec3 p = vec3(cos(ang) * rad, y, sin(ang) * rad);
            p.y += sin(uTime * 1.3 + aSeed.x * 20.0) * uR * 0.03 * (0.3 + uStir);
            // keep inside the sphere
            vec3 d = p - vec3(0.0, uCenterY, 0.0);
            float inside = step(length(d), uR);
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = (1.2 + aSeed.x * 2.0) * uPixelRatio * 5.0 / -mv.z;
            vA = inside * (0.55 + 0.45 * aSeed.z);
          }`,
        fragmentShader: /* glsl */ `
          varying float vA;
          void main(){ vec2 p = gl_PointCoord * 2.0 - 1.0; float r2 = dot(p, p); if (r2 > 1.0 || vA < 0.01) discard;
            gl_FragColor = vec4(vec3(0.92, 0.96, 1.0) * exp(-r2 * 3.0) * vA, 1.0); }`,
      });
      const pts = new THREE.Points(geo, this.snowMat);
      pts.frustumCulled = false;
      pts.renderOrder = 61;
      this.disposables.push(geo, this.snowMat);
      this.pivot.add(pts);
    }

    // ---- glass shell: Fresnel rim + painted reflections, one transparent layer ----
    this.glassMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uTime: { value: 0 }, uFade: { value: 1 } },
      vertexShader: /* glsl */ `
        varying vec3 vN; varying vec3 vV;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalize(normalMatrix * normal);
          vV = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime, uFade;
        varying vec3 vN; varying vec3 vV;
        void main(){
          vec3 N = normalize(vN); vec3 V = normalize(vV);
          float ndv = clamp(dot(N, V), 0.0, 1.0);
          float fres = pow(1.0 - ndv, 3.0);
          vec3 R = reflect(-V, N);
          // the night around it: cool sky above, a warm glow of the village below
          vec3 sky = mix(vec3(0.04, 0.07, 0.15), vec3(0.32, 0.46, 0.78), smoothstep(-0.1, 0.9, R.y));
          vec3 warm = vec3(1.0, 0.68, 0.34) * smoothstep(0.1, -0.7, R.y) * 0.5;
          // a soft window-shaped highlight and a sharp moon glint
          float win = smoothstep(0.14, 0.08, abs(R.x + 0.4)) * smoothstep(0.26, 0.16, abs(R.y - 0.42));
          float glint = pow(max(dot(R, normalize(vec3(-0.45, 0.55, 0.7))), 0.0), 120.0);
          vec3 col = (sky + warm) * fres * 1.1 + vec3(0.85, 0.92, 1.0) * (win * 0.5 + glint * 1.6);
          float a = clamp(0.015 + fres * 0.6 + win * 0.2 + glint, 0.0, 1.0) * uFade;
          gl_FragColor = vec4(col, a);
        }`,
    });
    const glassGeo = new THREE.SphereGeometry(R, 48, 32);
    const glass = new THREE.Mesh(glassGeo, this.glassMat);
    glass.position.y = cy;
    glass.renderOrder = 62;
    this.disposables.push(glassGeo, this.glassMat);
    this.pivot.add(glass);

    // ---- snowy sill under it (runs off the bottom of the frame) ----
    const sill = new THREE.SphereGeometry(1, 32, 10, 0, Math.PI * 2, 0, Math.PI / 2);
    sill.scale(R * 4.6, R * 0.5, R * 2.4);
    sill.translate(R * 0.5, -R * 0.42, 0);
    bakeShade(sill, new THREE.Color('#b8c7e0'), new THREE.Color('#2c3d60'), 0.5);
    const sillMat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false });
    const sillMesh = new THREE.Mesh(sill, sillMat);
    this.disposables.push(sill, sillMat);
    this.group.add(sillMesh);

    this.group.traverse((o) => (o.frustumCulled = false));
    camera.add(this.group);

    // device tilt where it is available without a permission prompt (Android); iOS uses touch
    window.addEventListener('deviceorientation', this.onOrientation);
    this.layout();
  }

  private onOrientation = (e: DeviceOrientationEvent) => {
    if (e.gamma == null || e.beta == null) return;
    this.orientation ??= new THREE.Vector2();
    this.orientation.set(clamp(e.gamma / 30, -1, 1), clamp((e.beta - 45) / 30, -1, 1));
  };

  /** -1..1 pointer position: the globe leans toward it. */
  setPointer(x: number, y: number) {
    this.tiltTarget.set(x, y);
  }

  /** Runtime quality: the snow inside can be switched off (the globe stays). */
  setSnow(on: boolean) {
    this.pivot.traverse((o) => {
      if ((o as THREE.Points).isPoints && o !== this.lights) o.visible = on;
    });
  }

  /** Slides out of frame; `done` reports when it can be disposed. */
  leave() {
    if (this.leaveT < 0) this.leaveT = 0;
  }

  get done() {
    return this.leaveT > 1.4;
  }

  get leaving() {
    return this.leaveT >= 0;
  }

  /** Places the globe at the lower right (landscape) or lower centre-right (portrait). */
  private layout() {
    const d = 2.0;
    const hh = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2) * d;
    const hw = hh * this.camera.aspect;
    const portrait = this.camera.aspect < 1;
    const s = portrait ? Math.min(hh * 0.75, (hw * 0.95) / (this.R * 2.2)) : hh * 1.12;
    this.group.scale.setScalar(s);
    // portrait: lower right, above the buttons; landscape: resting on the bottom edge, right of centre
    if (portrait) this.group.position.set(hw * 0.5, -hh * 0.5, -d);
    else this.group.position.set(hw * 0.7, -hh + this.R * 0.15 * s, -d);
  }

  update(dt: number, time: number, pixelRatio: number) {
    this.layout();
    // enter: rise from below; leave: sink out of frame
    this.enterT = Math.min(1, this.enterT + dt / 1.6);
    let drop = (1 - easeInOutCubic(this.enterT)) * 0.9;
    if (this.leaveT >= 0) {
      this.leaveT += dt;
      drop += easeInOutCubic(clamp(this.leaveT / 1.2)) * 1.1;
    }
    this.group.position.y -= drop * this.group.scale.x;

    // damped spring toward the pointer / device tilt, plus a slow idle sway
    const tx = (this.orientation?.x ?? this.tiltTarget.x) * 0.22 + Math.sin(time * 0.35) * 0.03;
    const ty = (this.orientation?.y ?? this.tiltTarget.y) * 0.14;
    const k = 18;
    const c = 5.5; // slightly under-damped: a gentle inertial wobble
    this.tiltVel.x += ((tx - this.tilt.x) * k - this.tiltVel.x * c) * dt;
    this.tiltVel.y += ((ty - this.tilt.y) * k - this.tiltVel.y * c) * dt;
    this.tilt.x += this.tiltVel.x * dt;
    this.tilt.y += this.tiltVel.y * dt;
    this.pivot.rotation.set(this.tilt.y * 0.6, this.tilt.x * 0.8, -this.tilt.x * 0.6);
    // tilt velocity stirs the snow, which then settles
    this.stir = Math.min(1.5, this.stir * Math.exp(-dt * 0.9) + this.tiltVel.length() * dt * 2.2);
    this.swirl += dt * (0.05 + this.stir * 1.4);

    if (this.snowMat) {
      const u = this.snowMat.uniforms;
      u.uTime.value = time;
      u.uStir.value = this.stir;
      u.uSwirl.value = this.swirl;
      u.uPixelRatio.value = pixelRatio;
    }
    this.lights.update(time, pixelRatio * 0.02);
    this.glassMat.uniforms.uTime.value = time;
    this.group.visible = !this.done;
  }

  dispose() {
    window.removeEventListener('deviceorientation', this.onOrientation);
    this.camera.remove(this.group);
    for (const d of this.disposables) d.dispose();
  }
}

/** Bakes simple key + ambient lighting into vertex colours (unlit materials stay lit-looking). */
function bakeShade(g: THREE.BufferGeometry, lit: THREE.Color, shadow: THREE.Color, wrap = 0.5, heightTint = 0) {
  g.computeVertexNormals();
  const n = g.attributes.normal as THREE.BufferAttribute;
  const p = g.attributes.position as THREE.BufferAttribute;
  const key = new THREE.Vector3(-0.35, 0.8, 0.5).normalize();
  const col = new Float32Array(n.count * 3);
  const v = new THREE.Vector3();
  const c = new THREE.Color();
  let minY = Infinity;
  for (let i = 0; i < p.count; i++) minY = Math.min(minY, p.getY(i));
  for (let i = 0; i < n.count; i++) {
    v.fromBufferAttribute(n, i);
    let l = (v.dot(key) + wrap) / (1 + wrap);
    l = clamp(l);
    if (heightTint > 0) l = clamp(l + (p.getY(i) - minY) / heightTint * 0.15);
    c.copy(shadow).lerp(lit, l);
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
}

function paint(g: THREE.BufferGeometry, c: THREE.Color) {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}

/** Keeps only the attributes every part shares so the miniature merges into one geometry. */
function ensureColor(g: THREE.BufferGeometry) {
  if (!g.attributes.color) paint(g, new THREE.Color(1, 1, 1));
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'color') g.deleteAttribute(k);
}
