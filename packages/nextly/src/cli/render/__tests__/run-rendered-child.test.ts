/**
 * Under `--json`, standard output holds the one document and nothing else, in a real process:
 * `console.log`, the CLI's logger and a program the run starts (a package manager, say) all write
 * to standard error instead. As text, the same run's lines and its child's reach standard output,
 * which shows this test's child does write there.
 *
 * Each case runs the run in a Node process of its own, through the TypeScript loader, since
 * Vitest takes `console` and the streams over in its workers.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

const here = (file: string) =>
  pathToFileURL(fileURLToPath(new URL(file, import.meta.url))).href;
const RUN_RENDERED = here("../run-rendered.ts");
const LOGGER = here("../../utils/logger.ts");
const FIXTURES = here("../../../operations/__tests__/fixtures.ts");
const requireHere = createRequire(import.meta.url);
const TSX = pathToFileURL(
  join(dirname(requireHere.resolve("tsx/package.json")), "dist/loader.mjs")
).href;

/** Runs a fixture operation in `mode` in a process of its own; its streams and exit status. */
function runIn(mode: "json" | "text") {
  const script = `
    import { spawnSync } from "node:child_process";
    const { runRendered } = await import(${JSON.stringify(RUN_RENDERED)});
    const { createLogger } = await import(${JSON.stringify(LOGGER)});
    const { readOperation } = await import(${JSON.stringify(FIXTURES)});
    const logger = createLogger({});
    const code = await runRendered({
      operation: readOperation(),
      command: ["posts", "list"],
      mode: ${JSON.stringify(mode)},
      run: async io => {
        console.log("console says hello");
        logger.info("the logger says hello");
        spawnSync(process.execPath, ["-e", "process.stdout.write('the child says hello\\\\n')"], {
          stdio: io.childStdio,
        });
        return { exitCode: 0, result: { items: [{ id: "128" }] } };
      },
      renderText: () => console.log("text rendering"),
    });
    process.exitCode = code;
  `;
  return spawnSync(
    process.execPath,
    ["--import", TSX, "--input-type=module", "--eval", script],
    {
      encoding: "utf8",
      env: { ...process.env, NEXTLY_TELEMETRY_DISABLED: "1", NO_COLOR: "1" },
    }
  );
}

describe("a run in a process of its own", () => {
  it("under --json writes exactly one document on standard output, and every other line on standard error", () => {
    const ran = runIn("json");

    expect(ran.status, ran.stderr).toBe(0);
    const document = JSON.parse(ran.stdout) as Record<string, unknown>;
    expect(document).toMatchObject({
      schema: "nextly.posts.list/1",
      ok: true,
      exitCode: 0,
      result: { items: [{ id: "128" }] },
    });
    expect(ran.stdout.trimEnd().split("\n")).toHaveLength(1);
    expect(ran.stderr).toContain("console says hello");
    expect(ran.stderr).toContain("the logger says hello");
    expect(ran.stderr).toContain("the child says hello");
  }, 60_000);

  it("as text, the same lines and the child's reach standard output", () => {
    const ran = runIn("text");

    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout).toContain("console says hello");
    expect(ran.stdout).toContain("the logger says hello");
    expect(ran.stdout).toContain("the child says hello");
    expect(ran.stdout).toContain("text rendering");
  }, 60_000);
});
