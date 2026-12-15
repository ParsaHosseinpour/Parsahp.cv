/**
 * Deterministic 5-round challenge generator for CALIBRATE (Daily & Practice Free Bench).
 */

import {
  findTrueBisector,
  generateBisectPolygon,
  generateFulcrumPlate,
  polygonArea,
  polygonCentroid,
} from "./geometry";
import { createRng } from "./prng";
import type {
  ApertureRoundSpec,
  BisectRoundSpec,
  ChallengeMode,
  ChallengeSpec,
  ChronoRoundSpec,
  DeflectionRoundSpec,
  FulcrumRoundSpec,
  RoundId,
  RoundIndex,
} from "./protocol";

/** Day #001 UTC anchor date */
export const EPOCH_UTC = "2026-12-12";

export const ROUND_COUNT = 5;

export const ROUND_IDS: readonly [RoundId, RoundId, RoundId, RoundId, RoundId] = [
  "bisect",
  "deflection",
  "fulcrum",
  "chrono",
  "aperture",
] as const;

export const ROUND_NAMES: readonly [string, string, string, string, string] = [
  "Bisect",
  "Deflection",
  "Fulcrum",
  "Chrono",
  "Aperture",
] as const;

const MS_PER_DAY = 86_400_000;
const DATE_UTC_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Returns today's UTC date string in YYYY-MM-DD format.
 */
