/**
 * `nextly activity export` runs only against a database on this machine: it
 * is not on the site's door, so on a saved site (`--site`) it is refused
 * before its action runs, exit 2, and no run of it can wait on the approval
 * page, whose approved request would keep the whole file.
 *
 * What separates the correct declaration from a plausible broken one: the
 * export left on the site's door, where the run would start and be sent to
 * the site, and no refusal naming the door would be written.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadCliEnvironment } from "../../../../cli/environment";
import { createProgram } from "../../../../cli/program";
import { _resetEnvCache } from "../../../../shared/lib/env";
import { ACTIVITY_OPERATIONS } from "..";

/** What `process.exit` threw, so the run stops where the real one would. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  _resetEnvCache();
});

/** `nextly <args>` over the activity operations: its exit code and what it wrote to standard error. */
async function nextly(
  args: string[]
): Promise<{ code: number; stderr: string }> {
  vi.stubEnv("DATABASE_URL", "file:./data/nextly.db");
  vi.stubEnv("DB_DIALECT", "sqlite");
  _resetEnvCache();
  const stderr: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    stderr.push(String(chunk));
    return true;
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  const exits: (number | undefined)[] = [];
  vi.spyOn(process, "exit").mockImplementation(code => {
    exits.push(typeof code === "number" ? code : undefined);
    throw new Exited(typeof code === "number" ? code : undefined);
  });
  const program = createProgram({
    operations: ACTIVITY_OPERATIONS,
    beforeAction: () => loadCliEnvironment(undefined, process.cwd()),
  });
  program.exitOverride();
  let code = 0;
  try {
    await program.parseAsync(["node", "nextly", ...args]);
  } catch (error) {
    if (!(error instanceof Exited)) {
      // Commander's own refusal of the words, thrown under exitOverride.
      const exit = (error as { exitCode?: unknown }).exitCode;
      if (typeof exit !== "number") throw error;
      code = exit;
    } else {
      code = exits[0] ?? 0;
    }
  } finally {
    vi.restoreAllMocks();
  }
  return { code, stderr: stderr.join("") };
}

describe("activity export on a saved site", () => {
  it("is refused before its action runs, exit 2, naming the command and the door", async () => {
    const result = await nextly([
      "activity",
      "export",
      "--format",
      "csv",
      "--site",
      "production",
    ]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(
      '"nextly activity export" does not run on a saved site: it is not on the site door'
    );
  });
});
