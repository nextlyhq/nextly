/**
 * Under `--json`, standard output holds the one document and nothing else, in a real process:
 * `console.log`, the CLI's logger and a program the run starts (a package manager, say) all write
 * to standard error instead. As text into a pipe, which these processes' standard output is, the
 * command's own text stands there alone in the same way.
 *
 * A run the process ends before it finishes still leaves its one document: Ctrl+C with nothing
 * else listening, a run that ends itself with `process.exit(130)` as the CLI's interrupt handling
 * does, and Ctrl+C taken by another listener (a held schema lock) that then ends the run. Each
 * leaves exactly one document, with exit code 130, so a script never parses an empty output or two
 * documents.
 *
 * Each case runs the run in a Node process of its own, through the TypeScript loader, since
 * Vitest takes `console` and the streams over in its workers, and a test cannot end its own
 * process.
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

  it("as text into a pipe writes the command's own text alone, and every other line on standard error", () => {
    const ran = runIn("text");

    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout).toBe("text rendering\n");
    expect(ran.stderr).toContain("console says hello");
    expect(ran.stderr).toContain("the logger says hello");
    expect(ran.stderr).toContain("the child says hello");
  }, 60_000);
});

/**
 * Ctrl+C, as the child's own SIGINT listeners hear it. Elsewhere a real signal to the process;
 * on Windows, which has no POSIX signals, `process.kill` with SIGINT ends a process outright
 * (exit 1), while Node hands a console's Ctrl+C to the same SIGINT listeners. There the event is
 * raised in the process, so the listeners, and what they decide, are the ones under test.
 */
const CTRL_C = `process.platform === "win32"
  ? process.emit("SIGINT", "SIGINT")
  : process.kill(process.pid, "SIGINT");`;

/** Runs `body` as a fixture operation's run under --json in a process of its own, after `before`. */
function runJsonIn(body: string, before = "") {
  const script = `
    const { runRendered } = await import(${JSON.stringify(RUN_RENDERED)});
    const { readOperation } = await import(${JSON.stringify(FIXTURES)});
    ${before}
    const code = await runRendered({
      operation: readOperation(),
      command: ["posts", "list"],
      mode: "json",
      run: async () => { ${body} },
      renderText: () => {},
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

/** The one document standard output holds, failing where it holds none or more than one. */
function onlyDocument(stdout: string): Record<string, unknown> {
  const lines = stdout.trimEnd().split("\n");
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0]) as Record<string, unknown>;
}

describe("a run under --json the process ends early", () => {
  it("Ctrl+C with nothing else listening: exit 130, and one document saying so", () => {
    const ran = runJsonIn(`
      ${CTRL_C}
      await new Promise(() => {});
    `);

    expect(ran.status, ran.stderr).toBe(130);
    expect(onlyDocument(ran.stdout)).toMatchObject({
      schema: "nextly.posts.list/1",
      ok: false,
      exitCode: 130,
      result: null,
    });
  }, 60_000);

  it("a run that ends itself with process.exit(130): one document with its code", () => {
    const ran = runJsonIn(`process.exit(130);`);

    expect(ran.status, ran.stderr).toBe(130);
    expect(onlyDocument(ran.stdout)).toMatchObject({
      ok: false,
      exitCode: 130,
    });
  }, 60_000);

  it("Ctrl+C taken by another listener, which then ends the run: still one document", () => {
    const ran = runJsonIn(
      `
        ${CTRL_C}
        await new Promise(() => {});
      `,
      // As a held schema lock does: it hears the signal, lets go, then ends the run.
      `process.on("SIGINT", () =>
        setTimeout(() => {
          process.stderr.write("lock let go\\n");
          process.exit(130);
        }, 50)
      );`
    );

    expect(ran.status, ran.stderr).toBe(130);
    // The other listener ended the run, after letting go, not the document's own.
    expect(ran.stderr).toContain("lock let go");
    expect(onlyDocument(ran.stdout)).toMatchObject({ exitCode: 130 });
  }, 60_000);

  it("Ctrl+C taken by a listener that detaches itself before letting go: its cleanup still finishes", () => {
    const ran = runJsonIn(
      `
        ${CTRL_C}
        await new Promise(() => {});
      `,
      // As the schema lock's own handler does: it takes its listener off first, then lets go
      // asynchronously and ends the run. Left to count the listeners while the signal is being
      // handed out, the document's listener would find itself alone and end the run first.
      `const onSigint = () => {
        process.off("SIGINT", onSigint);
        setTimeout(() => {
          process.stderr.write("lock let go\\n");
          process.exit(130);
        }, 50);
      };
      process.on("SIGINT", onSigint);`
    );

    expect(ran.status, ran.stderr).toBe(130);
    expect(ran.stderr).toContain("lock let go");
    expect(onlyDocument(ran.stdout)).toMatchObject({ exitCode: 130 });
  }, 60_000);

  it("a run that finishes: its own document alone, none added as the process ends (the control)", () => {
    const ran = runJsonIn(`return { exitCode: 0, result: { items: [] } };`);

    expect(ran.status, ran.stderr).toBe(0);
    expect(onlyDocument(ran.stdout)).toMatchObject({ ok: true, exitCode: 0 });
  }, 60_000);
});
