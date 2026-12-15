/**
 * Computational geometry core for CALIBRATE:
 * - Star-convex 8-vertex polygon generator (Round 1: Bisect)
 * - Sutherland-Hodgman half-plane polygon clipping & Shoelace area
 * - Exact binary-search 50/50 true bisector solver
 * - Asymmetric compound machinist plate generator (Round 3: Fulcrum)
 * - Exact area-weighted polygon centroid & rotation-invariant characteristic diameter
 */

import type {
  BisectGhost,
  BisectTrueBisector,
  FulcrumGhost,
  FulcrumVariant,
  LineSegment,
  Point,
} from "./protocol";
import type { SeededRng } from "./prng";

export interface PolygonBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
}

export interface BisectCutEvaluation {
  leftArea: number;
  rightArea: number;
  totalArea: number;
  leftPct: number;
  rightPct: number;
  errorPct: number;
  ghost: BisectGhost;
  leftPoly: Point[];
  rightPoly: Point[];
  intersects: boolean;
  valid: boolean;
}

export interface FulcrumPlate {
  polygon: Point[];
  centroid: Point;
  dChar: number;
  area: number;
  variant: FulcrumVariant;
}

export interface FulcrumPinEvaluation {
  errorPct: number;
  distance: number;
  tipVector: Point;
  isLevel: boolean;
  ghost: FulcrumGhost;
}

const EPS = 1e-12;

/**
 * Signed area of a simple polygon via the Shoelace formula.
 * Positive for counter-clockwise (CCW) winding, negative for clockwise (CW).
 */
export function signedPolygonArea(poly: readonly Point[]): number {
  const n = poly.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return 0.5 * sum;
}

/**
 * Unsigned area of a simple polygon via the Shoelace formula.
 */
export function polygonArea(poly: readonly Point[]): number {
  return Math.abs(signedPolygonArea(poly));
}

/**
 * Exact area-weighted centroid of a simple polygon.
 */
export function polygonCentroid(poly: readonly Point[]): Point {
  const n = poly.length;
  if (n === 0) return { x: 0, y: 0 };
  if (n < 3) {
    let sx = 0;
    let sy = 0;
    for (const p of poly) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / n, y: sy / n };
  }

  let twiceArea = 0;
  let cxSum = 0;
  let cySum = 0;

  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const cross = a.x * b.y - b.x * a.y;
    twiceArea += cross;
    cxSum += (a.x + b.x) * cross;
    cySum += (a.y + b.y) * cross;
  }

  if (Math.abs(twiceArea) < EPS) {
    let sx = 0;
    let sy = 0;
    for (const p of poly) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / n, y: sy / n };
  }

  const denom = 3 * twiceArea; // 6 * A = 6 * (0.5 * twiceArea) = 3 * twiceArea
  return {
    x: cxSum / denom,
    y: cySum / denom,
  };
}

/**
 * Axis-aligned bounding box of a polygon.
 */
export function polygonBounds(poly: readonly Point[]): PolygonBounds {
  if (poly.length === 0) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0, width: 0, height: 0, centerX: 0, centerY: 0 };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    centerX: 0.5 * (minX + maxX),
    centerY: 0.5 * (minY + maxY),
  };
}

/**
 * Exact polygon diameter (maximum pairwise vertex distance).
 * Strictly invariant under translation, rotation, and reflection — used as D_char in Round 3.
 */
export function polygonDiameter(poly: readonly Point[]): number {
  const n = poly.length;
  let maxDistSq = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    for (let j = i + 1; j < n; j++) {
      const b = poly[j];
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      const dSq = dx * dx + dy * dy;
      if (dSq > maxDistSq) maxDistSq = dSq;
    }
  }
  return Math.sqrt(maxDistSq);
}

/**
 * Maximum Euclidean distance of any vertex from the given center (default origin).
 */
export function polygonBoundingRadius(poly: readonly Point[], center: Point = { x: 0, y: 0 }): number {
  let maxR = 0;
  for (const p of poly) {
    const r = Math.hypot(p.x - center.x, p.y - center.y);
    if (r > maxR) maxR = r;
  }
  return maxR;
}

