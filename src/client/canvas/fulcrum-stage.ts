import type {
  AnyRawRoundInput,
  AnyRoundSpec,
  FulcrumGhost,
  FulcrumRawInput,
  FulcrumResultDetails,
  FulcrumRoundSpec,
  Point,
  RoundRevealPayload,
} from '../../shared';
import { synth } from '../audio/synth';
import { drawTouchLoupe } from './loupe';
import {
  CANVAS_PALETTE,
  clamp,
  drawMachinedHatch,
  drawOpticalStageBackdrop,
  drawRoundedRectPath,
  easeOutBack,
  easeOutCubic,
  FONT_MONO,
  FONT_PIXEL,
  FONT_SANS,
  prefersReducedMotion,
  px,
  syncCanvasSize,
} from './types';
import type { CanvasMetrics, StageCallbacks, StageController } from './types';

const REVEAL_DURATION_MS = 520;

export class FulcrumStage implements StageController {
  public readonly roundIdx = 2 as const;

  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private callbacks: StageCallbacks | null = null;
  private metrics: CanvasMetrics = { width: 1, height: 1, dpr: 1, cx: 0.5, cy: 0.5 };

  private spec: FulcrumRoundSpec | null = null;
  private reveal: RoundRevealPayload | null = null;

  private draftPin: Point | null = null;
  private hoverScreen: Point | null = null;
  private isDragging = false;
  private activePointerId: number | null = null;
  private activeTouchScreen: Point | null = null;
  private lastDetentPin: Point | null = null;
  private startedNotified = false;

  private rafId: number | null = null;
  private revealStartMs: number | null = null;
  private revealProgress = 1;

  public mount(canvas: HTMLCanvasElement, callbacks: StageCallbacks): void {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.callbacks = callbacks;

    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'crosshair';
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerCancel);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    canvas.addEventListener('keydown', this.onKeyDown);

