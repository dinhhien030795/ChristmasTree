import * as THREE from 'three';
import { isSurprise, type ExperienceState } from '../core/ExperienceStateManager';
import { damp, rng } from '../core/math';

/**
 * ForegroundLayer — snow-covered pine branches framing the top corners of the
 * picture, like a camera looking out from under the trees. They are camera-
 * attached cards with a painted, pre-softened texture (baked moonlight, snow and
 * a warm rim from the village), so they read as out-of-focus foreground without
 * a depth-of-field pass: 2 draw calls, one 512×512 texture, no lighting.
 *
 * The branches slide out of frame when the particles and the greeting need the
 * whole picture, and come back for the gift.
 */
export class ForegroundLayer {
  readonly group = new THREE.Group();
  private cards: { mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>; side: -1 | 1; phase: number }[] = [];
  private material: THREE.MeshBasicMaterial;
  private texture: THREE.Texture;
  private shown = 1;
  private target = 1;
  private parallax = new THREE.Vector2();
  private enabled = true;

  constructor(private camera: THREE.PerspectiveCamera) {
    this.texture = makeBranchAtlas();
    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      fog: false,
    });
    for (const side of [-1, 1] as const) {
      const geo = new THREE.PlaneGeometry(1, 0.5);
      // each card uses one half of the atlas (two different branches)
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      for (let i = 0; i < uv.count; i++) {
        let u = uv.getX(i);
        if (side === 1) u = 1 - u; // mirror for the right-hand side
        uv.setXY(i, u, side === -1 ? 0.5 + uv.getY(i) * 0.5 : uv.getY(i) * 0.5);
      }
      const mesh = new THREE.Mesh(geo, this.material);
      mesh.renderOrder = 50;
      mesh.frustumCulled = false;
      this.cards.push({ mesh, side, phase: side === -1 ? 0 : 1.7 });
      this.group.add(mesh);
    }
    camera.add(this.group);
  }

  /** How much of the frame the branches occupy per story state (0 = slid out of view). */
  setState(s: ExperienceState) {
    const t: Partial<Record<ExperienceState, number>> = {
      IDLE: 1,
      CAMERA_INITIALIZING: 0.85,
      READY: 0.75,
      CHARGING: 0.7,
      WAITING_FOR_OPEN_PALM: 0.7,
      REVEALING_GIFT: 0.55,
      WAITING_FOR_GIFT_OPEN: 0.55,
      OPENING_GIFT: 0.45,
    };
    this.target = t[s] ?? (isSurprise(s) ? 0.45 : 0);
  }

  setParallax(x: number, y: number) {
    this.parallax.set(x, y);
  }

  /** Runtime quality: the foreground is the first thing dropped on a struggling device. */
  setEnabled(v: boolean) {
    this.enabled = v;
    this.group.visible = v && this.shown > 0.01;
  }

  update(dt: number, time: number) {
    this.shown += (this.target - this.shown) * damp(this.target > this.shown ? 0.9 : 1.6, dt);
    this.group.visible = this.enabled && this.shown > 0.01;
    if (!this.group.visible) return;
    const d = 1.2; // distance in front of the camera
    const hh = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2) * d;
    const hw = hh * this.camera.aspect;
    // card size relative to the frame: wide screens get wider branches, phones smaller ones
    const w = this.camera.aspect < 1 ? hw * 1.35 : Math.min(hw * 1.15, hh * 1.9);
    const h = w * 0.5;
    for (const c of this.cards) {
      const out = 1 - this.shown; // slide diagonally out of the corner
      const sway = Math.sin(time * 0.45 + c.phase) * 0.012 + Math.sin(time * 1.1 + c.phase * 2) * 0.004;
      // near objects move more than the scene behind them: counter-parallax sells the depth
      const px = -this.parallax.x * hh * 0.06;
      const py = this.parallax.y * hh * 0.04;
      c.mesh.scale.set(w, h * 2, 1); // geometry is 1 × 0.5
      c.mesh.position.set(c.side * (hw - w * 0.4 + out * w * 0.75) + px, hh - h * 0.36 + out * h * 0.9 + py, -d);
      c.mesh.rotation.z = c.side * (-0.06 + sway);
    }
    this.material.opacity = Math.min(1, this.shown * 1.6);
  }

  dispose() {
    this.camera.remove(this.group);
    for (const c of this.cards) c.mesh.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}

/**
 * Paints two snowy pine branches into a 1024×1024 atlas (top half: branch A,
 * bottom half: branch B). Lighting is baked: dark needles, a cool moonlit upper
 * edge, snow clumps on top, a faint warm rim from below. Edges are softened with
 * shadow blur (supported everywhere, unlike canvas filters) so the card reads as
 * slightly out of focus.
 */
function makeBranchAtlas(): THREE.Texture {
  // painted in 1024 units into a 512 canvas: the lower resolution is the "defocus"
  const S = 1024;
  const c = document.createElement('canvas');
  c.width = c.height = S / 2;
  const g = c.getContext('2d')!;
  g.scale(0.5, 0.5);
  paintBranch(g, 0, 0, S, S / 2, 3);
  paintBranch(g, 0, S / 2, S, S / 2, 9);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return t;
}

