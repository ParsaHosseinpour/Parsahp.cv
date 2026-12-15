/**
 * Circular offset glowing Arcade Targeting Zoom Scope for touch interactions.
 * Drawn 56px above the touch contact point so thumbs never occlude precision placement.
 * Styled as a 1988 Neo-Geo / Sega Vector CRT targeting magnifier scope.
 */

import { CANVAS_PALETTE, FONT_MONO } from './types';

export interface LoupeOptions {
  /** Touch contact x in CSS canvas coordinates */
  touchX: number;
  /** Touch contact y in CSS canvas coordinates */
  touchY: number;
  /** Canvas CSS width */
  canvasWidth: number;
  /** Canvas CSS height */
  canvasHeight: number;
  /** Magnification factor (default 2.0) */
  zoom?: number;
  /** Loupe radius in CSS pixels (default 42) */
  radius?: number;
  /** Vertical offset above touch point in CSS pixels (default 56) */
  offsetY?: number;
  /** Accent color for center crosshair (default Electric Vector Cyan) */
  reticleColor?: string;
}

/**
 * Renders a glowing Retro Arcade Targeting Zoom Scope 56px above `touchY`, sampling the
 * already-rendered canvas content centered at `(touchX, touchY)` at `zoom` magnification
 * with a `#0B0E1D` CRT interior, electric cyan crosshair reticle, and chunky gold/cyan ring.
 */
