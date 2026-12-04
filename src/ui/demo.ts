import type {
  GestureFrame,
  HandPoint,
  SlashInfo,
  SummonStyle,
  SwordEvent,
  SwordState,
  UltimateType,
  Vec2,
} from '../types';

export type DemoMode =
  | 'charging'
  | 'drawing'
  | 'ready'
  | 'wielding'
  | 'sequence'
  | 'ultimate'
  | 'robeast'
  | 'voltron-parallel'
  | 'hesman'
  | 'ult-cross';

export function parseDemoMode(v: string | null): DemoMode | null {
  if (!v) return null;
  const known: DemoMode[] = [
    'charging',
    'drawing',
    'ready',
    'wielding',
    'sequence',
    'ultimate',
    'robeast',
    'voltron-parallel',
    'hesman',
    'ult-cross',
  ];
  return (known as string[]).includes(v) ? (v as DemoMode) : 'sequence';
}

// ---- Timeline (giây, theo thời gian chuỗi) ---------------------------------
// 0.0 IDLE (hai tay tiến lại) | 0.6 CHARGING | 1.5 DRAWING | 2.7 READY_LOCK
// 3.5 WIELDING | 7.5 DISMISSED -> IDLE | 8.2 tay biến mất | 8.7 lặp lại
const T_CHARGE = 0.6;
const T_DRAW = 1.5;
const T_READY = 2.7;
const T_FORMED = 3.5;
const T_DISMISS = 7.5;
const T_HANDS_GONE = 8.2;
const PERIOD = 8.7;
const T_FIST_CLOSE = 3.3;
const T_OPEN = 6.5;

const MILESTONES: { t: number; ev: SwordEvent; k?: number }[] = [
  { t: T_CHARGE, ev: 'CHARGE_START' },
  { t: 1.3, ev: 'CHARGE_READY' },
  { t: T_DRAW, ev: 'DRAW_START' },
  { t: T_READY, ev: 'READY_LOCKED' },
  { t: T_FORMED, ev: 'SWORD_FORMED' },
  { t: 4.6, ev: 'SLASH_HEAVY', k: 0 },
  { t: 5.5, ev: 'SLASH_HEAVY', k: 1 },
  { t: 6.4, ev: 'SLASH_HEAVY', k: 2 },
  { t: T_DISMISS, ev: 'DISMISSED' },
];
const SLASH_POWER = [1.2, 1.5, 1.85];

// ---- Timeline riêng cho Ultimate, Cross & Strike Loops ---------------------
const ULT_CHARGE_END = 1.0;
const ULT_WINDUP_END = 1.48;
const ULT_SLASH_TRIGGER = 1.74;
const ULT_SLASH_END = 1.84;
const ULT_HOLD_END = 2.35;
const ULT_LOOP = 3.0;
const ULT_POWER = 2.5;

const ULT_CROSS_CHARGE_END = 0.65;
const ULT_CROSS_WINDUP_END = 0.84;
const ULT_CROSS_TRIGGER = 1.0;
const ULT_CROSS_SWEEP_END = 1.24;
const ULT_CROSS_HOLD_END = 2.25;
const ULT_CROSS_LOOP = 3.0;

interface StrikeDef {
  a0: number;
  a1: number;
  power: number;
  offX: number;
}

const ROBEAST_STEP = 0.6;
const ROBEAST_STRIKES: StrikeDef[] = [
  { a0: -2.35, a1: 0.85, power: 1.5, offX: -0.06 },
  { a0: 0.85, a1: -1.0, power: 1.45, offX: 0.08 },
  { a0: -1.0, a1: -2.9, power: 1.65, offX: 0.04 },
  { a0: -2.9, a1: 0.35, power: 1.55, offX: -0.08 },
  { a0: -1.62, a1: 1.56, power: 1.85, offX: 0.0 },
  { a0: 1.56, a1: -2.35, power: 1.5, offX: 0.05 },
];
const ROBEAST_LOOP = ROBEAST_STEP * ROBEAST_STRIKES.length;

