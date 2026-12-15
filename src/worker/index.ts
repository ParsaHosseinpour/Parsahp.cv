/**
 * Cloudflare Worker entrypoint & typed HTTP/WebSocket router for CALIBRATE (parsahp.cv).
 */

import {
  getDayNumber,
  getTodayUTC,
  isValidDateUTC,
  isValidRoundIndex,
} from "../shared";
import type {
  ApiCompleteResponse,
  ApiErrorResponse,
  ApiRoundStartResponse,
  ApiRoundSubmitResponse,
  ApiStateResponse,
  ApiTelemetryResponse,
  CompletedRoundSummary,
  CompletedRunSummary,
  GhostSample,
  GhostTuple,
  RoundIndex,
  RoundResultDetails,
  RoundRevealPayload,
  ShareSlipRecord,
} from "../shared";
import { DailyChallengeDO } from "./daily-do";
import { renderOgSvg, renderShareNotFoundHtml, renderSharePageHtml } from "./og";

export { DailyChallengeDO };

const CANONICAL_ORIGIN = "https://parsahp.cv";
// 32-char Crockford-style lowercase URL-safe alphabet (divides 256 evenly: 10 digits + 22 letters)
const SHARE_ID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const SHARE_ID_PATTERN = /^[a-zA-Z0-9_-]{4,32}$/;
const CLIENT_ID_PATTERN = /^[a-zA-Z0-9._-]{8,128}$/;
const MAX_JSON_BODY_BYTES = 16_384;
const MS_PER_DAY = 86_400_000;

interface D1ShareSlipRow {
  share_id: string;
  date_utc: string;
  day_number: number;
  total_score: number;
  percentile: number;
  rounds_json: string;
  country: string | null;
  created_at: number;
}

interface D1RollupAggRow {
  total_plays: number;
  days_count: number;
}

function logEvent(event: string, fields: Record<string, string | number | boolean | null>): void {
  console.log(JSON.stringify({ level: "info", event, ...fields }));
}

function logError(event: string, error: unknown, fields: Record<string, string | number | null>): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ level: "error", event, error: message, ...fields }));
}

function jsonResponse<T>(data: T, status = 200, cacheControl = "no-store"): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cacheControl,
    },
  });
}

function errorResponse(error: string, status: number, code?: string): Response {
  const body: ApiErrorResponse = code ? { error, code } : { error };
  return jsonResponse(body, status);
}

function getRequestMeta(request: Request): { colo: string; country: string } {
  const cf = request.cf;
  const colo = typeof cf?.colo === "string" && cf.colo.length > 0 ? cf.colo : "LOCAL";
  const country = typeof cf?.country === "string" && cf.country.length > 0 ? cf.country : "XX";
  return { colo, country };
}

/**
 * Resolve UTC date for official Daily endpoints.
 * Defaults to today UTC; allows yesterday UTC as a midnight rollover grace window.
 */
function resolveOfficialDateUTC(requested: unknown): { ok: true; dateUTC: string } | { ok: false; error: string } {
  const now = new Date();
  const todayUTC = getTodayUTC(now);

  if (requested === undefined || requested === null || requested === "") {
    return { ok: true, dateUTC: todayUTC };
  }
  if (typeof requested !== "string" || !isValidDateUTC(requested)) {
    return { ok: false, error: "Invalid dateUTC format; expected YYYY-MM-DD" };
  }

  const yesterdayUTC = getTodayUTC(new Date(now.getTime() - MS_PER_DAY));
  if (requested === todayUTC || requested === yesterdayUTC) {
    return { ok: true, dateUTC: requested };
  }
  return { ok: false, error: "dateUTC must be today (UTC)" };
}

function readClientIdHeader(request: Request): string | null {
  const raw = request.headers.get("X-Calibrate-Client")?.trim();
  if (!raw || !CLIENT_ID_PATTERN.test(raw)) {
    return null;
  }
  return raw;
}

async function deriveSessionHash(clientId: string, dateUTC: string): Promise<string> {
  const payload = new TextEncoder().encode(`calibrate:session:v1:${dateUTC}:${clientId}`);
  const digest = await crypto.subtle.digest("SHA-256", payload);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function generateShareId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += SHARE_ID_ALPHABET[bytes[i] & 31];
  }
  return out;
}

