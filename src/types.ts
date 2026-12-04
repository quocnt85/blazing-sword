export type AppVersion = 'voltron' | 'hesman';

export type SummonStyle = 'kiss' | 'parallel';

export type UltimateType = 'vertical' | 'horizontal' | 'cross';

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
  /** Bàn tay nắm chặt (các đầu ngón co sát lòng bàn tay) */
  isFist: boolean;
  /** Tay trái/phải thực tế từ MediaPipe (đã chuẩn hoá theo ảnh lật gương) */
  handedness?: 'Left' | 'Right' | 'Unknown';
  velocity: Vec2;
  speed: number;
  landmarks: Vec2[];
}

/** Thông tin một nhát chém mạnh, chỉ có ở frame phát sự kiện SLASH_HEAVY (toạ độ màn hình px, Y xuống) */
export interface SlashInfo {
  /** Vị trí mũi gươm lúc nhát chém bắt đầu tăng tốc */
  from: Vec2;
  /** Vị trí mũi gươm lúc phát sự kiện */
  to: Vec2;
  /** Hướng chém đơn vị (from -> to) */
  dir: Vec2;
  /** Độ mạnh 1..2 (1 = vừa chạm ngưỡng) */
  power: number;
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
  /**
   * Chiều dài HIỂN THỊ của cả thanh gươm trên màn hình (px), ĐÃ tính theo cỡ bàn tay.
   * tipPos = hiltPos + hướng 2D * length. VFX KHÔNG nhân thêm handScale vào length.
   */
  length: number;
  /** Tỉ lệ xa/gần camera dựa trên kích thước bàn tay (0.45 .. 2.6) */
  handScale: number;
  /** Vận tốc vung đầu gươm (px/s) */
  swingSpeed: number;
  /** Vận tốc vung chuẩn hoá: 0 = đứng yên, 1 = đúng ngưỡng chém mạnh, tối đa 1.5 */
  swingNorm: number;
  /** Số bàn tay camera đang thấy (0, 1, 2) */
  handsVisible: number;
  /** Cỡ bàn tay tham chiếu đã làm mượt: độ dài cổ tay -> gốc ngón giữa (px). Dùng để co giãn mọi VFX. */
  refScale: number;
  /** Tay cầm gươm đang nắm chặt */
  gripClosed: boolean;
  /** 0..1 tiến độ giữ bàn tay mở để thu gươm (chỉ khi WIELDING) */
  dismissProgress: number;
  /** 0..1 tiến độ giơ gươm thẳng đứng nạp tuyệt chiêu Ultimate (chỉ khi WIELDING) */
  ultimateCharge?: number;
  /** Đã nạp đầy tuyệt chiêu, sẵn sàng bổ dọc / quét ngang */
  ultimateReady?: boolean;
  /** Loại tuyệt chiêu đang nạp hoặc vừa kích hoạt */
  ultimateType?: UltimateType;
  /** Kiểu gọi kiếm Voltron: 'kiss' (2 sư tử hôn nhau) hoặc 'parallel' (áp má song song) */
  summonStyle?: SummonStyle;
  /** Chỉ khác null ở frame có sự kiện SLASH_HEAVY hoặc ULTIMATE_* */
  slash: SlashInfo | null;
  /** Thời gian đã ở trạng thái hiện tại (s) */
  stateTime: number;
  /** Sự kiện tức thời xảy ra trong frame này */
  events: SwordEvent[];
}

export type SwordEvent =
  | 'CHARGE_START'
  | 'CHARGE_READY'
  | 'CHARGE_FIZZLE'
  | 'DRAW_START'
  | 'READY_LOCKED'
  | 'SWORD_FORMED'
  | 'SLASH_HEAVY'
  | 'ULTIMATE_READY'
  | 'ULTIMATE_SLASH'
  | 'ULTIMATE_HORIZONTAL'
  | 'ULTIMATE_CROSS'
  | 'DISMISSED';

export interface RobeastEvent {
  type: 'HIT' | 'BOSS_SPAWN' | 'BOSS_BREAK' | 'MISS';
  combo: number;
  score: number;
  /** Vị trí màn hình px (Y hướng xuống) nơi mục tiêu bị chém trúng */
  pos?: Vec2;
  /** Hướng chém đơn vị (nếu có) */
  dir?: Vec2;
}

export interface ThemeConfig {
  id: AppVersion;
  title: string;
  subtitle: string;
  swordName: string;
  pilotCallout: string;
  readyCallout: string;
  formedCallout: string;
  ultimateCallout: string;
  // Màu sắc VFX
  coreColor: string;
  innerPlasma: string;
  outerGlow: string;
  /** Màu dòng plasma khi đang kéo 2 tay (trước khi khoá) */
  streamPlasma: string;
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
