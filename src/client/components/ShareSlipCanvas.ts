// High-DPI 1200x675 Retro Arcade High-Score Result Card PNG renderer for Web Share API / download

import {
  computeBellCurveGeometry,
  computeRadarPolygon,
  diagnoseOperatorProfile,
  formatCertificateSerial,
  generateBarcodeBars,
  getCalibrationGrade,
  parseSignedGaugeOffset,
  type RoundSummaryLike,
} from '../../shared/certificate';
import type { CompletedRoundSummary } from '../../shared/protocol';
import { formatDayNumber, ROUND_NAMES } from '../../shared/rounds';
import { formatTopPercent, MAX_ROUND_SCORE, MAX_TOTAL_SCORE } from '../../shared/scoring';

export interface ShareSlipPayload {
  dayNumber: number;
  dateUTC: string;
  totalScore: number;
  percentile: number;
  rounds: CompletedRoundSummary[];
  shareId?: string;
  shareUrl?: string;
  mode: 'daily' | 'practice';
  streak?: number;
}

const PALETTE = {
  room: '#080A16',
  bezel: '#171C36',
  bezelHi: '#354175',
  border: '#050711',
  crt: '#0B0E1D',
  panel: '#11162E',
  inset: '#0D1226',
  footer: '#0E1329',
  rule: '#242E5C',
  ruleBright: '#2E3B75',
  gold: '#FFBE0B',
  cyan: '#00F0FF',
  cherry: '#FF2A6D',
  emerald: '#2BFF88',
  ink: '#F4F7FF',
  muted: '#93A1CC',
  dark: '#070914',
};