async function parseJsonObject(
  request: Request,
  allowEmpty = false,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; error: string; status: number }> {
  const contentLength = request.headers.get("Content-Length");
  if (contentLength !== null) {
    const numBytes = Number(contentLength);
    if (Number.isFinite(numBytes) && numBytes > MAX_JSON_BODY_BYTES) {
      return { ok: false, error: "Request body too large", status: 413 };
    }
  }

  const text = await request.text();
  if (text.length > MAX_JSON_BODY_BYTES) {
    return { ok: false, error: "Request body too large", status: 413 };
  }
  if (text.trim().length === 0) {
    if (allowEmpty) return { ok: true, body: {} };
    return { ok: false, error: "Request body must be a JSON object", status: 400 };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "Malformed JSON body", status: 400 };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: "JSON body must be an object", status: 400 };
  }
  return { ok: true, body: parsed as Record<string, unknown> };
}

async function fetchShareSlip(env: Env, shareId: string): Promise<ShareSlipRecord | null> {
  const row = await env.DB.prepare(
    `SELECT share_id, date_utc, day_number, total_score, percentile, rounds_json, country, created_at
     FROM share_slips
     WHERE share_id = ?`,
  )
    .bind(shareId)
    .first<D1ShareSlipRow>();

  if (!row) return null;

  let rounds: CompletedRoundSummary[] = [];
  try {
    const parsed: unknown = JSON.parse(row.rounds_json);
    if (Array.isArray(parsed)) {
      rounds = parsed as CompletedRoundSummary[];
    }
  } catch {
    rounds = [];
  }

  return {
    shareId: row.share_id,
    dateUTC: row.date_utc,
    dayNumber: row.day_number,
    totalScore: row.total_score,
    percentile: row.percentile,
    rounds,
    country: row.country,
    createdAt: row.created_at,
  };
}

interface RpcRoundSummary {
  roundIdx: RoundIndex;
  score: number;
  errorVal: number;
  errorDisplay: string;
  ghost: readonly number[];
  details: RoundResultDetails;
}

interface RpcGhostSample {
  ghost: readonly number[];
  score: number;
  errorVal: number;
  country?: string;
  synthetic?: boolean;
}

interface RpcRoundRevealPayload extends RpcRoundSummary {
  percentile: number;
  ghosts: readonly RpcGhostSample[];
  realCount: number;
  totalCount: number;
  alreadySubmitted?: boolean;
}

interface RpcCompletedRunSummary {
  dateUTC: string;
  dayNumber: number;
  totalScore: number;
  scores: readonly number[];
  percentile: number;
  rounds: readonly RpcRoundSummary[];
  shareId?: string;
  shareUrl?: string;
  country?: string;
  createdAt: number;
}

function toGhostTuple(arr: readonly number[]): GhostTuple {
  return arr.length >= 2 ? [arr[0] ?? 0, arr[1] ?? 0] : [arr[0] ?? 0];
}

function toScoresTuple(arr: readonly number[]): [number, number, number, number, number] {
  return [arr[0] ?? 0, arr[1] ?? 0, arr[2] ?? 0, arr[3] ?? 0, arr[4] ?? 0];
}

function normalizeGhostSample(g: RpcGhostSample): GhostSample {
  return {
    ghost: toGhostTuple(g.ghost),
    score: g.score,
    errorVal: g.errorVal,
    ...(g.country !== undefined ? { country: g.country } : {}),
    ...(g.synthetic !== undefined ? { synthetic: g.synthetic } : {}),
  };
}

function normalizeRoundSummary(r: RpcRoundSummary): CompletedRoundSummary {
  return {
    roundIdx: r.roundIdx,
    score: r.score,
    errorVal: r.errorVal,
    errorDisplay: r.errorDisplay,
    ghost: toGhostTuple(r.ghost),
    details: r.details,
  };
}

function normalizeRevealPayload(p: RpcRoundRevealPayload): RoundRevealPayload {
  return {
    ...normalizeRoundSummary(p),
    percentile: p.percentile,
    ghosts: p.ghosts.map(normalizeGhostSample),
    realCount: p.realCount,
    totalCount: p.totalCount,
    ...(p.alreadySubmitted !== undefined ? { alreadySubmitted: p.alreadySubmitted } : {}),
  };
}

