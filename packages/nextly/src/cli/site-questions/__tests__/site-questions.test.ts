/**
 * The question a person's own run on a live site puts before it is sent, decided apart from any
 * terminal or site: who is asked, what is asked for each level and declaration, what counts as a
 * yes, what the summary shows of the input, and how `--yes` and a failed dry run are met.
 *
 * What separates a correct implementation from a plausible broken one: asking an agent, or
 * asking nobody where a person could be asked; a person's own run sent unasked where no terminal
 * can ask it; Enter or the end of input taken as yes, and Ctrl-C taken as yes or as a decline
 * rather than an interrupt; a typed name matched loosely (case, spaces); `--yes` answering the
 * typed name, or an agent's question off its machine; a failed dry run taken as yes or as no
 * question; a critical run asked here rather than held by the site; and a secret in the input
 * printed in the summary, whole or inside a longer text.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { writeOperation } from "../../../operations/__tests__/fixtures";
import type { OperationDefinition } from "../../../operations/definition";
import { CliError } from "../../errors/cli-error";
import {
  askBeforeRun,
  type AskDeps,
  type RunToAsk,
  type SitePlan,
} from "../ask-before-run";
import {
  answeredYes,
  asksAtTerminal,
  INTERRUPTED,
  questionFor,
  summaryLines,
  worksOnContentOrMedia,
  type TerminalAnswer,
} from "../index";

/** Removes or overwrites data that exists, and nothing else. */
const DESTROYS = {
  destroys: true,
  idempotent: true,
  outside: false,
  spendsAi: false,
} as const;

/** A change that offers a dry run: `posts publish`. */
const PUBLISH = writeOperation();
/** A change that removes media, by its permission on media. */
const MEDIA_DELETE = writeOperation({
  id: "media.delete",
  command: ["media", "delete"],
  effects: DESTROYS,
  permission: { kind: "permission", name: "delete-media" },
});

/** A plan at `level`, as a site's door answers a dry run with it. */
function planAt(level: SitePlan["level"]): SitePlan {
  return {
    id: "plan-1",
    fingerprint: "fp",
    level,
    steps: ["Publish post 128"],
    triggers: [],
  };
}

/** The site saved as `live`. */
const SITE = { name: "live", url: "https://example.com" };

/** A run of `operation` with `input`, asked about with `more`'s flags. */
function runOf(
  operation: OperationDefinition,
  more: Partial<RunToAsk> = {}
): RunToAsk {
  return {
    operation,
    site: SITE,
    input: { id: "128" },
    yes: false,
    dryRun: false,
    ...more,
  };
}

/** Fakes for asking: a person at a terminal, the site's plan at `change`, and `answer` typed. */
function fakes(
  answer: TerminalAnswer,
  more: Partial<AskDeps> = {}
): AskDeps & { written: string[]; asked: string[] } {
  const written: string[] = [];
  const asked: string[] = [];
  return {
    facts: { canPrompt: true, siteAgent: null, localAgent: null },
    plan: vi.fn(() => Promise.resolve(planAt("change"))),
    planLines: plan => [`Plan ${plan.id} · level ${plan.level}`],
    answer: vi.fn((question: string) => {
      asked.push(question);
      return Promise.resolve(answer);
    }),
    write: line => {
      written.push(line);
    },
    written,
    asked,
    ...more,
  };
}

describe("who is asked", () => {
  it("is a person's own run at a terminal that can be asked, and nobody else", () => {
    const person = { canPrompt: true, siteAgent: null, localAgent: null };
    expect(asksAtTerminal(person)).toBe(true);
    expect(asksAtTerminal({ ...person, canPrompt: false })).toBe(false);
    expect(asksAtTerminal({ ...person, siteAgent: "an agent" })).toBe(false);
    expect(asksAtTerminal({ ...person, localAgent: "claude" })).toBe(false);
  });
});

