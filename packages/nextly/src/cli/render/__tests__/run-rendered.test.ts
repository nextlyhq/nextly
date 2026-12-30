/**
 * How a run's output is laid out. Under `--json`: exactly one document on standard output and
 * everything else on standard error, a failure still one document; standard output put back after
 * the run, whatever it did, so a later document is never sent to standard error. As text: the
 * command's own rendering, alone on standard output where a program or a file takes it, and what
 * the run prints on its way left on it at a terminal, where a question may be asked.
 *
 * Writes are captured by standing in for both streams' `write`. Vitest takes `console` over in its
 * workers, so the noise here is written straight to `process.stdout`; `console.log` and a child
 * process are in `run-rendered-child.test.ts`, which runs in a process of its own.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { readOperation } from "../../../operations/__tests__/fixtures";
import { CliError } from "../../errors/cli-error";
import { documentProblemOf } from "../json-document";
import {
  childStdio,
  printingAsRun,
  runRendered,
  type RunOutcome,
} from "../run-rendered";

type Write = typeof process.stdout.write;

/** A stand-in `write` that keeps what it is given and calls back, as a stream's does. */
function collector(into: string[]): Write {
  const write = (chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
    into.push(
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString()
    );
    const done = rest.find(each => typeof each === "function");
    if (typeof done === "function") (done as () => void)();
    return true;
  };
  return write as Write;
}

let out: string[];
let err: string[];
let realOut: Write;
let realErr: Write;
let outCollector: Write;

beforeEach(() => {
  out = [];
  err = [];
  realOut = process.stdout.write;
  realErr = process.stderr.write;
  outCollector = collector(out);
  process.stdout.write = outCollector;
  process.stderr.write = collector(err);
});

afterEach(() => {
  process.stdout.write = realOut;
  process.stderr.write = realErr;
});

const LIST = readOperation();
const COMMAND = ["posts", "list"];

/** Standard output as the documents written to it, each line parsed. */
const documents = () =>
  out
    .join("")
    .split("\n")
    .filter(line => line.length > 0)
    .map(line => JSON.parse(line) as Record<string, unknown>);

const refused = new CliError("CONFIG_NOT_FOUND", {
  what: "No nextly.config.ts was found.",
  why: "The folder has none.",
  next: "Run the command in your project's folder.",
});

describe("runRendered under --json", () => {
  it("writes one document on standard output and sends the run's own output to standard error", async () => {
    const code = await runRendered({
      operation: LIST,
      command: COMMAND,
      mode: "json",
      run: async () => {
        process.stdout.write("Loading configuration...\n");
        process.stdout.write("Connecting to SQLite...\n");
        return { exitCode: 0, result: { items: [{ id: "128" }] } };
      },
      renderText: () => {
        throw new Error("no text under --json");
      },
    });

    expect(code).toBe(0);
    expect(documents()).toEqual([
      expect.objectContaining({
        schema: "nextly.posts.list/1",
        command: "posts list",
        operation: "posts.list",
        ok: true,
        exitCode: 0,
        result: { items: [{ id: "128" }] },
        errors: [],
      }),
    ]);
    expect(err.join("")).toContain("Loading configuration...");
    expect(err.join("")).toContain("Connecting to SQLite...");
  });

  it("writes one document for a run that throws: not ok, exit 1, the error in its shape", async () => {
    const code = await runRendered({
      operation: LIST,
      command: COMMAND,
      mode: "json",
      run: async () => {
        process.stdout.write("Loading configuration...\n");
        throw refused;
      },
      renderText: () => undefined,
    });

    expect(code).toBe(1);
    const [document] = documents();
    expect(documents()).toHaveLength(1);
    expect(document).toMatchObject({
      ok: false,
      exitCode: 1,
      result: null,
      errors: [documentProblemOf(refused)],
    });
  });

  it("puts standard output back after a run that throws, so the next document is on it", async () => {
    await runRendered({
      operation: LIST,
      command: COMMAND,
      mode: "json",
      run: async () => {
        throw refused;
      },
      renderText: () => undefined,
    });

    expect(process.stdout.write).toBe(outCollector);
    expect(documents().map(each => each.ok)).toEqual([false]);
    process.stdout.write("after\n");
    expect(out.join("")).toContain("after\n");
    expect(err.join("")).not.toContain("after");

    out.length = 0;
    await runRendered({
      operation: LIST,
      command: COMMAND,
      mode: "json",
      run: async () => ({ exitCode: 0, result: { items: [] } }),
      renderText: () => undefined,
    });
    expect(documents().map(each => each.ok)).toEqual([true]);
  });

  it("puts standard output back after a run that succeeds", async () => {
    await runRendered({
      operation: LIST,
      command: COMMAND,
      mode: "json",
      run: async () => ({ exitCode: 0, result: { items: [] } }),
      renderText: () => undefined,
    });

    expect(process.stdout.write).toBe(outCollector);
  });

  it("ends with the run's own code: a check's findings are 2 and not ok", async () => {
    const code = await runRendered({
      operation: LIST,
      command: COMMAND,
      mode: "json",
      run: async () => ({ exitCode: 2, result: null, errors: [refused] }),
      renderText: () => undefined,
    });

    expect(code).toBe(2);
    expect(documents()).toEqual([
      expect.objectContaining({
        ok: false,
        exitCode: 2,
        errors: [documentProblemOf(refused)],
      }),
    ]);
  });

  it("while waiting for a person's approval: exit 5 and the approval in the document", async () => {
    const approval = {
      id: "ap-1",
      link: "https://example.test/admin/approvals/ap-1",
      expiresAt: "2026-12-01T00:00:00.000Z",
      state: "waiting",
    } as const;
    const code = await runRendered({
      operation: LIST,
      command: COMMAND,
      mode: "json",
      run: async () => ({ exitCode: 5, result: null, approval }),
      renderText: () => undefined,
    });

    expect(code).toBe(5);
    expect(documents()).toEqual([
      expect.objectContaining({ ok: false, exitCode: 5, approval }),
    ]);
  });

  it("hands the run the json mode and the child-process wiring that keeps standard output clean", async () => {
    const seen = vi.fn();
    await runRendered({
      operation: LIST,
      command: COMMAND,
      mode: "json",
      run: async io => {
        seen(io);
        return { exitCode: 0, result: null };
      },
      renderText: () => undefined,
    });

    expect(seen).toHaveBeenCalledWith({
      mode: "json",
      childStdio: childStdio("json"),
    });
  });
});

