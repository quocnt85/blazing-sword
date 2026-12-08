/**
 * Glow shaders output premultiplied-style light (rgb only). The engine draws them with
 * blendSrc=ONE, blendDst=ONE and leaves destination alpha untouched, so glow adds light to the
 * video without darkening it; only solid meshes write alpha = 1 into the VFX buffer.
 */

export const COMMON_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const NOISE_GLSL = /* glsl */ `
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
`;

/** Molten plasma stream drawn between the hands while drawing / locked. */
export const PLASMA_FIRE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCoreColor;
  uniform vec3 uMidColor;
  uniform vec3 uOuterColor;
  uniform float uIntensity;
  uniform float uTaper;
  uniform float uTurbulence;
  varying vec2 vUv;
  ${NOISE_GLSL}

  void main() {
    float distFromCenter = abs(vUv.y - 0.5) * 2.0;

    float swordProfile = vUv.x < 0.82
      ? (0.88 - vUv.x * 0.16)
      : max(0.001, (1.0 - vUv.x) / 0.18 * 0.75);
    float streamProfile = 0.38 + 0.62 * sin(vUv.x * 3.14159);
    float widthProfile = mix(streamProfile, swordProfile, uTaper);

    vec2 flowUv = vec2(vUv.x * 8.5 - uTime * 6.5, vUv.y * 4.5);
    float n1 = fbm(flowUv);
    float n2 = fbm(flowUv * 2.2 + vec2(-uTime * 4.0, n1 * 1.4));
    float fireNoise = (n1 * 0.55 + n2 * 0.45);

    float normDist = distFromCenter / max(0.02, widthProfile);
    float crispBladeEdge = smoothstep(0.62, 0.48, normDist) * uTaper;
    float centerRidge = exp(-pow(normDist * 6.5, 2.0));

    float d = normDist - (fireNoise - 0.5) * uTurbulence;
    float posD = max(0.0, d);

    float core = max(centerRidge, crispBladeEdge * 0.72);
    float mid = max(exp(-pow(posD * 2.8, 1.8)) * (0.75 + 0.45 * fireNoise), crispBladeEdge * 0.9);
    float outer = exp(-pow(posD * 1.45, 1.5)) * smoothstep(0.22, 0.85, fireNoise);

    float endFade = smoothstep(0.0, 0.02, vUv.x) * smoothstep(1.0, 0.97, vUv.x);

    vec3 col = vec3(0.0);
    col += uOuterColor * outer * 0.95;
    col += uMidColor * mid * 1.0;
    col += uCoreColor * core * 1.0;

    col *= uIntensity * endFade;
    float alpha = clamp((outer * 0.65 + mid + core) * endFade, 0.0, 1.0);
    gl_FragColor = vec4(col * alpha, 1.0);
  }
