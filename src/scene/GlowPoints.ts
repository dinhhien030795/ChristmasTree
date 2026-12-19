import * as THREE from 'three';

/**
 * Additive twinkling light points (fairy lights, bulbs, stars, lamp halos).
 * Brightness can be driven globally through `uniforms.uIntensity`.
 */
export class GlowPoints extends THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> {
  constructor(
    positions: Float32Array,
    colors: Float32Array,
    sizes: Float32Array,
    opts: { twinkle?: number; intensity?: number; fog?: boolean; sizeAttenuation?: boolean } = {},
  ) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    const phase = new Float32Array(sizes.length);
    for (let i = 0; i < phase.length; i++) phase[i] = Math.random() * 100;
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: opts.intensity ?? 1 },
        uTwinkle: { value: opts.twinkle ?? 0.5 },
        uPixelRatio: { value: 1 },
        uAtten: { value: opts.sizeAttenuation === false ? 0 : 1 },
        fogColor: { value: new THREE.Color() },
        fogDensity: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute float aPhase;
        attribute vec3 color;
        uniform float uTime, uIntensity, uTwinkle, uPixelRatio, uAtten;
        varying vec3 vColor;
        varying float vFogDepth;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float tw = 1.0 - uTwinkle * (0.5 + 0.5 * sin(uTime * (1.2 + fract(aPhase) * 2.5) + aPhase));
          vColor = color * uIntensity * tw;
          float sz = aSize * uPixelRatio * (0.6 + 0.4 * tw);
          gl_PointSize = mix(sz, sz * 120.0 / -mv.z, uAtten);
          vFogDepth = -mv.z;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 fogColor;
        uniform float fogDensity;
        varying vec3 vColor;
        varying float vFogDepth;
        void main(){
          vec2 p = gl_PointCoord * 2.0 - 1.0;
          float r2 = dot(p, p);
          if (r2 > 1.0) discard;
          float a = exp(-r2 * 6.0) + exp(-sqrt(r2) * 4.0) * 0.35;
          float fog = exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
          gl_FragColor = vec4(vColor * a * fog, 1.0);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    super(geo, mat);
    this.frustumCulled = false;
  }

  update(time: number, pixelRatio: number, fog?: THREE.FogExp2 | null) {
    const u = this.material.uniforms;
    u.uTime.value = time;
    u.uPixelRatio.value = pixelRatio;
    if (fog) {
      u.fogColor.value.copy(fog.color);
      u.fogDensity.value = fog.density * 0.6;
    }
  }
}
