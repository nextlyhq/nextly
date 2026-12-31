/**
 * Operations, callers and approval rules the run path's tests run on. Core's
 * own list is still empty, so every rule of the run path is shown working on
 * these: one operation at each level, one on each set of doors, a
 * maintenance and a project operation, and a plugin's read of its own data.
 *
 * Each operation's own code is a spy that writes to a shared log, so a test
 * can see whether it was called, with what, and in which order beside the
 * permission check and the approval rules. The post the publish fixtures read
 * lives in a store a test can edit between a plan and its run.
 */
import { vi, type Mock } from "vitest";
import { z } from "zod";

import type {
  OperationDefinition,
  OperationPlanDraft,
  OperationRunContext,
  RiskLevel,
} from "../definition";
import type { OperationRunActivity, OperationRunRow } from "../run/activity";
import type {
  ApprovalAnswer,
  ApprovalDecider,
  ApprovalQuestion,
} from "../run/approval";
import type { RunCaller } from "../run/request";

import { readOperation, writeOperation } from "./fixtures";

/** A stand-in for the Activity log, for the tests that don't read it. */
export const NO_ROWS: OperationRunActivity = Object.freeze({
  record: () => Promise.resolve(),
});

/** A stand-in for the Activity log that keeps each row it is handed. */
export function rowsKept(): OperationRunActivity & {
  readonly rows: OperationRunRow[];
} {
  const rows: OperationRunRow[] = [];
  return {
    rows,
    record: row => {
      rows.push(row);
      return Promise.resolve();
    },
  };
}

/** A post as the publish fixture reads it. */
export interface StoredPost {
  status: "draft" | "published";
  title: string;
}

/** What one test's fixtures share: the log their code writes, and the posts. */
export interface RunWorld {
  /** Each step as it happened: `holds:<permission>`, `plan:<id>`, `decide:<id>`, `run:<id>`. */
  readonly log: string[];
  readonly posts: Map<string, StoredPost>;
  /** How many webhook endpoints a publish would call, which a test may change. */
  webhooks: number;
}

export function newWorld(): RunWorld {
  return {
    log: [],
    posts: new Map([["128", { status: "draft", title: "Spring menu" }]]),
    webhooks: 1,
  };
}

/** `op` with its own code replaced by spies that log each call to `world`. */
function spied(
  world: RunWorld,
  op: OperationDefinition,
  plan: ((input: unknown) => OperationPlanDraft) | undefined,
  result: (input: unknown) => unknown
): OperationDefinition {
  return {
    ...op,
    plan:
      plan === undefined
        ? undefined
        : vi.fn((_context, input: unknown) => {
            world.log.push(`plan:${op.id}`);
            return Promise.resolve(plan(input));
          }),
    run: vi.fn((_context: OperationRunContext, input: unknown) => {
      world.log.push(`run:${op.id}`);
      return Promise.resolve(result(input));
    }),
  };
}

/** The plan of a write that reads nothing, at its declared level. */
function nothingRead(step: string): () => OperationPlanDraft {
  return () => ({ steps: [step], triggers: [], target: {} });
}

/**
 * The fixtures for one test, each a fresh spy. Names follow core's: the
 * levels `read`, `draft`, `change` and `critical`, a draft raised to a change
 * by its input, and doors from one to two.
 */
