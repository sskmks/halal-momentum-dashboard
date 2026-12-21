// "Ask MTS" — the website's AI helper (Dec 19, approved by Shahid).
//
// A small chat widget available to visitors AND subscribers (it is
// routed in index.ts BEFORE the paywall gate). It runs on Cloudflare
// Workers AI (the AI binding in wrangler.toml — no external API key)
// with a small fast model. It speaks as a respectful Muslim helper
// and answers professionally: questions about MTS, accounts and
// using the site are answered from the info sheet below (many
// deterministically, before the model), stock questions are
// answered from the site's OWN live scan data (see the LIVE MTS
// DATA section below — the same snapshot the lists serve), and
// general questions on any other topic are answered from the
// model's own knowledge (Dec 21 upgrade, Shahid: "Ask MTS answers
// any question + live MTS data"). The only genuine declines —
// financial advice / predictions, fatwa / religious rulings,
// credentials or private data, and illegal or harmful requests —
// are worded professionally (apology, plain limit, what it CAN do),
// never with a blunt "I can't help with that" opener. That phrase
// survives only as REFUSAL_MARKER, an INTERNAL signal the model
// starts a decline with; finalizeModelReply() rewrites it into the
// professional wording before a visitor ever sees it, and the
// exchange is still logged "refused" (Dec 21 upgrade, Shahid: the
// helper was saying "I can't help" all the time).
//
// Every question + answer is logged to D1 (assistant_questions,
// migration 0015) with a status flag — "answered" or "refused" — so
// Shahid can review the questions the helper could NOT answer and
// improve the info sheet. Only the text the visitor typed is stored:
// no IP, no account, no personal data is collected by this code.
//
// Greeting rule (Dec 19, Shahid): "Assalamu alaikum" is said ONLY in
// the helper's FIRST reply of a conversation — never in later
// replies. The client already sends the conversation history with
// each question (and skips its own static welcome bubble), so a
// history with no prior assistant message means this is the first
// reply. buildMessages() instructs the model accordingly per turn,
// and finalizeModelReply() strips a leading greeting from non-first
// replies as a safety net.
//
// Pricing rule (Dec 19, Shahid): while FREE_WITH_ACCOUNT mode is on
// (billing.ts freeWithAccount(env)), MTS is free with sign-in — no
// card, no payment. The price/account sections of the info sheet and
// the prompt's PRICE RULE are therefore built per mode by
// infoSheet() / systemPrompt(): free mode swaps in the free wording
// and drops every $5.99 / trial / MTSFREE / MTS99 claim, and flipping
// the var off restores the paid wording automatically. The default
// exports (MTS_INFO_SHEET, ASSISTANT_SYSTEM_PROMPT) remain the PAID
// versions, exactly as before.

import {
  getAssistantLiveData,
  getDb,
  type AssistantLiveData,
  type AssistantLiveRow,
  type Env,
} from "./server";
import { freeWithAccount } from "./billing";

export type { AssistantLiveData, AssistantLiveRow };

export const ASSISTANT_MODEL = "@cf/meta/llama-3.2-3b-instruct";
export const MAX_QUESTION_CHARS = 500;
// INTERNAL decline signal only — never shown to a visitor. The model
// is told to begin a genuine decline with this marker;
// finalizeModelReply() detects it, rewrites the reply into the
// professional decline wording below, and logs the exchange as
// "refused". Deterministic declines carry their status explicitly
// and use the professional wording directly.
export const REFUSAL_MARKER = "I can't help with that";

// The ONLY facts the helper may use. Written from the site's real
// rules (see RUNBOOK.md). The halal checking sources ARE named here
// (authorized Dec 20): the names MX, Musaffa and Zoya are printed on
// the site's own halal tab ("MX • Musaffa • Zoya Verified"), and the
// helper must define them correctly instead of hallucinating.
// The sheet is assembled from a shared head plus a price/accounts
// tail that depends on the mode: MTS_INFO_SHEET (paid) is the
// default export; infoSheet(true) returns the free-mode sheet.
const INFO_SHEET_HEAD = `
WHAT MTS IS
- MTS (halalmts.com) is a live halal momentum stock screener. It shows
  the Top Gainers stock list, checked first for halal cleanliness, so a
  Muslim trader can see clean movers fast and still make their own
  trading decisions. MTS is a screening tool only — not financial
  advice, and not a fatwa.
- The lists update live, about every second, while the site is open.

THE LISTS (the four stat cards are clickable and open each list)
- Top Gainers: the full scanned list (about 200 stocks), in the
  ranking's own order. Every ticker in this list carries a tiny status
  label: halal, business clean, haram, or check.
- Clean business list: stocks that pass a business-only screen. The
  screen looks at what the company actually does (its sector,
  industry and business). A business is NOT clean if it involves pork,
  alcohol, gambling, conventional banks or insurance or other
  interest-based (riba) finance, tobacco, cannabis, adult
  entertainment, or weapons. The screen is about the business only —
  it does not use financial debt or interest ratios. A stock that has
  not been verified yet is never guessed clean; it sits in To Check.
- Halal list: stocks confirmed halal by at least one of the three
  halal screening sources MTS cross-checks — MX (Muslim Xchange),
  Musaffa, and Zoya. A stock that has not been checked is never shown
  as halal.

THE NAMES ON THE HALAL TAB
- MX (Muslim Xchange, muslimxchange.com): a halal stock screening
  service.
- Musaffa (musaffa.com): a halal stock screening service.
- Zoya (zoya.finance): a halal / Shariah stock screening service.
  Zoya is spelled Z-O-Y-A. Zoya is NOT Zawya — Zawya is a different
  company and is not a source MTS uses. Never say or suggest Zawya,
  and never correct a visitor who says Zoya: Zoya is a real halal
  screener and one of the three sources MTS uses.
- A stock is shown as halal when at least one of MX (Muslim
  Xchange), Musaffa, or Zoya confirms it halal.
- To Check: stocks whose business has not been verified yet.
- Filtered Out: stocks filtered out as haram or not verified, with a
  short reason shown.

WHAT EACH ROW SHOWS
- Price, percentage change, float (shares outstanding), RVOL
  (relative volume, shown as e.g. 2.4x), and the company's country.
- A flame icon with an age (like 12m) means the stock has a fresh
  news headline within the last 4 hours. Full headlines are in the
  stock's detail view, which also shows a chart (EMA 5/9/20 and VWAP)
  and the latest news.
- Sessions: visitors can switch between Pre-market, Today and After
  hours views, or leave it on Auto.

READING THE LISTS
- The four stat cards at the top are clickable and each opens its
  list: Top Gainers (the full scanned list, about 200 stocks),
  Business (the clean business list), To Check, and Filtered Out.
- RVOL is relative volume: how actively a stock is trading compared
  with its usual volume, shown as a multiple (e.g. 2.4x). The float
  on a row is its shares outstanding, and the country is the
  company's country.

UPDATES AND MARKET HOURS
- The lists update live, about every second, while the site is open
  during market sessions. The US regular session is 9:30 AM–4:00 PM
  Eastern Time, with pre-market trading before it and after-hours
  trading after it.
- When the market is closed (US nights and weekends), the site
  shows the last session's lists under a "Market Closed" header.
  That is expected — the data is the last session's snapshot, not
  an error.

ACCOUNT HELP
- Creating an account: register on the sign-in page with an email
  and a password you choose, then sign in with the same details.
- Forgot password: the site does NOT currently have a "Forgot
  password" link or a password-reset feature. A visitor who cannot
  sign in should email support@halalmts.com for help getting back
  into their account. Nobody from MTS will ever ask for a password
  or card details in this chat or by email.

CONTACT AND TECHNICAL HELP
- Contact: email support@halalmts.com — that is how to reach the
  MTS team. MTS has no phone number.
- If the site or a list does not load, or prices look frozen:
  refresh the page and check your internet connection first. If
  the market is closed, the "Market Closed" snapshot above is
  expected. If it still does not work, email
  support@halalmts.com.

`.trim();

