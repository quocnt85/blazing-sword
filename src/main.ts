import './style.css';
import { AppVersion, GestureFrame } from './types';
import { THEMES } from './themes';
import { GestureEngine } from './gestureEngine';
import { WebGLVfxEngine } from './webglVfxEngine';
import { SoundEngine } from './soundEngine';

const video = document.getElementById('webcam') as HTMLVideoElement;
const canvas = document.getElementById('vfx-canvas') as HTMLCanvasElement;
const dimOverlay = document.getElementById('dim-overlay') as HTMLDivElement;

const btnMenuToggle = document.getElementById('btn-menu-toggle') as HTMLButtonElement;
const menuDrawer = document.getElementById('menu-drawer') as HTMLDivElement;

const btnVoltron = document.getElementById('btn-voltron') as HTMLButtonElement;
const btnHesman = document.getElementById('btn-hesman') as HTMLButtonElement;
const btnLions = document.getElementById('btn-lions') as HTMLButtonElement;
const btnDim = document.getElementById('btn-dim') as HTMLButtonElement;
const btnAudio = document.getElementById('btn-audio') as HTMLButtonElement;
const btnReset = document.getElementById('btn-reset') as HTMLButtonElement;

const stateLabel = document.getElementById('state-label') as HTMLSpanElement;

const startOverlay = document.getElementById('start-overlay') as HTMLDivElement;
const btnStart = document.getElementById('btn-start') as HTMLButtonElement;
const startStatus = document.getElementById('start-status') as HTMLDivElement;
const pickCards = Array.from(document.querySelectorAll('.pick-card')) as HTMLButtonElement[];

const gestureEngine = new GestureEngine();
const vfxEngine = new WebGLVfxEngine(canvas);
const soundEngine = new SoundEngine();

let currentVersion: AppVersion = 'voltron';
let lionsEnabled = true;
let audioEnabled = true;
let dimEnabled = true;
let running = false;
let lastTime = 0;

function applyVersion(version: AppVersion): void {
  currentVersion = version;
  document.body.dataset.theme = version;

  btnVoltron.classList.toggle('active', version === 'voltron');
  btnHesman.classList.toggle('active', version === 'hesman');
  pickCards.forEach((c) => c.classList.toggle('active', c.dataset.pick === version));

  soundEngine.setVersion(version);
}

function resizeCanvas(): void {
  vfxEngine.resize(window.innerWidth, window.innerHeight);
}

function updateHud(frame: GestureFrame): void {
  const theme = THEMES[currentVersion];
  let label = `Khum 2 tay chạm nhau → Kéo dài ra`;

  if (frame.state === 'CHARGING') {
    label = 'ĐANG TỤ NĂNG LƯỢNG — KÉO 2 TAY RA!';
  } else if (frame.state === 'DRAWING') {
    label = `KÉO DÀI PLASMA (${Math.round(frame.drawProgress * 100)}%)`;
  } else if (frame.state === 'READY_LOCK') {
    label = 'ĐỦ ĐỘ DÀI! BỎ TAY TRÁI & VUNG TAY PHẢI!';
  } else if (frame.state === 'WIELDING') {
    label = `${theme.swordName} — VUNG TAY PHẢI ĐỂ CHÉM!`;
  }

  stateLabel.textContent = label;
}

function loop(now: number): void {
  if (!running) return;

  const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
  lastTime = now;

  const width = window.innerWidth;
  const height = window.innerHeight;
  const theme = THEMES[currentVersion];

  // 1. Process hand landmarks & gesture state machine
  const frame = gestureEngine.process(video, now, dt, width, height);

  // 2. Dispatch one-shot events to VFX & SFX
  for (const ev of frame.events) {
    vfxEngine.triggerEvent(ev, frame, theme);
    if (ev === 'CHARGE_START') soundEngine.playChargeStart();
    else if (ev === 'READY_LOCKED') soundEngine.playReadyLock();
    else if (ev === 'SWORD_FORMED') soundEngine.playSwordFormed();
    else if (ev === 'SLASH_HEAVY') soundEngine.playHeavySlash();
    else if (ev === 'DISMISSED') soundEngine.playDismiss();
  }

  // 3. Continuous SFX & WebGL HDR VFX update + render
  soundEngine.updateContinuous(frame.state, frame.chargeProgress, frame.drawProgress, frame.swingSpeed);
  vfxEngine.updateAndRender(dt, frame, theme);

  // 5. Update Pilot HUD
  updateHud(frame);

  requestAnimationFrame(loop);
}

async function launchCockpit(): Promise<void> {
  btnStart.disabled = true;
  startStatus.textContent = 'Đang khởi động âm thanh & xin quyền Camera...';

  try {
    soundEngine.init();

    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 60, min: 30 },
        facingMode: 'user',
      },
      audio: false,
    });

    video.srcObject = stream;
    await video.play();

    startStatus.textContent = 'Đang tải mô hình AI nhận diện 2 bàn tay (MediaPipe)...';
    await gestureEngine.init();

    startOverlay.classList.add('hidden');
    resizeCanvas();
    running = true;
    lastTime = performance.now();
    requestAnimationFrame(loop);
  } catch (err) {
    console.error(err);
    startStatus.textContent =
      'Không thể mở Camera hoặc tải AI model. Hãy kiểm tra quyền Camera trên trình duyệt và thử lại.';
    btnStart.disabled = false;
  }
}

// Event Listeners
window.addEventListener('resize', resizeCanvas);

btnMenuToggle.addEventListener('click', () => {
  menuDrawer.classList.toggle('hidden');
});

btnVoltron.addEventListener('click', () => applyVersion('voltron'));
btnHesman.addEventListener('click', () => applyVersion('hesman'));

