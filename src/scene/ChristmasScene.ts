import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import type { ExperienceState } from '../core/ExperienceStateManager';
import type { QualitySettings } from '../core/quality';
import { IS_FAMILY } from '../core/edition';
import { PerformanceMonitor } from '../core/PerformanceMonitor';
import { ChristmasGift } from './ChristmasGift';
import { ChristmasTree } from './ChristmasTree';
import { ChristmasTypography } from './ChristmasTypography';
import { CinematicCamera } from './CinematicCamera';
import { Environment } from './Environment';
import { ForegroundLayer } from './ForegroundLayer';
import { LightTrail } from './LightTrail';
import { PhotoDiorama } from './PhotoDiorama';
import { ParticleExplosion } from './ParticleExplosion';
import { SnowGlobe } from './SnowGlobe';
import { SnowParticleSystem } from './SnowParticleSystem';
import { makeEnvironmentMap } from './textures';

const FinalGradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignette: { value: 0.9 },
    uGrain: { value: 0.035 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float uTime, uVignette, uGrain; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      vec4 c = texture2D(tDiffuse, vUv);
      vec2 d = vUv - 0.5;
      float v = smoothstep(0.85, 0.2, length(d * vec2(1.1, 1.25)));
      c.rgb *= mix(1.0, v, uVignette);
      c.rgb = mix(c.rgb, c.rgb * vec3(0.96, 1.0, 1.06), 0.35); // cool shadows
      c.rgb += (h(vUv * 1000.0 + fract(uTime) * 100.0) - 0.5) * uGrain;
      gl_FragColor = c;
    }`,
};

/**
 * The bloom blur reads neighbouring pixels at every mip, so a single NaN or infinite pixel blanks the
 * whole picture on a real graphics card. Drop such pixels before they enter the blur.
 */
function guardBloomInput(bloom: UnrealBloomPass) {
  const m = bloom.materialHighPassFilter;
  const read = 'vec4 texel = texture2D( tDiffuse, vUv );';
  if (!m.fragmentShader.includes(read)) console.warn('[ChristmasScene] bloom shader changed, NaN guard not applied');
  m.fragmentShader = m.fragmentShader.replace(
    read,
    `${read}
     if (any(isnan(texel)) || any(isinf(texel))) texel = vec4(0.0);
     texel = clamp(texel, 0.0, 256.0);`,
  );
  m.needsUpdate = true;
}

/** The darkest a healthy opening can be: its lit windows and tree lights are far brighter than this. */
const BLANK_BELOW = 60;
/** Seconds of drawing after which the picture is checked. */
const PICTURE_CHECKS = [1, 3, 8];

export type FrameCallback = (dt: number, time: number) => void;

/** Energy pulse before the tree dissolves (s). */
export const PRE_EXPLOSION = 0.55;

/** Distance in front of the camera at which the light trail is drawn. */
const TRAIL_DEPTH = 10;

/**
 * Runtime quality ladder used once the pixel ratio is already at its minimum.
 * Level 0 is the tier's full quality.
 */
export const QUALITY_LADDER = [
  { particles: 1.0, snow: 1.0, bloomScale: 1.0, bloom: true, extras: true },
  // first, the V4 extras go (foreground branches, trail sparks, snow inside the globe)
  { particles: 1.0, snow: 0.85, bloomScale: 1.0, bloom: true, extras: false },
  { particles: 0.75, snow: 0.6, bloomScale: 1.0, bloom: true, extras: false },
  { particles: 0.55, snow: 0.4, bloomScale: 0.6, bloom: true, extras: false },
  { particles: 0.4, snow: 0.3, bloomScale: 0.6, bloom: false, extras: false },
];

/**
 * ChristmasScene — owns the renderer, the single continuous Three.js scene,
 * post-processing (bloom, depth of field, vignette/grain), the render loop and
 * dynamic resolution scaling. It exposes high-level methods the experience
 * controller calls; it has no knowledge of gestures or the camera feed.
 */
export class ChristmasScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly cam: CinematicCamera;
  readonly env: Environment;
  readonly tree: ChristmasTree;
  readonly particles: ParticleExplosion;
  readonly typography: ChristmasTypography;
  readonly gift: ChristmasGift;
  readonly snow: SnowParticleSystem;
  readonly foreground: ForegroundLayer;
  readonly trail: LightTrail;
  /** Family edition only: the family photo as a 2.5D scene. */
  readonly diorama: PhotoDiorama | null = null;
  /** 'ready' once the snow knows where to land; 'failed' lets the story go on without the photo. */
  familyPhoto: 'loading' | 'ready' | 'failed' = 'loading';
  private handStr = 0;
  private handTarget = 0;
  private ray = new THREE.Vector3();
  /** Opening-only keepsake; created on the opening, disposed once the story starts. */
  globe: SnowGlobe | null = null;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private bokeh: BokehPass | null = null;
  private grade: ShaderPass;
  private fog: THREE.FogExp2;
  private clock = new THREE.Clock();
  private rafId = 0;
  /** Draw without the effect chain: the fallback when the finished picture turns out blank. */
  private plain = false;
  private checkAt = [...PICTURE_CHECKS];
  private drawnFor = 0;
  /** Result of the last picture check, shown by ?debug=1. */
  pictureStatus = 'not checked';
  /** Called once when the WebGL context is lost; the scene cannot draw any more. */
  onContextLost: (() => void) | null = null;
  private running = false;
  private frameCallbacks = new Set<FrameCallback>();
  private pixelRatio: number;
  readonly perf: PerformanceMonitor;
  qualityLevel = 0;
  private lastScaleChange = 0;
  private explodeStart = -1;
  private released = true;
  private bloomBoost = 0;
  time = 0;
  fps = 60;
  private envMap: THREE.Texture;

  constructor(
    private container: HTMLElement,
    private q: QualitySettings,
  ) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      // Not 'high-performance': on laptops with two graphics cards that can put WebGL on a different card
      // than the one Chrome composites the page with, and the canvas may then stay blank.
      powerPreference: 'default',
      alpha: false,
      stencil: false,
    });
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, q.maxPixelRatio);
    // Mobile: hold ~30 fps without thermal throttling; desktop: aim for 60.
    this.perf = q.isMobile ? new PerformanceMonitor(36, 22, 45) : new PerformanceMonitor(20, 15, 60);
    this.renderer.setPixelRatio(this.pixelRatio);
    const width = container.clientWidth || window.innerWidth || 1280;
    const height = container.clientHeight || window.innerHeight || 720;
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = q.shadows;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // The scene is static apart from the tree, so shadows are only re-rendered on demand.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.domElement.className = 'scene-canvas';
    container.appendChild(this.renderer.domElement);

    this.fog = new THREE.FogExp2(new THREE.Color('#0b1a34'), 0.011);
    this.scene.fog = this.fog;
    this.scene.background = new THREE.Color('#071329');

    const envMap = makeEnvironmentMap(this.renderer);
    this.envMap = envMap;
    const aspect = width / height;
    this.cam = new CinematicCamera(aspect, q.reducedMotion);
    this.env = new Environment(q);
    this.tree = new ChristmasTree(q, envMap);
    this.particles = new ParticleExplosion(q.magicParticles, q.reducedMotion);
    this.typography = new ChristmasTypography(q, envMap);
    this.gift = new ChristmasGift(q, envMap);
    this.snow = new SnowParticleSystem(q.snowflakes, q.reducedMotion);
    this.scene.add(this.env.group, this.tree.group, this.particles.group, this.typography.group, this.gift.group, this.snow.group);
    if (IS_FAMILY) {
      this.diorama = new PhotoDiorama(q.tier === 'high' ? 720 : q.tier === 'medium' ? 560 : 400);
      this.scene.add(this.diorama.group);
    }
    // the camera is part of the graph so camera-attached layers (foreground branches) render
    this.scene.add(this.cam.camera);
    this.foreground = new ForegroundLayer(this.cam.camera);
    this.trail = new LightTrail(q.tier === 'low' ? 0 : 256);
    this.cam.camera.add(this.trail.group);
    this.globe = this.makeGlobe();

    // ---- post-processing ----
    const w = width;
    const h = height;
    const rt = new THREE.WebGLRenderTarget(w * this.pixelRatio, h * this.pixelRatio, {
      type: THREE.HalfFloatType,
      samples: q.tier === 'high' ? 2 : 0,
    });
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.setPixelRatio(this.pixelRatio);
    this.composer.addPass(new RenderPass(this.scene, this.cam.camera));
    if (q.depthOfField) {
      this.bokeh = new BokehPass(this.scene, this.cam.camera, { focus: 16, aperture: 0.00012, maxblur: 0.006 });
      this.composer.addPass(this.bokeh);
    }
    // controlled glow: lights bloom, snow and lettering stay crisp
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w * q.bloomResolutionScale, h * q.bloomResolutionScale), 0.55, 0.38, 0.88);
    guardBloomInput(this.bloom);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(FinalGradeShader);
    this.grade.uniforms.uGrain.value = q.reducedMotion ? 0.015 : 0.035;
    this.composer.addPass(this.grade);

    window.addEventListener('resize', this.onResize);
    window.addEventListener('orientationchange', this.onResize);
    document.addEventListener('visibilitychange', this.onVisibility);
    // The browser took the graphics card away (driver reset, too many tabs, sleep). The canvas is blank
    // from here on, so the owner replaces the whole scene instead of hoping for a restore event.
    this.renderer.domElement.addEventListener('webglcontextlost', () => {
      this.stop();
      this.onContextLost?.();
    });
  }

  /** Compiles shaders up-front so the first explosion doesn't stutter. */
  async warmup() {
    this.typography.group.visible = true;
    this.gift.group.visible = true;
    try {
      await this.renderer.compileAsync(this.scene, this.cam.camera);
    } catch {
      this.renderer.compile(this.scene, this.cam.camera);
    }
    this.typography.group.visible = false;
    this.gift.group.visible = false;
  }

  onFrame(cb: FrameCallback): () => void {
    this.frameCallbacks.add(cb);
    return () => this.frameCallbacks.delete(cb);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.clock.start();
    this.loop();
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.rafId);
  }

  private onVisibility = () => {
    if (document.hidden) this.stop();
    else {
      this.clock.getDelta();
      this.start();
    }
  };

  private onResize = () => {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return; // minimised or not laid out yet: a real size follows with the next resize
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    const bs = this.q.bloomResolutionScale * QUALITY_LADDER[this.qualityLevel].bloomScale;
    this.bloom.resolution.set(w * bs, h * bs);
    this.cam.resize(w / Math.max(1, h));
  };

  private loop = () => {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, this.clock.getDelta());
    this.time += dt;
    for (const cb of this.frameCallbacks) cb(dt, this.time);
    if (this.backdrop) {
      // behind the surprise overlays the scene is a quiet backdrop: draw at most ~24 fps and leave
      // the quality ladder alone (DOM animation on top would distort its frame-time readings)
      this.backdropDt += dt;
      if (this.backdropDt < 1 / 24) return;
      this.render(this.backdropDt);
      this.backdropDt = 0;
      return;
    }
    this.render(dt);
    this.adaptQuality(dt);
  };

  private backdrop = false;
  private backdropDt = 0;

  /** Backdrop mode for the DOM overlays: same picture, fewer frames. */
  setBackdrop(on: boolean) {
    this.backdrop = on;
    this.backdropDt = 0;
  }

  /**
   * Test/debug helper (?debug=1): stops the loop and advances the scene by `n` fixed steps,
   * rendering only the last one, so slow software renderers can capture exact frames.
   */
  debugStep(n: number, dt = 1 / 30) {
    this.stop();
    for (let i = 0; i < n; i++) {
      this.time += dt;
      for (const cb of this.frameCallbacks) cb(dt, this.time);
      if (i === n - 1) this.render(dt);
      else this.simulate(dt);
    }
  }

  /** Advances animation state without drawing (used by debugStep). */
  private updateGlobe(dt: number, t: number, pr: number) {
    if (!this.globe) return;
    this.globe.update(dt, t, pr);
    if (this.globe.done) {
      this.globe.dispose();
      this.globe = null;
    }
  }

  private simulate(dt: number) {
    this.cam.update(dt, this.time);
    this.foreground.update(dt, this.time);
    this.updateGlobe(dt, this.time, 1);
    this.tree.update(this.time, this.renderer.getPixelRatio(), this.fog, dt);
    if (this.explodeStart >= 0 && this.time - this.explodeStart >= 0 && !this.released) this.release();
  }

  private render(dt: number) {
    const t = this.time;
    const pr = this.renderer.getPixelRatio();
    this.cam.update(dt, t);
    this.foreground.update(dt, t);
    this.updateGlobe(dt, t, pr);
    this.env.update(t, pr, this.fog);
    this.tree.update(t, pr, this.fog, dt);
    let explodeT = -1;
    if (this.explodeStart >= 0) {
      explodeT = t - this.explodeStart;
      if (explodeT < 0) {
        // energy pulse: the tree lights up progressively before it dissolves
        const k = 1 + explodeT / PRE_EXPLOSION;
        this.tree.setBurst(k);
        this.particles.uniforms.uPre.value = k;
        explodeT = -1;
      } else if (!this.released) this.release();
    }
    this.particles.update(t, pr, explodeT);
    this.typography.update(t, pr);
    this.gift.update(t, pr);
    this.snow.update(t, pr, this.cam.camera);
    this.diorama?.update(t);
    this.trail.update(t, pr);
    this.handStr += (this.handTarget - this.handStr) * (1 - Math.exp(-dt * (this.handTarget > this.handStr ? 6 : 1.5)));
    const pu = this.particles.uniforms;
    pu.uHandStr.value = this.handStr;
    if (this.handStr > 0.001) {
      // the hand, seen through the screen, reaches into the snow around the greeting
      const cam = this.cam.camera;
      const center = pu.uTextCenter.value as THREE.Vector3;
      const depth = cam.position.distanceTo(center);
      const k = depth / TRAIL_DEPTH;
      (pu.uHand.value as THREE.Vector3).copy(this.trail.hand).multiplyScalar(k).applyMatrix4(cam.matrixWorld);
      // rotate the velocity into world space (transformDirection would normalise a zero vector to NaN,
      // and one NaN pixel spreads through the whole bloom chain)
      const v = pu.uHandVel.value as THREE.Vector3;
      v.copy(this.trail.handVel).applyQuaternion(cam.quaternion).multiplyScalar(k);
    }
    this.bloomBoost *= Math.exp(-dt * 1.6);
    this.bloom.strength = 0.55 + this.bloomBoost + this.gift.glow * 0.12;
    if (this.bokeh) {
      (this.bokeh.uniforms as Record<string, THREE.IUniform>).focus.value = this.cam.focusDistance;
    }
    this.grade.uniforms.uTime.value = t;
    if (this.plain) this.renderer.render(this.scene, this.cam.camera);
    else this.composer.render(dt);
    this.drawnFor += dt;
    if (this.checkAt.length && this.drawnFor >= this.checkAt[0]) {
      this.checkAt.shift();
      this.checkPicture();
    }
  }

  /**
   * Looks at a few rows of the frame just drawn. A driver can fail in ways that raise no error and still
   * run at 60 fps; when the picture is blank, drop the effect chain, which is the usual culprit.
   */
  private checkPicture() {
    if (this.released && this.explodeStart >= 0) return; // the tree is gone: dark frames are legitimate
    const gl = this.renderer.getContext();
    const w = gl.drawingBufferWidth;
    const row = new Uint8Array(w * 4);
    let max = 0;
    this.renderer.setRenderTarget(null);
    for (const y of [0.35, 0.5, 0.65]) {
      gl.readPixels(0, Math.floor(gl.drawingBufferHeight * y), w, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
      for (let i = 0; i < row.length; i++) if (i % 4 !== 3 && row[i] > max) max = row[i];
    }
    const blank = max < BLANK_BELOW;
    if (blank && !this.plain) {
      console.warn('[ChristmasScene] the picture is blank, drawing without effects');
      this.plain = true;
    }
    this.pictureStatus = `${blank ? 'blank' : 'ok'} (max ${max})${this.plain ? ' · effects off' : ''}`;
  }

  /** Name of the graphics card in use (?debug=1). */
  get gpuName(): string {
    const gl = this.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  }

  /**
   * Runtime quality adaptation from measured frame times (not GPU names):
   * slow -> lower pixel ratio first, then step down the quality ladder (particles,
   * snow, bloom resolution, bloom); sustained headroom steps back up.
   */
  private adaptQuality(dt: number) {
    if (!this.perf.frame(dt * 1000)) return;
    this.fps = this.perf.snapshot.fps;
    this.perf.snapshot.pixelRatio = this.pixelRatio;
    this.perf.snapshot.qualityLevel = this.qualityLevel;
    const now = this.time;
    if (now - this.lastScaleChange < 1.5) return;
    const advice = this.perf.advise();
    if (advice === 'hold') return;
    const maxPr = Math.min(window.devicePixelRatio || 1, this.q.maxPixelRatio);
    let pr = this.pixelRatio;
    let level = this.qualityLevel;
    if (advice === 'down') {
      if (pr > this.q.minPixelRatio + 1e-3) pr = Math.max(this.q.minPixelRatio, pr - 0.15);
      else if (level < QUALITY_LADDER.length - 1) level++;
    } else {
      if (level > 0) level--;
      else if (pr < maxPr - 1e-3) pr = Math.min(maxPr, pr + 0.1);
    }
    if (level !== this.qualityLevel) this.setQualityLevel(level);
    if (pr !== this.pixelRatio) {
      this.pixelRatio = pr;
      this.renderer.setPixelRatio(pr);
      this.composer.setPixelRatio(pr);
      this.onResize();
    }
    this.lastScaleChange = now;
  }

  setQualityLevel(level: number) {
    this.qualityLevel = Math.max(0, Math.min(QUALITY_LADDER.length - 1, level));
    const L = QUALITY_LADDER[this.qualityLevel];
    this.particles.uniforms.uKeep.value = L.particles;
    this.snow.setFraction(L.snow);
    this.bloom.enabled = L.bloom;
    this.foreground.setEnabled(L.extras);
    this.trail.setSparks(L.extras);
    this.globe?.setSnow(L.extras);
    this.onResize();
  }

  // ------------------------------------------------------------------ story API

  private makeGlobe() {
    const snow = this.q.tier === 'low' ? 0 : this.q.tier === 'medium' ? 450 : 600;
    const g = new SnowGlobe(this.cam.camera, this.q.reducedMotion ? Math.round(snow * 0.5) : snow);
    g.setSnow(QUALITY_LADDER[this.qualityLevel]?.extras ?? true);
    return g;
  }

  setState(s: ExperienceState) {
    if (s === 'IDLE') {
      // back on the opening while the previous globe is still sliding away: start a fresh one
      if (this.globe?.leaving) {
        this.globe.dispose();
        this.globe = null;
      }
      if (!this.globe) this.globe = this.makeGlobe();
    } else this.globe?.leave();
    this.cam.setState(s);
    this.foreground.setState(s);
    // Stage 1: the tree waits softly lit on the opening; its golden lights come up once the story starts
    this.tree.setIllumination(s === 'IDLE' || s === 'CAMERA_INITIALIZING' ? 0.35 : 1);
  }

  setCharge(c: number) {
    this.tree.setCharge(c);
    this.particles.uniforms.uCharge.value = c;
    this.cam.setCharge(c);
  }

  /** Starts the energy pulse; the tree dissolves PRE_EXPLOSION seconds later. */
  explode() {
    this.explodeStart = this.time + PRE_EXPLOSION;
    this.released = false;
    this.cam.impulse(0.18);
    this.bloomBoost = 0.25;
  }

  /** The moment the tree turns into particles (called from the render loop). */
  private release() {
    this.released = true;
    this.tree.setVisible(false);
    this.tree.setBurst(0);
    this.particles.uniforms.uPre.value = 0;
    this.renderer.shadowMap.needsUpdate = true;
    this.cam.impulse(0.6); // controlled: magical, not violent
    this.bloomBoost = 0.55;
    this.env.setRayOpacity(0.03);
  }

  /** Light burst when the clockwise gesture completes. */
  formationBurst() {
    this.particles.burst(this.time);
    this.bloomBoost = Math.max(this.bloomBoost, 0.6);
    this.cam.impulse(0.15);
  }

  /** Accumulated clockwise hand rotation (rad): particles orbit the greeting with the hand. */
  setSwirl(angle: number) {
    this.particles.uniforms.uSpin.value = angle;
  }

  get explosionTime(): number {
    return this.explodeStart >= 0 ? this.time - this.explodeStart : -1;
  }

  /** Builds typography targets for the current screen shape and hands them to the particles. */
  prepareTypography() {
    const aspect = this.cam.camera.aspect;
    const targets = this.typography.prepare(aspect, this.particles.count);
    this.particles.setTargets(targets);
    this.cam.textWidth = targets.width;
    this.cam.textHeight = targets.height;
    this.cam.refit();
  }

  /** Loads the family photo in the background and hands its pixels to the snow as landing places. */
  async loadFamilyPhoto() {
    const d = this.diorama;
    if (!d) return;
    try {
      await d.load(this.renderer);
      this.particles.setFamily(d.sampleTargets(this.particles.count));
      await this.renderer.compileAsync(d.group, this.cam.camera, this.scene);
      this.familyPhoto = 'ready';
    } catch (e) {
      console.warn('[ChristmasScene] the family photo could not be loaded', e);
      this.familyPhoto = 'failed';
    }
  }

  /** Family photo: `gather` moves the snow into place (0..1), `solid` fades the photo itself in. */
  setFamily(gather: number, solid: number) {
    this.particles.uniforms.uFamily.value = gather;
    this.particles.uniforms.uFamSolid.value = solid;
    this.diorama?.setOpacity(solid);
  }

  /** Puts a freshly built scene straight into the open-gift backdrop used behind the surprise overlays. */
  showOpenGift() {
    this.tree.setVisible(false);
    this.gift.reveal(this.time - 100);
    this.gift.open(this.time - 100);
  }

  openGift() {
    // no camera jolt and no bloom spike: the gift's own light carries the moment (see ChristmasGift)
    this.gift.open(this.time);
  }

  setFormation(p: number) {
    this.particles.uniforms.uForm.value = p;
    this.typography.setFormation(p);
  }

  setTextLift(v: number, fade: number) {
    this.particles.uniforms.uLift.value = v;
    this.particles.uniforms.uFade.value = fade;
    this.typography.setLift(v);
  }

  revealGift() {
    this.gift.reveal(this.time);
    this.bloomBoost = 0.6;
  }

  /**
   * Golden light trail input: a point on screen (0..1, y down), placed in camera space so the
   * ribbon is drawn exactly where the user sees their hand. Pass null when there is nothing to follow.
   */
  setTrailPoint(x: number | null, y = 0) {
    if (x === null) {
      this.trail.lift();
      this.handTarget = 0;
      return;
    }
    const cam = this.cam.camera;
    const hh = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) * TRAIL_DEPTH;
    this.ray.set((x * 2 - 1) * hh * cam.aspect, -(y * 2 - 1) * hh, -TRAIL_DEPTH);
    this.trail.push(this.ray, this.time);
    this.handTarget = 1;
  }

  setParallax(x: number, y: number) {
    this.cam.setParallax(x, y);
    this.foreground.setParallax(x, y);
    this.globe?.setPointer(x, y);
  }

  reset() {
    this.explodeStart = -1;
    this.released = true;
    this.tree.setBurst(0);
    this.particles.uniforms.uPre.value = 0;
    this.setSwirl(0);
    this.tree.setVisible(true);
    this.renderer.shadowMap.needsUpdate = true;
    this.tree.setCharge(0);
    this.particles.reset();
    this.diorama?.setOpacity(0);
    this.typography.setFormation(0);
    this.typography.setLift(0);
    this.gift.reset();
    this.trail.reset();
    this.handTarget = 0;
    this.env.setRayOpacity(0.085);
    this.cam.setCharge(0);
  }

  dispose() {
    this.stop();
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('orientationchange', this.onResize);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
    this.foreground.dispose();
    this.trail.dispose();
    this.diorama?.dispose();
    this.globe?.dispose();
    this.envMap.dispose();
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
