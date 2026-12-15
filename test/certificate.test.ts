import { describe, expect, it } from "vitest";
import {
  computeBellCurveGeometry,
  computeRadarPolygon,
  diagnoseOperatorProfile,
  evaluateRound,
  formatCertificateSerial,
  generateBarcodeBars,
  generateDailyChallenge,
  getCalibrationGrade,
  getRoundVerdict,
  parseSignedGaugeOffset,
  RADAR_LABEL_RADIUS,
  RADAR_MAX_RADIUS,
  RADAR_MIN_RADIUS,
} from "../src/shared";
import type { CompletedRoundSummary, RoundIndex } from "../src/shared";

function makeRound(
  roundIdx: RoundIndex,
  score: number,
  errorDisplay: string,
  details?: CompletedRoundSummary["details"],
): CompletedRoundSummary {
  const defaultDetails: CompletedRoundSummary["details"] =
    roundIdx === 0
      ? {
          kind: "bisect",
          leftArea: 1,
          rightArea: 1,
          totalArea: 2,
          leftPct: 50,
          rightPct: 50,
          p1: { x: 0, y: -1 },
          p2: { x: 0, y: 1 },
          trueBisector: {
            thetaRad: 0,
            signedOffset: 0,
            line: { p1: { x: 0, y: -1 }, p2: { x: 0, y: 1 } },
          },
        }
      : roundIdx === 1
        ? { kind: "deflection", actualDeg: 130, targetDeg: 130, signedDeltaDeg: 0 }
        : roundIdx === 2
          ? {
              kind: "fulcrum",
              pin: { x: 0, y: 0 },
              centroid: { x: 0, y: 0 },
              distance: 0,
              dChar: 1,
              tipVector: { x: 0, y: 0 },
              isLevel: true,
            }
          : roundIdx === 3
            ? { kind: "chrono", actualMs: 3000, targetMs: 3000, signedDeltaMs: 0 }
            : {
                kind: "aperture",
                actualRadiusNorm: 0.5,
                targetRadiusNorm: 0.5,
                signedDeltaPct: 0,
              };

  return {
    roundIdx,
    score,
    errorVal: (200 - score) * 0.1,
    errorDisplay,
    ghost: [0],
    details: details ?? defaultDetails,
  };
}

describe("getCalibrationGrade", () => {
  it("maps exact boundary thresholds across all 5 Retro Arcade rank tiers", () => {
    expect(getCalibrationGrade(1000)).toEqual({
      code: "AAA",
      stampLabel: "RANK S+",
      title: "Arcade Legend",
      shortTitle: "Legend",
      accentHex: "#FFBE0B",
      ringHex: "#FFBE0B",
      tone: "master",
    });
    expect(getCalibrationGrade(950).code).toBe("AAA");

    expect(getCalibrationGrade(949)).toEqual({
      code: "AA",
      stampLabel: "RANK S",
      title: "Ace Operator",
      shortTitle: "Ace",
      accentHex: "#2BFF88",
      ringHex: "#2BFF88",
      tone: "metrologist",
    });
    expect(getCalibrationGrade(850).code).toBe("AA");

    expect(getCalibrationGrade(849)).toEqual({
      code: "A",
      stampLabel: "RANK A",
      title: "Sharp Shooter",
      shortTitle: "Sharp",
      accentHex: "#00F0FF",
      ringHex: "#00F0FF",
      tone: "calibrated",
    });
    expect(getCalibrationGrade(700).code).toBe("A");

    expect(getCalibrationGrade(699)).toEqual({
      code: "B",
      stampLabel: "RANK B",
      title: "Challenger",
      shortTitle: "Challenger",
      accentHex: "#F4F7FF",
      ringHex: "#FFBE0B",
      tone: "bench",
    });
    expect(getCalibrationGrade(500).code).toBe("B");

    expect(getCalibrationGrade(499)).toEqual({
      code: "RECAL",
      stampLabel: "RANK C",
      title: "Insert Coin",
      shortTitle: "Retry",
      accentHex: "#FF2A6D",
      ringHex: "#FF2A6D",
      tone: "recal",
    });
    expect(getCalibrationGrade(0).code).toBe("RECAL");
  });

  it("handles out-of-range and non-finite scores safely", () => {
    expect(getCalibrationGrade(1250).code).toBe("AAA");
    expect(getCalibrationGrade(-40).code).toBe("RECAL");
    expect(getCalibrationGrade(Number.NaN).code).toBe("RECAL");
  });
});

