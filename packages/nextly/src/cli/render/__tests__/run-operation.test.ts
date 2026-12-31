/**
 * A list command built from the operation list, run as a person, a pipe and a script run it: at a
 * terminal, a table in color with how many of how many and the next page's command; piped, the same
 * words with no escape code; with `--json` or `NEXTLY_OUTPUT=json`, one document carrying the page.
 *
 * The command is built from a fixture list operation and run through the program as typed; the
 * runner is a stand-in that hands back a fixed outcome, as the run path will.
 *
 * What would separate correct output from plausible broken output: color or cursor codes in a
 * pipe, which a log or a script then reads; a page read as the whole list; a next-page line that
 * cannot be run as printed; and text written where one JSON document was asked for.
 */
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { readOperation } from "../../../operations/__tests__/fixtures";
import { addOperationCommands } from "../build";
import type { RunOutcome } from "../json-document";
import {
  listOutcomeText,
  runOperationCommand,
  type ListResult,
  type TerminalFacts,
} from "../run-operation";

const LIST = readOperation({
  input: z.object({
    limit: z.number().optional(),
    after: z.string().optional(),
    fields: z.array(z.string()).optional(),
  }),
});
const OUTCOME: RunOutcome<ListResult> = {
  exitCode: 0,
  result: {
    items: [
      { id: "128", title: "Spring menu is here" },
      { id: "131", title: "Opening hours" },
    ],
  },
  page: { total: 12, limit: 2, next: "c131", truncated: false },
};
const ESCAPE = /\u001b\[/;

/** `nextly <args>` with the list command built, written as it would be for `terminal`. */
async function run(
  args: string[],
  terminal?: TerminalFacts
): Promise<{ stdout: string; code: number }> {
  // The program declares no `--json` of its own: the built command's must be what takes it.
  const program = new Command().name("nextly").exitOverride();
  let code = -1;
  addOperationCommands(program, [LIST], () =>
    Promise.resolve(async (operation, command) => {
      code = await runOperationCommand({
        operation,
        command,
        run: () => Promise.resolve(OUTCOME),
        text: listOutcomeText(["id", "title"]),
        ...(terminal === undefined ? {} : { terminal }),
      });
    })
  );
  const written: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk, ...rest) => {
    written.push(String(chunk));
    const done = rest.find(each => typeof each === "function");
    if (typeof done === "function") (done as () => void)();
    return true;
  });
  await program.parseAsync(args, { from: "user" });
  vi.mocked(process.stdout.write).mockRestore();
  return { stdout: written.join(""), code };
}

beforeEach(() => {
  vi.stubEnv("NEXTLY_OUTPUT", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("a list command, as text", () => {
  it("at a terminal that takes color: the table in color, how many of how many, and the next page", async () => {
    const ran = await run(["posts", "list"], {
      stdoutIsTerminal: true,
      colorSupported: true,
    });
    expect(ran.code).toBe(0);
    expect(ran.stdout).toMatch(ESCAPE);
    expect(ran.stdout.replace(/\u001b\[[0-9;]*m/g, "")).toBe(
      [
        "id   title",
        "───  ───────────────────",
        "128  Spring menu is here",
        "131  Opening hours",
        "2 of 12. Next page: nextly posts list --after c131",
        "",
      ].join("\n")
    );
  });

  it("piped, as this process's own standard output is: the same words, no escape code", async () => {
    // A test worker's standard output is not a terminal, so the run's own facts say plain.
    const ran = await run(["posts", "list"]);
    expect(ran.stdout).not.toMatch(ESCAPE);
    expect(ran.stdout).toContain(
      "2 of 12. Next page: nextly posts list --after c131"
    );
  });

  it("names a next page that keeps the site, page size and fields given, with the new cursor", async () => {
    const ran = await run([
      "posts",
      "list",
      "--site",
      "shop",
      "--limit",
      "2",
      "--fields",
      "id,title",
      "--after",
      "c100",
    ]);
    const next = /Next page: (.*)\n/.exec(ran.stdout)?.[1] ?? "";
    // The cursor given is replaced by the page's own, never repeated beside it.
    expect(next).toMatch(/^nextly posts list .*--after c131$/);
    expect(next).not.toContain("c100");
    // Dropping any of these would run the next page somewhere else, or in another shape.
    expect(next).toContain("--site shop");
    expect(next).toContain("--limit 2");
    expect(next).toContain("--fields id,title");
  });

  it("quotes a value a shell would split, so the next page runs as printed", async () => {
    const ran = await run(["posts", "list", "--site", "my shop"]);
    expect(ran.stdout).toContain(
      "Next page: nextly posts list --site 'my shop' --after c131"
    );
  });

  it("at a terminal that takes no color (NO_COLOR): plain", async () => {
    const ran = await run(["posts", "list"], {
      stdoutIsTerminal: true,
      colorSupported: false,
    });
    expect(ran.stdout).not.toMatch(ESCAPE);
  });
});

describe("a list command, as JSON", () => {
  it("with --json: one document on standard output, carrying the page", async () => {
    const ran = await run(["posts", "list", "--json"], {
      stdoutIsTerminal: true,
      colorSupported: true,
    });
    const document = JSON.parse(ran.stdout) as {
      schema: string;
      result: ListResult;
      page: unknown;
    };
    expect(document.schema).toBe("nextly.posts.list/1");
    expect(document.page).toEqual(OUTCOME.page);
    expect(document.result.items).toHaveLength(2);
  });

  it("with NEXTLY_OUTPUT=json and no flag: the same one document", async () => {
    vi.stubEnv("NEXTLY_OUTPUT", "json");
    const ran = await run(["posts", "list"]);
    expect(() => JSON.parse(ran.stdout) as unknown).not.toThrow();
  });
});
