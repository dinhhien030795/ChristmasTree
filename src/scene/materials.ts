import * as THREE from 'three';
import { NOISE_GLSL } from './shaders/common';

/**
 * Patches a standard material so upward-facing surfaces receive a layer of
 * snow (world-space normal + noise), giving trees, roofs and the gift a
 * snow-dusted look without extra geometry.
 */
export function addSnowCover(
  mat: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  opts: { amount?: number; scale?: number; snowColor?: THREE.ColorRepresentation; sparkle?: number } = {},
) {
  const amount = opts.amount ?? 0.55;
  const scale = opts.scale ?? 3.0;
  const snow = new THREE.Color(opts.snowColor ?? '#eef5ff');
  const uniforms = {
    uSnowAmount: { value: amount },
    uSnowScale: { value: scale },
    uSnowColor: { value: snow },
    uSparkle: { value: opts.sparkle ?? 0.0 },
  };
  mat.userData.snowUniforms = uniforms;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
         varying vec3 vSnowWorldPos;
         varying vec3 vSnowWorldNormal;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
         vec4 snowWp = vec4(transformed, 1.0);
         #ifdef USE_INSTANCING
           snowWp = instanceMatrix * snowWp;
         #endif
         snowWp = modelMatrix * snowWp;
         vSnowWorldPos = snowWp.xyz;
         vec3 snowN = objectNormal;
         #ifdef USE_INSTANCING
           snowN = mat3(instanceMatrix) * snowN;
         #endif
         vSnowWorldNormal = normalize(mat3(modelMatrix) * snowN);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform float uSnowAmount, uSnowScale, uSparkle;
         uniform vec3 uSnowColor;
         varying vec3 vSnowWorldPos;
         varying vec3 vSnowWorldNormal;
         ${NOISE_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
         float snowN = vnoise(vSnowWorldPos * uSnowScale) * 0.6 + vnoise(vSnowWorldPos * uSnowScale * 3.1) * 0.4;
         float up = vSnowWorldNormal.y;
         float snowMask = smoothstep(1.0 - uSnowAmount, 1.0 - uSnowAmount + 0.25, up + (snowN - 0.5) * 0.7);
         diffuseColor.rgb = mix(diffuseColor.rgb, uSnowColor, snowMask);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
         roughnessFactor = mix(roughnessFactor, 0.75, snowMask);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
         if (uSparkle > 0.0) {
           vec3 cell = floor(vSnowWorldPos * 38.0);
           float h = hash12(cell.xz + cell.y * 7.13);
           vec3 vdir = normalize(cameraPosition - vSnowWorldPos);
           float glint = step(0.985, h) * pow(max(0.0, sin(dot(vdir, vec3(31.0, 17.0, 23.0)) + h * 60.0)), 18.0);
           totalEmissiveRadiance += vec3(0.85, 0.93, 1.0) * glint * uSparkle * snowMask;
         }`,
      );
  };
  mat.customProgramCacheKey = () => `snow-${amount}-${scale}-${opts.sparkle ?? 0}`;
  return mat;
}
