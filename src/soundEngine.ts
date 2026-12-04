import { AppVersion, SummonStyle, SwordState } from './types';

/*
 * Level budget (peak amplitude at the source, before masterGain 0.85 and the compressor):
 *  - continuous hum + whoosh: <= ~0.4 combined (hum osc mix <= 1.35 x humGain <= 0.28, whoosh <= ~0.2 effective)
 *  - playSwordFormed worst case: sub .27 + thump .21 + saw punch .13 + flare noise .31 + low fire .21 + blade growl .29 = ~1.42
 *    (layers are staggered, realistic simultaneous peak ~1.05), x master 0.85 = ~0.9, plus reverb return ~+0.2,
 *    plus hum underneath ~0.3. The compressor (threshold -12 dB, ratio 8, fast attack) holds the output below 0 dBFS.
 *  - every other one-shot stays <= ~1.0 summed.
 * "effective" = noise gain x ~0.4, because the shared noise buffer is normalised and band-passed.
 */

const FLOOR = 0.0001;
const MASTER_LEVEL = 0.85;
const LOOKAHEAD = 0.005;
const NOISE_SECONDS = 3;

const rnd = (a: number, b: number): number => a + Math.random() * (b - a);
const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));

/** Groups every node of one one-shot sound and disconnects them all when the last source has ended. */
class Voice {
  private nodes: AudioNode[] = [];
  private pending = 0;

  add<T extends AudioNode>(n: T): T {
    this.nodes.push(n);
    return n;
  }

  src<T extends AudioScheduledSourceNode>(s: T): T {
    this.nodes.push(s);
    this.pending++;
    s.onended = () => {
      this.pending--;
      if (this.pending <= 0) this.dispose();
    };
    return s;
  }

  private dispose(): void {
    for (const n of this.nodes) {
      try {
        n.disconnect();
      } catch {
        /* already disconnected */
      }
    }
    this.nodes.length = 0;
  }
}

interface ToneOpts {
  type: OscillatorType;
  f0: number;
  f1?: number;
  sweep?: number;
  t: number;
  dur: number;
  peak: number;
  attack?: number;
  cutoff0?: number;
  cutoff1?: number;
  /** soft clip to create harmonics so low notes stay audible on small speakers */
  drive?: boolean;
}

interface NoiseOpts {
  t: number;
  dur: number;
  peak: number;
  attack?: number;
  holdPeak?: number;
  holdFrac?: number;
  type: BiquadFilterType;
  f0: number;
  fMid?: number;
  peakFrac?: number;
  f1?: number;
  sweep?: number;
  q: number;
  rate?: number;
}

interface PlasmaVoiceOpts {
  type: OscillatorType;
  f0: number;
  fMid?: number;
  f1?: number;
  peakFrac?: number;
  peak: number;
}

interface PlasmaLayerOpts {
  t: number;
  dur: number;
  attack?: number;
  cutoff0: number;
  cutoffMid?: number;
  cutoffPeakFrac?: number;
  cutoff1: number;
  q?: number;
  drive?: 'none' | 'light' | 'heavy';
  voices: PlasmaVoiceOpts[];
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private recDest: MediaStreamAudioDestinationNode | null = null;
  private reverbIn: GainNode | null = null;
  private driveCurve: Float32Array<ArrayBuffer> | null = null;
  private lightDriveCurve: Float32Array<ArrayBuffer> | null = null;
  private enabled = true;
  private volume = 1.0;
  private suspended = false;
  private version: AppVersion = 'voltron';
  private summonStyle: SummonStyle = 'kiss';

  // Continuous hum / plasma nodes
  private humOsc1: OscillatorNode | null = null;
  private humOsc2: OscillatorNode | null = null;
  private humSub: OscillatorNode | null = null;
  private humRetroOsc: OscillatorNode | null = null;
  private humRetroFilter: BiquadFilterNode | null = null;
  private humRetroGain: GainNode | null = null;
  private humLfo: OscillatorNode | null = null;
  private humFilter: BiquadFilterNode | null = null;
  private humGain: GainNode | null = null;
  private contBus: GainNode | null = null;
  private contPanner: StereoPannerNode | null = null;

  // Noise buffer for plasma crackle / whoosh
  private noiseBuffer: AudioBuffer | null = null;
  private whooshSource: AudioBufferSourceNode | null = null;
  private whooshFilter: BiquadFilterNode | null = null;
  private whooshGain: GainNode | null = null;

  private isInitialized = false;

  // Last continuous params (re-applied on resume) and Doppler lag state
  private last: { state: SwordState; charge: number; draw: number; swing: number; pan: number } | null = null;
  private smoothSwing = 0;
  private lastCtxTime = 0;

  public init(): void {
    if (this.isInitialized) {
      if (this.ctx && this.ctx.state === 'suspended' && !this.suspended) {
        void this.ctx.resume().catch(() => undefined);
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      this.ctx = new AudioCtx();
    } catch {
      this.ctx = null;
      return;
    }
    const ctx = this.ctx;

    // sources -> masterGain -> compressor -> speakers
    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.targetMasterGain();

    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -12;
    this.compressor.knee.value = 10;
    this.compressor.ratio.value = 8;
    this.compressor.attack.value = 0.003;
    this.compressor.release.value = 0.22;

    this.masterGain.connect(this.compressor);
    this.compressor.connect(ctx.destination);

    this.buildNoise(ctx);
    this.buildDriveCurve();
    this.buildReverb(ctx);
    this.setupContinuousHum();
    this.isInitialized = true;
  }

  private buildNoise(ctx: AudioContext): void {
    const sr = ctx.sampleRate;
    const length = Math.floor(sr * NOISE_SECONDS);
    this.noiseBuffer = ctx.createBuffer(1, length, sr);
    const data = this.noiseBuffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, peak = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      const v = b0 + b1 + b2 + white * 0.1848;
      data[i] = v;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    // normalise so every gain value in this file means the same thing
    const k = peak > 0 ? 0.9 / peak : 1;
    for (let i = 0; i < length; i++) data[i] *= k;
  }

  private buildDriveCurve(): void {
    const n = 2048;
    const heavy = new Float32Array(n);
    const light = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      heavy[i] = Math.tanh(x * 3) / Math.tanh(3);
      light[i] = Math.tanh(x * 1.75) / Math.tanh(1.75);
    }
    this.driveCurve = heavy;
    this.lightDriveCurve = light;
  }

