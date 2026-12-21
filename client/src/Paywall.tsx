import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { SocialLinks } from "./SocialLinks";

// Subscription gate. When the paywall is off (Stripe not connected
// yet) the dashboard renders exactly as before. When on, locked
// visitors see price + trial code + login, and no live data (the
// API itself returns 402 — this screen is not the only lock).

interface Me {
  paywallEnabled: boolean;
  // Free-with-account mode: sign-in required, every account entitled.
  freeWithAccount?: boolean;
  // Owner-only lock (Dec 21): site closed to everyone but the owner.
  siteClosed?: boolean;
  stripeConfigured: boolean;
  entitled: boolean;
  user: { email: string; entitled: boolean; isOwner: boolean } | null;
}

// The exact closed line shown to signed-out visitors (on the sign-in
// page) and to signed-in non-owners (on the closed screen).
const CLOSED_LINE = "MTS is temporarily closed — we're fixing a few things. Back soon.";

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
  // Owner-only lock (Dec 21): while siteClosed is on, a signed-in
  // non-owner gets the closed screen (no lists, no data) and a
  // signed-out visitor gets the normal sign-in page, which shows
  // the closed line under its header — the form still works for the
  // owner. The owner signed in falls through to the site as usual.
  if (me.siteClosed) {
    if (me.user && !me.user.isOwner) return <ClosedScreen email={me.user.email} />;
    if (!me.user) return <Paywall me={me} reload={load} />;
  }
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

// Owner-only lock: what a signed-in NON-owner sees — the closed
// line and a way out. No lists, no data (the API 403s them anyway).
function ClosedScreen({ email }: { email: string }) {
  const logout = async () => {
    await req("/api/auth/logout", {}).catch(() => null);
    window.location.reload();
  };
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center shadow-2xl">
        <div className="text-3xl font-black tracking-tight text-[var(--text)]">MTS</div>
        <div className="mt-1 text-sm text-[var(--dim)]">Halal Momentum — live</div>
        <p className="mt-5 text-[15px] font-semibold leading-snug text-[var(--text)]">{CLOSED_LINE}</p>
        <div className="mt-4 truncate text-xs text-[var(--dim)]">{email}</div>
        <button
          type="button"
          onClick={logout}
          className="mt-5 w-full rounded-xl bg-[var(--surface2)] px-4 py-3 text-base font-bold text-[var(--text)]"
        >
          Sign out
        </button>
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
          {me.siteClosed && (
            <div className="mt-5 rounded-xl bg-[var(--warn-bg)] px-4 py-2.5 text-sm font-semibold text-[var(--warn)]">
              {CLOSED_LINE}
            </div>
          )}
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
    </div>
  );
}
