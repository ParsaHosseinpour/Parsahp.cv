# CALIBRATE — Engineering & Design Blueprint (parsahp.cv)

## 1. Product Vision & Positioning

CALIBRATE is a zero-login, 45-second daily human-precision instrument hosted at `parsahp.cv`. Every UTC day generates five deterministic physical-intuition tests (area, angle, center of mass, time interval, and remembered scale).

- **Immediate First-Touch Hook:** No landing page, no modal tutorial, no sign-up wall. Opening `parsahp.cv` drops the visitor straight onto Round 1's live drafting surface—dragging or tapping begins play within 1 second.
- **No Cold-Start / Empty-Room Problem:** Every completed attempt stores compact geometric coordinates ("ghosts") inside that day's Cloudflare Durable Object. After locking in each round, players immediately see up to 150 real ghost cuts/angles/pins from earlier players plus live WebSocket pulses from anyone calibrating at the exact same moment.
- **Recruiter & Portfolio Bridge:** After completing the official Daily Calibration, a physical toggle unlocks Free Bench (Practice) for unlimited replay, and a quiet footer stamp (`Instrument by Parsa · Telemetry`) opens a live engineering colophon showing real-time edge latency, Cloudflare colocation code, active WebSocket connections, and portfolio links.

---

## 2. Visual Identity & Anti-AI-Slop Design System

To guarantee `parsahp.cv` never reads like a generated SaaS template, the UI is grounded strictly in physical metrology and drafting instruments (Mitutoyo vernier calipers, Dieter Rams / Braun instruments, Starrett machinist gauges, Leica rangefinders).

### Explicit Anti-Patterns (Banned)
- No dark-mode `#0B0B0B` + neon acid-green hacker theme.
- No warm-cream `#F4F1EA` + terracotta `#D97757` editorial template.
- No purple/blue gradients, glassmorphism blurs, or uniform rounded SaaS cards.
- No ALL-CAPS tracked-out eyebrow labels, `A · B · C` middle-dot chains, or `→` arrows appended to button text.
- No scroll-triggered fade-up animations; the app fits a single locked viewport (`100dvh`) like a dedicated hardware bench.

### Color Tokens (Anodized Drafting Bench)

| Token | Hex | Role |
| :--- | :--- | :--- |
| `--surface-chassis` | `#E6E9ED` | Outer anodized aluminum chassis background |
| `--surface-plate` | `#F5F7F9` | Active drafting / gauge face where geometry is drawn |
| `--ink-primary` | `#14171C` | Engraved machinist markings, polygon outlines, primary readouts |
| `--ink-muted` | `#5C6470` | Secondary scales, ghost annotations, inactive ticks |
| `--rule-hairline` | `#CFD5DD` | Crisp 1px structural instrument dividers |
| `--signal-operator` | `#1849D6` | Swiss drafting cobalt — strictly the player's own live cut, pin, or ray |
| `--signal-truth` | `#D9381E` | Cadmium vernier red — revealed ground-truth target & error delta |
| `--ghost-stroke` | `rgba(20, 23, 28, 0.14)` | Real player ghost overlays revealed post-lock |

### Typography & Motion
- **UI & Headings:** IBM Plex Sans (weights 400, 500, 600), sentence case, tight functional phrasing.
- **Numeric Readouts & Vernier Scales:** IBM Plex Mono with `font-variant-numeric: tabular-nums` so numbers never jitter horizontally during 60fps pointer drags.
- **Tactile Micro-Audio (Web Audio API):** Synthesized 2ms mechanical detent clicks during dial/iris movement and a crisp shutter latch on lock-in (zero external audio files; single-click mute toggle persisted in `localStorage`).
- **Mobile Ergonomics:** Touch interactions render an offset crosshair loupe 56px above the touch point on Round 1 & Round 3 so the user's thumb never occludes precision placement.

### Single-Viewport Layout Wireframe

