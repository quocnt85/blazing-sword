import * as THREE from 'three';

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
 * Mecha lion head, snout toward +X, top +Y, sides +-Z, about 130 units long. Few large parts so the
 * silhouette reads at small size: big armour cranium, tapered light muzzle with dark nose, hinged jaw
 * with white fangs, slanted glowing eyes under brow ridges, upright ears, swept mane plates.
 */
export function buildMechaLion(armorHex: number, trimHex: number, eyeColor: THREE.Color): LionRig {
  const root = new THREE.Group();
  const mk = (color: number, emissive: number, ei: number, metal: number, rough: number) =>
    new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity: ei, metalness: metal, roughness: rough, flatShading: true });

  const armor = mk(armorHex, armorHex, 0.28, 0.35, 0.5);
  const maneCol = new THREE.Color(armorHex).multiplyScalar(0.6).getHex();
  const mane = mk(maneCol, maneCol, 0.2, 0.4, 0.5);
  const light = mk(0x6d7686, 0x10151d, 0.15, 0.4, 0.45);
  const dark = mk(0x1a202c, 0x080c12, 0.5, 0.6, 0.4);
  const trim = mk(trimHex, trimHex, 0.35, 0.8, 0.3);
  const fangMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xaaaaaa, emissiveIntensity: 0.6, metalness: 0.1, roughness: 0.3, flatShading: true });
  const eyeMat = new THREE.MeshBasicMaterial({ color: eyeColor.clone() });
  const mouthMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 0.6, 0.15) });

  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = root) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };

  // cranium (largest armour-coloured mass) and forehead crest
  add(taperedBox(64, 62, 52, 60, 48), armor, -8, 8, 0);
  add(taperedBox(44, 7, 5, 12, 8), trim, -2, 42, 0);

  // muzzle tapering forward, dark nose tip
  add(taperedBox(50, 30, 20, 38, 24), light, 46, 0, 0);
  add(new THREE.BoxGeometry(12, 11, 20), dark, 74, 6, 0);
  add(new THREE.BoxGeometry(34, 3, 24), mouthMat, 44, -13, 0);

  for (const s of [1, -1]) {
    // brow ridge and slanted eye
    const brow = add(new THREE.BoxGeometry(30, 9, 14), dark, 16, 27, s * 20);
    brow.rotation.set(0, -s * 0.3, -0.2);
    const eye = add(new THREE.BoxGeometry(20, 8, 7), eyeMat, 18, 16, s * 25);
    eye.rotation.set(0, -s * 0.2, -0.38);
    // upright ears
    const ear = add(new THREE.ConeGeometry(15, 40, 4), armor, -16, 54, s * 22);
    ear.rotation.set(s * 0.12, 0.4, 0.1);
    // upper fangs
    const fang = add(new THREE.ConeGeometry(4.5, 20, 4), fangMat, 62, -18, s * 11);
    fang.rotation.z = Math.PI;
  }

  // mane: a few big swept plates
  const plates = 6;
  for (let i = 0; i < plates; i++) {
    const phi = (i / plates) * Math.PI * 2 + 0.3;
    const d = new THREE.Vector3(-0.8, Math.cos(phi) * 0.7, Math.sin(phi) * 0.7).normalize();
    const len = 46;
    const m = add(taperedBox(len, 8, 3, 30, 12), mane, -34 + d.x * len * 0.45, Math.cos(phi) * 28 + d.y * len * 0.45, Math.sin(phi) * 28 + d.z * len * 0.45);
    m.quaternion.setFromUnitVectors(AXIS_X, d);
  }

  // hinged lower jaw
  const jaw = new THREE.Group();
  jaw.position.set(6, -20, 0);
  root.add(jaw);
  add(taperedBox(56, 18, 11, 32, 24), light, 28, -3, 0, jaw);
  for (const s of [1, -1]) {
    add(new THREE.ConeGeometry(4.2, 17, 4), fangMat, 52, 10, s * 8, jaw);
  }

  return { root, jaw, eyeMat, mouthMat, eyeBase: eyeColor.clone() };
}
