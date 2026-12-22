import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { rng } from '../core/math';
import type { QualitySettings } from '../core/quality';
import { GlowPoints } from './GlowPoints';
import { addSnowCover } from './materials';
import { NOISE_GLSL } from './shaders/common';
import { sharedGlow } from './textures';

export const PALETTE = {
  navy: new THREE.Color('#071329'),
  winter: new THREE.Color('#10264A'),
  ice: new THREE.Color('#A9D9FF'),
  gold: new THREE.Color('#FFD78A'),
  warmWhite: new THREE.Color('#FFF8E9'),
  red: new THREE.Color('#B52638'),
};

export const MOON_DIR = new THREE.Vector3(-0.5, 0.3, -0.82).normalize();

/**
 * Snowy European village at night: sky, stars, moon, snow field, houses with
 * warm windows, pine forest, street lamps, moonlight shafts and lighting.
 */
export class Environment {
  readonly group = new THREE.Group();
  readonly moonLight: THREE.DirectionalLight;
  private glowPoints: GlowPoints[] = [];
  private skyMat: THREE.ShaderMaterial;
  private rayMat: THREE.ShaderMaterial;
  private groundMat: THREE.MeshStandardMaterial;
  private distantWindows: GlowPoints | null = null;

  constructor(private q: QualitySettings) {
    // ---------- Sky ----------
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenith: { value: new THREE.Color('#02060f') },
        uMid: { value: PALETTE.navy.clone() },
        uHorizon: { value: new THREE.Color('#1d3766') },
        uMoonDir: { value: MOON_DIR },
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position.z = gl_Position.w; }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uZenith, uMid, uHorizon, uMoonDir;
        uniform float uTime;
        varying vec3 vDir;
        ${NOISE_GLSL}
        void main(){
          vec3 d = normalize(vDir);
          float h = clamp(d.y, -0.2, 1.0);
          vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.28, h));
          col = mix(col, uZenith, smoothstep(0.3, 1.0, h));
          float m = max(0.0, dot(d, uMoonDir));
          col += vec3(0.45, 0.6, 0.9) * pow(m, 18.0) * 0.35 + vec3(0.3, 0.45, 0.8) * pow(m, 4.0) * 0.08;
          // faint drifting clouds near the horizon
          float c = vnoise(vec3(d.xz / max(0.12, d.y + 0.15) * 1.6 + vec2(uTime * 0.004, 0.0), 0.0));
          c = smoothstep(0.55, 0.95, c) * smoothstep(0.55, 0.05, h) * smoothstep(-0.05, 0.08, h);
          col = mix(col, vec3(0.16, 0.24, 0.4), c * 0.35);
          // dither
          col += (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(500, 48, 24), this.skyMat);
    sky.renderOrder = -10;
    sky.frustumCulled = false;
    this.group.add(sky);

    this.addStars();
    this.addMoon();

    // ---------- Lights ----------
    const hemi = new THREE.HemisphereLight(new THREE.Color('#3b5d99'), new THREE.Color('#0a1326'), 0.6);
    this.group.add(hemi);
    this.moonLight = new THREE.DirectionalLight(new THREE.Color('#b6d4ff'), 1.25);
    this.moonLight.position.copy(MOON_DIR).multiplyScalar(60);
    this.moonLight.target.position.set(0, 2, 0);
    if (q.shadows) {
      this.moonLight.castShadow = true;
      this.moonLight.shadow.mapSize.set(1024, 1024);
      const sc = this.moonLight.shadow.camera;
      sc.left = -22;
      sc.right = 22;
      sc.top = 22;
      sc.bottom = -22;
      sc.near = 10;
      sc.far = 140;
      this.moonLight.shadow.bias = -0.0005;
      this.moonLight.shadow.normalBias = 0.04;
      this.moonLight.shadow.radius = 4;
    }
    this.group.add(this.moonLight, this.moonLight.target);

    // ---------- Ground ----------
    this.groundMat = addSnowCover(
      new THREE.MeshStandardMaterial({ color: new THREE.Color('#b4c4dc'), roughness: 0.82, metalness: 0 }),
      { amount: 1.2, scale: 0.6, snowColor: '#c4d3e8', sparkle: 2.2 },
    );
    const gGeo = new THREE.PlaneGeometry(700, 700, q.tier === 'low' ? 120 : 220, q.tier === 'low' ? 120 : 220);
    gGeo.rotateX(-Math.PI / 2);
    const pos = gGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const r = Math.hypot(x, z);
      const k = THREE.MathUtils.smoothstep(r, 16, 40);
      const y =
        k * (Math.sin(x * 0.09) * Math.cos(z * 0.07) * 0.9 + Math.sin(x * 0.031 + z * 0.023) * 1.6) +
        THREE.MathUtils.smoothstep(r, 80, 250) * 9 +
        Math.sin(x * 0.7) * Math.sin(z * 0.6) * 0.04;
      pos.setY(i, y);
    }
    gGeo.computeVertexNormals();
    const ground = new THREE.Mesh(gGeo, this.groundMat);
    ground.receiveShadow = q.shadows;
    this.group.add(ground);

    this.addVillage();
    this.addForest();
    this.addLamps();
    this.addDistantLayers();

    // ---------- Moonlight shafts (fake volumetrics) ----------
    this.rayMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 }, uOpacity: { value: 0.085 }, uColor: { value: new THREE.Color('#9cc4ff') } },
      vertexShader: /* glsl */ `
        varying vec2 vUv; varying vec3 vN; varying vec3 vView;
        void main(){ vUv = uv; vec4 wp = modelMatrix * vec4(position,1.0);
          vN = normalize(mat3(modelMatrix) * normal); vView = normalize(cameraPosition - wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp; }`,
      fragmentShader: /* glsl */ `
        uniform float uTime, uOpacity; uniform vec3 uColor;
        varying vec2 vUv; varying vec3 vN; varying vec3 vView;
        ${NOISE_GLSL}
        void main(){
          float edge = pow(abs(dot(vN, vView)), 1.6);
          float along = smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
          float streak = 0.55 + 0.45 * vnoise(vec3(vUv.x * 18.0, vUv.y * 2.0 - uTime * 0.05, uTime * 0.03));
          gl_FragColor = vec4(uColor * edge * along * streak * uOpacity, 1.0);
        }`,
    });
    const rays = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const cone = new THREE.Mesh(new THREE.CylinderGeometry(1.2 + i * 0.6, 6.5 + i * 2.5, 70, 32, 1, true), this.rayMat);
      cone.position.copy(MOON_DIR).multiplyScalar(35);
      cone.position.y += 0.5;
      cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), MOON_DIR);
      cone.position.x += (i - 1) * 2.2;
      rays.add(cone);
    }
    this.group.add(rays);
  }

  private addStars() {
    const n = this.q.tier === 'low' ? 1500 : 3500;
    const r = rng(7);
    const p = new Float32Array(n * 3);
    const c = new Float32Array(n * 3);
    const s = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const u = r();
      const v = 0.04 + Math.pow(r(), 0.8) * 0.96;
      const th = u * Math.PI * 2;
      const y = v;
      const rr = Math.sqrt(1 - y * y);
      p.set([Math.cos(th) * rr * 450, y * 450, Math.sin(th) * rr * 450], i * 3);
      const warm = r();
      const b = 0.35 + Math.pow(r(), 4) * 1.6;
      c.set(warm > 0.85 ? [b, b * 0.9, b * 0.7] : [b * 0.85, b * 0.92, b], i * 3);
      s[i] = 1.2 + Math.pow(r(), 6) * 3.5;
    }
    const stars = new GlowPoints(p, c, s, { twinkle: 0.55, sizeAttenuation: false });
    stars.renderOrder = -9;
    this.glowPoints.push(stars);
    this.group.add(stars);
  }

  private addMoon() {
    const moonPos = MOON_DIR.clone().multiplyScalar(420);
    const glow = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: sharedGlow(), color: new THREE.Color(0.55, 0.7, 1.0), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }),
    );
    glow.scale.setScalar(150);
    glow.position.copy(moonPos);
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(11, 48),
      new THREE.ShaderMaterial({
        fog: false,
        uniforms: {},
        vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0);} `,
        fragmentShader: `${NOISE_GLSL}
          varying vec2 vUv;
          void main(){ vec2 p = vUv*2.0-1.0; float r = length(p);
            float n = vnoise(vec3(p*3.0, 1.0))*0.6 + vnoise(vec3(p*8.0, 2.0))*0.4;
            vec3 c = mix(vec3(1.6,1.65,1.75), vec3(1.15,1.22,1.35), smoothstep(0.45,0.75,n));
            c *= 1.0 - 0.25*pow(r,3.0);
            gl_FragColor = vec4(c, smoothstep(1.0, 0.97, r)); }`,
        transparent: true,
      }),
    );
    disc.position.copy(moonPos);
    disc.lookAt(0, 0, 0);
    this.group.add(glow, disc);
  }

  private addVillage() {
    const r = rng(11);
    const walls: THREE.BufferGeometry[] = [];
    const roofs: THREE.BufferGeometry[] = [];
    const snow: THREE.BufferGeometry[] = [];
    const windows: THREE.BufferGeometry[] = [];
    const lightPos: number[] = [];
    const wallColors = ['#6b4f3f', '#7a5a46', '#8b6f5a', '#5a4a52', '#6e5c4e', '#3f4a5c'].map((c) => new THREE.Color(c));

    const count = this.q.tier === 'low' ? 16 : 24;
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < count; i++) {
      // Houses wrap around the plaza, leaving the camera side open.
      const a = -Math.PI * 0.95 + (i / (count - 1)) * Math.PI * 1.9 + (r() - 0.5) * 0.12 - Math.PI / 2;
      const ring = i % 2 === 0 ? 27 + r() * 4 : 36 + r() * 7;
      const x = Math.cos(a) * ring;
      const z = Math.sin(a) * ring;
      if (z > 8) continue;
      const w = 4 + r() * 3;
      const h = 3.2 + r() * 3.2;
      const d = 4 + r() * 2.5;
      const rh = 2 + r() * 1.6;
      const yaw = Math.atan2(-x, -z); // front faces plaza

      const wall = new THREE.BoxGeometry(w, h, d);
      wall.translate(0, h / 2, 0);
      const col = wallColors[Math.floor(r() * wallColors.length)];
      paint(wall, col);
      const tri = new THREE.Shape();
      tri.moveTo(-w / 2 - 0.35, 0);
      tri.lineTo(0, rh);
      tri.lineTo(w / 2 + 0.35, 0);
      tri.closePath();
      const roof = new THREE.ExtrudeGeometry(tri, { depth: d + 0.6, bevelEnabled: false });
      roof.translate(0, h, -(d + 0.6) / 2);
      paint(roof, new THREE.Color('#2a1c1c'));
      const snowRoof = new THREE.ExtrudeGeometry(tri, { depth: d + 0.7, bevelEnabled: false });
      snowRoof.scale(1.03, 1.05, 1);
      snowRoof.translate(0, h + 0.12, -(d + 0.7) / 2);
      const chimney = new THREE.BoxGeometry(0.6, 1.6, 0.6);
      chimney.translate(w * 0.22, h + rh * 0.7, -d * 0.15);
      paint(chimney, new THREE.Color('#4a3530'));

      // Windows on the front face (+z local)
      const winStart = windows.length;
      const cols = Math.max(2, Math.floor(w / 1.6));
      const rows = h > 5 ? 2 : 1;
      for (let rr = 0; rr < rows; rr++) {
        for (let cc = 0; cc < cols; cc++) {
          if (r() < 0.18) continue;
          const win = new THREE.PlaneGeometry(0.75, 1.0);
          const wx = -w / 2 + (w / cols) * (cc + 0.5);
          const wy = rows === 2 ? (rr === 0 ? h * 0.3 : h * 0.72) : h * 0.55;
          win.translate(wx, wy, d / 2 + 0.02);
          const warmth = 0.75 + r() * 0.5;
          paint(win, new THREE.Color(3.2 * warmth, 1.9 * warmth, 0.75 * warmth));
          windows.push(win);
        }
      }
      // side window
      const sw = new THREE.PlaneGeometry(0.7, 0.9);
      sw.rotateY(Math.PI / 2);
      sw.translate(w / 2 + 0.02, h * 0.55, 0);
      paint(sw, new THREE.Color(2.6, 1.5, 0.6));
      windows.push(sw);

      m4.makeRotationY(yaw).setPosition(x, 0, z);
      for (const g of [wall, roof, chimney]) {
        g.applyMatrix4(m4);
        (g === wall || g === chimney ? walls : roofs).push(g);
      }
      snowRoof.applyMatrix4(m4);
      snow.push(snowRoof);
      for (const wg of windows.slice(winStart)) wg.applyMatrix4(m4);

      // Fairy lights along the front eave on some houses
      if (r() < 0.55) {
        const v = new THREE.Vector3();
        const n = 14;
        for (let k = 0; k <= n; k++) {
          const t = k / n;
          const ex = -w / 2 - 0.3 + t * (w + 0.6);
          const ey = h - 0.05 - Math.sin(t * Math.PI * 4) * 0.08;
          v.set(ex, ey, d / 2 + 0.35).applyMatrix4(m4);
          lightPos.push(v.x, v.y, v.z);
        }
      }
    }

    const wallMat = addSnowCover(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }), { amount: 0.25, scale: 2 });
    const roofMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
    const snowMat = addSnowCover(new THREE.MeshStandardMaterial({ color: '#e8f1fd', roughness: 0.85 }), { amount: 1.2, sparkle: 1.2 });
    const winMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: true });
    const add = (geos: THREE.BufferGeometry[], mat: THREE.Material, cast = true) => {
      if (!geos.length) return;
      const merged = mergeGeometries(geos.map((g) => (g.index ? g.toNonIndexed() : g)));
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = cast && this.q.shadows;
      mesh.receiveShadow = this.q.shadows;
      this.group.add(mesh);
      geos.forEach((g) => g.dispose());
    };
    // ensure every geometry has a color attribute before merging
    for (const g of snow) paint(g, new THREE.Color(1, 1, 1));
    add(walls, wallMat);
    add(roofs, roofMat);
    add(snow, snowMat);
    add(windows, winMat, false);

    if (lightPos.length) {
      const n = lightPos.length / 3;
      const c = new Float32Array(n * 3);
      const s = new Float32Array(n);
      const pal = [PALETTE.gold, PALETTE.warmWhite, PALETTE.gold, PALETTE.red, PALETTE.ice];
      for (let i = 0; i < n; i++) {
        const col = pal[i % pal.length];
        c.set([col.r * 2.2, col.g * 2.2, col.b * 2.2], i * 3);
        s[i] = 1.4;
      }
      const gp = new GlowPoints(new Float32Array(lightPos), c, s, { twinkle: 0.35 });
      this.glowPoints.push(gp);
      this.group.add(gp);
    }
  }

  private addForest() {
    const r = rng(23);
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const cone = new THREE.ConeGeometry(1.6 - i * 0.33, 2.4, 9, 1);
      cone.translate(0, 1.6 + i * 1.25, 0);
      parts.push(cone);
    }
    const trunk = new THREE.CylinderGeometry(0.15, 0.2, 1.2, 6);
    trunk.translate(0, 0.6, 0);
    parts.push(trunk);
    const geo = mergeGeometries(parts.map((g) => g.toNonIndexed()));
    const mat = addSnowCover(new THREE.MeshStandardMaterial({ color: '#12322c', roughness: 0.9 }), { amount: 0.6, scale: 2.5 });
    const n = this.q.forestTrees;
    const mesh = new THREE.InstancedMesh(geo, mat, n);
    const m = new THREE.Matrix4();
    const qn = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    let placed = 0;
    while (placed < n) {
      const a = r() * Math.PI * 2;
      const rad = 48 + Math.pow(r(), 0.7) * 110;
      p.set(Math.cos(a) * rad, 0, Math.sin(a) * rad);
      if (p.z > 20 && Math.abs(p.x) < 30) continue; // keep the camera side clear
      p.y = THREE.MathUtils.smoothstep(rad, 80, 250) * 9 - 0.3;
      const sc = 1.4 + r() * 2.2;
      s.set(sc, sc * (0.9 + r() * 0.5), sc);
      qn.setFromAxisAngle(new THREE.Vector3(0, 1, 0), r() * 6.28);
      m.compose(p, qn, s);
      mesh.setMatrixAt(placed++, m);
    }
    mesh.castShadow = false;
    mesh.receiveShadow = this.q.shadows;
    this.group.add(mesh);
  }

  /**
   * Background depth: three layered pine ridges and a distant village on a hillside,
   * with atmospheric perspective baked into flat colours (no lighting, no fog math),
   * plus a soft haze band at the horizon. ~6 draw calls, a few thousand triangles.
   */
  private addDistantLayers() {
    const r = rng(31);
    const horizon = new THREE.Color('#1d3766');
    const navy = new THREE.Color('#081a33');
    const cone = new THREE.ConeGeometry(1, 1, 7, 1);
    cone.translate(0, 0.5, 0);
    // far -> near: lighter (hazier) -> darker
    const layers = [
      { radius: 300, spread: 30, count: this.q.tier === 'low' ? 70 : 110, haze: 0.72, h: [26, 44] },
      { radius: 250, spread: 25, count: this.q.tier === 'low' ? 60 : 95, haze: 0.5, h: [22, 36] },
      { radius: 205, spread: 20, count: this.q.tier === 'low' ? 50 : 80, haze: 0.3, h: [18, 30] },
    ];
    const m = new THREE.Matrix4();
    const qn = new THREE.Quaternion();
    const sc = new THREE.Vector3();
    const p = new THREE.Vector3();
    layers.forEach((L, li) => {
      const mat = new THREE.MeshBasicMaterial({ color: navy.clone().lerp(horizon, L.haze), fog: false });
      const mesh = new THREE.InstancedMesh(cone, mat, L.count);
      for (let i = 0; i < L.count; i++) {
        // a wide arc behind the square, leaving the camera side open
        const a = -Math.PI / 2 + (r() - 0.5) * Math.PI * 1.55;
        const rad = L.radius + (r() - 0.5) * L.spread;
        p.set(Math.cos(a) * rad, 0, Math.sin(a) * rad);
        const ground = THREE.MathUtils.smoothstep(rad, 80, 250) * 9;
        const hill = Math.sin(a * 3.1 + li) * 5 + Math.sin(a * 7.3 + li * 2) * 2.5;
        p.y = ground + hill - 2;
        const hgt = L.h[0] + r() * (L.h[1] - L.h[0]);
        sc.set(hgt * (0.22 + r() * 0.08), hgt, hgt * 0.25);
        m.compose(p, qn, sc);
        mesh.setMatrixAt(i, m);
      }
      mesh.frustumCulled = false;
      mesh.renderOrder = -8 + li;
      this.group.add(mesh);
    });

    // distant village on a hillside: dark silhouettes with warm lit windows
    const hillMat = new THREE.MeshBasicMaterial({ color: navy.clone().lerp(horizon, 0.38), fog: false });
    const hill = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2), hillMat);
    const hillPos = new THREE.Vector3(-70, 4, -215);
    hill.scale.set(70, 22, 30);
    hill.position.copy(hillPos);
    hill.renderOrder = -7;
    this.group.add(hill);
    const houses: THREE.BufferGeometry[] = [];
    const winPos: number[] = [];
    const winCol: number[] = [];
    const winSize: number[] = [];
    for (let i = 0; i < 26; i++) {
      const u = (r() - 0.5) * 1.7;
      const v = 0.05 + r() * 0.55;
      const x = hillPos.x + u * 70 * 0.8;
      const y = hillPos.y + Math.sqrt(Math.max(0, 1 - u * u * 0.6)) * 22 * (1 - v * 0.9) - 1.2;
      const z = hillPos.z + 26;
      const w = 2.4 + r() * 2;
      const h = 1.8 + r() * 1.6;
      const box = new THREE.BoxGeometry(w, h, 1.5);
      box.translate(x, y + h / 2, z);
      const roof = new THREE.ConeGeometry(w * 0.72, 1.4, 4, 1);
      roof.rotateY(Math.PI / 4);
      roof.translate(x, y + h + 0.7, z);
      houses.push(box.toNonIndexed(), roof.toNonIndexed());
      box.dispose();
      roof.dispose();
      const nw = 1 + Math.floor(r() * 3);
      for (let k = 0; k < nw; k++) {
        if (r() < 0.2) continue;
        winPos.push(x + (k - (nw - 1) / 2) * (w / (nw + 0.5)), y + h * 0.5, z + 0.9);
        const warm = 0.8 + r() * 0.5;
        winCol.push(1.0 * warm, 0.66 * warm, 0.3 * warm);
        winSize.push(1.4 + r() * 0.8);
      }
    }
    const houseMesh = new THREE.Mesh(mergeGeometries(houses), new THREE.MeshBasicMaterial({ color: navy.clone().lerp(horizon, 0.2), fog: false }));
    houses.forEach((g) => g.dispose());
    houseMesh.renderOrder = -6;
    this.group.add(houseMesh);
    const winGlow = new GlowPoints(new Float32Array(winPos), new Float32Array(winCol), new Float32Array(winSize), { twinkle: 0.12, sizeAttenuation: false });
    winGlow.renderOrder = -5;
    this.distantWindows = winGlow;
    this.group.add(winGlow);

    // soft horizon haze between the ridges (one translucent band, low overdraw)
    const hazeMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      side: THREE.BackSide,
      uniforms: { uColor: { value: horizon.clone().lerp(new THREE.Color('#2a4778'), 0.4) } },
      vertexShader: /* glsl */ `varying float vY; void main(){ vY = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `uniform vec3 uColor; varying float vY;
        // max(): with MSAA the varying is extrapolated past the rim, and pow() of a negative number is NaN
        void main(){ float a = pow(max(0.0, 1.0 - vY), 2.2) * 0.55; gl_FragColor = vec4(uColor, a); }`,
    });
    const haze = new THREE.Mesh(new THREE.CylinderGeometry(228, 228, 34, 48, 1, true), hazeMat);
    haze.position.y = 17 + 4;
    haze.renderOrder = -6.5;
    this.group.add(haze);
  }

  private addLamps() {
    const postGeo = new THREE.CylinderGeometry(0.06, 0.09, 3.4, 8);
    postGeo.translate(0, 1.7, 0);
    const headGeo = new THREE.CylinderGeometry(0.22, 0.14, 0.4, 6);
    headGeo.translate(0, 3.55, 0);
    const capGeo = new THREE.ConeGeometry(0.3, 0.25, 6);
    capGeo.translate(0, 3.88, 0);
    const metal = addSnowCover(new THREE.MeshStandardMaterial({ color: '#1b1f27', metalness: 0.7, roughness: 0.45 }), { amount: 0.5 });
    const glass = new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 2.7, 1.3) });
    const angles = [-2.4, -1.75, -1.1, -0.45, 0.45, 1.1, 1.75, 2.4].map((a) => a - Math.PI / 2);
    const glowPos: number[] = [];
    angles.forEach((a, i) => {
      const rad = 12.5;
      const x = Math.cos(a) * rad;
      const z = Math.sin(a) * rad;
      if (z > 6) return;
      const g = new THREE.Group();
      const post = new THREE.Mesh(postGeo, metal);
      post.castShadow = this.q.shadows;
      g.add(post, new THREE.Mesh(headGeo, glass), new THREE.Mesh(capGeo, metal));
      g.position.set(x, 0, z);
      this.group.add(g);
      glowPos.push(x, 3.55, z);
      if (i % 3 === 1) {
        const pl = new THREE.PointLight(new THREE.Color('#ffc77a'), 14, 14, 2);
        pl.position.set(x, 3.4, z);
        this.group.add(pl);
      }
    });
    const n = glowPos.length / 3;
    const c = new Float32Array(n * 3).fill(0);
    const s = new Float32Array(n).fill(5);
    for (let i = 0; i < n; i++) c.set([1.0, 0.7, 0.36], i * 3);
    const gp = new GlowPoints(new Float32Array(glowPos), c, s, { twinkle: 0.05 });
    this.glowPoints.push(gp);
    this.group.add(gp);
  }

  update(time: number, pixelRatio: number, fog: THREE.FogExp2) {
    this.skyMat.uniforms.uTime.value = time;
    this.rayMat.uniforms.uTime.value = time;
    for (const g of this.glowPoints) g.update(time, pixelRatio, fog);
    this.distantWindows?.update(time, pixelRatio, null);
  }

  /** Dim moon shafts during the particle stages so particles read clearly. */
  setRayOpacity(v: number) {
    this.rayMat.uniforms.uOpacity.value = v;
  }
}

function paint(g: THREE.BufferGeometry, c: THREE.Color) {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  // strip uv2 / mismatched attrs so mergeGeometries works across types
  for (const key of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(key)) g.deleteAttribute(key);
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
}
