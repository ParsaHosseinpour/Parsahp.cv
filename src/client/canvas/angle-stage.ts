import { normalizeAngleDeg } from '../../shared';
import type {
  AnyRawRoundInput,
  AnyRoundSpec,
  DeflectionGhost,
  DeflectionRawInput,
  DeflectionResultDetails,
  DeflectionRoundSpec,
  RoundRevealPayload,
} from '../../shared';
import { synth } from '../audio/synth';
import {
  CANVAS_PALETTE,
  clamp,
  drawMachinedScrew,
  drawOpticalStageBackdrop,
  easeOutCubic,
  FONT_MONO,
  FONT_SANS,
  prefersReducedMotion,
  px,
  syncCanvasSize,
} from './types';
import type { CanvasMetrics, StageCallbacks, StageController } from './types';

const REVEAL_DURATION_MS = 480;
const DEG_TO_RAD = Math.PI / 180;

export class AngleStage implements StageController {
  public readonly roundIdx = 1 as const;

  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private callbacks: StageCallbacks | null = null;
  private metrics: CanvasMetrics = { width: 1, height: 1, dpr: 1, cx: 0.5, cy: 0.5 };

  private spec: DeflectionRoundSpec | null = null;
  private reveal: RoundRevealPayload | null = null;

  private draftAngleDeg: number | null = null;
  private isDragging = false;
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
    canvas.style.cursor = 'grab';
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
    if (spec.roundIdx !== 1) return;
    this.spec = spec;
    this.reveal = null;
    this.draftAngleDeg = null;
    this.isDragging = false;
    this.activePointerId = null;
    this.lastDetentBucket = null;
    this.startedNotified = false;
    this.cancelAnim();

    if (existingResult) {
      this.reveal = existingResult;
      if (existingResult.details.kind === 'deflection') {
        this.draftAngleDeg = existingResult.details.actualDeg;
      }
      this.revealProgress = 1;
      this.revealStartMs = null;
      this.emitDraftState();
      this.render();
      return;
    }

