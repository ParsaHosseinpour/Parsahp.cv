/**
 * Edge OpenGraph SVG Retro Arcade High-Score Result Card renderer (`/og/:shareId`)
 * and standalone share permalink HTML renderer (`/s/:shareId`) for CALIBRATE.
 *
 * Authentic 1988 Retro / Arcade Vector CRT aesthetic — pure deterministic SVG/HTML
 * with strict XML/HTML escaping and zero external runtime dependencies.
 */

import {
  computeBellCurveGeometry,
  computeRadarPolygon,
  diagnoseOperatorProfile,
  formatCertificateSerial,
  formatDayNumber,
  formatTopPercent,
  generateBarcodeBars,
  getCalibrationGrade,
  MAX_ROUND_SCORE,
  MAX_TOTAL_SCORE,
  parseSignedGaugeOffset,
  ROUND_NAMES,
} from "../shared";
import type {
  BarcodeBar,
  BellCurveGeometry,
  CalibrationGrade,
  CompletedRoundSummary,
  RadarPolygonGeometry,
  ShareSlipRecord,
} from "../shared";

const CANONICAL_ORIGIN = "https://parsahp.cv";

const FONT_SANS =
  "'Space Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
const FONT_MONO =
  "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

const COLOR_BACKDROP = "#080A16";
const COLOR_CABINET = "#171C36";
const COLOR_CABINET_HI = "#354175";
const COLOR_CRT = "#0F142B";
const COLOR_PANEL = "#151B38";
const COLOR_WELL = "#090D1E";
const COLOR_BORDER = "#2A3566";
const COLOR_GOLD = "#FFBE0B";
const COLOR_CYAN = "#00F0FF";
const COLOR_CHERRY = "#FF2A6D";
const COLOR_EMERALD = "#2BFF88";
const COLOR_INK = "#F4F7FF";
const COLOR_INK_SUB = "#B8C5E8";
const COLOR_INK_MUTED = "#93A1CC";

function escapeXml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sortedRounds(rounds: readonly CompletedRoundSummary[]): CompletedRoundSummary[] {
  return [...rounds].sort((a, b) => a.roundIdx - b.roundIdx);
}

function formatCountryLabel(country: string | null): string {
  const trimmed = (country ?? "").trim().toUpperCase();
  return trimmed.length > 0 && trimmed !== "XX" ? `PLAYER ${trimmed}` : "GLOBAL CABINET";
}

function formatRankSummary(grade: CalibrationGrade): string {
  return `${grade.stampLabel} · ${grade.title}`;
}

function getTierColor(score: number): string {
  if (score >= 170) return COLOR_EMERALD;
  if (score >= 110) return COLOR_CYAN;
  return COLOR_CHERRY;
}

function getTierClass(score: number): "tier-emerald" | "tier-cyan" | "tier-cherry" {
  if (score >= 170) return "tier-emerald";
  if (score >= 110) return "tier-cyan";
  return "tier-cherry";
}

function wrapTextLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current.length === 0 ? word : `${current} ${word}`;
    if (candidate.length <= maxChars || current.length === 0) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }

  if (current.length > 0) {
    lines.push(current);
  }

  if (lines.length <= maxLines) {
    return lines;
  }

  const kept = lines.slice(0, maxLines - 1);
  const remainder = lines.slice(maxLines - 1).join(" ");
  kept.push(
    remainder.length > maxChars - 1
      ? `${remainder.slice(0, maxChars - 1).trimEnd()}…`
      : remainder,
  );
  return kept;
}

/**
 * Renders chunky dark-metal hex bolts for the 4 corners of the arcade cabinet bezel.
 */
function renderCabinetBolt(cx: number, cy: number): string {
  const r = 5.4;
  const pts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i - Math.PI / 6;
    pts.push(`${(cx + Math.cos(a) * r).toFixed(1)},${(cy + Math.sin(a) * r).toFixed(1)}`);
  }
  return [
    `<g aria-hidden="true">`,
    `  <circle cx="${cx}" cy="${cy}" r="7.5" fill="#050711" />`,
    `  <polygon points="${pts.join(" ")}" fill="#2A3566" stroke="#4E60A6" stroke-width="1" />`,
    `  <circle cx="${cx}" cy="${cy}" r="2.1" fill="#0B0E1D" stroke="#354175" stroke-width="0.8" />`,
    `</g>`,
  ].join("\n    ");
}

/**
 * Renders the 5-Axis Vector Arcade Stat Radar inside an SVG container.
 */
function renderRadarGroup(
  cx: number,
  cy: number,
  radius: number,
  radar: RadarPolygonGeometry,
): string {
  const ringRatios = [0.25, 0.5, 0.75, 1.0];
  const rings = ringRatios.map((ratio, idx) => {
    const r = (radius * ratio).toFixed(1);
    const isOuter = idx === ringRatios.length - 1;
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${isOuter ? "#3E5194" : "#25305E"}" stroke-width="${isOuter ? "1.4" : "1"}" />`;
  });

  // Subtle cyan outer glow ring + dashed inner hub
  rings.push(
    `<circle cx="${cx}" cy="${cy}" r="${(radius + 2.5).toFixed(1)}" fill="none" stroke="${COLOR_CYAN}" stroke-opacity="0.22" stroke-width="1" />`,
  );
  const innerHubR = (radius * radar.minRadius).toFixed(1);
  rings.unshift(
    `<circle cx="${cx}" cy="${cy}" r="${innerHubR}" fill="none" stroke="#354175" stroke-width="1" stroke-dasharray="2.5 2.5" />`,
  );

  const spokes = radar.axes.map((axis) => {
    const x2 = (cx + axis.unitX * radius).toFixed(1);
    const y2 = (cy + axis.unitY * radius).toFixed(1);
    const tickX1 = (cx + axis.unitX * (radius - 4.5)).toFixed(1);
    const tickY1 = (cy + axis.unitY * (radius - 4.5)).toFixed(1);
    const tickX2 = (cx + axis.unitX * (radius + 3.5)).toFixed(1);
    const tickY2 = (cy + axis.unitY * (radius + 3.5)).toFixed(1);
    return [
      `<line x1="${cx}" y1="${cy}" x2="${x2}" y2="${y2}" stroke="#2A3566" stroke-width="1.1" />`,
      `<line x1="${tickX1}" y1="${tickY1}" x2="${tickX2}" y2="${tickY2}" stroke="${COLOR_GOLD}" stroke-width="1.6" />`,
    ].join("\n      ");
  });

  const polygonPoints = radar.vertices
    .map((v) => `${(cx + v.x * radius).toFixed(1)},${(cy + v.y * radius).toFixed(1)}`)
    .join(" ");

  const vertexPins = radar.axes.map((axis) => {
    const vx = (cx + axis.x * radius).toFixed(1);
    const vy = (cy + axis.y * radius).toFixed(1);
    return [
      `<circle cx="${vx}" cy="${vy}" r="5.2" fill="${COLOR_CRT}" stroke="${COLOR_CYAN}" stroke-width="1.7" />`,
      `<circle cx="${vx}" cy="${vy}" r="2.7" fill="${COLOR_GOLD}" />`,
    ].join("\n      ");
  });

  const labels = radar.axes.map((axis) => {
    const lx = cx + axis.labelX * radius;
    const ly = cy + axis.labelY * radius;
    const isTop = axis.roundIdx === 0;
    const isBottom = axis.roundIdx === 2 || axis.roundIdx === 3;
    const nameY = isTop ? ly - 5 : isBottom ? ly + 2 : ly - 2;
    const scoreY = nameY + 13.5;

    return [
      `<text x="${lx.toFixed(1)}" y="${nameY.toFixed(1)}" text-anchor="${axis.textAnchor}" fill="${COLOR_INK}" font-family="${FONT_SANS}" font-size="12.5" font-weight="700">${escapeXml(axis.name)}</text>`,
      `<text x="${lx.toFixed(1)}" y="${scoreY.toFixed(1)}" text-anchor="${axis.textAnchor}" fill="${COLOR_CYAN}" font-family="${FONT_MONO}" font-size="10.5" font-weight="600">${axis.score}</text>`,
    ].join("\n      ");
  });

  return [
    `<g data-element="radar-fingerprint">`,
    `  ${rings.join("\n    ")}`,
    `  ${spokes.join("\n    ")}`,
    `  <polygon points="${polygonPoints}" fill="${COLOR_CYAN}" fill-opacity="0.2" stroke="${COLOR_CYAN}" stroke-width="2.5" stroke-linejoin="round" />`,
    `  ${vertexPins.join("\n    ")}`,
    `  <!-- Hot cherry center bullseye -->`,
    `  <line x1="${(cx - 8).toFixed(1)}" y1="${cy}" x2="${(cx + 8).toFixed(1)}" y2="${cy}" stroke="${COLOR_CHERRY}" stroke-opacity="0.6" stroke-width="1.2" />`,
    `  <line x1="${cx}" y1="${(cy - 8).toFixed(1)}" x2="${cx}" y2="${(cy + 8).toFixed(1)}" stroke="${COLOR_CHERRY}" stroke-opacity="0.6" stroke-width="1.2" />`,
    `  <circle cx="${cx}" cy="${cy}" r="3.6" fill="${COLOR_CHERRY}" />`,
    `  ${labels.join("\n    ")}`,
    `</g>`,
  ].join("\n    ");
}

