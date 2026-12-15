/**
 * Shared Observatory Certificate & Operator Diagnosis module for CALIBRATE.
 *
 * Pure, deterministic, isomorphic TypeScript with zero Node or DOM dependencies.
 * Used identically across the browser client, PNG canvas export, and Cloudflare Worker SVG OG renderer.
 */

import { sha256Bytes } from "./prng";
import type { CompletedRoundSummary, Point, RoundId, RoundIndex } from "./protocol";
import { formatDayNumber, ROUND_IDS, ROUND_NAMES } from "./rounds";
import { MAX_ROUND_SCORE, MAX_TOTAL_SCORE } from "./scoring";

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

// --- 1. Calibration Grade ---

export type CalibrationGradeCode = "AAA" | "AA" | "A" | "B" | "RECAL";

export type CalibrationGradeTone =
  | "master"
  | "metrologist"
  | "calibrated"
  | "bench"
  | "recal";

export interface CalibrationGrade {
  code: CalibrationGradeCode;
  stampLabel: string;
  title: string;
  shortTitle: string;
  accentHex: string;
  ringHex: string;
  tone: CalibrationGradeTone;
}

/**
 * Map a 0..1000 calibration index total score to its Retro Arcade High-Score Rank Stamp.
 */
export function getCalibrationGrade(totalScore: number): CalibrationGrade {
  const score = Number.isFinite(totalScore)
    ? clamp(Math.round(totalScore), 0, MAX_TOTAL_SCORE)
    : 0;

  if (score >= 950) {
    return {
      code: "AAA",
      stampLabel: "RANK S+",
      title: "Arcade Legend",
      shortTitle: "Legend",
      accentHex: "#FFBE0B",
      ringHex: "#FFBE0B",
      tone: "master",
    };
  }
  if (score >= 850) {
    return {
      code: "AA",
      stampLabel: "RANK S",
      title: "Ace Operator",
      shortTitle: "Ace",
      accentHex: "#2BFF88",
      ringHex: "#2BFF88",
      tone: "metrologist",
    };
  }
  if (score >= 700) {
    return {
      code: "A",
      stampLabel: "RANK A",
      title: "Sharp Shooter",
      shortTitle: "Sharp",
      accentHex: "#00F0FF",
      ringHex: "#00F0FF",
      tone: "calibrated",
    };
  }
  if (score >= 500) {
    return {
      code: "B",
      stampLabel: "RANK B",
      title: "Challenger",
      shortTitle: "Challenger",
      accentHex: "#F4F7FF",
      ringHex: "#FFBE0B",
      tone: "bench",
    };
  }
  return {
    code: "RECAL",
    stampLabel: "RANK C",
    title: "Insert Coin",
    shortTitle: "Retry",
    accentHex: "#FF2A6D",
    ringHex: "#FF2A6D",
    tone: "recal",
  };
}

// --- 2. Round Verdict ---

export type RoundVerdictTone = "master" | "calibrated" | "spec" | "drift" | "recal";

export interface RoundVerdict {
  label: string;
  tone: RoundVerdictTone;
}

/**
 * Map an individual 0..200 round score to its punchy arcade callout badge.
 */
export function getRoundVerdict(score: number): RoundVerdict {
  const s = Number.isFinite(score)
    ? clamp(Math.round(score), 0, MAX_ROUND_SCORE)
    : 0;

  if (s >= 190) {
    return { label: "PERFECT!", tone: "master" };
  }
  if (s >= 168) {
    return { label: "GREAT!", tone: "calibrated" };
  }
  if (s >= 130) {
    return { label: "NICE!", tone: "spec" };
  }
  if (s >= 85) {
    return { label: "CLOSE", tone: "drift" };
  }
  return { label: "MISS!", tone: "recal" };
}

// --- 3 & 4. Signed Gauge Offset & Operator Diagnosis ---

export type RoundSummaryLike = Pick<
  CompletedRoundSummary,
  "roundIdx" | "score" | "errorDisplay"