const PARALLEL_STEP = 0.8;
const PARALLEL_STRIKES: StrikeDef[] = [
  { a0: -2.3, a1: 0.72, power: 1.65, offX: -0.05 },
  { a0: 0.72, a1: -1.15, power: 1.55, offX: 0.07 },
  { a0: -1.65, a1: 1.55, power: 1.9, offX: 0.0 },
  { a0: 2.75, a1: -0.35, power: 1.7, offX: 0.04 },
];
const PARALLEL_LOOP = PARALLEL_STEP * PARALLEL_STRIKES.length;

/**
 * Góc gươm khi cầm gươm (rad, Y xuống, không gói về [-pi, pi] để nội suy liên tục).
 * Ba nhát chém, cửa sổ 0,5 s quanh 4,6 / 5,5 / 6,4:
 *  1. chéo xuống trái: -0,8 -> 2,3 (quét qua phải, xuống, tới dưới-trái)
 *  2. quét ngang: 2,9 (trái) -> 5,4 (lên trên, qua đỉnh sang phải-trên)
 *  3. bổ dọc từ trên: 4,78 (thẳng lên) -> 7,73 (xuống dưới)
 */
type Seg = [number, number, number, number, boolean];
const ANGLE_SEGS: Seg[] = [
  [3.6, 4.35, -2.2, -0.8, true],
  [4.35, 4.85, -0.8, 2.3, true],
  [4.85, 5.25, 2.3, 2.9, true],
  [5.25, 5.75, 2.9, 5.4, true],
  [5.75, 6.15, 5.4, 4.78, true],
  [6.15, 6.65, 4.78, 7.73, true],
  [6.65, 7.5, 7.73, 4.78, false],
];

/** Chế độ đứng yên: chạy nhanh tới mốc rồi giữ */
const RAMP = 4;
const HOLD: Record<string, number> = { charging: 1.25, drawing: 2.3, ready: 3.2 };
const WIELD_LOOP = 2.9;

function loopPeriod(mode: DemoMode): number | null {
  if (mode === 'sequence') return PERIOD;
  if (mode === 'ultimate') return ULT_LOOP;
  if (mode === 'ult-cross') return ULT_CROSS_LOOP;
  if (mode === 'robeast' || mode === 'hesman') return ROBEAST_LOOP;
  if (mode === 'voltron-parallel') return PARALLEL_LOOP;
  return null;
}

function mapTime(mode: DemoMode, raw: number): number {
  const period = loopPeriod(mode);
  if (period !== null) return raw % period;
  const fast = raw * RAMP;
  if (mode === 'wielding') {
    return fast < T_FORMED ? fast : T_FORMED + ((raw - T_FORMED / RAMP) % WIELD_LOOP);
  }
  return Math.min(fast, HOLD[mode]);
}

function crossedLoop(prev: number, cur: number, t: number): boolean {
  if (cur >= prev) return prev < t - 1e-9 && cur >= t - 1e-9;
  return prev < t - 1e-9 || cur >= t - 1e-9;
}

// ---- Hàm tiện ----------------------------------------------------------------

const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const ease = (x: number): number => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
const lerpV = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) });

function swordAngle(time: number): number {
  const first = ANGLE_SEGS[0];
  if (time <= first[0]) return first[2];
  for (const [t0, t1, a0, a1, smooth] of ANGLE_SEGS) {
    if (time <= t1) {
      const x = clamp((time - t0) / (t1 - t0), 0, 1);
      return lerp(a0, a1, smooth ? ease(x) : x);
    }
  }
  return ANGLE_SEGS[ANGLE_SEGS.length - 1][3];
}

function swordGeometry(w: number, h: number): { s: number; margin: number; swordLen: number } {
  const s = Math.min(w, h) * 0.09;
  const maxSide = Math.max(w, h);
  const margin = 0.06 * Math.min(w, h);
  const swordLen = Math.min(clamp(10 * s, 0.35 * maxSide, 0.85 * maxSide), 0.8 * Math.min(w, h));
  return { s, margin, swordLen };
}

function fitHiltAt(a: number, w: number, h: number, swordLen: number, margin: number, offsetX = 0): Vec2 {
  const dx = Math.cos(a) * swordLen;
  const dy = Math.sin(a) * swordLen;
  const hx = w * (0.5 + offsetX) - Math.cos(a) * 0.15 * swordLen;
  const hy = h * 0.58 - Math.sin(a) * 0.15 * swordLen;
  return {
    x: clamp(hx, Math.max(margin, margin - dx), Math.min(w - margin, w - margin - dx)),
    y: clamp(hy, Math.max(margin, margin - dy), Math.min(h - margin, h - margin - dy)),
  };
}

