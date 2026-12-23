/**
 * The JSON document from a real process: a run that stops part-way, or that
 * commander refuses before it starts, still ends with exactly one document
 * on standard output, written before the process exits.
 */
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runChild } from "./flags-harness";
import { makeWorkdir, removeWorkdir } from "./scaffold-harness";

let dir: string;
let work: string;

beforeEach(async () => {
  dir = await makeWorkdir("nextly-json-piped-");
  work = path.join(dir, "work");
  await mkdir(work);
});
afterEach(async () => {
  await removeWorkdir(dir);
});

describe("--json in a real process", () => {
  it("an unknown flag is refused with the nearest one, in one document", async () => {
    const result = await runChild(["my-app", "--strat", "website", "--json"], {
      cwd: work,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Did you mean --start?");
    const document = JSON.parse(result.stdout) as {
      command: string;
      ok: boolean;
      exitCode: number;
      errors: { code: string; message: string }[];
    };
    expect(document).toMatchObject({ ok: false, exitCode: 1 });
    // The command as typed, without node's own path in front.
    expect(document.command).toBe(
      "create-nextly-app my-app --strat website --json"
    );
    expect(document.errors[0]?.code).toBe("invalid-flag");
    expect(document.errors[0]?.message).toContain("--strat");
  }, 60_000);

  it("a run stopped before writing still ends with its document", async () => {
    await mkdir(path.join(work, "my-app"));
    await writeFile(path.join(work, "my-app", "notes.txt"), "mine");
    const result = await runChild(["my-app", "--yes", "--json"], {
      cwd: work,
      env: { DATABASE_URL: "" },
    });
    expect(result.code).toBe(1);
    const document = JSON.parse(result.stdout) as {
      command: string;
      ok: boolean;
      errors: { message: string }[];
    };
    expect(document.ok).toBe(false);
    expect(document.command).toBe("create-nextly-app my-app --yes --json");
    expect(document.errors[0]?.message).toContain("already holds files");
    expect(await readdir(path.join(work, "my-app"))).toEqual(["notes.txt"]);
  }, 60_000);
});