/**
 * Renders the rotated -7deg Glowing Arcade Rank Stamp with guaranteed inner-ring text clearance
 * (no colliding flanking dots).
 */
function renderGradeSealGroup(
  cx: number,
  cy: number,
  radius: number,
  grade: CalibrationGrade,
  rotationDeg = -7,
): string {
  const rOuter = radius;
  const rDash = radius - 4.8;
  const rInner = radius - 9.2;
  const ruleHalf = Math.round(rInner * 0.72);
  const stampFontSize =
    grade.stampLabel.length >= 10 ? 8.5 : grade.stampLabel.length >= 8 ? 10 : 11.4;
  const stampLetterSpacing =
    grade.stampLabel.length >= 10 ? "0.2" : grade.stampLabel.length >= 8 ? "0.35" : "0.5";
  const titleFontSize = grade.shortTitle.length >= 10 ? 8.2 : 9.4;

  return [
    `<g data-element="grade-seal" transform="translate(${cx}, ${cy}) rotate(${rotationDeg})">`,
    `  <circle cx="0" cy="0" r="${(rOuter + 2).toFixed(1)}" fill="none" stroke="${escapeXml(grade.ringHex)}" stroke-opacity="0.24" stroke-width="4.5" />`,
    `  <circle cx="0" cy="0" r="${rOuter.toFixed(1)}" fill="#0B0E1D" fill-opacity="0.96" stroke="${escapeXml(grade.ringHex)}" stroke-width="2.4" />`,
    `  <circle cx="0" cy="0" r="${rDash.toFixed(1)}" fill="none" stroke="${escapeXml(grade.ringHex)}" stroke-width="1" stroke-dasharray="3 2.5" stroke-opacity="0.72" />`,
    `  <circle cx="0" cy="0" r="${rInner.toFixed(1)}" fill="none" stroke="${escapeXml(grade.ringHex)}" stroke-width="1.2" />`,
    `  <text x="0" y="-14.5" text-anchor="middle" fill="${escapeXml(grade.ringHex)}" fill-opacity="0.9" font-family="${FONT_MONO}" font-size="6.2" font-weight="700" letter-spacing="0.9">CALIBRATE</text>`,
    `  <line x1="${-ruleHalf}" y1="-9.2" x2="${ruleHalf}" y2="-9.2" stroke="${escapeXml(grade.ringHex)}" stroke-opacity="0.6" stroke-width="1" />`,
    `  <text x="0" y="4.0" text-anchor="middle" fill="${escapeXml(grade.ringHex)}" font-family="${FONT_MONO}" font-size="${stampFontSize}" font-weight="700" letter-spacing="${stampLetterSpacing}">${escapeXml(grade.stampLabel)}</text>`,
    `  <line x1="${-ruleHalf}" y1="10.0" x2="${ruleHalf}" y2="10.0" stroke="${escapeXml(grade.ringHex)}" stroke-opacity="0.6" stroke-width="1" />`,
    `  <text x="0" y="21.0" text-anchor="middle" fill="${escapeXml(grade.accentHex)}" font-family="${FONT_SANS}" font-size="${titleFontSize}" font-weight="700">${escapeXml(grade.shortTitle)}</text>`,
    `</g>`,
  ].join("\n    ");
}

/**
 * Renders the inline Vector Global Bell Curve with electric cyan curve and cherry vertical rank pin.
 */
