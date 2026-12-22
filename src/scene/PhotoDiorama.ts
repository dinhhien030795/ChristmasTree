import * as THREE from 'three';
import { rng } from '../core/math';

/**
 * PhotoDiorama — the family portrait brought to life as a 2.5D diorama.
 *
 * The original photograph stays the identity layer (faces, hair, clothes are
 * the real pixels), and a monocular depth map (Depth Anything V2, computed
 * offline) lifts every pixel back to its distance from the photographer's
 * camera. Seen from that camera the image is exact; small camera moves give
 * true parallax. Depth discontinuities are torn so silhouettes stay crisp,
 * and an inpainted background layer fills what the people used to hide.
 *
 * Three layers, back to front (private/family/, copied into family builds only; see vite.config.ts):
 *   far   bg.jpg + bgdepth.png          blurred backdrop for disocclusions
 *   env   envphoto.jpg + depth_b.png    set and props, family inpainted out
 *   fam   photo.jpg + matte.png + depth_f.png   the four people, soft alpha matte
 * Depth PNGs hold 16-bit disparity in R (high) / G (low); masks.png G = warm lights.
 */

export interface FamilyTargets {
  positions: Float32Array;
  colors: Float32Array;
}

const BASE = import.meta.env.BASE_URL + 'family/';

/** Virtual photographer: where the original camera stood in the world. */
export const PHOTO = {
  pos: new THREE.Vector3(0, 1.55, 7.2),
  vfov: 34, // degrees
  aspect: 2560 / 1706,
  near: 4.3, // distance of the nearest snow (disparity 1)
  far: 10.8, // distance of the painted backdrop (disparity 0)
  /** Fraction of the photo width that must stay on screen (family + nearest props). */
  keepWidth: 0.52,
};

const TAN_V = Math.tan(THREE.MathUtils.degToRad(PHOTO.vfov / 2));
const TAN_H = TAN_V * PHOTO.aspect;

/** The set is pressed flatter than the family so props never smear when the camera drifts. */
const ENV_FLATTEN = 0.38;
const ENV_REF = 0.42;
function flattenEnv(d: number) {
  return ENV_REF + (d - ENV_REF) * ENV_FLATTEN;
}

function dispToDist(d: number) {
  return 1 / (d * (1 / PHOTO.near - 1 / PHOTO.far) + 1 / PHOTO.far);
}

/** World position of photo coords (u right, v down, both 0..1) at a disparity. */
function project(u: number, v: number, d: number, out: THREE.Vector3) {
  const dist = dispToDist(d);
  return out.set(PHOTO.pos.x + (u * 2 - 1) * TAN_H * dist, PHOTO.pos.y + (1 - v * 2) * TAN_V * dist, PHOTO.pos.z - dist);
}

interface Raster {
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

async function loadRaster(url: string): Promise<Raster> {
  const blob = await (await fetch(url)).blob();
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0);
  bmp.close();
  return { w: c.width, h: c.height, data: g.getImageData(0, 0, c.width, c.height).data };
}

/** 16-bit value packed in R (high) and G (low), bilinear. */
function sample16(r: Raster, u: number, v: number) {
  const x = Math.min(r.w - 1.001, Math.max(0, u * (r.w - 1)));
  const y = Math.min(r.h - 1.001, Math.max(0, v * (r.h - 1)));
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const at = (xx: number, yy: number) => {
    const i = (yy * r.w + xx) * 4;
    return (r.data[i] * 256 + r.data[i + 1]) / 65535;
  };
  const a = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
  const b = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
  return a * (1 - fy) + b * fy;
}

