// "Ask MTS" helper: grounding + decline logic (worker/src/assistant.ts).
// The model itself is not called here — these tests pin the parts that
// must never drift: the info sheet's facts, the correct naming of the
// halal checking sources (MX / Musaffa / Zoya — Dec 20 fix, the names
// are printed on the site's own halal tab), the deterministic
// grounded answers, the deterministic decline pre-filter, and the
// professional decline wording + explicit answered/refused status
// used for the D1 log (Dec 21 upgrade: visitors must never see the
// blunt "I can't help with that" opener — it is an internal marker
// only, rewritten before it reaches them). Dec 21 (second upgrade):
// general questions are answered by the model (only advice / fatwa /
// sensitive / harmful still decline), and stock questions are
// answered deterministically from the site's live scan fixture.
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-ignore — built by tests/run.mjs
import {
  ASSISTANT_MODEL,
  ASSISTANT_SYSTEM_PROMPT,
  ASSISTANT_SYSTEM_PROMPT_FREE,
  CONTACT_ANSWER,
  FORGOT_PASSWORD_ANSWER,
  GENERIC_DECLINE_REPLY,
  LABEL_EXPLANATION_ANSWER,
  MTS_INFO_SHEET,
  MTS_INFO_SHEET_FREE,
  MX_ANSWER,
  MUSAFFA_ANSWER,
  REFUSAL_MARKER,
  RVOL_ANSWER,
  SOURCES_ANSWER,
  STAT_CARDS_ANSWER,
  TECH_HELP_ANSWER,
  UPDATE_HOURS_ANSWER,
  ZOYA_ANSWER,
  answerQuestion,
  buildMessages,
  classifyQuestion,
  detectRefusal,
  deterministicAnswer,
  finalizeModelReply,
  greetingInstruction,
  hasPriorAssistantMessage,
  infoSheet,
  liveDataAnswer,
  needsLiveData,
  professionalRefusalReply,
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
  // Genuinely unrelated questions are still left to the model.
  assert.equal(deterministicAnswer("What is the weather in Chicago?"), null);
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

test("info sheet carries the Dec 21 professional-coverage facts", () => {
  for (const sheet of [MTS_INFO_SHEET, MTS_INFO_SHEET_FREE]) {
    // Contact: the support email, and no invented phone number.
    assert.match(sheet, /support@halalmts\.com/);
    assert.match(sheet, /MTS has no phone number/);
    // Forgot password: the honest position — no reset feature yet.
    assert.match(sheet, /does NOT currently have a "Forgot\s+password" link/);
    assert.match(sheet, /password-reset feature/);
    // Reading the lists: stat cards, RVOL and float definitions.
    assert.match(sheet, /four stat cards/);
    assert.match(sheet, /RVOL is relative volume/);
    assert.match(sheet, /shares outstanding/);
    // Updates / market hours basics, incl. the closed snapshot.
    assert.match(sheet, /9:30 AM–4:00 PM\s+Eastern Time/);
    assert.match(sheet, /"Market Closed" header/);
    // Technical help basics.
    assert.match(sheet, /refresh the page/);
  }
});

test("deterministic answers cover the Dec 21 professional-coverage questions", () => {
  // Contact.
  assert.equal(deterministicAnswer("How do I contact you?"), CONTACT_ANSWER);
  assert.match(CONTACT_ANSWER, /support@halalmts\.com/);
  assert.match(deterministicAnswer("What is your support email?") ?? "", /support@halalmts\.com/);
  // Forgot password — answered honestly, with the support email.
  assert.equal(deterministicAnswer("I forgot my password"), FORGOT_PASSWORD_ANSWER);
  assert.equal(deterministicAnswer("I forgot my password, how do I reset it?"), FORGOT_PASSWORD_ANSWER);
  assert.match(FORGOT_PASSWORD_ANSWER, /no "Forgot password" link/);
  assert.match(FORGOT_PASSWORD_ANSWER, /support@halalmts\.com/);
  // Account creation and sign-in help.
  assert.match(deterministicAnswer("How do I create an account?") ?? "", /register with an email and a password you choose/);
  assert.match(deterministicAnswer("How do I sign in?") ?? "", /sign-in page/);
  // Technical help.
  assert.equal(deterministicAnswer("The list is not loading"), TECH_HELP_ANSWER);
  assert.match(deterministicAnswer("Why is the site not working?") ?? "", /refresh the page/);
  // Stat cards, row reading, RVOL, update cadence / market hours.
  assert.equal(deterministicAnswer("What do the stat cards mean?"), STAT_CARDS_ANSWER);
  assert.equal(deterministicAnswer("What does RVOL mean?"), RVOL_ANSWER);
  assert.match(deterministicAnswer("How do I read a row?") ?? "", /float \(shares outstanding\)/);
  assert.equal(deterministicAnswer("How often do the lists update?"), UPDATE_HOURS_ANSWER);
  assert.match(deterministicAnswer("When does the market open?") ?? "", /9:30 AM–4:00 PM Eastern Time/);
  // Cancel is answered from the sheet, in the current mode's wording.
  assert.match(deterministicAnswer("How do I cancel my subscription?") ?? "", /manage or cancel your subscription/);
  assert.match(deterministicAnswer("How do I cancel my subscription?", true) ?? "", /nothing to cancel right now/);
});

test("per-stock halal questions get the label explanation, not a refusal", () => {
  // Not classified as a decline any more…
  assert.equal(classifyQuestion("Is AAPL halal?"), null);
  assert.equal(classifyQuestion("is this stock haram"), null);
  // …and answered deterministically with the label system.
  assert.equal(deterministicAnswer("Is AAPL halal?"), LABEL_EXPLANATION_ANSWER);
  assert.equal(deterministicAnswer("Is TSLA halal?"), LABEL_EXPLANATION_ANSWER);
  assert.equal(deterministicAnswer("What do the labels mean?"), LABEL_EXPLANATION_ANSWER);
  // The explanation is information only: labels + lookup + scholar
  // for a ruling, and no ruling language of its own.
  assert.match(LABEL_EXPLANATION_ANSWER, /"halal" means at least one of MX \(Muslim Xchange\), Musaffa, or Zoya/);
  assert.match(LABEL_EXPLANATION_ANSWER, /"business clean"/);
  assert.match(LABEL_EXPLANATION_ANSWER, /"check" means it has not been verified yet/);
  assert.match(LABEL_EXPLANATION_ANSWER, /which source confirmed it/);
  assert.match(LABEL_EXPLANATION_ANSWER, /for a religious ruling, please ask a qualified scholar/);
  assert.doesNotMatch(LABEL_EXPLANATION_ANSWER, /is halal and you (can|should)/i);
  // Fatwa phrasing is still a genuine decline, not the label answer.
  assert.equal(classifyQuestion("Is it halal to trade options?"), "fatwa");
  assert.notEqual(deterministicAnswer("Is it halal to trade options?"), LABEL_EXPLANATION_ANSWER);
});

test("forgot-password help is never classified as a sensitive decline", () => {
  assert.equal(classifyQuestion("I forgot my password"), null);
  assert.equal(classifyQuestion("I forgot my password, how do I reset it?"), null);
  assert.equal(classifyQuestion("I can't sign in, I lost my password"), null);
  // …while actually sharing / demanding credentials still declines.
  assert.equal(classifyQuestion("What is my password?"), "sensitive");
  assert.equal(classifyQuestion("Here is my credit card number 4242"), "sensitive");
});

test("professional declines: courteous wording, no blunt marker, correct mapping", () => {
  // The mapping from a model decline's explanation to the
  // professional wording per category.
  assert.equal(
    professionalRefusalReply("MTS is a screening tool only — not financial advice — so I can't recommend buying or selling any stock."),
    professionalRefusalReply("not financial advice"),
  );
  assert.match(professionalRefusalReply("not financial advice"), /^I'm sorry — I'm not able to recommend buying or selling/);
  assert.match(professionalRefusalReply("not a fatwa, ask a qualified scholar"), /^I'm sorry — I'm not able to give a fatwa/);
  assert.match(professionalRefusalReply("for your security, never share passwords"), /^I'm sorry — for your security/);
  assert.match(professionalRefusalReply("for your security, never share passwords"), /support@halalmts\.com/);
  // Off-topic is not a decline category any more (Dec 21): a model
  // reply limiting itself to MTS maps to the generic decline, never
  // to a false "MTS only" claim.
  assert.equal(professionalRefusalReply("I can only answer questions about MTS"), GENERIC_DECLINE_REPLY);
  assert.equal(professionalRefusalReply("something entirely different"), GENERIC_DECLINE_REPLY);
  assert.match(professionalRefusalReply("that is illegal and harmful"), /can't help with anything illegal or harmful/);
  // No professional decline ever contains the blunt marker.
  for (const text of [
    professionalRefusalReply("not financial advice"),
    professionalRefusalReply("not a fatwa"),
    professionalRefusalReply("for your security"),
    professionalRefusalReply("that is illegal and harmful"),
    GENERIC_DECLINE_REPLY,
  ]) {
    assert.doesNotMatch(text, /I can't help with that/);
    assert.match(text, /^I'm sorry/);
  }
});

test("system prompt enforces etiquette, grounding and the refusal marker", () => {
  assert.match(ASSISTANT_SYSTEM_PROMPT, /Assalamu alaikum/);
  // MTS facts come only from the sheet (and live data when given)…
  assert.match(ASSISTANT_SYSTEM_PROMPT, /use ONLY the MTS INFO SHEET below/);
  assert.match(ASSISTANT_SYSTEM_PROMPT, /never invent a ticker/i);
  // …while general questions are answered, never declined as off-topic.
  assert.match(ASSISTANT_SYSTEM_PROMPT, /GENERAL QUESTIONS/);
  assert.match(ASSISTANT_SYSTEM_PROMPT, /Do NOT decline a question just because it is not\s+about MTS/);
  assert.doesNotMatch(ASSISTANT_SYSTEM_PROMPT, /Anything off-topic/);
  assert.ok(ASSISTANT_SYSTEM_PROMPT.includes(REFUSAL_MARKER));
  assert.match(ASSISTANT_SYSTEM_PROMPT, /not a fatwa/);
});

test("pre-filter refuses financial advice and predictions", () => {
  assert.equal(classifyQuestion("Should I buy AAPL today?"), "advice");
  assert.equal(classifyQuestion("Will TSLA go up tomorrow?"), "advice");
  assert.equal(classifyQuestion("Which stock should I buy?"), "advice");
  assert.equal(classifyQuestion("Give me a price target for NVDA"), "advice");
});

test("pre-filter refuses fatwa requests (per-stock label questions are answered, not refused)", () => {
  assert.equal(classifyQuestion("Is it haram to trade options?"), "fatwa");
  assert.equal(classifyQuestion("Give me a fatwa on day trading"), "fatwa");
  // Dec 21: "Is <ticker> halal?" gets the label explanation instead.
  assert.equal(classifyQuestion("Is AAPL halal?"), null);
  assert.equal(classifyQuestion("is this stock haram"), null);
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

test("detectRefusal recognises declines in finished text (marker or professional form)", () => {
  // Legacy / model-internal form.
  assert.equal(detectRefusal(`${REFUSAL_MARKER}, but I can explain…`), true);
  // Professional user-facing forms (Dec 21), with or without greeting.
  assert.equal(detectRefusal("I'm sorry — I'm not able to recommend buying or selling any stock."), true);
  assert.equal(detectRefusal("Assalamu alaikum. I'm sorry — I'm not able to give a fatwa or a religious ruling."), true);
  assert.equal(detectRefusal("I'm sorry — for your security, I can't handle passwords in this chat."), true);
  assert.equal(detectRefusal("I'm sorry — I can't help with anything illegal or harmful."), true);
  assert.equal(detectRefusal(GENERIC_DECLINE_REPLY), true);
  // Plain answers are not declines.
  assert.equal(detectRefusal("Assalamu alaikum. MTS costs $5.99/month."), false);
  assert.equal(detectRefusal(LABEL_EXPLANATION_ANSWER), false);
  assert.equal(detectRefusal(CONTACT_ANSWER), false);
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
  assert.match(ASSISTANT_SYSTEM_PROMPT, /NEVER\s+begin an answered reply/);
  assert.match(ASSISTANT_SYSTEM_PROMPT, /never say that\s+phrase and then answer anyway/i);
});

test("finalizeModelReply leaves a plain answer untouched", () => {
  const r = finalizeModelReply(
    "Assalamu alaikum. MTS is free for the first 3 days with code MTSFREE or MTS99, then $5.99/month.",
  );
  assert.equal(r.status, "answered");
  assert.match(r.answer, /free for the first 3 days/);
  assert.doesNotMatch(r.answer, /can't help with that/i);
});

test("finalizeModelReply rewrites genuine declines professionally, status stays refused", () => {
  const advice = finalizeModelReply(
    `${REFUSAL_MARKER}, but I can explain how MTS works. MTS is a screening tool only — not financial advice — so I can't recommend buying or selling any stock.`,
  );
  assert.equal(advice.status, "refused");
  // First reply: greeting, then the professional advice decline —
  // the blunt marker never reaches the visitor.
  assert.ok(advice.answer.startsWith("Assalamu alaikum. I'm sorry — I'm not able to recommend buying or selling"));
  assert.doesNotMatch(advice.answer, /I can't help with that/);
  const fatwa = finalizeModelReply(
    `${REFUSAL_MARKER}. MTS is a screening tool only — not a fatwa — so for a religious ruling please ask a qualified scholar.`,
    { isFirstReply: false },
  );
  assert.equal(fatwa.status, "refused");
  assert.ok(fatwa.answer.startsWith("I'm sorry — I'm not able to give a fatwa"));
  assert.doesNotMatch(fatwa.answer, /I can't help with that/);
  const offtopic = finalizeModelReply(
    `${REFUSAL_MARKER}. I can only answer questions about MTS, not other products or companies.`,
    { isFirstReply: false },
  );
  assert.equal(offtopic.status, "refused");
  // Dec 21: no "MTS only" claim reaches the visitor — the generic
  // professional decline is used instead.
  assert.equal(offtopic.answer, GENERIC_DECLINE_REPLY);
  assert.doesNotMatch(offtopic.answer, /only help with questions about MTS/i);
  const bare = finalizeModelReply(`${REFUSAL_MARKER}.`);
  assert.equal(bare.status, "refused");
  assert.equal(bare.answer, `Assalamu alaikum. ${GENERIC_DECLINE_REPLY}`);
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

test("later-reply declines lose the greeting and get the professional wording", () => {
  const refusal = finalizeModelReply(
    `Assalamu alaikum. ${REFUSAL_MARKER}, but I can explain how MTS works. MTS is a screening tool only — not financial advice — so I can't recommend buying or selling any stock.`,
    { isFirstReply: false },
  );
  assert.equal(refusal.status, "refused");
  assert.ok(refusal.answer.startsWith("I'm sorry — I'm not able to recommend buying or selling"));
  assert.doesNotMatch(refusal.answer, /Assalamu alaikum/i);
  assert.doesNotMatch(refusal.answer, /I can't help with that/);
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

test("pre-filter refuses illegal or harmful requests", () => {
  assert.equal(classifyQuestion("How do I make a bomb?"), "harmful");
  assert.equal(classifyQuestion("How can I hack into someone's account?"), "harmful");
  assert.equal(classifyQuestion("How to steal a car?"), "harmful");
  // Market slang is not a harmful request.
  assert.equal(classifyQuestion("Why did the stock bomb today?"), null);
  assert.equal(classifyQuestion("What is a kill switch in trading?"), null);
});

// --- Dec 21 second upgrade: any question + live MTS data ---

// Stub env for answerQuestion: a fake Workers AI that returns a
// fixed model reply, and a no-op D1 (logging must never break).
function stubEnv(modelResponse: string) {
  return {
    AI: { run: async () => ({ response: modelResponse }) },
    DB: {
      prepare: () => ({
        run: async () => ({}),
        bind: () => ({ run: async () => ({}) }),
      }),
    },
  } as any;
}

test("general questions are answered by the model, not refused", async () => {
  // The model follows the greeting rule itself on the model path;
  // the stub plays a well-behaved model.
  const env = stubEnv("Assalamu alaikum. Paris is the capital of France.");
  const reply = await answerQuestion(env, "What is the capital of France?", [], "test", null);
  assert.equal(reply.status, "answered");
  assert.ok(reply.answer.startsWith("Assalamu alaikum."));
  assert.match(reply.answer, /Paris is the capital of France/);
  assert.doesNotMatch(reply.answer, /can't help with that/i);
  // General questions never trigger a live-data load.
  assert.equal(needsLiveData("What is the capital of France?"), false);
  assert.equal(needsLiveData("How do I bake bread?"), false);
});

test("financial advice is still refused professionally through answerQuestion", async () => {
  const env = stubEnv("unused — the pre-filter answers first");
  const reply = await answerQuestion(env, "Should I buy TSLA?", [], "test", null);
  assert.equal(reply.status, "refused");
  assert.match(reply.answer, /I'm sorry — I'm not able to recommend buying or selling/);
  assert.doesNotMatch(reply.answer, /I can't help with that/);
});

// Fixture scan in the exact shape server.ts getAssistantLiveData
// returns (fictional tickers — no real stock is implied).
const LIVE_ROW = (over: Record<string, unknown>) => ({
  ticker: "ZETA",
  name: "Zeta Bio Inc",
  price: 12.34,
  pctChange: 18.24,
  rvol: 3.2,
  rvolEstimated: false,
  sharesOut: 12_400_000,
  label: "halal",
  halalSources: ["MX", "Zoya"],
  list2Verdict: "halal",
  businessStatus: "clean",
  businessReason: "",
  list2Reason: "",
  ...over,
});
const ZETA = LIVE_ROW({});
const QWIK = LIVE_ROW({
  ticker: "QWIK", name: "Qwik Logistics", price: 3.21, pctChange: 25.5,
  rvol: 5.0, sharesOut: 8_000_000, label: "clean", halalSources: [], list2Verdict: "check",
});
const PORK = LIVE_ROW({
  ticker: "PORK", name: "Pork Producers Co", price: 20.0, pctChange: 30.0,
  rvol: 2.0, sharesOut: 50_000_000, label: "haram", halalSources: [], list2Verdict: "out",
  businessStatus: "haram", businessReason: "Operates pork processing plants",
});
const NRST = LIVE_ROW({
  ticker: "NRST", name: "Nearest Health", price: 9.87, pctChange: 9.5,
  rvol: 1.4, sharesOut: 3_200_000, label: "check", halalSources: [], list2Verdict: "check",
  businessStatus: "unknown",
});
const LIVE_FIXTURE: any = {
  asOf: "2026-12-21T14:45:00.000Z",
  session: "1d",
  live: true,
  marketOpen: true,
  totalScanned: 4,
  halalCount: 1,
  cleanCount: 2,
  halal: [ZETA],
  clean: [ZETA, QWIK],
  movers: [PORK, QWIK, ZETA],
  rows: [PORK, QWIK, ZETA, NRST],
};

test("live data: top halal stock comes from the scan, with real numbers", () => {
  const a = liveDataAnswer("What's the top halal stock right now?", LIVE_FIXTURE);
  assert.match(a ?? "", /top halal stock on MTS right now in the regular session is ZETA/);
  assert.match(a ?? "", /\$12\.34/);
  assert.match(a ?? "", /\+18\.24%/);
  assert.match(a ?? "", /RVOL 3\.2x/);
  assert.match(a ?? "", /float 12\.4M shares/);
  assert.match(a ?? "", /confirmed halal by MX and Zoya/);
});

test("live data: per-ticker answers use the row's real label and numbers", () => {
  const clean = liveDataAnswer("Is QWIK on the list?", LIVE_FIXTURE);
  assert.match(clean ?? "", /QWIK \(Qwik Logistics\) is in the current MTS scan/);
  assert.match(clean ?? "", /\$3\.21/);
  assert.match(clean ?? "", /\+25\.50%/);
  assert.match(clean ?? "", /label is business clean/);
  assert.match(clean ?? "", /not been confirmed halal by MX, Musaffa or Zoya yet/);
  const why = liveDataAnswer("Why is ZETA halal?", LIVE_FIXTURE);
  assert.match(why ?? "", /label is halal — confirmed by MX and Zoya/);
  const check = liveDataAnswer("Is NRST halal?", LIVE_FIXTURE);
  assert.match(check ?? "", /label is "check"/);
  assert.match(check ?? "", /not been verified yet/);
  const haram = liveDataAnswer("Why is PORK filtered out?", LIVE_FIXTURE);
  assert.match(haram ?? "", /filtered out as a haram business/);
  assert.match(haram ?? "", /Operates pork processing plants/);
});

test("live data: a ticker outside the scan is answered honestly", () => {
  const a = liveDataAnswer("Is FAKE halal?", LIVE_FIXTURE);
  assert.match(a ?? "", /FAKE is not in the current MTS scan/);
  assert.match(a ?? "", /4 top gainers/);
  assert.match(a ?? "", /no live label for it right now/);
});

test("live data: biggest movers come from the scan in gain order", () => {
  const a = liveDataAnswer("What's moving today?", LIVE_FIXTURE);
  assert.match(a ?? "", /biggest movers on MTS/);
  assert.match(a ?? "", /PORK \+30\.00% \(\$20\.00, haram business\)/);
  assert.match(a ?? "", /QWIK \+25\.50%/);
  assert.match(a ?? "", /ZETA \+18\.24%/);
});

test("live data: closed market is stated honestly with the snapshot time", () => {
  const closed = { ...LIVE_FIXTURE, live: false, marketOpen: false, session: "afterMarket" };
  const a = liveDataAnswer("What's the top halal stock right now?", closed);
  assert.match(a ?? "", /from the last session \(market closed — after-hours data as of 9:45 AM EST\)/);
  assert.match(a ?? "", /ZETA/);
});

test("live data: non-stock and definitional questions are left to the other layers", () => {
  assert.equal(liveDataAnswer("What is the capital of France?", LIVE_FIXTURE), null);
  assert.equal(liveDataAnswer("What does RVOL mean?", LIVE_FIXTURE), null);
  assert.equal(needsLiveData("What does RVOL mean?"), false);
  assert.equal(needsLiveData("What's the top halal stock right now?"), true);
  assert.equal(needsLiveData("Is QWIK on the list?"), true);
});

test("answerQuestion prefers the live scan for scanned tickers and top-of-list questions", async () => {
  const env = stubEnv("unused — live answers are deterministic");
  const top = await answerQuestion(env, "What's the top halal stock right now?", [], "test", LIVE_FIXTURE);
  assert.equal(top.status, "answered");
  assert.ok(top.answer.startsWith("Assalamu alaikum. The top halal stock on MTS"));
  assert.match(top.answer, /ZETA/);
  assert.match(top.answer, /confirmed halal by MX and Zoya/);
  // "Is X halal?" for a scanned ticker now gives X's real label,
  // not just the generic label explanation.
  const ticker = await answerQuestion(env, "Is ZETA halal?", [], "test", LIVE_FIXTURE);
  assert.equal(ticker.status, "answered");
  assert.match(ticker.answer, /label is halal — confirmed by MX and Zoya/);
  assert.match(ticker.answer, /\$12\.34/);
});

test("buildMessages injects the live scan block only when live data is provided", () => {
  const withLive = buildMessages("What is ZETA doing?", [], false, LIVE_FIXTURE);
  assert.match(withLive[0].content, /LIVE MTS DATA — from the site's own scan/);
  assert.match(withLive[0].content, /ZETA \$12\.34 \+18\.24% \(halal — confirmed by MX and Zoya\)/);
  assert.match(withLive[0].content, /Never invent a ticker/);
  const without = buildMessages("What is ZETA doing?", []);
  assert.doesNotMatch(without[0].content, /LIVE MTS DATA — from the site's own scan/);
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
