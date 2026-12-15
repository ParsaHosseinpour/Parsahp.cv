/**
 * Scoring engine, strict raw-input validators, cold-start baseline ghost generator,
 * percentile rank calculation, and receipt slip formatter for CALIBRATE.
 */

import {
  evaluateBisectCut,
  evaluateFulcrumPin,
  findTrueBisector,
  lineFromAngleOffset,
} from "./geometry";
import { createRng } from "./prng";
import type {
  ApertureRawInput,
  BisectRawInput,
  ChallengeSpec,
  ChronoRawInput,
  CompletedRoundSummary,
  DeflectionRawInput,
  EvaluatedRoundResult,
  FulcrumRawInput,
  GhostSample,
  RawInputByRound,
  RoundIndex,
} from "./protocol";
import { formatDayNumber, isValidRoundIndex, ROUND_NAMES } from "./rounds";

/** Unified decay constants per round (Blueprint Section 3) */
export const DECAY_K: readonly [number, number, number, number, number] = [
  0.18,  // 0: Bisect (Area % off 50.0%)
  0.065, // 1: Deflection (Degrees off target)
  0.095, // 2: Fulcrum (% of characteristic plate span)
  0.075, // 3: Chrono (% duration error)
  0.070, // 4: Aperture (% radius error)
] as const;

export const MAX_ROUND_SCORE = 200;
export const MAX_TOTAL_SCORE = 1000;
export const COLD_START_THRESHOLD = 12;

export class ValidationError extends Error {
  readonly code: string;

