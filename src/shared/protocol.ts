/**
 * Shared strict TypeScript protocol definitions for CALIBRATE.
 * Used identically across Client, Cloudflare Worker, and Durable Object.
 */

export type RoundIndex = 0 | 1 | 2 | 3 | 4;

export type RoundId = "bisect" | "deflection" | "fulcrum" | "chrono" | "aperture";

export type ChallengeMode = "daily" | "practice";

export interface Point {
  x: number;
  y: number;
}

export interface LineSegment {
  p1: Point;
  p2: Point;
}

export type FulcrumVariant = "l-plate" | "notched-trapezoid" | "weighted-flange";

// --- Round Specifications ---

export interface BisectTrueBisector {
  thetaRad: number;
  signedOffset: number;
  line: LineSegment;
}

export interface BisectRoundSpec {
  roundIdx: 0;
  id: "bisect";
  name: "Bisect";
  prompt: string;
  polygon: Point[];
  totalArea: number;
  centroid: Point;
  defaultBisector: BisectTrueBisector;
}

export interface DeflectionRoundSpec {
  roundIdx: 1;
  id: "deflection";
  name: "Deflection";
  prompt: string;
  targetDeg: number;
}

export interface FulcrumRoundSpec {
  roundIdx: 2;
  id: "fulcrum";
  name: "Fulcrum";
  prompt: string;
  polygon: Point[];
  centroid: Point;
  dChar: number;
  area: number;
  variant: FulcrumVariant;
}

export interface ChronoRoundSpec {
  roundIdx: 3;
  id: "chrono";
  name: "Chrono";
  prompt: string;
  targetMs: number;
  cadenceWindowMs: number;
}

export interface ApertureRoundSpec {
  roundIdx: 4;
  id: "aperture";
  name: "Aperture";
  prompt: string;
  targetRadiusNorm: number;
  previewFrameScale: number;
  inputFrameScale: number;
  flashMs: number;
}

export type AnyRoundSpec =
  | BisectRoundSpec
  | DeflectionRoundSpec
  | FulcrumRoundSpec
  | ChronoRoundSpec
  | ApertureRoundSpec;

export interface ChallengeSpec {
  seedKey: string;
  mode: ChallengeMode;
  dateUTC: string;
  dayNumber: number;
  rounds: [
    BisectRoundSpec,
    DeflectionRoundSpec,
    FulcrumRoundSpec,
    ChronoRoundSpec,
    ApertureRoundSpec,
  ];
}

// --- Raw Player Inputs (Never scores!) ---

export interface BisectRawInput {
  p1: Point;
  p2: Point;
}

export interface DeflectionRawInput {
  angleDeg: number;
}

export interface FulcrumRawInput {
  x: number;
  y: number;
}

export interface ChronoRawInput {
  durationMs: number;
}

export interface ApertureRawInput {
  radiusNorm: number;
}

export type RawInputByRound = {
  0: BisectRawInput;
  1: DeflectionRawInput;
  2: FulcrumRawInput;
  3: ChronoRawInput;
  4: ApertureRawInput;
};

export type AnyRawRoundInput =
  | BisectRawInput
  | DeflectionRawInput
  | FulcrumRawInput
  | ChronoRawInput
  | ApertureRawInput;

// --- Compact Ghost Tuples (Blueprint Section 3) ---

/** [thetaRad, signedOffset] */
export type BisectGhost = [number, number];
/** [thetaDeg] */
export type DeflectionGhost = [number];
/** [x, y] */
export type FulcrumGhost = [number, number];
/** [durationMs] */
export type ChronoGhost = [number];
/** [radiusNorm] */
export type ApertureGhost = [number];

export type GhostByRound = {
  0: BisectGhost;
  1: DeflectionGhost;
  2: FulcrumGhost;
  3: ChronoGhost;
  4: ApertureGhost;
};

export type GhostTuple =
  | BisectGhost
  | DeflectionGhost
  | FulcrumGhost
  | ChronoGhost
  | ApertureGhost;

export interface GhostSample<G extends GhostTuple = GhostTuple> {
  ghost: G;
  score: number;
  errorVal: number;
  country?: string;
  synthetic?: boolean;
}

// --- Round Evaluation Details ---

export interface BisectResultDetails {
  kind: "bisect";
  leftArea: number;
  rightArea: number;
  totalArea: number;
  leftPct: number;
  rightPct: number;
  p1: Point;
  p2: Point;
  trueBisector: BisectTrueBisector;
}

