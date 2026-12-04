export const COMMON_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * Crisp Volumetric Molten Plasma / Blazing Fire Shader (tuned for HDR UnrealBloom)
 */
export const PLASMA_FIRE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCoreColor;
  uniform vec3 uMidColor;
  uniform vec3 uOuterColor;
  uniform float uIntensity;
  uniform float uTaper;      // 1.0 = razor sword blade, 0.0 = energy stream between 2 hands
  uniform float uTurbulence; // wave distortion strength
  varying vec2 vUv;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = rot * p * 2.05;
      a *= 0.5;
    }
    return v;
  }

  void main() {
    float distFromCenter = abs(vUv.y - 0.5) * 2.0;

    // Broad Greatsword silhouette: parallel sharp edges for 82%, then angled spear-point tip
    float swordProfile = vUv.x < 0.82
      ? (0.88 - vUv.x * 0.16)
      : max(0.001, (1.0 - vUv.x) / 0.18 * 0.75);

    float streamProfile = 0.38 + 0.62 * sin(vUv.x * 3.14159);
    float widthProfile = mix(streamProfile, swordProfile, uTaper);

    // High-detail flowing plasma fire
    vec2 flowUv = vec2(vUv.x * 8.5 - uTime * 6.5, vUv.y * 4.5);
    float n1 = fbm(flowUv);
    float n2 = fbm(flowUv * 2.2 + vec2(-uTime * 4.0, n1 * 1.4));
    float fireNoise = (n1 * 0.55 + n2 * 0.45);

    // Crisp metallic-plasma blade body (only when uTaper > 0.5)
    float normDist = distFromCenter / max(0.02, widthProfile);
    float crispBladeEdge = smoothstep(0.62, 0.48, normDist) * uTaper;
    float centerRidge = exp(-pow(normDist * 6.5, 2.0));

    // Distorted outer flame aura around the blade edges
    float d = normDist - (fireNoise - 0.5) * uTurbulence;
    float posD = max(0.0, d);

    float core = max(centerRidge, crispBladeEdge * 0.72);
    float mid = max(exp(-pow(posD * 2.8, 1.8)) * (0.75 + 0.45 * fireNoise), crispBladeEdge * 0.9);
    float outer = exp(-pow(posD * 1.45, 1.5)) * smoothstep(0.22, 0.85, fireNoise);

    float endFade = smoothstep(0.0, 0.02, vUv.x) * smoothstep(1.0, 0.97, vUv.x);

    vec3 col = vec3(0.0);
    col += uOuterColor * outer * 0.95;
    col += uMidColor * mid * 1.0;
    col += uCoreColor * core * 1.45;

    col *= uIntensity * endFade;
    float alpha = clamp((outer * 0.65 + mid + core) * endFade, 0.0, 1.0);

    gl_FragColor = vec4(col, alpha);
  }
`;

/**
 * Crisp Starburst God-Rays Shader (Ref Image 3: 2 hands clashing)
 */
export const STARBURST_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCoreColor;
  uniform vec3 uRayColor;
  uniform vec3 uOuterColor;
  uniform float uIntensity;
  varying vec2 vUv;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float ang = atan(p.y, p.x);

    // Sharp distinct radial god-rays
    float rays1 = pow(abs(sin(ang * 6.0 + uTime * 1.2)), 14.0);
    float rays2 = pow(abs(sin(ang * 11.0 - uTime * 1.8 + 0.9)), 20.0);
    float rays3 = pow(abs(sin(ang * 19.0 + uTime * 0.7)), 28.0);
    float rayPattern = rays1 * 0.65 + rays2 * 0.5 + rays3 * 0.35;

    float sunCore = exp(-r * 11.0);
    float rayFalloff = exp(-r * 2.4) * rayPattern;
    float halo = exp(-r * 4.2) * 0.45;
    float edgeMask = smoothstep(1.0, 0.72, r);

    vec3 col = vec3(0.0);
    col += uOuterColor * (halo + rayFalloff * 1.2);
    col += uRayColor * (rayFalloff * 1.35 + sunCore * 0.9);
    col += uCoreColor * sunCore * 1.9;

    col *= uIntensity * edgeMask;
    gl_FragColor = vec4(col, clamp(length(col), 0.0, 1.0));
  }
`;

/**
 * Crisp Hollywood Anamorphic Lens Flare & Star Flare Shader (Ref Images 1 & 2)
 */
export const FLARE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uTint;
  uniform float uIntensity;
  varying vec2 vUv;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);

    // Pinpoint intense star core
    float core = exp(-r * 16.0);
    float glow = exp(-r * 5.2) * 0.55;

    // Razor-thin long anamorphic streaks
    float horiz = exp(-abs(p.y) * 58.0) * exp(-abs(p.x) * 1.6);
    float vert = exp(-abs(p.x) * 62.0) * exp(-abs(p.y) * 2.8);

    // Sharp 45-deg star spikes
    vec2 d1 = vec2(p.x + p.y, p.x - p.y) * 0.7071;
    float diag1 = exp(-abs(d1.y) * 68.0) * exp(-abs(d1.x) * 3.0);
    float diag2 = exp(-abs(d1.x) * 68.0) * exp(-abs(d1.y) * 3.0);

    float spikes = horiz * 1.2 + vert * 0.75 + (diag1 + diag2) * 0.65;
    float edgeMask = smoothstep(1.0, 0.75, r);

    vec3 col = vec3(0.0);
    col += uTint * (glow + spikes * 1.1);
    col += vec3(1.0) * (core * 1.95 + spikes * 0.55);

    col *= uIntensity * edgeMask;
    gl_FragColor = vec4(col, clamp(length(col), 0.0, 1.0));
  }
`;

/**
 * Crisp Energy Slash Ribbon Trail Shader
 */
export const TRAIL_FRAG = /* glsl */ `
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  uniform float uOpacity;
  varying vec2 vUv;

  void main() {
    float ageFade = pow(max(0.0, 1.0 - vUv.x), 2.2);
    float tipBoost = smoothstep(0.15, 0.9, vUv.y);

    vec3 col = mix(uSecondary, uPrimary, tipBoost) * (0.7 + tipBoost * 0.65);
    col += vec3(1.0) * pow(tipBoost, 4.0) * pow(max(0.0, 1.0 - vUv.x), 4.0) * 0.8;

    float alpha = ageFade * tipBoost * uOpacity;
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;