  /** Large hangar-like impulse: pre-delay, sparse metallic early reflections, ~1.8 s tail that darkens. */
  private buildReverb(ctx: AudioContext): void {
    const sr = ctx.sampleRate;
    const seconds = 1.9;
    const len = Math.floor(sr * seconds);
    const buf = ctx.createBuffer(2, len, sr);
    const preDelay = Math.floor(sr * 0.016);
    const early = [0.021, 0.034, 0.049, 0.067, 0.088];
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = preDelay; i < len; i++) {
        const t = i / sr;
        const env = Math.exp(-t * 3.85);
        const damp = clamp(0.15 + 0.8 * (t / seconds), 0, 0.95);
        lp += ((Math.random() * 2 - 1) - lp) * (1 - damp);
        const fade = i > len * 0.92 ? (len - i) / (len * 0.08) : 1;
        d[i] = lp * env * fade;
      }
      for (const e of early) {
        const idx = Math.floor((e + (ch ? 0.004 : 0)) * sr);
        if (idx < len) d[idx] += (Math.random() < 0.5 ? -1 : 1) * 0.6;
      }
    }

    const convolver = ctx.createConvolver();
    convolver.buffer = buf;
    convolver.normalize = true;

    this.reverbIn = ctx.createGain();
    this.reverbIn.gain.value = 1;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 160; // keep the tail from muddying the low end
    const ret = ctx.createGain();
    ret.gain.value = 0.55;

    this.reverbIn.connect(hp);
    hp.connect(convolver);
    convolver.connect(ret);
    if (this.masterGain) ret.connect(this.masterGain);
  }

  private setupContinuousHum(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const ctx = this.ctx;

    this.humFilter = ctx.createBiquadFilter();
    this.humFilter.type = 'lowpass';
    this.humFilter.frequency.value = 260;
    this.humFilter.Q.value = 3;

    this.humGain = ctx.createGain();
    this.humGain.gain.value = 0;

    this.humOsc1 = ctx.createOscillator();
    this.humOsc1.type = 'sawtooth';
    this.humOsc1.frequency.value = 72;

    this.humOsc2 = ctx.createOscillator();
    this.humOsc2.type = 'triangle';
    this.humOsc2.frequency.value = 144.8;

    this.humSub = ctx.createOscillator();
    this.humSub.type = 'sine';
    this.humSub.frequency.value = 36;

    // LFO for plasma instability / wave wobble
    this.humLfo = ctx.createOscillator();
    this.humLfo.type = 'sine';
    this.humLfo.frequency.value = 7.5;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 28;
    this.humLfo.connect(lfoGain);
    lfoGain.connect(this.humFilter.frequency);

    const mix1 = ctx.createGain();
    mix1.gain.value = 0.5;
    const mix2 = ctx.createGain();
    mix2.gain.value = 0.25;
    const mix3 = ctx.createGain();
    mix3.gain.value = 0.6;
    this.humOsc1.connect(mix1);
    this.humOsc2.connect(mix2);
    this.humSub.connect(mix3);
    mix1.connect(this.humFilter);
    mix2.connect(this.humFilter);
    mix3.connect(this.humFilter);
    this.humFilter.connect(this.humGain);

    // 90s retro anime synth layer (square through resonant lowpass, active for hesman)
    this.humRetroOsc = ctx.createOscillator();
    this.humRetroOsc.type = 'square';
    this.humRetroOsc.frequency.value = 184;
    this.humRetroFilter = ctx.createBiquadFilter();
    this.humRetroFilter.type = 'lowpass';
    this.humRetroFilter.frequency.value = 640;
    this.humRetroFilter.Q.value = 2.2;
    this.humRetroGain = ctx.createGain();
    this.humRetroGain.gain.value = 0;
    this.humRetroOsc.connect(this.humRetroFilter);
    this.humRetroFilter.connect(this.humRetroGain);
    this.humRetroGain.connect(this.humGain);

    // whoosh
    this.whooshSource = ctx.createBufferSource();
    this.whooshSource.buffer = this.noiseBuffer;
    this.whooshSource.loop = true;
    this.whooshFilter = ctx.createBiquadFilter();
    this.whooshFilter.type = 'bandpass';
    this.whooshFilter.frequency.value = 350;
    this.whooshFilter.Q.value = 2.2;
    this.whooshGain = ctx.createGain();
    this.whooshGain.gain.value = 0;
    this.whooshSource.connect(this.whooshFilter);
    this.whooshFilter.connect(this.whooshGain);

    // both continuous layers share one panner that follows the hilt
    this.contBus = ctx.createGain();
    this.contBus.gain.value = 1;
    this.humGain.connect(this.contBus);
    this.whooshGain.connect(this.contBus);
    let tail: AudioNode = this.contBus;
    if (typeof ctx.createStereoPanner === 'function') {
      this.contPanner = ctx.createStereoPanner();
      this.contBus.connect(this.contPanner);
      tail = this.contPanner;
    }
    tail.connect(this.masterGain);
    if (this.reverbIn) {
      const send = ctx.createGain();
      send.gain.value = 0.04; // continuous layers barely touch the reverb
      tail.connect(send);
      send.connect(this.reverbIn);
    }

    this.humOsc1.start();
    this.humOsc2.start();
    this.humSub.start();
    this.humRetroOsc.start();
    this.humLfo.start();
    this.whooshSource.start();
  }

  private targetMasterGain(): number {
    return this.enabled ? MASTER_LEVEL * this.volume : 0;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.targetMasterGain(), this.ctx.currentTime, 0.05);
    }
  }

  public setVolume(volume: number): void {
    if (!Number.isFinite(volume)) return;
    this.volume = clamp(volume, 0, 1);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.targetMasterGain(), this.ctx.currentTime, 0.05);
    }
  }

  public setVersion(version: AppVersion): void {
    this.version = version;
    if (!this.suspended && this.last) {
      const l = this.last;
      this.applyContinuous(l.state, l.charge, l.draw, l.swing, l.pan);
    }
  }

  public setSummonStyle(style: SummonStyle): void {
    this.summonStyle = style;
  }

  /** Hidden tab: kill the continuous layers immediately and pause the context. */
  public suspend(): void {
    this.suspended = true;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const g of [this.humGain, this.whooshGain, this.humRetroGain]) {
      if (!g) continue;
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(0, now);
    }
    void this.ctx.suspend().catch(() => undefined);
  }

  public resume(): void {
    this.suspended = false;
    if (!this.ctx) return;
    void this.ctx.resume().catch(() => undefined);
    if (this.last) {
      const l = this.last;
      this.applyContinuous(l.state, l.charge, l.draw, l.swing, l.pan);
    }
  }

  public updateContinuous(
    state: SwordState,
    chargeProgress: number,
    drawProgress: number,
    swingNorm: number,
    pan: number
  ): void {
    this.last = { state, charge: chargeProgress, draw: drawProgress, swing: swingNorm, pan };
    if (this.suspended) return;
    this.applyContinuous(state, chargeProgress, drawProgress, swingNorm, pan);
  }

  private applyContinuous(state: SwordState, chargeProgress: number, drawProgress: number, swingNorm: number, pan: number): void {
    if (
      !this.isInitialized ||
      !this.ctx ||
      !this.humGain ||
      !this.humFilter ||
      !this.humOsc1 ||
      !this.humOsc2 ||
      !this.humSub ||
      !this.humRetroOsc ||
      !this.humRetroFilter ||
      !this.humRetroGain ||
      !this.whooshGain ||
      !this.whooshFilter ||
      !this.humLfo
    ) {
      return;
    }

    const now = this.ctx.currentTime;
    const dt = Math.max(0, now - this.lastCtxTime);
    this.lastCtxTime = now;
    const isHesman = this.version === 'hesman';
    const baseFreq = isHesman ? 92 : 70;
    const filterScale = isHesman ? 1.28 : 1;
    const sn = clamp(Number.isFinite(swingNorm) ? swingNorm : 0, 0, 1.5);

    if (this.contPanner) {
      this.contPanner.pan.setTargetAtTime(clamp(Number.isFinite(pan) ? pan : 0, -1, 1), now, 0.05);
    }
    this.whooshFilter.Q.setTargetAtTime(isHesman ? 3.1 : 2.2, now, 0.05);

    if (state !== 'WIELDING') this.smoothSwing = sn;

    if (state === 'IDLE') {
      this.humGain.gain.setTargetAtTime(0, now, 0.08);
      this.whooshGain.gain.setTargetAtTime(0, now, 0.08);
      this.humRetroGain.gain.setTargetAtTime(0, now, 0.08);
      return;
    }

    if (state === 'CHARGING') {
      const p = clamp(chargeProgress, 0, 1);
      this.humOsc1.frequency.setTargetAtTime(baseFreq * (0.8 + p * 0.9), now, 0.06);
      this.humOsc2.frequency.setTargetAtTime(baseFreq * (1.6 + p * 1.8), now, 0.06);
      this.humSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.06);
      this.humFilter.frequency.setTargetAtTime((180 + p * 650) * filterScale, now, 0.06);
      this.humLfo.frequency.setTargetAtTime(6 + p * 14, now, 0.06);
      this.humGain.gain.setTargetAtTime(0.1 + p * 0.12, now, 0.06);
      this.humRetroOsc.frequency.setTargetAtTime(baseFreq * (2.4 + p * 1.6), now, 0.06);
      this.humRetroFilter.frequency.setTargetAtTime(420 + p * 1050, now, 0.06);
      this.humRetroGain.gain.setTargetAtTime(isHesman ? 0.12 : 0, now, 0.05);
      this.whooshFilter.frequency.setTargetAtTime((400 + p * 900) * filterScale, now, 0.06);
      this.whooshGain.gain.setTargetAtTime(0.04 + p * 0.08, now, 0.06);
      return;
    }

    if (state === 'DRAWING') {
      const p = clamp(drawProgress, 0, 1);
      this.humOsc1.frequency.setTargetAtTime(baseFreq * (1.2 + p * 0.8), now, 0.05);
      this.humOsc2.frequency.setTargetAtTime(baseFreq * (2.4 + p * 1.6), now, 0.05);
      this.humSub.frequency.setTargetAtTime(baseFreq * (0.5 + p * 0.25), now, 0.05);
      this.humFilter.frequency.setTargetAtTime((420 + p * 1100) * filterScale, now, 0.05);
      this.humLfo.frequency.setTargetAtTime(12 + p * 10, now, 0.05);
      this.humGain.gain.setTargetAtTime(0.18 + p * 0.08, now, 0.05);
      this.humRetroOsc.frequency.setTargetAtTime(baseFreq * (3.0 + p * 1.5), now, 0.05);
      this.humRetroFilter.frequency.setTargetAtTime(600 + p * 1350, now, 0.05);
      this.humRetroGain.gain.setTargetAtTime(isHesman ? 0.14 : 0, now, 0.05);
      this.whooshFilter.frequency.setTargetAtTime((700 + p * 1400) * filterScale, now, 0.05);
      this.whooshGain.gain.setTargetAtTime(0.1 + p * 0.1, now, 0.05);
      return;
    }

    if (state === 'READY_LOCK') {
      this.humOsc1.frequency.setTargetAtTime(baseFreq * 2.0, now, 0.05);
      this.humOsc2.frequency.setTargetAtTime(baseFreq * 3.0, now, 0.05);
      this.humSub.frequency.setTargetAtTime(baseFreq * 0.65, now, 0.05);
      this.humFilter.frequency.setTargetAtTime(1250 * filterScale, now, 0.05);
      this.humLfo.frequency.setTargetAtTime(18, now, 0.05);
      this.humGain.gain.setTargetAtTime(0.22, now, 0.05);
      this.humRetroOsc.frequency.setTargetAtTime(baseFreq * 4.0, now, 0.05);
      this.humRetroFilter.frequency.setTargetAtTime(1450, now, 0.05);
      this.humRetroGain.gain.setTargetAtTime(isHesman ? 0.15 : 0, now, 0.05);
      this.whooshFilter.frequency.setTargetAtTime(1100 * filterScale, now, 0.05);
      this.whooshGain.gain.setTargetAtTime(0.12, now, 0.05);
      return;
    }

    // WIELDING: Doppler = pitch follows swing speed, plus a lagged term so accelerating
    // swings rise sharply and sudden stops dip below the idle pitch (object receding).
    if (dt > 0) this.smoothSwing += (sn - this.smoothSwing) * (1 - Math.exp(-dt / 0.15));
    const accel = sn - this.smoothSwing;
    const pitch = clamp(1 + 0.65 * sn + 0.9 * accel, 0.75, 2.8);

    this.humOsc1.frequency.setTargetAtTime(baseFreq * pitch, now, 0.03);
    this.humOsc2.frequency.setTargetAtTime(baseFreq * (isHesman ? 2.5 : 2.01) * pitch, now, 0.03);
    this.humSub.frequency.setTargetAtTime(baseFreq * 0.5 * (1 + sn * 0.2), now, 0.04);
    this.humFilter.frequency.setTargetAtTime((340 + sn * 2200) * filterScale, now, 0.04);
    this.humLfo.frequency.setTargetAtTime(8 + sn * 18, now, 0.04);
    this.humGain.gain.setTargetAtTime(0.14 + sn * 0.1, now, 0.04);
    this.humRetroOsc.frequency.setTargetAtTime(baseFreq * 3.0 * pitch, now, 0.03);
    this.humRetroFilter.frequency.setTargetAtTime(520 + sn * 1850, now, 0.04);
    this.humRetroGain.gain.setTargetAtTime(isHesman ? 0.12 : 0, now, 0.05);

    this.whooshFilter.frequency.setTargetAtTime(
      (300 + sn * 2400 * (0.8 + 0.4 * clamp(pitch - 0.75, 0, 1.5) / 1.5)) * filterScale,
      now,
      0.03
    );
    this.whooshGain.gain.setTargetAtTime(0.03 + 0.3 * Math.pow(sn, 1.4), now, 0.03);
  }

  // ---------------------------------------------------------------- one-shot helpers

  /** Returns the context when one-shots may play, otherwise null (before init, disabled, hidden tab). */
  private begin(): AudioContext | null {
    if (!this.isInitialized || !this.ctx || !this.masterGain || !this.noiseBuffer) return null;
    if (!this.enabled || this.suspended || this.ctx.state === 'closed') return null;
    return this.ctx;
  }

  /** A per-sound bus: optional pan, goes to master and (wet) to the reverb. */
  private bus(c: AudioContext, v: Voice, wet: number, pan = 0, level = 1): GainNode {
    const g = v.add(c.createGain());
    g.gain.value = level;
    let tail: AudioNode = g;
    if (pan !== 0 && typeof c.createStereoPanner === 'function') {
      const p = v.add(c.createStereoPanner());
      p.pan.value = clamp(pan, -1, 1);
      g.connect(p);
      tail = p;
    }
    if (this.masterGain) tail.connect(this.masterGain);
    if (wet > 0 && this.reverbIn) {
      const s = v.add(c.createGain());
      s.gain.value = wet;
      tail.connect(s);
      s.connect(this.reverbIn);
    }
    return g;
  }

  private tone(c: AudioContext, v: Voice, dest: AudioNode, o: ToneOpts): void {
    const osc = v.src(c.createOscillator());
    osc.type = o.type;
    osc.frequency.setValueAtTime(o.f0, o.t);
    if (o.f1 !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.f1), o.t + (o.sweep ?? o.dur));
    }
    let head: AudioNode = osc;
    if (o.cutoff0 !== undefined) {
      const lp = v.add(c.createBiquadFilter());
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(o.cutoff0, o.t);
      if (o.cutoff1 !== undefined) lp.frequency.exponentialRampToValueAtTime(Math.max(20, o.cutoff1), o.t + o.dur);
      head.connect(lp);
      head = lp;
    }
    if (o.drive && this.driveCurve) {
      const sh = v.add(c.createWaveShaper());
      sh.curve = this.driveCurve;
      head.connect(sh);
      head = sh;
    }
    const g = v.add(c.createGain());
    g.gain.setValueAtTime(FLOOR, o.t);
    g.gain.linearRampToValueAtTime(o.peak, o.t + (o.attack ?? 0.005));
    g.gain.exponentialRampToValueAtTime(FLOOR, o.t + o.dur);
    head.connect(g);
    g.connect(dest);
    osc.start(o.t);
    osc.stop(o.t + o.dur + 0.05);
  }

  private noise(c: AudioContext, v: Voice, dest: AudioNode, o: NoiseOpts): void {
    const buf = this.noiseBuffer;
    if (!buf) return;
    const rate = o.rate ?? 1;
    const src = v.src(c.createBufferSource());
    src.buffer = buf;
    src.playbackRate.value = rate;
    // random read position: every hit is a different slice of noise
    const offset = Math.random() * Math.max(0, buf.duration - (o.dur + 0.1) * rate - 0.05);
    const f = v.add(c.createBiquadFilter());
    f.type = o.type;
    f.Q.value = o.q;
    f.frequency.setValueAtTime(Math.max(20, o.f0), o.t);
    if (o.fMid !== undefined) {
      const sweepDur = Math.max(0.02, o.sweep ?? o.dur);
      const tMid = o.t + Math.min(sweepDur - 0.005, Math.max(0.005, clamp(o.peakFrac ?? 0.25, 0.03, 0.9) * sweepDur));
      f.frequency.exponentialRampToValueAtTime(Math.max(20, o.fMid), tMid);
      if (o.f1 !== undefined) f.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), o.t + sweepDur);
    } else if (o.f1 !== undefined) {
      f.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), o.t + Math.max(0.01, o.sweep ?? o.dur));
    }
    const atk = Math.min(o.attack ?? 0.01, Math.max(0.001, o.dur * 0.85));
    const g = v.add(c.createGain());
    g.gain.setValueAtTime(FLOOR, o.t);
    g.gain.linearRampToValueAtTime(o.peak, o.t + atk);
    if (o.holdPeak !== undefined && o.dur > atk + 0.04) {
      const tHold = o.t + atk + (o.dur - atk) * clamp(o.holdFrac ?? 0.35, 0.1, 0.8);
      g.gain.linearRampToValueAtTime(Math.max(FLOOR, o.holdPeak), tHold);
    }
    g.gain.exponentialRampToValueAtTime(FLOOR, o.t + o.dur);
    src.connect(f);
    f.connect(g);
    g.connect(dest);
    src.start(o.t, offset);
    src.stop(o.t + o.dur + 0.05);
  }

  /** Multi-oscillator electromagnetic plasma growl/surge through a shared sweeping lowpass + optional soft drive. */
  private plasmaGrowl(c: AudioContext, v: Voice, dest: AudioNode, o: PlasmaLayerOpts): void {
    const totalPeak = o.voices.reduce((sum, item) => sum + item.peak, 0);
    if (o.voices.length === 0 || totalPeak <= 0) return;

    const dur = Math.max(0.02, o.dur);
    const atk = Math.max(0.001, Math.min(o.attack ?? 0.005, dur * 0.85));

    const lp = v.add(c.createBiquadFilter());
    lp.type = 'lowpass';
    lp.Q.value = o.q ?? 2.5;
    lp.frequency.setValueAtTime(Math.max(20, o.cutoff0), o.t);
    if (o.cutoffMid !== undefined) {
      const tCutMid = o.t + Math.min(dur - 0.005, Math.max(0.005, clamp(o.cutoffPeakFrac ?? 0.2, 0.05, 0.9) * dur));
      lp.frequency.exponentialRampToValueAtTime(Math.max(20, o.cutoffMid), tCutMid);
    }
    lp.frequency.exponentialRampToValueAtTime(Math.max(20, o.cutoff1), o.t + dur);

    let head: AudioNode = lp;
    const curve = o.drive === 'heavy' ? this.driveCurve : o.drive === 'light' ? this.lightDriveCurve : null;
    if (curve) {
      const sh = v.add(c.createWaveShaper());
      sh.curve = curve;
      lp.connect(sh);
      head = sh;
    }

    const env = v.add(c.createGain());
    env.gain.setValueAtTime(FLOOR, o.t);
    env.gain.linearRampToValueAtTime(totalPeak, o.t + atk);
    env.gain.exponentialRampToValueAtTime(FLOOR, o.t + dur);
    head.connect(env);
    env.connect(dest);

    for (const item of o.voices) {
      const osc = v.src(c.createOscillator());
      osc.type = item.type;
      osc.frequency.setValueAtTime(Math.max(1, item.f0), o.t);
      if (item.fMid !== undefined) {
        const tFMid = o.t + Math.min(dur - 0.005, Math.max(0.005, clamp(item.peakFrac ?? 0.2, 0.05, 0.9) * dur));
        osc.frequency.exponentialRampToValueAtTime(Math.max(1, item.fMid), tFMid);
        if (item.f1 !== undefined) osc.frequency.exponentialRampToValueAtTime(Math.max(1, item.f1), o.t + dur);
      } else if (item.f1 !== undefined) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(1, item.f1), o.t + dur);
      }
      const w = v.add(c.createGain());
      w.gain.value = item.peak / totalPeak;
      osc.connect(w);
      w.connect(lp);
      osc.start(o.t);
      osc.stop(o.t + dur + 0.05);
    }
  }

  /** Short high-voltage plasma arc crackles over a time window. */
  private sparks(
    c: AudioContext,
    v: Voice,
    dest: AudioNode,
    tStart: number,
    windowDur: number,
    count: number,
    peakStart: number,
    fMin = 2600,
    fMax = 5200
  ): void {
    for (let i = 0; i < count; i++) {
      const frac = count > 1 ? i / count : 0;
      const dt = frac * windowDur + rnd(0, Math.min(0.03, windowDur / Math.max(1, count)));
      this.noise(c, v, dest, {
        t: tStart + dt,
        dur: rnd(0.018, 0.036),
        peak: Math.max(0.14, peakStart * (1 - 0.45 * frac)),
        attack: 0.001,
        type: 'bandpass',
        f0: rnd(fMin, fMax),
        f1: rnd(fMin * 0.45, fMax * 0.55),
        q: rnd(2.4, 3.8),
        rate: rnd(0.9, 1.35),
      });
    }
  }

  /** Sub boom + 80-200 Hz driven weight shared by Ultimate finishers. */
  private ultimateImpact(c: AudioContext, v: Voice, dest: AudioNode, t: number, scale = 1): void {
    this.tone(c, v, dest, { type: 'sine', f0: 98, f1: 26, sweep: 0.78 * scale, t, dur: 1.2 * scale, peak: 0.3, attack: 0.004 });
    this.tone(c, v, dest, {
      type: 'sine',
      f0: 190 * rnd(0.96, 1.04),
      f1: 80,
      sweep: 0.45 * scale,
      t,
      dur: 0.72 * scale,
      peak: 0.25,
      attack: 0.003,
      drive: true,
    });
    this.tone(c, v, dest, {
      type: 'sine',
      f0: 142,
      f1: 52,
      sweep: 0.52 * scale,
      t,
      dur: 0.65 * scale,
      peak: 0.17,
      attack: 0.004,
      drive: true,
    });
  }

  /** Inharmonic metallic ring (bar/bell-like ratios); higher partials die faster. */
  private metal(c: AudioContext, v: Voice, dest: AudioNode, t: number, f0: number, ratios: number[], gains: number[], dur: number, spread = 0.004): void {
    ratios.forEach((r, i) => {
      this.tone(c, v, dest, {
        type: 'sine',
        f0: f0 * r * (1 + rnd(-spread, spread)),
        t,
        dur: dur / (1 + 0.55 * i),
        peak: gains[i] ?? 0.02,
        attack: 0.002,
      });
    });
  }

  // ---------------------------------------------------------------- one-shots

  /** Two lion heads clank together, then energy starts to rise. */
  public playChargeStart(): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const out = this.bus(c, v, 0.3);

    [0, 0.045].forEach((dt, i) => {
      const k = i === 0 ? 1 : 0.7;
      this.noise(c, v, out, { t: t + dt, dur: 0.09, peak: 0.7 * k, type: 'bandpass', f0: rnd(1200, 1700), q: 5, attack: 0.002 });
      this.tone(c, v, out, { type: 'sine', f0: rnd(150, 175), f1: 62, t: t + dt, dur: 0.2, peak: 0.24 * k, attack: 0.003, drive: true });
      this.metal(c, v, out, t + dt, rnd(290, 330), [1, 2.32, 4.1], [0.1 * k, 0.07 * k, 0.04 * k], 0.38);
    });

    // rising energy
    this.tone(c, v, out, { type: 'sawtooth', f0: 90, f1: 420, sweep: 0.7, t: t + 0.05, dur: 0.85, peak: 0.1, attack: 0.55, cutoff0: 300, cutoff1: 2600 });
    this.noise(c, v, out, { t: t + 0.05, dur: 0.85, peak: 0.28, attack: 0.6, type: 'bandpass', f0: 300, f1: 3000, sweep: 0.75, q: 2 });
  }

  /** Charge full: short bright ping. */
  public playChargeReady(): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const out = this.bus(c, v, 0.35);

    [880, 1320, 1760].forEach((f, i) => {
      this.tone(c, v, out, { type: i === 0 ? 'triangle' : 'sine', f0: f * rnd(0.995, 1.005), t, dur: 0.55 - i * 0.08, peak: [0.14, 0.1, 0.07][i], attack: 0.003 });
    });
    this.tone(c, v, out, { type: 'sine', f0: 600, f1: 1900, sweep: 0.12, t, dur: 0.16, peak: 0.1, attack: 0.004 });
    this.tone(c, v, out, { type: 'sine', f0: 160, f1: 85, t, dur: 0.18, peak: 0.18, attack: 0.003, drive: true });
  }

  /** Failed charge: hiss and a falling pitch. */
  public playChargeFizzle(): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const out = this.bus(c, v, 0.2);

    this.noise(c, v, out, { t, dur: 0.5, peak: 0.6, attack: 0.02, type: 'bandpass', f0: 3200, f1: 400, q: 1.6 });
    this.tone(c, v, out, { type: 'sawtooth', f0: 420, f1: 60, t, dur: 0.5, peak: 0.12, attack: 0.01, cutoff0: 1800, cutoff1: 160 });
    this.tone(c, v, out, { type: 'sine', f0: 140, f1: 60, t, dur: 0.22, peak: 0.12, attack: 0.004, drive: true });
  }

  /** Plasma tearing as the hands pull apart. */
  public playDrawStart(): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const out = this.bus(c, v, 0.3);

    this.noise(c, v, out, { t, dur: 0.5, peak: 0.75, attack: 0.04, type: 'bandpass', f0: 600, f1: 4500, sweep: 0.3, q: 3 });
    this.tone(c, v, out, { type: 'sawtooth', f0: 110, f1: 330, t, dur: 0.45, peak: 0.1, attack: 0.05, cutoff0: 500, cutoff1: 2200 });
    this.tone(c, v, out, { type: 'sine', f0: 130, f1: 80, t, dur: 0.3, peak: 0.14, attack: 0.01, drive: true });
    for (let i = 0; i < 6; i++) {
      this.noise(c, v, out, { t: t + rnd(0.02, 0.4), dur: 0.02, peak: 0.4, attack: 0.001, type: 'highpass', f0: rnd(2500, 5000), q: 0.7, rate: rnd(0.8, 1.4) });
    }
  }

  /** Blade lock: compact low magnetic lock (2 low lock pulses + brief electric charge-up). */
  public playReadyLock(): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const out = this.bus(c, v, 0.2);

    const isHesman = this.version === 'hesman';
    const isParallel = !isHesman && this.summonStyle === 'parallel';
    const pitchMul = isHesman ? 1.08 : isParallel ? 0.9 : 1;

    // 1. Two compact low magnetic lock pulses (t and t + 85 ms)
    [0, 0.085].forEach((dt, i) => {
      const k = i === 0 ? 1 : 0.88;
      this.tone(c, v, out, {
        type: 'sine',
        f0: (i === 0 ? 155 : 175) * pitchMul,
        f1: (i === 0 ? 52 : 62) * pitchMul,
        sweep: 0.09,
        t: t + dt,
        dur: 0.115,
        peak: 0.24 * k,
        attack: 0.002,
        drive: true,
      });
      this.tone(c, v, out, {
        type: 'triangle',
        f0: (i === 0 ? 125 : 145) * pitchMul,
        f1: (i === 0 ? 74 : 88) * pitchMul,
        sweep: 0.075,
        t: t + dt,
        dur: 0.095,
        peak: 0.12 * k,
        attack: 0.002,
      });
      this.noise(c, v, out, {
        t: t + dt,
        dur: 0.042,
        peak: 0.42 * k,
        attack: 0.001,
        type: 'bandpass',
        f0: rnd(560, 740) * pitchMul,
        f1: 280 * pitchMul,
        q: 3.2,
      });
    });

    // 2. Brief electromagnetic charge-up locking the field
    const tChg = t + 0.065;
    this.plasmaGrowl(c, v, out, {
      t: tChg,
      dur: 0.24,
      attack: 0.03,
      cutoff0: 240,
      cutoff1: isHesman ? 1300 : 1050,
      q: 2.2,
      drive: 'light',
      voices: [
        { type: 'sawtooth', f0: 115 * pitchMul, f1: 295 * pitchMul, peak: 0.085 },
        { type: 'triangle', f0: 115 * 1.005 * pitchMul, f1: 295 * 1.005 * pitchMul, peak: 0.075 },
      ],
    });
    this.noise(c, v, out, {
      t: tChg,
      dur: 0.22,
      peak: 0.25,
      attack: 0.035,
      type: 'bandpass',
      f0: 420 * pitchMul,
      f1: 1550 * pitchMul,
      sweep: 0.2,
      q: 2.3,
    });
  }

  /** Sword materialises: blazing plasma ignition (sub/driven thump + flaring plasma fire + soaring electromagnetic blade). */
  public playSwordFormed(): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const main = this.bus(c, v, 0.3);
    const blazeBus = this.bus(c, v, 0.38);

    const isHesman = this.version === 'hesman';
    const isParallel = !isHesman && this.summonStyle === 'parallel';
    const pitchMul = isParallel ? 0.88 : 1;

    // 1. Deep plasma energy explosion: sub boom + driven mid thump
    this.tone(c, v, main, {
      type: 'sine',
      f0: (isHesman ? 116 : 106) * pitchMul,
      f1: Math.max(26, (isHesman ? 34 : 30) * pitchMul),
      sweep: 0.58,
      t,
      dur: 0.92,
      peak: 0.27,
      attack: 0.004,
    });
    this.tone(c, v, main, {
      type: 'sine',
      f0: (isHesman ? 188 : 176) * pitchMul,
      f1: (isHesman ? 66 : 60) * pitchMul,
      sweep: 0.28,
      t,
      dur: 0.45,
      peak: 0.21,
      attack: 0.003,
      drive: true,
    });
    this.tone(c, v, main, {
      type: 'sawtooth',
      f0: 140 * pitchMul,
      f1: 54 * pitchMul,
      sweep: 0.26,
      t,
      dur: 0.34,
      peak: 0.13,
      attack: 0.004,
      cutoff0: 460,
      cutoff1: 120,
      drive: true,
    });

    // 2. Blazing plasma flare: bandpass noise sweeps from low rumble up to high blaze, then settles down
    this.noise(c, v, blazeBus, {
      t,
      dur: 0.95,
      peak: 0.78,
      holdPeak: 0.44,
      holdFrac: 0.32,
      attack: 0.035,
      type: 'bandpass',
      f0: (isHesman ? 220 : 180) * pitchMul,
      fMid: (isHesman ? 3200 : isParallel ? 2200 : 2700) * pitchMul,
      f1: (isHesman ? 380 : 290) * pitchMul,
      peakFrac: 0.16,
      q: 1.55,
      rate: rnd(0.95, 1.08),
    });
    this.noise(c, v, main, {
      t,
      dur: 0.85,
      peak: 0.52,
      attack: 0.025,
      type: 'bandpass',
      f0: 160 * pitchMul,
      fMid: 620 * pitchMul,
      f1: 190 * pitchMul,
      peakFrac: 0.22,
      q: 1.15,
    });
    this.noise(c, v, blazeBus, {
      t,
      dur: 0.042,
      peak: 0.52,
      attack: 0.001,
      type: 'highpass',
      f0: isHesman ? 3400 : 2900,
      q: 0.75,
    });
    this.sparks(c, v, blazeBus, t + 0.025, 0.18, 3, 0.28, 2500, 4400);

    // 3. Soaring electromagnetic ignition: stacked sawtooth + triangle sweeping UP through an opening lowpass
    const baseF = (isHesman ? 94 : 74) * pitchMul;
    const bladeVoices: PlasmaVoiceOpts[] = [
      { type: 'sawtooth', f0: baseF * 0.7, fMid: baseF * 2.5, f1: baseF * 1.45, peakFrac: 0.16, peak: 0.11 },
      { type: 'sawtooth', f0: baseF * 1.05, fMid: baseF * 3.6, f1: baseF * 2.02, peakFrac: 0.18, peak: 0.09 },
      { type: 'triangle', f0: baseF * 0.55, fMid: baseF * 1.9, f1: baseF * 1.02, peakFrac: 0.16, peak: 0.09 },
    ];
    if (isHesman) {
      bladeVoices.push({
        type: 'square',
        f0: 165,
        fMid: 340,
        f1: 210,
        peakFrac: 0.18,
        peak: 0.055,
      });
    }
    this.plasmaGrowl(c, v, blazeBus, {
      t: t + 0.01,
      dur: 0.98,
      attack: 0.045,
      cutoff0: 190,
      cutoffMid: isHesman ? 2900 : isParallel ? 1950 : 2500,
      cutoffPeakFrac: 0.16,
      cutoff1: isHesman ? 620 : 440,
      q: isHesman ? 3.4 : 2.8,
      drive: 'light',
      voices: bladeVoices,
    });

    if (isParallel) {
      // Heavy magnetic slide-lock thump (no metallic ring)
      [0.01, 0.07].forEach((dt, i) => {
        this.noise(c, v, main, {
          t: t + dt,
          dur: 0.06,
          peak: i === 0 ? 0.48 : 0.36,
          attack: 0.002,
          type: 'bandpass',
          f0: rnd(620, 880),
          q: 3.8,
        });
      });
    }
  }

  /** Heavy plasma slash: power 1..2 makes it louder, longer, deeper; lightsaber Doppler + plasma tear + sparks. */
  public playHeavySlash(power: number, pan: number): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const k = clamp((Number.isFinite(power) ? power : 1) - 1, 0, 1);
    const safePan = clamp(Number.isFinite(pan) ? pan : 0, -1, 1);
    const out = this.bus(c, v, 0.24 + 0.14 * k, safePan);
    const len = 0.28 + 0.24 * k;

    const isHesman = this.version === 'hesman';
    const isParallel = !isHesman && this.summonStyle === 'parallel';
    const pitchMul = isHesman ? 1.1 : isParallel ? 0.88 : 1;

    // (a) Plasma wind tear: fast bandpass noise sweep scaled by power
    this.noise(c, v, out, {
      t,
      dur: len,
      peak: 0.54 + 0.3 * k,
      attack: 0.018,
      type: 'bandpass',
      f0: (620 + 260 * k) * pitchMul * rnd(0.92, 1.08),
      fMid: (1850 + 950 * k) * pitchMul * rnd(0.92, 1.08),
      f1: (230 - 40 * k) * pitchMul,
      peakFrac: 0.18 + 0.04 * k,
      q: isHesman ? rnd(2.6, 3.4) : rnd(2.1, 3.0),
      rate: rnd(0.94, 1.12),
    });
    this.noise(c, v, out, {
      t,
      dur: len * 0.9,
      peak: 0.36 + 0.2 * k,
      attack: 0.012,
      type: 'bandpass',
      f0: (480 + 180 * k) * pitchMul,
      f1: 140,
      q: 1.35,
      rate: rnd(0.88, 1.05),
    });

    // (b) Electromagnetic growl / lightsaber Doppler: sawtooth + triangle in 90-260 Hz,
    //     fast open-close lowpass filter + light drive
    const sawF0 = clamp((155 + 35 * k) * pitchMul * rnd(0.95, 1.05), 110, 215);
    const sawFMid = clamp((210 + 42 * k) * pitchMul, 165, 258);
    const sawF1 = clamp((98 - 8 * k) * pitchMul, 90, 130);
    const triF0 = clamp(sawF0 * 0.78, 92, 180);
    const triFMid = clamp(sawFMid * 0.78, 130, 210);
    const triF1 = clamp(sawF1 * 0.92, 90, 120);

    const growlVoices: PlasmaVoiceOpts[] = [
      { type: 'sawtooth', f0: sawF0, fMid: sawFMid, f1: sawF1, peakFrac: 0.2, peak: 0.15 + 0.06 * k },
      { type: 'triangle', f0: triF0, fMid: triFMid, f1: triF1, peakFrac: 0.2, peak: 0.11 + 0.04 * k },
    ];
    if (isHesman) {
      growlVoices.push({
        type: 'square',
        f0: clamp(sawF0 * 1.15, 130, 235),
        fMid: clamp(sawFMid, 175, 258),
        f1: clamp(sawF1 * 1.12, 95, 145),
        peakFrac: 0.2,
        peak: 0.045 + 0.02 * k,
      });
    } else if (isParallel) {
      growlVoices.push({
        type: 'sawtooth',
        f0: clamp(sawF0 * 0.65, 90, 145),
        fMid: clamp(sawFMid * 0.65, 105, 170),
        f1: 90,
        peakFrac: 0.2,
        peak: 0.08 + 0.03 * k,
      });
    }
    this.plasmaGrowl(c, v, out, {
      t,
      dur: len,
      attack: 0.012,
      cutoff0: isParallel ? 240 : 280,
      cutoffMid: (isHesman ? 1650 : isParallel ? 1150 : 1450) + 500 * k,
      cutoffPeakFrac: 0.22,
      cutoff1: isParallel ? 170 : 210,
      q: isHesman ? 3.2 : 2.6 + 0.6 * k,
      drive: 'light',
      voices: growlVoices,
    });

    // (c) Very short plasma fire / electric arc snap (highpass noise)
    this.noise(c, v, out, {
      t,
      dur: 0.024 + 0.01 * k,
      peak: 0.45 + 0.15 * k,
      attack: 0.001,
      type: 'highpass',
      f0: rnd(2900, 4100) * (isHesman ? 1.12 : isParallel ? 0.9 : 1),
      q: 0.75,
    });
    if (k > 0.35) {
      this.noise(c, v, out, {
        t: t + rnd(0.035, 0.075),
        dur: 0.018,
        peak: 0.24 * k,
        attack: 0.001,
        type: 'highpass',
        f0: rnd(3400, 4800),
        q: 0.8,
      });
    }

    // (d) 80-180 Hz driven body for weight
    this.tone(c, v, out, {
      type: 'sine',
      f0: clamp((175 - 15 * k) * (isParallel ? 0.92 : 1) * rnd(0.95, 1.05), 135, 180),
      f1: 80,
      sweep: len * 0.82,
      t,
      dur: len * 0.92,
      peak: 0.22 + 0.1 * k,
      attack: 0.004,
      drive: true,
    });
  }

  /** Sword retracts, energy drains away, latch clunk at the end. */
  public playDismiss(): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const out = this.bus(c, v, 0.3);

    this.tone(c, v, out, { type: 'sawtooth', f0: 240, f1: 42, sweep: 0.4, t, dur: 0.45, peak: 0.18, attack: 0.005, cutoff0: 900, cutoff1: 120 });
    this.noise(c, v, out, { t, dur: 0.4, peak: 0.6, attack: 0.02, type: 'bandpass', f0: 2500, f1: 200, q: 2 });
    this.tone(c, v, out, { type: 'sine', f0: 800, f1: 100, t, dur: 0.55, peak: 0.07, attack: 0.01 });
    // sheathing clunk
    this.noise(c, v, out, { t: t + 0.4, dur: 0.06, peak: 0.6, attack: 0.001, type: 'bandpass', f0: rnd(1400, 1800), q: 5 });
    this.tone(c, v, out, { type: 'sine', f0: 150, f1: 60, t: t + 0.4, dur: 0.22, peak: 0.24, attack: 0.003, drive: true });
    this.metal(c, v, out, t + 0.4, rnd(260, 320), [1, 2.32, 4.1], [0.08, 0.05, 0.03], 0.35);
  }

  /** Ultimate energy ready: compact high-voltage capacitor surge (140->420 Hz lowpass saw+triangle + gentle 0.35s plasma hiss). */
  public playUltimateReady(): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const main = this.bus(c, v, 0.22);

    const isHesman = this.version === 'hesman';
    const isParallel = !isHesman && this.summonStyle === 'parallel';

    // Subtle low magnetic anchor so small speakers feel the build without booming
    this.tone(c, v, main, {
      type: 'sine',
      f0: 95,
      f1: 145,
      sweep: 0.24,
      t,
      dur: 0.28,
      peak: 0.09,
      attack: 0.02,
      drive: true,
    });

    // High-voltage capacitor charge: sawtooth + triangle through smooth lowpass sweeping 140 -> 420 Hz
    this.plasmaGrowl(c, v, main, {
      t,
      dur: 0.36,
      attack: 0.045,
      cutoff0: 260,
      cutoff1: isHesman ? 1350 : isParallel ? 1050 : 1180,
      q: 1.8,
      drive: 'light',
      voices: [
        { type: 'sawtooth', f0: 140, f1: 420, peak: 0.095 },
        { type: 'triangle', f0: 140 * 1.004, f1: 420 * 1.004, peak: 0.085 },
      ],
    });

    // Gentle 0.35s plasma wind hiss, controlled level, non-harsh
    this.noise(c, v, main, {
      t,
      dur: 0.35,
      peak: 0.24,
      attack: 0.08,
      type: 'bandpass',
      f0: 520,
      f1: isHesman ? 2100 : 1750,
      sweep: 0.32,
      q: 2.0,
    });
  }

  /** Ultimate vertical slash: extreme plasma space tear (sub boom + 80-200 Hz drive + stacked electromagnetic sawtooth roar + long plasma blaze + high-voltage arcs). */
  public playUltimateSlash(pan = 0): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const safePan = clamp(Number.isFinite(pan) ? pan : 0, -1, 1);
    const isHesman = this.version === 'hesman';
    const pitchMul = isHesman ? 1.12 : this.summonStyle === 'parallel' ? 0.88 : 1;

    const main = this.bus(c, v, 0.44, safePan);
    const tailBus = this.bus(c, v, 0.56, safePan);

    // 1. Sub boom + 80-200 Hz driven heavy impact
    this.ultimateImpact(c, v, main, t, 1.0);

    // 2. Multi-layer electromagnetic sawtooth roar (resonant lowpass + heavy drive)
    this.plasmaGrowl(c, v, tailBus, {
      t,
      dur: 0.92,
      attack: 0.01,
      cutoff0: 420,
      cutoffMid: isHesman ? 2900 : 2500,
      cutoffPeakFrac: 0.09,
      cutoff1: 165,
      q: 3.1,
      drive: 'heavy',
      voices: [
        { type: 'sawtooth', f0: 235 * pitchMul, fMid: 340 * pitchMul, f1: 72 * pitchMul, peakFrac: 0.09, peak: 0.085 },
        { type: 'sawtooth', f0: 242 * pitchMul, fMid: 350 * pitchMul, f1: 74 * pitchMul, peakFrac: 0.09, peak: 0.075 },
        { type: 'sawtooth', f0: 125 * pitchMul, fMid: 175 * pitchMul, f1: 56 * pitchMul, peakFrac: 0.09, peak: 0.09 },
        { type: 'triangle', f0: 175 * pitchMul, fMid: 245 * pitchMul, f1: 64 * pitchMul, peakFrac: 0.09, peak: 0.065 },
      ],
    });

    // 3. Long plasma fire & space-tearing wind
    this.noise(c, v, tailBus, {
      t,
      dur: 1.05,
      peak: 0.82,
      holdPeak: 0.42,
      holdFrac: 0.3,
      attack: 0.014,
      type: 'bandpass',
      f0: 360 * pitchMul,
      fMid: 3600 * pitchMul,
      f1: 160,
      peakFrac: 0.09,
      q: 2.0,
      rate: rnd(0.94, 1.08),
    });
    this.noise(c, v, tailBus, {
      t,
      dur: 0.95,
      peak: 0.62,
      attack: 0.015,
      type: 'bandpass',
      f0: 3400 * pitchMul,
      f1: 210,
      sweep: 0.85,
      q: 2.2,
      rate: rnd(0.92, 1.06),
    });
    this.noise(c, v, main, {
      t,
      dur: 0.85,
      peak: 0.54,
      attack: 0.018,
      type: 'bandpass',
      f0: 520,
      f1: 125,
      sweep: 0.72,
      q: 1.3,
    });

    // 4. High-voltage plasma arcs
    this.noise(c, v, tailBus, { t, dur: 0.048, peak: 0.66, attack: 0.001, type: 'highpass', f0: 3300, q: 0.75 });
    this.sparks(c, v, tailBus, t + 0.045, 0.42, 6, 0.4, 2700, 5400);
  }

  /** Ultimate horizontal plasma sweep: stereo-panning extreme plasma wave (sub + 80-200 Hz drive + stacked electromagnetic Doppler roar + long plasma wind/fire + high-voltage arcs). */
  public playUltimateHorizontal(pan = 0): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const safePan = clamp(Number.isFinite(pan) ? pan : 0, -1, 1);
    const isHesman = this.version === 'hesman';
    const pitchMul = isHesman ? 1.12 : this.summonStyle === 'parallel' ? 0.88 : 1;

    const main = this.bus(c, v, 0.42, safePan);

    // Stereo sweep bus for the horizontal wave crossing the screen
    const sweepBus = v.add(c.createGain());
    sweepBus.gain.value = 1;
    let sweepTail: AudioNode = sweepBus;
    if (typeof c.createStereoPanner === 'function') {
      const sp = v.add(c.createStereoPanner());
      const dir = safePan > 0.1 ? -1 : 1;
      sp.pan.setValueAtTime(-0.85 * dir, t);
      sp.pan.linearRampToValueAtTime(0.85 * dir, t + 0.85);
      sweepBus.connect(sp);
      sweepTail = sp;
    }
    if (this.masterGain) sweepTail.connect(this.masterGain);
    if (this.reverbIn) {
      const send = v.add(c.createGain());
      send.gain.value = 0.54;
      sweepTail.connect(send);
      send.connect(this.reverbIn);
    }

    // 1. Sub boom + 80-200 Hz driven heavy anchor
    this.ultimateImpact(c, v, main, t, 1.08);

    // 2. Multi-layer electromagnetic Doppler roar (rises into center pass, then recedes)
    this.plasmaGrowl(c, v, sweepBus, {
      t,
      dur: 1.04,
      attack: 0.12,
      cutoff0: 540,
      cutoffMid: isHesman ? 3100 : 2700,
      cutoffPeakFrac: 0.22,
      cutoff1: 210,
      q: 3.0,
      drive: 'heavy',
      voices: [
        { type: 'sawtooth', f0: 175 * pitchMul, fMid: 375 * pitchMul, f1: 82 * pitchMul, peakFrac: 0.22, peak: 0.085 },
        { type: 'sawtooth', f0: 180 * pitchMul, fMid: 386 * pitchMul, f1: 84 * pitchMul, peakFrac: 0.22, peak: 0.075 },
        { type: 'sawtooth', f0: 102 * pitchMul, fMid: 205 * pitchMul, f1: 58 * pitchMul, peakFrac: 0.22, peak: 0.09 },
        { type: 'triangle', f0: 138 * pitchMul, fMid: 280 * pitchMul, f1: 70 * pitchMul, peakFrac: 0.22, peak: 0.065 },
      ],
    });

    // 3. Long Doppler plasma wind hiss + blazing flame trail
    this.noise(c, v, sweepBus, {
      t,
      dur: 1.08,
      peak: 0.82,
      holdPeak: 0.52,
      holdFrac: 0.34,
      attack: 0.15,
      type: 'bandpass',
      f0: 460 * pitchMul,
      fMid: 3700 * pitchMul,
      f1: 200 * pitchMul,
      peakFrac: 0.23,
      q: 3.8,
      rate: rnd(0.95, 1.08),
    });
    this.noise(c, v, sweepBus, {
      t,
      dur: 1.18,
      peak: 0.62,
      attack: 0.04,
      type: 'bandpass',
      f0: 2600 * pitchMul,
      f1: 170,
      sweep: 1.05,
      q: 1.9,
      rate: rnd(0.92, 1.08),
    });
    this.noise(c, v, sweepBus, {
      t,
      dur: 1.02,
      peak: 0.48,
      attack: 0.03,
      type: 'bandpass',
      f0: 540,
      f1: 140,
      sweep: 0.9,
      q: 1.2,
    });

    // 4. High-voltage electric arcs along the sweep
    this.noise(c, v, sweepBus, { t, dur: 0.048, peak: 0.58, attack: 0.001, type: 'highpass', f0: 3200, q: 0.75 });
    this.sparks(c, v, sweepBus, t + 0.08, 0.58, 5, 0.36, 2500, 5000);
  }

  /** Ultimate cross slash: two rapid intersecting plasma slashes (t, t+90ms) + extreme center plasma space-tear detonation. */
  public playUltimateCross(): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const isHesman = this.version === 'hesman';
    const pitchMul = isHesman ? 1.1 : this.summonStyle === 'parallel' ? 0.88 : 1;

    // 1. Two rapid intersecting plasma slashes (left -> right across center)
    [0, 0.09].forEach((dt, idx) => {
      const st = t + dt;
      const pan = idx === 0 ? -0.45 : 0.45;
      const shift = idx === 0 ? 1 : 1.08;
      const slashBus = this.bus(c, v, 0.28, pan);

      this.noise(c, v, slashBus, { t: st, dur: 0.028, peak: 0.55, attack: 0.001, type: 'highpass', f0: 3100 * shift, q: 0.75 });
      this.noise(c, v, slashBus, {
        t: st,
        dur: 0.16,
        peak: 0.64,
        attack: 0.008,
        type: 'bandpass',
        f0: 780 * shift * pitchMul,
        fMid: 2500 * shift * pitchMul,
        f1: 360 * pitchMul,
        peakFrac: 0.2,
        q: 2.7,
      });
      this.plasmaGrowl(c, v, slashBus, {
        t: st,
        dur: 0.17,
        attack: 0.006,
        cutoff0: 340,
        cutoffMid: 1850 * shift,
        cutoffPeakFrac: 0.2,
        cutoff1: 240,
        q: 2.6,
        drive: 'light',
        voices: [
          { type: 'sawtooth', f0: 175 * shift * pitchMul, fMid: 245 * shift * pitchMul, f1: 105 * pitchMul, peakFrac: 0.2, peak: 0.13 },
          { type: 'triangle', f0: 135 * shift * pitchMul, fMid: 185 * shift * pitchMul, f1: 92 * pitchMul, peakFrac: 0.2, peak: 0.09 },
        ],
      });
      this.tone(c, v, slashBus, {
        type: 'sine',
        f0: 175 * shift,
        f1: 80,
        sweep: 0.13,
        t: st,
        dur: 0.15,
        peak: 0.2,
        attack: 0.002,
        drive: true,
      });
    });

    // 2. Massive center plasma space-tear detonation right after the X-intersection
    const tBlast = t + 0.18;
    const centerMain = this.bus(c, v, 0.46, 0);
    const centerTail = this.bus(c, v, 0.6, 0);

    // Sub boom + 80-200 Hz driven weight
    this.ultimateImpact(c, v, centerMain, tBlast, 1.15);

    // Multi-layer electromagnetic sawtooth roar & sustained plasma rift rumble
    const blastVoices: PlasmaVoiceOpts[] = [
      { type: 'sawtooth', f0: 215 * pitchMul, fMid: 325 * pitchMul, f1: 68 * pitchMul, peakFrac: 0.08, peak: 0.09 },
      { type: 'sawtooth', f0: 222 * pitchMul, fMid: 334 * pitchMul, f1: 70 * pitchMul, peakFrac: 0.08, peak: 0.08 },
      { type: 'sawtooth', f0: 112 * pitchMul, fMid: 168 * pitchMul, f1: 52 * pitchMul, peakFrac: 0.08, peak: 0.095 },
      { type: 'triangle', f0: 162 * pitchMul, fMid: 235 * pitchMul, f1: 60 * pitchMul, peakFrac: 0.08, peak: 0.07 },
    ];
    if (isHesman) {
      blastVoices.push({ type: 'square', f0: 145, fMid: 220, f1: 76, peakFrac: 0.08, peak: 0.045 });
    }
    this.plasmaGrowl(c, v, centerTail, {
      t: tBlast,
      dur: 1.32,
      attack: 0.015,
      cutoff0: 480,
      cutoffMid: isHesman ? 3100 : 2700,
      cutoffPeakFrac: 0.08,
      cutoff1: 150,
      q: 3.0,
      drive: 'heavy',
      voices: blastVoices,
    });

    // Long plasma fire & space-tearing wind
    this.noise(c, v, centerMain, {
      t: tBlast,
      dur: 1.35,
      peak: 0.82,
      attack: 0.015,
      type: 'lowpass',
      f0: 2700,
      f1: 145,
      sweep: 1.08,
      q: 1.25,
    });
    this.noise(c, v, centerTail, {
      t: tBlast,
      dur: 1.22,
      peak: 0.72,
      holdPeak: 0.36,
      holdFrac: 0.32,
      attack: 0.012,
      type: 'bandpass',
      f0: 420 * pitchMul,
      fMid: 3800 * pitchMul,
      f1: 190,
      peakFrac: 0.09,
      q: 2.1,
      rate: rnd(0.94, 1.06),
    });

    // High-voltage arc blast & scattered electric discharges
    this.noise(c, v, centerTail, { t: tBlast, dur: 0.055, peak: 0.68, attack: 0.001, type: 'highpass', f0: 3400, q: 0.75 });
    this.sparks(c, v, centerTail, tBlast + 0.05, 0.68, 6, 0.42, 2600, 5600);
  }

  /** Robeast armor/energy cleave hit; pitch and excitement climb with combo (clamped at 8). */
  public playTargetHit(combo = 1, pan = 0): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const step = clamp(Number.isFinite(combo) ? combo : 1, 1, 8) - 1;
    const excitement = step / 7;
    const pitchScale = Math.pow(2, step / 8); // 1.0x at combo 1 -> ~1.83x at combo 8
    const safePan = clamp(Number.isFinite(pan) ? pan : 0, -1, 1);
    const out = this.bus(c, v, 0.28 + 0.14 * excitement, safePan);

    // 80-200 Hz driven armor impact thump
    this.tone(c, v, out, {
      type: 'sine',
      f0: 175 * (1 + 0.25 * excitement) * rnd(0.96, 1.04),
      f1: 58,
      sweep: 0.14,
      t,
      dur: 0.18,
      peak: 0.24,
      attack: 0.002,
      drive: true,
    });

    // Metallic armor shear & shatter
    const armorBase = 620 * pitchScale * rnd(0.97, 1.03);
    this.metal(c, v, out, t, armorBase, [1, 1.62, 2.74, 4.18], [0.09, 0.075, 0.055, 0.035], 0.36 + 0.14 * excitement, 0.008);

    // Energy shield crack & plasma slice
    this.noise(c, v, out, { t, dur: 0.045, peak: 0.72, attack: 0.001, type: 'highpass', f0: 2400 * (1 + 0.45 * excitement), q: 0.8 });
    this.noise(c, v, out, {
      t: t + 0.01,
      dur: 0.19,
      peak: 0.55,
      attack: 0.004,
      type: 'bandpass',
      f0: 2800 * pitchScale,
      f1: 650 * pitchScale,
      sweep: 0.16,
      q: 2.5,
      rate: clamp(0.95 + 0.25 * excitement, 0.8, 1.4),
    });
    this.tone(c, v, out, {
      type: 'sawtooth',
      f0: 520 * pitchScale,
      f1: 180 * pitchScale,
      sweep: 0.12,
      t,
      dur: 0.16,
      peak: 0.12,
      attack: 0.002,
      cutoff0: 2800 + 1600 * excitement,
      cutoff1: 500,
    });

    // Ascending combo feedback ping
    this.tone(c, v, out, {
      type: 'triangle',
      f0: 440 * pitchScale,
      f1: 660 * pitchScale,
      sweep: 0.045,
      t: t + 0.015,
      dur: 0.28 + 0.12 * excitement,
      peak: 0.1 + 0.05 * excitement,
      attack: 0.003,
    });
    if (excitement > 0.4) {
      this.tone(c, v, out, { type: 'sine', f0: 880 * pitchScale, t: t + 0.02, dur: 0.24, peak: 0.06 * excitement, attack: 0.003 });
    }

    // Armor shrapnel debris
    [0.04, 0.085].forEach((dt, i) => {
      this.noise(c, v, out, {
        t: t + dt,
        dur: 0.035,
        peak: 0.35 - i * 0.1,
        attack: 0.001,
        type: 'bandpass',
        f0: rnd(3200, 5600) * Math.min(pitchScale, 1.4),
        q: 3.2,
      });
    });
  }

  /** Epic Robeast Boss Core finisher: 2-stage explosion + crystal/metal shatter + short victory chord. */
  public playBossBreak(): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const main = this.bus(c, v, 0.48);
    const fxBus = this.bus(c, v, 0.72);

    // Layer 1: initial core breach
    this.tone(c, v, main, { type: 'sine', f0: 115, f1: 30, sweep: 0.55, t, dur: 0.85, peak: 0.28, attack: 0.003 });
    this.tone(c, v, main, { type: 'sine', f0: 185, f1: 60, sweep: 0.28, t, dur: 0.42, peak: 0.22, attack: 0.002, drive: true });
    this.noise(c, v, main, { t, dur: 0.45, peak: 0.72, attack: 0.004, type: 'bandpass', f0: 1400, f1: 180, sweep: 0.4, q: 1.4 });

    // Layer 2: secondary massive core detonation (+170 ms)
    const t2 = t + 0.17;
    this.tone(c, v, main, { type: 'sine', f0: 95, f1: 24, sweep: 0.8, t: t2, dur: 1.35, peak: 0.32, attack: 0.005 });
    this.tone(c, v, main, { type: 'sine', f0: 165, f1: 50, sweep: 0.45, t: t2, dur: 0.75, peak: 0.24, attack: 0.004, drive: true });
    this.tone(c, v, main, { type: 'sawtooth', f0: 130, f1: 40, sweep: 0.7, t: t2, dur: 0.9, peak: 0.14, attack: 0.01, cutoff0: 650, cutoff1: 120, drive: true });
    this.noise(c, v, main, { t: t2, dur: 1.25, peak: 0.85, attack: 0.025, type: 'lowpass', f0: 2600, f1: 160, sweep: 1.05, q: 1.2 });

    // Crystal core & metallic shell shatter
    this.metal(c, v, fxBus, t + 0.02, rnd(1550, 1750), [1, 1.53, 2.38, 3.61, 5.12], [0.065, 0.055, 0.045, 0.03, 0.02], 0.95, 0.012);
    this.metal(c, v, fxBus, t + 0.18, rnd(620, 740), [1, 2.15, 3.42, 5.4], [0.07, 0.055, 0.04, 0.022], 1.1, 0.015);
    for (let i = 0; i < 5; i++) {
      const dt = 0.05 + i * 0.08 + rnd(0, 0.03);
      const shardFreq = rnd(2200, 4200);
      this.tone(c, v, fxBus, { type: 'sine', f0: shardFreq, f1: shardFreq * 0.92, t: t + dt, dur: 0.22 + rnd(0, 0.15), peak: 0.045 - i * 0.005, attack: 0.001 });
      this.noise(c, v, fxBus, { t: t + dt, dur: 0.035, peak: 0.36 - i * 0.04, attack: 0.001, type: 'highpass', f0: rnd(3800, 6200), q: 0.8 });
    }

    // Short heroic victory chord
    const pickup = this.version === 'hesman' ? [392.0, 587.33] : [329.63, 493.88];
    const victory = this.version === 'hesman' ? [261.63, 523.25, 659.25, 783.99, 1046.5] : [220, 440, 554.37, 659.25, 880];
    const chordLp = v.add(c.createBiquadFilter());
    chordLp.type = 'lowpass';
    chordLp.frequency.setValueAtTime(3000, t + 0.24);
    chordLp.frequency.exponentialRampToValueAtTime(1200, t + 1.15);
    chordLp.connect(main);

    pickup.forEach((f, i) => {
      this.tone(c, v, chordLp, { type: i === 0 ? 'sawtooth' : 'triangle', f0: f, t: t + 0.24, dur: 0.13, peak: 0.055 / (i * 0.3 + 1), attack: 0.01 });
    });
    victory.forEach((f, i) => {
      this.tone(c, v, chordLp, {
        type: i % 2 === 0 ? 'sawtooth' : 'triangle',
        f0: f * 0.99,
        f1: f,
        sweep: 0.04,
        t: t + 0.35,
        dur: 0.78,
        peak: 0.065 / (i * 0.28 + 1),
        attack: 0.025,
      });
    });
  }

  /** Clean electronic countdown beep for photo mode; final tick is higher and slightly longer. */
  public playCountdownBeep(final = false): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const out = this.bus(c, v, final ? 0.18 : 0.1);
    const f = final ? 1320 : 880;
    const dur = final ? 0.24 : 0.095;

    this.tone(c, v, out, { type: 'sine', f0: f, t, dur, peak: final ? 0.25 : 0.21, attack: 0.003 });
    this.tone(c, v, out, { type: 'triangle', f0: f * 2, t, dur: dur * 0.72, peak: final ? 0.06 : 0.05, attack: 0.003 });
    if (final) {
      this.tone(c, v, out, { type: 'sine', f0: f * 0.5, t, dur: dur * 0.8, peak: 0.08, attack: 0.004 });
    }
    this.noise(c, v, out, { t, dur: 0.009, peak: final ? 0.1 : 0.08, attack: 0.001, type: 'highpass', f0: final ? 4800 : 4200, q: 0.7 });
  }

  /** Mechanical camera shutter: crisp click transient + 35 ms curtain noise + return snap. */
  public playShutter(): void {
    const c = this.begin();
    if (!c) return;
    const v = new Voice();
    const t = c.currentTime + LOOKAHEAD;
    const out = this.bus(c, v, 0.08);

    // Crisp shutter click
    this.noise(c, v, out, { t, dur: 0.012, peak: 0.55, attack: 0.001, type: 'highpass', f0: 3600, q: 0.7 });
    this.tone(c, v, out, { type: 'sine', f0: 260, f1: 85, t, dur: 0.028, peak: 0.22, attack: 0.001, drive: true });
    this.metal(c, v, out, t, rnd(2050, 2250), [1, 2.18, 3.6], [0.09, 0.06, 0.035], 0.026, 0.005);

    // 35 ms mechanical curtain noise
    this.noise(c, v, out, { t: t + 0.003, dur: 0.035, peak: 0.72, attack: 0.001, type: 'bandpass', f0: 2200, f1: 1400, q: 1.4 });

    // Second curtain release snap
    this.noise(c, v, out, { t: t + 0.032, dur: 0.014, peak: 0.36, attack: 0.001, type: 'highpass', f0: 3000, q: 0.7 });
    this.tone(c, v, out, { type: 'sine', f0: 210, f1: 75, t: t + 0.032, dur: 0.022, peak: 0.14, attack: 0.001 });
  }

  /** Output tapped after the compressor, for recording. */
  public getRecordingStream(): MediaStream | null {
    if (!this.isInitialized || !this.ctx || !this.compressor) return null;
    if (!this.recDest) {
      try {
        this.recDest = this.ctx.createMediaStreamDestination();
        this.compressor.connect(this.recDest);
      } catch {
        this.recDest = null;
        return null;
      }
    }
    return this.recDest.stream;
  }
}
