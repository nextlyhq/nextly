/**
 * `nextly whoami` on a database on this machine with no administrator yet answers rather than
 * refuses: whoami runs before the first administrator, as setup work does, so it says the command
 * line acts as no one yet and names where the first administrator is made, still with exit 2.
 * `whoami --set` has no one to choose, and is refused with `FIRST_ADMIN_MISSING`.
 *
 * The database here was never made, the first case the command meets; one made with no
 * administrator in it reaches the same answer, run as a shell runs it in `whoami.test.ts`.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runWhoami } from "../commands/whoami";
import { createLogger } from "../utils/logger";

const LOCAL = {
  kind: "sqlite" as const,
  target: "/app/data/nextly.db",
  dialect: "SQLite",
  place: "local" as const,
};

let home: string;
let errors: string[];
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nextly-whoami-no-admin-"));
  errors = [];
  vi.spyOn(console, "error").mockImplementation((message: unknown) => {
    errors.push(String(message));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

/** `nextly whoami` on a database file not made yet: its lines, its error shape and its code. */
async function whoami(set?: string) {
  const lines: string[] = [];
  const ownersFolder = join(home, "local-owners");
  const code = await runWhoami(
    set === undefined ? {} : { set },
    {
      database: LOCAL,
      projectFolder: home,
      ownersFolder,
      open: async () => ({ missing: "the database file does not exist yet" }),
      write: line => lines.push(line),
    },
    createLogger({ noColor: true })
  );
  return {
    code,
    lines,
    refusal: errors.join("\n"),
    kept: existsSync(ownersFolder),
  };
}

describe("nextly whoami before the first administrator", () => {
  it("answers that it acts as no one yet, names where the first administrator is made, and exits 2", async () => {
    expect(await whoami()).toEqual({
      code: 2,
      lines: [
        "local · /app/data/nextly.db · SQLite · acts as no one yet: there is no administrator",
        "Next: Create one on the admin's setup page, /admin/setup, or with `nextly users create --role admin`.",
      ],
      refusal: "",
      kept: false,
    });
  });

  it("refuses --set, which has no one to choose, with FIRST_ADMIN_MISSING", async () => {
    const run = await whoami("ada@example.com");
    expect(run.code).toBe(2);
    expect(run.lines).toEqual([]);
    expect(run.refusal).toContain("(FIRST_ADMIN_MISSING)");
    expect(run.kept).toBe(false);
  });
});
