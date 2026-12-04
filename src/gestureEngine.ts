import {
  Category,
  FilesetResolver,
  HandLandmarker,
  HandLandmarkerResult,
  NormalizedLandmark,
} from '@mediapipe/tasks-vision';
import {
  GestureFrame,
  HandPoint,
  SlashInfo,
  SummonStyle,
  SwordEvent,
  SwordState,
  UltimateType,
  Vec2,
  Vec3,
} from './types';

// ---------------------------------------------------------------------------
// Tunable constants. Distances are multiples of refScale (wrist -> middle MCP,
// in px) or of minDim (shorter screen side); times in seconds; rates in 1/s.
// ---------------------------------------------------------------------------

// Hand-size reference
const REF_SCALE_DEFAULT = 0.09; // x minDim, used until a hand has been measured
const REF_SCALE_RATE = 4.5; // smoothing of refScale (~0.22 s time constant)
const REF_SCALE_MAX_CHANGE_RATE = 0.35; // max +/-35% change per second

// Joined / pulled-apart distances between the two palm centres
const TOUCH_MULT = 1.9; // x refScale: palms pressed together count as "touching"
const TOUCH_CAP = 0.3; // x minDim: upper cap so touching is always reachable
const DRAW_START_MULT = 3.0; // x refScale: pulling past this starts the draw (~58% hysteresis over touch)
const DRAW_START_MIN_RATIO = 1.35; // drawStart is never below touch * this (hysteresis >= 35%)
const DRAW_START_CAP = 0.5; // x minDim
const DRAW_FULL_MULT = 6.5; // x refScale: full pull
const DRAW_FULL_CAP = 0.85; // x minDim
const DRAW_FULL_WIDTH_CAP = 0.8; // x width: keep it reachable on portrait phones
const DRAW_FULL_MIN_RATIO = 1.4; // drawFull >= drawStart * this
const DRAW_BACK_TO_TOUCH = 0.9; // x touch: hands brought back together while drawing -> CHARGING
const DRAW_LOCK_PROGRESS = 0.95;

// Charging
const CHARGE_TIME = 0.7; // s of touching hands to fill
const CHARGE_FIZZLE_DEBOUNCE = 0.1; // s apart before an unfinished charge fizzles
const CHARGE_MISSING_GRACE = 0.45; // s with zero hands tolerated while touching (charge keeps filling)
const SOLO_JOINED_RADIUS = 1.25; // x touch: a lone visible hand this near the joined spot still counts as joined
const DRAW_MISSING_GRACE = 0.45;
const IDLE_CHARGE_DECAY = 2.0; // chargeProgress per second falling back in IDLE

// READY_LOCK -> WIELDING
const READY_MIN_TIME = 0.35; // s before a fist/swing may form the sword (lets the callout show)
const READY_AUTO_FORM_TIME = 1.5; // s, fallback so nobody is stuck
const READY_MISSING_TIMEOUT = 1.2;
const FIST_HOLD = 0.12; // s of stable fist
const READY_DROP_HEIGHT = 0.14; // x height: other hand dropped this far below hilt = released
const READY_LEGACY_SOLO_TIME = 0.65; // s: other hand gone + this long -> form
const READY_SWING_SPEED = 0.32; // x minDim/s hand speed counted as the legacy "swing" trigger

// Sword geometry & Mobile Portrait tuning
const LENGTH_PER_REF = 10; // blade length = this x refScale
const LENGTH_MIN = 0.35; // x maxDim (desktop)
const LENGTH_MAX = 0.85; // x maxDim (desktop)
const MOBILE_LENGTH_SCALE = 0.72;
const MOBILE_LENGTH_MIN = 0.26; // x maxDim
const MOBILE_LENGTH_MAX = 0.58; // x maxDim
const FINAL_LENGTH_MIN = 0.22; // x maxDim
const FINAL_LENGTH_MAX = 0.9; // x maxDim
const MOBILE_GESTURE_SCALE = 0.85; // drawFull & slashHigh scale on mobile/portrait
const LENGTH_USER_MIN = 0.5;
const LENGTH_USER_MAX = 1.4;
const HAND_SCALE_DIV = 82;

// Summon style detection (CHARGING)
const SUMMON_STYLE_RATE = 8; // 1/s smoothing for dot(dirL, dirR)
const SUMMON_PARALLEL_MIN_DOT = 0.42;
const SUMMON_KISS_MAX_DOT = 0.25;

// Smoothing rates (1/s). ~28/s equals the old 0.38-per-frame at 60 fps.
const HILT_RATE = 28;
const TIP_RATE = 22;
const ANGLE_RATE = 18;
const LENGTH_RATE = 7;
const DRAW_PROGRESS_RATE = 18;
const SWING_SPEED_RATE = 22;
const VELOCITY_RATE = 30;
const ANGULAR_VEL_RATE = 18;
const ANGULAR_VEL_MAX = 22; // rad/s clamp

// Ballistic follow-through when sword hand drops briefly due to motion blur
const BALLISTIC_MIN_ANGULAR_VEL = 3.5; // rad/s
const BALLISTIC_MAX_MISSING_TIME = 0.14; // s
const BALLISTIC_DAMPING = 12; // 1/s

// Slash
const SLASH_LOW = 0.9; // x minDim/s: slash begins
const SLASH_HIGH = 2.2; // x minDim/s: heavy slash threshold (swingNorm = 1)
const SLASH_END_RATIO = 0.6; // slash over when speed < LOW * this
const SLASH_TRAVEL_REF = 2.0; // x refScale min tip travel, rejects angle-noise jitter
const SLASH_TRAVEL_MIN = 0.16; // x minDim
const SLASH_TRAVEL_MAX = 0.32; // x minDim
const SLASH_COOLDOWN = 0.35; // s
const SLASH_ARM_DELAY = 0.6; // s after SWORD_FORMED before slashes count (formation burst)
const SLASH_MAX_AGE = 0.5; // s: re-anchor "from" if a swing lingers without firing
const TIP_VEL_BUFFER_SIZE = 4;
const SLASH_DIR_VEL_WEIGHT = 0.65;
const SLASH_DIR_FROMTO_WEIGHT = 0.35;
const SLASH_FOLLOW_THROUGH_TIME = 0.10; // s anti-rebound window after heavy/ultimate slash
const SLASH_FOLLOW_THROUGH_REVERSE_MULT = 0.35; // continuous angle tracking rate scale when reversing

// Ultimate charge & slashes
const ULTIMATE_ANGLE_TOL = 0.45; // rad (~26 deg) around straight up (-PI/2)
const ULTIMATE_HORIZONTAL_ANGLE_TOL = 0.35; // rad (~20 deg) around 0 or ±PI
const ULTIMATE_MAX_SWING_NORM = 0.18;
const ULTIMATE_CHARGE_TIME = 1.0; // s holding upright to fill
const ULTIMATE_HORIZONTAL_CHARGE_TIME = 1.0; // s holding horizontal to fill
const ULTIMATE_DECAY_RATE = 2.0; // per second decay when leaving hold pose early
const ULTIMATE_READY_DURATION = 4.0; // s max ready window
const ULTIMATE_SLASH_DIR_Y = 0.42; // min downward unit Y component
const ULTIMATE_SLASH_SPEED_MULT = 0.95; // x slashHigh: require a deliberate fast swing
const ULTIMATE_SLASH_TRAVEL_MULT = 0.88; // x minTravel
const ULTIMATE_SLASH_POWER = 2.5;
const ULTIMATE_HORIZONTAL_DIR_X = 0.5; // min horizontal unit X component
const ULTIMATE_HORIZONTAL_SPEED_MULT = 0.95; // x slashHigh
const ULTIMATE_HORIZONTAL_POWER = 2.4;
const ULTIMATE_CROSS_WINDOW = 1.2; // s between two SLASH_HEAVY strikes
const ULTIMATE_CROSS_MAX_DOT = 0.7; // |dot| < 0.7 (~45°..135°)
const ULTIMATE_CROSS_POWER = 2.5;
const ULTIMATE_COOLDOWN = 4.5; // s after ultimateReady expires or ULTIMATE_SLASH / ULTIMATE_HORIZONTAL before recharging

// Dismiss (open hand, held still)
const DISMISS_TIME = 1.0;
const DISMISS_ARM_DELAY = 0.8; // s after forming before dismiss can start
const DISMISS_ARM_NOT_OPEN = 0.2; // s the sword hand must be seen not-open since forming before dismiss arms
const DISMISS_MAX_HAND_SPEED = 0.4; // x minDim/s
const DISMISS_SLASH_QUIET = 0.5; // s since last slash activity
const DISMISS_OPEN_FLICKER = 0.15; // s of non-open tolerated before resetting
const WIELD_MISSING_TIMEOUT = 1.5;

