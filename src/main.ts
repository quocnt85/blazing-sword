import './style.css';
import { AppVersion, GestureFrame, RobeastEvent, SummonStyle, SwordEvent, ThemeConfig } from './types';
import { THEMES } from './themes';
import { GestureEngine } from './gestureEngine';
import { WebGLVfxEngine } from './webglVfxEngine';
import { SoundEngine } from './soundEngine';
import { Callout, Coach, fillStaticIcons } from './ui/coach';
import { DemoRunner, parseDemoMode } from './ui/demo';
import { PhotoModeController, PhotoTimerSeconds, parsePhotoTimer } from './ui/photoMode';
import { SakugaOverlay, randomSlashWord, slashTiltAngle } from './ui/sakuga';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const video = $<HTMLVideoElement>('webcam');
const canvas = $<HTMLCanvasElement>('vfx-canvas');

const btnMenuToggle = $<HTMLButtonElement>('btn-menu-toggle');
const menuDrawer = $<HTMLDivElement>('menu-drawer');
const btnVoltron = $<HTMLButtonElement>('btn-voltron');
const btnHesman = $<HTMLButtonElement>('btn-hesman');
const btnHand = $<HTMLButtonElement>('btn-hand');
const sliderLength = $<HTMLInputElement>('slider-length');
const valLength = $<HTMLSpanElement>('val-length');
const sliderVolume = $<HTMLInputElement>('slider-volume');
const valVolume = $<HTMLSpanElement>('val-volume');
const btnLions = $<HTMLButtonElement>('btn-lions');
const btnDim = $<HTMLButtonElement>('btn-dim');
const btnAudio = $<HTMLButtonElement>('btn-audio');
const btnRobeast = $<HTMLButtonElement>('btn-robeast');
const btnFullscreen = $<HTMLButtonElement>('btn-fullscreen');
const btnRecord = $<HTMLButtonElement>('btn-record');
const btnReset = $<HTMLButtonElement>('btn-reset');
const recIndicator = $<HTMLDivElement>('rec-indicator');
const recTime = $<HTMLSpanElement>('rec-time');
const robeastHud = $<HTMLDivElement>('robeast-hud');
const robeastCombo = $<HTMLElement>('robeast-combo');
const robeastScore = $<HTMLElement>('robeast-score');
const btnUltimate = $<HTMLButtonElement>('btn-ultimate');
const ultimateBtnPct = $<HTMLSpanElement>('ultimate-btn-pct');
const ultimateBtnBar = btnUltimate.querySelector('.ultimate-btn-bar') as HTMLElement | null;

const startOverlay = $<HTMLDivElement>('start-overlay');
const btnStart = $<HTMLButtonElement>('btn-start');
const btnRetry = $<HTMLButtonElement>('btn-retry');
const startStatus = $<HTMLDivElement>('start-status');
const bootSteps = $<HTMLUListElement>('boot-steps');
const startError = $<HTMLDivElement>('start-error');
const startErrorTitle = $<HTMLElement>('start-error-title');
const startErrorText = $<HTMLElement>('start-error-text');
const pickCards = Array.from(document.querySelectorAll('.pick-card')) as HTMLButtonElement[];

const gestureEngine = new GestureEngine();
const vfxEngine = new WebGLVfxEngine(canvas);
const soundEngine = new SoundEngine();
const coach = new Coach();
const callout = new Callout();
const sakuga = new SakugaOverlay();

const urlParams = new URLSearchParams(window.location.search);
const demoMode = parseDemoMode(urlParams.get('demo'));

const PREFS_KEY = 'voltron_plasma_sword_prefs_v1';

interface UserPrefs {
  version: AppVersion;
  swordHand: 'right' | 'left';
  lengthPct: number;
  volumePct: number;
  photoTimer: PhotoTimerSeconds;
}

const DEFAULT_PREFS: UserPrefs = {
  version: 'voltron',
  swordHand: 'right',
  lengthPct: 100,
  volumePct: 100,
  photoTimer: 10,
};

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function loadPrefs(): UserPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<UserPrefs>;
    return {
      version: parsed.version === 'hesman' ? 'hesman' : 'voltron',
      swordHand: parsed.swordHand === 'left' ? 'left' : 'right',
      lengthPct: clampInt(parsed.lengthPct, 50, 140, DEFAULT_PREFS.lengthPct),
      volumePct: clampInt(parsed.volumePct, 0, 100, DEFAULT_PREFS.volumePct),
      photoTimer: parsePhotoTimer(parsed.photoTimer),
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function savePrefs(next: UserPrefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    /* bỏ qua khi trình duyệt chặn storage */
  }
}

const prefs = loadPrefs();

let currentVersion: AppVersion = prefs.version;
let lionsEnabled = true;
let audioEnabled = true;
let dimEnabled = true;
let robeastEnabled = false;
let swordHand: 'right' | 'left' = prefs.swordHand;
let lengthScale = prefs.lengthPct / 100;
let sfxVolume = prefs.volumePct / 100;
let lastSummonStyle: SummonStyle | null = null;
let soundStarted = false;
let simSilent = false;
let simTimeRef: number | null = null;
let lastFrame: GestureFrame | null = null;