export function getTodayUTC(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Validate a YYYY-MM-DD calendar date string.
 */
export function isValidDateUTC(dateUTC: string): boolean {
  if (!DATE_UTC_RE.test(dateUTC)) return false;
  const parsed = Date.parse(`${dateUTC}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return false;
  return new Date(parsed).toISOString().slice(0, 10) === dateUTC;
}

/**
 * Compute 1-indexed CALIBRATE day number anchored to EPOCH_UTC (clamped >= 1).
 */
export function getDayNumber(dateUTC: string): number {
  const epochMs = Date.parse(`${EPOCH_UTC}T00:00:00Z`);
  const targetMs = Date.parse(`${dateUTC}T00:00:00Z`);
  if (!Number.isFinite(targetMs)) return 1;
  const diffDays = Math.floor((targetMs - epochMs) / MS_PER_DAY);
  return Math.max(1, diffDays + 1);
}

/**
 * Format day number as zero-padded 3+ digit string (e.g. "001", "014", "1024").
 */
export function formatDayNumber(dayNumber: number): string {
  return String(Math.max(1, Math.floor(dayNumber))).padStart(3, "0");
}

/**
 * Canonical daily seed string matching Blueprint Section 3.
 */
export function getDailySeedKey(dateUTC: string): string {
  return `calibrate:v1:${dateUTC}`;
}

function roundTo(val: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

function isNearCardinal(deg: number): boolean {
  return (
    Math.abs(deg - 90) <= 7 ||
    Math.abs(deg - 180) <= 7 ||
    Math.abs(deg - 270) <= 7
  );
}

/**
 * Generate all 5 deterministic round specifications from a seedKey.
 * Each round forks its own SHA-256 sub-stream so round parameters are mutually independent.
 */
export function generateChallenge(
  seedKey: string,
  mode: ChallengeMode,
  dateUTC: string,
  dayNumber: number,
): ChallengeSpec {
  const rootRng = createRng(seedKey);

  // Round 0: Bisect (8-vertex star-convex irregular plate)
  const r0Rng = rootRng.fork("round:0:bisect");
  const bisectPolygon = generateBisectPolygon(r0Rng);
  const bisectTotalArea = polygonArea(bisectPolygon);
  const bisectCentroid = polygonCentroid(bisectPolygon);
  const defaultBisectAngle = r0Rng.nextRange(0, Math.PI);
  const trueBisector = findTrueBisector(bisectPolygon, defaultBisectAngle);

  const round0: BisectRoundSpec = {
    roundIdx: 0,
    id: "bisect",
    name: "Bisect",
    prompt: "Slice the plate into two equal areas.",
    polygon: bisectPolygon,
    totalArea: bisectTotalArea,
    centroid: bisectCentroid,
    defaultBisector: {
      thetaRad: trueBisector.thetaRad,
      signedOffset: trueBisector.signedOffset,
      line: trueBisector.line,
    },
  };

  // Round 1: Deflection (blind vernier angle in [22, 338], excluding ±7° around 90, 180, 270)
  const r1Rng = rootRng.fork("round:1:deflection");
  let targetDeg = 137;
  for (let attempt = 0; attempt < 128; attempt++) {
    const candidate = r1Rng.nextInt(22, 338);
    if (!isNearCardinal(candidate)) {
      targetDeg = candidate;
      break;
    }
  }

  const round1: DeflectionRoundSpec = {
    roundIdx: 1,
    id: "deflection",
    name: "Deflection",
    prompt: `Set the rotor arm to ${targetDeg}°.`,
    targetDeg,
  };

  // Round 2: Fulcrum (asymmetric compound machinist plate)
  const r2Rng = rootRng.fork("round:2:fulcrum");
  const fulcrumPlate = generateFulcrumPlate(r2Rng);

  const round2: FulcrumRoundSpec = {
    roundIdx: 2,
    id: "fulcrum",
    name: "Fulcrum",
    prompt: "Place the balance pin at the center of mass.",
    polygon: fulcrumPlate.polygon,
    centroid: fulcrumPlate.centroid,
    dChar: fulcrumPlate.dChar,
    area: fulcrumPlate.area,
    variant: fulcrumPlate.variant,
  };

  // Round 3: Chrono (blind two-tap interval in [2200, 5400] ms, multiple of 10ms)
  const r3Rng = rootRng.fork("round:3:chrono");
  const targetMs = r3Rng.nextInt(220, 540) * 10;

  const round3: ChronoRoundSpec = {
    roundIdx: 3,
    id: "chrono",
    name: "Chrono",
    prompt: `Tap START, catch the 1s beat, then tap STOP at ${(targetMs / 1000).toFixed(2)} s.`,
    targetMs,
    cadenceWindowMs: 1000,
  };

  // Round 4: Aperture (memory scale match with decoy outer frame shift >= 0.07)
  const r4Rng = rootRng.fork("round:4:aperture");
  const targetRadiusNorm = roundTo(r4Rng.nextRange(0.28, 0.86), 3);
  const previewFrameScale = roundTo(r4Rng.nextRange(0.88, 1.08), 3);

  let inputFrameScale = previewFrameScale;
  for (let attempt = 0; attempt < 64; attempt++) {
    const candidate = roundTo(r4Rng.nextRange(0.88, 1.08), 3);
    if (Math.abs(candidate - previewFrameScale) >= 0.07) {
      inputFrameScale = candidate;
      break;
    }
  }
  if (Math.abs(inputFrameScale - previewFrameScale) < 0.07) {
    inputFrameScale = previewFrameScale <= 0.98
      ? roundTo(Math.min(1.08, previewFrameScale + 0.08), 3)
      : roundTo(Math.max(0.88, previewFrameScale - 0.08), 3);
  }

  const round4: ApertureRoundSpec = {
    roundIdx: 4,
    id: "aperture",
    name: "Aperture",
    prompt: "Memorize the reference ring, then open the iris to match.",
    targetRadiusNorm,
    previewFrameScale,
    inputFrameScale,
    flashMs: 1500,
  };

  return {
    seedKey,
    mode,
    dateUTC,
    dayNumber: Math.max(1, Math.floor(dayNumber)),
    rounds: [round0, round1, round2, round3, round4],
  };
}

/**
 * Convenience helper to generate the official Daily Calibration challenge for a UTC date.
 */
export function generateDailyChallenge(dateUTC: string = getTodayUTC()): ChallengeSpec {
  const safeDate = isValidDateUTC(dateUTC) ? dateUTC : getTodayUTC();
  const dayNumber = getDayNumber(safeDate);
  return generateChallenge(getDailySeedKey(safeDate), "daily", safeDate, dayNumber);
}

/**
 * Convenience helper to generate a deterministic Free Bench (Practice) challenge from any seed token.
 */
export function generatePracticeChallenge(
  practiceToken: string,
  dateUTC: string = getTodayUTC(),
): ChallengeSpec {
  const safeDate = isValidDateUTC(dateUTC) ? dateUTC : getTodayUTC();
  const dayNumber = getDayNumber(safeDate);
  return generateChallenge(`calibrate:practice:${practiceToken}`, "practice", safeDate, dayNumber);
}

export function isValidRoundIndex(idx: unknown): idx is RoundIndex {
  return typeof idx === "number" && Number.isInteger(idx) && idx >= 0 && idx <= 4;
}
