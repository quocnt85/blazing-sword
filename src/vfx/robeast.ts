import * as THREE from 'three';
import { GestureFrame, RobeastEvent, Vec2 } from '../types';

const MAX_REGULAR = 2;
const SPLIT_POOL = 6;
const HITS_FOR_BOSS = 5;
const WAVE_COOLDOWN = 2.5;
const LOCAL_RADIUS = 50;
const SWEEP_FRACS = [0.25, 0.5, 0.75] as const;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const safeNum = (v: unknown, d: number): number => (typeof v === 'number' && isFinite(v) ? v : d);
const easeOut3 = (t: number): number => {
  const c = clamp(t, 0, 1);
  return 1 - Math.pow(1 - c, 3);
};

function distSqPointToSegment(
  px: number, py: number,
  ax: number, ay: number,
  bx: number, by: number
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-6) {
    const dx = px - ax;
    const dy = py - ay;
    return dx * dx + dy * dy;
  }
  const t = clamp(((px - ax) * vx + (py - ay) * vy) / lenSq, 0, 1);
  const cx = ax + vx * t;
  const cy = ay + vy * t;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

export interface RobeastHitJuice {
  x: number;
  y: number;
  dx: number;
  dy: number;
  isBoss: boolean;
  broken: boolean;
  heavy: boolean;
}

export interface RobeastUpdateInput {
  sdt: number;
  width: number;
  height: number;
  refScale: number;
  wielding: boolean;
  frame: GestureFrame;
  prevTipScreen: Vec2 | null;
  prevHiltScreen?: Vec2 | null;
  forceHeavy: boolean;
  forceUltimate: boolean;
  onEvent?: (ev: RobeastEvent) => void;
}

interface RegularTarget {
  active: boolean;
  phase: 'enter' | 'hover' | 'leave' | 'retreat';
  timer: number;
  enterDur: number;
  hoverDur: number;
  leaveDur: number;
  startX: number;
  startY: number;
  startZ: number;
  anchorX: number;
  anchorY: number;
  exitX: number;
  exitY: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  scale: number;
  seed: number;
  missSent: boolean;
  root: THREE.Group;
  core: THREE.Mesh;
  ring1: THREE.Group;
  ring2: THREE.Group;
  armor: THREE.Group;
}

interface BossTarget {
  active: boolean;
  hp: number;
  maxHp: number;
  timer: number;
  enterDur: number;
  hitCooldown: number;
  flashTimer: number;
  recoil: number;
  x: number;
  y: number;
  z: number;
  anchorX: number;
  anchorY: number;
  radius: number;
  scale: number;
  root: THREE.Group;
  core: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  ring1: THREE.Group;
  ring2: THREE.Group;
  ring3: THREE.Group;
  armor: THREE.Group;
  shieldL: THREE.Mesh;
  shieldR: THREE.Mesh;
  armorMat: THREE.MeshStandardMaterial;
}

interface SplitHalf {
  group: THREE.Group;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
}

interface SplitPair {
  active: boolean;
  age: number;
  maxLife: number;
  baseScale: number;
  root: THREE.Group;
  a: SplitHalf;
  b: SplitHalf;
  mats: Array<THREE.MeshStandardMaterial | THREE.MeshBasicMaterial>;
}

/**
 * 3D Robeast mini-game manager (floating armored energy cores + boss waves).
 * All mesh positions live in WebGL world px (Y up); emitted RobeastEvent coords are screen px (Y down).
 */
export class RobeastSystem {
  public readonly group = new THREE.Group();

  private regulars: RegularTarget[] = [];
  private boss: BossTarget;
  private splits: SplitPair[] = [];

  private score = 0;
  private combo = 0;
  private hitsInWave = 0;
  private spawnTimer = 0.45;
  private waveCooldown = 0;
  private sideToggle = 1;
  private elapsed = 0;
  private hitsScratch: RobeastHitJuice[] = [];
  private prevHilt: Vec2 | null = null;
  private prevTip: Vec2 | null = null;

  constructor() {
    this.group.visible = false;

    for (let i = 0; i < MAX_REGULAR; i++) {
      const t = this.buildRegularTarget(i);
      t.root.visible = false;
      this.group.add(t.root);
      this.regulars.push(t);
    }

    this.boss = this.buildBossTarget();
    this.boss.root.visible = false;
    this.group.add(this.boss.root);

    for (let i = 0; i < SPLIT_POOL; i++) {
      const s = this.buildSplitPair();
      s.root.visible = false;
      this.group.add(s.root);
      this.splits.push(s);
    }
  }

  public setVisible(visible: boolean): void {
    this.group.visible = visible;
    if (!visible) {
      this.prevHilt = null;
      this.prevTip = null;
    }
  }

  public reset(): void {
    this.score = 0;
    this.combo = 0;
    this.hitsInWave = 0;
    this.spawnTimer = 0.45;
    this.waveCooldown = 0;
    this.prevHilt = null;
    this.prevTip = null;
    for (const r of this.regulars) {
      r.active = false;
      r.root.visible = false;
    }
    this.boss.active = false;
    this.boss.root.visible = false;
    for (const s of this.splits) {
      s.active = false;
      s.root.visible = false;
    }
  }

