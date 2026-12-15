/**
 * SQLite-backed Durable Object coordinating one UTC day of CALIBRATE.
 * Sharded by date via env.DAILY_DO.getByName("day:YYYY-MM-DD").
 *
 * Responsibilities:
 * - Embedded SQLite storage for per-round ghosts, completed runs, and Chrono start timestamps.
 * - Authoritative server-side geometry evaluation via src/shared/* (never trusts client scores).
 * - Stratified sampling of up to 150 real ghosts + deterministic cold-start baseline cushion (< 12 plays).
 * - Exact O(log N) percentile computation in SQLite + baseline blending.
 * - WebSocket Hibernation API for live operator presence and lock-in pulse broadcasts.
 */

import { DurableObject } from "cloudflare:workers";
import {
  COLD_START_THRESHOLD,
  evaluateRound,
  formatRoundError,
  generateBaselineGhosts,
  generateBaselineTotalScores,
  generateChallenge,
  getDailySeedKey,
  getDayNumber,
  getTodayUTC,
  isValidRoundIndex,
  lineFromAngleOffset,
  ValidationError,
} from "../shared";
import type {
  ChallengeSpec,
  CompletedRoundSummary,
  CompletedRunSummary,
  GhostSample,
  GhostTuple,
  RoundIndex,
  RoundResultDetails,
  RoundRevealPayload,
  WsInitMessage,
  WsPresenceMessage,
  WsPulseMessage,
  WsServerMessage,
} from "../shared";

const MAX_REAL_GHOSTS = 150;
const CANONICAL_ORIGIN = "https://parsahp.cv";

interface WsAttachment {
  country: string;
  connectedAt: number;
}

type CountRow = {
  cnt: number;
};

type PercentileRow = {
  total: number;
  below: number;
  equal: number;
};

type RoundGhostRow = {
  round_idx: number;
  score: number;
  error_val: number;
  ghost_json: string;
  country: string | null;
};

type SampledGhostRow = {
  ghost_json: string;
  score: number;
  error_val: number;
  country: string | null;
};

type RoundDetailRow = {
  details_json: string;
  error_display: string;
};

type RoundStartRow = {
  started_at: number;
};

type CompletedRunRow = {
  total_score: number;
  scores_json: string;
  country: string | null;
  created_at: number;
};

type RunShareRow = {
  share_id: string;
};

export interface DailyStateResult {
  activeCount: number;
  todayPlays: number;
  completedRounds: Partial<Record<RoundIndex, RoundRevealPayload>>;
  completedRun: CompletedRunSummary | null;
}

export interface MarkRoundStartResult {
  ok: true;
  roundIdx: RoundIndex;
  startedAt: number;
}

export type SubmitRoundResult =
  | { ok: true; payload: RoundRevealPayload }
  | { ok: false; status: number; error: string; code: string };

export type CompleteRunResult =
  | { ok: true; summary: CompletedRunSummary; alreadyCompleted: boolean }
  | { ok: false; status: number; error: string; code: string };

export interface TelemetryStatsResult {
  activeCount: number;
  todayPlays: number;
  completedRunsCount: number;
}

function sanitizeCountry(country: string | null | undefined): string {
  if (!country) return "XX";
  const cleaned = country.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(cleaned) ? cleaned : "XX";
}

function computeBlendedPercentile(
  score: number,
  realTotal: number,
  realBelow: number,
  realEqual: number,
  baselineScores: readonly number[],
): number {
  let below = realBelow;
  let equal = realEqual;
  for (const s of baselineScores) {
    if (s < score) below++;
    else if (s === score) equal++;
  }
  const total = realTotal + baselineScores.length;
  if (total <= 0) return 50.0;
  const pct = ((below + 0.5 * equal) / total) * 100;
  return Number(Math.max(0.1, Math.min(99.9, pct)).toFixed(1));
}

function parseGhostTuple(ghostJson: string): GhostTuple | null {
  try {
    const parsed: unknown = JSON.parse(ghostJson);
    if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 2) {
      return null;
    }
    if (!parsed.every((v): v is number => typeof v === "number" && Number.isFinite(v))) {
      return null;
    }
    return parsed.length === 1 ? [parsed[0]] : [parsed[0], parsed[1]];
  } catch {
    return null;
  }
}