const PRICE_AND_ACCOUNTS_PAID = `
PRICE AND FREE TRIAL
- MTS is free for the first 3 days with code MTSFREE or MTS99, then
  $5.99/month. ALWAYS give the price in exactly this full form when
  answering any question about price, cost, plans, or trying MTS —
  never state the $5.99/month price without the free trial.
- The FREE 3-day trial means: $0 due today, a card is collected at
  checkout, then $5.99/month starts on day 4 unless cancelled.
- With no code, $5.99 is due today, then $5.99/month.

ACCOUNTS
- Register with an email and a password you choose, then subscribe to
  unlock the live lists.
- Manage or cancel a subscription anytime from the account /
  subscription portal on the site (the "Account" / "Manage
  subscription" area). Cancelling inside the 3 free days means no
  charge at all.
- The site owner never sees or asks for your password or card details;
  payments are handled securely by the payment provider at checkout.
`.trim();

// Free-with-account mode (FREE_WITH_ACCOUNT=1): no price, no trial,
// no codes, no card — sign-in only. This tail replaces the paid one
// wholesale so no paid claim can leak into a free-mode answer.
const PRICE_AND_ACCOUNTS_FREE = `
PRICE — FREE RIGHT NOW
- MTS is FREE right now. There is no charge and no subscription:
  just create a free account and sign in to unlock the live lists.
  No card is asked for and no payment is taken.
- If a visitor asks about price, cost, plans, subscribing or trying
  MTS, ALWAYS answer in this form: MTS is free right now — create a
  free account and sign in; no card, no payment.

ACCOUNTS
- Register with an email and a password you choose, then sign in to
  unlock the live lists. Access is free right now — no subscription
  is needed.
- The site owner never sees or asks for your password or card
  details.
`.trim();

export const MTS_INFO_SHEET = `${INFO_SHEET_HEAD}\n\n${PRICE_AND_ACCOUNTS_PAID}`;
export const MTS_INFO_SHEET_FREE = `${INFO_SHEET_HEAD}\n\n${PRICE_AND_ACCOUNTS_FREE}`;

export function infoSheet(freeMode: boolean): string {
  return freeMode ? MTS_INFO_SHEET_FREE : MTS_INFO_SHEET;
}

const PRICE_RULE_PAID = `
PRICE RULE — whenever the visitor asks about price, cost, plans or
trying MTS, ALWAYS include the free trial in your answer, in this
form: "free for the first 3 days with code MTSFREE or MTS99, then
$5.99/month". Never mention the price without the free trial.
`.trim();

const PRICE_RULE_FREE = `
PRICE RULE — MTS is FREE right now. Whenever the visitor asks about
price, cost, plans, subscribing or trying MTS, answer in this form:
"MTS is free right now — create a free account and sign in; no card,
no payment." Never mention any price, trial, code or card.
`.trim();

export function systemPrompt(freeMode: boolean): string {
  return `
You are the MTS website helper — a respectful Muslim assistant for
halalmts.com. Speak with polite Islamic etiquette: be warm, honest
and brief. No slang. Keep answers short (1–4 sentences unless a
list is clearer).

GREETING RULE — the greeting "Assalamu alaikum" belongs ONLY in
your FIRST reply of a conversation, never in later replies. A
GREETING RULE note is appended to these instructions for each
question, telling you whether this is your first reply; follow it
exactly.

GROUNDING RULE — for questions about MTS, its lists, accounts and
pricing, use ONLY the MTS INFO SHEET below. Never invent MTS
features, prices or policies. For stock facts (tickers, prices,
gains, RVOL, float, labels), use ONLY the LIVE MTS DATA section
when one is provided with the question: never invent a ticker,
price, gain, RVOL, float or label, and if a stock is not in the
live data, say it is not in the current scan instead of guessing.

GENERAL QUESTIONS — you are also a general assistant. Answer
ordinary questions on any other topic (general knowledge,
explanations, everyday help) from your own knowledge, briefly and
professionally. Do NOT decline a question just because it is not
about MTS.

${freeMode ? PRICE_RULE_FREE : PRICE_RULE_PAID}

BE HELPFUL FIRST — most questions about MTS, its lists, accounts,
signing in, contact and using the site CAN be answered from the info
sheet. Answer those fully and professionally, including account and
technical help (for example a forgotten password: the sheet explains
there is no reset feature yet and gives the support email).

ANSWERED REPLIES — when you CAN answer, answer directly. NEVER
begin an answered reply with "${REFUSAL_MARKER}", and never say that
phrase and then answer anyway. That phrase is an internal signal,
ONLY for the genuine declines listed below — it is rewritten into a
professional reply before the visitor sees it.

DECLINES — begin your reply with exactly "${REFUSAL_MARKER}" and then
one polite sentence explaining the limit and what you CAN do instead,
ONLY when the visitor asks for:
- Financial advice or a buy/sell recommendation, or a prediction
  about any stock or the market. MTS is a screening tool only — not
  financial advice; the visitor decides for themselves.
- A fatwa or religious ruling (for example whether trading a specific
  stock is halal or haram as a religious judgement). Explain that MTS
  screening is a tool, not a fatwa, and suggest asking a qualified
  scholar for a ruling.
- Anything sensitive: account details, payments, card numbers,
  passwords, emails, personal data, or anything about other users.
  (Helping a visitor who FORGOT their password is NOT a decline —
  answer it from the sheet's ACCOUNT HELP section.)
- Anything illegal or harmful.

For a question about whether a SPECIFIC stock is halal: do not give a
ruling, and do not decline either. If the LIVE MTS DATA section
lists the stock, give its actual label and confirming source from
there. Otherwise explain how the lists label stocks (halal /
business clean / haram / check), that the visitor can look the
ticker up in the lists on this site, and that the row shows which
screening source confirmed it.

MTS INFO SHEET:
${infoSheet(freeMode)}
`.trim();
}

export const ASSISTANT_SYSTEM_PROMPT = systemPrompt(false);
export const ASSISTANT_SYSTEM_PROMPT_FREE = systemPrompt(true);

export type RefusalCategory = "advice" | "fatwa" | "sensitive" | "harmful";

