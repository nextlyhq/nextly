/**
 * Operations on a real collection, for the run path's tests on a database:
 * a read, a draft write and a change, each reaching the data through the
 * handle the door gives (`context.site`), as core's operations will, and two
 * that need permissions an editor lacks. Core's own list is still empty.
 *
 * The change reads the entry's version (`_rev`) in its plan and hands it back
 * when it writes, so the collection service refuses the write inside its own
 * transaction when the entry changed since the plan.
 */
import { vi } from "vitest";
import { z } from "zod";

import { defineCollection, text } from "../../config";
import type {
  OperationContext,
  OperationDefinition,
  OperationRunContext,
} from "../definition";

import { readOperation, writeOperation } from "./fixtures";

/** The collection's slug, and this suite's own table for it. */
export const FIXTURE_POSTS = "fixture-posts";

/** A collection whose code rule refuses every create, whatever is held. */
export const FIXTURE_LOCKED = "fixture-locked";

/** A collection whose code rule lets only Ada read it. */
export const FIXTURE_SECRETS = "fixture-secrets";

/** What a test may do between an operation's checks and its write. */
export interface LocalWorld {
  /** Runs inside the change's `run`, before it writes: an edit made meanwhile. */
  beforeWrite?: () => Promise<void>;
  /**
   * Runs once inside the posts' save, in the service's own transaction,
   * after its first check of the version and before the locked write.
   */
  duringSave?: () => Promise<void>;
}

/** The world the collections' hooks read: the one the current test set up. */
export const HOOKED_WORLD: LocalWorld = {};

export const FIXTURE_COLLECTIONS = [
  defineCollection({
    slug: FIXTURE_POSTS,
    dbName: "opld_fixture_posts",
    hooks: {
      beforeChange: [
        async ({ data }: { data?: unknown }) => {
          const during = HOOKED_WORLD.duringSave;
          HOOKED_WORLD.duringSave = undefined;
          await during?.();
          return data;
        },
      ],
    },
    fields: [text({ name: "title" }), text({ name: "state" })],
  }),
  defineCollection({
    slug: FIXTURE_LOCKED,
    dbName: "opld_fixture_locked",
    access: { create: () => false, read: () => true },
    fields: [text({ name: "title" })],
  }),
  defineCollection({
    slug: FIXTURE_SECRETS,
    dbName: "opld_fixture_secrets",
    access: {
      read: ({ user }: { user: { id: string } | null }) => user?.id === "ada",
    },
    fields: [text({ name: "title" })],
  }),
];

/** The Direct API an operation was handed, or a failure naming the door. */
function nextlyOf(context: OperationContext) {
  if (context.site === null) throw new Error("the door gave no site data");
  return context.site.nextly;
}

/** An entry as a fixture reports it: the fields the tests compare. */
function shown(entry: Record<string, unknown>) {
  return { title: entry.title ?? null, state: entry.state ?? null };
}

/**
 * The operations, each with spies on its own code, sharing `world`. Every one
 * runs on the `local` and `site` doors, so the two can be compared.
 */
