import { GestureFrame, ThemeConfig, Vec2 } from './types';

interface SparkStreak {
  x: number;
  y: number;
  px: number;
  py: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  width: number;
  color: string;
}

interface PlasmaCloud {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  grow: number;
  life: number;
  maxLife: number;
  color: string;
}

interface Shockwave {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  life: number;
  maxLife: number;
  color: string;
  lineWidth: number;
}

interface TrailSample {
  hilt: Vec2;
  tip: Vec2;
  age: number;
}

interface FloatingText {
  x: number;
  y: number;
  text: string;
  life: number;
  maxLife: number;
  color: string;
  angle: number;
}

export class VfxEngine {
  private sparks: SparkStreak[] = [];
  private clouds: PlasmaCloud[] = [];
  private shockwaves: Shockwave[] = [];
  private trail: TrailSample[] = [];
  private floatingTexts: FloatingText[] = [];
  private time = 0;

  private screenFlash = 0;
  private screenFlashColor = '#ffffff';
  private shakeIntensity = 0;
  private bannerText = '';
  private bannerTimer = 0;
  private speedlineAlpha = 0;

  public triggerEvent(event: string, frame: GestureFrame, theme: ThemeConfig): void {
    if (event === 'CHARGE_START') {
      this.spawnShockwave(frame.center.x, frame.center.y, 180, theme.innerPlasma, 4, 0.35);
      this.spawnSparkBurst(frame.center.x, frame.center.y, 32, theme.accentSpark, 420);
      this.spawnCloudBurst(frame.center.x, frame.center.y, 6, theme.outerGlow, 45);
    } else if (event === 'READY_LOCKED') {
      this.screenFlash = 0.7;
      this.screenFlashColor = theme.innerPlasma;
      this.shakeIntensity = 15;
      this.spawnShockwave(frame.center.x, frame.center.y, 520, theme.coreColor, 10, 0.55);
      this.spawnShockwave(frame.center.x, frame.center.y, 380, theme.outerGlow, 6, 0.45);
      this.spawnSparkBurst(frame.hiltPos.x, frame.hiltPos.y, 55, theme.innerPlasma, 650);
      this.spawnSparkBurst(frame.tipPos.x, frame.tipPos.y, 55, theme.accentSpark, 650);
      this.bannerText = theme.readyCallout;
      this.bannerTimer = 2.6;
    } else if (event === 'SWORD_FORMED') {
      this.screenFlash = 0.95;
      this.screenFlashColor = '#ffffff';
      this.shakeIntensity = 22;
      this.speedlineAlpha = 1.0;
      this.spawnShockwave(frame.hiltPos.x, frame.hiltPos.y, 720, '#ffffff', 12, 0.65);
      this.spawnShockwave(frame.hiltPos.x, frame.hiltPos.y, 520, theme.innerPlasma, 8, 0.55);
      this.spawnSparkBurst(frame.hiltPos.x, frame.hiltPos.y, 95, theme.innerPlasma, 850);
      this.spawnSparkBurst(frame.tipPos.x, frame.tipPos.y, 70, theme.accentSpark, 760);
      this.spawnCloudBurst(frame.hiltPos.x, frame.hiltPos.y, 12, theme.outerGlow, 85);
      this.bannerText = theme.formedCallout;
      this.bannerTimer = 2.2;
      this.trail = [];
    } else if (event === 'SLASH_HEAVY') {
      this.shakeIntensity = Math.max(this.shakeIntensity, 10);
      this.speedlineAlpha = Math.max(this.speedlineAlpha, theme.comicMode ? 0.8 : 0.35);
      this.spawnSparkBurst(frame.tipPos.x, frame.tipPos.y, 40, theme.accentSpark, 720);
      if (theme.comicMode) {
        const words = ['XOẸT!!', 'XÉ GIÓ!!', 'ÁNH SÁNG!!'];
        this.floatingTexts.push({
          x: frame.tipPos.x,
          y: frame.tipPos.y,
          text: words[Math.floor(Math.random() * words.length)],
          life: 0.65,
          maxLife: 0.65,
          color: theme.innerPlasma,
          angle: (Math.random() - 0.5) * 0.4,
        });
      }
    } else if (event === 'DISMISSED') {
      this.trail = [];
    }
  }