pickCards.forEach((card) => {
  card.addEventListener('click', () => {
    const pick = card.dataset.pick as AppVersion;
    if (pick) applyVersion(pick);
  });
});

btnLions.addEventListener('click', () => {
  lionsEnabled = !lionsEnabled;
  vfxEngine.setLionsEnabled(lionsEnabled);
  btnLions.textContent = lionsEnabled ? 'LIONS: ON' : 'LIONS: OFF';
  btnLions.classList.toggle('active', lionsEnabled);
});

btnDim.addEventListener('click', () => {
  dimEnabled = !dimEnabled;
  dimOverlay.classList.toggle('off', !dimEnabled);
  btnDim.classList.toggle('active', dimEnabled);
});

btnAudio.addEventListener('click', () => {
  audioEnabled = !audioEnabled;
  soundEngine.setEnabled(audioEnabled);
  btnAudio.textContent = audioEnabled ? 'SFX: ON' : 'SFX: OFF';
  btnAudio.classList.toggle('active', audioEnabled);
});

btnReset.addEventListener('click', () => {
  gestureEngine.reset();
  soundEngine.playDismiss();
});

btnStart.addEventListener('click', launchCockpit);

// Initialize default theme
const urlParams = new URLSearchParams(window.location.search);
const demoMode = urlParams.get('demo');
const initTheme = (urlParams.get('theme') as AppVersion) || 'voltron';
applyVersion(initTheme === 'hesman' ? 'hesman' : 'voltron');
resizeCanvas();

// Automated visual review mode (?demo=charging|drawing|ready|wielding)
if (demoMode) {
  startOverlay.classList.add('hidden');
  running = true;
  let demoTime = 0;
  let triggered = false;

  const demoLoop = (now: number) => {
    const dt = 0.016;
    demoTime += dt;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const theme = THEMES[currentVersion];

    const cx = w * 0.5;
    const cy = h * 0.52;
    let frame: GestureFrame;

    if (demoMode === 'charging') {
      frame = {
        state: 'CHARGING',
        leftHand: { palmCenter: { x: cx - 35, y: cy } } as any,
        rightHand: { palmCenter: { x: cx + 35, y: cy } } as any,
        chargeProgress: 0.9,
        drawProgress: 0,
        center: { x: cx, y: cy },
        hiltPos: { x: cx, y: cy },
        tipPos: { x: cx, y: cy },
        angle: 0,
        dir3D: { x: 0, y: -1, z: 0 },
        up3D: { x: 0, y: 0, z: 1 },
        length: 0,
        handScale: 1,
        swingSpeed: 0,
        stateTime: demoTime,
        events: !triggered ? ['CHARGE_START'] : [],
      };
    } else if (demoMode === 'drawing') {
      const hilt = { x: w * 0.72, y: h * 0.54 };
      const tip = { x: w * 0.28, y: h * 0.46 };
      frame = {
        state: 'DRAWING',
        leftHand: { palmCenter: tip } as any,
        rightHand: { palmCenter: hilt } as any,
        chargeProgress: 1,
        drawProgress: 0.72,
        center: { x: cx, y: cy },
        hiltPos: hilt,
        tipPos: tip,
        angle: Math.atan2(tip.y - hilt.y, tip.x - hilt.x),
        dir3D: { x: -1, y: 0, z: 0 },
        up3D: { x: 0, y: 0, z: 1 },
        length: Math.hypot(tip.x - hilt.x, tip.y - hilt.y),
        handScale: 1,
        swingSpeed: 0,
        stateTime: demoTime,
        events: [],
      };
    } else if (demoMode === 'ready') {
      const hilt = { x: w * 0.8, y: h * 0.56 };
      const tip = { x: w * 0.2, y: h * 0.42 };
      frame = {
        state: 'READY_LOCK',
        leftHand: { palmCenter: tip } as any,
        rightHand: { palmCenter: hilt } as any,
        chargeProgress: 1,
        drawProgress: 1,
        center: { x: cx, y: cy },
        hiltPos: hilt,
        tipPos: tip,
        angle: Math.atan2(tip.y - hilt.y, tip.x - hilt.x),
        dir3D: { x: -1, y: 0, z: 0 },
        up3D: { x: 0, y: 0, z: 1 },
        length: Math.hypot(tip.x - hilt.x, tip.y - hilt.y),
        handScale: 1,
        swingSpeed: 0,
        stateTime: demoTime,
        events: !triggered ? ['READY_LOCKED'] : [],
      };
    } else {
      // wielding with gentle slash motion
      const hilt = { x: w * 0.58, y: h * 0.68 };
      const ang = -2.25 + Math.sin(demoTime * 3.2) * 0.35;
      const len = Math.min(w, h) * 0.74;
      const tip = { x: hilt.x + Math.cos(ang) * len, y: hilt.y + Math.sin(ang) * len };
      frame = {
        state: 'WIELDING',
        leftHand: null,
        rightHand: { palmCenter: hilt } as any,
        chargeProgress: 1,
        drawProgress: 1,
        center: hilt,
        hiltPos: hilt,
        tipPos: tip,
        angle: ang,
        dir3D: { x: Math.cos(ang) * 0.9, y: Math.sin(ang) * 0.9, z: 0.42 },
        up3D: { x: Math.sin(demoTime * 1.6) * 0.6, y: 0.2, z: 0.8 },
        length: len,
        handScale: 1,
        swingSpeed: 1400,
        stateTime: demoTime,
        events: !triggered ? ['SWORD_FORMED'] : [],
      };
    }

    triggered = true;
    for (const ev of frame.events) {
      vfxEngine.triggerEvent(ev, frame, theme);
    }
    vfxEngine.updateAndRender(dt, frame, theme);
    updateHud(frame);
    requestAnimationFrame(demoLoop);
  };
  requestAnimationFrame(demoLoop);
}