// ---- Tay giả đầy đủ -------------------------------------------------------------

export interface FakeHandOpts {
  palm: Vec2;
  /** Hướng ngón tay trên màn hình (rad) */
  angle: number;
  /** Độ dài cổ tay -> gốc ngón giữa (px) */
  scale: number;
  /** 1 = xoè, 0 = nắm */
  extend: number;
  mirror: boolean;
  cupped: boolean;
  velocity: Vec2;
  width: number;
  height: number;
}

type P2 = [number, number];
const FINGERS: { m: P2; len: number }[] = [
  { m: [-0.32, 0.35], len: 0.8 },
  { m: [0, 0.4], len: 0.92 },
  { m: [0.28, 0.32], len: 0.82 },
  { m: [0.52, 0.2], len: 0.62 },
];

/** 21 landmark MediaPipe giả, hợp lý về hình học, kèm đủ trường 2D/3D của HandPoint */
export function makeFakeHand(o: FakeHandOpts): HandPoint {
  const e = clamp(o.extend, 0, 1);
  const local: P2[] = [[0, -0.6]]; // 0 cổ tay
  const thumbTip: P2 = [lerp(-0.2, -0.78, e), lerp(0.2, 0.38, e)];
  local.push([-0.3, -0.3], [-0.5, -0.1], [-0.66, 0.12], thumbTip); // 1..4 ngón cái
  for (const f of FINGERS) {
    const [mx, my] = f.m;
    local.push(
      [mx, my],
      [mx, my + 0.42 * f.len * e + 0.22 * (1 - e)],
      [mx, my + 0.72 * f.len * e + 0.12 * (1 - e)],
      [mx, my + f.len * e - 0.08 * (1 - e)],
    );
  }

  const ux = Math.cos(o.angle);
  const uy = Math.sin(o.angle);
  const sign = o.mirror ? -1 : 1;
  const landmarks: Vec2[] = local.map(([x, y]) => ({
    x: o.palm.x + (ux * y + -uy * x * sign) * o.scale,
    y: o.palm.y + (uy * y + ux * x * sign) * o.scale,
  }));

  const n3 = (p: Vec2, z: number) => ({ x: p.x / o.width, y: p.y / o.height, z });
  const speed = Math.hypot(o.velocity.x, o.velocity.y);

  return {
    wrist: landmarks[0],
    palmCenter: { ...o.palm },
    middleMcp: landmarks[9],
    indexMcp: landmarks[5],
    pinkyMcp: landmarks[17],
    thumbTip: landmarks[4],
    indexTip: landmarks[8],
    wrist3D: n3(landmarks[0], 0),
    indexMcp3D: n3(landmarks[5], -0.015),
    pinkyMcp3D: n3(landmarks[17], -0.01),
    middleMcp3D: n3(landmarks[9], -0.02),
    isCupped: o.cupped,
    isOpen: e >= 0.95 && !o.cupped,
    isFist: e <= 0.05,
    velocity: { ...o.velocity },
    speed,
    landmarks,
  };
}

// ---- Tư thế theo thời gian --------------------------------------------------------

interface Pose {
  state: SwordState;
  stateStart: number;
  left: Vec2 | null;
  right: Vec2 | null;
  handAng: number;
  lExt: number;
  rExt: number;
  cupped: boolean;
  hilt: Vec2;
  tip: Vec2;
  length: number;
  angle: number;
  center: Vec2;
  charge: number;
  draw: number;
  dismiss: number;
  ultimateCharge?: number;
  ultimateReady?: boolean;
  ultimateType?: UltimateType;
  summonStyle?: SummonStyle;
}

