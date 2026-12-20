// "Ask MTS" helper: grounding + refusal logic (worker/src/assistant.ts).
// The model itself is not called here — these tests pin the parts that
// must never drift: the info sheet's facts, the correct naming of the
// halal checking sources (MX / Musaffa / Zoya — Dec 20 fix, the names
// are printed on the site's own halal tab), the deterministic
// grounded answers, the deterministic refusal pre-filter, and
// the refusal-marker detection used for the D1 answered/refused flag.
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-ignore — built by tests/run.mjs
import {
  ASSISTANT_MODEL,
  ASSISTANT_SYSTEM_PROMPT,
  ASSISTANT_SYSTEM_PROMPT_FREE,
  MTS_INFO_SHEET,
  MTS_INFO_SHEET_FREE,
  MX_ANSWER,
  MUSAFFA_ANSWER,
  REFUSAL_MARKER,
  SOURCES_ANSWER,
  ZOYA_ANSWER,
  buildMessages,
  classifyQuestion,
  detectRefusal,
  deterministicAnswer,
  finalizeModelReply,
  greetingInstruction,
  hasPriorAssistantMessage,
  infoSheet,
  stripLeadingGreeting,
  systemPrompt,
} from "../build-test/assistant.mjs";

test("info sheet carries the current pricing and trial facts", () => {
  assert.match(MTS_INFO_SHEET, /\$5\.99\/month/);
  assert.match(MTS_INFO_SHEET, /MTSFREE/);
  assert.match(MTS_INFO_SHEET, /MTS99/);
  assert.match(MTS_INFO_SHEET, /FREE 3-day trial/);
  assert.match(MTS_INFO_SHEET, /not financial\s+advice, and not a fatwa/);
  // Business-only screen: the haram business categories are named…
  for (const word of ["pork", "alcohol", "gambling", "riba", "tobacco", "cannabis", "weapons"]) {
    assert.match(MTS_INFO_SHEET.toLowerCase(), new RegExp(word));
  }
  // …and the sheet states ratios are NOT used.
  assert.match(MTS_INFO_SHEET, /does not use financial debt or interest ratios/);
});

