import { beforeEach, describe, expect, it } from "vitest";
import { env, SELF } from "cloudflare:test";
import {
  diagnoseOperatorProfile,
  formatCertificateSerial,
  generateDailyChallenge,
  getCalibrationGrade,
  getTodayUTC,
} from "../src/shared";
import type {
  ApiCompleteResponse,
  ApiErrorResponse,
  ApiRoundStartResponse,
  ApiRoundSubmitResponse,
  ApiStateResponse,
  ApiTelemetryResponse,
  WsServerMessage,
} from "../src/shared";

async function ensureD1Schema(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS share_slips (
        share_id TEXT PRIMARY KEY,
        date_utc TEXT NOT NULL,
        day_number INTEGER NOT NULL,
        total_score INTEGER NOT NULL,
        percentile REAL NOT NULL,
        rounds_json TEXT NOT NULL,
        country TEXT,
        created_at INTEGER NOT NULL
      )
    `),
    env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS daily_rollups (
        date_utc TEXT PRIMARY KEY,
        plays_count INTEGER NOT NULL DEFAULT 0,
        mean_score REAL NOT NULL DEFAULT 0,
        top_score INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )
    `),
  ]);
}

function makeHeaders(clientId: string): HeadersInit {
  return {
    "Content-Type": "application/json",
    "X-Calibrate-Client": clientId,
  };
}

