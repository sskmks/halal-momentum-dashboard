import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error bundled by tests/run.mjs
import {
  checkoutParams, entitledNow, freeWithAccount, gateActive, hashPassword, isEntitled, paywallEnforced,
  trialCodeMatches, trialKindForCode, verifyPassword, verifyStripeSignature,
} from "../build-test/billing.mjs";

const base = { userId: "u1", email: "a@b.com", origin: "https://mts.halalmts.workers.dev" };

test("checkout: $5.99/mo, no trial without code", () => {
  const p = checkoutParams({ ...base });
  assert.equal(p.mode, "subscription");
  assert.equal(p["line_items[0][price_data][unit_amount]"], "599");
  assert.equal(p["line_items[0][price_data][recurring][interval]"], "month");
  assert.equal(p["subscription_data[trial_period_days]"], undefined);
  assert.equal(p["line_items[1][price_data][unit_amount]"], undefined);
  assert.match(p["custom_text[submit][message]"], /\$5\.99\/month/);
});

test("checkout: free code = $0 today + 3-day trial then $5.99/mo, no one-time line item", () => {
  const p = checkoutParams({ ...base, freeTrial: true });
  assert.equal(p.mode, "subscription");
  assert.equal(p["line_items[0][price_data][unit_amount]"], "599");
  assert.equal(p["subscription_data[trial_period_days]"], "3");
  assert.equal(p["line_items[1][price_data][unit_amount]"], undefined);
  assert.equal(p["line_items[1][quantity]"], undefined);
  assert.equal(p["metadata[trial]"], "free");
  assert.match(p["custom_text[submit][message]"], /Free for 3 days, then \$5\.99\/month/);
  assert.equal(p.payment_method_collection, "always");
});

test("trial kinds: MTSFREE is free, retired MTS99 aliases to free, wrong code is neither", () => {
  assert.equal(trialKindForCode({}, "MTSFREE"), "free");
  assert.equal(trialKindForCode({}, " mtsfree "), "free");
  assert.equal(trialKindForCode({}, "MTS99"), "free");
  assert.equal(trialKindForCode({}, "mts99"), "free");
  assert.equal(trialKindForCode({}, "NOPE"), null);
  assert.equal(trialKindForCode({}, undefined), null);
  assert.equal(trialCodeMatches({}, "MTSFREE"), true);
  assert.equal(trialCodeMatches({}, "MTS99"), true);
  assert.equal(trialKindForCode({ FREE_TRIAL_CODE: "FREE3" }, "free3"), "free");
  assert.equal(trialKindForCode({ FREE_TRIAL_CODE: "FREE3" }, "MTSFREE"), null);
});

test("trial code match is case-insensitive, wrong code rejected", () => {
  assert.equal(trialCodeMatches({}, "mts99"), true);
  assert.equal(trialCodeMatches({}, " MTS99 "), true);
  assert.equal(trialCodeMatches({}, "NOPE"), false);
  assert.equal(trialCodeMatches({}, undefined), false);
  assert.equal(trialCodeMatches({ TRIAL_CODE: "HALAL3" }, "halal3"), true);
  assert.equal(trialCodeMatches({ TRIAL_CODE: "HALAL3" }, "MTS99"), false);
});

test("paywall enforces only when on AND Stripe configured (owner never locked out by half-setup)", () => {
  assert.equal(paywallEnforced({}), false);
  assert.equal(paywallEnforced({ PAYWALL_ENABLED: "1" }), false);
  assert.equal(paywallEnforced({ STRIPE_SECRET_KEY: "sk_test_x" }), false);
  assert.equal(paywallEnforced({ PAYWALL_ENABLED: "1", STRIPE_SECRET_KEY: "sk_test_x" }), true);
});

test("entitlement: owner free forever, active/trialing in, canceled out", () => {
  const now = 1_800_000_000;
  const u = (over: object) => ({ id: "1", email: "a@b.com", password_hash: "", stripe_customer_id: null, stripe_subscription_id: null, subscription_status: null, current_period_end: null, is_owner: 0, ...over });
  assert.equal(isEntitled(null, now), false);
  assert.equal(isEntitled(u({ is_owner: 1 }), now), true);
  assert.equal(isEntitled(u({ subscription_status: "trialing", current_period_end: now + 100 }), now), true);
  assert.equal(isEntitled(u({ subscription_status: "active", current_period_end: now + 100 }), now), true);
  assert.equal(isEntitled(u({ subscription_status: "canceled", current_period_end: now + 100 }), now), false);
  assert.equal(isEntitled(u({ subscription_status: null }), now), false);
  assert.equal(isEntitled(u({ subscription_status: "past_due", current_period_end: now - 100 }), now), false);
});

