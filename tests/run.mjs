// Bundles worker/src/server.ts and worker/src/webull.ts to build-test/*.mjs
// with esbuild (no type-checking — `npm run typecheck` covers that) so
// node --test can import the pure screening and Webull functions. The
// Worker itself is never run from this build — wrangler builds it.
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
execSync(
  "npx esbuild worker/src/server.ts --bundle --platform=node --format=esm --outfile=build-test/server.mjs --log-level=warning",
  { cwd: root, stdio: "inherit" },
);
execSync(
  "npx esbuild worker/src/webull.ts --bundle --platform=node --format=esm --outfile=build-test/webull.mjs --log-level=warning",
  { cwd: root, stdio: "inherit" },
);
execSync("node --test tests/screening.test.ts tests/webull.test.ts", { cwd: root, stdio: "inherit" });