describe("what is asked", () => {
  it("is nothing below or above a change: a critical run is held by the site instead", () => {
    for (const level of ["read", "draft", "critical"] as const) {
      expect(questionFor(level, MEDIA_DELETE)).toBe("none");
    }
    expect(questionFor("change", PUBLISH)).toBe("yes-or-no");
  });

  it("is the typed name for a change that removes content or media, and y/N for any other", () => {
    const contentDelete = writeOperation({
      effects: DESTROYS,
      content: "write",
    });
    const siteRemove = writeOperation({
      effects: DESTROYS,
      permission: { kind: "permission", name: "manage-sites" },
    });
    const contentSave = writeOperation({ content: "write" });
    expect(questionFor("change", MEDIA_DELETE)).toBe("typed-name");
    expect(questionFor("change", contentDelete)).toBe("typed-name");
    // Removing something that is neither content nor media, or saving content, is a y/N.
    expect(questionFor("change", siteRemove)).toBe("yes-or-no");
    expect(questionFor("change", contentSave)).toBe("yes-or-no");
  });

  it("reads content or media from the declaration: content declared, or a permission on media", () => {
    expect(worksOnContentOrMedia({ ...PUBLISH, content: "read" })).toBe(true);
    expect(worksOnContentOrMedia(MEDIA_DELETE)).toBe(true);
    expect(worksOnContentOrMedia(PUBLISH)).toBe(false);
    // A permission that only ends like one on media is not one.
    expect(
      worksOnContentOrMedia({
        ...PUBLISH,
        permission: { kind: "permission", name: "read-social-medias" },
      })
    ).toBe(false);
  });
});

describe("a yes", () => {
  it("is y or yes for y/N; Enter, n and the end of input are no", () => {
    for (const said of ["y", "Y", "yes", " Yes "]) {
      expect(answeredYes("yes-or-no", said, "live")).toBe(true);
    }
    for (const said of ["", "n", "no", "yep", null]) {
      expect(answeredYes("yes-or-no", said, "live")).toBe(false);
    }
  });

  it("is the site's saved name exactly for the typed name, never y", () => {
    expect(answeredYes("typed-name", "live", "live")).toBe(true);
    for (const said of ["Live", " live", "live ", "y", "", null]) {
      expect(answeredYes("typed-name", said, "live")).toBe(false);
    }
  });
});

describe("the summary of a run with no plan", () => {
  it("shows each top-level field, hiding a credential by its name or its shape", () => {
    // A JWT's shape, made here from its parts: a header, claims and a signature, each base64url.
    const jwt = [
      ...[{ alg: "HS256", typ: "JWT" }, { sub: "1" }].map(part =>
        Buffer.from(JSON.stringify(part)).toString("base64url")
      ),
      Buffer.from("signature-signature").toString("base64url"),
    ].join(".");
    const lines = summaryLines(["posts", "publish"], "example.com", {
      id: "128",
      title: "Hello",
      password: "pass word one",
      apiToken: "plain token two",
      note: jwt,
      tags: ["a", "b"],
      data: { body: "secret-body-text" },
      draft: false,
    });
    expect(lines).toEqual([
      "Run `nextly posts publish` on example.com with:",
      '  id: "128"',
      '  title: "Hello"',
      "  password: [redacted]",
      "  apiToken: [redacted]",
      "  note: [redacted]",
      "  tags: [2 items]",
      "  data: {1 field}",
      "  draft: false",
    ]);
    const shown = lines.join("\n");
    for (const secret of ["pass word", "plain token", jwt, "secret-body"]) {
      expect(shown).not.toContain(secret);
    }
  });

  it("takes a credential out of a longer text before cutting it short, as the logs take it out", () => {
    // Each a text with no credential's shape as a whole, so only the redaction inside it hides
    // the secret; the last is long enough to be cut, after the secret.
    const lines = summaryLines(["sites", "connect"], "example.com", {
      url: "https://ana:hunter2-pass@db.example.com/main",
      note: "sent with Bearer abc123def456ghi789 yesterday",
      callback: `https://example.com/hook?token=tok-secret-77&${"x".repeat(90)}`,
    });
    const shown = lines.join("\n");
    for (const secret of [
      "hunter2-pass",
      "abc123def456ghi789",
      "tok-secret-77",
    ]) {
      expect(shown).not.toContain(secret);
    }
    expect(lines[1]).toBe('  url: "https://[redacted]@db.example.com/main"');
    expect(lines[2]).toBe('  note: "sent with Bearer [redacted] yesterday"');
    expect(lines[3]).toMatch(
      /^ {2}callback: "https:\/\/example\.com\/hook\?token=\[redacted\]&x+…"$/
    );
  });

  it("says when there is no input, and prints no control character", () => {
    expect(summaryLines(["jobs", "cancel"], "example.com", undefined)).toEqual([
      "Run `nextly jobs cancel` on example.com with no input.",
    ]);
    expect(
      summaryLines(["jobs", "cancel"], "example.com", { "a\u001b[2Jb": "x" })
    ).toEqual([
      "Run `nextly jobs cancel` on example.com with:",
      '  a [2Jb: "x"',
    ]);
  });
});