describe("getRoundVerdict", () => {
  it("maps exact boundary thresholds across all 5 arcade round verdicts", () => {
    expect(getRoundVerdict(200)).toEqual({ label: "PERFECT!", tone: "master" });
    expect(getRoundVerdict(190)).toEqual({ label: "PERFECT!", tone: "master" });
    expect(getRoundVerdict(189)).toEqual({ label: "GREAT!", tone: "calibrated" });
    expect(getRoundVerdict(168)).toEqual({ label: "GREAT!", tone: "calibrated" });
    expect(getRoundVerdict(167)).toEqual({ label: "NICE!", tone: "spec" });
    expect(getRoundVerdict(130)).toEqual({ label: "NICE!", tone: "spec" });
    expect(getRoundVerdict(129)).toEqual({ label: "CLOSE", tone: "drift" });
    expect(getRoundVerdict(85)).toEqual({ label: "CLOSE", tone: "drift" });
    expect(getRoundVerdict(84)).toEqual({ label: "MISS!", tone: "recal" });
    expect(getRoundVerdict(0)).toEqual({ label: "MISS!", tone: "recal" });
  });

  it("clamps non-finite and out-of-range round scores", () => {
    expect(getRoundVerdict(240).tone).toBe("master");
    expect(getRoundVerdict(-10).tone).toBe("recal");
    expect(getRoundVerdict(Number.NaN).tone).toBe("recal");
  });
});

describe("parseSignedGaugeOffset", () => {
  it("returns exact 0 (never -0) for perfect 200 scores", () => {
    const perfect = parseSignedGaugeOffset(makeRound(3, 200, "-0ms"));
    expect(Object.is(perfect.signedOffset, 0)).toBe(true);
    expect(perfect.accuracyRatio).toBe(1);
    expect(perfect.isDirectional).toBe(true);
  });

  it("extracts direction from explicit +/- signs in errorDisplay", () => {
    const early = parseSignedGaugeOffset(makeRound(3, 120, "-240ms"));
    expect(early.isDirectional).toBe(true);
    expect(early.accuracyRatio).toBeCloseTo(0.6, 5);
    expect(early.signedOffset).toBeCloseTo(-0.4, 5);

    const late = parseSignedGaugeOffset(makeRound(3, 150, "+120ms"));
    expect(late.isDirectional).toBe(true);
    expect(late.signedOffset).toBeCloseTo(0.25, 5);

    const unicodeMinus = parseSignedGaugeOffset(makeRound(1, 100, "\u22126.4°"));
    expect(unicodeMinus.isDirectional).toBe(true);
    expect(unicodeMinus.signedOffset).toBeCloseTo(-0.5, 5);
  });

  it("handles unsigned radial rounds and real evaluateRound() payloads", () => {
    const bisect = parseSignedGaugeOffset(makeRound(0, 160, "±1.40%"));
    expect(bisect.isDirectional).toBe(false);
    expect(bisect.signedOffset).toBeCloseTo(0.2, 5);
    expect(bisect.accuracyRatio).toBeCloseTo(0.8, 5);

    const spec = generateDailyChallenge("2026-12-12");

    // Early Chrono hold -> negative signedOffset via details.signedDeltaMs
    const chronoEarly = evaluateRound(spec, 3, {
      durationMs: spec.rounds[3].targetMs - 320,
    });
    const chronoEarlyOffset = parseSignedGaugeOffset(chronoEarly);
    expect(chronoEarlyOffset.isDirectional).toBe(true);
    expect(chronoEarlyOffset.signedOffset).toBeLessThan(0);

    // Oversized Aperture -> positive signedOffset via details.signedDeltaPct
    const apertureWide = evaluateRound(spec, 4, {
      radiusNorm: Math.min(1.05, spec.rounds[4].targetRadiusNorm * 1.12),
    });
    const apertureWideOffset = parseSignedGaugeOffset(apertureWide);
    expect(apertureWideOffset.isDirectional).toBe(true);
    expect(apertureWideOffset.signedOffset).toBeGreaterThan(0);

    // Under-rotated Deflection -> negative signedOffset via details.signedDeltaDeg
    const deflectionShort = evaluateRound(spec, 1, {
      angleDeg: spec.rounds[1].targetDeg - 9,
    });
    const deflectionShortOffset = parseSignedGaugeOffset(deflectionShort);
    expect(deflectionShortOffset.isDirectional).toBe(true);
    expect(deflectionShortOffset.signedOffset).toBeLessThan(0);
  });
});

