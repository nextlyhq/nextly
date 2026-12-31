import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".."
);

/*
 * The command as a contributor starts it, on a Node that strips no types.
 *
 * Every Node `engines` allows strips types by default, but only syntax it can
 * erase: an enum or a parameter property in a `.ts` module still fails to
 * load, and `--no-experimental-strip-types` turns stripping off altogether.
 * Every module the command loads is JavaScript, so it loads either way, and
 * turning stripping off here is what makes a `.ts` import visible. Vitest
 * transforms TypeScript itself, so only a separate process can see this.
 */
describe("the visual check's entry, on a Node without type stripping", () => {
  it("loads and prints its usage", () => {
    const result = spawnSync(
      process.execPath,
      [
        "--no-experimental-strip-types",
        "scripts/visual-check/run.mjs",
        "--help",
      ],
      { cwd: ROOT, encoding: "utf8" }
    );
    expect(result.stderr).not.toMatch(/ERR_UNKNOWN_FILE_EXTENSION|\.ts/);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^Usage: pnpm visual-check/m);
  });
});