function reconstructDetailsFromGhost(
  spec: ChallengeSpec,
  roundIdx: RoundIndex,
  ghost: GhostTuple,
  fallbackErrorVal: number,
): { details: RoundResultDetails; errorDisplay: string } {
  try {
    let rawInput: unknown;
    switch (roundIdx) {
      case 0: {
        const thetaRad = ghost[0];
        const signedOffset = ghost.length === 2 ? ghost[1] : 0;
        const seg = lineFromAngleOffset(thetaRad, signedOffset, 1.8);
        rawInput = { p1: seg.p1, p2: seg.p2 };
        break;
      }
      case 1:
        rawInput = { angleDeg: ghost[0] };
        break;
      case 2:
        rawInput = { x: ghost[0], y: ghost.length === 2 ? ghost[1] : 0 };
        break;
      case 3:
        rawInput = { durationMs: ghost[0] };
        break;
      case 4:
        rawInput = { radiusNorm: ghost[0] };
        break;
    }
    const evaluated = evaluateRound(spec, roundIdx, rawInput);
    return {
      details: evaluated.details,
      errorDisplay: evaluated.errorDisplay,
    };
  } catch {
    // Graceful fallback if stored ghost cannot be re-evaluated directly
    switch (roundIdx) {
      case 0:
        return {
          details: {
            kind: "bisect",
            leftArea: spec.rounds[0].totalArea / 2,
            rightArea: spec.rounds[0].totalArea / 2,
            totalArea: spec.rounds[0].totalArea,
            leftPct: 50,
            rightPct: 50,
            p1: spec.rounds[0].defaultBisector.line.p1,
            p2: spec.rounds[0].defaultBisector.line.p2,
            trueBisector: spec.rounds[0].defaultBisector,
          },
          errorDisplay: formatRoundError(0, fallbackErrorVal),
        };
      case 1:
        return {
          details: {
            kind: "deflection",
            actualDeg: ghost[0],
            targetDeg: spec.rounds[1].targetDeg,
            signedDeltaDeg: 0,
          },
          errorDisplay: formatRoundError(1, fallbackErrorVal),
        };
      case 2:
        return {
          details: {
            kind: "fulcrum",
            pin: { x: ghost[0], y: ghost.length === 2 ? ghost[1] : 0 },
            centroid: spec.rounds[2].centroid,
            distance: 0,
            dChar: spec.rounds[2].dChar,
            tipVector: { x: 0, y: 0 },
            isLevel: fallbackErrorVal <= 1.5,
          },
          errorDisplay: formatRoundError(2, fallbackErrorVal),
        };
      case 3: {
        const actualMs = Math.round(ghost[0]);
        const signedDeltaMs = actualMs - spec.rounds[3].targetMs;
        return {
          details: {
            kind: "chrono",
            actualMs,
            targetMs: spec.rounds[3].targetMs,
            signedDeltaMs,
          },
          errorDisplay: formatRoundError(3, fallbackErrorVal, signedDeltaMs),
        };
      }
      case 4:
        return {
          details: {
            kind: "aperture",
            actualRadiusNorm: ghost[0],
            targetRadiusNorm: spec.rounds[4].targetRadiusNorm,
            signedDeltaPct: 0,
          },
          errorDisplay: formatRoundError(4, fallbackErrorVal),
        };
    }
  }
}

