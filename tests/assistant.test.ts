// "Ask MTS" helper: grounding + refusal logic (worker/src/assistant.ts).
// The model itself is not called here — these tests pin the parts that
// must never drift: the info sheet's facts, the ban on naming the
// halal checking sources, the deterministic refusal pre-filter, and
// the refusal-marker detection used for the D1 answered/refused flag.
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-ignore — built by tests/run.mjs
import {
  ASSISTANT_MODEL,
  ASSISTANT_SYSTEM_PROMPT,
  MTS_INFO_SHEET,
  REFUSAL_MARKER,
  buildMessages,
  classifyQuestion,
  detectRefusal,
  finalizeModelReply,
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

test("answers never name the halal checking sources", () => {
  const banned = [/musaffa/i, /zoya/i, /muslim xchange/i, /\bMX\b/];
  for (const re of banned) {
    assert.doesNotMatch(MTS_INFO_SHEET, re);
    assert.doesNotMatch(ASSISTANT_SYSTEM_PROMPT, re);
  }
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