  public update(input: RobeastUpdateInput): RobeastHitJuice[] {
    const hits = this.hitsScratch;
    hits.length = 0;

    const { sdt, width, height, refScale, wielding, frame, prevTipScreen, prevHiltScreen, onEvent } = input;
    this.group.visible = wielding;
    if (!wielding) {
      this.prevHilt = null;
      this.prevTip = null;
      return hits;
    }

    this.elapsed += sdt;

    // 1. Update wave / spawn timers (simulation clock)
    if (sdt > 0) {
      if (this.waveCooldown > 0) {
        this.waveCooldown -= sdt;
        if (this.waveCooldown <= 0) {
          this.waveCooldown = 0;
          this.hitsInWave = 0;
          this.spawnTimer = 0.1;
        }
      } else if (!this.boss.active && this.hitsInWave < HITS_FOR_BOSS) {
        let activeCount = 0;
        for (const r of this.regulars) {
          if (r.active) activeCount++;
        }
        if (activeCount < MAX_REGULAR) {
          this.spawnTimer -= sdt;
          if (this.spawnTimer <= 0) {
            this.spawnRegular(width, height, refScale, frame);
            this.spawnTimer = activeCount === 0 ? 0.55 : 0.95 + Math.random() * 0.55;
          }
        }
      }
    }

    // 2. Step target trajectories & visual animations
    this.stepRegulars(sdt, width, height, onEvent);
    this.stepBoss(sdt, width, height, refScale);
    this.stepSplits(sdt);

    // 3. Collision detection against sword segment / slash
    const hasHeavyEvt =
      input.forceHeavy ||
      input.forceUltimate ||
      frame.events.includes('SLASH_HEAVY') ||
      frame.events.includes('ULTIMATE_SLASH');
    const isUltimate = input.forceUltimate || frame.events.includes('ULTIMATE_SLASH');
    const swingNorm = typeof frame.swingNorm === 'number' && isFinite(frame.swingNorm) ? frame.swingNorm : 0;

    const hx = safeNum(frame.hiltPos?.x, width * 0.5);
    const hy = height - safeNum(frame.hiltPos?.y, height * 0.5);
    const tx = safeNum(frame.tipPos?.x, hx);
    const ty = height - safeNum(frame.tipPos?.y, height * 0.5);

    if (swingNorm > 0.45 || hasHeavyEvt) {
      let ptx = tx;
      let pty = ty;
      let hasPrevTipPos = false;
      if (prevTipScreen) {
        ptx = safeNum(prevTipScreen.x, tx);
        pty = height - safeNum(prevTipScreen.y, height - ty);
        hasPrevTipPos = true;
      } else if (prevTipScreen === undefined && this.prevTip) {
        ptx = this.prevTip.x;
        pty = this.prevTip.y;
        hasPrevTipPos = true;
      }

      let phx = hx;
      let phy = hy;
      let hasPrevHiltPos = false;
      if (prevHiltScreen) {
        phx = safeNum(prevHiltScreen.x, hx);
        phy = height - safeNum(prevHiltScreen.y, height - hy);
        hasPrevHiltPos = true;
      } else if (hasPrevTipPos && this.prevHilt) {
        phx = this.prevHilt.x;
        phy = this.prevHilt.y;
        hasPrevHiltPos = true;
      }

      const hasPrevTip = hasPrevTipPos && Math.hypot(tx - ptx, ty - pty) > 2;
      const hasPrevBlade =
        (hasPrevTipPos || hasPrevHiltPos) &&
        (Math.hypot(tx - ptx, ty - pty) > 2 || Math.hypot(hx - phx, hy - phy) > 2);

      let sfx = tx;
      let sfy = ty;
      let stx = tx;
      let sty = ty;
      let hasSlashSeg = false;
      if (frame.slash) {
        sfx = safeNum(frame.slash.from?.x, tx);
        sfy = height - safeNum(frame.slash.from?.y, height - ty);
        stx = safeNum(frame.slash.to?.x, tx);
        sty = height - safeNum(frame.slash.to?.y, height - ty);
        hasSlashSeg = true;
      }

      const dir = this.resolveSlashDir(frame, hx, hy, tx, ty, ptx, pty, hasPrevTip);

      // Extended cut segment for screen-splitting Ultimate Slash
      let ux1 = sfx;
      let uy1 = sfy;
      let ux2 = stx;
      let uy2 = sty;
      if (isUltimate) {
        const diag = Math.hypot(width, height);
        const cx = hasSlashSeg ? (sfx + stx) * 0.5 : (hx + tx) * 0.5;
        const cy = hasSlashSeg ? (sfy + sty) * 0.5 : (hy + ty) * 0.5;
        ux1 = cx - dir.x * diag;
        uy1 = cy - dir.y * diag;
        ux2 = cx + dir.x * diag;
        uy2 = cy + dir.y * diag;
      }

      const padding = refScale * 0.4;
      const bladePad = hasHeavyEvt ? Math.max(padding, refScale * 0.52) : padding;

      const hitsSegment = (cx: number, cy: number, r: number): boolean => {
        const rr = (r + bladePad) * (r + bladePad);
        if (distSqPointToSegment(cx, cy, hx, hy, tx, ty) <= rr) return true;
        if (hasPrevBlade) {
          for (let i = 0; i < SWEEP_FRACS.length; i++) {
            const f = SWEEP_FRACS[i];
            const ihx = phx + (hx - phx) * f;
            const ihy = phy + (hy - phy) * f;
            const itx = ptx + (tx - ptx) * f;
            const ity = pty + (ty - pty) * f;
            if (distSqPointToSegment(cx, cy, ihx, ihy, itx, ity) <= rr) return true;
          }
          if (hasPrevTip && distSqPointToSegment(cx, cy, ptx, pty, tx, ty) <= rr) return true;
        }
        if (hasSlashSeg && distSqPointToSegment(cx, cy, sfx, sfy, stx, sty) <= rr) return true;
        if (isUltimate && distSqPointToSegment(cx, cy, ux1, uy1, ux2, uy2) <= rr) return true;
        return false;
      };

      // Check regular targets
      let bossJustSpawned = false;
      for (const r of this.regulars) {
        if (!r.active || r.phase === 'leave' || r.phase === 'retreat') continue;
        if (r.phase === 'enter' && r.timer < r.enterDur * 0.25) continue;
        if (!hitsSegment(r.x, r.y, r.radius)) continue;

        r.active = false;
        r.root.visible = false;
        this.spawnSplit(r.x, r.y, r.z, r.scale, dir.x, dir.y, false, refScale);

        this.combo += 1;
        this.score += (hasHeavyEvt ? 150 : 100) + (this.combo - 1) * 50;
        this.hitsInWave += 1;

        onEvent?.({
          type: 'HIT',
          combo: this.combo,
          score: this.score,
          pos: { x: r.x, y: height - r.y },
          dir: { x: dir.x, y: -dir.y },
        });

        hits.push({
          x: r.x,
          y: r.y,
          dx: dir.x,
          dy: dir.y,
          isBoss: false,
          broken: true,
          heavy: hasHeavyEvt,
        });

        if (this.hitsInWave >= HITS_FOR_BOSS && !this.boss.active) {
          this.spawnBoss(width, height, refScale, frame, onEvent);
          bossJustSpawned = true;
        }
      }

      // Check boss target (skip on the exact spawn frame so 5th hit doesn't double-hit spawn)
      if (!bossJustSpawned && this.boss.active && this.boss.hitCooldown <= 0) {
        const b = this.boss;
        const readyToHit = b.timer >= b.enterDur * 0.25;
        if (readyToHit && hitsSegment(b.x, b.y, b.radius)) {
          const damage = hasHeavyEvt ? 2 : 1;
          b.hp -= damage;

          if (b.hp > 0) {
            b.hitCooldown = 0.28;
            b.flashTimer = 0.3;
            b.recoil = 1.0;
            this.combo += 1;
            this.score += 200 + (this.combo - 1) * 50;

            onEvent?.({
              type: 'HIT',
              combo: this.combo,
              score: this.score,
              pos: { x: b.x, y: height - b.y },
              dir: { x: dir.x, y: -dir.y },
            });

            hits.push({
              x: b.x,
              y: b.y,
              dx: dir.x,
              dy: dir.y,
              isBoss: true,
              broken: false,
              heavy: false,
            });
          } else {
            b.active = false;
            b.root.visible = false;
            this.spawnSplit(b.x, b.y, b.z, b.scale, dir.x, dir.y, true, refScale);

            this.combo += 1;
            this.score += 500 + this.combo * 100;
            this.hitsInWave = 0;
            this.waveCooldown = WAVE_COOLDOWN;

            onEvent?.({
              type: 'BOSS_BREAK',
              combo: this.combo,
              score: this.score,
              pos: { x: b.x, y: height - b.y },
              dir: { x: dir.x, y: -dir.y },
            });

            hits.push({
              x: b.x,
              y: b.y,
              dx: dir.x,
              dy: dir.y,
              isBoss: true,
              broken: true,
              heavy: hasHeavyEvt,
            });
          }
        }
      }
    }

    if (!this.prevHilt) this.prevHilt = { x: hx, y: hy };
    else {
      this.prevHilt.x = hx;
      this.prevHilt.y = hy;
    }
    if (!this.prevTip) this.prevTip = { x: tx, y: ty };
    else {
      this.prevTip.x = tx;
      this.prevTip.y = ty;
    }

    return hits;
  }

