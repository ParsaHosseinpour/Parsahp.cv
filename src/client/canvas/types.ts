import type {
  AnyRawRoundInput,
  AnyRoundSpec,
  RoundIndex,
  RoundRevealPayload,
} from '../../shared';

/**
 * 1988 Neo-Geo / Sega Vector CRT Arcade Screen palette.
 * Deep phosphor midnight CRT face, crisp cyan vector grid, gold/cherry/emerald arcade signals.
 */
export const CANVAS_PALETTE = {
  // Core CRT & cabinet surfaces
  crtBg: '#0B0E1D',
  plateFace: '#0B0E1D',
  dialFace: '#0F1429',
  chassis: '#171C36',
  chassisDark: '#060814',
  plateMetal: '#151B38',
  plateBevel: '#34437A',
  couponFace: '#161D3D',
  billetFace: '#161D3D',
  plateFill: '#151B38',

  // Shadows & highlights
  plateShadow: 'rgba(3, 5, 14, 0.62)',
  plateShadowDeep: 'rgba(2, 4, 12, 0.80)',
  specularLight: 'rgba(0, 240, 255, 0.35)',

  // Typography & datum rules
  inkPrimary: '#F4F7FF',
  inkMuted: '#8E9BC4',
  datumInk: '#5A6999',
  hairline: '#25305E',
  hairlineStrong: '#34437A',

  // High-contrast Arcade Signals
  operator: '#00F0FF', // Electric Vector Cyan (player live input)
  operatorFill: 'rgba(0, 240, 255, 0.14)',
  operatorTint: 'rgba(0, 240, 255, 0.08)',
  truth: '#FF2A6D', // Hot Arcade Cherry (ground truth / target / STOP)
  truthFill: 'rgba(255, 42, 109, 0.18)',
  gold: '#FFBE0B', // Arcade Gold (high-score / accent / marquee)
  brass: '#FFBE0B',
  brassDark: '#9E6B00',
  brassLight: '#FFE07D',
  emerald: '#2BFF88', // CRT Phosphor Emerald (perfect / pass / START)
  tealPass: '#2BFF88',
  tealFill: 'rgba(43, 255, 136, 0.16)',

  // Warm phosphor gold ghost trails & split fills
  ghostStroke: 'rgba(255, 190, 11, 0.22)',
  ghostFill: 'rgba(255, 190, 11, 0.30)',
  plateHalfA: 'rgba(0, 240, 255, 0.18)',
  plateHalfB: 'rgba(255, 42, 109, 0.17)',
} as const;

/** Backward-compatible alias */
export const PALETTE = CANVAS_PALETTE;

export const FONT_PIXEL =
  "'Press Start 2P', 'JetBrains Mono', ui-monospace, monospace";
export const FONT_MONO =
  "'JetBrains Mono', 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
export const FONT_SANS =
  "'Space Grotesk', 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

export interface StageDraftState {
  /** Whether the user has an unsubmitted draft on the canvas */
  hasDraft: boolean;
  /** Optional concise tabular-nums or phase status string for the HUD */
  liveReadout?: string;
  /** Whether the primary Lock/Confirm button should be enabled */
  canConfirm: boolean;
  /** Optional stage phase label (e.g. 'idle', 'running', 'submitted', 'flashing', 'adjusting', 'revealed') */
  phase?: string;
}

export interface StageCallbacks {
  onDraftState: (state: StageDraftState) => void;
  /** Called when the user initiates a timed round (critical for Chrono anti-cheat) */
  onRoundStart: () => void;
  /** Called when the user locks in their raw physical input */
  onSubmit: (rawInput: AnyRawRoundInput) => void;
}

/**
 * Uniform controller interface implemented by all 5 CALIBRATE Canvas 2D arcade instruments.
 */
export interface StageController {
  readonly roundIdx: RoundIndex;
  mount(canvas: HTMLCanvasElement, callbacks: StageCallbacks): void;
  setRound(spec: AnyRoundSpec, existingResult?: RoundRevealPayload | null): void;
  setReveal(revealData: RoundRevealPayload): void;
  /**
   * Triggers submission of the current draft (calling `callbacks.onSubmit`) and returns
   * the submitted raw input, or `null` if no valid draft is ready.
   */
  confirmDraft(): AnyRawRoundInput | null;
  /** Resets the current unsubmitted draft so the operator can redraw before locking. */
  clearDraft(): void;
  /** Re-measures canvas CSS size and resizes the backing store for `devicePixelRatio`. */
  resize(): void;
  /** Removes all listeners, cancels pending animation frames/timers, and releases references. */
  destroy(): void;
}