describe("asking before a run", () => {
  it("hides a field the operation declares secret in the summary, whatever its name or shape", async () => {
    // A name and a value no credential rule knows: only the declaration marks it.
    const operation = writeOperation({
      secretInputs: [{ field: "phrase", env: "NEXTLY_PHRASE" }],
    });
    const deps = fakes("y", { plan: vi.fn(() => Promise.resolve(undefined)) });
    await askBeforeRun(
      runOf(operation, { input: { id: "128", phrase: "plain words here" } }),
      deps
    );
    const shown = deps.written.join("\n");
    expect(shown).toContain("  phrase: [redacted]");
    expect(shown).not.toContain("plain words");
    expect(shown).toContain('  id: "128"');
  });

  it("shows the site's plan, then asks, and goes on only on a yes", async () => {
    const yes = fakes("y");
    expect(await askBeforeRun(runOf(PUBLISH), yes)).toEqual({ go: true });
    expect(yes.written).toEqual(["Plan plan-1 · level change"]);
    expect(yes.asked).toEqual(["Run this on example.com? [y/N]"]);

    const enter = fakes("");
    const declined = await askBeforeRun(runOf(PUBLISH), enter);
    expect(declined).toMatchObject({
      go: false,
      exitCode: 2,
      declined: true,
      plan: planAt("change"),
    });
    expect(!declined.go && declined.error).toBeInstanceOf(CliError);
    expect(!declined.go && (declined.error as CliError).code).toBe(
      "SITE_RUN_DECLINED"
    );
  });

  it("stops on Ctrl-C with 130: no answer, so no decline and no error, and nothing sent", async () => {
    const deps = fakes(INTERRUPTED);
    const stopped = await askBeforeRun(runOf(PUBLISH), deps);
    expect(stopped).toEqual({
      go: false,
      exitCode: 130,
      declined: false,
      plan: planAt("change"),
    });
    expect(deps.asked).toEqual(["Run this on example.com? [y/N]"]);
    expect(deps.written.at(-1)).toBe(
      "Stopped. Nothing was sent to run on example.com."
    );
    // The end of input is still an answer of no.
    const ended = await askBeforeRun(runOf(PUBLISH), fakes(null));
    expect(ended).toMatchObject({ go: false, exitCode: 2, declined: true });
  });

  it("refuses a person's own run that no terminal can ask, with 2, rather than sending it unasked", async () => {
    for (const [operation, typedName] of [
      [PUBLISH, false],
      [MEDIA_DELETE, true],
    ] as const) {
      const deps = fakes("y", {
        facts: { canPrompt: false, siteAgent: null, localAgent: null },
      });
      const refused = await askBeforeRun(runOf(operation), deps);
      expect(refused).toMatchObject({
        go: false,
        exitCode: 2,
        declined: false,
      });
      expect(deps.asked).toEqual([]);
      const error = !refused.go ? (refused.error as CliError) : undefined;
      expect(error?.code).toBe("SITE_RUN_CONFIRMATION_REQUIRED");
      expect(error?.next).toContain(typedName ? "type live" : "--yes");
    }
    // An agent's run with no terminal goes on: the site's rules decide its pass.
    const agent = fakes("y", {
      facts: { canPrompt: false, siteAgent: "an agent", localAgent: null },
    });
    expect(await askBeforeRun(runOf(PUBLISH), agent)).toEqual({ go: true });
  });

  it("asks nothing of an agent, a dry run, a run that can't write, or a run below or above a change", async () => {
    const cases: [RunToAsk, Partial<AskDeps>][] = [
      [
        runOf(PUBLISH),
        { facts: { canPrompt: true, siteAgent: "an agent", localAgent: null } },
      ],
      [
        runOf(PUBLISH),
        { facts: { canPrompt: true, siteAgent: null, localAgent: "claude" } },
      ],
      [runOf(PUBLISH, { dryRun: true }), {}],
      [runOf(writeOperation({ level: "read" })), {}],
      [runOf(PUBLISH), { plan: () => Promise.resolve(planAt("critical")) }],
      [runOf(PUBLISH), { plan: () => Promise.resolve(planAt("draft")) }],
    ];
    for (const [run, more] of cases) {
      const deps = fakes("", more);
      expect(await askBeforeRun(run, deps)).toEqual({ go: true });
      expect(deps.asked).toEqual([]);
    }
  });

  it("says a failed dry run in one line and still asks, on the summary", async () => {
    const deps = fakes(null, {
      plan: () => Promise.reject(new Error("socket hang up")),
    });
    const asked = await askBeforeRun(
      runOf(PUBLISH, { input: { id: "128", password: "p4ss-w0rd" } }),
      deps
    );
    expect(asked).toMatchObject({ go: false, exitCode: 2, declined: true });
    expect(deps.written[0]).toMatch(
      /^Could not get the plan from example\.com \(.*\), so this asks on what the command line has\.$/
    );
    expect(deps.written.slice(1)).toEqual([
      "Run `nextly posts publish` on example.com with:",
      '  id: "128"',
      "  password: [redacted]",
    ]);
    expect(deps.asked).toEqual(["Run this on example.com? [y/N]"]);
  });

  it("asks on the summary, at the level the input raises it to, for an operation with no dry run", async () => {
    const raised = writeOperation({
      level: "draft",
      dryRun: false,
      input: z.object({ id: z.string(), publish: z.boolean() }),
      raise: [
        {
          when: "it publishes",
          level: "change",
          applies: run => (run.input as { publish: boolean }).publish,
        },
      ],
    });
    const plan = vi.fn(() => Promise.resolve(planAt("change")));
    const drafted = fakes("y", { plan });
    await askBeforeRun(
      runOf(raised, { input: { id: "1", publish: false } }),
      drafted
    );
    expect(drafted.asked).toEqual([]);
    const published = fakes("y", { plan });
    await askBeforeRun(
      runOf(raised, { input: { id: "1", publish: true } }),
      published
    );
    expect(published.asked).toEqual(["Run this on example.com? [y/N]"]);
    // No dry run is asked of the site for an operation that offers none.
    expect(plan).not.toHaveBeenCalled();
  });

  it("takes the site's name typed exactly, and nothing else, for a run removing media", async () => {
    const typed = fakes("live");
    expect(await askBeforeRun(runOf(MEDIA_DELETE), typed)).toEqual({
      go: true,
    });
    expect(typed.asked).toEqual([
      "This removes content or media on example.com. Type the site's name, live, to run it:",
    ]);
    const wrong = fakes("y");
    expect(await askBeforeRun(runOf(MEDIA_DELETE), wrong)).toMatchObject({
      go: false,
      exitCode: 2,
      declined: true,
    });
  });
});