describe("CALIBRATE Cloudflare Worker & DailyChallengeDO", () => {
  beforeEach(async () => {
    await ensureD1Schema();
  });

  it("GET /api/state initializes a client session and returns live state metadata", async () => {
    const res = await SELF.fetch("https://parsahp.cv/api/state");
    expect(res.status).toBe(200);

    const data = (await res.json()) as ApiStateResponse;
    expect(data.dateUTC).toBe(getTodayUTC());
    expect(data.dayNumber).toBeGreaterThanOrEqual(1);
    expect(typeof data.clientId).toBe("string");
    expect(data.clientId.length).toBeGreaterThanOrEqual(8);
    expect(data.activeCount).toBeGreaterThanOrEqual(0);
    expect(data.todayPlays).toBeGreaterThanOrEqual(0);
    expect(data.completedRounds).toEqual({});
    expect(data.completedRun).toBeNull();
    expect(typeof data.colo).toBe("string");
    expect(typeof data.country).toBe("string");
    expect(typeof data.serverTimeMs).toBe("number");

    // Passing X-Calibrate-Client echoes the same clientId
    const customId = "client-echo-test-0001";
    const res2 = await SELF.fetch("https://parsahp.cv/api/state", {
      headers: { "X-Calibrate-Client": customId },
    });
    expect(res2.status).toBe(200);
    const data2 = (await res2.json()) as ApiStateResponse;
    expect(data2.clientId).toBe(customId);
  });

  it("evaluates all 5 rounds authoritatively and provides >= 12 cold-start ghosts on first play", async () => {
    const todayUTC = getTodayUTC();
    const spec = generateDailyChallenge(todayUTC);
    const clientId = "client-all-5-rounds-0001";

    const inputs = [
      {
        roundIdx: 0,
        input: {
          p1: spec.rounds[0].defaultBisector.line.p1,
          p2: spec.rounds[0].defaultBisector.line.p2,
        },
      },
      {
        roundIdx: 1,
        input: { angleDeg: spec.rounds[1].targetDeg },
      },
      {
        roundIdx: 2,
        input: { x: spec.rounds[2].centroid.x, y: spec.rounds[2].centroid.y },
      },
      {
        roundIdx: 3,
        input: { durationMs: spec.rounds[3].targetMs },
      },
      {
        roundIdx: 4,
        input: { radiusNorm: spec.rounds[4].targetRadiusNorm },
      },
    ] as const;

    for (const item of inputs) {
      const res = await SELF.fetch("https://parsahp.cv/api/round", {
        method: "POST",
        headers: makeHeaders(clientId),
        body: JSON.stringify(item),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as ApiRoundSubmitResponse;

      expect(body.roundIdx).toBe(item.roundIdx);
      expect(body.score).toBeGreaterThanOrEqual(195);
      expect(body.score).toBeLessThanOrEqual(200);
      expect(body.alreadySubmitted).toBe(false);
      expect(body.ghosts.length).toBeGreaterThanOrEqual(12);
      expect(body.realCount).toBe(1);
      expect(body.totalCount).toBeGreaterThanOrEqual(12);
      expect(body.percentile).toBeGreaterThanOrEqual(0.1);
      expect(body.percentile).toBeLessThanOrEqual(99.9);
      expect(body.dateUTC).toBe(todayUTC);
    }
  });

  it("rejects instant scripted Chrono submissions via server-side anti-cheat timer", async () => {
    const clientId = "client-chrono-anticheat-0001";

    const startRes = await SELF.fetch("https://parsahp.cv/api/round/start", {
      method: "POST",
      headers: makeHeaders(clientId),
      body: JSON.stringify({ roundIdx: 3 }),
    });
    expect(startRes.status).toBe(200);
    const startData = (await startRes.json()) as ApiRoundStartResponse;
    expect(startData.ok).toBe(true);
    expect(startData.roundIdx).toBe(3);

    // Immediately POST a 3500ms Chrono hold without waiting
    const submitRes = await SELF.fetch("https://parsahp.cv/api/round", {
      method: "POST",
      headers: makeHeaders(clientId),
      body: JSON.stringify({
        roundIdx: 3,
        input: { durationMs: 3500 },
      }),
    });
    expect(submitRes.status).toBe(400);
    const err = (await submitRes.json()) as ApiErrorResponse;
    expect(err.code).toBe("CHRONO_TOO_FAST");
  });

  it("enforces idempotent single official attempt per round without double-counting", async () => {
    const todayUTC = getTodayUTC();
    const spec = generateDailyChallenge(todayUTC);
    const clientId = "client-idempotent-0001";

    const firstRes = await SELF.fetch("https://parsahp.cv/api/round", {
      method: "POST",
      headers: makeHeaders(clientId),
      body: JSON.stringify({
        roundIdx: 1,
        input: { angleDeg: spec.rounds[1].targetDeg },
      }),
    });
    expect(firstRes.status).toBe(200);
    const first = (await firstRes.json()) as ApiRoundSubmitResponse;
    expect(first.score).toBe(200);
    expect(first.alreadySubmitted).toBe(false);
    expect(first.realCount).toBeGreaterThanOrEqual(1);

    // Second submission with much worse angle must return original official score & count
    const secondRes = await SELF.fetch("https://parsahp.cv/api/round", {
      method: "POST",
      headers: makeHeaders(clientId),
      body: JSON.stringify({
        roundIdx: 1,
        input: { angleDeg: (spec.rounds[1].targetDeg + 95) % 360 },
      }),
    });
    expect(secondRes.status).toBe(200);
    const second = (await secondRes.json()) as ApiRoundSubmitResponse;
    expect(second.alreadySubmitted).toBe(true);
    expect(second.score).toBe(200);
    expect(second.realCount).toBe(first.realCount);
    expect(second.ghosts.length).toBeGreaterThanOrEqual(12);
  });

  it("rejects incomplete /api/complete and invalid round payloads cleanly", async () => {
    const clientId = "client-validation-0001";

    const badRound = await SELF.fetch("https://parsahp.cv/api/round", {
      method: "POST",
      headers: makeHeaders(clientId),
      body: JSON.stringify({
        roundIdx: 4,
        input: { radiusNorm: 999 },
      }),
    });
    expect(badRound.status).toBe(400);

    const incomplete = await SELF.fetch("https://parsahp.cv/api/complete", {
      method: "POST",
      headers: makeHeaders(clientId),
      body: JSON.stringify({}),
    });
    expect(incomplete.status).toBe(400);
    const err = (await incomplete.json()) as ApiErrorResponse;
    expect(err.code).toBe("INCOMPLETE_RUN");
  });

  it("persists completed run to D1, serves /s/:shareId OG HTML, /og/:shareId SVG, and /api/telemetry", async () => {
    const todayUTC = getTodayUTC();
    const spec = generateDailyChallenge(todayUTC);
    const clientId = "client-full-run-d1-0001";

    const payloads = [
      {
        roundIdx: 0,
        input: {
          p1: spec.rounds[0].defaultBisector.line.p1,
          p2: spec.rounds[0].defaultBisector.line.p2,
        },
      },
      { roundIdx: 1, input: { angleDeg: spec.rounds[1].targetDeg + 1 } },
      { roundIdx: 2, input: { x: spec.rounds[2].centroid.x, y: spec.rounds[2].centroid.y } },
      { roundIdx: 3, input: { durationMs: spec.rounds[3].targetMs + 30 } },
      { roundIdx: 4, input: { radiusNorm: spec.rounds[4].targetRadiusNorm } },
    ];

    for (const p of payloads) {
      const r = await SELF.fetch("https://parsahp.cv/api/round", {
        method: "POST",
        headers: makeHeaders(clientId),
        body: JSON.stringify(p),
      });
      expect(r.status).toBe(200);
    }

    const completeRes = await SELF.fetch("https://parsahp.cv/api/complete", {
      method: "POST",
      headers: makeHeaders(clientId),
      body: JSON.stringify({}),
    });
    expect(completeRes.status).toBe(200);
    const completed = (await completeRes.json()) as ApiCompleteResponse;

    expect(completed.shareId).toMatch(/^[a-z0-9]{8}$/);
    expect(completed.shareUrl).toBe(`https://parsahp.cv/s/${completed.shareId}`);
    expect(completed.scores).toHaveLength(5);
    expect(completed.rounds).toHaveLength(5);
    expect(completed.totalScore).toBe(
      completed.scores[0] +
        completed.scores[1] +
        completed.scores[2] +
        completed.scores[3] +
        completed.scores[4],
    );
    expect(completed.percentile).toBeGreaterThanOrEqual(0.1);
    expect(completed.percentile).toBeLessThanOrEqual(99.9);

    // Calling /api/complete again is idempotent (same shareId, no double rollup increment)
    const repeatRes = await SELF.fetch("https://parsahp.cv/api/complete", {
      method: "POST",
      headers: makeHeaders(clientId),
      body: JSON.stringify({}),
    });
    expect(repeatRes.status).toBe(200);
    const repeated = (await repeatRes.json()) as ApiCompleteResponse;
    expect(repeated.shareId).toBe(completed.shareId);

    // Verify D1 persistence
    const slipRow = await env.DB.prepare(
      `SELECT share_id, total_score FROM share_slips WHERE share_id = ?`,
    )
      .bind(completed.shareId)
      .first<{ share_id: string; total_score: number }>();
    expect(slipRow?.share_id).toBe(completed.shareId);
    expect(slipRow?.total_score).toBe(completed.totalScore);

    const rollupRow = await env.DB.prepare(
      `SELECT plays_count, top_score FROM daily_rollups WHERE date_utc = ?`,
    )
      .bind(todayUTC)
      .first<{ plays_count: number; top_score: number }>();
    expect(rollupRow?.plays_count).toBe(1);
    expect(rollupRow?.top_score).toBe(completed.totalScore);

    // Verify GET /api/state reflects completedRun & shareId
    const stateRes = await SELF.fetch("https://parsahp.cv/api/state", {
      headers: { "X-Calibrate-Client": clientId },
    });
    const state = (await stateRes.json()) as ApiStateResponse;
    expect(state.completedRun?.shareId).toBe(completed.shareId);
    expect(Object.keys(state.completedRounds)).toHaveLength(5);

    const expectedGrade = getCalibrationGrade(completed.totalScore);
    const expectedProfile = diagnoseOperatorProfile(completed.rounds);
    const expectedSerial = formatCertificateSerial(
      completed.dayNumber,
      completed.totalScore,
      completed.shareId,
    );

    // Verify GET /s/:shareId returns OpenGraph & Twitter meta tags + Retro Arcade High-Score Result Card HTML
    const shareRes = await SELF.fetch(`https://parsahp.cv/s/${completed.shareId}`);
    expect(shareRes.status).toBe(200);
    expect(shareRes.headers.get("Content-Type")).toContain("text/html");
    const html = await shareRes.text();
    expect(html).toContain('property="og:title"');
    expect(html).toContain('property="og:description"');
    expect(html).toContain("Press+Start+2P");
    expect(html).toContain("Space+Grotesk");
    expect(html).toContain("JetBrains+Mono");
    expect(html).toContain(expectedGrade.stampLabel);
    expect(html).toContain(expectedGrade.title);
    expect(html).toContain(expectedProfile.headline);
    expect(html).toContain(`content="https://parsahp.cv/og/${completed.shareId}"`);
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain('href="https://parsahp.cv"');
    expect(html).toContain("PLAY TODAY");
    expect(html).toContain(expectedSerial);
    expect(html).toContain('data-element="radar-fingerprint"');
    expect(html).toContain('data-element="grade-seal"');
    expect(html).toContain('data-element="bell-curve"');
    expect(html).toContain('data-element="serial-barcode"');
    expect(html).toContain(String(completed.totalScore));

    // Verify 404 for unknown shareId renders Retro Arcade 404 page
    const missingShareRes = await SELF.fetch("https://parsahp.cv/s/notfound99");
    expect(missingShareRes.status).toBe(404);
    expect(missingShareRes.headers.get("Content-Type")).toContain("text/html");
    const missingHtml = await missingShareRes.text();
    expect(missingHtml).toContain("SCORE CARD NOT FOUND");
    expect(missingHtml).toContain("PLAY TODAY");
    expect(missingHtml).toContain("#080A16");

    // Verify GET /og/:shareId returns crisp 1200x630 Retro Arcade High-Score Result Card SVG
    const ogRes = await SELF.fetch(`https://parsahp.cv/og/${completed.shareId}`);
    expect(ogRes.status).toBe(200);
    expect(ogRes.headers.get("Content-Type")).toContain("image/svg+xml");
    const svg = await ogRes.text();
    expect(svg).toContain("<svg");
    expect(svg).toContain('width="1200"');
    expect(svg).toContain('height="630"');
    expect(svg).toContain("#080A16");
    expect(svg).toContain("#171C36");
    expect(svg).toContain("#354175");
    expect(svg).toContain("#0F142B");
    expect(svg).toContain("#FFBE0B");
    expect(svg).toContain("#00F0FF");
    expect(svg).toContain("#FF2A6D");
    expect(svg).toContain("#2BFF88");
    expect(svg).toContain("#F4F7FF");
    expect(svg).toContain('id="crtScanlines"');
    expect(svg).toContain('data-element="radar-fingerprint"');
    expect(svg).toContain('data-element="grade-seal"');
    expect(svg).toContain("rotate(-7)");
    expect(svg).toContain(expectedGrade.stampLabel);
    expect(svg).toContain(expectedGrade.shortTitle);
    expect(svg).toContain('data-element="operator-diagnosis"');
    expect(svg).toContain(expectedProfile.headline);
    expect(svg).toContain('data-element="bell-curve"');
    expect(svg).toContain("WORLDWIDE");
    expect(svg).toContain('data-element="tolerance-ledger"');
    expect(svg).toContain('data-element="serial-barcode"');
    expect(svg).toContain(expectedSerial);
    expect(svg).toContain(`parsahp.cv/s/${completed.shareId}`);
    expect(svg).toContain(String(completed.totalScore));

    // Verify GET /api/telemetry returns live DO + D1 aggregates
    const telRes = await SELF.fetch("https://parsahp.cv/api/telemetry");
    expect(telRes.status).toBe(200);
    const tel = (await telRes.json()) as ApiTelemetryResponse;
    expect(tel.todayPlays).toBeGreaterThanOrEqual(1);
    expect(tel.completedRunsCount).toBeGreaterThanOrEqual(1);
    expect(tel.archiveTotalPlays).toBeGreaterThanOrEqual(1);
    expect(tel.archiveDaysCount).toBeGreaterThanOrEqual(1);
  });

  it("upgrades GET /api/ws to a live hibernating WebSocket and sends init payload", async () => {
    const res = await SELF.fetch("https://parsahp.cv/api/ws", {
      headers: { Upgrade: "websocket" },
    });
    expect(res.status).toBe(101);
    const ws = res.webSocket;
    expect(ws).toBeTruthy();

    if (ws) {
      const firstMessage = new Promise<WsServerMessage>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for WS init")), 3000);
        ws.addEventListener("message", (event) => {
          clearTimeout(timer);
          resolve(JSON.parse(String(event.data)) as WsServerMessage);
        });
      });
      ws.accept();
      const msg = await firstMessage;
      expect(msg.type).toBe("init");
      if (msg.type === "init") {
        expect(msg.activeCount).toBeGreaterThanOrEqual(1);
        expect(msg.dateUTC).toBe(getTodayUTC());
      }
      ws.close(1000, "test complete");
    }
  });
});