function poseAt(time: number, w: number, h: number): Pose {
  const { s, margin, swordLen } = swordGeometry(w, h);
  const maxGap = Math.min(swordLen, w * 0.8);
  const touchGap = 1.7 * s;
  const cx = w / 2;
  const cy = h * 0.56;
  const center = { x: cx, y: cy };
  const A0 = -2.2;
  const fitHilt = (a: number): Vec2 => fitHiltAt(a, w, h, swordLen, margin);
  const W0 = fitHilt(A0);
  const tipAng = 2 * Math.PI + A0;
  const R0 = { x: cx + touchGap / 2, y: cy };
  const up = -Math.PI / 2;

  const base: Pose = {
    state: 'IDLE',
    stateStart: 0,
    left: null,
    right: null,
    handAng: up,
    lExt: 1,
    rExt: 1,
    cupped: false,
    hilt: center,
    tip: center,
    length: 0,
    angle: Math.PI,
    center,
    charge: 0,
    draw: 0,
    dismiss: 0,
  };

  if (time < T_CHARGE) {
    const gap = lerp(Math.min(w * 0.6, 7 * s), touchGap, ease(time / T_CHARGE));
    return { ...base, left: { x: cx - gap / 2, y: cy }, right: { x: cx + gap / 2, y: cy } };
  }

  if (time < T_DRAW) {
    const jitter = Math.sin(time * 38) * 0.05 * s;
    return {
      ...base,
      state: 'CHARGING',
      stateStart: T_CHARGE,
      cupped: true,
      lExt: 0.7,
      rExt: 0.7,
      left: { x: cx - touchGap / 2 + jitter, y: cy },
      right: { x: cx + touchGap / 2 - jitter, y: cy },
      charge: clamp((time - T_CHARGE) / 0.7, 0, 1),
    };
  }

  if (time < T_FORMED) {
    const drawing = time < T_READY;
    const u = drawing ? clamp((time - T_DRAW) / (T_READY - T_DRAW), 0, 1) : 1;
    const e = ease(u);
    const right = lerpV(R0, W0, e);
    const gapLen = lerp(touchGap, maxGap, u);
    const angD = lerp(Math.PI, tipAng, e);
    const left = { x: right.x + Math.cos(angD) * gapLen, y: right.y + Math.sin(angD) * gapLen };
    return {
      ...base,
      state: drawing ? 'DRAWING' : 'READY_LOCK',
      stateStart: drawing ? T_DRAW : T_READY,
      left,
      right,
      handAng: lerp(up, A0, e),
      rExt: !drawing && time >= T_FIST_CLOSE ? 0 : 1,
      hilt: right,
      tip: left,
      length: gapLen,
      angle: Math.atan2(left.y - right.y, left.x - right.x),
      center: lerpV(right, left, 0.5),
      charge: 1,
      draw: u,
    };
  }

  // Cầm gươm (và hai giây ngắn sau khi thu)
  const wielding = time < T_DISMISS;
  const ang = swordAngle(Math.min(time, T_DISMISS));
  const hilt = fitHilt(ang);
  const tip = { x: hilt.x + Math.cos(ang) * swordLen, y: hilt.y + Math.sin(ang) * swordLen };
  const handVisible = time < T_HANDS_GONE;
  return {
    ...base,
    state: wielding ? 'WIELDING' : 'IDLE',
    stateStart: wielding ? T_FORMED : T_DISMISS,
    right: handVisible ? hilt : null,
    handAng: ang,
    rExt: time >= T_OPEN ? 1 : 0,
    hilt,
    tip,
    length: swordLen,
    angle: ang,
    center: hilt,
    charge: wielding ? 1 : 0,
    draw: wielding ? 1 : 0,
    dismiss: wielding ? clamp((time - T_OPEN) / (T_DISMISS - T_OPEN), 0, 1) : 0,
  };
}

