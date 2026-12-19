/** Shared GLSL snippets. */

export const NOISE_GLSL = /* glsl */ `
float hash11(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec3 hash33(vec3 p3){ p3 = fract(p3 * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yxz+33.33); return fract((p3.xxy + p3.yxx)*p3.zyx) * 2.0 - 1.0; }
float vnoise(vec3 p){
  vec3 i = floor(p); vec3 f = fract(p); f = f*f*(3.0-2.0*f);
  float n000 = hash12(i.xy + i.z*17.0), n100 = hash12(i.xy + vec2(1,0) + i.z*17.0);
  float n010 = hash12(i.xy + vec2(0,1) + i.z*17.0), n110 = hash12(i.xy + vec2(1,1) + i.z*17.0);
  float n001 = hash12(i.xy + (i.z+1.0)*17.0), n101 = hash12(i.xy + vec2(1,0) + (i.z+1.0)*17.0);
  float n011 = hash12(i.xy + vec2(0,1) + (i.z+1.0)*17.0), n111 = hash12(i.xy + vec2(1,1) + (i.z+1.0)*17.0);
  return mix(mix(mix(n000,n100,f.x), mix(n010,n110,f.x), f.y), mix(mix(n001,n101,f.x), mix(n011,n111,f.x), f.y), f.z);
}
vec3 curlish(vec3 p, float t){
  return vec3(
    sin(p.y*0.9 + t*0.7) + sin(p.z*1.3 - t*0.5),
    sin(p.z*0.8 + t*0.6) + sin(p.x*1.1 + t*0.4),
    sin(p.x*1.0 - t*0.65) + sin(p.y*1.2 + t*0.45)
  ) * 0.5;
}
`;

/** Soft round point sprite with optional 6-arm snowflake. Expects vColor, vAlpha, vKind, vRot. */
export const SPRITE_FRAG = /* glsl */ `
float spriteShape(vec2 uv, float kind, float rot){
  vec2 p = uv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) return 0.0;
  float core = exp(-r * r * 7.0);
  float halo = exp(-r * 3.2) * 0.35;
  if (kind > 0.66) {
    float c = cos(rot), s = sin(rot);
    p = mat2(c, -s, s, c) * p;
    float a = atan(p.y, p.x);
    float arms = pow(abs(cos(a * 3.0)), 24.0);
    float flake = arms * smoothstep(1.0, 0.15, r) * 0.9;
    return max(core, flake) + halo;
  }
  return core + halo;
}
`;
