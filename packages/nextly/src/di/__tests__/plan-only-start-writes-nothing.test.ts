/**
 * A plan-only start makes none of the writes a start makes of its own: each is called from
 * `registerServicesOnce` only where the start is not plan-only, read from the source, since most
 * are conditional (a rotated secret, a changed set of plugins, a release a workflow change stops)
 * and a run that does not meet the condition writes nothing either way.
 *
 * Each step is a call that may write: the migrations at start, the code-first sync's
 * replacement in a plan-only start being a read, the workflow follow-up, the reseal of stored keys,
 * the setup token, the record of which plugins take part in keeping public addresses unique, and
 * the recheck of scheduled releases. A call is guarded when an `if` or `?:` around it, or the call
 * it is handed to, decides on the start's plan-only mode (`planOnly`, or the helpers that read it:
 * `migrateAtStart`, `followsWorkflowsAtStart`, `unlessPlanOnly`, `stepsUnlessPlanOnly`).
 *
 * What separates a guarded start from a plausible broken one: one of these calls made whatever the
 * mode, which an end-to-end dry run meets only when its condition holds.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parseSource } from "@nextlyhq/module-specifiers/parse-source";
import { describe, expect, it } from "vitest";

const registerFile = fileURLToPath(
  new URL("../boot/register-services-once.ts", import.meta.url)
);
const registerText = readFileSync(registerFile, "utf8");
const registerAst = parseSource(registerText, registerFile);

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

function isNode(value: unknown): value is Node {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { type?: unknown }).type === "string" &&
    typeof (value as { start?: unknown }).start === "number"
  );
}

/** Every node under `root`, itself included. */
function* walk(root: unknown): Generator<Node> {
  if (Array.isArray(root)) {
    for (const item of root) yield* walk(item);
    return;
  }
  if (!isNode(root)) return;
  yield root;
  for (const [key, value] of Object.entries(root)) {
    if (key === "parent") continue;
    if (typeof value === "object" && value !== null) yield* walk(value);
  }
}

/** The calls under `root` to a function named `name`. */
function callsTo(root: unknown, name: string): Node[] {
  return [...walk(root)].filter(node => {
    if (node.type !== "CallExpression") return false;
    const callee = node.callee as Node | undefined;
    return callee?.type === "Identifier" && callee.name === name;
  });
}

const registerServicesOnce = [...walk(registerAst.program.body)].find(
  node =>
    node.type === "FunctionDeclaration" &&
    (node.id as { name?: string } | undefined)?.name === "registerServicesOnce"
);

/** The start's own writes, by the function each is made through. */
const WRITE_STEPS = [
  "runBootMigrations",
  "followRegisteredWorkflows",
  "resealKeysUnderCurrentSecret",
  "issueSetupTokenAtBoot",
  "recordBootParticipation",
  "recheckReleasesInWorkflowScopes",
] as const;

/** What a guard's condition or wrapping call names when it decides on the plan-only mode. */
const DECIDES_ON_PLAN_ONLY =
  /\bplanOnly\b|\bmigrateAtStart\b|\bfollowsWorkflowsAtStart\b|\bunlessPlanOnly\b|\bstepsUnlessPlanOnly\b/;

const within = (inner: Node, outer: Node): boolean =>
  inner.start >= outer.start && inner.end <= outer.end;

const sourceOf = (node: Node): string =>
  registerText.slice(node.start, node.end);

/** Whether `call` runs only where a guard around it decides on the plan-only mode. */
function guarded(call: Node, root: unknown): boolean {
  return [...walk(root)].some(node => {
    if (!within(call, node) || node === call) return false;
    if (node.type === "IfStatement" || node.type === "ConditionalExpression") {
      const test = node.test as Node;
      return DECIDES_ON_PLAN_ONLY.test(sourceOf(test)) && !within(call, test);
    }
    if (node.type === "CallExpression") {
      const callee = node.callee as Node;
      return DECIDES_ON_PLAN_ONLY.test(sourceOf(callee));
    }
    return false;
  });
}

describe("a plan-only start's own writes in registerServicesOnce", () => {
  it("are read from the function itself", () => {
    expect(registerServicesOnce).toBeDefined();
    // A positive control on the reading: each step is found where it is known to be.
    for (const step of WRITE_STEPS) {
      expect(callsTo(registerServicesOnce, step).length, step).toBeGreaterThan(
        0
      );
    }
  });

  it("are each made only where the start is not plan-only", () => {
    for (const step of WRITE_STEPS) {
      for (const call of callsTo(registerServicesOnce, step)) {
        expect.soft(guarded(call, registerServicesOnce), step).toBe(true);
      }
    }
  });
});
