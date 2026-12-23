/**
 * The rules' sets, taken from the operation list's risk levels, and the rules written from them,
 * over core's real list.
 *
 * - every command whose operation changes nothing is allowed, in each tool's spelling;
 * - every command whose operation changes something and runs on a saved site's door is asked
 *   before; one that changes only this machine (saving a site, usage data) is in neither set;
 * - every tool of the local server at `change` or `critical` is asked before, by the name
 *   `nextly mcp` hands the server; a read tool is not;
 * - a new operation declared on the list lands in the right set with no change here.
 *
 * What separates sets taken from the list from a plausible broken copy: a hand-kept list of
 * commands, which a new operation never reaches; a read allowed only on one door; a change on this
 * machine asked before as if it reached a live site; and a tool named some other way than the
 * server names it.
 */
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
import { codexRuleLines } from "../codex-rules";
import { cursorEntries } from "../cursor-permissions";
import { ruleSetsOf } from "../rule-sets";

async function setsOf(extra: readonly OperationDefinition[] = []) {
  const list = await assembleOperationList({
    core: [...CORE_OPERATIONS, ...extra],
    plugins: [],
  });
  return { list, sets: ruleSetsOf(list.operations) };
}

describe("the rules' sets, from the operation list", () => {
  it("allows every command that changes nothing, in each tool's spelling", async () => {
    const { list, sets } = await setsOf();
    const reads = list.operations.filter(
      op => op.level === "read" && op.doors.some(door => door !== "chat")
    );
    // Core's list has reads on this machine's door and on a saved site's.
    expect(reads.map(op => op.id)).toEqual(
      expect.arrayContaining(["jobs.list", "approvals.list", "commands.list"])
    );
    const rules = claudeRules(sets);
    for (const op of reads) {
      const words = op.command.join(" ");
      expect(rules.allow).toContain(`Bash(npx nextly ${words} *)`);
      expect(cursorEntries(sets)).toContain(`npx nextly ${words}`);
      expect(codexRuleLines(sets)).toContain(
        `prefix_rule(pattern = [${["npx", "nextly", ...op.command].map(word => JSON.stringify(word)).join(", ")}], decision = "allow", justification = "Nextly: this command changes nothing")`
      );
    }
    expect(rules.allow).toHaveLength(reads.length);
  });

  it("asks before every command that changes a live site, and leaves out changes on this machine", async () => {
    const { sets } = await setsOf();
    expect(sets.siteChanges).toEqual(
      expect.arrayContaining([
        "jobs cancel",
        "jobs resume",
        "approvals reject",
        "api-keys request",
      ])
    );
    // Saving a site and the usage data setting change only this machine.
    for (const local of ["sites add", "sites remove", "telemetry reset"]) {
      expect(sets.siteChanges).not.toContain(local);
      expect(sets.reads).not.toContain(local);
    }
    const ask = claudeRules(sets).ask;
    expect(ask).toContain("Bash(npx nextly jobs cancel *--site*)");
    expect(codexRuleLines(sets)).toContain(
      'prefix_rule(pattern = ["npx", "nextly", "jobs", "cancel"], decision = "prompt", justification = "Nextly: this command changes a live site when run with --site")'
    );
  });

  it("asks before the local server's risky tools by the name nextly mcp gives them, never a read tool", async () => {
    const { list, sets } = await setsOf();
    // jobs.cancel is the one operation marked for agents on this machine's door that changes
    // something; jobs.list and jobs.get only read. Its name is the one `nextly mcp` hands the
    // server for it.
    const cancel = list.byId("jobs.cancel");
    expect(cancel).toBeDefined();
    expect(sets.riskyTools).toEqual(["cancel_jobs"]);
    expect(sets.riskyTools).toEqual([
      toolNamesOf(list.operations)(cancel as NonNullable<typeof cancel>),
    ]);
    expect(sets.tools.has("list_jobs")).toBe(true);
    expect(claudeRules(sets).ask).toContain("mcp__nextly__cancel_jobs");
    expect(claudeRules(sets).ask).not.toContain("mcp__nextly__list_jobs");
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
