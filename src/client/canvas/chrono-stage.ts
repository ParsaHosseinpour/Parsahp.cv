import type {
  AnyRawRoundInput,
  AnyRoundSpec,
  ChronoGhost,
  ChronoRawInput,
  ChronoResultDetails,
  ChronoRoundSpec,
  RoundRevealPayload,
} from '../../shared';
import { synth } from '../audio/synth';
import {
  CANVAS_PALETTE,
  clamp,
  drawMachinedScrew,
  drawOpticalStageBackdrop,
  drawRoundedRectPath,
  easeOutCubic,
  FONT_MONO,
  FONT_PIXEL,
  FONT_SANS,
  prefersReducedMotion,
  px,
  syncCanvasSize,
} from './types';
import type { CanvasMetrics, StageCallbacks, StageController } from './types';

const REVEAL_DURATION_MS = 480;
const DOUBLE_TAP_GUARD_MS = 200;
const MAX_RUN_MS = 25_000;
const SHUTTER_SLAM_MS = 110;
const BEAT_PULSE_MS = 340;
const BTN_SMASH_MS = 110;

type ChronoPhase = 'idle' | 'running' | 'submitted' | 'revealed';

export class ChronoStage implements StageController {
  public readonly roundIdx = 3 as const;

  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private callbacks: StageCallbacks | null = null;
  private metrics: CanvasMetrics = { width: 1, height: 1, dpr: 1, cx: 0.5, cy: 0.5 };

  private spec: ChronoRoundSpec | null = null;
  private reveal: RoundRevealPayload | null = null;

  private phase: ChronoPhase = 'idle';
  private startTimeMs: number | null = null;
  private elapsedMs = 0;
  private beatStepReached = -1; // -1 none, 0 = 0.00s, 1 = 0.50s, 2 = 1.00s
  private beatPulseAt: [number, number, number] = [-9999, -9999, -9999];
  private shutterTriggered = false;
  private shutterCloseAnimStart: number | null = null;
  private btnSmashStartMs: number | null = null;
  private startedNotified = false;

  private rafId: number | null = null;
  private revealStartMs: number | null = null;
  private revealProgress = 1;

  public mount(canvas: HTMLCanvasElement, callbacks: StageCallbacks): void {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.callbacks = callbacks;

    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'pointer';
    canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('keydown', this.onKeyDown);

    this.resize();
  }

  public setRound(
    spec: AnyRoundSpec,
    existingResult?: RoundRevealPayload | null,
  ): void {
    if (spec.roundIdx !== 3) return;
    this.spec = spec;
    this.reveal = null;
    this.phase = 'idle';
    this.startTimeMs = null;
    this.elapsedMs = 0;
    this.beatStepReached = -1;
    this.beatPulseAt = [-9999, -9999, -9999];
    this.shutterTriggered = false;
    this.shutterCloseAnimStart = null;
    this.btnSmashStartMs = null;
    this.startedNotified = false;
    this.cancelAnim();

    if (existingResult) {
      this.reveal = existingResult;
      this.phase = 'revealed';
      if (existingResult.details.kind === 'chrono') {
        this.elapsedMs = existingResult.details.actualMs;
      }
      this.revealProgress = 1;
      this.revealStartMs = null;
      this.emitDraftState();
      this.render();
      return;
    }

    // Notify round start on mount so server anti-cheat records started_at cleanly
    this.startedNotified = true;
    this.callbacks?.onRoundStart();

    this.revealProgress = 0;
    this.emitDraftState();
    this.render();
  }

  public setReveal(revealData: RoundRevealPayload): void {
    this.reveal = revealData;
    this.phase = 'revealed';
    if (revealData.details.kind === 'chrono') {
      this.elapsedMs = revealData.details.actualMs;
    }
    this.startTimeMs = null;
    this.revealStartMs = performance.now();
    this.revealProgress = 0;

    synth.balanceChime(revealData.errorVal <= 2.5);
    this.emitDraftState();
    if (prefersReducedMotion()) {
      this.revealProgress = 1;
      this.revealStartMs = null;
      this.render();
      return;
    }
    this.startAnimLoop();
  }

  public confirmDraft(): AnyRawRoundInput | null {
    // Chrono locks immediately on Tap 2 (STOP).
    return null;
  }

  public clearDraft(): void {
    if (this.reveal || this.phase === 'submitted') return;
    this.phase = 'idle';
    this.startTimeMs = null;
    this.elapsedMs = 0;
    this.beatStepReached = -1;
    this.beatPulseAt = [-9999, -9999, -9999];
    this.shutterTriggered = false;
    this.shutterCloseAnimStart = null;
    this.btnSmashStartMs = null;
    this.cancelAnim();
    this.emitDraftState();
    this.render();
  }

  public resize(): void {
    if (!this.canvas) return;
    this.metrics = syncCanvasSize(this.canvas);
    this.render();
  }

  public destroy(): void {
    this.cancelAnim();
    if (this.canvas) {
      this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    }
    window.removeEventListener('keydown', this.onKeyDown);
    this.canvas = null;
    this.ctx = null;
    this.callbacks = null;
  }

  private getCadenceMs(): number {
    return this.spec?.cadenceWindowMs && this.spec.cadenceWindowMs > 0
      ? this.spec.cadenceWindowMs
      : 1000;
  }

