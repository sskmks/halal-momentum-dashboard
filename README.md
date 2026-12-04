# Halal Dashboard — Cloudflare Edition

Your Halal momentum dashboard (Webull Top Gainers, halal screen first,
5 Pillars), rebuilt to run **independently, outside Muse**, on
Cloudflare's free plan. Same dashboard, same rules, same dark 3D
professional design — just hosted by you now, so Webull stays logged
in and the dashboard stays live in its own tab.

**No Webull login, password or API key is ever needed.** All data comes
from free public sources (Webull public ranking, Nasdaq screener,
Google News RSS, MX / Musaffa / Zoya public pages).

---

## What it is

| Piece | Cloudflare service | Free tier |
|---|---|---|
| Dashboard website (React) | **Cloudflare Pages** | Free — 500 builds/month |
| API + scans (the server) | **Cloudflare Workers** | Free — 100,000 requests/day |
| Database (favourites, overrides, snapshots) | **Cloudflare D1** | Free — 5 GB, 25M rows read/day |
| Background scans every minute | **Cron Triggers** | Included with Workers |

### The rules — unchanged from your Muse dashboard

- **List 1:** Webull Top Gainers, any price, **business-clean only**.
  Business-only means: no pork, alcohol, gambling, conventional
  banks/insurance (riba), tobacco, cannabis, adult entertainment,
  weapons. **Financial ratios are NOT checked** (no debt / interest /
  cash rules) — that is your confirmed rule.
- **List 2:** same Webull ranking, any price, halal in **ANY ONE** of
  MX, Musaffa or Zoya (any one is enough).
- **Unknown business = CHECK BUSINESS, never clean.** A stock nobody
  has verified never appears as automatically halal.
