const MUTE_STORAGE_KEY = 'calibrate:muted';

export class MetrologySynth {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted: boolean = false;
  private lastDetentAt = 0;

  constructor() {
    this.muted = this.readMutedPreference();
  }

  private readMutedPreference(): boolean {
    try {
      if (typeof window === 'undefined' || !window.localStorage) {
        return false;
      }
      return window.localStorage.getItem(MUTE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  private writeMutedPreference(muted: boolean): void {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(MUTE_STORAGE_KEY, muted ? '1' : '0');
      }
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.writeMutedPreference(muted);
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    if (!this.muted) {
      this.detent(1.15);
    }
    return this.muted;
  }

  private ensureContext(): AudioContext | null {
    if (this.muted) {
      return null;
    }
    if (typeof window === 'undefined') {
      return null;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) {
      return null;
    }

    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }

    if (!this.noiseBuffer && this.ctx) {
      const sampleRate = this.ctx.sampleRate;
      const length = Math.max(1, Math.floor(sampleRate * 0.04)); // 40ms reusable NES-style noise burst
      const buffer = this.ctx.createBuffer(1, length, sampleRate);
      const data = buffer.getChannelData(0);
      // Deterministic LFSR-like quantized stepped noise for authentic 8-bit crunch
      let seed = 0x9e3779b9;
      let held = 0;
      for (let i = 0; i < length; i++) {
        if (i % 4 === 0) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          held = (seed & 1) ? 0.9 : -0.9;
        }
        const env = Math.exp(-i / (sampleRate * 0.008));
        data[i] = held * env;
      }
      this.noiseBuffer = buffer;
    }

    return this.ctx;
  }