  private resolveSlashDir(
    frame: GestureFrame,
    hx: number, hy: number,
    tx: number, ty: number,
    ptx: number, pty: number,
    hasPrevTip: boolean
  ): Vec2 {
    if (frame.slash) {
      const sdx = safeNum(frame.slash.dir?.x, 0);
      const sdy = -safeNum(frame.slash.dir?.y, 0);
      const sl = Math.hypot(sdx, sdy);
      if (sl > 0.1) return { x: sdx / sl, y: sdy / sl };
    }
    if (hasPrevTip) {
      const vx = tx - ptx;
      const vy = ty - pty;
      const vl = Math.hypot(vx, vy);
      if (vl > 2) return { x: vx / vl, y: vy / vl };
    }
    const bx = tx - hx;
    const by = ty - hy;
    const bl = Math.hypot(bx, by) || 1;
    // Perpendicular to the blade axis
    return { x: -by / bl, y: bx / bl };
  }

  // ------------------------------------------------------------------ spawning

  private spawnRegular(width: number, height: number, refScale: number, frame: GestureFrame): void {
    const slot = this.regulars.find((r) => !r.active);
    if (!slot) return;

    const radius = clamp(refScale * 0.68, 26, Math.min(width, height) * 0.11);
    const scale = radius / LOCAL_RADIUS;

    const padX = Math.max(radius * 1.5, width * 0.14);
    const padY = Math.max(radius * 1.5, height * 0.16);

    const hx = safeNum(frame.hiltPos?.x, width * 0.5);
    const hy = height - safeNum(frame.hiltPos?.y, height * 0.65);
    const len = safeNum(frame.length, refScale * 5.2);
    const reach = clamp(len > 10 ? len : refScale * 5.2, refScale * 3.5, Math.min(width, height) * 0.62);

    // Pick a reachable anchor inside the viewport, avoiding overlap with the other active target
    const other = this.regulars.find((r) => r.active && r !== slot);
    let ax = width * 0.5;
    let ay = height * 0.52;
    const ySign = hy > height * 0.62 ? -1 : 1;
    for (let attempt = 0; attempt < 8; attempt++) {
      const ang = Math.PI * (0.15 + Math.random() * 0.7) + (this.sideToggle > 0 ? 0 : Math.PI * 0.12);
      const dist = reach * (0.42 + Math.random() * 0.45);
      const candX = clamp(hx + Math.cos(ang) * dist * this.sideToggle, padX, Math.max(padX + 1, width - padX));
      const candY = clamp(hy + ySign * Math.sin(ang) * dist * 0.85, padY, Math.max(padY + 1, height - padY));
      ax = candX;
      ay = candY;
      if (!other || Math.hypot(ax - other.anchorX, ay - other.anchorY) > radius * 2.8) {
        break;
      }
    }

    const side = this.sideToggle;
    this.sideToggle *= -1;

    slot.active = true;
    slot.phase = 'enter';
    slot.timer = 0;
    slot.enterDur = 0.58;
    slot.hoverDur = 4.6;
    slot.leaveDur = 0.55;
    slot.startX = side > 0 ? -radius * 2.2 : width + radius * 2.2;
    slot.startY = clamp(ay + (Math.random() - 0.5) * height * 0.25, padY, height - padY);
    slot.startZ = -220;
    slot.anchorX = ax;
    slot.anchorY = ay;
    slot.exitX = side > 0 ? width + radius * 2.4 : -radius * 2.4;
    slot.exitY = clamp(ay + refScale * 1.4, padY * 0.5, height - padY * 0.5);
    slot.x = slot.startX;
    slot.y = slot.startY;
    slot.z = slot.startZ;
    slot.radius = radius;
    slot.scale = scale;
    slot.seed = Math.random() * 10;
    slot.missSent = false;

    slot.root.visible = true;
    slot.root.position.set(slot.x, slot.y, slot.z);
    slot.root.scale.setScalar(scale * 0.35);
  }