`;

/**
 * Broad Blazing Sword blade body + plasma aura. The plane is wider than the blade (uBladeFrac is
 * the blade's share of the plane height) and is rotated about the blade axis to face the camera.
 */
export const BLADE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCoreColor;
  uniform vec3 uMidColor;
  uniform vec3 uOuterColor;
  uniform float uIntensity;
  uniform float uHeat;
  uniform float uBladeFrac;
  uniform float uFlicker;
  uniform float uSlimTip;
  varying vec2 vUv;
  ${NOISE_GLSL}

  void main() {
    float y = (vUv.y - 0.5) * 2.0;
    float x = vUv.x;
    float dAbs = abs(y) / uBladeFrac;

    // parallel edges, then an angled spear point; Hesman uses a sleeker longer taper
    float tipStart = mix(0.87, 0.78, uSlimTip);
    float bodyTaper = mix(1.0, mix(1.0, 0.92, smoothstep(0.06, 0.78, x)), uSlimTip);
    float prof = x < tipStart
      ? bodyTaper
      : bodyTaper * clamp((1.0 - x) / max(1.0 - tipStart, 0.01), 0.0, 1.0);
    prof *= mix(0.74, 1.0, smoothstep(0.0, mix(0.12, 0.08, uSlimTip), x));
    float d = dAbs / max(prof, 0.03);

    float inside = 1.0 - smoothstep(0.93, 1.0, d);

    vec2 fuv = vec2(x * 7.0 - uTime * 5.0, y * 3.0);
    float n = fbm(fuv);
    float n2 = fbm(fuv * 2.3 + vec2(-uTime * 3.0, n * 1.5));
    float flow = n * 0.6 + n2 * 0.4;

    float ridge = exp(-pow(dAbs * 14.0 / max(prof, 0.25), 2.0));
    float coreBody = exp(-pow(d * 2.6, 2.0));
    float edge = smoothstep(0.8, 0.96, d) * inside;
    float fuller = exp(-pow((d - 0.5) * 16.0, 2.0)) * inside;

    vec3 col = vec3(0.0);
    // body stays dim so the solid metal blade and its silhouette read through
    col += mix(uMidColor * 0.22, uCoreColor * 0.22, coreBody) * inside * (0.8 + 0.4 * flow);
    col += uMidColor * edge * (1.0 + 0.6 * flow) * 1.4;
    col += uCoreColor * ridge * inside * 1.1;
    col += uOuterColor * fuller * 0.35;
    col = mix(col, uCoreColor * 1.2, uHeat * inside * 0.45);

    float outD = max(0.0, d - 1.0);
    float aura = exp(-outD * 4.5) * (0.5 + 0.9 * flow) * (1.0 - inside);
    vec3 auraCol = mix(uMidColor, uOuterColor, smoothstep(0.0, 0.8, outD));
    col += auraCol * aura * 0.9;

    float planeFade = (1.0 - smoothstep(0.72, 1.0, abs(y))) * smoothstep(0.0, 0.025, x);
    col *= uIntensity * uFlicker * planeFade;
    gl_FragColor = vec4(col, 1.0);
  }
`;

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

    float rays1 = pow(abs(sin(ang * 6.0 + uTime * 1.2)), 14.0);
    float rays2 = pow(abs(sin(ang * 11.0 - uTime * 1.8 + 0.9)), 20.0);
    float rays3 = pow(abs(sin(ang * 19.0 + uTime * 0.7)), 28.0);
    float rayPattern = rays1 * 0.65 + rays2 * 0.5 + rays3 * 0.35;

    float sunCore = exp(-r * 20.0);
    float rayFalloff = exp(-r * 2.4) * rayPattern;
    float halo = exp(-r * 4.2) * 0.45;
    float edgeMask = smoothstep(1.0, 0.72, r);

    vec3 col = vec3(0.0);
    col += uOuterColor * (halo + rayFalloff * 1.2);
    col += uRayColor * (rayFalloff * 1.35 + sunCore * 0.9);
    col += uCoreColor * sunCore * 1.1;

    col *= uIntensity * edgeMask;
    float a = clamp(length(col), 0.0, 1.0);
    gl_FragColor = vec4(col * a, 1.0);
  }
`;

export const FLARE_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uTint;
  uniform float uIntensity;
  varying vec2 vUv;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);

    float core = exp(-r * 16.0);
    float glow = exp(-r * 5.2) * 0.55;

    float horiz = exp(-abs(p.y) * 38.0) * exp(-abs(p.x) * 1.6);
    float vert = exp(-abs(p.x) * 42.0) * exp(-abs(p.y) * 2.8);

    vec2 d1 = vec2(p.x + p.y, p.x - p.y) * 0.7071;
    float diag1 = exp(-abs(d1.y) * 48.0) * exp(-abs(d1.x) * 3.0);
    float diag2 = exp(-abs(d1.x) * 48.0) * exp(-abs(d1.y) * 3.0);

    float spikes = horiz * 1.2 + vert * 0.75 + (diag1 + diag2) * 0.65;
    float edgeMask = smoothstep(1.0, 0.75, r);

    vec3 col = vec3(0.0);
    col += uTint * (glow + spikes * 1.1);
    col += vec3(1.0) * (core * 1.95 + spikes * 0.55);

    col *= uIntensity * edgeMask;
    float a = clamp(length(col), 0.0, 1.0);
    gl_FragColor = vec4(col * a, 1.0);
  }
`;

/** Swept slash ribbon. uv.x = across the blade (0 inner, 1 tip), uv.y = sample age 0..1. */
export const TRAIL_FRAG = /* glsl */ `
  uniform vec3 uPrimary;
  uniform vec3 uSecondary;
  uniform float uOpacity;
  varying vec2 vUv;

  void main() {
    float fresh = 1.0 - vUv.y;
    float ageFade = pow(max(0.0, fresh), 2.2) * smoothstep(0.0, 0.05, vUv.y + 0.015);
    float across = smoothstep(0.0, 1.0, vUv.x);
    // Soften both inner hilt side and outer tip edge so the ribbon never reads as a hard flat fan
    float innerEdge = smoothstep(0.0, 0.28, vUv.x);
    float outerEdge = 1.0 - smoothstep(0.82, 1.0, vUv.x);
    float edge = innerEdge * outerEdge;

    vec3 col = mix(uSecondary, uPrimary, pow(across, 1.2)) * (0.35 + across * 0.95);
    col += vec3(1.0) * pow(across, 4.5) * pow(fresh, 3.2) * 0.45;

    col *= ageFade * edge * uOpacity;
    gl_FragColor = vec4(col, 0.0);
  }
`;