export class DailyChallengeDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS round_ghosts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          round_idx INTEGER NOT NULL,
          session_hash TEXT NOT NULL,
          score INTEGER NOT NULL,
          error_val REAL NOT NULL,
          ghost_json TEXT NOT NULL,
          country TEXT,
          created_at INTEGER NOT NULL,
          UNIQUE(round_idx, session_hash)
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_round_score ON round_ghosts(round_idx, score)
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS completed_runs (
          session_hash TEXT PRIMARY KEY,
          total_score INTEGER NOT NULL,
          scores_json TEXT NOT NULL,
          country TEXT,
          created_at INTEGER NOT NULL
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS round_starts (
          session_hash TEXT NOT NULL,
          round_idx INTEGER NOT NULL,
          started_at INTEGER NOT NULL,
          PRIMARY KEY (session_hash, round_idx)
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS round_details (
          round_idx INTEGER NOT NULL,
          session_hash TEXT NOT NULL,
          details_json TEXT NOT NULL,
          error_display TEXT NOT NULL,
          PRIMARY KEY (round_idx, session_hash)
        )
      `);
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS run_shares (
          session_hash TEXT PRIMARY KEY,
          share_id TEXT NOT NULL
        )
      `);
    });
  }

  // --- WebSocket Hibernation Handlers ---

  override async fetch(request: Request): Promise<Response> {
    const upgradeHeader = request.headers.get("Upgrade");
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    const country = sanitizeCountry(request.headers.get("X-Calibrate-Country"));
    const dateUTC = request.headers.get("X-Calibrate-Date") ?? getTodayUTC();

    this.ctx.acceptWebSocket(server);
    const attachment: WsAttachment = {
      country,
      connectedAt: Date.now(),
    };
    server.serializeAttachment(attachment);

    const activeCount = this.ctx.getWebSockets().length;
    const todayPlays = this.getTodayPlaysCount();

    const initMsg: WsInitMessage = {
      type: "init",
      activeCount,
      todayPlays,
      dateUTC,
    };
    try {
      server.send(JSON.stringify(initMsg));
    } catch {
      // Ignore immediate disconnect during handshake
    }

    const presenceMsg: WsPresenceMessage = {
      type: "presence",
      activeCount,
    };
    this.broadcast(presenceMsg, server);

    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message === "string") {
      const trimmed = message.trim();
      if (trimmed === "ping" || trimmed === '{"type":"ping"}') {
        const presence: WsPresenceMessage = {
          type: "presence",
          activeCount: this.ctx.getWebSockets().length,
        };
        try {
          ws.send(JSON.stringify(presence));
        } catch {
          // Socket may already be closing
        }
      }
    }
  }

  override async webSocketClose(
    ws: WebSocket,
    code: number,
    reason: string,
    _wasClean: boolean,
  ): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Already closed
    }
    const remaining = this.ctx.getWebSockets().filter((sock) => sock !== ws).length;
    this.broadcast({ type: "presence", activeCount: remaining }, ws);
  }

  override async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // Already closed
    }
    const remaining = this.ctx.getWebSockets().filter((sock) => sock !== ws).length;
    this.broadcast({ type: "presence", activeCount: remaining }, ws);
  }

  // --- RPC Methods ---

  async getDailyState(dateUTC: string, sessionHash: string): Promise<DailyStateResult> {
    const dayNumber = getDayNumber(dateUTC);
    const spec = generateChallenge(getDailySeedKey(dateUTC), "daily", dateUTC, dayNumber);

    const activeCount = this.ctx.getWebSockets().length;
    const todayPlays = this.getTodayPlaysCount();

    const completedRounds: Partial<Record<RoundIndex, RoundRevealPayload>> = {};
    const roundRows = this.ctx.storage.sql
      .exec<RoundGhostRow>(
        `SELECT round_idx, score, error_val, ghost_json, country
         FROM round_ghosts
         WHERE session_hash = ?
         ORDER BY round_idx ASC`,
        sessionHash,
      )
      .toArray();

    for (const row of roundRows) {
      if (!isValidRoundIndex(row.round_idx)) continue;
      const summary = this.buildRoundSummary(spec, sessionHash, row);
      const { ghosts, realCount, totalCount, percentile } = this.queryRoundDistribution(
        spec,
        row.round_idx,
        row.score,
      );
      completedRounds[row.round_idx] = {
        ...summary,
        percentile,
        ghosts,
        realCount,
        totalCount,
        alreadySubmitted: true,
      };
    }

    let completedRun: CompletedRunSummary | null = null;
    const runRow = this.ctx.storage.sql
      .exec<CompletedRunRow>(
        `SELECT total_score, scores_json, country, created_at
         FROM completed_runs
         WHERE session_hash = ?`,
        sessionHash,
      )
      .toArray()[0];

    if (runRow) {
      const roundsList: CompletedRoundSummary[] = [];
      for (const idx of [0, 1, 2, 3, 4] as const) {
        const existing = completedRounds[idx];
        if (existing) {
          roundsList.push({
            roundIdx: existing.roundIdx,
            score: existing.score,
            errorVal: existing.errorVal,
            errorDisplay: existing.errorDisplay,
            ghost: existing.ghost,
            details: existing.details,
          });
        }
      }
      const scores = this.parseScoresTuple(runRow.scores_json);
      const shareRow = this.ctx.storage.sql
        .exec<RunShareRow>(`SELECT share_id FROM run_shares WHERE session_hash = ?`, sessionHash)
        .toArray()[0];
      const shareId = shareRow?.share_id;
      const percentile = this.queryTotalScorePercentile(spec, runRow.total_score);

      completedRun = {
        dateUTC,
        dayNumber,
        totalScore: runRow.total_score,
        scores,
        percentile,
        rounds: roundsList,
        ...(shareId
          ? { shareId, shareUrl: `${CANONICAL_ORIGIN}/s/${shareId}` }
          : {}),
        country: runRow.country ?? undefined,
        createdAt: runRow.created_at,
      };
    }

    return {
      activeCount,
      todayPlays,
      completedRounds,
      completedRun,
    };
  }

  async markRoundStart(sessionHash: string, roundIdx: RoundIndex): Promise<MarkRoundStartResult> {
    if (!isValidRoundIndex(roundIdx)) {
      throw new Error("Invalid round index");
    }
    const startedAt = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT INTO round_starts (session_hash, round_idx, started_at)
       VALUES (?, ?, ?)
       ON CONFLICT(session_hash, round_idx) DO UPDATE SET started_at = excluded.started_at`,
      sessionHash,
      roundIdx,
      startedAt,
    );
    return {
      ok: true,
      roundIdx,
      startedAt,
    };
  }

  async submitRound(
    dateUTC: string,
    dayNumber: number,
    sessionHash: string,
    roundIdx: RoundIndex,
    rawInput: unknown,
    country: string,
  ): Promise<SubmitRoundResult> {
    if (!isValidRoundIndex(roundIdx)) {
      return {
        ok: false,
        status: 400,
        error: "Invalid round index; expected integer 0..4",
        code: "INVALID_ROUND",
      };
    }

    const safeCountry = sanitizeCountry(country);
    const spec = generateChallenge(getDailySeedKey(dateUTC), "daily", dateUTC, dayNumber);

    // Enforce 1 official attempt per (round_idx, session_hash) idempotently
    const existingRow = this.ctx.storage.sql
      .exec<RoundGhostRow>(
        `SELECT round_idx, score, error_val, ghost_json, country
         FROM round_ghosts
         WHERE round_idx = ? AND session_hash = ?`,
        roundIdx,
        sessionHash,
      )
      .toArray()[0];

    if (existingRow) {
      const summary = this.buildRoundSummary(spec, sessionHash, existingRow);
      const { ghosts, realCount, totalCount, percentile } = this.queryRoundDistribution(
        spec,
        roundIdx,
        existingRow.score,
      );
      return {
        ok: true,
        payload: {
          ...summary,
          percentile,
          ghosts,
          realCount,
          totalCount,
          alreadySubmitted: true,
        },
      };
    }

    // Independently evaluate raw coordinates/input against today's deterministic spec
    let evaluated;
    try {
      evaluated = evaluateRound(spec, roundIdx, rawInput);
    } catch (err) {
      if (err instanceof ValidationError) {
        return {
          ok: false,
          status: 400,
          error: err.message,
          code: err.code,
        };
      }
      return {
        ok: false,
        status: 400,
        error: "Unable to evaluate round input",
        code: "EVAL_ERROR",
      };
    }

    // Round 3 (0-indexed Chrono): anti-cheat server-side elapsed duration check
    if (roundIdx === 3 && evaluated.details.kind === "chrono") {
      const startRow = this.ctx.storage.sql
        .exec<RoundStartRow>(
          `SELECT started_at FROM round_starts WHERE session_hash = ? AND round_idx = 3`,
          sessionHash,
        )
        .toArray()[0];

      if (startRow) {
        const elapsedMs = Date.now() - startRow.started_at;
        const minAllowedMs = Math.max(400, evaluated.details.actualMs * 0.72);
        if (elapsedMs < minAllowedMs) {
          return {
            ok: false,
            status: 400,
            error: "Chrono submission rejected: elapsed server time is shorter than claimed duration",
            code: "CHRONO_TOO_FAST",
          };
        }
      }
    }

    const now = Date.now();
    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO round_ghosts
         (round_idx, session_hash, score, error_val, ghost_json, country, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      roundIdx,
      sessionHash,
      evaluated.score,
      evaluated.errorVal,
      JSON.stringify(evaluated.ghost),
      safeCountry,
      now,
    );

    this.ctx.storage.sql.exec(
      `INSERT OR IGNORE INTO round_details
         (round_idx, session_hash, details_json, error_display)
       VALUES (?, ?, ?, ?)`,
      roundIdx,
      sessionHash,
      JSON.stringify(evaluated.details),
      evaluated.errorDisplay,
    );

    const { ghosts, realCount, totalCount, percentile } = this.queryRoundDistribution(
      spec,
      roundIdx,
      evaluated.score,
    );

    // Broadcast live pulse to all connected operators
    const pulse: WsPulseMessage = {
      type: "pulse",
      roundIdx,
      country: safeCountry,
      activeCount: this.ctx.getWebSockets().length,
      timestamp: now,
    };
    this.broadcast(pulse);

    return {
      ok: true,
      payload: {
        ...evaluated,
        percentile,
        ghosts,
        realCount,
        totalCount,
        alreadySubmitted: false,
      },
    };
  }

  async completeRun(
    dateUTC: string,
    sessionHash: string,
    country: string,
    proposedShareId?: string,
  ): Promise<CompleteRunResult> {
    const dayNumber = getDayNumber(dateUTC);
    const safeCountry = sanitizeCountry(country);
    const spec = generateChallenge(getDailySeedKey(dateUTC), "daily", dateUTC, dayNumber);

    const roundRows = this.ctx.storage.sql
      .exec<RoundGhostRow>(
        `SELECT round_idx, score, error_val, ghost_json, country
         FROM round_ghosts
         WHERE session_hash = ?
         ORDER BY round_idx ASC`,
        sessionHash,
      )
      .toArray();

    const byRound = new Map<RoundIndex, RoundGhostRow>();
    for (const row of roundRows) {
      if (isValidRoundIndex(row.round_idx)) {
        byRound.set(row.round_idx, row);
      }
    }

    if (byRound.size < 5) {
      return {
        ok: false,
        status: 400,
        error: `All 5 rounds must be completed before finalizing (${byRound.size}/5 completed)`,
        code: "INCOMPLETE_RUN",
      };
    }

    const rounds: CompletedRoundSummary[] = [];
    const scoresArr: number[] = [];
    for (const idx of [0, 1, 2, 3, 4] as const) {
      const row = byRound.get(idx);
      if (!row) {
        return {
          ok: false,
          status: 400,
          error: `Missing round ${idx}`,
          code: "INCOMPLETE_RUN",
        };
      }
      rounds.push(this.buildRoundSummary(spec, sessionHash, row));
      scoresArr.push(row.score);
    }

    const scores: [number, number, number, number, number] = [
      scoresArr[0],
      scoresArr[1],
      scoresArr[2],
      scoresArr[3],
      scoresArr[4],
    ];
    const totalScore = scores[0] + scores[1] + scores[2] + scores[3] + scores[4];

    const existingRun = this.ctx.storage.sql
      .exec<CompletedRunRow>(
        `SELECT total_score, scores_json, country, created_at
         FROM completed_runs
         WHERE session_hash = ?`,
        sessionHash,
      )
      .toArray()[0];

    const alreadyCompleted = Boolean(existingRun);
    const createdAt = existingRun ? existingRun.created_at : Date.now();

    if (!existingRun) {
      this.ctx.storage.sql.exec(
        `INSERT INTO completed_runs (session_hash, total_score, scores_json, country, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(session_hash) DO NOTHING`,
        sessionHash,
        totalScore,
        JSON.stringify(scores),
        safeCountry,
        createdAt,
      );
    }

    let shareId: string | undefined;
    const existingShare = this.ctx.storage.sql
      .exec<RunShareRow>(`SELECT share_id FROM run_shares WHERE session_hash = ?`, sessionHash)
      .toArray()[0];

    if (existingShare) {
      shareId = existingShare.share_id;
    } else if (proposedShareId) {
      this.ctx.storage.sql.exec(
        `INSERT INTO run_shares (session_hash, share_id)
         VALUES (?, ?)
         ON CONFLICT(session_hash) DO NOTHING`,
        sessionHash,
        proposedShareId,
      );
      shareId = proposedShareId;
    }

    const percentile = this.queryTotalScorePercentile(spec, totalScore);

    return {
      ok: true,
      alreadyCompleted,
      summary: {
        dateUTC,
        dayNumber,
        totalScore,
        scores,
        percentile,
        rounds,
        ...(shareId
          ? { shareId, shareUrl: `${CANONICAL_ORIGIN}/s/${shareId}` }
          : {}),
        country: existingRun?.country ?? safeCountry,
        createdAt,
      },
    };
  }

  async getTelemetryStats(): Promise<TelemetryStatsResult> {
    const activeCount = this.ctx.getWebSockets().length;
    const todayPlays = this.getTodayPlaysCount();
    const completedRow = this.ctx.storage.sql
      .exec<CountRow>(`SELECT COUNT(*) AS cnt FROM completed_runs`)
      .toArray()[0];
    return {
      activeCount,
      todayPlays,
      completedRunsCount: completedRow?.cnt ?? 0,
    };
  }

  // --- Internal SQLite & Broadcast Helpers ---

  private getTodayPlaysCount(): number {
    const row = this.ctx.storage.sql
      .exec<CountRow>(`SELECT COUNT(DISTINCT session_hash) AS cnt FROM round_ghosts`)
      .toArray()[0];
    return row?.cnt ?? 0;
  }

  private buildRoundSummary(
    spec: ChallengeSpec,
    sessionHash: string,
    row: RoundGhostRow,
  ): CompletedRoundSummary {
    const roundIdx = row.round_idx as RoundIndex;
    const ghost = parseGhostTuple(row.ghost_json) ?? ([0] as GhostTuple);

    const detailRow = this.ctx.storage.sql
      .exec<RoundDetailRow>(
        `SELECT details_json, error_display
         FROM round_details
         WHERE round_idx = ? AND session_hash = ?`,
        roundIdx,
        sessionHash,
      )
      .toArray()[0];

    if (detailRow) {
      try {
        const parsedDetails = JSON.parse(detailRow.details_json) as RoundResultDetails;
        return {
          roundIdx,
          score: row.score,
          errorVal: row.error_val,
          errorDisplay: detailRow.error_display,
          ghost,
          details: parsedDetails,
        };
      } catch {
        // Fall through to deterministic reconstruction
      }
    }

    const reconstructed = reconstructDetailsFromGhost(spec, roundIdx, ghost, row.error_val);
    return {
      roundIdx,
      score: row.score,
      errorVal: row.error_val,
      errorDisplay: reconstructed.errorDisplay,
      ghost,
      details: reconstructed.details,
    };
  }

  private queryRoundDistribution(
    spec: ChallengeSpec,
    roundIdx: RoundIndex,
    playerScore: number,
  ): {
    ghosts: GhostSample[];
    realCount: number;
    totalCount: number;
    percentile: number;
  } {
    const pctRow = this.ctx.storage.sql
      .exec<PercentileRow>(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN score < ? THEN 1 ELSE 0 END), 0) AS below,
           COALESCE(SUM(CASE WHEN score = ? THEN 1 ELSE 0 END), 0) AS equal
         FROM round_ghosts
         WHERE round_idx = ?`,
        playerScore,
        playerScore,
        roundIdx,
      )
      .toArray()[0];

    const realCount = pctRow?.total ?? 0;
    const realBelow = pctRow?.below ?? 0;
    const realEqual = pctRow?.equal ?? 0;

    // Stratified sample of up to 150 real ghosts spanning the full score distribution
    const sampledRows = this.ctx.storage.sql
      .exec<SampledGhostRow>(
        `WITH ranked AS (
           SELECT
             ghost_json, score, error_val, country,
             ROW_NUMBER() OVER (ORDER BY score ASC, id ASC) AS rn,
             COUNT(*) OVER () AS cnt
           FROM round_ghosts
           WHERE round_idx = ?
         )
         SELECT ghost_json, score, error_val, country
         FROM ranked
         WHERE cnt <= ? OR ((rn - 1) * ?) / cnt != (rn * ?) / cnt
         LIMIT ?`,
        roundIdx,
        MAX_REAL_GHOSTS,
        MAX_REAL_GHOSTS,
        MAX_REAL_GHOSTS,
        MAX_REAL_GHOSTS,
      )
      .toArray();

    const realGhosts: GhostSample[] = [];
    for (const r of sampledRows) {
      const tuple = parseGhostTuple(r.ghost_json);
      if (!tuple) continue;
      realGhosts.push({
        ghost: tuple,
        score: r.score,
        errorVal: r.error_val,
        ...(r.country ? { country: r.country } : {}),
        synthetic: false,
      });
    }

    // Cold-start baseline cushion: blend (12 - realCount) realistic ghosts until 12 real plays exist
    const baselineNeeded = Math.max(0, COLD_START_THRESHOLD - realCount);
    const baselineGhosts =
      baselineNeeded > 0 ? generateBaselineGhosts(spec, roundIdx, baselineNeeded) : [];
    const baselineScores = baselineGhosts.map((g) => g.score);

    const percentile = computeBlendedPercentile(
      playerScore,
      realCount,
      realBelow,
      realEqual,
      baselineScores,
    );

    const ghosts = [...realGhosts, ...baselineGhosts];
    const totalCount = realCount + baselineGhosts.length;

    return {
      ghosts,
      realCount,
      totalCount,
      percentile,
    };
  }

  private queryTotalScorePercentile(spec: ChallengeSpec, totalScore: number): number {
    const pctRow = this.ctx.storage.sql
      .exec<PercentileRow>(
        `SELECT
           COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN total_score < ? THEN 1 ELSE 0 END), 0) AS below,
           COALESCE(SUM(CASE WHEN total_score = ? THEN 1 ELSE 0 END), 0) AS equal
         FROM completed_runs`,
        totalScore,
        totalScore,
      )
      .toArray()[0];

    const realTotal = pctRow?.total ?? 0;
    const realBelow = pctRow?.below ?? 0;
    const realEqual = pctRow?.equal ?? 0;

    const baselineNeeded = Math.max(0, COLD_START_THRESHOLD - realTotal);
    const baselineTotals =
      baselineNeeded > 0 ? generateBaselineTotalScores(spec, baselineNeeded) : [];

    return computeBlendedPercentile(
      totalScore,
      realTotal,
      realBelow,
      realEqual,
      baselineTotals,
    );
  }

  private parseScoresTuple(scoresJson: string): [number, number, number, number, number] {
    try {
      const parsed: unknown = JSON.parse(scoresJson);
      if (
        Array.isArray(parsed) &&
        parsed.length === 5 &&
        parsed.every((v): v is number => typeof v === "number" && Number.isFinite(v))
      ) {
        return [parsed[0], parsed[1], parsed[2], parsed[3], parsed[4]];
      }
    } catch {
      // Fallback to zeroes
    }
    return [0, 0, 0, 0, 0];
  }

  private broadcast(message: WsServerMessage, exclude?: WebSocket): void {
    const payload = JSON.stringify(message);
    for (const sock of this.ctx.getWebSockets()) {
      if (sock === exclude) continue;
      try {
        sock.send(payload);
      } catch {
        // Ignore stale or closing sockets
      }
    }
  }
}