  private spawnBoss(
    width: number,
    height: number,
    refScale: number,
    frame: GestureFrame,
    onEvent?: (ev: RobeastEvent) => void
  ): void {
    // Retreat any remaining regular targets gracefully without firing MISS
    for (const r of this.regulars) {
      if (r.active) {
        r.phase = 'retreat';
        r.timer = 0;
        r.leaveDur = 0.4;
        r.missSent = true;
      }
    }

    const radius = clamp(refScale * 1.25, 52, Math.min(width, height) * 0.19);
    const scale = radius / LOCAL_RADIUS;
    const hx = safeNum(frame.hiltPos?.x, width * 0.5);
    const hy = height - safeNum(frame.hiltPos?.y, height * 0.65);
    // Center of screen, slightly biased toward player reach if near edge
    const cx = clamp(width * 0.5 * 0.8 + hx * 0.2, width * 0.35, width * 0.65);
    const cy = clamp(height * 0.52 * 0.8 + (hy + refScale * 2.2) * 0.2, height * 0.36, height * 0.64);

    const b = this.boss;
    b.active = true;
    b.hp = 2;
    b.maxHp = 2;
    b.timer = 0;
    b.enterDur = 0.55;
    b.hitCooldown = 0.35;
    b.flashTimer = 0;
    b.recoil = 0;
    b.anchorX = cx;
    b.anchorY = cy;
    b.x = cx;
    b.y = cy;
    b.z = -520;
    b.radius = radius;
    b.scale = scale;

    b.shieldL.visible = true;
    b.shieldR.visible = true;
    b.coreMat.color.setRGB(2.8, 0.32, 0.75);
    b.armorMat.emissive.setHex(0x4a0b24);
    b.armorMat.emissiveIntensity = 0.45;
    b.root.visible = true;
    b.root.position.set(b.x, b.y, b.z);
    b.root.scale.setScalar(scale * 0.2);

    onEvent?.({
      type: 'BOSS_SPAWN',
      combo: this.combo,
      score: this.score,
      pos: { x: cx, y: height - cy },
    });
  }