  public update(dt: number, frame: GestureFrame, theme: ThemeConfig): void {
    this.time += dt;

    this.screenFlash = Math.max(0, this.screenFlash - dt * 2.2);
    this.shakeIntensity = Math.max(0, this.shakeIntensity - dt * 40);
    this.bannerTimer = Math.max(0, this.bannerTimer - dt);
    this.speedlineAlpha = Math.max(0, this.speedlineAlpha - dt * 2.0);

    // Update streaking hot sparks (with slight gravity for cinematic realism)
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.life -= dt;
      if (s.life <= 0) {
        this.sparks.splice(i, 1);
        continue;
      }
      s.px = s.x;
      s.py = s.y;
      s.vx *= Math.pow(0.95, dt * 60);
      s.vy = s.vy * Math.pow(0.95, dt * 60) + 340 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
    }

    // Update volumetric plasma clouds
    for (let i = this.clouds.length - 1; i >= 0; i--) {
      const c = this.clouds[i];
      c.life -= dt;
      if (c.life <= 0) {
        this.clouds.splice(i, 1);
        continue;
      }
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.radius += c.grow * dt;
    }

    // Update shockwaves
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const s = this.shockwaves[i];
      s.life -= dt;
      if (s.life <= 0) {
        this.shockwaves.splice(i, 1);
        continue;
      }
      const progress = 1 - s.life / s.maxLife;
      s.radius = s.maxRadius * (1 - Math.pow(1 - progress, 3));
    }

    // Update comic floating texts
    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const t = this.floatingTexts[i];
      t.life -= dt;
      t.y -= 55 * dt;
      if (t.life <= 0) this.floatingTexts.splice(i, 1);
    }

    // Continuous state-driven particle emitters
    if (frame.state === 'CHARGING') {
      // Radiant hot sparks flying outward from the clashing hands (like Ref Image 3)
      for (let i = 0; i < 6; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 240 + Math.random() * 520;
        this.sparks.push({
          x: frame.center.x,
          y: frame.center.y,
          px: frame.center.x,
          py: frame.center.y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          life: 0.22 + Math.random() * 0.28,
          maxLife: 0.5,
          width: 1.5 + Math.random() * 2.2,
          color: Math.random() > 0.3 ? theme.innerPlasma : '#ffffff',
        });
      }
      if (Math.random() < 0.45) {
        this.spawnCloudBurst(frame.center.x, frame.center.y, 1, theme.outerGlow, 35);
      }
    } else if (frame.state === 'DRAWING' || frame.state === 'READY_LOCK') {
      // Intense sparks spraying from both hands + plasma smoke along beam (Ref Images 1, 4, 5)
      const count = frame.state === 'READY_LOCK' ? 8 : 5;
      for (let i = 0; i < count; i++) {
        const fromHand = Math.random() < 0.65 ? (Math.random() < 0.5 ? frame.hiltPos : frame.tipPos) : null;
        const t = Math.random();
        const x = fromHand ? fromHand.x : frame.hiltPos.x + (frame.tipPos.x - frame.hiltPos.x) * t;
        const y = fromHand ? fromHand.y : frame.hiltPos.y + (frame.tipPos.y - frame.hiltPos.y) * t;
        const ang = Math.random() * Math.PI * 2;
        const spd = 160 + Math.random() * 440;
        this.sparks.push({
          x,
          y,
          px: x,
          py: y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          life: 0.18 + Math.random() * 0.28,
          maxLife: 0.46,
          width: 1.4 + Math.random() * 2.2,
          color: Math.random() > 0.35 ? theme.innerPlasma : '#ffffff',
        });
      }
      if (Math.random() < 0.55) {
        const t = Math.random();
        const cx = frame.hiltPos.x + (frame.tipPos.x - frame.hiltPos.x) * t;
        const cy = frame.hiltPos.y + (frame.tipPos.y - frame.hiltPos.y) * t;
        this.clouds.push({
          x: cx,
          y: cy,
          vx: (Math.random() - 0.5) * 40,
          vy: -30 - Math.random() * 50,
          radius: 22 + Math.random() * 26,
          grow: 45,
          life: 0.32,
          maxLife: 0.32,
          color: frame.state === 'READY_LOCK' ? theme.outerGlow : theme.accentSpark,
        });
      }
    } else if (frame.state === 'WIELDING') {
      // Smooth motion trail
      this.trail.unshift({
        hilt: { ...frame.hiltPos },
        tip: { ...frame.tipPos },
        age: 0,
      });
      for (let i = this.trail.length - 1; i >= 0; i--) {
        this.trail[i].age += dt;
        if (this.trail[i].age > 0.16 || i > 12) {
          this.trail.splice(i, 1);
        }
      }

      // Embers rising from the hot blade + sparks on swing
      const swingFactor = Math.min(1, frame.swingSpeed / 1600);
      const count = 2 + Math.floor(swingFactor * 9);
      for (let i = 0; i < count; i++) {
        const t = 0.15 + Math.random() * 0.85;
        const x = frame.hiltPos.x + (frame.tipPos.x - frame.hiltPos.x) * t;
        const y = frame.hiltPos.y + (frame.tipPos.y - frame.hiltPos.y) * t;
        const ang = Math.random() * Math.PI * 2;
        const spd = 70 + swingFactor * 380 + Math.random() * 120;
        this.sparks.push({
          x,
          y,
          px: x,
          py: y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd - 90,
          life: 0.18 + Math.random() * 0.28,
          maxLife: 0.46,
          width: 1.2 + Math.random() * (1.8 + swingFactor * 1.5),
          color: Math.random() > 0.35 ? theme.innerPlasma : '#ffffff',
        });
      }
    }
  }

  public render(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    frame: GestureFrame,
    theme: ThemeConfig
  ): void {
    ctx.save();

    if (this.shakeIntensity > 0.5) {
      const sx = (Math.random() - 0.5) * this.shakeIntensity * 2;
      const sy = (Math.random() - 0.5) * this.shakeIntensity * 2;
      ctx.translate(sx, sy);
    }

    // Subtle hand energy glow when idle
    if (frame.state === 'IDLE') {
      this.renderHandAuras(ctx, frame, theme);
    }

    // Volumetric plasma clouds behind the main beam
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    this.renderClouds(ctx);
    ctx.restore();

    // Main state VFX
    if (frame.state === 'CHARGING') {
      this.renderChargingStarburst(ctx, frame, theme);
    } else if (frame.state === 'DRAWING') {
      this.renderMoltenPlasmaStream(ctx, frame, theme, false);
    } else if (frame.state === 'READY_LOCK') {
      this.renderMoltenPlasmaStream(ctx, frame, theme, true);
      this.renderReadyLockReticle(ctx, frame, theme);
    } else if (frame.state === 'WIELDING') {
      this.renderSlashTrail(ctx, theme);
      this.renderCinematicSword(ctx, frame, theme);
    }

    // Additive shockwaves & hot streaking sparks
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    this.renderShockwaves(ctx);
    this.renderSparks(ctx);
    ctx.restore();

    // Comic floating texts (Hesman)
    if (this.floatingTexts.length > 0) {
      this.renderFloatingTexts(ctx, theme);
    }

    // Speedlines on epic moments
    if (this.speedlineAlpha > 0.02) {
      this.renderSpeedlines(ctx, width, height, theme, this.speedlineAlpha);
    }

    // Screen flash
    if (this.screenFlash > 0.01) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = this.screenFlashColor;
      ctx.globalAlpha = this.screenFlash * 0.5;
      ctx.fillRect(-30, -30, width + 60, height + 60);
      ctx.restore();
    }

    // Epic callout banner
    if (this.bannerTimer > 0 && this.bannerText) {
      this.renderCalloutBanner(ctx, width, height, theme);
    }

    ctx.restore();
  }

  private renderHandAuras(ctx: CanvasRenderingContext2D, frame: GestureFrame, theme: ThemeConfig): void {
    const hands = [frame.leftHand, frame.rightHand].filter(Boolean);
    if (hands.length === 0) return;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const hand of hands) {
      if (!hand) continue;
      const grad = ctx.createRadialGradient(
        hand.palmCenter.x,
        hand.palmCenter.y,
        2,
        hand.palmCenter.x,
        hand.palmCenter.y,
        34
      );
      grad.addColorStop(0, theme.innerPlasma);
      grad.addColorStop(0.5, theme.outerGlow);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(hand.palmCenter.x, hand.palmCenter.y, 34, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** Ref Image 3: Explosive Starburst + God-Rays when 2 hands clash together */
  private renderChargingStarburst(ctx: CanvasRenderingContext2D, frame: GestureFrame, theme: ThemeConfig): void {
    const { x, y } = frame.center;
    const p = frame.chargeProgress;
    const pulse = 1 + Math.sin(this.time * 32) * 0.12;
    const coreR = (42 + p * 65) * pulse;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // 1. Long cinematic starburst god-rays shooting outward
    const rayCount = 12;
    for (let i = 0; i < rayCount; i++) {
      const ang = (i / rayCount) * Math.PI * 2 + this.time * 0.35;
      const rayLen = (150 + p * 260) * (0.7 + 0.3 * Math.sin(i * 3.7 + this.time * 8));
      const rayW = (14 + p * 18) * (i % 2 === 0 ? 1 : 0.55);

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang);
      const grad = ctx.createLinearGradient(0, 0, rayLen, 0);
      grad.addColorStop(0, 'rgba(255, 255, 255, 0.9)');
      grad.addColorStop(0.25, theme.innerPlasma);
      grad.addColorStop(0.65, theme.outerGlow);
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');

      ctx.fillStyle = grad;
      ctx.globalAlpha = 0.55 + p * 0.3;
      ctx.beginPath();
      ctx.moveTo(0, -rayW * 0.4);
      ctx.lineTo(rayLen, 0);
      ctx.lineTo(0, rayW * 0.4);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // 2. Blazing sun-like core
    const sunGrad = ctx.createRadialGradient(x, y, 2, x, y, coreR * 2.1);
    sunGrad.addColorStop(0, '#ffffff');
    sunGrad.addColorStop(0.22, '#fff5cc');
    sunGrad.addColorStop(0.48, theme.innerPlasma);
    sunGrad.addColorStop(0.75, theme.outerGlow);
    sunGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = sunGrad;
    ctx.beginPath();
    ctx.arc(x, y, coreR * 2.1, 0, Math.PI * 2);
    ctx.fill();

    // 3. Electric arcs snapping between both hands
    if (frame.leftHand && frame.rightHand) {
      this.drawBranchingLightning(
        ctx,
        frame.leftHand.palmCenter,
        frame.rightHand.palmCenter,
        theme.lightningColor,
        22,
        2.5
      );
    }

    ctx.restore();
  }

  /** Ref Images 1, 4, 5: Molten plasma stream curving between hands with lightning & flares */
  private renderMoltenPlasmaStream(
    ctx: CanvasRenderingContext2D,
    frame: GestureFrame,
    theme: ThemeConfig,
    isLocked: boolean
  ): void {
    const { hiltPos, tipPos, length, drawProgress } = frame;
    if (length < 12) return;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    // Slight energetic curve (arch) like Ref Images 1 & 5
    const midX = (hiltPos.x + tipPos.x) * 0.5;
    const midY = (hiltPos.y + tipPos.y) * 0.5;
    const dx = tipPos.x - hiltPos.x;
    const dy = tipPos.y - hiltPos.y;
    const nx = -dy / (length || 1);
    const ny = dx / (length || 1);
    const archOffset = Math.sin(this.time * 14) * 14 + (isLocked ? -26 : -14);
    const ctrlX = midX + nx * archOffset;
    const ctrlY = midY + ny * archOffset;

    const baseW = isLocked ? 22 : 12 + drawProgress * 10;

    // Layer 1: Wide fiery/pink-orange atmospheric bloom
    ctx.lineCap = 'round';
    ctx.strokeStyle = isLocked ? theme.outerGlow : theme.accentSpark;
    ctx.shadowColor = theme.outerGlow;
    ctx.shadowBlur = isLocked ? 45 : 30;
    ctx.lineWidth = baseW * 2.6;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ctx.moveTo(hiltPos.x, hiltPos.y);
    ctx.quadraticCurveTo(ctrlX, ctrlY, tipPos.x, tipPos.y);
    ctx.stroke();

    // Layer 2: Hot inner plasma
    ctx.strokeStyle = theme.innerPlasma;
    ctx.shadowColor = theme.innerPlasma;
    ctx.shadowBlur = 22;
    ctx.lineWidth = baseW * 1.2;
    ctx.globalAlpha = 0.92;
    ctx.stroke();

    // Layer 3: White-hot blinding core
    ctx.strokeStyle = '#ffffff';
    ctx.shadowColor = '#ffffff';
    ctx.shadowBlur = 12;
    ctx.lineWidth = baseW * 0.45;
    ctx.globalAlpha = 1;
    ctx.stroke();

    // Layer 4: Branching electric lightning arcs wrapping around the stream (Ref Image 5)
    ctx.shadowBlur = 14;
    this.drawBranchingLightning(ctx, hiltPos, tipPos, theme.lightningColor, isLocked ? 34 : 24, 2.5);
    this.drawBranchingLightning(ctx, hiltPos, tipPos, '#ffffff', isLocked ? 18 : 12, 1.3);

    // Layer 5: Blinding optical flares at both hands (Ref Image 1)
    this.drawStarFlare(ctx, hiltPos.x, hiltPos.y, isLocked ? 95 : 55, theme.innerPlasma, 0.9);
    this.drawStarFlare(ctx, tipPos.x, tipPos.y, isLocked ? 95 : 55, theme.innerPlasma, 0.9);

    ctx.restore();
  }

  private renderReadyLockReticle(ctx: CanvasRenderingContext2D, frame: GestureFrame, theme: ThemeConfig): void {
    const { hiltPos } = frame;
    const pulse = 1 + Math.sin(this.time * 16) * 0.08;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.translate(hiltPos.x, hiltPos.y);

    ctx.rotate(this.time * 3.0);
    ctx.strokeStyle = theme.hudPrimary;
    ctx.lineWidth = 2.5;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.arc(0, 0, 52 * pulse, i * (Math.PI / 2) + 0.2, i * (Math.PI / 2) + 1.15);
      ctx.stroke();
    }

    ctx.restore();
  }

  private renderSlashTrail(ctx: CanvasRenderingContext2D, theme: ThemeConfig): void {
    if (this.trail.length < 2) return;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    for (let i = 0; i < this.trail.length - 1; i++) {
      const curr = this.trail[i];
      const next = this.trail[i + 1];
      const alpha = Math.max(0, 1 - curr.age / 0.16);

      // Soft outer energy arc
      ctx.fillStyle = theme.trailSecondary;
      ctx.globalAlpha = alpha * 0.42;
      ctx.beginPath();
      ctx.moveTo(curr.hilt.x, curr.hilt.y);
      ctx.lineTo(curr.tip.x, curr.tip.y);
      ctx.lineTo(next.tip.x, next.tip.y);
      ctx.lineTo(next.hilt.x, next.hilt.y);
      ctx.closePath();
      ctx.fill();

      // Bright razor tip streak
      const cMidX = curr.hilt.x + (curr.tip.x - curr.hilt.x) * 0.45;
      const cMidY = curr.hilt.y + (curr.tip.y - curr.hilt.y) * 0.45;
      const nMidX = next.hilt.x + (next.tip.x - next.hilt.x) * 0.45;
      const nMidY = next.hilt.y + (next.tip.y - next.hilt.y) * 0.45;

      ctx.fillStyle = theme.trailPrimary;
      ctx.globalAlpha = alpha * 0.72;
      ctx.beginPath();
      ctx.moveTo(cMidX, cMidY);
      ctx.lineTo(curr.tip.x, curr.tip.y);
      ctx.lineTo(next.tip.x, next.tip.y);
      ctx.lineTo(nMidX, nMidY);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
  }

  /** Ref Image 2: Sleek, razor-sharp cinematic Blazing Sword with huge tip Star Flare */
  private renderCinematicSword(ctx: CanvasRenderingContext2D, frame: GestureFrame, theme: ThemeConfig): void {
    const { hiltPos, tipPos, angle, length, swingSpeed } = frame;
    const swingBoost = Math.min(1, swingSpeed / 1800);

    // 1. Sleek Tapered Plasma Blade (NOT blocky!)
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.translate(hiltPos.x, hiltPos.y);
    ctx.rotate(angle);

    // Subtle idle plasma shimmer along blade
    const baseHalfW = 9 + swingBoost * 5;

    // Layer A: Wide soft volumetric glow (cinematic bloom)
    ctx.shadowColor = theme.outerGlow;
    ctx.shadowBlur = 38 + swingBoost * 20;
    const outerGrad = ctx.createLinearGradient(0, 0, length, 0);
    outerGrad.addColorStop(0, theme.outerGlow);
    outerGrad.addColorStop(0.5, theme.innerPlasma);
    outerGrad.addColorStop(1, '#ffffff');
    ctx.fillStyle = outerGrad;
    ctx.globalAlpha = 0.58 + swingBoost * 0.22;
    this.traceTaperedBladePath(ctx, 18, length, baseHalfW * 2.2, 3.2);
    ctx.fill();

    // Layer B: Crisp golden-orange / plasma body
    ctx.shadowColor = theme.innerPlasma;
    ctx.shadowBlur = 18;
    ctx.fillStyle = theme.innerPlasma;
    ctx.globalAlpha = 0.92;
    this.traceTaperedBladePath(ctx, 18, length, baseHalfW * 1.15, 1.8);
    ctx.fill();

    // Layer C: White-hot molten metallic core
    ctx.shadowColor = '#ffffff';
    ctx.shadowBlur = 10;
    ctx.fillStyle = '#ffffff';
    ctx.globalAlpha = 1;
    this.traceTaperedBladePath(ctx, 16, length, baseHalfW * 0.48, 0.7);
    ctx.fill();

    // Fine crackling plasma filaments along the blade when idle/swinging
    ctx.restore();
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    if (Math.random() < 0.7) {
      this.drawBranchingLightning(ctx, hiltPos, tipPos, theme.lightningColor, 10 + swingBoost * 14, 1.6);
    }

    // 2. Iconic Cinematic Star Flare at the Sword Tip (like Ref Image 2!)
    const tipFlareSize = (75 + swingBoost * 55) * (0.92 + Math.sin(this.time * 18) * 0.08);
    this.drawStarFlare(ctx, tipPos.x, tipPos.y, tipFlareSize, theme.innerPlasma, 1.0, angle);

    // Secondary smaller flare at the guard emitter
    this.drawStarFlare(ctx, hiltPos.x + Math.cos(angle) * 20, hiltPos.y + Math.sin(angle) * 20, 38, theme.outerGlow, 0.75, angle);
    ctx.restore();

    // 3. Sleek Metallic 3D-Shaded Mecha Hilt
    this.renderCinematicHilt(ctx, hiltPos, angle, theme);
  }

  private traceTaperedBladePath(
    ctx: CanvasRenderingContext2D,
    startX: number,
    length: number,
    halfW: number,
    shimmerAmp: number
  ): void {
    const segs = 20;
    ctx.beginPath();
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const x = startX + t * (length - startX);
      // Smooth continuous taper from guard to razor point
      const taper = Math.pow(1 - t, 0.65);
      const shimmer = Math.sin(t * 22 - this.time * 28) * shimmerAmp * taper;
      const y = -(halfW * taper + shimmer);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    for (let i = segs; i >= 0; i--) {
      const t = i / segs;
      const x = startX + t * (length - startX);
      const taper = Math.pow(1 - t, 0.65);
      const shimmer = Math.sin(t * 22 + this.time * 25) * shimmerAmp * taper;
      const y = halfW * taper + shimmer;
      ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  private renderCinematicHilt(ctx: CanvasRenderingContext2D, pos: Vec2, angle: number, theme: ThemeConfig): void {
    ctx.save();
    ctx.translate(pos.x, pos.y);
    ctx.rotate(angle);

    // Metallic dark grip with subtle sheen
    const gripGrad = ctx.createLinearGradient(-46, -8, -46, 8);
    gripGrad.addColorStop(0, '#0f141d');
    gripGrad.addColorStop(0.5, '#3b4659');
    gripGrad.addColorStop(1, '#0b0f17');
    ctx.fillStyle = gripGrad;
    ctx.beginPath();
    ctx.roundRect(-48, -6.5, 52, 13, 4);
    ctx.fill();

    // Emissive energy trim along grip
    ctx.strokeStyle = theme.hiltAccent;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-40, 0);
    ctx.lineTo(0, 0);
    ctx.stroke();

    // Sleek sculpted crossguard
    const guardGrad = ctx.createLinearGradient(0, -28, 0, 28);
    guardGrad.addColorStop(0, theme.hiltPrimary);
    guardGrad.addColorStop(0.5, '#ffffff');
    guardGrad.addColorStop(1, theme.hiltPrimary);
    ctx.fillStyle = guardGrad;
    ctx.strokeStyle = theme.hiltAccent;
    ctx.lineWidth = 2;

    ctx.beginPath();
    if (theme.id === 'hesman') {
      ctx.moveTo(4, -32);
      ctx.lineTo(22, -16);
      ctx.lineTo(26, 0);
      ctx.lineTo(22, 16);
      ctx.lineTo(4, 32);
      ctx.lineTo(-4, 12);
      ctx.lineTo(-4, -12);
    } else {
      ctx.moveTo(4, -26);
      ctx.lineTo(24, -10);
      ctx.lineTo(28, 0);
      ctx.lineTo(24, 10);
      ctx.lineTo(4, 26);
      ctx.lineTo(-4, 9);
      ctx.lineTo(-4, -9);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Core emitter gem
    ctx.save();
    ctx.shadowColor = theme.hiltGem;
    ctx.shadowBlur = 14;
    ctx.fillStyle = theme.hiltGem;
    ctx.beginPath();
    ctx.arc(10, 0, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(10, 0, 2.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.restore();
  }

  /** Cinematic Hollywood Anamorphic Star Flare (Ref Images 1 & 2) */
  private drawStarFlare(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    size: number,
    tintColor: string,
    alpha: number,
    baseAngle = 0
  ): void {
    ctx.save();
    ctx.translate(x, y);
    ctx.globalAlpha = alpha;

    // 1. Soft radial bloom halo
    const halo = ctx.createRadialGradient(0, 0, 1, 0, 0, size * 0.9);
    halo.addColorStop(0, '#ffffff');
    halo.addColorStop(0.22, tintColor);
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, 0, size * 0.9, 0, Math.PI * 2);
    ctx.fill();

    // 2. Long horizontal/diagonal anamorphic lens streak
    const streakAngles = [baseAngle, baseAngle + Math.PI * 0.5, baseAngle + Math.PI * 0.25, baseAngle - Math.PI * 0.25];
    streakAngles.forEach((ang, idx) => {
      const len = idx < 2 ? size * 1.9 : size * 1.15;
      const w = idx < 2 ? size * 0.08 : size * 0.045;
      ctx.save();
      ctx.rotate(ang);
      const g = ctx.createLinearGradient(-len, 0, len, 0);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.42, tintColor);
      g.addColorStop(0.5, '#ffffff');
      g.addColorStop(0.58, tintColor);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(0, 0, len, w, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });

    ctx.restore();
  }

  private drawBranchingLightning(
    ctx: CanvasRenderingContext2D,
    a: Vec2,
    b: Vec2,
    color: string,
    jitter: number,
    lineWidth: number
  ): void {
    const steps = 11;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.shadowColor = color;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);

    let prevX = a.x;
    let prevY = a.y;
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const offset = (Math.random() - 0.5) * 2 * jitter;
      const px = a.x + dx * t + nx * offset;
      const py = a.y + dy * t + ny * offset;
      ctx.lineTo(px, py);

      // Occasional tiny side branch for realistic plasma electricity
      if (Math.random() < 0.28) {
        const bAng = Math.atan2(py - prevY, px - prevX) + (Math.random() - 0.5) * 1.4;
        const bLen = 12 + Math.random() * 24;
        ctx.moveTo(px, py);
        ctx.lineTo(px + Math.cos(bAng) * bLen, py + Math.sin(bAng) * bLen);
        ctx.moveTo(px, py);
      }
      prevX = px;
      prevY = py;
    }
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }

  private renderClouds(ctx: CanvasRenderingContext2D): void {
    for (const c of this.clouds) {
      const alpha = Math.max(0, c.life / c.maxLife) * 0.28;
      const g = ctx.createRadialGradient(c.x, c.y, 1, c.x, c.y, c.radius);
      g.addColorStop(0, c.color);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = alpha;
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(c.x, c.y, c.radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private renderShockwaves(ctx: CanvasRenderingContext2D): void {
    for (const s of this.shockwaves) {
      const alpha = Math.max(0, s.life / s.maxLife);
      ctx.strokeStyle = s.color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = s.lineWidth * alpha;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.radius, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  /** Render hot streaking sparks (motion-blurred lines instead of flat dots) */
  private renderSparks(ctx: CanvasRenderingContext2D): void {
    ctx.lineCap = 'round';
    for (const s of this.sparks) {
      const alpha = Math.max(0, s.life / s.maxLife);
      ctx.strokeStyle = s.color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = s.width * alpha;
      ctx.beginPath();
      ctx.moveTo(s.px, s.py);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();
    }
  }

  private renderFloatingTexts(ctx: CanvasRenderingContext2D, theme: ThemeConfig): void {
    for (const ft of this.floatingTexts) {
      const alpha = Math.min(1, (ft.life / ft.maxLife) * 1.4);
      ctx.save();
      ctx.translate(ft.x, ft.y);
      ctx.rotate(ft.angle);
      ctx.globalAlpha = alpha;
      ctx.font = '900 28px "Orbitron", sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 4;
      ctx.strokeStyle = theme.outerGlow;
      ctx.strokeText(ft.text, 0, 0);
      ctx.fillStyle = ft.color;
      ctx.fillText(ft.text, 0, 0);
      ctx.restore();
    }
  }

  private renderSpeedlines(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    theme: ThemeConfig,
    alpha: number
  ): void {
    const cx = width * 0.5;
    const cy = height * 0.5;
    const maxR = Math.hypot(cx, cy);
    const count = theme.comicMode ? 48 : 28;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = theme.comicMode ? theme.innerPlasma : '#ffffff';
    ctx.globalAlpha = alpha * 0.5;

    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + Math.sin(this.time * 12 + i) * 0.04;
      const innerR = maxR * (0.44 + (i % 3) * 0.12);
      ctx.lineWidth = theme.comicMode ? 3 : 1.8;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * innerR, cy + Math.sin(ang) * innerR);
      ctx.lineTo(cx + Math.cos(ang) * maxR, cy + Math.sin(ang) * maxR);
      ctx.stroke();
    }
    ctx.restore();
  }

  private renderCalloutBanner(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    theme: ThemeConfig
  ): void {
    const alpha = Math.min(1, this.bannerTimer * 1.5);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = `900 ${Math.max(16, Math.min(34, width * 0.032))}px "Orbitron", "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const y = height * 0.2;
    ctx.shadowColor = theme.outerGlow;
    ctx.shadowBlur = 24;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(this.bannerText, width * 0.5, y);

    if (theme.comicMode) {
      ctx.lineWidth = 2;
      ctx.strokeStyle = theme.outerGlow;
      ctx.strokeText(this.bannerText, width * 0.5, y);
    }
    ctx.restore();
  }

  private spawnShockwave(
    x: number,
    y: number,
    maxRadius: number,
    color: string,
    lineWidth: number,
    maxLife: number
  ): void {
    this.shockwaves.push({
      x,
      y,
      radius: 12,
      maxRadius,
      life: maxLife,
      maxLife,
      color,
      lineWidth,
    });
  }

  private spawnSparkBurst(x: number, y: number, count: number, color: string, maxSpeed: number): void {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 120 + Math.random() * maxSpeed;
      this.sparks.push({
        x,
        y,
        px: x,
        py: y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.25 + Math.random() * 0.4,
        maxLife: 0.65,
        width: 1.5 + Math.random() * 2.5,
        color: Math.random() > 0.35 ? color : '#ffffff',
      });
    }
  }

  private spawnCloudBurst(x: number, y: number, count: number, color: string, radius: number): void {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 20 + Math.random() * 60;
      this.clouds.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        radius: radius * (0.6 + Math.random() * 0.7),
        grow: 65,
        life: 0.38 + Math.random() * 0.2,
        maxLife: 0.58,
        color,
      });
    }
  }
}