describe("diagnoseOperatorProfile", () => {
  it("identifies all-master runs cleanly", () => {
    const laserFocus = diagnoseOperatorProfile([
      makeRound(0, 190, "±0.30%"),
      makeRound(1, 188, "±0.8°"),
      makeRound(2, 192, "±0.4%"),
      makeRound(3, 186, "±45ms"),
      makeRound(4, 190, "±0.6%"),
    ]);
    expect(laserFocus.headline).toBe("Laser Focus");
    expect(laserFocus.strongestIdx).toBe(2);
    expect(laserFocus.weakestIdx).toBe(3);

    const cabinetRecord = diagnoseOperatorProfile([
      makeRound(0, 198, "±0.05%"),
      makeRound(1, 196, "±0.2°"),
      makeRound(2, 197, "±0.1%"),
      makeRound(3, 195, "±15ms"),
      makeRound(4, 198, "±0.1%"),
    ]);
    expect(cabinetRecord.headline).toBe("Cabinet Record");
  });

  it("differentiates early tap vs. late tap on Chrono drift", () => {
    const earlyProfile = diagnoseOperatorProfile([
      makeRound(0, 182, "±0.60%"),
      makeRound(1, 178, "±1.7°"),
      makeRound(2, 180, "±1.1%"),
      makeRound(3, 118, "-380ms", {
        kind: "chrono",
        actualMs: 2620,
        targetMs: 3000,
        signedDeltaMs: -380,
      }),
      makeRound(4, 184, "±1.2%"),
    ]);
    expect(earlyProfile.headline).toBe("Eagle Eye, Early Tap");
    expect(earlyProfile.weakestIdx).toBe(3);

    const lateProfile = diagnoseOperatorProfile([
      makeRound(0, 182, "±0.60%"),
      makeRound(1, 178, "±1.7°"),
      makeRound(2, 180, "±1.1%"),
      makeRound(3, 118, "+380ms", {
        kind: "chrono",
        actualMs: 3380,
        targetMs: 3000,
        signedDeltaMs: 380,
      }),
      makeRound(4, 184, "±1.2%"),
    ]);
    expect(lateProfile.headline).toBe("Eagle Eye, Late Tap");
    expect(lateProfile.weakestIdx).toBe(3);
  });

  it("recognizes temporal specialist, aperture bias, deflection drift, geometric strength, and low runs", () => {
    const chronoSpecialist = diagnoseOperatorProfile([
      makeRound(0, 132, "±2.10%"),
      makeRound(1, 128, "±5.8°"),
      makeRound(2, 136, "±3.8%"),
      makeRound(3, 194, "±18ms"),
      makeRound(4, 130, "±4.9%"),
    ]);
    expect(chronoSpecialist.headline).toBe("Beat Machine");
    expect(chronoSpecialist.strongestIdx).toBe(3);

    const tightIris = diagnoseOperatorProfile([
      makeRound(0, 180, "±0.60%"),
      makeRound(1, 176, "±1.9°"),
      makeRound(2, 178, "±1.3%"),
      makeRound(3, 162, "±90ms"),
      makeRound(4, 112, "-8.1%"),
    ]);
    expect(tightIris.headline).toBe("Sharp Aim, Tight Iris");

    const wideIris = diagnoseOperatorProfile([
      makeRound(0, 180, "±0.60%"),
      makeRound(1, 176, "±1.9°"),
      makeRound(2, 178, "±1.3%"),
      makeRound(3, 162, "±90ms"),
      makeRound(4, 112, "+8.1%"),
    ]);
    expect(wideIris.headline).toBe("Sharp Aim, Wide Iris");

    const shortBearing = diagnoseOperatorProfile([
      makeRound(0, 185, "±0.45%"),
      makeRound(1, 120, "-7.2°"),
      makeRound(2, 182, "±1.0%"),
      makeRound(3, 160, "±110ms"),
      makeRound(4, 165, "±2.5%"),
    ]);
    expect(shortBearing.headline).toBe("True Plates, Short Sweep");

    const warmUpRun = diagnoseOperatorProfile([
      makeRound(0, 72, "±5.10%"),
      makeRound(1, 88, "±11.4°"),
      makeRound(2, 64, "±9.8%"),
      makeRound(3, 95, "±410ms"),
      makeRound(4, 81, "±10.2%"),
    ]);
    expect(warmUpRun.headline).toBe("Warm-Up Run");
  });

  it("is 100% deterministic and order-independent", () => {
    const ordered = [
      makeRound(0, 184, "±0.50%"),
      makeRound(1, 172, "±2.2°"),
      makeRound(2, 179, "±1.2%"),
      makeRound(3, 168, "±75ms"),
      makeRound(4, 174, "±1.9%"),
    ];
    const shuffled = [ordered[3], ordered[0], ordered[4], ordered[2], ordered[1]];

    expect(diagnoseOperatorProfile(ordered)).toEqual(
      diagnoseOperatorProfile(shuffled),
    );
  });
});