    this.revealProgress = 0;
    this.emitDraftState();
    this.render();
  }

  public setReveal(revealData: RoundRevealPayload): void {
    this.reveal = revealData;
    if (revealData.details.kind === 'deflection') {
      this.draftAngleDeg = revealData.details.actualDeg;
    }
    this.isDragging = false;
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
    if (!this.spec || this.reveal || this.draftAngleDeg === null) {
      return null;
    }
    const payload: DeflectionRawInput = {
      angleDeg: Number(normalizeAngleDeg(this.draftAngleDeg).toFixed(2)),
    };
    synth.latch();
    this.callbacks?.onSubmit(payload);
    return payload;
  }

  public clearDraft(): void {
    if (this.reveal) return;
    this.draftAngleDeg = null;
    this.isDragging = false;
    this.lastDetentBucket = null;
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

  private getDialCenter(): { cx: number; cy: number } {
    return {
      cx: this.metrics.cx + 5,
      cy: this.metrics.cy + 4,
    };
  }

  private getGaugeRadius(): number {
    const minDim = Math.min(this.metrics.width - 32, this.metrics.height - 32);
    return Math.max(58, minDim * 0.34);
  }

  private polarToScreen(deg: number, radius: number): { x: number; y: number } {
    const { cx, cy } = this.getDialCenter();
    const rad = deg * DEG_TO_RAD;
    return {
      x: cx + Math.cos(rad) * radius,
      y: cy - Math.sin(rad) * radius,
    };
  }

  private pointerToAngleDeg(e: PointerEvent): number | null {
    if (!this.canvas) return null;
    const rect = this.canvas.getBoundingClientRect();
    const { cx, cy } = this.getDialCenter();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const dx = sx - cx;
    const dy = cy - sy;
    if (Math.hypot(dx, dy) < 6) {
      return this.draftAngleDeg;
    }
    const rad = Math.atan2(dy, dx);
    return normalizeAngleDeg((rad * 180) / Math.PI);
  }

  private updateAngle(newDeg: number): void {
    const norm = normalizeAngleDeg(newDeg);
    this.draftAngleDeg = norm;

    const bucket = Math.floor(norm / 3);
    if (this.lastDetentBucket !== null && bucket !== this.lastDetentBucket) {
      synth.detent(0.92 + (bucket % 5) * 0.03);
    }
    this.lastDetentBucket = bucket;
  }

  private emitDraftState(): void {
    if (!this.callbacks) return;
    if (this.reveal) {
      this.callbacks.onDraftState({
        hasDraft: true,
        canConfirm: false,
        phase: 'revealed',
      });
      return;
    }

    const hasDraft = this.draftAngleDeg !== null;
    this.callbacks.onDraftState({
      hasDraft,
      canConfirm: hasDraft,
      liveReadout: this.isDragging
        ? 'SWEEPING'
        : hasDraft
          ? 'VECTOR SET'
          : 'READY',
      phase: this.isDragging ? 'dragging' : hasDraft ? 'ready' : 'idle',
    });
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (!this.canvas || !this.spec || this.reveal) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    e.preventDefault();
    if (!this.startedNotified) {
      this.startedNotified = true;
      this.callbacks?.onRoundStart();
    }

    this.isDragging = true;
    this.activePointerId = e.pointerId;
    this.canvas.style.cursor = 'grabbing';
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }

    const angle = this.pointerToAngleDeg(e);
    if (angle !== null) {
      this.lastDetentBucket = Math.floor(angle / 3);
      this.draftAngleDeg = angle;
      synth.detent(1.0);
    }

    this.emitDraftState();
    this.render();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.isDragging || this.reveal) return;
    if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
      return;
    }

    e.preventDefault();
    const angle = this.pointerToAngleDeg(e);
    if (angle !== null) {
      this.updateAngle(angle);
      this.emitDraftState();
      this.render();
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.isDragging) return;
    if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
      return;
    }

    if (this.canvas) {
      this.canvas.style.cursor = 'grab';
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    }

    this.isDragging = false;
    this.activePointerId = null;
    this.emitDraftState();
    this.render();
  };

  private onPointerCancel = (e: PointerEvent): void => {
    this.onPointerUp(e);
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.spec || this.reveal) return;
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLTextAreaElement ||
      e.target instanceof HTMLButtonElement
    ) {
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      if (!this.startedNotified) {
        this.startedNotified = true;
        this.callbacks?.onRoundStart();
      }
      const step = e.shiftKey ? 5 : 0.5;
      const base = this.draftAngleDeg ?? 0;
      const delta = e.key === 'ArrowLeft' ? step : -step;
      this.updateAngle(base + delta);
      this.emitDraftState();
      this.render();
    }
  };

  private startAnimLoop(): void {
    this.cancelAnim();
    const tick = (now: number) => {
      if (this.revealStartMs === null) {
        this.rafId = null;
        return;
      }
      this.revealProgress = clamp((now - this.revealStartMs) / REVEAL_DURATION_MS, 0, 1);
      this.render();
      if (this.revealProgress < 1) {
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.revealStartMs = null;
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

  private render(): void {
    if (!this.canvas || !this.ctx || !this.spec) return;
    const ctx = this.ctx;
    const { width, height, dpr } = this.metrics;
    const { cx, cy } = this.getDialCenter();
    const R = this.getGaugeRadius();
    const revealEase = this.reveal ? easeOutCubic(this.revealProgress) : 0;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Retro Arcade Vector CRT backdrop
    drawOpticalStageBackdrop(ctx, width, height, 18);

    // 2. Classic Retro Arcade Radar Targeting Scope Housing
    const outerR = R + 17;
    const stepR = R + 6;

    // Hard arcade drop shadow beneath radar housing
    ctx.beginPath();
    ctx.arc(cx + 4, cy + 5.5, outerR, 0, Math.PI * 2);
    ctx.fillStyle = CANVAS_PALETTE.plateShadowDeep;
    ctx.fill();

    // Outer beveled radar bezel ring (#151B38 with #34437A chamfer)
    const bezelGrad = ctx.createLinearGradient(
      cx - outerR,
      cy - outerR,
      cx + outerR,
      cy + outerR,
    );
    bezelGrad.addColorStop(0, '#222C58');
    bezelGrad.addColorStop(0.5, CANVAS_PALETTE.plateMetal);
    bezelGrad.addColorStop(1, '#0E1329');

    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.fillStyle = bezelGrad;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = CANVAS_PALETTE.plateBevel;
    ctx.stroke();

    // Inner stepped collar
    ctx.beginPath();
    ctx.arc(cx, cy, stepR, 0, Math.PI * 2);
    ctx.fillStyle = '#0C1023';
    ctx.fill();
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.25)';
    ctx.stroke();

    // Four Arcade Gold cardinal pips/bolts on outer housing (zero degree ticks during blind aim!)
    for (let i = 0; i < 4; i++) {
      const deg = i * 90;
      const rv = this.polarToScreen(deg, R + 11.5);
      drawMachinedScrew(
        ctx,
        rv.x,
        rv.y,
        deg === 0 ? 3.8 : 3.0,
        deg === 0 ? 0 : Math.PI * 0.25 + i * 0.7,
        'brass',
      );
    }

    // Recessed Vector CRT Radar Well (#0A0F22)
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.fillStyle = '#0A0F22';
    ctx.fill();

    // Subtle concentric glowing cyan radar grid rings inside scope
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.clip();

    // Subtle radar CRT scanlines
    ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
    for (let y = cy - R; y <= cy + R; y += 3) {
      ctx.fillRect(cx - R, y, R * 2, 1);
    }

    // Concentric rangefinder rings (unmarked during blind aiming)
    for (const frac of [0.33, 0.66]) {
      ctx.beginPath();
      ctx.arc(cx, cy, R * frac, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.14)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();

    // Glowing cyan scope perimeter ring
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.strokeStyle = CANVAS_PALETTE.operator;
    ctx.shadowColor = 'rgba(0, 240, 255, 0.5)';
    ctx.shadowBlur = 7;
    ctx.lineWidth = 1.65;
    ctx.stroke();
    ctx.restore();

    // 3. On reveal: dramatic unfurl of glowing 360° cyan/gold radar protractor
    if (this.reveal && revealEase > 0) {
      const maxDeg = 360 * revealEase;
      ctx.save();
      for (let d = 0; d < maxDeg; d += 2) {
        const isCardinal = d % 90 === 0;
        const isMajor = d % 30 === 0;
        const isMid = d % 10 === 0;
        const tickLen = isCardinal ? 14 : isMajor ? 10 : isMid ? 6 : 3.5;

        const inner = this.polarToScreen(d, R - tickLen);
        const outer = this.polarToScreen(d, R - 0.5);
        ctx.beginPath();
        ctx.moveTo(inner.x, inner.y);
        ctx.lineTo(outer.x, outer.y);
        ctx.strokeStyle = isCardinal
          ? CANVAS_PALETTE.gold
          : isMajor
            ? CANVAS_PALETTE.operator
            : 'rgba(0, 240, 255, 0.35)';
        ctx.lineWidth = isCardinal ? 1.8 : isMajor ? 1.25 : 0.85;
        ctx.stroke();

        if (isCardinal) {
          const labelPt = this.polarToScreen(d, outerR + 15);
          ctx.font = `700 10.5px ${FONT_MONO}`;
          ctx.fillStyle = CANVAS_PALETTE.gold;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(
            `${d}°`,
            clamp(labelPt.x, 30, width - 22),
            clamp(labelPt.y, 26, height - 14),
          );
        }
      }
      ctx.restore();
    }

    // 4. Fixed 0° horizontal radar baseline in Arcade Gold
    const refEnd = this.polarToScreen(0, R);
    ctx.save();
    ctx.strokeStyle = CANVAS_PALETTE.gold;
    ctx.shadowColor = 'rgba(255, 190, 11, 0.45)';
    ctx.shadowBlur = 5;
    ctx.lineWidth = 1.9;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(refEnd.x, refEnd.y);
    ctx.stroke();

    // Glowing 0° index notch
    ctx.beginPath();
    ctx.moveTo(cx + R - 7, cy);
    ctx.lineTo(cx + R + 6, cy);
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.restore();

    if (!this.reveal) {
      ctx.save();
      ctx.font = `700 11.5px ${FONT_MONO}`;
      ctx.fillStyle = CANVAS_PALETTE.gold;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('0°', Math.min(width - 20, cx + outerR + 8), cy);

      // Subtle CCW sweep direction indicator near 0°
      const dirR = R * 0.36;
      ctx.beginPath();
      ctx.arc(cx, cy, dirR, -0.08, -0.38, true);
      ctx.strokeStyle = 'rgba(255, 190, 11, 0.65)';
      ctx.lineWidth = 1.25;
      ctx.stroke();
      const tip = this.polarToScreen(21.5, dirR);
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(tip.x + 5.5, tip.y + 1.2);
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(tip.x + 1.2, tip.y + 5.8);
      ctx.stroke();
      ctx.restore();
    }

    // 5. On reveal: golden ghost ray fan + translucent cherry error wedge + cherry target vector
    if (this.reveal && this.reveal.details.kind === 'deflection') {
      const details: DeflectionResultDetails = this.reveal.details;
      const ghosts = this.reveal.ghosts.slice(0, 150);
      const count = ghosts.length;

      // Golden ghost ray fan
      if (count > 0) {
        ctx.save();
        ctx.strokeStyle = CANVAS_PALETTE.ghostStroke;
        ctx.lineWidth = 1.1;
        for (let i = 0; i < count; i++) {
          const threshold = (i / Math.max(1, count)) * 0.65;
          const alpha = clamp((revealEase - threshold) / 0.35, 0, 1);
          if (alpha <= 0) continue;
          const [deg] = ghosts[i].ghost as DeflectionGhost;
          const p0 = this.polarToScreen(deg, 17);
          const p1 = this.polarToScreen(deg, R - 2);
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Translucent Hot Arcade Cherry angular error wedge
      const targetRad = -details.targetDeg * DEG_TO_RAD;
      const deltaRad = -details.signedDeltaDeg * DEG_TO_RAD * revealEase;
      const endRad = targetRad + deltaRad;
      const anticlockwise = details.signedDeltaDeg > 0;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, R * 0.88, targetRad, endRad, anticlockwise);
      ctx.closePath();
      ctx.fillStyle = 'rgba(255, 42, 109, 0.24)';
      ctx.fill();
      ctx.restore();

      // Target ground-truth vector in Hot Arcade Cherry (#FF2A6D)
      const targetTip = this.polarToScreen(details.targetDeg, R * revealEase);
      ctx.save();
      ctx.strokeStyle = CANVAS_PALETTE.truth;
      ctx.shadowColor = 'rgba(255, 42, 109, 0.78)';
      ctx.shadowBlur = 9;
      ctx.lineWidth = 2.25;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(targetTip.x, targetTip.y);
      ctx.stroke();
      ctx.setLineDash([]);

      if (revealEase > 0.5) {
        const rimDot = this.polarToScreen(details.targetDeg, R);
        ctx.beginPath();
        ctx.arc(rimDot.x, rimDot.y, 4.8, 0, Math.PI * 2);
        ctx.fillStyle = CANVAS_PALETTE.truth;
        ctx.fill();
        ctx.lineWidth = 1.25;
        ctx.strokeStyle = '#FFFFFF';
        ctx.stroke();

        const lbl = this.polarToScreen(details.targetDeg, outerR + 16);
        ctx.shadowBlur = 0;
        ctx.font = `700 11.5px ${FONT_MONO}`;
        ctx.fillStyle = CANVAS_PALETTE.truth;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          `${details.targetDeg}°`,
          clamp(lbl.x, 34, width - 26),
          clamp(lbl.y, 28, height - 16),
        );
      }
      ctx.restore();
    }

    // 6. Operator's Electric Cyan Aiming Vector Ray + glowing emitter grip ring
    if (this.draftAngleDeg !== null) {
      const deg = this.draftAngleDeg;
      const endRad = -deg * DEG_TO_RAD;

      ctx.save();
      // Glowing cyan sweep arc from 0° to turret ray (orients reflex angles > 180°)
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.25, 0, endRad, true);
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.52)';
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Draw glowing cyan turret aiming vector ray
      this.drawTurretVectorRay(ctx, cx, cy, R, deg);

      // Glowing gold/cyan aiming handle near ray tip (interactive before reveal)
      if (!this.reveal) {
        const handlePt = this.polarToScreen(deg, R * 0.78);
        this.drawAimingGripRing(ctx, handlePt.x, handlePt.y, this.isDragging);
      } else if (this.reveal.details.kind === 'deflection' && revealEase > 0.5) {
        const details = this.reveal.details;
        const offsetR =
          Math.abs(details.signedDeltaDeg) < 18 ? R * 0.70 : outerR + 16;
        const lbl = this.polarToScreen(details.actualDeg, offsetR);
        ctx.font = `700 11.5px ${FONT_MONO}`;
        ctx.fillStyle = CANVAS_PALETTE.operator;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          `${details.actualDeg.toFixed(1)}°`,
          clamp(lbl.x, 36, width - 28),
          clamp(lbl.y, 28, height - 16),
        );
      }
      ctx.restore();
    } else if (!this.reveal) {
      ctx.save();
      ctx.font = `600 12px ${FONT_SANS}`;
      ctx.fillStyle = CANVAS_PALETTE.inkMuted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        `Sweep the radar turret to aim ${this.spec.targetDeg}°`,
        this.metrics.cx,
        height - 18,
      );
      ctx.restore();
    }

    // 7. Chunky central arcade turret pivot hub
    this.drawTurretPivotHub(ctx, cx, cy, this.draftAngleDeg ?? 0);

    // 8. On reveal: crisp arcade delta readout badge in top-right corner
    if (this.reveal && this.reveal.details.kind === 'deflection' && revealEase > 0.45) {
      this.drawDeltaBadge(
        ctx,
        this.reveal.details,
        clamp((revealEase - 0.45) / 0.45, 0, 1),
      );
    }

    ctx.restore();
  }

  private drawTurretVectorRay(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    R: number,
    deg: number,
  ): void {
    const rad = -deg * DEG_TO_RAD;
    const tipLen = R - 1.5;
    const tailLen = Math.min(34, R * 0.25);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rad);

    // Rear turret stabilizer fin (dark chassis steel + gold counterbalance block)
    ctx.beginPath();
    ctx.moveTo(0, -3.5);
    ctx.lineTo(-tailLen + 6, -2.5);
    ctx.lineTo(-tailLen + 6, 2.5);
    ctx.lineTo(0, 3.5);
    ctx.closePath();
    ctx.fillStyle = '#263261';
    ctx.fill();
    ctx.strokeStyle = CANVAS_PALETTE.plateBevel;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    ctx.rect(-tailLen, -3.8, 8, 7.6);
    ctx.fillStyle = CANVAS_PALETTE.gold;
    ctx.fill();
    ctx.strokeStyle = '#070A16';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Electric Vector Cyan aiming beam with glow
    ctx.save();
    ctx.shadowColor = 'rgba(0, 240, 255, 0.85)';
    ctx.shadowBlur = 11;
    ctx.beginPath();
    ctx.moveTo(0, -3.4);
    ctx.lineTo(tipLen - 4, -1.2);
    ctx.lineTo(tipLen, 0);
    ctx.lineTo(tipLen - 4, 1.2);
    ctx.lineTo(0, 3.4);
    ctx.closePath();
    ctx.fillStyle = CANVAS_PALETTE.operator;
    ctx.fill();
    ctx.restore();

    // Hot white-cyan core spine along vector ray
    ctx.beginPath();
    ctx.moveTo(10, 0);
    ctx.lineTo(tipLen - 6, 0);
    ctx.strokeStyle = '#E0FDFF';
    ctx.lineWidth = 1.15;
    ctx.stroke();

    ctx.restore();
  }

  private drawAimingGripRing(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    active: boolean,
  ): void {
    const outerR = active ? 13 : 11;
    const innerR = active ? 6.8 : 5.8;

    ctx.save();
    ctx.shadowColor = active
      ? 'rgba(0, 240, 255, 0.85)'
      : 'rgba(255, 190, 11, 0.55)';
    ctx.shadowBlur = active ? 12 : 7;

    ctx.beginPath();
    ctx.arc(x, y, outerR, 0, Math.PI * 2);
    ctx.fillStyle = CANVAS_PALETTE.plateMetal;
    ctx.fill();
    ctx.lineWidth = 2.1;
    ctx.strokeStyle = active ? CANVAS_PALETTE.operator : CANVAS_PALETTE.gold;
    ctx.stroke();
    ctx.restore();

    // 8 arcade target notches on collar
    ctx.strokeStyle = active ? CANVAS_PALETTE.operator : CANVAS_PALETTE.gold;
    ctx.lineWidth = 1.1;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * (innerR + 1.2), y + Math.sin(a) * (innerR + 1.2));
      ctx.lineTo(x + Math.cos(a) * (outerR - 1), y + Math.sin(a) * (outerR - 1));
      ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(x, y, innerR, 0, Math.PI * 2);
    ctx.fillStyle = '#070A16';
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = CANVAS_PALETTE.operator;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(x, y, 2.3, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
  }

  private drawTurretPivotHub(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    angleDeg: number,
  ): void {
    ctx.save();

    // Hard hub drop shadow
    ctx.beginPath();
    ctx.arc(cx + 1.5, cy + 2.5, 14.5, 0, Math.PI * 2);
    ctx.fillStyle = CANVAS_PALETTE.plateShadowDeep;
    ctx.fill();

    // Chunky outer armored turret collar
    ctx.beginPath();
    ctx.arc(cx, cy, 14, 0, Math.PI * 2);
    ctx.fillStyle = CANVAS_PALETTE.plateMetal;
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = CANVAS_PALETTE.plateBevel;
    ctx.stroke();

    // Glowing Arcade Gold inner bearing race
    ctx.beginPath();
    ctx.arc(cx, cy, 9.8, 0, Math.PI * 2);
    ctx.fillStyle = '#0B0E1D';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = CANVAS_PALETTE.gold;
    ctx.stroke();

    // Rotating cyan turret core cap
    ctx.beginPath();
    ctx.arc(cx, cy, 5.6, 0, Math.PI * 2);
    ctx.fillStyle = '#1D2752';
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = CANVAS_PALETTE.operator;
    ctx.stroke();

    const slotRad = -angleDeg * DEG_TO_RAD;
    const slotHalf = 4.2;
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(slotRad) * slotHalf, cy - Math.sin(slotRad) * slotHalf);
    ctx.lineTo(cx + Math.cos(slotRad) * slotHalf, cy + Math.sin(slotRad) * slotHalf);
    ctx.strokeStyle = CANVAS_PALETTE.operator;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.restore();
  }

  private drawDeltaBadge(
    ctx: CanvasRenderingContext2D,
    details: DeflectionResultDetails,
    alpha: number,
  ): void {
    const { width } = this.metrics;
    const absErr = Math.abs(details.signedDeltaDeg);
    const isTight = absErr <= 1.5;
    const sign = details.signedDeltaDeg >= 0 ? '+' : '';
    const label =
      absErr < 0.05 ? 'DELTA 0.0°' : `DELTA ${sign}${details.signedDeltaDeg.toFixed(1)}°`;
    const accent = isTight ? CANVAS_PALETTE.emerald : CANVAS_PALETTE.truth;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = `700 11px ${FONT_MONO}`;
    const tw = Math.ceil(ctx.measureText(label).width) + 20;
    const th = 24;
    const bx = Math.round(width - tw - 16);
    const by = 24;

    ctx.fillStyle = '#04060F';
    ctx.fillRect(bx + 3, by + 3, tw, th);

    ctx.fillStyle = CANVAS_PALETTE.plateMetal;
    ctx.fillRect(bx, by, tw, th);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(px(bx), px(by), tw - 1, th - 1);

    ctx.fillStyle = accent;
    ctx.fillRect(bx + 1, by + 1, 3.5, th - 2);

    ctx.fillStyle = accent;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + tw * 0.5 + 2, by + th * 0.5 + 0.5);
    ctx.restore();
  }
}