export interface DeflectionResultDetails {
  kind: "deflection";
  actualDeg: number;
  targetDeg: number;
  signedDeltaDeg: number;
}

export interface FulcrumResultDetails {
  kind: "fulcrum";
  pin: Point;
  centroid: Point;
  distance: number;
  dChar: number;
  tipVector: Point;
  isLevel: boolean;
}

export interface ChronoResultDetails {
  kind: "chrono";
  actualMs: number;
  targetMs: number;
  signedDeltaMs: number;
}

export interface ApertureResultDetails {
  kind: "aperture";
  actualRadiusNorm: number;
  targetRadiusNorm: number;
  signedDeltaPct: number;
}

export type RoundResultDetails =
  | BisectResultDetails
  | DeflectionResultDetails
  | FulcrumResultDetails
  | ChronoResultDetails
  | ApertureResultDetails;

export interface EvaluatedRoundResult {
  roundIdx: RoundIndex;
  score: number;
  errorVal: number;
  errorDisplay: string;
  ghost: GhostTuple;
  details: RoundResultDetails;
}

export interface CompletedRoundSummary {
  roundIdx: RoundIndex;
  score: number;
  errorVal: number;
  errorDisplay: string;
  ghost: GhostTuple;
  details: RoundResultDetails;
}

export interface RoundRevealPayload extends EvaluatedRoundResult {
  percentile: number;
  ghosts: GhostSample[];
  realCount: number;
  totalCount: number;
  alreadySubmitted?: boolean;
}

export interface CompletedRunSummary {
  dateUTC: string;
  dayNumber: number;
  totalScore: number;
  scores: [number, number, number, number, number];
  percentile: number;
  rounds: CompletedRoundSummary[];
  shareId?: string;
  shareUrl?: string;
  country?: string;
  createdAt: number;
}

// --- REST API Contracts ---

export interface ApiStateResponse {
  dateUTC: string;
  dayNumber: number;
  clientId: string;
  activeCount: number;
  todayPlays: number;
  completedRounds: Partial<Record<RoundIndex, RoundRevealPayload>>;
  completedRun: CompletedRunSummary | null;
  colo: string;
  country: string;
  serverTimeMs: number;
}

export interface ApiRoundStartRequest {
  roundIdx: RoundIndex;
  dateUTC?: string;
}

export interface ApiRoundStartResponse {
  ok: true;
  roundIdx: RoundIndex;
  startedAt: number;
}

export interface ApiRoundSubmitRequest {
  roundIdx: RoundIndex;
  input: AnyRawRoundInput;
  dateUTC?: string;
}

export interface ApiRoundSubmitResponse extends RoundRevealPayload {
  dateUTC: string;
  dayNumber: number;
  colo: string;
  serverTimeMs: number;
}

export interface ApiCompleteRequest {
  dateUTC?: string;
}

export interface ApiCompleteResponse {
  shareId: string;
  shareUrl: string;
  dateUTC: string;
  dayNumber: number;
  totalScore: number;
  scores: [number, number, number, number, number];
  percentile: number;
  rounds: CompletedRoundSummary[];
  colo: string;
}

export interface ApiTelemetryResponse {
  colo: string;
  country: string;
  serverTimeMs: number;
  dateUTC: string;
  dayNumber: number;
  activeCount: number;
  todayPlays: number;
  completedRunsCount: number;
  archiveTotalPlays: number;
  archiveDaysCount: number;
}

export interface ShareSlipRecord {
  shareId: string;
  dateUTC: string;
  dayNumber: number;
  totalScore: number;
  percentile: number;
  rounds: CompletedRoundSummary[];
  country: string | null;
  createdAt: number;
}

export interface ApiErrorResponse {
  error: string;
  code?: string;
}

// --- WebSocket Protocol ---

export interface WsInitMessage {
  type: "init";
  activeCount: number;
  todayPlays: number;
  dateUTC: string;
}

export interface WsPresenceMessage {
  type: "presence";
  activeCount: number;
}

export interface WsPulseMessage {
  type: "pulse";
  roundIdx: RoundIndex;
  country: string;
  activeCount: number;
  timestamp: number;
}

export type WsServerMessage = WsInitMessage | WsPresenceMessage | WsPulseMessage;