describe("generateBarcodeBars & formatCertificateSerial", () => {
  it("formats daily and practice certificate serials cleanly", () => {
    expect(formatCertificateSerial(1, 894, "k9x4m2p1")).toBe("CAL-001-894-K9X4M2P1");
    expect(formatCertificateSerial(1, 894)).toBe("CAL-001-894-BENCH");
    expect(formatCertificateSerial(14, 45, "  ")).toBe("CAL-014-045-BENCH");
    expect(formatCertificateSerial(1024, 1000, "ab-12")).toBe("CAL-1024-1000-AB12");
  });

  it("generates 34 deterministic, non-overlapping normalized industrial bars", () => {
    const serial = formatCertificateSerial(1, 894, "K9X4M2P1");
    const barsA = generateBarcodeBars(serial);
    const barsB = generateBarcodeBars(serial);
    const barsOther = generateBarcodeBars(formatCertificateSerial(1, 895, "K9X4M2P1"));

    expect(barsA).toHaveLength(34);
    expect(barsA).toEqual(barsB);
    expect(barsA).not.toEqual(barsOther);

    expect(barsA[0].x).toBe(0);
    const last = barsA[barsA.length - 1];
    expect(last.x + last.w).toBeCloseTo(1, 5);

    for (let i = 0; i < barsA.length; i++) {
      expect(barsA[i].x).toBeGreaterThanOrEqual(0);
      expect(barsA[i].w).toBeGreaterThan(0);
      expect(barsA[i].x + barsA[i].w).toBeLessThanOrEqual(1.000001);
      if (i > 0) {
        expect(barsA[i].x).toBeGreaterThan(barsA[i - 1].x + barsA[i - 1].w);
      }
    }
  });
});

describe("computeBellCurveGeometry", () => {
  it("produces 48 smooth Gaussian points and exact marker coordinates on the curve", () => {
    const mid = computeBellCurveGeometry(50);
    expect(mid.curvePoints).toHaveLength(48);
    expect(mid.markerX).toBeCloseTo(0.5, 5);
    expect(mid.markerY).toBeCloseTo(1.0, 5);

    // Curve endpoints & symmetry
    expect(mid.curvePoints[0].x).toBe(0);
    expect(mid.curvePoints[47].x).toBe(1);
    expect(mid.curvePoints[0].y).toBeCloseTo(mid.curvePoints[47].y, 5);
    for (const pt of mid.curvePoints) {
      expect(pt.x).toBeGreaterThanOrEqual(0);
      expect(pt.x).toBeLessThanOrEqual(1);
      expect(pt.y).toBeGreaterThanOrEqual(0);
      expect(pt.y).toBeLessThanOrEqual(1);
    }

    // Strict monotonicity across percentiles and clamping at extremes
    const pcts = [0, 0.1, 10, 25, 50, 75, 90, 99, 99.9, 100];
    const markers = pcts.map((p) => computeBellCurveGeometry(p));
    for (let i = 0; i < markers.length; i++) {
      const m = markers[i];
      expect(m.markerX).toBeGreaterThanOrEqual(0.06);
      expect(m.markerX).toBeLessThanOrEqual(0.94);

      const expectedZ = (m.markerX - 0.5) * 6;
      const expectedY = Math.exp(-0.5 * expectedZ * expectedZ);
      expect(m.markerY).toBeCloseTo(expectedY, 5);

      if (i > 1 && i < markers.length - 1) {
        expect(m.markerX).toBeGreaterThanOrEqual(markers[i - 1].markerX);
      }
    }
    expect(markers[0].markerX).toBe(0.06);
    expect(markers[markers.length - 1].markerX).toBe(0.94);
  });
});