export function runFixtures(world: RunWorld) {
  const list = spied(
    world,
    readOperation({ plan: undefined }),
    undefined,
    () => ({
      items: [{ id: "128" }],
    })
  );

  const create = spied(
    world,
    writeOperation({
      id: "posts.create",
      command: ["posts", "create"],
      level: "draft",
      input: z.object({ title: z.string() }),
      output: z.object({ id: z.string() }),
      examples: [{ summary: "A draft", input: { title: "Spring" } }],
      permission: { kind: "permission", name: "create-posts" },
    }),
    nothingRead("Create a draft post"),
    () => ({ id: "129" })
  );

  const publish = spied(
    world,
    writeOperation(),
    input => {
      const { id } = input as { id: string };
      const post = world.posts.get(id);
      return {
        steps: [`Publish "${post?.title ?? id}"`],
        triggers: [
          {
            kind: "webhook",
            count: world.webhooks,
            detail: "https://hooks.example/publish",
          },
        ],
        target: {
          id,
          status: post?.status ?? null,
          title: post?.title ?? null,
        },
        // The entry the run writes, so a write of it through the handle is
        // held to this plan.
        version: { collection: "posts", id, rev: "1" },
      };
    },
    input => {
      const { id } = input as { id: string };
      const post = world.posts.get(id);
      if (post) post.status = "published";
      return { id };
    }
  );

  const purge = spied(
    world,
    writeOperation({
      id: "posts.purge",
      command: ["posts", "purge"],
      level: "critical",
      effects: {
        destroys: true,
        idempotent: true,
        outside: false,
        spendsAi: false,
      },
      permission: { kind: "permission", name: "delete-posts" },
    }),
    nothingRead("Delete post 128 for good"),
    () => ({ id: "128" })
  );

  const update = spied(
    world,
    writeOperation({
      id: "posts.update",
      command: ["posts", "update"],
      level: "draft",
      input: z.object({ ids: z.array(z.string()).min(1) }),
      output: z.object({ updated: z.number() }),
      examples: [{ summary: "One post", input: { ids: ["128"] } }],
      raise: [
        {
          when: "more than 25 posts at once",
          level: "change",
          applies: ({ input }) => (input as { ids: string[] }).ids.length > 25,
        },
      ],
      permission: { kind: "permission", name: "update-posts" },
    }),
    nothingRead("Save the posts as drafts"),
    input => ({ updated: (input as { ids: string[] }).ids.length })
  );

  /** On the site door alone. */
  const share = spied(
    world,
    readOperation({
      id: "posts.share",
      command: ["posts", "share"],
      doors: ["site"],
      plan: undefined,
    }),
    undefined,
    () => ({ items: [] })
  );

  /** On the chat door alone. */
  const find = spied(
    world,
    readOperation({
      id: "posts.find",
      command: ["posts", "find"],
      doors: ["chat"],
      chatExposed: true,
      plan: undefined,
    }),
    undefined,
    () => ({ items: [] })
  );

  /** Schema upkeep that removes data: this machine only. */
  const reset = spied(
    world,
    writeOperation({
      id: "db.reset",
      command: ["db", "reset"],
      level: "critical",
      input: z.object({}),
      output: z.object({ reset: z.boolean() }),
      examples: [{ summary: "Start again", input: {} }],
      effects: {
        destroys: true,
        idempotent: true,
        outside: false,
        spendsAi: false,
      },
      doors: ["local"],
      permission: {
        kind: "maintenance",
        reason: "Drops and re-creates the tables on this machine's database.",
      },
    }),
    nothingRead("Drop every table and create them again"),
    () => ({ reset: true })
  );

  /** Schema upkeep that removes nothing: this machine and a deploy. */
  const migrate = spied(
    world,
    writeOperation({
      id: "migrate",
      command: ["migrate"],
      level: "change",
      input: z.object({}),
      output: z.object({ applied: z.number() }),
      examples: [{ summary: "Apply what is pending", input: {} }],
      doors: ["local", "deploy"],
      permission: {
        kind: "maintenance",
        reason: "Brings the database's schema up to the code.",
      },
    }),
    nothingRead("Apply 2 migrations"),
    () => ({ applied: 2 })
  );

  /** Writes a file in the project and nothing else. */
  const types = spied(
    world,
    writeOperation({
      id: "types.generate",
      command: ["types", "generate"],
      level: "draft",
      input: z.object({}),
      output: z.object({ written: z.string() }),
      examples: [{ summary: "Write the types", input: {} }],
      doors: ["local"],
      permission: {
        kind: "project",
        reason: "Writes the generated types file in the project.",
      },
      dryRun: false,
    }),
    nothingRead("Write src/types/nextly.ts"),
    () => ({ written: "src/types/nextly.ts" })
  );

  /**
   * A draft write on every door but a deploy, seen by chat apps, whose plan
   * reads the post: what a refusal through the site or chat door must not
   * give away.
   */
  const retitle = spied(
    world,
    writeOperation({
      id: "posts.retitle",
      command: ["posts", "retitle"],
      level: "draft",
      input: z.object({ id: z.string(), title: z.string() }),
      output: z.object({ id: z.string() }),
      examples: [
        { summary: "Retitle 128", input: { id: "128", title: "Summer" } },
      ],
      doors: ["local", "site", "chat"],
      chatExposed: true,
      permission: { kind: "permission", name: "update-posts" },
    }),
    input => {
      const { id, title } = input as { id: string; title: string };
      const post = world.posts.get(id);
      return {
        steps: [`Retitle "${post?.title ?? id}" to "${title}"`],
        triggers: [],
        target: { id, title: post?.title ?? null },
      };
    },
    input => ({ id: (input as { id: string }).id })
  );

  /** A plugin's read of its own data. */
  const report = spied(
    world,
    readOperation({
      id: "seo.report",
      command: ["seo", "report"],
      source: { kind: "plugin", name: "@nextlyhq/plugin-seo" },
      permission: {
        kind: "own-data",
        reason: "Reads only the SEO plugin's own scores.",
      },
      plan: undefined,
    }),
    undefined,
    () => ({ items: [] })
  );

  return {
    list,
    create,
    publish,
    purge,
    update,
    share,
    find,
    reset,
    migrate,
    types,
    retitle,
    report,
  };
}