  private playTone(
    ctx: AudioContext,
    type: OscillatorType,
    freqStart: number,
    freqEnd: number | null,
    startTime: number,
    duration: number,
    peakGain: number,
    filterHz = 5200,
  ): void {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, startTime);
    if (freqEnd !== null && freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(20, freqEnd),
        startTime + duration,
      );
    }

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(filterHz, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.004, duration * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.008);
  }

  /**
   * Crisp 8-bit/16-bit square + triangle arcade blip/click during dial/slider/reticle motion.
   * Throttled to ~28ms so rapid sweeps feel snappy and tactile.
   */
  public detent(pitchFactor = 1.0): void {
    const nowMs =
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowMs - this.lastDetentAt < 28) {
      return;
    }
    this.lastDetentAt = nowMs;

    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }

    const now = ctx.currentTime;
    const clampedPitch = Math.max(0.65, Math.min(1.65, pitchFactor));

    // Crisp square micro-blip
    this.playTone(
      ctx,
      'square',
      1180 * clampedPitch,
      740 * clampedPitch,
      now,
      0.014,
      0.038,
      3600,
    );
    // Warm triangle body punch
    this.playTone(
      ctx,
      'triangle',
      590 * clampedPitch,
      360 * clampedPitch,
      now,
      0.016,
      0.045,
      2800,
    );
  }

  /**
   * Punchy retro arcade coin-lock double-tone chime on lock-in / confirm / STOP.
   */
  public latch(): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }

    const now = ctx.currentTime;

    // Classic arcade B5 -> E6 double-tone coin/lock chime
    this.playTone(ctx, 'square', 987.77, 987.77, now, 0.058, 0.06, 4600);
    this.playTone(ctx, 'triangle', 493.88, 493.88, now, 0.058, 0.055, 3200);

    const t2 = now + 0.054;
    this.playTone(ctx, 'square', 1318.51, 1318.51, t2, 0.145, 0.065, 5200);
    this.playTone(ctx, 'triangle', 659.25, 659.25, t2, 0.15, 0.06, 3600);

    // Subtle crisp 8-bit click transient at strike
    if (this.noiseBuffer) {
      const click = ctx.createBufferSource();
      click.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(1800, now);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.05, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.012);
      click.connect(hp);
      hp.connect(gain);
      gain.connect(ctx.destination);
      click.start(now);
      click.stop(now + 0.016);
    }
  }

  /**
   * Retro arcade downward sweep zap when Chrono blind shutter slams or Aperture blades shut.
   */
  public shutterClose(): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }

    const now = ctx.currentTime;

    // Classic arcade laser/shutter downward sweep zap
    this.playTone(ctx, 'square', 840, 175, now, 0.115, 0.058, 3400);
    this.playTone(ctx, 'triangle', 420, 110, now + 0.008, 0.12, 0.065, 2200);

    // Crunchy 8-bit mechanical door slam noise burst
    if (this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(1400, now);
      filter.frequency.exponentialRampToValueAtTime(340, now + 0.04);
      filter.Q.setValueAtTime(1.8, now);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.09, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      noise.start(now);
      noise.stop(now + 0.04);
    }
  }

  /**
   * Crisp retro arcade metronome pulse for Chrono's 0.00s, 0.50s, and 1.00s cadence beats.
   * Step 0 = START emerald beat, Step 1 = 0.50s cyan beat, Step 2 = higher-pitch gold blind-shutter cue.
   */
  public beatTick(step: 0 | 1 | 2): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }

    const now = ctx.currentTime;
    const freqMap: Record<0 | 1 | 2, number> = {
      0: 523.25, // C5
      1: 659.25, // E5
      2: 1046.5, // C6 (bright octave accent for 1.00s cadence lock)
    };
    const freq = freqMap[step];
    const dur = step === 2 ? 0.075 : 0.048;

    this.playTone(ctx, 'square', freq, freq * 0.992, now, dur, step === 2 ? 0.068 : 0.056, 4800);
    this.playTone(ctx, 'triangle', freq * 0.5, freq * 0.5, now, dur + 0.01, 0.06, 2600);
  }

  /**
   * Reveal sound: happy 8-bit rising ding on good/tight result,
   * or classic playful retro wah-wah low downward tone on miss.
   */
  public balanceChime(good: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }

    const now = ctx.currentTime;
    if (good) {
      // Bright 8-bit power-up ding triad (C6 -> E6 -> G6)
      const notes = [1046.5, 1318.51, 1567.98];
      notes.forEach((freq, idx) => {
        const start = now + idx * 0.048;
        const dur = idx === notes.length - 1 ? 0.22 : 0.075;
        this.playTone(ctx, 'square', freq, freq, start, dur, 0.052, 5200);
        this.playTone(ctx, 'triangle', freq * 0.5, freq * 0.5, start, dur, 0.05, 3400);
      });
    } else {
      // Classic playful retro 2-note wah-wah low downward tone (Eb4 -> C4 droop)
      this.playTone(ctx, 'square', 311.13, 293.66, now, 0.11, 0.042, 1450);
      this.playTone(ctx, 'triangle', 155.56, 146.83, now, 0.11, 0.05, 1200);

      const t2 = now + 0.115;
      this.playTone(ctx, 'square', 277.18, 220.0, t2, 0.19, 0.04, 1200);
      this.playTone(ctx, 'triangle', 138.59, 110.0, t2, 0.2, 0.05, 1000);
    }
  }

  /**
   * Classic rising 3-note (or 4-note high-score) square/triangle chiptune arcade fanfare!
   */
  public arcadeFanfare(isHighScore: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx) {
      return;
    }

    const now = ctx.currentTime;
    const notes = isHighScore
      ? [
          { f: 523.25, t: 0.0, d: 0.085 }, // C5
          { f: 659.25, t: 0.08, d: 0.085 }, // E5
          { f: 783.99, t: 0.16, d: 0.095 }, // G5
          { f: 1046.5, t: 0.25, d: 0.34 }, // C6
        ]
      : [
          { f: 523.25, t: 0.0, d: 0.085 }, // C5
          { f: 659.25, t: 0.085, d: 0.085 }, // E5
          { f: 783.99, t: 0.17, d: 0.26 }, // G5
        ];

    for (const note of notes) {
      const start = now + note.t;
      this.playTone(ctx, 'square', note.f, note.f, start, note.d, 0.058, 5400);
      this.playTone(ctx, 'triangle', note.f * 0.5, note.f * 0.5, start, note.d + 0.02, 0.06, 3200);
    }
  }
}

export const synth = new MetrologySynth();