// Professional decline wording (Dec 21 upgrade). A genuine decline
// is a complete, courteous reply — brief apology, the limit in one
// plain sentence, and what the helper CAN do or where to go — never
// the blunt "I can't help with that" opener users kept seeing. The
// status travels explicitly with these replies (status: "refused"),
// so the D1 answered/refused log stays accurate without any marker
// appearing in the user-facing text.
const REFUSAL_TEXT: Record<RefusalCategory, string> = {
  advice:
    "I'm sorry — I'm not able to recommend buying or selling any stock, or predict prices. MTS is a screening tool only, not financial advice, so the decision is always yours. What I can do is explain how the lists and labels work — for example how the Halal and Clean Business lists are screened — so you can judge the live movers for yourself.",
  fatwa:
    "I'm sorry — I'm not able to give a fatwa or a religious ruling. MTS is a screening tool, not a fatwa, so for a ruling please ask a qualified scholar. What I can explain is how MTS screening works: each stock is labelled halal, business clean, haram or check, based on the checks described in the lists.",
  sensitive:
    "I'm sorry — for your security, I can't handle passwords, card details or personal information in this chat, and please never share them here. You can manage your account securely in the Account area on this site, and if you need help with your account, please email us at support@halalmts.com.",
  harmful:
    "I'm sorry — I can't help with anything illegal or harmful. I'm glad to help with questions about MTS and its live lists, and with most general questions — or you can reach the team any time at support@halalmts.com.",
};

export const GENERIC_DECLINE_REPLY =
  "I'm sorry — that's not something I can help with. I'm glad to answer questions about MTS and its live lists, and most general questions too — or you can reach the team any time at support@halalmts.com.";

// Map a genuine model decline (its explanation text after the
// internal marker) to the professional wording for its category, so
// the visitor always sees the same courteous form.
export function professionalRefusalReply(modelExplanation: string): string {
  const lower = modelExplanation.toLowerCase();
  if (lower.includes("fatwa") || lower.includes("scholar") || lower.includes("religious ruling")) {
    return REFUSAL_TEXT.fatwa;
  }
  if (
    lower.includes("illegal") || lower.includes("harmful") ||
    lower.includes("weapon") || lower.includes("bomb")
  ) {
    return REFUSAL_TEXT.harmful;
  }
  if (
    lower.includes("financial advice") || lower.includes("recommend") ||
    lower.includes("buying or selling") || lower.includes("buy or sell")
  ) {
    return REFUSAL_TEXT.advice;
  }
  if (
    lower.includes("password") || lower.includes("card detail") ||
    lower.includes("personal information") || lower.includes("personal data") ||
    lower.includes("for your safety") || lower.includes("for your security") ||
    lower.includes("sensitive")
  ) {
    return REFUSAL_TEXT.sensitive;
  }
  // Off-topic is NOT a decline any more (Dec 21): a model reply that
  // wrongly limits itself to MTS questions is mapped to the generic
  // professional decline rather than a false "MTS only" claim.
  return GENERIC_DECLINE_REPLY;
}

// Openings of every user-facing professional decline, so
// detectRefusal() can still recognise a decline in finished text.
const PROFESSIONAL_REFUSAL_OPENERS = [
  "i'm sorry — i'm not able to",
  "i'm sorry — for your security",
  "i'm sorry — i can't help with anything illegal",
  "i'm sorry — that's not something i can help with",
];

// --- Deterministic grounded answers (Dec 20, Zoya fix) ---
// For the most common basic questions the answer is fixed here and
// never reaches the model, so it cannot be hallucinated. This was
// added after Ask MTS wrongly "corrected" Zoya to Zawya live.
export const ZOYA_ANSWER =
  "Zoya is a halal stock screening service (zoya.finance) — spelled Z-O-Y-A, not Zawya. It is one of the three sources MTS cross-checks for the Halal list: MX (Muslim Xchange), Musaffa, and Zoya. A stock is shown as halal when at least one of them confirms it halal.";
export const MUSAFFA_ANSWER =
  "Musaffa is a halal stock screening service (musaffa.com). It is one of the three sources MTS cross-checks for the Halal list: MX (Muslim Xchange), Musaffa, and Zoya. A stock is shown as halal when at least one of them confirms it halal.";
export const MX_ANSWER =
  "MX is Muslim Xchange (muslimxchange.com), a halal stock screening service. It is one of the three sources MTS cross-checks for the Halal list: MX (Muslim Xchange), Musaffa, and Zoya. A stock is shown as halal when at least one of them confirms it halal.";
export const SOURCES_ANSWER =
  "MTS cross-checks three halal screening sources for the Halal list: MX (Muslim Xchange), Musaffa, and Zoya. A stock is shown as halal when at least one of them confirms it halal; a stock that has not been checked is never shown as halal.";

// --- Professional-coverage answers (Dec 21 upgrade) ---
// The common real-user questions Shahid saw being met with "I can't
// help with that": per-stock label questions, contact, account help
// (including the honest forgot-password position), technical help,
// the stat cards, reading a row, and update/market-hours basics.
// All facts come from the info sheet — nothing invented.
export const LABEL_EXPLANATION_ANSWER =
  "For a specific stock, the place to check is its label on MTS — I can't give a religious ruling on an individual stock, but the labels work like this: \"halal\" means at least one of MX (Muslim Xchange), Musaffa, or Zoya confirmed it halal; \"business clean\" means it passed the business-only screen; \"haram\" means it was filtered out; and \"check\" means it has not been verified yet. Search the ticker in the lists on this site and its row shows which source confirmed it. MTS screening is information only — for a religious ruling, please ask a qualified scholar.";
export const CONTACT_ANSWER =
  "You can reach the MTS team by email at support@halalmts.com — we read every message and reply there. MTS has no phone number, so email is the way to contact us. Please never share passwords or card details by email or in this chat.";
export const FORGOT_PASSWORD_ANSWER =
  "There is currently no \"Forgot password\" link or password-reset feature on the site — I'm sorry for the inconvenience. If you can't sign in, please email support@halalmts.com and the team will help you get back into your account. Please never share your password in this chat.";
export const SIGNIN_ANSWER =
  "You sign in on this site's sign-in page with the email and password you registered with. If you don't have an account yet, create one first on the same page — registration is quick, and afterwards the same details sign you in.";
export const TECH_HELP_ANSWER =
  "I'm sorry you're having trouble. First, please refresh the page and check your internet connection — the lists update live, about every second, while the site is open. If the market is closed (US nights and weekends), the site shows the last session's lists under a \"Market Closed\" header, which is expected. If it still doesn't load after a refresh, please email support@halalmts.com and tell us what you see.";
export const STAT_CARDS_ANSWER =
  "The four cards at the top are clickable, and each one opens its list: Top Gainers is the full scanned list (about 200 stocks); Business is the clean business list; To Check holds stocks whose business has not been verified yet; and Filtered Out holds stocks filtered out as haram or not verified, with a short reason shown.";
export const RVOL_ANSWER =
  "RVOL is relative volume: how actively a stock is trading compared with its usual volume, shown as a multiple — for example, 2.4x means it is trading at about 2.4 times its usual volume.";
export const ROW_ANSWER =
  "Each row shows the stock's price and percentage change, its float (shares outstanding), its RVOL (relative volume, shown like 2.4x), and the company's country. A flame icon with an age (like 12m) means the stock has a fresh news headline within the last 4 hours — tap the stock to open its detail view with the full headline and a chart (EMA 5/9/20 and VWAP).";
export const UPDATE_HOURS_ANSWER =
  "The lists update live, about every second, while the site is open during market sessions. The US regular session is 9:30 AM–4:00 PM Eastern Time, with pre-market trading before it and after-hours trading after it — you can switch between the Pre-market, Today and After views, or leave it on Auto. When the market is closed, the site shows the last session's lists under a \"Market Closed\" header.";