// ---------------------------------------------------------------------------
// Vòng lặp: dừng khi tab ẩn, chạy lại (đặt lại lastTime) khi tab hiện
// ---------------------------------------------------------------------------

let loopActive = false;
let pausedByHide = false;
let rafId = 0;
let lastTime = 0;
let tickFn: (dt: number, now: number) => void = () => {};
let tickErrors = 0;

function loopWrap(now: number): void {
  if (!loopActive) return;
  rafId = requestAnimationFrame(loopWrap);
  const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
  lastTime = now;
  try {
    tickFn(dt, now);
  } catch (err) {
    // Một khung lỗi không được giết cả vòng lặp; chỉ ghi vài lần đầu
    if (tickErrors++ < 5) console.error(err);
  }
}

function startLoop(fn: (dt: number, now: number) => void): void {
  tickFn = fn;
  loopActive = true;
  lastTime = performance.now();
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(loopWrap);
}

function stopLoop(): void {
  loopActive = false;
  cancelAnimationFrame(rafId);
}

// ---------------------------------------------------------------------------
// Giữ màn hình sáng (Wake Lock), im lặng nếu không hỗ trợ
// ---------------------------------------------------------------------------

let wakeLock: { release?: () => Promise<void> } | null = null;

async function requestWakeLock(): Promise<void> {
  try {
    const wl = (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<unknown> } }).wakeLock;
    if (!wl || wakeLock) return;
    const lock = (await wl.request('screen')) as EventTarget & { release?: () => Promise<void> };
    wakeLock = lock;
    lock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch {
    wakeLock = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (loopActive) {
      pausedByHide = true;
      stopLoop();
    }
    if (soundStarted) {
      try {
        soundEngine.suspend();
      } catch {
        /* bỏ qua */
      }
    }
  } else {
    if (soundStarted) {
      try {
        soundEngine.resume();
      } catch {
        /* bỏ qua */
      }
    }
    if (pausedByHide) {
      pausedByHide = false;
      startLoop(tickFn);
    }
    if (gameStarted) void requestWakeLock();
  }
});

// ---------------------------------------------------------------------------
// Chủ đề, canvas
// ---------------------------------------------------------------------------

function applyVersion(version: AppVersion, persist = true): void {
  currentVersion = version;
  const theme = THEMES[version];
  document.body.dataset.theme = version;
  // Giữ biến CSS đồng bộ với themes.ts
  document.body.style.setProperty('--hud-primary', theme.hudPrimary);
  document.body.style.setProperty('--hud-secondary', theme.hudSecondary);
  document.body.style.setProperty('--hud-bg', theme.hudBg);

  btnVoltron.classList.toggle('active', version === 'voltron');
  btnHesman.classList.toggle('active', version === 'hesman');
  pickCards.forEach((c) => c.classList.toggle('active', c.dataset.pick === version));

  soundEngine.setVersion(version);
  if (persist) {
    prefs.version = version;
    savePrefs(prefs);
  }
}

function applySwordHand(hand: 'right' | 'left', persist = true): void {
  swordHand = hand;
  gestureEngine.setSwordHand(hand);
  btnHand.textContent = `TAY CẦM GƯƠM: ${hand === 'right' ? 'PHẢI' : 'TRÁI'}`;
  if (persist) {
    prefs.swordHand = hand;
    savePrefs(prefs);
  }
}

function applyLengthPct(pct: number, persist = true): void {
  const clamped = clampInt(pct, 50, 140, 100);
  lengthScale = clamped / 100;
  sliderLength.value = String(clamped);
  valLength.textContent = `${clamped}%`;
  gestureEngine.setLengthScale(lengthScale);
  if (persist) {
    prefs.lengthPct = clamped;
    savePrefs(prefs);
  }
}

function applyVolumePct(pct: number, persist = true): void {
  const clamped = clampInt(pct, 0, 100, 100);
  sfxVolume = clamped / 100;
  sliderVolume.value = String(clamped);
  valVolume.textContent = `${clamped}%`;
  soundEngine.setVolume(sfxVolume);
  if (persist) {
    prefs.volumePct = clamped;
    savePrefs(prefs);
  }
}

function ensureAudioStarted(): void {
  if (soundStarted) return;
  try {
    soundEngine.init();
    soundStarted = true;
    soundEngine.setEnabled(audioEnabled);
    soundEngine.setVolume(sfxVolume);
    soundEngine.setVersion(currentVersion);
    soundEngine.setSummonStyle(lastSummonStyle ?? 'kiss');
  } catch (err) {
    console.warn('Audio init failed', err);
  }
}

