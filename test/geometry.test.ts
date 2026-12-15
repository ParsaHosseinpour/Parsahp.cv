import { describe, expect, it } from "vitest";
import {
  angularErrorDeg,
  clipPolygonHalfPlane,
  computePercentile,
  computeScore,
  createRng,
  DECAY_K,
  EPOCH_UTC,
  evaluateBisectCut,
  evaluateFulcrumPin,
  evaluateRound,
  findTrueBisector,
  formatPrecisionBar,
  formatReceiptText,
  generateBaselineGhosts,
  generateBaselineTotalScores,
  generateBisectPolygon,
  generateDailyChallenge,
  generateFulcrumPlate,
  generatePracticeChallenge,
  getDayNumber,
  isSimplePolygon,
  lineFromAngleOffset,
  polygonArea,
  polygonBoundingRadius,
  polygonCentroid,
  polygonDiameter,
  rotatePolygon,
  sha256Hex,
  signedPolygonArea,
  tryEvaluateRound,
  ValidationError,
} from "../src/shared";
import type { FulcrumVariant, Point, RoundIndex } from "../src/shared";

describe("PRNG & Synchronous SHA-256", () => {
  it("matches standard FIPS 180-4 SHA-256 test vectors", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(
      sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    ).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  });

  it("is 100% deterministic across repeated RNG instances and independent forks", () => {
    const a = createRng("calibrate:v1:2026-12-12");
    const b = createRng("calibrate:v1:2026-12-12");
    for (let i = 0; i < 30; i++) {
      expect(a.next()).toBe(b.next());
    }

    const forkA1 = a.fork("round:0");
    const forkB1 = b.fork("round:0");
    const forkA2 = a.fork("round:1");
    expect(forkA1.next()).toBe(forkB1.next());
    expect(forkA1.next()).not.toBe(forkA2.next());
  });

  it("produces realistic Box-Muller Gaussian samples", () => {
    const rng = createRng("gaussian-check");
    const samples: number[] = [];
    for (let i = 0; i < 2000; i++) {
      const s = rng.nextGaussian(10, 2.5);
      expect(Number.isFinite(s)).toBe(true);
      samples.push(s);
    }
    const mean = samples.reduce((acc, v) => acc + v, 0) / samples.length;
    const variance =
      samples.reduce((acc, v) => acc + (v - mean) ** 2, 0) / samples.length;
    expect(mean).toBeGreaterThan(9.7);
    expect(mean).toBeLessThan(10.3);
    expect(Math.sqrt(variance)).toBeGreaterThan(2.3);
    expect(Math.sqrt(variance)).toBeLessThan(2.7);
  });
});