> & {
  details?: CompletedRoundSummary["details"];
};

export interface SignedGaugeOffset {
  /** Normalized offset in [-1, 1], where 0 is dead-center bullseye. */
  signedOffset: number;
  /** True when deviation carries a signed direction (early/late, tight/wide, CCW/CW). */
  isDirectional: boolean;
  /** Normalized accuracy ratio in [0, 1] (score / 200). */
  accuracyRatio: number;
}

function extractErrorSign(round: RoundSummaryLike): {
  sign: -1 | 0 | 1;
  isDirectional: boolean;
} {
  const trimmed = (round.errorDisplay ?? "").trim();
  if (trimmed.startsWith("-") || trimmed.startsWith("\u2212")) {
    return { sign: -1, isDirectional: true };
  }
  if (trimmed.startsWith("+")) {
    return { sign: 1, isDirectional: true };
  }

  const details = round.details;
  if (details) {
    switch (details.kind) {
      case "chrono": {
        const d = details.signedDeltaMs;
        return {
          sign: d < 0 ? -1 : d > 0 ? 1 : 0,
          isDirectional: true,
        };
      }
      case "aperture": {
        const d = details.signedDeltaPct;
        return {
          sign: d < 0 ? -1 : d > 0 ? 1 : 0,
          isDirectional: true,
        };
      }
      case "deflection": {
        const d = details.signedDeltaDeg;
        return {
          sign: d < 0 ? -1 : d > 0 ? 1 : 0,
          isDirectional: true,
        };
      }
      case "bisect":
      case "fulcrum":
        return { sign: 0, isDirectional: false };
    }
  }

  return { sign: 0, isDirectional: false };
}

/**
 * Compute a normalized gauge deviation in [-1, 1] for a completed round.
 *
 * Directional rounds (Chrono, Aperture, Deflection when signed via `errorDisplay` or `details`)
 * carry negative/positive polarity; unsigned radial rounds (Bisect, Fulcrum) return non-negative
 * magnitude with `isDirectional: false`.
 */
export function parseSignedGaugeOffset(round: RoundSummaryLike): SignedGaugeOffset {
  const rawScore = Number.isFinite(round.score) ? round.score : 0;
  const accuracyRatio = roundTo(clamp(rawScore / MAX_ROUND_SCORE, 0, 1), 6);
  const magnitude = roundTo(clamp(1 - accuracyRatio, 0, 1), 6);

  const { sign, isDirectional } = extractErrorSign(round);

  if (magnitude === 0) {
    return { signedOffset: 0, isDirectional, accuracyRatio };
  }

  if (isDirectional) {
    const dir = sign === 0 ? 1 : sign;
    return {
      signedOffset: roundTo(dir * magnitude, 6),
      isDirectional: true,
      accuracyRatio,
    };
  }

  return {
    signedOffset: magnitude,
    isDirectional: false,
    accuracyRatio,
  };
}

export interface OperatorProfile {
  headline: string;
  note: string;
  strongestIdx: RoundIndex;
  weakestIdx: RoundIndex;
}

/**
 * Produce a deterministic, grounded metrology read from the 5 round summaries.
 * Evaluates cross-axis balance (optical vs. temporal vs. geometric) and signed drift polarity.
 */