  constructor(message: string, code = "INVALID_INPUT") {
    super(message);
    this.name = "ValidationError";
    this.code = code;
  }
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Unified CALIBRATE scoring curve (0..200 integer):
 * S_i = Math.round(200 * Math.exp(-k_i * Math.pow(e_i, 1.15)))
 */
export function computeScore(roundIdx: RoundIndex, errorVal: number): number {
  if (!isValidRoundIndex(roundIdx) || !isFiniteNumber(errorVal) || errorVal < 0) {
    return 0;
  }
  const k = DECAY_K[roundIdx];
  const raw = Math.round(MAX_ROUND_SCORE * Math.exp(-k * Math.pow(errorVal, 1.15)));
  return clamp(raw, 0, MAX_ROUND_SCORE);
}

/**
 * Normalize angle in degrees into [0, 360).
 */
export function normalizeAngleDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/**
 * Shortest unsigned angular distance in degrees [0, 180].
 */
export function angularErrorDeg(actualDeg: number, targetDeg: number): number {
  const normActual = normalizeAngleDeg(actualDeg);
  const normTarget = normalizeAngleDeg(targetDeg);
  const diff = Math.abs(normActual - normTarget);
  return Math.min(diff, 360 - diff);
}

/**
 * Shortest signed angular delta (actual - target) in (-180, 180].
 */
export function signedAngularDeltaDeg(actualDeg: number, targetDeg: number): number {
  const normActual = normalizeAngleDeg(actualDeg);
  const normTarget = normalizeAngleDeg(targetDeg);
  let delta = normActual - normTarget;
  if (delta > 180) delta -= 360;
  if (delta <= -180) delta += 360;
  return delta;
}

/**
 * Format error value for HUD & calibration receipt.
 */
export function formatRoundError(
  roundIdx: RoundIndex,
  errorVal: number,
  signedDeltaMs?: number,
): string {
  switch (roundIdx) {
    case 0:
      return `±${errorVal.toFixed(2)}%`;
    case 1:
      return `±${errorVal.toFixed(1)}°`;
    case 2:
      return `±${errorVal.toFixed(1)}%`;
    case 3: {
      const ms = signedDeltaMs !== undefined ? Math.round(Math.abs(signedDeltaMs)) : Math.round(errorVal);
      return `±${ms}ms`;
    }
    case 4:
      return `±${errorVal.toFixed(1)}%`;
  }
}

export type ValidationResult<R extends RoundIndex> =
  | { ok: true; value: RawInputByRound[R] }
  | { ok: false; error: string };

/**
 * Strict raw-input validator rejecting NaN, Infinity, malformed objects, and out-of-range coordinates.
 */
export function validateRawInput<R extends RoundIndex>(
  roundIdx: R,
  rawInput: unknown,
): ValidationResult<R> {
  if (!isValidRoundIndex(roundIdx)) {
    return { ok: false, error: "Invalid round index" };
  }
  if (!isRecord(rawInput)) {
    return { ok: false, error: "Round input must be a JSON object" };
  }

  switch (roundIdx) {
    case 0: {
      const p1 = rawInput.p1;
      const p2 = rawInput.p2;
      if (!isRecord(p1) || !isRecord(p2)) {
        return { ok: false, error: "Bisect input requires p1 and p2 points" };
      }
      if (
        !isFiniteNumber(p1.x) ||
        !isFiniteNumber(p1.y) ||
        !isFiniteNumber(p2.x) ||
        !isFiniteNumber(p2.y)
      ) {
        return { ok: false, error: "Bisect coordinates must be finite numbers" };
      }
      if (
        Math.abs(p1.x) > 3.5 ||
        Math.abs(p1.y) > 3.5 ||
        Math.abs(p2.x) > 3.5 ||
        Math.abs(p2.y) > 3.5
      ) {
        return { ok: false, error: "Bisect coordinates out of bounds" };
      }
      if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 1e-4) {
        return { ok: false, error: "Bisect endpoints must be distinct" };
      }
      const value: BisectRawInput = {
        p1: { x: p1.x, y: p1.y },
        p2: { x: p2.x, y: p2.y },
      };
      return { ok: true, value: value as RawInputByRound[R] };
    }

    case 1: {
      const angleDeg = rawInput.angleDeg;
      if (!isFiniteNumber(angleDeg)) {
        return { ok: false, error: "Deflection angleDeg must be a finite number" };
      }
      if (angleDeg < -720 || angleDeg > 720) {
        return { ok: false, error: "Deflection angleDeg out of range" };
      }
      const value: DeflectionRawInput = { angleDeg: normalizeAngleDeg(angleDeg) };
      return { ok: true, value: value as RawInputByRound[R] };
    }

    case 2: {
      const { x, y } = rawInput;
      if (!isFiniteNumber(x) || !isFiniteNumber(y)) {
        return { ok: false, error: "Fulcrum pin x and y must be finite numbers" };
      }
      if (Math.abs(x) > 2.0 || Math.abs(y) > 2.0) {
        return { ok: false, error: "Fulcrum pin coordinates out of bounds" };
      }
      const value: FulcrumRawInput = { x, y };
      return { ok: true, value: value as RawInputByRound[R] };
    }

    case 3: {
      const { durationMs } = rawInput;
      if (!isFiniteNumber(durationMs)) {
        return { ok: false, error: "Chrono durationMs must be a finite number" };
      }
      if (durationMs < 50 || durationMs > 30_000) {
        return { ok: false, error: "Chrono durationMs must be between 50ms and 30000ms" };
      }
      const value: ChronoRawInput = { durationMs: Math.round(durationMs) };
      return { ok: true, value: value as RawInputByRound[R] };
    }

    case 4: {
      const { radiusNorm } = rawInput;
      if (!isFiniteNumber(radiusNorm)) {
        return { ok: false, error: "Aperture radiusNorm must be a finite number" };
      }
      if (radiusNorm < 0.02 || radiusNorm > 1.15) {
        return { ok: false, error: "Aperture radiusNorm must be in [0.02, 1.15]" };
      }
      const value: ApertureRawInput = { radiusNorm };
      return { ok: true, value: value as RawInputByRound[R] };
    }
  }
}

/**
 * Validate and evaluate raw physical input for any round against the deterministic ChallengeSpec.
 * Throws ValidationError on malformed/out-of-range inputs.
 */