```text
+-----------------------------------------------------------------------+
|  Calibrate #014                       [o Live: 18]  [Sound]  [Bench]  |
+-----------------------------------------------------------------------+
|  1. Bisect   |  2. Deflection  |  3. Fulcrum  |  4. Chrono  | 5. Iris |
+-----------------------------------------------------------------------+
|                                                                       |
|   Slice the plate into two equal areas.                               |
|                                                                       |
|                     +-------------------------+                       |
|                    /             :             \                      |
|                   /              : (ghosts)     \                     |
|            ------/---------------+---------------\------ (player cut) |
|                 /                :                \                   |
|                +-----------------+-----------------+                  |
|                                                                       |
|   Split: 49.7% / 50.3%     Error: 0.30%     194 / 200   [ Next ]      |
+-----------------------------------------------------------------------+
|  parsahp.cv · Instrument & Edge Telemetry                    YYZ 14ms |
+-----------------------------------------------------------------------+
```

---

## 3. The 5 Daily Calibration Rounds (Math & Anti-Cheat)

All rounds derive deterministically from a shared PRNG (`mulberry32`) seeded by `SHA-256("calibrate:v1:" + dateUTC)`. Both client and Cloudflare Worker run the exact same TypeScript module (`src/shared/`), so the client submits raw physical coordinates—never a score—and the Worker independently recomputes the geometry and score.

### Round 1: Bisect (50/50 Area Split)
- **Prompt:** "Slice the plate into two equal areas."
- **Generator:** Seeded 8-vertex star-convex irregular polygon normalized to unit bounding radius.
- **Interaction:** Drag across the plate (`pointerdown -> pointermove -> pointerup`) to pull a taut cobalt cutting line; confirm with Lock cut (or release-to-preview + tap confirm on mobile).
- **Math:** Clip polygon `P` against half-plane of line `(p1, p2)` via Sutherland-Hodgman, then compute area via the Shoelace formula:
  - `A = 0.5 * |sum(x_i * y_{i+1} - x_{i+1} * y_i)|`
  - `e1 = |min(A_L, A_R) / A_total - 0.50| * 100` (percentage points)
- **Ghost Format:** `[theta_rad, signed_offset]` (2 floats) — rendered on reveal as up to 150 faint hairline cuts across the plate.

### Round 2: Deflection (Blind Vernier Angle)
- **Prompt:** "Set the rotor arm to 137°."
- **Generator:** Target angle `theta_target` in `[22, 338]`, rejecting angles within `+-7°` of `90°`, `180°`, `270°`.
- **Interaction:** Fixed `0°` reference baseline + rotary arm dragged around a central pivot bearing (no degree ticks shown until lock-in).
- **Math:** `e2 = min(|theta - theta_target|, 360 - |theta - theta_target|)` (degrees).
- **Ghost Format:** `[theta_deg]` (1 float) — rendered as a radial fan of faint rays while the precision vernier protractor arc unfurls to mark `theta_target`.

### Round 3: Fulcrum (Center of Mass)
- **Prompt:** "Place the balance pin at the center of mass."
- **Generator:** Asymmetric compound polygon (L-plate, notched trapezoid, or weighted flange) with non-obvious centroid.
- **Interaction:** Move crosshair over the plate and drop a machinist fulcrum pin.
- **Math:** Exact area-weighted polygon centroid:
  - `Cx = (1 / (6 * A)) * sum((x_i + x_{i+1}) * (x_i * y_{i+1} - x_{i+1} * y_i))`
  - `Cy = (1 / (6 * A)) * sum((y_i + y_{i+1}) * (x_i * y_{i+1} - x_{i+1} * y_i))`
  - `e3 = (hypot(x - Cx, y - Cy) / D_char) * 100` (% of characteristic span)
- **Reveal Feedback:** Plate physically tips toward the heavy vector proportional to `(C - p)` if error > 1.5%, or settles level with a crisp balance indicator, overlaid with a pinhole cloud of global player guesses.

### Round 4: Chrono (Blind Interval Hold)
- **Prompt:** "Hold the plunger for 3.40 s."
- **Generator:** Target duration `T_target` in `[2.20s, 5.40s]`.
- **Interaction:** Press and hold pointer or Space. Numbers run for the first `0.35 s` to establish cadence, then shutter closed completely until release (`performance.now()`).
- **Math & Server Check:** `e4 = (|t - T_target| / T_target) * 100` (displayed in both `+-ms` and `%`). Server checks elapsed time since round start timestamp so instant scripted POSTs are rejected.
- **Ghost Format:** `[duration_ms]` (1 int) — plotted along a horizontal chronograph strip showing the real human bell curve.

