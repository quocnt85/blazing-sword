import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface LionRig {
  root: THREE.Group;
  jaw: THREE.Group;
  eyeMat: THREE.MeshBasicMaterial;
  mouthMat: THREE.MeshBasicMaterial;
  eyeBase: THREE.Color;
}

/** Box whose front (+X) face is scaled relative to the back, for tapered muzzles and plates. */
function taperedBox(len: number, hBack: number, hFront: number, wBack: number, wFront: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1, 1, 1);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const t = x + 0.5;
    p.setXYZ(
      i,
      x * len,
      p.getY(i) * (hBack + (hFront - hBack) * t),
      p.getZ(i) * (wBack + (wFront - wBack) * t)
    );
  }
  g.computeVertexNormals();
  return g;
}

const AXIS_X = new THREE.Vector3(1, 0, 0);

/**
 * Build a sculpted 3D mesh by deforming a subdivided box/sphere with a custom callback.
 * Keeps smooth, continuous mecha contours instead of flat extruded slabs.
 */
function sculptedBox(
  sx: number,
  sy: number,
  sz: number,
  segX: number,
  segY: number,
  segZ: number,
  deform: (v: THREE.Vector3, nx: number, ny: number, nz: number) => void
): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(sx, sy, sz, segX, segY, segZ);
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const nx = v.x / (sx * 0.5);
    const ny = v.y / (sy * 0.5);
    const nz = v.z / (sz * 0.5);
    deform(v, nx, ny, nz);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Rebuilt Voltron-style Mecha Lion head using sculpted high-vertex 3D meshes.
 * Snout toward +X, top +Y, sides +-Z, ~130 units long, mouth centered around (42, -8, 0).
 */