function paintBranch(g: CanvasRenderingContext2D, ox: number, oy: number, W: number, H: number, seed: number) {
  const r = rng(seed);
  g.save();
  g.beginPath();
  g.rect(ox, oy, W, H);
  g.clip();
  g.translate(ox, oy);
  g.lineCap = 'round';
  g.lineJoin = 'round';

  // main bough: enters at the outer (left) edge, droops toward the centre of the frame
  const bough: [number, number][] = [];
  const n = 40;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    bough.push([-40 + t * W * 0.9, H * (0.12 + 0.5 * t * t) + Math.sin(t * 4 + seed) * 8]);
  }
  // twigs along the bough, alternating sides, sweeping forward and drooping
  type Twig = [number, number][];
  const twigs: Twig[] = [];
  for (let i = 1; i < n - 1; i++) {
    const [x, y] = bough[i];
    const t = i / n;
    const sides = r() < 0.85 ? [1, -1] : [1];
    for (const side of sides) {
      const len = (1 - t * 0.55) * H * (0.26 + r() * 0.14) * (side === -1 ? 0.75 : 1);
      const a0 = side === 1 ? 0.55 + r() * 0.35 : -0.55 - r() * 0.3; // down-forward / up-forward
      const tw: Twig = [];
      for (let k = 0; k <= 8; k++) {
        const u = k / 8;
        const a = a0 + u * u * 0.6; // twig tips droop
        tw.push([x + Math.cos(a) * len * u, y + Math.sin(a) * len * u]);
      }
      twigs.push(tw);
    }
  }

  const needles = (path: [number, number][], size: number, pass: 'shadow' | 'base' | 'lit') => {
    for (let i = 0; i < path.length - 1; i++) {
      const [x0, y0] = path[i];
      const [x1, y1] = path[i + 1];
      const dx = x1 - x0;
      const dy = y1 - y0;
      const L = Math.hypot(dx, dy) || 1;
      const ux = dx / L;
      const uy = dy / L;
      const steps = Math.max(1, Math.ceil(L / 4));
      const taper = 1 - (i / path.length) * 0.5;
      for (let k = 0; k < steps; k++) {
        const px = x0 + dx * (k / steps);
        const py = y0 + dy * (k / steps);
        for (const sd of [-1, 1]) {
          const a = sd * (0.85 + r() * 0.4);
          const nx = ux * Math.cos(a) - uy * Math.sin(a);
          const ny = ux * Math.sin(a) + uy * Math.cos(a);
          const len = size * taper * (0.7 + r() * 0.5);
          if (pass === 'shadow') g.strokeStyle = 'rgba(3,9,12,0.95)';
          else if (pass === 'base') g.strokeStyle = `rgba(${14 + r() * 8},${32 + r() * 10},${30 + r() * 8},0.95)`;
          else {
            if (ny > -0.2 || r() < 0.5) continue; // only some upward needles catch the moonlight
            g.strokeStyle = `rgba(${70 + r() * 30},${100 + r() * 25},${118 + r() * 20},0.7)`;
          }
          g.lineWidth = pass === 'shadow' ? 4 : 2.4;
          g.beginPath();
          g.moveTo(px, py);
          g.quadraticCurveTo(px + nx * len * 0.5 + ux * 4, py + ny * len * 0.5 + uy * 4, px + nx * len, py + ny * len + len * 0.12);
          g.stroke();
        }
      }
    }
  };
  const stroke = (path: [number, number][], width: number, color: string, dy = 0) => {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    path.forEach(([x, y], i) => (i ? g.lineTo(x, y + dy) : g.moveTo(x, y + dy)));
    g.stroke();
  };

  // soft dark silhouette (out of focus), then needles, then the wood
  g.shadowColor = 'rgba(2,6,12,0.9)';
  g.shadowBlur = 22;
  for (const tw of twigs) needles(tw, 52, 'shadow');
  needles(bough, 60, 'shadow');
  g.shadowBlur = 6;
  g.shadowColor = 'rgba(4,10,16,0.8)';
  for (const tw of twigs) needles(tw, 46, 'base');
  needles(bough, 52, 'base');
  stroke(bough, 15, '#1c1411');
  g.shadowBlur = 2;
  for (const tw of twigs) needles(tw, 40, 'lit');

  // snow resting on the needles: many overlapping soft blobs, dim (it's night), no hard edges
  g.shadowBlur = 0;
  const blob = (x: number, y: number, rad: number, alpha: number) => {
    const grd = g.createRadialGradient(x, y - rad * 0.25, 0, x, y, rad);
    grd.addColorStop(0, `rgba(196,210,234,${alpha})`);
    grd.addColorStop(0.55, `rgba(150,170,204,${alpha * 0.75})`);
    grd.addColorStop(1, 'rgba(120,140,180,0)');
    g.fillStyle = grd;
    g.beginPath();
    g.ellipse(x, y, rad * 1.7, rad * 0.8, 0, 0, Math.PI * 2);
    g.fill();
  };
  for (let i = 1; i < n - 2; i++) {
    const t = i / n;
    const [x, y] = bough[i];
    const [x2, y2] = bough[i + 1];
    for (let k = 0; k < 3; k++) {
      const u = r();
      if (r() < 0.25) continue;
      blob(x + (x2 - x) * u, y + (y2 - y) * u - 14 - r() * 8, (16 + r() * 16) * (1 - t * 0.4), 0.5 + r() * 0.25);
    }
  }
  for (const tw of twigs) {
    if (r() < 0.35) continue;
    const k = 2 + Math.floor(r() * 3);
    const [x, y] = tw[k];
    blob(x, y - 8, 10 + r() * 10, 0.35 + r() * 0.25);
  }

  // faint warm rim from the village lights below
  g.shadowBlur = 0;
  g.globalCompositeOperation = 'source-atop';
  const rim = g.createLinearGradient(0, H, 0, H * 0.3);
  rim.addColorStop(0, 'rgba(255,186,105,0.25)');
  rim.addColorStop(1, 'rgba(255,186,105,0)');
  g.fillStyle = rim;
  g.fillRect(0, 0, W, H);
  g.restore();
}
