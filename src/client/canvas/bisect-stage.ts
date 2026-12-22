import {
  clipPolygonHalfPlane,
  evaluateBisectCut,
  lineFromAngleOffset,
  polygonCentroid,
} from '../../shared';
import type {
  AnyRawRoundInput,
  AnyRoundSpec,
  BisectGhost,
  BisectRawInput,
  BisectResultDetails,
  BisectRoundSpec,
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
  easeOutCubic,
  FONT_MONO,
  FONT_SANS,
  prefersReducedMotion,
  px,
  syncCanvasSize,
} from './types';
import type { CanvasMetrics, StageCallbacks, StageController } from './types';

const REVEAL_DURATION_MS = 460;
const HANDLE_HIT_RADIUS_PX = 24;

type DragMode = 'none' | 'new' | 'p1' | 'p2';

export class BisectStage implements StageController {
  public readonly roundIdx = 0 as const;

  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private callbacks: StageCallbacks | null = null;
  private metrics: CanvasMetrics = { width: 1, height: 1, dpr: 1, cx: 0.5, cy: 0.5 };

  private spec: BisectRoundSpec | null = null;
  private reveal: RoundRevealPayload | null = null;

  private draftP1: Point | null = null;
  private draftP2: Point | null = null;
  private dragMode: DragMode = 'none';
  private activePointerId: number | null = null;
  private activeTouchScreen: Point | null = null;
  private hoveredHandle: 'p1' | 'p2' | null = null;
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
    canvas.addEventListener('keydown', this.onKeyDown);