export function diagnoseOperatorProfile(
  rounds: readonly RoundSummaryLike[],
): OperatorProfile {
  const byIdx: (RoundSummaryLike | null)[] = [null, null, null, null, null];
  for (const r of rounds) {
    if (r.roundIdx >= 0 && r.roundIdx <= 4) {
      byIdx[r.roundIdx] = r;
    }
  }

  const scores: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  for (let i = 0; i < 5; i++) {
    const r = byIdx[i];
    scores[i] = r && Number.isFinite(r.score)
      ? clamp(Math.round(r.score), 0, MAX_ROUND_SCORE)
      : 0;
  }

  let strongestIdx: RoundIndex = 0;
  let weakestIdx: RoundIndex = 0;
  for (let i = 1; i < 5; i++) {
    if (scores[i] > scores[strongestIdx]) {
      strongestIdx = i as RoundIndex;
    }
    if (scores[i] < scores[weakestIdx]) {
      weakestIdx = i as RoundIndex;
    }
  }

  const [sBisect, sDeflection, sFulcrum, sChrono, sAperture] = scores;
  const minScore = scores[weakestIdx];
  const maxScore = scores[strongestIdx];
  const total = sBisect + sDeflection + sFulcrum + sChrono + sAperture;
  const avg = total / 5;
  const spread = maxScore - minScore;

  const opticalAvg = (sBisect + sDeflection + sFulcrum + sAperture) / 4;
  const spatialAvg = (sBisect + sFulcrum) / 2;
  const geomAvg = (sBisect + sDeflection + sFulcrum) / 3;

  const deflectionSign = byIdx[1] ? extractErrorSign(byIdx[1]).sign : 0;
  const chronoSign = byIdx[3] ? extractErrorSign(byIdx[3]).sign : 0;
  const apertureSign = byIdx[4] ? extractErrorSign(byIdx[4]).sign : 0;

  const strongName = ROUND_NAMES[strongestIdx];
  const weakName = ROUND_NAMES[weakestIdx];

  // 1. All axes locked in master range
  if (minScore >= 185) {
    if (total >= 975) {
      return {
        headline: "Cabinet Record",
        note: "Pure perfection on all five stages — top of the attract-mode board.",
        strongestIdx,
        weakestIdx,
      };
    }
    return {
      headline: "Laser Focus",
      note: "Dead-center locks across every single stage.",
      strongestIdx,
      weakestIdx,
    };
  }

  // 2. Low overall / out of spec
  if (total < 500 || maxScore < 115) {
    if (maxScore >= 165) {
      return {
        headline: "One-Shot Wonder",
        note: `${strongName} lit up the board (${maxScore}); the other four stages went cold.`,
        strongestIdx,
        weakestIdx,
      };
    }
    return {
      headline: "Warm-Up Run",
      note: "Wild scatter across the cabinet — drop another coin and dial it in.",
      strongestIdx,
      weakestIdx,
    };
  }

  // 3. Strong optical, lagging temporal (Chrono weakest)
  if (sChrono === minScore && opticalAvg - sChrono >= 28) {
    if (chronoSign < 0) {
      return {
        headline: "Eagle Eye, Early Tap",
        note: "Visual stages read crisp, but you hit STOP ahead of the beat on Chrono.",
        strongestIdx,
        weakestIdx,
      };
    }
    if (chronoSign > 0) {
      return {
        headline: "Eagle Eye, Late Tap",
        note: "Shapes and scale stay sharp; Chrono rides past the mark before STOP.",
        strongestIdx,
        weakestIdx,
      };
    }
    return {
      headline: "Sharp Eye, Off-Beat",
      note: "Clean hits on the visual stages, tripped up by the blind Chrono clock.",
      strongestIdx,
      weakestIdx,
    };
  }

  // 4. Temporal specialist (Chrono strongest, optical/spatial lagging)
  if (sChrono === maxScore && sChrono >= 165 && sChrono - opticalAvg >= 28) {
    return {
      headline: "Beat Machine",
      note: `Internal clock is locked to the millisecond (${sChrono}); visual stages trail the rhythm.`,
      strongestIdx,
      weakestIdx,
    };
  }

  // 5. Aperture outlier (memory scale weakest while geometry holds)
  if (sAperture === minScore && geomAvg - sAperture >= 28) {
    if (apertureSign < 0) {
      return {
        headline: "Sharp Aim, Tight Iris",
        note: "Cuts, angles, and balance hit true, but Aperture stops short of the target ring.",
        strongestIdx,
        weakestIdx,
      };
    }
    if (apertureSign > 0) {
      return {
        headline: "Sharp Aim, Wide Iris",
        note: "Cuts, angles, and balance hit true, but Aperture overshoots the target ring.",
        strongestIdx,
        weakestIdx,
      };
    }
    return {
      headline: "Decoy-Tricked Recall",
      note: "Direct stages read clean; the shifting outer frame throws off Aperture recall.",
      strongestIdx,
      weakestIdx,
    };
  }

  // 6. Deflection outlier (plates strong, blind bearing weakest)
  if (sDeflection === minScore && spatialAvg - sDeflection >= 28) {
    if (deflectionSign < 0) {
      return {
        headline: "True Plates, Short Sweep",
        note: "Area and balance hit dead-on, while blind Deflection stops short of the angle.",
        strongestIdx,
        weakestIdx,
      };
    }
    if (deflectionSign > 0) {
      return {
        headline: "True Plates, Wide Sweep",
        note: "Area and balance hit dead-on, while blind Deflection swings past the angle.",
        strongestIdx,
        weakestIdx,
      };
    }
    return {
      headline: "Balance Pro, Loose Dial",
      note: "Clean feel for plate splits and center of mass, with drift on blind angles.",
      strongestIdx,
      weakestIdx,
    };
  }

  // 7. Geometric balance specialist (Bisect + Fulcrum stand out)
  if (spatialAvg >= 175 && spatialAvg - (sDeflection + sChrono + sAperture) / 3 >= 22) {
    return {
      headline: "Geometry Ace",
      note: "Bisect slices and Fulcrum pins lock in effortlessly; blind stages carry the drift.",
      strongestIdx,
      weakestIdx,
    };
  }

  // 8. Aperture scale specialist
  if (sAperture === maxScore && sAperture >= 175 && sAperture - spatialAvg >= 25) {
    return {
      headline: "Snapshot Memory",
      note: `Unfazed by the Aperture decoy frame (${sAperture}); plate stages need tighter aim.`,
      strongestIdx,
      weakestIdx,
    };
  }

  // 9. Deflection specialist
  if (sDeflection === maxScore && sDeflection >= 175 && sDeflection - spatialAvg >= 25) {
    return {
      headline: "Compass Brain",
      note: `Blind bearing sweeps are dead-on (${sDeflection}); irregular plates trim the total.`,
      strongestIdx,
      weakestIdx,
    };
  }

  // 10. High overall & tight spread
  if (total >= 850 && spread <= 28) {
    return {
      headline: "All-Rounder",
      note: `Rock-solid consistency across all five stages with tight spread (${minScore}\u2013${maxScore}).`,
      strongestIdx,
      weakestIdx,
    };
  }

  // 11. High overall with one soft axis
  if (total >= 800) {
    return {
      headline: "Ace With One Slip",
      note: `High-score pace led by ${strongName} (${maxScore}), clipped only by ${weakName} (${minScore}).`,
      strongestIdx,
      weakestIdx,
    };
  }

  // 12. Consistent mid-band
  if (spread <= 28 && avg >= 120) {
    return {
      headline: "Steady Challenger",
      note: "No weak link on the board — shave a few points of drift off each stage for Rank S.",
      strongestIdx,
      weakestIdx,
    };
  }

  // 13. Asymmetric mid-band with directional cues where available
  if (weakestIdx === 3 && chronoSign < 0) {
    return {
      headline: "Quick on the Trigger",
      note: `Strongest on ${strongName} (${maxScore}); tapping STOP early on Chrono costs the most points.`,
      strongestIdx,
      weakestIdx,
    };
  }
  if (weakestIdx === 3 && chronoSign > 0) {
    return {
      headline: "Heavy on the Stop",
      note: `Strongest on ${strongName} (${maxScore}); tapping STOP late on Chrono costs the most points.`,
      strongestIdx,
      weakestIdx,
    };
  }
  if (weakestIdx === 4 && apertureSign !== 0) {
    return {
      headline: "Scale Drift",
      note: `Led by ${strongName} (${maxScore}); Aperture drifts ${apertureSign < 0 ? "under" : "over"} the target ring.`,
      strongestIdx,
      weakestIdx,
    };
  }

  return {
    headline: "Split Rhythm",
    note: `Sharpest on ${strongName} (${maxScore}), with ${weakName} (${minScore}) pulling the score off center.`,
    strongestIdx,
    weakestIdx,
  };
}

