import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, CircleHelp, Lock, ShieldCheck, ShieldX } from "lucide-react";
import { SocialLinks } from "./SocialLinks";

// Subscription gate. When the paywall is off (Stripe not connected
// yet) the dashboard renders exactly as before. When on, locked
// visitors see price + trial code + login, and no live data (the
// API itself returns 402 — this screen is not the only lock).

interface Me {
  paywallEnabled: boolean;
  // Free-with-account mode: sign-in required, every account entitled.
  freeWithAccount?: boolean;
  stripeConfigured: boolean;
  entitled: boolean;
  user: { email: string; entitled: boolean; isOwner: boolean } | null;
}

async function req<T>(path: string, body?: Record<string, unknown>): Promise<T> {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Failed (${res.status})`);
  return data;
}

export function Gate({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      // Returning from Stripe Checkout: confirm directly so access
      // does not wait on the webhook.
      const params = new URLSearchParams(window.location.search);
      const sessionId = params.get("session_id");
      if (params.get("checkout") === "success" && sessionId) {
        await req("/api/billing/confirm", { session_id: sessionId }).catch(() => null);
        window.history.replaceState(null, "", window.location.pathname);
      }
      setMe(await req<Me>("/api/auth/me"));
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Never blank: if the check itself fails, show the dashboard and
  // let the API decide (it still 402s when the paywall is enforced).
  if (failed) return <>{children}</>;
  if (!me) return null; // boot shell in index.html covers this beat
  if (!me.paywallEnabled || me.entitled) {
    return (
      <>
        {children}
        {me.paywallEnabled && me.user && (
          <AccountButton email={me.user.email} isOwner={me.user.isOwner} showBilling={!me.freeWithAccount} />
        )}
      </>
    );
  }
  return <Paywall me={me} reload={load} />;
}

function AccountButton({ email, isOwner, showBilling = true }: { email: string; isOwner: boolean; showBilling?: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const portal = async () => {
    setBusy(true);
    try {
      const { url } = await req<{ url: string }>("/api/billing/portal", {});
      window.location.href = url;
    } catch {
      setBusy(false);
    }
  };
  const logout = async () => {
    await req("/api/auth/logout", {}).catch(() => null);
    window.location.reload();
  };
  // Stacked ABOVE the floating Ask MTS pill (fixed right-4 bottom-4,
  // ~36px tall): bottom 68px leaves a clear gap so both controls stay
  // fully visible and tappable at any width.
  return (
    <div className="fixed bottom-[68px] right-4 z-50 text-right">
      {open && (
        <div className="mb-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 text-left shadow-xl">
          <div className="mb-2 max-w-[220px] truncate text-xs text-[var(--dim)]">{email}</div>
          {!isOwner && showBilling && (
            <button type="button" disabled={busy} onClick={portal} className="mb-1 block w-full rounded-lg bg-[var(--surface2)] px-3 py-2 text-sm font-semibold text-[var(--text)]">
              Manage / cancel
            </button>
          )}
          <button type="button" onClick={logout} className="block w-full rounded-lg bg-[var(--surface2)] px-3 py-2 text-sm font-semibold text-[var(--text)]">
            Log out
          </button>
        </div>
      )}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-bold text-[var(--dim)] shadow"
      >
        Account
      </button>
    </div>
  );
}

// ---------- sign-in preview ----------
//
// Signed-out teaser under the form: the top 5 rows of the halal
// view from POST /api/preview (public route — the worker trims the
// stored snapshot to 5 minimal rows server-side; the full list
// stays behind sign-in). Rows mirror the dashboard's StockRow
// (status label above ticker, ticker + country, price, % pill)
// using the same theme.css classes. If the fetch fails or the
// snapshot is empty the preview renders nothing — the form never
// depends on it.

interface PreviewRowData {
  ticker: string;
  country: string | null;
  label: "halal" | "clean" | "haram" | "unknown";
  price: number;
  pctChange: number;
}
interface PreviewData {
  rows: PreviewRowData[];
  marketOpen: boolean;
  live: boolean;
  asOf: string | null;
}

const fmtPreviewPrice = (n: number) => `$${n.toFixed(2)}`;
const fmtPreviewPct = (n: number) => `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;

/* Same pill as App.tsx's StatusLabel, keyed by the label kind the
   preview endpoint returns (it applies statusLabelKind's priority
   server-side). */
function PreviewLabel({ kind }: { kind: PreviewRowData["label"] }) {
  const base = "badge-3d inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-px text-[8.5px] font-bold tracking-wide ring-1 ring-inset";
  switch (kind) {
    case "halal":
      return <span className={`${base} bg-[var(--halal-bg)] text-[var(--accent)] ring-[var(--accent)]/30`}><ShieldCheck size={9} strokeWidth={2.75} className="shrink-0" aria-hidden /><span>halal</span></span>;
    case "clean":
      return <span className={`${base} bg-[var(--warn-bg)] text-[var(--warn)] ring-[var(--warn)]/30`}><ShieldCheck size={9} strokeWidth={2.75} className="shrink-0" aria-hidden /><span>clean</span></span>;
    case "haram":
      return <span className={`${base} bg-[var(--loss-bg)] text-[var(--loss)] ring-[var(--loss)]/30`}><ShieldX size={9} strokeWidth={2.75} className="shrink-0" aria-hidden /><span>haram</span></span>;
    case "unknown":
      return <span className={`${base} bg-[var(--surface2)] text-[var(--dim)] ring-white/10`}><CircleHelp size={9} strokeWidth={2.75} className="shrink-0" aria-hidden /><span>unknown</span></span>;
  }
}

/* Same pill as App.tsx's PctPill. */
function PreviewPctPill({ pct }: { pct: number }) {
  const up = pct >= 0;
  return (
    <span className="pct-pill" style={{
      background: up ? "linear-gradient(180deg, rgba(18,214,154,0.28), rgba(0,192,135,0.13))" : "linear-gradient(180deg, rgba(255,110,110,0.26), rgba(255,92,92,0.12))",
      color: up ? "var(--gain)" : "var(--loss)",
    }}>
      {up ? <ArrowUpRight size={13} strokeWidth={3} aria-hidden /> : <ArrowDownRight size={13} strokeWidth={3} aria-hidden />}
      {fmtPreviewPct(pct)}
    </span>
  );
}

function SigninPreview({ freeMode }: { freeMode: boolean }) {
  const [data, setData] = useState<PreviewData | null>(null);
  useEffect(() => {
    let cancelled = false;
    req<PreviewData>("/api/preview", {})
      .then((d) => { if (!cancelled) setData(d); })
      .catch(() => { /* preview is a bonus — the form never depends on it */ });
    return () => { cancelled = true; };
  }, []);
  if (!data || data.rows.length === 0) return null;
  // Market state in the dashboard header's own words (HeaderClock).
  const marketText = data.live ? "LIVE" : data.marketOpen ? "Market Open" : "Market Closed";
  return (
    <div className="mt-5 w-full max-w-sm rounded-3xl border border-[var(--border)] bg-[var(--surface)] py-2 shadow-2xl">
      <div className="flex items-center justify-end gap-1.5 px-4 pb-1 pt-1.5">
        <span className="inline-block h-2 w-2 rounded-full" style={{ background: data.live ? "var(--gain)" : "var(--warn)" }} aria-hidden />
        <span className="text-[11px] font-bold tracking-wide" style={{ color: data.live ? "var(--gain)" : "var(--dim)" }}>{marketText}</span>
      </div>
      {data.rows.map((r) => (
        <div key={r.ticker} className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-2">
          <span className="mts-symbol">
            <span className="mts-symbol-label"><PreviewLabel kind={r.label} /></span>
            <span className="mts-symbol-main">
              <span className="num text-[15px] font-bold tracking-tight">{r.ticker}</span>
              {r.country ? <span className="text-[11px] font-semibold text-[var(--dim)]">{r.country}</span> : null}
            </span>
          </span>
          <span className="mts-pricepct">
            <span className="num text-[14px] font-bold leading-tight">{fmtPreviewPrice(r.price)}</span>
            <PreviewPctPill pct={r.pctChange} />
          </span>
        </div>
      ))}
      {/* Locked remainder: faded placeholder bars only — no tickers,
          no numbers, nothing invented. */}
      <div aria-hidden className="select-none px-4 py-2 opacity-40 blur-[1.5px]">
        {[0, 1, 2].map((i) => (
          <div key={i} className="mb-2 h-[34px] rounded-lg bg-[var(--surface2)] last:mb-0" />
        ))}
      </div>
      <div className="flex items-center justify-center gap-1.5 px-4 pb-2 pt-1 text-center text-xs font-semibold text-[var(--dim)]">
        <Lock size={12} aria-hidden />
        {freeMode ? "Create a free account to see the full list." : "Sign up to see the full list."}
      </div>
    </div>
  );
}

function Paywall({ me, reload }: { me: Me; reload: () => Promise<void> }) {
  const [mode, setMode] = useState<"register" | "login">("register");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const loggedIn = Boolean(me.user);
  // Free-with-account mode: sign-in only — no price, no code, no
  // checkout. A signed-in user is entitled, so auth alone unlocks.
  const freeMode = Boolean(me.freeWithAccount);
  // MTS99 is a retired code that now aliases to the same free trial.
  const isFreeCode = ["MTSFREE", "MTS99"].includes(code.trim().toUpperCase());

  const checkout = async (trialCode: string) => {
    const { url } = await req<{ url: string }>("/api/billing/checkout", trialCode ? { code: trialCode } : {});
    window.location.href = url;
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (!loggedIn) {
        await req(`/api/auth/${mode}`, { email, password });
      }
      if (freeMode) {
        // Entitled the moment the session exists — reload /me and
        // the Gate swaps this screen for the dashboard.
        await reload();
        setBusy(false);
        return;
      }
      await checkout(code.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setBusy(false);
      void reload();
    }
  };

  const input =
    "w-full rounded-xl border border-[var(--border)] bg-[var(--surface2)] px-4 py-3 text-base text-[var(--text)] outline-none focus:border-[var(--accent)]";

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-4 py-10">
      <p className="mb-5 w-full max-w-sm text-center text-[15px] font-semibold leading-snug text-[var(--text)]">
        Live momentum stocks, checked first — clean business and halal only.
      </p>
      <form onSubmit={submit} className="w-full max-w-sm rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-2xl">
        <div className="text-center">
          <div className="text-3xl font-black tracking-tight text-[var(--text)]">MTS</div>
          <div className="mt-1 text-sm text-[var(--dim)]">Halal Momentum — live</div>
          {freeMode ? (
            <div className="mt-5 text-sm font-semibold text-[var(--accent)]">
              Free — just sign in.
            </div>
          ) : (
            <>
              <div className="mt-5 text-4xl font-black text-[var(--text)]">
                $5.99<span className="text-base font-semibold text-[var(--dim)]">/month</span>
              </div>
              <div className="mt-2 text-sm font-semibold text-[var(--accent)]">
                Code MTSFREE: free for 3 days, then $5.99/month
              </div>
              <div className="mt-1 text-xs text-[var(--dim)]">Cancel anytime.</div>
            </>
          )}
        </div>

        <div className="mt-6 space-y-3">
          {!loggedIn && (
            <>
              <input className={input} type="email" required autoComplete="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
              <input className={input} type="password" required minLength={8} autoComplete={mode === "register" ? "new-password" : "current-password"} placeholder="Password (8+ characters)" value={password} onChange={(e) => setPassword(e.target.value)} />
            </>
          )}
          {!freeMode && (
            <input className={input} type="text" autoComplete="off" placeholder="Trial code (optional)" value={code} onChange={(e) => setCode(e.target.value)} />
          )}
        </div>

        {error && <div className="mt-3 rounded-xl bg-[var(--loss-bg)] px-4 py-2.5 text-sm font-semibold text-[var(--loss)]">{error}</div>}

        <button
          type="submit"
          disabled={busy}
          className="mt-5 w-full rounded-xl bg-[var(--accent)] px-4 py-3.5 text-base font-black text-black disabled:opacity-60"
        >
          {freeMode
            ? busy
              ? "Signing in…"
              : mode === "register"
                ? "Create free account"
                : "Log in"
            : busy
              ? "Opening secure checkout…"
              : isFreeCode
                ? "Start 3 days free"
                : "Subscribe — $5.99/month"}
        </button>
        {!freeMode && (
          <div className="mt-2 text-center text-xs text-[var(--dim)]">
            {isFreeCode
              ? "$0 today, then $5.99/month after 3 days unless you cancel."
              : "$5.99 today, then $5.99/month. Cancel anytime."}
          </div>
        )}

        {!loggedIn && (
          <button
            type="button"
            onClick={() => setMode(mode === "register" ? "login" : "register")}
            className="mt-4 w-full text-center text-sm font-semibold text-[var(--dim)]"
          >
            {mode === "register" ? "Already have an account? Log in" : "New here? Create account"}
          </button>
        )}
        {loggedIn && (
          <div className="mt-4 text-center text-xs text-[var(--dim)]">{me.user?.email}</div>
        )}

        <div className="mt-6 border-t border-[var(--border)] pt-4 text-center text-[11px] leading-relaxed text-[var(--dim2)]">
          Screening tool only — not financial advice, not a fatwa. Trading involves risk; you make your own decisions.
        </div>

        <SocialLinks className="mt-4 justify-center" />
      </form>
      <SigninPreview freeMode={freeMode} />
    </div>
  );
}
