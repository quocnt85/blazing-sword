import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { GestureFrame, ThemeConfig, Vec2 } from './types';
import { COMMON_VERT, FLARE_FRAG, PLASMA_FIRE_FRAG, STARBURST_FRAG, TRAIL_FRAG } from './shaders';

interface Spark {
  x: number;
  y: number;
  px: number;
  py: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
}

interface Shockwave {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  maxScale: number;
}

interface TrailSample {
  hilt: THREE.Vector3;
  tip: THREE.Vector3;
  age: number;
}

const MAX_SPARKS = 260;
const MAX_LIGHTNING_SEGS = 48;
const TRAIL_SAMPLES = 16;

export class WebGLVfxEngine {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private camZ = 800;

  private width = window.innerWidth;
  private height = window.innerHeight;
  private time = 0;

  // Screen juice
  private shakeIntensity = 0;
  private flashIntensity = 0;

  // Shaders & Meshes
  private starburstMat: THREE.ShaderMaterial;
  private starburstMesh: THREE.Mesh;

  private streamMat: THREE.ShaderMaterial;
  private streamMesh: THREE.Mesh;

  private bladeMat: THREE.ShaderMaterial;
  private bladeMesh: THREE.Mesh;
  private blade3DMesh: THREE.Mesh;
  private blade3DMat: THREE.MeshStandardMaterial;
  private swordGroup: THREE.Group;
  private voltronHilt: THREE.Group;
  private hesmanHilt: THREE.Group;
  private hiltLight: THREE.PointLight;

  // 3D Mecha Lion Gauntlets (Right = Red Lion, Left = Green Lion)
  private lionsEnabled = true;
  private redLion: { root: THREE.Group; jaw: THREE.Group };
  private greenLion: { root: THREE.Group; jaw: THREE.Group };

  private tipFlareMat: THREE.ShaderMaterial;
  private tipFlareMesh: THREE.Mesh;
  private hiltFlareMat: THREE.ShaderMaterial;
  private hiltFlareMesh: THREE.Mesh;

  // GPU Streaking Sparks
  private sparks: Spark[] = [];
  private sparkPositions: Float32Array;
  private sparkGeo: THREE.BufferGeometry;
  private sparkMat: THREE.LineBasicMaterial;
  private sparkLines: THREE.LineSegments;

  // Branching Lightning
  private lightningPositions: Float32Array;
  private lightningGeo: THREE.BufferGeometry;
  private lightningMat: THREE.LineBasicMaterial;
  private lightningLines: THREE.LineSegments;

  // 3D Slash Ribbon Trail
  private trail: TrailSample[] = [];
  private trailPositions: Float32Array;
  private trailGeo: THREE.BufferGeometry;
  private trailMat: THREE.ShaderMaterial;
  private trailMesh: THREE.Mesh;

  // Shockwaves
  private shockwaves: Shockwave[] = [];
  private shockwaveGeo: THREE.RingGeometry;

  // Fullscreen flash quad
  private flashMesh: THREE.Mesh;
  private flashMat: THREE.MeshBasicMaterial;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    this.scene = new THREE.Scene();

    // True 3D Perspective Camera with standard right-handed axes (+X right, +Y up, +Z toward viewer)
    this.camera = new THREE.PerspectiveCamera(45, this.width / this.height, 1, 5000);
    this.camera.up.set(0, 1, 0);

