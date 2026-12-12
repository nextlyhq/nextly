/**
 * The ingest preload the integration run and the end-to-end server load: a
 * request to Nextly's ingest address is recorded and refused, never sent,
 * and nothing else is touched. Run in a process of its own, as the lanes run
 * it, through `--import`.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { describeStrays, straysIn } from "./usage-ingest-guard";

const PRELOAD = pathToFileURL(
  fileURLToPath(
    new URL(
      "../cli/__tests__/helpers/usage-receiver-preload.mjs",
      import.meta.url
    )
  )
).href;

let dir = "";
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

/**
 * This process's environment with `extra`, and no receiver of a test's own
 * unless `extra` names one.
 */
function childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  if (!("NEXTLY_TEST_USAGE_RECEIVER" in extra)) {
    delete env.NEXTLY_TEST_USAGE_RECEIVER;
  }
  return env;
}

/** Run `source` with the preload and `env`, answering what it printed. */
function runWithPreload(source: string, env: Record<string, string>): string {
  const run = spawnSync(
    process.execPath,
    [`--import=${PRELOAD}`, "--input-type=module", "--eval", source],
    { encoding: "utf8", env: childEnv(env) }
  );
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
}

describe("the ingest preload's strays file", () => {
  it("records a request to the ingest address and refuses it", () => {
    dir = mkdtempSync(join(tmpdir(), "nextly-strays-test-"));
    const file = join(dir, "strays.jsonl");
    const answer = runWithPreload(
      `try {
        await fetch("https://telemetry.nextlyhq.com/batch/", {
          method: "POST",
          body: JSON.stringify({ batch: [{ event: "daily_summary", properties: { secret: "x" } }] }),
        });
        console.log("sent");
      } catch { console.log("refused"); }`,
      { NEXTLY_TEST_USAGE_STRAYS: file }
    );
    expect(answer).toBe("refused");
    const strays = straysIn(readFileSync(file, "utf8"));
    expect(strays).toEqual([
      { pid: expect.any(Number), path: "/batch/", events: ["daily_summary"] },
    ]);
    // Names the events, never a property.
    expect(describeStrays(strays)).toContain("(daily_summary)");
    expect(describeStrays(strays)).not.toContain("secret");
  });

  it("leaves every other address alone", async () => {
    dir = mkdtempSync(join(tmpdir(), "nextly-strays-test-"));
    const file = join(dir, "strays.jsonl");
    const server = createServer((_req, res) => res.end("hello"));
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      // Started without waiting, so this process's server can answer it.
      const child = spawn(
        process.execPath,
        [
          `--import=${PRELOAD}`,
          "--input-type=module",
          "--eval",
          `console.log(await (await fetch("http://127.0.0.1:${port}/")).text())`,
        ],
        { env: childEnv({ NEXTLY_TEST_USAGE_STRAYS: file }) }
      );
      let out = "";
      child.stdout.on("data", chunk => (out += String(chunk)));
      const code = await new Promise<number | null>(resolve =>
        child.on("close", resolve)
      );
      expect(code).toBe(0);
      expect(out.trim()).toBe("hello");
    } finally {
      server.close();
    }
    expect(() => readFileSync(file, "utf8")).toThrow();
  });

  it("records nothing for a request a test's own receiver takes: offline, refused", () => {
    dir = mkdtempSync(join(tmpdir(), "nextly-strays-test-"));
    const file = join(dir, "strays.jsonl");
    const answer = runWithPreload(
      `try {
        await fetch("https://telemetry.nextlyhq.com/batch/", { method: "POST", body: "{}" });
        console.log("sent");
      } catch { console.log("refused"); }`,
      {
        NEXTLY_TEST_USAGE_STRAYS: file,
        NEXTLY_TEST_USAGE_RECEIVER: "offline",
      }
    );
    // The receiver named takes it, as offline: refused, and not a stray.
    // Delivery to a receiver that answers is `command-run-usage.test.ts`'s.
    expect(answer).toBe("refused");
    expect(() => readFileSync(file, "utf8")).toThrow();
  });
});
