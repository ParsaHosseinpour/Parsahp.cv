# CALIBRATE (`parsahp.cv`) — Launch Media Kit & Posting Playbook

All rendered video ads and static social graphics live right here in `marketing/`.

## Media Assets Ready to Upload

| File | Specs | Where to Post |
| :--- | :--- | :--- |
| `calibrate-launch-16x9.mp4` | `1920×1080`, 60fps, 15s, H.264 + AAC 192k synthwave/chiptune audio | X / Twitter, LinkedIn, Product Hunt video, Reddit (`r/webgames`, `r/SideProject`) |
| `calibrate-reel-9x16.mp4` | `1080×1920`, 60fps, 15s, H.264 + AAC 192k vertical safe-zone cut | TikTok, Instagram Reels, YouTube Shorts |
| `social-banner-1200x675.png` | `1200×675` High-DPI PNG | X pinned tweet / LinkedIn / Reddit image posts |
| `producthunt-gallery-1.png` | `1270×760` High-DPI PNG | Product Hunt Gallery Slide 1 (5 Daily Precision Gauges) |
| `producthunt-gallery-2.png` | `1270×760` High-DPI PNG | Product Hunt Gallery Slide 2 (Collectible High-Score Result Card) |

---

## Copy-Paste Launch Posts

### 1. X / Twitter — Attach `calibrate-launch-16x9.mp4`
```text
built a 45-second retro precision arcade instead of a normal portfolio

5 daily gauges:
- slice a shape 50/50
- blind angle
- center of mass
- 1s-beat blind stopwatch
- 12-blade memory iris

no login. see 150 real player ghosts after every round.

can anyone beat my score today?
https://parsahp.cv
```

### 2. LinkedIn — Attach `calibrate-launch-16x9.mp4`
```text
Instead of putting a static resume on my domain, I built a 45-second live multiplayer retro arcade.

CALIBRATE drops you straight into 5 human-precision challenges every day: area slicing, blind angles, center of mass, a blind 1s-beat stopwatch, and a 12-blade memory iris.

After every round, you see up to 150 real "ghost" attempts from other players worldwide—powered by a single Cloudflare Worker, one SQLite-backed Durable Object per UTC day, WebSocket Hibernation, and D1.

No login. Takes 45 seconds. Drop your Rank in the comments: https://parsahp.cv
```

### 3. TikTok / Instagram Reels / YouTube Shorts — Upload `calibrate-reel-9x16.mp4`
- **Caption:**
```text
95% of people fail Stage 4 (the blind stopwatch) 😭
5 precision tests, 45 seconds, zero login.
Try it free at parsahp.cv and comment your Rank!

#webgame #arcade #dailygame #coding #indiedev #precision #wordle #minigame
```

### 4. Hacker News (`Show HN`)
- **Title:** `Show HN: Calibrate – A 45-second daily precision arcade on Cloudflare Durable Objects`
- **URL:** `https://parsahp.cv`
- **First Comment:**
```text
Hi HN! I built Calibrate as a zero-login, 45-second daily human-precision arcade hosted on my personal domain.

Every UTC day generates 5 deterministic physical-intuition challenges (50/50 polygon bisection via Sutherland-Hodgman + Shoelace, blind angle, area-weighted centroid, 1s-beat blind stopwatch, and a 12-blade memory iris).

A few technical details:
- Isomorphic TypeScript core (`src/shared`): both client and Worker run the exact same PRNG & geometry math, so clients submit raw coordinates—never scores—and the Worker recomputes everything authoritatively.
- One SQLite-backed Cloudflare Durable Object per UTC day (`day:YYYY-MM-DD`) stores up to 150 sampled player "ghosts" and broadcasts live pulses over hibernatable WebSockets.
- D1 archives permanent shareable High-Score Result Cards (`/s/:id` + edge SVG `/og/:id`).

Would love to hear what Rank you hit today and any feedback on the feel of the 5 stages!
```

### 5. Reddit (`r/webgames` & `r/SideProject`) — Attach `calibrate-launch-16x9.mp4` or `social-banner-1200x675.png`
- **Title (`r/webgames`):** `CALIBRATE – A 45-second daily retro precision arcade (5 tactile tests, zero login, 150 real player ghosts)`
- **Title (`r/SideProject`):** `Instead of a static portfolio, I built a 45-second daily retro precision arcade on Cloudflare Edge`

### 6. Product Hunt
- **Tagline:** `A 45-second daily retro precision arcade with live player ghosts`
- **Gallery:** Upload `calibrate-launch-16x9.mp4`, `producthunt-gallery-1.png`, `producthunt-gallery-2.png`, and `social-banner-1200x675.png`.