describe("Sutherland-Hodgman Clipping, Area Conservation & True Bisector", () => {
  it("conserves area on a unit square for vertical, diagonal, and outside cuts", () => {
    const square: Point[] = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 2 },
    ];
    expect(polygonArea(square)).toBeCloseTo(4, 12);

    // Exact 50/50 vertical cut at x = 1
    const vertical = evaluateBisectCut(square, { x: 1, y: -1 }, { x: 1, y: 3 });
    expect(vertical.valid).toBe(true);
    expect(vertical.leftArea).toBeCloseTo(2, 10);
    expect(vertical.rightArea).toBeCloseTo(2, 10);
    expect(vertical.errorPct).toBeCloseTo(0, 10);

    // 25/75 vertical cut at x = 0.5
    const quarter = evaluateBisectCut(square, { x: 0.5, y: -1 }, { x: 0.5, y: 3 });
    expect(quarter.leftArea + quarter.rightArea).toBeCloseTo(4, 10);
    expect(quarter.errorPct).toBeCloseTo(25, 9);

    // Diagonal cut through corners
    const diag = evaluateBisectCut(square, { x: 0, y: 0 }, { x: 2, y: 2 });
    expect(diag.leftArea).toBeCloseTo(2, 10);
    expect(diag.rightArea).toBeCloseTo(2, 10);
    expect(diag.errorPct).toBeCloseTo(0, 10);

    // Cut completely outside square still conserves total area
    const outside = evaluateBisectCut(square, { x: 5, y: 0 }, { x: 5, y: 2 });
    expect(outside.leftArea + outside.rightArea).toBeCloseTo(4, 10);
    expect(outside.intersects).toBe(false);
    expect(outside.errorPct).toBeCloseTo(50, 9);
  });

  it("conserves area even on a non-convex U-shaped polygon split into disjoint components", () => {
    // U-shape: outer 4x3 minus inner notch [1,3]x[1,3] => area = 12 - 4 = 8
    const uShape: Point[] = [
      { x: 0, y: 0 },
      { x: 4, y: 0 },
      { x: 4, y: 3 },
      { x: 3, y: 3 },
      { x: 3, y: 1 },
      { x: 1, y: 1 },
      { x: 1, y: 3 },
      { x: 0, y: 3 },
    ];
    expect(polygonArea(uShape)).toBeCloseTo(8, 12);

    // Horizontal cut at y = 2 splits the two prongs (upper total area = 1*1 + 1*1 = 2, lower = 6)
    const cut = evaluateBisectCut(uShape, { x: -1, y: 2 }, { x: 5, y: 2 });
    expect(cut.leftArea).toBeCloseTo(2, 10);
    expect(cut.rightArea).toBeCloseTo(6, 10);
    expect(cut.leftArea + cut.rightArea).toBeCloseTo(8, 10);
  });

  it("generates simple 8-vertex unit-radius Bisect polygons and conserves area to 1e-9 across 1000 cuts", () => {
    const rng = createRng("area-conservation-suite");
    for (let p = 0; p < 50; p++) {
      const poly = generateBisectPolygon(rng.fork(`poly-${p}`));
      expect(poly).toHaveLength(8);
      expect(isSimplePolygon(poly)).toBe(true);
      expect(signedPolygonArea(poly)).toBeGreaterThan(0.5);
      expect(polygonBoundingRadius(poly)).toBeCloseTo(1.0, 9);

      const total = polygonArea(poly);
      for (let c = 0; c < 20; c++) {
        const theta = rng.nextRange(0, Math.PI);
        const offset = rng.nextRange(-0.85, 0.85);
        const seg = lineFromAngleOffset(theta, offset, 2.0);
        const res = evaluateBisectCut(poly, seg.p1, seg.p2);
        expect(res.valid).toBe(true);
        expect(Math.abs(res.leftArea + res.rightArea - total)).toBeLessThan(1e-9);

        // Canonical ghost round-trip produces identical split
        const roundTripSeg = lineFromAngleOffset(res.ghost[0], res.ghost[1], 2.0);
        const res2 = evaluateBisectCut(poly, roundTripSeg.p1, roundTripSeg.p2);
        expect(Math.abs(res2.errorPct - res.errorPct)).toBeLessThan(1e-9);
      }
    }
  });

  it("findTrueBisector finds an exact 50.00% split at any cut angle", () => {
    const rng = createRng("true-bisector-suite");
    const angles = [0, Math.PI / 6, Math.PI / 3, Math.PI / 2, 2.1, 2.9];
    for (let p = 0; p < 20; p++) {
      const poly = generateBisectPolygon(rng.fork(`bisect-${p}`));
      for (const theta of angles) {
        const bisector = findTrueBisector(poly, theta);
        const check = evaluateBisectCut(poly, bisector.line.p1, bisector.line.p2);
        expect(check.leftPct).toBeCloseTo(50.0, 6);
        expect(check.rightPct).toBeCloseTo(50.0, 6);
        expect(check.errorPct).toBeLessThan(1e-6);
      }
    }
  });
});

