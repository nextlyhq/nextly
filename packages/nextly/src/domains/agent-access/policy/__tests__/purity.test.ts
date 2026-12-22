/**
 * The policy is pure: its answer depends only on the values it is handed
 * (the operation and its plan, the caller, the target's environment, the AI
 * access level and the lock). It reads no configuration, no process
 * environment, no database and no clock, and nothing at run time can move an
 * action onto or off its list.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { AI_ACCESS_LEVELS } from "../../../ai/ai-contract";
import { DOORS, RISK_LEVELS } from "../../../../operations/definition";
import { APPROVAL_LIST } from "../approval-list";
import {
  BULK_NUMBER,
  POLICY_CALLERS,
  decide,
  type PolicyAnswer,
  type PolicyInput,
  type PolicyPlan,
} from "../policy";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(HERE, "../../../..");

/** Every combination of the given lists, one array each. */
function combinations<T extends readonly (readonly unknown[])[]>(
  ...lists: T
): { [K in keyof T]: T[K][number] }[] {
  let out: unknown[][] = [[]];
  for (const list of lists) {
    out = out.flatMap(prefix => list.map(value => [...prefix, value]));
  }
  return out as { [K in keyof T]: T[K][number] }[];
}

/**
 * Every question over the matrix, through every door, with plans that need
 * a copy, that don't, and that don't say whether they remove data for good.
 */
function everyQuestion(): PolicyInput[] {
  const plans: (PolicyPlan | null)[] = [
    null,
    { items: BULK_NUMBER + 1, removesForGood: false },
    { items: 1, removesForGood: false },
    { items: 1 },
  ];
  return combinations(
    POLICY_CALLERS,
    DOORS,
    ["local", "staging", "production", "unknown"] as const,
    AI_ACCESS_LEVELS,
    [false, true] as const,
    RISK_LEVELS,
    plans
  ).map(([caller, door, environment, aiAccess, locked, level, plan]) => ({
    operation: {
      id: "content.publish",
      level,
      effects: {
        destroys: true,
        idempotent: false,
        outside: false,
        spendsAi: false,
      },
    },
    plan,
    caller,
    door,
    environment,
    aiAccess,
    locked,
  }));
}

/** Fails the test the moment anything touches it. */
function trap(what: string): never {
  throw new Error(`the policy read ${what}`);
}

const realEnv = process.env;
const RealDate = globalThis.Date;
const realFetch = globalThis.fetch;
const realNow = performance.now.bind(performance);

afterEach(() => {
  process.env = realEnv;
  globalThis.Date = RealDate;
  globalThis.fetch = realFetch;
  performance.now = realNow;
});

describe("the policy's purity", () => {
  it("answers the same with the process environment, the clock and the network taken away", () => {
    const questions = everyQuestion();
    const expected = questions.map(q => decide(q));

    process.env = new Proxy(
      { ...realEnv },
      {
        get: () => trap("the process environment"),
        has: () => trap("the process environment"),
        ownKeys: () => trap("the process environment"),
      }
    );
    const ThrowingDate = new Proxy(RealDate, {
      construct: () => trap("the clock"),
      apply: () => trap("the clock"),
      get: (target, key) =>
        key === "now" ? () => trap("the clock") : Reflect.get(target, key),
    });
    globalThis.Date = ThrowingDate;
    globalThis.fetch = () => trap("the network");
    performance.now = () => trap("the clock");

    let answers: PolicyAnswer[];
    try {
      answers = questions.map(q => decide(q));
    } finally {
      process.env = realEnv;
      globalThis.Date = RealDate;
      globalThis.fetch = realFetch;
      performance.now = realNow;
    }
    expect(answers).toEqual(expected);
  });

  it("reads nothing of its question but the facts it names", () => {
    const read = new Set<string>();
    const watch = <T extends object>(value: T, path: string): T =>
      new Proxy(value, {
        get(target, key, receiver) {
          const name = `${path}${String(key)}`;
          read.add(name);
          const inner: unknown = Reflect.get(target, key, receiver);
          return typeof inner === "object" && inner !== null
            ? watch(inner, `${name}.`)
            : inner;
        },
      });
    for (const q of everyQuestion()) decide(watch(q, ""));
    const allowed = new Set([
      "operation",
      "operation.id",
      "operation.level",
      "operation.effects",
      "operation.effects.destroys",
      "operation.effects.outside",
      "plan",
      "plan.items",
      "plan.removesForGood",
      "caller",
      "door",
      "databaseStamp",
      "productionDatabase",
      // Whether the run is a clean-up, which the production stamp asks no leave of.
      "cleanup",
      "environment",
      "aiAccess",
      "locked",
    ]);
    expect([...read].filter(name => !allowed.has(name))).toEqual([]);
  });

  it("gives the same answer to the same question every time", () => {
    const questions = everyQuestion();
    expect(questions.map(q => decide(q))).toEqual(
      questions.map(q => decide(q))
    );
  });

  it("imports only modules that are values and pure functions", () => {
    // The policy's own files and every module they import at run time (type
    // imports leave nothing behind), followed to the end: none may reach a
    // module that reads configuration, the environment, the database or the
    // clock. The allowed set is written out, so a new import is a decision.
    const allowed = [
      "domains/agent-access/policy/approval-list.ts",
      "domains/agent-access/policy/policy.ts",
      "domains/ai/ai-contract.ts",
      "domains/environments/environments.ts",
      "operations/definition.ts",
      "operations/levels.ts",
    ];
    const seen = new Set<string>();
    const queue = ["domains/agent-access/policy/policy.ts"];
    while (queue.length > 0) {
      const file = queue.shift() as string;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const specifier of runtimeImports(
        readFileSync(resolve(SRC, file), "utf8")
      )) {
        expect(specifier, `${file} imports ${specifier}`).toMatch(/^\./);
        queue.push(
          resolve(dirname(resolve(SRC, file)), `${specifier}.ts`)
            .slice(SRC.length + 1)
            .split("\\")
            .join("/")
        );
      }
    }
    expect([...seen].sort()).toEqual(allowed);
  });

  it("keeps the list fixed: nothing at run time can add, remove or change a row", () => {
    expect(Object.isFrozen(APPROVAL_LIST)).toBe(true);
    for (const row of APPROVAL_LIST) {
      expect(Object.isFrozen(row)).toBe(true);
      expect(Object.isFrozen(row.placed)).toBe(true);
      expect(Object.isFrozen(row.pending)).toBe(true);
    }
  });
});

/**
 * The specifiers `source` imports at run time: every import but `import
 * type`, a bare import kept only for what loading it does, and a re-export.
 */
function runtimeImports(source: string): string[] {
  const specifiers: string[] = [];
  for (const match of source.matchAll(/^import\s+"([^"]+)";/gm)) {
    specifiers.push(match[1]);
  }
  for (const match of source.matchAll(
    /^import\s+(type\s+)?[^;]*?from\s+"([^"]+)";/gms
  )) {
    if (match[1] === undefined) specifiers.push(match[2]);
  }
  for (const match of source.matchAll(/^export\s+[^;]*?from\s+"([^"]+)";/gms)) {
    specifiers.push(match[1]);
  }
  return specifiers;
}
