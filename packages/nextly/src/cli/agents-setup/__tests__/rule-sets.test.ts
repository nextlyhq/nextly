/**
 * The rules' sets, taken from the operation list's risk levels, and the rules written from them,
 * over core's real list.
 *
 * - every command whose operation can't write is allowed in each spelling that runs only the
 *   project's own `nextly` (`npx --no`, `pnpm exec`, `yarn`, `bun run`), in each tool's form, and
 *   never in a spelling that may fetch (`npx nextly`, `pnpm dlx`, `yarn dlx`, `bunx`);
 * - every command whose operation may write and runs on a saved site's door is asked before, in
 *   every spelling, by its name and each alias; one that changes only this machine is in neither
 *   set;
 * - a read raised to `change` by a raise rule is no read: it gets no allow rule, and its tool is
 *   asked before;
 * - a read whose words start a command that may write (a read `forms` beside a change `forms
 *   delete`, beside a change's alias, or beside a command registered by hand) gets no allow rule
 *   in any spelling, since a prefix rule would allow the other command too;
 * - every tool of the local server that can reach `change` or `critical` is asked before, by the
 *   name `nextly mcp` hands the server; a read tool is not;
 * - a new operation declared on the list lands in the right set with no change here.
 *
 * What separates sets taken from the list from a plausible broken copy: a hand-kept list of
 * commands, a read allowed only on one door, a level read without its raise rules, a prefix allow
 * rule that reaches a change, and a tool named some other way than the server names it.
 */
import { z } from "zod";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CORE_OPERATIONS } from "../../../operations/core";
import type { OperationDefinition } from "../../../operations/definition";
import { assembleOperationList } from "../../../operations/list";
import {
  readOperation,
  writeOperation,
} from "../../../operations/__tests__/fixtures";
import { toolNamesOf } from "../../commands/mcp-door";
import { claudeRules } from "../claude-settings";
import { codexRuleLines } from "../prefix-rules";
import { cursorEntries } from "../cursor-permissions";
import { ruleSetsOf } from "../rule-sets";

/**
 * Each question the sets ask core's served-tool rule, and, where a test sets one, the answer given
 * in its place; with none, the rule's own answer.
 */
const rule = vi.hoisted(() => ({
  asked: [] as { operation: unknown; door: string }[],
  answer: undefined as ((operation: unknown) => boolean) | undefined,
}));

vi.mock("../../../operations/agent-tools", async original => {
  const real =
    await original<typeof import("../../../operations/agent-tools")>();
  return {
    ...real,
    servedOnDoor: (
      operation: Parameters<typeof real.servedOnDoor>[0],
      door: string
    ) => {
      rule.asked.push({ operation, door });
      return rule.answer === undefined
        ? real.servedOnDoor(operation, door)
        : rule.answer(operation);
    },
  };
});

beforeEach(() => {
  rule.asked = [];
  rule.answer = undefined;
});

/** Each spelling an allow rule names, one per package manager: npm, pnpm, Yarn and Bun. */
const LOCAL = [
  "npx --no nextly",
  "pnpm exec nextly",
  "yarn nextly",
  "bun run nextly",
];

/** Spellings that may fetch `nextly` from the registry and run it. */
const FETCHING = ["npx nextly", "pnpm dlx", "yarn dlx", "bunx"];

/** Whether `text` starts, word for word, with any of `spellings`. */
const startsWithAny = (text: string, spellings: readonly string[]): boolean =>
  spellings.some(spelling => text.startsWith(`${spelling} `));

/** The command an allow prefix rule's pattern names (OpenAI's coding agent's rules file), its words joined. */
function prefixRuleCommand(line: string): string {
  const words = /pattern = \[(.*)\], decision = "allow"/.exec(line)?.[1];
  return words === undefined
    ? ""
    : (JSON.parse(`[${words}]`) as string[]).join(" ");
}