test("free-with-account: var parsing and gate activation", () => {
  assert.equal(freeWithAccount({}), false);
  assert.equal(freeWithAccount({ FREE_WITH_ACCOUNT: "0" }), false);
  assert.equal(freeWithAccount({ FREE_WITH_ACCOUNT: "1" }), true);
  assert.equal(freeWithAccount({ FREE_WITH_ACCOUNT: "true" }), true);
  // Free mode alone engages the gate (sign-in required) even with
  // the paid paywall unconfigured; both off = gate off.
  assert.equal(gateActive({ FREE_WITH_ACCOUNT: "1" }), true);
  assert.equal(gateActive({}), false);
  assert.equal(gateActive({ PAYWALL_ENABLED: "1", STRIPE_SECRET_KEY: "sk_test_x" }), true);
  assert.equal(gateActive({ FREE_WITH_ACCOUNT: "0", PAYWALL_ENABLED: "0", STRIPE_SECRET_KEY: "sk_test_x" }), false);
});

test("free-with-account entitlement: signed-in non-subscriber in, logged-out out", () => {
  const now = 1_800_000_000;
  const u = (over: object) => ({ id: "1", email: "a@b.com", password_hash: "", stripe_customer_id: null, stripe_subscription_id: null, subscription_status: null, current_period_end: null, is_owner: 0, ...over });
  const free = { FREE_WITH_ACCOUNT: "1", PAYWALL_ENABLED: "1", STRIPE_SECRET_KEY: "sk_test_x" };
  // Any registered account passes in free mode — no subscription,
  // no trial, even a canceled one; only a session is required.
  assert.equal(entitledNow(free, u({}), now), true);
  assert.equal(entitledNow(free, u({ subscription_status: "canceled", current_period_end: now - 100 }), now), true);
  assert.equal(entitledNow(free, u({ is_owner: 1 }), now), true);
  assert.equal(entitledNow(free, null, now), false);
  // Free mode wins even if Stripe is missing (gate still requires login).
  assert.equal(entitledNow({ FREE_WITH_ACCOUNT: "1" }, u({}), now), true);
  assert.equal(entitledNow({ FREE_WITH_ACCOUNT: "1" }, null, now), false);
});

test("free mode OFF restores paid behavior exactly", () => {
  const now = 1_800_000_000;
  const u = (over: object) => ({ id: "1", email: "a@b.com", password_hash: "", stripe_customer_id: null, stripe_subscription_id: null, subscription_status: null, current_period_end: null, is_owner: 0, ...over });
  const paid = { PAYWALL_ENABLED: "1", STRIPE_SECRET_KEY: "sk_test_x" };
  const paidExplicitOff = { ...paid, FREE_WITH_ACCOUNT: "0" };
  for (const env of [paid, paidExplicitOff]) {
    assert.equal(entitledNow(env, u({}), now), false);
    assert.equal(entitledNow(env, u({ subscription_status: "active", current_period_end: now + 100 }), now), true);
    assert.equal(entitledNow(env, u({ is_owner: 1 }), now), true);
    assert.equal(entitledNow(env, null, now), false);
  }
  // Gate fully off: everyone entitled (historical open-site /me state).
  assert.equal(entitledNow({}, null, now), true);
  assert.equal(entitledNow({ PAYWALL_ENABLED: "0" }, null, now), true);
});

test("password hash/verify", async () => {
  const h = await hashPassword("correct horse battery");
  assert.equal(await verifyPassword("correct horse battery", h), true);
  assert.equal(await verifyPassword("wrong", h), false);
});

test("stripe webhook signature", async () => {
  const secret = "whsec_test";
  const payload = JSON.stringify({ type: "checkout.session.completed" });
  const t = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`));
  const sig = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  assert.equal(await verifyStripeSignature(payload, `t=${t},v1=${sig}`, secret), true);
  assert.equal(await verifyStripeSignature(payload, `t=${t},v1=${"0".repeat(64)}`, secret), false);
  assert.equal(await verifyStripeSignature(payload, null, secret), false);
  assert.equal(await verifyStripeSignature(payload, `t=${t - 9999},v1=${sig}`, secret), false);
});