  private spawnSplit(
    x: number, y: number, z: number, scale: number,
    dx: number, dy: number, isBoss: boolean, refScale: number
  ): void {
    let slot = this.splits.find((s) => !s.active);
    if (!slot) {
      slot = this.splits.reduce((a, b) => (a.age > b.age ? a : b));
    }
    slot.active = true;
    slot.age = 0;
    slot.maxLife = isBoss ? 0.9 : 0.72;
    slot.baseScale = scale;

    slot.root.visible = true;
    slot.root.position.set(x, y, z + 5);
    slot.root.rotation.set(0, 0, Math.atan2(dy, dx));
    slot.root.scale.setScalar(scale);

    // Halves separate perpendicularly to the cut line (local +Y and -Y)
    const sepSpeed = (isBoss ? 5.0 : 4.2) * (refScale / scale);
    const fwdSpeed = (isBoss ? 1.6 : 1.3) * (refScale / scale);

    slot.a.group.position.set(0, 4, 0);
    slot.a.group.rotation.set(0, 0, 0);
    slot.a.vx = fwdSpeed;
    slot.a.vy = sepSpeed;
    slot.a.vz = 40;
    slot.a.rx = (Math.random() - 0.5) * 3.5;
    slot.a.ry = (Math.random() - 0.5) * 3.5;
    slot.a.rz = 2.4 + Math.random() * 2.0;

    slot.b.group.position.set(0, -4, 0);
    slot.b.group.rotation.set(0, 0, 0);
    slot.b.vx = fwdSpeed * 0.7;
    slot.b.vy = -sepSpeed;
    slot.b.vz = -20;
    slot.b.rx = (Math.random() - 0.5) * 3.5;
    slot.b.ry = (Math.random() - 0.5) * 3.5;
    slot.b.rz = -(2.4 + Math.random() * 2.0);

    for (const m of slot.mats) {
      m.opacity = 1;
    }
  }

  // ------------------------------------------------------------------ step animations

  private stepRegulars(sdt: number, width: number, height: number, onEvent?: (ev: RobeastEvent) => void): void {
    const hoverAmp = Math.min(width, height) * 0.024;
    for (const r of this.regulars) {
      if (!r.active) continue;
      if (sdt > 0) {
        r.timer += sdt;
        if (r.phase === 'enter') {
          const p = easeOut3(r.timer / r.enterDur);
          r.x = r.startX + (r.anchorX - r.startX) * p;
          r.y = r.startY + (r.anchorY - r.startY) * p;
          r.z = r.startZ + (-45 - r.startZ) * p;
          r.root.scale.setScalar(r.scale * (0.35 + 0.65 * p));
          if (r.timer >= r.enterDur) {
            r.phase = 'hover';
            r.timer = 0;
            r.z = -45;
            r.root.scale.setScalar(r.scale);
          }
        } else if (r.phase === 'hover') {
          const t = this.elapsed + r.seed;
          r.x = r.anchorX + Math.sin(t * 2.1) * hoverAmp;
          r.y = r.anchorY + Math.cos(t * 2.8) * hoverAmp * 0.7;
          r.z = -45 + Math.sin(t * 1.7) * 14;
          if (r.timer >= r.hoverDur) {
            r.phase = 'leave';
            r.timer = 0;
            r.startX = r.x;
            r.startY = r.y;
            if (!r.missSent) {
              r.missSent = true;
              this.combo = 0;
              onEvent?.({ type: 'MISS', combo: 0, score: this.score });
            }
          }
        } else {
          // leave or retreat
          const p = clamp(r.timer / r.leaveDur, 0, 1);
          const e = p * p;
          if (r.phase === 'leave') {
            r.x = r.startX + (r.exitX - r.startX) * e;
            r.y = r.startY + (r.exitY - r.startY) * e;
          }
          r.z = -45 - e * 240;
          r.root.scale.setScalar(r.scale * Math.max(0.05, 1 - e));
          if (r.timer >= r.leaveDur) {
            r.active = false;
            r.root.visible = false;
            continue;
          }
        }

        // Rotate core, rings, and bob outer armor
        r.core.rotation.y += sdt * 2.8;
        r.core.rotation.x += sdt * 1.9;
        r.ring1.rotation.z += sdt * 3.4;
        r.ring1.rotation.x = Math.sin(this.elapsed * 1.8 + r.seed) * 0.5;
        r.ring2.rotation.y -= sdt * 4.1;
        r.ring2.rotation.z += sdt * 1.6;
        r.armor.rotation.y = Math.sin(this.elapsed * 2.4 + r.seed) * 0.25;
        r.armor.rotation.z = Math.cos(this.elapsed * 1.9 + r.seed) * 0.12;
      }

      const pulse = 1 + 0.1 * Math.sin(this.elapsed * 9 + r.seed);
      r.core.scale.setScalar(pulse);
      r.root.position.set(r.x, r.y, r.z);
    }
  }