function getViewportSize(): { w: number; h: number } {
  const vv = window.visualViewport;
  const size = vv
    ? { w: Math.round(vv.width), h: Math.round(vv.height) }
    : { w: window.innerWidth, h: window.innerHeight };
  return { w: Math.max(1, size.w), h: Math.max(1, size.h) };
}

let lastViewportW = 0;
let lastViewportH = 0;
let lastViewportDpr = 0;

function resize(): void {
  const { w, h } = getViewportSize();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (w === lastViewportW && h === lastViewportH && dpr === lastViewportDpr) return;
  lastViewportW = w;
  lastViewportH = h;
  lastViewportDpr = dpr;
  vfxEngine.resize(w, h);
}

// ---------------------------------------------------------------------------
// Ghép sự kiện -> VFX, âm thanh, câu hô
// ---------------------------------------------------------------------------

function panOf(frame: GestureFrame): number {
  const { w } = getViewportSize();
  return Math.max(-1, Math.min(1, (frame.hiltPos.x / w) * 2 - 1));
}

function syncSummonStyle(frame: GestureFrame): void {
  const style: SummonStyle = frame.summonStyle ?? 'kiss';
  if (style !== lastSummonStyle) {
    lastSummonStyle = style;
    soundEngine.setSummonStyle(style);
  }
}

function playSound(ev: SwordEvent, frame: GestureFrame, pan: number): void {
  switch (ev) {
    case 'CHARGE_START':
      return soundEngine.playChargeStart();
    case 'CHARGE_READY':
      return soundEngine.playChargeReady();
    case 'CHARGE_FIZZLE':
      return soundEngine.playChargeFizzle();
    case 'DRAW_START':
      return soundEngine.playDrawStart();
    case 'READY_LOCKED':
      return soundEngine.playReadyLock();
    case 'SWORD_FORMED':
      return soundEngine.playSwordFormed();
    case 'SLASH_HEAVY':
      return soundEngine.playHeavySlash(frame.slash?.power ?? 1, pan);
    case 'ULTIMATE_READY':
      return soundEngine.playUltimateReady();
    case 'ULTIMATE_SLASH':
      return soundEngine.playUltimateSlash(pan);
    case 'ULTIMATE_HORIZONTAL':
      return soundEngine.playUltimateHorizontal(pan);
    case 'ULTIMATE_CROSS':
      return soundEngine.playUltimateCross();
    case 'DISMISSED':
      return soundEngine.playDismiss();
  }
}

function calloutFor(
  ev: SwordEvent,
  frame: GestureFrame,
  theme: ThemeConfig,
): { text: string; kind: 'ready' | 'fire' } | null {
  if (ev === 'CHARGE_READY') return { text: theme.pilotCallout, kind: 'ready' };
  if (ev === 'READY_LOCKED') return { text: 'NẮM TAY ĐỂ RÚT GƯƠM!', kind: 'ready' };
  if (ev === 'SWORD_FORMED') {
    const text =
      theme.id === 'voltron' && frame.summonStyle === 'parallel'
        ? 'LEGENDARY GREATSWORD!'
        : theme.formedCallout;
    return { text, kind: 'fire' };
  }
  if (ev === 'ULTIMATE_READY') {
    if (frame.ultimateType === 'horizontal') {
      return { text: 'TUYỆT CHIÊU NGANG — QUÉT MẠNH!', kind: 'ready' };
    }
    if (frame.ultimateType === 'vertical') {
      return { text: 'TUYỆT CHIÊU DỌC — BỔ XUỐNG!', kind: 'ready' };
    }
    return { text: 'TUYỆT CHIÊU SẴN SÀNG — BỔ XUỐNG!', kind: 'ready' };
  }
  if (ev === 'ULTIMATE_SLASH') return { text: theme.ultimateCallout, kind: 'fire' };
  if (ev === 'ULTIMATE_HORIZONTAL') {
    return { text: theme.id === 'hesman' ? 'SÓNG ÁNH SÁNG!' : 'HORIZON WAVE!', kind: 'fire' };
  }
  if (ev === 'ULTIMATE_CROSS') {
    return { text: theme.id === 'hesman' ? 'THẬP TỰ TRẢM!' : 'BLAZING CROSS!', kind: 'fire' };
  }
  return null;
}