/** Says whether standard output is a terminal, for this test. */
function onTerminal(isTerminal: boolean): void {
  const was = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "isTTY", {
    value: isTerminal,
    configurable: true,
  });
  onTestFinished(() => {
    if (was === undefined) Reflect.deleteProperty(process.stdout, "isTTY");
    else Object.defineProperty(process.stdout, "isTTY", was);
  });
}

describe("what is printed for a run before it starts", () => {
  it.each([
    ["a terminal", "text", "standard output"],
    ["a terminal", "json", "standard error"],
    ["no terminal", "text", "standard error"],
    ["no terminal", "json", "standard error"],
  ] as const)(
    "at %s, as %s, goes to %s, as the run's own printing does",
    async (where, mode, stream) => {
      onTerminal(where === "a terminal");
      const loaded = await printingAsRun(mode, async () => {
        process.stdout.write("from the configuration\n");
        return "loaded";
      });
      expect(loaded).toBe("loaded");
      const shown = ["from the configuration\n"];
      expect(out).toEqual(stream === "standard output" ? shown : []);
      expect(err).toEqual(stream === "standard output" ? [] : shown);
      expect(process.stdout.write).toBe(outCollector);
    }
  );
});

describe("runRendered as text", () => {
  /** A run that logs on its way, its result rendered as one line. */
  const run = () =>
    runRendered({
      operation: LIST,
      command: COMMAND,
      mode: "text",
      run: async () => {
        process.stdout.write("Loading configuration...\n");
        return { exitCode: 0, result: { items: ["one"] } };
      },
      renderText: outcome => {
        process.stdout.write(`${JSON.stringify(outcome.result)}\n`);
      },
    });

  it("leaves the command's own text alone on standard output that is no terminal, twice in one process", async () => {
    onTerminal(false);
    expect(await run()).toBe(0);
    expect(await run()).toBe(0);
    expect(out.join("")).toBe('{"items":["one"]}\n'.repeat(2));
    expect(err.join("")).toBe("Loading configuration...\n".repeat(2));
    expect(process.stdout.write).toBe(outCollector);
  });

  it("leaves standard output as it is at a terminal, where a question may be asked", async () => {
    onTerminal(true);
    expect(await run()).toBe(0);
    expect(out.join("")).toBe('Loading configuration...\n{"items":["one"]}\n');
    expect(err).toEqual([]);
  });

  it("puts standard output back after a run that throws", async () => {
    onTerminal(false);
    await expect(
      runRendered({
        operation: LIST,
        command: COMMAND,
        mode: "text",
        run: async () => {
          throw refused;
        },
        renderText: () => undefined,
      })
    ).rejects.toBe(refused);
    expect(process.stdout.write).toBe(outCollector);
  });

  it("lets a thrown error through, for the CLI's own error shape", async () => {
    await expect(
      runRendered({
        operation: LIST,
        command: COMMAND,
        mode: "text",
        run: async () => {
          throw refused;
        },
        renderText: () => undefined,
      })
    ).rejects.toBe(refused);
    expect(out).toEqual([]);
  });
});

describe("childStdio", () => {
  it("sends a child's standard output to standard error where the result stands alone, and shares the terminal", () => {
    onTerminal(true);
    expect(childStdio("json")).toEqual(["inherit", 2, 2]);
    expect(childStdio("text")).toBe("inherit");
    onTerminal(false);
    expect(childStdio("text")).toEqual(["inherit", 2, 2]);
  });
});
