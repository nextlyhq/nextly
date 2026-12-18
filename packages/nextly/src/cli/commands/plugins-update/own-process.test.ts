/**
 * A run in a process of its own, stopped with the command that started it:
 * a request to end that reaches only the command is passed on, and the
 * command waits for the run to end before it goes on.
 *
 * What would separate a correct run from a broken one: a run left going
 * once the command was told to stop, or a stop the command reports before
 * the run has ended.
 *
 * POSIX only: the signals are.
 */
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { inItsOwnProcess } from "./own-process";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "nextly-own-process-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Waits until `path` is there, for at most `ms`. */
async function until(path: string, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (!existsSync(path) && Date.now() < end) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  expect(existsSync(path), `${path} after ${String(ms)}ms`).toBe(true);
}

describe.skipIf(process.platform === "win32")(
  "a run in a process of its own",
  () => {
    it("is passed a request to end the command, and its end is waited for", async () => {
      const ready = join(dir, "ready");
      const stopped = join(dir, "stopped");
      // Says it is ready, then on SIGTERM marks it, writes its document and ends
      // as stopped; untold, it ends with 1 after 15 seconds.
      const script = `
const fs = require("node:fs");
process.on("SIGTERM", () => {
  setTimeout(() => {
    fs.writeFileSync(${JSON.stringify(stopped)}, "stopped");
    process.stdout.write(JSON.stringify({ result: { said: "stopped" }, errors: [] }));
    process.exit(130);
  }, 200);
});
fs.writeFileSync(${JSON.stringify(ready)}, "ready");
// Ends by itself in time, so a run nobody stopped is not left behind.
setTimeout(() => process.exit(1), 15_000);
`;
      const before = process.listeners("SIGTERM");
      const run = inItsOwnProcess<{ said: string }>([], true, {
        command: ["-e", script],
      });
      await until(ready, 10_000);
      const added = process
        .listeners("SIGTERM")
        .filter(listener => !before.includes(listener));
      expect(added).toHaveLength(1);
      (added[0] as (signal: string) => void)("SIGTERM");

      const ended = await run;
      // Read once the run had ended, after what it did on the way out.
      expect(existsSync(stopped)).toBe(true);
      expect(ended).toMatchObject({
        exitCode: 130,
        stopped: true,
        result: { said: "stopped" },
      });
      expect(process.listeners("SIGTERM")).toEqual(before);
    }, 20_000);

    it("waits, when patient, for a run that takes its time to stop, passing a second signal on without ending it", async () => {
      const ready = join(dir, "ready");
      const stopped = join(dir, "stopped");
      // On the first SIGTERM it puts its work back for 1.5 seconds, as an
      // update does, and a second is passed to it to answer as it will.
      const script = `
const fs = require("node:fs");
let stopping = false;
process.on("SIGTERM", () => {
  if (stopping) return;
  stopping = true;
  setTimeout(() => {
    fs.writeFileSync(${JSON.stringify(stopped)}, "stopped");
    process.exit(130);
  }, 1500);
});
fs.writeFileSync(${JSON.stringify(ready)}, "ready");
setTimeout(() => process.exit(1), 15_000);
`;
      const before = process.listeners("SIGTERM");
      const run = inItsOwnProcess([], false, {
        command: ["-e", script],
        patient: true,
      });
      await until(ready, 10_000);
      const added = process
        .listeners("SIGTERM")
        .filter(listener => !before.includes(listener));
      expect(added).toHaveLength(1);
      const signal = added[0] as (signal: string) => void;
      signal("SIGTERM");
      await new Promise(resolve => setTimeout(resolve, 700));
      signal("SIGTERM");

      const ended = await run;
      expect(existsSync(stopped)).toBe(true);
      expect(ended).toMatchObject({ exitCode: 130, stopped: true });
      expect(process.listeners("SIGTERM")).toEqual(before);
    }, 20_000);

    it("gives the run what it is to read on its standard input, and no more", async () => {
      const ended = await inItsOwnProcess<{ said: string }>([], true, {
        command: [
          "-e",
          `let text = "";
process.stdin.on("data", chunk => (text += chunk));
process.stdin.on("end", () => process.stdout.write(JSON.stringify({ result: { said: text }, errors: [] })));`,
        ],
        input: "the secret part",
      });
      expect(ended.result).toEqual({ said: "the secret part" });
    }, 20_000);

    it("ends as not stopped when nobody asked it to stop", async () => {
      const before = process.listeners("SIGTERM");
      const ended = await inItsOwnProcess<{ said: string }>([], true, {
        command: [
          "-e",
          `process.stdout.write(JSON.stringify({ result: { said: "done" }, errors: [] }))`,
        ],
      });
      expect(ended).toMatchObject({
        exitCode: 0,
        stopped: false,
        result: { said: "done" },
      });
      expect(process.listeners("SIGTERM")).toEqual(before);
    }, 20_000);
  }
);