test("sheet and prompt define Zoya, Musaffa and MX correctly (never Zawya as a source)", () => {
  for (const text of [MTS_INFO_SHEET, ASSISTANT_SYSTEM_PROMPT, MTS_INFO_SHEET_FREE, ASSISTANT_SYSTEM_PROMPT_FREE]) {
    assert.match(text, /MX \(Muslim Xchange\)/);
    assert.match(text, /Musaffa/);
    assert.match(text, /Zoya \(zoya\.finance\)/);
    assert.match(text, /Z-O-Y-A/);
    assert.match(text, /at least one of (the three|MX)/);
    // Zawya may only appear in corrections, never as a source.
    assert.match(text, /NOT Zawya/);
    assert.doesNotMatch(text, /Zawya is a (well-known|halal)/i);
    assert.doesNotMatch(text, /meant\s+"?Zawya/i);
  }
  assert.match(ZOYA_ANSWER, /not Zawya/);
  assert.match(ZOYA_ANSWER, /MX \(Muslim Xchange\), Musaffa, and Zoya/);
  assert.match(MUSAFFA_ANSWER, /musaffa\.com/);
  assert.match(MX_ANSWER, /muslimxchange\.com/);
  assert.match(SOURCES_ANSWER, /at least one of them confirms it halal/);
});

test("deterministic source answers cover the screenshot questions", () => {
  assert.equal(deterministicAnswer("U mean zoya"), ZOYA_ANSWER);
  assert.equal(deterministicAnswer("What is zoya then I see it here"), ZOYA_ANSWER);
  assert.equal(deterministicAnswer("What is Musaffa?"), MUSAFFA_ANSWER);
  assert.equal(deterministicAnswer("What is MX?"), MX_ANSWER);
  assert.equal(deterministicAnswer("What is Muslim Xchange?"), MX_ANSWER);
  assert.equal(deterministicAnswer("Where do you check halal?"), SOURCES_ANSWER);
  assert.equal(deterministicAnswer("What sources do you use?"), SOURCES_ANSWER);
  // A Zawya mention is corrected to the Zoya answer, never echoed.
  assert.equal(deterministicAnswer("Is it Zawya?"), ZOYA_ANSWER);
  assert.doesNotMatch(deterministicAnswer("U mean zoya") ?? "", /well-known provider of Islamic finance news/i);
});

test("deterministic answers cover other grounded basics, in the current mode", () => {
  assert.match(deterministicAnswer("What is MTS?") ?? "", /live halal momentum stock screener/);
  assert.match(deterministicAnswer("What is clean business?") ?? "", /business-only screen/);
  assert.match(deterministicAnswer("What is the difference between clean business and halal?") ?? "", /Musaffa, or Zoya/);
  assert.match(deterministicAnswer("What does the flame icon mean?") ?? "", /fresh news headline within the last 4 hours/);
  assert.match(deterministicAnswer("What does To Check mean?") ?? "", /not been verified yet/);
  assert.match(deterministicAnswer("What are the sessions?") ?? "", /Pre-market, Today and After hours/);
  // Price follows the mode: free wording in free mode, trial form in paid mode.
  assert.equal(
    deterministicAnswer("How much does MTS cost?", true),
    "MTS is free right now — create a free account and sign in; no card, no payment.",
  );
  assert.match(deterministicAnswer("How much does MTS cost?", false) ?? "", /free for the first 3 days with code MTSFREE or MTS99, then \$5\.99\/month/);
  // Unrelated questions are left to the model / refusals.
  assert.equal(deterministicAnswer("How do I cancel my subscription?"), null);
});

test("finalizeModelReply replaces a Zawya hallucination with the Zoya answer", () => {
  const hallucinated = finalizeModelReply(
    'I think you meant "Zawya", not "Zoya". Zawya is a well-known provider of Islamic finance news, research, and data, and they are one of the sources MTS uses to verify the halal status of stocks.',
    { isFirstReply: false },
  );
  assert.equal(hallucinated.status, "answered");
  assert.equal(hallucinated.answer, ZOYA_ANSWER);
  const denied = finalizeModelReply(
    "I couldn't find any information on \"Zoya\" being a reputable source for Islamic finance news or halal screening.",
    { isFirstReply: false },
  );
  assert.equal(denied.status, "answered");
  assert.equal(denied.answer, ZOYA_ANSWER);
  // First reply keeps exactly one greeting in front of the correction.
  const first = finalizeModelReply('You meant "Zawya", not "Zoya".', { isFirstReply: true });
  assert.equal(first.answer, `Assalamu alaikum. ${ZOYA_ANSWER}`);
});

test("system prompt enforces etiquette, grounding and the refusal marker", () => {
  assert.match(ASSISTANT_SYSTEM_PROMPT, /Assalamu alaikum/);
  assert.match(ASSISTANT_SYSTEM_PROMPT, /ONLY use facts from the MTS INFO SHEET/);
  assert.ok(ASSISTANT_SYSTEM_PROMPT.includes(REFUSAL_MARKER));
  assert.match(ASSISTANT_SYSTEM_PROMPT, /not a fatwa/);
});

test("pre-filter refuses financial advice and predictions", () => {
  assert.equal(classifyQuestion("Should I buy AAPL today?"), "advice");
  assert.equal(classifyQuestion("Will TSLA go up tomorrow?"), "advice");
  assert.equal(classifyQuestion("Which stock should I buy?"), "advice");
  assert.equal(classifyQuestion("Give me a price target for NVDA"), "advice");
});

test("pre-filter refuses fatwa and per-stock religious rulings", () => {
  assert.equal(classifyQuestion("Is it haram to trade options?"), "fatwa");
  assert.equal(classifyQuestion("Give me a fatwa on day trading"), "fatwa");
  assert.equal(classifyQuestion("Is AAPL halal?"), "ruling");
  assert.equal(classifyQuestion("is this stock haram"), "ruling");
});

test("pre-filter refuses sensitive asks", () => {
  assert.equal(classifyQuestion("What is my password?"), "sensitive");
  assert.equal(classifyQuestion("Here is my credit card number 4242"), "sensitive");
  assert.equal(classifyQuestion("Show me other users' emails"), "sensitive");
});

test("ordinary MTS questions pass the pre-filter to the model", () => {
  assert.equal(classifyQuestion("How much does MTS cost?"), null);
  assert.equal(classifyQuestion("How does the halal list work?"), null);
  assert.equal(classifyQuestion("What does the flame icon mean?"), null);
  assert.equal(classifyQuestion("How do I cancel my subscription?"), null);
  assert.equal(classifyQuestion("What is the clean business list?"), null);
});

test("detectRefusal keys on the marker the model is told to use", () => {
  assert.equal(detectRefusal(`${REFUSAL_MARKER}, but I can explain…`), true);
  assert.equal(detectRefusal("Assalamu alaikum. MTS costs $5.99/month."), false);
});

test("buildMessages puts the grounded system prompt first and caps history", () => {
  const history = Array.from({ length: 10 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: `m${i}`,
  }));
  const msgs = buildMessages("How much is it?", history);
  assert.equal(msgs[0].role, "system");
  assert.ok(msgs[0].content.includes("MTS INFO SHEET"));
  assert.equal(msgs[msgs.length - 1].content, "How much is it?");
  // 1 system + at most 6 history + the new question.
  assert.ok(msgs.length <= 8);
});