/**
 * Ensure counter-clockwise (CCW) vertex winding so signedPolygonArea > 0.
 */
export function ensureCCW(poly: readonly Point[]): Point[] {
  if (signedPolygonArea(poly) < 0) {
    return [...poly].reverse();
  }
  return poly.map((p) => ({ x: p.x, y: p.y }));
}

function segmentsProperlyIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const orient = (p: Point, q: Point, r: Point): number =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);

  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);

  if (((o1 > EPS && o2 < -EPS) || (o1 < -EPS && o2 > EPS)) &&
      ((o3 > EPS && o4 < -EPS) || (o3 < -EPS && o4 > EPS))) {
    return true;
  }
  return false;
}

/**
 * Returns true if the polygon has >= 3 vertices, positive area, and no self-intersecting edges.
 */
export function isSimplePolygon(poly: readonly Point[]): boolean {
  const n = poly.length;
  if (n < 3 || polygonArea(poly) <= EPS) return false;
  for (let i = 0; i < n; i++) {
    const a1 = poly[i];
    const a2 = poly[(i + 1) % n];
    if (Math.hypot(a2.x - a1.x, a2.y - a1.y) <= EPS) return false;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // adjacent wraparound edge
      const b1 = poly[j];
      const b2 = poly[(j + 1) % n];
      if (segmentsProperlyIntersect(a1, a2, b1, b2)) return false;
    }
  }
  return true;
}

/**
 * Center polygon by its bounding box and scale uniformly so its max vertex radius equals targetRadius.
 */
export function normalizePolygon(poly: readonly Point[], targetRadius = 1.0): Point[] {
  const bounds = polygonBounds(poly);
  const centered = poly.map((p) => ({
    x: p.x - bounds.centerX,
    y: p.y - bounds.centerY,
  }));
  const maxR = polygonBoundingRadius(centered);
  if (maxR <= EPS) return centered;
  const scale = targetRadius / maxR;
  return centered.map((p) => ({
    x: p.x * scale,
    y: p.y * scale,
  }));
}

/**
 * Rotate polygon around the origin by angleRad.
 */
export function rotatePolygon(poly: readonly Point[], angleRad: number): Point[] {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  return poly.map((p) => ({
    x: p.x * cos - p.y * sin,
    y: p.x * sin + p.y * cos,
  }));
}

function dedupePolygon(poly: Point[]): Point[] {
  if (poly.length === 0) return [];
  const out: Point[] = [];
  for (const p of poly) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-11) {
      out.push(p);
    }
  }
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-11) {
      out.pop();
    }
  }
  return out.length >= 3 ? out : [];
}

/**
 * Sutherland-Hodgman polygon clipping against one half-plane of directed line (p1 -> p2).
 * keepLeft = true retains cross((p2 - p1), (q - p1)) >= 0.
 * keepLeft = false retains cross((p2 - p1), (q - p1)) <= 0.
 * For any simple polygon (convex or non-convex), the signed Shoelace areas of left and right
 * halves sum strictly to the original polygon's area to floating-point precision.
 */
export function clipPolygonHalfPlane(
  poly: readonly Point[],
  p1: Point,
  p2: Point,
  keepLeft: boolean,
): Point[] {
  const n = poly.length;
  if (n < 3) return [];

  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len <= EPS) return [];

  // Normalize line vector so signed distance is in true spatial units
  const ux = dx / len;
  const uy = dy / len;
  const sign = keepLeft ? 1 : -1;

  const sideOf = (q: Point): number => sign * (ux * (q.y - p1.y) - uy * (q.x - p1.x));

  const output: Point[] = [];

  for (let i = 0; i < n; i++) {
    const curr = poly[i];
    const next = poly[(i + 1) % n];
    const currSide = sideOf(curr);
    const nextSide = sideOf(next);
    const currIn = currSide >= 0;
    const nextIn = nextSide >= 0;

    if (currIn) {
      output.push({ x: curr.x, y: curr.y });
    }

    if (currIn !== nextIn) {
      const denom = currSide - nextSide;
      if (Math.abs(denom) > 0) {
        const t = Math.max(0, Math.min(1, currSide / denom));
        output.push({
          x: curr.x + t * (next.x - curr.x),
          y: curr.y + t * (next.y - curr.y),
        });
      }
    }
  }

  return dedupePolygon(output);
}