describe("computeRadarPolygon", () => {
  it("computes clockwise 5-axis unit coordinates starting at -90° with 0.14..1.0 radius", () => {
    const radar = computeRadarPolygon([
      makeRound(0, 200, "±0.00%"),
      makeRound(1, 100, "±6.0°"),
      makeRound(2, 0, "±40.0%"),
      makeRound(3, 150, "±120ms"),
      makeRound(4, 200, "±0.0%"),
    ]);

    expect(radar.minRadius).toBe(RADAR_MIN_RADIUS);
    expect(radar.maxRadius).toBe(RADAR_MAX_RADIUS);
    expect(radar.axes).toHaveLength(5);
    expect(radar.vertices).toHaveLength(5);

    // Axis 0: Bisect at top (-90° => x=0, y=-1), score 200 => radius 1.0
    expect(radar.axes[0].id).toBe("bisect");
    expect(radar.axes[0].unitX).toBeCloseTo(0, 5);
    expect(radar.axes[0].unitY).toBeCloseTo(-1, 5);
    expect(radar.axes[0].radius).toBe(1);
    expect(radar.axes[0].x).toBeCloseTo(0, 5);
    expect(radar.axes[0].y).toBeCloseTo(-1, 5);
    expect(radar.axes[0].textAnchor).toBe("middle");

    // Axis 1: Deflection upper-right, score 100 => radius 0.14 + 0.5 * 0.86 = 0.57
    expect(radar.axes[1].id).toBe("deflection");
    expect(radar.axes[1].unitX).toBeGreaterThan(0);
    expect(radar.axes[1].unitY).toBeLessThan(0);
    expect(radar.axes[1].radius).toBeCloseTo(0.57, 5);
    expect(radar.axes[1].textAnchor).toBe("start");

    // Axis 2: Fulcrum lower-right, score 0 => anchored on inner hub r = 0.14
    expect(radar.axes[2].id).toBe("fulcrum");
    expect(radar.axes[2].unitX).toBeGreaterThan(0);
    expect(radar.axes[2].unitY).toBeGreaterThan(0);
    expect(radar.axes[2].radius).toBe(0.14);
    expect(radar.axes[2].textAnchor).toBe("start");

    // Axis 3: Chrono lower-left
    expect(radar.axes[3].id).toBe("chrono");
    expect(radar.axes[3].unitX).toBeLessThan(0);
    expect(radar.axes[3].unitY).toBeGreaterThan(0);
    expect(radar.axes[3].textAnchor).toBe("end");

    // Axis 4: Aperture upper-left
    expect(radar.axes[4].id).toBe("aperture");
    expect(radar.axes[4].unitX).toBeLessThan(0);
    expect(radar.axes[4].unitY).toBeLessThan(0);
    expect(radar.axes[4].textAnchor).toBe("end");

    // All unit vectors have norm 1, label anchors sit at RADAR_LABEL_RADIUS
    for (let i = 0; i < 5; i++) {
      const a = radar.axes[i];
      expect(Math.hypot(a.unitX, a.unitY)).toBeCloseTo(1, 5);
      expect(Math.hypot(a.labelX, a.labelY)).toBeCloseTo(RADAR_LABEL_RADIUS, 4);
      expect(radar.vertices[i]).toEqual({ x: a.x, y: a.y });
    }
  });

  it("is order-independent for shuffled round summaries", () => {
    const a = computeRadarPolygon([
      makeRound(4, 190, "±0.5%"),
      makeRound(1, 140, "±3.0°"),
      makeRound(0, 175, "±0.8%"),
      makeRound(3, 120, "±220ms"),
      makeRound(2, 160, "±2.1%"),
    ]);
    const b = computeRadarPolygon([
      makeRound(0, 175, "±0.8%"),
      makeRound(1, 140, "±3.0°"),
      makeRound(2, 160, "±2.1%"),
      makeRound(3, 120, "±220ms"),
      makeRound(4, 190, "±0.5%"),
    ]);
    expect(a).toEqual(b);
  });
});