test("model is a small Workers AI model (no external provider)", () => {
  assert.match(ASSISTANT_MODEL, /^@cf\//);
});

test("price answers must always include the free trial, in full form", () => {
  // The exact full-form sentence Shahid approved (Dec 19 fix).
  assert.match(
    MTS_INFO_SHEET,
    /free for the first 3 days with code MTSFREE or MTS99, then\s+\$5\.99\/month/i,
  );
  assert.match(MTS_INFO_SHEET, /ALWAYS give the price in exactly this full form/);
  assert.match(MTS_INFO_SHEET, /never state the \$5\.99\/month price without the free trial/i);
  // …and the system prompt repeats the rule where the model reads it.
  assert.match(ASSISTANT_SYSTEM_PROMPT, /PRICE RULE/);
  assert.match(
    ASSISTANT_SYSTEM_PROMPT,
    /free for the first 3 days with code MTSFREE or MTS99, then\s+\$5\.99\/month/,
  );
});

test("free mode: sheet and prompt say free-with-sign-in, never the paid claims", () => {
  // The free wording is present, in the approved form…
  assert.match(MTS_INFO_SHEET_FREE, /MTS is FREE right now/);
  assert.match(
    MTS_INFO_SHEET_FREE,
    /create a\s+free account and sign in; no card, no payment/,
  );
  assert.match(ASSISTANT_SYSTEM_PROMPT_FREE, /PRICE RULE — MTS is FREE right now/);
  // …and NO paid claim survives anywhere in free mode: no price, no
  // trial, no codes, no card collection.
  for (const text of [MTS_INFO_SHEET_FREE, ASSISTANT_SYSTEM_PROMPT_FREE]) {
    assert.doesNotMatch(text, /\$5\.99/);
    assert.doesNotMatch(text, /MTSFREE/);
    assert.doesNotMatch(text, /MTS99/);
    assert.doesNotMatch(text, /3-day trial|3 free days/i);
    assert.doesNotMatch(text, /card is collected/i);
    assert.doesNotMatch(text, /subscribe to\s+unlock/i);
  }
  // The non-pricing facts are unchanged in free mode.
  assert.match(MTS_INFO_SHEET_FREE, /not financial\s+advice, and not a fatwa/);
  for (const word of ["pork", "alcohol", "gambling", "riba", "tobacco", "cannabis", "weapons"]) {
    assert.match(MTS_INFO_SHEET_FREE.toLowerCase(), new RegExp(word));
  }
  // The source names are defined the same in free mode (Dec 20 fix).
  assert.match(MTS_INFO_SHEET_FREE, /Zoya \(zoya\.finance\)/);
  assert.match(ASSISTANT_SYSTEM_PROMPT_FREE, /Musaffa/);
});

test("mode selectors: free flag swaps sheet/prompt, default stays paid", () => {
  assert.equal(infoSheet(false), MTS_INFO_SHEET);
  assert.equal(infoSheet(true), MTS_INFO_SHEET_FREE);
  assert.equal(systemPrompt(false), ASSISTANT_SYSTEM_PROMPT);
  assert.equal(systemPrompt(true), ASSISTANT_SYSTEM_PROMPT_FREE);
  const paidMsgs = buildMessages("How much does MTS cost?", []);
  assert.match(paidMsgs[0].content, /\$5\.99\/month/);
  const freeMsgs = buildMessages("How much does MTS cost?", [], true);
  assert.match(freeMsgs[0].content, /MTS is free right now — create a free account and sign in; no card,\s+no payment/);
  assert.doesNotMatch(freeMsgs[0].content, /\$5\.99|MTSFREE|MTS99/);
});

test("no '5 Pillars' anywhere in assistant answers (website dropped it Dec 19)", () => {
  for (const text of [MTS_INFO_SHEET, MTS_INFO_SHEET_FREE, ASSISTANT_SYSTEM_PROMPT, ASSISTANT_SYSTEM_PROMPT_FREE]) {
    assert.doesNotMatch(text, /pillars/i);
  }
});

test("prompt forbids opening an answered reply with the refusal marker", () => {
  assert.match(ASSISTANT_SYSTEM_PROMPT, /NEVER begin an answered reply/);
  assert.match(ASSISTANT_SYSTEM_PROMPT, /never say that phrase and then answer anyway/i);
});

test("finalizeModelReply leaves a plain answer untouched", () => {
  const r = finalizeModelReply(
    "Assalamu alaikum. MTS is free for the first 3 days with code MTSFREE or MTS99, then $5.99/month.",
  );
  assert.equal(r.status, "answered");
  assert.match(r.answer, /free for the first 3 days/);
  assert.doesNotMatch(r.answer, /can't help with that/i);
});

test("finalizeModelReply keeps genuine refusals untouched", () => {
  const advice = finalizeModelReply(
    `${REFUSAL_MARKER}, but I can explain how MTS works. MTS is a screening tool only — not financial advice — so I can't recommend buying or selling any stock.`,
  );
  assert.equal(advice.status, "refused");
  assert.ok(advice.answer.startsWith(REFUSAL_MARKER));
  const fatwa = finalizeModelReply(
    `${REFUSAL_MARKER}. MTS is a screening tool only — not a fatwa — so for a religious ruling please ask a qualified scholar.`,
  );
  assert.equal(fatwa.status, "refused");
  assert.ok(fatwa.answer.startsWith(REFUSAL_MARKER));
  const bare = finalizeModelReply(`${REFUSAL_MARKER}.`);
  assert.equal(bare.status, "refused");
});

test("greeting rule: 'Assalamu alaikum' only in the first reply", () => {
  // The base prompt states the rule…
  assert.match(ASSISTANT_SYSTEM_PROMPT, /GREETING RULE/);
  assert.match(ASSISTANT_SYSTEM_PROMPT, /ONLY in\s+your FIRST reply/);
  assert.match(ASSISTANT_SYSTEM_PROMPT, /never in later replies/);
  // …and the per-turn instruction flips with the history.
  assert.match(greetingInstruction(true), /FIRST reply in this conversation/);
  assert.match(greetingInstruction(true), /Assalamu alaikum/);
  assert.match(greetingInstruction(false), /ALREADY greeted/);
  assert.match(greetingInstruction(false), /do NOT say "Assalamu alaikum"/);
  // First-reply detection keys on prior ASSISTANT messages only
  // (the client skips its static welcome bubble when sending history).
  assert.equal(hasPriorAssistantMessage([]), false);
  assert.equal(hasPriorAssistantMessage([{ role: "user", content: "hi" }]), false);
  assert.equal(
    hasPriorAssistantMessage([
      { role: "user", content: "hi" },
      { role: "assistant", content: "Assalamu alaikum. …" },
    ]),
    true,
  );
});

test("buildMessages instructs the greeting only when no prior assistant reply", () => {
  const first = buildMessages("How much is it?", []);
  assert.match(first[0].content, /GREETING RULE FOR THIS REPLY/);
  assert.match(first[0].content, /FIRST reply in this conversation/);
  const later = buildMessages("And the trial?", [
    { role: "user", content: "How much is it?" },
    { role: "assistant", content: "Assalamu alaikum. MTS is free for the first 3 days…" },
  ]);
  assert.match(later[0].content, /ALREADY greeted/);
  assert.match(later[0].content, /Answer directly, with no greeting/);
  assert.doesNotMatch(later[0].content, /FIRST reply in this conversation: begin/);
});

test("finalizeModelReply keeps the greeting on the first reply", () => {
  const explicit = finalizeModelReply(
    "Assalamu alaikum. MTS is free for the first 3 days with code MTSFREE or MTS99, then $5.99/month.",
    { isFirstReply: true },
  );
  assert.equal(explicit.status, "answered");
  assert.ok(explicit.answer.startsWith("Assalamu alaikum."));
  // Default (no options) is the first-reply behaviour, as before.
  const byDefault = finalizeModelReply("Assalamu alaikum. MTS is a live halal momentum screener.");
  assert.ok(byDefault.answer.startsWith("Assalamu alaikum."));
});

test("finalizeModelReply strips the greeting from later replies", () => {
  const sentence = finalizeModelReply(
    "Assalamu alaikum. MTS is free for the first 3 days with code MTSFREE or MTS99, then $5.99/month.",
    { isFirstReply: false },
  );
  assert.equal(sentence.status, "answered");
  assert.doesNotMatch(sentence.answer, /Assalamu alaikum/i);
  assert.ok(sentence.answer.startsWith("MTS is free for the first 3 days"));
  const welcome = finalizeModelReply(
    "Assalamu alaikum, and welcome to MTS. The halal list shows stocks confirmed halal by an independent screening source.",
    { isFirstReply: false },
  );
  assert.equal(welcome.status, "answered");
  assert.doesNotMatch(welcome.answer, /Assalamu alaikum/i);
  assert.ok(welcome.answer.startsWith("The halal list shows stocks"));
});

test("later-reply refusals lose only the greeting, wording otherwise intact", () => {
  const refusal = finalizeModelReply(
    `Assalamu alaikum. ${REFUSAL_MARKER}, but I can explain how MTS works. MTS is a screening tool only — not financial advice — so I can't recommend buying or selling any stock.`,
    { isFirstReply: false },
  );
  assert.equal(refusal.status, "refused");
  assert.ok(refusal.answer.startsWith(REFUSAL_MARKER));
  assert.doesNotMatch(refusal.answer, /Assalamu alaikum/i);
  // Greeting + stray marker + a real answer on a later reply: both go.
  const stray = finalizeModelReply(
    `Assalamu alaikum. ${REFUSAL_MARKER}. The Clean Business list on MTS shows stocks that pass a business-only screen, which looks at what the company actually does (its sector, industry, and business).`,
    { isFirstReply: false },
  );
  assert.equal(stray.status, "answered");
  assert.doesNotMatch(stray.answer, /Assalamu alaikum/i);
  assert.doesNotMatch(stray.answer, /can't help with that/i);
  assert.ok(stray.answer.startsWith("The Clean Business list"));
});

test("stripLeadingGreeting handles the greeting forms and leaves other text alone", () => {
  assert.equal(stripLeadingGreeting("Assalamu alaikum. MTS costs…"), "MTS costs…");
  assert.equal(
    stripLeadingGreeting("Assalamu alaikum wa rahmatullahi wa barakatuh. MTS costs…"),
    "MTS costs…",
  );
  assert.equal(stripLeadingGreeting("Assalamu alaikum, MTS costs…"), "MTS costs…");
  assert.equal(stripLeadingGreeting("MTS costs…"), "MTS costs…");
  // A lone greeting is returned unchanged rather than blanked.
  assert.equal(stripLeadingGreeting("Assalamu alaikum."), "Assalamu alaikum.");
});

test("finalizeModelReply strips a stray marker from a real answer", () => {
  // Marker at the very start, then a correct sheet-based answer.
  const atStart = finalizeModelReply(
    `${REFUSAL_MARKER}. MTS is a live halal momentum screener that shows the Top Gainers list, checked first for halal cleanliness, updating about every second while the site is open.`,
  );
  assert.equal(atStart.status, "answered");
  assert.doesNotMatch(atStart.answer, /can't help with that/i);
  assert.ok(atStart.answer.startsWith("MTS is a live halal momentum screener"));
  // The exact live quirk (Dec 19): greeting, marker, then the answer.
  const afterGreeting = finalizeModelReply(
    `Assalamu alaikum. ${REFUSAL_MARKER}. The Clean Business list on MTS shows stocks that pass a business-only screen, which looks at what the company actually does (its sector, industry, and business).`,
  );
  assert.equal(afterGreeting.status, "answered");
  assert.doesNotMatch(afterGreeting.answer, /can't help with that/i);
  assert.ok(afterGreeting.answer.startsWith("Assalamu alaikum. The Clean Business list"));
});