export function localFixtures(world: LocalWorld = {}) {
  const list: OperationDefinition = readOperation({
    id: `${FIXTURE_POSTS}.list`,
    command: [FIXTURE_POSTS, "list"],
    input: z.object({}),
    output: z.object({ items: z.array(z.unknown()) }),
    examples: [{ summary: "Every post", input: {} }],
    permission: { kind: "permission", name: `read-${FIXTURE_POSTS}` },
    plan: undefined,
    run: vi.fn(async (context: OperationRunContext) => {
      const found = await nextlyOf(context).find({ collection: FIXTURE_POSTS });
      return {
        items: (found.items as Record<string, unknown>[])
          .map(shown)
          .sort((a, b) => String(a.title).localeCompare(String(b.title))),
      };
    }),
  });

  const create: OperationDefinition = writeOperation({
    id: `${FIXTURE_POSTS}.create`,
    command: [FIXTURE_POSTS, "create"],
    level: "draft",
    input: z.object({ title: z.string() }),
    output: z.object({ title: z.unknown() }),
    examples: [{ summary: "A post", input: { title: "Spring" } }],
    permission: { kind: "permission", name: `create-${FIXTURE_POSTS}` },
    plan: vi.fn((_context: OperationContext, input: unknown) =>
      Promise.resolve({
        steps: [`Create "${(input as { title: string }).title}"`],
        triggers: [],
        target: {},
      })
    ),
    run: vi.fn(async (context: OperationRunContext, input: unknown) => {
      const created = await nextlyOf(context).create({
        collection: FIXTURE_POSTS,
        data: { title: (input as { title: string }).title },
      });
      return shown(created.item as Record<string, unknown>);
    }),
  });

  const feature: OperationDefinition = writeOperation({
    id: `${FIXTURE_POSTS}.feature`,
    command: [FIXTURE_POSTS, "feature"],
    level: "change",
    input: z.object({ id: z.string() }),
    output: z.object({ state: z.unknown() }),
    examples: [{ summary: "Feature a post", input: { id: "1" } }],
    permission: { kind: "permission", name: `update-${FIXTURE_POSTS}` },
    plan: vi.fn(async (context: OperationContext, input: unknown) => {
      const { id } = input as { id: string };
      const entry = (await nextlyOf(context).findByID({
        collection: FIXTURE_POSTS,
        id,
      })) as Record<string, unknown>;
      return {
        steps: [`Feature "${String(entry.title)}"`],
        triggers: [],
        target: {
          id,
          title: entry.title ?? null,
          state: entry.state ?? null,
        },
        version: { collection: FIXTURE_POSTS, id, rev: String(entry._rev) },
      };
    }),
    run: vi.fn(async (context: OperationRunContext, input: unknown) => {
      await world.beforeWrite?.();
      const updated = await nextlyOf(context).update({
        collection: FIXTURE_POSTS,
        id: (input as { id: string }).id,
        // No version given: the run's handle hands it the one the plan read,
        // so the service refuses the write inside its transaction when the
        // entry changed since.
        data: { state: "featured" },
      });
      return shown(updated.item as Record<string, unknown>);
    }),
  });

  /**
   * Admitted on `read-fixture-posts`, it reads the secrets: what the person
   * may read of them is for the handle checked as that person to decide.
   */
  const peek: OperationDefinition = readOperation({
    id: `${FIXTURE_POSTS}.peek`,
    command: [FIXTURE_POSTS, "peek"],
    input: z.object({}),
    output: z.object({ items: z.array(z.unknown()) }),
    examples: [{ summary: "Peek", input: {} }],
    permission: { kind: "permission", name: `read-${FIXTURE_POSTS}` },
    plan: undefined,
    run: vi.fn(async (context: OperationRunContext) => {
      const found = await nextlyOf(context).find({
        collection: FIXTURE_SECRETS,
      });
      return { items: (found.items as Record<string, unknown>[]).map(shown) };
    }),
  });

  /** Creates in the locked collection, whose code rule refuses every create. */
  const lockedCreate: OperationDefinition = writeOperation({
    id: `${FIXTURE_LOCKED}.create`,
    command: [FIXTURE_LOCKED, "create"],
    level: "draft",
    input: z.object({ title: z.string() }),
    output: z.object({ title: z.unknown() }),
    examples: [{ summary: "A locked post", input: { title: "Locked" } }],
    permission: { kind: "permission", name: `create-${FIXTURE_LOCKED}` },
    plan: vi.fn(() =>
      Promise.resolve({ steps: ["Create"], triggers: [], target: {} })
    ),
    run: vi.fn(async (context: OperationRunContext, input: unknown) => {
      const created = await nextlyOf(context).create({
        collection: FIXTURE_LOCKED,
        data: { title: (input as { title: string }).title },
      });
      return shown(created.item as Record<string, unknown>);
    }),
  });

  /** Needs `read-users`, which an editor lacks; its code would read people. */
  const people: OperationDefinition = readOperation({
    id: "fixture-people.list",
    command: ["fixture-people", "list"],
    input: z.object({}),
    examples: [{ summary: "Everyone", input: {} }],
    permission: { kind: "permission", name: "read-users" },
    plan: undefined,
    run: vi.fn(() => Promise.resolve({ items: [] })),
  });

  /** Needs `update-settings`, which an editor lacks; its code would write. */
  const settings: OperationDefinition = writeOperation({
    id: "fixture-settings.set",
    command: ["fixture-settings", "set"],
    input: z.object({ title: z.string() }),
    examples: [{ summary: "Rename", input: { title: "Corner" } }],
    permission: { kind: "permission", name: "update-settings" },
    plan: vi.fn(() =>
      Promise.resolve({ steps: ["Rename the site"], triggers: [], target: {} })
    ),
    run: vi.fn(async (context: OperationRunContext, input: unknown) => {
      // A write a refused run must never reach: it would leave a post behind.
      await nextlyOf(context).create({
        collection: FIXTURE_POSTS,
        data: { title: (input as { title: string }).title },
      });
      return { id: "settings" };
    }),
  });

  return { list, create, feature, peek, lockedCreate, people, settings };
}

export type LocalFixtures = ReturnType<typeof localFixtures>;