- **5 Pillars** (inside each list, that list's own halal rule): price
  $2–$20, gain 10%+ (2%+ pre-market), relative volume 5× Webull's own
  average volume (no 50-day average), float under 10M shares, fresh
  headline within 4 hours. **All 5 must pass.**
- **Your overrides win:** marking a ticker clean/haram in the detail
  sheet beats the automatic screen both ways.
- **Live:** ~1 second updates while open; full scan every minute in
  market hours (Mon–Fri, 4:00 AM–8:00 PM ET).
- **Trade button:** only the "Webull" web button and the "Webull
  Desktop" web link in each stock's detail sheet, both opening that
  stock's own Webull quote page. **No app-scheme links, no App Store
  links, no Shortcuts links.** You always place trades yourself —
  nothing here ever trades automatically.

> **Design note — please read:** your message said "dark" design, and
> the source code is the authority: the dashboard in the code is the
> **dark charcoal 3D design** (deep charcoal scene, emerald glow,
> raised 3D stat plates, 3D ticker tiles, gold/silver/bronze medals
> for the top 3, floating #1 hero). That is what is preserved here,
> byte-for-byte from the Dec 3 source. It was never an emerald-light
> design in the code — the Dec 2 rebuild note in the source file
> mentioned emerald, but the actual `theme.css` shipped dark, and the
> dark version is what you have been using.

---

## What you need (all free)

1. A **Cloudflare account** — sign up at dash.cloudflare.com (free).
2. A **GitHub account** — github.com (free).
3. This project folder (the ZIP). No secrets, no keys, no payments.

---

## Deploy — the easy way (a computer, ~20 minutes, once)

You only need a computer for the one-time push. After that,
everything runs itself, and you use the dashboard from your phone.

### Step 1 — Put the project on GitHub

On your computer, in a terminal, inside the unzipped folder:

```bash
git init
git add .
git commit -m "Halal dashboard — Cloudflare edition"
```

On github.com: **New repository** → name it `halal-dashboard` →
**Private** → Create. Then back in the terminal (GitHub shows you
these exact commands — copy them):

```bash
git remote add origin https://github.com/YOUR-NAME/halal-dashboard.git
git branch -M main
git push -u origin main
```

### Step 2 — Create the D1 database

```bash
npx wrangler login          # opens Cloudflare in your browser, click Allow
npx wrangler d1 create halal-dashboard
```

It prints a `database_id`. Open `wrangler.toml`, replace
`REPLACE_WITH_YOUR_D1_DATABASE_ID` with that id, then:

```bash
git add wrangler.toml && git commit -m "Add D1 database id" && git push
npx wrangler d1 migrations apply halal-dashboard --remote
```

You should see all 10 migrations ✅. This creates the tables for
scan snapshots, favourites, business overrides and your halal list.

### Step 3 — Deploy the Worker (API + scans)

```bash
npx wrangler deploy
```

It prints your Worker URL, like:
`https://halal-dashboard-api.YOUR-NAME.workers.dev`
**Copy that URL — you need it in Step 4.** The Cron Triggers in
`wrangler.toml` are created automatically on deploy (every minute,
Mon–Fri, 4:00 AM–8:00 PM ET — see "Cron & timezones" below).

### Step 4 — Deploy the website (Pages)

1. In the Cloudflare dashboard: **Workers & Pages → Create → Pages →
   Connect to Git** → pick your `halal-dashboard` repo.
2. Framework preset: **Vite**. Build command: `npm run build`.
   Output directory: `client/dist`. (Root directory: leave blank.)
3. **Environment variables** (Pages → Settings → Environment
   variables → Production) — add one:
   - `VITE_API_URL` = the Worker URL from Step 3
     (e.g. `https://halal-dashboard-api.YOUR-NAME.workers.dev`)
4. **Deploy.** You get a link like
   `https://halal-dashboard.pages.dev` — **open that in Safari on
   your phone. That is your dashboard now.**

### Step 5 — The 5-minute test

1. Open your Pages link in Safari. The dashboard loads (first load
   runs a scan, ~30 seconds — be patient the very first time).
2. Open Webull in a **second Safari tab** and log in once.
3. In the dashboard tab, tap a ticker → **Webull** → it opens that
   stock, already logged in.
4. Tap a second ticker → still logged in.
5. Switch back to the dashboard tab → still live, ticking every ~1s.
6. Star a ticker and mark one clean/haram in its detail sheet,
   reload the page — your star and override are still there (D1).

### Optional — protect your stars/overrides

By default the API is open (anyone with the link could star a
ticker). If you share the link, lock the changing parts:

```bash
npx wrangler secret put API_TOKEN
# type any password-like word when asked — that is the token
```

Then in Pages → Settings → Environment variables add:
`VITE_API_TOKEN` = the same word, and redeploy Pages. Reads stay
public; only stars/overrides/halal-list changes need the token.

---

## Deploy — iPhone-only (possible, but slower)

There is no terminal on an iPhone, so the GitHub push and the
`wrangler` commands above need a computer — or another AI with
computer access. If you truly have no computer:

1. In the **Files** app, unzip the ZIP (tap it → it unzips).
2. On github.com in Safari, create the repo, then **Add file →
   Upload files** and upload the files folder by folder (GitHub web
   upload only does one folder at a time — this is the slow part).
3. In the Cloudflare dashboard (Safari): **Workers & Pages → Create
   → Pages → Connect to Git** as in Step 4.
4. **D1 without a computer:** Cloudflare dashboard → **Workers &
   Pages → D1 → Create database** named `halal-dashboard`. Then open
   the database → **Console** and paste the contents of each file in
   `migrations/0001_…sql` … `0010_…sql` in order, running each one.
5. **Worker without a computer:** dashboard → **Workers & Pages →
   Create → Worker** does not fit a multi-file project well — use
   Step 3 from a computer, or ask another AI to run `wrangler deploy`
   for you from this same project folder.

Honest advice: borrow a laptop for 20 minutes once. After that first
deploy, GitHub auto-deploys on every push, and you never need the
computer again.

---

## Environment variables & Cloudflare bindings

### Worker (`wrangler.toml` + secrets)

| Name | Where | Required? | What it is |
|---|---|---|---|
| `DB` | D1 binding in `wrangler.toml` | **Yes** | D1 database `halal-dashboard` (binding name must be `DB`) |
| `API_TOKEN` | `wrangler secret put API_TOKEN` | No | Optional password for stars/overrides (see Step 5) |
| `HALAL_MAX_PER_SCAN` | `wrangler secret put HALAL_MAX_PER_SCAN` | No | How many List-2 source checks one full scan does (default `30`; set `10` if a scan ever times out — see below) |

### Pages (frontend)

| Name | Where | Required? | What it is |
|---|---|---|---|
| `VITE_API_URL` | Pages → Settings → Environment variables | **Yes** | Your Worker URL from Step 3 |
| `VITE_API_TOKEN` | Same place | Only if you set `API_TOKEN` | Same word as the Worker secret |

No other secrets exist. There are **no API keys** for Webull, Nasdaq,
Google News, MX, Musaffa or Zoya — all public endpoints.

---

## Cron & timezones

Cloudflare Cron Triggers run on **UTC** and cannot do daylight
saving. The schedule in `wrangler.toml` is:

```
"* 8-23 * * MON-FRI", "* 0-1 * * SAT"
```

That covers 08:00 UTC Monday → 01:59 UTC Saturday, which is
4:00 AM ET Monday → 8:00 PM ET Friday in **both** EST (UTC-5) and
EDT (UTC-4). The Worker itself is the authority: every scheduled run
checks the ET window in code (`inRefreshWindow()` in
`worker/src/server.ts`) and no-ops outside Mon–Fri 4:00 AM–8:00 PM
ET, so stray fires cost nothing and never overwrite the snapshot.

---

## How the live data works (and its limits)

- **Webull Top Gainers** — the same public ranking endpoint the
  Webull app uses. Re-fetched every ~1s while the page is open
  (server floors ticks at 0.4s and backs off automatically on a 429).
- **Nasdaq screener** — sector/industry for the business screen,
  cached 15 minutes.
- **Webull quote** — average volume + shares outstanding for the
  5 Pillars, cached 6 hours.
- **Google News RSS** — newest headline per candidate, cached
  10 minutes.
- **MX / Musaffa / Zoya** — each source's own public verdict page,
  cached 7 days (checked-no-verdict 24h, fetch failure 1h). A source
  answering 403/429 is left alone for 10 minutes; its tickers stay
  honestly **unchecked**, never guessed.
- **Ticker detail** — Webull's own public search + quote endpoints
  (verified live Dec 3/4, 2026). This replaces the Muse-only
  `finance_ticker` tool, which does not exist outside Muse. If
  Webull's quote fails, the detail falls back to the Nasdaq quote
  and the stored scan row, exactly as the original did.

### Honest limits — read this

1. **A full scan takes ~35 seconds** (measured Dec 4, 2026: 200
   rows stored; most of the time is waiting on MX/Musaffa/Zoya with
   the original 350 ms pause between tickers). It is I/O-bound, not
   CPU-bound. If Cloudflare ever cuts a scheduled scan short, set
   the `HALAL_MAX_PER_SCAN` secret to `10` — List-2 coverage then
   builds over more scans instead of one, and nothing else changes.
   The dashboard still works while a scan is running: it serves the
   last good snapshot with its real "Updated" time.
2. **Free-tier request counts:** the ~1s live poll is one Worker
   request per open dashboard per second. One user, market hours
   only — well inside 100,000/day. Don't leave ten tabs open all day.
3. **No real-time socket:** like the original, "live" is a fast
   poll (~1s), not a streaming socket. Webull's own ranking answers
   in ~0.8–1s, so that is the real pacing.
4. **Zoya is flaky** for microcaps (intermittent 404s). A Zoya 404
   is recorded as checked-no-verdict and re-checked after 24h —
   never as a negative, as in the original.

---

## Project layout

```
halal-dashboard-cloudflare/
├── client/                  React frontend (Vite) — the dashboard
│   ├── index.html           (viewport-fit=cover, safe-area)
│   └── src/
│       ├── App.tsx          the dashboard, unchanged apart from the
│       │                    Muse safe-area component (now plain CSS)
│       ├── api.ts           typed HTTP client -> Worker /api/*
│       ├── types.ts         API response types
│       ├── main.tsx         React Query setup (standard, no SDK)
│       └── theme.css        the original dark 3D theme + CSS safe-area
├── worker/                  Cloudflare Worker (the API + scans)
│   └── src/
│       ├── index.ts         HTTP routes + cron handler + CORS + auth
│       ├── server.ts        all original scan/screen logic, D1-backed
│       └── schema.ts        Drizzle schema (same tables as before)
├── migrations/              D1 migrations 0001–0010 (same SQL as before)
├── tests/                   screening-logic tests (`npm test`, 6 tests)
├── wrangler.toml            Worker name, D1 binding, cron triggers
├── vite.config.ts           Pages build + local /api proxy
├── drizzle.config.ts        Drizzle Kit config for D1
├── package.json             scripts: dev / build / test / deploy
└── .env.example             every variable, with explanations
```

### What changed vs the Muse original (and what did not)

- **Removed:** `@hatch/space-sdk` (client + server), `ctx.db`,
  `ctx.tool.finance_ticker`, Muse widgets (`Widget.tsx`,
  `spaceTarget.ts`), `space.json` + cron job names, Muse safe-area
  component (`SafeAreaTopScrim` → `env(safe-area-inset-*)` CSS),
  the `webullAppUrl` field (the client never used it; it only existed
  to build the removed app-scheme button).
- **Kept verbatim:** `App.tsx` (all lists, detail sheets, search,
  stars, overrides, collapsible text), `theme.css`, the full scan /
  business screen / 5 Pillars / List-2 source logic in `server.ts`,
  the Drizzle schema and all 10 migrations.
- **Fixed while migrating:** one stale comment in the original
  header said List 2 kept a $1–$20 filter — it did not (removed
  Dec 3); the code behaviour (no price rule) is preserved and the
  comment is corrected.

---

## Local development (computer)

```bash
npm install
npm test            # 6 screening-logic tests (business screen, pillars, List 2, sessions)
npm run typecheck   # frontend + worker TypeScript
npm run build       # production frontend build -> client/dist
```

To run the Worker locally against a local D1:

```bash
npx wrangler d1 migrations apply halal-dashboard --local
npx wrangler dev --local        # http://localhost:8787
npm run dev                     # http://localhost:5173 (proxies /api to the Worker)
```

---

## Troubleshooting

| Problem | Fix |
|---|---|
| Dashboard loads but shows no stocks | First load runs a full scan (~30s). Wait, then reload. Check the Worker logs in the dashboard for fetch errors. |
| "Failed to fetch" / API errors | `VITE_API_URL` in Pages must be exactly the Worker URL (no trailing `/`). Redeploy Pages after changing it. |
| Stars/overrides disappear | They live in D1 — check the `DB` binding in `wrangler.toml` and that migrations were applied (`--remote`). |
| Cron not running | Workers dashboard → your Worker → **Triggers** — the two cron entries should be listed. The ET gate means nothing happens outside Mon–Fri 4 AM–8 PM ET. |
| Scan times out / 1102 error | Set the `HALAL_MAX_PER_SCAN` secret to `10` and redeploy the Worker. |
| Login loop on Webull links | That was the Muse problem this project fixes: open the **Pages** link in Safari (not inside Muse), log into Webull once in a second tab. |
| `database_id` error on deploy | You skipped Step 2 — run `wrangler d1 create` and paste the id into `wrangler.toml`. |

---

## Verification done before delivery (Dec 4, 2026)

- `npm install` clean (one fix: `@cloudflare/workers-types` pinned
  to the version Wrangler 4 requires).
- TypeScript clean for frontend **and** Worker (`npm run typecheck`).
- Production Vite build clean (305 KB JS, 27 KB CSS).
- `npm test`: **6/6 pass** — haram businesses flagged, unknown
  never guessed clean, overrides win both ways, all-5-pillars rule,
  List-2 any-one-of-three rule, ET session logic.
- D1 migrations applied locally with Wrangler: **10/10, all 7
  tables present** (`scan_rows`, `scan_meta`, `halal_tickers`,
  `business_overrides`, `starred`, + `d1_migrations`).
- Full live scan run against real Webull/Nasdaq/MX/Musaffa/Zoya:
  **200 rows stored in 35.3s, 181 clean / 14 haram / 5 unknown,
  List 2 halal 16** (coverage builds over scans, as designed),
  1 pillar qualifier in each list; `liveTick`, `getTickerDetail`
  (AAPL: $346.85, Webull quote page correct), `toggleStar` and
  `setBusinessOverride` all verified.
- `wrangler deploy --dry-run`: Worker bundles, D1 binding present.
- No Muse-only imports remain in the shipped code
  (`@hatch/space-sdk`, `ctx.db<>`, `ctx.tool.*` all gone — the only
  remaining mentions are comments explaining what was replaced).
- **Not verified here, be aware:** the live Worker could not be
  exercised from this sandbox (its outbound TLS is blocked by the
  sandbox proxy — `wrangler dev` returned a TLS error locally, while
  the same scan code run under Bun succeeded against the same live
  endpoints). Deploy it and run the Step 5 test — if the Worker
  logs show fetch errors on Cloudflare itself, that would be new
  information. Mobile rendering was checked by serving the built
  page (HTML/JS/CSS all 200) and confirming the responsive
  `max-w-2xl` layout and safe-area CSS are in the bundle, **not**
  with a real phone browser — check it on your iPhone in Step 5.