export function drawTouchLoupe(
  ctx: CanvasRenderingContext2D,
  sourceCanvas: HTMLCanvasElement,
  dpr: number,
  options: LoupeOptions,
): void {
  const {
    touchX,
    touchY,
    canvasWidth,
    canvasHeight,
    zoom = 2.0,
    radius = 42,
    offsetY = 56,
    reticleColor = CANVAS_PALETTE.operator,
  } = options;

  // Position 56px above touch contact; clamp cleanly inside canvas boundaries
  const margin = 18;
  let centerX = Math.max(
    radius + margin,
    Math.min(canvasWidth - radius - margin, touchX),
  );
  let centerY = touchY - offsetY - radius * 0.45;
  if (centerY - radius < margin) {
    centerY = Math.max(radius + margin, touchY - offsetY);
    if (Math.abs(centerY - touchY) < radius * 0.75) {
      centerX =
        touchX > canvasWidth * 0.5
          ? Math.max(radius + margin, touchX - offsetY - radius * 0.7)
          : Math.min(
              canvasWidth - radius - margin,
              touchX + offsetY + radius * 0.7,
            );
    }
  }

  const outerR = radius + 7.5;

  ctx.save();

  // Dashed cyan vector leader beam from touch contact to targeting scope
  ctx.beginPath();
  ctx.moveTo(touchX, touchY);
  ctx.lineTo(centerX, centerY);
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.52)';
  ctx.lineWidth = 1.25;
  ctx.setLineDash([4, 3]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Hard arcade drop shadow beneath scope housing
  ctx.beginPath();
  ctx.arc(centerX + 3, centerY + 4, outerR + 1, 0, Math.PI * 2);
  ctx.fillStyle = CANVAS_PALETTE.plateShadowDeep;
  ctx.fill();

  // Chunky outer dark arcade barrel bezel with glowing cyan rim
  ctx.save();
  ctx.shadowColor = 'rgba(0, 240, 255, 0.45)';
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.arc(centerX, centerY, outerR, 0, Math.PI * 2);
  ctx.fillStyle = CANVAS_PALETTE.plateMetal;
  ctx.fill();
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = CANVAS_PALETTE.operator;
  ctx.stroke();
  ctx.restore();

  // Crisp perimeter rangefinder ticks around scope bezel
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.36)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * Math.PI * 2;
    const isCardinal = i % 9 === 0;
    ctx.beginPath();
    ctx.moveTo(
      centerX + Math.cos(a) * (radius + (isCardinal ? 2.5 : 4.2)),
      centerY + Math.sin(a) * (radius + (isCardinal ? 2.5 : 4.2)),
    );
    ctx.lineTo(
      centerX + Math.cos(a) * (outerR - 1.2),
      centerY + Math.sin(a) * (outerR - 1.2),
    );
    ctx.stroke();
  }

  // Chunky Arcade Gold inner retention collar ring
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius + 2.5, 0, Math.PI * 2);
  ctx.strokeStyle = CANVAS_PALETTE.gold;
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Clip interior CRT lens aperture
  ctx.save();
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
  ctx.clip();

  // Deep CRT interior fill (#0B0E1D)
  ctx.fillStyle = CANVAS_PALETTE.crtBg;
  ctx.fillRect(centerX - radius, centerY - radius, radius * 2, radius * 2);

  // Sample from the current high-DPI canvas backing store around (touchX, touchY)
  const srcHalfSpanCss = radius / zoom;
  const srcX = (touchX - srcHalfSpanCss) * dpr;
  const srcY = (touchY - srcHalfSpanCss) * dpr;
  const srcSize = srcHalfSpanCss * 2 * dpr;

  const sw = sourceCanvas.width;
  const sh = sourceCanvas.height;
  const clampLeft = Math.max(0, srcX);
  const clampTop = Math.max(0, srcY);
  const clampRight = Math.min(sw, srcX + srcSize);
  const clampBottom = Math.min(sh, srcY + srcSize);

  if (clampRight > clampLeft && clampBottom > clampTop) {
    const dstX =
      centerX - radius + ((clampLeft - srcX) / srcSize) * (radius * 2);
    const dstY =
      centerY - radius + ((clampTop - srcY) / srcSize) * (radius * 2);
    const dstW = ((clampRight - clampLeft) / srcSize) * (radius * 2);
    const dstH = ((clampBottom - clampTop) / srcSize) * (radius * 2);

    ctx.drawImage(
      sourceCanvas,
      clampLeft,
      clampTop,
      clampRight - clampLeft,
      clampBottom - clampTop,
      dstX,
      dstY,
      dstW,
      dstH,
    );
  }

  // Subtle CRT scanlines inside scope glass
  ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
  for (let sy = centerY - radius; sy <= centerY + radius; sy += 3) {
    ctx.fillRect(centerX - radius, sy, radius * 2, 1);
  }

  // Outer reticle crossbars inside lens
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.42)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(centerX - radius, Math.round(centerY) + 0.5);
  ctx.lineTo(centerX - 10, Math.round(centerY) + 0.5);
  ctx.moveTo(centerX + 10, Math.round(centerY) + 0.5);
  ctx.lineTo(centerX + radius, Math.round(centerY) + 0.5);
  ctx.moveTo(Math.round(centerX) + 0.5, centerY - radius);
  ctx.lineTo(Math.round(centerX) + 0.5, centerY - 10);
  ctx.moveTo(Math.round(centerX) + 0.5, centerY + 10);
  ctx.lineTo(Math.round(centerX) + 0.5, centerY + radius);
  ctx.stroke();

  // Glowing electric cyan center targeting crosshair
  ctx.save();
  ctx.strokeStyle = reticleColor;
  ctx.shadowColor = reticleColor;
  ctx.shadowBlur = 5;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(centerX - 8, centerY);
  ctx.lineTo(centerX - 3, centerY);
  ctx.moveTo(centerX + 3, centerY);
  ctx.lineTo(centerX + 8, centerY);
  ctx.moveTo(centerX, centerY - 8);
  ctx.lineTo(centerX, centerY - 3);
  ctx.moveTo(centerX, centerY + 3);
  ctx.lineTo(centerX, centerY + 8);
  ctx.stroke();

  // Center targeting ring + crisp gold apex pixel
  ctx.beginPath();
  ctx.arc(centerX, centerY, 2.8, 0, Math.PI * 2);
  ctx.strokeStyle = reticleColor;
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.restore();

  ctx.beginPath();
  ctx.arc(centerX, centerY, 1.1, 0, Math.PI * 2);
  ctx.fillStyle = CANVAS_PALETTE.gold;
  ctx.fill();

  ctx.restore();

  // 4 cardinal glowing gold targeting pips around scope rim
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    ctx.beginPath();
    ctx.moveTo(
      centerX + Math.cos(a) * (radius + 0.5),
      centerY + Math.sin(a) * (radius + 0.5),
    );
    ctx.lineTo(
      centerX + Math.cos(a) * (outerR + 0.5),
      centerY + Math.sin(a) * (outerR + 0.5),
    );
    ctx.strokeStyle = CANVAS_PALETTE.gold;
    ctx.lineWidth = 2.2;
    ctx.stroke();
  }

  // Compact "2X" arcade scope magnification chip at bottom of bezel
  const tagText = `${zoom.toFixed(0)}X`;
  ctx.font = `700 8.5px ${FONT_MONO}`;
  const tagW = 22;
  const tagH = 13;
  const tx = Math.round(centerX - tagW * 0.5);
  const ty = Math.round(centerY + outerR - tagH * 0.55);
  ctx.fillStyle = '#070914';
  ctx.fillRect(tx, ty, tagW, tagH);
  ctx.strokeStyle = CANVAS_PALETTE.gold;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(tx + 0.5, ty + 0.5, tagW - 1, tagH - 1);
  ctx.fillStyle = CANVAS_PALETTE.gold;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(tagText, centerX, ty + tagH * 0.5 + 0.5);

  ctx.restore();
}
