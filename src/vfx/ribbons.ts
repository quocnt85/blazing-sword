import * as THREE from 'three';
import { RIBBON_FRAG, RIBBON_VERT } from '../shaders';

/** Material for additive light that never writes destination alpha (glows must not darken the video). */
export function glowBlending(m: THREE.ShaderMaterial): void {
  m.transparent = true;
  m.blending = THREE.CustomBlending;
  m.blendEquation = THREE.AddEquation;
  m.blendSrc = THREE.OneFactor;
  m.blendDst = THREE.OneFactor;
  m.blendEquationAlpha = THREE.AddEquation;
  m.blendSrcAlpha = THREE.ZeroFactor;
  m.blendDstAlpha = THREE.OneFactor;
  m.depthWrite = false;
  m.depthTest = false;
}

export function makeRibbonMaterial(boost: number): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    vertexShader: RIBBON_VERT,
    fragmentShader: RIBBON_FRAG,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color('#ffaa44') },
      uHotColor: { value: new THREE.Color('#ffffff') },
      uBoost: { value: boost },
    },
  });
  glowBlending(m);
  return m;
}

/** Dynamic batch of thick tapered line segments drawn as quads (WebGL lines are always 1px). */
export class RibbonBatch {
  public readonly mesh: THREE.Mesh;
  private readonly capacity: number;
  private readonly pos: Float32Array;
  private readonly par: Float32Array;
  private readonly geo: THREE.BufferGeometry;
  private count = 0;

  constructor(capacity: number, material: THREE.ShaderMaterial) {
    this.capacity = capacity;
    this.pos = new Float32Array(capacity * 4 * 3);
    this.par = new Float32Array(capacity * 4 * 4);
    const idx = new Uint32Array(capacity * 6);
    for (let q = 0; q < capacity; q++) {
      const v = q * 4;
      idx.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], q * 6);
    }
    this.geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(this.pos, 3);
    const parAttr = new THREE.BufferAttribute(this.par, 4);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    parAttr.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', posAttr);
    this.geo.setAttribute('aParam', parAttr);
    this.geo.setIndex(new THREE.BufferAttribute(idx, 1));
    this.geo.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(this.geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  public begin(): void {
    this.count = 0;
  }

  public get full(): boolean {
    return this.count >= this.capacity;
  }

  /** Segment from p1 (width w1, along a1) to p2 (width w2, along a2). */
  public segment(
    x1: number, y1: number, z1: number,
    x2: number, y2: number, z2: number,
    w1: number, w2: number,
    alpha: number, heat: number,
    a1 = 0, a2 = 0
  ): void {
    if (this.count >= this.capacity) return;
    let dx = x2 - x1;
    let dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) {
      dx = 1;
      dy = 0;
    } else {
      dx /= len;
      dy /= len;
    }
    const nx = -dy;
    const ny = dx;
    const o = this.count * 12;
    const h1 = w1 * 0.5;
    const h2 = w2 * 0.5;
    const p = this.pos;
    p[o] = x1 + nx * h1; p[o + 1] = y1 + ny * h1; p[o + 2] = z1;
    p[o + 3] = x1 - nx * h1; p[o + 4] = y1 - ny * h1; p[o + 5] = z1;
    p[o + 6] = x2 + nx * h2; p[o + 7] = y2 + ny * h2; p[o + 8] = z2;
    p[o + 9] = x2 - nx * h2; p[o + 10] = y2 - ny * h2; p[o + 11] = z2;
    const q = this.par;
    const k = this.count * 16;
    q[k] = 1; q[k + 1] = a1; q[k + 2] = alpha; q[k + 3] = heat;
    q[k + 4] = -1; q[k + 5] = a1; q[k + 6] = alpha; q[k + 7] = heat;
    q[k + 8] = 1; q[k + 9] = a2; q[k + 10] = alpha; q[k + 11] = heat;
    q[k + 12] = -1; q[k + 13] = a2; q[k + 14] = alpha; q[k + 15] = heat;
    this.count++;
  }

  public end(): void {
    this.geo.setDrawRange(0, this.count * 6);
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aParam.needsUpdate = true;
    this.mesh.visible = this.count > 0;
  }
}