// --- 5. Deterministic Industrial Barcode ---

export interface BarcodeBar {
  /** Normalized left edge in [0, 1] */
  x: number;
  /** Normalized bar width in (0, 1] */
  w: number;
}

const BARCODE_DATA_BARS = 30;
// Start guard: [bar, space, bar, space] => 2 bars
const START_GUARD_BARS = [1, 2] as const;
const START_GUARD_SPACES = [1, 1] as const;
// Stop guard: [bar, space, bar] => 2 bars
const STOP_GUARD_BARS = [2, 1] as const;
const STOP_GUARD_SPACES = [1] as const;

/**
 * Generate 34 deterministic industrial barcode bars normalized across x in [0, 1],
 * framed by clean start and stop guard bars. Derived purely from SHA-256 of `serial`.
 */
export function generateBarcodeBars(serial: string): BarcodeBar[] {
  const digest = sha256Bytes(serial);
  const rawBars: Array<{ start: number; width: number }> = [];
  let cursor = 0;

  // Start guard bars
  for (let i = 0; i < START_GUARD_BARS.length; i++) {
    const width = START_GUARD_BARS[i];
    rawBars.push({ start: cursor, width });
    cursor += width + START_GUARD_SPACES[i];
  }

  // 30 data bars + trailing spaces derived from the 32-byte SHA-256 digest
  for (let i = 0; i < BARCODE_DATA_BARS; i++) {
    const byte = digest[i % digest.length];
    const widthCode = byte & 0x03;
    const width = widthCode === 3 ? 3 : widthCode === 2 ? 2 : 1;
    const space = ((byte >> 2) & 0x01) === 1 ? 2 : 1;

    rawBars.push({ start: cursor, width });
    cursor += width + space;
  }

  // Stop guard bars (flush right, no trailing space)
  for (let i = 0; i < STOP_GUARD_BARS.length; i++) {
    const width = STOP_GUARD_BARS[i];
    rawBars.push({ start: cursor, width });
    cursor += width;
    if (i < STOP_GUARD_SPACES.length) {
      cursor += STOP_GUARD_SPACES[i];
    }
  }

  const totalUnits = cursor;
  return rawBars.map((bar, idx) => {
    const x = roundTo(bar.start / totalUnits, 6);
    const isLast = idx === rawBars.length - 1;
    const w = isLast
      ? roundTo(1 - x, 6)
      : roundTo(bar.width / totalUnits, 6);
    return { x, w };
  });
}