export function evaluateRound(
  spec: ChallengeSpec,
  roundIdx: RoundIndex,
  rawInput: unknown,
): EvaluatedRoundResult {
  const validated = validateRawInput(roundIdx, rawInput);
  if (!validated.ok) {
    throw new ValidationError(validated.error);
  }

  switch (roundIdx) {
    case 0: {
      const roundSpec = spec.rounds[0];
      const input = validated.value as BisectRawInput;
      const evalCut = evaluateBisectCut(roundSpec.polygon, input.p1, input.p2);
      if (!evalCut.valid) {
        throw new ValidationError("Bisect cut geometry is degenerate");
      }
      const errorVal = evalCut.errorPct;
      const score = computeScore(0, errorVal);
      // Compute the exact 50/50 bisector parallel to the operator's cut angle for clear visual delta
      const parallelTrue = findTrueBisector(roundSpec.polygon, evalCut.ghost[0]);

      return {
        roundIdx: 0,
        score,
        errorVal,
        errorDisplay: formatRoundError(0, errorVal),
        ghost: evalCut.ghost,
        details: {
          kind: "bisect",
          leftArea: evalCut.leftArea,
          rightArea: evalCut.rightArea,
          totalArea: evalCut.totalArea,
          leftPct: evalCut.leftPct,
          rightPct: evalCut.rightPct,
          p1: input.p1,
          p2: input.p2,
          trueBisector: {
            thetaRad: parallelTrue.thetaRad,
            signedOffset: parallelTrue.signedOffset,
            line: parallelTrue.line,
          },
        },
      };
    }

    case 1: {
      const roundSpec = spec.rounds[1];
      const input = validated.value as DeflectionRawInput;
      const actualDeg = normalizeAngleDeg(input.angleDeg);
      const errorVal = angularErrorDeg(actualDeg, roundSpec.targetDeg);
      const signedDeltaDeg = signedAngularDeltaDeg(actualDeg, roundSpec.targetDeg);
      const score = computeScore(1, errorVal);

      return {
        roundIdx: 1,
        score,
        errorVal,
        errorDisplay: formatRoundError(1, errorVal),
        ghost: [Number(actualDeg.toFixed(2))],
        details: {
          kind: "deflection",
          actualDeg,
          targetDeg: roundSpec.targetDeg,
          signedDeltaDeg,
        },
      };
    }

    case 2: {
      const roundSpec = spec.rounds[2];
      const input = validated.value as FulcrumRawInput;
      const evalPin = evaluateFulcrumPin(
        roundSpec.polygon,
        roundSpec.centroid,
        roundSpec.dChar,
        { x: input.x, y: input.y },
      );
      const errorVal = evalPin.errorPct;
      const score = computeScore(2, errorVal);

      return {
        roundIdx: 2,
        score,
        errorVal,
        errorDisplay: formatRoundError(2, errorVal),
        ghost: [Number(input.x.toFixed(4)), Number(input.y.toFixed(4))],
        details: {
          kind: "fulcrum",
          pin: { x: input.x, y: input.y },
          centroid: roundSpec.centroid,
          distance: evalPin.distance,
          dChar: roundSpec.dChar,
          tipVector: evalPin.tipVector,
          isLevel: evalPin.isLevel,
        },
      };
    }

    case 3: {
      const roundSpec = spec.rounds[3];
      const input = validated.value as ChronoRawInput;
      const actualMs = Math.round(input.durationMs);
      const signedDeltaMs = actualMs - roundSpec.targetMs;
      const errorVal = (Math.abs(signedDeltaMs) / roundSpec.targetMs) * 100;
      const score = computeScore(3, errorVal);

      return {
        roundIdx: 3,
        score,
        errorVal,
        errorDisplay: formatRoundError(3, errorVal, signedDeltaMs),
        ghost: [actualMs],
        details: {
          kind: "chrono",
          actualMs,
          targetMs: roundSpec.targetMs,
          signedDeltaMs,
        },
      };
    }

    case 4: {
      const roundSpec = spec.rounds[4];
      const input = validated.value as ApertureRawInput;
      const actualRadiusNorm = input.radiusNorm;
      const signedDeltaPct =
        ((actualRadiusNorm - roundSpec.targetRadiusNorm) / roundSpec.targetRadiusNorm) * 100;
      const errorVal = Math.abs(signedDeltaPct);
      const score = computeScore(4, errorVal);

      return {
        roundIdx: 4,
        score,
        errorVal,
        errorDisplay: formatRoundError(4, errorVal),
        ghost: [Number(actualRadiusNorm.toFixed(4))],
        details: {
          kind: "aperture",
          actualRadiusNorm,
          targetRadiusNorm: roundSpec.targetRadiusNorm,
          signedDeltaPct,
        },
      };
    }
  }
}