  private stepBoss(sdt: number, width: number, height: number, refScale: number): void {
    const b = this.boss;
    if (!b.active) return;

    if (sdt > 0) {
      b.timer += sdt;
      if (b.hitCooldown > 0) b.hitCooldown = Math.max(0, b.hitCooldown - sdt);
      if (b.flashTimer > 0) b.flashTimer = Math.max(0, b.flashTimer - sdt);
      b.recoil *= Math.exp(-sdt * 10);

      const enterP = easeOut3(b.timer / b.enterDur);
      const bob = refScale * 0.18;
      const recoilOff = b.recoil * refScale * 0.32;
      b.x = b.anchorX + Math.sin(this.elapsed * 1.6) * bob + (Math.random() - 0.5) * recoilOff;
      b.y = b.anchorY + Math.cos(this.elapsed * 2.2) * bob * 0.65 + (Math.random() - 0.5) * recoilOff;
      b.z = -520 + (465) * enterP - recoilOff * 1.5;

      const damaged = b.hp < b.maxHp;
      const spinMult = damaged ? 2.1 : 1.0;

      b.core.rotation.y += sdt * 3.2 * spinMult;
      b.core.rotation.x += sdt * 2.4 * spinMult;
      b.ring1.rotation.z += sdt * 3.0 * spinMult;
      b.ring1.rotation.y += sdt * 1.2 * spinMult;
      b.ring2.rotation.x -= sdt * 3.8 * spinMult;
      b.ring2.rotation.z += sdt * 1.5 * spinMult;
      b.ring3.rotation.y += sdt * 4.5 * spinMult;
      b.armor.rotation.y = Math.sin(this.elapsed * 2.0) * 0.22;
      b.armor.rotation.z = Math.cos(this.elapsed * 1.5) * 0.1 + b.recoil * 0.25;

      b.shieldL.visible = !damaged;
      b.shieldR.visible = true;
      if (damaged) {
        b.shieldR.rotation.z = 0.25 + Math.sin(this.elapsed * 18) * 0.08;
      } else {
        b.shieldR.rotation.z = 0;
      }

      if (b.flashTimer > 0) {
        b.coreMat.color.setRGB(3.6, 2.2, 1.4);
        b.armorMat.emissive.setHex(0xff3322);
        b.armorMat.emissiveIntensity = 1.4;
      } else if (damaged) {
        const f = 0.5 + 0.5 * Math.sin(this.elapsed * 20);
        b.coreMat.color.setRGB(3.2, 0.35 + f * 0.4, 0.3);
        b.armorMat.emissive.setHex(0xaa1111);
        b.armorMat.emissiveIntensity = 0.55 + f * 0.5;
      } else {
        b.coreMat.color.setRGB(2.8, 0.32, 0.75);
        b.armorMat.emissive.setHex(0x4a0b24);
        b.armorMat.emissiveIntensity = 0.45;
      }

      b.root.scale.setScalar(b.scale * (0.2 + 0.8 * enterP));
    }

    const pulse = 1 + (b.hp < b.maxHp ? 0.16 : 0.1) * Math.sin(this.elapsed * 11);
    b.core.scale.setScalar(pulse);
    b.root.position.set(b.x, b.y, b.z);
    void width;
    void height;
  }

  private stepSplits(sdt: number): void {
    for (const s of this.splits) {
      if (!s.active) continue;
      if (sdt > 0) {
        s.age += sdt;
        if (s.age >= s.maxLife) {
          s.active = false;
          s.root.visible = false;
          continue;
        }
        const p = s.age / s.maxLife;
        const damp = Math.exp(-sdt * 2.4);
        for (const h of [s.a, s.b]) {
          h.vx *= damp;
          h.vy *= damp;
          h.vz *= damp;
          h.group.position.x += h.vx * sdt;
          h.group.position.y += h.vy * sdt;
          h.group.position.z += h.vz * sdt;
          h.group.rotation.x += h.rx * sdt;
          h.group.rotation.y += h.ry * sdt;
          h.group.rotation.z += h.rz * sdt;
        }
        const fade = Math.max(0, 1 - Math.pow(p, 1.7));
        for (const m of s.mats) {
          m.opacity = fade;
        }
        s.root.scale.setScalar(s.baseScale * (1 - 0.18 * p));
      }
    }
  }

  // ------------------------------------------------------------------ 3D builders