async function setsOf(
  extra: readonly OperationDefinition[] = [],
  handCommands: readonly string[] = []
) {
  const list = await assembleOperationList({
    core: [...CORE_OPERATIONS, ...extra],
    plugins: [],
  });
  return { list, sets: ruleSetsOf(list.operations, handCommands) };
}

describe("the rules' sets, from the operation list", () => {
  it("allows every command that changes nothing, spelled so it never fetches, in each tool's form", async () => {
    const { list, sets } = await setsOf();
    const reads = list.operations.filter(
      op => op.level === "read" && op.doors.some(door => door !== "chat")
    );
    expect(reads.map(op => op.id)).toEqual(
      expect.arrayContaining(["jobs.list", "approvals.list", "commands.list"])
    );
    const rules = claudeRules(sets);
    const codexAllowed = codexRuleLines(sets)
      .filter(line => line.includes('decision = "allow"'))
      .map(prefixRuleCommand);
    for (const op of reads) {
      const words = op.command.join(" ");
      for (const runner of LOCAL) {
        expect(rules.allow).toContain(`Bash(${runner} ${words} *)`);
        expect(cursorEntries(sets)).toContain(`${runner} ${words}`);
        expect(codexAllowed).toContain(`${runner} ${words}`);
      }
    }
    expect(rules.allow).toHaveLength(reads.length * LOCAL.length);
    // Every allow rule, in every tool, is one of the local spellings, and none may fetch.
    const allowed = [
      ...rules.allow.map(rule => rule.replace(/^Bash\(/, "")),
      ...cursorEntries(sets),
      ...codexAllowed,
    ];
    expect(allowed.filter(rule => !startsWithAny(rule, LOCAL))).toEqual([]);
    expect(allowed.filter(rule => startsWithAny(rule, FETCHING))).toEqual([]);
  });

  it("asks before every command that changes a live site, in both spellings, and leaves out changes on this machine", async () => {
    const { sets } = await setsOf();
    expect(sets.siteChanges).toEqual(
      expect.arrayContaining([
        "jobs cancel",
        "jobs resume",
        "approvals reject",
        "api-keys request",
      ])
    );
    for (const local of ["sites add", "sites remove", "telemetry reset"]) {
      expect(sets.siteChanges).not.toContain(local);
      expect(sets.reads).not.toContain(local);
    }
    const ask = claudeRules(sets).ask;
    for (const runner of [...LOCAL, "npx nextly", "bunx nextly"]) {
      expect(ask).toContain(`Bash(${runner} jobs cancel *--site*)`);
    }
    expect(codexRuleLines(sets)).toContain(
      'prefix_rule(pattern = ["npx", "nextly", "jobs", "cancel"], decision = "prompt", justification = "Nextly: this command changes a live site when run with --site")'
    );
  });

  it("asks before the local server's risky tools by the name nextly mcp gives them, never a read tool", async () => {
    const { list, sets } = await setsOf();
    const cancel = list.byId("jobs.cancel");
    expect(cancel).toBeDefined();
    expect(sets.riskyTools).toEqual(["cancel_jobs"]);
    expect(sets.riskyTools).toEqual([
      toolNamesOf(list.operations)(cancel as NonNullable<typeof cancel>),
    ]);
    expect(claudeRules(sets).ask).toContain("mcp__nextly__cancel_jobs");
    expect(claudeRules(sets).ask).not.toContain("mcp__nextly__list_jobs");
  });

  it("takes the local server's tools from core's served-tool rule, the one that server reads, asked for each operation", async () => {
    // Not marked for agents, so the rule itself serves it on no door.
    const tidy = writeOperation({
      id: "posts.tidy",
      command: ["posts", "tidy"],
      doors: ["local"],
      chatExposed: false,
    });
    const list = await assembleOperationList({
      core: [...CORE_OPERATIONS, tidy],
      plugins: [],
    });
    const served = list.byId("posts.tidy");
    expect(served).toBeDefined();
    // The rule's answer in place of its own: yes for that operation alone.
    rule.answer = operation => operation === served;

    const sets = ruleSetsOf(list.operations);

    // Asked once for each operation, the operation itself, on this machine's door.
    expect(rule.asked).toHaveLength(list.operations.length);
    rule.asked.forEach((each, i) => {
      expect(each.operation).toBe(list.operations[i]);
      expect(each.door).toBe("local");
    });
    expect(sets.riskyTools).toEqual([
      toolNamesOf(list.operations)(served as NonNullable<typeof served>),
    ]);
  });

  it("counts a read that a raise rule lifts to change as no read, and asks before its tool", async () => {
    const { sets } = await setsOf([
      readOperation({
        id: "posts.repair",
        command: ["posts", "repair"],
        doors: ["local", "site", "chat"],
        chatExposed: true,
        dryRun: true,
        input: z.object({ fix: z.boolean().optional() }),
        examples: [{ summary: "Check the posts", input: {} }],
        raise: [
          {
            when: "it repairs what it finds",
            level: "change",
            applies: run => (run.input as { fix?: boolean }).fix === true,
          },
        ],
      }),
    ]);
    expect(sets.reads).not.toContain("posts repair");
    expect(sets.siteChanges).toContain("posts repair");
    expect(sets.riskyTools).toContain("posts_repair");
  });

  it("allows no read whose words start a command that may write", async () => {
    const { sets } = await setsOf(
      [
        readOperation({ id: "forms.show", command: ["forms"] }),
        writeOperation({ id: "forms.delete", command: ["forms", "delete"] }),
        readOperation({ id: "media.show", command: ["media"] }),
      ],
      ["media orphans"]
    );
    // `forms` would allow `forms delete`; `media` would allow the hand-registered `media orphans`.
    expect(sets.reads).not.toContain("forms");
    expect(sets.reads).not.toContain("media");
    // Left out of every spelling, in every tool.
    const allowed = [
      ...claudeRules(sets).allow,
      ...cursorEntries(sets),
      ...codexRuleLines(sets),
    ];
    for (const runner of LOCAL) {
      for (const words of ["forms", "media"]) {
        expect(allowed).not.toContain(`Bash(${runner} ${words} *)`);
        expect(allowed).not.toContain(`${runner} ${words}`);
      }
    }
    expect(
      codexRuleLines(sets)
        .map(prefixRuleCommand)
        .filter(command => / (?:forms|media)$/.test(command))
    ).toEqual([]);
    expect(sets.siteChanges).toContain("forms delete");
  });

  it("allows no read whose words start a change's alias, and asks before the alias on a site", async () => {
    const { sets } = await setsOf([
      readOperation({ id: "forms.show", command: ["forms"] }),
      writeOperation({
        id: "entries.remove",
        command: ["entries", "remove"],
        aliases: [
          {
            command: ["forms", "delete"],
            addedIn: "0.1.0",
            removableFrom: "0.2.0",
          },
        ],
      }),
    ]);
    // The alias runs the change too: `forms`'s allow rule would reach it.
    expect(sets.reads).not.toContain("forms");
    expect(sets.siteChanges).toEqual(
      expect.arrayContaining(["entries remove", "forms delete"])
    );
    expect(claudeRules(sets).ask).toContain(
      "Bash(pnpm exec nextly forms delete *--site*)"
    );
  });

  it("puts a new operation in the right set by being declared", async () => {
    const { sets } = await setsOf([
      readOperation(),
      writeOperation({ chatExposed: true, doors: ["local", "site", "chat"] }),
      writeOperation({
        id: "posts.archive",
        command: ["posts", "archive"],
        doors: ["local", "chat"],
        chatExposed: true,
        level: "draft",
      }),
    ]);
    expect(sets.reads).toContain("posts list");
    expect(sets.siteChanges).toContain("posts publish");
    // A draft on this machine alone: no site to change, and no risk to ask about.
    expect(sets.siteChanges).not.toContain("posts archive");
    expect(sets.riskyTools).toEqual(["cancel_jobs", "publish_posts"]);
  });
});
