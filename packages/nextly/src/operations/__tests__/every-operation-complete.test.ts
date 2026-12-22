/**
 * Every operation in core's list is complete: each fact filled and each
 * example parsing against its input schema. The same check runs on fixtures
 * with one fact taken away at a time, so a check that reported nothing would
 * fail here rather than pass on core's list.
 */
import { describe, expect, it } from "vitest";

import { CORE_OPERATIONS } from "../core";
import type { OperationDefinition, RiskLevel } from "../definition";
import { operationListProblems } from "../start-up-checks";

import { readOperation, writeOperation } from "./fixtures";

const CORE = { source: { kind: "core" }, operations: CORE_OPERATIONS } as const;

/**
 * The facts every declaration must state, as the type requires them, each
 * with the words of the refusal its absence gets. Every problem reported must
 * carry those words, so a refusal for some other reason does not count.
 */
const REQUIRED_FACTS = {
  id: "its ID is not dotted",
  command: "its command has no words",
  aliases: "it does not list its old names",
  summary: "it has no summary",
  description: "it has no description for agents",
  input: "its input schema is not a Standard Schema",
  output: "its output schema is not a Standard Schema",
  level: "its level undefined is not one of",
  effects: "its effects do not say whether it",
  doors: "it names no doors",
  permission: "it does not say which permission it needs",
  dryRun: "it does not say whether it supports a dry run",
  long: "it does not say whether it is long-running",
  examples: "it has no example",
  exitCodes: "it does not list the exit codes it adds",
  source: "it says it comes from nowhere",
  stability: "its stability undefined is neither",
  run: "it has no run()",
} satisfies Partial<Record<keyof OperationDefinition, string>>;

/** `op` without `fact`, as plain JavaScript could declare it. */
function without(op: OperationDefinition, fact: string): OperationDefinition {
  return Object.fromEntries(
    Object.entries(op).filter(([key]) => key !== fact)
  ) as unknown as OperationDefinition;
}

/** `op` with `fact` set to `value`, which its type would not allow. */
function withUntyped(
  op: OperationDefinition,
  fact: string,
  value: unknown
): OperationDefinition {
  return { ...op, [fact]: value } as unknown as OperationDefinition;
}

async function problemsOf(op: OperationDefinition): Promise<string[]> {
  return operationListProblems([
    { source: { kind: "core" }, operations: [op] },
  ]);
}

describe("every core operation", () => {
  it("is complete, and each of its examples parses against its input schema", async () => {
    expect(await operationListProblems([CORE])).toEqual([]);
  });
});

