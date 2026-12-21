# MTS Website — Runbook

How the standalone MTS website (halalmts.com) is wired, so nothing gets lost.
Last updated: Dec 18, 2026 (after the MTSFREE / $5.99 deploy).

## Live worker

- **Live worker: `mts`** — serves halalmts.com, www.halalmts.com, and
  mts.halalmts.workers.dev.
- The worker named **`halal-momentum-dashboard` is an OLD BACKUP. It is NOT
  live.** Never point domains or builds at it.

## Domains

- `halalmts.com` and `www.halalmts.com` are attached via the **Workers Domains
  API**, both pointing to service **`mts`** (production).
- They are **NOT** managed by `wrangler.toml` routes. The `custom_domain`
  routes block was removed from `wrangler.toml` on Dec 18 because it flipped
  the domains to the wrong worker. **Never re-add routes to wrangler.toml.**

## Deploy route (the only safe route)

1. Push to GitHub repo `sskmks/halal-momentum-dashboard`, branch `main`.
2. **Workers Builds** (build config attached to worker `mts`) builds and
   deploys automatically: build `npm run build`, deploy `npx wrangler deploy`.
3. Verify live (see checklist below) after every deploy.

**NEVER upload Worker `mts` code via the Cloudflare API script-upload route.**
It creates a version that drops the dashboard-set secret bindings
(`API_TOKEN`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`) — this happened
Dec 18 (versions 13–16) and took the paywall down. Deploys go through
GitHub → Builds, or the Cloudflare dashboard, only.

## Secrets and vars on worker `mts` (NAMES ONLY — values are write-only)

Secrets that must exist:

- `API_TOKEN`
- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`

Plain-text vars that must exist:

- `OWNER_EMAIL` (owner account gets free access forever)
- `PAYWALL_ENABLED` = `1`

Builds environment (on the `mts` build config):

- `VITE_API_TOKEN` — **must EQUAL the worker's `API_TOKEN`.** If one is
  rotated, rotate both together (via the Cloudflare dashboard) in the same
  session, then rebuild. Rotated together Dec 18, 2026. A mismatch breaks
  token-gated mutations (Mark clean/haram, refresh, sweeps, imports); reads
  are paywall-gated, not token-gated.

Note: `GET /workers/scripts/mts/secrets` reflects the *latest* version, not
the *deployed* one — an empty list there does not mean the live secrets are
gone. Check the deployed version's bindings instead.

## Stripe

- Live secret key named **`MTS website`** (Full access). The original key's
  value became unrecoverable on Dec 18 (Stripe never re-shows secret keys),
  so a **new key with the same name was created Dec 18** and the old key was
  expired. Only the current `MTS website` key in the Stripe dashboard is valid.
- Webhook endpoint: `https://mts.halalmts.workers.dev/api/stripe/webhook`
  (checkout.session.completed, subscription created/updated/deleted).
  Its signing secret is the worker's `STRIPE_WEBHOOK_SECRET`.
- Stripe Customer Portal handles manage/cancel.

## Pricing (current)

- **3-day FREE trial, then $5.99/month.**
- Codes **`MTSFREE`** and **`MTS99`** both give the free 3-day trial
  ($0 due today, card collected, `trial_period_days=3`).
- No code: $5.99 due today, then $5.99/month.

## Ask MTS helper chat (added Dec 19)

- Floating "Ask MTS" chat on the site, for visitors AND subscribers:
  `POST /api/askMts` is routed in `worker/src/index.ts` BEFORE the
  paywall gate on purpose. Do not move it into the paywalled Actions.
- Runs on the **Workers AI binding** (`[ai]` in wrangler.toml, model
  `@cf/meta/llama-3.2-3b-instruct`) — no external API key. If a deploy
  loses the `[ai]` binding, the helper falls back to a canned basics
  answer instead of erroring.
- Grounding/refusals live in `worker/src/assistant.ts`: answers come
  only from the embedded MTS info sheet; advice / fatwa / sensitive /
  off-topic asks are refused. Dec 20 (Shahid-approved): the sheet and
  deterministic answers DO name the halal sources printed on the
  site's halal tab — MX (Muslim Xchange), Musaffa, and Zoya
  (zoya.finance, NOT Zawya) — and source questions are answered
  deterministically before the model, with a safety net that
  replaces any Zawya hallucination. Dec 21 (Shahid-ordered):
  professional-answers upgrade — the sheet + deterministic answers
  now also cover contact (support@halalmts.com), account creation /
  sign-in, forgot password (honest: no reset feature exists yet —
  email support), technical help, stat cards, reading a row
  (RVOL/float), and update/market-hours basics; per-stock "Is X
  halal?" gets the label explanation (answered, not refused); and
  genuine declines use professional wording (apology + limit + what
  it can do) — "I can't help with that" is now only an internal
  model marker, rewritten before visitors see it, while the D1
  answered/refused status stays explicit and accurate.
  Dec 21 (Shahid-confirmed, second upgrade): Ask MTS now answers
  ANY question — general/off-topic questions go to the model as a
  general assistant instead of being refused — and answers stock
  questions from the site's OWN live scan: server.ts
  `getAssistantLiveData()` reuses the shared cached snapshot load +
  `buildDashboardFromSnapshot()` (no second pipeline, no external
  calls), and assistant.ts answers top-halal / top-clean / movers /
  per-ticker questions deterministically from it (real label,
  confirming source, price/gain/RVOL/float), injecting a compact
  live-data block into the model prompt for other live-looking
  questions. The only declines left: financial advice/predictions,
  fatwa/religious rulings, credentials/private data, and illegal or
  harmful requests. The model may never invent stock numbers — a
  stock not in the scan is answered "not in the current scan".
- Every exchange is logged to D1 table `assistant_questions`
  (migration `0015_assistant_questions`) with status `answered` or
  `refused`. To review unanswered questions, pull:
  `SELECT question, answer, created_at FROM assistant_questions WHERE status='refused' ORDER BY created_at DESC`.

## High Momentum view (added Dec 21, Shahid-confirmed)

- Third selector tile beside "halal" in `client/src/App.tsx`; the
  gate itself is pure logic in `client/src/momentum.ts`
  (unit-tested in `tests/momentum.test.ts`): a stock shows ONLY if
  ALL five pass — price $1–$25, gain ≥10% (the showing session's
  pctChange; same cut in every session, no lower pre-market cut),
  displayRvol ≥5x (Webull's live RVOL 10D; null fails — the plain
  rvol fallback does NOT pass), float (displaySharesOut ??
  sharesOut) under 20M, headline (newsAt) within 4 hours. Inside
  the view, a clean/halal side switch applies the side's usual
  rule on top. Same five rules as the Muse MTS scanner; derived
  client-side from the dashboard rows, no extra fetch, no server
  change. Detail-sheet badges follow the active side.

## Owner-only lock (added Dec 21, 2026 — Shahid's order)

- `OWNER_ONLY_LOCK = true` in `worker/src/billing.ts`: the site is
  closed to everyone except the owner account (`OWNER_EMAIL`) while
  Shahid fixes some problems. Non-owners cannot log in or register
  (403 + closed message, before any user/session is created), a
  signed-in non-owner sees a closed screen, and every data route
  (dashboard actions, Ask MTS, sign-in preview, billing) 403s for
  them. The owner uses the site exactly as before. NOTHING is
  deleted — accounts, sessions and data are untouched.
- **Lock allowlist (added Dec 21, 2026 — Shahid's order):**
  `LOCK_ALLOWED_EMAILS` in `billing.ts` currently holds exactly one
  extra account, `harrismehmood1@outlook.com`, which is treated
  exactly like the owner for access while the lock is on (sign-in,
  all data routes, Ask MTS; `/api/auth/me` reports `siteClosed:false`
  for his session so he never sees the black page). Everyone else
  stays locked out. Remove his line to revoke; matching is
  case-insensitive.
- **To reopen the site: set `OWNER_ONLY_LOCK = false`** (one line in
  `billing.ts`), commit, push — Workers Builds does the rest.

## Post-deploy verification checklist (run after ANY deploy)

1. `GET https://halalmts.com/api/auth/me`,
   `GET https://www.halalmts.com/api/auth/me`, and
   `GET https://mts.halalmts.workers.dev/api/auth/me` all return
   `paywallEnabled:true, stripeConfigured:true`.
2. Workers Domains API still shows `halalmts.com` and `www.halalmts.com`
   pointing to service **`mts`** (a build must never flip them).
3. The deployed version's bindings still include `API_TOKEN`,
   `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `OWNER_EMAIL`,
   `PAYWALL_ENABLED`.
4. Homepage HTML shows the current price ($5.99/month) in the meta
   description.
5. If any check fails: roll back to the previous good deployment in the
   dashboard first, then diagnose. Do not stack another deploy on a broken
   one.
