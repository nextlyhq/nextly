/**
 * The package's migration modules against its tables: `nextly migrate:create
 * --plugin`, run on a copy of the schema, finds nothing to generate, so a
 * table changed without a migration (which an existing site would never
 * receive) fails here instead of shipping.
 */
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("the AI package's migration modules against its tables", () => {
  it("leave the generator nothing to generate", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "ai-migration-drift-"));
    try {
      cpSync(join(packageRoot, "src/schema"), join(scratch, "src/schema"), {
        recursive: true,
        filter: source => !source.includes("node_modules"),
      });
      cpSync(join(packageRoot, "src/name.ts"), join(scratch, "src/name.ts"));
      // The tables take a task name's length from the package's one rule
      // for it, so the copy carries that module too.
      cpSync(
        join(packageRoot, "src/task-name.ts"),
        join(scratch, "src/task-name.ts")
      );
      cpSync(join(packageRoot, "package.json"), join(scratch, "package.json"));
      symlinkSync(
        join(packageRoot, "node_modules"),
        join(scratch, "node_modules")
      );
      const shipped = readdirSync(join(scratch, "src/schema/migrations"));

      const outcome = await run(
        join(packageRoot, "node_modules/.bin/nextly"),
        [
          "migrate:create",
          "--plugin",
          "./src/schema/definition.ts",
          "--name",
          "drift_check",
          "--non-interactive",
        ],
        { cwd: scratch, timeout: 60_000 }
      ).then(
        ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
        (error: { code?: number; stdout?: string; stderr?: string }) => ({
          code: error.code ?? -1,
          stdout: error.stdout ?? "",
          stderr: error.stderr ?? "",
        })
      );

      expect(outcome, `${outcome.stdout}\n${outcome.stderr}`).toMatchObject({
        code: 0,
      });
      expect(outcome.stdout).toContain("No schema changes detected");
      expect(
        readdirSync(join(scratch, "src/schema/migrations")).filter(
          name => name !== "node_modules"
        )
      ).toEqual(shipped.filter(name => name !== "node_modules"));
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 120_000);
});