  private buildRegularTarget(variant: number): RegularTarget {
    const root = new THREE.Group();
    const gunmetal = new THREE.MeshStandardMaterial({
      color: 0x2a3142,
      emissive: 0x180a22,
      emissiveIntensity: 0.4,
      metalness: 0.85,
      roughness: 0.25,
      flatShading: true,
    });
    const crimson = new THREE.MeshStandardMaterial({
      color: variant % 2 === 0 ? 0x9b1c48 : 0x6b21a8,
      emissive: 0x3b0724,
      emissiveIntensity: 0.45,
      metalness: 0.65,
      roughness: 0.3,
      flatShading: true,
    });
    const coreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.6, 0.35, 1.15),
    });
    const ringGlowMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.9, 0.45, 1.5),
    });
    const eyeMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.9, 0.22, 0.25),
    });

    // Faceted glowing energy core
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(18, 0), coreMat);
    root.add(core);

    // Outer rotating armored gyro ring
    const ring1 = new THREE.Group();
    ring1.add(new THREE.Mesh(new THREE.TorusGeometry(33, 3.6, 6, 18), gunmetal));
    for (let i = 0; i < 4; i++) {
      const ang = (i / 4) * Math.PI * 2;
      const fin = new THREE.Mesh(new THREE.BoxGeometry(9, 9, 8), crimson);
      fin.position.set(Math.cos(ang) * 35, Math.sin(ang) * 35, 0);
      fin.rotation.z = ang;
      ring1.add(fin);
    }
    root.add(ring1);

    // Inner cross-axis glowing energy ring
    const ring2 = new THREE.Group();
    ring2.rotation.x = Math.PI * 0.35;
    ring2.add(new THREE.Mesh(new THREE.TorusGeometry(25, 2.2, 6, 18), ringGlowMat));
    root.add(ring2);

    // Outer mecha armor cowls + horns + visor eyes
    const armor = new THREE.Group();
    const topPlate = new THREE.Mesh(new THREE.BoxGeometry(44, 14, 24), crimson);
    topPlate.position.set(0, 26, 4);
    armor.add(topPlate);

    const botPlate = new THREE.Mesh(new THREE.BoxGeometry(36, 12, 22), gunmetal);
    botPlate.position.set(0, -25, 4);
    armor.add(botPlate);

    for (const s of [1, -1]) {
      const horn = new THREE.Mesh(new THREE.ConeGeometry(8, 28, 4), crimson);
      horn.position.set(s * 24, 34, 2);
      horn.rotation.z = -s * 0.5;
      armor.add(horn);

      const cheek = new THREE.Mesh(new THREE.BoxGeometry(12, 24, 18), gunmetal);
      cheek.position.set(s * 26, -2, 4);
      armor.add(cheek);

      const eye = new THREE.Mesh(new THREE.BoxGeometry(10, 4.5, 5), eyeMat);
      eye.position.set(s * 11, 10, 17);
      eye.rotation.z = -s * 0.24;
      armor.add(eye);
    }
    root.add(armor);

    return {
      active: false,
      phase: 'enter',
      timer: 0,
      enterDur: 0.6,
      hoverDur: 4.5,
      leaveDur: 0.55,
      startX: 0,
      startY: 0,
      startZ: -200,
      anchorX: 0,
      anchorY: 0,
      exitX: 0,
      exitY: 0,
      x: 0,
      y: 0,
      z: -45,
      radius: LOCAL_RADIUS,
      scale: 1,
      seed: 0,
      missSent: false,
      root,
      core,
      ring1,
      ring2,
      armor,
    };
  }

  private buildBossTarget(): BossTarget {
    const root = new THREE.Group();
    const darkMetal = new THREE.MeshStandardMaterial({
      color: 0x1e2433,
      emissive: 0x14081c,
      emissiveIntensity: 0.5,
      metalness: 0.9,
      roughness: 0.22,
      flatShading: true,
    });
    const armorMat = new THREE.MeshStandardMaterial({
      color: 0x8b1438,
      emissive: 0x4a0b24,
      emissiveIntensity: 0.45,
      metalness: 0.72,
      roughness: 0.26,
      flatShading: true,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0x78350f,
      emissiveIntensity: 0.4,
      metalness: 0.85,
      roughness: 0.22,
      flatShading: true,
    });
    const coreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.8, 0.32, 0.75),
    });
    const ringMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 0.6, 0.25),
    });
    const eyeMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(3.2, 0.2, 0.2),
    });

    // Core
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(21, 0), coreMat);
    root.add(core);

    // 3 interlocking gyro rings
    const ring1 = new THREE.Group();
    ring1.add(new THREE.Mesh(new THREE.TorusGeometry(37, 4.2, 6, 22), darkMetal));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const spike = new THREE.Mesh(new THREE.ConeGeometry(5.5, 16, 4), goldMat);
      spike.position.set(Math.cos(a) * 43, Math.sin(a) * 43, 0);
      spike.rotation.z = a - Math.PI * 0.5;
      ring1.add(spike);
    }
    root.add(ring1);

    const ring2 = new THREE.Group();
    ring2.rotation.x = Math.PI * 0.38;
    ring2.add(new THREE.Mesh(new THREE.TorusGeometry(30, 2.8, 6, 20), ringMat));
    root.add(ring2);

    const ring3 = new THREE.Group();
    ring3.rotation.y = Math.PI * 0.4;
    ring3.add(new THREE.Mesh(new THREE.TorusGeometry(26, 2.0, 6, 18), coreMat));
    root.add(ring3);

    // Heavy armored crown & shields
    const armor = new THREE.Group();
    const crown = new THREE.Mesh(new THREE.BoxGeometry(54, 16, 28), armorMat);
    crown.position.set(0, 32, 6);
    armor.add(crown);
    const crest = new THREE.Mesh(new THREE.ConeGeometry(10, 26, 4), goldMat);
    crest.position.set(0, 48, 8);
    armor.add(crest);

    const jaw = new THREE.Mesh(new THREE.BoxGeometry(44, 14, 24), darkMetal);
    jaw.position.set(0, -31, 6);
    armor.add(jaw);

    for (const s of [1, -1]) {
      const horn = new THREE.Mesh(new THREE.ConeGeometry(10, 38, 4), goldMat);
      horn.position.set(s * 30, 40, 4);
      horn.rotation.z = -s * 0.55;
      armor.add(horn);

      const eye = new THREE.Mesh(new THREE.BoxGeometry(13, 5.5, 6), eyeMat);
      eye.position.set(s * 13, 12, 20);
      eye.rotation.z = -s * 0.25;
      armor.add(eye);
    }

    const shieldGeo = new THREE.BoxGeometry(16, 46, 22);
    const shieldL = new THREE.Mesh(shieldGeo, armorMat);
    shieldL.position.set(-36, 0, 10);
    armor.add(shieldL);

    const shieldR = new THREE.Mesh(shieldGeo, armorMat);
    shieldR.position.set(36, 0, 10);
    armor.add(shieldR);

    root.add(armor);

    return {
      active: false,
      hp: 2,
      maxHp: 2,
      timer: 0,
      enterDur: 0.55,
      hitCooldown: 0,
      flashTimer: 0,
      recoil: 0,
      x: 0,
      y: 0,
      z: -520,
      anchorX: 0,
      anchorY: 0,
      radius: LOCAL_RADIUS * 1.8,
      scale: 1,
      root,
      core,
      coreMat,
      ring1,
      ring2,
      ring3,
      armor,
      shieldL,
      shieldR,
      armorMat,
    };
  }

  private buildSplitPair(): SplitPair {
    const root = new THREE.Group();

    const armorMat = new THREE.MeshStandardMaterial({
      color: 0x7e1840,
      emissive: 0x3b0724,
      emissiveIntensity: 0.45,
      metalness: 0.75,
      roughness: 0.28,
      flatShading: true,
      transparent: true,
      opacity: 1,
    });
    const metalMat = new THREE.MeshStandardMaterial({
      color: 0x2a3142,
      emissive: 0x14081c,
      emissiveIntensity: 0.4,
      metalness: 0.85,
      roughness: 0.25,
      flatShading: true,
      transparent: true,
      opacity: 1,
    });
    const coreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.6, 0.4, 1.1),
      transparent: true,
      opacity: 1,
    });
    const cutMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(3.2, 1.6, 0.5),
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 1,
    });

    const buildHalf = (isUpper: boolean): SplitHalf => {
      const g = new THREE.Group();
      const s = isUpper ? 1 : -1;

      // Hemisphere energy core
      const hemiGeo = new THREE.SphereGeometry(
        18, 10, 6, 0, Math.PI * 2,
        isUpper ? 0 : Math.PI * 0.5,
        Math.PI * 0.5
      );
      g.add(new THREE.Mesh(hemiGeo, coreMat));

      // Glowing molten slice plane cap along y = 0
      const cutDisc = new THREE.Mesh(new THREE.CircleGeometry(22, 12), cutMat);
      cutDisc.rotation.x = isUpper ? Math.PI * 0.5 : -Math.PI * 0.5;
      g.add(cutDisc);

      // Semicircle gyro ring arc
      const arc = new THREE.Mesh(new THREE.TorusGeometry(32, 3.6, 6, 12, Math.PI), metalMat);
      if (!isUpper) arc.rotation.z = Math.PI;
      g.add(arc);

      // Armor plate & horn fin
      const plate = new THREE.Mesh(new THREE.BoxGeometry(40, 14, 22), armorMat);
      plate.position.set(0, s * 24, 3);
      g.add(plate);

      const fin = new THREE.Mesh(new THREE.ConeGeometry(8, 24, 4), armorMat);
      fin.position.set(s * 18, s * 34, 2);
      fin.rotation.z = isUpper ? -0.45 : Math.PI - 0.45;
      g.add(fin);

      root.add(g);
      return { group: g, vx: 0, vy: 0, vz: 0, rx: 0, ry: 0, rz: 0 };
    };

    return {
      active: false,
      age: 0,
      maxLife: 0.72,
      baseScale: 1,
      root,
      a: buildHalf(true),
      b: buildHalf(false),
      mats: [armorMat, metalMat, coreMat, cutMat],
    };
  }
}