/** Long glowing slash mark left behind by a heavy slash. uv.x along, uv.y across. */
export const SLASH_FRAG = /* glsl */ `
  uniform float uProgress;
  uniform float uHead;
  uniform float uPower;
  uniform float uHold;
  uniform vec3 uCoreColor;
  uniform vec3 uMidColor;
  uniform vec3 uOuterColor;
  varying vec2 vUv;

  void main() {
    float u = vUv.x;
    float y = abs(vUv.y - 0.5) * 2.0;
    float reveal = 1.0 - smoothstep(uHead - 0.14, uHead + 0.01, u);
    float taper = pow(max(sin(3.14159 * u), 0.0), 0.65);
    float fadeT = uHold > 0.001 ? clamp((uProgress - uHold) / max(1.0 - uHold, 0.01), 0.0, 1.0) : uProgress;
    float w = max(taper * (1.0 - fadeT * 0.55), 0.02);

    float core = exp(-pow(y / (w * 0.1), 2.0));
    float glow = exp(-pow(y / (w * 0.35), 1.6));
    float halo = exp(-y * 2.2) * taper * 0.4;

    float fade = pow(max(0.0, 1.0 - fadeT), 1.5);
    vec3 col = uCoreColor * core * 2.6 + uMidColor * glow * 1.2 + uOuterColor * halo;
    col *= reveal * fade * (0.8 + 0.5 * uPower);
    gl_FragColor = vec4(col, 1.0);
  }
`;

export const SHOCK_FRAG = /* glsl */ `
  uniform float uProgress;
  uniform float uAlpha;
  uniform float uThick;
  uniform vec3 uColor;
  varying vec2 vUv;

  void main() {
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float rr = 1.0 - pow(1.0 - uProgress, 3.0);
    float t = uThick * (1.0 - uProgress * 0.7) + 0.02;
    float ring = exp(-pow((r - rr * 0.96) / t, 2.0));
    float fillGlow = (1.0 - smoothstep(0.0, max(rr, 0.01), r)) * 0.12 * (1.0 - uProgress);
    float fade = pow(1.0 - uProgress, 1.3) * uAlpha;
    vec3 col = uColor * (ring * 1.4 + fillGlow) + vec3(1.0) * pow(ring, 3.0) * 0.8;
    col *= fade * (1.0 - smoothstep(0.9, 1.0, r));
    gl_FragColor = vec4(col, 1.0);
  }
`;

/** Thick ribbons for sparks and lightning. aParam = (across -1..1, along 0 head..1 tail, alpha, heat). */
export const RIBBON_VERT = /* glsl */ `
  attribute vec4 aParam;
  varying vec4 vParam;
  void main() {
    vParam = aParam;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const RIBBON_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uHotColor;
  uniform float uBoost;
  varying vec4 vParam;
  void main() {
    float across = abs(vParam.x);
    float prof = pow(max(0.0, 1.0 - across), 1.5);
    float tail = pow(max(0.0, 1.0 - vParam.y), 1.2);
    vec3 col = mix(uColor, uHotColor, clamp(vParam.w * prof, 0.0, 1.0)) * uBoost;
    col += uHotColor * pow(prof, 4.0) * 0.9;
    col *= prof * tail * vParam.z;
    gl_FragColor = vec4(col, 1.0);
  }
`;

export const COMPOSITE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * Final pass. Order: shaken UV -> mirrored cover-fit video -> darken/vignette -> light cast by the
 * sword onto the real world -> ACES + sRGB for the VFX layer only -> video*(1-a) + vfx -> flash.
 * Video stays in its original (sRGB) values and never goes through tone mapping.
 */
