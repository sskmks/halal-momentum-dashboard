// Dec 19: header/footer social follow links — exact MTS URLs, icon-only data.
import test from "node:test";
import assert from "node:assert/strict";
import { SOCIAL_LINKS } from "../build-test/social.mjs";

test("social links: exactly Instagram @mts.halal and the MTS Facebook Page", () => {
  assert.equal(SOCIAL_LINKS.length, 2);
  const byKey = Object.fromEntries(SOCIAL_LINKS.map((s) => [s.key, s.href]));
  assert.equal(byKey.instagram, "https://www.instagram.com/mts.halal");
  assert.equal(byKey.facebook, "https://www.facebook.com/profile.php?id=61597472174019");
});