### Round 5: Aperture (Memory Scale Match — 100% Colorblind-Safe)
- **Prompt:** "Memorize the reference ring, then open the iris to match."
- **Generator:** Reference diameter `R_target` in `[0.28, 0.86]` of gauge radius (with decoy outer frame scaling slightly between reveal and input so users cannot measure against screen bezel fingers).
- **Interaction:** Target ring flashes for `1.50 s`, iris blades close to zero, and user drags a knurled vernier slider to reopen the 12-blade mechanical aperture to the remembered diameter.
- **Math:** `e5 = (|R - R_target| / R_target) * 100` (% radius error).
- **Ghost Format:** `[radius_norm]` (1 float) — revealed as concentric ghost rings around the red reference circle.

### Unified Scoring Formula (0-200 per round, 1000 total)

Each round converts error `e_i >= 0` into an integer score `S_i` in `[0, 200]`:
`S_i = Math.round(200 * Math.exp(-k_i * Math.pow(e_i, 1.15)))`

| Round | Error Unit (`e_i`) | Decay Constant (`k_i`) | ~195 pts (Master) | ~140 pts (Median) |
| :--- | :--- | :--- | :--- | :--- |
| 1. Bisect | Area % off 50.0% | `0.18` | `+-0.2%` | `+-2.1%` |
| 2. Deflection | Degrees off target | `0.065` | `+-0.5°` | `+-5.0°` |
| 3. Fulcrum | % of plate span | `0.095` | `+-0.4%` | `+-3.8%` |
| 4. Chrono | % duration error | `0.075` | `+-25 ms` | `+-240 ms` |
| 5. Aperture | % radius error | `0.070` | `+-0.5%` | `+-4.8%` |

---

## 4. Cloudflare Edge Architecture (parsahp.cv)

Verified Cloudflare environment in account (`parsa.hp26@gmail.com`):

- **Domain / Zone:** `parsahp.cv` (Zone ID: `8d53b5cc3b73fc571c3212c1bd75f630`, Status: `active`, SSL: `full`).
- **Hosting Model:** Single Cloudflare Worker with Static Assets + SQLite-backed Durable Objects + Cloudflare D1 (100% Free-Tier compatible, zero external servers).

### Why One Durable Object Per Day (`DailyChallengeDO`)
- **Sharded by Date (`env.DAILY_DO.getByName("day:YYYY-MM-DD")`):** Avoids a single global bottleneck while keeping all active players for today coordinated inside one ultra-fast SQLite-backed DO instance.
- **WebSocket Hibernation (`this.ctx.acceptWebSocket(ws)`):** Keeps idle connections free while broadcasting live events (`{ type: "pulse", round: 2, country: "CA" }` using `request.cf?.country`—zero PII or cookies).
- **Sub-Millisecond Ghost & Percentile Queries:** Today's round submissions live in the DO's embedded SQLite (`this.ctx.storage.sql.exec`), returning a stratified random sample of 150 real ghosts and exact percentile rank without burning D1 read quotas during traffic spikes.
- **Seed Baseline Cold-Start Cushion:** On a brand-new UTC day when `< 12` humans have played, the DO blends in up to `12 - N` synthetic calibration ghosts (modeled on realistic Gaussian human error) that phase out to `0` once 12 real players complete the round.