function triggerSakuga(ev: SwordEvent, frame: GestureFrame, theme: ThemeConfig): void {
  if (ev === 'READY_LOCKED') {
    sakuga.spawn('KENG!', frame.hiltPos.x + 28, frame.hiltPos.y - 34, -0.18, theme, 0.95);
    return;
  }
  if (ev === 'SWORD_FORMED') {
    sakuga.spawn('BÙM!', frame.hiltPos.x - 16, frame.hiltPos.y - 46, 0.12, theme, 1.2);
    return;
  }
  if (ev === 'SLASH_HEAVY') {
    const pos = frame.slash ? frame.slash.to : frame.tipPos;
    const tilt = frame.slash ? slashTiltAngle(frame.slash.dir) : 0;
    const power = frame.slash?.power ?? 1;
    sakuga.spawn(randomSlashWord(), pos.x, pos.y, tilt, theme, 0.95 + (power - 1) * 0.25);
    return;
  }
  if (ev === 'ULTIMATE_SLASH') {
    const { w, h } = getViewportSize();
    const word = theme.comicMode ? 'TRẢM!' : 'FINAL SLASH!';
    sakuga.spawn(word, w * 0.5, h * 0.5, -0.07, theme, 1.9);
    return;
  }
  if (ev === 'ULTIMATE_HORIZONTAL') {
    const { w, h } = getViewportSize();
    const word = theme.comicMode ? 'SÓNG QUÉT!' : 'WAVE SLASH!';
    sakuga.spawn(word, w * 0.5, h * 0.5, 0.04, theme, 1.85);
    return;
  }
  if (ev === 'ULTIMATE_CROSS') {
    const { w, h } = getViewportSize();
    const word = theme.comicMode ? 'THẬP TỰ TRẢM!' : 'X-SLASH!';
    sakuga.spawn(word, w * 0.5, h * 0.5, -0.08, theme, 1.95);
  }
}

interface DispatchOpts {
  /** Không phát tiếng */
  silent?: boolean;
  /** Đang chạy nhanh tới mốc t: gom câu hô thay vì hiện ngay */
  simTime?: number;
}

let pendingCallout: { text: string; kind: 'ready' | 'fire'; time: number } | null = null;
let ultButtonGraceTimer = 0;
let lastUltVisible: boolean | null = null;
let lastUltCharge = -1;
let lastUltCharging: boolean | null = null;
let lastUltReady: boolean | null = null;
let lastUltLabel = '';
let lastUltAriaPct = -1;

function syncUltimateButton(frame: GestureFrame): void {
  const visible = frame.state === 'WIELDING';
  if (visible !== lastUltVisible) {
    lastUltVisible = visible;
    btnUltimate.hidden = !visible;
  }

  const ready = visible && !!frame.ultimateReady;
  const rawCharge = visible ? (ready ? 1 : Math.max(0, Math.min(1, frame.ultimateCharge ?? 0))) : 0;
  const charge = Math.round(rawCharge * 100) / 100;
  const charging = visible && !ready && charge > 0.01;
  const pct = Math.round(charge * 100);

  if (charge !== lastUltCharge) {
    lastUltCharge = charge;
    btnUltimate.style.setProperty('--ult-charge', String(charge));
  }
  if (pct !== lastUltAriaPct) {
    lastUltAriaPct = pct;
    ultimateBtnBar?.setAttribute('aria-valuenow', String(pct));
  }
  if (charging !== lastUltCharging) {
    lastUltCharging = charging;
    btnUltimate.dataset.charging = charging ? '1' : '0';
  }
  if (ready !== lastUltReady) {
    lastUltReady = ready;
    btnUltimate.dataset.ready = ready ? '1' : '0';
    btnUltimate.classList.toggle('ready', ready);
  }

  const label = ready ? 'VUNG!' : charging ? `${pct}%` : '';
  if (label !== lastUltLabel) {
    lastUltLabel = label;
    ultimateBtnPct.hidden = label === '';
    ultimateBtnPct.textContent = label;
  }
}

function dispatchEvents(frame: GestureFrame, opts: DispatchOpts = {}): void {
  if (frame.events.length === 0) return;
  const theme = THEMES[currentVersion];
  const pan = panOf(frame);
  for (const ev of frame.events) {
    if (ev === 'ULTIMATE_READY' && ultButtonGraceTimer > 0) {
      ultButtonGraceTimer = 0;
      continue;
    }
    vfxEngine.triggerEvent(ev, frame, theme);
    if (!opts.silent) playSound(ev, frame, pan);
    if (ev === 'CHARGE_FIZZLE') coach.flash();
    triggerSakuga(ev, frame, theme);
    const co = calloutFor(ev, frame, theme);
    if (!co) continue;
    if (opts.simTime !== undefined) pendingCallout = { ...co, time: opts.simTime };
    else callout.show(co.text, co.kind);
  }
}

function realTick(dt: number, now: number): void {
  if (ultButtonGraceTimer > 0) ultButtonGraceTimer = Math.max(0, ultButtonGraceTimer - dt);
  const theme = THEMES[currentVersion];
  const { w, h } = getViewportSize();
  if (w !== lastViewportW || h !== lastViewportH) resize();
  const frame = gestureEngine.process(video, now, dt, w, h);
  lastFrame = frame;

  syncSummonStyle(frame);
  dispatchEvents(frame);
  soundEngine.updateContinuous(frame.state, frame.chargeProgress, frame.drawProgress, frame.swingNorm, panOf(frame));
  vfxEngine.updateAndRender(dt, frame, theme);
  coach.update(frame, dt);
  syncUltimateButton(frame);
  sakuga.update(dt);
  photoMode.tick(dt);
}

