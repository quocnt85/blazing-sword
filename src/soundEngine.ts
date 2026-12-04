import { AppVersion, SwordState } from './types';

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private enabled = true;
  private version: AppVersion = 'voltron';

  // Continuous hum / plasma nodes
  private humOsc1: OscillatorNode | null = null;
  private humOsc2: OscillatorNode | null = null;
  private humSub: OscillatorNode | null = null;
  private humLfo: OscillatorNode | null = null;
  private humLfoGain: GainNode | null = null;
  private humFilter: BiquadFilterNode | null = null;
  private humGain: GainNode | null = null;

  // Noise buffer for plasma crackle / whoosh
  private noiseBuffer: AudioBuffer | null = null;
  private whooshSource: AudioBufferSourceNode | null = null;
  private whooshFilter: BiquadFilterNode | null = null;
  private whooshGain: GainNode | null = null;

  private isInitialized = false;

  public init(): void {
    if (this.isInitialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AudioCtx();

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.enabled ? 0.85 : 0;
    this.masterGain.connect(this.ctx.destination);

    // Create stereo white/pink noise buffer (2 seconds)
    const sampleRate = this.ctx.sampleRate;
    const length = sampleRate * 2;
    this.noiseBuffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = this.noiseBuffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.96300 * b1 + white * 0.2965164;
      b2 = 0.57000 * b2 + white * 1.0526913;
      data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.12;
    }

    this.setupContinuousHum();
    this.isInitialized = true;
  }

  private setupContinuousHum(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;

    this.humFilter = this.ctx.createBiquadFilter();
    this.humFilter.type = 'lowpass';
    this.humFilter.frequency.value = 260;
    this.humFilter.Q.value = 4.5;

    this.humGain = this.ctx.createGain();
    this.humGain.gain.value = 0;

    this.humOsc1 = this.ctx.createOscillator();
    this.humOsc1.type = 'sawtooth';
    this.humOsc1.frequency.value = 72;

    this.humOsc2 = this.ctx.createOscillator();
    this.humOsc2.type = 'triangle';
    this.humOsc2.frequency.value = 144.8;

    this.humSub = this.ctx.createOscillator();
    this.humSub.type = 'sine';
    this.humSub.frequency.value = 36;

    // LFO for plasma instability / wave wobble
    this.humLfo = this.ctx.createOscillator();
    this.humLfo.type = 'sine';
    this.humLfo.frequency.value = 7.5;

    this.humLfoGain = this.ctx.createGain();
    this.humLfoGain.gain.value = 28;
    this.humLfo.connect(this.humLfoGain);
    this.humLfoGain.connect(this.humFilter.frequency);

    this.humOsc1.connect(this.humFilter);
    this.humOsc2.connect(this.humFilter);
    this.humSub.connect(this.humFilter);
    this.humFilter.connect(this.humGain);
    this.humGain.connect(this.masterGain);

    this.humOsc1.start();
    this.humOsc2.start();
    this.humSub.start();
    this.humLfo.start();

    // Continuous filtered noise for plasma air / whoosh
    this.whooshSource = this.ctx.createBufferSource();
    this.whooshSource.buffer = this.noiseBuffer;
    this.whooshSource.loop = true;

    this.whooshFilter = this.ctx.createBiquadFilter();
    this.whooshFilter.type = 'bandpass';
    this.whooshFilter.frequency.value = 350;
    this.whooshFilter.Q.value = 2.2;

    this.whooshGain = this.ctx.createGain();
    this.whooshGain.gain.value = 0;

    this.whooshSource.connect(this.whooshFilter);
    this.whooshFilter.connect(this.whooshGain);
    this.whooshGain.connect(this.masterGain);
    this.whooshSource.start();
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(enabled ? 0.85 : 0, this.ctx.currentTime, 0.05);
    }
  }

  public setVersion(version: AppVersion): void {
    this.version = version;
  }

  public updateContinuous(
    state: SwordState,
    chargeProgress: number,
    drawProgress: number,
    swingSpeed: number
  ): void {
    if (!this.isInitialized || !this.ctx || !this.humGain || !this.humFilter || !this.humOsc1 || !this.humOsc2 || !this.humSub || !this.whooshGain || !this.whooshFilter || !this.humLfo) {
      return;
    }

    const now = this.ctx.currentTime;
    const baseFreq = this.version === 'hesman' ? 82 : 70;

    if (state === 'IDLE') {
      this.humGain.gain.setTargetAtTime(0, now, 0.08);
      this.whooshGain.gain.setTargetAtTime(0, now, 0.08);
      return;
    }

    if (state === 'CHARGING') {
      const p = Math.min(1, chargeProgress);
      this.humOsc1.frequency.setTargetAtTime(baseFreq * (0.8 + p * 0.9), now, 0.06);
      this.humOsc2.frequency.setTargetAtTime(baseFreq * (1.6 + p * 1.8), now, 0.06);
      this.humSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.06);
      this.humFilter.frequency.setTargetAtTime(180 + p * 650, now, 0.06);
      this.humLfo.frequency.setTargetAtTime(6 + p * 14, now, 0.06);
      this.humGain.gain.setTargetAtTime(0.14 + p * 0.16, now, 0.06);
      this.whooshFilter.frequency.setTargetAtTime(400 + p * 900, now, 0.06);
      this.whooshGain.gain.setTargetAtTime(0.06 + p * 0.1, now, 0.06);
      return;
    }

    if (state === 'DRAWING') {
      const p = Math.min(1, drawProgress);
      this.humOsc1.frequency.setTargetAtTime(baseFreq * (1.2 + p * 0.8), now, 0.05);
      this.humOsc2.frequency.setTargetAtTime(baseFreq * (2.4 + p * 1.6), now, 0.05);
      this.humSub.frequency.setTargetAtTime(baseFreq * (0.5 + p * 0.25), now, 0.05);
      this.humFilter.frequency.setTargetAtTime(420 + p * 1100, now, 0.05);
      this.humLfo.frequency.setTargetAtTime(12 + p * 10, now, 0.05);
      this.humGain.gain.setTargetAtTime(0.24 + p * 0.12, now, 0.05);
      this.whooshFilter.frequency.setTargetAtTime(700 + p * 1400, now, 0.05);
      this.whooshGain.gain.setTargetAtTime(0.14 + p * 0.14, now, 0.05);
      return;
    }

    if (state === 'READY_LOCK') {
      this.humOsc1.frequency.setTargetAtTime(baseFreq * 2.0, now, 0.05);
      this.humOsc2.frequency.setTargetAtTime(baseFreq * 3.0, now, 0.05);
      this.humSub.frequency.setTargetAtTime(baseFreq * 0.65, now, 0.05);
      this.humFilter.frequency.setTargetAtTime(1250, now, 0.05);
      this.humLfo.frequency.setTargetAtTime(18, now, 0.05);
      this.humGain.gain.setTargetAtTime(0.30, now, 0.05);
      this.whooshFilter.frequency.setTargetAtTime(1100, now, 0.05);
      this.whooshGain.gain.setTargetAtTime(0.16, now, 0.05);
      return;
    }

    if (state === 'WIELDING') {
      // Normalize swing speed (px/s)
      const swingNorm = Math.min(1, swingSpeed / 2200);
      // Idle plasma wave hum + dynamic doppler pitch shift on swing
      this.humOsc1.frequency.setTargetAtTime(baseFreq * (1.0 + swingNorm * 0.75), now, 0.04);
      this.humOsc2.frequency.setTargetAtTime(baseFreq * (2.01 + swingNorm * 1.45), now, 0.04);
      this.humSub.frequency.setTargetAtTime(baseFreq * (0.5 + swingNorm * 0.2), now, 0.04);
      this.humFilter.frequency.setTargetAtTime(340 + swingNorm * 1800, now, 0.04);
      this.humLfo.frequency.setTargetAtTime(8 + swingNorm * 18, now, 0.04);
      this.humGain.gain.setTargetAtTime(0.20 + swingNorm * 0.22, now, 0.04);

      // Whoosh air roar when swinging
      this.whooshFilter.frequency.setTargetAtTime(300 + swingNorm * 2400, now, 0.03);
      this.whooshGain.gain.setTargetAtTime(0.05 + swingNorm * 0.48, now, 0.03);
    }
  }

  /** Tiếng chạm 2 tay bắt đầu tụ năng lượng */
  public playChargeStart(): void {
    if (!this.ctx || !this.masterGain || !this.enabled) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(180, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.22);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.28, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.28);
  }

  /** Tiếng ĐỦ ĐỘ DÀI — khóa năng lượng hoành tráng */
  public playReadyLock(): void {
    if (!this.ctx || !this.masterGain || !this.enabled) return;
    const now = this.ctx.currentTime;

    // 1. Metallic harmonic chime (Voltron / Hesman lock-in)
    const freqs = this.version === 'hesman' ? [523.25, 783.99, 1046.5, 1567.98] : [440, 659.25, 880, 1318.5];
    freqs.forEach((f, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = idx % 2 === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f * 0.92, now);
      osc.frequency.exponentialRampToValueAtTime(f, now + 0.06);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.18 / (idx * 0.4 + 1), now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.75);

      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.8);
    });

    // 2. Sub-bass impact punch
    const sub = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(140, now);
    sub.frequency.exponentialRampToValueAtTime(38, now + 0.35);
    subGain.gain.setValueAtTime(0.45, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
    sub.connect(subGain);
    subGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.42);
  }

  /** Tiếng THÀNH HÌNH GƯƠM bùng nổ khi buông tay trái & vung tay phải */
  public playSwordFormed(): void {
    if (!this.ctx || !this.masterGain || !this.enabled || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    // 1. Epic plasma ignition burst (noise sweep)
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.5;
    filter.frequency.setValueAtTime(220, now);
    filter.frequency.exponentialRampToValueAtTime(3200, now + 0.14);
    filter.frequency.exponentialRampToValueAtTime(480, now + 0.65);

    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.01, now);
    nGain.gain.linearRampToValueAtTime(0.7, now + 0.06);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.7);

    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.75);

    // 2. Heroic mecha power chord
    const chord = this.version === 'hesman' ? [261.63, 392.0, 523.25, 659.25] : [220, 329.63, 440, 659.25];
    chord.forEach((freq, i) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq * 0.5, now);
      osc.frequency.exponentialRampToValueAtTime(freq, now + 0.12);

      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(2600, now);
      lp.frequency.exponentialRampToValueAtTime(700, now + 0.85);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.14 / (i * 0.3 + 1), now + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.9);

      osc.connect(lp);
      lp.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.95);
    });

    // 3. Deep sub boom
    const sub = this.ctx.createOscillator();
    const subGain = this.ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(110, now);
    sub.frequency.exponentialRampToValueAtTime(28, now + 0.55);
    subGain.gain.setValueAtTime(0.6, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
    sub.connect(subGain);
    subGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 0.62);
  }

  /** Tiếng chém mạnh khi vung gươm nhanh */
  public playHeavySlash(): void {
    if (!this.ctx || !this.masterGain || !this.enabled || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.8;
    filter.frequency.setValueAtTime(1800, now);
    filter.frequency.exponentialRampToValueAtTime(260, now + 0.28);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.01, now);
    gain.gain.linearRampToValueAtTime(0.55, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    noise.start(now);
    noise.stop(now + 0.32);

    // Plasma blade crackle pitch drop
    const osc = this.ctx.createOscillator();
    const oGain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(85, now + 0.22);
    oGain.gain.setValueAtTime(0.18, now);
    oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(oGain);
    oGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  /** Tiếng thu gươm */
  public playDismiss(): void {
    if (!this.ctx || !this.masterGain || !this.enabled) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.35);

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(900, now);
    lp.frequency.exponentialRampToValueAtTime(120, now + 0.35);

    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);

    osc.connect(lp);
    lp.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.4);
  }
}
