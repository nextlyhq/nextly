/**
 * `nextly whoami` against a database that is not on this machine acts as no one there: it says so,
 * names the next step, exits 2, and neither opens the database nor keeps a choice, with `--set` as
 * without it.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runWhoami } from "../commands/whoami";
import { createLogger } from "../utils/logger";

const LIVE = {
  target: "db.example.com:5432/shop",
  dialect: "PostgreSQL",
  place: "live" as const,
};

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "nextly-whoami-live-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

/** `nextly whoami` against the live database: its lines, its exit code, and whether it opened it. */
async function whoami(set?: string) {
  const lines: string[] = [];
  let opened = false;
  const ownersFolder = join(home, "local-owners");
  const code = await runWhoami(
    set === undefined ? {} : { set },
    {
      database: LIVE,
      projectFolder: home,
      ownersFolder,
      open: () => {
        opened = true;
        return Promise.reject(new Error("a live database is never opened"));
      },
      write: line => lines.push(line),
    },
    createLogger({ quiet: true })
  );
  return { code, lines, opened, kept: existsSync(ownersFolder) };
}

describe("nextly whoami on a database that is not on this machine", () => {
  it.each([
    ["without --set", undefined],
    ["with --set", "ada@example.com"],
  ])("acts as no one there and exits 2, %s", async (_case, set) => {
    expect(await whoami(set)).toEqual({
      code: 2,
      lines: [
        "LIVE database db.example.com:5432/shop · PostgreSQL · acts as no one here",
        "Next: sign this command line in to the site with `nextly login <url>`.",
      ],
      opened: false,
      kept: false,
    });
  });
});
