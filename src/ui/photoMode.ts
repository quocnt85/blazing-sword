import type { AppVersion } from '../types';

export type PhotoTimerSeconds = 3 | 5 | 10;

export interface PhotoModeOptions {
  canvas: HTMLCanvasElement;
  getVersion: () => AppVersion;
  onPoseLock: (locked: boolean) => void;
  onBeep: (final: boolean) => void;
  onShutter: () => void;
  onCountdownStart?: () => void;
  initialTimer?: PhotoTimerSeconds;
  onTimerChange?: (seconds: PhotoTimerSeconds) => void;
}

type PhotoPhase = 'idle' | 'counting' | 'flashing' | 'preview';

const FLASH_DURATION = 0.2; // 200ms theo dt

export function parsePhotoTimer(v: unknown): PhotoTimerSeconds {
  const n = Number(v);
  if (n === 3 || n === 5 || n === 10) return n;
  return 10;
}

export class PhotoModeController {
  private btnPhoto = document.getElementById('btn-photo') as HTMLButtonElement;
  private timerBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-photo-timer]'));
  private countdownEl = document.getElementById('photo-countdown') as HTMLDivElement;
  private countdownNumEl = document.getElementById('photo-countdown-num') as HTMLDivElement;
  private btnCancel = document.getElementById('btn-photo-cancel') as HTMLButtonElement;
  private flashEl = document.getElementById('photo-flash') as HTMLDivElement;
  private modalEl = document.getElementById('photo-modal') as HTMLDivElement;
  private previewImg = document.getElementById('photo-preview-img') as HTMLImageElement;
  private modalBadge = document.getElementById('photo-modal-badge') as HTMLElement;
  private btnDownload = document.getElementById('btn-photo-download') as HTMLButtonElement;
  private btnRetake = document.getElementById('btn-photo-retake') as HTMLButtonElement;
  private btnClose = document.getElementById('btn-photo-close') as HTMLButtonElement;

  private phase: PhotoPhase = 'idle';
  private timerSeconds: PhotoTimerSeconds;
  private countdownRemaining = 0;
  private lastShownSec = 0;
  private flashRemaining = 0;
  private pendingShowModal = false;
  private previewUrl: string | null = null;
  private previewIsObjectUrl = false;
  private previewFilename = 'blazing-sword.png';
  private capturedVersion: AppVersion = 'voltron';

  constructor(private readonly opts: PhotoModeOptions) {
    this.timerSeconds = parsePhotoTimer(opts.initialTimer);
    this.syncTimerButtons();
    this.bindEvents();
  }

  private bindEvents(): void {
    this.btnPhoto.addEventListener('click', () => {
      this.startCountdown();
    });

    this.timerBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const sec = parsePhotoTimer(btn.dataset.photoTimer);
        this.setTimerSeconds(sec, true);
      });
    });

    this.btnCancel.addEventListener('click', () => {
      this.cancel();
    });

    this.btnDownload.addEventListener('click', () => {
      this.download();
    });

    this.btnRetake.addEventListener('click', () => {
      this.retake();
    });

    this.btnClose.addEventListener('click', () => {
      this.closePreview();
    });

    this.modalEl.addEventListener('click', (e) => {
      if (e.target === this.modalEl) this.closePreview();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (this.phase === 'counting') this.cancel();
      else if (this.phase === 'preview') this.closePreview();
    });
  }

  public getTimerSeconds(): PhotoTimerSeconds {
    return this.timerSeconds;
  }

  public setTimerSeconds(sec: PhotoTimerSeconds, notify = true): void {
    this.timerSeconds = sec;
    this.syncTimerButtons();
    if (notify) this.opts.onTimerChange?.(sec);
  }

  private syncTimerButtons(): void {
    this.timerBtns.forEach((btn) => {
      const active = Number(btn.dataset.photoTimer) === this.timerSeconds;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  public startCountdown(): void {
    if (this.phase === 'counting' || this.phase === 'flashing') return;
    if (this.phase === 'preview') this.closePreview();

    this.opts.onCountdownStart?.();
    this.phase = 'counting';
    this.countdownRemaining = this.timerSeconds;
    this.lastShownSec = this.timerSeconds;

    document.body.classList.add('photo-counting');
    this.countdownEl.hidden = false;
    this.showCountdownDigit(this.timerSeconds);

    this.opts.onPoseLock(true);
    this.opts.onBeep(this.timerSeconds <= 3);
  }

  public cancel(): void {
    if (this.phase !== 'counting') return;
    this.phase = 'idle';
    this.countdownRemaining = 0;
    this.countdownEl.hidden = true;
    document.body.classList.remove('photo-counting');
    this.opts.onPoseLock(false);
  }

  /** Cập nhật bộ đếm ngược và hiệu ứng flash theo dt (giây) ngay sau khi WebGL vẽ xong khung hình */
  public tick(dt: number): void {
    if (dt <= 0) return;

    if (this.phase === 'counting') {
      this.countdownRemaining -= dt;
      if (this.countdownRemaining <= 0) {
        this.triggerCapture();
        return;
      }
      const sec = Math.ceil(this.countdownRemaining);
      if (sec !== this.lastShownSec) {
        this.lastShownSec = sec;
        this.showCountdownDigit(sec);
        this.opts.onBeep(sec <= 3);
      }
      return;
    }

    if (this.phase === 'flashing') {
      if (this.flashRemaining <= 0) return;
      this.flashRemaining -= dt;
      const p = Math.max(0, Math.min(1, this.flashRemaining / FLASH_DURATION));
      this.flashEl.style.opacity = (p * 0.95).toFixed(3);
      if (this.flashRemaining <= 0) {
        this.flashRemaining = 0;
        this.flashEl.hidden = true;
        this.flashEl.style.opacity = '0';
        this.pendingShowModal = true;
        this.tryOpenPreview();
      }
    }
  }

  private showCountdownDigit(sec: number): void {
    this.countdownNumEl.textContent = String(sec);
    this.countdownNumEl.dataset.final = sec <= 3 ? '1' : '0';
    this.countdownNumEl.classList.remove('pop');
    void this.countdownNumEl.offsetWidth;
    this.countdownNumEl.classList.add('pop');
  }

  private triggerCapture(): void {
    this.countdownEl.hidden = true;
    document.body.classList.remove('photo-counting');

    this.opts.onShutter();
    this.opts.onPoseLock(false);

    const version = this.opts.getVersion();
    this.capturedVersion = version;
    this.revokePreviewUrl();
    this.pendingShowModal = false;

    const snapshotCanvas = this.captureCanvasWithWatermark(version);

    this.phase = 'flashing';
    this.flashRemaining = FLASH_DURATION;
    this.flashEl.hidden = false;
    this.flashEl.style.opacity = '0.95';

    const stamp = Date.now();
    this.previewFilename =
      version === 'hesman' ? `hesman-guom-anh-sang-${stamp}.png` : `voltron-blazing-sword-${stamp}.png`;

    if (typeof snapshotCanvas.toBlob === 'function') {
      snapshotCanvas.toBlob(
        (blob) => {
          if (this.phase !== 'flashing') return;
          if (blob) {
            this.previewUrl = URL.createObjectURL(blob);
            this.previewIsObjectUrl = true;
          } else {
            this.previewUrl = snapshotCanvas.toDataURL('image/png');
            this.previewIsObjectUrl = false;
          }
          this.tryOpenPreview();
        },
        'image/png',
      );
    } else {
      this.previewUrl = snapshotCanvas.toDataURL('image/png');
      this.previewIsObjectUrl = false;
      this.tryOpenPreview();
    }
  }

  private tryOpenPreview(): void {
    if (!this.pendingShowModal || !this.previewUrl || this.phase !== 'flashing') return;
    this.pendingShowModal = false;
    this.phase = 'preview';
    this.previewImg.src = this.previewUrl;
    this.modalBadge.textContent =
      this.capturedVersion === 'hesman' ? 'DŨNG SĨ HESMAN // GƯƠM ÁNH SÁNG' : 'VOLTRON // BLAZING SWORD';
    this.modalEl.hidden = false;
  }

  private captureCanvasWithWatermark(version: AppVersion): HTMLCanvasElement {
    const src = this.opts.canvas;
    const w = Math.max(1, src.width || Math.round(window.innerWidth));
    const h = Math.max(1, src.height || Math.round(window.innerHeight));

    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d');
    if (!ctx) return out;

    try {
      ctx.drawImage(src, 0, 0, w, h);
    } catch (err) {
      console.warn('Canvas capture failed', err);
    }

    this.stampWatermark(ctx, w, h, version);
    return out;
  }

  private stampWatermark(ctx: CanvasRenderingContext2D, w: number, h: number, version: AppVersion): void {
    const label = version === 'hesman' ? 'DŨNG SĨ HESMAN // GƯƠM ÁNH SÁNG' : 'VOLTRON // BLAZING SWORD';
    const minDim = Math.min(w, h);
    const padX = Math.round(Math.max(16, minDim * 0.03));
    const padY = Math.round(Math.max(14, minDim * 0.028));
    let fontSize = Math.round(Math.max(14, Math.min(34, minDim * 0.026)));

    ctx.save();
    ctx.font = `700 ${fontSize}px 'Orbitron', 'Rajdhani', 'Segoe UI', sans-serif`;
    const maxTextW = Math.max(120, w - padX * 3);
    const measured = ctx.measureText(label).width;
    if (measured > maxTextW) {
      fontSize = Math.max(11, Math.floor((fontSize * maxTextW) / measured));
      ctx.font = `700 ${fontSize}px 'Orbitron', 'Rajdhani', 'Segoe UI', sans-serif`;
    }

    const textW = ctx.measureText(label).width;
    const pillPadX = Math.round(fontSize * 0.72);
    const pillPadY = Math.round(fontSize * 0.44);
    const accentW = Math.max(3, Math.round(fontSize * 0.2));
    const boxW = textW + pillPadX * 2 + accentW + Math.round(fontSize * 0.35);
    const boxH = fontSize + pillPadY * 2;
    const boxX = w - padX - boxW;
    const boxY = h - padY - boxH;

    // Nền nhẹ giúp logo đọc rõ trên cả vùng sáng lẫn tối
    ctx.fillStyle = version === 'hesman' ? 'rgba(20, 6, 8, 0.56)' : 'rgba(5, 12, 24, 0.56)';
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(boxX, boxY, boxW, boxH, Math.round(fontSize * 0.35));
    } else {
      ctx.rect(boxX, boxY, boxW, boxH);
    }
    ctx.fill();

    ctx.strokeStyle = version === 'hesman' ? 'rgba(255, 215, 0, 0.45)' : 'rgba(56, 232, 255, 0.45)';
    ctx.lineWidth = Math.max(1, Math.round(fontSize * 0.06));
    ctx.stroke();

    // Vạch nhấn bên trái logo
    ctx.fillStyle = version === 'hesman' ? '#ff2a2a' : '#ff7b00';
    ctx.fillRect(boxX + pillPadX * 0.7, boxY + pillPadY * 0.75, accentW, boxH - pillPadY * 1.5);

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = Math.round(fontSize * 0.4);
    ctx.shadowOffsetY = 1;
    ctx.fillStyle = version === 'hesman' ? 'rgba(255, 230, 120, 0.92)' : 'rgba(225, 248, 255, 0.9)';
    ctx.fillText(label, boxX + boxW - pillPadX, boxY + boxH * 0.52);

    ctx.restore();
  }

  public download(): void {
    if (!this.previewUrl) return;
    const a = document.createElement('a');
    a.href = this.previewUrl;
    a.download = this.previewFilename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  public retake(): void {
    this.closePreview();
    this.startCountdown();
  }

  public closePreview(): void {
    this.modalEl.hidden = true;
    this.previewImg.removeAttribute('src');
    this.revokePreviewUrl();
    if (this.phase === 'preview' || this.phase === 'flashing') {
      this.phase = 'idle';
    }
  }

  private revokePreviewUrl(): void {
    if (this.previewUrl && this.previewIsObjectUrl) {
      URL.revokeObjectURL(this.previewUrl);
    }
    this.previewUrl = null;
    this.previewIsObjectUrl = false;
  }
}
