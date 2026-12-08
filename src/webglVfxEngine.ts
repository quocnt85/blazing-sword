import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GestureFrame, HandPoint, RobeastEvent, SummonStyle, SwordEvent, ThemeConfig, Vec2 } from './types';
import {
  BLADE_FRAG,
  COMMON_VERT,
  COMPOSITE_FRAG,
  COMPOSITE_VERT,
  FLARE_FRAG,
  PLASMA_FIRE_FRAG,
  SHOCK_FRAG,
  SLASH_FRAG,
  STARBURST_FRAG,
  TRAIL_FRAG,
} from './shaders';
import { RibbonBatch, glowBlending, makeRibbonMaterial } from './vfx/ribbons';
import { SparkSystem } from './vfx/particles';
import { LionRig, buildMechaLion, loadLionGltfIntoRig } from './vfx/lion';
import { RobeastSystem } from './vfx/robeast';

const TRAIL_BUF = 64;
const TRAIL_OUT = 64;
const TRAIL_LIFE = 0.22;
const SHOCK_POOL = 8;
const SLASH_POOL = 6;
const LIGHTNING_SEGS = 140;
const BLADE_GROW = 0.45;
const FORM_COOL = 0.9;
const DISMISS_TIME = 0.45;
/** model units of the hilt/lion artwork that span wrist -> middle MCP (one refScale) */
const MODEL_PALM = 52;

interface TrailSample {
  ix: number; iy: number; iz: number;
  tx: number; ty: number; tz: number;
  age: number;
}

interface ShockwaveSlot {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  life: number;
  maxLife: number;
  radius: number;
  active: boolean;
}

interface SlashSlot {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  age: number;
  maxLife: number;
  headClock: number;
  isUltimate: boolean;
  active: boolean;
}

interface PendingShock {
  delay: number;
  x: number;
  y: number;
  radius: number;
  color: THREE.Color;
  life: number;
  thick: number;
  alpha: number;
}

interface SwordPose {
  valid: boolean;
  hx: number; hy: number;
  tx: number; ty: number;
  length: number;
  ref: number;
  x: THREE.Vector3;
  y: THREE.Vector3;
  z: THREE.Vector3;
  q: THREE.Quaternion;
}

interface LionTrackState {
  init: boolean;
  jaw: number;
  dirX: number;
  dirY: number;
  dirZ: number;
}

const num = (v: unknown, d: number): number => (typeof v === 'number' && isFinite(v) ? v : d);
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOut3 = (t: number): number => 1 - Math.pow(1 - clamp01(t), 3);
const expo = (dt: number, rate: number): number => 1 - Math.exp(-dt * rate);