    this.resize();
  }

  public setRound(
    spec: AnyRoundSpec,
    existingResult?: RoundRevealPayload | null,
  ): void {
    if (spec.roundIdx !== 0) return;
    this.spec = spec;
    this.reveal = null;
    this.draftP1 = null;
    this.draftP2 = null;
    this.dragMode = 'none';
    this.activePointerId = null;
    this.activeTouchScreen = null;
    this.hoveredHandle = null;
    this.lastDetentBucket = null;
    this.startedNotified = false;
    this.cancelAnim();

    if (existingResult) {
      this.reveal = existingResult;
      if (existingResult.details.kind === 'bisect') {
        this.draftP1 = { ...existingResult.details.p1 };
        this.draftP2 = { ...existingResult.details.p2 };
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
    if (revealData.details.kind === 'bisect') {
      this.draftP1 = { ...revealData.details.p1 };
      this.draftP2 = { ...revealData.details.p2 };
    }
    this.dragMode = 'none';
    this.activePointerId = null;
    this.activeTouchScreen = null;
    this.revealStartMs = performance.now();
    this.revealProgress = 0;

    synth.balanceChime(revealData.errorVal <= 1.0);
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
    if (!this.spec || this.reveal || !this.draftP1 || !this.draftP2) {
      return null;
    }
    if (!this.isDraftValid()) {
      return null;
    }
    const payload: BisectRawInput = {
      p1: {
        x: clamp(this.draftP1.x, -3.4, 3.4),
        y: clamp(this.draftP1.y, -3.4, 3.4),
      },
      p2: {
        x: clamp(this.draftP2.x, -3.4, 3.4),
        y: clamp(this.draftP2.y, -3.4, 3.4),
      },
    };
    synth.latch();
    this.callbacks?.onSubmit(payload);
    return payload;
  }

  public clearDraft(): void {
    if (this.reveal) return;
    this.draftP1 = null;
    this.draftP2 = null;
    this.dragMode = 'none';
    this.activeTouchScreen = null;
    this.hoveredHandle = null;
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
      this.canvas.removeEventListener('keydown', this.onKeyDown);
    }
    this.canvas = null;
    this.ctx = null;
    this.callbacks = null;
  }

  private getScale(): number {
    const minDim = Math.min(this.metrics.width - 28, this.metrics.height - 28);
    return Math.max(40, minDim * 0.355);
  }

  private toScreen(p: Point): Point {
    const scale = this.getScale();
    return {
      x: this.metrics.cx + 6 + p.x * scale,
      y: this.metrics.cy + 4 - p.y * scale,
    };
  }

  private toWorld(sx: number, sy: number): Point {
    const scale = this.getScale();
    return {
      x: clamp((sx - (this.metrics.cx + 6)) / scale, -2.6, 2.6),
      y: clamp((this.metrics.cy + 4 - sy) / scale, -2.6, 2.6),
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

  private isDraftValid(): boolean {
    if (!this.spec || !this.draftP1 || !this.draftP2) return false;
    if (
      Math.hypot(this.draftP2.x - this.draftP1.x, this.draftP2.y - this.draftP1.y) <
      0.08
    ) {
      return false;
    }
    const evalRes = evaluateBisectCut(this.spec.polygon, this.draftP1, this.draftP2);
    return evalRes.valid && evalRes.intersects;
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

    const hasLine = Boolean(
      this.draftP1 &&
        this.draftP2 &&
        Math.hypot(this.draftP2.x - this.draftP1.x, this.draftP2.y - this.draftP1.y) >=
          0.08,
    );
    const valid = this.isDraftValid();

    let liveReadout = 'READY';
    if (this.dragMode !== 'none') {
      liveReadout = valid ? 'LASER AIM' : 'CROSS TARGET';
    } else if (hasLine && valid) {
      liveReadout = 'BEAM SET';
    } else if (hasLine && !valid) {
      liveReadout = 'OFF TARGET';
    }

    this.callbacks.onDraftState({
      hasDraft: hasLine,
      canConfirm: valid && this.dragMode === 'none',
      liveReadout,
      phase: this.dragMode !== 'none' ? 'dragging' : valid ? 'ready' : 'idle',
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

    this.activePointerId = e.pointerId;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without pointer capture support
    }

    if (this.draftP1 && this.draftP2) {
      const s1 = this.toScreen(this.draftP1);
      const s2 = this.toScreen(this.draftP2);
      const d1 = Math.hypot(screenPt.x - s1.x, screenPt.y - s1.y);
      const d2 = Math.hypot(screenPt.x - s2.x, screenPt.y - s2.y);
      if (d1 <= HANDLE_HIT_RADIUS_PX && d1 <= d2) {
        this.dragMode = 'p1';
        this.draftP1 = worldPt;
      } else if (d2 <= HANDLE_HIT_RADIUS_PX) {
        this.dragMode = 'p2';
        this.draftP2 = worldPt;
      } else {
        this.dragMode = 'new';
        this.draftP1 = worldPt;
        this.draftP2 = { ...worldPt };
      }
    } else {
      this.dragMode = 'new';
      this.draftP1 = worldPt;
      this.draftP2 = { ...worldPt };
    }

    this.activeTouchScreen = e.pointerType === 'touch' ? screenPt : null;
    this.lastDetentBucket = null;
    synth.detent(0.95);
    this.emitDraftState();
    this.render();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.canvas || !this.spec || this.reveal) return;
    const screenPt = this.getPointerCss(e);

    if (this.dragMode === 'none') {
      if (e.pointerType === 'mouse' && this.draftP1 && this.draftP2) {
        const s1 = this.toScreen(this.draftP1);
        const s2 = this.toScreen(this.draftP2);
        const prev = this.hoveredHandle;
        if (Math.hypot(screenPt.x - s1.x, screenPt.y - s1.y) <= HANDLE_HIT_RADIUS_PX) {
          this.hoveredHandle = 'p1';
          this.canvas.style.cursor = 'grab';
        } else if (
          Math.hypot(screenPt.x - s2.x, screenPt.y - s2.y) <= HANDLE_HIT_RADIUS_PX
        ) {
          this.hoveredHandle = 'p2';
          this.canvas.style.cursor = 'grab';
        } else {
          this.hoveredHandle = null;
          this.canvas.style.cursor = 'crosshair';
        }
        if (prev !== this.hoveredHandle) {
          this.render();
        }
      } else {
        this.canvas.style.cursor = 'crosshair';
      }
      return;
    }

    if (this.activePointerId !== null && e.pointerId !== this.activePointerId) {
      return;
    }

    e.preventDefault();
    const worldPt = this.toWorld(screenPt.x, screenPt.y);

    if (this.dragMode === 'p1') {
      this.draftP1 = worldPt;
    } else {
      this.draftP2 = worldPt;
    }

    this.activeTouchScreen = e.pointerType === 'touch' ? screenPt : null;

    if (this.draftP1 && this.draftP2) {
      const angleDeg =
        (Math.atan2(this.draftP2.y - this.draftP1.y, this.draftP2.x - this.draftP1.x) *
          180) /
        Math.PI;
      const bucket = Math.floor(angleDeg / 6);
      if (this.lastDetentBucket !== null && bucket !== this.lastDetentBucket) {
        synth.detent(1.0 + (bucket % 3) * 0.04);
      }
      this.lastDetentBucket = bucket;
    }

    this.emitDraftState();
    this.render();
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (this.dragMode === 'none') return;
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

    this.dragMode = 'none';
    this.activePointerId = null;
    this.activeTouchScreen = null;

    if (
      this.draftP1 &&
      this.draftP2 &&
      Math.hypot(this.draftP2.x - this.draftP1.x, this.draftP2.y - this.draftP1.y) <
        0.08
    ) {
      this.draftP1 = null;
      this.draftP2 = null;
    } else {
      synth.detent(1.15);
    }

    this.emitDraftState();
    this.render();
  };

  private onPointerCancel = (e: PointerEvent): void => {
    this.onPointerUp(e);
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

    if (!this.draftP1 || !this.draftP2) {
      const seg = lineFromAngleOffset(0, 0, 1.05);
      this.draftP1 = { ...seg.p1 };
      this.draftP2 = { ...seg.p2 };
    }

    const fine = e.shiftKey;
    const dx = this.draftP2.x - this.draftP1.x;
    const dy = this.draftP2.y - this.draftP1.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    const mx = (this.draftP1.x + this.draftP2.x) * 0.5;
    const my = (this.draftP1.y + this.draftP2.y) * 0.5;

    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const deltaRad = ((e.key === 'ArrowLeft' ? 1 : -1) * (fine ? 0.5 : 2) * Math.PI) / 180;
      const cosA = Math.cos(deltaRad);
      const sinA = Math.sin(deltaRad);
      const rot = (pt: Point): Point => {
        const rx = pt.x - mx;
        const ry = pt.y - my;
        return {
          x: clamp(mx + rx * cosA - ry * sinA, -2.6, 2.6),
          y: clamp(my + rx * sinA + ry * cosA, -2.6, 2.6),
        };
      };
      this.draftP1 = rot(this.draftP1);
      this.draftP2 = rot(this.draftP2);
    } else {
      const step = (e.key === 'ArrowUp' ? 1 : -1) * (fine ? 0.01 : 0.05);
      this.draftP1 = {
        x: clamp(this.draftP1.x + nx * step, -2.6, 2.6),
        y: clamp(this.draftP1.y + ny * step, -2.6, 2.6),
      };
      this.draftP2 = {
        x: clamp(this.draftP2.x + nx * step, -2.6, 2.6),
        y: clamp(this.draftP2.y + ny * step, -2.6, 2.6),
      };
    }

    synth.detent(1.0);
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
      const elapsed = now - this.revealStartMs;
      this.revealProgress = clamp(elapsed / REVEAL_DURATION_MS, 0, 1);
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

  private tracePoly(
    ctx: CanvasRenderingContext2D,
    poly: readonly Point[],
    offsetX = 0,
    offsetY = 0,
  ): void {
    if (poly.length < 3) return;
    const first = this.toScreen(poly[0]);
    ctx.beginPath();
    ctx.moveTo(first.x + offsetX, first.y + offsetY);
    for (let i = 1; i < poly.length; i++) {
      const pt = this.toScreen(poly[i]);
      ctx.lineTo(pt.x + offsetX, pt.y + offsetY);
    }
    ctx.closePath();
  }

  /**
   * Draws directional neon chamfer bevel highlights along upper-left facing edges
   * and deep indigo shadow bevels along lower-right edges of the CRT vector plate.
   */
  private drawPolygonEdgeBevels(
    ctx: CanvasRenderingContext2D,
    poly: readonly Point[],
  ): void {
    if (poly.length < 3) return;
    const screenPts = poly.map((p) => this.toScreen(p));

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
    this.tracePoly(ctx, poly);
    ctx.clip();
    ctx.lineWidth = 2;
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
        ctx.strokeStyle = `rgba(0, 240, 255, ${(0.28 + dot * 0.35).toFixed(2)})`;
      } else if (dot < -0.15) {
        ctx.strokeStyle = `rgba(5, 7, 17, ${(0.35 + -dot * 0.4).toFixed(2)})`;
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

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 1. Retro Arcade Vector CRT backdrop
    drawOpticalStageBackdrop(ctx, width, height, 18);

    const poly = this.spec.polygon;
    const scale = this.getScale();
    const revealEase = this.reveal ? easeOutCubic(this.revealProgress) : 0;
    const center = this.toScreen({ x: 0, y: 0 });

    // 2. Hard arcade cast shadow + chamfered thickness extrusion beneath polygon target
    this.tracePoly(ctx, poly, 5, 6);
    ctx.fillStyle = CANVAS_PALETTE.plateShadowDeep;
    ctx.fill();

    this.tracePoly(ctx, poly, 2, 3);
    ctx.fillStyle = '#0D1229';
    ctx.fill();

    // 3. Geometric CRT vector polygon target body (#161D3D)
    const plateGrad = ctx.createLinearGradient(
      center.x - scale,
      center.y - scale,
      center.x + scale,
      center.y + scale,
    );
    plateGrad.addColorStop(0, '#1D2752');
    plateGrad.addColorStop(0.5, CANVAS_PALETTE.couponFace);
    plateGrad.addColorStop(1, '#111734');

    this.tracePoly(ctx, poly);
    ctx.fillStyle = plateGrad;
    ctx.fill();

    ctx.save();
    this.tracePoly(ctx, poly);
    ctx.clip();

    // Crisp vector mesh hatch (#4A5EA8)
    drawMachinedHatch(
      ctx,
      center.x - scale * 1.25,
      center.y - scale * 1.25,
      center.x + scale * 1.25,
      center.y + scale * 1.25,
      8,
      'rgba(74, 94, 168, 0.30)',
    );

    // 4. On reveal: light up split halves in translucent cyan vs cherry/magenta
    if (this.reveal && this.reveal.details.kind === 'bisect') {
      const details: BisectResultDetails = this.reveal.details;
      const leftPoly = clipPolygonHalfPlane(poly, details.p1, details.p2, true);
      const rightPoly = clipPolygonHalfPlane(poly, details.p1, details.p2, false);

      ctx.globalAlpha = revealEase;
      if (leftPoly.length >= 3) {
        this.tracePoly(ctx, leftPoly);
        ctx.fillStyle = 'rgba(0, 240, 255, 0.22)';
        ctx.fill();
      }
      if (rightPoly.length >= 3) {
        this.tracePoly(ctx, rightPoly);
        ctx.fillStyle = 'rgba(255, 42, 109, 0.20)';
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    ctx.restore();

    // 5. Inner neon chamfer highlights
    this.drawPolygonEdgeBevels(ctx, poly);

    // 6. Neon-rimmed polygon perimeter + glowing Arcade Gold vertex diamonds (#FFBE0B)
    ctx.save();
    this.tracePoly(ctx, poly);
    ctx.strokeStyle = CANVAS_PALETTE.plateBevel;
    ctx.lineWidth = 3;
    ctx.lineJoin = 'miter';
    ctx.stroke();

    ctx.shadowColor = 'rgba(0, 240, 255, 0.45)';
    ctx.shadowBlur = 8;
    ctx.strokeStyle = '#6EEBFF';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();

    for (const v of poly) {
      const sv = this.toScreen(v);
      const r = 4.2;
      ctx.save();
      ctx.fillStyle = CANVAS_PALETTE.gold;
      ctx.shadowColor = 'rgba(255, 190, 11, 0.6)';
      ctx.shadowBlur = 5;
      ctx.beginPath();
      ctx.moveTo(sv.x, sv.y - r);
      ctx.lineTo(sv.x + r, sv.y);
      ctx.lineTo(sv.x, sv.y + r);
      ctx.lineTo(sv.x - r, sv.y);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = '#070A16';
      ctx.fillRect(sv.x - 1, sv.y - 1, 2, 2);
    }

    // 7. On reveal: glowing warm gold ghost laser cuts fanning in
    if (this.reveal && this.reveal.details.kind === 'bisect') {
      const ghosts = this.reveal.ghosts.slice(0, 150);
      const count = ghosts.length;
      if (count > 0) {
        ctx.save();
        ctx.strokeStyle = CANVAS_PALETTE.ghostStroke;
        ctx.lineWidth = 1.1;
        for (let i = 0; i < count; i++) {
          const threshold = (i / Math.max(1, count)) * 0.65;
          const localAlpha = clamp((revealEase - threshold) / 0.35, 0, 1);
          if (localAlpha <= 0) continue;

          const tuple = ghosts[i].ghost as BisectGhost;
          const seg = lineFromAngleOffset(tuple[0], tuple[1], 1.18);
          const a = this.toScreen(seg.p1);
          const b = this.toScreen(seg.p2);

          ctx.globalAlpha = localAlpha;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 8. Ground-truth 50/50 reference laser beam in Hot Arcade Cherry (#FF2A6D)
      const details = this.reveal.details;
      const tb = details.trueBisector;
      const tbSeg = lineFromAngleOffset(tb.thetaRad, tb.signedOffset, 1.22);
      const ta = this.toScreen(tbSeg.p1);
      const tbEnd = this.toScreen(tbSeg.p2);

      const midX = (ta.x + tbEnd.x) * 0.5;
      const midY = (ta.y + tbEnd.y) * 0.5;
      const curA = {
        x: midX + (ta.x - midX) * revealEase,
        y: midY + (ta.y - midY) * revealEase,
      };
      const curB = {
        x: midX + (tbEnd.x - midX) * revealEase,
        y: midY + (tbEnd.y - midY) * revealEase,
      };

      ctx.save();
      ctx.strokeStyle = CANVAS_PALETTE.truth;
      ctx.shadowColor = 'rgba(255, 42, 109, 0.7)';
      ctx.shadowBlur = 8;
      ctx.lineWidth = 2.1;
      ctx.setLineDash([7, 4]);
      ctx.beginPath();
      ctx.moveTo(curA.x, curA.y);
      ctx.lineTo(curB.x, curB.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Perpendicular end ticks + crisp arcade 50/50 datum plate
      if (revealEase > 0.55) {
        const dx = tbEnd.x - ta.x;
        const dy = tbEnd.y - ta.y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = (-dy / len) * 6;
        const ny = (dx / len) * 6;
        ctx.beginPath();
        ctx.moveTo(curA.x - nx, curA.y - ny);
        ctx.lineTo(curA.x + nx, curA.y + ny);
        ctx.moveTo(curB.x - nx, curB.y - ny);
        ctx.lineTo(curB.x + nx, curB.y + ny);
        ctx.stroke();

        const labelX = clamp(curB.x + (dx / len) * 28, 50, width - 40);
        const labelY = clamp(curB.y + (dy / len) * 20, 32, height - 24);
        ctx.font = `700 10.5px ${FONT_MONO}`;
        const tw = Math.ceil(ctx.measureText('50/50').width) + 12;
        const th = 20;
        const bx = Math.round(labelX - tw * 0.5);
        const by = Math.round(labelY - th * 0.5);

        ctx.shadowBlur = 0;
        ctx.fillStyle = '#070A16';
        ctx.fillRect(bx + 2, by + 2, tw, th);

        ctx.fillStyle = CANVAS_PALETTE.plateMetal;
        ctx.fillRect(bx, by, tw, th);
        ctx.strokeStyle = CANVAS_PALETTE.truth;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(px(bx), px(by), tw - 1, th - 1);

        ctx.fillStyle = CANVAS_PALETTE.truth;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('50/50', labelX, labelY + 0.5);
      }
      ctx.restore();
    }

    // 9. Operator's Electric Cyan Laser Cutter Beam (#00F0FF) + glowing emitter nodes
    if (this.draftP1 && this.draftP2) {
      const s1 = this.toScreen(this.draftP1);
      const s2 = this.toScreen(this.draftP2);
      const dx = s2.x - s1.x;
      const dy = s2.y - s1.y;
      const dist = Math.hypot(dx, dy);

      if (dist > 2) {
        const ux = dx / dist;
        const uy = dy / dist;
        const ext = Math.max(width, height) * 0.65;

        ctx.save();
        // Extended faint cyan laser sighting projection beyond emitter nodes
        ctx.strokeStyle = 'rgba(0, 240, 255, 0.30)';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(s1.x - ux * ext, s1.y - uy * ext);
        ctx.lineTo(s1.x, s1.y);
        ctx.moveTo(s2.x, s2.y);
        ctx.lineTo(s2.x + ux * ext, s2.y + uy * ext);
        ctx.stroke();
        ctx.setLineDash([]);

        // Outer electric cyan laser bloom
        ctx.save();
        ctx.strokeStyle = CANVAS_PALETTE.operator;
        ctx.shadowColor = 'rgba(0, 240, 255, 0.85)';
        ctx.shadowBlur = 12;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(s2.x, s2.y);
        ctx.stroke();
        ctx.restore();

        // Hot white-cyan plasma core
        ctx.strokeStyle = '#D9FCFF';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(s2.x, s2.y);
        ctx.stroke();

        // Glowing arcade laser emitter nodes at p1 and p2
        if (!this.reveal) {
          this.drawEmitterNode(
            ctx,
            s1,
            this.dragMode === 'p1' || this.hoveredHandle === 'p1',
          );
          this.drawEmitterNode(
            ctx,
            s2,
            this.dragMode === 'p2' ||
              this.dragMode === 'new' ||
              this.hoveredHandle === 'p2',
          );
        } else {
          for (const pt of [s1, s2]) {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 4.8, 0, Math.PI * 2);
            ctx.fillStyle = CANVAS_PALETTE.gold;
            ctx.fill();
            ctx.lineWidth = 1.25;
            ctx.strokeStyle = '#070A16';
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 2.1, 0, Math.PI * 2);
            ctx.fillStyle = CANVAS_PALETTE.operator;
            ctx.fill();
          }
        }
        ctx.restore();
      }
    } else if (!this.reveal) {
      ctx.save();
      ctx.font = `600 12px ${FONT_SANS}`;
      ctx.fillStyle = CANVAS_PALETTE.inkMuted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        'Drag across the target polygon to fire your laser cut',
        this.metrics.cx,
        height - 20,
      );
      ctx.restore();
    }

    // 10. On reveal: crisp arcade percentage callout plates
    if (this.reveal && this.reveal.details.kind === 'bisect' && revealEase > 0.25) {
      const details = this.reveal.details;
      const leftPoly = clipPolygonHalfPlane(poly, details.p1, details.p2, true);
      const rightPoly = clipPolygonHalfPlane(poly, details.p1, details.p2, false);
      const labelAlpha = clamp((revealEase - 0.25) / 0.5, 0, 1);

      const hasLeft = leftPoly.length >= 3 && details.leftPct > 0.5;
      const hasRight = rightPoly.length >= 3 && details.rightPct > 0.5;
      const cLeft = hasLeft ? this.toScreen(polygonCentroid(leftPoly)) : null;
      const cRight = hasRight ? this.toScreen(polygonCentroid(rightPoly)) : null;

      let bLeft = cLeft ? { ...cLeft } : null;
      let bRight = cRight ? { ...cRight } : null;
      if (bLeft && bRight) {
        const dx = bRight.x - bLeft.x;
        const dy = bRight.y - bLeft.y;
        const d = Math.hypot(dx, dy) || 1;
        const push = d < 66 ? (66 - d) * 0.5 + 14 : 16;
        const ux = dx / d;
        const uy = dy / d;
        bLeft = {
          x: clamp(bLeft.x - ux * push, 52, width - 52),
          y: clamp(bLeft.y - uy * push, 34, height - 28),
        };
        bRight = {
          x: clamp(bRight.x + ux * push, 52, width - 52),
          y: clamp(bRight.y + uy * push, 34, height - 28),
        };
      }

      ctx.save();
      ctx.globalAlpha = labelAlpha;
      if (cLeft && bLeft) {
        this.drawArcadeAreaPlate(
          ctx,
          cLeft,
          bLeft,
          `${details.leftPct.toFixed(1)}%`,
          CANVAS_PALETTE.operator,
        );
      }
      if (cRight && bRight) {
        this.drawArcadeAreaPlate(
          ctx,
          cRight,
          bRight,
          `${details.rightPct.toFixed(1)}%`,
          CANVAS_PALETTE.truth,
        );
      }
      ctx.restore();
    }

    // 11. Mobile Arcade Targeting Zoom Scope (56px above thumb)
    if (this.activeTouchScreen && this.dragMode !== 'none' && !this.reveal) {
      drawTouchLoupe(ctx, this.canvas, dpr, {
        touchX: this.activeTouchScreen.x,
        touchY: this.activeTouchScreen.y,
        canvasWidth: width,
        canvasHeight: height,
        zoom: 2.0,
        radius: 40,
        offsetY: 56,
        reticleColor: CANVAS_PALETTE.operator,
      });
    }

    ctx.restore();
  }

  private drawEmitterNode(
    ctx: CanvasRenderingContext2D,
    pt: Point,
    active: boolean,
  ): void {
    const outerR = active ? 10 : 8.5;
    const innerR = active ? 5.6 : 4.8;

    // Crosshair alignment brackets around emitter node
    const crossIn = outerR + 3;
    const crossOut = active ? outerR + 13 : outerR + 8;
    ctx.strokeStyle = active
      ? CANVAS_PALETTE.operator
      : 'rgba(0, 240, 255, 0.45)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(pt.x - crossOut, pt.y);
    ctx.lineTo(pt.x - crossIn, pt.y);
    ctx.moveTo(pt.x + crossIn, pt.y);
    ctx.lineTo(pt.x + crossOut, pt.y);
    ctx.moveTo(pt.x, pt.y - crossOut);
    ctx.lineTo(pt.x, pt.y - crossIn);
    ctx.moveTo(pt.x, pt.y + crossIn);
    ctx.lineTo(pt.x, pt.y + crossOut);
    ctx.stroke();

    // Glowing arcade gold emitter ring
    ctx.save();
    ctx.shadowColor = active
      ? 'rgba(0, 240, 255, 0.8)'
      : 'rgba(255, 190, 11, 0.55)';
    ctx.shadowBlur = active ? 10 : 6;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, outerR, 0, Math.PI * 2);
    ctx.fillStyle = CANVAS_PALETTE.plateMetal;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = active ? CANVAS_PALETTE.operator : CANVAS_PALETTE.gold;
    ctx.stroke();
    ctx.restore();

    // Inner plasma core
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, innerR, 0, Math.PI * 2);
    ctx.fillStyle = '#070A16';
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = CANVAS_PALETTE.operator;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
  }

  private drawArcadeAreaPlate(
    ctx: CanvasRenderingContext2D,
    anchor: Point,
    plateCenter: Point,
    text: string,
    accentColor: string,
  ): void {
    // Glowing vector leader connector
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(anchor.x, anchor.y);
    ctx.lineTo(plateCenter.x, plateCenter.y);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(anchor.x, anchor.y, 2.8, 0, Math.PI * 2);
    ctx.fillStyle = accentColor;
    ctx.fill();

    // Crisp arcade callout plate
    ctx.font = `700 12px ${FONT_MONO}`;
    const padX = 9;
    const h = 24;
    const w = Math.ceil(ctx.measureText(text).width) + padX * 2 + 6;
    const bx = Math.round(plateCenter.x - w * 0.5);
    const by = Math.round(plateCenter.y - h * 0.5);

    ctx.fillStyle = '#04060F';
    ctx.fillRect(bx + 3, by + 3, w, h);

    ctx.fillStyle = CANVAS_PALETTE.plateMetal;
    ctx.fillRect(bx, by, w, h);
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(px(bx), px(by), w - 1, h - 1);

    ctx.fillStyle = accentColor;
    ctx.fillRect(bx + 1, by + 1, 3.5, h - 2);

    ctx.fillStyle = CANVAS_PALETTE.inkPrimary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, bx + w * 0.5 + 2, by + h * 0.5 + 0.5);
  }
}