  private emitDraftState(): void {
    if (!this.callbacks) return;
    if (this.phase === 'revealed') {
      this.callbacks.onDraftState({
        hasDraft: true,
        canConfirm: false,
        phase: 'revealed',
      });
      return;
    }

    if (this.phase === 'submitted') {
      this.callbacks.onDraftState({
        hasDraft: true,
        canConfirm: false,
        liveReadout: 'LOCKED',
        phase: 'submitted',
      });
      return;
    }

    if (this.phase === 'running') {
      this.callbacks.onDraftState({
        hasDraft: true,
        canConfirm: false,
        liveReadout: this.shutterTriggered ? 'BLIND RUN' : 'RUNNING',
        phase: 'running',
      });
      return;
    }

    this.callbacks.onDraftState({
      hasDraft: false,
      canConfirm: false,
      liveReadout: 'READY',
      phase: 'idle',
    });
  }

  private startStopwatch(strikeNow: number): void {
    if (!this.spec || this.phase !== 'idle') return;
    if (!this.startedNotified) {
      this.startedNotified = true;
      this.callbacks?.onRoundStart();
    }

    this.phase = 'running';
    this.startTimeMs = strikeNow;
    this.elapsedMs = 0;
    this.beatStepReached = 0;
    this.beatPulseAt = [strikeNow, -9999, -9999];
    this.shutterTriggered = false;
    this.shutterCloseAnimStart = null;
    this.btnSmashStartMs = strikeNow;

    synth.beatTick(0);
    this.emitDraftState();
    this.startAnimLoop();
  }

  private stopStopwatch(strikeNow: number): void {
    if (!this.spec || this.phase !== 'running' || this.startTimeMs === null) {
      return;
    }

    const rawElapsed = strikeNow - this.startTimeMs;
    // Slight 200ms accidental double-tap guard so player can't misfire instantly on start
    if (rawElapsed < DOUBLE_TAP_GUARD_MS) {
      return;
    }

    const durationMs = Math.round(clamp(rawElapsed, DOUBLE_TAP_GUARD_MS, MAX_RUN_MS));
    this.elapsedMs = durationMs;
    this.startTimeMs = null;
    this.phase = 'submitted';
    this.btnSmashStartMs = strikeNow;

    synth.latch();
    this.emitDraftState();
    this.startAnimLoop();

    const payload: ChronoRawInput = { durationMs };
    this.callbacks?.onSubmit(payload);
  }