// --- 6. Certificate Serial ---

/**
 * Format the official Observatory certificate serial number.
 * Examples: `CAL-001-894-K9X4M2P1` (daily) or `CAL-001-894-BENCH` (practice).
 */
export function formatCertificateSerial(
  dayNumber: number,
  totalScore: number,
  shareId?: string,
): string {
  const dayPart = formatDayNumber(Number.isFinite(dayNumber) ? dayNumber : 1);
  const clampedScore = Number.isFinite(totalScore)
    ? clamp(Math.round(totalScore), 0, MAX_TOTAL_SCORE)
    : 0;
  const scorePart = String(clampedScore).padStart(3, "0");

  const cleanedId = (shareId ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  const suffix = cleanedId.length > 0 ? cleanedId : "BENCH";

  return `CAL-${dayPart}-${scorePart}-${suffix}`;
}

// --- 7. Bell Curve Geometry ---

export interface BellCurvePoint {
  /** Normalized horizontal coordinate in [0, 1] (left = low score, right = high score) */
  x: number;
  /** Normalized Gaussian height in [0, 1] (0 = baseline, 1 = peak at x = 0.5) */
  y: number;
}

export interface BellCurveGeometry {
  /** Input percentile clamped to [0, 100] */
  percentile: number;
  /** Marker horizontal coordinate in [0.06, 0.94] */
  markerX: number;
  /** Marker height in [0, 1], lying directly on the Gaussian bell curve */
  markerY: number;
  /** 48 smooth points spanning x in [0, 1] */
  curvePoints: BellCurvePoint[];
}

const BELL_CURVE_SAMPLES = 48;
const BELL_CURVE_Z_LIMIT = 3.0;
const BELL_MARKER_MIN_X = 0.06;
const BELL_MARKER_MAX_X = 0.94;

/**
 * Acklam's rational approximation to the inverse standard normal CDF (probit).
 * Relative error < 1.15e-9 across (0, 1).
 */
function inverseNormalCdf(p: number): number {
  const a1 = -3.969683028665376e1;
  const a2 = 2.209460984245205e2;
  const a3 = -2.759285104469687e2;
  const a4 = 1.38357751867269e2;
  const a5 = -3.066479806614716e1;
  const a6 = 2.506628277459239e0;

  const b1 = -5.447609879822406e1;
  const b2 = 1.615858368580409e2;
  const b3 = -1.556989798598866e2;
  const b4 = 6.680131188771972e1;
  const b5 = -1.328068155288572e1;

  const c1 = -7.784894002430293e-3;
  const c2 = -3.223964580411365e-1;
  const c3 = -2.400758277161838e0;
  const c4 = -2.549732539343734e0;
  const c5 = 4.374664141464968e0;
  const c6 = 2.938163982698783e0;

  const d1 = 7.784695709041462e-3;
  const d2 = 3.224671290700398e-1;
  const d3 = 2.445134137142996e0;
  const d4 = 3.754408661907416e0;

  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
      ((((d1 * q + d2) * q + d3) * q + d4) * q + 1)
    );
  }
  if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    return (
      ((((((a1 * r + a2) * r + a3) * r + a4) * r + a5) * r + a6) * q) /
      (((((b1 * r + b2) * r + b3) * r + b4) * r + b5) * r + 1)
    );
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(
    (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
    ((((d1 * q + d2) * q + d3) * q + d4) * q + 1)
  );
}