describe("--yes", () => {
  it("answers a person's y/N without asking, at a terminal or without one", async () => {
    for (const canPrompt of [true, false]) {
      const deps = fakes(null, {
        facts: { canPrompt, siteAgent: null, localAgent: null },
      });
      expect(await askBeforeRun(runOf(PUBLISH, { yes: true }), deps)).toEqual({
        go: true,
      });
      expect(deps.asked).toEqual([]);
    }
  });

  it("never answers the typed name: exit 1, naming what it needs", async () => {
    const deps = fakes("live");
    const asked = await askBeforeRun(runOf(MEDIA_DELETE, { yes: true }), deps);
    expect(asked).toMatchObject({ go: false, exitCode: 1, declined: false });
    expect(deps.asked).toEqual([]);
    const error = !asked.go ? (asked.error as CliError) : undefined;
    expect(error?.code).toBe("YES_NOT_ACCEPTED");
    expect(error?.what).toContain("consent to lose data");
  });

  it("answers nothing for an agent off its machine: exit 2", async () => {
    for (const facts of [
      { canPrompt: true, siteAgent: "an agent", localAgent: null },
      { canPrompt: false, siteAgent: null, localAgent: "claude" },
    ]) {
      const deps = fakes(null, { facts });
      const asked = await askBeforeRun(runOf(PUBLISH, { yes: true }), deps);
      expect(asked).toMatchObject({ go: false, exitCode: 2, declined: false });
      expect(!asked.go && (asked.error as CliError).what).toContain(
        "an agent's --yes counts only on the person's own machine"
      );
    }
  });

  it("has nothing to answer on a critical run, which the site holds", async () => {
    const deps = fakes(null, {
      facts: { canPrompt: false, siteAgent: "an agent", localAgent: null },
      plan: () => Promise.resolve(planAt("critical")),
    });
    expect(
      await askBeforeRun(runOf(MEDIA_DELETE, { yes: true }), deps)
    ).toEqual({ go: true });
  });
});