/**
 * Convert two points (p1, p2) into canonical undirected line form [thetaRad, signedOffset],
 * where thetaRad is in [0, Math.PI) and signedOffset = p1 · (-sin(theta), cos(theta)).
 */
export function canonicalLineFromPoints(p1: Point, p2: Point): BisectGhost {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  let theta = Math.atan2(dy, dx);
  if (theta < 0) theta += Math.PI;
  if (theta >= Math.PI - 1e-12) theta = 0;

  const nx = -Math.sin(theta);
  const ny = Math.cos(theta);
  const signedOffset = p1.x * nx + p1.y * ny;
  return [theta, signedOffset];
}

/**
 * Reconstruct a line segment from canonical [thetaRad, signedOffset] for rendering or clipping.
 */
export function lineFromAngleOffset(
  thetaRad: number,
  signedOffset: number,
  halfLength = 2.0,
): LineSegment {
  const ux = Math.cos(thetaRad);
  const uy = Math.sin(thetaRad);
  const nx = -uy;
  const ny = ux;
  const cx = nx * signedOffset;
  const cy = ny * signedOffset;
  return {
    p1: { x: cx - ux * halfLength, y: cy - uy * halfLength },
    p2: { x: cx + ux * halfLength, y: cy + uy * halfLength },
  };
}

/**
 * Evaluate a Bisect cut across a polygon using Sutherland-Hodgman + Shoelace.
 */
export function evaluateBisectCut(
  polygon: readonly Point[],
  p1: Point,
  p2: Point,
): BisectCutEvaluation {
  const totalArea = polygonArea(polygon);
  const validPoints =
    Number.isFinite(p1.x) &&
    Number.isFinite(p1.y) &&
    Number.isFinite(p2.x) &&
    Number.isFinite(p2.y) &&
    Math.hypot(p2.x - p1.x, p2.y - p1.y) >= 1e-5 &&
    totalArea > EPS;

  if (!validPoints) {
    return {
      leftArea: 0,
      rightArea: 0,
      totalArea,
      leftPct: 0,
      rightPct: 0,
      errorPct: 50,
      ghost: [0, 0],
      leftPoly: [],
      rightPoly: [],
      intersects: false,
      valid: false,
    };
  }

  const leftPoly = clipPolygonHalfPlane(polygon, p1, p2, true);
  const rightPoly = clipPolygonHalfPlane(polygon, p1, p2, false);
  const leftArea = polygonArea(leftPoly);
  const rightArea = polygonArea(rightPoly);
  const leftPct = (leftArea / totalArea) * 100;
  const rightPct = (rightArea / totalArea) * 100;
  const minFrac = Math.min(leftArea, rightArea) / totalArea;
  const errorPct = Math.abs(minFrac - 0.5) * 100;
  const ghost = canonicalLineFromPoints(p1, p2);
  const intersects = leftArea > 1e-9 && rightArea > 1e-9;

  return {
    leftArea,
    rightArea,
    totalArea,
    leftPct,
    rightPct,
    errorPct,
    ghost,
    leftPoly,
    rightPoly,
    intersects,
    valid: true,
  };
}

/**
 * Find the exact 50/50 area bisector of a polygon at a given angle thetaRad via binary search.
 * Left area is strictly monotonic with respect to signedOffset along normal (-sin(theta), cos(theta)).
 */