function normalizedGaussianY(x: number): number {
  const z = (x - 0.5) * 2 * BELL_CURVE_Z_LIMIT;
  return Math.exp(-0.5 * z * z);
}

/**
 * Compute 48 normalized Gaussian bell-curve points in [0, 1] x [0, 1] plus the
 * operator's marker coordinates (`markerX` in [0.06, 0.94], `markerY` on the curve).
 * Higher `percentile` (0..100) maps further right along the distribution.
 */
export function computeBellCurveGeometry(percentile: number): BellCurveGeometry {
  const clampedPct = Number.isFinite(percentile) ? clamp(percentile, 0, 100) : 50;
  const prob = clamp(clampedPct / 100, 0.001, 0.999);
  const z = inverseNormalCdf(prob);

  const rawX = 0.5 + z / (2 * BELL_CURVE_Z_LIMIT);
  const markerX = roundTo(clamp(rawX, BELL_MARKER_MIN_X, BELL_MARKER_MAX_X), 6);
  const markerY = roundTo(normalizedGaussianY(markerX), 6);

  const curvePoints: BellCurvePoint[] = [];
  for (let i = 0; i < BELL_CURVE_SAMPLES; i++) {
    const x = roundTo(i / (BELL_CURVE_SAMPLES - 1), 6);
    const y = roundTo(normalizedGaussianY(x), 6);
    curvePoints.push({ x, y });
  }

  return {
    percentile: clampedPct,
    markerX,
    markerY,
    curvePoints,
  };
}

// --- 8. 5-Axis Radar Polygon Geometry ---