/**
 * Non-throwing wrapper around evaluateRound.
 */
export function tryEvaluateRound(
  spec: ChallengeSpec,
  roundIdx: RoundIndex,
  rawInput: unknown,
): { ok: true; result: EvaluatedRoundResult } | { ok: false; error: string; code: string } {
  try {
    const result = evaluateRound(spec, roundIdx, rawInput);
    return { ok: true, result };
  } catch (err) {
    if (err instanceof ValidationError) {
      return { ok: false, error: err.message, code: err.code };
    }
    return { ok: false, error: "Unexpected evaluation error", code: "EVAL_ERROR" };
  }
}

/**
 * Deterministic cold-start synthetic calibration ghosts modeled on realistic Gaussian human error.
 * Blends cleanly with real player ghosts via count = Math.max(0, 12 - realCount).
 */
export function generateBaselineGhosts(
  spec: ChallengeSpec,
  roundIdx: RoundIndex,
  count: number,
): GhostSample[] {
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return [];

  const rng = createRng(`${spec.seedKey}:baseline:r${roundIdx}`);
  const samples: GhostSample[] = [];

  for (let i = 0; i < n; i++) {
    switch (roundIdx) {
      case 0: {
        const rSpec = spec.rounds[0];
        const theta = rng.nextRange(0, Math.PI);
        const trueLine = findTrueBisector(rSpec.polygon, theta);
        // Human offset jitter (~0.042 spatial units yields ~1.8-2.5% median area error)
        const offsetJitter = rng.nextGaussian(0, 0.042);
        const offset = clamp(trueLine.signedOffset + offsetJitter, -0.75, 0.75);
        const seg = lineFromAngleOffset(theta, offset, 1.8);
        const cut = evaluateBisectCut(rSpec.polygon, seg.p1, seg.p2);
        const errorVal = cut.errorPct;
        samples.push({
          ghost: [Number(cut.ghost[0].toFixed(4)), Number(cut.ghost[1].toFixed(4))],
          score: computeScore(0, errorVal),
          errorVal,
          synthetic: true,
        });
        break;
      }

      case 1: {
        const rSpec = spec.rounds[1];
        const angle = normalizeAngleDeg(rSpec.targetDeg + rng.nextGaussian(0, 5.4));
        const errorVal = angularErrorDeg(angle, rSpec.targetDeg);
        samples.push({
          ghost: [Number(angle.toFixed(2))],
          score: computeScore(1, errorVal),
          errorVal,
          synthetic: true,
        });
        break;
      }

      case 2: {
        const rSpec = spec.rounds[2];
        const sigma = 0.036 * rSpec.dChar;
        const x = clamp(rSpec.centroid.x + rng.nextGaussian(0, sigma), -1.0, 1.0);
        const y = clamp(rSpec.centroid.y + rng.nextGaussian(0, sigma), -1.0, 1.0);
        const evalPin = evaluateFulcrumPin(rSpec.polygon, rSpec.centroid, rSpec.dChar, { x, y });
        samples.push({
          ghost: [Number(x.toFixed(4)), Number(y.toFixed(4))],
          score: computeScore(2, evalPin.errorPct),
          errorVal: evalPin.errorPct,
          synthetic: true,
        });
        break;
      }

      case 3: {
        const rSpec = spec.rounds[3];
        const rawMs = rSpec.targetMs + rng.nextGaussian(0, rSpec.targetMs * 0.068);
        const durationMs = Math.round(clamp(rawMs, 400, 12_000));
        const errorVal = (Math.abs(durationMs - rSpec.targetMs) / rSpec.targetMs) * 100;
        samples.push({
          ghost: [durationMs],
          score: computeScore(3, errorVal),
          errorVal,
          synthetic: true,
        });
        break;
      }

      case 4: {
        const rSpec = spec.rounds[4];
        const rawRadius = rSpec.targetRadiusNorm + rng.nextGaussian(0, rSpec.targetRadiusNorm * 0.056);
        const radiusNorm = clamp(rawRadius, 0.12, 0.98);
        const errorVal = (Math.abs(radiusNorm - rSpec.targetRadiusNorm) / rSpec.targetRadiusNorm) * 100;
        samples.push({
          ghost: [Number(radiusNorm.toFixed(4))],
          score: computeScore(4, errorVal),
          errorVal,
          synthetic: true,
        });
        break;
      }
    }
  }

  return samples;
}