function formatSignedRowError(round: CompletedRoundSummary): string {
  const d = round.details;
  if (d) {
    switch (d.kind) {
      case 'chrono': {
        const ms = Math.round(d.signedDeltaMs);
        if (ms === 0) return '0ms';
        return `${ms > 0 ? '+' : ''}${ms}ms`;
      }
      case 'deflection': {
        const deg = d.signedDeltaDeg;
        if (Math.abs(deg) < 0.05) return '0.0°';
        return `${deg > 0 ? '+' : ''}${deg.toFixed(1)}°`;
      }
      case 'aperture': {
        const pct = d.signedDeltaPct;
        if (Math.abs(pct) < 0.05) return '0.0%';
        return `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`;
      }
      default:
        break;
    }
  }
  return round.errorDisplay;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function drawHexBolt(ctx: CanvasRenderingContext2D, cx: number, cy: number, r = 6) {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = '#3B4A85';
  ctx.fill();
  ctx.strokeStyle = PALETTE.border;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.42, 0, Math.PI * 2);
  ctx.fillStyle = '#151B36';
  ctx.fill();
  ctx.restore();
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number
) {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 4;
    const r = i % 2 === 0 ? outerR : innerR;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

export async function renderShareSlipPng(payload: ShareSlipPayload): Promise<Blob> {
  if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // Proceed with fallback fonts
    }
  }

  const width = 1200;
  const height = 675;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable');
  }

  const sortedRounds = [...payload.rounds].sort((a, b) => a.roundIdx - b.roundIdx);
  const grade = getCalibrationGrade(payload.totalScore);
  const profile = diagnoseOperatorProfile(sortedRounds as RoundSummaryLike[]);
  const serial = formatCertificateSerial(
    payload.dayNumber,
    payload.totalScore,
    payload.mode === 'daily' ? payload.shareId : undefined
  );
  const radar = computeRadarPolygon(sortedRounds);
  const bell = computeBellCurveGeometry(payload.percentile);
  const barcodeBars = generateBarcodeBars(serial);

  // 1. Arcade room backdrop + pixel dot-matrix grid
  ctx.fillStyle = PALETTE.room;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = '#1D264D';
  for (let y = 8; y < height; y += 16) {
    for (let x = 8; x < width; x += 16) {
      ctx.fillRect(x, y, 2, 2);
    }
  }

  // 2. Chunky Arcade Cabinet Bezel Frame
  const frameX = 24;
  const frameY = 18;
  const frameW = width - 48;
  const frameH = height - 42;

  // Hard pixel cabinet drop shadow
  drawRoundedRect(ctx, frameX + 8, frameY + 8, frameW, frameH, 8);
  ctx.fillStyle = PALETTE.border;
  ctx.fill();

  drawRoundedRect(ctx, frameX, frameY, frameW, frameH, 8);
  ctx.fillStyle = PALETTE.bezel;
  ctx.fill();
  ctx.strokeStyle = PALETTE.border;
  ctx.lineWidth = 3;
  ctx.stroke();

  drawRoundedRect(ctx, frameX + 3, frameY + 3, frameW - 6, frameH - 6, 6);
  ctx.strokeStyle = PALETTE.bezelHi;
  ctx.lineWidth = 2;
  ctx.stroke();

  // 4 Arcade cabinet hex corner bolts
  drawHexBolt(ctx, frameX + 16, frameY + 16);
  drawHexBolt(ctx, frameX + frameW - 16, frameY + 16);
  drawHexBolt(ctx, frameX + 16, frameY + frameH - 16);
  drawHexBolt(ctx, frameX + frameW - 16, frameY + frameH - 16);

  // 3. Inner CRT High-Score Victory Card
  const cardX = 52;
  const cardY = 40;
  const cardW = width - 104;
  const cardH = height - 86;

  // Card hard shadow
  drawRoundedRect(ctx, cardX + 6, cardY + 6, cardW, cardH, 6);
  ctx.fillStyle = PALETTE.border;
  ctx.fill();

  ctx.save();
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 6);
  ctx.clip();

  ctx.fillStyle = PALETTE.panel;
  ctx.fillRect(cardX, cardY, cardW, cardH);

  // Subtle CRT scanlines inside card
  ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
  for (let sy = cardY; sy < cardY + cardH; sy += 3) {
    ctx.fillRect(cardX, sy, cardW, 1);
  }

  // Bold Arcade Gold Marquee Top Bar
  const marqueeH = 48;
  ctx.fillStyle = PALETTE.gold;
  ctx.fillRect(cardX, cardY, cardW, marqueeH);

  ctx.fillStyle = PALETTE.border;
  ctx.fillRect(cardX, cardY + marqueeH, cardW, 3);

  // Marquee crosshair icon + title
  const titleText =
    payload.mode === 'daily'
      ? `CALIBRATE #${formatDayNumber(payload.dayNumber)}`
      : 'CALIBRATE FREE PLAY';

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = PALETTE.dark;
  ctx.font = '400 18px "Press Start 2P", monospace';
  ctx.fillText(titleText, cardX + 24, cardY + marqueeH / 2 + 1);
  const titleW = ctx.measureText(titleText).width;

  ctx.fillStyle = '#332400';
  ctx.font = '700 14px "JetBrains Mono", monospace';
  ctx.fillText(payload.dateUTC, cardX + 42 + titleW, cardY + marqueeH / 2 + 1);

  // Cartridge serial pill on right of marquee
  ctx.font = '700 13px "JetBrains Mono", monospace';
  const serialW = ctx.measureText(serial).width + 20;
  const serialX = cardX + cardW - 22 - serialW;
  const serialY = cardY + 10;
  drawRoundedRect(ctx, serialX, serialY, serialW, 28, 4);
  ctx.fillStyle = PALETTE.dark;
  ctx.fill();
  ctx.fillStyle = PALETTE.gold;
  ctx.fillText(serial, serialX + 10, serialY + 15);

  // Two-column divider & perforated footer divider
  const bodyTopY = cardY + marqueeH + 3;
  const colSplitX = 492;
  const perfY = cardY + cardH - 86;

  // Footer background fill
  ctx.fillStyle = PALETTE.footer;
  ctx.fillRect(cardX, perfY, cardW, cardY + cardH - perfY);

  ctx.strokeStyle = PALETTE.rule;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(colSplitX, bodyTopY + 12);
  ctx.lineTo(colSplitX, perfY - 12);
  ctx.stroke();

  // =========================================================================
  // LEFT COLUMN: Mode Tag + Rotated Rank Stamp + 5-Axis Vector Radar + Archetype
  // =========================================================================
  const leftX = cardX + 24;
  const leftRight = colSplitX - 22;
  const leftW = leftRight - leftX;

  // Mode tag pill
  const modeLabel = payload.mode === 'daily' ? 'OFFICIAL DAILY' : 'FREE PLAY RUN';
  ctx.font = '400 9.5px "Press Start 2P", monospace';
  const modeW = ctx.measureText(modeLabel).width + 16;
  ctx.fillStyle = 'rgba(0, 240, 255, 0.12)';
  ctx.fillRect(leftX, bodyTopY + 18, modeW, 24);
  ctx.strokeStyle = 'rgba(0, 240, 255, 0.55)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(leftX + 0.75, bodyTopY + 18.75, modeW - 1.5, 22.5);
  ctx.fillStyle = PALETTE.cyan;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(modeLabel, leftX + 8, bodyTopY + 31);

  // Grade Title
  ctx.fillStyle = PALETTE.ink;
  ctx.font = '700 22px "Space Grotesk", -apple-system, sans-serif';
  ctx.fillText(grade.title, leftX, bodyTopY + 64);

  // Rotated -7deg Glowing Arcade Rank Stamp
  const sealCx = leftRight - 48;
  const sealCy = bodyTopY + 52;
  const sealR = 46;

  ctx.save();
  ctx.translate(sealCx, sealCy);
  ctx.rotate((-7 * Math.PI) / 180);

  ctx.fillStyle = PALETTE.crt;
  ctx.beginPath();
  ctx.arc(0, 0, sealR, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = grade.ringHex;
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.arc(0, 0, sealR - 1.5, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = grade.ringHex;
  ctx.globalAlpha = 0.72;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(0, 0, sealR - 7, 0, Math.PI * 2);
  ctx.stroke();

  // Inner horizontal rules
  ctx.globalAlpha = 0.45;
  ctx.beginPath();
  ctx.moveTo(-sealR + 12, -12);
  ctx.lineTo(sealR - 12, -12);
  ctx.moveTo(-sealR + 12, 13);
  ctx.lineTo(sealR - 12, 13);
  ctx.stroke();
  ctx.globalAlpha = 1;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = grade.ringHex;
  ctx.font =
    grade.stampLabel.length >= 8
      ? '400 7.5px "Press Start 2P", monospace'
      : '400 8.5px "Press Start 2P", monospace';
  ctx.fillText(grade.stampLabel, 0, -21);

  const shortUpper = grade.shortTitle.toUpperCase();
  ctx.fillStyle = grade.accentHex;
  ctx.font =
    shortUpper.length >= 9
      ? '700 10.5px "Space Grotesk", sans-serif'
      : '700 12.5px "Space Grotesk", sans-serif';
  ctx.fillText(shortUpper, 0, 1);

  ctx.fillStyle = PALETTE.muted;
  ctx.font = '700 10px "JetBrains Mono", monospace';
  ctx.fillText(`#${formatDayNumber(payload.dayNumber)}`, 0, 24);
  ctx.restore();

  // 5-Axis Vector Arcade Stat Radar Box
  const radarBoxY = bodyTopY + 104;
  const radarBoxH = 248;
  drawRoundedRect(ctx, leftX, radarBoxY, leftW, radarBoxH, 4);
  ctx.fillStyle = PALETTE.crt;
  ctx.fill();
  ctx.strokeStyle = '#253063';
  ctx.lineWidth = 2;
  ctx.stroke();

  const radarCx = leftX + leftW / 2;
  const radarCy = radarBoxY + radarBoxH / 2 + 2;
  const radarR = 84;

  // Concentric radar rings
  for (const frac of [0.25, 0.5, 0.75, 1.0]) {
    ctx.save();
    ctx.strokeStyle = frac === 1 ? 'rgba(0, 240, 255, 0.55)' : '#2C3A73';
    ctx.lineWidth = frac === 1 ? 1.6 : 1;
    if (frac < 1) ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.arc(radarCx, radarCy, radarR * frac, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // 5 spoke axes
  ctx.strokeStyle = '#2B3970';
  ctx.lineWidth = 1;
  for (const axis of radar.axes) {
    ctx.beginPath();
    ctx.moveTo(radarCx, radarCy);
    ctx.lineTo(radarCx + axis.unitX * radarR, radarCy + axis.unitY * radarR);
    ctx.stroke();
  }

  // Translucent cyan precision polygon
  ctx.beginPath();
  radar.vertices.forEach((v, idx) => {
    const px = radarCx + v.x * radarR;
    const py = radarCy + v.y * radarR;
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.fillStyle = 'rgba(0, 240, 255, 0.20)';
  ctx.fill();
  ctx.strokeStyle = PALETTE.cyan;
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // Hot cherry bullseye center
  ctx.fillStyle = PALETTE.cherry;
  ctx.beginPath();
  ctx.arc(radarCx, radarCy, 3.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(radarCx, radarCy, 1.4, 0, Math.PI * 2);
  ctx.fill();

  // Gold vertex stars + labels
  for (const axis of radar.axes) {
    const vx = radarCx + axis.x * radarR;
    const vy = radarCy + axis.y * radarR;
    const isStrongest = axis.roundIdx === profile.strongestIdx;

    drawStar(ctx, vx, vy, isStrongest ? 7.5 : 5.8, isStrongest ? 3.2 : 2.5);
    ctx.fillStyle = PALETTE.gold;
    ctx.fill();
    ctx.strokeStyle = PALETTE.border;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    const lx = radarCx + axis.labelX * (radarR + 5);
    const ly = radarCy + axis.labelY * (radarR + 5);
    ctx.textAlign =
      axis.textAnchor === 'start'
        ? 'left'
        : axis.textAnchor === 'end'
          ? 'right'
          : 'center';
    ctx.textBaseline = 'middle';

    const yOffset =
      axis.roundIdx === 0 ? -7 : axis.roundIdx === 2 || axis.roundIdx === 3 ? 4 : -4;
    ctx.fillStyle = PALETTE.ink;
    ctx.font = '700 12.5px "Space Grotesk", sans-serif';
    ctx.fillText(axis.name, lx, ly + yOffset);

    ctx.fillStyle = PALETTE.cyan;
    ctx.font = '700 11px "JetBrains Mono", monospace';
    ctx.fillText(String(axis.score), lx, ly + yOffset + 14);
  }

  // Operator Archetype Card at bottom of left column
  const diagY = perfY - 94;
  const diagH = 82;
  ctx.fillStyle = PALETTE.inset;
  ctx.fillRect(leftX, diagY, leftW, diagH);
  ctx.strokeStyle = '#293569';
  ctx.lineWidth = 2;
  ctx.strokeRect(leftX + 1, diagY + 1, leftW - 2, diagH - 2);

  ctx.fillStyle = PALETTE.cyan;
  ctx.fillRect(leftX, diagY, 4, diagH);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = PALETTE.cyan;
  ctx.font = '400 8px "Press Start 2P", monospace';
  ctx.fillText('OPERATOR ARCHETYPE', leftX + 14, diagY + 20);

  ctx.fillStyle = PALETTE.ink;
  ctx.font = '700 16px "Space Grotesk", sans-serif';
  ctx.fillText(profile.headline, leftX + 14, diagY + 41);

  ctx.fillStyle = PALETTE.muted;
  ctx.font = '500 12px "Space Grotesk", sans-serif';
  const noteLines = wrapTextLines(ctx, profile.note, leftW - 26, 2);
  noteLines.forEach((line, i) => {
    ctx.fillText(line, leftX + 14, diagY + 59 + i * 15);
  });

  // =========================================================================
  // RIGHT HIGH-SCORE LEDGER COLUMN: Giant Gold Score + Bell Curve + 5 Stages
  // =========================================================================
  const rightX = colSplitX + 24;
  const rightEdge = cardX + cardW - 24;

  // Giant Gold Score with hard drop shadow
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '700 66px "JetBrains Mono", monospace';
  const scoreStr = String(payload.totalScore);
  ctx.fillStyle = PALETTE.border;
  ctx.fillText(scoreStr, rightX + 3, bodyTopY + 71);
  ctx.fillStyle = PALETTE.gold;
  ctx.fillText(scoreStr, rightX, bodyTopY + 68);
  const scoreWidth = ctx.measureText(scoreStr).width;

  ctx.fillStyle = PALETTE.muted;
  ctx.font = '700 21px "JetBrains Mono", monospace';
  ctx.fillText(`/ ${MAX_TOTAL_SCORE}`, rightX + scoreWidth + 10, bodyTopY + 68);

  // Cherry Worldwide Rank Pill
  const rankLabel =
    payload.mode === 'daily'
      ? `${formatTopPercent(payload.percentile).toUpperCase()} WORLDWIDE`
      : `${formatTopPercent(payload.percentile).toUpperCase()} FREE PLAY`;
  ctx.font = '400 9.5px "Press Start 2P", monospace';
  const badgeW = ctx.measureText(rankLabel).width + 20;
  drawRoundedRect(ctx, rightX, bodyTopY + 82, badgeW, 28, 3);
  ctx.fillStyle = PALETTE.cherry;
  ctx.fill();
  ctx.strokeStyle = PALETTE.border;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#FFFFFF';
  ctx.textBaseline = 'middle';
  ctx.fillText(rankLabel, rightX + 10, bodyTopY + 97);

  // Inline Glowing Vector Global Bell Curve Panel
  const bellW = 282;
  const bellH = 92;
  const bellX = rightEdge - bellW;
  const bellY = bodyTopY + 18;

  drawRoundedRect(ctx, bellX, bellY, bellW, bellH, 4);
  ctx.fillStyle = PALETTE.crt;
  ctx.fill();
  ctx.strokeStyle = '#263163';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = PALETTE.muted;
  ctx.font = '700 10.5px "Space Grotesk", sans-serif';
  ctx.fillText('GLOBAL CURVE', bellX + 10, bellY + 18);
  ctx.textAlign = 'right';
  ctx.fillStyle = PALETTE.cyan;
  ctx.font = '700 11px "JetBrains Mono", monospace';
  ctx.fillText(`P${payload.percentile.toFixed(1)}`, bellX + bellW - 10, bellY + 18);
  ctx.textAlign = 'left';

  const plotX = bellX + 12;
  const plotY = bellY + 26;
  const plotW = bellW - 24;
  const plotH = 54;
  const plotBaseY = plotY + plotH;

  // Bell curve cyan area & stroke
  ctx.beginPath();
  ctx.moveTo(plotX, plotBaseY);
  for (const pt of bell.curvePoints) {
    ctx.lineTo(plotX + pt.x * plotW, plotBaseY - pt.y * (plotH - 6));
  }
  ctx.lineTo(plotX + plotW, plotBaseY);
  ctx.closePath();
  ctx.fillStyle = 'rgba(0, 240, 255, 0.16)';
  ctx.fill();

  ctx.beginPath();
  bell.curvePoints.forEach((pt, idx) => {
    const px = plotX + pt.x * plotW;
    const py = plotBaseY - pt.y * (plotH - 6);
    if (idx === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.strokeStyle = PALETTE.cyan;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Baseline rule
  ctx.strokeStyle = '#2B3970';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(plotX, plotBaseY);
  ctx.lineTo(plotX + plotW, plotBaseY);
  ctx.stroke();

  // Hot cherry vertical laser pin + marker dot
  const mx = plotX + bell.markerX * plotW;
  const my = plotBaseY - bell.markerY * (plotH - 6);
  ctx.strokeStyle = PALETTE.cherry;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(mx, plotBaseY);
  ctx.lineTo(mx, plotY + 1);
  ctx.stroke();

  ctx.fillStyle = PALETTE.cherry;
  ctx.beginPath();
  ctx.arc(mx, my, 4.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Ledger header divider
  const ledgerTopY = bodyTopY + 124;
  ctx.strokeStyle = PALETTE.rule;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(rightX, ledgerTopY);
  ctx.lineTo(rightEdge, ledgerTopY);
  ctx.stroke();

  // Ledger column headers
  const colNameX = rightX;
  const colErrRightX = rightX + 258;
  const colGaugeX = rightX + 282;
  const colGaugeW = 204;

  ctx.fillStyle = PALETTE.muted;
  ctx.font = '700 11px "JetBrains Mono", monospace';
  ctx.fillText('STAGE', colNameX, ledgerTopY + 21);
  ctx.textAlign = 'right';
  ctx.fillText('ERROR', colErrRightX, ledgerTopY + 21);
  ctx.textAlign = 'center';
  ctx.fillText('TOLERANCE', colGaugeX + colGaugeW / 2, ledgerTopY + 21);
  ctx.textAlign = 'right';
  ctx.fillText('SCORE', rightEdge, ledgerTopY + 21);
  ctx.textAlign = 'left';

  ctx.strokeStyle = PALETTE.ruleBright;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(rightX, ledgerTopY + 30);
  ctx.lineTo(rightEdge, ledgerTopY + 30);
  ctx.stroke();

  // 5-Round Arcade Stage Breakdown Rows
  const rowStartY = ledgerTopY + 34;
  const availH = perfY - 12 - rowStartY;
  const rowH = availH / 5;

  sortedRounds.forEach((row, idx) => {
    const y = rowStartY + idx * rowH;
    const midY = y + rowH / 2;
    const gauge = parseSignedGaugeOffset(row);
    const errText = formatSignedRowError(row);

    ctx.textBaseline = 'middle';
    ctx.fillStyle = PALETTE.gold;
    ctx.font = '700 14px "JetBrains Mono", monospace';
    ctx.fillText(`${row.roundIdx + 1}.`, colNameX, midY);

    ctx.fillStyle = PALETTE.ink;
    ctx.font = '700 17px "Space Grotesk", sans-serif';
    ctx.fillText(ROUND_NAMES[row.roundIdx], colNameX + 26, midY);

    ctx.textAlign = 'right';
    ctx.fillStyle = PALETTE.muted;
    ctx.font = '500 15px "JetBrains Mono", monospace';
    ctx.fillText(errText, colErrRightX, midY);
    ctx.textAlign = 'left';

    // Center-zero glowing tolerance gauge
    const trackH = 18;
    const trackY = midY - trackH / 2;
    ctx.fillStyle = '#080B18';
    ctx.fillRect(colGaugeX, trackY, colGaugeW, trackH);
    ctx.strokeStyle = '#2A366B';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(colGaugeX + 0.75, trackY + 0.75, colGaugeW - 1.5, trackH - 1.5);

    ctx.strokeStyle = 'rgba(147, 161, 204, 0.24)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(colGaugeX + colGaugeW * 0.25, trackY + 3);
    ctx.lineTo(colGaugeX + colGaugeW * 0.25, trackY + trackH - 3);
    ctx.moveTo(colGaugeX + colGaugeW * 0.75, trackY + 3);
    ctx.lineTo(colGaugeX + colGaugeW * 0.75, trackY + trackH - 3);
    ctx.stroke();

    const centerX = colGaugeX + colGaugeW / 2;
    const offsetPx = gauge.signedOffset * (colGaugeW * 0.44);
    const pipX = centerX + offsetPx;
    const tierColor =
      row.score >= 170
        ? PALETTE.emerald
        : row.score >= 110
          ? PALETTE.cyan
          : PALETTE.cherry;
    const tierFill =
      row.score >= 170
        ? 'rgba(43, 255, 136, 0.34)'
        : row.score >= 110
          ? 'rgba(0, 240, 255, 0.32)'
          : 'rgba(255, 42, 109, 0.36)';

    if (Math.abs(offsetPx) > 1) {
      const fx = Math.min(centerX, pipX);
      ctx.fillStyle = tierFill;
      ctx.fillRect(fx, trackY + 3, Math.abs(offsetPx), trackH - 6);
    }

    // Bright gold center datum line
    ctx.fillStyle = PALETTE.gold;
    ctx.fillRect(centerX - 1, trackY, 2, trackH);

    // Glowing indicator pip
    ctx.fillStyle = tierColor;
    ctx.fillRect(pipX - 3.5, trackY + 2, 7, trackH - 4);

    // Right-aligned score / 200
    ctx.textAlign = 'right';
    ctx.fillStyle = tierColor;
    ctx.font = '700 18px "JetBrains Mono", monospace';
    ctx.fillText(String(row.score), rightEdge - 46, midY);

    ctx.fillStyle = '#6674A3';
    ctx.font = '500 13px "JetBrains Mono", monospace';
    ctx.fillText(`/${MAX_ROUND_SCORE}`, rightEdge, midY + 1);
    ctx.textAlign = 'left';

    if (idx < sortedRounds.length - 1) {
      ctx.strokeStyle = '#1E2750';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(rightX, y + rowH);
      ctx.lineTo(rightEdge, y + rowH);
      ctx.stroke();
    }
  });

  // =========================================================================
  // PERFORATED ARCADE TICKET FOOTER: Barcode + Rank + parsahp.cv
  // =========================================================================
  ctx.save();
  ctx.strokeStyle = '#354482';
  ctx.lineWidth = 2;
  ctx.setLineDash([7, 5]);
  ctx.beginPath();
  ctx.moveTo(cardX + 16, perfY);
  ctx.lineTo(cardX + cardW - 16, perfY);
  ctx.stroke();
  ctx.restore();

  // Semicircular ticket notches
  for (const nx of [cardX, cardX + cardW]) {
    ctx.save();
    ctx.fillStyle = PALETTE.bezel;
    ctx.beginPath();
    ctx.arc(nx, perfY, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = PALETTE.border;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  // High-contrast dark-on-gold deterministic serial barcode badge
  const bcBoxX = leftX;
  const bcBoxY = perfY + 14;
  const bcBoxW = 248;
  const bcBoxH = 56;
  drawRoundedRect(ctx, bcBoxX, bcBoxY, bcBoxW, bcBoxH, 4);
  ctx.fillStyle = PALETTE.gold;
  ctx.fill();
  ctx.strokeStyle = PALETTE.border;
  ctx.lineWidth = 2;
  ctx.stroke();

  const bcX = bcBoxX + 10;
  const bcY = bcBoxY + 7;
  const bcW = bcBoxW - 20;
  const bcH = 28;
  ctx.fillStyle = PALETTE.dark;
  for (const bar of barcodeBars) {
    ctx.fillRect(bcX + bar.x * bcW, bcY, Math.max(1.2, bar.w * bcW), bcH);
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = PALETTE.dark;
  ctx.font = '700 10.5px "JetBrains Mono", monospace';
  ctx.fillText(serial, bcX, bcBoxY + bcBoxH - 7);

  // Middle footer metadata (Rank + Streak)
  ctx.fillStyle = PALETTE.gold;
  ctx.font = '400 11px "Press Start 2P", monospace';
  ctx.fillText(`${grade.stampLabel}  ${grade.title.toUpperCase()}`, rightX, perfY + 36);

  ctx.fillStyle = PALETTE.muted;
  ctx.font = '500 13px "Space Grotesk", sans-serif';
  const streakLine =
    payload.streak && payload.streak > 0
      ? `Daily streak: ${payload.streak} ${payload.streak === 1 ? 'day' : 'days'}   •   Retro Arcade by Parsa`
      : 'Zero-login daily retro arcade challenge by Parsa';
  ctx.fillText(streakLine, rightX, perfY + 60);

  // Right glowing cyan domain stamp
  ctx.textAlign = 'right';
  ctx.fillStyle = PALETTE.cyan;
  ctx.font = '700 18px "JetBrains Mono", monospace';
  const displayUrl = payload.shareUrl
    ? payload.shareUrl.replace(/^https?:\/\//, '')
    : 'parsahp.cv';
  ctx.fillText(displayUrl, rightEdge, perfY + 48);
  ctx.textAlign = 'left';

  ctx.restore();

  // Outer crisp border around the clipped CRT Victory Card
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 6);
  ctx.strokeStyle = PALETTE.border;
  ctx.lineWidth = 3;
  ctx.stroke();

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Failed to encode arcade high-score card PNG'));
        }
      },
      'image/png',
      1
    );
  });
}

export async function shareOrDownloadSlipPng(
  payload: ShareSlipPayload
): Promise<'shared' | 'downloaded'> {
  const blob = await renderShareSlipPng(payload);
  const serial = formatDayNumber(payload.dayNumber);
  const filename =
    payload.mode === 'daily'
      ? `calibrate-${serial}.png`
      : `calibrate-freeplay-${payload.dateUTC}.png`;

  const file = new File([blob], filename, { type: 'image/png' });

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.canShare === 'function' &&
    typeof navigator.share === 'function'
  ) {
    try {
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          title:
            payload.mode === 'daily'
              ? `CALIBRATE #${serial}`
              : 'CALIBRATE Free Play',
          text: `Score ${payload.totalScore} / ${MAX_TOTAL_SCORE}`,
          files: [file],
        });
        return 'shared';
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return 'shared';
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  return 'downloaded';
}