### Target `wrangler.jsonc`

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "calibrate-cv",
  "main": "src/worker/index.ts",
  "compatibility_date": "2026-12-12",
  "observability": {
    "enabled": true,
    "traces": { "enabled": true }
  },
  "routes": [
    { "pattern": "parsahp.cv", "custom_domain": true },
    { "pattern": "www.parsahp.cv", "custom_domain": true }
  ],
  "assets": {
    "directory": "./dist/client",
    "binding": "ASSETS",
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/api/*", "/s/*", "/og/*"]
  },
  "durable_objects": {
    "bindings": [
      { "name": "DAILY_DO", "class_name": "DailyChallengeDO" }
    ]
  },
  "migrations": [
    { "tag": "v1", "new_sqlite_classes": ["DailyChallengeDO"] }
  ],
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "calibrate-db",
      "database_id": "<POPULATED_ON_D1_CREATE>"
    }
  ]
}
```

### Database Schemas

**1. Embedded SQLite inside `DailyChallengeDO` (per UTC day):**

```sql
CREATE TABLE IF NOT EXISTS round_ghosts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_idx INTEGER NOT NULL,        -- 0..4
  session_hash TEXT NOT NULL,        -- anonymous salted hash (1 official attempt/day)
  score INTEGER NOT NULL,            -- 0..200
  error_val REAL NOT NULL,
  ghost_json TEXT NOT NULL,          -- compact coords, e.g. "[1.24,-0.03]"
  country TEXT,                      -- 2-letter CF-IPCountry
  created_at INTEGER NOT NULL,
  UNIQUE(round_idx, session_hash)
);
CREATE INDEX IF NOT EXISTS idx_round_score ON round_ghosts(round_idx, score);

CREATE TABLE IF NOT EXISTS completed_runs (
  session_hash TEXT PRIMARY KEY,
  total_score INTEGER NOT NULL,      -- 0..1000
  scores_json TEXT NOT NULL,         -- "[194,172,188,165,191]"
  country TEXT,
  created_at INTEGER NOT NULL
);
```

**2. Cloudflare D1 (`migrations/0001_init.sql` — permanent archive & shareable slips):**

```sql
CREATE TABLE IF NOT EXISTS share_slips (
  share_id TEXT PRIMARY KEY,         -- 8-char nanoid, e.g. parsahp.cv/s/k9x4m2p1
  date_utc TEXT NOT NULL,
  day_number INTEGER NOT NULL,
  total_score INTEGER NOT NULL,
  percentile REAL NOT NULL,
  rounds_json TEXT NOT NULL,         -- per-round errors & scores for OG card
  country TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_rollups (
  date_utc TEXT PRIMARY KEY,
  plays_count INTEGER NOT NULL DEFAULT 0,
  mean_score REAL NOT NULL DEFAULT 0,
  top_score INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
```

---

## 5. Viral Sharing & Portfolio Conversion Mechanics

- **Tactile Calibration Slip (Text + PNG + Permalink):** Completing Round 5 prints a serialized receipt card with one-click Copy slip and Share image:

```text
CALIBRATE #001 · 2026-12-12
Index: 912 / 1000 (Top 4.8% globally)
1. Bisect      ±0.28%  ██████████ 191
2. Deflection  ±1.4°   █████████░ 182
3. Fulcrum     ±1.9%   █████████░ 169
4. Chrono      ±38ms   ██████████ 188
5. Aperture    ±1.2%   █████████░ 182
https://parsahp.cv
```

- **Dynamic Social Unfurl (`/s/:shareId` + `/og/:shareId`):** Sharing a slip link on Discord, X, Slack, LinkedIn, or iMessage serves dynamic OpenGraph `<meta>` tags backed by a crisp SVG/PNG spec-sheet card generated at the edge.
- **Streaks & Personal History (`localStorage`):** Zero-account streak counter, personal bests, and historical precision radar stored locally in `localStorage`.
- **Engineering Telemetry Drawer (Portfolio Flex):** Clicking `YYZ · 14ms · Telemetry` in the bottom bar slides up a concise technical sheet detailing edge PoP (`request.cf.colo`), round-trip Worker latency, active WebSockets in today's `DailyChallengeDO`, architecture summary, and links to Parsa's GitHub / LinkedIn / projects.

---

## 6. Recommended Tech Stack & Directory Structure

- **Frontend:** Vite + TypeScript + Preact (or lightweight React 19 / vanilla controller) + custom CSS tokens (no Tailwind bloat or generic component libraries).
- **Rendering:** High-DPI (`devicePixelRatio`-scaled) HTML5 Canvas 2D for crisp 60fps geometry, vernier ticks, and ghost overlays.
- **Backend:** Cloudflare Workers (TypeScript), `DurableObject` class with SQLite + WebSocket Hibernation, Cloudflare D1.
- **Testing:** Vitest + `@cloudflare/vitest-pool-workers` for geometry validation, scoring determinism, and DO concurrency tests.

```text
calibrate/
├── Blueprint.md
├── package.json
├── tsconfig.json
├── vite.config.ts
├── wrangler.jsonc
├── migrations/
│   └── 0001_init.sql
├── src/
│   ├── shared/                 # Isomorphic deterministic core (Client + Worker)
│   │   ├── prng.ts             # SHA-256 date seed -> mulberry32
│   │   ├── geometry.ts         # Polygon generator, Sutherland-Hodgman clip, Shoelace, Centroid
│   │   ├── rounds.ts           # Daily 5-round spec generator + Practice seed generator
│   │   ├── scoring.ts          # Error -> 0..200 exponential curves + input validation
│   │   └── protocol.ts         # Typed REST & WebSocket message payloads
│   ├── worker/                 # Cloudflare Edge Backend
│   │   ├── index.ts            # API routes (/api/state, /api/round, /api/complete, /s/:id, /og/:id)
│   │   ├── daily-do.ts         # DailyChallengeDO (SQLite ghosts, percentiles, WS Hibernation)
│   │   └── og.ts               # Edge dynamic SVG/PNG OpenGraph slip renderer
│   └── client/                 # 60fps Metrology Instrument UI
│       ├── index.html
│       ├── main.ts
│       ├── styles/
│       │   └── tokens.css      # Anodized plate palette, IBM Plex fonts, 100dvh bench layout
│       ├── audio/
│       │   └── synth.ts        # WebAudio mechanical detents & shutter ticks
│       ├── canvas/             # High-DPI Canvas2D instruments + offset touch loupe
│       │   ├── bisect-stage.ts
│       │   ├── angle-stage.ts
│       │   ├── fulcrum-stage.ts
│       │   ├── chrono-stage.ts
│       │   └── aperture-stage.ts
│       └── components/
│           ├── TopBar.tsx      # Day #, live operator pulse, sound toggle, Daily/Practice switch
│           ├── StageShell.tsx  # Prompt, active canvas, lock-in bar, ghost reveal HUD
│           ├── ReceiptSlip.tsx # Final score card, copy text, PNG download, permalink
│           └── TelemetryDrawer.tsx # Edge PoP latency + portfolio colophon
└── test/
    ├── geometry.test.ts        # Unit tests for polygon bisection & centroid accuracy
    └── worker.test.ts          # DO round submission, anti-cheat & percentile tests
```

---

## 7. Phased Build Plan

- **Phase 1 — Scaffold & Cloudflare Bindings:** Initialize Vite + `@cloudflare/vite-plugin`, configure `wrangler.jsonc`, create the `calibrate-db` D1 database, apply `0001_init.sql`, and run `wrangler types`.
- **Phase 2 — Isomorphic Math & Daily Seed Engine (`src/shared/`):** Implement deterministic PRNG, star-convex polygon generator, Sutherland-Hodgman polygon clipper, Shoelace area, exact polygon centroid, scoring curves, and unit tests.
- **Phase 3 — `DailyChallengeDO` & Worker API (`src/worker/`):** Build the SQLite-backed Durable Object with ghost sampling, baseline cold-start ghosts, exact percentile ranking, WebSocket Hibernation pulses, D1 share-slip persistence, and dynamic OpenGraph preview cards.
- **Phase 4 — 5 Tactile Canvas Instruments & Audio (`src/client/`):** Build the anodized bench layout, WebAudio detent synth, mobile offset touch loupe, and all 5 `devicePixelRatio`-crisp 60fps interactive stages with animated ghost reveals.
- **Phase 5 — Receipt Slip, Practice Bench, Telemetry & Live Deploy:** Wire up the end-of-run calibration receipt, Free Bench practice mode, portfolio telemetry drawer, end-to-end browser verification, and deploy straight to `https://parsahp.cv`.