function renderBellCurveGroup(
  x: number,
  baselineY: number,
  width: number,
  height: number,
  bell: BellCurveGeometry,
): string {
  const curveCoords = bell.curvePoints.map((pt) => ({
    sx: x + pt.x * width,
    sy: baselineY - pt.y * height,
  }));

  const linePath = curveCoords
    .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.sx.toFixed(1)},${pt.sy.toFixed(1)}`)
    .join(" ");

  const fullAreaPath = `${linePath} L${(x + width).toFixed(1)},${baselineY.toFixed(1)} L${x.toFixed(1)},${baselineY.toFixed(1)} Z`;

  const markerSx = x + bell.markerX * width;
  const markerSy = baselineY - bell.markerY * height;

  const leftCoords = curveCoords.filter((pt) => pt.sx <= markerSx);
  const shadedPath =
    leftCoords.length > 0
      ? `${leftCoords
          .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.sx.toFixed(1)},${pt.sy.toFixed(1)}`)
          .join(" ")} L${markerSx.toFixed(1)},${markerSy.toFixed(1)} L${markerSx.toFixed(1)},${baselineY.toFixed(1)} L${x.toFixed(1)},${baselineY.toFixed(1)} Z`
      : "";

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const tx = (x + t * width).toFixed(1);
    const len = t === 0.5 ? 5 : 3;
    return `<line x1="${tx}" y1="${baselineY.toFixed(1)}" x2="${tx}" y2="${(baselineY + len).toFixed(1)}" stroke="#4D5E9E" stroke-width="1" />`;
  });

  const needleTopY = baselineY - height - 6;

  return [
    `<g data-element="bell-curve">`,
    `  <path d="${fullAreaPath}" fill="${COLOR_CYAN}" fill-opacity="0.09" />`,
    shadedPath ? `  <path d="${shadedPath}" fill="${COLOR_CYAN}" fill-opacity="0.24" />` : "",
    `  <path d="${linePath}" fill="none" stroke="${COLOR_CYAN}" stroke-width="2" stroke-linejoin="round" />`,
    `  <line x1="${x.toFixed(1)}" y1="${baselineY.toFixed(1)}" x2="${(x + width).toFixed(1)}" y2="${baselineY.toFixed(1)}" stroke="#354175" stroke-width="1.2" />`,
    `  ${ticks.join("\n    ")}`,
    `  <!-- Hot cherry global rank pin -->`,
    `  <polygon points="${markerSx.toFixed(1)},${(needleTopY + 5.5).toFixed(1)} ${(markerSx - 4.2).toFixed(1)},${needleTopY.toFixed(1)} ${(markerSx + 4.2).toFixed(1)},${needleTopY.toFixed(1)}" fill="${COLOR_CHERRY}" />`,
    `  <line x1="${markerSx.toFixed(1)}" y1="${(needleTopY + 4).toFixed(1)}" x2="${markerSx.toFixed(1)}" y2="${(baselineY + 2).toFixed(1)}" stroke="${COLOR_CHERRY}" stroke-width="2" />`,
    `  <circle cx="${markerSx.toFixed(1)}" cy="${markerSy.toFixed(1)}" r="3.8" fill="${COLOR_CHERRY}" stroke="${COLOR_CRT}" stroke-width="1.4" />`,
    `</g>`,
  ]
    .filter(Boolean)
    .join("\n    ");
}

/**
 * Renders high-contrast deterministic serial barcode bars into SVG <rect> elements.
 */
function renderBarcodeGroup(
  x: number,
  y: number,
  width: number,
  height: number,
  bars: readonly BarcodeBar[],
  fill = COLOR_INK,
): string {
  const rects = bars.map((bar) => {
    const rx = (x + bar.x * width).toFixed(2);
    const rw = Math.max(1.2, bar.w * width).toFixed(2);
    return `<rect x="${rx}" y="${y}" width="${rw}" height="${height}" fill="${fill}" />`;
  });
  return [
    `<g data-element="serial-barcode">`,
    `  ${rects.join("\n    ")}`,
    `</g>`,
  ].join("\n    ");
}

/**
 * Renders a crisp 1200x630 Retro Arcade High-Score Result Card SVG for social unfurls (`/og/:shareId`).
 */
