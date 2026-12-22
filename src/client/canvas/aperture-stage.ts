import type {
  AnyRawRoundInput,
  AnyRoundSpec,
  ApertureGhost,
  ApertureRawInput,
  ApertureResultDetails,
  ApertureRoundSpec,
  RoundRevealPayload,
} from '../../shared';
import { synth } from '../audio/synth';
import {
  CANVAS_PALETTE,
  clamp,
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

const SETTLE_MS = 320;
const CLOSE_ANIM_MS = 260;
const REVEAL_DURATION_MS = 480;
const MIN_RADIUS_NORM = 0.06;
const MAX_RADIUS_NORM = 1.02;
const BLADE_COUNT = 12;

type AperturePhase = 'settling' | 'flashing' | 'closing' | 'adjusting' | 'revealed';

interface SliderGeometry {
  trackLeft: number;
  trackRight: number;
  trackY: number;
  trackW: number;
  hitTop: number;
  hitBottom: number;
}

export class ApertureStage implements StageController {
  public readonly roundIdx = 4 as const;

  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private callbacks: StageCallbacks | null = null;
  private metrics: CanvasMetrics = { width: 1, height: 1, dpr: 1, cx: 0.5, cy: 0.5 };

  private spec: ApertureRoundSpec | null = null;
  private reveal: RoundRevealPayload | null = null;

  private phase: AperturePhase = 'settling';
  private phaseStartMs = 0;
  private currentFrameScale = 1.0;
  private currentIrisRadiusNorm = 0;
  private draftRadiusNorm: number | null = null;
  private hasAdjusted = false;

  private dragTarget: 'none' | 'slider' | 'iris' = 'none';
  private activePointerId: number | null = null;
  private lastDetentBucket: number | null = null;
  private startedNotified = false;

  private rafId: number | null = null;
  private revealStartMs: number | null = null;
  private revealProgress = 1;

  public mount(canvas: HTMLCanvasElement, callbacks: StageCallbacks): void {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.callbacks = callbacks;

    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerCancel);
    window.addEventListener('keydown', this.onKeyDown);

    this.resize();
  }

  public setRound(
    spec: AnyRoundSpec,
    existingResult?: RoundRevealPayload | null,
  ): void {
    if (spec.roundIdx !== 4) return;
    this.spec = spec;
    this.reveal = null;
    this.dragTarget = 'none';
    this.activePointerId = null;
    this.lastDetentBucket = null;
    this.hasAdjusted = false;
    this.startedNotified = false;
    this.cancelAnim();

    if (existingResult) {
      this.reveal = existingResult;
      this.phase = 'revealed';
      this.currentFrameScale = spec.inputFrameScale;
      if (existingResult.details.kind === 'aperture') {
        this.draftRadiusNorm = existingResult.details.actualRadiusNorm;
        this.currentIrisRadiusNorm = existingResult.details.actualRadiusNorm;
      }
      this.revealProgress = 1;
      this.revealStartMs = null;
      this.emitDraftState();
      this.render();
      return;
    }

    // Auto-flash sequence: brief 320ms settle -> 1.50s reference ring flash -> mechanical close -> adjust
    this.phase = 'settling';
    this.phaseStartMs = performance.now();
    this.currentFrameScale = spec.previewFrameScale;
    this.currentIrisRadiusNorm = 0.04;
    this.draftRadiusNorm = null;
    this.revealProgress = 0;
    this.emitDraftState();
    this.startAnimLoop();
  }

  public setReveal(revealData: RoundRevealPayload): void {
    this.reveal = revealData;
    this.phase = 'revealed';
    if (revealData.details.kind === 'aperture') {
      this.draftRadiusNorm = revealData.details.actualRadiusNorm;
      this.currentIrisRadiusNorm = revealData.details.actualRadiusNorm;
    }
    this.dragTarget = 'none';
    this.activePointerId = null;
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
    if (
      !this.spec ||
      this.reveal ||
      this.phase !== 'adjusting' ||
      this.draftRadiusNorm === null ||
      !this.hasAdjusted
    ) {
      return null;
    }
    const payload: ApertureRawInput = {
      radiusNorm: Number(
        clamp(this.draftRadiusNorm, MIN_RADIUS_NORM, MAX_RADIUS_NORM).toFixed(4),
      ),
    };
    synth.latch();
    this.callbacks?.onSubmit(payload);
    return payload;
  }

  public clearDraft(): void {
    if (this.reveal || this.phase !== 'adjusting') return;
    this.draftRadiusNorm = MIN_RADIUS_NORM;
    this.currentIrisRadiusNorm = MIN_RADIUS_NORM;
    this.hasAdjusted = false;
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
      this.canvas.removeEventListener('pointermove', this.onPointerMove);
      this.canvas.removeEventListener('pointerup', this.onPointerUp);
      this.canvas.removeEventListener('pointercancel', this.onPointerCancel);
    }
    window.removeEventListener('keydown', this.onKeyDown);
    this.canvas = null;
    this.ctx = null;
    this.callbacks = null;
  }

  private getLayout(): {
    irisCx: number;
    irisCy: number;
    baseR: number;
    slider: SliderGeometry;
  } {
    const { width, height, cx } = this.metrics;
    const sliderZoneH = clamp(height * 0.21, 70, 92);
    const irisZoneH = Math.max(120, height - sliderZoneH);
    const irisCx = cx + 4;
    const irisCy = Math.max(irisZoneH * 0.53, 86);
    const baseR = Math.max(
      46,
      Math.min((width - 42) * 0.30, (irisZoneH - 28) * 0.345),
    );

    const trackW = clamp(width - 84, 160, 344);
    const trackLeft = irisCx - trackW * 0.5;
    const trackRight = irisCx + trackW * 0.5;
    const trackY = height - sliderZoneH * 0.44;

    return {
      irisCx,
      irisCy,
      baseR,
      slider: {
        trackLeft,
        trackRight,
        trackY,
        trackW,
        hitTop: trackY - 30,
        hitBottom: trackY + 30,
      },
    };
  }

  private emitDraftState(): void {
    if (!this.callbacks) return;
    switch (this.phase) {
      case 'settling':
        this.callbacks.onDraftState({
          hasDraft: false,
          canConfirm: false,
          liveReadout: 'STANDBY',
          phase: 'settling',
        });
        break;
      case 'flashing':
        this.callbacks.onDraftState({
          hasDraft: false,
          canConfirm: false,
          liveReadout: 'MEMORIZE!',
          phase: 'flashing',
        });
        break;
      case 'closing':
        this.callbacks.onDraftState({
          hasDraft: false,
          canConfirm: false,
          liveReadout: 'IRIS LOCK',
          phase: 'closing',
        });
        break;
      case 'adjusting':
        this.callbacks.onDraftState({
          hasDraft: this.hasAdjusted,
          canConfirm: this.hasAdjusted,
          liveReadout: this.hasAdjusted ? 'IRIS SET' : 'OPEN IRIS',
          phase: 'adjusting',
        });
        break;
      case 'revealed':
        this.callbacks.onDraftState({
          hasDraft: true,
          canConfirm: false,
          phase: 'revealed',
        });
        break;
    }
  }

  private setDraftRadius(norm: number): void {
    const clamped = clamp(norm, MIN_RADIUS_NORM, MAX_RADIUS_NORM);
    this.draftRadiusNorm = clamped;
    this.currentIrisRadiusNorm = clamped;
    this.hasAdjusted = true;

    const bucket = Math.floor(clamped / 0.018);
    if (this.lastDetentBucket !== null && bucket !== this.lastDetentBucket) {
      synth.detent(0.88 + clamped * 0.42);
    }
    this.lastDetentBucket = bucket;
  }

  private getPointerCss(e: PointerEvent): { x: number; y: number } {
    if (!this.canvas) return { x: 0, y: 0 };
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }

  private updateFromPointer(pt: { x: number; y: number }): void {
    const layout = this.getLayout();
    if (this.dragTarget === 'slider') {
      const frac = clamp(
        (pt.x - layout.slider.trackLeft) / layout.slider.trackW,
        0,
        1,
      );
      const norm = MIN_RADIUS_NORM + frac * (MAX_RADIUS_NORM - MIN_RADIUS_NORM);
      this.setDraftRadius(norm);
    } else if (this.dragTarget === 'iris') {
      const dist = Math.hypot(pt.x - layout.irisCx, pt.y - layout.irisCy);
      const norm = dist / layout.baseR;
      this.setDraftRadius(norm);
    }
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.canvas || !this.spec || this.phase !== 'adjusting') return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    e.preventDefault();
    if (!this.startedNotified) {
      this.startedNotified = true;
      this.callbacks?.onRoundStart();
    }

    const pt = this.getPointerCss(e);
    const layout = this.getLayout();

    if (
      pt.y >= layout.slider.hitTop &&
      pt.y <= layout.slider.hitBottom &&
      pt.x >= layout.slider.trackLeft - 24 &&
      pt.x <= layout.slider.trackRight + 24
    ) {
      this.dragTarget = 'slider';
    } else {
      this.dragTarget = 'iris';
    }

    this.activePointerId = e.pointerId;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }

    this.updateFromPointer(pt);
    synth.detent(1.0);
    this.emitDraftState();
    this.render();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.canvas || !this.spec) return;
    const pt = this.getPointerCss(e);

    if (this.dragTarget === 'none') {
      if (this.phase === 'adjusting') {
        const layout = this.getLayout();
        const overSlider =
          pt.y >= layout.slider.hitTop &&
          pt.y <= layout.slider.hitBottom &&
          pt.x >= layout.slider.trackLeft - 16 &&
          pt.x <= layout.slider.trackRight + 16;
        this.canvas.style.cursor = overSlider ? 'ew-resize' : 'grab';
      } else {
        this.canvas.style.cursor = 'default';
      }
      return;
    }

    if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
      return;
    }
    e.preventDefault();
    this.updateFromPointer(pt);
    this.emitDraftState();
    this.render();
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (this.dragTarget === 'none') return;
    if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
      return;
    }
    if (this.canvas) {
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    }
    this.dragTarget = 'none';
    this.activePointerId = null;
    this.emitDraftState();
    this.render();
  };

  private onPointerCancel = (e: PointerEvent): void => {
    this.onPointerUp(e);
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.spec || this.phase !== 'adjusting') return;
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLButtonElement
    ) {
      return;
    }
    if (
      e.key === 'ArrowRight' ||
      e.key === 'ArrowUp' ||
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowDown'
    ) {
      e.preventDefault();
      if (!this.startedNotified) {
        this.startedNotified = true;
        this.callbacks?.onRoundStart();
      }
      const step = e.shiftKey ? 0.032 : 0.008;
      const dir = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : -1;
      const base = this.draftRadiusNorm ?? MIN_RADIUS_NORM;
      this.setDraftRadius(base + dir * step);
      this.emitDraftState();
      this.render();
    }
  };

  private startAnimLoop(): void {
    this.cancelAnim();
    const tick = (now: number) => {
      if (!this.spec) {
        this.rafId = null;
        return;
      }

      if (this.phase === 'settling') {
        const dt = now - this.phaseStartMs;
        if (dt >= SETTLE_MS) {
          this.phase = 'flashing';
          this.phaseStartMs = now;
          synth.beatTick(1);
          this.emitDraftState();
        }
        this.render(now);
        this.rafId = requestAnimationFrame(tick);
        return;
      }

      if (this.phase === 'flashing') {
        const dt = now - this.phaseStartMs;
        if (dt >= this.spec.flashMs) {
          this.phase = 'closing';
          this.phaseStartMs = now;
          synth.shutterClose();
          this.emitDraftState();
        }
        this.render(now);
        this.rafId = requestAnimationFrame(tick);
        return;
      }

      if (this.phase === 'closing') {
        const dt = now - this.phaseStartMs;
        const t = easeOutCubic(clamp(dt / CLOSE_ANIM_MS, 0, 1));
        this.currentFrameScale =
          this.spec.previewFrameScale +
          (this.spec.inputFrameScale - this.spec.previewFrameScale) * t;
        this.currentIrisRadiusNorm =
          this.spec.targetRadiusNorm * (1 - t) + MIN_RADIUS_NORM * t;

        if (dt >= CLOSE_ANIM_MS) {
          this.phase = 'adjusting';
          this.currentFrameScale = this.spec.inputFrameScale;
          this.currentIrisRadiusNorm = MIN_RADIUS_NORM;
          this.draftRadiusNorm = MIN_RADIUS_NORM;
          this.emitDraftState();
          this.render(now);
          this.rafId = null;
          return;
        }
        this.render(now);
        this.rafId = requestAnimationFrame(tick);
        return;
      }

      if (this.phase === 'revealed' && this.revealStartMs !== null) {
        this.revealProgress = clamp(
          (now - this.revealStartMs) / REVEAL_DURATION_MS,
          0,
          1,
        );
        this.render(now);
        if (this.revealProgress < 1) {
          this.rafId = requestAnimationFrame(tick);
        } else {
          this.revealStartMs = null;
          this.rafId = null;
        }
        return;
      }

      this.rafId = null;
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private cancelAnim(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /**
   * Draws a 12-blade sci-fi arcade mechanical iris (`#1B234A` / `#253063` blades
   * with subtle cyan edge highlights + dark overlap seams), leaving an exact circular
   * opening of radius `openR`.
   */
  private drawSciFiIris(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    housingR: number,
    openR: number,
  ): void {
    const r = clamp(openR, 0, housingR - 1);

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, housingR, 0, Math.PI * 2);
    ctx.clip();

    // Deep CRT aperture chamber interior
    ctx.fillStyle = '#070A16';
    ctx.fillRect(cx - housingR, cy - housingR, housingR * 2, housingR * 2);

    const twist = (r / Math.max(1, housingR)) * 0.58;
    const tangentLen = Math.sqrt(Math.max(0, housingR * housingR - r * r)) + 10;

    for (let i = 0; i < BLADE_COUNT; i++) {
      const a0 = (i / BLADE_COUNT) * Math.PI * 2 + twist;
      const a1 = ((i + 1) / BLADE_COUNT) * Math.PI * 2 + twist;
      const aOuter = a0 + 0.74;

      const tx = cx + Math.cos(a0) * r;
      const ty = cy + Math.sin(a0) * r;
      const nx = cx + Math.cos(a1) * r;
      const ny = cy + Math.sin(a1) * r;

      const dirX = -Math.sin(a0);
      const dirY = Math.cos(a0);
      const ex = tx + dirX * tangentLen;
      const ey = ty + dirY * tangentLen;

      const ox = cx + Math.cos(aOuter) * (housingR + 14);
      const oy = cy + Math.sin(aOuter) * (housingR + 14);

      // Alternating sci-fi arcade navy-indigo blades (#1B234A / #253063)
      const bladeGrad = ctx.createLinearGradient(tx, ty, ox, oy);
      if (i % 2 === 0) {
        bladeGrad.addColorStop(0, '#222D5E');
        bladeGrad.addColorStop(0.5, '#1B234A');
        bladeGrad.addColorStop(1, '#121836');
      } else {
        bladeGrad.addColorStop(0, '#2E3C7A');
        bladeGrad.addColorStop(0.5, '#253063');
        bladeGrad.addColorStop(1, '#182046');
      }

      ctx.fillStyle = bladeGrad;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(ex, ey);
      ctx.lineTo(ox, oy);
      ctx.lineTo(nx, ny);
      ctx.closePath();
      ctx.fill();

      // Subtle electric cyan bevel highlight along leading edge of each blade
      const normInX = -Math.cos(a0) * 1.15;
      const normInY = -Math.sin(a0) * 1.15;
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.28)';
      ctx.lineWidth = 0.95;
      ctx.beginPath();
      ctx.moveTo(tx + normInX, ty + normInY);
      ctx.lineTo(ex + normInX, ey + normInY);
      ctx.stroke();

      // Crisp dark mechanical overlap seam
      ctx.strokeStyle = 'rgba(5, 7, 17, 0.85)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(ex, ey);
      ctx.stroke();

      // Tiny recessed gold/cyan pivot rivet near outer housing edge
      if (housingR - r > 14) {
        const pinR = housingR - 7.5;
        const pinA = a0 + 0.34;
        const pxPin = cx + Math.cos(pinA) * pinR;
        const pyPin = cy + Math.sin(pinA) * pinR;
        ctx.beginPath();
        ctx.arc(pxPin, pyPin, 1.5, 0, Math.PI * 2);
        ctx.fillStyle = i % 3 === 0 ? 'rgba(255, 190, 11, 0.65)' : 'rgba(0, 240, 255, 0.35)';
        ctx.fill();
      }
    }

    // Re-punch exact circular inner aperture so diameter matches mathematical radius cleanly
    if (r > 1.5) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = '#070A16';
      ctx.fill();

      // Subtle inner CRT scanlines inside open chamber
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = 'rgba(0, 240, 255, 0.04)';
      for (let sy = cy - r; sy <= cy + r; sy += 3) {
        ctx.fillRect(cx - r, sy, r * 2, 1);
      }
      ctx.restore();
    }

    ctx.restore();
  }

  private render(now = performance.now()): void {
    if (!this.canvas || !this.ctx || !this.spec) return;
    const ctx = this.ctx;
    const { width, height, dpr } = this.metrics;
    const layout = this.getLayout();
    const { irisCx, irisCy, baseR, slider } = layout;

    const housingR = baseR * 1.18 * this.currentFrameScale;
    const outerBarrelR = housingR + 15;
    const revealEase = this.phase === 'revealed' ? easeOutCubic(this.revealProgress) : 0;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Retro Arcade Vector CRT backdrop
    drawOpticalStageBackdrop(ctx, width, height, 18);

    // 2. Sci-Fi Arcade Mechanical Iris Housing Barrel (decoy scale shifts subtly between flash & input!)
    // Hard arcade drop shadow
    ctx.beginPath();
    ctx.arc(irisCx + 4, irisCy + 5.5, outerBarrelR, 0, Math.PI * 2);
    ctx.fillStyle = CANVAS_PALETTE.plateShadowDeep;
    ctx.fill();

    // Outer beveled arcade barrel body
    const barrelGrad = ctx.createLinearGradient(
      irisCx - outerBarrelR,
      irisCy - outerBarrelR,
      irisCx + outerBarrelR,
      irisCy + outerBarrelR,
    );
    barrelGrad.addColorStop(0, '#222C58');
    barrelGrad.addColorStop(0.5, CANVAS_PALETTE.plateMetal);
    barrelGrad.addColorStop(1, '#0E1329');

    ctx.beginPath();
    ctx.arc(irisCx, irisCy, outerBarrelR, 0, Math.PI * 2);
    ctx.fillStyle = barrelGrad;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = CANVAS_PALETTE.plateBevel;
    ctx.stroke();

    // Knurled cyan/indigo sci-fi outer barrel notches
    ctx.save();
    const notchCount = 72;
    for (let i = 0; i < notchCount; i++) {
      const a = (i / notchCount) * Math.PI * 2;
      const isMajor = i % 6 === 0;
      const rIn = housingR + (isMajor ? 4.5 : 6.5);
      const rOut = outerBarrelR - 1.5;

      ctx.beginPath();
      ctx.moveTo(irisCx + Math.cos(a) * rIn, irisCy + Math.sin(a) * rIn);
      ctx.lineTo(irisCx + Math.cos(a) * rOut, irisCy + Math.sin(a) * rOut);
      ctx.strokeStyle = isMajor
        ? 'rgba(0, 240, 255, 0.45)'
        : 'rgba(90, 105, 153, 0.35)';
      ctx.lineWidth = isMajor ? 1.3 : 0.9;
      ctx.stroke();
    }
    ctx.restore();

    // Inner stepped collar
    ctx.beginPath();
    ctx.arc(irisCx, irisCy, housingR + 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#0C1023';
    ctx.fill();
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
    ctx.stroke();

    // Glowing Arcade Gold 12-o'clock index pip on outer barrel (#FFBE0B)
    const dotY = irisCy - (housingR + 9.8);
    ctx.save();
    ctx.shadowColor = 'rgba(255, 190, 11, 0.8)';
    ctx.shadowBlur = 7;
    ctx.beginPath();
    ctx.arc(irisCx, dotY, 3.8, 0, Math.PI * 2);
    ctx.fillStyle = CANVAS_PALETTE.gold;
    ctx.fill();
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = '#050711';
    ctx.stroke();
    ctx.restore();

    // 3. Phase-specific interior lens rendering
    let flashRemaining = 0;
    if (this.phase === 'flashing') {
      flashRemaining = clamp(
        1 - (now - this.phaseStartMs) / Math.max(1, this.spec.flashMs),
        0,
        1,
      );

      ctx.beginPath();
      ctx.arc(irisCx, irisCy, housingR, 0, Math.PI * 2);
      ctx.fillStyle = '#070A16';
      ctx.fill();

      const targetPx = this.spec.targetRadiusNorm * baseR;

      // Subtle cyan center crosshair reticle
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(irisCx - 9, px(irisCy));
      ctx.lineTo(irisCx + 9, px(irisCy));
      ctx.moveTo(px(irisCx), irisCy - 9);
      ctx.lineTo(px(irisCx), irisCy + 9);
      ctx.stroke();

      // Blazing Hot Arcade Cherry reference ring (#FF2A6D) with vector bloom
      ctx.save();
      ctx.shadowColor = 'rgba(255, 42, 109, 0.85)';
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.arc(irisCx, irisCy, targetPx, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 42, 109, 0.12)';
      ctx.fill();
      ctx.strokeStyle = CANVAS_PALETTE.truth;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.restore();

      // Inner crisp rose-white echo ring + 4 cardinal ticks (100% colorblind-safe)
      ctx.beginPath();
      ctx.arc(irisCx, irisCy, Math.max(2, targetPx - 4.5), 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 160, 195, 0.45)';
      ctx.lineWidth = 1;
      ctx.stroke();

      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2;
        ctx.beginPath();
        ctx.moveTo(
          irisCx + Math.cos(a) * (targetPx - 7.5),
          irisCy + Math.sin(a) * (targetPx - 7.5),
        );
        ctx.lineTo(
          irisCx + Math.cos(a) * (targetPx + 7.5),
          irisCy + Math.sin(a) * (targetPx + 7.5),
        );
        ctx.strokeStyle = CANVAS_PALETTE.gold;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      // Glowing cherry countdown progress ring along outer barrel rim
      ctx.save();
      ctx.shadowColor = 'rgba(255, 42, 109, 0.75)';
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.arc(
        irisCx,
        irisCy,
        outerBarrelR,
        -Math.PI * 0.5,
        -Math.PI * 0.5 + flashRemaining * Math.PI * 2,
      );
      ctx.strokeStyle = CANVAS_PALETTE.truth;
      ctx.lineWidth = 3.2;
      ctx.stroke();
      ctx.restore();
    } else {
      // Render 12-blade sci-fi arcade mechanical iris at current opening
      const openPx = this.currentIrisRadiusNorm * baseR;
      this.drawSciFiIris(ctx, irisCx, irisCy, housingR, openPx);

      // Subtle center vector crosshair inside open aperture
      if (openPx > 14) {
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(irisCx - 6, px(irisCy));
        ctx.lineTo(irisCx + 6, px(irisCy));
        ctx.moveTo(px(irisCx), irisCy - 6);
        ctx.lineTo(px(irisCx), irisCy + 6);
        ctx.stroke();
      }

      // On reveal: golden concentric ghost rings + blazing cherry reference ring
      if (this.phase === 'revealed' && this.reveal && this.reveal.details.kind === 'aperture') {
        const details: ApertureResultDetails = this.reveal.details;
        const ghosts = this.reveal.ghosts.slice(0, 150);
        const count = ghosts.length;

        if (count > 0) {
          ctx.save();
          ctx.strokeStyle = CANVAS_PALETTE.ghostStroke;
          ctx.lineWidth = 1.1;
          for (let i = 0; i < count; i++) {
            const threshold = (i / Math.max(1, count)) * 0.65;
            const alpha = clamp((revealEase - threshold) / 0.35, 0, 1);
            if (alpha <= 0) continue;
            const [rNorm] = ghosts[i].ghost as ApertureGhost;
            ctx.globalAlpha = alpha;
            ctx.beginPath();
            ctx.arc(irisCx, irisCy, rNorm * baseR, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.restore();
        }

        // Blazing Hot Arcade Cherry reference circle (#FF2A6D) unfurling smoothly
        const targetPx = details.targetRadiusNorm * baseR;
        ctx.save();
        ctx.strokeStyle = CANVAS_PALETTE.truth;
        ctx.shadowColor = 'rgba(255, 42, 109, 0.8)';
        ctx.shadowBlur = 9;
        ctx.lineWidth = 2.4;
        ctx.setLineDash([7, 4]);
        ctx.beginPath();
        ctx.arc(
          irisCx,
          irisCy,
          targetPx,
          -Math.PI * 0.5,
          -Math.PI * 0.5 + Math.PI * 2 * revealEase,
        );
        ctx.stroke();
        ctx.setLineDash([]);

        // Radial caliper delta bar between player opening and target circle
        if (revealEase > 0.4) {
          const pPx = details.actualRadiusNorm * baseR;
          ctx.strokeStyle = CANVAS_PALETTE.gold;
          ctx.shadowColor = 'rgba(255, 190, 11, 0.7)';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(irisCx + pPx, irisCy);
          ctx.lineTo(irisCx + targetPx, irisCy);
          ctx.stroke();

          // Crisp arcade reveal delta badge in top-right corner
          const isTight = Math.abs(details.signedDeltaPct) <= 2.0;
          const badgeAccent = isTight
            ? CANVAS_PALETTE.emerald
            : CANVAS_PALETTE.truth;
          const sign = details.signedDeltaPct >= 0 ? '+' : '';
          const deltaLabel = `DELTA ${sign}${details.signedDeltaPct.toFixed(1)}%`;
          ctx.shadowBlur = 0;
          ctx.font = `700 11px ${FONT_MONO}`;
          const tw = Math.ceil(ctx.measureText(deltaLabel).width) + 20;
          const th = 24;
          const bx = Math.round(width - tw - 16);
          const by = 24;

          ctx.fillStyle = '#04060F';
          ctx.fillRect(bx + 3, by + 3, tw, th);

          ctx.fillStyle = CANVAS_PALETTE.plateMetal;
          ctx.fillRect(bx, by, tw, th);
          ctx.strokeStyle = badgeAccent;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(px(bx), px(by), tw - 1, th - 1);

          ctx.fillStyle = badgeAccent;
          ctx.fillRect(bx + 1, by + 1, 3.5, th - 2);

          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(deltaLabel, bx + tw * 0.5 + 2, by + th * 0.5 + 0.5);
        }
        ctx.restore();
      }

      // Glowing Electric Cyan operator rim around live iris opening
      if (this.phase === 'adjusting' || this.phase === 'revealed') {
        ctx.save();
        ctx.shadowColor = 'rgba(0, 240, 255, 0.8)';
        ctx.shadowBlur = 9;
        ctx.beginPath();
        ctx.arc(irisCx, irisCy, Math.max(1.5, openPx), 0, Math.PI * 2);
        ctx.strokeStyle = CANVAS_PALETTE.operator;
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.restore();
      }
    }

    // Crisp inner barrel ring
    ctx.beginPath();
    ctx.arc(irisCx, irisCy, housingR, 0, Math.PI * 2);
    ctx.strokeStyle = CANVAS_PALETTE.operator;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // 4. Tactile Glowing Cyan/Gold Arcade Fader Slider (or Chunky Arcade Countdown Bar during flash!)
    this.renderArcadeFader(ctx, slider, flashRemaining);

    ctx.restore();
  }

  private renderArcadeFader(
    ctx: CanvasRenderingContext2D,
    slider: SliderGeometry,
    flashRemaining: number,
  ): void {
    const { trackLeft, trackRight, trackY, trackW } = slider;
    const interactive = this.phase === 'adjusting';
    const currentNorm = this.draftRadiusNorm ?? MIN_RADIUS_NORM;
    const frac = clamp(
      (currentNorm - MIN_RADIUS_NORM) / (MAX_RADIUS_NORM - MIN_RADIUS_NORM),
      0,
      1,
    );
    const thumbX = trackLeft + frac * trackW;

    ctx.save();

    // Status caption above arcade fader housing
    ctx.font =
      this.phase === 'flashing'
        ? `400 10px ${FONT_PIXEL}`
        : `600 11.5px ${FONT_SANS}`;
    ctx.fillStyle =
      this.phase === 'flashing'
        ? CANVAS_PALETTE.truth
        : interactive
          ? CANVAS_PALETTE.operator
          : CANVAS_PALETTE.inkMuted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    const statusText =
      this.phase === 'settling'
        ? 'Stand by for reference ring...'
        : this.phase === 'flashing'
          ? 'MEMORIZE RING DIAMETER!'
          : this.phase === 'closing'
            ? 'Iris locking shut...'
            : this.phase === 'revealed'
              ? 'Target ring & global calibration overlay'
              : 'Slide the arcade fader to match the remembered diameter';
    ctx.fillText(statusText, (trackLeft + trackRight) * 0.5, trackY - 22);

    // Chunky recessed arcade fader plate
    const platePadX = 24;
    const plateH = 34;
    const plateX = trackLeft - platePadX;
    const plateY = trackY - plateH * 0.5 + 1;
    const plateW = trackW + platePadX * 2;

    drawRoundedRectPath(ctx, plateX + 3, plateY + 3.5, plateW, plateH, 6);
    ctx.fillStyle = '#04060F';
    ctx.fill();

    drawRoundedRectPath(ctx, plateX, plateY, plateW, plateH, 6);
    ctx.fillStyle = CANVAS_PALETTE.plateMetal;
    ctx.fill();
    ctx.strokeStyle =
      this.phase === 'flashing'
        ? CANVAS_PALETTE.truth
        : interactive
          ? CANVAS_PALETTE.plateBevel
          : CANVAS_PALETTE.hairline;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // During flashing phase: chunky arcade countdown bar inside fader well!
    if (this.phase === 'flashing') {
      const barH = 14;
      const barY = trackY - barH * 0.5;
      drawRoundedRectPath(ctx, trackLeft, barY, trackW, barH, 4);
      ctx.fillStyle = '#070A16';
      ctx.fill();
      ctx.strokeStyle = CANVAS_PALETTE.truth;
      ctx.lineWidth = 1.25;
      ctx.stroke();

      const fillW = Math.max(0, (trackW - 4) * flashRemaining);
      if (fillW > 2) {
        const cdGrad = ctx.createLinearGradient(trackLeft, 0, trackRight, 0);
        cdGrad.addColorStop(0, CANVAS_PALETTE.truth);
        cdGrad.addColorStop(1, CANVAS_PALETTE.gold);
        drawRoundedRectPath(ctx, trackLeft + 2, barY + 2, fillW, barH - 4, 2.5);
        ctx.fillStyle = cdGrad;
        ctx.fill();
      }

      // Segmented arcade LED notches over countdown bar
      ctx.strokeStyle = 'rgba(7, 10, 22, 0.65)';
      ctx.lineWidth = 1.5;
      const segs = 16;
      for (let i = 1; i < segs; i++) {
        const sx = trackLeft + (i / segs) * trackW;
        ctx.beginPath();
        ctx.moveTo(px(sx), barY + 1);
        ctx.lineTo(px(sx), barY + barH - 1);
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    // Crisp unnumbered arcade scale ticks along lower track edge
    const tickCount = 32;
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= tickCount; i++) {
      const tx = trackLeft + (i / tickCount) * trackW;
      const isMajor = i % 8 === 0;
      const isMid = i % 4 === 0;
      const len = isMajor ? 5.5 : isMid ? 4 : 2.5;
      ctx.moveTo(px(tx), trackY + 7);
      ctx.lineTo(px(tx), trackY + 7 + len);
    }
    ctx.stroke();

    // Recessed fader slot groove
    const railH = 8;
    const railY = trackY - railH * 0.5 - 1;
    drawRoundedRectPath(ctx, trackLeft, railY, trackW, railH, 4);
    ctx.fillStyle = '#070A16';
    ctx.fill();
    ctx.strokeStyle = interactive ? CANVAS_PALETTE.plateBevel : CANVAS_PALETTE.hairline;
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // Glowing Electric Cyan active fader fill inside groove
    if (interactive || this.phase === 'revealed') {
      const fillW = Math.max(0, thumbX - trackLeft);
      if (fillW > 2) {
        const fillGrad = ctx.createLinearGradient(trackLeft, 0, thumbX, 0);
        fillGrad.addColorStop(0, 'rgba(0, 240, 255, 0.45)');
        fillGrad.addColorStop(1, CANVAS_PALETTE.operator);
        drawRoundedRectPath(ctx, trackLeft + 1.5, railY + 1.5, fillW - 1.5, railH - 3, 2.5);
        ctx.fillStyle = interactive ? fillGrad : 'rgba(0, 240, 255, 0.32)';
        ctx.fill();
      }
    }

    // End stop aperture symbols (small dot left, open ring right)
    ctx.strokeStyle = CANVAS_PALETTE.gold;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(trackLeft - 12, trackY - 1, 2.5, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(trackRight + 12, trackY - 1, 5.2, 0, Math.PI * 2);
    ctx.stroke();

    // Tactile glowing Cyan / Gold Arcade Fader Carriage Block
    const knobW = 36;
    const knobH = 26;
    const kx = Math.round(thumbX - knobW * 0.5);
    const ky = Math.round(trackY - knobH * 0.5 - 1);

    // Hard arcade carriage shadow
    drawRoundedRectPath(ctx, kx + 2, ky + 3, knobW, knobH, 4);
    ctx.fillStyle = '#04060F';
    ctx.fill();

    const isGrabbed = this.dragTarget === 'slider';
    const knobGrad = ctx.createLinearGradient(kx, ky, kx, ky + knobH);
    knobGrad.addColorStop(0, isGrabbed ? '#2E3D7E' : '#253166');
    knobGrad.addColorStop(0.5, '#192249');
    knobGrad.addColorStop(1, '#101633');

    ctx.save();
    if (interactive) {
      ctx.shadowColor = isGrabbed
        ? 'rgba(0, 240, 255, 0.8)'
        : 'rgba(255, 190, 11, 0.45)';
      ctx.shadowBlur = isGrabbed ? 10 : 6;
    }
    drawRoundedRectPath(ctx, kx, ky, knobW, knobH, 4);
    ctx.fillStyle = knobGrad;
    ctx.fill();
    ctx.strokeStyle = isGrabbed
      ? CANVAS_PALETTE.operator
      : interactive
        ? CANVAS_PALETTE.gold
        : CANVAS_PALETTE.plateBevel;
    ctx.lineWidth = isGrabbed ? 2 : 1.6;
    ctx.stroke();
    ctx.restore();

    // Crisp cyan top highlight on fader block
    ctx.beginPath();
    ctx.moveTo(kx + 4, px(ky + 2));
    ctx.lineTo(kx + knobW - 4, px(ky + 2));
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.45)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Grip ribs flanking center indicator jewel
    for (const dx of [-11, -7.5, 7.5, 11]) {
      ctx.beginPath();
      ctx.moveTo(px(thumbX + dx), ky + 6);
      ctx.lineTo(px(thumbX + dx), ky + knobH - 6);
      ctx.strokeStyle = 'rgba(255, 190, 11, 0.45)';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }

    // Glowing cyan/gold center alignment indicator jewel
    const jewelY = ky + knobH * 0.5 - 1;
    ctx.beginPath();
    ctx.moveTo(px(thumbX), jewelY + 3.8);
    ctx.lineTo(px(thumbX), ky + knobH - 2);
    ctx.strokeStyle = CANVAS_PALETTE.operator;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.save();
    ctx.shadowColor = 'rgba(0, 240, 255, 0.85)';
    ctx.shadowBlur = 6;
    ctx.beginPath();
    ctx.arc(thumbX, jewelY, 3.4, 0, Math.PI * 2);
    ctx.fillStyle = CANVAS_PALETTE.operator;
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(thumbX, jewelY, 1.3, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();

    ctx.restore();
  }
}