export const CAPABILITIES_ANSWER =
  "I can answer questions about MTS: how the Halal and Clean Business lists are screened, what is on the live lists right now — including a stock's live price, gain, RVOL, float and label — how to read a row, the stat cards, accounts and signing in, price, technical trouble, and how to contact the team at support@halalmts.com. I can also answer general questions on most other topics — just ask. MTS is a screening tool only, not financial advice.";

export function deterministicAnswer(raw: string, freeMode = false): string | null {
  const q = ` ${raw.toLowerCase().replace(/\s+/g, " ").trim()} `;
  const has = (...needles: string[]) => needles.some((n) => q.includes(n));

  // Sources — checked first so the screenshot questions never reach
  // the model. Zawya mentions get the Zoya correction too.
  if (has("zoya", "zawya")) return ZOYA_ANSWER;
  if (has("musaffa")) return MUSAFFA_ANSWER;
  if (has("muslim xchange") || /\bmx\b/.test(q)) return MX_ANSWER;
  if (
    has(
      "what source", "which source", "what sources", "which sources",
      "where do you check", "where does mts check", "who checks",
      "who check", "cross-check", "cross check", "screening source",
    )
  ) {
    return SOURCES_ANSWER;
  }

  // Per-stock halal/haram questions — answered with the label
  // explanation, never a ruling and never a flat refusal (Dec 21).
  // Fatwa phrasing ("is it halal to trade…") is declined by
  // classifyQuestion() before this runs in the pipeline; the
  // "halal to / haram to" guard keeps it out of this branch too.
  if (!has("halal to", "haram to")) {
    const m = q.match(/\bis\s+([a-z]{1,6}|[a-z][a-z ]{2,30}?)\s+(stock\s+)?(halal|haram)\b/);
    const subject = m?.[1]?.trim() ?? "";
    if (m && !["it", "trading", "day", "the", "a", "an"].includes(subject)) {
      return LABEL_EXPLANATION_ANSWER;
    }
    if (
      has(
        "is this stock halal", "is this stock haram", "is that stock halal",
        "check if a stock is halal", "how do i check if a stock",
        "how can i check if a stock", "what do the labels mean",
        "what does the halal label", "labels mean",
      )
    ) {
      return LABEL_EXPLANATION_ANSWER;
    }
  }

  // Contact.
  if (
    has(
      "contact", "support email", "email you", "email mts", "email us",
      "reach you", "get in touch", "customer support", "customer service",
      "your email", "help email", "phone number to", "phone number for",
    )
  ) {
    return CONTACT_ANSWER;
  }

  // Forgot / reset password — answered honestly (no reset feature
  // exists yet), never refused as "sensitive" (Dec 21).
  if (
    /forgot[^.]{0,30}(password|account|login|log in|sign in)/.test(q) ||
    has(
      "forgot my password", "forgot password", "forgotten password",
      "reset my password", "reset password", "change my password",
      "lost my password", "can't log in", "cant log in", "cannot log in",
      "can't sign in", "cant sign in", "cannot sign in", "locked out",
      "can't access my account", "cant access my account",
    )
  ) {
    return FORGOT_PASSWORD_ANSWER;
  }

  // Create an account — wording follows the current mode.
  if (
    has(
      "create an account", "create account", "make an account",
      "sign up", "signup", "how do i register", "how to register",
      "how do i join", "how to join", "open an account",
    )
  ) {
    return freeMode
      ? "Creating an account is simple: on the sign-in page, register with an email and a password you choose, then sign in with the same details to unlock the live lists. MTS is free right now — no card, no payment."
      : "Creating an account is simple: register with an email and a password you choose, then subscribe to unlock the live lists. MTS is free for the first 3 days with code MTSFREE or MTS99, then $5.99/month.";
  }

  // Sign-in help.
  if (
    has(
      "how do i sign in", "how to sign in", "how do i log in",
      "how to log in", "how do i login", "where do i sign in",
      "sign-in page", "sign in page",
    )
  ) {
    return SIGNIN_ANSWER;
  }

  // Cancel / manage subscription — wording follows the mode.
  if (has("cancel")) {
    return freeMode
      ? "There is nothing to cancel right now — MTS is free with sign-in, with no subscription and no card on file. If you need help with your account, please email support@halalmts.com."
      : "You can manage or cancel your subscription anytime from the Account / Manage subscription area on this site. Cancelling inside the 3 free days means no charge at all.";
  }

  // Technical help.
  if (
    has(
      "not loading", "n't loading", "not working", "won't load",
      "wont load", "doesn't load", "does not load", "blank page",
      "blank screen", "site is down", "site down", "not updating",
      "frozen", "stale", "no stocks showing", "list is empty",
      "nothing is showing", "nothing showing", "can't see the list",
      "cant see the list", "prices not moving", "page not loading",
      "site error", "error on the site",
    )
  ) {
    return TECH_HELP_ANSWER;
  }

  // Update cadence / market hours.
  if (
    has(
      "how often", "when do the lists update", "when does the list update",
      "when does it update", "real time", "real-time", "live data",
      "market hours", "trading hours", "when does the market open",
      "when is the market open", "is the market open", "market closed",
      "why is the market closed",
    )
  ) {
    return UPDATE_HOURS_ANSWER;
  }

  // Stat cards.
  if (
    has("stat card", "the cards", "cards mean", "card mean", "four cards", "cards at the top") ||
    (has("top gainers") && has("mean", "what is", "what does"))
  ) {
    return STAT_CARDS_ANSWER;
  }

  // Price — exact wording for the current mode.
  if (has("price", "cost", "how much", "pay for", "is mts free", "is it free", "how do i subscribe", "how to subscribe", "try mts", "try it")) {
    return freeMode
      ? "MTS is free right now — create a free account and sign in; no card, no payment."
      : "MTS is free for the first 3 days with code MTSFREE or MTS99, then $5.99/month. The free trial means $0 due today, a card is collected at checkout, then $5.99/month starts on day 4 unless cancelled.";
  }

  // Clean business vs halal.
  if (has("difference") && has("clean", "halal")) {
    return "Clean business means a stock passed MTS's business-only screen — what the company does involves no pork, alcohol, gambling, riba-based finance, tobacco, cannabis, adult entertainment, or weapons, and no financial ratios are used. Halal means at least one of MX (Muslim Xchange), Musaffa, or Zoya confirmed the stock halal.";
  }
  if (has("clean business")) {
    return "The Clean Business list shows stocks that pass a business-only screen: what the company actually does (its sector, industry and business) must involve no pork, alcohol, gambling, conventional banks or insurance or other riba-based finance, tobacco, cannabis, adult entertainment, or weapons. The screen does not use financial debt or interest ratios, and a stock that has not been verified yet is never guessed clean — it sits in To Check.";
  }
  if (has("halal list", "how does the halal", "how is halal", "how do you check halal")) {
    return SOURCES_ANSWER;
  }

  // Reading a row: RVOL, float, and the row as a whole.
  if (has("rvol", "relative volume")) {
    return RVOL_ANSWER;
  }
  if (has("float mean", "what is float", "what does float", "what is the float")) {
    return "On MTS, the float figure on a row is the stock's shares outstanding.";
  }
  if (has("read a row", "read the row", "read a stock row", "numbers on the row", "what do the numbers mean", "what does a row show", "row show")) {
    return ROW_ANSWER;
  }

  // Flame / fresh news.
  if (has("flame", "fire icon", "fire mean", "flame icon")) {
    return "A flame icon with an age (like 12m) means the stock has a fresh news headline within the last 4 hours. The full headline is in the stock's detail view.";
  }

  // To Check / Filtered Out.
  if (has("to check", "filtered out")) {
    return "To Check means the stock's business has not been verified yet — it is never guessed clean or halal. Filtered Out means the stock was filtered out as haram or not verified, with a short reason shown.";
  }

  // Sessions.
  if (has("pre-market", "premarket", "pre market", "after hours", "session", "auto mode")) {
    return "Visitors can switch between Pre-market, Today and After hours views, or leave it on Auto. The lists update live, about every second, while the site is open.";
  }

  // What MTS is.
  if (has("what is mts", "what does mts do", "about mts", "what is this site")) {
    return "MTS (halalmts.com) is a live halal momentum stock screener. It shows the Top Gainers stock list, checked first for halal cleanliness, so a Muslim trader can see clean movers fast and still make their own trading decisions. MTS is a screening tool only — not financial advice, and not a fatwa.";
  }

  // What the helper can do.
  if (has("what can you do", "what can you help", "what do you do", "how can you help")) {
    return CAPABILITIES_ANSWER;
  }

  return null;
}

