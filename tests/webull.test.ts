// Webull OpenAPI tests — run with `npm test`.
// They import the pure/client functions straight from worker/src/webull.ts
// (compiled to JS first by the test script — see tests/run.mjs).
// Network is stubbed: global fetch is replaced with a canned responder,
// so no real Webull call is ever made and no credential is needed.
// These prove: the signature matches Webull's own worked example, the
// order body is exactly the documented shape, invalid orders are
// rejected before any network call, place requires an explicit confirm,
// the App Secret never appears in a header, and a PENDING token
// surfaces as needs-verification instead of failing silently.
import test from "node:test";
import assert from "node:assert/strict";
import {
  OrderInput,
  WebullError,
  __resetWebullTokenForTests,
  buildOrderBody,
  ensureWebullToken,
  webullAccountSummary,
  webullPlaceOrder,
  webullPositions,
  webullPreviewOrder,
  webullSign,
} from "../build-test/webull.mjs";

const FAKE_ENV = {
  WEBULL_APP_KEY: "testkey123",
  WEBULL_APP_SECRET: "testsecret456",
  WEBULL_ENV: "sandbox",
};

test("signature matches Webull's worked example from the Signature doc", async () => {
  const { signature } = await webullSign({
    path: "/trade/place_order",
    query: { a1: "webull", a2: "123", a3: "xxx", q1: "yyy" },
    bodyString: '{"k1":123,"k2":"this is the api request body","k3":true,"k4":{"foo":[1,2]}}',
    appKey: "776da210ab4a452795d74e726ebd74b6",
    appSecret: "0f50a2e853334a9aae1a783bee120c1f",
    host: "api.webull.com",
    timestamp: "2022-01-04T03:55:31Z",
    nonce: "48ef5afed43d4d91ae514aaeafbc29ba",
  });
  assert.equal(signature, "WmKFpDtQMSUhCYjmgA66EX5dQo+pS4qOwu3Kl0tb6KU=");
});

test("order body is exactly the documented Place Order shape", () => {
  const body = buildOrderBody(
    "ACC123",
    { symbol: "AAPL", side: "BUY", orderType: "LIMIT", limitPrice: 180, quantity: 10, timeInForce: "DAY" },
    "hltestorderid001",
  );
  assert.deepEqual(body, {
    account_id: "ACC123",
    new_orders: [
      {
        client_order_id: "hltestorderid001",
        combo_type: "NORMAL",
        symbol: "AAPL",
        instrument_type: "EQUITY",
        market: "US",
        order_type: "LIMIT",
        limit_price: "180.00",
        quantity: "10",
        side: "BUY",
        time_in_force: "DAY",
        support_trading_session: "ALL",
        entrust_type: "QTY",
      },
    ],
  });
  // A market order carries no limit_price.
  const mkt = buildOrderBody(
    "ACC123",
    { symbol: "AAPL", side: "SELL", orderType: "MARKET", quantity: 5, timeInForce: "GTC" },
    "hltestorderid002",
  );
  assert.equal("limit_price" in (mkt.new_orders as Record<string, unknown>[])[0], false);
});

test("invalid orders are rejected before any network call", () => {
  assert.throws(() => OrderInput.parse({ symbol: "TOOLONGNAME", side: "BUY", orderType: "MARKET", quantity: 1, timeInForce: "DAY" }));
  assert.throws(() => OrderInput.parse({ symbol: "AAPL", side: "BUY", orderType: "MARKET", quantity: 0, timeInForce: "DAY" }));
  assert.throws(() => OrderInput.parse({ symbol: "AAPL", side: "BUY", orderType: "LIMIT", quantity: 1, timeInForce: "DAY" }));
  assert.throws(() => OrderInput.parse({ symbol: "AAPL", side: "HOLD", orderType: "MARKET", quantity: 1, timeInForce: "DAY" }));
  // Valid inputs pass.
  assert.equal(OrderInput.parse({ symbol: "aapl", side: "BUY", orderType: "MARKET", quantity: 1, timeInForce: "DAY" }).symbol, "AAPL");
});

// ---- mocked-Webull tests ----

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