/**
 * Deterministic baseline total scores (0..1000) for cold-start percentile blending in completeRun.
 */
export function generateBaselineTotalScores(spec: ChallengeSpec, count: number): number[] {
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return [];
  const perRound: GhostSample[][] = [
    generateBaselineGhosts(spec, 0, n),
    generateBaselineGhosts(spec, 1, n),
    generateBaselineGhosts(spec, 2, n),
    generateBaselineGhosts(spec, 3, n),
    generateBaselineGhosts(spec, 4, n),
  ];
  const totals: number[] = [];
  for (let i = 0; i < n; i++) {
    totals.push(
      perRound[0][i].score +
        perRound[1][i].score +
        perRound[2][i].score +
        perRound[3][i].score +
        perRound[4][i].score,
    );
  }
  return totals;
}

/**
 * Exact percentile rank in [0.1, 99.9] where higher is better (e.g., 95.2 => Top 4.8%).
 */
export function computePercentile(score: number, distribution: readonly number[]): number {
  if (distribution.length === 0) return 50.0;
  let below = 0;
  let equal = 0;
  for (const s of distribution) {
    if (s < score) below++;
    else if (s === score) equal++;
  }
  const pct = ((below + 0.5 * equal) / distribution.length) * 100;
  return Number(clamp(pct, 0.1, 99.9).toFixed(1));
}

/**
 * Format percentile (e.g., 95.2) as human-friendly rank string ("Top 4.8%").
 */
export function formatTopPercent(percentile: number): string {
  const top = clamp(100 - percentile, 0.1, 99.9);
  return `Top ${top.toFixed(1)}%`;
}

/**
 * Render 10-block Unicode bar (`█` / `░`) for a 0..200 round score.
 */
export function formatPrecisionBar(score: number, width = 10): string {
  const filled = clamp(Math.round((clamp(score, 0, MAX_ROUND_SCORE) / MAX_ROUND_SCORE) * width), 0, width);
  return "█".repeat(filled) + "░".repeat(width - filled);
}

export interface ReceiptFormatInput {
  dayNumber: number;
  dateUTC: string;
  totalScore: number;
  percentile: number;
  rounds: readonly Pick<CompletedRoundSummary, "roundIdx" | "score" | "errorDisplay">[];
  shareUrl?: string;
}

/**
 * Format the tactile text calibration slip matching Blueprint Section 5.
 */
export function formatReceiptText(input: ReceiptFormatInput): string {
  const header = `CALIBRATE #${formatDayNumber(input.dayNumber)} · ${input.dateUTC}`;
  const indexLine = `Index: ${input.totalScore} / ${MAX_TOTAL_SCORE} (${formatTopPercent(input.percentile)} globally)`;

  const sorted = [...input.rounds].sort((a, b) => a.roundIdx - b.roundIdx);
  const rows = sorted.map((r) => {
    const label = `${r.roundIdx + 1}. ${ROUND_NAMES[r.roundIdx]}`.padEnd(14, " ");
    const err = r.errorDisplay.padEnd(8, " ");
    const bar = formatPrecisionBar(r.score, 10);
    const pts = String(r.score).padStart(3, " ");
    return `${label} ${err}${bar} ${pts}`;
  });

  const url = input.shareUrl ?? "https://parsahp.cv";
  return [header, indexLine, ...rows, url].join("\n");
}