export interface CanvasMetrics {
  width: number;
  height: number;
  dpr: number;
  cx: number;
  cy: number;
}

/**
 * Resize canvas backing store cleanly for crisp devicePixelRatio rendering.
 */
export function syncCanvasSize(canvas: HTMLCanvasElement): CanvasMetrics {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  const dpr = Math.min(
    3,
    typeof window !== 'undefined' && window.devicePixelRatio
      ? window.devicePixelRatio
      : 1,
  );

  const targetW = Math.max(1, Math.round(width * dpr));
  const targetH = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  return {
    width,
    height,
    dpr,
    cx: width * 0.5,
    cy: height * 0.5,
  };
}

/**
 * Crisp half-pixel alignment helper for 1px hairlines.
 */
export function px(v: number): number {
  return Math.round(v) + 0.5;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function easeOutCubic(t: number): number {
  const c = clamp(t, 0, 1);
  return 1 - Math.pow(1 - c, 3);
}

export function easeOutBack(t: number): number {
  const c = clamp(t, 0, 1);
  const c1 = 1.45;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
}

/**
 * Respects OS/browser reduced-motion preference inside Canvas 2D reveal loops.
 */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Cross-browser rounded rectangle path helper.
 */
export function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

/**
 * Draws an arcade cabinet hex bolt / phosphor rivet for instrument bezels.
 */
export function drawMachinedScrew(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius = 3.8,
  slotAngle = -Math.PI * 0.25,
  variant: 'steel' | 'brass' = 'steel',
): void {
  ctx.save();
  // Recessed dark counterbore
  ctx.beginPath();
  ctx.arc(x, y, radius + 1.2, 0, Math.PI * 2);
  ctx.fillStyle = '#050711';
  ctx.fill();

  // Bolt head fill
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = variant === 'brass' ? CANVAS_PALETTE.gold : '#27325C';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle =
    variant === 'brass' ? CANVAS_PALETTE.brassLight : '#4B5E9E';
  ctx.stroke();

  // Upper-left specular catch
  ctx.beginPath();
  ctx.arc(x, y, Math.max(1, radius - 0.9), Math.PI * 0.95, Math.PI * 1.55);
  ctx.strokeStyle =
    variant === 'brass' ? '#FFF2B2' : 'rgba(0, 240, 255, 0.5)';
  ctx.lineWidth = 0.85;
  ctx.stroke();

  // Slotted hex groove
  const sl = radius * 0.68;
  ctx.beginPath();
  ctx.moveTo(x - Math.cos(slotAngle) * sl, y - Math.sin(slotAngle) * sl);
  ctx.lineTo(x + Math.cos(slotAngle) * sl, y + Math.sin(slotAngle) * sl);
  ctx.strokeStyle = variant === 'brass' ? '#5E3D00' : '#080B18';
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.restore();
}

/**
 * Draws the 1988 Neo-Geo / Sega Vector CRT Arcade Screen backdrop:
 * - Deep phosphor midnight CRT surface (#0B0E1D) with subtle tube center glow
 * - Faint cyan vector grid (rgba(0, 240, 255, 0.06) minor, rgba(0, 240, 255, 0.14) major)
 * - Clean horizontal CRT scanlines (rgba(0, 0, 0, 0.22) every 3px)
 * - Crisp perimeter pixel-ruler graduations (#5A6999) along top and left edges
 * - Glowing gold (#FFBE0B) & cyan (#00F0FF) arcade corner targeting brackets
 */
export function drawOpticalStageBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  minorStep = 18,
): void {
  const majorStep = minorStep * 4;
  const cx = width * 0.5;
  const cy = height * 0.5;
  const rulerBand = 16;

  // 1. Deep phosphor midnight CRT fill with subtle radial tube warmth
  ctx.fillStyle = CANVAS_PALETTE.crtBg;
  ctx.fillRect(0, 0, width, height);

  const crtGrad = ctx.createRadialGradient(
    cx,
    cy,
    Math.min(width, height) * 0.08,
    cx,
    cy,
    Math.max(width, height) * 0.72,
  );
  crtGrad.addColorStop(0, 'rgba(20, 32, 66, 0.42)');
  crtGrad.addColorStop(0.65, 'rgba(11, 14, 29, 0.08)');
  crtGrad.addColorStop(1, 'rgba(4, 6, 15, 0.48)');
  ctx.fillStyle = crtGrad;
  ctx.fillRect(0, 0, width, height);

  ctx.save();

  // 2. Minor cyan vector grid (rgba(0, 240, 255, 0.06))
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.06)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = cx; x <= width; x += minorStep) {
    const sx = px(x);
    ctx.moveTo(sx, rulerBand);
    ctx.lineTo(sx, height);
  }
  for (let x = cx - minorStep; x >= rulerBand; x -= minorStep) {
    const sx = px(x);
    ctx.moveTo(sx, rulerBand);
    ctx.lineTo(sx, height);
  }
  for (let y = cy; y <= height; y += minorStep) {
    const sy = px(y);
    ctx.moveTo(rulerBand, sy);
    ctx.lineTo(width, sy);
  }
  for (let y = cy - minorStep; y >= rulerBand; y -= minorStep) {
    const sy = px(y);
    ctx.moveTo(rulerBand, sy);
    ctx.lineTo(width, sy);
  }
  ctx.stroke();

  // 3. Major cyan vector grid (rgba(0, 240, 255, 0.14))
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.14)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = cx; x <= width; x += majorStep) {
    const sx = px(x);
    ctx.moveTo(sx, rulerBand);
    ctx.lineTo(sx, height);
  }
  for (let x = cx - majorStep; x >= rulerBand; x -= majorStep) {
    const sx = px(x);
    ctx.moveTo(sx, rulerBand);
    ctx.lineTo(sx, height);
  }
  for (let y = cy; y <= height; y += majorStep) {
    const sy = px(y);
    ctx.moveTo(rulerBand, sy);
    ctx.lineTo(width, sy);
  }
  for (let y = cy - majorStep; y >= rulerBand; y -= majorStep) {
    const sy = px(y);
    ctx.moveTo(rulerBand, sy);
    ctx.lineTo(width, sy);
  }
  ctx.stroke();

  // 4. Subtle CRT horizontal scanlines (rgba(0, 0, 0, 0.22) every 3px)
  ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
  for (let y = 0; y < height; y += 3) {
    ctx.fillRect(0, y, width, 1);
  }

  // 5. Crisp perimeter pixel-ruler graduations (#5A6999) along top & left tracks
  ctx.fillStyle = 'rgba(14, 19, 40, 0.86)';
  ctx.fillRect(0, 0, width, rulerBand);
  ctx.fillRect(0, rulerBand, rulerBand, height - rulerBand);

  ctx.strokeStyle = 'rgba(0, 240, 255, 0.22)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(rulerBand, px(rulerBand));
  ctx.lineTo(width, px(rulerBand));
  ctx.moveTo(px(rulerBand), rulerBand);
  ctx.lineTo(px(rulerBand), height);
  ctx.stroke();

  // Top-left datum crosshair pixel
  ctx.strokeStyle = CANVAS_PALETTE.gold;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(4.5, px(8));
  ctx.lineTo(11.5, px(8));
  ctx.moveTo(px(8), 4.5);
  ctx.lineTo(px(8), 11.5);
  ctx.stroke();

  // Top edge pixel-ruler ticks (#5A6999)
  const tickStep = 8;
  const startX = rulerBand + 8;
  const endX = width - 24;
  ctx.font = `500 8.5px ${FONT_MONO}`;
  ctx.fillStyle = CANVAS_PALETTE.datumInk;

  ctx.beginPath();
  for (let idx = 0; startX + idx * tickStep <= endX; idx++) {
    const x = startX + idx * tickStep;
    const isMajor = idx % 10 === 0;
    const isMid = idx % 5 === 0;
    const tickH = isMajor ? 8 : isMid ? 5.5 : 3;
    ctx.moveTo(px(x), 0);
    ctx.lineTo(px(x), tickH);
  }
  ctx.strokeStyle = CANVAS_PALETTE.datumInk;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  for (let idx = 0; startX + idx * tickStep <= endX - 24; idx += 10) {
    const x = startX + idx * tickStep;
    ctx.fillText(String(idx), x + 3, 5.5);
  }

  // Left edge pixel-ruler ticks (#5A6999)
  const startY = rulerBand + 8;
  const endY = height - 24;
  ctx.beginPath();
  for (let idx = 0; startY + idx * tickStep <= endY; idx++) {
    const y = startY + idx * tickStep;
    const isMajor = idx % 10 === 0;
    const isMid = idx % 5 === 0;
    const tickW = isMajor ? 8 : isMid ? 5.5 : 3;
    ctx.moveTo(0, px(y));
    ctx.lineTo(tickW, px(y));
  }
  ctx.strokeStyle = CANVAS_PALETTE.datumInk;
  ctx.lineWidth = 1;
  ctx.stroke();

  for (let idx = 10; startY + idx * tickStep <= endY - 20; idx += 10) {
    const y = startY + idx * tickStep;
    ctx.save();
    ctx.translate(12.5, y + 3);
    ctx.rotate(-Math.PI * 0.5);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = CANVAS_PALETTE.datumInk;
    ctx.fillText(String(idx), 0, 0);
    ctx.restore();
  }

  // 6. Glowing gold (#FFBE0B) & cyan (#00F0FF) arcade corner targeting brackets
  const inset = 11;
  const arm = 12;
  const topY = rulerBand + 7;
  const leftX = rulerBand + 7;
  const rightX = width - inset;
  const botY = height - inset;

  // Outer gold arcade corner L-brackets
  ctx.save();
  ctx.strokeStyle = CANVAS_PALETTE.gold;
  ctx.shadowColor = 'rgba(255, 190, 11, 0.55)';
  ctx.shadowBlur = 6;
  ctx.lineWidth = 1.75;
  ctx.beginPath();
  // Top-left (inside ruler corner)
  ctx.moveTo(px(leftX), px(topY + arm));
  ctx.lineTo(px(leftX), px(topY));
  ctx.lineTo(px(leftX + arm), px(topY));
  // Top-right
  ctx.moveTo(px(rightX - arm), px(topY));
  ctx.lineTo(px(rightX), px(topY));
  ctx.lineTo(px(rightX), px(topY + arm));
  // Bottom-left
  ctx.moveTo(px(leftX), px(botY - arm));
  ctx.lineTo(px(leftX), px(botY));
  ctx.lineTo(px(leftX + arm), px(botY));
  // Bottom-right
  ctx.moveTo(px(rightX - arm), px(botY));
  ctx.lineTo(px(rightX), px(botY));
  ctx.lineTo(px(rightX), px(botY - arm));
  ctx.stroke();
  ctx.restore();

  // Inner cyan vector accent dots at each corner bracket
  ctx.fillStyle = CANVAS_PALETTE.operator;
  const dots: ReadonlyArray<[number, number]> = [
    [leftX + 4, topY + 4],
    [rightX - 4, topY + 4],
    [leftX + 4, botY - 4],
    [rightX - 4, botY - 4],
  ];
  for (const [dx, dy] of dots) {
    ctx.fillRect(Math.round(dx) - 1, Math.round(dy) - 1, 2.5, 2.5);
  }

  ctx.restore();
}

/**
 * Backward-compatible alias for `drawOpticalStageBackdrop`.
 */
export function drawPlateBackground(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  gridStep = 36,
): void {
  drawOpticalStageBackdrop(ctx, width, height, Math.max(14, Math.round(gridStep * 0.5)));
}

/**
 * Draws crisp vector CRT diagonal blueprint mesh hatch inside the current clipped path.
 */
export function drawMachinedHatch(
  ctx: CanvasRenderingContext2D,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  spacing = 8,
  color = 'rgba(74, 94, 168, 0.24)',
): void {
  const h = maxY - minY;
  const span = maxX - minX + h;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let d = -span; d <= span; d += spacing) {
    ctx.moveTo(minX + d, minY);
    ctx.lineTo(minX + d - h * 0.72, maxY);
  }
  ctx.stroke();

  // Subtle counter-phosphor cyan vector glint
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.06)';
  ctx.beginPath();
  for (let d = -span + spacing * 0.5; d <= span; d += spacing * 2) {
    ctx.moveTo(minX + d, minY);
    ctx.lineTo(minX + d - h * 0.72, maxY);
  }
  ctx.stroke();
  ctx.restore();
}