function installFetchStub(scenario: "normal" | "pending") {
  const captured: Captured[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    const u = new URL(url);
    captured.push({ url, method: init?.method ?? "GET", headers: init?.headers ?? {}, body: init?.body ?? null });
    const ok = (json: unknown) => new Response(JSON.stringify(json), { status: 200, headers: { "Content-Type": "application/json" } });
    if (u.pathname === "/auth/tokens/create") {
      return ok({ token: "aabbccddeeff00112233445566778899", expires_at: Date.now() + 15 * 24 * 60 * 60_000, status: scenario === "pending" ? "PENDING" : "NORMAL" });
    }
    if (u.pathname === "/auth/tokens/check") {
      return ok({ token: "aabbccddeeff00112233445566778899", expires_at: Date.now() + 15 * 24 * 60 * 60_000, status: scenario === "pending" ? "PENDING" : "NORMAL" });
    }
    if (u.pathname === "/trading/accounts/list") {
      return ok([{ account_id: "ACC123456789", account_type: "SECURITIES" }]);
    }
    if (u.pathname === "/trading/assets/balances/get") {
      return ok({ net_liquidation: 10000, buying_power: 5000, cash: 4000, market_value: 6000 });
    }
    if (u.pathname === "/trading/assets/positions/list") {
      return ok([{ symbol: "AAPL", quantity: 10, market_value: 1800, cost: 1700, unrealized_pnl: 100 }]);
    }
    if (u.pathname === "/trading/orders/preview") {
      return ok({ estimated_cost: 1800, buying_power_after: 3200 });
    }
    if (u.pathname === "/trading/orders/place") {
      return ok({ order_id: "ORD123", client_order_id: "hltestorderid001" });
    }
    return new Response(JSON.stringify({ code: "NOT_FOUND", msg: "not found in stub" }), { status: 404 });
  }) as typeof fetch;
  return {
    captured,
    restore: () => {
      globalThis.fetch = origFetch;
    },
  };
}

test("mocked Webull: account + positions flow, secret never leaves in a header", async () => {
  __resetWebullTokenForTests();
  const stub = installFetchStub("normal");
  try {
    const env = FAKE_ENV as never;
    const summary = await webullAccountSummary(env);
    assert.equal(summary.accounts[0].accountIdMasked, "…6789");
    assert.equal(summary.accounts[0].accountType, "SECURITIES");
    assert.equal(summary.balance?.buyingPower, 5000);
    const positions = await webullPositions(env, "ACC123456789");
    assert.equal(positions[0].symbol, "AAPL");
    assert.equal(positions[0].quantity, 10);
    // Every captured request carried the key + signature, and none
    // carried the secret anywhere (header name or value).
    for (const c of stub.captured) {
      assert.ok(c.headers["x-app-key"] === "testkey123");
      assert.ok(c.headers["x-signature"]);
      assert.ok(!JSON.stringify(c.headers).includes("testsecret456"));
      assert.ok(!JSON.stringify(c.headers).includes("x-app-secret"));
    }
    // The token created by the stub was attached to trading calls.
    const trading = stub.captured.find((c) => c.url.includes("/trading/accounts/list"));
    assert.equal(trading?.headers["x-access-token"], "aabbccddeeff00112233445566778899");
  } finally {
    stub.restore();
  }
});

test("mocked Webull: preview then place-with-confirm", async () => {
  __resetWebullTokenForTests();
  const stub = installFetchStub("normal");
  try {
    const env = FAKE_ENV as never;
    const preview = await webullPreviewOrder(env, {
      symbol: "AAPL",
      side: "BUY",
      orderType: "LIMIT",
      limitPrice: 180,
      quantity: 10,
      timeInForce: "DAY",
      price: 179,
    });
    assert.equal(preview.estimatedCost, 1800);
    const previewCall = stub.captured.find((c) => c.url.includes("/trading/orders/preview"));
    assert.ok(previewCall);
    const previewBody = JSON.parse(previewCall.body ?? "{}") as Record<string, unknown>;
    assert.equal(previewBody.account_id, "ACC123456789");
    const placed = await webullPlaceOrder(env, {
      symbol: "AAPL",
      side: "BUY",
      orderType: "LIMIT",
      limitPrice: 180,
      quantity: 10,
      timeInForce: "DAY",
      confirm: true,
    });
    assert.equal(placed.orderId, "ORD123");
  } finally {
    stub.restore();
  }
});

test("place without confirm is refused before any network call", async () => {
  __resetWebullTokenForTests();
  const stub = installFetchStub("normal");
  try {
    await assert.rejects(
      webullPlaceOrder(FAKE_ENV as never, { symbol: "AAPL", side: "BUY", orderType: "MARKET", quantity: 1, timeInForce: "DAY" }),
      (e: unknown) => e instanceof WebullError && e.code === "confirm_required",
    );
    assert.equal(stub.captured.length, 0);
  } finally {
    stub.restore();
  }
});

test("PENDING token in production surfaces as needs-verification", async () => {
  __resetWebullTokenForTests();
  const stub = installFetchStub("pending");
  try {
    const env = { ...FAKE_ENV, WEBULL_ENV: "production" } as never;
    const ensured = await ensureWebullToken(env);
    assert.equal(ensured.needsVerification, true);
    assert.equal(ensured.token, null);
  } finally {
    stub.restore();
  }
});
