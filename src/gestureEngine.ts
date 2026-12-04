import { FilesetResolver, HandLandmarker, HandLandmarkerResult, NormalizedLandmark } from '@mediapipe/tasks-vision';
import { GestureFrame, HandPoint, SwordEvent, SwordState, Vec2, Vec3 } from './types';

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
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

function lerpAngle(a: number, b: number, t: number): number {
  const diff = ((b - a + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  return a + diff * t;
}

/** Adaptive smoothing (1-Euro style): rock-solid when still, instant when slashing fast */
function adaptiveAlpha(speedNorm: number, dt: number, minCutoff = 0.16, maxCutoff = 0.88): number {
  const target = minCutoff + Math.min(1, speedNorm) * (maxCutoff - minCutoff);
  return 1 - Math.pow(1 - target, Math.max(0.5, dt * 60));
}

export class GestureEngine {
  private landmarker: HandLandmarker | null = null;
  private state: SwordState = 'IDLE';
  private stateTime = 0;

  private chargeProgress = 0;
  private drawProgress = 0;

  private prevLeftPos: Vec2 | null = null;
  private prevRightPos: Vec2 | null = null;
  private prevTipPos: Vec2 | null = null;

  private smoothHilt: Vec2 = { x: 0, y: 0 };
  private smoothTip: Vec2 = { x: 0, y: 0 };
  private smoothAngle = -Math.PI / 2;
  private smoothDir3D: Vec3 = { x: 0, y: -1, z: 0 };
  private smoothUp3D: Vec3 = { x: 0, y: 0, z: 1 };
  private smoothLength = 0;
  private smoothHandScale = 1.0;
  private smoothSwingSpeed = 0;

  // Grace timers so occluded hands during touching don't drop state
  private missingTwoHandsTimer = 0;
  private missingRightTimer = 0;
  private readyLeftReleased = false;
  private lastHeavySlashTime = 0;
  private totalTime = 0;

  public async init(): Promise<void> {
    const vision = await FilesetResolver.forVisionTasks(
      'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm'
    );

    this.landmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  }

  public reset(): void {
    this.state = 'IDLE';
    this.stateTime = 0;
    this.chargeProgress = 0;
    this.drawProgress = 0;
    this.readyLeftReleased = false;
    this.missingRightTimer = 0;
    this.missingTwoHandsTimer = 0;
  }

  public process(
    video: HTMLVideoElement,
    timestampMs: number,
    dt: number,
    width: number,
    height: number
  ): GestureFrame {
    this.totalTime += dt;
    this.stateTime += dt;
    const events: SwordEvent[] = [];

    let results: HandLandmarkerResult | null = null;
    if (this.landmarker && video.readyState >= 2) {
      results = this.landmarker.detectForVideo(video, timestampMs);
    }

    // Compute exact object-fit: cover mapping from video space -> viewport space
    const vw = video.videoWidth || width;
    const vh = video.videoHeight || height;
    const videoAspect = vw / vh;
    const screenAspect = width / height;

    let renderW = width;
    let renderH = height;
    let offsetX = 0;
    let offsetY = 0;

    if (videoAspect > screenAspect) {
      // Video is wider than screen (e.g. landscape camera on portrait phone) -> cropped left/right
      renderH = height;
      renderW = height * videoAspect;
      offsetX = (width - renderW) * 0.5;
    } else {
      // Video is taller than screen -> cropped top/bottom
      renderW = width;
      renderH = width / videoAspect;
      offsetY = (height - renderH) * 0.5;
    }

    const parsedHands: { hand: HandPoint; rawLabel: string }[] = [];
    if (results && results.landmarks) {
      for (let i = 0; i < results.landmarks.length; i++) {
        const lms = results.landmarks[i];
        const label = results.handednesses?.[i]?.[0]?.categoryName ?? 'Unknown';
        parsedHands.push({
          hand: this.extractHandPoint(lms, renderW, renderH, offsetX, offsetY),
          rawLabel: label,
        });
      }
    }

    // Assign leftHand / rightHand consistently for mirrored view
    let leftHand: HandPoint | null = null;
    let rightHand: HandPoint | null = null;

    if (parsedHands.length === 2) {
      const sorted = [...parsedHands].sort((a, b) => a.hand.palmCenter.x - b.hand.palmCenter.x);
      leftHand = sorted[0].hand;
      rightHand = sorted[1].hand;
    } else if (parsedHands.length === 1) {
      const only = parsedHands[0];
      if (this.state === 'WIELDING' || this.state === 'READY_LOCK') {
        rightHand = only.hand;
      } else if (only.rawLabel === 'Left' || only.hand.palmCenter.x >= width * 0.5) {
        rightHand = only.hand;
      } else {
        leftHand = only.hand;
      }
    }

    // Compute hand velocities
    if (leftHand) {
      if (this.prevLeftPos && dt > 0.001) {
        leftHand.velocity = {
          x: (leftHand.palmCenter.x - this.prevLeftPos.x) / dt,
          y: (leftHand.palmCenter.y - this.prevLeftPos.y) / dt,
        };
        leftHand.speed = Math.hypot(leftHand.velocity.x, leftHand.velocity.y);
      }
      this.prevLeftPos = { ...leftHand.palmCenter };
    } else {
      this.prevLeftPos = null;
    }

    if (rightHand) {
      if (this.prevRightPos && dt > 0.001) {
        rightHand.velocity = {
          x: (rightHand.palmCenter.x - this.prevRightPos.x) / dt,
          y: (rightHand.palmCenter.y - this.prevRightPos.y) / dt,
        };
        rightHand.speed = Math.hypot(rightHand.velocity.x, rightHand.velocity.y);
      }
      this.prevRightPos = { ...rightHand.palmCenter };
    } else {
      this.prevRightPos = null;
    }

    // Normalized thresholds based on screen size (works identically on mobile & desktop)
    const minDim = Math.min(width, height);
    const maxDim = Math.max(width, height);
    const touchThreshold = minDim * 0.24;
    const drawStartDist = minDim * 0.26;
    const drawFullDist = minDim * 0.56;
    // Greatsword length scales with longest screen edge so it looks epic on portrait phones
    const targetSwordLength = maxDim * 0.58;
    const lightSwingThreshold = minDim * 0.35; // normalized px/s
    const heavySlashThreshold = minDim * 2.1;

    let center: Vec2 = { x: width * 0.5, y: height * 0.5 };
    if (leftHand && rightHand) {
      center = {
        x: (leftHand.palmCenter.x + rightHand.palmCenter.x) * 0.5,
        y: (leftHand.palmCenter.y + rightHand.palmCenter.y) * 0.5,
      };
    } else if (rightHand) {
      center = { ...rightHand.palmCenter };
    } else if (leftHand) {
      center = { ...leftHand.palmCenter };
    }

    // ---------------- STATE MACHINE ----------------
    if (this.state === 'IDLE') {
      this.chargeProgress = Math.max(0, this.chargeProgress - dt * 2.0);
      this.drawProgress = 0;
      this.readyLeftReleased = false;
      this.missingTwoHandsTimer = 0;

      if (leftHand && rightHand) {
        const handDist = dist(leftHand.palmCenter, rightHand.palmCenter);
        if (handDist < touchThreshold) {
          this.state = 'CHARGING';
          this.stateTime = 0;
          this.chargeProgress = 0.2;
          events.push('CHARGE_START');
        }
      }
    } else if (this.state === 'CHARGING') {
      if (!leftHand || !rightHand) {
        // Grace period 0.38s so brief occlusion while touching hands doesn't reset
        this.missingTwoHandsTimer += dt;
        this.chargeProgress = Math.min(1, this.chargeProgress + dt * 1.2);
        if (this.missingTwoHandsTimer > 0.38) {
          this.state = 'IDLE';
          this.stateTime = 0;
          this.chargeProgress = 0;
        }
      } else {
        this.missingTwoHandsTimer = 0;
        const handDist = dist(leftHand.palmCenter, rightHand.palmCenter);
        this.chargeProgress = Math.min(1, this.chargeProgress + dt * 1.9);

        this.smoothHilt = { ...center };
        this.smoothTip = { ...center };
        this.smoothLength = 0;

        if (handDist > drawStartDist && this.chargeProgress >= 0.3) {
          this.state = 'DRAWING';
          this.stateTime = 0;
          events.push('DRAW_START');
        }
      }
    } else if (this.state === 'DRAWING') {
      if (!leftHand || !rightHand) {
        this.missingTwoHandsTimer += dt;
        if (this.missingTwoHandsTimer > 0.45) {
          this.state = 'IDLE';
          this.stateTime = 0;
          this.drawProgress = 0;
          events.push('DISMISSED');
        }
      } else {
        this.missingTwoHandsTimer = 0;
        const handDist = dist(leftHand.palmCenter, rightHand.palmCenter);
        const progress = Math.max(
          0,
          Math.min(1, (handDist - drawStartDist * 0.7) / (drawFullDist - drawStartDist * 0.7))
        );
        this.drawProgress = lerp(this.drawProgress, progress, 0.28);

        this.smoothHilt.x = lerp(this.smoothHilt.x || rightHand.palmCenter.x, rightHand.palmCenter.x, 0.38);
        this.smoothHilt.y = lerp(this.smoothHilt.y || rightHand.palmCenter.y, rightHand.palmCenter.y, 0.38);
        this.smoothTip.x = lerp(this.smoothTip.x || leftHand.palmCenter.x, leftHand.palmCenter.x, 0.38);
        this.smoothTip.y = lerp(this.smoothTip.y || leftHand.palmCenter.y, leftHand.palmCenter.y, 0.38);
        this.smoothAngle = Math.atan2(
          this.smoothTip.y - this.smoothHilt.y,
          this.smoothTip.x - this.smoothHilt.x
        );
        this.smoothLength = dist(this.smoothHilt, this.smoothTip);

        if (handDist < touchThreshold * 0.75) {
          this.state = 'CHARGING';
          this.stateTime = 0;
        } else if (this.drawProgress >= 0.95) {
          this.state = 'READY_LOCK';
          this.stateTime = 0;
          this.drawProgress = 1;
          this.readyLeftReleased = false;
          events.push('READY_LOCKED');
        }
      }
    } else if (this.state === 'READY_LOCK') {
      if (rightHand) {
        this.missingRightTimer = 0;
        this.smoothHilt.x = lerp(this.smoothHilt.x, rightHand.palmCenter.x, 0.38);
        this.smoothHilt.y = lerp(this.smoothHilt.y, rightHand.palmCenter.y, 0.38);

        if (leftHand) {
          this.smoothTip.x = lerp(this.smoothTip.x, leftHand.palmCenter.x, 0.32);
          this.smoothTip.y = lerp(this.smoothTip.y, leftHand.palmCenter.y, 0.32);
          this.smoothAngle = Math.atan2(
            this.smoothTip.y - this.smoothHilt.y,
            this.smoothTip.x - this.smoothHilt.x
          );
          this.smoothLength = Math.max(targetSwordLength * 0.72, dist(this.smoothHilt, this.smoothTip));

          const leftDropped = leftHand.palmCenter.y > rightHand.palmCenter.y + height * 0.14;
          if (leftDropped) {
            this.readyLeftReleased = true;
          }
        } else {
          this.readyLeftReleased = true;
          const handAngle = Math.atan2(
            rightHand.middleMcp.y - rightHand.wrist.y,
            rightHand.middleMcp.x - rightHand.wrist.x
          );
          this.smoothAngle = lerpAngle(this.smoothAngle, handAngle, 0.28);
          this.smoothLength = lerp(this.smoothLength, targetSwordLength, 0.22);
          this.smoothTip = {
            x: this.smoothHilt.x + Math.cos(this.smoothAngle) * this.smoothLength,
            y: this.smoothHilt.y + Math.sin(this.smoothAngle) * this.smoothLength,
          };
        }

        const rightSwung = rightHand.speed > lightSwingThreshold;
        if (this.readyLeftReleased && (rightSwung || (!leftHand && this.stateTime > 0.65))) {
          this.state = 'WIELDING';
          this.stateTime = 0;
          this.smoothLength = targetSwordLength;
          events.push('SWORD_FORMED');
        }
      } else {
        this.missingRightTimer += dt;
        if (this.missingRightTimer > 1.2) {
          this.state = 'IDLE';
          this.stateTime = 0;
          events.push('DISMISSED');
        }
      }
    } else if (this.state === 'WIELDING') {
      if (rightHand) {
        this.missingRightTimer = 0;

        // True sword-grip axis: runs through the closed fist from pinky knuckle (bottom) -> index knuckle (top)
        const fistCenter = {
          x: (rightHand.indexMcp.x + rightHand.pinkyMcp.x) * 0.5,
          y: (rightHand.indexMcp.y + rightHand.pinkyMcp.y) * 0.5,
        };

        // Adaptive velocity smoothing: rock-steady when holding still, instant response when slashing!
        const speedNorm = rightHand.speed / Math.max(200, minDim * 1.4);
        const posAlpha = adaptiveAlpha(speedNorm, dt, 0.22, 0.88);
        const rotAlpha = adaptiveAlpha(speedNorm, dt, 0.15, 0.78);

        this.smoothHilt.x = lerp(this.smoothHilt.x, fistCenter.x, posAlpha);
        this.smoothHilt.y = lerp(this.smoothHilt.y, fistCenter.y, posAlpha);

        const gripAngle = Math.atan2(
          rightHand.indexMcp.y - rightHand.pinkyMcp.y,
          rightHand.indexMcp.x - rightHand.pinkyMcp.x
        );
        this.smoothAngle = lerpAngle(this.smoothAngle, gripAngle, rotAlpha);

        // Full 3D blade direction (clamped Z depth to prevent sudden 3D flip jitter)
        const rawZ = Math.max(-0.55, Math.min(0.55, (rightHand.indexMcp3D.z - rightHand.pinkyMcp3D.z) * 1.1));
        const rawDir3D = normalize3({
          x: rightHand.indexMcp3D.x - rightHand.pinkyMcp3D.x,
          y: rightHand.indexMcp3D.y - rightHand.pinkyMcp3D.y,
          z: rawZ,
        });
        const rawUp3D = normalize3({
          x: rightHand.middleMcp3D.x - rightHand.wrist3D.x,
          y: rightHand.middleMcp3D.y - rightHand.wrist3D.y,
          z: Math.max(-0.5, Math.min(0.5, (rightHand.middleMcp3D.z - rightHand.wrist3D.z) * 1.1)),
        });
        this.smoothDir3D = lerp3(this.smoothDir3D, rawDir3D, rotAlpha);
        this.smoothUp3D = lerp3(this.smoothUp3D, rawUp3D, rotAlpha * 0.85);

        // Depth scaling with smooth anti-jitter filter
        const fistWidth = dist(rightHand.indexMcp, rightHand.pinkyMcp);
        const palmLen = dist(rightHand.wrist, rightHand.middleMcp);
        const handPixelSize = Math.max(fistWidth * 1.15, palmLen * 0.85);
        const rawScale = Math.max(0.45, Math.min(2.6, handPixelSize / 82));
        this.smoothHandScale = lerp(this.smoothHandScale, rawScale, adaptiveAlpha(speedNorm, dt, 0.14, 0.55));

        this.smoothLength = lerp(this.smoothLength, targetSwordLength, 0.2);

        this.smoothTip = {
          x: this.smoothHilt.x + Math.cos(this.smoothAngle) * this.smoothLength,
          y: this.smoothHilt.y + Math.sin(this.smoothAngle) * this.smoothLength,
        };

        if (this.prevTipPos && dt > 0.001) {
          const tipSpeed = dist(this.smoothTip, this.prevTipPos) / dt;
          this.smoothSwingSpeed = lerp(this.smoothSwingSpeed, tipSpeed, 0.35);

          if (this.smoothSwingSpeed > heavySlashThreshold && this.totalTime - this.lastHeavySlashTime > 0.32) {
            this.lastHeavySlashTime = this.totalTime;
            events.push('SLASH_HEAVY');
          }
        }
        this.prevTipPos = { ...this.smoothTip };
      } else {
        this.missingRightTimer += dt;
        this.smoothSwingSpeed = lerp(this.smoothSwingSpeed, 0, 0.2);
        if (this.missingRightTimer > 1.5) {
          this.state = 'IDLE';
          this.stateTime = 0;
          this.prevTipPos = null;
          events.push('DISMISSED');
        }
      }
    }

    return {
      state: this.state,
      leftHand,
      rightHand,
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
      swingSpeed: this.smoothSwingSpeed,
      stateTime: this.stateTime,
      events,
    };
  }

  private extractHandPoint(
    lms: NormalizedLandmark[],
    renderW: number,
    renderH: number,
    offsetX: number,
    offsetY: number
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
    const middleTip = pts[12];
    const ringTip = pts[16];
    const pinkyMcp = pts[17];
    const pinkyTip = pts[20];

    const palmCenter: Vec2 = {
      x: (wrist.x + indexMcp.x + middleMcp.x + pinkyMcp.x) / 4,
      y: (wrist.y + indexMcp.y + middleMcp.y + pinkyMcp.y) / 4,
    };

    const palmSize = Math.max(20, dist(wrist, middleMcp));
    const avgTipDist =
      (dist(indexTip, palmCenter) +
        dist(middleTip, palmCenter) +
        dist(ringTip, palmCenter) +
        dist(pinkyTip, palmCenter)) /
      4;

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
      isCupped: avgTipDist < palmSize * 1.45,
      isOpen: avgTipDist > palmSize * 1.55,
      velocity: { x: 0, y: 0 },
      speed: 0,
      landmarks: pts,
    };
  }
}