const VERT = /* glsl */ `
  attribute float aDisp;
  varying vec2 vUv;
  varying float vDisp;
  void main(){
    vUv = uv;
    vDisp = aDisp;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

const FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform sampler2D uMasks;
  uniform sampler2D uMatte;
  uniform float uOpacity, uTime, uFam, uUseMatte, uExposure;
  // Exact inverse of three.js' ACES filmic curve, so the photo leaves the tone mapper with its own colours
  // (without it skin bleaches and the reds shift).
  vec3 beforeToneMapping(vec3 c){
    const mat3 OUT_INV = mat3(vec3(0.64303825, 0.05926869, 0.00596190), vec3(0.31118675, 0.93143649, 0.06392902), vec3(0.04577546, 0.00929492, 0.93011838));
    const mat3 IN_INV = mat3(vec3(1.76474097, -0.14702785, -0.03633683), vec3(-0.67577768, 1.16025151, -0.16243644), vec3(-0.08896329, -0.01322366, 1.19877327));
    vec3 y = clamp(OUT_INV * c, 0.0, 0.95);
    vec3 a = 1.0 - 0.983729 * y;
    vec3 b = 0.0245786 - 0.4329510 * y;
    vec3 v = (-b + sqrt(max(b * b + 4.0 * a * (0.000090537 + 0.238081 * y), vec3(0.0)))) / (2.0 * a);
    return max(IN_INV * v, vec3(0.0)) * 0.6 / uExposure;
  }
  varying vec2 vUv;
  varying float vDisp;
  void main(){
    vec3 col = texture2D(uMap, vUv).rgb;
    vec4 m = texture2D(uMasks, vUv);
    float fam = uFam, glow = m.g * (1.0 - uFam);
    float matte = uUseMatte > 0.5 ? texture2D(uMatte, vUv).r : 1.0;
    // ease studio whites down to just under the bloom threshold so faces never blow out
    col = col * 0.88 / (1.0 + 0.2 * col);
    // cold blue winter around, deeper towards the backdrop
    float far = 1.0 - smoothstep(0.12, 0.55, vDisp);
    col = mix(col, col * vec3(0.62, 0.74, 1.0), far * 0.55 * (1.0 - fam));
    // the family is the warm emotional focal point
    col *= mix(vec3(1.0), vec3(1.02, 1.0, 0.98), fam);
    col = beforeToneMapping(col);
    // warm practical lights (doorway, windows) glow and breathe softly
    float flick = 0.88 + 0.08 * sin(uTime * 2.3) + 0.04 * sin(uTime * 7.1 + 1.3);
    col += col * glow * vec3(1.25, 0.95, 0.55) * flick * 0.45;
    // soft fade at the photo borders into the 3D village
    float ex = smoothstep(0.0, 0.13, vUv.x) * (1.0 - smoothstep(0.87, 1.0, vUv.x));
    float ey = (1.0 - smoothstep(0.86, 1.0, vUv.y)) * smoothstep(0.0, 0.045, vUv.y);
    float a = uOpacity * ex * ey * matte;
    if (a < 0.002) discard;
    gl_FragColor = vec4(col, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export class PhotoDiorama {
  readonly group = new THREE.Group();
  private layers: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[] = [];
  private famDepth: Raster | null = null;
  private envDepth: Raster | null = null;
  private colors: Raster | null = null;
  private masks: Raster | null = null;
  private matte: Raster | null = null;
  private loading: Promise<void> | null = null;
  private textures: THREE.Texture[] = [];
  private disposed = false;
  private opacity = 0;

  constructor(private gridX: number) {
    this.group.visible = false;
  }

  /** Loads the photo layers once; safe to call repeatedly. */
  load(renderer: THREE.WebGLRenderer): Promise<void> {
    if (!this.loading) this.loading = this.doLoad(renderer);
    return this.loading;
  }

  private async doLoad(renderer: THREE.WebGLRenderer) {
    const tl = new THREE.TextureLoader();
    const tex = (f: string, srgb: boolean) =>
      tl.loadAsync(BASE + f).then((t) => {
        t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
        t.generateMipmaps = true;
        return t;
      });
    const [photo, envTex, bgTex, maskTex, matteTex, famDepth, envDepth, bgDepth, colors, masks, matte] = await Promise.all([
      tex('photo.jpg', true),
      tex('envphoto.jpg', true),
      tex('bg.jpg', true),
      tex('masks.png', false),
      tex('matte.png', false),
      loadRaster(BASE + 'depth_f.png'),
      loadRaster(BASE + 'depth_b.png'),
      loadRaster(BASE + 'bgdepth.png'),
      loadRaster(BASE + 'photo.jpg'),
      loadRaster(BASE + 'masks.png'),
      loadRaster(BASE + 'matte.png'),
    ]);
    this.textures = [photo, envTex, bgTex, maskTex, matteTex];
    if (this.disposed) {
      this.dispose();
      return;
    }
    // upload now, while the opening plays, so the first frame of the portrait does not stutter
    for (const t of this.textures) renderer.initTexture(t);
    this.famDepth = famDepth;
    this.envDepth = envDepth;
    this.colors = colors;
    this.masks = masks;
    this.matte = matte;

    const mat = (map: THREE.Texture, fam: number, useMatte: boolean) =>
      new THREE.ShaderMaterial({
        uniforms: {
          uMap: { value: map },
          uMasks: { value: maskTex },
          uMatte: { value: matteTex },
          uOpacity: { value: 0 },
          uTime: { value: 0 },
          uFam: { value: fam },
          uExposure: { value: renderer.toneMappingExposure },
          uUseMatte: { value: useMatte ? 1 : 0 },
        },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        // the camera never strays far from the photographer, so the layers are simply
        // painted back to front; depth testing between near-coplanar layers only adds speckle
        depthWrite: false,
        depthTest: false,
      });

    const gx = this.gridX;
    const gy = Math.round(gx / PHOTO.aspect);
    // the set is one continuous sheet: at the photographer's viewpoint it is exact, and
    // the drift is small enough that edge stretch stays subtle (tearing looked jagged)
    const far = new THREE.Mesh(this.buildGrid(Math.round(gx / 3), Math.round(gy / 3), bgDepth, 1.02, 0), mat(bgTex, 0, false));
    far.visible = false;
    const env = new THREE.Mesh(this.buildGrid(gx, gy, envDepth, 1.0, 0, flattenEnv), mat(envTex, 0, false));
    const fam = new THREE.Mesh(this.buildGrid(gx, gy, famDepth, 1.0, 0), mat(photo, 1, true));
    far.renderOrder = 3;
    env.renderOrder = 4;
    fam.renderOrder = 6; // falling snow and sparkles (renderOrder 10) still land in front
    this.layers = [far, env, fam];
    for (const m of this.layers) {
      m.frustumCulled = false;
      this.group.add(m);
    }
    this.setOpacity(this.opacity);
  }

  /** Grid of photo pixels lifted to their depth; tears triangles across depth jumps. */
  private buildGrid(gx: number, gy: number, depth: Raster, push: number, tear: number, remap: (d: number) => number = (d) => d) {
    const n = gx * gy;
    const pos = new Float32Array(n * 3);
    const uv = new Float32Array(n * 2);
    const disp = new Float32Array(n);
    const dist = new Float32Array(n);
    const p = new THREE.Vector3();
    for (let j = 0; j < gy; j++) {
      for (let i = 0; i < gx; i++) {
        const k = j * gx + i;
        const u = i / (gx - 1);
        const v = j / (gy - 1);
        const d = remap(sample16(depth, u, v));
        project(u, v, d, p);
        if (push !== 1) p.sub(PHOTO.pos).multiplyScalar(push).add(PHOTO.pos);
        p.toArray(pos, k * 3);
        uv[k * 2] = u;
        uv[k * 2 + 1] = 1 - v;
        disp[k] = d;
        dist[k] = dispToDist(d);
      }
    }
    const idx: number[] = [];
    const torn = (a: number, b: number, c: number) => {
      if (tear <= 0) return false;
      const lo = Math.min(dist[a], dist[b], dist[c]);
      const hi = Math.max(dist[a], dist[b], dist[c]);
      return hi / lo > 1 + tear;
    };
    for (let j = 0; j < gy - 1; j++) {
      for (let i = 0; i < gx - 1; i++) {
        const a = j * gx + i, b = a + 1, c = a + gx, d = c + 1;
        if (!torn(a, c, b)) idx.push(a, c, b);
        if (!torn(b, c, d)) idx.push(b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('aDisp', new THREE.BufferAttribute(disp, 1));
    geo.setIndex(n > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
    return geo;
  }

  /**
   * Snowflake targets: photo pixels at their 3D position and colour, with
   * many more flakes on the family than on the backdrop.
   */
  sampleTargets(count: number, seed = 31): FamilyTargets {
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const cols = this.colors, masks = this.masks, matte = this.matte, fd = this.famDepth, ed = this.envDepth;
    if (!cols || !masks || !matte || !fd || !ed) return { positions, colors };
    const r = rng(seed);
    const p = new THREE.Vector3();
    let i = 0;
    let guard = 0;
    while (i < count && guard++ < count * 40) {
      const u = 0.05 + r() * 0.9;
      const v = 0.04 + r() * 0.92;
      const mi = (Math.floor(v * (masks.h - 1)) * masks.w + Math.floor(u * (masks.w - 1))) * 4;
      const ti = (Math.floor(v * (matte.h - 1)) * matte.w + Math.floor(u * (matte.w - 1))) * 4;
      const fam = matte.data[ti] / 255;
      const glow = masks.data[mi + 1] / 255;
      const w = 0.16 + fam * 0.84 + glow * 0.4;
      if (r() > w) continue;
      const d = fam > 0.5 ? sample16(fd, u, v) : flattenEnv(sample16(ed, u, v));
      project(u, v, d, p);
      p.toArray(positions, i * 3);
      const ci = (Math.floor(v * (cols.h - 1)) * cols.w + Math.floor(u * (cols.w - 1))) * 4;
      // sRGB -> linear, lifted a touch so dark wool still sparkles
      for (let c = 0; c < 3; c++) colors[i * 3 + c] = Math.pow(cols.data[ci + c] / 255, 2.2) * 1.15 + 0.03;
      i++;
    }
    // the decoded pictures are only needed for this one sampling pass (tens of MB)
    this.colors = this.masks = this.matte = this.famDepth = this.envDepth = null;
    return { positions, colors };
  }

  setOpacity(k: number) {
    this.opacity = k;
    this.group.visible = k > 0.002 && this.layers.length > 0;
    for (const m of this.layers) m.material.uniforms.uOpacity.value = k;
  }

  update(time: number) {
    if (!this.group.visible) return;
    for (const m of this.layers) m.material.uniforms.uTime.value = time;
  }

  /** Geometry and materials are released with the scene graph; the textures sit in uniforms. */
  dispose() {
    this.disposed = true;
    for (const t of this.textures) t.dispose();
    this.textures = [];
  }

  /**
   * Camera framing that reproduces the original photograph: the photographer's
   * position and look direction, widened only as much as needed so the family
   * is never cropped on narrow screens.
   */
  static framing(aspect: number) {
    const tanV = Math.max(TAN_V, (PHOTO.keepWidth * TAN_H) / aspect);
    const fov = THREE.MathUtils.radToDeg(2 * Math.atan(tanV));
    return { pos: PHOTO.pos.clone(), target: PHOTO.pos.clone().add(new THREE.Vector3(0, 0, -8)), fov };
  }
}