// ---------------------------------------------------------------------------
// Màn hình bắt đầu: tiến độ, lỗi
// ---------------------------------------------------------------------------

type BootStep = 'audio' | 'camera' | 'engine' | 'model';
type BootState = 'pending' | 'active' | 'done' | 'error';

const BOOT_TEXT: Record<BootStep, string> = {
  audio: 'Đang khởi động âm thanh...',
  camera: 'Đang xin quyền Camera...',
  engine: 'Đang tải bộ nhận diện bàn tay...',
  model: 'Đang tải mô hình AI nhận diện 2 bàn tay...',
};

function setBoot(step: BootStep, state: BootState): void {
  const li = bootSteps.querySelector(`[data-step="${step}"]`);
  if (li) li.className = state;
  if (state === 'active') startStatus.textContent = BOOT_TEXT[step];
}

function errName(err: unknown): string {
  return err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
}

function describeError(phase: BootStep, err: unknown): { title: string; text: string } {
  if (phase === 'engine' || phase === 'model') {
    return {
      title: 'TẢI MÔ HÌNH THẤT BẠI',
      text: 'Không tải được bộ nhận diện bàn tay. Hãy kiểm tra kết nối mạng rồi thử lại.',
    };
  }
  const name = errName(err);
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return {
      title: 'CAMERA BỊ TỪ CHỐI',
      text: 'Hãy bấm biểu tượng ổ khoá cạnh thanh địa chỉ, cho phép Camera cho trang này rồi thử lại.',
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return {
      title: 'KHÔNG TÌM THẤY CAMERA',
      text: 'Máy chưa có webcam hoạt động. Hãy cắm hoặc bật camera rồi thử lại.',
    };
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return {
      title: 'CAMERA ĐANG BẬN',
      text: 'Một ứng dụng khác đang dùng camera. Hãy đóng nó rồi thử lại.',
    };
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return {
      title: 'TRÌNH DUYỆT KHÔNG DÙNG ĐƯỢC CAMERA',
      text: 'Hãy mở trang qua https hoặc localhost, bằng trình duyệt mới.',
    };
  }
  return { title: 'KHÔNG MỞ ĐƯỢC CAMERA', text: 'Đã có lỗi khi mở camera. Hãy thử lại.' };
}

async function openCamera(): Promise<MediaStream> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw Object.assign(new Error('getUserMedia unavailable'), { name: 'UnsupportedError' });
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 60 },
        facingMode: 'user',
      },
      audio: false,
    });
  } catch (err) {
    // Máy không đáp ứng ràng buộc: thử lại với cấu hình mặc định
    if (errName(err) === 'OverconstrainedError') {
      return navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    }
    throw err;
  }
}

let gameStarted = false;
let starting = false;

async function launchCockpit(): Promise<void> {
  if (starting) return;
  starting = true;
  btnStart.disabled = true;
  btnRetry.disabled = true;
  startError.hidden = true;
  bootSteps.hidden = false;
  bootSteps.querySelectorAll('li').forEach((li) => (li.className = 'pending'));

  let phase: BootStep = 'audio';
  let stream: MediaStream | null = null;

  try {
    setBoot('audio', 'active');
    ensureAudioStarted();
    setBoot('audio', 'done');

    phase = 'camera';
    setBoot('camera', 'active');
    stream = await openCamera();
    video.srcObject = stream;
    await video.play();
    vfxEngine.setVideo(video);
    setBoot('camera', 'done');

    phase = 'engine';
    setBoot('engine', 'active');
    await gestureEngine.init((stage) => {
      if (stage === 'wasm') {
        phase = 'engine';
        setBoot('engine', 'active');
      } else {
        phase = 'model';
        setBoot('engine', 'done');
        setBoot('model', 'active');
      }
    });
    setBoot('engine', 'done');
    setBoot('model', 'done');

    gestureEngine.setSwordHand(swordHand);
    gestureEngine.setLengthScale(lengthScale);
    startOverlay.classList.add('hidden');
    document.body.classList.add('playing');
    gameStarted = true;
    resize();
    startLoop(realTick);
    void requestWakeLock();
  } catch (err) {
    console.error(err);
    stream?.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    setBoot(phase, 'error');
    const d = describeError(phase, err);
    startStatus.textContent = '';
    startErrorTitle.textContent = d.title;
    startErrorText.textContent = d.text;
    startError.hidden = false;
    btnStart.disabled = false;
    btnRetry.disabled = false;
  } finally {
    starting = false;
  }
}

// ---------------------------------------------------------------------------
// Menu
// ---------------------------------------------------------------------------

function setToggle(btn: HTMLButtonElement, on: boolean, onText: string, offText: string): void {
  btn.textContent = on ? onText : offText;
  btn.classList.toggle('active', on);
}

let orientTimer1 = 0;
let orientTimer2 = 0;

function handleOrientationChange(): void {
  resize();
  window.clearTimeout(orientTimer1);
  window.clearTimeout(orientTimer2);
  orientTimer1 = window.setTimeout(resize, 150);
  orientTimer2 = window.setTimeout(resize, 350);
}