export function findTrueBisector(
  polygon: readonly Point[],
  thetaRad = 0,
): BisectTrueBisector & { leftArea: number; rightArea: number } {
  let normTheta = ((thetaRad % Math.PI) + Math.PI) % Math.PI;
  if (normTheta >= Math.PI - 1e-12) normTheta = 0;

  const nx = -Math.sin(normTheta);
  const ny = Math.cos(normTheta);

  let minOff = Infinity;
  let maxOff = -Infinity;
  for (const p of polygon) {
    const proj = p.x * nx + p.y * ny;
    if (proj < minOff) minOff = proj;
    if (proj > maxOff) maxOff = proj;
  }

  const totalArea = polygonArea(polygon);
  const halfArea = 0.5 * totalArea;

  let lo = minOff;
  let hi = maxOff;
  for (let iter = 0; iter < 56; iter++) {
    const mid = 0.5 * (lo + hi);
    const seg = lineFromAngleOffset(normTheta, mid, 3.0);
    const leftArea = polygonArea(clipPolygonHalfPlane(polygon, seg.p1, seg.p2, true));
    // As offset increases, leftArea decreases from totalArea to 0
    if (leftArea > halfArea) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const signedOffset = 0.5 * (lo + hi);
  const line = lineFromAngleOffset(normTheta, signedOffset, 1.4);
  const leftArea = polygonArea(clipPolygonHalfPlane(polygon, line.p1, line.p2, true));
  const rightArea = polygonArea(clipPolygonHalfPlane(polygon, line.p1, line.p2, false));

  return {
    thetaRad: normTheta,
    signedOffset,
    line,
    leftArea,
    rightArea,
  };
}

/**
 * Generate a deterministic, visually interesting 8-vertex star-convex irregular polygon
 * normalized to unit bounding radius (1.0) and guaranteed simple & CCW.
 */
export function generateBisectPolygon(rng: SeededRng): Point[] {
  const N = 8;
  const baseAngle = rng.nextRange(0, Math.PI * 2);

  // Jittered angular weights ensuring minimum sector gap >= 0.36 rad
  const weights: number[] = [];
  let weightSum = 0;
  for (let i = 0; i < N; i++) {
    const w = rng.nextRange(0.62, 1.38);
    weights.push(w);
    weightSum += w;
  }

  const angles: number[] = [];
  let acc = baseAngle;
  for (let i = 0; i < N; i++) {
    angles.push(acc);
    acc += (weights[i] / weightSum) * Math.PI * 2;
  }

  // Assign varied radii with clear lobes and recesses for engaging asymmetry
  const radii: number[] = new Array<number>(N);
  const recessA = rng.nextInt(0, N - 1);
  const recessB = (recessA + rng.nextInt(2, 4)) % N;
  const lobeA = (recessA + 1) % N;
  const lobeB = (recessB + 1) % N;

  for (let i = 0; i < N; i++) {
    if (i === recessA || i === recessB) {
      radii[i] = rng.nextRange(0.42, 0.56);
    } else if (i === lobeA || i === lobeB) {
      radii[i] = rng.nextRange(0.86, 1.0);
    } else {
      radii[i] = rng.nextRange(0.62, 0.88);
    }
  }

  const raw: Point[] = [];
  for (let i = 0; i < N; i++) {
    raw.push({
      x: Math.cos(angles[i]) * radii[i],
      y: Math.sin(angles[i]) * radii[i],
    });
  }

  return ensureCCW(normalizePolygon(raw, 1.0));
}

function buildLPlate(rng: SeededRng): Point[] {
  const w = rng.nextRange(1.05, 1.48);
  const h = rng.nextRange(0.95, 1.42);
  const tV = rng.nextRange(0.27, 0.42) * w;
  const tH = rng.nextRange(0.25, 0.40) * h;
  const chamfer = rng.nextRange(0.08, 0.16) * Math.min(tV, tH);

  return [
    { x: chamfer, y: 0 },
    { x: w, y: 0 },
    { x: w, y: tH },
    { x: tV, y: tH },
    { x: tV, y: h },
    { x: 0, y: h },
    { x: 0, y: chamfer },
  ];
}

function buildNotchedTrapezoid(rng: SeededRng): Point[] {
  const w = rng.nextRange(1.38, 1.72);
  const h = rng.nextRange(0.92, 1.18);
  const xTopL = rng.nextRange(0.06, 0.16) * w;
  const xNotchL = rng.nextRange(0.38, 0.48) * w;
  const xNotchR = rng.nextRange(0.56, 0.68) * w;
  const hTip = rng.nextRange(0.20, 0.32) * h;
  const hNotch = hTip + rng.nextRange(0.10, 0.20) * h;

  return [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: hTip },
    { x: xNotchR, y: hNotch },
    { x: xNotchL, y: hNotch },
    { x: xNotchL, y: h },
    { x: xTopL, y: h },
  ];
}