  private handleStrike(): void {
    const now = performance.now();
    if (this.phase === 'idle') {
      this.startStopwatch(now);
    } else if (this.phase === 'running') {
      this.stopStopwatch(now);
    }
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.canvas || !this.spec) return;
    if (this.phase !== 'idle' && this.phase !== 'running') return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    e.preventDefault();
    this.handleStrike();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.code !== 'Space' && e.code !== 'Enter') return;
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLButtonElement ||
      e.target instanceof HTMLAnchorElement
    ) {
      return;
    }
    if (!this.spec || (this.phase !== 'idle' && this.phase !== 'running')) {
      return;
    }

    e.preventDefault();
    if (e.repeat) return;
    this.handleStrike();
  };

  private startAnimLoop(): void {
    this.cancelAnim();
    const tick = (now: number) => {
      let keepGoing = false;

      if (this.btnSmashStartMs !== null) {
        if (now - this.btnSmashStartMs < BTN_SMASH_MS) {
          keepGoing = true;
        } else {
          this.btnSmashStartMs = null;
        }
      }

      if (this.phase === 'running' && this.startTimeMs !== null && this.spec) {
        this.elapsedMs = Math.max(0, now - this.startTimeMs);
        const cadenceMs = this.getCadenceMs();
        const halfCadenceMs = cadenceMs * 0.5;

        // Beat 2 at 0.50s
        if (this.beatStepReached < 1 && this.elapsedMs >= halfCadenceMs) {
          this.beatStepReached = 1;
          this.beatPulseAt[1] = now;
          synth.beatTick(1);
        }

        // Beat 3 at 1.00s + blind shutter slam
        if (this.beatStepReached < 2 && this.elapsedMs >= cadenceMs) {
          this.beatStepReached = 2;
          this.beatPulseAt[2] = now;
          this.shutterTriggered = true;
          this.shutterCloseAnimStart = now;
          synth.beatTick(2);
          synth.shutterClose();
          this.emitDraftState();
        }

        if (this.elapsedMs >= MAX_RUN_MS) {
          this.stopStopwatch(now);
          return;
        }
        keepGoing = true;
      }

      if (this.phase === 'revealed' && this.revealStartMs !== null) {
        this.revealProgress = clamp(
          (now - this.revealStartMs) / REVEAL_DURATION_MS,
          0,
          1,
        );
        if (this.revealProgress < 1) {
          keepGoing = true;
        } else {
          this.revealStartMs = null;
        }
      }

      this.render(now);

      if (keepGoing) {
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.rafId = null;
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private cancelAnim(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private render(now = performance.now()): void {
    if (!this.canvas || !this.ctx || !this.spec) return;
    const ctx = this.ctx;
    const { width, height, dpr } = this.metrics;
    const revealEase = this.phase === 'revealed' ? easeOutCubic(this.revealProgress) : 0;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Retro Arcade Vector CRT backdrop
    drawOpticalStageBackdrop(ctx, width, height, 18);

    if (this.phase === 'revealed' && this.reveal && this.reveal.details.kind === 'chrono') {
      this.renderRevealedView(ctx, this.reveal.details, revealEase);
    } else {
      this.renderArcadeTimerCabinet(ctx, now);
    }

    ctx.restore();
  }

  private renderArcadeTimerCabinet(
    ctx: CanvasRenderingContext2D,
    now: number,
  ): void {
    if (!this.spec) return;
    const { width, height, cx } = this.metrics;
    const isRunning = this.phase === 'running';
    const isSubmitted = this.phase === 'submitted';
    const targetSec = (this.spec.targetMs / 1000).toFixed(2);
    const cadenceMs = this.getCadenceMs();
    const compact = height < 310;

    // Responsive Retro Arcade Digital Timer Cabinet geometry
    const stageCenterX = cx + 4;
    const cabW = Math.round(clamp(width - 44, 276, 430));
    const cabH = Math.round(clamp(height - 44, 232, 314));
    const ux = Math.round(stageCenterX - cabW * 0.5);
    const uy = Math.round(clamp(height * 0.5 - cabH * 0.5 + 4, 22, height - cabH - 12));
    const cornerR = 12;

    // Hard arcade pixel drop shadow
    drawRoundedRectPath(ctx, ux + 5, uy + 6, cabW, cabH, cornerR);
    ctx.fillStyle = '#04060F';
    ctx.fill();

    // Cabinet outer shell (#151B38 with #34437A bevel + active signal outline)
    const cabGrad = ctx.createLinearGradient(ux, uy, ux, uy + cabH);
    cabGrad.addColorStop(0, '#1D254B');
    cabGrad.addColorStop(0.45, CANVAS_PALETTE.plateMetal);
    cabGrad.addColorStop(1, '#10152C');

    drawRoundedRectPath(ctx, ux, uy, cabW, cabH, cornerR);
    ctx.fillStyle = cabGrad;
    ctx.fill();
    ctx.strokeStyle =
      isRunning && this.shutterTriggered
        ? CANVAS_PALETTE.truth
        : isRunning
          ? CANVAS_PALETTE.operator
          : CANVAS_PALETTE.plateBevel;
    ctx.lineWidth = isRunning ? 2.2 : 1.75;
    ctx.stroke();

    // Crisp inner top highlight rim
    drawRoundedRectPath(ctx, ux + 2, uy + 2, cabW - 4, cabH - 4, cornerR - 2);
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.20)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // 4 Arcade cabinet hex corner bolts
    const boltInset = 12;
    drawMachinedScrew(ctx, ux + boltInset, uy + boltInset, 3.4, -0.6, 'steel');
    drawMachinedScrew(ctx, ux + cabW - boltInset, uy + boltInset, 3.4, 0.8, 'steel');
    drawMachinedScrew(ctx, ux + boltInset, uy + cabH - boltInset, 3.4, 0.4, 'steel');
    drawMachinedScrew(ctx, ux + cabW - boltInset, uy + cabH - boltInset, 3.4, -1.0, 'steel');

    // 1. TOP TARGET MARQUEE BANNER (Arcade Gold #FFBE0B)
    const padX = 20;
    const innerW = cabW - padX * 2;
    const bannerH = compact ? 26 : 30;
    const bannerX = ux + padX;
    const bannerY = uy + (compact ? 12 : 14);

    drawRoundedRectPath(ctx, bannerX, bannerY, innerW, bannerH, 6);
    ctx.fillStyle = '#090D1F';
    ctx.fill();
    ctx.strokeStyle = CANVAS_PALETTE.gold;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Flanking live status LEDs inside target banner
    const bannerCy = bannerY + bannerH * 0.5;
    const statusLedColor =
      isRunning && this.shutterTriggered
        ? CANVAS_PALETTE.truth
        : isRunning
          ? CANVAS_PALETTE.emerald
          : CANVAS_PALETTE.gold;

    ctx.save();
    ctx.shadowColor = statusLedColor;
    ctx.shadowBlur = 7;
    ctx.beginPath();
    ctx.arc(bannerX + 14, bannerCy, 4, 0, Math.PI * 2);
    ctx.fillStyle = statusLedColor;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(bannerX + innerW - 14, bannerCy, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.font = `700 ${compact ? 11.5 : 13}px ${FONT_PIXEL}`;
    ctx.fillStyle = CANVAS_PALETTE.gold;
    ctx.shadowColor = 'rgba(255, 190, 11, 0.45)';
    ctx.shadowBlur = 8;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`TARGET ${targetSec} s`, stageCenterX, bannerCy + 1);
    ctx.restore();

    // 2. GIANT GLOWING CYAN LED STOPWATCH DISPLAY WINDOW
    const ledH = Math.round(clamp(cabH * 0.30, 62, 84));
    const ledX = bannerX;
    const ledY = bannerY + bannerH + (compact ? 8 : 11);

    ctx.save();
    drawRoundedRectPath(ctx, ledX, ledY, innerW, ledH, 7);
    ctx.fillStyle = '#060914';
    ctx.fill();
    ctx.clip();

    // Subtle internal LED scanline texture
    ctx.fillStyle = 'rgba(0, 240, 255, 0.03)';
    for (let sy = ledY; sy < ledY + ledH; sy += 3) {
      ctx.fillRect(ledX, sy, innerW, 1);
    }

    // Ghost unlit 7-segment phosphor backdrop
    const ledFontSize = Math.round(clamp(ledH * 0.54, 28, 42));
    ctx.font = `700 ${ledFontSize}px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0, 240, 255, 0.065)';
    ctx.fillText('8.888 s', stageCenterX, ledY + ledH * 0.5);

    // Live glowing electric cyan LED readout (`0.000 s` -> `1.000 s`)
    const shownMs = this.phase === 'idle' ? 0 : this.elapsedMs;
    const ledText = `${(shownMs / 1000).toFixed(3)} s`;
    ctx.save();
    ctx.fillStyle = CANVAS_PALETTE.operator;
    ctx.shadowColor = 'rgba(0, 240, 255, 0.72)';
    ctx.shadowBlur = 12;
    ctx.fillText(ledText, stageCenterX, ledY + ledH * 0.5);
    ctx.restore();

    // Live cadence progress rail along bottom of LED screen (only while visible < 1.00s)
    if (isRunning && !this.shutterTriggered) {
      const cadFrac = clamp(this.elapsedMs / Math.max(1, cadenceMs), 0, 1);
      ctx.fillStyle = 'rgba(0, 240, 255, 0.14)';
      ctx.fillRect(ledX, ledY + ledH - 5, innerW, 5);
      ctx.fillStyle = cadFrac < 0.5 ? CANVAS_PALETTE.emerald : CANVAS_PALETTE.operator;
      ctx.fillRect(ledX, ledY + ledH - 5, innerW * cadFrac, 5);
    }

    // BOLD ARCADE HAZARD-STRIPE SHUTTER DOORS slamming closed at 1.00s!
    if (this.shutterTriggered && (isRunning || isSubmitted)) {
      const closeProg =
        this.shutterCloseAnimStart !== null
          ? easeOutCubic(clamp((now - this.shutterCloseAnimStart) / SHUTTER_SLAM_MS, 0, 1))
          : 1;
      const halfH = ledH * 0.5;
      const doorH = Math.ceil(halfH * closeProg) + 1;

      // Top & bottom dark steel blast doors
      ctx.fillStyle = '#141B36';
      ctx.fillRect(ledX, ledY, innerW, doorH);
      ctx.fillRect(ledX, ledY + ledH - doorH, innerW, doorH);

      // Diagonal arcade caution hazard stripes (Gold / Dark Navy) along top & bottom edges
      const stripeH = Math.min(11, doorH);
      ctx.save();
      ctx.beginPath();
      ctx.rect(ledX, ledY, innerW, stripeH);
      ctx.rect(ledX, ledY + ledH - stripeH, innerW, stripeH);
      ctx.clip();

      ctx.fillStyle = '#090C19';
      ctx.fillRect(ledX, ledY, innerW, ledH);
      ctx.fillStyle = 'rgba(255, 190, 11, 0.85)';
      const step = 18;
      for (let sx = ledX - 24; sx < ledX + innerW + 24; sx += step) {
        ctx.beginPath();
        ctx.moveTo(sx, ledY);
        ctx.lineTo(sx + 9, ledY);
        ctx.lineTo(sx + 1, ledY + stripeH);
        ctx.lineTo(sx - 8, ledY + stripeH);
        ctx.closePath();
        ctx.fill();

        const by = ledY + ledH - stripeH;
        ctx.beginPath();
        ctx.moveTo(sx, by);
        ctx.lineTo(sx + 9, by);
        ctx.lineTo(sx + 1, by + stripeH);
        ctx.lineTo(sx - 8, by + stripeH);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      // Glowing cherry blast-door seam
      ctx.strokeStyle = CANVAS_PALETTE.truth;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(ledX, px(ledY + doorH));
      ctx.lineTo(ledX + innerW, px(ledY + doorH));
      ctx.moveTo(ledX, px(ledY + ledH - doorH));
      ctx.lineTo(ledX + innerW, px(ledY + ledH - doorH));
      ctx.stroke();

      // Center blind-run arcade banner badge
      if (closeProg > 0.72) {
        const blindText = `BLIND RUN — HIT STOP AT ${targetSec} s`;
        ctx.font = `700 ${innerW < 280 ? 10 : 11.5}px ${FONT_MONO}`;
        const bw = Math.min(innerW - 14, Math.ceil(ctx.measureText(blindText).width) + 22);
        const bh = 25;
        const bx = Math.round(stageCenterX - bw * 0.5);
        const by = Math.round(ledY + halfH - bh * 0.5);

        drawRoundedRectPath(ctx, bx, by, bw, bh, 5);
        ctx.fillStyle = '#090D1F';
        ctx.fill();
        ctx.strokeStyle = CANVAS_PALETTE.truth;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.save();
        ctx.fillStyle = CANVAS_PALETTE.inkPrimary;
        ctx.shadowColor = 'rgba(255, 42, 109, 0.55)';
        ctx.shadowBlur = 6;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(blindText, stageCenterX, by + bh * 0.5 + 0.5);
        ctx.restore();
      }
    }
    ctx.restore();

    // Recessed LED screen bezel frame
    drawRoundedRectPath(ctx, ledX, ledY, innerW, ledH, 7);
    ctx.strokeStyle =
      isRunning && !this.shutterTriggered
        ? CANVAS_PALETTE.operator
        : this.shutterTriggered
          ? CANVAS_PALETTE.truth
          : CANVAS_PALETTE.plateBevel;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // 3. 3-BEAT RHYTHM CALIBRATION STRIP (`0.0s` ○ — `0.5s` ○ — `1.0s` ○)
    const stripY = ledY + ledH + (compact ? 10 : 14);
    const stripH = compact ? 38 : 44;
    const nodeSpan = Math.min(innerW - 72, 224);
    const nodeXs: [number, number, number] = [
      stageCenterX - nodeSpan * 0.5,
      stageCenterX,
      stageCenterX + nodeSpan * 0.5,
    ];
    const nodeY = stripY + 12;

    // Connecting rail behind the 3 beat LEDs
    ctx.strokeStyle = CANVAS_PALETTE.hairlineStrong;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(nodeXs[0], nodeY);
    ctx.lineTo(nodeXs[2], nodeY);
    ctx.stroke();

    // Lit progress fill along rhythm rail during 1.00s cadence
    if (isRunning || isSubmitted) {
      const railFrac = this.shutterTriggered
        ? 1
        : clamp(this.elapsedMs / Math.max(1, cadenceMs), 0, 1);
      const railGrad = ctx.createLinearGradient(nodeXs[0], nodeY, nodeXs[2], nodeY);
      railGrad.addColorStop(0, CANVAS_PALETTE.emerald);
      railGrad.addColorStop(0.5, CANVAS_PALETTE.operator);
      railGrad.addColorStop(1, CANVAS_PALETTE.gold);
      ctx.strokeStyle = railGrad;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(nodeXs[0], nodeY);
      ctx.lineTo(nodeXs[0] + nodeSpan * railFrac, nodeY);
      ctx.stroke();
    }

    const beatMeta: ReadonlyArray<{ label: string; color: string }> = [
      { label: '0.0s', color: CANVAS_PALETTE.emerald },
      { label: '0.5s', color: CANVAS_PALETTE.operator },
      { label: '1.0s', color: CANVAS_PALETTE.gold },
    ];

    for (let i = 0; i < 3; i++) {
      const bx = nodeXs[i];
      const lit = this.beatStepReached >= i;
      const pulseAge = now - this.beatPulseAt[i];
      const pulseFrac =
        pulseAge >= 0 && pulseAge < BEAT_PULSE_MS
          ? 1 - pulseAge / BEAT_PULSE_MS
          : 0;

      // Expanding neon beat shockwave ring on tick!
      if (pulseFrac > 0) {
        ctx.save();
        ctx.globalAlpha = pulseFrac * 0.8;
        ctx.beginPath();
        ctx.arc(bx, nodeY, 9 + (1 - pulseFrac) * 14, 0, Math.PI * 2);
        ctx.strokeStyle = beatMeta[i].color;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }

      // Outer LED socket
      ctx.beginPath();
      ctx.arc(bx, nodeY, 8.5, 0, Math.PI * 2);
      ctx.fillStyle = '#070B1A';
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = lit ? beatMeta[i].color : CANVAS_PALETTE.plateBevel;
      ctx.stroke();

      // Inner LED jewel
      ctx.save();
      if (lit) {
        ctx.shadowColor = beatMeta[i].color;
        ctx.shadowBlur = 10;
      }
      ctx.beginPath();
      ctx.arc(bx, nodeY, lit ? 5.2 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = lit ? beatMeta[i].color : '#1E284D';
      ctx.fill();
      ctx.restore();

      // Beat timestamp tag
      ctx.font = `700 10px ${FONT_MONO}`;
      ctx.fillStyle = lit ? beatMeta[i].color : CANVAS_PALETTE.inkMuted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(beatMeta[i].label, bx, nodeY + 12);
    }

    // Rhythm calibration caption
    ctx.font = `500 10.5px ${FONT_MONO}`;
    ctx.fillStyle =
      this.shutterTriggered
        ? CANVAS_PALETTE.gold
        : isRunning
          ? CANVAS_PALETTE.operator
          : CANVAS_PALETTE.inkMuted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(
      this.shutterTriggered
        ? 'BEAT LOCKED — COUNT IN YOUR HEAD!'
        : '1.00s beat guide -> blind run',
      stageCenterX,
      stripY + stripH - 9,
    );

    // 4. HUGE CHUNKY 3D-EXTRUDED ARCADE BUTTON (EMERALD START -> HOT CHERRY STOP!)
    const btnTop = stripY + stripH + (compact ? 10 : 12);
    const btnMaxH = uy + cabH - btnTop - (compact ? 14 : 18);
    const btnH = Math.round(clamp(btnMaxH, 42, 60));
    const btnW = Math.round(clamp(innerW, 210, 340));
    const btnX = Math.round(stageCenterX - btnW * 0.5);
    const extrudeDepth = 6;

    // Brief smash depression when tapped
    let pressOffset = 0;
    if (this.btnSmashStartMs !== null) {
      const t = clamp((now - this.btnSmashStartMs) / BTN_SMASH_MS, 0, 1);
      pressOffset = Math.sin(t * Math.PI) * 4.5;
    }

    const isStopMode = isRunning;
    const isGuardActive = isRunning && this.elapsedMs < DOUBLE_TAP_GUARD_MS;

    const btnFill = isSubmitted
      ? '#2A3566'
      : isStopMode
        ? CANVAS_PALETTE.truth
        : CANVAS_PALETTE.emerald;
    const btnSide = isSubmitted
      ? '#121833'
      : isStopMode
        ? '#9B1140'
        : '#0E8C49';
    const btnTextColor = isSubmitted
      ? CANVAS_PALETTE.inkMuted
      : isStopMode
        ? '#070914'
        : '#061214';
    const btnGlow = isSubmitted
      ? 'transparent'
      : isStopMode
        ? 'rgba(255, 42, 109, 0.52)'
        : 'rgba(43, 255, 136, 0.45)';

    // Hard arcade button base shadow
    drawRoundedRectPath(ctx, btnX, btnTop + extrudeDepth + 2, btnW, btnH, 10);
    ctx.fillStyle = '#04060E';
    ctx.fill();

    // 3D Extruded skirt
    drawRoundedRectPath(ctx, btnX, btnTop + extrudeDepth, btnW, btnH, 10);
    ctx.fillStyle = btnSide;
    ctx.fill();
    ctx.strokeStyle = '#050711';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Top pressable keycap face
    const capY = btnTop + pressOffset;
    ctx.save();
    ctx.shadowColor = btnGlow;
    ctx.shadowBlur = isGuardActive ? 4 : 14;
    drawRoundedRectPath(ctx, btnX, capY, btnW, btnH, 10);
    ctx.fillStyle = btnFill;
    ctx.fill();
    ctx.restore();

    drawRoundedRectPath(ctx, btnX, capY, btnW, btnH, 10);
    ctx.strokeStyle = '#050711';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Crisp glossy top chamfer bar on arcade pushbutton
    drawRoundedRectPath(ctx, btnX + 6, capY + 4, btnW - 12, 6, 3);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.32)';
    ctx.fill();

    // Button label (`START` / `STOP!` / `LOCKED`)
    const label = isSubmitted ? 'LOCKED' : isStopMode ? 'STOP!' : 'START';
    ctx.save();
    ctx.font = `400 ${compact ? 15 : 18}px ${FONT_PIXEL}`;
    ctx.fillStyle = btnTextColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, stageCenterX, capY + btnH * 0.46 + 1);

    // Compact Space/Enter micro-caption inside button
    ctx.font = `700 9.5px ${FONT_MONO}`;
    ctx.fillStyle = isSubmitted
      ? 'rgba(142, 155, 196, 0.7)'
      : isStopMode
        ? 'rgba(7, 9, 20, 0.85)'
        : 'rgba(6, 18, 20, 0.72)';
    const subHint = isSubmitted
      ? 'VERIFYING TIME...'
      : isStopMode
        ? 'TAP ANYWHERE OR PRESS SPACE / ENTER'
        : 'TAP BUTTON OR PRESS SPACE / ENTER';
    ctx.fillText(subHint, stageCenterX, capY + btnH - 11);
    ctx.restore();
  }

  private renderRevealedView(
    ctx: CanvasRenderingContext2D,
    details: ChronoResultDetails,
    revealEase: number,
  ): void {
    const { width, height, cx } = this.metrics;
    const ghosts = (this.reveal?.ghosts ?? []).slice(0, 150);
    const stageCenterX = cx + 4;

    // 1. Compacted Retro Arcade Digital Readout Module (upper zone)
    const cardW = Math.round(clamp(width - 48, 272, 412));
    const cardH = 86;
    const cardX = Math.round(stageCenterX - cardW * 0.5);
    const cardY = Math.round(clamp(height * 0.10, 26, 56));
    const cornerR = 10;

    ctx.save();
    // Hard arcade drop shadow
    drawRoundedRectPath(ctx, cardX + 4, cardY + 5, cardW, cardH, cornerR);
    ctx.fillStyle = '#04060F';
    ctx.fill();

    // Cabinet module housing
    drawRoundedRectPath(ctx, cardX, cardY, cardW, cardH, cornerR);
    ctx.fillStyle = CANVAS_PALETTE.plateMetal;
    ctx.fill();
    ctx.strokeStyle = CANVAS_PALETTE.plateBevel;
    ctx.lineWidth = 1.75;
    ctx.stroke();

    // 4 tiny hex corner bolts
    drawMachinedScrew(ctx, cardX + 10, cardY + 10, 2.8, -0.7, 'steel');
    drawMachinedScrew(ctx, cardX + cardW - 10, cardY + 10, 2.8, 0.9, 'steel');
    drawMachinedScrew(ctx, cardX + 10, cardY + cardH - 10, 2.8, 0.4, 'steel');
    drawMachinedScrew(ctx, cardX + cardW - 10, cardY + cardH - 10, 2.8, -1.1, 'steel');

    // Inner CRT readout window (pops open from hazard shutter!)
    const winX = cardX + 20;
    const winY = cardY + 12;
    const winW = cardW - 40;
    const winH = cardH - 24;

    ctx.save();
    drawRoundedRectPath(ctx, winX, winY, winW, winH, 6);
    ctx.fillStyle = '#070A16';
    ctx.fill();
    ctx.clip();

    const actualSec = (details.actualMs / 1000).toFixed(3);
    const targetSec = (details.targetMs / 1000).toFixed(2);
    const sign = details.signedDeltaMs >= 0 ? '+' : '';
    const deltaStr = `${sign}${Math.round(details.signedDeltaMs)} ms`;
    const absErrFrac = Math.abs(details.signedDeltaMs) / Math.max(1, details.targetMs);
    const deltaColor =
      absErrFrac <= 0.025
        ? CANVAS_PALETTE.emerald
        : absErrFrac <= 0.06
          ? CANVAS_PALETTE.gold
          : CANVAS_PALETTE.truth;

    const midY = winY + winH * 0.5;
    const divX = winX + winW * 0.57;

    // Electric cyan stopped time
    ctx.save();
    ctx.font = `700 24px ${FONT_MONO}`;
    ctx.fillStyle = CANVAS_PALETTE.operator;
    ctx.shadowColor = 'rgba(0, 240, 255, 0.55)';
    ctx.shadowBlur = 8;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${actualSec} s`, winX + (divX - winX) * 0.5, midY - 7);
    ctx.restore();

    ctx.font = `600 10.5px ${FONT_MONO}`;
    ctx.fillStyle = CANVAS_PALETTE.gold;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`TARGET ${targetSec} s`, winX + (divX - winX) * 0.5, midY + 16);

    // Vertical neon hairline divider
    ctx.strokeStyle = CANVAS_PALETTE.hairlineStrong;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px(divX), winY + 8);
    ctx.lineTo(px(divX), winY + winH - 8);
    ctx.stroke();

    // Right delta badge (emerald / gold / cherry)
    const rightCx = divX + (winX + winW - divX) * 0.5;
    ctx.save();
    ctx.font = `700 16.5px ${FONT_MONO}`;
    ctx.fillStyle = deltaColor;
    ctx.shadowColor = deltaColor;
    ctx.shadowBlur = 6;
    ctx.fillText(deltaStr, rightCx, midY - 6);
    ctx.restore();

    ctx.font = `600 10px ${FONT_SANS}`;
    ctx.fillStyle = CANVAS_PALETTE.inkMuted;
    ctx.fillText(
      details.signedDeltaMs === 0
        ? 'DEAD-ON HIT!'
        : details.signedDeltaMs > 0
          ? 'LATE STOP'
          : 'EARLY STOP',
      rightCx,
      midY + 15,
    );

    // Retracting hazard shutter leaves opening cleanly during first 45% of reveal
    const shutterOpen = clamp(revealEase / 0.45, 0, 1);
    if (shutterOpen < 1) {
      const leafH = Math.ceil(winH * 0.5 * (1 - shutterOpen));
      ctx.fillStyle = '#141B36';
      ctx.fillRect(winX, winY, winW, leafH);
      ctx.fillRect(winX, winY + winH - leafH, winW, leafH);
      ctx.strokeStyle = CANVAS_PALETTE.gold;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(winX, px(winY + leafH));
      ctx.lineTo(winX + winW, px(winY + leafH));
      ctx.moveTo(winX, px(winY + winH - leafH));
      ctx.lineTo(winX + winW, px(winY + winH - leafH));
      ctx.stroke();
    }
    ctx.restore();

    drawRoundedRectPath(ctx, winX, winY, winW, winH, 6);
    ctx.strokeStyle = CANVAS_PALETTE.operator;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();

    // 2. Vibrant Horizontal Vector Arcade Bell-Curve Chronograph Strip (lower zone)
    const padX = Math.max(28, Math.min(72, width * 0.095));
    const stripLeft = Math.max(28, padX);
    const stripRight = width - Math.max(20, padX - 8);
    const stripW = Math.max(140, stripRight - stripLeft);
    const stripTopMin = cardY + cardH + 34;
    const stripBaseY = Math.round(
      Math.min(height - 38, Math.max(stripTopMin + 72, height * 0.81)),
    );
    const curveMaxH = Math.min(126, Math.max(58, stripBaseY - stripTopMin - 18));
    const stripTop = stripBaseY - curveMaxH - 14;
    const stripH = curveMaxH + 14;

    const ghostMsList = ghosts.map((g) => (g.ghost as ChronoGhost)[0]);
    const halfSpanBase = Math.max(
      details.targetMs * 0.32,
      Math.abs(details.actualMs - details.targetMs) * 1.28,
      650,
    );
    const minMs = Math.max(0, details.targetMs - halfSpanBase);
    const maxMs = details.targetMs + halfSpanBase;
    const msToX = (ms: number) =>
      stripLeft + clamp((ms - minMs) / Math.max(1, maxMs - minMs), 0, 1) * stripW;

    ctx.save();

    // Recessed Vector CRT strip frame
    drawRoundedRectPath(ctx, stripLeft, stripTop, stripW, stripH, 6);
    ctx.fillStyle = '#0D1329';
    ctx.fill();
    ctx.strokeStyle = CANVAS_PALETTE.plateBevel;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Graduated major & minor time axis ticks + vertical vector grid
    const majorStepMs = stripW < 340 ? 1000 : 500;
    const minorStepMs = majorStepMs / 5;
    const firstMinor = Math.ceil(minMs / minorStepMs) * minorStepMs;

    ctx.font = `500 10px ${FONT_MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    for (let t = firstMinor; t <= maxMs; t += minorStepMs) {
      const tx = msToX(t);
      const isMajor =
        Math.abs(t % majorStepMs) < 1 ||
        Math.abs((t % majorStepMs) - majorStepMs) < 1;

      if (isMajor) {
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.11)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(px(tx), stripTop + 1);
        ctx.lineTo(px(tx), stripBaseY - 1);
        ctx.stroke();

        ctx.strokeStyle = CANVAS_PALETTE.operator;
        ctx.beginPath();
        ctx.moveTo(px(tx), stripBaseY);
        ctx.lineTo(px(tx), stripBaseY + 7);
        ctx.stroke();

        ctx.fillStyle = CANVAS_PALETTE.inkMuted;
        ctx.fillText(`${(t / 1000).toFixed(1)}s`, tx, stripBaseY + 10);
      } else {
        ctx.strokeStyle = CANVAS_PALETTE.datumInk;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(px(tx), stripBaseY);
        ctx.lineTo(px(tx), stripBaseY + 3.5);
        ctx.stroke();
      }
    }

    // Kernel Density Estimation human bell curve in glowing Arcade Gold!
    if (ghostMsList.length > 0) {
      const samples = 88;
      const bw = Math.max(85, (maxMs - minMs) * 0.062);
      const densities: number[] = [];
      let maxD = 0;

      for (let i = 0; i <= samples; i++) {
        const xMs = minMs + (i / samples) * (maxMs - minMs);
        let sum = 0;
        for (const gm of ghostMsList) {
          const z = (xMs - gm) / bw;
          sum += Math.exp(-0.5 * z * z);
        }
        densities.push(sum);
        if (sum > maxD) maxD = sum;
      }

      if (maxD > 0) {
        const curveFillGrad = ctx.createLinearGradient(0, stripTop, 0, stripBaseY);
        curveFillGrad.addColorStop(0, 'rgba(255, 190, 11, 0.28)');
        curveFillGrad.addColorStop(1, 'rgba(255, 190, 11, 0.04)');

        ctx.beginPath();
        ctx.moveTo(stripLeft, stripBaseY);
        for (let i = 0; i <= samples; i++) {
          const x = stripLeft + (i / samples) * stripW;
          const h = (densities[i] / maxD) * (curveMaxH * 0.86) * revealEase;
          ctx.lineTo(x, stripBaseY - h);
        }
        ctx.lineTo(stripRight, stripBaseY);
        ctx.closePath();
        ctx.fillStyle = curveFillGrad;
        ctx.fill();

        ctx.save();
        ctx.beginPath();
        for (let i = 0; i <= samples; i++) {
          const x = stripLeft + (i / samples) * stripW;
          const h = (densities[i] / maxD) * (curveMaxH * 0.86) * revealEase;
          if (i === 0) ctx.moveTo(x, stripBaseY - h);
          else ctx.lineTo(x, stripBaseY - h);
        }
        ctx.strokeStyle = CANVAS_PALETTE.gold;
        ctx.shadowColor = 'rgba(255, 190, 11, 0.5)';
        ctx.shadowBlur = 6;
        ctx.lineWidth = 1.75;
        ctx.stroke();
        ctx.restore();
      }

      // Golden ghost impulse spikes along baseline
      ctx.strokeStyle = CANVAS_PALETTE.ghostStroke;
      ctx.lineWidth = 1.4;
      for (let i = 0; i < ghostMsList.length; i++) {
        const threshold = (i / Math.max(1, ghostMsList.length)) * 0.65;
        const alpha = clamp((revealEase - threshold) / 0.35, 0, 1);
        if (alpha <= 0) continue;
        const gx = msToX(ghostMsList[i]);
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.moveTo(px(gx), stripBaseY - 14);
        ctx.lineTo(px(gx), stripBaseY);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }

    // Target vertical Hot Arcade Cherry laser line (#FF2A6D) + pennant
    const targetX = msToX(details.targetMs);
    ctx.save();
    ctx.strokeStyle = CANVAS_PALETTE.truth;
    ctx.shadowColor = 'rgba(255, 42, 109, 0.65)';
    ctx.shadowBlur = 7;
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    ctx.moveTo(px(targetX), stripTop);
    ctx.lineTo(px(targetX), stripBaseY);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = CANVAS_PALETTE.truth;
    ctx.beginPath();
    ctx.moveTo(targetX, stripTop - 11);
    ctx.lineTo(targetX + 12, stripTop - 6);
    ctx.lineTo(targetX, stripTop - 1);
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(px(targetX), stripTop - 11);
    ctx.lineTo(px(targetX), stripTop);
    ctx.stroke();
    ctx.restore();

    // Player Electric Cyan pin (#00F0FF) + delta highlight bar
    const playerX = msToX(details.actualMs);
    const curPlayerX = targetX + (playerX - targetX) * revealEase;

    ctx.fillStyle = CANVAS_PALETTE.truthFill;
    ctx.fillRect(
      Math.min(targetX, curPlayerX),
      stripTop + 1,
      Math.abs(curPlayerX - targetX),
      9,
    );

    ctx.save();
    ctx.strokeStyle = CANVAS_PALETTE.operator;
    ctx.shadowColor = 'rgba(0, 240, 255, 0.72)';
    ctx.shadowBlur = 8;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(px(curPlayerX), stripTop);
    ctx.lineTo(px(curPlayerX), stripBaseY);
    ctx.stroke();

    // Glowing cyan diamond pin crown
    ctx.fillStyle = CANVAS_PALETTE.operator;
    ctx.beginPath();
    ctx.moveTo(curPlayerX, stripTop - 13);
    ctx.lineTo(curPlayerX + 6, stripTop - 6);
    ctx.lineTo(curPlayerX, stripTop + 1);
    ctx.lineTo(curPlayerX - 6, stripTop - 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(curPlayerX, stripTop - 6, 1.8, 0, Math.PI * 2);
    ctx.fillStyle = '#070A16';
    ctx.fill();

    // Crisp glowing baseline rule
    ctx.strokeStyle = CANVAS_PALETTE.plateBevel;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(stripLeft, px(stripBaseY));
    ctx.lineTo(stripRight, px(stripBaseY));
    ctx.stroke();

    // Clean legend above strip
    ctx.font = `700 10.5px ${FONT_MONO}`;
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'left';
    ctx.fillStyle = CANVAS_PALETTE.truth;
    ctx.fillText(`TARGET ${targetSec}s`, stripLeft, stripTop - 13);

    ctx.textAlign = 'right';
    ctx.fillStyle = CANVAS_PALETTE.operator;
    ctx.fillText(`YOURS ${actualSec}s`, stripRight, stripTop - 13);

    ctx.restore();
  }
}
