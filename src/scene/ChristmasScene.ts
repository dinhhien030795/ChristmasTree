import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import type { ExperienceState } from '../core/ExperienceStateManager';
import type { QualitySettings } from '../core/quality';
import { ChristmasGift } from './ChristmasGift';
import { ChristmasTree } from './ChristmasTree';
import { ChristmasTypography } from './ChristmasTypography';
import { CinematicCamera } from './CinematicCamera';
import { Environment } from './Environment';
import { ParticleExplosion } from './ParticleExplosion';
import { FamilyScene } from './FamilyScene';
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

export type FrameCallback = (dt: number, time: number) => void;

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
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private bokeh: BokehPass | null = null;
  private grade: ShaderPass;
  private fog: THREE.FogExp2;
  private clock = new THREE.Clock();
  private rafId = 0;
  private running = false;
  private frameCallbacks = new Set<FrameCallback>();
  private pixelRatio: number;
  private frameTimes: number[] = [];
  private lastScaleChange = 0;
  private explodeStart = -1;
  private bloomBoost = 0;
  time = 0;
  fps = 60;
  private envMap: THREE.Texture;
  private greetingKey = '';

  constructor(
    private container: HTMLElement,
    private q: QualitySettings,
  ) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
      alpha: false,
      stencil: false,
    });
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, q.maxPixelRatio);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(container.clientWidth, container.clientHeight);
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
    const aspect = container.clientWidth / Math.max(1, container.clientHeight);
    this.cam = new CinematicCamera(aspect, q.reducedMotion);
    this.env = new Environment(q);
    this.tree = new ChristmasTree(q, envMap);
    this.particles = new ParticleExplosion(q.magicParticles, q.reducedMotion);
    this.typography = new ChristmasTypography(q, envMap);
    this.gift = new ChristmasGift(q, envMap);
    this.snow = new SnowParticleSystem(q.snowflakes, q.reducedMotion);
    this.scene.add(this.env.group, this.tree.group, this.particles.group, this.typography.group, this.gift.group, this.snow.group);

    // ---- post-processing ----
    const w = container.clientWidth;
    const h = container.clientHeight;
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
    this.bloom = new UnrealBloomPass(new THREE.Vector2(w * q.bloomResolutionScale, h * q.bloomResolutionScale), 0.6, 0.5, 0.86);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(FinalGradeShader);
    this.grade.uniforms.uGrain.value = q.reducedMotion ? 0.015 : 0.035;
    this.composer.addPass(this.grade);

    window.addEventListener('resize', this.onResize);
    window.addEventListener('orientationchange', this.onResize);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.stop();
    });
    this.renderer.domElement.addEventListener('webglcontextrestored', () => this.start());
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
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w * this.q.bloomResolutionScale, h * this.q.bloomResolutionScale);
    this.cam.resize(w / Math.max(1, h));
  };

  private loop = () => {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, this.clock.getDelta());
    this.time += dt;
    for (const cb of this.frameCallbacks) cb(dt, this.time);
    this.render(dt);
    this.adaptResolution(dt);
  };

  private render(dt: number) {
    const t = this.time;
    const pr = this.renderer.getPixelRatio();
    this.cam.update(dt, t);
    this.env.update(t, pr, this.fog);
    this.tree.update(t, pr, this.fog);
    const explodeT = this.explodeStart >= 0 ? t - this.explodeStart : -1;
    this.particles.update(t, pr, explodeT);
    this.typography.update(t, pr);
    this.gift.update(t, pr);
    this.snow.update(t, pr, this.cam.camera);
    this.bloomBoost *= Math.exp(-dt * 1.6);
    this.bloom.strength = 0.6 + this.bloomBoost;
    if (this.bokeh) {
      (this.bokeh.uniforms as Record<string, THREE.IUniform>).focus.value = this.cam.focusDistance;
    }
    this.grade.uniforms.uTime.value = t;
    this.composer.render(dt);
  }

  /** Dynamic resolution scaling: keeps frame time near target by adjusting pixel ratio. */
  private adaptResolution(dt: number) {
    this.frameTimes.push(dt * 1000);
    if (this.frameTimes.length < 45) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.frameTimes.length = 0;
    this.fps = 1000 / avg;
    const now = this.time;
    if (now - this.lastScaleChange < 1.5) return;
    const budgetSlow = this.q.isMobile ? 36 : 19.5;
    const budgetFast = this.q.isMobile ? 20 : 17.6;
    const maxPr = Math.min(window.devicePixelRatio || 1, this.q.maxPixelRatio);
    let pr = this.pixelRatio;
    if (avg > budgetSlow && pr > this.q.minPixelRatio) pr = Math.max(this.q.minPixelRatio, pr - 0.15);
    else if (avg < budgetFast && pr < maxPr) pr = Math.min(maxPr, pr + 0.1);
    if (pr !== this.pixelRatio) {
      this.pixelRatio = pr;
      this.renderer.setPixelRatio(pr);
      this.composer.setPixelRatio(pr);
      this.onResize();
      this.lastScaleChange = now;
    }
  }

  // ------------------------------------------------------------------ story API

  setState(s: ExperienceState) {
    this.cam.setState(s);
  }

  setCharge(c: number) {
    this.tree.setCharge(c);
    this.particles.uniforms.uCharge.value = c;
    this.cam.setCharge(c);
  }

  explode() {
    this.explodeStart = this.time;
    this.tree.setVisible(false);
    this.renderer.shadowMap.needsUpdate = true;
    this.cam.impulse(1.2);
    this.bloomBoost = 0.7;
    this.env.setRayOpacity(0.03);
  }

  get explosionTime(): number {
    return this.explodeStart >= 0 ? this.time - this.explodeStart : -1;
  }

  /** Builds typography targets for the current screen shape and hands them to the particles. */
  private familyReady = false;
  private familyMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> | null = null;
  // portrait lighting that only exists while the family is on stage
  private familyKey = new THREE.SpotLight(new THREE.Color('#ffe2b8'), 0, 40, 0.8, 1.0, 1.2);
  private familyRim = new THREE.PointLight(new THREE.Color('#a9d9ff'), 0, 30, 1.5);

  /** Soft snow-sculpture body under the sparkling flakes, so the figures read as solid 3D. */
  private makeFamilyMesh(geo: THREE.BufferGeometry) {
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.85,
      metalness: 0,
      transparent: true,
      opacity: 0,
      envMap: this.envMap,
      envMapIntensity: 0.6,
      fog: false, // keep the costume colours rich against the misty village
      polygonOffset: true, // keep flakes sitting on the surface visible
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    });
    mat.onBeforeCompile = (sh) => {
      // a little self-glow from the vertex colour so it reads at night
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n  totalEmissiveRadiance += vColor.rgb * 0.06;',
      );
    };
    const m = new THREE.Mesh(geo, mat);
    m.scale.setScalar(FamilyScene.SCALE);
    m.position.z = FamilyScene.OFFSET_Z;
    m.visible = false;
    m.renderOrder = 5;
    return m;
  }

  /** 0..1 opacity of the solid family sculpture. */
  setFamilySolid(k: number) {
    if (!this.familyMesh) return;
    this.familyMesh.visible = k > 0.01;
    this.familyMesh.material.opacity = k;
    this.familyMesh.material.depthWrite = k > 0.5;
    const c = FamilyScene.CENTER;
    this.familyKey.position.set(c.x - 6, c.y + 7, c.z + 10);
    this.familyKey.target.position.copy(c);
    this.familyKey.intensity = 38 * k;
    this.familyRim.position.set(c.x + 3, c.y + 3.5, c.z - 4);
    this.familyRim.intensity = 30 * k;
  }

  prepareTypography() {
    const aspect = this.cam.camera.aspect;
    if (!this.familyReady) {
      // the family portrait is static: build + sample it once
      const fam = new FamilyScene();
      this.particles.setFamily(fam.sample(this.particles.count));
      this.familyMesh = this.makeFamilyMesh(fam.solidGeometry());
      this.scene.add(this.familyMesh, this.familyKey, this.familyKey.target, this.familyRim);
      this.familyReady = true;
    }
    const targets = this.typography.prepare(aspect, this.particles.count);
    this.particles.setTargets(targets);
    this.cam.textWidth = targets.width;
    this.cam.textHeight = targets.height;
    this.cam.refit();
    const key = aspect < 1.05 ? 'portrait' : 'landscape';
    if (key !== this.greetingKey) {
      const g = this.typography.createGreeting(aspect, this.envMap);
      if (g) {
        this.gift.setGreeting(g);
        this.greetingKey = key;
      }
    }
  }

  openGift() {
    this.gift.open(this.time);
    this.bloomBoost = 0.5;
    this.cam.impulse(0.35);
  }

  setFamily(p: number) {
    this.particles.uniforms.uFamily.value = p;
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

  setParallax(x: number, y: number) {
    this.cam.setParallax(x, y);
  }

  reset() {
    this.explodeStart = -1;
    this.tree.setVisible(true);
    this.renderer.shadowMap.needsUpdate = true;
    this.tree.setCharge(0);
    this.particles.reset();
    this.typography.setFormation(0);
    this.typography.setLift(0);
    this.gift.reset();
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
    this.composer.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