function normalizeCompletedRun(run: RpcCompletedRunSummary): CompletedRunSummary {
  return {
    dateUTC: run.dateUTC,
    dayNumber: run.dayNumber,
    totalScore: run.totalScore,
    scores: toScoresTuple(run.scores),
    percentile: run.percentile,
    rounds: run.rounds.map(normalizeRoundSummary),
    ...(run.shareId !== undefined ? { shareId: run.shareId } : {}),
    ...(run.shareUrl !== undefined ? { shareUrl: run.shareUrl } : {}),
    ...(run.country !== undefined ? { country: run.country } : {}),
    createdAt: run.createdAt,
  };
}

function normalizeCompletedRoundsMap(
  raw: Partial<Record<RoundIndex, RpcRoundRevealPayload>>,
): Partial<Record<RoundIndex, RoundRevealPayload>> {
  const out: Partial<Record<RoundIndex, RoundRevealPayload>> = {};
  for (const idx of [0, 1, 2, 3, 4] as const) {
    const entry = raw[idx];
    if (entry) {
      out[idx] = normalizeRevealPayload(entry);
    }
  }
  return out;
}

async function handleGetState(request: Request, env: Env, url: URL): Promise<Response> {
  const dateRes = resolveOfficialDateUTC(url.searchParams.get("dateUTC"));
  if (!dateRes.ok) {
    return errorResponse(dateRes.error, 400, "INVALID_DATE");
  }
  const dateUTC = dateRes.dateUTC;
  const dayNumber = getDayNumber(dateUTC);

  const clientId = readClientIdHeader(request) ?? crypto.randomUUID();
  const sessionHash = await deriveSessionHash(clientId, dateUTC);
  const { colo, country } = getRequestMeta(request);

  const stub = env.DAILY_DO.getByName(`day:${dateUTC}`);
  const state = await stub.getDailyState(dateUTC, sessionHash);

  const payload: ApiStateResponse = {
    dateUTC,
    dayNumber,
    clientId,
    activeCount: state.activeCount,
    todayPlays: state.todayPlays,
    completedRounds: normalizeCompletedRoundsMap(state.completedRounds),
    completedRun: state.completedRun ? normalizeCompletedRun(state.completedRun) : null,
    colo,
    country,
    serverTimeMs: Date.now(),
  };

  return jsonResponse(payload);
}

async function handleRoundStart(request: Request, env: Env): Promise<Response> {
  const clientId = readClientIdHeader(request);
  if (!clientId) {
    return errorResponse("Missing or invalid X-Calibrate-Client header", 400, "MISSING_CLIENT_ID");
  }

  const parsed = await parseJsonObject(request);
  if (!parsed.ok) {
    return errorResponse(parsed.error, parsed.status, "INVALID_JSON");
  }

  const roundIdx = parsed.body.roundIdx;
  if (!isValidRoundIndex(roundIdx)) {
    return errorResponse("roundIdx must be an integer 0..4", 400, "INVALID_ROUND");
  }

  const dateRes = resolveOfficialDateUTC(parsed.body.dateUTC);
  if (!dateRes.ok) {
    return errorResponse(dateRes.error, 400, "INVALID_DATE");
  }

  const dateUTC = dateRes.dateUTC;
  const sessionHash = await deriveSessionHash(clientId, dateUTC);
  const stub = env.DAILY_DO.getByName(`day:${dateUTC}`);
  const result = await stub.markRoundStart(sessionHash, roundIdx);

  const response: ApiRoundStartResponse = {
    ok: true,
    roundIdx: result.roundIdx,
    startedAt: result.startedAt,
  };
  return jsonResponse(response);
}

async function handleRoundSubmit(request: Request, env: Env): Promise<Response> {
  const clientId = readClientIdHeader(request);
  if (!clientId) {
    return errorResponse("Missing or invalid X-Calibrate-Client header", 400, "MISSING_CLIENT_ID");
  }

  const parsed = await parseJsonObject(request);
  if (!parsed.ok) {
    return errorResponse(parsed.error, parsed.status, "INVALID_JSON");
  }

  const roundIdx = parsed.body.roundIdx;
  if (!isValidRoundIndex(roundIdx)) {
    return errorResponse("roundIdx must be an integer 0..4", 400, "INVALID_ROUND");
  }

  const dateRes = resolveOfficialDateUTC(parsed.body.dateUTC);
  if (!dateRes.ok) {
    return errorResponse(dateRes.error, 400, "INVALID_DATE");
  }

  const dateUTC = dateRes.dateUTC;
  const dayNumber = getDayNumber(dateUTC);
  const sessionHash = await deriveSessionHash(clientId, dateUTC);
  const { colo, country } = getRequestMeta(request);

  const stub = env.DAILY_DO.getByName(`day:${dateUTC}`);
  const rpcRes = await stub.submitRound(
    dateUTC,
    dayNumber,
    sessionHash,
    roundIdx as RoundIndex,
    parsed.body.input,
    country,
  );

  if (!rpcRes.ok) {
    return errorResponse(rpcRes.error, rpcRes.status, rpcRes.code);
  }

  logEvent("round_submitted", {
    dateUTC,
    roundIdx,
    score: rpcRes.payload.score,
    alreadySubmitted: Boolean(rpcRes.payload.alreadySubmitted),
    colo,
    country,
  });

  const payload: ApiRoundSubmitResponse = {
    ...normalizeRevealPayload(rpcRes.payload),
    dateUTC,
    dayNumber,
    colo,
    serverTimeMs: Date.now(),
  };

  return jsonResponse(payload);
}