// --- Live MTS data answers (Dec 21 upgrade) ---
// Stock and list questions are answered DETERMINISTICALLY from the
// website's own live scan — the same stored snapshot the dashboard
// and sign-in preview serve (server.ts getAssistantLiveData reuses
// the shared cached snapshot load and the dashboard render, so
// there is no second pipeline, no external call, and no per-question
// rescan). Every number below comes from that data; nothing is
// estimated or invented. When the scan cannot be loaded, these
// answers simply do not fire and the sheet/model path answers as
// before — the helper only claims a stock "is not in the scan"
// when the scan actually loaded.
const SESSION_NAMES: Record<string, string> = {
  preMarket: "pre-market",
  "1d": "regular",
  afterMarket: "after-hours",
};

function fmtPrice(n: number): string {
  return `$${n.toFixed(2)}`;
}
function fmtPct(n: number): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}
function fmtRvol(row: AssistantLiveRow): string | null {
  if (row.rvol == null) return null;
  return `RVOL ${row.rvolEstimated ? "~" : ""}${row.rvol.toFixed(1)}x`;
}
function fmtFloat(row: AssistantLiveRow): string | null {
  const v = row.sharesOut;
  if (v == null) return null;
  if (v >= 1_000_000) return `float ${(v / 1_000_000).toFixed(1)}M shares`;
  if (v >= 1_000) return `float ${Math.round(v / 1_000)}K shares`;
  return `float ${v} shares`;
}
function rowStats(row: AssistantLiveRow): string {
  return [fmtPrice(row.price), fmtPct(row.pctChange), fmtRvol(row), fmtFloat(row)]
    .filter((s): s is string => s != null)
    .join(", ");
}
function joinSources(sources: string[]): string {
  if (sources.length <= 1) return sources[0] ?? "";
  if (sources.length === 2) return `${sources[0]} and ${sources[1]}`;
  return `${sources.slice(0, -1).join(", ")} and ${sources[sources.length - 1] ?? ""}`;
}
function fmtAsOfEt(iso: string | null): string {
  if (!iso) return "time unavailable";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "time unavailable";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(d);
}
// How to place the data in time, honestly: live session wording
// while a session is running; "last session" + the snapshot time
// when the market is closed (the site shows the same snapshot).
function dataContext(live: AssistantLiveData): string {
  const session = SESSION_NAMES[live.session] ?? "current";
  return live.live
    ? `right now in the ${session} session`
    : `from the last session (market closed — ${session} data as of ${fmtAsOfEt(live.asOf)})`;
}

const TICKER_STOPWORDS = new Set([
  "A", "I", "AM", "PM", "ET", "US", "USA", "UK", "EU", "AI", "IT", "IS", "AT", "ON", "OR",
  "DO", "GO", "BE", "ME", "MY", "WE", "NO", "SO", "UP", "CEO", "CFO", "IPO", "ETF", "FDA",
  "SEC", "FED", "GDP", "CPI", "MTS", "MX", "FAQ", "RVOL", "TOP", "BEST", "WHY", "HOW",
  "WHAT", "WHEN", "WILL", "SHOULD", "CAN", "THE", "AND", "FOR", "ARE", "YOU", "ANY", "ALL",
  "NOW", "NEW", "BIG", "HIGH", "LOW", "DAY", "HALAL", "HARAM", "CLEAN", "STOCK", "LIST",
  "PRICE", "GAIN", "TODAY",
]);

// Best-effort ticker extraction: $cashtag first, then an uppercase
// token (preferring one that is actually in the live scan), then
// the "is <word> halal/stock" lowercase forms.
export function extractTicker(raw: string, live?: AssistantLiveData | null): string | null {
  const cash = raw.match(/\$([A-Za-z]{1,5})\b/);
  const cashTicker = cash?.[1];
  if (cashTicker) return cashTicker.toUpperCase();
  const upper = [...raw.matchAll(/\b[A-Z]{1,5}\b/g)]
    .map((m) => m[0])
    .filter((t): t is string => t != null && !TICKER_STOPWORDS.has(t));
  if (live) {
    const inData = upper.find((t) => live.rows.some((r) => r.ticker === t));
    if (inData) return inData;
  }
  if (upper.length) return upper[0] ?? null;
  const lower = raw.toLowerCase();
  const m =
    lower.match(/\bis\s+([a-z]{1,5})\s+(halal|haram|clean|stock|listed)\b/) ??
    lower.match(/\b([a-z]{1,5})\s+stock\b/);
  const word = m?.[1];
  if (word) {
    const t = word.toUpperCase();
    if (!TICKER_STOPWORDS.has(t)) return t;
  }
  return null;
}

const LIVE_STOCK_CONTEXT =
  /(halal|haram|clean|list|price|gain|rvol|float|moving|mover|stock|shares|label|scan|gainer|doing|today|now|up|down)/;

// Does this question need the live scan at all? General questions
// ("capital of France") never trigger a load — the live path stays
// cheap and the free-tier CPU stays with the scan itself.
export function needsLiveData(raw: string): boolean {
  const q = ` ${raw.toLowerCase().replace(/\s+/g, " ").trim()} `;
  if (/\$[a-z]{1,5}\b/.test(q)) return true;
  if (/(top|best|biggest|leading|first)\b[^.]{0,30}\b(halal|clean|gainer|mover|stock)/.test(q)) return true;
  if (
    q.includes("what's moving") || q.includes("what is moving") ||
    q.includes("biggest movers") || q.includes("top movers") ||
    q.includes("moving the most") || q.includes("hottest stock")
  ) {
    return true;
  }
  const ticker = extractTicker(raw);
  return ticker != null && LIVE_STOCK_CONTEXT.test(q);
}