describe("the completeness check", () => {
  it("passes a complete read and a complete write (control)", async () => {
    expect(
      await operationListProblems([
        {
          source: { kind: "core" },
          operations: [readOperation(), writeOperation()],
        },
      ])
    ).toEqual([]);
  });

  it("passes a content read, a content write that can print a secret, and an act kept for a person (control)", async () => {
    expect(
      await operationListProblems([
        {
          source: { kind: "core" },
          operations: [
            readOperation({ content: "read" }),
            writeOperation({ content: "write", printsSecret: true }),
            writeOperation({
              id: "posts.approve",
              command: ["posts", "approve"],
              personOnly: true,
            }),
          ],
        },
      ])
    ).toEqual([]);
  });

  /** A page-only act that hands a secret over, as complete as one can be. */
  function pageOnlyAct(
    overrides: Partial<OperationDefinition> = {}
  ): OperationDefinition {
    return writeOperation({
      id: "keys.ask",
      command: ["keys", "ask"],
      level: "critical",
      doors: ["site"],
      permission: { kind: "permission", name: "create-api-keys" },
      pageOnly: true,
      handsOver: true,
      ...overrides,
    });
  }

  it("passes a page-only act that hands a secret over, and one that hands none (control)", async () => {
    expect(await problemsOf(pageOnlyAct())).toEqual([]);
    expect(await problemsOf(pageOnlyAct({ handsOver: undefined }))).toEqual([]);
  });

  it.each<[string, Partial<OperationDefinition>, string]>([
    [
      "on a door besides the site's",
      { doors: ["local", "site"] },
      "its one door is the site's",
    ],
    ["below critical", { level: "change" }, "so it is critical"],
    ["long-running", { long: true }, "so it is not long-running"],
    ["without a plan", { plan: undefined }, "it has no plan()"],
    [
      "seen by chat apps",
      { doors: ["site", "chat"], chatExposed: true },
      "chat apps never see it",
    ],
    ["kept for a person", { personOnly: true }, "it is kept for a person"],
    [
      "handing a secret over without the page-only mark",
      { pageOnly: undefined },
      "is not marked page-only",
    ],
    [
      "handing a secret over from a plugin",
      { source: { kind: "plugin", name: "@nextlyhq/plugin-seo" } },
      "only Nextly's own operations may",
    ],
  ])(
    "refuses a page-only act %s, naming why",
    async (_case, overrides, refusal) => {
      const problems = await problemsOf(pageOnlyAct(overrides));
      expect(problems.some(problem => problem.includes(refusal))).toBe(true);
    }
  );

  it.each(Object.entries(REQUIRED_FACTS))(
    "refuses a declaration without its %s, for that reason alone",
    async (fact, refusal) => {
      const problems = await problemsOf(without(readOperation(), fact));
      expect(problems.length).toBeGreaterThan(0);
      for (const problem of problems) {
        expect(problem).toMatch(/^Operation "[^"]+" from core: /);
        expect(problem).toContain(refusal);
      }
    }
  );

  it.each([
    ["an empty summary", { summary: " " }, "it has no summary"],
    ["an empty description", { description: "" }, "it has no description"],
    ["no command words", { command: [] }, "its command has no words"],
    ["no doors", { doors: [] }, "it names no doors"],
    [
      "a level that is not one of the four",
      { level: "high" as unknown as RiskLevel, dryRun: true },
      'its level "high" is not one of read, draft, change, critical',
    ],
    [
      "no examples",
      { examples: [] as unknown as OperationDefinition["examples"] },
      "it has no example",
    ],
    [
      "a content write at the read level",
      { content: "write" },
      "it writes content but is declared at the read level",
    ],
    [
      "a content read above the read level",
      { level: "change", dryRun: true, content: "read" },
      'it only reads content but is declared at the "change" level',
    ],
    [
      "a permission with no name",
      { permission: { kind: "permission", name: "" } },
      "its permission has no name",
    ],
    [
      "no reason for needing no permission",
      {
        id: "types.generate",
        command: ["types", "generate"],
        doors: ["local"],
        permission: { kind: "project", reason: "" },
      },
      "it needs no permission (project) but gives no reason",
    ],
    [
      "an old name without its releases",
      {
        aliases: [{ command: ["posts", "ls"], addedIn: "", removableFrom: "" }],
      },
      "an old name does not say the release",
    ],
  ] satisfies [string, Partial<OperationDefinition>, string][])(
    "refuses %s",
    async (_case, change, refusal) => {
      const problems = await problemsOf(readOperation(change));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(refusal);
    }
  );
});

// A plugin's declaration can be plain JavaScript, so a malformed one is
// refused by name rather than stopping the check with a TypeError.
describe("a declaration plain JavaScript got wrong", () => {
  const noValidate = {
    "~standard": { version: 1, vendor: "handmade" },
  };

  it.each([
    ["raise", [null], "a raise rule is not an object"],
    ["raise", {}, "its raise rules are not a list"],
    ["exitCodes", [null], "an exit code entry is not an object"],
    ["input", noValidate, "its input schema is not a Standard Schema"],
    ["output", noValidate, "its output schema is not a Standard Schema"],
    ["chatExposed", "yes", 'its chat mark is "yes", not true or false'],
    [
      "printsSecret",
      false,
      "its secret mark is false; it may only be true, or left out",
    ],
    [
      "personOnly",
      false,
      "its person-only mark is false; it may only be true, or left out",
    ],
    ["content", "edit", 'its content mark "edit" is neither read nor write'],
    [
      "positional",
      "limit",
      'its positional fields are "limit", not a list of field names',
    ],
    ["positional", ["limit", "limit"], "it names one positional field twice"],
    [
      "positional",
      ["limit"],
      'it takes "limit" as a word, and an example does not give it as text',
    ],
    [
      "source",
      { kind: "plugni", name: "posts" },
      "it says it comes from nowhere, but core registered it",
    ],
  ] satisfies [string, unknown, string][])(
    "refuses %s set to %j by name",
    async (fact, value, refusal) => {
      const problems = await problemsOf(
        withUntyped(readOperation(), fact, value)
      );
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(refusal);
    }
  );

  it("refuses doors given as text on a project operation, by name", async () => {
    const project = readOperation({
      id: "types.generate",
      command: ["types", "generate"],
      doors: ["local"],
      permission: { kind: "project", reason: "Writes a file in the project." },
    });
    const problems = await problemsOf(withUntyped(project, "doors", "local"));
    expect(problems).toEqual([
      'Operation "types.generate" from core: it names no doors',
    ]);
  });

  it("refuses an entry that is not an operation, naming who registered it", async () => {
    const problems = await operationListProblems([
      {
        source: { kind: "plugin", name: "@acme/plugin-x" },
        operations: [null as unknown as OperationDefinition],
      },
    ]);
    expect(problems).toEqual([
      'An entry from plugin "@acme/plugin-x" is not an operation: null',
    ]);
  });
});