export function renderOgSvg(slip: ShareSlipRecord): string {
  const dayStr = formatDayNumber(slip.dayNumber);
  const topStr = formatTopPercent(slip.percentile);
  const rows = sortedRounds(slip.rounds);
  const sharePath = `parsahp.cv/s/${slip.shareId}`;
  const countryLabel = formatCountryLabel(slip.country);

  const grade = getCalibrationGrade(slip.totalScore);
  const profile = diagnoseOperatorProfile(rows);
  const serial = formatCertificateSerial(slip.dayNumber, slip.totalScore, slip.shareId);
  const radar = computeRadarPolygon(rows);
  const bell = computeBellCurveGeometry(slip.percentile);
  const barcodeBars = generateBarcodeBars(serial);
  const rankSummary = formatRankSummary(grade);

  const noteLines = wrapTextLines(profile.note, 46, 3);
  const noteElements = noteLines
    .map(
      (line, idx) =>
        `<text x="82" y="${504 + idx * 18}" fill="${COLOR_INK_SUB}" font-family="${FONT_SANS}" font-size="13" font-weight="500">${escapeXml(line)}</text>`,
    )
    .join("\n    ");

  // 5-Round Arcade Stage Breakdown rows (Right Column x=502..1136)
  const trackX = 756;
  const trackW = 228;
  const centerX = trackX + trackW / 2; // 870
  const maxTravel = 104;

  const ledgerRows = rows
    .map((round, i) => {
      const rowY = 248 + i * 48;
      const name = ROUND_NAMES[round.roundIdx] ?? `Round ${round.roundIdx + 1}`;
      const label = `${round.roundIdx + 1}. ${name}`;
      const gauge = parseSignedGaugeOffset(round);
      const offsetPx = gauge.signedOffset * maxTravel;
      const pipX = centerX + offsetPx;

      const barLeft = Math.min(centerX, pipX);
      const barW = Math.abs(pipX - centerX);
      const isBullseye = Math.abs(offsetPx) < 1.5;
      const tierColor = getTierColor(round.score);

      const gaugeFill = isBullseye
        ? [
            `<circle cx="${centerX}" cy="${rowY - 5}" r="8.5" fill="${COLOR_EMERALD}" fill-opacity="0.26" />`,
            `<circle cx="${centerX}" cy="${rowY - 5}" r="4.8" fill="${COLOR_EMERALD}" />`,
          ].join("\n      ")
        : [
            `<rect x="${barLeft.toFixed(1)}" y="${rowY - 10}" width="${Math.max(2, barW).toFixed(1)}" height="10" rx="1.5" fill="${tierColor}" fill-opacity="0.34" />`,
            `<rect x="${(pipX - 3.5).toFixed(1)}" y="${rowY - 13.5}" width="7" height="17" rx="1.5" fill="${tierColor}" stroke="#050711" stroke-width="0.9" />`,
          ].join("\n      ");

      const divider =
        i < rows.length - 1
          ? `<line x1="502" y1="${rowY + 18}" x2="1136" y2="${rowY + 18}" stroke="#1E274D" stroke-width="1" />`
          : "";

      return [
        `<g data-round="${round.roundIdx}">`,
        `  <text x="502" y="${rowY}" fill="${COLOR_INK}" font-family="${FONT_SANS}" font-size="17" font-weight="600">${escapeXml(label)}</text>`,
        `  <text x="654" y="${rowY}" fill="${COLOR_INK_SUB}" font-family="${FONT_MONO}" font-size="15" font-weight="500">${escapeXml(round.errorDisplay)}</text>`,
        `  <!-- Chunky glowing center-zero tolerance gauge -->`,
        `  <rect x="${trackX}" y="${rowY - 12}" width="${trackW}" height="14" rx="2.5" fill="${COLOR_WELL}" stroke="${COLOR_BORDER}" stroke-width="1.2" />`,
        `  <line x1="${trackX + trackW * 0.25}" y1="${rowY - 10}" x2="${trackX + trackW * 0.25}" y2="${rowY}" stroke="#232E59" stroke-width="1" />`,
        `  <line x1="${trackX + trackW * 0.75}" y1="${rowY - 10}" x2="${trackX + trackW * 0.75}" y2="${rowY}" stroke="#232E59" stroke-width="1" />`,
        `  ${gaugeFill}`,
        `  <line x1="${centerX}" y1="${rowY - 15}" x2="${centerX}" y2="${rowY + 5}" stroke="${COLOR_GOLD}" stroke-width="1.8" />`,
        `  <text x="1136" y="${rowY}" text-anchor="end" fill="${tierColor}" font-family="${FONT_MONO}" font-size="19" font-weight="700">${round.score}<tspan fill="#7C8AB8" font-weight="500" font-size="13.5"> / ${MAX_ROUND_SCORE}</tspan></text>`,
        `  ${divider}`,
        `</g>`,
      ]
        .filter(Boolean)
        .join("\n    ");
    })
    .join("\n    ");

  const peakAxisName = ROUND_NAMES[profile.strongestIdx] ?? "Bisect";

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="CALIBRATE #${escapeXml(dayStr)} Retro Arcade High-Score Result Card: ${slip.totalScore} out of ${MAX_TOTAL_SCORE}, ${escapeXml(grade.stampLabel)} ${escapeXml(grade.title)}">
  <defs>
    <pattern id="cabinetDots" width="16" height="16" patternUnits="userSpaceOnUse">
      <rect x="2" y="2" width="2" height="2" fill="#1D2448" fill-opacity="0.55" />
    </pattern>
    <pattern id="crtScanlines" width="4" height="4" patternUnits="userSpaceOnUse">
      <rect y="2" width="4" height="1.2" fill="#000000" fill-opacity="0.22" />
    </pattern>
  </defs>

  <!-- Outer arcade cabinet backdrop -->
  <rect width="1200" height="630" fill="${COLOR_BACKDROP}" />
  <rect width="1200" height="630" fill="url(#cabinetDots)" />

  <!-- Hard pixel arcade cabinet drop shadow -->
  <rect x="22" y="22" width="1168" height="598" rx="6" fill="#050711" />

  <!-- Chunky arcade cabinet bezel (#171C36) with #354175 highlight -->
  <rect x="16" y="14" width="1168" height="598" rx="6" fill="${COLOR_CABINET}" stroke="#050711" stroke-width="3" />
  <rect x="19" y="17" width="1162" height="592" rx="4" fill="none" stroke="${COLOR_CABINET_HI}" stroke-width="2" />
  <line x1="22" y1="18" x2="1178" y2="18" stroke="#5365B0" stroke-opacity="0.7" stroke-width="1.5" />

  <!-- 4 corner cabinet hex bolts -->
  ${renderCabinetBolt(30, 28)}
  ${renderCabinetBolt(1170, 28)}
  ${renderCabinetBolt(30, 598)}
  ${renderCabinetBolt(1170, 598)}

  <!-- Inner CRT victory screen (#0F142B) -->
  <rect x="42" y="38" width="1116" height="552" rx="4" fill="${COLOR_CRT}" stroke="${COLOR_BORDER}" stroke-width="2" />
  <rect x="44" y="40" width="1112" height="548" rx="3" fill="none" stroke="#050711" stroke-width="1.5" />

  <!-- Subtle horizontal CRT scanlines -->
  <rect x="44" y="48" width="1112" height="538" fill="url(#crtScanlines)" />

  <!-- Bold #FFBE0B arcade gold top marquee accent bar -->
  <rect x="42" y="38" width="1116" height="8" rx="2" fill="${COLOR_GOLD}" />
  <line x1="44" y1="47" x2="1156" y2="47" stroke="#050711" stroke-width="1.5" />

  <!-- Glowing arcade corner targeting brackets -->
  <g stroke="${COLOR_GOLD}" stroke-width="2" aria-hidden="true">
    <line x1="50" y1="68" x2="50" y2="55" />
    <line x1="50" y1="55" x2="64" y2="55" />
    <line x1="1136" y1="55" x2="1150" y2="55" />
    <line x1="1150" y1="55" x2="1150" y2="68" />
  </g>
  <g stroke="${COLOR_CYAN}" stroke-opacity="0.7" stroke-width="2" aria-hidden="true">
    <line x1="50" y1="569" x2="50" y2="582" />
    <line x1="50" y1="582" x2="64" y2="582" />
    <line x1="1136" y1="582" x2="1150" y2="582" />
    <line x1="1150" y1="569" x2="1150" y2="582" />
  </g>

  <!-- Two-column vertical divider -->
  <line x1="478" y1="62" x2="478" y2="574" stroke="${COLOR_BORDER}" stroke-width="1.5" />
  <line x1="473" y1="62" x2="483" y2="62" stroke="${COLOR_GOLD}" stroke-width="2" />
  <line x1="473" y1="574" x2="483" y2="574" stroke="${COLOR_CYAN}" stroke-width="2" />

  <!-- ==================== LEFT SPECIMEN COLUMN (x=52..460) ==================== -->
  <text x="64" y="88" fill="${COLOR_GOLD}" font-family="${FONT_MONO}" font-size="21" font-weight="700" letter-spacing="0.3">CALIBRATE #${escapeXml(dayStr)}</text>
  <rect x="274" y="66" width="182" height="26" rx="3" fill="${COLOR_CABINET}" stroke="${COLOR_CABINET_HI}" stroke-width="1.2" />
  <text x="365" y="83" text-anchor="middle" fill="${COLOR_CYAN}" font-family="${FONT_MONO}" font-size="10.5" font-weight="600">${escapeXml(serial)}</text>

  <text x="64" y="111" fill="${COLOR_INK_MUTED}" font-family="${FONT_MONO}" font-size="12.5" font-weight="500">${escapeXml(slip.dateUTC)}<tspan fill="#3E5194">  |  </tspan>${escapeXml(countryLabel)}</text>
  <line x1="64" y1="124" x2="456" y2="124" stroke="${COLOR_BORDER}" stroke-width="1.2" />

  <!-- 5-Axis Vector Arcade Stat Radar -->
  ${renderRadarGroup(232, 296, 88, radar)}

  <!-- Rotated -7deg Glowing Arcade Rank Stamp -->
  ${renderGradeSealGroup(406, 180, 46, grade, -7)}

  <!-- Operator Archetype Card -->
  <g data-element="operator-diagnosis">
    <rect x="64" y="424" width="392" height="142" rx="4" fill="${COLOR_PANEL}" stroke="${COLOR_CABINET_HI}" stroke-width="1.4" />
    <rect x="64" y="424" width="5" height="142" rx="2" fill="${escapeXml(grade.accentHex)}" />
    <text x="82" y="446" fill="${COLOR_INK_MUTED}" font-family="${FONT_MONO}" font-size="10.5" font-weight="600" letter-spacing="0.8">PLAYER ARCHETYPE</text>
    <text x="442" y="446" text-anchor="end" fill="${COLOR_GOLD}" font-family="${FONT_MONO}" font-size="10.5" font-weight="700">BEST: ${escapeXml(peakAxisName.toUpperCase())}</text>
    <text x="82" y="478" fill="${COLOR_INK}" font-family="${FONT_SANS}" font-size="19.5" font-weight="700">${escapeXml(profile.headline)}</text>
    ${noteElements}
  </g>

  <!-- ==================== RIGHT HIGH-SCORE LEDGER COLUMN (x=496..1148) ==================== -->
  <text x="502" y="77" fill="${COLOR_INK_MUTED}" font-family="${FONT_MONO}" font-size="11.5" font-weight="600" letter-spacing="1">HIGH SCORE</text>
  <text x="504" y="142" fill="#050711" font-family="${FONT_MONO}" font-size="62" font-weight="700">${slip.totalScore}</text>
  <text x="502" y="140" fill="${COLOR_GOLD}" font-family="${FONT_MONO}" font-size="62" font-weight="700">${slip.totalScore}<tspan fill="#7C8AB8" font-size="22" font-weight="500"> / ${MAX_TOTAL_SCORE}</tspan></text>
  <text x="502" y="167" fill="${escapeXml(grade.accentHex)}" font-family="${FONT_SANS}" font-size="14" font-weight="700">${escapeXml(rankSummary)}</text>

  <!-- Inline Vector Global Bell Curve & Worldwide Rank Panel -->
  <rect x="796" y="62" width="340" height="110" rx="4" fill="${COLOR_PANEL}" stroke="${COLOR_CABINET_HI}" stroke-width="1.4" />
  <rect x="808" y="71" width="194" height="22" rx="3" fill="#26122B" stroke="${COLOR_CHERRY}" stroke-width="1.2" />
  <circle cx="820" cy="82" r="3.4" fill="${COLOR_CHERRY}" />
  <text x="830" y="86" fill="${COLOR_INK}" font-family="${FONT_MONO}" font-size="11" font-weight="700">${escapeXml(topStr.toUpperCase())} WORLDWIDE</text>
  <text x="1124" y="86" text-anchor="end" fill="${COLOR_INK_MUTED}" font-family="${FONT_MONO}" font-size="10" font-weight="600">GLOBAL CURVE</text>
  ${renderBellCurveGroup(812, 152, 308, 44, bell)}
  <text x="812" y="166" fill="#7C8AB8" font-family="${FONT_MONO}" font-size="9.5">0</text>
  <text x="966" y="166" text-anchor="middle" fill="#7C8AB8" font-family="${FONT_MONO}" font-size="9.5">MEDIAN</text>
  <text x="1120" y="166" text-anchor="end" fill="#7C8AB8" font-family="${FONT_MONO}" font-size="9.5">1000</text>

  <line x1="502" y1="186" x2="1136" y2="186" stroke="${COLOR_GOLD}" stroke-opacity="0.6" stroke-width="1.5" />

  <!-- Stage Breakdown Column Headers -->
  <text x="502" y="205" fill="${COLOR_INK_MUTED}" font-family="${FONT_MONO}" font-size="10.5" font-weight="600" letter-spacing="0.8">STAGE</text>
  <text x="654" y="205" fill="${COLOR_INK_MUTED}" font-family="${FONT_MONO}" font-size="10.5" font-weight="600" letter-spacing="0.8">ERROR</text>
  <text x="870" y="205" text-anchor="middle" fill="${COLOR_INK_MUTED}" font-family="${FONT_MONO}" font-size="10.5" font-weight="600" letter-spacing="0.8">TOLERANCE GAUGE (0 DATUM)</text>
  <text x="1136" y="205" text-anchor="end" fill="${COLOR_INK_MUTED}" font-family="${FONT_MONO}" font-size="10.5" font-weight="600" letter-spacing="0.8">SCORE</text>
  <line x1="502" y1="214" x2="1136" y2="214" stroke="${COLOR_BORDER}" stroke-width="1.2" />

  <!-- 5-Round Arcade Stage Breakdown -->
  <g data-element="tolerance-ledger">
    ${ledgerRows}
  </g>

  <!-- Perforated Arcade Ticket Footer -->
  <line x1="494" y1="476" x2="1152" y2="476" stroke="#3E5194" stroke-width="1.6" stroke-dasharray="4 5" />
  <path d="M 1158 469 A 7 7 0 0 0 1158 483 Z" fill="${COLOR_CABINET}" stroke="${COLOR_BORDER}" stroke-width="1.2" />

  <!-- High-Contrast Deterministic SVG Serial Barcode -->
  <rect x="502" y="492" width="258" height="40" rx="3" fill="${COLOR_WELL}" stroke="${COLOR_BORDER}" stroke-width="1.2" />
  ${renderBarcodeGroup(510, 498, 242, 28, barcodeBars, COLOR_INK)}
  <text x="502" y="550" fill="${COLOR_INK_MUTED}" font-family="${FONT_MONO}" font-size="11.5" font-weight="600" letter-spacing="0.6">${escapeXml(serial)}</text>

  <!-- Glowing Cyan Permalink Stamp -->
  <rect x="868" y="492" width="268" height="38" rx="4" fill="#0B192C" stroke="${COLOR_CYAN}" stroke-width="1.6" />
  <text x="1002" y="516" text-anchor="middle" fill="${COLOR_CYAN}" font-family="${FONT_MONO}" font-size="14.5" font-weight="700">${escapeXml(sharePath)}</text>
  <text x="1136" y="550" text-anchor="end" fill="${COLOR_INK_MUTED}" font-family="${FONT_SANS}" font-size="12" font-weight="500">Daily 5-stage precision arcade</text>
</svg>`;
}

/**
 * Renders the standalone share permalink HTML page (`/s/:shareId`) with OpenGraph & Twitter cards
 * and an embedded Retro Arcade High-Score Result Card.
 */
export function renderSharePageHtml(slip: ShareSlipRecord): string {
  const dayStr = formatDayNumber(slip.dayNumber);
  const topStr = formatTopPercent(slip.percentile);
  const rows = sortedRounds(slip.rounds);
  const countryLabel = formatCountryLabel(slip.country);

  const grade = getCalibrationGrade(slip.totalScore);
  const profile = diagnoseOperatorProfile(rows);
  const serial = formatCertificateSerial(slip.dayNumber, slip.totalScore, slip.shareId);
  const radar = computeRadarPolygon(rows);
  const bell = computeBellCurveGeometry(slip.percentile);
  const barcodeBars = generateBarcodeBars(serial);
  const rankSummary = formatRankSummary(grade);

  const title = `CALIBRATE #${dayStr} — ${slip.totalScore} / ${MAX_TOTAL_SCORE} (${grade.stampLabel} · ${topStr})`;
  const description = `${grade.stampLabel} ${grade.title} (${slip.totalScore}/${MAX_TOTAL_SCORE}, ${topStr} worldwide) — ${profile.headline}: ${profile.note}`;
  const shareUrl = `${CANONICAL_ORIGIN}/s/${slip.shareId}`;
  const ogImageUrl = `${CANONICAL_ORIGIN}/og/${slip.shareId}`;
  const sharePath = `parsahp.cv/s/${slip.shareId}`;
  const peakAxisName = ROUND_NAMES[profile.strongestIdx] ?? "Bisect";

  const radarSvg = `<svg class="radar-svg" viewBox="0 0 360 284" width="360" height="284" role="img" aria-label="Five-axis arcade precision radar chart">
    ${renderRadarGroup(180, 148, 90, radar)}
  </svg>`;

  const sealSvg = `<svg class="seal-svg" viewBox="0 0 108 108" width="98" height="98" role="img" aria-label="${escapeXml(grade.stampLabel)} ${escapeXml(grade.title)}">
    ${renderGradeSealGroup(54, 54, 45, grade, -7)}
  </svg>`;

  const bellSvg = `<svg class="bell-svg" viewBox="0 0 260 66" width="260" height="66" role="img" aria-label="Global score distribution bell curve showing ${escapeXml(topStr)} worldwide">
    ${renderBellCurveGroup(8, 52, 244, 40, bell)}
    <text x="8" y="64" fill="#7C8AB8" font-family="${FONT_MONO}" font-size="9">0</text>
    <text x="130" y="64" text-anchor="middle" fill="#7C8AB8" font-family="${FONT_MONO}" font-size="9">MEDIAN</text>
    <text x="252" y="64" text-anchor="end" fill="#7C8AB8" font-family="${FONT_MONO}" font-size="9">1000</text>
  </svg>`;

  const barcodeSvg = `<svg class="barcode-svg" viewBox="0 0 220 28" width="220" height="28" aria-hidden="true">
    ${renderBarcodeGroup(0, 0, 220, 28, barcodeBars, COLOR_INK)}
  </svg>`;

  const ledgerRowsHtml = rows
    .map((round) => {
      const name = ROUND_NAMES[round.roundIdx] ?? `Round ${round.roundIdx + 1}`;
      const gauge = parseSignedGaugeOffset(round);
      const offsetPct = gauge.signedOffset * 44; // -44%..+44% from center (50%)
      const pipLeftPct = (50 + offsetPct).toFixed(2);
      const barLeftPct = (50 + Math.min(0, offsetPct)).toFixed(2);
      const barWidthPct = Math.abs(offsetPct).toFixed(2);
      const isBullseye = Math.abs(offsetPct) < 0.8;
      const tierClass = getTierClass(round.score);

      const gaugeInner = isBullseye
        ? `<span class="gauge-bullseye"></span>`
        : `<span class="gauge-fill ${tierClass}" style="left:${barLeftPct}%;width:${barWidthPct}%"></span><span class="gauge-pip ${tierClass}" style="left:${pipLeftPct}%"></span>`;

      return `
        <li class="ledger-row">
          <span class="col-round">${round.roundIdx + 1}. ${escapeXml(name)}</span>
          <span class="col-err">${escapeXml(round.errorDisplay)}</span>
          <span class="col-gauge" aria-hidden="true">
            <span class="gauge-track">
              <span class="gauge-tick gauge-tick-q1"></span>
              <span class="gauge-tick gauge-tick-q3"></span>
              ${gaugeInner}
              <span class="gauge-datum"></span>
            </span>
          </span>
          <span class="col-score ${tierClass}">${round.score}<span class="muted"> / ${MAX_ROUND_SCORE}</span></span>
        </li>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeXml(title)}</title>
  <meta name="description" content="${escapeXml(description)}" />
  <link rel="canonical" href="${escapeXml(shareUrl)}" />

  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="CALIBRATE" />
  <meta property="og:title" content="${escapeXml(title)}" />
  <meta property="og:description" content="${escapeXml(description)}" />
  <meta property="og:url" content="${escapeXml(shareUrl)}" />
  <meta property="og:image" content="${escapeXml(ogImageUrl)}" />
  <meta property="og:image:type" content="image/svg+xml" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />

  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeXml(title)}" />
  <meta name="twitter:description" content="${escapeXml(description)}" />
  <meta name="twitter:image" content="${escapeXml(ogImageUrl)}" />

  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;600;700&family=Press+Start+2P&family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet" />

  <style>
    :root {
      --bg-room: #080A16;
      --bg-cabinet: #171C36;
      --bg-cabinet-hi: #354175;
      --bg-crt: #0F142B;
      --bg-panel: #151B38;
      --bg-well: #090D1E;
      --border-crt: #2A3566;
      --border-deep: #050711;
      --arcade-gold: #FFBE0B;
      --arcade-cyan: #00F0FF;
      --arcade-cherry: #FF2A6D;
      --arcade-emerald: #2BFF88;
      --ink-primary: #F4F7FF;
      --ink-sub: #B8C5E8;
      --ink-muted: #93A1CC;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { max-width: 100%; overflow-x: clip; }
    body {
      min-height: 100dvh;
      background-color: var(--bg-room);
      background-image: radial-gradient(rgba(53, 65, 117, 0.42) 1.25px, transparent 1.25px);
      background-size: 16px 16px;
      color: var(--ink-primary);
      font-family: "Space Grotesk", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px 16px;
    }
    .cabinet {
      position: relative;
      width: 100%;
      max-width: 1000px;
      background: var(--bg-cabinet);
      border: 3px solid var(--border-deep);
      border-radius: 8px;
      box-shadow: inset 0 0 0 2px var(--bg-cabinet-hi), 0 10px 0 var(--border-deep);
      padding: 20px 22px 22px;
    }
    .bolt {
      position: absolute;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #2A3566;
      border: 2px solid var(--border-deep);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28);
    }
    .bolt-tl { top: 8px; left: 8px; }
    .bolt-tr { top: 8px; right: 8px; }
    .bolt-bl { bottom: 8px; left: 8px; }
    .bolt-br { bottom: 8px; right: 8px; }

    .cabinet-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px 14px;
      padding: 2px 6px 14px;
    }
    .brand-group {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
    }
    .brand-title {
      font-family: "Press Start 2P", "JetBrains Mono", ui-monospace, monospace;
      font-size: 16px;
      line-height: 1.3;
      color: var(--arcade-gold);
      text-shadow: 0 2px 0 var(--border-deep);
      letter-spacing: 0.02em;
    }
    .meta-sep {
      width: 1px;
      height: 14px;
      background: var(--bg-cabinet-hi);
      display: inline-block;
    }
    .meta-mono {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--ink-muted);
      font-variant-numeric: tabular-nums;
    }
    .serial-pill {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 11.5px;
      font-weight: 700;
      color: var(--arcade-cyan);
      background: var(--bg-crt);
      border: 1.5px solid var(--bg-cabinet-hi);
      padding: 5px 10px;
      border-radius: 3px;
    }

    .crt-card {
      position: relative;
      background: var(--bg-crt);
      border: 2px solid var(--border-crt);
      border-top: 6px solid var(--arcade-gold);
      border-radius: 4px;
      box-shadow: inset 0 0 0 2px var(--border-deep);
      display: grid;
      grid-template-columns: minmax(295px, 0.94fr) minmax(0, 1.26fr);
      overflow: hidden;
    }
    .crt-card::after {
      content: "";
      position: absolute;
      inset: 0;
      background: repeating-linear-gradient(
        to bottom,
        transparent 0 2px,
        rgba(0, 0, 0, 0.2) 2px 4px
      );
      pointer-events: none;
    }

    .col-specimen {
      position: relative;
      z-index: 1;
      padding: 22px 22px 22px;
      border-right: 1.5px solid var(--border-crt);
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 14px;
    }
    .specimen-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
    }
    .specimen-caption {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--ink-muted);
    }
    .specimen-grade-line {
      font-size: 16px;
      font-weight: 700;
      margin-top: 5px;
    }
    .seal-svg {
      flex-shrink: 0;
      display: block;
    }
    .radar-wrap {
      display: flex;
      justify-content: center;
      align-items: center;
    }
    .radar-svg {
      width: 100%;
      max-width: 340px;
      height: auto;
      display: block;
    }
    .diagnosis-card {
      background: var(--bg-panel);
      border: 1.5px solid var(--bg-cabinet-hi);
      border-left: 4px solid ${escapeXml(grade.accentHex)};
      padding: 13px 15px;
      border-radius: 4px;
    }
    .diagnosis-top {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 8px;
      margin-bottom: 6px;
    }
    .diagnosis-label {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.07em;
      text-transform: uppercase;
      color: var(--ink-muted);
    }
    .diagnosis-peak {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 10.5px;
      font-weight: 700;
      color: var(--arcade-gold);
      text-transform: uppercase;
    }
    .diagnosis-headline {
      font-size: 18px;
      font-weight: 700;
      color: var(--ink-primary);
      margin-bottom: 5px;
    }
    .diagnosis-note {
      font-size: 13.5px;
      line-height: 1.45;
      color: var(--ink-sub);
    }

    .col-ledger {
      position: relative;
      z-index: 1;
      padding: 22px 24px 22px;
      display: flex;
      flex-direction: column;
      justify-content: flex-start;
      gap: 16px;
    }
    .index-band {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      flex-wrap: wrap;
      gap: 14px;
      padding-bottom: 16px;
      border-bottom: 1.5px solid rgba(255, 190, 11, 0.55);
    }
    .index-caption {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--ink-muted);
      margin-bottom: 6px;
    }
    .index-score {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 50px;
      font-weight: 700;
      line-height: 1;
      color: var(--arcade-gold);
      text-shadow: 0 3px 0 var(--border-deep), 0 0 18px rgba(255, 190, 11, 0.24);
      font-variant-numeric: tabular-nums;
    }
    .index-max {
      font-size: 19px;
      font-weight: 500;
      color: #7C8AB8;
      text-shadow: none;
    }
    .bell-panel {
      background: var(--bg-panel);
      border: 1.5px solid var(--bg-cabinet-hi);
      border-radius: 4px;
      padding: 9px 11px 6px;
      min-width: 240px;
      flex: 1 1 240px;
      max-width: 288px;
    }
    .bell-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 5px;
    }
    .rank-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: #26122B;
      border: 1px solid var(--arcade-cherry);
      border-radius: 3px;
      padding: 3px 8px;
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 11px;
      font-weight: 700;
      color: var(--ink-primary);
      text-transform: uppercase;
      font-variant-numeric: tabular-nums;
    }
    .rank-dot {
      width: 6.5px;
      height: 6.5px;
      border-radius: 50%;
      background: var(--arcade-cherry);
      display: inline-block;
    }
    .bell-svg {
      width: 100%;
      height: auto;
      display: block;
    }

    .ledger-section {
      flex: 1;
      display: flex;
      flex-direction: column;
    }
    .ledger-header {
      display: grid;
      grid-template-columns: minmax(105px, 1.05fr) minmax(66px, 0.72fr) minmax(90px, 1.35fr) minmax(78px, 0.88fr);
      gap: 10px;
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--ink-muted);
      padding-bottom: 8px;
      border-bottom: 1.2px solid var(--border-crt);
    }
    .ledger-header span:nth-child(3) { text-align: center; }
    .ledger-header span:nth-child(4) { text-align: right; }

    .ledger-list {
      list-style: none;
      flex: 1;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .ledger-row {
      flex: 1;
      display: grid;
      grid-template-columns: minmax(105px, 1.05fr) minmax(66px, 0.72fr) minmax(90px, 1.35fr) minmax(78px, 0.88fr);
      align-items: center;
      gap: 10px;
      padding: 11px 0;
      border-bottom: 1px solid #1E274D;
      font-size: 15px;
    }
    .ledger-row:last-child { border-bottom: none; }
    .col-round {
      font-weight: 600;
      color: var(--ink-primary);
      white-space: nowrap;
    }
    .col-err, .col-score {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .col-err {
      font-size: 13.5px;
      color: var(--ink-sub);
    }
    .col-score {
      text-align: right;
      font-weight: 700;
    }
    .col-score.tier-emerald { color: var(--arcade-emerald); }
    .col-score.tier-cyan { color: var(--arcade-cyan); }
    .col-score.tier-cherry { color: var(--arcade-cherry); }
    .muted {
      font-size: 12px;
      font-weight: 500;
      color: #7C8AB8;
    }

    .gauge-track {
      position: relative;
      display: block;
      width: 100%;
      height: 13px;
      background: var(--bg-well);
      border: 1px solid var(--border-crt);
      border-radius: 2px;
    }
    .gauge-tick {
      position: absolute;
      top: 1px;
      bottom: 1px;
      width: 1px;
      background: #232E59;
    }
    .gauge-tick-q1 { left: 25%; }
    .gauge-tick-q3 { left: 75%; }
    .gauge-datum {
      position: absolute;
      left: 50%;
      top: -3px;
      bottom: -3px;
      width: 2px;
      margin-left: -1px;
      background: var(--arcade-gold);
    }
    .gauge-fill {
      position: absolute;
      top: 2px;
      bottom: 2px;
      border-radius: 1px;
    }
    .gauge-fill.tier-emerald { background: rgba(43, 255, 136, 0.35); }
    .gauge-fill.tier-cyan { background: rgba(0, 240, 255, 0.35); }
    .gauge-fill.tier-cherry { background: rgba(255, 42, 109, 0.38); }
    .gauge-pip {
      position: absolute;
      top: -2px;
      bottom: -2px;
      width: 6px;
      margin-left: -3px;
      border: 1px solid var(--border-deep);
      border-radius: 1.5px;
    }
    .gauge-pip.tier-emerald { background: var(--arcade-emerald); }
    .gauge-pip.tier-cyan { background: var(--arcade-cyan); }
    .gauge-pip.tier-cherry { background: var(--arcade-cherry); }
    .gauge-bullseye {
      position: absolute;
      left: 50%;
      top: 50%;
      width: 9px;
      height: 9px;
      margin-left: -4.5px;
      margin-top: -4.5px;
      border-radius: 50%;
      background: var(--arcade-emerald);
      box-shadow: 0 0 8px rgba(43, 255, 136, 0.7);
    }

    .perforated-footer {
      border-top: 1.5px dashed #3E5194;
      padding-top: 16px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 14px;
    }
    .barcode-block {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .barcode-well {
      background: var(--bg-well);
      border: 1px solid var(--border-crt);
      border-radius: 3px;
      padding: 5px 8px;
      display: inline-block;
    }
    .barcode-svg {
      display: block;
      max-width: 100%;
      height: auto;
    }
    .permalink-stamp {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      font-size: 12px;
      font-weight: 700;
      color: var(--arcade-cyan);
    }

    .cta-group {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .btn-arcade {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: var(--arcade-gold);
      color: #070914;
      text-decoration: none;
      font-family: "Press Start 2P", "JetBrains Mono", ui-monospace, monospace;
      font-size: 12px;
      line-height: 1.2;
      letter-spacing: 0.03em;
      padding: 13px 20px;
      border: 2px solid var(--border-deep);
      border-radius: 4px;
      box-shadow: 0 4px 0 var(--border-deep), inset 0 2px 0 rgba(255, 255, 255, 0.42);
      transition: transform 90ms ease, box-shadow 90ms ease, background-color 120ms ease;
    }
    .btn-arcade:hover {
      background: #FFD147;
    }
    .btn-arcade:active {
      transform: translateY(4px);
      box-shadow: 0 0 0 var(--border-deep), inset 0 2px 0 rgba(255, 255, 255, 0.25);
    }

    @media (max-width: 800px) {
      body { padding: 10px; align-items: flex-start; }
      .cabinet { padding: 14px 12px 16px; }
      .brand-title { font-size: 13.5px; }
      .crt-card { grid-template-columns: 1fr; }
      .col-specimen {
        border-right: none;
        border-bottom: 1.5px solid var(--border-crt);
        padding: 18px 16px;
      }
      .col-ledger { padding: 18px 16px; }
      .ledger-section, .ledger-list, .ledger-row { flex: none; }
      .index-score { font-size: 42px; }
      .bell-panel { max-width: none; }
      .ledger-header,
      .ledger-row {
        grid-template-columns: minmax(94px, 1.05fr) minmax(58px, 0.72fr) minmax(62px, 1fr) minmax(72px, 0.88fr);
        gap: 6px;
        font-size: 13.5px;
      }
      .col-err { font-size: 12.5px; }
      .btn-arcade { width: 100%; }
      .cta-group { width: 100%; }
    }
    @media (max-width: 390px) {
      .ledger-header,
      .ledger-row {
        grid-template-columns: minmax(90px, 1.1fr) minmax(58px, 0.8fr) minmax(70px, 0.9fr);
      }
      .ledger-header span:nth-child(3),
      .col-gauge { display: none; }
    }
  </style>
</head>
<body>
  <main class="cabinet">
    <span class="bolt bolt-tl" aria-hidden="true"></span>
    <span class="bolt bolt-tr" aria-hidden="true"></span>
    <span class="bolt bolt-bl" aria-hidden="true"></span>
    <span class="bolt bolt-br" aria-hidden="true"></span>

    <header class="cabinet-bar">
      <div class="brand-group">
        <h1 class="brand-title">CALIBRATE #${escapeXml(dayStr)}</h1>
        <span class="meta-sep" aria-hidden="true"></span>
        <span class="meta-mono">${escapeXml(slip.dateUTC)}</span>
        <span class="meta-sep" aria-hidden="true"></span>
        <span class="meta-mono">${escapeXml(countryLabel)}</span>
      </div>
      <span class="serial-pill">${escapeXml(serial)}</span>
    </header>

    <article class="crt-card" aria-label="Retro Arcade High-Score Result Card">
      <section class="col-specimen">
        <div class="specimen-head">
          <div>
            <p class="specimen-caption">High-Score Result Card</p>
            <p class="specimen-grade-line" style="color:${escapeXml(grade.accentHex)}">${escapeXml(rankSummary)}</p>
          </div>
          ${sealSvg}
        </div>

        <div class="radar-wrap">
          ${radarSvg}
        </div>

        <div class="diagnosis-card">
          <div class="diagnosis-top">
            <span class="diagnosis-label">Player Archetype</span>
            <span class="diagnosis-peak">Best: ${escapeXml(peakAxisName)}</span>
          </div>
          <h2 class="diagnosis-headline">${escapeXml(profile.headline)}</h2>
          <p class="diagnosis-note">${escapeXml(profile.note)}</p>
        </div>
      </section>

      <section class="col-ledger">
        <div class="index-band">
          <div>
            <p class="index-caption">High Score</p>
            <div class="index-score">${slip.totalScore}<span class="index-max"> / ${MAX_TOTAL_SCORE}</span></div>
          </div>
          <div class="bell-panel">
            <div class="bell-head">
              <span class="rank-chip"><span class="rank-dot"></span>${escapeXml(topStr)} worldwide</span>
            </div>
            ${bellSvg}
          </div>
        </div>

        <div class="ledger-section">
          <div class="ledger-header" aria-hidden="true">
            <span>Stage</span>
            <span>Error</span>
            <span>Tolerance gauge</span>
            <span>Score</span>
          </div>
          <ol class="ledger-list" aria-label="Five-stage arcade breakdown">${ledgerRowsHtml}
          </ol>
        </div>

        <footer class="perforated-footer">
          <div class="barcode-block">
            <span class="barcode-well">${barcodeSvg}</span>
            <span class="permalink-stamp">${escapeXml(sharePath)}</span>
          </div>
          <div class="cta-group">
            <a class="btn-arcade" href="${CANONICAL_ORIGIN}">PLAY TODAY</a>
          </div>
        </footer>
      </section>
    </article>
  </main>
</body>
</html>`;
}

/**
 * Renders a graceful 404 Retro Arcade cabinet page when a share slip ID is not found.
 */
export function renderShareNotFoundHtml(shareId: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Score Card Not Found — CALIBRATE</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;700&family=Press+Start+2P&family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100dvh;
      background-color: #080A16;
      background-image: radial-gradient(rgba(53, 65, 117, 0.42) 1.25px, transparent 1.25px);
      background-size: 16px 16px;
      color: #F4F7FF;
      font-family: "Space Grotesk", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .cabinet {
      width: 100%;
      max-width: 520px;
      background: #171C36;
      border: 3px solid #050711;
      border-radius: 8px;
      padding: 18px;
      box-shadow: inset 0 0 0 2px #354175, 0 10px 0 #050711;
    }
    .screen {
      background: #0F142B;
      border: 2px solid #2A3566;
      border-top: 6px solid #FF2A6D;
      border-radius: 4px;
      padding: 26px 24px;
      box-shadow: inset 0 0 0 2px #050711;
    }
    h1 {
      font-family: "Press Start 2P", "JetBrains Mono", ui-monospace, monospace;
      font-size: 15px;
      line-height: 1.5;
      color: #FF2A6D;
      margin-bottom: 14px;
    }
    p {
      font-size: 15px;
      color: #B8C5E8;
      margin-bottom: 22px;
      line-height: 1.55;
    }
    code {
      font-family: "JetBrains Mono", ui-monospace, monospace;
      color: #00F0FF;
      background: #090D1E;
      border: 1px solid #2A3566;
      border-radius: 3px;
      padding: 2px 6px;
    }
    a {
      display: inline-block;
      background: #FFBE0B;
      color: #070914;
      text-decoration: none;
      padding: 13px 20px;
      font-family: "Press Start 2P", "JetBrains Mono", ui-monospace, monospace;
      font-size: 12px;
      border: 2px solid #050711;
      border-radius: 4px;
      box-shadow: 0 4px 0 #050711, inset 0 2px 0 rgba(255, 255, 255, 0.42);
    }
    a:hover { background: #FFD147; }
    a:active {
      transform: translateY(4px);
      box-shadow: 0 0 0 #050711;
    }
  </style>
</head>
<body>
  <main class="cabinet">
    <section class="screen">
      <h1>SCORE CARD NOT FOUND</h1>
      <p>No arcade record exists for <code>${escapeXml(shareId)}</code>. Drop in and play today's 5-stage precision run.</p>
      <a href="${CANONICAL_ORIGIN}">PLAY TODAY</a>
    </section>
  </main>
</body>
</html>`;
}