export type RunFixtures = ReturnType<typeof runFixtures>;

/** The fixtures core registers, in the list's order. */
export function coreFixtures(fixtures: RunFixtures): OperationDefinition[] {
  const { report: _plugin, ...core } = fixtures;
  return Object.values(core);
}

/** The spies of `op`'s own code. */
export function spiesOf(op: OperationDefinition) {
  return {
    plan: op.plan as ReturnType<typeof vi.fn> | undefined,
    run: op.run as unknown as ReturnType<typeof vi.fn>,
  };
}

/** A person who holds `permissions`, whose checks are logged to `world`. */
export function personCaller(
  world: RunWorld,
  permissions: readonly string[],
  { superAdmin = false, name = "Ed Editor" } = {}
): Extract<RunCaller, { kind: "person" }> & {
  readonly holds: Mock<(permission: string) => Promise<boolean>>;
  readonly isSuperAdmin: Mock<() => Promise<boolean>>;
} {
  return {
    kind: "person",
    person: { id: "user-1", name },
    holds: vi.fn((permission: string) => {
      world.log.push(`holds:${permission}`);
      return Promise.resolve(permissions.includes(permission));
    }),
    isSuperAdmin: vi.fn(() => {
      world.log.push("super-admin?");
      return Promise.resolve(superAdmin);
    }),
  };
}

export const NO_ONE: RunCaller = Object.freeze({ kind: "none" });

export const DEPLOYMENT: RunCaller = Object.freeze({
  kind: "deployment",
  name: "Deployment (Vercel build, commit 3f2a1c9)",
});

/** Approval rules that answer `answer` to every run, keeping each question. */
export function recordingRules(
  world: RunWorld,
  answer: ApprovalAnswer = { kind: "run" }
): ApprovalDecider & { readonly questions: ApprovalQuestion[] } {
  const questions: ApprovalQuestion[] = [];
  return {
    questions,
    decide: vi.fn((question: ApprovalQuestion) => {
      world.log.push(`decide:${question.operation.id}`);
      questions.push(question);
      return Promise.resolve(answer);
    }),
  };
}

/** The level each fixture is declared at, written out for the tests that read it. */
export const DECLARED_LEVELS: Readonly<Record<string, RiskLevel>> = {
  "posts.list": "read",
  "posts.create": "draft",
  "posts.publish": "change",
  "posts.purge": "critical",
};