window.addEventListener('resize', resize);
window.addEventListener('orientationchange', handleOrientationChange);
window.visualViewport?.addEventListener('resize', resize);

btnMenuToggle.addEventListener('click', () => menuDrawer.classList.toggle('hidden'));

btnVoltron.addEventListener('click', () => applyVersion('voltron', true));
btnHesman.addEventListener('click', () => applyVersion('hesman', true));

pickCards.forEach((card) => {
  card.addEventListener('click', () => {
    const pick = card.dataset.pick as AppVersion;
    if (pick) applyVersion(pick, true);
  });
});

btnHand.addEventListener('click', () => {
  applySwordHand(swordHand === 'right' ? 'left' : 'right', true);
});

sliderLength.addEventListener('input', () => {
  applyLengthPct(Number(sliderLength.value), true);
});

sliderVolume.addEventListener('input', () => {
  applyVolumePct(Number(sliderVolume.value), true);
});

btnLions.addEventListener('click', () => {
  lionsEnabled = !lionsEnabled;
  vfxEngine.setLionsEnabled(lionsEnabled);
  setToggle(btnLions, lionsEnabled, 'SƯ TỬ: BẬT', 'SƯ TỬ: TẮT');
});

btnDim.addEventListener('click', () => {
  dimEnabled = !dimEnabled;
  vfxEngine.setCinematic(dimEnabled);
  setToggle(btnDim, dimEnabled, 'ĐIỆN ẢNH: BẬT', 'ĐIỆN ẢNH: TẮT');
});

btnAudio.addEventListener('click', () => {
  audioEnabled = !audioEnabled;
  soundEngine.setEnabled(audioEnabled);
  setToggle(btnAudio, audioEnabled, 'ÂM THANH: BẬT', 'ÂM THANH: TẮT');
});

function updateRobeastHud(combo: number, score: number, pop = false): void {
  robeastCombo.textContent = `x${combo}`;
  robeastScore.textContent = String(score);
  if (pop) {
    robeastHud.classList.remove('pop');
    void robeastHud.offsetWidth;
    robeastHud.classList.add('pop');
  }
}

function handleRobeastEvent(ev: RobeastEvent): void {
  const theme = THEMES[currentVersion];
  updateRobeastHud(ev.combo, ev.score, ev.type === 'HIT' || ev.type === 'BOSS_BREAK');
  const { w, h } = getViewportSize();
  const pan = ev.pos
    ? Math.max(-1, Math.min(1, (ev.pos.x / w) * 2 - 1))
    : lastFrame
      ? panOf(lastFrame)
      : 0;
  const silent = simSilent || (demoMode !== null && !soundStarted);

  if (ev.type === 'HIT') {
    if (!silent) soundEngine.playTargetHit(ev.combo, pan);
    const pos = ev.pos ?? { x: w * 0.5, y: h * 0.5 };
    const tilt = ev.dir ? slashTiltAngle(ev.dir) : -0.14;
    const label = ev.combo >= 2 && ev.combo % 2 === 1 ? `x${ev.combo}!` : 'BÙM!';
    sakuga.spawn(label, pos.x, pos.y, tilt, theme, ev.combo >= 4 ? 1.2 : 1.05);
    return;
  }

  if (ev.type === 'BOSS_SPAWN') {
    const co = { text: 'LÕI ROBEAST! CHÉM KẾT LIỄU!', kind: 'fire' as const };
    if (simTimeRef !== null) pendingCallout = { ...co, time: simTimeRef };
    else callout.show(co.text, co.kind);
    return;
  }

  if (ev.type === 'BOSS_BREAK') {
    if (!silent) soundEngine.playBossBreak();
    const co = { text: 'TIÊU DIỆT ROBEAST!', kind: 'fire' as const };
    if (simTimeRef !== null) pendingCallout = { ...co, time: simTimeRef };
    else callout.show(co.text, co.kind);
    const pos = ev.pos ?? { x: w * 0.5, y: h * 0.5 };
    sakuga.spawn('BÙM!', pos.x, pos.y, -0.08, theme, 1.55);
  }
}

function setRobeastEnabled(enabled: boolean): void {
  robeastEnabled = enabled;
  setToggle(btnRobeast, enabled, 'Đấu Robeast: Bật', 'Đấu Robeast: Tắt');
  document.body.classList.toggle('robeast-on', enabled);
  robeastHud.hidden = !enabled;
  if (enabled) updateRobeastHud(0, 0);
  vfxEngine.setRobeastMode(enabled, enabled ? handleRobeastEvent : undefined);
}

btnRobeast.addEventListener('click', () => {
  setRobeastEnabled(!robeastEnabled);
});

