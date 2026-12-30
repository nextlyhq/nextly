/**
 * Why a project got no first commit, in words of ours: a missing git is told by
 * PATH where the system gives no `ENOENT`, as Windows' command line doesn't,
 * and any other failure in git's own words.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";

import { makeFirstCommit, type RunGit } from "../installers/first-commit";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "nextly-first-commit-why-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A run of git that ends as a command does, with exit code 1 and `stderr`. */
const failing =
  (stderr: string): RunGit =>
  () =>
    Promise.reject(
      Object.assign(new Error("Command failed with exit code 1: git init"), {
        exitCode: 1,
        stderr,
      })
    );

it("says git is not installed where the command line answers for it", async () => {
  const why = await makeFirstCommit(
    dir,
    failing(
      "'\"git\"' is not recognized as an internal or external command,\r\noperable program or batch file."
    ),
    // As Windows names it, in its own case; `PATH` for the other systems.
    process.platform === "win32" ? { Path: dir } : { PATH: dir }
  );
  expect(why).toEqual({ made: false, why: "git is not installed" });
});

it("gives git's own words where git is installed", async () => {
  const bin = path.join(dir, "bin");
  await mkdir(bin);
  await writeFile(
    path.join(bin, process.platform === "win32" ? "git.EXE" : "git"),
    ""
  );
  const outcome = await makeFirstCommit(
    dir,
    failing("fatal: cannot mkdir .git: No space left on device"),
    { PATH: bin }
  );
  expect(outcome).toEqual({
    made: false,
    why: expect.stringContaining("No space left on device"),
  });
});
