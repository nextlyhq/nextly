/**
 * The operations a site's AI tasks become, from their declarations alone.
 *
 * What separates a right definition from a plausible wrong one: two plugins'
 * tasks of one name under one name; a task whose name nobody can type, or
 * whose shape can't be described, that stops the whole list; an operation an
 * outside AI app or a chat is served; an accept an agent may ask for; a
 * settings operation marked as spending; and a job for a task that may not run
 * in one.
 */
import type { AITaskOfPlugin, OperationDefinition } from "@nextlyhq/plugin-sdk";
import { servedOnDoor } from "nextly/agent-tools";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { aiPlugin } from "../../plugin";

import { namesOf, ownerWord, taskWord } from "./names";

const plugin = aiPlugin({ providers: [{ kind: "openai" }] });

const task = (over: Partial<AITaskOfPlugin> = {}): AITaskOfPlugin => ({
  owner: "@acme/summaries",
  name: "summary",
  version: 1,
  title: "Summary",
  description: "Sums an entry up.",
  input: z.object({ tone: z.enum(["dry", "warm"]) }),
  output: z.object({ summary: z.string() }),
  role: "writer",
  instructions: "Sum it up.",
  resultGoesTo: "suggestion",
  bulk: true,
  ...over,
});

const made = (...tasks: AITaskOfPlugin[]): OperationDefinition[] =>
  plugin.contributes?.aiTaskOperations?.(tasks) ?? [];
const own = (): readonly OperationDefinition[] =>
  plugin.contributes?.operations ?? [];

/** An operation's published JSON Schema, as every door reads it. */
function jsonOf(op: OperationDefinition | undefined, side: "input" | "output") {
  const standard = op?.[side]["~standard"] as unknown as {
    jsonSchema: Record<
      "input" | "output",
      (options: { target: string }) => {
        properties?: Record<string, Record<string, unknown>>;
        required?: string[];
      }
    >;
  };
  return standard.jsonSchema[side]({ target: "draft-2020-12" });
}

/** The problems a declaration's examples have with its own input. */
async function exampleIssues(op: OperationDefinition): Promise<unknown[]> {
  const answers = await Promise.all(
    op.examples.map(({ input }) => op.input["~standard"].validate(input))
  );
  return answers.flatMap(({ issues }) => issues ?? []);
}

describe("an AI task's operations", () => {
  it("are one that runs it once and one over many entries, each marked as spending the AI budget", async () => {
    const [once, many, ...more] = made(task());
    expect(more).toEqual([]);
    expect(once).toMatchObject({
      id: "ai.tasks.acme-summaries.summary",
      command: ["ai", "tasks", "acme-summaries", "summary"],
      permission: { kind: "permission", name: "use-ai" },
    });
    expect(many).toMatchObject({
      id: "ai.jobs.acme-summaries.summary",
      command: ["ai", "jobs", "acme-summaries", "summary"],
      permission: { kind: "permission", name: "run-bulk-ai-jobs" },
    });
    for (const op of [once, many]) {
      if (op === undefined) throw new Error("not made");
      expect(op).toMatchObject({
        level: "draft",
        dryRun: true,
        effects: { spendsAi: true, outside: true },
      });
      expect(op.plan).toBeTypeOf("function");
      expect(op.summary).toContain("spends the site's AI budget");
      expect(await exampleIssues(op)).toEqual([]);
    }
  });

  it("say what the task takes and answers", () => {
    const [once] = made(task());
    const input = jsonOf(once, "input");
    expect(input.required?.sort()).toEqual(["collection", "field", "id"]);
    expect(input.properties?.["input"]).toMatchObject({
      properties: { tone: { enum: ["dry", "warm"] } },
      required: ["tone"],
    });
    expect(jsonOf(once, "output").properties?.["result"]).toMatchObject({
      properties: { summary: { type: "string" } },
    });
    // One that only answers needs no place for its result.
    const [answers] = made(task({ resultGoesTo: "caller", bulk: false }));
    expect(jsonOf(answers, "input").required ?? []).toEqual([]);
  });

  it("include a job only for a task that says so and whose results wait as suggestions", () => {
    const idsOf = (over: Partial<AITaskOfPlugin>) =>
      made(task(over)).map(op => op.id.split(".")[1]);
    expect(idsOf({})).toEqual(["tasks", "jobs"]);
    expect(idsOf({ bulk: false })).toEqual(["tasks"]);
    expect(idsOf({ resultGoesTo: "draft" })).toEqual(["tasks"]);
    expect(idsOf({ resultGoesTo: "caller" })).toEqual(["tasks"]);
  });

  it("are never served to an outside AI app or a chat, nor any other of the package's", () => {
    const all = [...own(), ...made(task(), task({ resultGoesTo: "caller" }))];
    expect(all.length).toBeGreaterThan(9);
    for (const { id, doors, chatExposed = false } of all) {
      expect(doors, id).not.toContain("chat");
      for (const door of ["chat", "local", "site"] as const) {
        expect(servedOnDoor({ chatExposed, doors }, door), id).toBe(false);
      }
    }
    // The rule serves one that is marked and on the door (control).
    expect(servedOnDoor({ chatExposed: true, doors: ["chat"] }, "chat")).toBe(
      true
    );
  });

  it("are the only ones of the package's that spend", () => {
    expect(own().filter(op => op.effects.spendsAi)).toEqual([]);
  });

  it("don't stop at a shape that can't be described or refers to itself", async () => {
    type Tree = { children: Tree[] };
    const tree: z.ZodType<Tree> = z.lazy(() =>
      z.object({ children: z.array(tree) })
    );
    for (const input of [tree, undefined as never]) {
      const [once] = made(task({ input }));
      if (once === undefined) throw new Error("not made");
      expect(jsonOf(once, "input").properties?.["input"]).not.toHaveProperty(
        "properties"
      );
      expect(await exampleIssues(once)).toEqual([]);
    }
  });
});

describe("accepting a suggestion", () => {
  it("is kept for a person, on a site's door alone", () => {
    const accept = own().find(op => op.id === "ai.suggestions.accept");
    expect(accept).toMatchObject({ personOnly: true, doors: ["site"] });
  });
});

describe("what a task's operations are called", () => {
  const WORD = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

  it("holds both of its names, so two plugins' tasks of one name are apart, and so are two whose words join alike", () => {
    const ids = [
      namesOf("tasks", "@acme/a", "b-c"),
      namesOf("tasks", "@acme/a-b", "c"),
      namesOf("tasks", "@other/a", "b-c"),
      namesOf("jobs", "@acme/a", "b-c"),
    ];
    for (const key of ["id", "toolName"] as const) {
      expect(new Set(ids.map(each => each[key])).size).toBe(ids.length);
    }
  });

  it("is a word somebody can type for any name a task may have, and never the same for two", () => {
    const names = [
      "alt-text",
      "Alt text",
      "alt_text",
      "alt text",
      "3d",
      "🎉",
      "🎈",
      "-",
      `${"long-".repeat(19)}one`,
      `${"long-".repeat(19)}two`,
    ];
    const words = names.map(taskWord);
    expect(words[0]).toBe("alt-text");
    for (const word of words) {
      expect(word).toMatch(WORD);
      expect(word.length).toBeLessThanOrEqual(48);
    }
    expect(new Set(words).size).toBe(names.length);
    expect(ownerWord("@acme/plugin-seo")).toBe("acme-plugin-seo");
    expect(ownerWord(`@acme/${"p".repeat(200)}`)).toMatch(WORD);
  });
});