describe("Exact Polygon Centroid, Invariance & Fulcrum Plates", () => {
  it("matches analytical centroid for a rectangle and an asymmetric L-shape", () => {
    const rect: Point[] = [
      { x: 1, y: 2 },
      { x: 5, y: 2 },
      { x: 5, y: 4 },
      { x: 1, y: 4 },
    ];
    const cRect = polygonCentroid(rect);
    expect(cRect.x).toBeCloseTo(3, 12);
    expect(cRect.y).toBeCloseTo(3, 12);

    // L-shape: bottom 3x1 (area 3, C=(1.5, 0.5)) + upper-left 1x2 (area 2, C=(0.5, 2.0))
    // Analytical C = ((4.5 + 1.0)/5, (1.5 + 4.0)/5) = (1.1, 1.1)
    const lShape: Point[] = [
      { x: 0, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 1 },
      { x: 1, y: 1 },
      { x: 1, y: 3 },
      { x: 0, y: 3 },
    ];
    expect(polygonArea(lShape)).toBeCloseTo(5, 12);
    const cL = polygonCentroid(lShape);
    expect(cL.x).toBeCloseTo(1.1, 12);
    expect(cL.y).toBeCloseTo(1.1, 12);
  });

  it("preserves area, centroid, and diameter under rigid rotation and translation", () => {
    const rng = createRng("invariance");
    const plate = generateFulcrumPlate(rng, "weighted-flange");
    const angle = 1.2345;
    const dx = 0.75;
    const dy = -0.42;

    const transformed = rotatePolygon(plate.polygon, angle).map((p) => ({
      x: p.x + dx,
      y: p.y + dy,
    }));

    const expectedCentroid = {
      x: plate.centroid.x * Math.cos(angle) - plate.centroid.y * Math.sin(angle) + dx,
      y: plate.centroid.x * Math.sin(angle) + plate.centroid.y * Math.cos(angle) + dy,
    };

    const actualCentroid = polygonCentroid(transformed);
    expect(polygonArea(transformed)).toBeCloseTo(plate.area, 10);
    expect(polygonDiameter(transformed)).toBeCloseTo(plate.dChar, 10);
    expect(actualCentroid.x).toBeCloseTo(expectedCentroid.x, 10);
    expect(actualCentroid.y).toBeCloseTo(expectedCentroid.y, 10);
  });

  it("generates valid simple compound plates across all 3 families with non-obvious centroids", () => {
    const variants: FulcrumVariant[] = ["l-plate", "notched-trapezoid", "weighted-flange"];
    const rng = createRng("fulcrum-variants");

    for (const variant of variants) {
      for (let i = 0; i < 15; i++) {
        const plate = generateFulcrumPlate(rng.fork(`${variant}-${i}`), variant);
        expect(plate.variant).toBe(variant);
        expect(isSimplePolygon(plate.polygon)).toBe(true);
        expect(signedPolygonArea(plate.polygon)).toBeGreaterThan(0.3);
        expect(plate.dChar).toBeGreaterThan(1.0);
        // Bounding-box centered asymmetric plate has centroid measurably offset from origin
        const offsetFromOrigin = Math.hypot(plate.centroid.x, plate.centroid.y);
        expect(offsetFromOrigin).toBeGreaterThan(0.04);

        // Pin at exact centroid => 0% error and level
        const perfect = evaluateFulcrumPin(plate.polygon, plate.centroid, plate.dChar, plate.centroid);
        expect(perfect.errorPct).toBeCloseTo(0, 12);
        expect(perfect.isLevel).toBe(true);

        // Pin displaced by 5% of dChar => 5% error, tips toward centroid
        const shiftedPin = { x: plate.centroid.x - 0.05 * plate.dChar, y: plate.centroid.y };
        const off = evaluateFulcrumPin(plate.polygon, plate.centroid, plate.dChar, shiftedPin);
        expect(off.errorPct).toBeCloseTo(5.0, 9);
        expect(off.isLevel).toBe(false);
        expect(off.tipVector.x).toBeGreaterThan(0);
      }
    }
  });
});

