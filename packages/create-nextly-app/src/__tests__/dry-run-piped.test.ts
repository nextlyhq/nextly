/**
 * With no terminal attached, the installer writes no cursor or colour codes,
 * even where `CI` or `FORCE_COLOR` would turn colour on: the CLI runs as its
 * own process with both streams piped, as an agent or a CI log reads it.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runChild } from "./flags-harness";
import { HERMETIC, makeWorkdir, removeWorkdir } from "./scaffold-harness";

let dir: string;
let work: string;

beforeEach(async () => {
  dir = await makeWorkdir("nextly-piped-");
  work = path.join(dir, "work");
  await mkdir(work);
});
afterEach(async () => {
  await removeWorkdir(dir);
});

/** Both settings that turn colour on without a terminal. */
const COLOUR_ON = { CI: "1", FORCE_COLOR: "1", DATABASE_URL: "" };

describe("piped output", () => {
  it("a --yes --dry-run text run holds no escape sequence in either stream", async () => {
    const result = await runChild(
      ["my-app", "--yes", "-t", "blank", "--dry-run"],
      {
        cwd: work,
        env: COLOUR_ON,
      }
    );
    expect(result.code, result.stderr).toBe(0);
    // It said something on each, so the check reads real output.
    expect(result.stdout).toContain("start: blank");
    expect(result.stderr).toContain("--start blank");
    expect(result.stdout).not.toContain("\x1b");
    expect(result.stderr).not.toContain("\x1b");
  }, 60_000);

  it("a --yes --json run that makes its project holds none either, and one document", async () => {
    const result = await runChild(
      [
        "my-app",
        "--yes",
        "--start",
        "blank",
        "--skip-install",
        "--no-git",
        "--json",
        ...HERMETIC,
      ],
      { cwd: work, env: COLOUR_ON }
    );
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, exitCode: 0 });
    // The progress is there, on stderr, a line each where it starts and
    // stops: a spinner would redraw its line many times over.
    expect(result.stderr).toContain("Project scaffolded");
    expect(result.stderr.split("Scaffolding project").length - 1).toBe(1);
    expect(result.stdout).not.toContain("\x1b");
    expect(result.stderr).not.toContain("\x1b");
  }, 120_000);
});