export function buildMechaLion(armorHex: number, trimHex: number, eyeColor: THREE.Color): LionRig {
  const root = new THREE.Group();
  const mk = (color: number, emissive: number, ei: number, metal: number, rough: number, flat = false) =>
    new THREE.MeshStandardMaterial({
      color,
      emissive,
      emissiveIntensity: ei,
      metalness: metal,
      roughness: rough,
      flatShading: flat,
    });

  const armor = mk(armorHex, armorHex, 0.2, 0.58, 0.3, false);
  const armorFlat = mk(armorHex, armorHex, 0.2, 0.58, 0.32, true);
  const silver = mk(0xecf2fa, 0x161d29, 0.16, 0.52, 0.25, false);
  const dark = mk(0x10141c, 0x05070c, 0.2, 0.72, 0.35, false);
  const trim = mk(trimHex, trimHex, 0.3, 0.82, 0.24, true);
  const fangMat = mk(0xffffff, 0x99b0cc, 0.35, 0.22, 0.18, false);
  const eyeMat = new THREE.MeshBasicMaterial({ color: eyeColor.clone() });
  const mouthMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 0.6, 0.15) });

  const add = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    parent: THREE.Object3D = root
  ) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };

  // 1. Sculpted 3D Mecha Lion Helmet / Cranium (smoothly tapered dome + wide cheekbones + recessed eye sockets)
  const craniumGeo = sculptedBox(68, 56, 62, 16, 12, 14, (v, nx, ny, nz) => {
    const az = Math.abs(nz);
    // Round the box corners slightly into a heroic mecha helmet silhouette
    const r = Math.hypot(nx * 0.5, ny * 0.5, nz * 0.5);
    if (r > 0.85) {
      const pull = 1 - (r - 0.85) * 0.28;
      v.multiplyScalar(pull);
    }
    // Taper crown slightly narrower at the very top
    if (ny > 0.2) {
      v.z *= 1 - (ny - 0.2) * 0.24;
    }
    // Slope forehead aggressively forward & down toward nose bridge
    if (nx > 0.25 && ny > 0.1) {
      v.y -= (nx - 0.25) * (ny + 0.3) * 10;
    }
    // Flare cheekbones outward at mid-lower sides
    if (ny < 0.2 && ny > -0.7 && nx > -0.3 && nx < 0.6) {
      v.z *= 1 + (1 - Math.abs(ny + 0.2)) * 0.16;
    }
    // Carve fierce V-shaped eye sockets into the front-upper face
    if (nx > 0.55 && ny > -0.05 && ny < 0.55 && az > 0.18 && az < 0.82) {
      const browSlope = 0.22 + (az - 0.18) * 0.35; // lower near nose, higher outward
      if (ny < browSlope + 0.15) {
        v.x -= 9 * Math.sin(((az - 0.18) / 0.64) * Math.PI);
      }
    }
    // Taper back of skull smoothly into neck
    if (nx < -0.45) {
      const t = (-nx - 0.45) / 0.55;
      v.y *= 1 - t * 0.22;
      v.z *= 1 - t * 0.22;
    }
  });
  add(craniumGeo, armor, -4, 10, 0);

  // Clean metallic neck cuff at rear
  const neck = add(new THREE.CylinderGeometry(21, 24, 18, 24), silver, -40, 6, 0);
  neck.rotation.z = Math.PI / 2;

  // Subtle gold forehead crest
  add(taperedBox(22, 4.5, 3, 10, 7), trim, -4, 38, 0);

  // 2. Sculpted 3D Feline Upper Muzzle (two-lobed white/silver snout with philtrum groove)
  const muzzleGeo = sculptedBox(40, 22, 42, 14, 10, 16, (v, nx, ny, nz) => {
    const t = (nx + 1) * 0.5; // 0 at face, 1 at tip
    const az = Math.abs(nz);
    // Taper width slightly toward nose tip
    v.z *= 1.05 - t * 0.18;
    // Round the front corners into feline muzzle pads
    if (nx > 0.3) {
      const frontRound = (nx - 0.3) / 0.7;
      v.x -= az * az * frontRound * 6.5;
      v.y -= az * az * frontRound * 2.5;
    }
    // Two-lobed upper lip + center philtrum cleft under nose
    if (ny < 0.1 && nx > 0.2) {
      const lobe = Math.sin(az * Math.PI);
      v.y -= lobe * 3.5; // puff out the two whisker pads
      v.x += lobe * 2.5;
      if (az < 0.18) v.y += (1 - az / 0.18) * 3.0; // center lip cleft
    }
    // Round upper bridge smoothly
    if (ny > 0.3) {
      v.y -= az * az * 4.0;
    }
  });
  add(muzzleGeo, silver, 40, -1, 0);

  // Sharp inverted-triangle black feline nose sitting cleanly on top of the muzzle tip
  const noseGeo = sculptedBox(10, 9, 18, 6, 6, 8, (v, nx, ny, nz) => {
    const az = Math.abs(nz);
    // Inverted triangle: wide at top, pointed at bottom
    if (ny < 0) v.z *= 1 - (-ny) * 0.65;
    if (nx > 0) v.x -= az * az * 2.5;
    if (ny > 0) v.y -= az * az * 1.5;
  });
  add(noseGeo, dark, 58.5, 6.5, 0);

  // Deep dark mouth cavity + glowing plasma throat
  const throat = add(new THREE.CylinderGeometry(13, 15, 34, 24), dark, 28, -11, 0);
  throat.rotation.z = Math.PI / 2;
  const glow = add(new THREE.CylinderGeometry(8.5, 10, 18, 20), mouthMat, 18, -11, 0);
  glow.rotation.z = Math.PI / 2;

  // 3. Fierce V-slanted glowing eyes, angular cheek plates, sharp Voltron ears, high-vertex fangs
  for (const s of [1, -1]) {
    // Dark recessed eye mask
    const mask = add(new THREE.BoxGeometry(8, 10, 18), dark, 25, 16, s * 15.5);
    mask.rotation.set(-s * 0.32, -s * 0.28, 0);

    // Sharp glowing diamond/slanted predator eye
    const eyeGeo = sculptedBox(5, 6.5, 15, 4, 4, 6, (v, _nx, _ny, nz) => {
      // Taper both corners of the eye into sharp feline points
      v.y *= 1 - Math.abs(nz) * 0.68;
    });
    const eye = add(eyeGeo, eyeMat, 28.5, 16, s * 15.5);
    eye.rotation.set(-s * 0.34, -s * 0.28, 0);

    // Sculpted lower cheek silver plate (Voltron signature white side-cheek)
    const cheek = add(taperedBox(24, 14, 10, 10, 7), silver, 18, -7, s * 28);
    cheek.rotation.set(0, -s * 0.28, -0.08);

    // Sharp triangular Voltron mecha ears (colored outer shell, white inner ear)
    const earGeo = sculptedBox(18, 24, 8, 6, 8, 4, (v, _nx, ny) => {
      const t = (ny + 1) * 0.5; // 0 at base, 1 at tip
      v.x *= 1 - t * 0.82;
      v.z *= 1 - t * 0.65;
    });
    const ear = add(earGeo, armorFlat, -8, 42, s * 21);
    ear.rotation.set(s * 0.22, -s * 0.18, -0.1);

    const innerEarGeo = sculptedBox(11, 15, 4, 4, 6, 2, (v, _nx, ny) => {
      const t = (ny + 1) * 0.5;
      v.x *= 1 - t * 0.82;
    });
    const innerEar = add(innerEarGeo, silver, -6, 40, s * 22.8);
    innerEar.rotation.set(s * 0.22, -s * 0.18, -0.1);

    // High-vertex curved upper fangs
    const fang = add(new THREE.ConeGeometry(4.2, 18, 16), fangMat, 49, -17, s * 13.5);
    fang.rotation.z = Math.PI + 0.08;
    const fang2 = add(new THREE.ConeGeometry(2.6, 9.5, 12), fangMat, 38, -14, s * 14.5);
    fang2.rotation.z = Math.PI;
  }

  // Upper incisors
  for (const iz of [-5.5, 0, 5.5]) {
    const inc = add(new THREE.ConeGeometry(2.0, 6.5, 10), fangMat, 52, -13.5, iz);
    inc.rotation.z = Math.PI;
  }

  // 4. Sculpted U-shaped high-vertex lower jaw (opens wide to form Blazing Sword)
  const jaw = new THREE.Group();
  jaw.position.set(10, -16, 0);
  root.add(jaw);

  const jawGeo = sculptedBox(46, 16, 36, 14, 8, 14, (v, nx, ny, nz) => {
    const t = (nx + 1) * 0.5;
    const az = Math.abs(nz);
    // Taper chin width slightly forward and round the front chin
    v.z *= 1.0 - t * 0.16;
    if (nx > 0.35) {
      const f = (nx - 0.35) / 0.65;
      v.x -= az * az * f * 5.5;
    }
    // Round underside of chin
    if (ny < 0) {
      v.y += az * az * 3.5;
      if (nx > 0.4) v.y += ((nx - 0.4) / 0.6) * 2.5;
    }
    // Hollow out top center slightly for mouth floor
    if (ny > 0.2 && az < 0.65 && nx < 0.65) {
      v.y -= (1 - az / 0.65) * 4.5;
    }
  });
  add(jawGeo, silver, 22, -5, 0, jaw);

  // Dark inner mouth floor on lower jaw
  const jawFloor = add(new THREE.CylinderGeometry(10, 12, 34, 20), dark, 20, 1, 0, jaw);
  jawFloor.rotation.z = Math.PI / 2;

  for (const s of [1, -1]) {
    const lfang = add(new THREE.ConeGeometry(3.8, 15, 16), fangMat, 37, 9.5, s * 11, jaw);
    lfang.rotation.z = -0.08;
    add(new THREE.ConeGeometry(2.4, 8, 12), fangMat, 27, 7, s * 12, jaw);
  }
  for (const iz of [-4.5, 0, 4.5]) {
    add(new THREE.ConeGeometry(1.8, 5.5, 10), fangMat, 39, 6, iz, jaw);
  }

  return { root, jaw, eyeMat, mouthMat, eyeBase: eyeColor.clone() };
}

