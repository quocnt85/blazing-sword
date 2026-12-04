import type { GestureFrame } from '../types';

// ---- Inline SVG pictograms (64x64, stroke = currentColor) ----------------

const svg = (body: string): string =>
  `<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

/** Bàn tay mở (~20x34), gốc ở góc trên trái */
function hand(x: number, y: number, flip = false): string {
  const t = flip ? `translate(${x + 20} ${y}) scale(-1 1)` : `translate(${x} ${y})`;
  return (
    `<g transform="${t}">` +
    '<path d="M1 16Q1 12 5 12H16Q20 12 20 16V26Q20 33 13 33H8Q1 33 1 26Z"/>' +
    '<path d="M5 12V4M10 12V1M15 12V1M19 14V5"/></g>'
  );
}

const fistGlyph =
  '<path d="M2 14Q2 8 8 8H18Q24 8 24 14V22Q24 30 16 30H10Q2 30 2 22Z"/>' +
  '<path d="M8 8V15M13 8V15M18 8V15M6 22H14"/>';

export const ICONS: Record<string, string> = {
  join: svg(
    hand(6, 8) + hand(38, 8, true) + '<path d="M6 54H22M18 50L22 54L18 58M58 54H42M46 50L42 54L46 58"/>',
  ),
  one: svg(
    hand(12, 14) + '<circle cx="50" cy="16" r="9" stroke-dasharray="3 5"/><path d="M50 12V20M46 16H54"/>',
  ),
  hold: svg(
    hand(12, 20) + hand(32, 20, true) + '<circle cx="32" cy="11" r="5"/><path d="M32 1V3M22 11H25M39 11H42"/>',
  ),
  pull: svg(
    hand(2, 8) + hand(42, 8, true) + '<path d="M20 54H44M24 50L20 54L24 58M40 50L44 54L40 58"/>',
  ),
  fist: svg(`<g transform="translate(13 14) scale(1.5)" stroke-width="2">${fistGlyph}</g>`),
  slash: svg(
    '<path d="M16 48L48 8L51 11L22 53Z"/><path d="M9 43L25 57"/><path d="M6 20Q8 40 28 58M26 8Q44 10 57 30" stroke-dasharray="3 5"/>',
  ),
  open: svg(
    '<circle cx="32" cy="32" r="27" stroke-dasharray="4 6"/><g transform="translate(32 32) scale(1.1) translate(-10 -17)">' +
      hand(0, 0) +
      '</g>',
  ),
  lost: svg(
    '<path d="M8 22V8H22M42 8H56V22M56 42V56H42M22 56H8V42"/>' + hand(22, 16) + '<path d="M32 52V52.5"/>',
  ),
};

/** Điền các hình minh hoạ tĩnh (màn hình bắt đầu) */
export function fillStaticIcons(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
    const icon = ICONS[el.dataset.icon ?? ''];
    if (icon) el.innerHTML = icon;
  });
}

// ---- Coach ----------------------------------------------------------------

type StepKey = 'join' | 'one' | 'hold' | 'pull' | 'draw' | 'fist' | 'slash' | 'dismiss' | 'lost' | 'fizzle';

interface StepDef {
  idx: number; // 0 = không đánh số
  icon: string;
  title: string;
  sub: string;
}

const TOTAL_STEPS = 5;
const RING_LEN = 2 * Math.PI * 44;
/** Sau ngần này giây cầm gươm, chỉ dẫn mờ đi */
const WIELD_FADE_AFTER = 3.5;
const NO_HANDS_DELAY = 2;

const STEPS: Record<StepKey, StepDef> = {
  join: { idx: 1, icon: 'join', title: 'CHỤM HAI TAY LẠI', sub: 'Áp hai bàn tay sát nhau trước ngực' },
  one: { idx: 1, icon: 'one', title: 'GIƠ THÊM BÀN TAY KIA', sub: 'Cần thấy cả hai tay trong khung hình' },
  hold: { idx: 2, icon: 'hold', title: 'GIỮ YÊN — ĐANG TỤ NĂNG LƯỢNG', sub: 'Giữ hai tay sát nhau cho đến khi vòng đầy' },
  pull: { idx: 3, icon: 'pull', title: 'KÉO HAI TAY RA XA NHAU!', sub: 'Năng lượng đã đầy, kéo sang hai bên' },
  draw: { idx: 3, icon: 'pull', title: 'KÉO RA XA HƠN NỮA', sub: 'Kéo thẳng để thanh plasma dài thêm' },
  fist: { idx: 4, icon: 'fist', title: 'NẮM CHẶT TAY CẦM GƯƠM', sub: 'Nắm tay để rút gươm ra' },
  slash: { idx: 5, icon: 'slash', title: 'VUNG TAY ĐỂ CHÉM!', sub: 'Mở bàn tay và giữ yên để thu gươm' },
  dismiss: { idx: 5, icon: 'open', title: 'GIỮ TAY MỞ ĐỂ THU GƯƠM', sub: 'Khép tay hoặc vung lên để giữ lại gươm' },
  lost: { idx: 0, icon: 'lost', title: 'LÙI LẠI VÀ GIƠ HAI TAY VÀO KHUNG HÌNH', sub: 'Đứng cách màn hình 1–2 m, đủ sáng' },
  fizzle: { idx: 1, icon: 'join', title: 'TRƯỢT RỒI — CHỤM LẠI NÀO', sub: 'Giữ hai tay sát nhau đến khi vòng đầy' },
};

export class Coach {
  private root = document.getElementById('coach') as HTMLElement;
  private pic = document.getElementById('coach-pic') as HTMLElement;
  private stepLabel = document.getElementById('coach-step') as HTMLElement;
  private pips = Array.from(document.querySelectorAll<HTMLElement>('#coach-pips i'));
  private title = document.getElementById('coach-title') as HTMLElement;
  private sub = document.getElementById('coach-sub') as HTMLElement;
  private ringFg = document.getElementById('coach-ring-fg') as unknown as SVGElement;
  private barFill = document.getElementById('coach-bar-fill') as HTMLElement;

  private key: StepKey | null = null;
  private noHands = 0;
  private flashT = 0;
  private lastProg = -1;
  private lastMode = '';
  private lastDim: boolean | null = null;

  /** Tính theo dt (không theo đồng hồ thật) để demo đóng băng vẫn đúng */
  update(frame: GestureFrame, dt: number): void {
    this.noHands = frame.handsVisible === 0 ? this.noHands + dt : 0;
    if (this.flashT > 0) this.flashT = Math.max(0, this.flashT - dt);

    let key: StepKey;
    let prog = 0;
    let mode: 'ring' | 'bar' | 'none' = 'none';

    if (this.noHands > NO_HANDS_DELAY) {
      key = 'lost';
    } else if (frame.state === 'IDLE') {
      key = this.flashT > 0 ? 'fizzle' : frame.handsVisible === 1 ? 'one' : 'join';
    } else if (frame.state === 'CHARGING') {
      if (frame.chargeProgress >= 1) {
        key = 'pull';
      } else {
        key = 'hold';
        prog = frame.chargeProgress;
        mode = 'ring';
      }
    } else if (frame.state === 'DRAWING') {
      key = 'draw';
      prog = frame.drawProgress;
      mode = 'bar';
    } else if (frame.state === 'READY_LOCK') {
      key = 'fist';
    } else if (frame.dismissProgress > 0.04) {
      key = 'dismiss';
      prog = frame.dismissProgress;
      mode = 'ring';
    } else {
      key = 'slash';
    }

    if (key !== this.key) this.setStep(key);

    const dim = key === 'slash' && frame.stateTime > WIELD_FADE_AFTER;
    if (dim !== this.lastDim) {
      this.lastDim = dim;
      this.root.classList.toggle('dim', dim);
    }

    if (mode !== this.lastMode) {
      this.lastMode = mode;
      this.root.dataset.prog = mode;
    }
    const p = Math.round(Math.min(1, Math.max(0, prog)) * 100) / 100;
    if (p !== this.lastProg) {
      this.lastProg = p;
      this.ringFg.style.strokeDashoffset = String(RING_LEN * (1 - p));
      this.barFill.style.transform = `scaleX(${p})`;
    }
  }

  /** Báo "trượt" sau CHARGE_FIZZLE */
  flash(seconds = 1.8): void {
    this.flashT = seconds;
  }

  private setStep(key: StepKey): void {
    this.key = key;
    const def = STEPS[key];
    this.root.dataset.step = key;
    this.pic.innerHTML = ICONS[def.icon];
    this.title.textContent = def.title;
    this.sub.textContent = def.sub;
    this.stepLabel.textContent = def.idx ? `BƯỚC ${def.idx}/${TOTAL_STEPS}` : 'CẢNH BÁO';
    this.pips.forEach((p, i) => {
      p.classList.toggle('on', def.idx > 0 && i < def.idx);
      p.classList.toggle('cur', i === def.idx - 1);
    });
    // Chạy lại hoạt ảnh đổi bước
    this.root.classList.remove('swap');
    void this.root.offsetWidth;
    this.root.classList.add('swap');
  }
}

// ---- Callout (câu hô lớn kiểu tiêu đề) ------------------------------------

const CALLOUT_MS = 1200;
const CALLOUT_OUT_MS = 320;

export class Callout {
  private el = document.getElementById('callout') as HTMLElement;
  private textEl = document.getElementById('callout-text') as HTMLElement;
  private t1 = 0;
  private t2 = 0;

  show(text: string, kind: 'ready' | 'fire' = 'ready', persist = false): void {
    window.clearTimeout(this.t1);
    window.clearTimeout(this.t2);
    this.textEl.textContent = text;
    this.el.dataset.kind = kind;
    this.el.classList.remove('out', 'in');
    void this.el.offsetWidth;
    this.el.classList.add('in');
    if (persist) return;
    this.t1 = window.setTimeout(() => {
      this.el.classList.add('out');
      this.t2 = window.setTimeout(() => this.el.classList.remove('in', 'out'), CALLOUT_OUT_MS);
    }, CALLOUT_MS);
  }
}