    // Post-processing with Real HDR UnrealBloomPass
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(this.width, this.height),
      0.52, // crisp cinematic bloom, no whiteout
      0.42, // tight glow radius
      0.62  // only white-hot cores bloom
    );
    this.composer.addPass(this.bloomPass);

    // Lighting for 3D Metallic Hilt
    const ambient = new THREE.AmbientLight(0x405070, 1.5);
    this.scene.add(ambient);
    const dirLight = new THREE.DirectionalLight(0xffffff, 2.5);
    dirLight.position.set(100, -200, 300);
    this.scene.add(dirLight);

    // 1. Starburst Explosion Mesh (Ref Image 3)
    this.starburstMat = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERT,
      fragmentShader: STARBURST_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uCoreColor: { value: new THREE.Color('#ffffff') },
        uRayColor: { value: new THREE.Color('#ffcf6b') },
        uOuterColor: { value: new THREE.Color('#ff5500') },
        uIntensity: { value: 1.0 },
      },
    });
    this.starburstMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.starburstMat);
    this.starburstMesh.visible = false;
    this.scene.add(this.starburstMesh);

    // 2. Molten Plasma Stream Mesh (Ref Images 1, 4, 5)
    this.streamMat = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERT,
      fragmentShader: PLASMA_FIRE_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uCoreColor: { value: new THREE.Color('#ffffff') },
        uMidColor: { value: new THREE.Color('#ff94d2') },
        uOuterColor: { value: new THREE.Color('#ff4500') },
        uIntensity: { value: 1.4 },
        uTaper: { value: 0.0 },
        uTurbulence: { value: 0.65 },
      },
    });
    const streamGeo = new THREE.PlaneGeometry(1, 1, 24, 1);
    streamGeo.translate(0.5, 0, 0); // origin at hilt end
    this.streamMesh = new THREE.Mesh(streamGeo, this.streamMat);
    this.streamMesh.visible = false;
    this.scene.add(this.streamMesh);

    // 3. 3D Sword Group (Razor-Sharp Plasma Blade + 3D Metallic Hilt)
    this.swordGroup = new THREE.Group();
    this.swordGroup.visible = false;
    this.scene.add(this.swordGroup);

    this.bladeMat = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERT,
      fragmentShader: PLASMA_FIRE_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uCoreColor: { value: new THREE.Color('#ffffff') },
        uMidColor: { value: new THREE.Color('#ffcf6b') },
        uOuterColor: { value: new THREE.Color('#ff5500') },
        uIntensity: { value: 1.65 },
        uTaper: { value: 1.0 },
        uTurbulence: { value: 0.32 },
      },
    });
    // 3D Diamond-Bevel Metallic Core Blade (true 3D volume that catches light as you twist wrist!)
    this.blade3DMat = new THREE.MeshStandardMaterial({
      color: 0xdbe6f5,
      emissive: 0xff8822,
      emissiveIntensity: 0.45,
      metalness: 0.92,
      roughness: 0.16,
      flatShading: true,
    });
    this.blade3DMesh = new THREE.Mesh(this.build3DDiamondBladeGeo(), this.blade3DMat);
    this.blade3DMesh.position.set(36, 0, 0);
    this.swordGroup.add(this.blade3DMesh);

    const bladeGeo = new THREE.PlaneGeometry(1, 1, 20, 1);
    bladeGeo.translate(0.5, 0, 0);
    this.bladeMesh = new THREE.Mesh(bladeGeo, this.bladeMat);
    this.bladeMesh.position.set(36, 0, 0); // Plasma fire aura wrapping around the 3D blade
    this.swordGroup.add(this.bladeMesh);

    this.voltronHilt = this.buildVoltronHilt();
    this.voltronHilt.position.set(0, 0, 0);
    this.swordGroup.add(this.voltronHilt);

    this.hesmanHilt = this.buildHesmanHilt();
    this.hesmanHilt.position.set(0, 0, 0);
    this.hesmanHilt.visible = false;
    this.swordGroup.add(this.hesmanHilt);

    this.hiltLight = new THREE.PointLight(0xffaa44, 4, 260);
    this.hiltLight.position.set(16, 0, 40);
    this.swordGroup.add(this.hiltLight);

    // 3b. 3D Mecha Lion Heads (Right Hand = Red Lion, Left Hand = Green Lion)
    this.redLion = this.buildMechaLionHead(0xd91e18, 0xb8c4d4, new THREE.Color(3.0, 2.2, 0.3));
    this.redLion.root.visible = false;
    this.scene.add(this.redLion.root);

    this.greenLion = this.buildMechaLionHead(0x16a34a, 0xb8c4d4, new THREE.Color(2.6, 2.8, 0.4));
    this.greenLion.root.visible = false;
    this.scene.add(this.greenLion.root);

    // 4. Hollywood Anamorphic Star Flares (Tip & Hilt — Ref Images 1 & 2)
    this.tipFlareMat = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERT,
      fragmentShader: FLARE_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uTint: { value: new THREE.Color('#ffcf6b') },
        uIntensity: { value: 1.3 },
      },
    });
    this.tipFlareMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.tipFlareMat);
    this.tipFlareMesh.position.z = 30;
    this.tipFlareMesh.visible = false;
    this.scene.add(this.tipFlareMesh);

    this.hiltFlareMat = this.tipFlareMat.clone();
    this.hiltFlareMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.hiltFlareMat);
    this.hiltFlareMesh.position.z = 30;
    this.hiltFlareMesh.visible = false;
    this.scene.add(this.hiltFlareMesh);

    // 5. GPU Hot Streaking Sparks
    this.sparkPositions = new Float32Array(MAX_SPARKS * 2 * 3);
    this.sparkGeo = new THREE.BufferGeometry();
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(this.sparkPositions, 3));
    this.sparkMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(2.5, 1.8, 0.9), // HDR color triggers bloom!
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.sparkLines = new THREE.LineSegments(this.sparkGeo, this.sparkMat);
    this.sparkLines.position.z = 25;
    this.scene.add(this.sparkLines);

    // 6. Branching Electric Lightning
    this.lightningPositions = new Float32Array(MAX_LIGHTNING_SEGS * 2 * 3);
    this.lightningGeo = new THREE.BufferGeometry();
    this.lightningGeo.setAttribute('position', new THREE.BufferAttribute(this.lightningPositions, 3));
    this.lightningMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(1.4, 2.6, 3.5), // Electric cyan-white HDR
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.lightningLines = new THREE.LineSegments(this.lightningGeo, this.lightningMat);
    this.lightningLines.position.z = 22;
    this.scene.add(this.lightningLines);

    // 7. 3D Slash Ribbon Trail
    this.trailPositions = new Float32Array(TRAIL_SAMPLES * 2 * 3);
    const trailUvs = new Float32Array(TRAIL_SAMPLES * 2 * 2);
    const trailIndices: number[] = [];
    for (let i = 0; i < TRAIL_SAMPLES; i++) {
      const u = i / (TRAIL_SAMPLES - 1);
      trailUvs[i * 4 + 0] = u;
      trailUvs[i * 4 + 1] = 0;
      trailUvs[i * 4 + 2] = u;
      trailUvs[i * 4 + 3] = 1;
      if (i < TRAIL_SAMPLES - 1) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        trailIndices.push(a, b, c, b, d, c);
      }
    }
    this.trailGeo = new THREE.BufferGeometry();
    this.trailGeo.setAttribute('position', new THREE.BufferAttribute(this.trailPositions, 3));
    this.trailGeo.setAttribute('uv', new THREE.BufferAttribute(trailUvs, 2));
    this.trailGeo.setIndex(trailIndices);
    this.trailMat = new THREE.ShaderMaterial({
      vertexShader: COMMON_VERT,
      fragmentShader: TRAIL_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uPrimary: { value: new THREE.Color('#ffcf6b') },
        uSecondary: { value: new THREE.Color('#ff4500') },
        uOpacity: { value: 0.85 },
      },
    });
    this.trailMesh = new THREE.Mesh(this.trailGeo, this.trailMat);
    this.trailMesh.position.z = 5;
    this.trailMesh.visible = false;
    this.scene.add(this.trailMesh);

    // 8. Shockwave geometry (razor thin ring) & Screen Flash quad
    this.shockwaveGeo = new THREE.RingGeometry(0.95, 1.0, 64);
    this.flashMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.flashMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.flashMat);
    this.flashMesh.position.z = 100;
    this.scene.add(this.flashMesh);

    this.resize(window.innerWidth, window.innerHeight);
  }

  public setLionsEnabled(enabled: boolean): void {
    this.lionsEnabled = enabled;
    if (!enabled) {
      this.redLion.root.visible = false;
      this.greenLion.root.visible = false;
    }
  }

  /** Builds a 3D Voltron Mecha Lion Head Gauntlet (snout faces +X, top is +Y, sides +-Z) */
  private buildMechaLionHead(
    armorHex: number,
    silverHex: number,
    eyeHdrColor: THREE.Color
  ): { root: THREE.Group; jaw: THREE.Group } {
    const root = new THREE.Group();

    const armorMat = new THREE.MeshStandardMaterial({
      color: armorHex,
      emissive: armorHex,
      emissiveIntensity: 0.38,
      metalness: 0.78,
      roughness: 0.22,
      flatShading: true,
    });
    const silverMat = new THREE.MeshStandardMaterial({
      color: silverHex,
      emissive: 0x223044,
      emissiveIntensity: 0.55,
      metalness: 0.88,
      roughness: 0.18,
      flatShading: true,
    });
    const eyeMat = new THREE.MeshBasicMaterial({ color: eyeHdrColor });
    const fangMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

    // Main cranium / helmet
    const head = new THREE.Mesh(new THREE.BoxGeometry(58, 46, 52), armorMat);
    head.position.set(-10, 6, 0);
    root.add(head);

    // Upper snout / muzzle extending forward (+X)
    const snout = new THREE.Mesh(new THREE.BoxGeometry(44, 24, 38), silverMat);
    snout.position.set(28, 4, 0);
    root.add(snout);

    // Nose bridge ridge
    const nose = new THREE.Mesh(new THREE.BoxGeometry(22, 10, 18), armorMat);
    nose.position.set(42, 14, 0);
    root.add(nose);

    // Glowing HDR Mecha Eyes (left & right)
    const eyeGeo = new THREE.BoxGeometry(14, 7, 6);
    const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
    eyeL.position.set(16, 16, 20);
    eyeL.rotation.z = -0.22;
    root.add(eyeL);

    const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
    eyeR.position.set(16, 16, -20);
    eyeR.rotation.z = -0.22;
    root.add(eyeR);

    // Pointed Mecha Ears
    const earGeo = new THREE.ConeGeometry(10, 24, 4);
    const earL = new THREE.Mesh(earGeo, armorMat);
    earL.position.set(-16, 36, 20);
    earL.rotation.z = 0.25;
    root.add(earL);

    const earR = new THREE.Mesh(earGeo, armorMat);
    earR.position.set(-16, 36, -20);
    earR.rotation.z = 0.25;
    root.add(earR);

    // Swept Mane Armor Plates (radial collar behind head)
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2;
      const spike = new THREE.Mesh(new THREE.ConeGeometry(11, 32, 4), armorMat);
      spike.position.set(-34, Math.cos(ang) * 28, Math.sin(ang) * 28);
      spike.rotation.z = Math.PI * 0.65;
      spike.rotation.x = ang;
      root.add(spike);
    }

    // Upper Fangs
    const fangGeo = new THREE.ConeGeometry(3.5, 13, 4);
    const uFangL = new THREE.Mesh(fangGeo, fangMat);
    uFangL.position.set(42, -10, 13);
    uFangL.rotation.z = Math.PI;
    root.add(uFangL);

    const uFangR = new THREE.Mesh(fangGeo, fangMat);
    uFangR.position.set(42, -10, -13);
    uFangR.rotation.z = Math.PI;
    root.add(uFangR);

    // Articulated Lower Jaw (pivots open when roaring / firing plasma!)
    const jaw = new THREE.Group();
    jaw.position.set(6, -12, 0);
    const lowerJawMesh = new THREE.Mesh(new THREE.BoxGeometry(40, 13, 34), silverMat);
    lowerJawMesh.position.set(18, -4, 0);
    jaw.add(lowerJawMesh);

    const lFangL = new THREE.Mesh(fangGeo, fangMat);
    lFangL.position.set(34, 4, 11);
    jaw.add(lFangL);

    const lFangR = new THREE.Mesh(fangGeo, fangMat);
    lFangR.position.set(34, 4, -11);
    jaw.add(lFangR);

    root.add(jaw);

    return { root, jaw };
  }

  /** Builds a true 3D Voltron/Hesman Greatsword Blade with ricasso energy notches & diamond bevels */
  private build3DDiamondBladeGeo(): THREE.BufferGeometry {
    // 4-ring sculpted greatsword silhouette:
    // Ring 0 (x=0.00): narrow ricasso base inside guard
    // Ring 1 (x=0.14): flared heroic greatsword shoulder (distinct Voltron/Hesman notch!)
    // Ring 2 (x=0.80): sleek tapered upper blade
    // Tip   (x=1.00): long razor spear-point
    const vertices = new Float32Array([
      // 0..3: Ricasso base (x=0)
      0.00,  0.32,  0.00,
      0.00,  0.00,  0.22,
      0.00, -0.32,  0.00,
      0.00,  0.00, -0.22,
      // 4..7: Flared greatsword shoulder (x=0.14)
      0.14,  0.54,  0.00,
      0.14,  0.00,  0.28,
      0.14, -0.54,  0.00,
      0.14,  0.00, -0.28,
      // 8..11: Upper blade (x=0.80)
      0.80,  0.40,  0.00,
      0.80,  0.00,  0.20,
      0.80, -0.40,  0.00,
      0.80,  0.00, -0.20,
      // 12: Razor tip (x=1.0)
      1.00,  0.00,  0.00,
    ]);

    const indices = [
      // Ring 0 -> Ring 1
      0, 1, 5,  0, 5, 4,
      1, 2, 6,  1, 6, 5,
      2, 3, 7,  2, 7, 6,
      3, 0, 4,  3, 4, 7,
      // Ring 1 -> Ring 2
      4, 5, 9,  4, 9, 8,
      5, 6, 10, 5, 10, 9,
      6, 7, 11, 6, 11, 10,
      7, 4, 8,  7, 8, 11,
      // Ring 2 -> Tip 12
      8, 9, 12,
      9, 10, 12,
      10, 11, 12,
      11, 8, 12,
    ];

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /** Voltron Black Lion sleek angular dark-steel & blazing-orange mecha hilt */
  private buildVoltronHilt(): THREE.Group {
    const group = new THREE.Group();

    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x475569,
      emissive: 0x162032,
      emissiveIntensity: 0.9,
      metalness: 0.9,
      roughness: 0.18,
    });
    const orangeTrimMat = new THREE.MeshStandardMaterial({
      color: 0xff8822,
      emissive: 0xff4400,
      emissiveIntensity: 1.3,
      metalness: 0.7,
      roughness: 0.2,
    });
    const cyanGemMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.5, 2.4, 3.0),
    });

    const grip = new THREE.Mesh(new THREE.CylinderGeometry(7, 8, 84, 12), steelMat);
    grip.rotation.z = Math.PI / 2;
    grip.position.x = -6;
    group.add(grip);

    const pommel = new THREE.Mesh(new THREE.OctahedronGeometry(12, 0), orangeTrimMat);
    pommel.position.x = -52;
    group.add(pommel);

    // Sleek angular V-guard
    const guardCore = new THREE.Mesh(new THREE.BoxGeometry(20, 104, 16), steelMat);
    guardCore.position.x = 36;
    group.add(guardCore);

    const trim = new THREE.Mesh(new THREE.BoxGeometry(23, 88, 18), orangeTrimMat);
    trim.position.x = 37;
    group.add(trim);

    const gem = new THREE.Mesh(new THREE.OctahedronGeometry(10, 1), cyanGemMat);
    gem.position.set(38, 0, 12);
    group.add(gem);

    return group;
  }

  /** Dũng Sĩ Hesman (Hùng Lân) iconic Gold-Red Winged Cross Hilt + Ruby Core */
  private buildHesmanHilt(): THREE.Group {
    const group = new THREE.Group();

    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xffdf40,
      emissive: 0xcc8800,
      emissiveIntensity: 1.0,
      metalness: 0.85,
      roughness: 0.18,
    });
    const redMat = new THREE.MeshStandardMaterial({
      color: 0xff2222,
      emissive: 0xcc0000,
      emissiveIntensity: 1.15,
      metalness: 0.65,
      roughness: 0.22,
    });
    const rubyGemMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(3.0, 0.35, 0.55), // Blazing Ruby Gem
    });

    // Classic crimson-wrapped grip
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(7.5, 8.5, 86, 12), redMat);
    grip.rotation.z = Math.PI / 2;
    grip.position.x = -6;
    group.add(grip);

    // Golden pommel crown
    const pommel = new THREE.Mesh(new THREE.ConeGeometry(15, 26, 6), goldMat);
    pommel.rotation.z = Math.PI / 2;
    pommel.position.x = -58;
    group.add(pommel);

    // Broad Iconic Hesman Golden Winged Crossguard
    const guardCore = new THREE.Mesh(new THREE.BoxGeometry(26, 134, 18), goldMat);
    guardCore.position.x = 36;
    group.add(guardCore);

    // Swept eagle-wing tips on crossguard
    const wingTipGeo = new THREE.ConeGeometry(14, 42, 4);
    const upperWing = new THREE.Mesh(wingTipGeo, goldMat);
    upperWing.position.set(48, 76, 0);
    upperWing.rotation.z = -0.4;
    group.add(upperWing);

    const lowerWing = new THREE.Mesh(wingTipGeo, goldMat);
    lowerWing.position.set(48, -76, 0);
    lowerWing.rotation.z = Math.PI + 0.4;
    group.add(lowerWing);

    // Crimson emblem collar + glowing Ruby gem
    const collar = new THREE.Mesh(new THREE.BoxGeometry(30, 38, 22), redMat);
    collar.position.x = 38;
    group.add(collar);

    const ruby = new THREE.Mesh(new THREE.OctahedronGeometry(13, 1), rubyGemMat);
    ruby.position.set(40, 0, 14);
    group.add(ruby);

    return group;
  }

  public resize(width: number, height: number): void {
    this.width = width;
    this.height = height;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.composer.setSize(width, height);
    this.bloomPass.setSize(width, height);

    // Calibrate PerspectiveCamera so z=0 plane aligns 1:1 with screen pixels
    this.camera.aspect = width / height;
    const fovRad = (this.camera.fov * Math.PI) / 180;
    this.camZ = (height * 0.5) / Math.tan(fovRad * 0.5);
    this.camera.position.set(width * 0.5, height * 0.5, this.camZ);
    this.camera.lookAt(width * 0.5, height * 0.5, 0);
    this.camera.updateProjectionMatrix();

    this.flashMesh.scale.set(width + 120, height + 120, 1);
    this.flashMesh.position.set(width * 0.5, height * 0.5, 100);
  }

  public triggerEvent(event: string, frame: GestureFrame, theme: ThemeConfig): void {
    if (event === 'CHARGE_START') {
      this.spawnSparks(frame.center.x, frame.center.y, 45, 560);
    } else if (event === 'READY_LOCKED') {
      this.flashIntensity = 0.55;
      this.shakeIntensity = 14;
      this.spawnSparks(frame.hiltPos.x, frame.hiltPos.y, 65, 760);
      this.spawnSparks(frame.tipPos.x, frame.tipPos.y, 65, 760);
    } else if (event === 'SWORD_FORMED') {
      this.flashIntensity = 0.35;
      this.shakeIntensity = 20;
      this.spawnSparks(frame.hiltPos.x, frame.hiltPos.y, 95, 920);
      this.spawnSparks(frame.tipPos.x, frame.tipPos.y, 80, 840);
      this.trail = [];
    } else if (event === 'SLASH_HEAVY') {
      this.shakeIntensity = Math.max(this.shakeIntensity, 9);
      this.spawnSparks(frame.tipPos.x, frame.tipPos.y, 45, 780);
    } else if (event === 'DISMISSED') {
      this.trail = [];
    }
  }

  public updateAndRender(dt: number, frame: GestureFrame, theme: ThemeConfig): void {
    this.time += dt;
    this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 42);
    this.flashIntensity = Math.max(0, this.flashIntensity - dt * 2.4);

    // Sync theme colors & distinct 3D hilts (Voltron vs Hesman)
    const isHesman = theme.id === 'hesman';
    this.voltronHilt.visible = !isHesman;
    this.hesmanHilt.visible = isHesman;

    const midCol = new THREE.Color(theme.innerPlasma);
    const outCol = new THREE.Color(theme.outerGlow);

    // Sync HDR spark & lightning colors per version
    this.sparkMat.color.set(theme.accentSpark).multiplyScalar(2.4);
    this.lightningMat.color.set(theme.lightningColor).multiplyScalar(2.4);

    this.starburstMat.uniforms.uTime.value = this.time;
    this.starburstMat.uniforms.uRayColor.value.copy(midCol);
    this.starburstMat.uniforms.uOuterColor.value.copy(outCol);

    this.streamMat.uniforms.uTime.value = this.time;
    // Ref Images 4 & 5: Pink-magenta hot plasma when stretching, blazing gold-orange when locked
    this.streamMat.uniforms.uMidColor.value.set(
      frame.state === 'READY_LOCK' ? theme.innerPlasma : '#ff85d0'
    );
    this.streamMat.uniforms.uOuterColor.value.copy(outCol);

    this.bladeMat.uniforms.uTime.value = this.time;
    this.bladeMat.uniforms.uMidColor.value.copy(midCol);
    this.bladeMat.uniforms.uOuterColor.value.copy(outCol);

    this.tipFlareMat.uniforms.uTime.value = this.time;
    this.tipFlareMat.uniforms.uTint.value.copy(midCol);
    this.hiltFlareMat.uniforms.uTime.value = this.time;
    this.hiltFlareMat.uniforms.uTint.value.copy(outCol);

    this.trailMat.uniforms.uPrimary.value.copy(midCol);
    this.trailMat.uniforms.uSecondary.value.copy(outCol);
    this.hiltLight.color.copy(midCol);

    // Camera shake around calibrated 3D perspective center
    if (this.shakeIntensity > 0.4) {
      this.camera.position.x = this.width * 0.5 + (Math.random() - 0.5) * this.shakeIntensity * 2;
      this.camera.position.y = this.height * 0.5 + (Math.random() - 0.5) * this.shakeIntensity * 2;
    } else {
      this.camera.position.x = this.width * 0.5;
      this.camera.position.y = this.height * 0.5;
    }

    // Hide all state meshes by default
    this.starburstMesh.visible = false;
    this.streamMesh.visible = false;
    this.swordGroup.visible = false;
    this.tipFlareMesh.visible = false;
    this.hiltFlareMesh.visible = false;
    this.trailMesh.visible = false;

    // Helper: convert screen Y (down) -> Three.js world Y (up)
    const wy = (sy: number) => this.height - sy;
    const hiltW = { x: frame.hiltPos.x, y: wy(frame.hiltPos.y) };
    const tipW = { x: frame.tipPos.x, y: wy(frame.tipPos.y) };
    const centerW = { x: frame.center.x, y: wy(frame.center.y) };
    const angleW = -frame.angle;

    let lightningActive = false;
    let lightningA = new THREE.Vector3(hiltW.x, hiltW.y, 0);
    let lightningB = new THREE.Vector3(tipW.x, tipW.y, 0);
    let lightningJitter = 20;

    // ---------------- STATE VISUALS ----------------
    if (frame.state === 'CHARGING') {
      this.starburstMesh.visible = true;
      const sz = 440 + frame.chargeProgress * 360;
      this.starburstMesh.position.set(centerW.x, centerW.y, 0);
      this.starburstMesh.scale.set(sz, sz, 1);
      this.starburstMat.uniforms.uIntensity.value = 0.75 + frame.chargeProgress * 0.4;

      this.spawnSparks(centerW.x, centerW.y, 6, 560);
      if (frame.leftHand && frame.rightHand) {
        lightningActive = true;
        lightningA.set(frame.leftHand.palmCenter.x, wy(frame.leftHand.palmCenter.y), 0);
        lightningB.set(frame.rightHand.palmCenter.x, wy(frame.rightHand.palmCenter.y), 0);
        lightningJitter = 22;
      }
    } else if (frame.state === 'DRAWING' || frame.state === 'READY_LOCK') {
      const isLocked = frame.state === 'READY_LOCK';
      if (frame.length > 15) {
        this.streamMesh.visible = true;
        this.streamMesh.position.set(hiltW.x, hiltW.y, 0);
        this.streamMesh.rotation.z = angleW;
        const thickness = isLocked ? 72 : 44 + frame.drawProgress * 28;
        this.streamMesh.scale.set(frame.length, thickness, 1);
        this.streamMat.uniforms.uIntensity.value = isLocked ? 1.15 : 0.95 + frame.drawProgress * 0.2;

        const flareSz = isLocked ? 220 : 120 + frame.drawProgress * 70;
        this.hiltFlareMesh.visible = true;
        this.hiltFlareMesh.position.set(hiltW.x, hiltW.y, 5);
        this.hiltFlareMesh.scale.set(flareSz, flareSz, 1);
        this.hiltFlareMat.uniforms.uIntensity.value = 0.95;

        this.tipFlareMesh.visible = true;
        this.tipFlareMesh.position.set(tipW.x, tipW.y, 5);
        this.tipFlareMesh.scale.set(flareSz, flareSz, 1);
        this.tipFlareMat.uniforms.uIntensity.value = 0.95;

        lightningActive = true;
        lightningJitter = isLocked ? 34 : 24;

        this.spawnSparks(hiltW.x, hiltW.y, isLocked ? 5 : 3, 480);
        this.spawnSparks(tipW.x, tipW.y, isLocked ? 5 : 3, 480);
      }
    } else if (frame.state === 'WIELDING') {
      const swingBoost = Math.min(1, frame.swingSpeed / 1800);

      // True 3D Sword anchored to fist with standard right-handed 3D orientation + Depth Scaling!
      const s = frame.handScale || 1;
      this.swordGroup.visible = true;
      this.swordGroup.position.set(hiltW.x, hiltW.y, 0);
      this.swordGroup.scale.setScalar(s);

      // Convert screen-down dir3D.y / up3D.y to world-up Y by negating Y
      const xAxis = new THREE.Vector3(frame.dir3D.x, -frame.dir3D.y, frame.dir3D.z).normalize();
      const refUp = new THREE.Vector3(frame.up3D.x, -frame.up3D.y, frame.up3D.z).normalize();
      let zAxis = new THREE.Vector3().crossVectors(xAxis, refUp);
      if (zAxis.lengthSq() < 0.001) zAxis.set(0, 0, 1);
      else zAxis.normalize();
      const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();

      const rotMat = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
      this.swordGroup.quaternion.setFromRotationMatrix(rotMat);

      // Balance sword emergence point: emerge right from the Lion's jaws when LIONS: ON
      const guardOffset = this.lionsEnabled ? 72 : 36;
      this.blade3DMesh.position.x = guardOffset;
      this.bladeMesh.position.x = guardOffset;
      this.voltronHilt.position.x = this.lionsEnabled ? 36 : 0;
      this.hesmanHilt.position.x = this.lionsEnabled ? 36 : 0;

      const bladeLen = Math.max(160, frame.length - guardOffset);
      const bladeWidth = 48 + swingBoost * 10;
      this.blade3DMesh.scale.set(bladeLen, bladeWidth, bladeWidth);
      this.blade3DMat.emissive.copy(midCol);

      const auraThickness = 78 + swingBoost * 18;
      this.bladeMesh.scale.set(bladeLen, auraThickness, 1);
      this.bladeMat.uniforms.uIntensity.value = 0.95 + swingBoost * 0.35;
      this.bladeMat.uniforms.uTurbulence.value = 0.28 + swingBoost * 0.2;

      const scaledLen = frame.length * s;
      const tipWorld = new THREE.Vector3(
        hiltW.x + xAxis.x * scaledLen,
        hiltW.y + xAxis.y * scaledLen,
        xAxis.z * scaledLen
      );
      const tipFlareSz = (220 + swingBoost * 90) * s * (0.94 + Math.sin(this.time * 18) * 0.06);
      this.tipFlareMesh.visible = true;
      this.tipFlareMesh.position.copy(tipWorld);
      this.tipFlareMesh.scale.set(tipFlareSz, tipFlareSz, 1);
      this.tipFlareMesh.rotation.z = angleW * 0.35;
      this.tipFlareMat.uniforms.uIntensity.value = 1.0 + swingBoost * 0.3;

      const guardWorld = new THREE.Vector3(
        hiltW.x + xAxis.x * (38 * s),
        hiltW.y + xAxis.y * (38 * s),
        xAxis.z * (38 * s)
      );
      this.hiltFlareMesh.visible = true;
      this.hiltFlareMesh.position.copy(guardWorld);
      this.hiltFlareMesh.scale.set(100 * s, 100 * s, 1);
      this.hiltFlareMat.uniforms.uIntensity.value = 0.68;

      if (Math.random() < 0.65 + swingBoost * 0.35) {
        lightningActive = true;
        lightningA.copy(guardWorld);
        lightningB.copy(tipWorld);
        lightningJitter = (12 + swingBoost * 16) * s;
      }

      const sparkCount = 2 + Math.floor(swingBoost * 7);
      const t = 0.2 + Math.random() * 0.8;
      this.spawnSparks(
        guardWorld.x + (tipWorld.x - guardWorld.x) * t,
        guardWorld.y + (tipWorld.y - guardWorld.y) * t,
        sparkCount,
        240 + swingBoost * 450
      );

      this.updateTrail(dt, guardWorld, tipWorld);
    }

    // Update GPU Lightning, Sparks, Shockwaves & Flash
    this.updateLions(frame, wy);
    this.updateLightning(lightningActive, lightningA, lightningB, lightningJitter);
    this.updateSparks(dt);
    this.updateShockwaves(dt);

    this.flashMat.opacity = this.flashIntensity * 0.55;
    this.flashMesh.visible = this.flashIntensity > 0.01;

    // Render full HDR Bloom frame
    this.composer.render();
  }

  private updateLions(frame: GestureFrame, wy: (sy: number) => number): void {
    if (!this.lionsEnabled) {
      this.redLion.root.visible = false;
      this.greenLion.root.visible = false;
      return;
    }

    const roaring = frame.state === 'CHARGING' || frame.state === 'DRAWING' || frame.state === 'READY_LOCK';
    const jawAngle = roaring ? -0.48 : frame.state === 'WIELDING' ? -0.18 : -0.06;

    // Helper to orient a 3D Lion Head directly from a hand's 3D landmarks (full 3D pitch/yaw/roll!)
    const applyHand3DPose = (
      lion: { root: THREE.Group; jaw: THREE.Group },
      hand: NonNullable<GestureFrame['rightHand']>,
      faceTarget: Vec2 | null
    ) => {
      const hx = hand.palmCenter.x;
      const hy = wy(hand.palmCenter.y);
      // Use palm length (wrist -> middleMcp) for rock-steady hand scale regardless of open/closed fingers
      const palmLen = Math.hypot(hand.middleMcp.x - hand.wrist.x, hand.middleMcp.y - hand.wrist.y);
      const lionScale = Math.max(0.85, Math.min(3.5, palmLen / 46));

      lion.root.visible = true;
      lion.root.position.set(hx, hy, 0);
      lion.root.scale.setScalar(lionScale);

      let xAxis: THREE.Vector3;
      if (faceTarget) {
        xAxis = new THREE.Vector3(faceTarget.x - hx, wy(faceTarget.y) - hy, 0.25).normalize();
      } else {
        xAxis = new THREE.Vector3(
          hand.middleMcp3D.x - hand.wrist3D.x,
          -(hand.middleMcp3D.y - hand.wrist3D.y),
          (hand.middleMcp3D.z - hand.wrist3D.z) * 1.2
        ).normalize();
      }
      const refSide = new THREE.Vector3(
        hand.indexMcp3D.x - hand.pinkyMcp3D.x,
        -(hand.indexMcp3D.y - hand.pinkyMcp3D.y),
        (hand.indexMcp3D.z - hand.pinkyMcp3D.z) * 1.2
      ).normalize();

      let yAxis = new THREE.Vector3().crossVectors(refSide, xAxis);
      if (yAxis.lengthSq() < 0.001) yAxis.set(0, 1, 0);
      else yAxis.normalize();
      const zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize();

      const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
      lion.root.quaternion.setFromRotationMatrix(m);
      lion.jaw.rotation.z = jawAngle;
    };

    // Right Hand -> Red Lion (Voltron Right Arm)
    if (frame.state === 'WIELDING' && this.swordGroup.visible) {
      const s = frame.handScale || 1;
      this.redLion.root.visible = true;
      this.redLion.root.position.copy(this.swordGroup.position);
      this.redLion.root.quaternion.copy(this.swordGroup.quaternion);
      this.redLion.root.scale.setScalar(s * 2.05);
      this.redLion.jaw.rotation.z = -0.28;
    } else if (frame.rightHand) {
      applyHand3DPose(this.redLion, frame.rightHand, roaring && frame.leftHand ? frame.leftHand.palmCenter : null);
    } else {
      this.redLion.root.visible = false;
    }

    // Left Hand -> Green Lion (Voltron Left Arm)
    if (frame.leftHand) {
      applyHand3DPose(this.greenLion, frame.leftHand, roaring && frame.rightHand ? frame.rightHand.palmCenter : null);
    } else {
      this.greenLion.root.visible = false;
    }
  }

  private updateTrail(dt: number, hiltW: THREE.Vector3, tipW: THREE.Vector3): void {
    this.trail.unshift({
      hilt: hiltW.clone(),
      tip: tipW.clone(),
      age: 0,
    });
    for (let i = this.trail.length - 1; i >= 0; i--) {
      this.trail[i].age += dt;
      if (this.trail.length > TRAIL_SAMPLES) {
        this.trail.pop();
      }
    }

    if (this.trail.length < 2) return;
    this.trailMesh.visible = true;

    for (let i = 0; i < TRAIL_SAMPLES; i++) {
      const sample = this.trail[Math.min(i, this.trail.length - 1)];
      const idx = i * 6;
      this.trailPositions[idx + 0] = sample.hilt.x;
      this.trailPositions[idx + 1] = sample.hilt.y;
      this.trailPositions[idx + 2] = sample.hilt.z;
      this.trailPositions[idx + 3] = sample.tip.x;
      this.trailPositions[idx + 4] = sample.tip.y;
      this.trailPositions[idx + 5] = sample.tip.z;
    }
    this.trailGeo.attributes.position.needsUpdate = true;
  }

  private updateLightning(active: boolean, a: THREE.Vector3, b: THREE.Vector3, jitter: number): void {
    if (!active) {
      this.lightningLines.visible = false;
      return;
    }
    this.lightningLines.visible = true;

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;

    let segIdx = 0;
    const mainSteps = 14;
    let prevX = a.x;
    let prevY = a.y;
    let prevZ = a.z;

    for (let i = 1; i <= mainSteps && segIdx < MAX_LIGHTNING_SEGS; i++) {
      const t = i / mainSteps;
      const offset = i === mainSteps ? 0 : (Math.random() - 0.5) * 2 * jitter;
      const px = a.x + dx * t + nx * offset;
      const py = a.y + dy * t + ny * offset;
      const pz = a.z + dz * t;

      this.writeLineSeg3D(this.lightningPositions, segIdx++, prevX, prevY, prevZ, px, py, pz);

      if (i < mainSteps && Math.random() < 0.35 && segIdx < MAX_LIGHTNING_SEGS) {
        const bAng = Math.atan2(py - prevY, px - prevX) + (Math.random() - 0.5) * 1.5;
        const bLen = 16 + Math.random() * 34;
        this.writeLineSeg3D(
          this.lightningPositions,
          segIdx++,
          px,
          py,
          pz,
          px + Math.cos(bAng) * bLen,
          py + Math.sin(bAng) * bLen,
          pz
        );
      }
      prevX = px;
      prevY = py;
      prevZ = pz;
    }

    this.lightningGeo.setDrawRange(0, segIdx * 2);
    this.lightningGeo.attributes.position.needsUpdate = true;
  }

  private spawnSparks(x: number, y: number, count: number, maxSpeed: number): void {
    for (let i = 0; i < count; i++) {
      if (this.sparks.length >= MAX_SPARKS) break;
      const ang = Math.random() * Math.PI * 2;
      const spd = 120 + Math.random() * maxSpeed;
      this.sparks.push({
        x,
        y,
        px: x,
        py: y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.22 + Math.random() * 0.35,
        maxLife: 0.57,
      });
    }
  }

  private updateSparks(dt: number): void {
    let segIdx = 0;
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.life -= dt;
      if (s.life <= 0) {
        this.sparks.splice(i, 1);
        continue;
      }
      s.px = s.x;
      s.py = s.y;
      s.vx *= Math.pow(0.94, dt * 60);
      s.vy = s.vy * Math.pow(0.94, dt * 60) + 420 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;

      if (segIdx < MAX_SPARKS) {
        this.writeLineSeg(this.sparkPositions, segIdx++, s.px, s.py, s.x, s.y);
      }
    }
    this.sparkGeo.setDrawRange(0, segIdx * 2);
    this.sparkGeo.attributes.position.needsUpdate = true;
  }

  private spawnShockwave(x: number, y: number, maxScale: number, colorHex: string, maxLife: number): void {
    const col = new THREE.Color(colorHex);
    const mat = new THREE.MeshBasicMaterial({
      color: col,
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(this.shockwaveGeo, mat);
    mesh.position.set(x, y, 28);
    mesh.scale.set(10, 10, 1);
    this.scene.add(mesh);
    this.shockwaves.push({ mesh, life: maxLife, maxLife, maxScale });
  }

  private updateShockwaves(dt: number): void {
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.life -= dt;
      if (sw.life <= 0) {
        this.scene.remove(sw.mesh);
        (sw.mesh.material as THREE.Material).dispose();
        this.shockwaves.splice(i, 1);
        continue;
      }
      const p = 1 - sw.life / sw.maxLife;
      const scale = sw.maxScale * (1 - Math.pow(1 - p, 3));
      sw.mesh.scale.set(scale, scale, 1);
      (sw.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.9;
    }
  }

  private writeLineSeg(arr: Float32Array, segIdx: number, x1: number, y1: number, x2: number, y2: number): void {
    this.writeLineSeg3D(arr, segIdx, x1, y1, 0, x2, y2, 0);
  }

  private writeLineSeg3D(
    arr: Float32Array,
    segIdx: number,
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number
  ): void {
    const o = segIdx * 6;
    arr[o + 0] = x1;
    arr[o + 1] = y1;
    arr[o + 2] = z1;
    arr[o + 3] = x2;
    arr[o + 4] = y2;
    arr[o + 5] = z2;
  }
}
