// "Ask MTS" — the website's AI helper (Dec 19, approved by Shahid).
//
// A small chat widget available to visitors AND subscribers (it is
// routed in index.ts BEFORE the paywall gate). It runs on Cloudflare
// Workers AI (the AI binding in wrangler.toml — no external API key)
// with a small fast model, and it may ONLY answer from the fixed MTS
// info sheet below. It speaks as a respectful Muslim helper and
// refuses: financial advice, fatwa / religious rulings, anything
// sensitive (accounts, payments, passwords, personal data), and
// anything off-topic.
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

import type { Env } from "./server";
import { freeWithAccount } from "./billing";

export const ASSISTANT_MODEL = "@cf/meta/llama-3.2-3b-instruct";
export const MAX_QUESTION_CHARS = 500;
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

GROUNDING RULE — you may ONLY use facts from the MTS INFO SHEET below.
Never invent features, prices, numbers, stock names, or results. If
the answer is not in the info sheet, do not guess.

${freeMode ? PRICE_RULE_FREE : PRICE_RULE_PAID}

ANSWERED REPLIES — when you CAN answer from the info sheet, answer
directly. NEVER begin an answered reply with "${REFUSAL_MARKER}", and
never say that phrase and then answer anyway. That opening is ONLY
for the refusals listed below.

REFUSALS — begin your reply with exactly "${REFUSAL_MARKER}" and then
politely explain, when the visitor asks for:
- Financial advice or a buy/sell recommendation, or a prediction
  about any stock or the market. MTS is a screening tool only — not
  financial advice; the visitor decides for themselves.
- A fatwa or religious ruling (for example whether trading a specific
  stock is halal or haram as a religious judgement). Explain that MTS
  screening is a tool, not a fatwa, and suggest asking a qualified
  scholar for a ruling.
- Anything sensitive: account details, payments, card numbers,
  passwords, emails, personal data, or anything about other users.
- Anything off-topic or about other products or companies.

For a question about whether a SPECIFIC stock is halal: do not give a
ruling. Explain how the lists label stocks (halal / business clean /
haram / check) and that the visitor can look the ticker up in the
lists on this site.

MTS INFO SHEET:
${infoSheet(freeMode)}
`.trim();
}

export const ASSISTANT_SYSTEM_PROMPT = systemPrompt(false);
export const ASSISTANT_SYSTEM_PROMPT_FREE = systemPrompt(true);

export type RefusalCategory = "advice" | "fatwa" | "sensitive" | "ruling";

const REFUSAL_TEXT: Record<RefusalCategory, string> = {
  advice:
    `${REFUSAL_MARKER}, but I can explain how MTS works. MTS is a screening tool only — not financial advice — so I can't recommend buying or selling any stock or predict prices. The lists show you clean, live movers; the decision is always yours.`,
  fatwa:
    `${REFUSAL_MARKER}, but I can explain how MTS screening works. MTS is a screening tool only — not a fatwa — so for a religious ruling please ask a qualified scholar. On the site, each stock is labelled halal, business clean, haram or check based on the screening described in the lists.`,
  ruling:
    `${REFUSAL_MARKER} for a specific stock, but I can explain the labels. MTS does not rule on individual stocks: a stock labelled "halal" was confirmed halal by at least one of MX (Muslim Xchange), Musaffa, or Zoya, "business clean" passed the business-only screen, "haram" was filtered out, and "check" is not verified yet. For a religious ruling, please ask a qualified scholar.`,
  sensitive:
    `${REFUSAL_MARKER}, for your safety. Please never share passwords, card details or personal information here. Payments and account details are handled only through the secure checkout and the account area on this site.`,
};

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

  return null;
}

// Deterministic pre-filter for the clearest refusal cases, so the
// most sensitive asks never reach the model at all. The model prompt
// still refuses anything else off-limits, and detectRefusal() flags
// those from the marker the model is told to start with.
export function classifyQuestion(raw: string): RefusalCategory | null {
  const q = ` ${raw.toLowerCase().replace(/\s+/g, " ").trim()} `;
  const has = (...needles: string[]) => needles.some((n) => q.includes(n));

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

  // "Is <something> halal/haram?" asked as a ruling on a stock/company.
  if (/\bis\s+([a-z]{1,6}|[a-z][a-z ]{2,30}?)\s+(stock\s+)?(halal|haram)\b/.test(q)) {
    return "ruling";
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

export function detectRefusal(answer: string): boolean {
  return answer.trimStart().startsWith(REFUSAL_MARKER);
}

// Safety net for a model quirk (seen live Dec 19): the model sometimes
// opens with the refusal marker — at the very start, or right after
// the "Assalamu alaikum." greeting — and then answers the question
// correctly anyway. A genuine refusal is recognised by the refusal
// explanations that follow the marker (the same phrases our own
// REFUSAL_TEXT uses); a reply whose remainder is a real, sheet-based
// answer without those phrases is an ANSWER with a stray marker, so
// the marker phrase is stripped and the reply is logged as answered.
// Genuine refusals are returned untouched.
const REFUSAL_EXPLANATION_PHRASES = [
  "not financial advice",
  "not a fatwa",
  "qualified scholar",
  "for your safety",
  "never share password",
  "i can't recommend",
  "can't recommend buying or selling",
  "i can only answer",
  "only answer questions about mts",
  "ask a scholar",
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
    ? 'GREETING RULE FOR THIS REPLY — this is your FIRST reply in this conversation: begin your reply with "Assalamu alaikum." and then answer (refusals still begin with the refusal marker, as instructed below).'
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
  // refusal-marker logic runs, so an answered reply loses only the
  // greeting, and a genuine refusal keeps its marker wording intact
  // (it just loses the repeated greeting in front of it).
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
    return { answer: text.slice(0, 1500), status: "refused" };
  }
  return { answer: (greeting + rest).slice(0, 1500), status: "answered" };
}

export function buildMessages(question: string, history: ChatHistoryMessage[] = [], freeMode = false) {
  const cleanHistory = history
    .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .slice(-6)
    .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_QUESTION_CHARS) }));
  const isFirstReply = !hasPriorAssistantMessage(cleanHistory);
  return [
    {
      role: "system",
      content: `${systemPrompt(freeMode)}\n\n${greetingInstruction(isFirstReply)}`,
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
    const reply: AssistantReply = { answer: REFUSAL_TEXT[category], status: "refused" };
    await logExchange(env, q, reply);
    return reply;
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
      messages: buildMessages(q, history, freeMode),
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
