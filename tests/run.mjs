// Bundles worker/src/server.ts to build-test/server.mjs and
// client/src/indicators.ts to build-test/indicators.mjs with esbuild
// (no type-checking — `npm run typecheck` covers that) so node --test
// can import the pure screening and indicator functions. The Worker
// itself is never run from this build — wrangler builds it.
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
execSync(
  "npx esbuild worker/src/server.ts --bundle --platform=node --format=esm --outfile=build-test/server.mjs --log-level=warning",
  { cwd: root, stdio: "inherit" },
);
execSync(
  "npx esbuild client/src/indicators.ts --bundle --platform=node --format=esm --outfile=build-test/indicators.mjs --log-level=warning",
  { cwd: root, stdio: "inherit" },
);
execSync(
  "npx esbuild client/src/groups.ts --bundle --platform=node --format=esm --outfile=build-test/groups.mjs --log-level=warning",
  { cwd: root, stdio: "inherit" },
);
execSync(
  "npx esbuild client/src/momentum.ts --bundle --platform=node --format=esm --outfile=build-test/momentum.mjs --log-level=warning",
  { cwd: root, stdio: "inherit" },
);
execSync(
  "npx esbuild worker/src/index.ts --bundle --platform=node --format=esm --outfile=build-test/worker.mjs --log-level=warning",
  { cwd: root, stdio: "inherit" },
);
execSync(
  "npx esbuild worker/src/billing.ts --bundle --platform=node --format=esm --outfile=build-test/billing.mjs --log-level=warning",
  { cwd: root, stdio: "inherit" },
);
execSync(
  "npx esbuild worker/src/assistant.ts --bundle --platform=node --format=esm --outfile=build-test/assistant.mjs --log-level=warning",
  { cwd: root, stdio: "inherit" },
);
execSync(
  "npx esbuild client/src/social.ts --bundle --platform=node --format=esm --outfile=build-test/social.mjs --log-level=warning",
  { cwd: root, stdio: "inherit" },
);
execSync("node --test tests/screening.test.ts tests/indicators.test.ts tests/scan-store.test.ts tests/write-saving.test.ts tests/scan-diag.test.ts tests/scan-chunk.test.ts tests/mts-display.test.ts tests/asset-content-type.test.ts tests/billing.test.ts tests/owner-lock.test.ts tests/groups.test.ts tests/momentum.test.ts tests/assistant.test.ts tests/social.test.ts tests/preview.test.ts tests/ops-stats.test.ts", { cwd: root, stdio: "inherit" });
