import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error bundled by tests/run.mjs
import { assetContentType } from "../build-test/worker.mjs";

test("asset Content-Type by extension (iPhone octet-stream regression)", () => {
  assert.equal(assetContentType("/"), "text/html; charset=utf-8");
  assert.equal(assetContentType("/index.html"), "text/html; charset=utf-8");
  assert.equal(assetContentType("/assets/index-abc.js"), "text/javascript; charset=utf-8");
  assert.equal(assetContentType("/assets/index-abc.css"), "text/css; charset=utf-8");
  assert.equal(assetContentType("/favicon.ico"), "image/x-icon");
  assert.equal(assetContentType("/logo.svg"), "image/svg+xml");
  assert.equal(assetContentType("/some/spa/route"), "text/html; charset=utf-8");
  assert.equal(assetContentType("/file.unknownext"), null);
});