async function handleComplete(request: Request, env: Env): Promise<Response> {
  const clientId = readClientIdHeader(request);
  if (!clientId) {
    return errorResponse("Missing or invalid X-Calibrate-Client header", 400, "MISSING_CLIENT_ID");
  }

  const parsed = await parseJsonObject(request, true);
  if (!parsed.ok) {
    return errorResponse(parsed.error, parsed.status, "INVALID_JSON");
  }

  const dateRes = resolveOfficialDateUTC(parsed.body.dateUTC);
  if (!dateRes.ok) {
    return errorResponse(dateRes.error, 400, "INVALID_DATE");
  }

  const dateUTC = dateRes.dateUTC;
  const dayNumber = getDayNumber(dateUTC);
  const sessionHash = await deriveSessionHash(clientId, dateUTC);
  const { colo, country } = getRequestMeta(request);
  const proposedShareId = generateShareId();

  const stub = env.DAILY_DO.getByName(`day:${dateUTC}`);
  const rpcRes = await stub.completeRun(dateUTC, sessionHash, country, proposedShareId);

  if (!rpcRes.ok) {
    return errorResponse(rpcRes.error, rpcRes.status, rpcRes.code);
  }

  const summary = normalizeCompletedRun(rpcRes.summary);
  const { alreadyCompleted } = rpcRes;
  const shareId = summary.shareId ?? proposedShareId;
  const shareUrl = `${CANONICAL_ORIGIN}/s/${shareId}`;
  const now = Date.now();

  const insertSlipStmt = env.DB.prepare(
    `INSERT OR IGNORE INTO share_slips
       (share_id, date_utc, day_number, total_score, percentile, rounds_json, country, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    shareId,
    dateUTC,
    dayNumber,
    summary.totalScore,
    summary.percentile,
    JSON.stringify(summary.rounds),
    country,
    summary.createdAt,
  );

  if (!alreadyCompleted) {
    const upsertRollupStmt = env.DB.prepare(
      `INSERT INTO daily_rollups (date_utc, plays_count, mean_score, top_score, updated_at)
       VALUES (?, 1, ?, ?, ?)
       ON CONFLICT(date_utc) DO UPDATE SET
         mean_score = ((daily_rollups.mean_score * daily_rollups.plays_count) + excluded.mean_score) / (daily_rollups.plays_count + 1),
         plays_count = daily_rollups.plays_count + 1,
         top_score = MAX(daily_rollups.top_score, excluded.top_score),
         updated_at = excluded.updated_at`,
    ).bind(dateUTC, summary.totalScore, summary.totalScore, now);

    await env.DB.batch([insertSlipStmt, upsertRollupStmt]);
  } else {
    await insertSlipStmt.run();
  }

  logEvent("run_completed", {
    dateUTC,
    shareId,
    totalScore: summary.totalScore,
    percentile: summary.percentile,
    alreadyCompleted,
    colo,
    country,
  });

  const payload: ApiCompleteResponse = {
    shareId,
    shareUrl,
    dateUTC,
    dayNumber,
    totalScore: summary.totalScore,
    scores: summary.scores,
    percentile: summary.percentile,
    rounds: summary.rounds,
    colo,
  };

  return jsonResponse(payload);
}

async function handleWebSocket(request: Request, env: Env, url: URL): Promise<Response> {
  const upgrade = request.headers.get("Upgrade");
  if (!upgrade || upgrade.toLowerCase() !== "websocket") {
    return errorResponse("Expected WebSocket upgrade", 426, "UPGRADE_REQUIRED");
  }

  const dateRes = resolveOfficialDateUTC(url.searchParams.get("dateUTC"));
  const dateUTC = dateRes.ok ? dateRes.dateUTC : getTodayUTC();
  const { country } = getRequestMeta(request);

  const stub = env.DAILY_DO.getByName(`day:${dateUTC}`);
  const headers = new Headers(request.headers);
  headers.set("X-Calibrate-Country", country);
  headers.set("X-Calibrate-Date", dateUTC);

  const forwarded = new Request(request.url, {
    method: "GET",
    headers,
  });
  return stub.fetch(forwarded);
}

async function handleTelemetry(request: Request, env: Env): Promise<Response> {
  const dateUTC = getTodayUTC();
  const dayNumber = getDayNumber(dateUTC);
  const { colo, country } = getRequestMeta(request);

  const stub = env.DAILY_DO.getByName(`day:${dateUTC}`);

  const [doStats, rollupRow] = await Promise.all([
    stub.getTelemetryStats(),
    env.DB.prepare(
      `SELECT COALESCE(SUM(plays_count), 0) AS total_plays, COUNT(*) AS days_count
       FROM daily_rollups`,
    ).first<D1RollupAggRow>(),
  ]);

  const payload: ApiTelemetryResponse = {
    colo,
    country,
    serverTimeMs: Date.now(),
    dateUTC,
    dayNumber,
    activeCount: doStats.activeCount,
    todayPlays: doStats.todayPlays,
    completedRunsCount: doStats.completedRunsCount,
    archiveTotalPlays: rollupRow?.total_plays ?? 0,
    archiveDaysCount: rollupRow?.days_count ?? 0,
  };

  return jsonResponse(payload);
}

async function handleSharePage(env: Env, shareId: string): Promise<Response> {
  if (!SHARE_ID_PATTERN.test(shareId)) {
    return new Response(renderShareNotFoundHtml(shareId), {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  const slip = await fetchShareSlip(env, shareId);
  if (!slip) {
    return new Response(renderShareNotFoundHtml(shareId), {
      status: 404,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }

  return new Response(renderSharePageHtml(slip), {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}

async function handleOgImage(env: Env, shareId: string): Promise<Response> {
  if (!SHARE_ID_PATTERN.test(shareId)) {
    return new Response("Not found", { status: 404 });
  }

  const slip = await fetchShareSlip(env, shareId);
  if (!slip) {
    return new Response("Not found", { status: 404 });
  }

  const svg = renderOgSvg(slip);
  return new Response(svg, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=86400, immutable",
    },
  });
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    try {
      // REST & WebSocket API routes
      if (pathname === "/api/state" && method === "GET") {
        return await handleGetState(request, env, url);
      }
      if (pathname === "/api/round/start" && method === "POST") {
        return await handleRoundStart(request, env);
      }
      if (pathname === "/api/round" && method === "POST") {
        return await handleRoundSubmit(request, env);
      }
      if (pathname === "/api/complete" && method === "POST") {
        return await handleComplete(request, env);
      }
      if (pathname === "/api/ws" && method === "GET") {
        return await handleWebSocket(request, env, url);
      }
      if (pathname === "/api/telemetry" && method === "GET") {
        return await handleTelemetry(request, env);
      }
      if (pathname.startsWith("/api/")) {
        return errorResponse("API route not found", 404, "NOT_FOUND");
      }

      // Dynamic Share Permalink & OpenGraph Card routes
      if (pathname.startsWith("/s/") && (method === "GET" || method === "HEAD")) {
        const shareId = decodeURIComponent(pathname.slice(3).replace(/\/+$/, ""));
        return await handleSharePage(env, shareId);
      }
      if (pathname.startsWith("/og/") && (method === "GET" || method === "HEAD")) {
        const shareId = decodeURIComponent(pathname.slice(4).replace(/\/+$/, ""));
        return await handleOgImage(env, shareId);
      }

      // Static assets fallback (Single Page Application)
      if (env.ASSETS) {
        return await env.ASSETS.fetch(request);
      }
      return new Response("Not found", { status: 404 });
    } catch (error) {
      logError("unhandled_request_error", error, {
        method,
        pathname,
      });
      if (pathname.startsWith("/api/")) {
        return errorResponse("Internal server error", 500, "INTERNAL_ERROR");
      }
      return new Response("Internal server error", { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
