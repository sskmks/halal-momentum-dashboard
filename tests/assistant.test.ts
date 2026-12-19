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
