# CALIBRATE

A zero-login, 45-second daily human-precision arcade hosted at **[parsahp.cv](https://parsahp.cv)**.

Every UTC day generates five deterministic physical-intuition challenges—area bisection, blind angle deflection, center of mass, a 1-second rhythmic blind stopwatch, and a 12-blade memory iris. After locking in each stage, players immediately see up to 150 real player "ghosts" from that day's global pool alongside live WebSocket pulses from anyone calibrating at the same moment.

![CALIBRATE Launch Banner](marketing/social-banner-1200x675.png)

---

## The 5 Daily Precision Stages

| Stage | Challenge | Interaction & Scoring Metric |
| :--- | :--- | :--- |
| **1. Bisect** | Slice an 8-vertex irregular polygon into two equal halves | Drag a laser cutter across the plate; scored on area split error off `50.0%` via Sutherland-Hodgman clipping + Shoelace area |
| **2. Deflection** | Set a blind rotary arm to a target angle (`22°–338°`) | Rotate the vector needle without degree ticks until lock-in; scored on shortest angular delta (`°`) |
| **3. Fulcrum** | Place the balance pin at the exact center of mass | Drop a pin on an asymmetric compound plate; scored on Euclidean distance to the exact area-weighted polygon centroid (`%` of span) |
| **4. Chrono** | Stop a blind clock at a target duration (`2.20s–5.40s`) | Two-tap `START` → `STOP`: 1.00s visible rhythmic beat guide (`0.0s` / `0.5s` / `1.0s`), then hazard shutter slams for the blind run |
| **5. Aperture** | Match a remembered diameter on a 12-blade iris | Target ring flashes for `1.50s` inside a shifting outer decoy frame; reopen the mechanical iris to match (`%` radius error) |

Each round scores **0–200** (`1000` total) using an exponential decay curve `Math.round(200 * Math.exp(-k * Math.pow(e, 1.15)))` and culminates in a shareable **High-Score Result Card** featuring:
- **5-Axis Vector Stat Radar** & **Rotated Rank Stamp** (`RANK S+` → `RANK C`)
- **Operator Archetype Diagnosis** derived from signed error tendencies
- **Global Gaussian Bell Curve Rank** & **Signed Tolerance Gauges**
- **1-Click PNG Export (`Share card`)**, text receipt (`Copy slip`), and permanent `/s/:shareId` + `/og/:shareId` social cards

Completing the daily run unlocks **Free Play** mode for unlimited practice runs on fresh deterministic seeds.

---

## Architecture

CALIBRATE runs on a single Cloudflare Worker with Static Assets, SQLite-backed Durable Objects, and Cloudflare D1:

- **Isomorphic Core (`src/shared/`):** Both the browser client and the Cloudflare Worker execute the exact same TypeScript PRNG (`SHA-256` → `mulberry32`), polygon geometry, and scoring math. Clients submit raw physical coordinates—never scores—and the Worker recomputes everything authoritatively.
- **Per-Day SQLite Durable Object (`src/worker/daily-do.ts`):** Sharded by UTC date (`day:YYYY-MM-DD`). Stores up to 150 sampled ghosts per round in embedded SQLite, enforces one official attempt per anonymous session hash, validates Chrono elapsed time against server timestamps, blends synthetic baseline ghosts when `< 12` humans have played, and broadcasts live presence/pulse events via **WebSocket Hibernation**.
- **Permanent Archive & Edge OG Cards (`src/worker/index.ts`, `src/worker/og.ts`, `migrations/0001_init.sql`):** Stores shareable high-score slips and daily rollups in Cloudflare D1 (`calibrate-db`), serving `/s/:shareId` metadata pages and edge-rendered `1200×630` SVG cards at `/og/:shareId`.
- **60fps Canvas + WebAudio Client (`src/client/`):** High-DPI Canvas 2D stages (`devicePixelRatio`-scaled), a `2×` mobile touch targeting loupe (`56px` above contact), zero-asset WebAudio chiptune synthesis, and a live **System Telemetry** drawer displaying Cloudflare PoP (`request.cf.colo`), RTT, active WebSockets, and D1 stats.

---

## Project Structure

```text
├── migrations/
│   └── 0001_init.sql             # D1 schema (share_slips, daily_rollups)
├── marketing/                    # Rendered 16:9 & 9:16 launch videos, banners, copy kit
├── src/
│   ├── shared/                   # Isomorphic deterministic core (Client + Worker)
│   │   ├── prng.ts               # Synchronous SHA-256 + mulberry32 + Box-Muller
│   │   ├── geometry.ts           # Polygon generators, Sutherland-Hodgman, Shoelace, Centroid
│   │   ├── rounds.ts             # Daily & Free Play 5-stage spec generator
│   │   ├── scoring.ts            # Exponential scoring, input validation, baseline ghosts
│   │   ├── certificate.ts        # Ranks, verdicts, operator diagnosis, radar, bell curve, barcode
│   │   └── protocol.ts           # Shared REST & WebSocket TypeScript contracts
│   ├── worker/                   # Cloudflare Worker backend
│   │   ├── index.ts              # API router, D1 persistence, static asset fallback
│   │   ├── daily-do.ts           # SQLite DailyChallengeDO + WebSocket Hibernation
│   │   └── og.ts                 # Edge 1200x630 SVG & /s/:shareId HTML renderer
│   └── client/                   # Preact + High-DPI Canvas 2D UI
│       ├── audio/synth.ts        # Zero-asset WebAudio 8-bit/16-bit SFX synthesizer
│       ├── canvas/               # 5 CRT vector stages + 2x mobile touch loupe
│       ├── components/           # TopBar, StageShell, ReceiptSlip, ShareSlipCanvas, TelemetryDrawer
│       ├── state/                # API client, WebSocket reconnect, localStorage stats/streaks
│       └── styles/               # Retro Arcade tokens & 100dvh cabinet layout
├── test/
│   ├── geometry.test.ts          # Geometry, clipping, centroid & scoring unit tests
│   ├── certificate.test.ts       # Rank, diagnosis, radar & barcode unit tests
│   └── worker.test.ts            # Durable Object, anti-cheat, D1 & OG integration tests
├── Blueprint.md                  # Original engineering & design specification
├── vite.config.ts
├── vitest.config.ts
└── wrangler.jsonc
```

---

## Local Development

### Prerequisites
- Node.js `>= 20`
- npm

### Setup & Run

```bash
# 1. Install dependencies
npm install

# 2. Apply D1 schema locally
npm run db:migrate:local

# 3. Start Vite + Cloudflare Worker dev server
npm run dev
```

### Verification

```bash
# Typecheck client, shared, worker, and tests
npm run typecheck

# Run all 39 unit & Cloudflare Worker/DO integration tests
npm test

# Build client & worker bundles
npm run build
```

### Production Deployment (Cloudflare)

```bash
# Apply D1 migrations remotely and deploy Worker + Assets + Durable Objects
npm run db:migrate:remote
npm run deploy
```

---

## Author

Built by **Parsa** — [parsahp.cv](https://parsahp.cv) · [GitHub](https://github.com/ParsaHosseinpour) · [LinkedIn](https://linkedin.com/in/parsahp)