    this.resize();
  }

  public setRound(
    spec: AnyRoundSpec,
    existingResult?: RoundRevealPayload | null,
  ): void {
    if (spec.roundIdx !== 2) return;
    this.spec = spec;
    this.reveal = null;
    this.draftPin = null;
    this.hoverScreen = null;
    this.isDragging = false;
    this.activePointerId = null;
    this.activeTouchScreen = null;
    this.lastDetentPin = null;
    this.startedNotified = false;
    this.cancelAnim();

    if (existingResult) {
      this.reveal = existingResult;
      if (existingResult.details.kind === 'fulcrum') {
        this.draftPin = { ...existingResult.details.pin };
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
    if (revealData.details.kind === 'fulcrum') {
      this.draftPin = { ...revealData.details.pin };
      synth.balanceChime(revealData.details.isLevel);
    } else {
      synth.balanceChime(revealData.errorVal <= 1.5);
    }
    this.isDragging = false;
    this.activePointerId = null;
    this.activeTouchScreen = null;
    this.hoverScreen = null;
    this.revealStartMs = performance.now();
    this.revealProgress = 0;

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
    if (!this.spec || this.reveal || !this.draftPin) {
      return null;
    }
    const payload: FulcrumRawInput = {
      x: clamp(Number(this.draftPin.x.toFixed(4)), -1.9, 1.9),
      y: clamp(Number(this.draftPin.y.toFixed(4)), -1.9, 1.9),
    };
    synth.latch();
    this.callbacks?.onSubmit(payload);
    return payload;
  }

  public clearDraft(): void {
    if (this.reveal) return;
    this.draftPin = null;
    this.isDragging = false;
    this.activeTouchScreen = null;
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
      this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
      this.canvas.removeEventListener('keydown', this.onKeyDown);
    }
    this.canvas = null;
    this.ctx = null;
    this.callbacks = null;
  }

  private getScale(): number {
    const minDim = Math.min(this.metrics.width - 32, this.metrics.height - 44);
    return Math.max(44, minDim * 0.365);
  }

  private toScreen(p: Point): Point {
    const scale = this.getScale();
    return {
      x: this.metrics.cx + 6 + p.x * scale,
      y: this.metrics.cy - 2 - p.y * scale,
    };
  }

  private toWorld(sx: number, sy: number): Point {
    const scale = this.getScale();
    return {
      x: clamp((sx - (this.metrics.cx + 6)) / scale, -1.5, 1.5),
      y: clamp((this.metrics.cy - 2 - sy) / scale, -1.5, 1.5),
    };
  }

  private getPointerCss(e: PointerEvent): Point {
    if (!this.canvas) return { x: 0, y: 0 };
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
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

    const hasPin = this.draftPin !== null;
    this.callbacks.onDraftState({
      hasDraft: hasPin,
      canConfirm: hasPin && !this.isDragging,
      liveReadout: this.isDragging
        ? 'TARGETING'
        : hasPin
          ? 'CORE PINNED'
          : 'READY',
      phase: this.isDragging ? 'dragging' : hasPin ? 'ready' : 'idle',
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

    const screenPt = this.getPointerCss(e);
    const worldPt = this.toWorld(screenPt.x, screenPt.y);

    this.isDragging = true;
    this.activePointerId = e.pointerId;
    this.draftPin = worldPt;
    this.lastDetentPin = { ...worldPt };
    this.activeTouchScreen = e.pointerType === 'touch' ? screenPt : null;
    this.hoverScreen = null;

    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }

    synth.detent(1.0);
    this.emitDraftState();
    this.render();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.canvas || !this.spec || this.reveal) return;
    const screenPt = this.getPointerCss(e);

    if (!this.isDragging) {
      if (e.pointerType === 'mouse') {
        this.hoverScreen = screenPt;
        this.render();
      }
      return;
    }

    if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
      return;
    }

    e.preventDefault();
    const worldPt = this.toWorld(screenPt.x, screenPt.y);
    this.draftPin = worldPt;
    this.activeTouchScreen = e.pointerType === 'touch' ? screenPt : null;

    if (
      this.lastDetentPin &&
      Math.hypot(
        worldPt.x - this.lastDetentPin.x,
        worldPt.y - this.lastDetentPin.y,
      ) >= 0.065
    ) {
      synth.detent(0.95);
      this.lastDetentPin = { ...worldPt };
    }

    this.emitDraftState();
    this.render();
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.isDragging) return;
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
    this.isDragging = false;
    this.activePointerId = null;
    this.activeTouchScreen = null;
    synth.detent(1.15);
    this.emitDraftState();
    this.render();
  };

  private onPointerCancel = (e: PointerEvent): void => {
    this.onPointerUp(e);
  };

  private onPointerLeave = (): void => {
    if (!this.isDragging && this.hoverScreen) {
      this.hoverScreen = null;
      this.render();
    }
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.spec || this.reveal) return;
    if (
      e.key !== 'ArrowLeft' &&
      e.key !== 'ArrowRight' &&
      e.key !== 'ArrowUp' &&
      e.key !== 'ArrowDown'
    ) {
      return;
    }
    e.preventDefault();
    if (!this.startedNotified) {
      this.startedNotified = true;
      this.callbacks?.onRoundStart();
    }

    const base = this.draftPin ?? { x: 0, y: 0 };
    const step = e.shiftKey ? 0.01 : 0.05;
    let dx = 0;
    let dy = 0;
    if (e.key === 'ArrowLeft') dx = -step;
    if (e.key === 'ArrowRight') dx = step;
    if (e.key === 'ArrowUp') dy = step;
    if (e.key === 'ArrowDown') dy = -step;

    this.draftPin = {
      x: clamp(base.x + dx, -1.5, 1.5),
      y: clamp(base.y + dy, -1.5, 1.5),
    };
    synth.detent(0.98);
    this.emitDraftState();
    this.render();
  };

  private startAnimLoop(): void {
    this.cancelAnim();
    const tick = (now: number) => {
      if (this.revealStartMs === null) {
        this.rafId = null;
        return;
      }
      this.revealProgress = clamp(
        (now - this.revealStartMs) / REVEAL_DURATION_MS,
        0,
        1,
      );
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

  private traceScreenPoly(
    ctx: CanvasRenderingContext2D,
    pts: readonly Point[],
    offsetX = 0,
    offsetY = 0,
  ): void {
    if (pts.length < 3) return;
    ctx.beginPath();
    ctx.moveTo(pts[0].x + offsetX, pts[0].y + offsetY);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x + offsetX, pts[i].y + offsetY);
    }
    ctx.closePath();
  }

  private projectTippedPoint(
    worldPt: Point,
    details: FulcrumResultDetails | null,
    tipAmount: number,
  ): Point {
    const base = this.toScreen(worldPt);
    if (!details || details.isLevel || tipAmount <= 0) {
      return base;
    }

    const vx = details.tipVector.x;
    const vy = -details.tipVector.y;
    const vLen = Math.hypot(vx, vy);
    if (vLen < 1e-6) return base;

    const ux = vx / vLen;
    const uy = vy / vLen;

    const pinScreen = this.toScreen(details.pin);
    const rx = base.x - pinScreen.x;
    const ry = base.y - pinScreen.y;

    const mag = clamp(details.distance / Math.max(0.2, details.dChar), 0.015, 0.35);
    const rotRad = clamp(vx * 0.24, -0.095, 0.095) * tipAmount;
    const cosR = Math.cos(rotRad);
    const sinR = Math.sin(rotRad);
    const rrx = rx * cosR - ry * sinR;
    const rry = rx * sinR + ry * cosR;

    const along = rrx * ux + rry * uy;
    const perp = -rrx * uy + rry * ux;

    const tiltRad = clamp(mag * 1.18, 0.09, 0.38) * tipAmount;
    const foreshorten = Math.cos(tiltRad);
    const shift = Math.sin(tiltRad) * 19;

    const newAlong = along * foreshorten + shift;
    return {
      x: pinScreen.x + newAlong * ux - perp * uy,
      y: pinScreen.y + newAlong * uy + perp * ux,
    };
  }

  private drawBilletEdgeBevels(
    ctx: CanvasRenderingContext2D,
    screenPts: readonly Point[],
    isLevelGlow: boolean,
  ): void {
    if (screenPts.length < 3) return;
    let area2 = 0;
    for (let i = 0; i < screenPts.length; i++) {
      const a = screenPts[i];
      const b = screenPts[(i + 1) % screenPts.length];
      area2 += a.x * b.y - b.x * a.y;
    }
    const sign = area2 >= 0 ? 1 : -1;
    const lx = -0.7071;
    const ly = -0.7071;

    ctx.save();
    this.traceScreenPoly(ctx, screenPts);
    ctx.clip();
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';

    for (let i = 0; i < screenPts.length; i++) {
      const a = screenPts[i];
      const b = screenPts[(i + 1) % screenPts.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const outNx = (sign * dy) / len;
      const outNy = (-sign * dx) / len;
      const dot = outNx * lx + outNy * ly;
      const inX = -outNx * 1.4;
      const inY = -outNy * 1.4;

      if (dot > 0.12) {
        ctx.strokeStyle = isLevelGlow
          ? `rgba(43, 255, 136, ${(0.38 + dot * 0.4).toFixed(2)})`
          : `rgba(0, 240, 255, ${(0.28 + dot * 0.36).toFixed(2)})`;
      } else if (dot < -0.15) {
        ctx.strokeStyle = `rgba(4, 6, 15, ${(0.40 + -dot * 0.4).toFixed(2)})`;
      } else {
        continue;
      }

      ctx.beginPath();
      ctx.moveTo(a.x + inX, a.y + inY);
      ctx.lineTo(b.x + inX, b.y + inY);
      ctx.stroke();
    }
    ctx.restore();
  }

  private render(): void {
    if (!this.canvas || !this.ctx || !this.spec) return;
    const ctx = this.ctx;
    const { width, height, dpr } = this.metrics;
    const scale = this.getScale();
    const center = this.toScreen({ x: 0, y: 0 });

    const details: FulcrumResultDetails | null =
      this.reveal && this.reveal.details.kind === 'fulcrum'
        ? this.reveal.details
        : null;
    const revealEase = this.reveal ? easeOutCubic(this.revealProgress) : 0;
    const tipEase =
      details && !details.isLevel ? easeOutBack(this.revealProgress) : 0;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Retro Arcade Vector CRT backdrop
    drawOpticalStageBackdrop(ctx, width, height, 18);

    const screenPoly = this.spec.polygon.map((p) =>
      this.projectTippedPoint(p, details, tipEase),
    );

    // 2. Dynamic glow/drop shadow beneath core plate (shifts toward heavy side on tilt!)
    let shadowDx = 5;
    let shadowDy = 6.5;
    if (details && !details.isLevel && tipEase > 0.01) {
      const vx = details.tipVector.x;
      const vy = -details.tipVector.y;
      const vLen = Math.hypot(vx, vy) || 1;
      const clampedTip = clamp(tipEase, 0, 1.15);
      shadowDx = 5 + (vx / vLen) * 8 * clampedTip;
      shadowDy = 6.5 + (vy / vLen) * 8 * clampedTip;
    }

    ctx.save();
    if (details && !details.isLevel && tipEase > 0.05) {
      ctx.shadowColor = 'rgba(255, 190, 11, 0.35)';
      ctx.shadowBlur = 14;
    } else if (details && details.isLevel && revealEase > 0.05) {
      ctx.shadowColor = 'rgba(43, 255, 136, 0.45)';
      ctx.shadowBlur = 16;
    }
    this.traceScreenPoly(ctx, screenPoly, shadowDx, shadowDy);
    ctx.fillStyle = CANVAS_PALETTE.plateShadowDeep;
    ctx.fill();
    ctx.restore();

    // 3. Beveled plate thickness skirt
    const thicknessDx =
      details && !details.isLevel && tipEase > 0.02
        ? (details.tipVector.x / (Math.hypot(details.tipVector.x, details.tipVector.y) || 1)) *
            6 *
            clamp(tipEase, 0, 1)
        : 2;
    const thicknessDy =
      details && !details.isLevel && tipEase > 0.02
        ? (-details.tipVector.y / (Math.hypot(details.tipVector.x, details.tipVector.y) || 1)) *
            6 *
            clamp(tipEase, 0, 1) +
          2.5 * clamp(tipEase, 0, 1)
        : 2.8;

    this.traceScreenPoly(ctx, screenPoly, thicknessDx, thicknessDy);
    ctx.fillStyle = '#0D132B';
    ctx.fill();
    ctx.strokeStyle = CANVAS_PALETTE.plateBevel;
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // 4. Glowing beveled geometric core plate (#161D3D + vector mesh hatch)
    const plateGrad = ctx.createLinearGradient(
      center.x - scale,
      center.y - scale,
      center.x + scale,
      center.y + scale,
    );
    plateGrad.addColorStop(0, '#1E2855');
    plateGrad.addColorStop(0.5, CANVAS_PALETTE.billetFace);
    plateGrad.addColorStop(1, '#101633');

    this.traceScreenPoly(ctx, screenPoly);
    ctx.fillStyle = plateGrad;
    ctx.fill();

    ctx.save();
    this.traceScreenPoly(ctx, screenPoly);
    ctx.clip();

    drawMachinedHatch(
      ctx,
      center.x - scale * 1.3,
      center.y - scale * 1.3,
      center.x + scale * 1.3,
      center.y + scale * 1.3,
      8,
      'rgba(74, 94, 168, 0.30)',
    );

    // Emerald phosphor flash overlay when dead-level BALANCED!
    if (details && details.isLevel && revealEase > 0) {
      ctx.fillStyle = `rgba(43, 255, 136, ${(0.14 * revealEase).toFixed(3)})`;
      ctx.fillRect(
        center.x - scale * 1.4,
        center.y - scale * 1.4,
        scale * 2.8,
        scale * 2.8,
      );
    }

    ctx.restore();

    const isLevelGlow = Boolean(details && details.isLevel && revealEase > 0.1);
    this.drawBilletEdgeBevels(ctx, screenPoly, isLevelGlow);

    // Neon core plate perimeter outline
    ctx.save();
    this.traceScreenPoly(ctx, screenPoly);
    ctx.strokeStyle = isLevelGlow
      ? CANVAS_PALETTE.emerald
      : details && !details.isLevel
        ? CANVAS_PALETTE.gold
        : '#6EEBFF';
    ctx.shadowColor = isLevelGlow
      ? 'rgba(43, 255, 136, 0.72)'
      : details && !details.isLevel
        ? 'rgba(255, 190, 11, 0.52)'
        : 'rgba(0, 240, 255, 0.45)';
    ctx.shadowBlur = isLevelGlow ? 12 : 7;
    ctx.lineWidth = 1.9;
    ctx.lineJoin = 'miter';
    ctx.stroke();
    ctx.restore();

    // 5. Desktop hover arcade crosshair reticle before lock-in
    if (!this.reveal && !this.isDragging && this.hoverScreen) {
      const h = this.hoverScreen;
      ctx.save();
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.42)';
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(px(h.x), 20);
      ctx.lineTo(px(h.x), height - 18);
      ctx.moveTo(20, px(h.y));
      ctx.lineTo(width - 18, px(h.y));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // 6. On reveal: glowing golden ghost pin cloud (up to 150)
    if (this.reveal && details) {
      const ghosts = this.reveal.ghosts.slice(0, 150);
      const count = ghosts.length;
      if (count > 0) {
        ctx.save();
        for (let i = 0; i < count; i++) {
          const threshold = (i / Math.max(1, count)) * 0.65;
          const alpha = clamp((revealEase - threshold) / 0.35, 0, 1);
          if (alpha <= 0) continue;
          const [gx, gy] = ghosts[i].ghost as FulcrumGhost;
          const gp = this.projectTippedPoint({ x: gx, y: gy }, details, tipEase);

          ctx.globalAlpha = alpha;
          ctx.beginPath();
          ctx.arc(gp.x, gp.y, 2.2, 0, Math.PI * 2);
          ctx.fillStyle = CANVAS_PALETTE.ghostFill;
          ctx.fill();
        }
        ctx.restore();
      }

      // 7. Amber/Gold heavy tip vector arrow from player pin to exact centroid
      const pinPt = this.toScreen(details.pin);
      const centPt = this.projectTippedPoint(details.centroid, details, tipEase);

      const dx = centPt.x - pinPt.x;
      const dy = centPt.y - pinPt.y;
      const distPx = Math.hypot(dx, dy);

      if (distPx > 3) {
        const curEndX = pinPt.x + dx * revealEase;
        const curEndY = pinPt.y + dy * revealEase;

        ctx.save();
        ctx.strokeStyle = CANVAS_PALETTE.gold;
        ctx.shadowColor = 'rgba(255, 190, 11, 0.7)';
        ctx.shadowBlur = 7;
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.moveTo(pinPt.x, pinPt.y);
        ctx.lineTo(curEndX, curEndY);
        ctx.stroke();
        ctx.setLineDash([]);

        if (!details.isLevel && distPx > 14 && revealEase > 0.55) {
          const ux = dx / distPx;
          const uy = dy / distPx;
          const headLen = 9;
          ctx.fillStyle = CANVAS_PALETTE.gold;
          ctx.beginPath();
          ctx.moveTo(curEndX, curEndY);
          ctx.lineTo(
            curEndX - ux * headLen - uy * 4.5,
            curEndY - uy * headLen + ux * 4.5,
          );
          ctx.lineTo(
            curEndX - ux * headLen + uy * 4.5,
            curEndY - uy * headLen - ux * 4.5,
          );
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }

      // 8. Exact ground-truth cherry core reticle (#FF2A6D)
      ctx.save();
      ctx.globalAlpha = revealEase;
      ctx.strokeStyle = CANVAS_PALETTE.truth;
      ctx.shadowColor = 'rgba(255, 42, 109, 0.78)';
      ctx.shadowBlur = 8;
      ctx.lineWidth = 1.9;

      ctx.beginPath();
      ctx.moveTo(centPt.x - 13, centPt.y);
      ctx.lineTo(centPt.x - 4.5, centPt.y);
      ctx.moveTo(centPt.x + 4.5, centPt.y);
      ctx.lineTo(centPt.x + 13, centPt.y);
      ctx.moveTo(centPt.x, centPt.y - 13);
      ctx.lineTo(centPt.x, centPt.y - 4.5);
      ctx.moveTo(centPt.x, centPt.y + 4.5);
      ctx.lineTo(centPt.x, centPt.y + 13);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(centPt.x, centPt.y, 7.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(centPt.x, centPt.y, 2.3, 0, Math.PI * 2);
      ctx.fillStyle = CANVAS_PALETTE.truth;
      ctx.fill();
      ctx.restore();

      // 9. Arcade level bar indicator (flashes emerald BALANCED! or tilted amber/cherry!)
      if (revealEase > 0.35) {
        this.drawArcadeLevelBar(
          ctx,
          details,
          clamp((revealEase - 0.35) / 0.5, 0, 1),
        );
      }
    }

    // 10. Operator's glowing electric cyan core pin
    if (this.draftPin) {
      const pt = this.toScreen(this.draftPin);
      this.drawCyanCorePin(ctx, pt, this.isDragging, Boolean(this.reveal));
    } else if (!this.reveal) {
      ctx.save();
      ctx.font = `600 12px ${FONT_SANS}`;
      ctx.fillStyle = CANVAS_PALETTE.inkMuted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        'Tap or drag to drop your cyan core pin on the center of mass',
        this.metrics.cx,
        height - 20,
      );
      ctx.restore();
    }

    // 11. Mobile glowing cyan/gold Arcade Targeting Zoom Scope (56px above thumb)
    if (this.activeTouchScreen && this.isDragging && !this.reveal) {
      drawTouchLoupe(ctx, this.canvas, dpr, {
        touchX: this.activeTouchScreen.x,
        touchY: this.activeTouchScreen.y,
        canvasWidth: width,
        canvasHeight: height,
        zoom: 2.0,
        radius: 41,
        offsetY: 56,
        reticleColor: CANVAS_PALETTE.operator,
      });
    }

    ctx.restore();
  }

  private drawCyanCorePin(
    ctx: CanvasRenderingContext2D,
    pt: Point,
    active: boolean,
    isRevealed: boolean,
  ): void {
    ctx.save();

    // Glowing arcade sight ring + guide crosshairs while aiming
    if (!isRevealed) {
      const outerSight = active ? 22 : 17;
      ctx.strokeStyle = active
        ? 'rgba(0, 240, 255, 0.7)'
        : 'rgba(0, 240, 255, 0.42)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, outerSight, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(pt.x - (outerSight + 8), pt.y);
      ctx.lineTo(pt.x - 10, pt.y);
      ctx.moveTo(pt.x + 10, pt.y);
      ctx.lineTo(pt.x + (outerSight + 8), pt.y);
      ctx.moveTo(pt.x, pt.y - (outerSight + 8));
      ctx.lineTo(pt.x, pt.y - 10);
      ctx.moveTo(pt.x, pt.y + 10);
      ctx.lineTo(pt.x, pt.y + (outerSight + 8));
      ctx.stroke();
    }

    const outerR = active ? 10 : 8.8;

    // Hard pin shadow
    ctx.beginPath();
    ctx.arc(pt.x + 2, pt.y + 2.5, outerR, 0, Math.PI * 2);
    ctx.fillStyle = CANVAS_PALETTE.plateShadowDeep;
    ctx.fill();

    // Glowing Arcade Gold outer collar
    ctx.save();
    ctx.shadowColor = active
      ? 'rgba(0, 240, 255, 0.85)'
      : 'rgba(0, 240, 255, 0.55)';
    ctx.shadowBlur = active ? 12 : 8;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, outerR, 0, Math.PI * 2);
    ctx.fillStyle = CANVAS_PALETTE.plateMetal;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = CANVAS_PALETTE.gold;
    ctx.stroke();
    ctx.restore();

    // Electric Vector Cyan inner core ring
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 5.4, 0, Math.PI * 2);
    ctx.fillStyle = '#070A16';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = CANVAS_PALETTE.operator;
    ctx.stroke();

    // Hot white-cyan core spark
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 2.3, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();

    ctx.restore();
  }

  private drawArcadeLevelBar(
    ctx: CanvasRenderingContext2D,
    details: FulcrumResultDetails,
    alpha: number,
  ): void {
    const { cx, height } = this.metrics;
    const isLevel = details.isLevel;
    const errPct = (details.distance / Math.max(1e-6, details.dChar)) * 100;
    const statusWord = isLevel ? 'BALANCED!' : 'TILTED';
    const errText = `±${errPct.toFixed(1)}%`;
    const accent = isLevel ? CANVAS_PALETTE.emerald : CANVAS_PALETTE.truth;

    ctx.save();
    ctx.globalAlpha = alpha;

    ctx.font = `400 10px ${FONT_PIXEL}`;
    const wordW = ctx.measureText(statusWord).width;
    ctx.font = `700 11.5px ${FONT_MONO}`;
    const errW = ctx.measureText(errText).width;

    const vialW = 50;
    const padX = 12;
    const boxW = Math.ceil(vialW + wordW + errW + padX * 3 + 12);
    const boxH = 32;
    const bx = Math.round(cx - boxW * 0.5);
    const by = Math.round(height - boxH - 12);

    // Hard drop shadow
    drawRoundedRectPath(ctx, bx + 3, by + 3, boxW, boxH, 6);
    ctx.fillStyle = '#04060F';
    ctx.fill();

    // Glowing arcade bar frame
    ctx.save();
    if (isLevel) {
      ctx.shadowColor = 'rgba(43, 255, 136, 0.55)';
      ctx.shadowBlur = 10;
    }
    drawRoundedRectPath(ctx, bx, by, boxW, boxH, 6);
    ctx.fillStyle = CANVAS_PALETTE.plateMetal;
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.75;
    ctx.stroke();
    ctx.restore();

    // Neon bubble level tube
    const vx = bx + padX;
    const vy = by + boxH * 0.5;
    const vialH = 12;

    drawRoundedRectPath(ctx, vx, vy - vialH * 0.5, vialW, vialH, 3);
    ctx.fillStyle = '#070A16';
    ctx.fill();
    ctx.strokeStyle = CANVAS_PALETTE.plateBevel;
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // Gold tube end caps
    ctx.fillStyle = CANVAS_PALETTE.gold;
    ctx.fillRect(vx + 1, vy - vialH * 0.5 + 1, 3.5, vialH - 2);
    ctx.fillRect(vx + vialW - 4.5, vy - vialH * 0.5 + 1, 3.5, vialH - 2);

    // Glowing phosphor bubble inside tube
    const bubbleOffset = isLevel
      ? 0
      : clamp(details.tipVector.x * 22, -(vialW * 0.28), vialW * 0.28);
    const bubbleX = vx + vialW * 0.5 + bubbleOffset;
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur = 6;
    drawRoundedRectPath(ctx, bubbleX - 6, vy - 3.6, 12, 7.2, 3.5);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.restore();

    // Center level witness ticks
    ctx.strokeStyle = CANVAS_PALETTE.inkPrimary;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(px(vx + vialW * 0.5 - 7), vy - vialH * 0.5);
    ctx.lineTo(px(vx + vialW * 0.5 - 7), vy + vialH * 0.5);
    ctx.moveTo(px(vx + vialW * 0.5 + 7), vy - vialH * 0.5);
    ctx.lineTo(px(vx + vialW * 0.5 + 7), vy + vialH * 0.5);
    ctx.stroke();

    // BALANCED! / TILTED pixel callout + tabular offset
    ctx.fillStyle = accent;
    ctx.font = `400 10px ${FONT_PIXEL}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(statusWord, vx + vialW + 10, vy + 0.5);

    ctx.fillStyle = CANVAS_PALETTE.inkPrimary;
    ctx.font = `700 11.5px ${FONT_MONO}`;
    ctx.fillText(errText, vx + vialW + 10 + wordW + 8, vy + 0.5);

    ctx.restore();
  }
}