export const COMPOSITE_FRAG = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform sampler2D tVideo;
  uniform sampler2D tMask;
  uniform vec2 uRes;
  uniform vec2 uVideoScale;
  uniform float uHasVideo;
  uniform float uMaskOn;
  uniform vec2 uShake;
  uniform float uChroma;
  uniform float uFlash;
  uniform float uDarken;
  uniform float uVignette;
  uniform vec3 uLightColor;
  uniform vec2 uHilt;
  uniform vec2 uTip;
  uniform float uLineK;
  uniform float uLineR;
  uniform vec2 uCenter;
  uniform float uCenterK;
  uniform float uCenterR;
  uniform float uExposure;
  uniform float uTime;
  uniform float uSpeedlines;
  uniform vec3 uThemeColor;
  uniform float uRetro90s;
  varying vec2 vUv;

  float hash11(float p) {
    return fract(sin(p * 127.1) * 43758.5453123);
  }

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  vec3 sampleVideo(vec2 suv) {
    vec2 v = (suv - 0.5) * uVideoScale + 0.5;
    v.x = 1.0 - v.x;
    return texture2D(tVideo, v).rgb;
  }

  vec3 aces(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }

  vec3 toSrgb(vec3 c) {
    c = clamp(c, 0.0, 1.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
  }

  void main() {
    vec2 uvS = vUv + uShake;
    vec2 co = (uvS - 0.5) * uChroma;

    // 1. video (mirrored, object-fit: cover) or dark backdrop in demo mode
    vec3 vid;
    if (uHasVideo > 0.5) {
      if (uChroma > 0.0005) {
        vid = vec3(sampleVideo(uvS + co).r, sampleVideo(uvS).g, sampleVideo(uvS - co).b);
      } else {
        vid = sampleVideo(uvS);
      }
    } else {
      float g = clamp(uvS.y, 0.0, 1.0);
      vid = mix(vec3(0.07, 0.085, 0.12), vec3(0.025, 0.03, 0.05), g);
      vec2 q = abs(fract(uvS * uRes / 64.0) - 0.5);
      vid += vec3(0.012) * smoothstep(0.47, 0.5, max(q.x, q.y));
    }

    // 1b. 90s film & comic halftone on video (preserves sharp faces)
    if (uRetro90s > 0.01) {
      float vLuma = dot(vid, vec3(0.299, 0.587, 0.114));

      // 90s film stock: subtle contrast boost, warm yellow-red highlights, cool blue shadows
      vec3 graded = clamp((vid - 0.47) * 1.12 + 0.47, 0.0, 1.0);
      float hiMask = smoothstep(0.42, 0.92, vLuma);
      float shMask = 1.0 - smoothstep(0.05, 0.48, vLuma);
      graded += vec3(0.055, 0.028, -0.024) * hiMask;
      graded += vec3(-0.024, 0.004, 0.046) * shMask;
      graded += vec3(0.014, 0.008, 0.018) * (1.0 - vLuma) * 0.45;
      graded = clamp(graded, 0.0, 1.0);

      // Subtle comic halftone dots in dark/mid-dark regions only (does not blur faces)
      float cell = max(5.0, min(uRes.x, uRes.y) / 145.0);
      mat2 rot30 = mat2(0.8660254, -0.5, 0.5, 0.8660254);
      vec2 hp = (rot30 * (uvS * uRes)) / cell;
      vec2 hCell = fract(hp) - 0.5;
      float hDist = length(hCell);
      float dotMask = (1.0 - smoothstep(0.18, 0.52, vLuma)) * smoothstep(0.03, 0.14, vLuma);
      float dotRad = mix(0.36, 0.16, clamp(vLuma * 1.7, 0.0, 1.0));
      float dotShape = 1.0 - smoothstep(dotRad - 0.09, dotRad + 0.09, hDist);
      graded *= 1.0 - dotShape * dotMask * 0.15;

      vid = mix(vid, graded, uRetro90s);
    }

    // 2. cinematic darkening + vignette
    vec2 vc = (uvS - 0.5) * vec2(uRes.x / uRes.y, 1.0);
    float vg = smoothstep(0.3, 0.95, length(vc));
    vid *= (1.0 - uDarken) * (1.0 - uVignette * vg);

    // 3. sword light cast onto the real world
    vec2 P = uvS * uRes;
    vec2 ab = uTip - uHilt;
    float t = clamp(dot(P - uHilt, ab) / max(dot(ab, ab), 1.0), 0.0, 1.0);
    float dl = length(P - (uHilt + ab * t));
    float L = uLineK * exp(-dl / max(uLineR, 1.0)) + uCenterK * exp(-length(P - uCenter) / max(uCenterR, 1.0));
    float luma = dot(vid, vec3(0.299, 0.587, 0.114));
    vid += uLightColor * min(L, 0.35) * (0.4 + 0.6 * luma);

    // 4. VFX layer: tone map + sRGB, then composite over the video
    vec4 fx;
    if (uChroma > 0.0005) {
      fx = vec4(texture2D(tDiffuse, uvS + co).r, texture2D(tDiffuse, uvS).g, texture2D(tDiffuse, uvS - co).b, texture2D(tDiffuse, uvS).a);
    } else {
      fx = texture2D(tDiffuse, uvS);
    }
    if (uMaskOn > 0.5) {
      float m = texture2D(tMask, uvS).r;
      fx *= (1.0 - m);
    }
    float a = clamp(fx.a, 0.0, 1.0);
    vec3 fxc = toSrgb(aces(max(fx.rgb, vec3(0.0)) * uExposure));

    vec3 outc = vid * (1.0 - a) + fxc;

    // 4b. radial manga speedlines in outer rim (length(uv - 0.5) > 0.34)
    if (uSpeedlines > 0.004) {
      vec2 sd = vUv - 0.5;
      float r = length(sd);
      float rimGate = smoothstep(0.34, 0.37, r);
      if (rimGate > 0.0) {
        float ang01 = fract(atan(sd.y, sd.x) / 6.2831853);
        float tick1 = floor(uTime * 24.0);
        float tick2 = floor(uTime * 30.0);

        float sc1 = ang01 * 96.0;
        float id1 = mod(floor(sc1), 96.0);
        float loc1 = abs(fract(sc1) - 0.5) * 2.0;
        float rnd1 = hash11(id1 + tick1 * 13.7);
        float base1 = hash11(id1 * 3.1 + 7.0);
        float start1 = 0.34 + (1.0 - uSpeedlines * 0.85) * 0.12 + base1 * 0.09;
        float rad1 = smoothstep(start1, start1 + 0.10, r);
        float thick1 = (0.12 + 0.30 * rnd1) * rad1 * (0.45 + 0.55 * uSpeedlines);
        float line1 = (1.0 - smoothstep(thick1 * 0.3, thick1 + 0.02, loc1)) * step(0.30, fract(rnd1 * 1.7 + base1));

        float sc2 = ang01 * 180.0;
        float id2 = mod(floor(sc2), 180.0);
        float loc2 = abs(fract(sc2) - 0.5) * 2.0;
        float rnd2 = hash11(id2 + tick2 * 19.1);
        float start2 = 0.35 + (1.0 - uSpeedlines * 0.8) * 0.13 + hash11(id2 * 2.3) * 0.08;
        float rad2 = smoothstep(start2, start2 + 0.11, r);
        float thick2 = (0.08 + 0.20 * rnd2) * rad2;
        float line2 = (1.0 - smoothstep(thick2 * 0.25, thick2 + 0.02, loc2)) * step(0.44, rnd2);

        float sp = clamp((line1 * 0.8 + line2 * 0.55) * rimGate * uSpeedlines, 0.0, 1.0);
        vec3 spCol = mix(vec3(1.0), clamp(uThemeColor, 0.0, 1.0), 0.32);
        vec3 lineCol = mix(spCol, vec3(1.0), smoothstep(0.55, 0.95, sp) * 0.65);
        outc += lineCol * sp * 0.85;
        outc += clamp(uThemeColor, 0.0, 1.0) * smoothstep(0.42, 0.72, r) * rimGate * uSpeedlines * 0.12;
      }
    }

    // 4c. subtle 90s film finish + dynamic film grain on overall frame
    if (uRetro90s > 0.01) {
      float outLuma = dot(outc, vec3(0.299, 0.587, 0.114));
      vec3 globalTint = vec3(0.018, 0.008, -0.010) * smoothstep(0.35, 0.95, outLuma)
                      + vec3(-0.008, 0.002, 0.018) * (1.0 - smoothstep(0.05, 0.50, outLuma));
      outc = clamp(outc + globalTint * uRetro90s, 0.0, 1.0);

      float grainTick = floor(uTime * 24.0);
      vec2 grainCoord = floor(vUv * uRes * 0.75) + vec2(grainTick * 19.31, grainTick * 43.17);
      float grain = hash21(grainCoord) - 0.5;
      float grainWeight = mix(0.046, 0.022, smoothstep(0.2, 0.9, outLuma));
      outc += grain * grainWeight * uRetro90s;
    }

    // 5. white flash
    outc += vec3(uFlash);
    gl_FragColor = vec4(clamp(outc, 0.0, 1.0), 1.0);
  }
`;