describe("Daily & Practice Challenge Generator", () => {
  it("anchors EPOCH_UTC cleanly and clamps dayNumber >= 1", () => {
    expect(EPOCH_UTC).toBe("2026-12-12");
    expect(getDayNumber("2026-12-12")).toBe(1);
    expect(getDayNumber("2026-12-13")).toBe(2);
    expect(getDayNumber("2026-12-25")).toBe(14);
    expect(getDayNumber("2020-01-01")).toBe(1);
  });

  it("satisfies all parameter invariants across 100 consecutive days", () => {
    const startMs = Date.parse("2026-12-12T00:00:00Z");
    for (let d = 0; d < 100; d++) {
      const dateUTC = new Date(startMs + d * 86_400_000).toISOString().slice(0, 10);
      const spec = generateDailyChallenge(dateUTC);
      const specRepeat = generateDailyChallenge(dateUTC);
      expect(spec).toEqual(specRepeat);
      expect(spec.dayNumber).toBe(d + 1);
      expect(spec.rounds).toHaveLength(5);

      // Round 0: Bisect
      expect(spec.rounds[0].polygon).toHaveLength(8);
      expect(isSimplePolygon(spec.rounds[0].polygon)).toBe(true);

      // Round 1: Deflection
      const deg = spec.rounds[1].targetDeg;
      expect(Number.isInteger(deg)).toBe(true);
      expect(deg).toBeGreaterThanOrEqual(22);
      expect(deg).toBeLessThanOrEqual(338);
      expect(Math.abs(deg - 90)).toBeGreaterThan(7);
      expect(Math.abs(deg - 180)).toBeGreaterThan(7);
      expect(Math.abs(deg - 270)).toBeGreaterThan(7);

      // Round 2: Fulcrum
      expect(isSimplePolygon(spec.rounds[2].polygon)).toBe(true);
      expect(spec.rounds[2].dChar).toBeGreaterThan(0.5);

      // Round 3: Chrono
      const ms = spec.rounds[3].targetMs;
      expect(ms).toBeGreaterThanOrEqual(2200);
      expect(ms).toBeLessThanOrEqual(5400);
      expect(ms % 10).toBe(0);
      expect(spec.rounds[3].cadenceWindowMs).toBe(1000);
      expect(spec.rounds[3].prompt).toBe(
        `Tap START, catch the 1s beat, then tap STOP at ${(ms / 1000).toFixed(2)} s.`,
      );

      // Round 4: Aperture
      const ap = spec.rounds[4];
      expect(ap.targetRadiusNorm).toBeGreaterThanOrEqual(0.28);
      expect(ap.targetRadiusNorm).toBeLessThanOrEqual(0.86);
      expect(ap.previewFrameScale).toBeGreaterThanOrEqual(0.88);
      expect(ap.previewFrameScale).toBeLessThanOrEqual(1.08);
      expect(ap.inputFrameScale).toBeGreaterThanOrEqual(0.88);
      expect(ap.inputFrameScale).toBeLessThanOrEqual(1.08);
      expect(Math.abs(ap.inputFrameScale - ap.previewFrameScale)).toBeGreaterThanOrEqual(0.0699);
      expect(ap.flashMs).toBe(1500);
    }

    const p1 = generatePracticeChallenge("session-a");
    const p2 = generatePracticeChallenge("session-b");
    expect(p1.mode).toBe("practice");
    expect(p1.rounds[0].polygon).not.toEqual(p2.rounds[0].polygon);
  });
});