function ultimatePoseAt(time: number, w: number, h: number): Pose {
  const { margin, swordLen } = swordGeometry(w, h);
  const up = -Math.PI / 2;
  const cocked = up - 0.14;
  const down = Math.PI / 2 + 0.18;

  let ang = up;
  let ultimateCharge = 0;
  let ultimateReady = false;

  if (time < ULT_CHARGE_END) {
    ang = up + Math.sin(time * 24) * 0.012;
    ultimateCharge = clamp(time / ULT_CHARGE_END, 0, 1);
  } else if (time < ULT_WINDUP_END) {
    ang = lerp(up, cocked, ease((time - ULT_CHARGE_END) / (ULT_WINDUP_END - ULT_CHARGE_END)));
    ultimateCharge = 1;
    ultimateReady = true;
  } else if (time < ULT_SLASH_END) {
    ang = lerp(cocked, down, ease((time - ULT_WINDUP_END) / (ULT_SLASH_END - ULT_WINDUP_END)));
    ultimateCharge = time < ULT_SLASH_TRIGGER ? 1 : 0;
    ultimateReady = time < ULT_SLASH_TRIGGER;
  } else if (time < ULT_HOLD_END) {
    ang = down;
  } else {
    ang = lerp(down, up, ease((time - ULT_HOLD_END) / (ULT_LOOP - ULT_HOLD_END)));
  }

  const hilt = fitHiltAt(ang, w, h, swordLen, margin);
  const tip = { x: hilt.x + Math.cos(ang) * swordLen, y: hilt.y + Math.sin(ang) * swordLen };
  return {
    state: 'WIELDING',
    stateStart: 0,
    left: null,
    right: hilt,
    handAng: ang,
    lExt: 1,
    rExt: 0,
    cupped: false,
    hilt,
    tip,
    length: swordLen,
    angle: ang,
    center: hilt,
    charge: 1,
    draw: 1,
    dismiss: 0,
    ultimateCharge,
    ultimateReady,
    ultimateType: 'vertical',
  };
}

function ultCrossPoseAt(time: number, w: number, h: number): Pose {
  const { margin, swordLen } = swordGeometry(w, h);
  const readyAng = -Math.PI / 2 - 0.35;
  const cocked = -2.35;
  const slash1End = 0.82;
  const crossMid = -0.78;
  const slash2End = 2.32;

  let ang = readyAng;
  let ultimateCharge = 0;
  let ultimateReady = false;

  if (time < ULT_CROSS_CHARGE_END) {
    ang = readyAng + Math.sin(time * 24) * 0.012;
    ultimateCharge = clamp(time / ULT_CROSS_CHARGE_END, 0, 1);
  } else if (time < ULT_CROSS_WINDUP_END) {
    ang = lerp(readyAng, cocked, ease((time - ULT_CROSS_CHARGE_END) / (ULT_CROSS_WINDUP_END - ULT_CROSS_CHARGE_END)));
    ultimateCharge = 1;
    ultimateReady = true;
  } else if (time < ULT_CROSS_TRIGGER) {
    ang = lerp(cocked, slash1End, ease((time - ULT_CROSS_WINDUP_END) / (ULT_CROSS_TRIGGER - ULT_CROSS_WINDUP_END)));
    ultimateCharge = 1;
    ultimateReady = true;
  } else if (time < ULT_CROSS_SWEEP_END) {
    const midT = (ULT_CROSS_TRIGGER + ULT_CROSS_SWEEP_END) * 0.5;
    if (time < midT) {
      ang = lerp(slash1End, crossMid, ease((time - ULT_CROSS_TRIGGER) / (midT - ULT_CROSS_TRIGGER)));
    } else {
      ang = lerp(crossMid, slash2End, ease((time - midT) / (ULT_CROSS_SWEEP_END - midT)));
    }
  } else if (time < ULT_CROSS_HOLD_END) {
    ang = slash2End;
  } else {
    ang = lerp(slash2End, readyAng + Math.PI * 2, ease((time - ULT_CROSS_HOLD_END) / (ULT_CROSS_LOOP - ULT_CROSS_HOLD_END)));
  }

  const hilt = fitHiltAt(ang, w, h, swordLen, margin);
  const tip = { x: hilt.x + Math.cos(ang) * swordLen, y: hilt.y + Math.sin(ang) * swordLen };
  return {
    state: 'WIELDING',
    stateStart: 0,
    left: null,
    right: hilt,
    handAng: ang,
    lExt: 1,
    rExt: 0,
    cupped: false,
    hilt,
    tip,
    length: swordLen,
    angle: ang,
    center: hilt,
    charge: 1,
    draw: 1,
    dismiss: 0,
    ultimateCharge,
    ultimateReady,
    ultimateType: 'cross',
  };
}