let sharedGltfLoader: GLTFLoader | null = null;

/**
 * Try to load a custom glTF/GLB lion head model from the candidate URLs (first available wins).
 * Normalizes scale to ~130 units long, orients +Z glTF forward -> +X snout, and aligns the mouth
 * to local (42, -8, 0) so updateLion anchors the mouth directly onto the palm/hilt.
 * Returns true if a model was loaded, false to silently keep the procedural fallback.
 */
export async function loadLionGltfIntoRig(
  rig: LionRig,
  urls: string[],
  tintHex?: number
): Promise<boolean> {
  if (!sharedGltfLoader) sharedGltfLoader = new GLTFLoader();

  for (const url of urls) {
    try {
      const head = await fetch(url, { method: 'HEAD' });
      const ct = head.headers.get('content-type') || '';
      if (!head.ok || ct.includes('text/html')) continue;

      const gltf = await sharedGltfLoader.loadAsync(url);
      const model = gltf.scene;

      // Hide procedural fallback meshes
      for (const child of rig.root.children) {
        child.visible = false;
      }

      // Standard glTF models face +Z; rotate +90deg around Y so snout faces +X
      const holder = new THREE.Group();
      model.rotation.y = Math.PI / 2;
      holder.add(model);
      holder.updateMatrixWorld(true);

      const box = new THREE.Box3().setFromObject(holder);
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 1e-4);
      const targetLen = 130;
      const s = targetLen / maxDim;
      holder.scale.setScalar(s);
      holder.updateMatrixWorld(true);

      // Center Y/Z and align front snout tip around x=+74 so mouth sits near local (42, -8, 0)
      const scaledBox = new THREE.Box3().setFromObject(holder);
      const center = scaledBox.getCenter(new THREE.Vector3());
      holder.position.set(74 - scaledBox.max.x, -center.y, -center.z);

      // If using a shared neutral model (e.g. /models/lion.glb), apply optional armor tint
      const isSharedModel = url.endsWith('/lion.glb');
      if (isSharedModel && tintHex !== undefined) {
        const tint = new THREE.Color(tintHex);
        model.traverse((obj) => {
          if (obj instanceof THREE.Mesh && obj.material) {
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const m of mats) {
              if ('color' in m && m.color instanceof THREE.Color) {
                m.color.lerp(tint, 0.45);
              }
            }
          }
        });
      }

      // Bind optional jaw node if the glTF exports one
      let jawNode: THREE.Object3D | null = null;
      model.traverse((obj) => {
        if (!jawNode && /jaw|mouth_lower/i.test(obj.name)) jawNode = obj;
      });
      if (jawNode) {
        rig.jaw = jawNode as THREE.Group;
      }

      rig.root.add(holder);
      return true;
    } catch {
      // Silently try next candidate URL or fall back to procedural mesh
    }
  }
  return false;
}