export const RADAR_MIN_RADIUS = 0.14;
export const RADAR_MAX_RADIUS = 1.0;
export const RADAR_LABEL_RADIUS = 1.22;

export interface RadarAxisPoint {
  roundIdx: RoundIndex;
  id: RoundId;
  name: string;
  score: number;
  /** Normalized score in [0, 1] */
  ratio: number;
  /** Plotted vertex radius in [0.14, 1.0] */
  radius: number;
  /** Axis angle in radians (-PI/2 at top, stepping clockwise by 2*PI/5) */
  angleRad: number;
  /** Unit axis vector in screen/SVG coordinates (cx=0, cy=0, Y down) */
  unitX: number;
  unitY: number;
  /** Plotted polygon vertex coordinate */
  x: number;
  y: number;
  /** Label anchor coordinate at radius 1.22 */
  labelX: number;
  labelY: number;
  /** Horizontal alignment hint for SVG text-anchor / Canvas textAlign */
  textAnchor: "start" | "middle" | "end";
}

export interface RadarPolygonGeometry {
  minRadius: number;
  maxRadius: number;
  axes: [
    RadarAxisPoint,
    RadarAxisPoint,
    RadarAxisPoint,
    RadarAxisPoint,
    RadarAxisPoint,
  ];
  vertices: [Point, Point, Point, Point, Point];
}

export type RadarScoreInput = Pick<CompletedRoundSummary, "roundIdx" | "score">;

/**
 * Compute normalized unit coordinates (origin 0,0; radius 0.14..1.0) for the 5-axis
 * CALIBRATE radar polygon starting at -90 deg (top = Bisect) and stepping clockwise:
 * Bisect -> Deflection -> Fulcrum -> Chrono -> Aperture.
 */
export function computeRadarPolygon(
  rounds: readonly RadarScoreInput[],
): RadarPolygonGeometry {
  const scoreMap: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  for (const r of rounds) {
    if (r.roundIdx >= 0 && r.roundIdx <= 4 && Number.isFinite(r.score)) {
      scoreMap[r.roundIdx] = clamp(Math.round(r.score), 0, MAX_ROUND_SCORE);
    }
  }

  const axesList: RadarAxisPoint[] = [];
  const verticesList: Point[] = [];

  for (let i = 0; i < 5; i++) {
    const roundIdx = i as RoundIndex;
    const score = scoreMap[i];
    const ratio = roundTo(score / MAX_ROUND_SCORE, 6);
    const radius = roundTo(
      RADAR_MIN_RADIUS + ratio * (RADAR_MAX_RADIUS - RADAR_MIN_RADIUS),
      6,
    );

    const angleRad = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
    const unitX = roundTo(Math.cos(angleRad), 6);
    const unitY = roundTo(Math.sin(angleRad), 6);

    const x = roundTo(unitX * radius, 6);
    const y = roundTo(unitY * radius, 6);
    const labelX = roundTo(unitX * RADAR_LABEL_RADIUS, 6);
    const labelY = roundTo(unitY * RADAR_LABEL_RADIUS, 6);

    const textAnchor: "start" | "middle" | "end" =
      Math.abs(unitX) < 0.05 ? "middle" : unitX > 0 ? "start" : "end";

    axesList.push({
      roundIdx,
      id: ROUND_IDS[roundIdx],
      name: ROUND_NAMES[roundIdx],
      score,
      ratio,
      radius,
      angleRad: roundTo(angleRad, 6),
      unitX,
      unitY,
      x,
      y,
      labelX,
      labelY,
      textAnchor,
    });
    verticesList.push({ x, y });
  }

  return {
    minRadius: RADAR_MIN_RADIUS,
    maxRadius: RADAR_MAX_RADIUS,
    axes: axesList as [
      RadarAxisPoint,
      RadarAxisPoint,
      RadarAxisPoint,
      RadarAxisPoint,
      RadarAxisPoint,
    ],
    vertices: verticesList as [Point, Point, Point, Point, Point],
  };
}