function strikePoseAt(
  time: number,
  w: number,
  h: number,
  strikes: StrikeDef[],
  step: number,
  summonStyle: SummonStyle = 'kiss',
): Pose {
  const { margin, swordLen } = swordGeometry(w, h);
  const idx = Math.floor(time / step) % strikes.length;
  const prevIdx = (idx + strikes.length - 1) % strikes.length;
  const cur = strikes[idx];
  const prev = strikes[prevIdx];
  const u = clamp((time - idx * step) / step, 0, 1);

  let ang: number;
  if (u < 0.22) {
    ang = lerp(prev.a1, cur.a0, ease(u / 0.22));
  } else if (u < 0.85) {
    ang = lerp(cur.a0, cur.a1, ease((u - 0.22) / 0.63));
  } else {
    ang = cur.a1;
  }

  const offX = lerp(prev.offX, cur.offX, ease(clamp(u / 0.6, 0, 1)));
  const hilt = fitHiltAt(ang, w, h, swordLen, margin, offX);
  const tip = { x: hilt.x + Math.cos(ang) * swordLen, y: hilt.y + Math.sin(ang) * swordLen };
  return {
    state: 'WIELDING',
    stateStart: 0,
    left: null,
    right: hilt,
    handAng: ang,
    lExt: 1,
    rExt: 0,
    cupped: false,
    hilt,
    tip,
    length: swordLen,
    angle: ang,
    center: hilt,
    charge: 1,
    draw: 1,
    dismiss: 0,
    summonStyle,
  };
}

// ---- Bộ chạy demo --------------------------------------------------------------------

const VEL_DT = 1 / 60;

export class DemoRunner {
  /** Thời gian thật đã trôi (s) */
  raw = 0;
  private prev: number;

  constructor(readonly mode: DemoMode) {
    this.prev = mapTime(mode, 0) - 1e-6;
  }

  /** Tiến dt giây, trả về frame đầy đủ; mỗi mốc chỉ phát sự kiện đúng một lần */
  advance(dt: number, w: number, h: number): GestureFrame {
    this.raw += dt;
    const cur = mapTime(this.mode, this.raw);
    const events: SwordEvent[] = [];
    let slashPower = 0;

    if (this.mode === 'ultimate') {
      if (crossedLoop(this.prev, cur, ULT_CHARGE_END)) events.push('ULTIMATE_READY');
      if (crossedLoop(this.prev, cur, ULT_SLASH_TRIGGER)) {
        events.push('ULTIMATE_SLASH');
        slashPower = ULT_POWER;
      }
      this.prev = cur;
      return this.build(cur, w, h, events, slashPower);
    }

    if (this.mode === 'ult-cross') {
      if (crossedLoop(this.prev, cur, ULT_CROSS_TRIGGER)) {
        events.push('ULTIMATE_CROSS');
        slashPower = ULT_POWER;
      }
      this.prev = cur;
      return this.build(cur, w, h, events, slashPower);
    }

    if (this.mode === 'robeast' || this.mode === 'hesman' || this.mode === 'voltron-parallel') {
      const strikes = this.mode === 'voltron-parallel' ? PARALLEL_STRIKES : ROBEAST_STRIKES;
      const step = this.mode === 'voltron-parallel' ? PARALLEL_STEP : ROBEAST_STEP;
      const hitFrac = this.mode === 'voltron-parallel' ? 0.72 : 0.75;
      for (let i = 0; i < strikes.length; i++) {
        const tHit = i * step + step * hitFrac;
        if (crossedLoop(this.prev, cur, tHit)) {
          events.push('SLASH_HEAVY');
          slashPower = strikes[i].power;
        }
      }
      this.prev = cur;
      return this.build(cur, w, h, events, slashPower);
    }

    for (const m of MILESTONES) {
      if (this.prev < m.t - 1e-9 && cur >= m.t - 1e-9) {
        events.push(m.ev);
        if (m.ev === 'SLASH_HEAVY') slashPower = SLASH_POWER[m.k ?? 0] ?? 1.3;
      }
    }
    this.prev = cur;
    return this.build(cur, w, h, events, slashPower);
  }

  private samplePose(time: number, w: number, h: number): Pose {
    if (this.mode === 'ultimate') return ultimatePoseAt(time, w, h);
    if (this.mode === 'ult-cross') return ultCrossPoseAt(time, w, h);
    if (this.mode === 'voltron-parallel') return strikePoseAt(time, w, h, PARALLEL_STRIKES, PARALLEL_STEP, 'parallel');
    if (this.mode === 'robeast' || this.mode === 'hesman') {
      return strikePoseAt(time, w, h, ROBEAST_STRIKES, ROBEAST_STEP, 'kiss');
    }
    return poseAt(time, w, h);
  }