function buildWeightedFlange(rng: SeededRng): Point[] {
  const wHead = rng.nextRange(0.46, 0.62);
  const hHead = rng.nextRange(0.86, 1.12);
  const wTotal = rng.nextRange(1.36, 1.66);
  const wLugStart = wTotal - rng.nextRange(0.20, 0.30);
  const yStemBot = rng.nextRange(0.12, 0.26) * hHead;
  const yStemTop = yStemBot + rng.nextRange(0.24, 0.33) * hHead;
  const yLugTop = yStemTop + rng.nextRange(0.14, 0.22) * hHead;

  return [
    { x: 0, y: 0 },
    { x: wHead, y: 0 },
    { x: wHead, y: yStemBot },
    { x: wTotal, y: yStemBot },
    { x: wTotal, y: yLugTop },
    { x: wLugStart, y: yLugTop },
    { x: wLugStart, y: yStemTop },
    { x: wHead, y: yStemTop },
    { x: wHead, y: hHead },
    { x: 0, y: hHead },
  ];
}

const FULCRUM_VARIANTS: readonly FulcrumVariant[] = [
  "l-plate",
  "notched-trapezoid",
  "weighted-flange",
];

/**
 * Generate a deterministic asymmetric compound machinist plate for Round 3 (Fulcrum).
 * Centered by bounding box (NOT centroid!) so the true center of mass is genuinely non-obvious.
 */
export function generateFulcrumPlate(
  rng: SeededRng,
  forcedVariant?: FulcrumVariant,
): FulcrumPlate {
  const variant = forcedVariant ?? rng.pick(FULCRUM_VARIANTS);
  let poly: Point[];
  if (variant === "l-plate") {
    poly = buildLPlate(rng);
  } else if (variant === "notched-trapezoid") {
    poly = buildNotchedTrapezoid(rng);
  } else {
    poly = buildWeightedFlange(rng);
  }

  // Random mirror across X axis
  if (rng.nextBool()) {
    poly = poly.map((p) => ({ x: -p.x, y: p.y }));
  }

  // Normalize in local frame FIRST so bounding-box centering is rotation-invariant
  // and the asymmetric centroid stays genuinely displaced from the canvas center at all angles.
  poly = ensureCCW(normalizePolygon(poly, 0.90));

  // Random continuous rotation preserves both max radius (0.90) and centroid offset
  const rotation = rng.nextRange(0, Math.PI * 2);
  poly = rotatePolygon(poly, rotation);

  const centroid = polygonCentroid(poly);
  const dChar = polygonDiameter(poly);
  const area = polygonArea(poly);

  return {
    polygon: poly,
    centroid,
    dChar,
    area,
    variant,
  };
}

/**
 * Evaluate a Fulcrum pin placement against the exact area-weighted centroid.
 * tipVector = (centroid - pin) indicates direction & magnitude of plate tilt.
 * Plate settles level if errorPct <= 1.5%.
 */
export function evaluateFulcrumPin(
  _polygon: readonly Point[],
  centroid: Point,
  dChar: number,
  pin: Point,
): FulcrumPinEvaluation {
  const tipVector: Point = {
    x: centroid.x - pin.x,
    y: centroid.y - pin.y,
  };
  const distance = Math.hypot(tipVector.x, tipVector.y);
  const errorPct = dChar > EPS ? (distance / dChar) * 100 : 100;
  const isLevel = errorPct <= 1.5;

  return {
    errorPct,
    distance,
    tipVector,
    isLevel,
    ghost: [pin.x, pin.y],
  };
}