function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class WebGLVfxEngine {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private compositePass: ShaderPass;
  private cu: Record<string, THREE.IUniform>;
  private camZ = 800;

  private width = window.innerWidth;
  private height = window.innerHeight;
  private time = 0;
  private realTime = 0;
  private reducedMotion = false;

  // video
  private video: HTMLVideoElement | null = null;
  private videoTex: THREE.VideoTexture | null = null;
  private blankTex: THREE.DataTexture;

  // settings
  private cinematic = false;
  private lionsEnabled = true;

  // screen juice (real time) and sequences (sim time)
  private shake = 0;
  private flash = 0;
  private chroma = 0;
  private speedlines = 0;
  private hitStop = 0;
  private readyPulse = 0;
  private darkCur = 0;
  private vignCur = 0;
  private lightK = 0;
  private centerK = 0;
  private lightColor = new THREE.Color();
  private streamMix = 0;

  private fizzleT = -1;
  private fizzleLevel = 0;
  private fizzleX = 0;
  private fizzleY = 0;
  private lastChargeLevel = 0;

  private formClock = 99;
  private formSeen = false;
  private formBurstDone = true;
  private reveal = 0;
  private heat = 0;
  private dismissing = false;
  private dismissClock = 0;
  private prevWielding = false;

  // theme cache
  private themeId = '';
  private themeKey = '';
  private parallelK = 0;
  private retro90s = 0;
  private cCore = new THREE.Color();
  private cMid = new THREE.Color();
  private cOuter = new THREE.Color();
  private cStream = new THREE.Color();
  private cAccent = new THREE.Color();
  private cLight = new THREE.Color();
  private cLightning = new THREE.Color();

  // scratch
  private v1 = new THREE.Vector3();
  private v2 = new THREE.Vector3();
  private v3 = new THREE.Vector3();
  private v4 = new THREE.Vector3();
  private qa = new THREE.Quaternion();
  private mA = new THREE.Matrix4();
  private cA = new THREE.Color();
  private cB = new THREE.Color();
  private livePose: SwordPose = this.makePose();
  private cachedPose: SwordPose = this.makePose();
  private handX = new THREE.Vector3();
  private handY = new THREE.Vector3();
  private handZ = new THREE.Vector3();

  // glow meshes
  private starburstMat: THREE.ShaderMaterial;
  private starburstMesh: THREE.Mesh;
  private streamMat: THREE.ShaderMaterial;
  private streamMesh: THREE.Mesh;
  private tipFlareMat: THREE.ShaderMaterial;
  private tipFlareMesh: THREE.Mesh;
  private hiltFlareMat: THREE.ShaderMaterial;
  private hiltFlareMesh: THREE.Mesh;

  // sword
  private swordGroup = new THREE.Group();
  private hiltRoot = new THREE.Group();
  private voltronHilt: THREE.Group;
  private hesmanHilt: THREE.Group;
  private voltronGuard!: THREE.Mesh;
  private voltronTrim!: THREE.Mesh;
  private voltronWings: THREE.Mesh[] = [];
  private voltronParallelFins: THREE.Mesh[] = [];
  private voltronGemMat!: THREE.MeshBasicMaterial;
  private hesmanGemMat!: THREE.MeshBasicMaterial;
  private hesmanGemBase = new THREE.Color(4.5, 0.32, 0.6);
  private bladeVoltronGeo: THREE.BufferGeometry;
  private bladeHesmanGeo: THREE.BufferGeometry;
  private bladeSolid: THREE.Mesh;
  private bladeSolidMat: THREE.MeshStandardMaterial;
  private bladeGlow: THREE.Mesh;
  private bladeMat: THREE.ShaderMaterial;
  private energyLight: THREE.PointLight;

  // lions
  private redLion: LionRig;
  private greenLion: LionRig;
  private smoothLionScale = 0;
  private redLionState: LionTrackState = { init: false, jaw: 0, dirX: 0, dirY: 1, dirZ: 0 };
  private greenLionState: LionTrackState = { init: false, jaw: 0, dirX: 0, dirY: 1, dirZ: 0 };

  // particles / ribbons
  private sparkBatch: RibbonBatch;
  private sparkMat: THREE.ShaderMaterial;
  private sparks: SparkSystem;
  private boltBatch: RibbonBatch;
  private boltMat: THREE.ShaderMaterial;
  private boltSeed = 1;
  private boltTimer = 0;

  // trail
  private trailBuf: TrailSample[] = [];
  private trailHead = 0;
  private trailCount = 0;
  private trailGeo: THREE.BufferGeometry;
  private trailPos: Float32Array;
  private trailUv: Float32Array;
  private trailMat: THREE.ShaderMaterial;
  private trailMesh: THREE.Mesh;
  private trailK = 0;
  private trailTmp = new Float32Array(7 * 4);
  private lastTrailAngle = 0;
  private lastTrailHx = 0;
  private lastTrailHy = 0;
  private lastTrailTotal = 0;
  private lastTrailInnerFrac = 0.5;
  private lastTrailZ = 0;
  private hasLastTrail = false;

  private shocks: ShockwaveSlot[] = [];
  private slashes: SlashSlot[] = [];
  private pendingShocks: PendingShock[] = [];
  private tipWavePending = false;

  // ultimate screen-splitting plasma pillar & cross glow
  private ultBeamMat: THREE.ShaderMaterial;
  private ultBeamMesh: THREE.Mesh;
  private ultBeamActive = false;
  private ultBeamAge = 0;
  private ultBeamLife = 0.9;
  private ultBeamBaseWidth = 100;
  private crossGlowActive = false;
  private crossGlowAge = 0;
  private crossGlowX = 0;
  private crossGlowY = 0;

  // robeast mini-game
  private robeasts: RobeastSystem;
  private robeastEnabled = false;
  private robeastOnEvent: ((ev: RobeastEvent) => void) | undefined;
  private prevTipScreen: Vec2 | null = null;
  private prevHiltScreen: Vec2 | null = null;
  private frameSlashKind: 'NONE' | 'HEAVY' | 'ULTIMATE' = 'NONE';

  // finger occlusion mask
  private maskCanvas: HTMLCanvasElement;
  private maskCtx: CanvasRenderingContext2D | null;
  private maskTex: THREE.CanvasTexture;
  private maskWasOn = false;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.autoClear = true;

    try {
      this.reducedMotion = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    } catch {
      this.reducedMotion = false;
    }

    this.camera = new THREE.PerspectiveCamera(45, this.width / this.height, 1, 5000);
    this.camera.up.set(0, 1, 0);

    // image based lighting so metal reads as metal
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.45;
    pmrem.dispose();

    this.scene.add(new THREE.AmbientLight(0x8a9ac0, 0.5));
    const key = new THREE.DirectionalLight(0xffffff, 1.3);
    key.position.set(-200, 300, 500);
    this.scene.add(key);
    // decay 0: physical inverse-square made the old hilt light useless at pixel units
    this.energyLight = new THREE.PointLight(0xffaa44, 0, 800, 0);
    this.scene.add(this.energyLight);

    // HDR VFX buffer with transparent background (avoid MSAA+HalfFloat WebGL2 blit flicker)
    const rt = new THREE.WebGLRenderTarget(this.width, this.height, {
      type: THREE.HalfFloatType,
      samples: 0,
    });
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(this.width, this.height), 0.2, 0.3, 1.0);
    // bloom must add light only, never alpha, or the video would darken around glows
    const bm = this.bloomPass.blendMaterial;
    bm.blending = THREE.CustomBlending;
    bm.blendEquation = THREE.AddEquation;
    bm.blendSrc = THREE.OneFactor;
    bm.blendDst = THREE.OneFactor;
    bm.blendEquationAlpha = THREE.AddEquation;
    bm.blendSrcAlpha = THREE.ZeroFactor;
    bm.blendDstAlpha = THREE.OneFactor;
    this.composer.addPass(this.bloomPass);

    // finger mask
    this.maskCanvas = document.createElement('canvas');
    this.maskCanvas.width = 64;
    this.maskCanvas.height = 64;
    this.maskCtx = this.maskCanvas.getContext('2d');
    this.maskTex = new THREE.CanvasTexture(this.maskCanvas);
    this.maskTex.minFilter = THREE.LinearFilter;
    this.maskTex.magFilter = THREE.LinearFilter;
    this.maskTex.generateMipmaps = false;

    this.blankTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    this.blankTex.needsUpdate = true;

    this.cu = {
      tDiffuse: { value: null },
      tVideo: { value: this.blankTex },
      tMask: { value: this.maskTex },
      uRes: { value: new THREE.Vector2(this.width, this.height) },
      uVideoScale: { value: new THREE.Vector2(1, 1) },
      uHasVideo: { value: 0 },
      uMaskOn: { value: 0 },
      uShake: { value: new THREE.Vector2() },
      uChroma: { value: 0 },
      uFlash: { value: 0 },
      uDarken: { value: 0 },
      uVignette: { value: 0 },
      uLightColor: { value: new THREE.Color() },
      uHilt: { value: new THREE.Vector2() },
      uTip: { value: new THREE.Vector2() },
      uLineK: { value: 0 },
      uLineR: { value: 100 },
      uCenter: { value: new THREE.Vector2() },
      uCenterK: { value: 0 },
      uCenterR: { value: 100 },
      uExposure: { value: 1.15 },
      uTime: { value: 0 },
      uSpeedlines: { value: 0 },
      uThemeColor: { value: new THREE.Color('#ffbe44') },
      uRetro90s: { value: 0 },
    };
    this.compositePass = new ShaderPass(
      new THREE.ShaderMaterial({
        uniforms: this.cu,
        vertexShader: COMPOSITE_VERT,
        fragmentShader: COMPOSITE_FRAG,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.composer.addPass(this.compositePass);

    // ---- glow meshes ----
    const glow = (frag: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial => {
      const m = new THREE.ShaderMaterial({ vertexShader: COMMON_VERT, fragmentShader: frag, side: THREE.DoubleSide, uniforms });
      glowBlending(m);
      return m;
    };
    const plane = new THREE.PlaneGeometry(1, 1);

    this.starburstMat = glow(STARBURST_FRAG, {
      uTime: { value: 0 },
      uCoreColor: { value: new THREE.Color('#ffffff') },
      uRayColor: { value: new THREE.Color('#ffcf6b') },
      uOuterColor: { value: new THREE.Color('#ff5500') },
      uIntensity: { value: 1 },
    });
    this.starburstMesh = new THREE.Mesh(plane, this.starburstMat);
    this.starburstMesh.renderOrder = 20;
    this.starburstMesh.visible = false;
    this.scene.add(this.starburstMesh);

    this.streamMat = glow(PLASMA_FIRE_FRAG, {
      uTime: { value: 0 },
      uCoreColor: { value: new THREE.Color('#ffffff') },
      uMidColor: { value: new THREE.Color('#ff94d2') },
      uOuterColor: { value: new THREE.Color('#ff4500') },
      uIntensity: { value: 1.4 },
      uTaper: { value: 0 },
      uTurbulence: { value: 0.65 },
    });
    const streamGeo = new THREE.PlaneGeometry(1, 1, 24, 1);
    streamGeo.translate(0.5, 0, 0);
    this.streamMesh = new THREE.Mesh(streamGeo, this.streamMat);
    this.streamMesh.renderOrder = 21;
    this.streamMesh.visible = false;
    this.scene.add(this.streamMesh);

    const flareU = (): Record<string, THREE.IUniform> => ({
      uTime: { value: 0 },
      uTint: { value: new THREE.Color('#ffcf6b') },
      uIntensity: { value: 1.2 },
    });
    this.tipFlareMat = glow(FLARE_FRAG, flareU());
    this.tipFlareMesh = new THREE.Mesh(plane, this.tipFlareMat);
    this.tipFlareMesh.renderOrder = 30;
    this.tipFlareMesh.visible = false;
    this.scene.add(this.tipFlareMesh);
    this.hiltFlareMat = glow(FLARE_FRAG, flareU());
    this.hiltFlareMesh = new THREE.Mesh(plane, this.hiltFlareMat);
    this.hiltFlareMesh.renderOrder = 30;
    this.hiltFlareMesh.visible = false;
    this.scene.add(this.hiltFlareMesh);

    // ---- sword ----
    this.swordGroup.visible = false;
    this.scene.add(this.swordGroup);
    this.swordGroup.add(this.hiltRoot);
    this.voltronHilt = this.buildVoltronHilt();
    this.hesmanHilt = this.buildHesmanHilt();
    this.hesmanHilt.visible = false;
    this.hiltRoot.add(this.voltronHilt, this.hesmanHilt);

    this.bladeSolidMat = new THREE.MeshStandardMaterial({
      color: 0x8d9bb0,
      emissive: 0xff9a33,
      emissiveIntensity: 1,
      metalness: 0.9,
      roughness: 0.22,
      flatShading: true,
    });
    this.bladeVoltronGeo = this.buildBladeGeo([
      [0.0, 0.37], [0.05, 0.5], [0.87, 0.5], [1.0, 0.0],
    ]);
    this.bladeHesmanGeo = this.buildBladeGeo([
      [0.0, 0.35], [0.06, 0.5], [0.78, 0.46], [1.0, 0.0],
    ]);
    this.bladeSolid = new THREE.Mesh(this.bladeVoltronGeo, this.bladeSolidMat);
    this.swordGroup.add(this.bladeSolid);

    this.bladeMat = glow(BLADE_FRAG, {
      uTime: { value: 0 },
      uCoreColor: { value: new THREE.Color('#ffffff') },
      uMidColor: { value: new THREE.Color('#ffcf6b') },
      uOuterColor: { value: new THREE.Color('#ff5500') },
      uIntensity: { value: 1.2 },
      uHeat: { value: 0 },
      uBladeFrac: { value: 0.34 },
      uFlicker: { value: 1 },
      uSlimTip: { value: 0 },
    });
    const bladeGlowGeo = new THREE.PlaneGeometry(1, 1);
    bladeGlowGeo.translate(0.5, 0, 0);
    this.bladeGlow = new THREE.Mesh(bladeGlowGeo, this.bladeMat);
    this.bladeGlow.renderOrder = 25;
    this.swordGroup.add(this.bladeGlow);

    // ---- lions ----
    this.redLion = buildMechaLion(0xd8201a, 0xf2b432, new THREE.Color(1.9, 1.2, 0.08));
    this.greenLion = buildMechaLion(0x1aa34a, 0xf2b432, new THREE.Color(1.6, 1.9, 0.1));
    this.redLion.root.visible = false;
    this.greenLion.root.visible = false;
    this.scene.add(this.redLion.root, this.greenLion.root);
    // Load custom glTF/GLB lion heads when present in public/models/, silently keeping fallback otherwise
    void loadLionGltfIntoRig(this.redLion, ['/models/red-lion.glb', '/models/lion.glb'], 0xd8201a);
    void loadLionGltfIntoRig(this.greenLion, ['/models/green-lion.glb', '/models/lion.glb'], 0x1aa34a);

    // ---- sparks and lightning as thick ribbons ----
    this.sparkMat = makeRibbonMaterial(2.6);
    this.sparkBatch = new RibbonBatch(700, this.sparkMat);
    this.sparkBatch.mesh.renderOrder = 28;
    this.scene.add(this.sparkBatch.mesh);
    this.sparks = new SparkSystem(this.sparkBatch);

    this.boltMat = makeRibbonMaterial(2.4);
    this.boltBatch = new RibbonBatch(LIGHTNING_SEGS, this.boltMat);
    this.boltBatch.mesh.renderOrder = 29;
    this.scene.add(this.boltBatch.mesh);

    // ---- slash trail ----
    for (let i = 0; i < TRAIL_BUF; i++) {
      this.trailBuf.push({ ix: 0, iy: 0, iz: 0, tx: 0, ty: 0, tz: 0, age: 0 });
    }
    this.trailPos = new Float32Array(TRAIL_OUT * 2 * 3);
    this.trailUv = new Float32Array(TRAIL_OUT * 2 * 2);
    const tIdx: number[] = [];
    for (let i = 0; i < TRAIL_OUT - 1; i++) {
      const a = i * 2;
      tIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.trailGeo = new THREE.BufferGeometry();
    const tp = new THREE.BufferAttribute(this.trailPos, 3);
    const tu = new THREE.BufferAttribute(this.trailUv, 2);
    tp.setUsage(THREE.DynamicDrawUsage);
    tu.setUsage(THREE.DynamicDrawUsage);
    this.trailGeo.setAttribute('position', tp);
    this.trailGeo.setAttribute('uv', tu);
    this.trailGeo.setIndex(tIdx);
    this.trailMat = glow(TRAIL_FRAG, {
      uPrimary: { value: new THREE.Color('#ffcf6b') },
      uSecondary: { value: new THREE.Color('#ff4500') },
      uOpacity: { value: 1 },
    });
    this.trailMesh = new THREE.Mesh(this.trailGeo, this.trailMat);
    this.trailMesh.frustumCulled = false;
    this.trailMesh.renderOrder = 15;
    this.trailMesh.visible = false;
    this.scene.add(this.trailMesh);

    // ---- shockwave and slash-mark pools (preallocated, no per-event allocation) ----
    for (let i = 0; i < SHOCK_POOL; i++) {
      const mat = glow(SHOCK_FRAG, {
        uProgress: { value: 0 },
        uAlpha: { value: 1 },
        uThick: { value: 0.1 },
        uColor: { value: new THREE.Color('#ffffff') },
      });
      const mesh = new THREE.Mesh(plane, mat);
      mesh.renderOrder = 32;
      mesh.visible = false;
      this.scene.add(mesh);
      this.shocks.push({ mesh, mat, life: 0, maxLife: 1, radius: 100, active: false });
    }
    for (let i = 0; i < SLASH_POOL; i++) {
      const mat = glow(SLASH_FRAG, {
        uProgress: { value: 0 },
        uHead: { value: 0 },
        uPower: { value: 1 },
        uHold: { value: 0 },
        uCoreColor: { value: new THREE.Color('#ffffff') },
        uMidColor: { value: new THREE.Color('#ffcf6b') },
        uOuterColor: { value: new THREE.Color('#ff5500') },
      });
      const mesh = new THREE.Mesh(plane, mat);
      mesh.renderOrder = 31;
      mesh.visible = false;
      this.scene.add(mesh);
      this.slashes.push({ mesh, mat, age: 0, maxLife: 0.6, headClock: 0, isUltimate: false, active: false });
    }

    // ---- ultimate screen-splitting plasma pillar ----
    this.ultBeamMat = glow(PLASMA_FIRE_FRAG, {
      uTime: { value: 0 },
      uCoreColor: { value: new THREE.Color('#ffffff') },
      uMidColor: { value: new THREE.Color('#ffcf6b') },
      uOuterColor: { value: new THREE.Color('#ff5500') },
      uIntensity: { value: 1.8 },
      uTaper: { value: 0.15 },
      uTurbulence: { value: 0.9 },
    });
    const ultBeamGeo = new THREE.PlaneGeometry(1, 1, 32, 1);
    this.ultBeamMesh = new THREE.Mesh(ultBeamGeo, this.ultBeamMat);
    this.ultBeamMesh.renderOrder = 30;
    this.ultBeamMesh.visible = false;
    this.scene.add(this.ultBeamMesh);

    // ---- robeast mini-game ----
    this.robeasts = new RobeastSystem();
    this.scene.add(this.robeasts.group);

    this.resize(window.innerWidth, window.innerHeight);
  }

  // ------------------------------------------------------------------ public API

  public setVideo(video: HTMLVideoElement): void {
    this.video = video;
    if (this.videoTex) this.videoTex.dispose();
    const tex = new THREE.VideoTexture(video);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    this.videoTex = tex;
    this.cu.tVideo.value = tex;
  }

  public setCinematic(enabled: boolean): void {
    this.cinematic = enabled;
  }

  public setLionsEnabled(enabled: boolean): void {
    this.lionsEnabled = enabled;
    if (!enabled) {
      this.redLion.root.visible = false;
      this.greenLion.root.visible = false;
      this.redLionState.init = false;
      this.greenLionState.init = false;
      this.smoothLionScale = 0;
    }
  }

  public setRobeastMode(enabled: boolean, onEvent?: (ev: RobeastEvent) => void): void {
    const wasEnabled = this.robeastEnabled;
    this.robeastEnabled = enabled;
    this.robeastOnEvent = enabled ? onEvent : undefined;
    if (!enabled) {
      this.robeasts.setVisible(false);
      this.robeasts.reset();
      this.prevTipScreen = null;
      this.prevHiltScreen = null;
    } else if (!wasEnabled) {
      this.robeasts.reset();
      this.prevTipScreen = null;
      this.prevHiltScreen = null;
    }
  }

  public resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(this.width, this.height, false);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(this.width, this.height);

    this.camera.aspect = this.width / this.height;
    const fovRad = (this.camera.fov * Math.PI) / 180;
    this.camZ = (this.height * 0.5) / Math.tan(fovRad * 0.5);
    this.camera.position.set(this.width * 0.5, this.height * 0.5, this.camZ);
    this.camera.lookAt(this.width * 0.5, this.height * 0.5, 0);
    this.camera.updateProjectionMatrix();

    (this.cu.uRes.value as THREE.Vector2).set(this.width, this.height);

    // quarter-resolution finger mask
    this.maskCanvas.width = Math.max(16, Math.ceil(this.width / 4));
    this.maskCanvas.height = Math.max(16, Math.ceil(this.height / 4));
    this.maskTex.dispose();
  }

  public triggerEvent(event: SwordEvent, frame: GestureFrame, theme: ThemeConfig): void {
    this.syncTheme(theme, frame.summonStyle);
    const ref = this.refOf(frame);
    const k = ref / 65;
    const hilt = this.worldPt(frame.hiltPos, this.width * 0.5, this.height * 0.5);
    const tip = this.worldPt(frame.tipPos, hilt.x + ref, hilt.y);
    const ctr = this.worldPt(frame.center, hilt.x, hilt.y);
    const motion = this.reducedMotion ? 0.25 : 1;

    switch (event) {
      case 'CHARGE_START':
        this.sparks.burst(ctr.x, ctr.y, 40, 520 * k, { width: 3 * k, life: 0.55, grav: ref * 4 });
        this.spawnShockwave(ctr.x, ctr.y, ref * 5, this.cStream, 0.45, 0.12, 0.6);
        break;
      case 'CHARGE_READY':
        this.readyPulse = 1;
        this.flash = Math.max(this.flash, 0.15 * motion);
        this.sparks.burst(ctr.x, ctr.y, 70, 760 * k, { width: 3.4 * k, life: 0.6, grav: ref * 3 });
        this.spawnShockwave(ctr.x, ctr.y, ref * 4.5, this.cStream, 0.4, 0.06, 0.45);
        break;
      case 'CHARGE_FIZZLE':
        this.fizzleT = 0;
        this.fizzleLevel = this.lastChargeLevel;
        this.fizzleX = ctr.x;
        this.fizzleY = ctr.y;
        this.sparks.burst(ctr.x, ctr.y, 24, 260 * k, { width: 2.4 * k, life: 0.7, grav: ref * 14, drag: 2.5 });
        break;
      case 'DRAW_START':
        this.sparks.burst(ctr.x, ctr.y, 36, 640 * k, { width: 3 * k, life: 0.5, grav: ref * 2 });
        this.shake = Math.max(this.shake, 4 * k * motion);
        break;
      case 'READY_LOCKED':
        this.flash = Math.max(this.flash, 0.25 * motion);
        this.shake = Math.max(this.shake, 14 * k * motion);
        this.sparks.burst(hilt.x, hilt.y, 55, 780 * k, { width: 3.4 * k, life: 0.65, grav: ref * 5 });
        this.sparks.burst(tip.x, tip.y, 55, 780 * k, { width: 3.4 * k, life: 0.65, grav: ref * 5 });
        this.spawnShockwave(hilt.x, hilt.y, ref * 5.5, this.cMid, 0.45, 0.05, 0.6);
        break;
      case 'SWORD_FORMED':
        this.hitStop = Math.max(this.hitStop, 0.08);
        this.formClock = 0;
        this.formSeen = true;
        this.formBurstDone = false;
        this.dismissing = false;
        this.reveal = 0;
        this.heat = 1;
        this.flash = Math.max(this.flash, 0.25 * motion);
        this.trailCount = 0;
        this.hasLastTrail = false;
        break;
      case 'SLASH_HEAVY': {
        const power = clamp01(((frame.slash ? num(frame.slash.power, 1) : 1) - 1)) + 1;
        this.hitStop = Math.max(this.hitStop, 0.06);
        this.chroma = Math.max(this.chroma, 1 * motion);
        this.shake = Math.max(this.shake, (8 + power * 6) * k * motion);
        this.flash = Math.max(this.flash, 0.12 * power * motion);
        this.speedlines = Math.max(this.speedlines, (0.78 + 0.12 * (power - 1)) * (this.reducedMotion ? 0.3 : 1));
        if (this.frameSlashKind === 'NONE') this.frameSlashKind = 'HEAVY';
        const s = frame.slash;
        const from = s ? this.worldPt(s.from, tip.x, tip.y) : tip;
        const to = s ? this.worldPt(s.to, tip.x, tip.y) : tip;
        let dx = to.x - from.x;
        let dy = to.y - from.y;
        if (Math.hypot(dx, dy) < 20 && s && s.dir && Math.hypot(num(s.dir.x, 0), num(s.dir.y, 0)) > 0.1) {
          dx = num(s.dir.x, 0);
          dy = -num(s.dir.y, 0);
        }
        const dl = Math.hypot(dx, dy) || 1;
        dx /= dl;
        dy /= dl;
        this.spawnSlashMark(from.x, from.y, to.x, to.y, dx, dy, power, ref, false);
        this.spawnShockwave(to.x, to.y, ref * 4 * (0.8 + 0.3 * power), this.cMid, 0.4, 0.05, 0.6);
        this.sparks.burst(to.x, to.y, 50, 900 * k, {
          width: 3.4 * k, life: 0.6, grav: ref * 6, dirX: dx, dirY: dy, spread: 0.9,
        });
        break;
      }
      case 'ULTIMATE_READY':
        this.readyPulse = 1;
        this.flash = Math.max(this.flash, 0.28 * motion);
        this.shake = Math.max(this.shake, 10 * k * motion);
        this.spawnShockwave(hilt.x, hilt.y, ref * 4.5, this.cCore, 0.42, 0.06, 0.72);
        this.spawnShockwave(tip.x, tip.y, ref * 5.2, this.cMid, 0.45, 0.06, 0.78);
        this.sparks.burst(hilt.x, hilt.y, 28, 620 * k, { width: 3 * k, life: 0.5, grav: ref * 3 });
        this.sparks.burst(tip.x, tip.y, 36, 720 * k, { width: 3.2 * k, life: 0.5, grav: ref * 3 });
        break;
      case 'ULTIMATE_SLASH':
        this.triggerDirectionalUltimate(frame, hilt, tip, ref, k, motion, {
          hitStop: 0.12,
          shake: 34,
          chroma: 2.2,
          flash: 0.45,
          preferDir: false,
          defaultDx: 0,
          defaultDy: -1,
          slashPower: 2.2,
          slashWidthMul: 1,
          slashLife: 0.9,
          beamWidthMul: 1,
          beamLife: 0.9,
          beamTaper: 0.15,
          shockDelay: 0.16,
          outerShockRadiusMul: 0.58,
          sparkSpeed: 1250,
          spanMul: Math.min(this.width, this.height) * 0.65,
          spread: 1.3,
        });
        break;
      case 'ULTIMATE_HORIZONTAL':
        this.triggerDirectionalUltimate(frame, hilt, tip, ref, k, motion, {
          hitStop: 0.10,
          shake: 32,
          chroma: 2.2,
          flash: 0.40,
          preferDir: true,
          defaultDx: tip.x >= hilt.x ? 1 : -1,
          defaultDy: 0,
          slashPower: 2.4,
          slashWidthMul: 1.45,
          slashLife: 0.95,
          beamWidthMul: 1.42,
          beamLife: 0.95,
          beamTaper: 0.06,
          shockDelay: 0.14,
          outerShockRadiusMul: 0.62,
          sparkSpeed: 1280,
          spanMul: Math.max(this.width, this.height) * 0.72,
          spread: 1.15,
        });
        break;
      case 'ULTIMATE_CROSS': {
        this.hitStop = Math.max(this.hitStop, 0.12);
        this.speedlines = Math.max(this.speedlines, this.reducedMotion ? 0.35 : 1);
        this.shake = Math.max(this.shake, 36 * k * motion);
        this.chroma = Math.max(this.chroma, 2.4 * motion);
        this.flash = Math.max(this.flash, 0.5 * motion);
        this.heat = 1;
        this.frameSlashKind = 'ULTIMATE';
        this.ultBeamActive = false;
        this.ultBeamMesh.visible = false;

        const cx = this.width * 0.5;
        const cy = this.height * 0.5;
        const diag = Math.hypot(this.width, this.height) * 1.45;
        const deg42 = (42 * Math.PI) / 180;
        const dx1 = Math.cos(deg42);
        const dy1 = Math.sin(deg42);
        const dx2 = Math.cos(-deg42);
        const dy2 = Math.sin(-deg42);

        this.spawnSlashMark(
          cx - dx1 * diag * 0.5,
          cy - dy1 * diag * 0.5,
          cx + dx1 * diag * 0.5,
          cy + dy1 * diag * 0.5,
          dx1,
          dy1,
          2.45,
          ref,
          true,
          { widthMul: 1.2, maxLife: 1.18, headClock: 0.04, hold: 0.6, z: 29 }
        );
        this.spawnSlashMark(
          cx - dx2 * diag * 0.5,
          cy - dy2 * diag * 0.5,
          cx + dx2 * diag * 0.5,
          cy + dy2 * diag * 0.5,
          dx2,
          dy2,
          2.45,
          ref,
          true,
          { widthMul: 1.2, maxLife: 1.18, headClock: -0.04, hold: 0.6, z: 29.5 }
        );

        this.crossGlowActive = true;
        this.crossGlowAge = 0;
        this.crossGlowX = cx;
        this.crossGlowY = cy;

        const maxDim = Math.max(this.width, this.height);
        this.spawnShockwave(cx, cy, maxDim * 0.40, this.cCore, 0.48, 0.085, 0.9);
        this.pendingShocks.push({
          delay: 0.1,
          x: cx,
          y: cy,
          radius: maxDim * 0.62,
          color: this.cMid.clone(),
          life: 0.58,
          thick: 0.065,
          alpha: 0.85,
        });

        this.sparks.burst(cx, cy, 140, 1380 * k, {
          width: 4.5 * k, life: 0.84, grav: ref * 4,
        });
        const armSpan = Math.min(this.width, this.height) * 0.58;
        for (const sgn of [-1, 1]) {
          this.sparks.burst(cx + dx1 * sgn * armSpan * 0.5, cy + dy1 * sgn * armSpan * 0.5, 22, 920 * k, {
            width: 3.5 * k, life: 0.68, grav: ref * 4, dirX: dx1 * sgn, dirY: dy1 * sgn, spread: 1.0,
          });
          this.sparks.burst(cx + dx2 * sgn * armSpan * 0.5, cy + dy2 * sgn * armSpan * 0.5, 22, 920 * k, {
            width: 3.5 * k, life: 0.68, grav: ref * 4, dirX: dx2 * sgn, dirY: dy2 * sgn, spread: 1.0,
          });
        }
        break;
      }
      case 'DISMISSED':
        if (this.cachedPose.valid || this.livePose.valid) {
          this.dismissing = true;
          this.dismissClock = 0;
          this.reveal = Math.max(this.reveal, 0.05);
          this.sparks.burst(tip.x, tip.y, 30, 380 * k, { width: 2.6 * k, life: 0.7, grav: ref * 8 });
        }
        this.trailCount = 0;
        this.hasLastTrail = false;
        break;
      default:
        break;
    }
  }

  public updateAndRender(dt: number, frame: GestureFrame, theme: ThemeConfig): void {
    dt = Math.min(Math.max(num(dt, 1 / 60), 0), 0.1);
    this.syncTheme(theme, frame.summonStyle);

    const retroTarget = theme.comicMode ? 1 : 0;
    this.retro90s += (retroTarget - this.retro90s) * expo(dt, 6);
    if (this.retro90s < 0.002 && retroTarget === 0) this.retro90s = 0;
    if (this.retro90s > 0.998 && retroTarget === 1) this.retro90s = 1;

    // hit-stop freezes the VFX simulation clock only; the video texture keeps updating
    let sdt = dt;
    if (this.hitStop > 0) {
      this.hitStop -= dt;
      sdt = 0;
    }
    this.time += sdt;
    this.realTime += dt;

    const W = this.width;
    const H = this.height;
    const ref = this.refOf(frame);
    const k = ref / 65;
    const u = ref / MODEL_PALM;
    const motion = this.reducedMotion ? 0.25 : 1;
    const state = frame.state;
    const rawSwing = num(frame.swingNorm, 0);
    const swingN = clamp01(rawSwing / 1.2);
    const dismissP = clamp01(num(frame.dismissProgress, 0));

    const hilt = this.worldPt(frame.hiltPos, W * 0.5, H * 0.5);
    const tip = this.worldPt(frame.tipPos, hilt.x + ref * 4, hilt.y);
    const ctr = this.worldPt(frame.center, hilt.x, hilt.y);

    // real-time juice decay
    this.shake *= Math.exp(-dt * 6);
    if (this.shake < 0.15) this.shake = 0;
    this.flash *= Math.exp(-dt * 8);
    this.chroma *= Math.exp(-dt * 7);
    this.readyPulse *= Math.exp(-dt * 4.5);
    this.speedlines *= Math.exp(-dt * 5.5);
    if (this.speedlines < 0.004) this.speedlines = 0;

    // deferred consecutive shockwaves (real time)
    for (let i = this.pendingShocks.length - 1; i >= 0; i--) {
      const ps = this.pendingShocks[i];
      ps.delay -= dt;
      if (ps.delay <= 0) {
        this.spawnShockwave(ps.x, ps.y, ps.radius, ps.color, ps.life, ps.thick, ps.alpha);
        this.pendingShocks.splice(i, 1);
      }
    }

    // formation clock (sim time)
    const wielding = state === 'WIELDING';
    const ultReady = wielding && !!frame.ultimateReady;
    const ultCharge = wielding ? (ultReady ? 1 : clamp01(num(frame.ultimateCharge, 0))) : 0;
    if (wielding && rawSwing > 0.7) {
      const swingTarget = clamp01((rawSwing - 0.7) / 0.75) * 0.78 * (this.reducedMotion ? 0.3 : 1);
      if (swingTarget > this.speedlines) {
        this.speedlines += (swingTarget - this.speedlines) * expo(dt, 14);
      }
    }
    if (wielding && !this.prevWielding && !this.formSeen) {
      // joined mid-state (demo/frozen frame): derive the animation from stateTime
      this.formClock = Math.max(0, num(frame.stateTime, 99));
      this.formSeen = true;
      this.formBurstDone = true;
      this.tipWavePending = false;
    }
    if (wielding) this.dismissing = false;
    if (!wielding && !this.dismissing) {
      this.formSeen = false;
      this.formClock = 99;
      this.reveal = 0;
    }
    this.prevWielding = wielding;
    if (wielding || this.dismissing) this.formClock += sdt;

    // ---------------- sword pose ----------------
    if (wielding) {
      this.fillPose(this.livePose, frame, hilt, tip, ref);
      this.copyPose(this.cachedPose, this.livePose);
    }
    const swordLive = wielding || this.dismissing;
    const pose = wielding ? this.livePose : this.cachedPose;
    if (swordLive && !pose.valid) this.dismissing = false;

    // reveal / heat
    if (wielding) {
      this.reveal = easeOut3(this.formClock / BLADE_GROW);
      this.heat = clamp01(1 - (this.formClock - 0.1) / (FORM_COOL - 0.1));
      if (!this.formBurstDone && this.formClock >= BLADE_GROW - 0.02) {
        this.formBurstDone = true;
        this.flash = Math.max(this.flash, 0.35 * motion);
        this.shake = Math.max(this.shake, 26 * k * motion);
        this.chroma = Math.max(this.chroma, 0.6 * motion);
        this.spawnShockwave(pose.hx, pose.hy, ref * 6, this.cMid, 0.5, 0.05, 0.7);
        this.tipWavePending = true;
        const along = (t: number) => this.bladePoint(pose, t, this.v4);
        for (let i = 0; i < 6; i++) {
          const p = along(i / 5);
          this.sparks.burst(p.x, p.y, 16, 760 * k, { width: 3.2 * k, life: 0.7, grav: ref * 5 });
        }
        this.sparks.burst(pose.hx, pose.hy, 60, 900 * k, { width: 3.6 * k, life: 0.7, grav: ref * 5 });
      }
      if (this.tipWavePending && this.formClock >= BLADE_GROW + 0.12) {
        this.tipWavePending = false;
        const p = this.bladePoint(pose, 1, this.v4);
        this.spawnShockwave(p.x, p.y, ref * 4.5, this.cMid, 0.45, 0.05, 0.6);
        this.sparks.burst(p.x, p.y, 40, 820 * k, { width: 3.2 * k, life: 0.6, grav: ref * 5 });
      }
    } else if (this.dismissing) {
      this.dismissClock += sdt;
      const p = clamp01(this.dismissClock / DISMISS_TIME);
      this.reveal = 1 - p * p;
      this.heat = 0.25 * (1 - p);
      const tp = this.bladePoint(pose, this.reveal, this.v4);
      const tx = tp.x;
      const ty = tp.y;
      this.sparks.emit('ember', 200, sdt, () =>
        this.sparks.burst(tx, ty, 1, 260 * k, { width: 2.6 * k, life: 0.6, grav: ref * 9, drag: 2.5 })
      );
      if (this.dismissClock >= DISMISS_TIME) {
        this.dismissing = false;
        this.reveal = 0;
        this.formSeen = false;
        this.formClock = 99;
      }
    }

    // ---------------- reset per-frame visibility ----------------
    this.starburstMesh.visible = false;
    this.streamMesh.visible = false;
    this.tipFlareMesh.visible = false;
    this.hiltFlareMesh.visible = false;
    this.swordGroup.visible = false;
    this.boltBatch.begin();
    this.stepBolts(sdt);

    let lightLineK = 0;
    let lightA = hilt;
    let lightB = tip;
    let centerK = 0;
    let centerR = ref * 6;
    let lightMix = 0; // 0 = theme plasma, 1 = stream color
    const cpos = { x: ctr.x, y: ctr.y };
    const ePos = this.v3;
    let eInt = 0;
    ePos.set(ctr.x, ctr.y, ref * 2);

    const t = this.time;
    this.starburstMat.uniforms.uTime.value = t;
    this.streamMat.uniforms.uTime.value = t;
    this.bladeMat.uniforms.uTime.value = t;
    this.tipFlareMat.uniforms.uTime.value = t;
    this.hiltFlareMat.uniforms.uTime.value = t;

    // ---------------- CHARGING: starburst + inward particles + hand arc ----------------
    if (state === 'CHARGING') {
      const ch = clamp01(num(frame.chargeProgress, 0));
      this.lastChargeLevel = ch;
      const size = ref * (2.2 + 5.0 * easeOut3(ch)) * (1 + 0.1 * this.readyPulse);
      this.showStarburst(ctr.x, ctr.y, size, 0.5 + 0.3 * ch + this.readyPulse * 0.3);
      this.sparks.emit('attract', 50 + 170 * ch, sdt, () =>
        this.sparks.spawnAttracted(ctr.x, ctr.y, ref * (2.4 + 3.5 * ch), 0.42, Math.max(2.2, ref * 0.05))
      );
      this.sparks.emit('chargeSpark', 20 + 40 * ch, sdt, () =>
        this.sparks.burst(ctr.x, ctr.y, 1, 300 * k, { width: 2.6 * k, life: 0.45, ambient: true, grav: ref * 3 })
      );
      const l = this.handPalm(frame.leftHand);
      const r = this.handPalm(frame.rightHand);
      if (l && r) this.addBolt(l.x, H - l.y, 8, r.x, H - r.y, 8, ref * 0.3, ref * 0.07, 0.9);
      centerK = 0.25 + 0.9 * ch + this.readyPulse * 0.8;
      centerR = ref * (5 + ch * 4);
      lightMix = 1;
      ePos.set(ctr.x, ctr.y, ref * 2.5);
      eInt = 4 + 12 * ch + this.readyPulse * 10;
    }
    if (state === 'CHARGING') this.fizzleT = -1;
    if (this.fizzleT >= 0) {
      this.fizzleT += sdt;
      const p = this.fizzleT / 0.4;
      if (p >= 1) {
        this.fizzleT = -1;
      } else {
        const size = ref * (2.2 + 5.0 * easeOut3(this.fizzleLevel)) * (1 - easeOut3(p)) * (0.85 + 0.3 * Math.sin(t * 60));
        this.showStarburst(this.fizzleX, this.fizzleY, Math.max(size, 1), (0.8 + 0.4 * this.fizzleLevel) * (1 - p) * (1 - p));
        centerK = 0.5 * (1 - p);
        ePos.set(this.fizzleX, this.fizzleY, ref * 2);
        eInt = 4 * (1 - p);
        lightMix = 1;
        cpos.x = this.fizzleX;
        cpos.y = this.fizzleY;
      }
    }

    if (this.crossGlowActive) {
      this.crossGlowAge += sdt;
      const crossLife = 1.18;
      if (this.crossGlowAge >= crossLife) {
        this.crossGlowActive = false;
      } else {
        const cp = this.crossGlowAge / crossLife;
        const cf = cp < 0.55 ? 1 : Math.pow(Math.max(0, 1 - (cp - 0.55) / 0.45), 1.4);
        if (state !== 'CHARGING' && this.fizzleT < 0) {
          const size = ref * (6.8 + 1.2 * Math.sin(this.realTime * 22)) * (0.7 + 0.3 * cf);
          this.showStarburst(this.crossGlowX, this.crossGlowY, size, 1.35 * cf);
        }
        centerK = Math.max(centerK, 1.35 * cf);
        centerR = Math.max(centerR, ref * 8.5);
        cpos.x = this.crossGlowX;
        cpos.y = this.crossGlowY;
        eInt = Math.max(eInt, 14 * cf);
      }
    }

    // ---------------- DRAWING / READY_LOCK: plasma stream ----------------
    if (state === 'DRAWING' || state === 'READY_LOCK') {
      const locked = state === 'READY_LOCK';
      const dx = tip.x - hilt.x;
      const dy = tip.y - hilt.y;
      const len = Math.hypot(dx, dy);
      const dr = clamp01(num(frame.drawProgress, 0));
      this.streamMix += ((locked ? 1 : 0) - this.streamMix) * expo(dt, 8);
      if (len > ref * 0.25) {
        this.streamMesh.visible = true;
        this.streamMesh.position.set(hilt.x, hilt.y, 0);
        this.streamMesh.rotation.z = Math.atan2(dy, dx);
        const thick = ref * (locked ? 0.8 : 0.6 + 0.35 * dr);
        this.streamMesh.scale.set(len, thick, 1);
        this.streamMat.uniforms.uIntensity.value = locked ? 0.8 : 0.85 + dr * 0.2;
        this.streamMat.uniforms.uTaper.value = locked ? 0.35 : 0;
        (this.streamMat.uniforms.uMidColor.value as THREE.Color).copy(this.cStream).lerp(this.cMid, this.streamMix);
        (this.streamMat.uniforms.uOuterColor.value as THREE.Color).copy(this.cOuter);

        const fs = ref * (locked ? 3.6 : 2.2 + dr * 1.1);
        this.showFlare(this.hiltFlareMesh, this.hiltFlareMat, hilt.x, hilt.y, 5, fs, 0.95, this.cOuter);
    // Tip star flare disabled per user request
    this.tipFlareMesh.visible = false;
        this.addBolt(hilt.x, hilt.y, 6, tip.x, tip.y, 6, ref * (locked ? 0.55 : 0.4), ref * 0.07, 0.85);
        this.sparks.emit('end', locked ? 70 : 45, sdt, () => {
          this.sparks.burst(hilt.x, hilt.y, 1, 420 * k, { width: 2.6 * k, life: 0.45, ambient: true, grav: ref * 4 });
          this.sparks.burst(tip.x, tip.y, 1, 420 * k, { width: 2.6 * k, life: 0.45, ambient: true, grav: ref * 4 });
        });
        this.sparks.emit('stream', 40, sdt, () => {
          const f = Math.random();
          this.sparks.burst(hilt.x + dx * f, hilt.y + dy * f, 1, 220 * k, { width: 2.4 * k, life: 0.4, ambient: true, grav: ref * 3 });
        });
      }
      lightLineK = (locked ? 0.55 : 0.3 + 0.3 * dr) * (len > ref * 0.25 ? 1 : 0);
      lightMix = 1 - this.streamMix * 0.6;
      ePos.set(hilt.x, hilt.y, ref * 2.5);
      eInt = locked ? 10 : 5 + 4 * dr;
    }

    // ---------------- sword (forming, wielding, dismissing) ----------------
    let showBlade = false;
    if (swordLive && pose.valid) {
      showBlade = true;
      this.updateSword(frame, pose, ref, u, swingN, dismissP, ultCharge, ultReady, sdt, dt);
      lightLineK = this.reveal * (0.55 + 0.9 * this.heat + 0.5 * swingN + ultCharge * (ultReady ? 0.6 : 0.38)) * (1 - dismissP * 0.5);
      lightA = { x: pose.hx, y: pose.hy };
      const tp = this.bladePoint(pose, this.reveal, this.v4);
      lightB = { x: tp.x, y: tp.y };
      ePos.set(pose.hx, pose.hy, ref * 2.2);
      eInt = 6 + 10 * this.heat + 4 * swingN + ultCharge * (ultReady ? 10 : 6);
      lightMix = 0;
      this.hiltTrailUpdate(pose, sdt, swingN);
    } else {
      this.trailCount = 0;
      this.hasLastTrail = false;
      this.trailMesh.visible = false;
    }

    // ---------------- lions ----------------
    this.updateLions(frame, state, showBlade ? pose : null, ref, dt);

    // ---------------- robeast mini-game ----------------
    if (this.robeastEnabled && wielding) {
      const hits = this.robeasts.update({
        sdt,
        width: W,
        height: H,
        refScale: ref,
        wielding: true,
        frame,
        prevTipScreen: this.prevTipScreen,
        prevHiltScreen: this.prevHiltScreen,
        forceHeavy: this.frameSlashKind === 'HEAVY' || this.frameSlashKind === 'ULTIMATE',
        forceUltimate: this.frameSlashKind === 'ULTIMATE',
        onEvent: this.robeastOnEvent,
      });
      for (const h of hits) {
        this.hitStop = Math.max(this.hitStop, 0.05);
        const sparkCount = h.broken ? (h.isBoss ? 80 : 44) : 28;
        const sparkSpeed = (h.isBoss ? 1050 : 760) * k;
        this.sparks.burst(h.x, h.y, sparkCount, sparkSpeed, {
          width: (h.isBoss ? 3.8 : 3.2) * k,
          life: 0.62,
          grav: ref * 6,
        });
        this.spawnShockwave(
          h.x,
          h.y,
          ref * (h.isBoss && h.broken ? 6.5 : 3.4),
          h.broken ? this.cCore : this.cMid,
          0.4,
          0.06,
          0.68
        );
        this.shake = Math.max(this.shake, (h.broken ? (h.isBoss ? 22 : 11) : 7) * k * motion);
        this.flash = Math.max(this.flash, (h.broken ? (h.isBoss ? 0.3 : 0.14) : 0.08) * motion);
      }
      this.prevTipScreen = { x: num(frame.tipPos?.x, tip.x), y: num(frame.tipPos?.y, H - tip.y) };
      this.prevHiltScreen = { x: num(frame.hiltPos?.x, hilt.x), y: num(frame.hiltPos?.y, H - hilt.y) };
    } else {
      this.robeasts.setVisible(false);
      this.prevTipScreen = null;
      this.prevHiltScreen = null;
    }
    this.frameSlashKind = 'NONE';

    // ---------------- sparks, bolts, shockwaves, slash marks, ultimate pillar ----------------
    this.sparks.update(sdt, k);
    this.boltBatch.end();
    this.updateShockwaves(sdt);
    this.updateSlashMarks(sdt, dt);
    this.updateUltimateBeam(sdt);

    // energy light
    this.energyLight.position.copy(ePos);
    this.energyLight.distance = ref * 16;
    this.energyLight.color.copy(lightMix > 0.5 ? this.cStream : this.cMid);
    this.energyLight.intensity += (eInt * 0.07 - this.energyLight.intensity) * expo(dt, 14);

    // ---------------- finger occlusion mask ----------------
    const maskActive = !this.lionsEnabled && showBlade && this.updateMask(frame, ref);
    if (maskActive !== this.maskWasOn) {
      this.cu.uMaskOn.value = maskActive ? 1 : 0;
      this.maskWasOn = maskActive;
    }

    // ---------------- composite uniforms ----------------
    const hasVideo = !!this.video && this.video.readyState >= 2 && this.video.videoWidth > 0;
    this.cu.uHasVideo.value = hasVideo ? 1 : 0;
    if (hasVideo && this.video) {
      const va = this.video.videoWidth / Math.max(1, this.video.videoHeight);
      const sa = W / H;
      (this.cu.uVideoScale.value as THREE.Vector2).set(va > sa ? sa / va : 1, va > sa ? 1 : va / sa);
    }

    const shakeAmp = this.shake;
    (this.cu.uShake.value as THREE.Vector2).set(
      shakeAmp > 0 ? ((Math.random() - 0.5) * 2 * shakeAmp) / W : 0,
      shakeAmp > 0 ? ((Math.random() - 0.5) * 2 * shakeAmp) / H : 0
    );
    this.cu.uChroma.value = this.chroma * 0.012 * motion;
    this.cu.uFlash.value = Math.min(0.6, this.flash * 0.5);

    let darkT = this.cinematic ? 0.4 : 0;
    if (state === 'CHARGING' || state === 'DRAWING') darkT += 0.22 * clamp01(num(frame.chargeProgress, 0) + (state === 'DRAWING' ? 1 : 0));
    if (wielding && this.formClock < FORM_COOL) darkT += 0.25 * (1 - this.formClock / FORM_COOL);
    if (ultCharge > 0) darkT += ultCharge * (ultReady ? 0.36 : 0.26);
    this.darkCur += (Math.min(darkT, 0.78) - this.darkCur) * expo(dt, 5);
    let vignT = this.cinematic ? 0.55 : 0.08;
    if (ultCharge > 0) vignT = Math.max(vignT, 0.2 + 0.36 * ultCharge);
    this.vignCur += (Math.min(vignT, 0.75) - this.vignCur) * expo(dt, 5);
    this.cu.uDarken.value = this.darkCur;
    this.cu.uVignette.value = this.vignCur;
    this.cu.uTime.value = this.realTime;
    this.cu.uSpeedlines.value = clamp01(this.speedlines);
    (this.cu.uThemeColor.value as THREE.Color).copy(this.cMid);
    this.cu.uRetro90s.value = this.retro90s;

    this.lightK += (lightLineK - this.lightK) * expo(dt, 14);
    this.centerK += (centerK - this.centerK) * expo(dt, 14);
    this.cLight.copy(this.cMid).lerp(this.cStream, lightMix).lerp(this.cCore, this.heat * 0.4 * (swordLive ? 1 : 0));
    (this.cu.uLightColor.value as THREE.Color).copy(this.cLight);
    (this.cu.uHilt.value as THREE.Vector2).set(lightA.x, lightA.y);
    (this.cu.uTip.value as THREE.Vector2).set(lightB.x, lightB.y);
    this.cu.uLineK.value = this.lightK * 0.22;
    this.cu.uLineR.value = ref * 2.6;
    (this.cu.uCenter.value as THREE.Vector2).set(cpos.x, cpos.y);
    this.cu.uCenterK.value = this.centerK * 0.22;
    this.cu.uCenterR.value = centerR;

    this.composer.render();
  }

  // ------------------------------------------------------------------ helpers

  private makePose(): SwordPose {
    return {
      valid: false, hx: 0, hy: 0, tx: 0, ty: 0, length: 0, ref: 60,
      x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1),
      q: new THREE.Quaternion(),
    };
  }

  private copyPose(dst: SwordPose, src: SwordPose): void {
    dst.valid = src.valid;
    dst.hx = src.hx; dst.hy = src.hy; dst.tx = src.tx; dst.ty = src.ty;
    dst.length = src.length; dst.ref = src.ref;
    dst.x.copy(src.x); dst.y.copy(src.y); dst.z.copy(src.z); dst.q.copy(src.q);
  }

  private refOf(frame: GestureFrame): number {
    const r = num(frame.refScale, 0);
    return r > 8 ? r : 0.09 * Math.min(this.width, this.height);
  }

  /** screen px (Y down) -> world px (Y up), tolerant of missing fields */
  private worldPt(p: { x: number; y: number } | null | undefined, dx: number, dy: number): { x: number; y: number } {
    if (!p) return { x: dx, y: dy };
    return { x: num(p.x, dx), y: this.height - num(p.y, this.height - dy) };
  }

  private handPalm(h: HandPoint | null | undefined): { x: number; y: number } | null {
    if (!h || !h.palmCenter) return null;
    return { x: num(h.palmCenter.x, 0), y: num(h.palmCenter.y, 0) };
  }

  private syncTheme(theme: ThemeConfig, summonStyle?: SummonStyle): void {
    const isHesman = theme.id === 'hesman';
    const style: SummonStyle = summonStyle === 'parallel' ? 'parallel' : 'kiss';
    const nextKey = isHesman ? 'hesman' : `voltron:${style}`;
    if (nextKey === this.themeKey) return;
    this.themeId = theme.id;
    this.themeKey = nextKey;

    this.cCore.set(theme.coreColor);
    this.cMid.set(theme.innerPlasma);
    this.cOuter.set(theme.outerGlow);
    this.cStream.set(theme.streamPlasma);
    this.cAccent.set(theme.accentSpark);
    this.cLightning.set(theme.lightningColor);

    const isParallel = !isHesman && style === 'parallel';
    if (isParallel) {
      // Legendary Greatsword: brighter white-gold core + radiant gold-cyan plasma aura
      this.cCore.setRGB(1.42, 1.36, 1.15);
      this.cMid.setRGB(1.32, 0.94, 0.24);
      this.cOuter.setRGB(0.32, 1.15, 1.42);
      this.cAccent.setRGB(1.15, 0.85, 0.25);
    } else if (isHesman) {
      // Hesman Light Sword: pure radiant white-cyan core + crisp blue-cyan aura + golden lightning
      this.cCore.setRGB(1.22, 1.42, 1.52);
      this.cMid.set('#14dcff');
      this.cOuter.set('#0066ff');
      this.cLightning.set('#ffe64d');
    }

    this.voltronHilt.visible = !isHesman;
    this.hesmanHilt.visible = isHesman;
    const targetGeo = isHesman ? this.bladeHesmanGeo : this.bladeVoltronGeo;
    if (this.bladeSolid.geometry !== targetGeo) {
      this.bladeSolid.geometry = targetGeo;
    }
    this.bladeSolidMat.color.setHex(isHesman ? 0xdff5ff : isParallel ? 0xa4b6cc : 0x8d9bb0);
    this.bladeMat.uniforms.uSlimTip.value = isHesman ? 1 : 0;

    if (this.voltronGemMat) {
      this.voltronGemMat.color.setRGB(
        isParallel ? 1.2 : 0.5,
        isParallel ? 3.4 : 2.4,
        isParallel ? 4.2 : 3.0
      );
    }
    if (!this.prevWielding) {
      this.parallelK = isParallel ? 1 : 0;
      this.applyVoltronHiltStyle(this.parallelK);
    }

    (this.sparkMat.uniforms.uColor.value as THREE.Color).copy(this.cAccent);
    (this.boltMat.uniforms.uColor.value as THREE.Color).copy(this.cLightning);
    (this.boltMat.uniforms.uHotColor.value as THREE.Color).set(isHesman ? '#fff2a6' : '#ffffff');
    (this.starburstMat.uniforms.uCoreColor.value as THREE.Color).copy(this.cCore);
    (this.starburstMat.uniforms.uRayColor.value as THREE.Color).copy(this.cMid);
    (this.starburstMat.uniforms.uOuterColor.value as THREE.Color).copy(this.cOuter);
    (this.streamMat.uniforms.uCoreColor.value as THREE.Color).copy(this.cCore);
    (this.bladeMat.uniforms.uCoreColor.value as THREE.Color).copy(this.cCore);
    (this.bladeMat.uniforms.uMidColor.value as THREE.Color).copy(this.cMid);
    (this.bladeMat.uniforms.uOuterColor.value as THREE.Color).copy(this.cOuter);
    (this.tipFlareMat.uniforms.uTint.value as THREE.Color).copy(this.cMid);
    (this.hiltFlareMat.uniforms.uTint.value as THREE.Color).copy(this.cOuter);
    (this.trailMat.uniforms.uPrimary.value as THREE.Color).copy(this.cMid);
    (this.trailMat.uniforms.uSecondary.value as THREE.Color).copy(this.cOuter);
    (this.ultBeamMat.uniforms.uCoreColor.value as THREE.Color).copy(this.cCore);
    (this.ultBeamMat.uniforms.uMidColor.value as THREE.Color).copy(this.cMid);
    (this.ultBeamMat.uniforms.uOuterColor.value as THREE.Color).copy(this.cOuter);
    for (const s of this.slashes) {
      (s.mat.uniforms.uCoreColor.value as THREE.Color).copy(this.cCore);
      (s.mat.uniforms.uMidColor.value as THREE.Color).copy(this.cMid);
      (s.mat.uniforms.uOuterColor.value as THREE.Color).copy(this.cOuter);
    }
  }

  private showStarburst(x: number, y: number, size: number, intensity: number): void {
    this.starburstMesh.visible = true;
    this.starburstMesh.position.set(x, y, 0);
    this.starburstMesh.scale.set(size, size, 1);
    this.starburstMat.uniforms.uIntensity.value = intensity;
  }

  private showFlare(
    mesh: THREE.Mesh, mat: THREE.ShaderMaterial,
    x: number, y: number, z: number, size: number, intensity: number, tint: THREE.Color
  ): void {
    mesh.visible = true;
    mesh.position.set(x, y, z);
    mesh.scale.set(size, size, 1);
    mat.uniforms.uIntensity.value = intensity;
    (mat.uniforms.uTint.value as THREE.Color).copy(tint);
  }

  /** world-space point on the blade axis at normalized t (0 = hilt, 1 = tip) */
  private bladePoint(p: SwordPose, t: number, out: THREE.Vector3): THREE.Vector3 {
    const f = Math.hypot(p.x.x, p.x.y);
    const total = p.length / Math.max(0.4, f);
    return out.set(p.hx + p.x.x * total * t, p.hy + p.x.y * total * t, p.x.z * total * t);
  }

  /** Orthonormal sword basis: +X full 3D blade direction (can point toward camera), +Z biased toward camera. */
  private fillPose(p: SwordPose, frame: GestureFrame, hilt: { x: number; y: number }, tip: { x: number; y: number }, ref: number): void {
    let dx = tip.x - hilt.x;
    let dy = tip.y - hilt.y;
    let l = Math.hypot(dx, dy);
    if (l < 1) {
      const a = num(frame.angle, 0);
      dx = Math.cos(a);
      dy = -Math.sin(a);
      l = 1;
    }
    const d3 = frame.dir3D;
    if (d3) {
      const m = Math.min(1, Math.max(0.05, Math.hypot(num(d3.x, 1), num(d3.y, 0))));
      // Full 3D Z depth (boosted slightly so pointing/slashing toward camera reads clearly)
      const zc = clamp(num(d3.z, 0) * 1.35, -0.96, 0.96);
      p.x.set((dx / l) * m, (dy / l) * m, zc);
    } else {
      p.x.set(dx / l, dy / l, 0);
    }
    if (p.x.lengthSq() < 1e-6 || !Number.isFinite(p.x.x + p.x.y + p.x.z)) {
      p.x.set(1, 0, 0);
    } else {
      p.x.normalize();
    }

    // preferred: broad face toward camera (with safe fallback when blade points straight at camera)
    this.v1.set(0, 0, 1).addScaledVector(p.x, -p.x.z);
    if (this.v1.lengthSq() < 1e-4) {
      this.v1.set(0, 1, 0).addScaledVector(p.x, -p.x.y);
      if (this.v1.lengthSq() < 1e-4) this.v1.set(1, 0, 0);
    }
    this.v1.normalize();
    // wrist roll from up3D blended in
    const u3 = frame.up3D;
    if (u3) {
      this.v2.set(num(u3.x, 0), -num(u3.y, 0), num(u3.z, 1));
      this.v2.crossVectors(p.x, this.v2);
      if (this.v2.lengthSq() > 1e-4) {
        this.v2.normalize();
        if (this.v2.dot(this.v1) < 0) this.v2.negate();
        this.v1.multiplyScalar(0.65).addScaledVector(this.v2, 0.35);
      }
    }
    this.v1.addScaledVector(p.x, -this.v1.dot(p.x));
    if (this.v1.lengthSq() < 1e-5) {
      this.v1.set(0, 1, 0).addScaledVector(p.x, -p.x.y);
    }
    this.v1.normalize();
    p.z.copy(this.v1);
    p.y.crossVectors(p.z, p.x);
    if (p.y.lengthSq() < 1e-5) p.y.set(0, 1, 0);
    else p.y.normalize();
    this.mA.makeBasis(p.x, p.y, p.z);
    p.q.setFromRotationMatrix(this.mA);
    if (!Number.isFinite(p.q.x + p.q.y + p.q.z + p.q.w)) p.q.identity();
    p.hx = hilt.x; p.hy = hilt.y; p.tx = tip.x; p.ty = tip.y;
    p.length = Math.max(num(frame.length, l), ref * 2);
    p.ref = ref;
    p.valid = true;
  }

  private updateSword(
    frame: GestureFrame, pose: SwordPose, ref: number, u: number,
    swingN: number, dismissP: number, ultCharge: number, ultReady: boolean, sdt: number, dt: number
  ): void {
    const g = this.swordGroup;
    g.visible = true;
    g.position.set(pose.hx, pose.hy, 0);
    g.quaternion.copy(pose.q);

    const isHesman = this.themeId === 'hesman';
    const isParallel = !isHesman && frame.summonStyle === 'parallel';
    this.parallelK += ((isParallel ? 1 : 0) - this.parallelK) * expo(dt, 14);
    if (!isHesman) this.applyVoltronHiltStyle(this.parallelK);

    // Lion bites across the hilt perpendicularly, so hilt sits directly at the hand/mouth
    const hiltOff = 0;
    const bladeStart = 36 * u;
    const f = Math.hypot(pose.x.x, pose.x.y);
    const total = pose.length / Math.max(0.4, f);
    const bladeLen = Math.max(total * 0.5, total - bladeStart);
    const widthMul = isHesman ? 0.72 : 1 + 0.22 * this.parallelK;
    const W = Math.max(pose.length * 0.1, 16) * widthMul;
    const T = W * (isHesman ? 0.2 : 0.22);
    const rev = this.reveal;
    const ultGlow = ultReady ? 0.85 + 0.15 * Math.sin(this.time * 10) : ultCharge;

    const pop = 0.55 + 0.45 * easeOut3(this.formClock / 0.18);
    this.hiltRoot.scale.set(
      u * pop * (1 + 0.1 * this.parallelK),
      u * pop * (1 + 0.14 * this.parallelK),
      u * pop
    );
    this.hiltRoot.position.set(hiltOff, 0, 0);
    if (isHesman && this.hesmanGemMat) {
      const gemPulse = 1 + 0.18 * Math.sin(this.time * 7) + 0.35 * ultCharge;
      this.hesmanGemMat.color.copy(this.hesmanGemBase).multiplyScalar(gemPulse);
    }

    const flick = 1 - dismissP * (0.3 + 0.35 * Math.sin(this.time * 42)) + 0.05 * Math.sin(this.time * 31);
    this.bladeSolid.position.set(bladeStart, 0, 0);
    this.bladeSolid.scale.set(Math.max(bladeLen * rev, 0.01), W, T);
    const hotCol = this.cA.copy(this.cMid).lerp(this.cCore, Math.min(1, (isHesman ? 0.4 : 0) + this.heat + ultCharge * 0.65));
    this.bladeSolidMat.emissive.copy(hotCol);
    this.bladeSolidMat.emissiveIntensity =
      (0.35 + this.heat * 1.2 + swingN * 0.4 + ultGlow * 1.35) * flick * (isParallel ? 1.15 : 1);

    // aura plane rotated about the blade axis so it always faces the camera
    this.v1.set(this.camera.position.x - pose.hx, this.camera.position.y - pose.hy, this.camera.position.z);
    this.qa.copy(pose.q).invert();
    this.v1.applyQuaternion(this.qa);
    this.bladeGlow.rotation.set(Math.atan2(-this.v1.y, this.v1.z), 0, 0);
    this.bladeGlow.position.set(bladeStart, 0, 0);
    const frac = isHesman ? 0.31 : 0.34;
    this.bladeGlow.scale.set(Math.max(bladeLen * rev, 0.01), W / frac, 1);
    const bu = this.bladeMat.uniforms;
    bu.uHeat.value = Math.min(1, this.heat + ultCharge * 0.55);
    bu.uBladeFrac.value = frac;
    bu.uFlicker.value = flick;
    bu.uIntensity.value = (0.5 + this.heat * 0.35 + swingN * 0.2 + ultGlow * 0.55) * (isParallel ? 1.18 : 1);

    // Tip star flare disabled per user request; keep tip coordinates for sparks/light
    const reach = (bladeStart + bladeLen * rev) / total;
    const tipX = pose.hx + pose.x.x * total * reach;
    const tipY = pose.hy + pose.x.y * total * reach;
    this.tipFlareMesh.visible = false;
    const gx = pose.hx + pose.x.x * bladeStart;
    const gy = pose.hy + pose.x.y * bladeStart;
    this.showFlare(
      this.hiltFlareMesh,
      this.hiltFlareMat,
      gx,
      gy,
      30,
      ref * (2.4 + ultGlow * 1.1),
      0.7 + this.heat * 0.6 + ultGlow * 0.55,
      this.cOuter
    );

    // lightning crawling along the blade
    if (rev > 0.3) {
      const chance = 0.5 + swingN * 0.4 + this.heat * 0.4 + ultCharge * 0.45;
      if (isHesman) {
        this.addBolt(gx, gy, 6, tipX, tipY, 6, ref * (0.22 + swingN * 0.2 + ultCharge * 0.22), ref * 0.052, 0.96, 17);
        if ((this.boltSeed & 3) / 3 < chance + 0.25) {
          this.addBolt(gx, gy, 6, tipX, tipY, 6, ref * (0.28 + swingN * 0.22 + ultCharge * 0.22), ref * 0.044, 0.88, 73);
        }
        if (swingN > 0.2 || this.heat > 0.2 || ultCharge > 0.15 || (this.boltSeed & 1) === 0) {
          const midX = (gx + tipX) * 0.5;
          const midY = (gy + tipY) * 0.5;
          this.addBolt(midX, midY, 6, tipX, tipY, 6, ref * (0.26 + swingN * 0.2), ref * 0.04, 0.82, 139);
        }
      } else if ((this.boltSeed & 3) / 3 < chance) {
        this.addBolt(gx, gy, 6, tipX, tipY, 6, ref * (0.2 + swingN * 0.2 + ultCharge * 0.2), ref * 0.05, 0.9);
      }
    }

    // sparks shed along the blade
    const along = (): { x: number; y: number } => {
      const t = bladeStart / total + Math.random() * (reach - bladeStart / total);
      return { x: pose.hx + pose.x.x * total * t, y: pose.hy + pose.x.y * total * t };
    };
    this.sparks.emit('blade', 14 + 70 * swingN + 80 * this.heat, sdt, () => {
      const p = along();
      this.sparks.burst(p.x, p.y, 1, (200 + swingN * 360) * (ref / 65), {
        width: Math.max(2.2, ref * 0.045), life: 0.5, ambient: true, grav: ref * 7,
      });
    });

    // inward-drawn particles along the blade while charging/holding Ultimate
    if (ultCharge > 0 && rev > 0.3) {
      const rate = (38 + 92 * ultCharge) * (ultReady ? 1.25 : 1);
      this.sparks.emit('ultAttract', rate, sdt, () => {
        const p = along();
        this.sparks.spawnAttracted(
          p.x,
          p.y,
          ref * (1.2 + 1.8 * ultCharge),
          0.34,
          Math.max(2.2, ref * (0.042 + 0.015 * ultCharge))
        );
      });
    }
    void dt;
    void frame;
  }

  private pushTrailSample(
    ix: number, iy: number, iz: number,
    tx: number, ty: number, tz: number,
    age: number
  ): void {
    this.trailHead = (this.trailHead + 1) % TRAIL_BUF;
    const s = this.trailBuf[this.trailHead];
    s.ix = ix;
    s.iy = iy;
    s.iz = iz;
    s.tx = tx;
    s.ty = ty;
    s.tz = tz;
    s.age = age;
    this.trailCount = Math.min(this.trailCount + 1, TRAIL_BUF);
  }

  private hiltTrailUpdate(pose: SwordPose, sdt: number, swingN: number): void {
    // age samples (sim time) and drop expired ones
    for (let i = 0; i < this.trailCount; i++) {
      this.trailBuf[(this.trailHead - i + TRAIL_BUF) % TRAIL_BUF].age += sdt;
    }
    while (this.trailCount > 0 && this.trailBuf[(this.trailHead - this.trailCount + 1 + TRAIL_BUF) % TRAIL_BUF].age > TRAIL_LIFE) {
      this.trailCount--;
    }
    if (this.trailCount === 0) {
      this.hasLastTrail = false;
    }

    if (sdt > 0) {
      if (this.reveal > 0.8 && !this.dismissing) {
        const xyLen = Math.hypot(pose.x.x, pose.x.y);
        const total = pose.length / Math.max(0.4, xyLen);
        const curTotal = xyLen * total;
        const curZ = pose.x.z * total;
        const curTx = pose.hx + pose.x.x * total;
        const curTy = pose.hy + pose.x.y * total;
        const last = this.trailBuf[this.trailHead];
        const moved = this.trailCount === 0 ? 99 : Math.hypot(curTx - last.tx, curTy - last.ty);

        if (moved > 1.5) {
          const curInnerFrac = 0.5 - 0.3 * clamp01(swingN);
          const curAngle = Math.atan2(pose.x.y, pose.x.x);
          let dAngle = curAngle - this.lastTrailAngle;
          while (dAngle > Math.PI) dAngle -= Math.PI * 2;
          while (dAngle < -Math.PI) dAngle += Math.PI * 2;

          if (this.hasLastTrail && Math.abs(dAngle) > 0.14) {
            const steps = Math.min(8, Math.max(2, Math.ceil(Math.abs(dAngle) / 0.10)));
            for (let k = 1; k <= steps; k++) {
              const f = k / steps;
              const hx = this.lastTrailHx + (pose.hx - this.lastTrailHx) * f;
              const hy = this.lastTrailHy + (pose.hy - this.lastTrailHy) * f;
              const tot = this.lastTrailTotal + (curTotal - this.lastTrailTotal) * f;
              const innerFrac = this.lastTrailInnerFrac + (curInnerFrac - this.lastTrailInnerFrac) * f;
              const zTip = this.lastTrailZ + (curZ - this.lastTrailZ) * f;
              const a = this.lastTrailAngle + dAngle * f;
              const ca = Math.cos(a);
              const sa = Math.sin(a);
              this.pushTrailSample(
                hx + ca * tot * innerFrac,
                hy + sa * tot * innerFrac,
                zTip * innerFrac,
                hx + ca * tot,
                hy + sa * tot,
                zTip,
                sdt * (1 - f)
              );
            }
          } else {
            this.pushTrailSample(
              pose.hx + pose.x.x * total * curInnerFrac,
              pose.hy + pose.x.y * total * curInnerFrac,
              curZ * curInnerFrac,
              curTx,
              curTy,
              curZ,
              0
            );
          }

          this.lastTrailAngle = curAngle;
          this.lastTrailHx = pose.hx;
          this.lastTrailHy = pose.hy;
          this.lastTrailTotal = curTotal;
          this.lastTrailInnerFrac = curInnerFrac;
          this.lastTrailZ = curZ;
          this.hasLastTrail = true;
        }
      } else {
        this.hasLastTrail = false;
      }
    }
    const target = clamp01((swingN - 0.12) / 0.4);
    this.trailK += (target - this.trailK) * expo(sdt, 18);
    if (this.trailCount < 2 || this.trailK < 0.02) {
      this.trailMesh.visible = false;
      return;
    }
    this.trailMesh.visible = true;
    this.trailMat.uniforms.uOpacity.value = 0.06 + 0.22 * this.trailK;

    const n = this.trailCount;
    const tmp = this.trailTmp;
    const at = (idx: number, o: number): void => {
      const c = Math.min(Math.max(idx, 0), n - 1);
      const s = this.trailBuf[(this.trailHead - c + TRAIL_BUF) % TRAIL_BUF];
      tmp[o] = s.ix; tmp[o + 1] = s.iy; tmp[o + 2] = s.iz;
      tmp[o + 3] = s.tx; tmp[o + 4] = s.ty; tmp[o + 5] = s.tz;
      tmp[o + 6] = s.age;
    };
    for (let i = 0; i < TRAIL_OUT; i++) {
      const sIdx = (i / (TRAIL_OUT - 1)) * (n - 1);
      const i1 = Math.floor(sIdx);
      const tt = sIdx - i1;
      at(i1 - 1, 0); at(i1, 7); at(i1 + 1, 14); at(i1 + 2, 21);
      const cr = (c: number): number => {
        const p0 = tmp[c], p1 = tmp[7 + c], p2 = tmp[14 + c], p3 = tmp[21 + c];
        return 0.5 * (2 * p1 + (-p0 + p2) * tt + (2 * p0 - 5 * p1 + 4 * p2 - p3) * tt * tt + (-p0 + 3 * p1 - 3 * p2 + p3) * tt * tt * tt);
      };
      const o = i * 6;
      this.trailPos[o] = cr(0); this.trailPos[o + 1] = cr(1); this.trailPos[o + 2] = cr(2);
      this.trailPos[o + 3] = cr(3); this.trailPos[o + 4] = cr(4); this.trailPos[o + 5] = cr(5);
      const age = clamp01((tmp[13] + (tmp[20] - tmp[13]) * tt) / TRAIL_LIFE);
      this.trailUv[i * 4] = 0; this.trailUv[i * 4 + 1] = age;
      this.trailUv[i * 4 + 2] = 1; this.trailUv[i * 4 + 3] = age;
    }
    this.trailGeo.attributes.position.needsUpdate = true;
    this.trailGeo.attributes.uv.needsUpdate = true;
  }

  private stepBolts(sdt: number): void {
    this.boltTimer -= sdt;
    if (this.boltTimer <= 0) {
      this.boltTimer = 1 / 30;
      this.boltSeed = (Math.random() * 0xffffff) | 0;
    }
  }

  /** Jagged bolt with side branches, thickness in px. Shape is stable between seed changes (30 Hz). */
  private addBolt(
    ax: number, ay: number, az: number, bx: number, by: number, bz: number,
    jitter: number, width: number, alpha: number, seedOffset = 0
  ): void {
    const rnd = mulberry(this.boltSeed + seedOffset + ((ax * 7 + ay * 13) | 0));
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const steps = Math.max(8, Math.min(16, Math.round(len / (width * 14 + 14))));
    const w = Math.max(width, 2.5);
    let px = ax;
    let py = ay;
    let pz = az;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const off = i === steps ? 0 : (rnd() - 0.5) * 2 * jitter;
      const x = ax + dx * t + nx * off;
      const y = ay + dy * t + ny * off;
      const z = az + (bz - az) * t;
      this.boltBatch.segment(px, py, pz, x, y, z, w, w, alpha, 1);
      if (i < steps && rnd() < 0.3 && !this.boltBatch.full) {
        const ang = Math.atan2(y - py, x - px) + (rnd() - 0.5) * 1.6;
        const bl = jitter * (0.8 + rnd() * 1.6);
        this.boltBatch.segment(x, y, z, x + Math.cos(ang) * bl, y + Math.sin(ang) * bl, z, w * 0.7, w * 0.25, alpha * 0.8, 1);
      }
      px = x;
      py = y;
      pz = z;
    }
  }

  private spawnShockwave(x: number, y: number, radius: number, col: THREE.Color, life: number, thick: number, alpha: number): void {
    let slot = this.shocks.find((s) => !s.active);
    if (!slot) {
      slot = this.shocks.reduce((a, b) => (a.life < b.life ? a : b));
    }
    slot.active = true;
    slot.life = life;
    slot.maxLife = life;
    slot.radius = radius;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, y, 28);
    slot.mesh.scale.set(radius * 2, radius * 2, 1);
    (slot.mat.uniforms.uColor.value as THREE.Color).copy(col);
    slot.mat.uniforms.uThick.value = thick;
    slot.mat.uniforms.uAlpha.value = alpha;
    slot.mat.uniforms.uProgress.value = 0;
  }

  private updateShockwaves(sdt: number): void {
    for (const s of this.shocks) {
      if (!s.active) continue;
      s.life -= sdt;
      if (s.life <= 0) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }
      s.mat.uniforms.uProgress.value = 1 - s.life / s.maxLife;
    }
  }

  private spawnSlashMark(
    fx: number, fy: number, tx: number, ty: number, dx: number, dy: number, power: number, ref: number,
    isUltimate = false,
    opts?: { maxLife?: number; widthMul?: number; headClock?: number; hold?: number; z?: number }
  ): void {
    const slot = this.slashes.find((s) => !s.active) ?? this.slashes.reduce((a, b) => (a.age > b.age ? a : b));
    const cx = (fx + tx) * 0.5;
    const cy = (fy + ty) * 0.5;
    const diag = Math.hypot(this.width, this.height);
    const length = isUltimate
      ? diag * 1.5
      : Math.min(diag * 0.9, Math.max(Math.hypot(tx - fx, ty - fy) * 1.7, ref * 7));
    const width = (isUltimate ? ref * 2.2 : ref * (0.55 + 0.25 * power)) * (opts?.widthMul ?? 1);
    slot.active = true;
    slot.age = 0;
    slot.maxLife = opts?.maxLife ?? (isUltimate ? 0.9 : 0.6);
    slot.headClock = opts?.headClock ?? (isUltimate ? 0.04 : 0);
    slot.isUltimate = isUltimate;
    slot.mesh.visible = true;
    slot.mesh.position.set(cx, cy, opts?.z ?? (isUltimate ? 29 : 26));
    slot.mesh.rotation.set(0, 0, Math.atan2(dy, dx));
    slot.mesh.scale.set(length, width, 1);
    slot.mat.uniforms.uPower.value = power;
    slot.mat.uniforms.uProgress.value = 0;
    slot.mat.uniforms.uHold.value = opts?.hold ?? 0;
    slot.mat.uniforms.uHead.value = isUltimate ? Math.min(1.2, slot.headClock * 14) : 0;
  }

  private updateSlashMarks(sdt: number, dt: number): void {
    for (const s of this.slashes) {
      if (!s.active) continue;
      s.age += sdt;
      s.headClock += s.isUltimate ? dt : sdt;
      if (s.age >= s.maxLife) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }
      s.mat.uniforms.uProgress.value = s.age / s.maxLife;
      s.mat.uniforms.uHead.value = Math.min(1.2, s.headClock * 14);
    }
  }

  private triggerDirectionalUltimate(
    frame: GestureFrame,
    hilt: { x: number; y: number },
    tip: { x: number; y: number },
    ref: number,
    k: number,
    motion: number,
    cfg: {
      hitStop: number;
      shake: number;
      chroma: number;
      flash: number;
      preferDir: boolean;
      defaultDx: number;
      defaultDy: number;
      slashPower: number;
      slashWidthMul: number;
      slashLife: number;
      beamWidthMul: number;
      beamLife: number;
      beamTaper: number;
      shockDelay: number;
      outerShockRadiusMul: number;
      sparkSpeed: number;
      spanMul: number;
      spread: number;
    }
  ): void {
    this.hitStop = Math.max(this.hitStop, cfg.hitStop);
    this.speedlines = Math.max(this.speedlines, this.reducedMotion ? 0.35 : 1);
    this.shake = Math.max(this.shake, cfg.shake * k * motion);
    this.chroma = Math.max(this.chroma, cfg.chroma * motion);
    this.flash = Math.max(this.flash, cfg.flash * motion);
    this.heat = 1;
    this.frameSlashKind = 'ULTIMATE';
    this.crossGlowActive = false;

    const s = frame.slash;
    const midX = (hilt.x + tip.x) * 0.5;
    const midY = (hilt.y + tip.y) * 0.5;
    const from = s ? this.worldPt(s.from, midX, midY) : hilt;
    const to = s ? this.worldPt(s.to, midX, midY) : tip;

    const hasDir = !!(s && s.dir && Math.hypot(num(s.dir.x, 0), num(s.dir.y, 0)) > 0.1);
    let dx = to.x - from.x;
    let dy = to.y - from.y;
    if ((cfg.preferDir || Math.hypot(dx, dy) < 20) && hasDir && s) {
      dx = num(s.dir.x, cfg.defaultDx);
      dy = -num(s.dir.y, -cfg.defaultDy);
    } else if (Math.hypot(dx, dy) < 20) {
      dx = cfg.defaultDx;
      dy = cfg.defaultDy;
    }
    const dl = Math.hypot(dx, dy) || 1;
    dx /= dl;
    dy /= dl;

    const cx = s ? (from.x + to.x) * 0.5 : this.width * 0.5;
    const cy = s ? (from.y + to.y) * 0.5 : this.height * 0.5;
    const diag = Math.hypot(this.width, this.height) * 1.45;

    this.spawnUltimateBeam(cx, cy, dx, dy, diag, ref, {
      widthMul: cfg.beamWidthMul,
      life: cfg.beamLife,
      taper: cfg.beamTaper,
    });
    this.spawnSlashMark(
      cx - dx * diag * 0.5,
      cy - dy * diag * 0.5,
      cx + dx * diag * 0.5,
      cy + dy * diag * 0.5,
      dx,
      dy,
      cfg.slashPower,
      ref,
      true,
      { widthMul: cfg.slashWidthMul, maxLife: cfg.slashLife }
    );

    const shockCx = s ? to.x : cx;
    const shockCy = s ? to.y : cy;
    const maxDim = Math.max(this.width, this.height);
    this.spawnShockwave(shockCx, shockCy, maxDim * 0.44, this.cCore, 0.5, 0.08, 0.85);
    this.pendingShocks.push({
      delay: cfg.shockDelay,
      x: shockCx,
      y: shockCy,
      radius: maxDim * cfg.outerShockRadiusMul,
      color: this.cMid.clone(),
      life: 0.58,
      thick: 0.06,
      alpha: 0.83,
    });

    this.sparks.burst(shockCx, shockCy, 110, cfg.sparkSpeed * k, {
      width: 4.2 * k, life: 0.78, grav: ref * 5,
    });
    for (let i = -2; i <= 2; i++) {
      const px = cx + dx * (i / 2) * cfg.spanMul;
      const py = cy + dy * (i / 2) * cfg.spanMul;
      this.sparks.burst(px, py, 16, 910 * k, {
        width: 3.4 * k, life: 0.65, grav: ref * 5, dirX: dx, dirY: dy, spread: cfg.spread,
      });
    }
  }

  private spawnUltimateBeam(
    cx: number, cy: number, dx: number, dy: number, diag: number, ref: number,
    opts?: { widthMul?: number; life?: number; taper?: number }
  ): void {
    this.ultBeamActive = true;
    this.ultBeamAge = 0;
    this.ultBeamLife = opts?.life ?? 0.9;
    this.ultBeamBaseWidth = ref * 3.8 * (opts?.widthMul ?? 1);
    this.ultBeamMesh.visible = true;
    this.ultBeamMesh.position.set(cx, cy, 27);
    this.ultBeamMesh.rotation.set(0, 0, Math.atan2(dy, dx));
    this.ultBeamMesh.scale.set(diag * 1.55, this.ultBeamBaseWidth, 1);
    this.ultBeamMat.uniforms.uTime.value = this.realTime;
    this.ultBeamMat.uniforms.uTaper.value = opts?.taper ?? 0.15;
    this.ultBeamMat.uniforms.uIntensity.value = 1.9;
  }

  private updateUltimateBeam(sdt: number): void {
    if (!this.ultBeamActive) return;
    this.ultBeamAge += sdt;
    const life = this.ultBeamLife;
    if (this.ultBeamAge >= life) {
      this.ultBeamActive = false;
      this.ultBeamMesh.visible = false;
      return;
    }
    const p = this.ultBeamAge / life;
    const fade = p < 0.25 ? 1 : Math.pow(Math.max(0, 1 - (p - 0.25) / 0.75), 1.4);
    const expand = 1 + 0.35 * easeOut3(p);
    this.ultBeamMat.uniforms.uTime.value = this.realTime;
    this.ultBeamMat.uniforms.uIntensity.value = 1.9 * fade;
    this.ultBeamMesh.scale.y = this.ultBeamBaseWidth * expand * (1 - 0.35 * p * p);
  }

  /** Draws the sword hand's fingers into a quarter-res canvas; returns whether the mask is usable. */
  private updateMask(frame: GestureFrame, ref: number): boolean {
    const ctx = this.maskCtx;
    const lm = frame.rightHand?.landmarks;
    if (!ctx || !lm || lm.length < 21) return false;
    const mw = this.maskCanvas.width;
    const mh = this.maskCanvas.height;
    const sx = mw / this.width;
    const sy = mh / this.height;
    ctx.clearRect(0, 0, mw, mh);
    ctx.strokeStyle = '#fff';
    ctx.fillStyle = '#fff';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(2, ref * 0.34 * sx);
    const chains = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
    for (const c of chains) {
      ctx.beginPath();
      for (let i = 0; i < c.length; i++) {
        const p = lm[c[i]];
        if (!p) continue;
        const x = num(p.x, 0) * sx;
        const y = num(p.y, 0) * sy;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    this.maskTex.needsUpdate = true;
    return true;
  }

  // ------------------------------------------------------------------ lions

  /**
   * Build a stable 2.5D orthonormal lion basis: snout along +X (forward), top along +Y
   * anchored to screen up (0, 1, 0) via Gram-Schmidt with smooth camera-+Z fallback near vertical
   * so the lion head never flips 180° upside-down when twisting the wrist or gripping.
   */
  private lionUp = new THREE.Vector3();

  private handAxes(forward: THREE.Vector3, upHint?: THREE.Vector3 | null): void {
    this.handX.copy(forward);
    if (this.handX.lengthSq() < 1e-6) this.handX.set(1, 0, 0);
    this.handX.normalize();

    if (upHint && upHint.lengthSq() > 1e-6) {
      this.v1.copy(upHint).normalize();
    } else {
      const ay = Math.abs(this.handX.y);
      const tVert = clamp01((ay - 0.84) / 0.12);
      const kVert = tVert * tVert * (3 - 2 * tVert);
      this.v1.set(0, 1 - kVert, kVert).normalize();
    }

    this.handY.copy(this.v1).addScaledVector(this.handX, -this.handX.dot(this.v1));
    if (this.handY.lengthSq() < 1e-4) {
      this.handY.set(0, 0, 1).addScaledVector(this.handX, -this.handX.z);
    }
    this.handY.normalize();

    this.handZ.crossVectors(this.handX, this.handY).normalize();
    this.handY.crossVectors(this.handZ, this.handX).normalize();
  }

  /**
   * Compute dorsal (back-of-hand) up vector in world Y-up space so the lion's mouth (-Y)
   * faces the palm and the lion's crown (+Y) faces the back of the hand.
   */
  /**
   * Compute the outward palm normal (world Y-up) so when the user faces their palm toward the camera,
   * the lion snout (+X) points straight toward the camera instead of staring at the ceiling.
   */
  private handPalmNormal(
    hand: HandPoint | null, fallbackSide: 'Right' | 'Left', fingerDir: THREE.Vector3, out: THREE.Vector3
  ): THREE.Vector3 | null {
    if (!hand?.indexMcp3D || !hand?.pinkyMcp3D) return null;
    const ax = num(hand.indexMcp3D.x, 0) - num(hand.pinkyMcp3D.x, 0);
    const ay = -(num(hand.indexMcp3D.y, 0) - num(hand.pinkyMcp3D.y, 0));
    const az = num(hand.indexMcp3D.z, 0) - num(hand.pinkyMcp3D.z, 0);
    if (ax * ax + ay * ay + az * az < 1e-6) return null;

    this.v3.set(ax, ay, az).normalize();
    const isLeft = hand.handedness === 'Left' || (hand.handedness !== 'Right' && fallbackSide === 'Left');
    // Right hand (mirrored): fingerDir x (index - pinky) points out of the palm.
    // Left hand (mirrored): (index - pinky) x fingerDir points out of the palm.
    if (isLeft) {
      out.crossVectors(this.v3, fingerDir);
    } else {
      out.crossVectors(fingerDir, this.v3);
    }
    if (out.lengthSq() < 1e-6 || !Number.isFinite(out.x + out.y + out.z)) return null;
    return out.normalize();
  }

  /** Smooth 3D forward direction from wrist -> middleMcp (world Y-up). */
  private smoothHandForward(
    hand: HandPoint, ls: LionTrackState, ref: number, dt: number, out: THREE.Vector3
  ): THREE.Vector3 {
    const wx = num(hand.wrist?.x, 0);
    const wy = num(hand.wrist?.y, 0);
    const mx = num(hand.middleMcp?.x, wx);
    const my = num(hand.middleMcp?.y, wy - 1);
    const dx = mx - wx;
    const dy = -(my - wy);
    const len2D = Math.hypot(dx, dy);
    const minLen2D = Math.max(4, ref * 0.12);

    if (len2D >= minLen2D) {
      const tx = dx / len2D;
      const ty = dy / len2D;
      if (!ls.init) {
        ls.dirX = tx;
        ls.dirY = ty;
      } else {
        const curAng = Math.atan2(ls.dirY, ls.dirX);
        const tgtAng = Math.atan2(ty, tx);
        let diff = tgtAng - curAng;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        const nextAng = curAng + diff * expo(dt, 18);
        ls.dirX = Math.cos(nextAng);
        ls.dirY = Math.sin(nextAng);
      }
    } else if (!ls.init) {
      ls.dirX = 0;
      ls.dirY = 1;
    }

    const w3 = hand.wrist3D;
    const m3 = hand.middleMcp3D;
    const rawZ = w3 && m3
      ? ((num(m3.z, 0) - num(w3.z, 0)) * this.width) / Math.max(16, ref)
      : 0;
    const clampedZ = clamp(rawZ, -0.95, 0.95);
    ls.dirZ = !ls.init ? clampedZ : ls.dirZ + (clampedZ - ls.dirZ) * expo(dt, 14);

    if (!Number.isFinite(ls.dirX + ls.dirY + ls.dirZ)) {
      ls.dirX = 0; ls.dirY = 1; ls.dirZ = 0;
    }
    return out.set(ls.dirX, ls.dirY, ls.dirZ).normalize();
  }

  private updateLion(
    lion: LionRig, ls: LionTrackState, px: number, py: number,
    forward: THREE.Vector3, upHint: THREE.Vector3 | null, scale: number, jawTarget: number, dt: number
  ): void {
    if (!Number.isFinite(px + py + scale) || scale <= 0) return;
    this.handAxes(forward, upHint);
    this.mA.makeBasis(this.handX, this.handY, this.handZ);
    this.qa.setFromRotationMatrix(this.mA);
    if (!Number.isFinite(this.qa.x + this.qa.y + this.qa.z + this.qa.w)) {
      this.qa.identity();
    }

    // Anchor the lion's mouth (local ~x=42, y=-8) directly on the palm / hilt point.
    const mouthX = 42 * scale;
    const mouthY = -8 * scale;
    const rx = px - this.handX.x * mouthX - this.handY.x * mouthY;
    const ry = py - this.handX.y * mouthX - this.handY.y * mouthY;
    const rz = -this.handX.z * mouthX - this.handY.z * mouthY;
    if (!Number.isFinite(rx + ry + rz)) return;

    lion.root.visible = true;
    lion.root.position.set(rx, ry, rz);
    lion.root.scale.setScalar(scale);

    if (!ls.init || !Number.isFinite(lion.root.quaternion.x + lion.root.quaternion.y + lion.root.quaternion.z + lion.root.quaternion.w)) {
      lion.root.quaternion.copy(this.qa);
      ls.jaw = jawTarget;
      ls.init = true;
    } else {
      lion.root.quaternion.slerp(this.qa, expo(dt, 14));
      ls.jaw += (jawTarget - ls.jaw) * expo(dt, 12);
    }
    lion.jaw.rotation.z = ls.jaw;
  }

  private updateLions(
    frame: GestureFrame, state: string, swordPose: SwordPose | null, ref: number, dt: number
  ): void {
    if (!this.lionsEnabled) {
      this.redLion.root.visible = false;
      this.greenLion.root.visible = false;
      this.redLionState.init = false;
      this.greenLionState.init = false;
      this.smoothLionScale = 0;
      return;
    }

    const roaring = state === 'CHARGING' || state === 'DRAWING' || state === 'READY_LOCK';
    const charge = clamp01(num(frame.chargeProgress, 0));
    const targetScale = (ref / 72) * 1.8;
    if (this.smoothLionScale <= 0) {
      this.smoothLionScale = targetScale;
    } else {
      this.smoothLionScale += (targetScale - this.smoothLionScale) * expo(dt, 8);
    }
    const lionScale = this.smoothLionScale;
    const jawOpen = roaring ? -0.78 : -0.14;

    // red = sword hand
    const rh = frame.rightHand;
    const lh = frame.leftHand;
    if (swordPose) {
      // Lion bites across the hilt PERPENDICULAR to the blade (like Voltron Red Lion):
      // snout (+X) perpendicular to swordPose.x, biased toward palm normal or camera (+Z).
      const fingerDir = rh ? this.smoothHandForward(rh, this.redLionState, ref, dt, this.lionUp) : this.lionUp.set(0, 1, 0);
      const palm = rh ? this.handPalmNormal(rh, 'Right', fingerDir, this.v2) : null;
      const fwd = palm ? this.v2.copy(palm) : this.v2.copy(swordPose.z);
      // Orthogonalize snout direction against the blade axis so the sword always sits perpendicular in the jaws
      fwd.addScaledVector(swordPose.x, -fwd.dot(swordPose.x));
      if (fwd.lengthSq() < 1e-4) fwd.copy(swordPose.z);
      fwd.normalize();
      this.updateLion(this.redLion, this.redLionState, swordPose.hx, swordPose.hy, fwd, swordPose.y, lionScale, -0.45, dt);
    } else if (state === 'READY_LOCK' && rh && rh.palmCenter) {
      const hilt = this.worldPt(frame.hiltPos, num(rh.palmCenter.x, 0), this.height - num(rh.palmCenter.y, 0));
      const fingerDir = this.smoothHandForward(rh, this.redLionState, ref, dt, this.lionUp);
      const palm = this.handPalmNormal(rh, 'Right', fingerDir, this.v2);
      const fwd = palm ?? this.v2.set(0, 0, 1);
      this.updateLion(this.redLion, this.redLionState, hilt.x, hilt.y, fwd, fingerDir, lionScale, jawOpen, dt);
    } else if (rh && rh.palmCenter) {
      const px = num(rh.palmCenter.x, 0);
      const py = this.height - num(rh.palmCenter.y, 0);
      const fingerDir = this.smoothHandForward(rh, this.redLionState, ref, dt, this.lionUp);
      const palm = this.handPalmNormal(rh, 'Right', fingerDir, this.v2);
      const fwd = palm ?? fingerDir;
      this.updateLion(this.redLion, this.redLionState, px, py, fwd, palm ? fingerDir : null, lionScale, jawOpen, dt);
    } else {
      this.redLion.root.visible = false;
      this.redLionState.init = false;
    }

    if (lh && lh.palmCenter) {
      const px = num(lh.palmCenter.x, 0);
      const py = this.height - num(lh.palmCenter.y, 0);
      const fingerDir = this.smoothHandForward(lh, this.greenLionState, ref, dt, this.lionUp);
      const palm = this.handPalmNormal(lh, 'Left', fingerDir, this.v2);
      const fwd = palm ?? fingerDir;
      this.updateLion(this.greenLion, this.greenLionState, px, py, fwd, palm ? fingerDir : null, lionScale, jawOpen, dt);
    } else {
      this.greenLion.root.visible = false;
      this.greenLionState.init = false;
    }

    // eyes brighten while charging
    const eb = 1 + charge * 0.8 + this.readyPulse * 0.8;
    for (const lion of [this.redLion, this.greenLion]) {
      lion.eyeMat.color.copy(lion.eyeBase).multiplyScalar(eb);
    }
  }

  // ------------------------------------------------------------------ geometry builders

  /** Sword blade geometry: unit length along X, unit width along Y, unit thickness along Z. */
  private buildBladeGeo(st: Array<[number, number]>): THREE.BufferGeometry {
    const verts: number[] = [];
    for (const [x, hw] of st) {
      verts.push(x, 0, 0.5, x, hw, 0, x, 0, -0.5, x, -hw, 0);
    }
    const idx: number[] = [];
    for (let s = 0; s < st.length - 1; s++) {
      const a = s * 4;
      const b = a + 4;
      for (let j = 0; j < 4; j++) {
        const j2 = (j + 1) % 4;
        idx.push(a + j, a + j2, b + j2, a + j, b + j2, b + j);
      }
    }
    // cap the base
    idx.push(0, 2, 1, 0, 3, 2);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    return geo;
  }

  private buildVoltronHilt(): THREE.Group {
    const group = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial({ color: 0x475569, emissive: 0x162032, emissiveIntensity: 0.9, metalness: 0.9, roughness: 0.2 });
    const orange = new THREE.MeshStandardMaterial({ color: 0xff8822, emissive: 0xff4400, emissiveIntensity: 0.5, metalness: 0.7, roughness: 0.25 });
    this.voltronGemMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 2.4, 3.0) });

    const grip = new THREE.Mesh(new THREE.CylinderGeometry(7, 8, 84, 12), steel);
    grip.rotation.z = Math.PI / 2;
    grip.position.x = -6;
    group.add(grip);
    const pommel = new THREE.Mesh(new THREE.OctahedronGeometry(12, 0), orange);
    pommel.position.x = -52;
    group.add(pommel);
    this.voltronGuard = new THREE.Mesh(new THREE.BoxGeometry(20, 112, 18), steel);
    this.voltronGuard.position.x = 36;
    group.add(this.voltronGuard);
    this.voltronTrim = new THREE.Mesh(new THREE.BoxGeometry(24, 92, 20), orange);
    this.voltronTrim.position.x = 37;
    group.add(this.voltronTrim);
    this.voltronWings = [];
    this.voltronParallelFins = [];
    const wingGeo = new THREE.ConeGeometry(10, 34, 4);
    const finGeo = new THREE.ConeGeometry(11, 56, 4);
    for (const s of [1, -1]) {
      const wing = new THREE.Mesh(wingGeo, steel);
      wing.position.set(34, s * 66, 0);
      wing.rotation.z = s > 0 ? -0.3 : Math.PI + 0.3;
      group.add(wing);
      this.voltronWings.push(wing);

      const fin = new THREE.Mesh(finGeo, orange);
      fin.position.set(49, s * 86, 0);
      fin.rotation.z = s > 0 ? -0.78 : Math.PI + 0.78;
      fin.scale.set(0.95, 1, 0.45);
      fin.visible = false;
      group.add(fin);
      this.voltronParallelFins.push(fin);
    }
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(11, 1), this.voltronGemMat);
    gem.position.set(40, 0, 13);
    group.add(gem);
    return group;
  }

  private applyVoltronHiltStyle(k: number): void {
    this.voltronGuard.scale.set(1 + 0.25 * k, 1 + 0.3 * k, 1 + 0.1 * k);
    this.voltronTrim.scale.set(1 + 0.25 * k, 1 + 0.28 * k, 1 + 0.1 * k);
    for (let i = 0; i < this.voltronWings.length; i++) {
      const s = i === 0 ? 1 : -1;
      const w = this.voltronWings[i];
      w.position.set(34 + 9 * k, s * (66 + 16 * k), 0);
      w.scale.set(1 + 0.35 * k, 1 + 0.55 * k, 1 + 0.12 * k);
      w.rotation.z = s > 0 ? -0.3 - 0.38 * k : Math.PI + 0.3 + 0.38 * k;
    }
    const showFins = k > 0.02;
    for (let i = 0; i < this.voltronParallelFins.length; i++) {
      const s = i === 0 ? 1 : -1;
      const fin = this.voltronParallelFins[i];
      fin.visible = showFins;
      if (showFins) {
        fin.scale.set(0.95 * k, 1.05 * k, 0.45);
        fin.position.set(44 + 6 * k, s * (76 + 12 * k), 0);
      }
    }
  }

  private buildHesmanHilt(): THREE.Group {
    const group = new THREE.Group();
    const gold = new THREE.MeshStandardMaterial({ color: 0xffdf45, emissive: 0xd48a00, emissiveIntensity: 0.95, metalness: 0.88, roughness: 0.18 });
    const red = new THREE.MeshStandardMaterial({ color: 0xef1c24, emissive: 0xb8000c, emissiveIntensity: 0.95, metalness: 0.65, roughness: 0.24 });
    this.hesmanGemMat = new THREE.MeshBasicMaterial({ color: this.hesmanGemBase.clone() });

    const grip = new THREE.Mesh(new THREE.CylinderGeometry(6.2, 7.2, 86, 12), red);
    grip.rotation.z = Math.PI / 2;
    grip.position.x = -6;
    group.add(grip);
    const pommel = new THREE.Mesh(new THREE.ConeGeometry(12, 26, 6), gold);
    pommel.rotation.z = Math.PI / 2;
    pommel.position.x = -57;
    group.add(pommel);
    const collar = new THREE.Mesh(new THREE.BoxGeometry(22, 34, 19), red);
    collar.position.x = 36;
    group.add(collar);
    const collarTrim = new THREE.Mesh(new THREE.BoxGeometry(25, 24, 21), gold);
    collarTrim.position.x = 37;
    group.add(collarTrim);

    const wingTipGeo = new THREE.ConeGeometry(8.5, 56, 4);
    const wingSubGeo = new THREE.ConeGeometry(5.5, 34, 4);
    for (const s of [1, -1]) {
      const spar = new THREE.Mesh(new THREE.BoxGeometry(10, 62, 10), gold);
      spar.position.set(38, s * 40, 0);
      spar.rotation.z = s * -0.28;
      group.add(spar);

      const featherRed = new THREE.Mesh(new THREE.BoxGeometry(7, 48, 12), red);
      featherRed.position.set(34, s * 36, 0);
      featherRed.rotation.z = s * -0.28;
      group.add(featherRed);

      const tip = new THREE.Mesh(wingTipGeo, gold);
      tip.position.set(46, s * 78, 0);
      tip.rotation.z = s > 0 ? -0.58 : Math.PI + 0.58;
      tip.scale.set(0.95, 1, 0.5);
      group.add(tip);

      const sub = new THREE.Mesh(wingSubGeo, red);
      sub.position.set(32, s * 56, 0);
      sub.rotation.z = s > 0 ? -0.82 : Math.PI + 0.82;
      sub.scale.set(0.9, 1, 0.45);
      group.add(sub);
    }

    const gemBezel = new THREE.Mesh(new THREE.BoxGeometry(20, 26, 6), gold);
    gemBezel.position.set(39, 0, 10);
    group.add(gemBezel);
    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(17.5, 1), this.hesmanGemMat);
    gem.scale.set(1.0, 1.25, 0.82);
    gem.position.set(39, 0, 14);
    group.add(gem);
    return group;
  }
}