  private prevSampleTime(time: number, delta: number): number {
    const period = loopPeriod(this.mode);
    if (period !== null && this.mode !== 'sequence') {
      return this.raw >= delta ? (((time - delta) % period) + period) % period : Math.max(0, time - delta);
    }
    return Math.max(0, time - delta);
  }

  private build(time: number, w: number, h: number, events: SwordEvent[], slashPower: number): GestureFrame {
    const p = this.samplePose(time, w, h);
    const q = this.samplePose(this.prevSampleTime(time, VEL_DT), w, h);
    const s = Math.min(w, h) * 0.09;

    const vel = (a: Vec2 | null, b: Vec2 | null): Vec2 =>
      a && b ? { x: (a.x - b.x) / VEL_DT, y: (a.y - b.y) / VEL_DT } : { x: 0, y: 0 };
    const mk = (palm: Vec2, ext: number, mirror: boolean, velocity: Vec2): HandPoint =>
      makeFakeHand({
        palm,
        angle: p.handAng,
        scale: s,
        extend: ext,
        mirror,
        cupped: p.cupped,
        velocity,
        width: w,
        height: h,
      });

    // rightHand = tay cầm gươm (bên phải màn hình), leftHand = tay còn lại
    const rightHand = p.right ? mk(p.right, p.rExt, false, vel(p.right, q.right)) : null;
    const leftHand = p.left ? mk(p.left, p.lExt, true, vel(p.left, q.left)) : null;

    const wielding = p.state === 'WIELDING';
    const swingSpeed = wielding ? Math.hypot(p.tip.x - q.tip.x, p.tip.y - q.tip.y) / VEL_DT : 0;
    const swingNorm = Math.min(1.5, swingSpeed / (3.6 * Math.max(1, p.length)));

    let slash: SlashInfo | null = null;
    if (slashPower > 0) {
      const earlier = this.samplePose(this.prevSampleTime(time, 0.14), w, h);
      const dx = p.tip.x - earlier.tip.x;
      const dy = p.tip.y - earlier.tip.y;
      const d = Math.hypot(dx, dy) || 1;
      slash = {
        from: { ...earlier.tip },
        to: { ...p.tip },
        dir: { x: dx / d, y: dy / d },
        power: slashPower,
      };
    }

    const hasSword = p.state === 'DRAWING' || p.state === 'READY_LOCK' || wielding;
    const dx = Math.cos(p.angle);
    const dy = Math.sin(p.angle);
    const dir3D = hasSword || p.state === 'IDLE' ? { x: dx * 0.9, y: dy * 0.9, z: 0.42 } : { x: 0, y: -1, z: 0 };

    // Với các chế độ vào thẳng WIELDING: stateTime >= 0.6 để VFX hiện lưỡi gươm hoàn chỉnh ngay frame đầu
    const directWield =
      this.mode === 'ultimate' ||
      this.mode === 'ult-cross' ||
      this.mode === 'robeast' ||
      this.mode === 'voltron-parallel' ||
      this.mode === 'hesman';
    const stateTime = directWield ? 0.6 + this.raw : Math.max(0, time - p.stateStart);

    return {
      state: p.state,
      leftHand,
      rightHand,
      chargeProgress: p.charge,
      drawProgress: p.draw,
      center: p.center,
      hiltPos: p.hilt,
      tipPos: p.tip,
      angle: p.angle,
      dir3D,
      up3D: { x: Math.sin(time * 1.6) * 0.3, y: 0.2, z: 0.9 },
      length: p.length,
      handScale: 1,
      swingSpeed,
      swingNorm,
      handsVisible: (leftHand ? 1 : 0) + (rightHand ? 1 : 0),
      refScale: s,
      gripClosed: !!rightHand && rightHand.isFist,
      dismissProgress: p.dismiss,
      ultimateCharge: p.ultimateCharge,
      ultimateReady: p.ultimateReady,
      ultimateType: p.ultimateType,
      summonStyle: p.summonStyle,
      slash,
      stateTime,
      events,
    };
  }
}
