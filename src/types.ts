export type AppVersion = 'voltron' | 'hesman';

export type SwordState =
  | 'IDLE'
  | 'CHARGING'
  | 'DRAWING'
  | 'READY_LOCK'
  | 'WIELDING';

export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface HandPoint {
  wrist: Vec2;
  palmCenter: Vec2;
  middleMcp: Vec2;
  indexMcp: Vec2;
  pinkyMcp: Vec2;
  thumbTip: Vec2;
  indexTip: Vec2;
  // 3D normalized landmarks for full 3D sword orientation (pitch/yaw/roll)
  wrist3D: Vec3;
  indexMcp3D: Vec3;
  pinkyMcp3D: Vec3;
  middleMcp3D: Vec3;
  isCupped: boolean;
  isOpen: boolean;
  velocity: Vec2;
  speed: number;
  landmarks: Vec2[];
}

export interface GestureFrame {
  state: SwordState;
  leftHand: HandPoint | null;
  rightHand: HandPoint | null;
  /** 0..1 mức độ tụ năng lượng khi 2 tay chạm nhau */
  chargeProgress: number;
  /** 0..1 mức độ kéo dài thanh gươm */
  drawProgress: number;
  /** Tâm điểm giữa 2 tay khi charging/drawing */
  center: Vec2;
  /** Điểm gốc (chuôi) và điểm ngọn của thanh gươm trên tọa độ canvas (px) */
  hiltPos: Vec2;
  tipPos: Vec2;
  /** Góc 2D của thanh gươm (rad) */
  angle: number;
  /** Hướng 3D của trục lưỡi kiếm (unit vector) */
  dir3D: Vec3;
  /** Pháp tuyến 3D của mặt phẳng nắm tay (dùng để xoay bản lưỡi kiếm theo cổ tay) */
  up3D: Vec3;
  /** Chiều dài hiện tại của thanh gươm (px) */
  length: number;
  /** Tỉ lệ xa/gần camera dựa trên kích thước bàn tay (0.45 .. 2.6) */
  handScale: number;
  /** Vận tốc vung đầu gươm (px/s) */
  swingSpeed: number;
  /** Thời gian đã ở trạng thái hiện tại (s) */
  stateTime: number;
  /** Sự kiện tức thời xảy ra trong frame này */
  events: SwordEvent[];
}

export type SwordEvent =
  | 'CHARGE_START'
  | 'DRAW_START'
  | 'READY_LOCKED'
  | 'SWORD_FORMED'
  | 'SLASH_HEAVY'
  | 'DISMISSED';

export interface ThemeConfig {
  id: AppVersion;
  title: string;
  subtitle: string;
  swordName: string;
  pilotCallout: string;
  readyCallout: string;
  formedCallout: string;
  // Màu sắc VFX
  coreColor: string;
  innerPlasma: string;
  outerGlow: string;
  accentSpark: string;
  lightningColor: string;
  trailPrimary: string;
  trailSecondary: string;
  hiltPrimary: string;
  hiltAccent: string;
  hiltGem: string;
  // Màu HUD
  hudPrimary: string;
  hudSecondary: string;
  hudBg: string;
  // Phong cách đặc trưng
  comicMode: boolean;
}
