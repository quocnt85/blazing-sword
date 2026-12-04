import type { ThemeConfig, Vec2 } from '../types';

const SLASH_WORDS = ['XOẸT!', 'CHÉM!', 'VÚT!'] as const;
const MAX_ACTIVE_ITEMS = 16;

interface SakugaItem {
  el: HTMLDivElement;
  x: number;
  y: number;
  angleRad: number;
  baseScale: number;
  age: number;
  duration: number;
  driftX: number;
  driftY: number;
  jitterPhase: number;
}

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

/** Chọn ngẫu nhiên chữ tượng thanh khi vung chém mạnh */
export function randomSlashWord(): string {
  return SLASH_WORDS[Math.floor(Math.random() * SLASH_WORDS.length)];
}

/** Tính góc nghiêng nhẹ (rad) dễ đọc từ vector hướng chém */
export function slashTiltAngle(dir: Vec2): number {
  let rad = Math.atan2(dir.y, dir.x);
  if (rad > Math.PI / 2) rad -= Math.PI;
  else if (rad < -Math.PI / 2) rad += Math.PI;
  return clamp(rad * 0.4, -0.42, 0.42);
}

/**
 * Lớp phủ hiển thị chữ tượng thanh kiểu Anime Sakuga / Truyện tranh Hùng Lân.
 * Cập nhật hoàn toàn theo dt để đồng bộ cả chạy thật lẫn chế độ demo đóng băng.
 */
export class SakugaOverlay {
  private container: HTMLDivElement;
  private items: SakugaItem[] = [];
  private reducedMotion = false;

  constructor() {
    this.container = document.createElement('div');
    this.container.className = 'sakuga-layer';
    this.container.setAttribute('aria-hidden', 'true');
    document.body.appendChild(this.container);

    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.reducedMotion = mq.matches;
      mq.addEventListener?.('change', (e) => {
        this.reducedMotion = e.matches;
      });
    }
  }

  spawn(text: string, x: number, y: number, angleRad: number, theme: ThemeConfig, scale = 1): void {
    while (this.items.length >= MAX_ACTIVE_ITEMS) {
      const oldest = this.items.shift();
      oldest?.el.remove();
    }

    const w = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const h = typeof window !== 'undefined' ? window.innerHeight : 720;
    const padX = Math.min(96 * scale, w * 0.24);
    const padY = Math.min(64 * scale, h * 0.2);
    const clampedX = w > padX * 2 ? clamp(x, padX, w - padX) : w * 0.5;
    const clampedY = h > padY * 2 ? clamp(y, padY, h - padY) : h * 0.5;

    const el = document.createElement('div');
    el.className = 'sakuga-item';
    el.dataset.comic = theme.comicMode ? '1' : '0';
    if (scale >= 1.5) el.dataset.big = '1';

    el.style.setProperty('--sakuga-primary', theme.hudPrimary);
    el.style.setProperty('--sakuga-secondary', theme.hudSecondary);
    el.style.setProperty('--sakuga-plasma', theme.innerPlasma);
    el.style.setProperty('--sakuga-glow', theme.outerGlow);

    const span = document.createElement('span');
    span.className = 'sakuga-text';
    span.textContent = text;
    el.appendChild(span);
    this.container.appendChild(el);

    const duration = scale > 1.25 ? Math.min(1.15, 0.68 + (scale - 1) * 0.35) : 0.68;
    const item: SakugaItem = {
      el,
      x: clampedX,
      y: clampedY,
      angleRad,
      baseScale: scale,
      age: 0,
      duration,
      driftX: Math.sin(angleRad) * 10,
      driftY: -22 - scale * 8,
      jitterPhase: Math.random() * Math.PI * 2,
    };

    this.items.push(item);
    this.applyFrame(item);
  }

  update(dt: number): void {
    if (dt <= 0 || this.items.length === 0) return;

    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i];
      item.age += dt;
      if (item.age >= item.duration) {
        item.el.remove();
        this.items.splice(i, 1);
        continue;
      }
      this.applyFrame(item);
    }
  }

  clear(): void {
    for (const item of this.items) item.el.remove();
    this.items.length = 0;
  }

  private applyFrame(item: SakugaItem): void {
    const p = clamp(item.age / item.duration, 0, 1);

    if (this.reducedMotion) {
      const opacity = p < 0.65 ? 1 : clamp(1 - (p - 0.65) / 0.35, 0, 1);
      const rot = item.angleRad * 0.5;
      item.el.style.opacity = opacity.toFixed(3);
      item.el.style.transform =
        `translate3d(${item.x.toFixed(1)}px, ${item.y.toFixed(1)}px, 0) ` +
        `translate(-50%, -50%) rotate(${rot.toFixed(3)}rad) scale(${item.baseScale.toFixed(3)})`;
      return;
    }

    // Pha 1 (0..0.14): đập mạnh vào màn hình, thu từ 1.38 -> 0.98
    // Pha 2 (0.14..0.64): giữ rõ và hơi trôi nổi
    // Pha 3 (0.64..1.0): mờ dần và phóng nhẹ ra ngoài
    let popScale: number;
    if (p < 0.14) {
      const u = p / 0.14;
      const easeOut = 1 - Math.pow(1 - u, 3);
      popScale = 1.38 + (0.98 - 1.38) * easeOut;
    } else if (p < 0.64) {
      const u = (p - 0.14) / 0.5;
      popScale = 0.98 + 0.08 * u;
    } else {
      const u = (p - 0.64) / 0.36;
      popScale = 1.06 + 0.14 * u;
    }

    const opacity = p < 0.64 ? 1 : clamp(1 - Math.pow((p - 0.64) / 0.36, 1.5), 0, 1);
    const impactDecay = p < 0.18 ? 1 - p / 0.18 : 0;
    const jitterAmp = impactDecay * 4.5 * item.baseScale;
    const jx = Math.sin(item.age * 115 + item.jitterPhase) * jitterAmp;
    const jy = Math.cos(item.age * 97 + item.jitterPhase) * jitterAmp;
    const driftK = Math.max(0, p - 0.1);
    const px = item.x + item.driftX * driftK + jx;
    const py = item.y + item.driftY * driftK + jy;
    const curScale = item.baseScale * popScale;

    item.el.style.opacity = opacity.toFixed(3);
    item.el.style.transform =
      `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) ` +
      `translate(-50%, -50%) rotate(${item.angleRad.toFixed(3)}rad) scale(${curScale.toFixed(3)})`;
  }
}
