/**
 * The rules' sets, taken from the operation list's risk levels, and the rules written from them,
 * over core's real list.
 *
 * - every command whose operation can't write is allowed, spelled `npx --no nextly …` in each
 *   tool's form, never a spelling that may fetch;
 * - every command whose operation may write and runs on a saved site's door is asked before, in
 *   both spellings; one that changes only this machine is in neither set;
 * - a read raised to `change` by a raise rule is no read: it gets no allow rule, and its tool is
 *   asked before;
 * - a read whose words start a command that may write (a read `forms` beside a change `forms
 *   delete`, or a command registered by hand) gets no allow rule, since a prefix rule would allow
 *   the other command too;
 * - every tool of the local server that can reach `change` or `critical` is asked before, by the
 *   name `nextly mcp` hands the server; a read tool is not;
 * - a new operation declared on the list lands in the right set with no change here.
 *
 * What separates sets taken from the list from a plausible broken copy: a hand-kept list of
 * commands, a read allowed only on one door, a level read without its raise rules, a prefix allow
 * rule that reaches a change, and a tool named some other way than the server names it.
 */
import { z } from "zod";
import { describe, expect, it } from "vitest";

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
    for (const op of reads) {
      const words = op.command.join(" ");
      expect(rules.allow).toContain(`Bash(npx --no nextly ${words} *)`);
      expect(cursorEntries(sets)).toContain(`npx --no nextly ${words}`);
      expect(codexRuleLines(sets)).toContain(
        `prefix_rule(pattern = [${["npx", "--no", "nextly", ...op.command].map(word => JSON.stringify(word)).join(", ")}], decision = "allow", justification = "Nextly: this command changes nothing")`
      );
    }
    expect(rules.allow).toHaveLength(reads.length);
    // No allow rule names a spelling that may fetch.
    const allowed = [...rules.allow, ...cursorEntries(sets)];
    expect(allowed.filter(rule => !rule.includes("npx --no nextly "))).toEqual(
      []
    );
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
    expect(ask).toContain("Bash(npx --no nextly jobs cancel *--site*)");
    expect(ask).toContain("Bash(npx nextly jobs cancel *--site*)");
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
    expect(claudeRules(sets).allow).not.toContain(
      "Bash(npx --no nextly forms *)"
    );
    expect(sets.siteChanges).toContain("forms delete");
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