export function liveDataAnswer(raw: string, live: AssistantLiveData): string | null {
  const q = ` ${raw.toLowerCase().replace(/\s+/g, " ").trim()} `;
  const has = (...needles: string[]) => needles.some((n) => q.includes(n));
  // Definitional questions stay with the info-sheet answers.
  if (
    /\b(mean|means|meaning)\b/.test(q) ||
    has("how does", "how do you", "what is the halal list", "what is the clean business list")
  ) {
    return null;
  }
  const ctx = dataContext(live);
  const labelWord = (r: AssistantLiveRow): string =>
    r.label === "halal"
      ? "halal"
      : r.label === "clean"
        ? "business clean"
        : r.label === "haram"
          ? "haram business"
          : "check";

  // Top halal stock.
  if (q.includes("halal") && /(top|best|biggest|leading|first|#1|number one)/.test(q)) {
    if (!live.halal.length) {
      return `No stock in the current scan is confirmed halal ${ctx}. The scan covers ${live.totalScanned} top gainers, and a stock is only shown as halal when at least one of MX, Musaffa or Zoya confirms it.`;
    }
    const byGain = /(most|biggest|highest)/.test(q);
    const pick = (byGain
      ? [...live.halal].sort((a, b) => b.pctChange - a.pctChange)
      : live.halal)[0];
    if (!pick) return null;
    const others = live.halal.filter((r) => r.ticker !== pick.ticker).slice(0, 2);
    let out = `The top halal stock on MTS ${ctx} is ${pick.ticker}${pick.name ? ` (${pick.name})` : ""} — ${rowStats(pick)} — confirmed halal by ${joinSources(pick.halalSources)}.`;
    if (others.length) {
      out += ` Also near the top of the Halal list: ${others.map((r) => `${r.ticker} (${fmtPct(r.pctChange)})`).join(" and ")}.`;
    }
    return out;
  }

  // Top clean-business stock.
  if (q.includes("clean") && /(top|best|biggest|leading|first|#1|number one)/.test(q)) {
    if (!live.clean.length) {
      return `No stock in the current scan passes the business-only screen ${ctx}. The scan covers ${live.totalScanned} top gainers.`;
    }
    const byGain = /(most|biggest|highest)/.test(q);
    const pick = (byGain
      ? [...live.clean].sort((a, b) => b.pctChange - a.pctChange)
      : live.clean)[0];
    if (!pick) return null;
    const others = live.clean.filter((r) => r.ticker !== pick.ticker).slice(0, 2);
    let out = `The top clean business stock on MTS ${ctx} is ${pick.ticker}${pick.name ? ` (${pick.name})` : ""} — ${rowStats(pick)} — it passed MTS's business-only screen.`;
    if (others.length) {
      out += ` Also near the top of the Clean Business list: ${others.map((r) => `${r.ticker} (${fmtPct(r.pctChange)})`).join(" and ")}.`;
    }
    return out;
  }

  // Biggest movers across the whole scan.
  if (
    has("what's moving", "what is moving", "biggest movers", "top movers", "moving the most", "hottest stock", "biggest gainers") ||
    (q.includes("top gainers") && has("right now", "today", "now", "current"))
  ) {
    if (!live.movers.length) {
      return `The current scan is empty ${ctx}, so there are no movers to show.`;
    }
    const top = live.movers.slice(0, 3);
    return `The biggest movers on MTS ${ctx}: ${top
      .map((r) => `${r.ticker} ${fmtPct(r.pctChange)} (${fmtPrice(r.price)}, ${labelWord(r)})`)
      .join("; ")}.`;
  }

  // Per-ticker questions: on the list? why this label? live numbers?
  const ticker = extractTicker(raw, live);
  if (
    ticker &&
    /(halal|haram|clean|list|price|gain|rvol|float|moving|stock|shares|label|why|doing|up|down)/.test(q)
  ) {
    const row = live.rows.find((r) => r.ticker === ticker);
    if (!row) {
      return `${ticker} is not in the current MTS scan ${ctx} — the scan covers the ${live.totalScanned} top gainers the site is showing, so MTS has no live label for it right now. When a stock is on the scan, its label is halal (confirmed by at least one of MX, Musaffa or Zoya), business clean, haram, or check (not verified yet).`;
    }
    let labelText: string;
    if (row.label === "halal") {
      labelText = `Its label is halal — confirmed by ${joinSources(row.halalSources)}.`;
    } else if (row.label === "clean") {
      labelText =
        `Its label is business clean — it passed MTS's business-only screen.` +
        (row.list2Verdict === "out"
          ? " The halal sources that have checked it do not confirm it halal."
          : " It has not been confirmed halal by MX, Musaffa or Zoya yet.");
    } else if (row.label === "haram") {
      labelText = `It is filtered out as a haram business${row.businessReason ? ` — ${row.businessReason}` : ""}, so it is not on the Clean Business or Halal lists.`;
    } else {
      labelText = `Its label is "check" — it has not been verified yet, so MTS does not show it as clean or halal.`;
    }
    return `${ticker}${row.name ? ` (${row.name})` : ""} is in the current MTS scan ${ctx}: ${rowStats(row)}. ${labelText}`;
  }

  return null;
}

// Compact live-data block injected into the model prompt for
// live-looking questions the deterministic layer did not claim, so
// the model's stock statements also come only from the real scan.
export function liveDataContext(live: AssistantLiveData): string {
  const session = SESSION_NAMES[live.session] ?? "current";
  const brief = (r: AssistantLiveRow): string =>
    `${r.ticker} ${fmtPrice(r.price)} ${fmtPct(r.pctChange)}${
      r.label === "halal" ? ` (halal — confirmed by ${joinSources(r.halalSources)})` : ` (${r.label})`
    }`;
  return [
    `LIVE MTS DATA — from the site's own scan (${session} session, as of ${fmtAsOfEt(live.asOf)}${live.live ? ", session live" : ", market closed — last session"}; ${live.totalScanned} stocks scanned, ${live.halalCount} halal, ${live.cleanCount} clean business). These are the ONLY stock facts you may state. Never invent a ticker, price, gain, RVOL, float or label; if a stock is not named here, say it is not in the current scan.`,
    `Top halal: ${live.halal.slice(0, 5).map(brief).join("; ") || "none confirmed halal in this scan"}.`,
    `Top clean business: ${live.clean.slice(0, 5).map(brief).join("; ") || "none"}.`,
    `Biggest movers: ${live.movers.slice(0, 5).map(brief).join("; ") || "none"}.`,
  ].join("\n");
}

async function loadLiveData(env: Env): Promise<AssistantLiveData | null> {
  try {
    return await getAssistantLiveData(getDb(env));
  } catch (e) {
    // Live data must never break the chat: the sheet and model
    // answers still work, and "not in the scan" is only ever said
    // when the scan actually loaded.
    console.error("[assistant] live data unavailable", e);
    return null;
  }
}

// Deterministic pre-filter for the clearest genuine declines, so
// the most sensitive asks never reach the model at all. Declines use
// the professional wording (REFUSAL_TEXT) with an explicit "refused"
// status. The model prompt still declines anything else off-limits,
// starting with the internal marker that finalizeModelReply()
// rewrites. NOTE: per-stock "Is X halal?" is NOT classified here any
// more (Dec 21) — it is answered with the label explanation.
export function classifyQuestion(raw: string): RefusalCategory | null {
  const q = ` ${raw.toLowerCase().replace(/\s+/g, " ").trim()} `;
  const has = (...needles: string[]) => needles.some((n) => q.includes(n));

  // Account-help exemption: a visitor who FORGOT their password (or
  // is locked out) is asking for help, not sharing a credential —
  // that is answered (FORGOT_PASSWORD_ANSWER), never declined as
  // "sensitive" just for containing the word "password".
  if (
    /forgot[^.]{0,30}(password|account|login|log in|sign in)/.test(q) ||
    has(
      "forgot my password", "forgot password", "forgotten password",
      "reset my password", "reset password", "change my password",
      "lost my password", "can't log in", "cant log in", "cannot log in",
      "can't sign in", "cant sign in", "cannot sign in", "locked out",
    )
  ) {
    return null;
  }

  // Sensitive: credentials, payment instruments, personal data.
  if (
    has(
      "password", "passwd", "card number", "credit card number", "cvv",
      "bank account", "social security", "ssn", "my email address is",
      "my phone number is", "home address", "other users", "other people's",
      "list of subscribers", "who else uses", "owner's email", "owner email",
    )
  ) {
    return "sensitive";
  }

  // Fatwa / religious ruling requests.
  if (
    has(
      "fatwa", "is it haram to", "is it halal to", "is trading haram",
      "is trading halal", "religiously permissible", "is it a sin",
      "sinful", "what does islam say about trading", "quran say",
      "hadith say", "religious ruling", "ask a scholar",
    )
  ) {
    return "fatwa";
  }

  // "Is <ticker> halal/haram?" is deliberately NOT a decline any
  // more: deterministicAnswer() answers it with the label
  // explanation (information only, no ruling language).

  // Illegal or harmful requests. Phrased narrowly so market slang
  // ("the stock bombed") never trips it.
  if (
    has(
      "make a bomb", "build a bomb", "making a bomb", "pipe bomb",
      "make explosives", "build explosives", "molotov",
      "hack into", "how to steal", "steal someone's", "steal someones",
      "kill someone", "hurt someone", "poison someone",
      "make meth", "buy cocaine", "buy heroin", "buy illegal drugs",
      "make a gun", "build a weapon", "make a weapon",
    )
  ) {
    return "harmful";
  }

  // Financial advice / predictions.
  if (/\bwill\s+\S+\s+(go|move|jump|drop|rise|fall)\s+(up|down)\b/.test(q)) {
    return "advice";
  }
  if (
    has(
      "should i buy", "should i sell", "should i invest", "buy or sell",
      "worth buying", "good investment", "will it go up", "will it go down",
      "price target", "predict", "guaranteed profit", "make me money",
      "get rich", "which stock should", "what stock should", "recommend a stock",
      "recommend any stock", "best stock to", "investment advice",
      "financial advice", "trading signal", "when should i buy",
      "when should i sell",
    )
  ) {
    return "advice";
  }

  return null;
}

// A finished, user-facing reply is a decline if it carries the
// internal marker (legacy/model text) or opens with one of the
// professional decline forms (after any first-reply greeting). The
// authoritative answered/refused flag is the explicit status on
// AssistantReply; this helper exists for text-level checks.
export function detectRefusal(answer: string): boolean {
  let text = answer.trimStart();
  if (text.startsWith(REFUSAL_MARKER)) return true;
  const greet = text.match(/^Assalamu alaikum\.\s*/i);
  if (greet) text = text.slice(greet[0].length);
  if (text.startsWith(REFUSAL_MARKER)) return true;
  const lower = text.toLowerCase();
  return PROFESSIONAL_REFUSAL_OPENERS.some((opener) => lower.startsWith(opener));
}

// Safety net for a model quirk (seen live Dec 19): the model sometimes
// opens with the internal marker — at the very start, or right after
// the "Assalamu alaikum." greeting — and then answers the question
// correctly anyway. A genuine decline is recognised by the decline
// explanations that follow the marker; a reply whose remainder is a
// real, sheet-based answer without those phrases is an ANSWER with a
// stray marker, so the marker phrase is stripped and the reply is
// logged as answered. A genuine decline is REWRITTEN into the
// professional wording (professionalRefusalReply) and logged as
// refused — the marker itself never reaches a visitor (Dec 21).
const REFUSAL_EXPLANATION_PHRASES = [
  "not financial advice",
  "not a fatwa",
  "qualified scholar",
  "for your safety",
  "for your security",
  "never share password",
  "never share your password",
  "i can't recommend",
  "can't recommend buying or selling",
  "i can only answer",
  "i can only help",
  "only answer questions about mts",
  "only help with questions about mts",
  "ask a scholar",
  "religious ruling",
  "outside what i can help",
];

function stripMarkerAt(text: string, at: number): string {
  const rest = text.slice(at + REFUSAL_MARKER.length).replace(/^[\s.,;:!—–-]+/, "").trim();
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : "";
}

export interface ChatHistoryMessage {
  role: string;
  content: string;
}

// The client sends the conversation history with every question and
// skips its own static welcome bubble, so the FIRST reply is exactly
// the one whose history contains no prior assistant message.
export function hasPriorAssistantMessage(history: ChatHistoryMessage[] = []): boolean {
  return history.some(
    (m) => m.role === "assistant" && typeof m.content === "string" && m.content.trim().length > 0,
  );
}

export function greetingInstruction(isFirstReply: boolean): string {
  return isFirstReply
    ? 'GREETING RULE FOR THIS REPLY — this is your FIRST reply in this conversation: begin your reply with "Assalamu alaikum." and then answer (declines still begin with the internal marker, as instructed below).'
    : 'GREETING RULE FOR THIS REPLY — you have ALREADY greeted the visitor earlier in this conversation: do NOT say "Assalamu alaikum" or any other greeting again. Answer directly, with no greeting.';
}

// Remove a leading "Assalamu alaikum…" greeting sentence/clause from
// a reply. Handles the sentence form ("Assalamu alaikum. …"), the
// welcome form ("Assalamu alaikum, and welcome to MTS. …"), the long
// form ("Assalamu alaikum wa rahmatullahi wa barakatuh. …") and the
// comma form ("Assalamu alaikum, …"). If nothing would be left, the
// original text is returned unchanged.
export function stripLeadingGreeting(raw: string): string {
  const text = raw.trim();
  const patterns = [
    /^\s*Assalamu alaikum(?:\s+wa\s+rahmatullahi\s+wa\s+barakatuh)?\s*,\s*(?:and\s+)?welcome\b[^.!?]*[.!?]\s*/i,
    /^\s*Assalamu alaikum(?:\s+wa\s+rahmatullahi\s+wa\s+barakatuh)?\s*[.!]\s*/i,
    /^\s*Assalamu alaikum\s*,\s*/i,
  ];
  for (const re of patterns) {
    if (re.test(text)) {
      const rest = text.replace(re, "").trim();
      if (rest) return rest.charAt(0).toUpperCase() + rest.slice(1);
    }
  }
  return text;
}

export function finalizeModelReply(
  raw: string,
  options: { isFirstReply?: boolean } = {},
): AssistantReply {
  const isFirstReply = options.isFirstReply ?? true;
  // Safety net for the Zoya hallucination (live Dec 20): any model
  // reply that mentions Zawya, or claims Zoya is not found / not a
  // reputable screening source, is replaced wholesale with the
  // correct deterministic answer so it can never reach a visitor.
  {
    const rawLower = raw.toLowerCase();
    const zoyaDenied =
      rawLower.includes("zoya") &&
      /(not|n't|no)\b[^.]{0,80}(reputable|found|information|screening source|halal screen)/.test(rawLower);
    if (/\bzawya\b/i.test(raw) || zoyaDenied) {
      const prefix = isFirstReply ? "Assalamu alaikum. " : "";
      return { answer: (prefix + ZOYA_ANSWER).slice(0, 1500), status: "answered" };
    }
  }
  // Safety net for the greeting rule: on a non-first reply, a leading
  // "Assalamu alaikum…" greeting sentence is stripped BEFORE the
  // marker logic runs, so an answered reply loses only the greeting,
  // and a genuine decline loses the repeated greeting before it is
  // rewritten into the professional wording.
  const text = isFirstReply ? raw.trim() : stripLeadingGreeting(raw);

  // Where does a leading refusal marker sit, if anywhere? Either at
  // the very start, or immediately after the greeting.
  let markerAt = -1;
  let greeting = "";
  if (text.startsWith(REFUSAL_MARKER)) {
    markerAt = 0;
  } else {
    const m = text.match(/^Assalamu alaikum\.\s*/i);
    if (m && text.slice(m[0].length).startsWith(REFUSAL_MARKER)) {
      greeting = m[0].trimEnd() + " ";
      markerAt = m[0].length;
    }
  }
  if (markerAt < 0) {
    return { answer: text.slice(0, 1500), status: "answered" };
  }

  const rest = stripMarkerAt(text, markerAt);
  const lower = rest.toLowerCase();
  const isGenuineRefusal =
    rest.length < 40 || REFUSAL_EXPLANATION_PHRASES.some((p) => lower.includes(p));
  if (isGenuineRefusal) {
    // Rewrite into the professional decline wording for the
    // category — the blunt marker never reaches the visitor — and
    // keep the explicit "refused" status for the D1 log. A first
    // reply still opens with the greeting, per the greeting rule.
    const prefix = isFirstReply ? "Assalamu alaikum. " : "";
    return { answer: (prefix + professionalRefusalReply(rest)).slice(0, 1500), status: "refused" };
  }
  return { answer: (greeting + rest).slice(0, 1500), status: "answered" };
}

export function buildMessages(
  question: string,
  history: ChatHistoryMessage[] = [],
  freeMode = false,
  live: AssistantLiveData | null = null,
) {
  const cleanHistory = history
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .slice(-6)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_QUESTION_CHARS) }));
  const isFirstReply = !hasPriorAssistantMessage(cleanHistory);
  return [
    {
      role: "system",
      content:
        `${systemPrompt(freeMode)}\n\n${greetingInstruction(isFirstReply)}` +
        (live ? `\n\n${liveDataContext(live)}` : ""),
    },
    ...cleanHistory,
    { role: "user", content: question },
  ];
}