btnReset.addEventListener('click', () => {
  if (demoMode) return;
  const hadSword = !!lastFrame && (lastFrame.state === 'WIELDING' || lastFrame.state === 'READY_LOCK');
  ultButtonGraceTimer = 0;
  gestureEngine.reset();
  if (hadSword && lastFrame) {
    soundEngine.playDismiss();
    vfxEngine.triggerEvent('DISMISSED', lastFrame, THEMES[currentVersion]);
    syncUltimateButton({ ...lastFrame, state: 'IDLE', ultimateCharge: 0, ultimateReady: false });
  }
});

btnUltimate.addEventListener('click', () => {
  if (!lastFrame || lastFrame.state !== 'WIELDING') return;
  ensureAudioStarted();
  ultButtonGraceTimer = 0.25;
  gestureEngine.forceUltimateReady('vertical');
  soundEngine.playUltimateReady();
  callout.show('TUYỆT CHIÊU SẴN SÀNG — VUNG ĐỂ NỔ!', 'ready');
  vfxEngine.triggerEvent('ULTIMATE_READY', lastFrame, THEMES[currentVersion]);
  syncUltimateButton({
    ...lastFrame,
    ultimateReady: true,
    ultimateCharge: 1,
    ultimateType: 'vertical',
  });
});

// Toàn màn hình (ẩn nút nếu không hỗ trợ, ví dụ iPhone)
type FsDoc = Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => Promise<void> | void };
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
const fsRoot = document.documentElement as FsEl;
const fsDoc = document as FsDoc;
const fsSupported = !!(fsRoot.requestFullscreen || fsRoot.webkitRequestFullscreen);
btnFullscreen.hidden = !fsSupported;

btnFullscreen.addEventListener('click', () => {
  try {
    const active = fsDoc.fullscreenElement || fsDoc.webkitFullscreenElement;
    const res = active
      ? (fsDoc.exitFullscreen || fsDoc.webkitExitFullscreen)?.call(fsDoc)
      : (fsRoot.requestFullscreen || fsRoot.webkitRequestFullscreen)?.call(fsRoot);
    void Promise.resolve(res).catch(() => {});
  } catch {
    /* không hỗ trợ: bỏ qua */
  }
});

document.addEventListener('fullscreenchange', () => {
  btnFullscreen.textContent = document.fullscreenElement ? 'THOÁT TOÀN MÀN HÌNH' : 'TOÀN MÀN HÌNH';
});

// Ghi hình
const MIME_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4',
];

function pickMime(): string | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return null;
  return MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) ?? null;
}

const recMime = pickMime();
const recSupported = recMime !== null && typeof (canvas as { captureStream?: unknown }).captureStream === 'function';
btnRecord.hidden = !recSupported;

let recorder: MediaRecorder | null = null;
let recChunks: Blob[] = [];
let recStartedAt = 0;
let recTimer = 0;

function stopRecordingUi(): void {
  window.clearInterval(recTimer);
  recIndicator.hidden = true;
  btnRecord.classList.remove('recording');
  btnRecord.textContent = 'GHI HÌNH';
}