// Identity tracking
const SWORD_GATING_REF_MULT = 3.8; // x refScale gating radius for single-hand sword re-association
const SWORD_GATING_DIM_MULT = 0.38; // x minDim minimum gating radius
const OTHER_TRACK_TIMEOUT = 0.35; // s missing before stale other-hand position expires

// Pose classification (mean tip->wrist over mcp->wrist ratio, 3D)
const FIST_AVG_RATIO = 1.15;
const OPEN_AVG_RATIO = 1.6;
const OPEN_FINGER_RATIO = 1.45;
const CUPPED_AVG_RATIO = 1.45;

// Detection plumbing
const MAX_DT = 0.1;
const STALE_DETECTION = 0.5; // s without a fresh detection -> hands considered gone
const MAX_VELOCITY_GAP = 0.25; // s between detections beyond which velocity is skipped

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return normalize3({
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
  });
}

function angleDiff(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function lerpAngle(a: number, b: number, t: number): number {
  const diff = ((b - a + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  return a + diff * t;
}

/** Frame-rate independent smoothing factor for a rate in 1/s */
function rateAlpha(rate: number, dt: number): number {
  return 1 - Math.exp(-rate * dt);
}

/** Adaptive smoothing (1-Euro style): rock-solid when still, instant when slashing fast. Targets are per-60fps-frame. */
function adaptiveAlpha(speedNorm: number, dt: number, minCutoff = 0.16, maxCutoff = 0.88): number {
  const target = minCutoff + Math.min(1, speedNorm) * (maxCutoff - minCutoff);
  return 1 - Math.pow(1 - target, Math.max(0, dt * 60));
}

function handForwardDir2(h: HandPoint): Vec2 | null {
  const dx = h.middleMcp.x - h.wrist.x;
  const dy = h.middleMcp.y - h.wrist.y;
  const len = Math.hypot(dx, dy);
  if (len < 4) return null;
  return { x: dx / len, y: dy / len };
}

type HandednessLabel = 'Left' | 'Right' | 'Unknown';

interface Roles {
  sword: HandPoint | null;
  other: HandPoint | null;
}

export class GestureEngine {
  private landmarker: HandLandmarker | null = null;
  private state: SwordState = 'IDLE';
  private stateTime = 0;
  private swordSide: 'right' | 'left' = 'right';
  private lengthScale = 1.0;
  private poseLocked = false;

  private chargeProgress = 0;
  private drawProgress = 0;
  private chargeReadyFired = false;
  private fizzleTimer = 0;
  private joinedCenter: Vec2 = { x: 0, y: 0 };

  // Summon style tracking (CHARGING -> locked for DRAWING/READY_LOCK/WIELDING)
  private summonStyle: SummonStyle = 'kiss';
  private summonDotSmooth = 0;
  private summonDotInitialized = false;

  // Detection cache (skip repeated inference on the same video frame)
  private lastVideoTime = -1;
  private lastDetectTs = -1;
  private sinceDetect = 0;
  private cachedHands: HandPoint[] = [];

  // Role tracking
  private roleSwordPos: Vec2 | null = null; // previous-frame palm, null if missing
  private roleOtherPos: Vec2 | null = null;
  private lastSwordPos: Vec2 | null = null; // persistent through occlusion
  private lastSwordVel: Vec2 = { x: 0, y: 0 };
  private lastOtherPos: Vec2 | null = null;
  private lastOtherVel: Vec2 = { x: 0, y: 0 };
  private velPrevSword: Vec2 | null = null;
  private velPrevOther: Vec2 | null = null;
  private swordVel: Vec2 = { x: 0, y: 0 };
  private otherVel: Vec2 = { x: 0, y: 0 };

  private prevTipPos: Vec2 | null = null;

  private smoothHilt: Vec2 = { x: 0, y: 0 };
  private smoothTip: Vec2 = { x: 0, y: 0 };
  private smoothAngle = -Math.PI / 2;
  private smoothDir3D: Vec3 = { x: 0, y: -1, z: 0 };
  private smoothUp3D: Vec3 = { x: 0, y: 0, z: 1 };
  private smoothLength = 0;
  private smoothHandScale = 1.0;
  private smoothSwingSpeed = 0;
  private smoothTipVel: Vec2 = { x: 0, y: 0 };
  private smoothAngularVel = 0;
  private refScale = 0;
  private refScaleMeasured = false;

  private missingTwoHandsTimer = 0;
  private missingSwordTimer = 0;
  private missingOtherTimer = 0;
  private readyReleased = false;
  private fistTimer = 0;

  // Slash tracking
  private slashActive = false;
  private slashFrom: Vec2 = { x: 0, y: 0 };
  private slashAge = 0;
  private slashFired = false;
  private lastHeavySlashTime = -10;
  private lastSlashActivityTime = -10;
  private lastCrossSlashDir: Vec2 | null = null;
  private lastCrossSlashTime = -10;
  private tipVelBuffer: Vec2[] = [];
  private followThroughTimer = 0;
  private followThroughSign = 0;

  // Dismiss tracking
  private dismissTimer = 0;
  private openFlickerTimer = 0;
  private dismissArmed = false;
  private notOpenTimer = 0;

  // Ultimate tracking
  private ultimateCharge = 0;
  private verticalCharge = 0;
  private horizontalCharge = 0;
  private chargingUltimateType: 'vertical' | 'horizontal' | undefined = undefined;
  private ultimateReady = false;
  private readyUltimateType: 'vertical' | 'horizontal' | undefined = undefined;
  private ultimateReadyTimer = 0;
  private ultimateCooldownTimer = 0;
  private pendingUltimateReadyEvent = false;

  private totalTime = 0;

  public async init(onProgress?: (stage: 'wasm' | 'model') => void): Promise<void> {
    onProgress?.('wasm');
    const vision = await FilesetResolver.forVisionTasks(
      'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm'
    );

    onProgress?.('model');
    const create = (delegate: 'GPU' | 'CPU') =>
      HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath:
            'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
          delegate,
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });

    try {
      this.landmarker = await create('GPU');
    } catch (err) {
      console.warn('HandLandmarker GPU init failed, retrying on CPU', err);
      this.landmarker = await create('CPU');
    }
  }

  public setSwordHand(side: 'right' | 'left'): void {
    if (this.swordSide === side) return;
    this.swordSide = side;
    // Force re-assignment by screen side instead of continuity matching
    this.roleSwordPos = null;
    this.roleOtherPos = null;
    if (this.state === 'READY_LOCK' || this.state === 'WIELDING') {
      if (this.lastOtherPos !== null) {
        [this.lastSwordPos, this.lastOtherPos] = [this.lastOtherPos, this.lastSwordPos];
        [this.lastSwordVel, this.lastOtherVel] = [this.lastOtherVel, this.lastSwordVel];
        [this.velPrevSword, this.velPrevOther] = [this.velPrevOther, this.velPrevSword];
        [this.swordVel, this.otherVel] = [this.otherVel, this.swordVel];
      }
    } else {
      this.lastSwordPos = null;
      this.lastOtherPos = null;
      this.lastSwordVel = { x: 0, y: 0 };
      this.lastOtherVel = { x: 0, y: 0 };
    }
  }

  public setLengthScale(scale: number): void {
    this.lengthScale = clamp(Number.isFinite(scale) ? scale : 1.0, LENGTH_USER_MIN, LENGTH_USER_MAX);
  }

  public setPoseLock(locked: boolean): void {
    this.poseLocked = locked;
    if (locked) {
      this.dismissTimer = 0;
      this.openFlickerTimer = 0;
    }
  }

  public forceUltimateReady(type: 'vertical' | 'horizontal' = 'vertical'): void {
    if (this.state !== 'WIELDING') return;
    this.ultimateCooldownTimer = 0;
    this.ultimateReady = true;
    this.readyUltimateType = type;
    this.chargingUltimateType = type;
    this.ultimateCharge = 1;
    this.verticalCharge = type === 'vertical' ? 1 : 0;
    this.horizontalCharge = type === 'horizontal' ? 1 : 0;
    this.ultimateReadyTimer = 0;
    this.pendingUltimateReadyEvent = true;
  }

  public reset(): void {
    this.state = 'IDLE';
    this.stateTime = 0;
    this.chargeProgress = 0;
    this.drawProgress = 0;
    this.chargeReadyFired = false;
    this.fizzleTimer = 0;
    this.summonStyle = 'kiss';
    this.summonDotSmooth = 0;
    this.summonDotInitialized = false;
    this.readyReleased = false;
    this.fistTimer = 0;
    this.missingSwordTimer = 0;
    this.missingOtherTimer = 0;
    this.missingTwoHandsTimer = 0;
    this.roleSwordPos = null;
    this.roleOtherPos = null;
    this.lastSwordPos = null;
    this.lastSwordVel = { x: 0, y: 0 };
    this.lastOtherPos = null;
    this.lastOtherVel = { x: 0, y: 0 };
    this.velPrevSword = null;
    this.velPrevOther = null;
    this.swordVel = { x: 0, y: 0 };
    this.otherVel = { x: 0, y: 0 };
    this.prevTipPos = null;
    this.smoothSwingSpeed = 0;
    this.smoothTipVel = { x: 0, y: 0 };
    this.smoothAngularVel = 0;
    this.smoothLength = 0;
    this.slashActive = false;
    this.slashFired = false;
    this.lastCrossSlashDir = null;
    this.lastCrossSlashTime = -10;
    this.tipVelBuffer = [];
    this.followThroughTimer = 0;
    this.followThroughSign = 0;
    this.dismissTimer = 0;
    this.openFlickerTimer = 0;
    this.resetUltimate();
    this.lastVideoTime = -1;
    this.cachedHands = [];
  }

  public process(
    video: HTMLVideoElement,
    timestampMs: number,
    dt: number,
    width: number,
    height: number
  ): GestureFrame {
    dt = clamp(Number.isFinite(dt) ? dt : 0, 0, MAX_DT);
    this.totalTime += dt;
    this.stateTime += dt;
    this.sinceDetect += dt;
    const events: SwordEvent[] = [];
    let slash: SlashInfo | null = null;
    let firedUltimateType: UltimateType | undefined = undefined;

    const minDim = Math.min(width, height);
    const maxDim = Math.max(width, height);

    // ---- Detection (once per distinct video frame) ----
    let fresh = false;
    let detDt = 0;
    const canDetect = !!this.landmarker && video.readyState >= 2;
    if (!this.landmarker) {
      this.cachedHands = [];
    } else if (canDetect && video.currentTime !== this.lastVideoTime) {
      const ts = Math.max(timestampMs, this.lastDetectTs + 1);
      let results: HandLandmarkerResult | null = null;
      try {
        results = this.landmarker.detectForVideo(video, ts);
      } catch (err) {
        console.warn('detectForVideo failed', err);
      }
      this.lastDetectTs = ts;
      this.lastVideoTime = video.currentTime;
      if (results) {
        fresh = true;
        detDt = this.sinceDetect;
        this.sinceDetect = 0;

        // Exact object-fit: cover mapping from video space -> viewport space
        const vw = video.videoWidth || width;
        const vh = video.videoHeight || height;
        const videoAspect = vw / vh;
        const screenAspect = width / height;
        let renderW = width;
        let renderH = height;
        let offsetX = 0;
        let offsetY = 0;
        if (videoAspect > screenAspect) {
          renderH = height;
          renderW = height * videoAspect;
          offsetX = (width - renderW) * 0.5;
        } else {
          renderW = width;
          renderH = width / videoAspect;
          offsetY = (height - renderH) * 0.5;
        }

        const landmarksList = results.landmarks ?? [];
        const handednessList = results.handedness ?? results.handednesses ?? [];
        const hands: HandPoint[] = [];
        for (let i = 0; i < landmarksList.length; i++) {
          const lms = landmarksList[i];
          if (lms && lms.length >= 21) {
            const handedness = this.parseHandedness(handednessList[i]);
            hands.push(this.extractHandPoint(lms, renderW, renderH, offsetX, offsetY, handedness));
          }
        }
        this.cachedHands = hands.slice(0, 2);
      }
    }
    if (this.sinceDetect > STALE_DETECTION) this.cachedHands = [];
    const hands = this.cachedHands;
    const handsVisible = Math.min(2, hands.length);

    // ---- refScale (hand size reference) ----
    if (hands.length > 0) {
      let sum = 0;
      for (const h of hands) {
        const palmLen = dist(h.wrist, h.middleMcp);
        const fistWidth = dist(h.indexMcp, h.pinkyMcp);
        sum += Math.max(palmLen, fistWidth * 1.18);
      }
      const measured = Math.max(8, sum / hands.length);
      if (!this.refScaleMeasured) {
        this.refScale = measured;
        this.refScaleMeasured = true;
      } else {
        const smoothed = lerp(this.refScale, measured, rateAlpha(REF_SCALE_RATE, dt));
        const maxDelta = this.refScale * REF_SCALE_MAX_CHANGE_RATE * dt;
        this.refScale = Math.max(8, clamp(smoothed, this.refScale - maxDelta, this.refScale + maxDelta));
      }
    } else if (!this.refScaleMeasured) {
      this.refScale = minDim * REF_SCALE_DEFAULT;
    }
    const refScale = this.refScale;

    // ---- Role assignment (rightHand = sword hand, leftHand = other) ----
    const { sword, other } = this.assignRoles(hands, width, minDim, dt);

    // Velocities from fresh detections only (duplicates would read as zero then double)
    if (fresh) {
      const gapOk = detDt > 0.001 && detDt < MAX_VELOCITY_GAP;
      const velAlpha = rateAlpha(VELOCITY_RATE, Math.max(detDt, 0.001));
      if (sword) {
        if (gapOk && this.velPrevSword) {
          const raw = {
            x: (sword.palmCenter.x - this.velPrevSword.x) / detDt,
            y: (sword.palmCenter.y - this.velPrevSword.y) / detDt,
          };
          this.swordVel = { x: lerp(this.swordVel.x, raw.x, velAlpha), y: lerp(this.swordVel.y, raw.y, velAlpha) };
        }
        this.velPrevSword = { ...sword.palmCenter };
      } else {
        this.velPrevSword = null;
        this.swordVel = { x: 0, y: 0 };
      }
      if (other) {
        if (gapOk && this.velPrevOther) {
          const raw = {
            x: (other.palmCenter.x - this.velPrevOther.x) / detDt,
            y: (other.palmCenter.y - this.velPrevOther.y) / detDt,
          };
          this.otherVel = { x: lerp(this.otherVel.x, raw.x, velAlpha), y: lerp(this.otherVel.y, raw.y, velAlpha) };
        }
        this.velPrevOther = { ...other.palmCenter };
      } else {
        this.velPrevOther = null;
        this.otherVel = { x: 0, y: 0 };
      }
    }
    if (sword) {
      sword.velocity = { ...this.swordVel };
      sword.speed = Math.hypot(this.swordVel.x, this.swordVel.y);
      this.lastSwordVel = { ...this.swordVel };
    } else {
      const decayAlpha = rateAlpha(6, dt);
      this.lastSwordVel.x = lerp(this.lastSwordVel.x, 0, decayAlpha);
      this.lastSwordVel.y = lerp(this.lastSwordVel.y, 0, decayAlpha);
    }
    if (other) {
      other.velocity = { ...this.otherVel };
      other.speed = Math.hypot(this.otherVel.x, this.otherVel.y);
      this.lastOtherVel = { ...this.otherVel };
      this.missingOtherTimer = 0;
    } else {
      this.missingOtherTimer += dt;
      const decayAlpha = rateAlpha(6, dt);
      this.lastOtherVel.x = lerp(this.lastOtherVel.x, 0, decayAlpha);
      this.lastOtherVel.y = lerp(this.lastOtherVel.y, 0, decayAlpha);
      if (this.missingOtherTimer > OTHER_TRACK_TIMEOUT) {
        this.lastOtherPos = null;
      }
    }

    // Hand-size scale (lion / hilt size) tracked whenever the sword hand is visible
    const swordSpeedNorm = sword ? sword.speed / Math.max(200, minDim * 1.4) : 0;
    if (sword) {
      const fistWidth = dist(sword.indexMcp, sword.pinkyMcp);
      const palmLen = dist(sword.wrist, sword.middleMcp);
      const handPixelSize = Math.max(fistWidth * 1.15, palmLen * 0.85);
      const rawScale = clamp(handPixelSize / HAND_SCALE_DIV, 0.45, 2.6);
      this.smoothHandScale = lerp(this.smoothHandScale, rawScale, adaptiveAlpha(swordSpeedNorm, dt, 0.14, 0.55));
    }

    // ---- Thresholds scaled by hand size, capped by screen (with mobile portrait tuning) ----
    const isMobilePortrait = width < 640 || height > width * 1.1;
    const mobileGestureMult = isMobilePortrait ? MOBILE_GESTURE_SCALE : 1.0;
    const touch = Math.min(TOUCH_MULT * refScale, minDim * TOUCH_CAP);
    const drawStart = clamp(DRAW_START_MULT * refScale, touch * DRAW_START_MIN_RATIO, minDim * DRAW_START_CAP);
    const drawFull = Math.max(
      drawStart * DRAW_FULL_MIN_RATIO,
      Math.min(DRAW_FULL_MULT * refScale, minDim * DRAW_FULL_CAP, width * DRAW_FULL_WIDTH_CAP) * mobileGestureMult
    );
    const baseLength = isMobilePortrait
      ? clamp(LENGTH_PER_REF * MOBILE_LENGTH_SCALE * refScale, MOBILE_LENGTH_MIN * maxDim, MOBILE_LENGTH_MAX * maxDim)
      : clamp(LENGTH_PER_REF * refScale, LENGTH_MIN * maxDim, LENGTH_MAX * maxDim);
    const targetLength = clamp(baseLength * this.lengthScale, FINAL_LENGTH_MIN * maxDim, FINAL_LENGTH_MAX * maxDim);
    const slashLow = minDim * SLASH_LOW;
    const slashHigh = minDim * SLASH_HIGH * mobileGestureMult;

    let center: Vec2 = { x: width * 0.5, y: height * 0.5 };
    if (sword && other) {
      center = {
        x: (sword.palmCenter.x + other.palmCenter.x) * 0.5,
        y: (sword.palmCenter.y + other.palmCenter.y) * 0.5,
      };
    } else if (sword) {
      center = { ...sword.palmCenter };
    } else if (other) {
      center = { ...other.palmCenter };
    }

    const toIdle = (emitDismissed: boolean) => {
      this.state = 'IDLE';
      this.stateTime = 0;
      this.drawProgress = 0;
      this.prevTipPos = null;
      this.smoothTipVel = { x: 0, y: 0 };
      this.smoothAngularVel = 0;
      this.slashActive = false;
      this.slashFired = false;
      this.lastCrossSlashDir = null;
      this.lastCrossSlashTime = -10;
      this.tipVelBuffer = [];
      this.followThroughTimer = 0;
      this.followThroughSign = 0;
      this.dismissTimer = 0;
      this.openFlickerTimer = 0;
      this.fistTimer = 0;
      this.missingSwordTimer = 0;
      this.missingOtherTimer = 0;
      this.missingTwoHandsTimer = 0;
      this.lastSwordPos = null;
      this.lastSwordVel = { x: 0, y: 0 };
      this.lastOtherPos = null;
      this.lastOtherVel = { x: 0, y: 0 };
      this.resetUltimate();
      if (emitDismissed) events.push('DISMISSED');
    };

    // ---------------- STATE MACHINE ----------------
    if (this.state === 'IDLE') {
      this.chargeProgress = Math.max(0, this.chargeProgress - dt * IDLE_CHARGE_DECAY);
      this.drawProgress = 0;
      this.readyReleased = false;
      this.missingTwoHandsTimer = 0;
      const sa = rateAlpha(SWING_SPEED_RATE, dt);
      this.smoothSwingSpeed = lerp(this.smoothSwingSpeed, 0, sa);
      this.smoothTipVel.x = lerp(this.smoothTipVel.x, 0, sa);
      this.smoothTipVel.y = lerp(this.smoothTipVel.y, 0, sa);

      if (sword && other && dist(sword.palmCenter, other.palmCenter) < touch) {
        this.state = 'CHARGING';
        this.stateTime = 0;
        this.chargeProgress = 0;
        this.chargeReadyFired = false;
        this.fizzleTimer = 0;
        this.summonStyle = 'kiss';
        this.summonDotSmooth = 0;
        this.summonDotInitialized = false;
        this.updateSummonStyle(other, sword, dt);
        this.joinedCenter = { ...center };
        this.smoothHilt = { ...center };
        this.smoothTip = { ...center };
        this.smoothLength = 0;
        events.push('CHARGE_START');
      }
    } else if (this.state === 'CHARGING') {
      const solo = sword && !other ? sword : other && !sword ? other : null;
      const bothVisible = !!sword && !!other;
      const fillCharge = () => {
        if (this.chargeProgress < 1) {
          this.chargeProgress = Math.min(1, this.chargeProgress + dt / CHARGE_TIME);
          if (this.chargeProgress >= 1 && !this.chargeReadyFired) {
            this.chargeReadyFired = true;
            events.push('CHARGE_READY');
          }
        }
      };
      const fizzle = () => {
        toIdle(false);
        this.fizzleTimer = 0;
        events.push('CHARGE_FIZZLE');
      };

      if (bothVisible) {
        this.missingTwoHandsTimer = 0;
        const handDist = dist(sword!.palmCenter, other!.palmCenter);
        const charged = this.chargeProgress >= 1;

        if (handDist <= drawStart) {
          this.fizzleTimer = 0;
          this.joinedCenter = { ...center };
          this.updateSummonStyle(other!, sword!, dt);
          fillCharge();
        } else if (charged) {
          this.state = 'DRAWING';
          this.stateTime = 0;
          this.drawProgress = 0;
          events.push('DRAW_START');
        } else {
          this.fizzleTimer += dt;
          if (this.fizzleTimer > CHARGE_FIZZLE_DEBOUNCE) {
            this.state = 'IDLE';
            this.stateTime = 0;
            this.fizzleTimer = 0;
            events.push('CHARGE_FIZZLE');
          }
        }
      } else if (solo) {
        // Pressed palms often hide one hand: a lone hand near the joined spot still counts as joined
        if (dist(solo.palmCenter, this.joinedCenter) < touch * SOLO_JOINED_RADIUS) {
          this.missingTwoHandsTimer = 0;
          this.fizzleTimer = 0;
          fillCharge();
        } else {
          this.fizzleTimer += dt;
          if (this.fizzleTimer > CHARGE_FIZZLE_DEBOUNCE) fizzle();
        }
      } else {
        // No hands at all: short grace, charge keeps filling meanwhile
        this.missingTwoHandsTimer += dt;
        fillCharge();
        if (this.missingTwoHandsTimer > CHARGE_MISSING_GRACE) fizzle();
      }

      if (this.state === 'CHARGING') {
        const a = rateAlpha(HILT_RATE, dt);
        this.smoothHilt.x = lerp(this.smoothHilt.x, this.joinedCenter.x, a);
        this.smoothHilt.y = lerp(this.smoothHilt.y, this.joinedCenter.y, a);
        this.smoothTip = { ...this.smoothHilt };
        this.smoothLength = 0;
        center = { ...this.joinedCenter };
      }
    } else if (this.state === 'DRAWING') {
      if (!sword || !other) {
        this.missingTwoHandsTimer += dt;
        if (this.missingTwoHandsTimer > DRAW_MISSING_GRACE) {
          toIdle(true);
        }
      } else {
        this.missingTwoHandsTimer = 0;
        const handDist = dist(sword.palmCenter, other.palmCenter);
        const progress = clamp((handDist - touch) / Math.max(1, drawFull - touch), 0, 1);
        this.drawProgress = lerp(this.drawProgress, progress, rateAlpha(DRAW_PROGRESS_RATE, dt));

        const ha = rateAlpha(HILT_RATE, dt);
        this.smoothHilt.x = lerp(this.smoothHilt.x, sword.palmCenter.x, ha);
        this.smoothHilt.y = lerp(this.smoothHilt.y, sword.palmCenter.y, ha);
        const ta = rateAlpha(HILT_RATE, dt);
        this.smoothTip.x = lerp(this.smoothTip.x, other.palmCenter.x, ta);
        this.smoothTip.y = lerp(this.smoothTip.y, other.palmCenter.y, ta);
        this.smoothAngle = Math.atan2(this.smoothTip.y - this.smoothHilt.y, this.smoothTip.x - this.smoothHilt.x);
        this.smoothLength = dist(this.smoothHilt, this.smoothTip);
        this.updateDir3DFromAngle(dt);

        if (handDist < touch * DRAW_BACK_TO_TOUCH) {
          this.state = 'CHARGING';
          this.stateTime = 0;
          this.fizzleTimer = 0;
          this.joinedCenter = { ...center };
        } else if (this.drawProgress >= DRAW_LOCK_PROGRESS) {
          this.state = 'READY_LOCK';
          this.stateTime = 0;
          this.drawProgress = 1;
          this.readyReleased = false;
          this.fistTimer = 0;
          this.missingSwordTimer = 0;
          events.push('READY_LOCKED');
        }
      }
    } else if (this.state === 'READY_LOCK') {
      if (sword) {
        this.missingSwordTimer = 0;
        const ha = rateAlpha(HILT_RATE, dt);
        this.smoothHilt.x = lerp(this.smoothHilt.x, sword.palmCenter.x, ha);
        this.smoothHilt.y = lerp(this.smoothHilt.y, sword.palmCenter.y, ha);

        let desiredAngle: number;
        if (other && dist(other.palmCenter, this.smoothHilt) > refScale * 1.5) {
          desiredAngle = Math.atan2(other.palmCenter.y - this.smoothHilt.y, other.palmCenter.x - this.smoothHilt.x);
          if (other.palmCenter.y > sword.palmCenter.y + height * READY_DROP_HEIGHT) this.readyReleased = true;
        } else {
          if (!other) this.readyReleased = true;
          desiredAngle = Math.atan2(sword.middleMcp.y - sword.wrist.y, sword.middleMcp.x - sword.wrist.x);
        }
        this.smoothAngle = lerpAngle(this.smoothAngle, desiredAngle, rateAlpha(ANGLE_RATE, dt));
        this.smoothLength = lerp(this.smoothLength, targetLength, rateAlpha(LENGTH_RATE, dt));
        this.smoothTip.x = this.smoothHilt.x + Math.cos(this.smoothAngle) * this.smoothLength;
        this.smoothTip.y = this.smoothHilt.y + Math.sin(this.smoothAngle) * this.smoothLength;
        this.updateDir3DFromAngle(dt);

        // Fist stability only counts after the minimum dwell
        if (sword.isFist && this.stateTime > READY_MIN_TIME) this.fistTimer += dt;
        else if (!sword.isFist) this.fistTimer = 0;

        const fistFormed = this.fistTimer >= FIST_HOLD;
        const legacyFormed =
          this.stateTime > READY_MIN_TIME &&
          this.readyReleased &&
          (sword.speed > minDim * READY_SWING_SPEED || (!other && this.stateTime > READY_LEGACY_SOLO_TIME));
        const autoFormed = this.stateTime > READY_AUTO_FORM_TIME;

        if (fistFormed || legacyFormed || autoFormed) {
          this.state = 'WIELDING';
          this.stateTime = 0;
          this.prevTipPos = null;
          this.smoothSwingSpeed = 0;
          this.smoothTipVel = { x: 0, y: 0 };
          this.smoothAngularVel = 0;
          this.slashActive = false;
          this.slashFired = false;
          this.lastCrossSlashDir = null;
          this.lastCrossSlashTime = -10;
          this.tipVelBuffer = [];
          this.followThroughTimer = 0;
          this.followThroughSign = 0;
          this.dismissTimer = 0;
          this.openFlickerTimer = 0;
          this.dismissArmed = false;
          this.notOpenTimer = 0;
          this.resetUltimate();
          this.lastHeavySlashTime = this.totalTime; // cooldown covers the arming delay
          this.lastSlashActivityTime = this.totalTime;
          events.push('SWORD_FORMED');
        }
      } else {
        this.missingSwordTimer += dt;
        if (this.missingSwordTimer > READY_MISSING_TIMEOUT) toIdle(true);
      }
    } else if (this.state === 'WIELDING') {
      if (this.followThroughTimer > 0) {
        this.followThroughTimer = Math.max(0, this.followThroughTimer - dt);
        if (this.followThroughTimer === 0) {
          this.followThroughSign = 0;
        }
      }

      if (sword) {
        this.missingSwordTimer = 0;

        // Grip axis runs through the fist from pinky knuckle -> index knuckle
        const fistCenter = {
          x: (sword.indexMcp.x + sword.pinkyMcp.x) * 0.5,
          y: (sword.indexMcp.y + sword.pinkyMcp.y) * 0.5,
        };

        // Adaptive smoothing: rock-steady when still, instant when slashing
        const posAlpha = adaptiveAlpha(swordSpeedNorm, dt, 0.22, 0.88);
        const rotAlpha = adaptiveAlpha(swordSpeedNorm, dt, 0.15, 0.78);

        this.smoothHilt.x = lerp(this.smoothHilt.x, fistCenter.x, posAlpha);
        this.smoothHilt.y = lerp(this.smoothHilt.y, fistCenter.y, posAlpha);

        const gripAngle = Math.atan2(sword.indexMcp.y - sword.pinkyMcp.y, sword.indexMcp.x - sword.pinkyMcp.x);
        const angleDelta = angleDiff(this.smoothAngle, gripAngle);
        const reversingDuringFollowThrough =
          this.followThroughTimer > 0 &&
          this.followThroughSign !== 0 &&
          angleDelta * this.followThroughSign < 0;
        // Scale the continuous smoothing rate by 0.35x so post-slash anti-rebound is FPS-independent
        const angleAlpha = reversingDuringFollowThrough
          ? 1 - Math.pow(Math.max(0, 1 - rotAlpha), SLASH_FOLLOW_THROUGH_REVERSE_MULT)
          : rotAlpha;

        const prevAngle = this.smoothAngle;
        this.smoothAngle = lerpAngle(this.smoothAngle, gripAngle, angleAlpha);
        if (dt > 0.001) {
          const rawAngVel = angleDiff(prevAngle, this.smoothAngle) / dt;
          this.smoothAngularVel = clamp(
            lerp(this.smoothAngularVel, rawAngVel, rateAlpha(ANGULAR_VEL_RATE, dt)),
            -ANGULAR_VEL_MAX,
            ANGULAR_VEL_MAX
          );
        }

        // Full 3D blade direction (Z clamped to prevent 3D flip jitter)
        const rawZ = clamp((sword.indexMcp3D.z - sword.pinkyMcp3D.z) * 1.1, -0.55, 0.55);
        const rawDir3D = normalize3({
          x: sword.indexMcp3D.x - sword.pinkyMcp3D.x,
          y: sword.indexMcp3D.y - sword.pinkyMcp3D.y,
          z: rawZ,
        });
        const rawUp3D = normalize3({
          x: sword.middleMcp3D.x - sword.wrist3D.x,
          y: sword.middleMcp3D.y - sword.wrist3D.y,
          z: clamp((sword.middleMcp3D.z - sword.wrist3D.z) * 1.1, -0.5, 0.5),
        });
        this.smoothDir3D = lerp3(this.smoothDir3D, rawDir3D, angleAlpha);
        this.smoothUp3D = lerp3(this.smoothUp3D, rawUp3D, angleAlpha * 0.85);

        this.smoothLength = lerp(this.smoothLength, targetLength, rateAlpha(LENGTH_RATE, dt));
        this.smoothTip = {
          x: this.smoothHilt.x + Math.cos(this.smoothAngle) * this.smoothLength,
          y: this.smoothHilt.y + Math.sin(this.smoothAngle) * this.smoothLength,
        };

        // ---- Tip speed + slash detection ----
        if (this.prevTipPos && dt > 0.001) {
          const invDt = 1 / dt;
          const rawVx = (this.smoothTip.x - this.prevTipPos.x) * invDt;
          const rawVy = (this.smoothTip.y - this.prevTipPos.y) * invDt;
          const raw = Math.hypot(rawVx, rawVy);
          const sa = rateAlpha(SWING_SPEED_RATE, dt);
          this.smoothSwingSpeed = lerp(this.smoothSwingSpeed, raw, sa);
          this.smoothTipVel.x = lerp(this.smoothTipVel.x, rawVx, sa);
          this.smoothTipVel.y = lerp(this.smoothTipVel.y, rawVy, sa);
          this.pushTipVelSample(this.smoothTipVel);
        }
        this.prevTipPos = { ...this.smoothTip };
        const speed = this.smoothSwingSpeed;
        const tipVelY = this.smoothTipVel.y;
        let ultimateSlashedThisFrame = false;

        if (!this.slashActive) {
          if (speed > slashLow) {
            this.slashActive = true;
            this.slashFired = false;
            this.slashFrom = { ...this.smoothTip };
            this.slashAge = 0;
          }
        } else {
          this.slashAge += dt;
          this.lastSlashActivityTime = this.totalTime;
          if (speed < slashLow * SLASH_END_RATIO) {
            this.slashActive = false;
            this.slashFired = false;
          } else {
            const travel = dist(this.smoothTip, this.slashFrom);
            const minTravel = clamp(
              SLASH_TRAVEL_REF * refScale,
              minDim * SLASH_TRAVEL_MIN,
              minDim * SLASH_TRAVEL_MAX
            );
            const armed = this.stateTime > SLASH_ARM_DELAY;
            const cooled = this.totalTime - this.lastHeavySlashTime > SLASH_COOLDOWN;
            const dx = this.smoothTip.x - this.slashFrom.x;
            const dy = this.smoothTip.y - this.slashFrom.y;
            const len = Math.hypot(dx, dy) || 1;
            const fromToDir = { x: dx / len, y: dy / len };
            const dir = this.computeLockedSlashDir(fromToDir);
            const armFollowThrough = () => {
              this.followThroughTimer = SLASH_FOLLOW_THROUGH_TIME;
              this.followThroughSign = Math.sign(this.smoothAngularVel);
            };

            const canUltimateVertical =
              this.ultimateReady &&
              this.readyUltimateType === 'vertical' &&
              !this.slashFired &&
              armed &&
              cooled &&
              tipVelY > 0 &&
              dir.y > ULTIMATE_SLASH_DIR_Y &&
              speed > slashHigh * ULTIMATE_SLASH_SPEED_MULT &&
              travel >= minTravel * ULTIMATE_SLASH_TRAVEL_MULT;

            const canUltimateHorizontal =
              this.ultimateReady &&
              this.readyUltimateType === 'horizontal' &&
              !this.slashFired &&
              armed &&
              cooled &&
              Math.abs(dir.x) > ULTIMATE_HORIZONTAL_DIR_X &&
              speed > slashHigh * ULTIMATE_HORIZONTAL_SPEED_MULT &&
              travel >= minTravel;

            if (canUltimateVertical) {
              this.slashFired = true;
              this.lastHeavySlashTime = this.totalTime;
              this.lastCrossSlashDir = null;
              this.lastCrossSlashTime = -10;
              this.resetUltimate(ULTIMATE_COOLDOWN);
              armFollowThrough();
              ultimateSlashedThisFrame = true;
              firedUltimateType = 'vertical';
              slash = {
                from: { ...this.slashFrom },
                to: { ...this.smoothTip },
                dir,
                power: ULTIMATE_SLASH_POWER,
              };
              events.push('ULTIMATE_SLASH');
            } else if (canUltimateHorizontal) {
              this.slashFired = true;
              this.lastHeavySlashTime = this.totalTime;
              this.lastCrossSlashDir = null;
              this.lastCrossSlashTime = -10;
              this.resetUltimate(ULTIMATE_COOLDOWN);
              armFollowThrough();
              ultimateSlashedThisFrame = true;
              firedUltimateType = 'horizontal';
              slash = {
                from: { ...this.slashFrom },
                to: { ...this.smoothTip },
                dir,
                power: ULTIMATE_HORIZONTAL_POWER,
              };
              events.push('ULTIMATE_HORIZONTAL');
            } else if (
              !this.slashFired &&
              armed &&
              cooled &&
              speed > slashHigh &&
              travel >= minTravel &&
              !(
                this.ultimateReady &&
                this.readyUltimateType === 'vertical' &&
                tipVelY > 0 &&
                dir.y > 0.15 &&
                travel < minTravel * 4
              ) &&
              !(
                this.ultimateReady &&
                this.readyUltimateType === 'horizontal' &&
                Math.abs(this.smoothTipVel.x) > speed * 0.25 &&
                travel < minTravel * 4
              )
            ) {
              this.slashFired = true;
              this.lastHeavySlashTime = this.totalTime;
              armFollowThrough();
              const canCross =
                this.lastCrossSlashDir !== null &&
                this.totalTime - this.lastCrossSlashTime <= ULTIMATE_CROSS_WINDOW &&
                Math.abs(this.lastCrossSlashDir.x * dir.x + this.lastCrossSlashDir.y * dir.y) <
                  ULTIMATE_CROSS_MAX_DOT;

              if (canCross) {
                this.lastCrossSlashDir = null;
                this.lastCrossSlashTime = -10;
                firedUltimateType = 'cross';
                slash = {
                  from: { ...this.slashFrom },
                  to: { ...this.smoothTip },
                  dir,
                  power: ULTIMATE_CROSS_POWER,
                };
                events.push('ULTIMATE_CROSS');
              } else {
                this.lastCrossSlashDir = { ...dir };
                this.lastCrossSlashTime = this.totalTime;
                slash = {
                  from: { ...this.slashFrom },
                  to: { ...this.smoothTip },
                  dir,
                  power: clamp(speed / slashHigh, 1, 2),
                };
                events.push('SLASH_HEAVY');
              }
            } else if (!this.slashFired && this.slashAge > SLASH_MAX_AGE) {
              // Lingering wave: re-anchor so stale origin can't fake travel
              this.slashFrom = { ...this.smoothTip };
              this.slashAge = 0;
            }
          }
        }

        // ---- Dismiss: open hand, nearly still, not mid-swing (suppressed when poseLocked) ----
        const sinceSlash = this.totalTime - this.lastSlashActivityTime;
        if (!this.dismissArmed) {
          if (!sword.isOpen) this.notOpenTimer += dt;
          else this.notOpenTimer = 0;
          if (this.notOpenTimer >= DISMISS_ARM_NOT_OPEN) this.dismissArmed = true;
        }
        if (this.poseLocked) {
          this.openFlickerTimer = 0;
          this.dismissTimer = 0;
        } else {
          const calm =
            this.dismissArmed &&
            this.stateTime > DISMISS_ARM_DELAY &&
            !this.slashActive &&
            sinceSlash > DISMISS_SLASH_QUIET &&
            sword.speed < minDim * DISMISS_MAX_HAND_SPEED &&
            !sword.isFist;
          if (calm && sword.isOpen) {
            this.openFlickerTimer = 0;
            this.dismissTimer += dt;
          } else if (calm) {
            this.openFlickerTimer += dt;
            if (this.openFlickerTimer > DISMISS_OPEN_FLICKER) this.dismissTimer = 0;
          } else {
            this.openFlickerTimer = 0;
            this.dismissTimer = 0;
          }
          if (this.dismissTimer >= DISMISS_TIME) {
            toIdle(true);
            this.chargeProgress = 0;
          }
        }

        // ---- Ultimate charge / ready window ----
        if (this.state === 'WIELDING' && !ultimateSlashedThisFrame) {
          const currentSwingNorm = slashHigh > 0 ? clamp(this.smoothSwingSpeed / slashHigh, 0, 1.5) : 0;
          const currentDismissProgress = this.poseLocked ? 0 : clamp(this.dismissTimer / DISMISS_TIME, 0, 1);
          const calmHold = currentSwingNorm < ULTIMATE_MAX_SWING_NORM && currentDismissProgress === 0;
          const uprightHold =
            calmHold && Math.abs(angleDiff(this.smoothAngle, -Math.PI / 2)) < ULTIMATE_ANGLE_TOL;
          const horizDiff = Math.min(
            Math.abs(angleDiff(this.smoothAngle, 0)),
            Math.abs(angleDiff(this.smoothAngle, Math.PI))
          );
          const horizHold = calmHold && horizDiff < ULTIMATE_HORIZONTAL_ANGLE_TOL;
          this.updateUltimateState(dt, uprightHold, horizHold, events);
        }
      } else {
        this.missingSwordTimer += dt;
        const ballistic =
          Math.abs(this.smoothAngularVel) > BALLISTIC_MIN_ANGULAR_VEL &&
          this.missingSwordTimer < BALLISTIC_MAX_MISSING_TIME;

        if (ballistic) {
          this.smoothAngle += this.smoothAngularVel * dt;
          this.smoothAngularVel *= Math.exp(-dt * BALLISTIC_DAMPING);
          const nextTip = {
            x: this.smoothHilt.x + Math.cos(this.smoothAngle) * this.smoothLength,
            y: this.smoothHilt.y + Math.sin(this.smoothAngle) * this.smoothLength,
          };
          this.smoothTip = nextTip;
          this.updateDir3DFromAngle(dt);

          if (this.prevTipPos && dt > 0.001) {
            const invDt = 1 / dt;
            const rawVx = (nextTip.x - this.prevTipPos.x) * invDt;
            const rawVy = (nextTip.y - this.prevTipPos.y) * invDt;
            const raw = Math.hypot(rawVx, rawVy);
            const sa = rateAlpha(SWING_SPEED_RATE, dt);
            this.smoothSwingSpeed = lerp(this.smoothSwingSpeed, raw, sa);
            this.smoothTipVel.x = lerp(this.smoothTipVel.x, rawVx, sa);
            this.smoothTipVel.y = lerp(this.smoothTipVel.y, rawVy, sa);
            this.pushTipVelSample(this.smoothTipVel);
          }
          this.prevTipPos = { ...nextTip };
          if (this.slashActive) {
            this.slashAge += dt;
          }
        } else {
          this.smoothAngularVel *= Math.exp(-dt * BALLISTIC_DAMPING);
          const sa = rateAlpha(SWING_SPEED_RATE, dt);
          this.smoothSwingSpeed = lerp(this.smoothSwingSpeed, 0, sa);
          this.smoothTipVel.x = lerp(this.smoothTipVel.x, 0, sa);
          this.smoothTipVel.y = lerp(this.smoothTipVel.y, 0, sa);
          this.slashActive = false;
          this.prevTipPos = null;
          if (this.missingSwordTimer >= BALLISTIC_MAX_MISSING_TIME) {
            this.tipVelBuffer = [];
          }
        }

        this.dismissTimer = 0;
        this.openFlickerTimer = 0;
        this.updateUltimateState(dt, false, false, events);
        if (this.missingSwordTimer > WIELD_MISSING_TIMEOUT) {
          toIdle(true);
          this.chargeProgress = 0;
        }
      }
      if (this.state === 'WIELDING' && this.pendingUltimateReadyEvent) {
        events.push('ULTIMATE_READY');
        this.pendingUltimateReadyEvent = false;
      }
    }

    // Outside WIELDING there is no swing or ultimate charge
    if (this.state !== 'WIELDING') {
      this.prevTipPos = null;
      this.slashActive = false;
      this.smoothTipVel = { x: 0, y: 0 };
      this.smoothAngularVel = 0;
      this.tipVelBuffer = [];
      this.followThroughTimer = 0;
      this.followThroughSign = 0;
      this.resetUltimate();
    }

    // ---- Update role memory for next frame ----
    this.roleSwordPos = sword ? { ...sword.palmCenter } : null;
    this.roleOtherPos = other ? { ...other.palmCenter } : null;
    if (sword) this.lastSwordPos = { ...sword.palmCenter };
    if (other) this.lastOtherPos = { ...other.palmCenter };

    const wielding = this.state === 'WIELDING';
    const swingNorm = wielding && slashHigh > 0 ? clamp(this.smoothSwingSpeed / slashHigh, 0, 1.5) : 0;
    const frameUltimateType: UltimateType | undefined = !wielding
      ? undefined
      : firedUltimateType ??
        (this.ultimateReady
          ? this.readyUltimateType
          : this.ultimateCharge > 0
            ? this.chargingUltimateType
            : undefined);

    return {
      state: this.state,
      leftHand: other,
      rightHand: sword,
      chargeProgress: this.chargeProgress,
      drawProgress: this.drawProgress,
      center,
      hiltPos: { ...this.smoothHilt },
      tipPos: { ...this.smoothTip },
      angle: this.smoothAngle,
      dir3D: { ...this.smoothDir3D },
      up3D: { ...this.smoothUp3D },
      length: this.smoothLength,
      handScale: this.smoothHandScale,
      swingSpeed: wielding ? this.smoothSwingSpeed : 0,
      swingNorm,
      handsVisible,
      refScale,
      gripClosed: !!sword && sword.isFist,
      dismissProgress: wielding && !this.poseLocked ? clamp(this.dismissTimer / DISMISS_TIME, 0, 1) : 0,
      ultimateCharge: wielding ? clamp(this.ultimateCharge, 0, 1) : 0,
      ultimateReady: wielding ? this.ultimateReady : false,
      ultimateType: frameUltimateType,
      summonStyle: this.summonStyle,
      slash,
      stateTime: this.stateTime,
      events,
    };
  }

  private resetUltimate(cooldown = 0): void {
    this.ultimateCharge = 0;
    this.verticalCharge = 0;
    this.horizontalCharge = 0;
    this.chargingUltimateType = undefined;
    this.ultimateReady = false;
    this.readyUltimateType = undefined;
    this.ultimateReadyTimer = 0;
    this.ultimateCooldownTimer = cooldown;
    this.pendingUltimateReadyEvent = false;
  }

  private updateUltimateState(
    dt: number,
    uprightHold: boolean,
    horizHold: boolean,
    events: SwordEvent[]
  ): void {
    if (this.ultimateCooldownTimer > 0) {
      this.ultimateCooldownTimer = Math.max(0, this.ultimateCooldownTimer - dt);
      return;
    }

    if (this.ultimateReady) {
      this.ultimateReadyTimer += dt;
      if (this.ultimateReadyTimer >= ULTIMATE_READY_DURATION) {
        this.resetUltimate(ULTIMATE_COOLDOWN);
      }
      return;
    }

    if (uprightHold) {
      this.verticalCharge = Math.min(1, this.verticalCharge + dt / ULTIMATE_CHARGE_TIME);
    } else {
      this.verticalCharge = Math.max(0, this.verticalCharge - ULTIMATE_DECAY_RATE * dt);
    }

    if (horizHold) {
      this.horizontalCharge = Math.min(1, this.horizontalCharge + dt / ULTIMATE_HORIZONTAL_CHARGE_TIME);
    } else {
      this.horizontalCharge = Math.max(0, this.horizontalCharge - ULTIMATE_DECAY_RATE * dt);
    }

    if (this.verticalCharge >= 1) {
      this.ultimateReady = true;
      this.readyUltimateType = 'vertical';
      this.chargingUltimateType = 'vertical';
      this.ultimateCharge = 1;
      this.ultimateReadyTimer = 0;
      events.push('ULTIMATE_READY');
      return;
    }

    if (this.horizontalCharge >= 1) {
      this.ultimateReady = true;
      this.readyUltimateType = 'horizontal';
      this.chargingUltimateType = 'horizontal';
      this.ultimateCharge = 1;
      this.ultimateReadyTimer = 0;
      events.push('ULTIMATE_READY');
      return;
    }

    if (uprightHold) {
      this.chargingUltimateType = 'vertical';
      this.ultimateCharge = this.verticalCharge;
    } else if (horizHold) {
      this.chargingUltimateType = 'horizontal';
      this.ultimateCharge = this.horizontalCharge;
    } else if (this.verticalCharge > 0 || this.horizontalCharge > 0) {
      if (this.verticalCharge >= this.horizontalCharge) {
        this.chargingUltimateType = 'vertical';
        this.ultimateCharge = this.verticalCharge;
      } else {
        this.chargingUltimateType = 'horizontal';
        this.ultimateCharge = this.horizontalCharge;
      }
    } else {
      this.chargingUltimateType = undefined;
      this.ultimateCharge = 0;
    }
  }

  private updateSummonStyle(left: HandPoint, right: HandPoint, dt: number): void {
    const dirL = handForwardDir2(left);
    const dirR = handForwardDir2(right);
    if (!dirL || !dirR) return;
    const dot = clamp(dirL.x * dirR.x + dirL.y * dirR.y, -1, 1);
    if (!this.summonDotInitialized) {
      this.summonDotSmooth = dot;
      this.summonDotInitialized = true;
      this.summonStyle = dot >= SUMMON_PARALLEL_MIN_DOT ? 'parallel' : 'kiss';
    } else {
      this.summonDotSmooth = lerp(this.summonDotSmooth, dot, rateAlpha(SUMMON_STYLE_RATE, dt));
      if (this.summonDotSmooth >= SUMMON_PARALLEL_MIN_DOT) this.summonStyle = 'parallel';
      else if (this.summonDotSmooth < SUMMON_KISS_MAX_DOT) this.summonStyle = 'kiss';
    }
  }

  /** Ease the 3D blade direction to the 2D hand-to-hand axis while no real 3D grip data applies */
  private updateDir3DFromAngle(dt: number): void {
    const target: Vec3 = { x: Math.cos(this.smoothAngle), y: Math.sin(this.smoothAngle), z: 0 };
    this.smoothDir3D = lerp3(this.smoothDir3D, target, rateAlpha(ANGLE_RATE, dt));
  }

  /** Push a tip velocity sample into the fixed-size ring buffer (oldest -> newest) */
  private pushTipVelSample(vel: Vec2): void {
    this.tipVelBuffer.push({ x: vel.x, y: vel.y });
    if (this.tipVelBuffer.length > TIP_VEL_BUFFER_SIZE) {
      this.tipVelBuffer.shift();
    }
  }

  /** Lock slash direction by blending weighted recent tip velocity (65%) with from->to vector (35%) */
  private computeLockedSlashDir(fromToDir: Vec2): Vec2 {
    if (this.tipVelBuffer.length === 0) return fromToDir;
    let wx = 0;
    let wy = 0;
    let wSum = 0;
    for (let i = 0; i < this.tipVelBuffer.length; i++) {
      const weight = i + 1;
      wx += this.tipVelBuffer[i].x * weight;
      wy += this.tipVelBuffer[i].y * weight;
      wSum += weight;
    }
    if (wSum <= 0) return fromToDir;
    const avgVx = wx / wSum;
    const avgVy = wy / wSum;
    const vLen = Math.hypot(avgVx, avgVy);
    if (vLen <= 1e-4) return fromToDir;

    const velDirX = avgVx / vLen;
    const velDirY = avgVy / vLen;
    const bx = velDirX * SLASH_DIR_VEL_WEIGHT + fromToDir.x * SLASH_DIR_FROMTO_WEIGHT;
    const by = velDirY * SLASH_DIR_VEL_WEIGHT + fromToDir.y * SLASH_DIR_FROMTO_WEIGHT;
    const bLen = Math.hypot(bx, by);
    return bLen > 1e-4 ? { x: bx / bLen, y: by / bLen } : fromToDir;
  }

  /**
   * Decide which visible hand holds the sword.
   * In READY_LOCK / WIELDING, MediaPipe handedness is ignored (since fist/wrist rotation
   * frequently flips Left/Right). Instead, roles stay anchored to continuous velocity-predicted
   * palm positions using optimal 2x2 Hungarian pairing when 2 hands are visible and strict
   * gating-radius matching when 1 hand is visible so roles never swap on occlusion or crossing.
   * Earlier states use continuity matching once started, falling back to handedness / screen side.
   */
  private assignRoles(hands: HandPoint[], width: number, minDim: number, dt: number): Roles {
    if (hands.length === 0) return { sword: null, other: null };

    if (this.state === 'READY_LOCK' || this.state === 'WIELDING') {
      const baseSword = this.lastSwordPos ?? this.smoothHilt;
      const predSword: Vec2 = {
        x: baseSword.x + this.lastSwordVel.x * dt,
        y: baseSword.y + this.lastSwordVel.y * dt,
      };

      if (hands.length >= 2) {
        const h0 = hands[0];
        const h1 = hands[1];
        if (this.lastOtherPos !== null) {
          const predOther: Vec2 = {
            x: this.lastOtherPos.x + this.lastOtherVel.x * dt,
            y: this.lastOtherPos.y + this.lastOtherVel.y * dt,
          };
          const cost01 = dist(h0.palmCenter, predSword) + dist(h1.palmCenter, predOther);
          const cost10 = dist(h1.palmCenter, predSword) + dist(h0.palmCenter, predOther);
          return cost01 <= cost10 ? { sword: h0, other: h1 } : { sword: h1, other: h0 };
        }
        const d0 = dist(h0.palmCenter, predSword);
        const d1 = dist(h1.palmCenter, predSword);
        return d0 <= d1 ? { sword: h0, other: h1 } : { sword: h1, other: h0 };
      }

      const h = hands[0];
      const gatingRadius = Math.max(this.refScale * SWORD_GATING_REF_MULT, minDim * SWORD_GATING_DIM_MULT);
      if (dist(h.palmCenter, predSword) < gatingRadius) {
        return { sword: h, other: null };
      }
      return { sword: null, other: h };
    }

    const swordOnRight = this.swordSide === 'right';
    const wantHand: 'Left' | 'Right' = swordOnRight ? 'Right' : 'Left';
    const prevSword = this.roleSwordPos ?? this.lastSwordPos;
    const prevOther = this.roleOtherPos ?? this.lastOtherPos;
    const canMatch = this.state !== 'IDLE' && prevSword !== null && prevOther !== null;

    if (hands.length >= 2) {
      const h0 = hands[0];
      const h1 = hands[1];
      if (canMatch) {
        const cost01 = dist(h0.palmCenter, prevSword) + dist(h1.palmCenter, prevOther);
        const cost10 = dist(h1.palmCenter, prevSword) + dist(h0.palmCenter, prevOther);
        return cost01 <= cost10 ? { sword: h0, other: h1 } : { sword: h1, other: h0 };
      }
      if (
        h0.handedness &&
        h1.handedness &&
        h0.handedness !== 'Unknown' &&
        h1.handedness !== 'Unknown' &&
        h0.handedness !== h1.handedness
      ) {
        return h0.handedness === wantHand ? { sword: h0, other: h1 } : { sword: h1, other: h0 };
      }

      const sorted = [...hands].sort((a, b) => a.palmCenter.x - b.palmCenter.x);
      return swordOnRight ? { sword: sorted[1], other: sorted[0] } : { sword: sorted[0], other: sorted[1] };
    }

    const h = hands[0];
    if (canMatch) {
      return dist(h.palmCenter, prevSword) <= dist(h.palmCenter, prevOther)
        ? { sword: h, other: null }
        : { sword: null, other: h };
    }
    if (h.handedness && h.handedness !== 'Unknown') {
      return h.handedness === wantHand ? { sword: h, other: null } : { sword: null, other: h };
    }
    const onRightHalf = h.palmCenter.x >= width * 0.5;
    return onRightHalf === swordOnRight ? { sword: h, other: null } : { sword: null, other: h };
  }

  private parseHandedness(cats?: Category[]): HandednessLabel {
    const raw = (cats?.[0]?.categoryName ?? cats?.[0]?.displayName ?? '').trim().toLowerCase();
    if (raw === 'left') return 'Left';
    if (raw === 'right') return 'Right';
    return 'Unknown';
  }

  private extractHandPoint(
    lms: NormalizedLandmark[],
    renderW: number,
    renderH: number,
    offsetX: number,
    offsetY: number,
    handedness: HandednessLabel = 'Unknown'
  ): HandPoint {
    // Mirror X inside the rendered video box, then apply object-fit: cover offset
    const pts: Vec2[] = lms.map((lm) => ({
      x: offsetX + (1 - lm.x) * renderW,
      y: offsetY + lm.y * renderH,
    }));

    const wrist = pts[0];
    const thumbTip = pts[4];
    const indexMcp = pts[5];
    const indexTip = pts[8];
    const middleMcp = pts[9];
    const pinkyMcp = pts[17];

    const palmCenter: Vec2 = {
      x: (wrist.x + indexMcp.x + middleMcp.x + pinkyMcp.x) / 4,
      y: (wrist.y + indexMcp.y + middleMcp.y + pinkyMcp.y) / 4,
    };

    // Finger extension in 3D so fingers pointing at the camera don't read as curled
    const d3 = (i: number, j: number): number =>
      Math.hypot(
        (lms[i].x - lms[j].x) * renderW,
        (lms[i].y - lms[j].y) * renderH,
        ((lms[i].z ?? 0) - (lms[j].z ?? 0)) * renderW
      );
    const tips = [8, 12, 16, 20];
    const mcps = [5, 9, 13, 17];
    let ratioSum = 0;
    let extended = 0;
    for (let i = 0; i < 4; i++) {
      const ratio = d3(tips[i], 0) / Math.max(1, d3(mcps[i], 0));
      ratioSum += ratio;
      if (ratio > OPEN_FINGER_RATIO) extended++;
    }
    const avgRatio = ratioSum / 4;

    // 3D mirrored coordinates (X mirrored, Y screen-down, Z negative toward camera -> invert to +Z toward camera)
    const to3D = (lm: NormalizedLandmark): Vec3 => ({
      x: 1 - lm.x,
      y: lm.y,
      z: -lm.z,
    });

    return {
      wrist,
      palmCenter,
      middleMcp,
      indexMcp,
      pinkyMcp,
      thumbTip,
      indexTip,
      wrist3D: to3D(lms[0]),
      indexMcp3D: to3D(lms[5]),
      middleMcp3D: to3D(lms[9]),
      pinkyMcp3D: to3D(lms[17]),
      isCupped: avgRatio < CUPPED_AVG_RATIO,
      isOpen: avgRatio > OPEN_AVG_RATIO && extended >= 3,
      isFist: avgRatio < FIST_AVG_RATIO,
      handedness,
      velocity: { x: 0, y: 0 },
      speed: 0,
      landmarks: pts,
    };
  }
}