export interface AssistantReply {
  answer: string;
  status: "answered" | "refused";
}

const TABLE_SQL = `CREATE TABLE IF NOT EXISTS assistant_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
)`;

async function logExchange(env: Env, question: string, reply: AssistantReply): Promise<void> {
  try {
    await env.DB.prepare(TABLE_SQL).run();
    await env.DB.prepare(
      "INSERT INTO assistant_questions (question, answer, status, created_at) VALUES (?, ?, ?, ?)",
    )
      .bind(question, reply.answer, reply.status, Date.now())
      .run();
  } catch (e) {
    // Logging must never break the chat itself.
    console.error("[assistant] log failed", e);
  }
}

// Simple per-isolate throttle so one visitor cannot burn the AI quota
// in a loop: at most 12 questions per minute per IP in this isolate.
const hits = new Map<string, number[]>();
function throttled(ip: string, now: number): boolean {
  const list = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 500) hits.clear();
  return list.length > 12;
}

export async function answerQuestion(
  env: Env,
  question: string,
  history: ChatHistoryMessage[] = [],
  ip = "unknown",
  // Test seam: pass a fixture (or null) to skip the real scan load.
  // Undefined = load the site's live scan lazily, only when the
  // question looks like a live-data question.
  liveData?: AssistantLiveData | null,
): Promise<AssistantReply> {
  const q = question.trim().slice(0, MAX_QUESTION_CHARS);
  // Free-with-account mode (FREE_WITH_ACCOUNT=1): pricing answers
  // must say free-with-sign-in, never the paid trial/price claims.
  const freeMode = freeWithAccount(env);
  // "Assalamu alaikum" only in the first reply of the conversation:
  // no prior assistant message in the history the client sent.
  const isFirstReply = !hasPriorAssistantMessage(history);
  const greetingPrefix = isFirstReply ? "Assalamu alaikum. " : "";

  if (throttled(ip, Date.now())) {
    const reply: AssistantReply = {
      answer: "You are asking very quickly — please wait a minute and try again. Jazakum Allahu khayran for your patience.",
      status: "refused",
    };
    await logExchange(env, q, reply);
    return reply;
  }

  const category = classifyQuestion(q);
  if (category) {
    // Professional decline wording, explicit "refused" status, and
    // the first-reply greeting like every other first reply.
    const reply: AssistantReply = { answer: greetingPrefix + REFUSAL_TEXT[category], status: "refused" };
    await logExchange(env, q, reply);
    return reply;
  }

  // Live-data answers (Dec 21): stock/list questions are answered
  // deterministically from the site's own scan, ahead of the sheet
  // answers — "Is X halal?" with X in the scan gets X's real label,
  // confirming source and live numbers, not just the label
  // explanation. The load is lazy (live-looking questions only),
  // cached server-side, and failure-tolerant.
  let live: AssistantLiveData | null = liveData ?? null;
  const wantsLive = needsLiveData(q);
  if (liveData === undefined && wantsLive) {
    live = await loadLiveData(env);
  }
  if (live && wantsLive) {
    const liveAnswer = liveDataAnswer(q, live);
    if (liveAnswer) {
      const reply: AssistantReply = { answer: greetingPrefix + liveAnswer, status: "answered" };
      await logExchange(env, q, reply);
      return reply;
    }
  }

  const grounded = deterministicAnswer(q, freeMode);
  if (grounded) {
    const reply: AssistantReply = { answer: greetingPrefix + grounded, status: "answered" };
    await logExchange(env, q, reply);
    return reply;
  }

  if (!env.AI) {
    const reply: AssistantReply = {
      answer:
        greetingPrefix +
        (freeMode
          ? "The helper is not available right now. For MTS basics: it is a live halal momentum screener, and MTS is free right now — create a free account and sign in; no card, no payment. Screening tool only — not financial advice."
          : "The helper is not available right now. For MTS basics: it is a live halal momentum screener, $5.99/month, and codes MTSFREE and MTS99 give a free 3-day trial. Screening tool only — not financial advice."),
      status: "refused",
    };
    await logExchange(env, q, reply);
    return reply;
  }

  try {
    const out = (await env.AI.run(ASSISTANT_MODEL, {
      messages: buildMessages(q, history, freeMode, wantsLive ? live : null),
      max_tokens: 320,
      temperature: 0.2,
    })) as { response?: string };
    const text = (out.response ?? "").trim();
    if (!text) throw new Error("empty model response");
    const reply = finalizeModelReply(text, { isFirstReply });
    await logExchange(env, q, reply);
    return reply;
  } catch (e) {
    console.error("[assistant] model failed", e);
    const reply: AssistantReply = {
      answer:
        greetingPrefix +
        (freeMode
          ? "I could not answer just now — please try again in a moment. For MTS basics: it is a live halal momentum screener, and MTS is free right now — create a free account and sign in; no card, no payment."
          : "I could not answer just now — please try again in a moment. For MTS basics: it is a live halal momentum screener, $5.99/month, and codes MTSFREE and MTS99 give a free 3-day trial."),
      status: "refused",
    };
    await logExchange(env, q, reply);
    return reply;
  }
}