describe("Scoring Formula, Angle Wraparound, Validation & Receipts", () => {
  it("matches Blueprint Section 3 decay constants and calibration curve points", () => {
    expect(DECAY_K).toEqual([0.18, 0.065, 0.095, 0.075, 0.070]);

    for (let r = 0; r < 5; r++) {
      expect(computeScore(r as RoundIndex, 0)).toBe(200);
      expect(computeScore(r as RoundIndex, 1000)).toBe(0);
    }

    // Master (~194-195 pts) & Median (~125-145 pts) calibration checks
    expect(computeScore(0, 0.2)).toBeGreaterThanOrEqual(192);
    expect(computeScore(0, 0.2)).toBeLessThanOrEqual(197);
    expect(computeScore(0, 2.1)).toBeGreaterThanOrEqual(125);
    expect(computeScore(0, 2.1)).toBeLessThanOrEqual(148);

    expect(computeScore(1, 0.5)).toBeGreaterThanOrEqual(192);
    expect(computeScore(1, 5.0)).toBeGreaterThanOrEqual(128);
    expect(computeScore(1, 5.0)).toBeLessThanOrEqual(148);

    expect(computeScore(2, 0.4)).toBeGreaterThanOrEqual(191);
    expect(computeScore(2, 3.8)).toBeGreaterThanOrEqual(125);
    expect(computeScore(2, 3.8)).toBeLessThanOrEqual(148);

    expect(computeScore(3, (25 / 3400) * 100)).toBeGreaterThanOrEqual(188);
    expect(computeScore(4, 0.5)).toBeGreaterThanOrEqual(192);
    expect(computeScore(4, 4.8)).toBeGreaterThanOrEqual(125);
    expect(computeScore(4, 4.8)).toBeLessThanOrEqual(148);
  });

  it("handles angle wraparound cleanly across 0°/360° boundary", () => {
    expect(angularErrorDeg(359, 1)).toBeCloseTo(2, 9);
    expect(angularErrorDeg(1, 359)).toBeCloseTo(2, 9);
    expect(angularErrorDeg(-10, 10)).toBeCloseTo(20, 9);
    expect(angularErrorDeg(180, 0)).toBeCloseTo(180, 9);
    expect(angularErrorDeg(360, 0)).toBeCloseTo(0, 9);
  });

  it("scores exact ground-truth inputs at 200 and rejects invalid/anti-cheat payloads", () => {
    const spec = generateDailyChallenge("2026-12-12");

    // Perfect submissions for all 5 rounds
    const r0 = evaluateRound(spec, 0, {
      p1: spec.rounds[0].defaultBisector.line.p1,
      p2: spec.rounds[0].defaultBisector.line.p2,
    });
    expect(r0.score).toBe(200);

    const r1 = evaluateRound(spec, 1, { angleDeg: spec.rounds[1].targetDeg });
    expect(r1.score).toBe(200);

    const r2 = evaluateRound(spec, 2, {
      x: spec.rounds[2].centroid.x,
      y: spec.rounds[2].centroid.y,
    });
    expect(r2.score).toBe(200);

    const r3 = evaluateRound(spec, 3, { durationMs: spec.rounds[3].targetMs });
    expect(r3.score).toBe(200);

    const r4 = evaluateRound(spec, 4, { radiusNorm: spec.rounds[4].targetRadiusNorm });
    expect(r4.score).toBe(200);

    // Invalid inputs must throw ValidationError
    expect(() => evaluateRound(spec, 0, { p1: { x: NaN, y: 0 }, p2: { x: 1, y: 0 } })).toThrow(ValidationError);
    expect(() => evaluateRound(spec, 0, { p1: { x: 0, y: 0 }, p2: { x: 0, y: 0 } })).toThrow(ValidationError);
    expect(() => evaluateRound(spec, 0, { p1: { x: 100, y: 0 }, p2: { x: 0, y: 0 } })).toThrow(ValidationError);
    expect(() => evaluateRound(spec, 1, { angleDeg: Infinity })).toThrow(ValidationError);
    expect(() => evaluateRound(spec, 1, { angleDeg: "137" })).toThrow(ValidationError);
    expect(() => evaluateRound(spec, 2, { x: 0, y: -5 })).toThrow(ValidationError);
    expect(() => evaluateRound(spec, 3, { durationMs: 10 })).toThrow(ValidationError);
    expect(() => evaluateRound(spec, 3, { durationMs: -500 })).toThrow(ValidationError);
    expect(() => evaluateRound(spec, 3, { durationMs: 999999 })).toThrow(ValidationError);
    expect(() => evaluateRound(spec, 4, { radiusNorm: 0 })).toThrow(ValidationError);
    expect(() => evaluateRound(spec, 4, { radiusNorm: 2.5 })).toThrow(ValidationError);

    const bad = tryEvaluateRound(spec, 4, null);
    expect(bad.ok).toBe(false);
  });

  it("generates deterministic cold-start baseline ghosts, percentiles, and Blueprint receipt text", () => {
    const spec = generateDailyChallenge("2026-12-12");

    for (let r = 0; r < 5; r++) {
      const g1 = generateBaselineGhosts(spec, r as RoundIndex, 12);
      const g2 = generateBaselineGhosts(spec, r as RoundIndex, 12);
      expect(g1).toEqual(g2);
      expect(g1).toHaveLength(12);
      for (const sample of g1) {
        expect(sample.synthetic).toBe(true);
        expect(sample.score).toBeGreaterThanOrEqual(0);
        expect(sample.score).toBeLessThanOrEqual(200);
        expect(Number.isFinite(sample.errorVal)).toBe(true);
      }
    }

    const totals = generateBaselineTotalScores(spec, 12);
    expect(totals).toHaveLength(12);
    expect(computePercentile(950, totals)).toBeGreaterThan(80);
    expect(formatPrecisionBar(191)).toBe("██████████");
    expect(formatPrecisionBar(182)).toBe("█████████░");
    expect(formatPrecisionBar(0)).toBe("░░░░░░░░░░");

    const slip = formatReceiptText({
      dayNumber: 1,
      dateUTC: "2026-12-12",
      totalScore: 912,
      percentile: 95.2,
      rounds: [
        { roundIdx: 0, score: 191, errorDisplay: "±0.28%" },
        { roundIdx: 1, score: 182, errorDisplay: "±1.4°" },
        { roundIdx: 2, score: 169, errorDisplay: "±1.9%" },
        { roundIdx: 3, score: 188, errorDisplay: "±38ms" },
        { roundIdx: 4, score: 182, errorDisplay: "±1.2%" },
      ],
    });

    expect(slip).toContain("CALIBRATE #001 · 2026-12-12");
    expect(slip).toContain("Index: 912 / 1000 (Top 4.8% globally)");
    expect(slip).toContain("1. Bisect");
    expect(slip).toContain("5. Aperture");
    expect(slip).toContain("https://parsahp.cv");
  });
});