function startRecording(): void {
  if (!recMime) return;
  try {
    const stream = canvas.captureStream(30);
    const audio = soundStarted ? soundEngine.getRecordingStream() : null;
    audio?.getAudioTracks().forEach((t) => stream.addTrack(t));
    const rec = new MediaRecorder(stream, { mimeType: recMime, videoBitsPerSecond: 8_000_000 });
    recChunks = [];
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) recChunks.push(e.data);
    };
    rec.onstop = () => {
      stopRecordingUi();
      recorder = null;
      if (recChunks.length === 0) return;
      const blob = new Blob(recChunks, { type: recMime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `blazing-sword-${Date.now()}.${recMime.includes('mp4') ? 'mp4' : 'webm'}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
    };
    rec.onerror = () => {
      stopRecordingUi();
      recorder = null;
    };
    rec.start(1000);
    recorder = rec;
    recStartedAt = performance.now();
    recIndicator.hidden = false;
    recTime.textContent = '00:00';
    recTimer = window.setInterval(() => {
      const s = Math.floor((performance.now() - recStartedAt) / 1000);
      recTime.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }, 500);
    btnRecord.classList.add('recording');
    btnRecord.textContent = 'DỪNG GHI HÌNH';
  } catch (err) {
    console.warn('Recording failed', err);
    recorder = null;
    stopRecordingUi();
  }
}

btnRecord.addEventListener('click', () => {
  if (recorder && recorder.state !== 'inactive') recorder.stop();
  else startRecording();
});

btnStart.addEventListener('click', launchCockpit);
btnRetry.addEventListener('click', launchCockpit);

const photoMode = new PhotoModeController({
  canvas,
  getVersion: () => currentVersion,
  onPoseLock: (locked) => gestureEngine.setPoseLock(locked),
  onBeep: (final) => {
    if (soundStarted) soundEngine.playCountdownBeep(final);
  },
  onShutter: () => {
    if (soundStarted) soundEngine.playShutter();
  },
  onCountdownStart: () => {
    menuDrawer.classList.add('hidden');
    ensureAudioStarted();
  },
  initialTimer: prefs.photoTimer,
  onTimerChange: (sec) => {
    prefs.photoTimer = sec;
    savePrefs(prefs);
  },
});

// ---------------------------------------------------------------------------
// Khởi tạo
// ---------------------------------------------------------------------------

fillStaticIcons(document);
const initTheme = urlParams.get('theme');
const initialVersion: AppVersion =
  demoMode === 'hesman'
    ? 'hesman'
    : demoMode === 'voltron-parallel'
      ? 'voltron'
      : initTheme === 'hesman' || initTheme === 'voltron'
        ? initTheme
        : prefs.version;
applyVersion(initialVersion, false);
applySwordHand(prefs.swordHand, false);
applyLengthPct(prefs.lengthPct, false);
applyVolumePct(prefs.volumePct, false);
lastSummonStyle = 'kiss';
soundEngine.setSummonStyle('kiss');
vfxEngine.setLionsEnabled(lionsEnabled);
vfxEngine.setCinematic(dimEnabled);
setRobeastEnabled(demoMode === 'robeast');
resize();

// ---------------------------------------------------------------------------
// Chế độ demo (kiểm thử, không cần webcam)
//   ?demo=charging|drawing|ready|wielding   giữ ở một trạng thái
//   ?demo=sequence                          chạy lặp cả chuỗi (chu kỳ 8,7 s)
//   ?demo=ultimate                          nạp thẳng đứng -> ULTIMATE_SLASH
//   ?demo=ult-cross                         WIELDING -> ULTIMATE_CROSS tại t = 1,0 s
//   ?demo=voltron-parallel                  WIELDING với Greatsword (parallel)
//   ?demo=hesman                            tự chuyển Hesman + WIELDING chém mạnh
//   ?demo=robeast                           bật Đấu Robeast & vung chém liên tục
//   &t=<giây>                               mô phỏng tới t rồi đóng băng
// ---------------------------------------------------------------------------

if (demoMode) {
  startOverlay.classList.add('hidden');
  document.body.classList.add('playing');

  const runner = new DemoRunner(demoMode);
  const theme = (): ThemeConfig => THEMES[currentVersion];
  const tRaw = urlParams.get('t');
  const tParam = tRaw !== null && tRaw !== '' && Number.isFinite(Number(tRaw)) ? Math.max(0, Number(tRaw)) : null;

  // Âm thanh cần thao tác người dùng: bật ở lần chạm/bấm phím đầu tiên
  const enableDemoAudio = (): void => {
    ensureAudioStarted();
  };
  window.addEventListener('pointerdown', enableDemoAudio, { once: true });
  window.addEventListener('keydown', enableDemoAudio, { once: true });

  const step = (dt: number, silent: boolean, simTime?: number): GestureFrame => {
    const { w, h } = getViewportSize();
    if (w !== lastViewportW || h !== lastViewportH) resize();
    const frame = runner.advance(dt, w, h);
    lastFrame = frame;
    syncSummonStyle(frame);
    dispatchEvents(frame, { silent, simTime });
    syncUltimateButton(frame);
    return frame;
  };

  if (tParam !== null) {
    // Mô phỏng 0 -> t theo bước cố định, rồi giữ nguyên khung cuối
    const FF = 1 / 30;
    simSilent = true;
    simTimeRef = 0;
    let held = step(0, true, 0);
    vfxEngine.updateAndRender(0.001, held, theme());
    coach.update(held, 0);
    sakuga.update(0.001);
    while (runner.raw + 1e-9 < tParam) {
      const dt = Math.min(FF, tParam - runner.raw);
      simTimeRef = runner.raw + dt;
      held = step(dt, true, simTimeRef);
      vfxEngine.updateAndRender(dt, held, theme());
      coach.update(held, dt);
      sakuga.update(dt);
    }
    simSilent = false;
    simTimeRef = null;
    const pc = pendingCallout as { text: string; kind: 'ready' | 'fire'; time: number } | null;
    if (pc && tParam - pc.time <= 1.2) callout.show(pc.text, pc.kind, true);
    const frozen: GestureFrame = { ...held, events: [], slash: null };
    // dt rất nhỏ: VFX vẫn sống nhưng gần như đứng yên cho ảnh chụp ổn định
    startLoop((dt) => {
      vfxEngine.updateAndRender(0.001, frozen, theme());
      coach.update(frozen, 0);
      photoMode.tick(dt);
    });
  } else {
    startLoop((dt) => {
      const silent = !soundStarted;
      const frame = step(dt, silent);
      if (!silent) {
        soundEngine.updateContinuous(
          frame.state,
          frame.chargeProgress,
          frame.drawProgress,
          frame.swingNorm,
          panOf(frame),
        );
      }
      vfxEngine.updateAndRender(dt, frame, theme());
      coach.update(frame, dt);
      sakuga.update(dt);
      photoMode.tick(dt);
    });
  }
}
