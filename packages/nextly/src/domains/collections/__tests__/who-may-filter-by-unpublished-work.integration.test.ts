/**
 * Who is told of work not yet published in a collection, by a filter or by a row: trusted code, and
 * whoever works on the collection. Somebody signed in who only reads it may still ask for what is
 * given to them, and whoever may read releases for what a release holds.
 *
 * A visitor and a person a plugin defines are refused every such key in the words a field that does
 * not exist gets, and their answers are held to each other before there is any such work and once
 * there is: a refusal that differed between the two would tell what it withholds. Their rows are
 * held to the same, since a filter must not tell what a row leaves out.
 */
import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineSingle,
  relationship,
  text,
} from "../../../config";
import { getDialectTables } from "../../../database/index";
import { requireNextly } from "../../../direct-api/nextly";
import { NextlyError } from "../../../errors/nextly-error";
import { resetHookRegistry } from "../../../hooks/hook-registry";
import {
  registerBeforeOperationHook,
  unregisterBeforeOperationHook,
} from "../../../hooks";
import type { BeforeOperationHandler } from "../../../hooks/types";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import type { PluginDefinition } from "../../../plugins/plugin-context";
import type { PluginRouteContext } from "../../../plugins/routes/route-types";
import { seedPluginRoles } from "../../../plugins/roles/seed-roles";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { consoleLogger } from "../../../shared/types";
import type { ApiKeyService } from "../../auth/services/api-key-service";
import type { SingleEntryService } from "../../singles/services/single-entry-service";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import { keyHolding, rest } from "../../releases/__tests__/helpers/rest-key";
import {
  giveRole,
  partOf,
  publishedPastReview,
  role,
  seedState,
} from "../../workflows/__tests__/helpers/step-harness";
import { refreshContentSources } from "../../widgets/content-sources";
import { executeWidgetQuery } from "../../widgets/execute";
import { validateWidgetQuery } from "../../widgets/query";
import { isUnavailableSourceRefusal } from "../../widgets/sources";
import { defineWorkflow } from "../../workflows/define-workflow";
import { workflowDefinitionHash } from "../../workflows/hash";
import { unknownFieldProblem } from "../query/filter-shape";
import { type WorkflowKey, workflowKeys } from "../query/workflow-filter";

// Written for per-language storage, as every installation runs it (`storage-layout`).
perLanguageStorageSuite();

type Doc = Record<string, unknown>;

const POSTS = "unpubfilter_posts";
const READER = "unpubfilter-reader";
const MEMBER = "members:member";

/**
 * A value each key takes. Typed by the filter's own table, and held to it below, so a key added
 * there is asked here too.
 */
const VALUES: Record<WorkflowKey, unknown> = {
  _pendingChange: true,
  _inRelease: true,
  _strandedStage: true,
  _assignedToMe: true,
  _changedSinceApproved: true,
  _waitingForMe: true,
  _stage: "legal",
};

const desk = defineWorkflow({
  slug: "unpubfilter-desk",
  label: "Desk",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "legal", label: "Legal" },
    { name: "approved", label: "Approved", allowsPublish: true },
  ],
  steps: [
    { name: "send", label: "Send", kind: "submit", from: "draft", to: "legal" },
    {
      name: "approve",
      label: "Approve",
      kind: "approve",
      from: "legal",
      to: "approved",
      primary: true,
    },
  ],
});

/** The desk, whose approval asks for a permission of its own. */
const signOffDesk = defineWorkflow({
  slug: "unpubfilter-sign-off",
  label: "Sign-off",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "legal", label: "Legal" },
    { name: "approved", label: "Approved", allowsPublish: true },
  ],
  steps: [
    { name: "send", label: "Send", kind: "submit", from: "draft", to: "legal" },
    {
      name: "approve",
      label: "Approve",
      kind: "approve",
      from: "legal",
      to: "approved",
      permission: "sign-off",
      primary: true,
    },
  ],
});

const members = {
  name: "members",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    principals: [
      {
        name: "member",
        attributes: {},
        resolve: async () => null,
        lookup: async (id: string) => ({ id, attributes: {} }),
      },
    ],
  },
} as unknown as PluginDefinition;

let t: TestNextly;

/**
 * The rows of a list with each language's state beside them, asked as REST asks for them: the
 * Direct API's `find` has no such option.
 */
async function rowsWithLanguages(slug: string, args: Doc): Promise<Doc[]> {
  const lists = t.getService("collectionsHandler") as CollectionsHandler;
  const { data, message } = await lists.listEntries({
    collectionName: slug,
    status: "all",
    translationStatus: true,
    ...args,
  } as never);
  if (!data) throw new Error(`the list answered nothing: ${message}`);
  return (data as unknown as { docs: Doc[] }).docs;
}

describeEachDialect("filtering by unpublished work", dialect => {
  /** Two published entries alike, `worked` the one that work is put on. */
  let ids: { worked: string; plain: string };

  beforeEach(async () => {
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      plugins: [members],
      collections: [
        defineCollection({
          slug: POSTS,
          status: true,
          versions: { drafts: true },
          workflow: desk,
          access: {
            read: () => true,
            update: () => true,
            delete: () => true,
          },
          fields: [
            text({ name: "title" }),
            text({ name: "area", localized: false }),
            relationship({ name: "next", relationTo: POSTS }),
          ],
        } as never),
      ],
    });
    await seedLiveAuthor(t);
    await userWhoMay(t, READER, "read", [POSTS]);
    const published = async (slug: string) => {
      const made = (await t.nextly.create({
        collection: POSTS,
        overrideAccess: true,
        data: {
          title: "same",
          area: "one",
          slug,
          ...publishedPastReview({ status: "published" }),
        },
      } as never)) as unknown as { item: { id: string } };
      return made.item.id;
    };
    ids = {
      worked: await published("worked"),
      plain: await published("plain"),
    };
  });
  afterEach(async () => {
    await t?.destroy();
    resetHookRegistry();
  });

  /** Holds a change on `worked`, and puts it in review. */
  async function work(): Promise<void> {
    await t.nextly.update({
      collection: POSTS,
      id: ids.worked,
      overrideAccess: true,
      data: { title: "waiting", _overwrite: true },
    } as never);
    await seedState(t, partOf(POSTS, ids.worked, null), "legal", {
      definitionHash: workflowDefinitionHash(desk),
    });
  }

  /** What a call answers, or the problems it is refused with. */
  const answerOf = async (call: Promise<unknown>): Promise<unknown> =>
    call.then(
      answer => ({ answer }),
      (error: unknown) => {
        if (!NextlyError.is(error)) throw error;
        return {
          code: error.code,
          errors: (error.publicData as { errors?: unknown }).errors,
        };
      }
    );

  /** A visitor's REST read. */
  const visit = async (path: string[], where: Doc): Promise<unknown> => {
    const response = await createDynamicHandlers().GET(
      new Request(
        `http://localhost/api/${path.join("/")}?where=${encodeURIComponent(JSON.stringify(where))}`
      ),
      { params: Promise.resolve({ params: path }) }
    );
    const body = (await response.json()) as {
      error?: { code: string; data?: { errors?: unknown } };
    };
    return {
      status: response.status,
      code: body.error?.code,
      errors: body.error?.data?.errors,
    };
  };

  /** Every way a visitor and a plugin's person may ask with `where`, and what each answers. */
  async function asked(where: Doc): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    const callers = {
      visitor: { overrideAccess: false },
      "a plugin's person": {
        principal: await t.nextly.principals.byId(MEMBER, "m1"),
      },
    };
    for (const [who, caller] of Object.entries(callers)) {
      const args = { collection: POSTS, where, ...caller };
      out[`${who}, find`] = await answerOf(t.nextly.find(args as never));
      out[`${who}, count`] = await answerOf(t.nextly.count(args as never));
      out[`${who}, group`] = await answerOf(
        t.nextly.group({ ...args, groupBy: "area" } as never)
      );
      out[`${who}, timeseries`] = await answerOf(
        t.nextly.timeseries({
          ...args,
          dateField: "createdAt",
          interval: "day",
        } as never)
      );
    }
    const entries = ["collections", POSTS, "entries"];
    out["visitor, REST list"] = await visit(entries, where);
    out["visitor, REST count"] = await visit([...entries, "count"], where);
    return out;
  }

  it("asks here of every key the filter reads", () => {
    expect(Object.keys(VALUES).sort()).toEqual([...workflowKeys()].sort());
  });

  it("refuses every key to a visitor and to a plugin's person, the same whether or not there is any", async () => {
    const wheres = workflowKeys().flatMap(key => [
      { key, where: { [key]: VALUES[key] } },
      // Beside another condition, and one no entry meets.
      { key, where: { [key]: VALUES[key], area: { equals: "one" } } },
      { key, where: { [key]: VALUES[key], area: { equals: "none" } } },
    ]);
    const before = [];
    for (const { where } of wheres) before.push(await asked(where));
    await work();
    for (const [n, { key, where }] of wheres.entries()) {
      const label = JSON.stringify(where);
      const now = await asked(where);
      expect(now, label).toEqual(before[n]);
      const errors = [unknownFieldProblem(`where.${key}`, key)];
      for (const [door, answer] of Object.entries(now)) {
        expect(answer, `${door} ${label}`).toMatchObject({
          code: "VALIDATION_ERROR",
          errors,
        });
      }
    }
  });

  /** Every entry as it is stored: which there are, and the words of each. */
  const everything = async () => {
    const { items } = await t.nextly.find({
      collection: POSTS,
      overrideAccess: true,
      sort: "slug",
    } as never);
    return items.map(item => {
      const { id, title, area, _rev } = item as Doc;
      return { id, title, area, _rev };
    });
  };

  it("stops a write that picks its entries by one for a plugin's person, and leaves every entry as it was", async () => {
    await work();
    const before = await everything();
    expect(before).toHaveLength(2);
    const principal = await t.nextly.principals.byId(MEMBER, "m1");
    for (const key of workflowKeys()) {
      for (const where of [
        { [key]: VALUES[key] },
        { [key]: VALUES[key], area: { equals: "one" } },
      ]) {
        const args = { collection: POSTS, where, principal };
        const label = JSON.stringify(where);
        const refused = {
          code: "VALIDATION_ERROR",
          errors: [unknownFieldProblem(`where.${key}`, key)],
        };
        expect(
          await answerOf(
            t.nextly.update({
              ...args,
              data: { area: "picked", _overwrite: true },
            } as never)
          ),
          `update ${label}`
        ).toEqual(refused);
        expect(
          await answerOf(t.nextly.delete(args as never)),
          `delete ${label}`
        ).toEqual(refused);
      }
    }
    expect(await everything()).toEqual(before);
    // The control: by an ordinary condition the same person's write goes through.
    await t.nextly.delete({
      collection: POSTS,
      where: { slug: { equals: "plain" } },
      principal,
    } as never);
    expect((await everything()).map(({ id }) => id)).toEqual([ids.worked]);
  });

  it("answers trusted code, which names nobody, in reads and in writes", async () => {
    await work();
    for (const where of [{ _pendingChange: true }, { _stage: "legal" }]) {
      const label = JSON.stringify(where);
      const args = { collection: POSTS, where, overrideAccess: true };
      const listed = await t.nextly.find(args as never);
      expect(
        listed.items.map(item => (item as Doc).id),
        label
      ).toEqual([ids.worked]);
      expect(await t.nextly.count(args as never), label).toMatchObject({
        total: 1,
      });
    }
    // No entry is in a release, and trusted code is told so rather than refused.
    expect(
      await t.nextly.count({
        collection: POSTS,
        where: { _inRelease: true },
        overrideAccess: true,
      } as never)
    ).toMatchObject({ total: 0 });
    await t.nextly.delete({
      collection: POSTS,
      where: { _pendingChange: true },
      overrideAccess: true,
    } as never);
    expect((await everything()).map(({ id }) => id)).toEqual([ids.plain]);
  });

  it("refuses one below the top level, or on a related entry, to everybody alike", async () => {
    const nested = (key: WorkflowKey): Doc[] => {
      const condition = { [key]: VALUES[key] };
      return [
        { and: [condition] },
        { or: [condition, { area: { equals: "one" } }] },
        { and: [{ or: [condition] }] },
        { not: condition },
        { next: condition },
        { [`next.${key}`]: VALUES[key] },
      ];
    };
    const callers = [
      { overrideAccess: false },
      { principal: await t.nextly.principals.byId(MEMBER, "m1") },
      { overrideAccess: false, user: { id: READER } },
      { overrideAccess: true },
    ];
    const answers = async () => {
      const out: unknown[] = [];
      for (const where of workflowKeys().flatMap(nested)) {
        for (const caller of callers) {
          const answer = await answerOf(
            t.nextly.find({ collection: POSTS, where, ...caller } as never)
          );
          expect(answer, JSON.stringify(where)).toMatchObject({
            code: "VALIDATION_ERROR",
          });
          out.push(answer);
        }
      }
      return out;
    };
    const before = await answers();
    await work();
    expect(await answers()).toEqual(before);
  });

  it("refuses a value a key does not take as a field that does not exist, by every way in", async () => {
    const before = await everything();
    const principal = await t.nextly.principals.byId(MEMBER, "m1");
    for (const key of workflowKeys()) {
      const refused = {
        code: "VALIDATION_ERROR",
        errors: [unknownFieldProblem(`where.${key}`, key)],
      };
      for (const value of [false, {}, "", null]) {
        const where = { [key]: value };
        const label = JSON.stringify(where);
        for (const [door, answer] of Object.entries(await asked(where))) {
          expect(answer, `${door} ${label}`).toMatchObject(refused);
        }
        const args = { collection: POSTS, where, principal };
        const data = { area: "picked", _overwrite: true };
        for (const [door, call] of [
          ["update", t.nextly.update({ ...args, data } as never)],
          ["delete", t.nextly.delete(args as never)],
        ] as const) {
          expect(await answerOf(call), `${door} ${label}`).toEqual(refused);
        }
      }
    }
    expect(await everything()).toEqual(before);
  });

  it("tells trusted code what a key takes, before any hook runs, and writes nothing", async () => {
    const before = await everything();
    let hooksRan = 0;
    const count: BeforeOperationHandler = () => {
      hooksRan += 1;
      return undefined;
    };
    registerBeforeOperationHook(POSTS, count);
    try {
      for (const key of workflowKeys()) {
        const args = {
          collection: POSTS,
          where: { [key]: false },
          overrideAccess: true,
        } as never;
        for (const [door, call] of [
          ["find", t.nextly.find(args)],
          ["count", t.nextly.count(args)],
          ["delete", t.nextly.delete(args)],
        ] as const) {
          expect(await answerOf(call), `${door} ${key}`).toMatchObject({
            code: "VALIDATION_ERROR",
            errors: [{ path: `where.${key}`, code: "FILTER_INVALID_OPERAND" }],
          });
        }
      }
      expect(hooksRan).toBe(0);
    } finally {
      unregisterBeforeOperationHook(POSTS, count);
    }
    expect(await everything()).toEqual(before);
  });

  it("answers server code that names nobody as a visitor", async () => {
    const { code } = (await answerOf(
      // The site's own handle: the test's is trusted.
      requireNextly().find({
        collection: POSTS,
        where: { _pendingChange: true },
      } as never)
    )) as { code?: string };
    expect(code).toBe("VALIDATION_ERROR");
  });

  it("answers a condition the collection's own hook adds, for a visitor too", async () => {
    await work();
    const narrow: BeforeOperationHandler = ctx =>
      ctx.operation === "read"
        ? { ...(ctx.args as object), where: { _pendingChange: true } }
        : undefined;
    registerBeforeOperationHook(POSTS, narrow);
    try {
      const listed = await t.nextly.find({
        collection: POSTS,
        overrideAccess: false,
      } as never);
      expect(listed.items.map(item => (item as Doc).id)).toEqual([ids.worked]);
    } finally {
      unregisterBeforeOperationHook(POSTS, narrow);
    }
  });

  it("a row tells a visitor and a plugin's person nothing of it", async () => {
    await work();
    const rowFor = async (caller: Doc): Promise<Doc> => {
      const { items } = await t.nextly.find({
        collection: POSTS,
        where: { id: { equals: ids.worked } },
        reviewState: true,
        status: "all",
        ...caller,
      } as never);
      return items[0] as unknown as Doc;
    };
    for (const caller of [
      { overrideAccess: false },
      { principal: await t.nextly.principals.byId(MEMBER, "m1") },
    ]) {
      const row = await rowFor(caller);
      expect(row.title).toBe("same");
      expect(row).not.toHaveProperty("_review");
    }
    expect(await rowFor({ overrideAccess: true })).toMatchObject({
      _review: { parts: [{ stage: "legal" }] },
    });
  });
});

const OWN = "unpubfilter_own";

/**
 * A plugin with a collection of its own, asked for the changes held there on a transaction its
 * public route opens: a visitor's request, so nobody's rights could stand behind the read.
 */
const keeper = {
  name: "keeper",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    collections: [
      defineCollection({
        slug: OWN,
        status: true,
        versions: { drafts: true },
        fields: [text({ name: "title" })],
      } as never),
    ],
    routes: [
      {
        method: "GET",
        path: "/held",
        public: true,
        handler: async (_request: Request, ctx: PluginRouteContext) =>
          Response.json(
            await ctx.services.collections.withTransaction(async tx => {
              const { data } =
                await ctx.services.ownCollections.listEntriesInTransaction(
                  tx,
                  OWN,
                  { where: { _pendingChange: true } } as never
                );
              return data.map(row => (row as unknown as Doc).title);
            })
          ),
      },
    ],
  },
} as unknown as PluginDefinition;

/**
 * What somebody signed in may ask by kind of key: of the work itself, what is given to them, and
 * of releases. A second person's work is there throughout, so an answer that told of it would show.
 */
describeEachDialect("what somebody who only reads may filter by", dialect => {
  const [READS, WORKS, BOB, CAS] = [
    "asks-reads",
    "asks-works",
    "asks-bob",
    "asks-cas",
  ] as const;
  const DESK = "asks-desk";
  /** Live alike but for the area, each with a change held beside it and a part in review. */
  let mine: string;
  let bobs: string;
  let cass: string;
  /** Given to the role `DESK`, which Bob holds. */
  let desks: string;
  let nobodys: string;
  /** Never published, and given to the reader. */
  let unpublished: string;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      plugins: [keeper],
      collections: [
        defineCollection({
          slug: POSTS,
          status: true,
          versions: { drafts: true },
          workflow: desk,
          access: { read: () => true, update: () => true },
          fields: [
            text({ name: "title" }),
            text({ name: "area", localized: false }),
          ],
        } as never),
      ],
    });
    await seedLiveAuthor(t);
    await userWhoMay(t, READS, "read", [POSTS]);
    await userWhoMay(t, WORKS, "read", [POSTS]);
    await grantTo(t, WORKS, "update", [POSTS]);
    // Bob and Cas may take the step that approves.
    for (const reviewer of [BOB, CAS]) {
      await userWhoMay(t, reviewer, "read", [POSTS]);
      await grantTo(t, reviewer, "publish", [POSTS]);
    }

    // The desk may take the step as well, and Bob is on it.
    const deskRole = await role(t, DESK, [
      ["read", POSTS],
      ["publish", POSTS],
    ]);
    await giveRole(t, BOB, deskRole);

    const inReview = async (
      area: string,
      status: string,
      assignee?: { kind: "user" | "role"; id: string }
    ) => {
      const { item } = (await t.nextly.create({
        collection: POSTS,
        data: {
          title: `live ${area}`,
          area,
          ...(status === "published" ? publishedPastReview({ status }) : {}),
        },
      } as never)) as unknown as { item: { id: string } };
      await t.nextly.update({
        collection: POSTS,
        id: item.id,
        data: { title: `held ${area}`, _overwrite: true },
      } as never);
      await seedState(t, partOf(POSTS, item.id, null), "legal", {
        definitionHash: workflowDefinitionHash(desk),
        ...(assignee ? { assignee } : {}),
      });
      return item.id;
    };
    const to = (id: string) => ({ kind: "user" as const, id });
    mine = await inReview("mine", "published", to(READS));
    bobs = await inReview("bobs", "published", to(BOB));
    cass = await inReview("cass", "published", to(CAS));
    desks = await inReview("desks", "published", {
      kind: "role",
      id: deskRole,
    });
    nobodys = await inReview("nobodys", "published");
    unpublished = await inReview("unpublished", "draft", to(READS));
  }, 180_000);
  afterAll(async () => {
    await t?.destroy();
    resetHookRegistry();
  });

  const roleId = async (slug: string) => {
    const { items } = await t.nextly.roles.find({ limit: 100 } as never);
    return (items as unknown as { id: string; slug: string }[]).find(
      each => each.slug === slug
    )?.id;
  };
  const as = (id: string) => ({
    collection: POSTS,
    status: "all",
    overrideAccess: false,
    user: { id },
  });
  /** What `id` learns by `where`, by every read that takes a filter. */
  const learns = async (id: string, where: Doc) => {
    const args = { ...as(id), where };
    const { items, meta } = await t.nextly.find({
      ...args,
      reviewState: true,
      sort: "area",
    } as never);
    const { total } = await t.nextly.count(args as never);
    const { buckets } = (await t.nextly.group({
      ...args,
      groupBy: "area",
    } as never)) as unknown as { buckets: { value: string; count: number }[] };
    const { points } = (await t.nextly.timeseries({
      ...args,
      dateField: "createdAt",
      interval: "day",
    } as never)) as unknown as { points: { count: number }[] };
    return {
      rows: items as unknown as Doc[],
      totals: [
        meta.total,
        total,
        points.reduce((sum, point) => sum + point.count, 0),
      ],
      areas: buckets.map(({ value, count }) => [value, count]).sort(),
    };
  };
  const refusal = (id: string, where: Doc) =>
    t.nextly.find({ ...as(id), where } as never).then(
      () => "answered",
      (error: NextlyError) => (error.publicData as { errors: unknown }).errors
    );

  it("refuses the keys about the work itself to them, and answers whoever works there", async () => {
    const about: [WorkflowKey, unknown][] = [
      ["_pendingChange", true],
      ["_changedSinceApproved", true],
      ["_strandedStage", true],
      ["_stage", "legal"],
    ];
    for (const [key, value] of about) {
      const where = { [key]: value };
      expect(await refusal(READS, where), key).toEqual([
        unknownFieldProblem(`where.${key}`, key),
      ]);
      expect(await refusal(WORKS, where), key).toBe("answered");
    }
    // The control: there is such work, and somebody who works there is told of all of it.
    const all = await learns(WORKS, { _stage: "legal" });
    expect(all.rows.map(({ id }) => id).sort()).toEqual(
      [mine, bobs, cass, desks, nobodys, unpublished].sort()
    );
  });

  it("names every refused key at once, and none it answers", async () => {
    const where = {
      _pendingChange: true,
      _assignedToMe: true,
      _inRelease: true,
      _stage: "legal",
    };
    expect(await refusal(READS, where)).toEqual(
      (["_pendingChange", "_inRelease", "_stage"] as const).map(key =>
        unknownFieldProblem(`where.${key}`, key)
      )
    );
  });

  it("keeps what is assigned to the asker, and tells nothing of anybody else's", async () => {
    const own = await learns(READS, { _assignedToMe: true });
    // The control: Bob's and his desk's are there, and he finds them by the same filter.
    const his = await learns(BOB, { _assignedToMe: true });
    expect(his.rows.map(({ id }) => id)).toEqual([bobs, desks]);
    expect(his.totals).toEqual([2, 2, 2]);
    expect(his.areas).toEqual([
      ["bobs", 1],
      ["desks", 1],
    ]);

    // Each row is the very row the same person reads without the filter, and no other.
    const plain = await learns(READS, {
      id: { in: [mine, unpublished] },
    });
    expect(own).toEqual(plain);
    expect(own.rows.map(({ id }) => id)).toContain(mine);
    const said = JSON.stringify(own);
    for (const word of [
      "bobs",
      "cass",
      "desks",
      "nobodys",
      "held mine",
      "_review",
    ]) {
      expect(said, word).not.toContain(word);
    }
  });

  it("keeps nothing waiting for somebody who may take no step, without refusing", async () => {
    expect(await learns(READS, { _waitingForMe: true })).toEqual({
      rows: [],
      totals: [0, 0, 0],
      areas: [],
    });
    // The control: what waits for Bob, who may, is his own and nobody's in particular, and what is
    // given to somebody who may not take the step; never Cas's.
    const his = await learns(BOB, { _waitingForMe: true });
    const ids = his.rows.map(({ id }) => id);
    expect(ids).toEqual(expect.arrayContaining([bobs, nobodys, mine]));
    expect(ids).not.toContain(cass);
  });

  it("says a card about such work is not available to them, and answers whoever works there", async () => {
    await refreshContentSources();
    const card = (id: string, where: Doc) =>
      executeWidgetQuery(
        validateWidgetQuery({
          source: `collection:${POSTS}`,
          op: "count",
          where,
        }),
        { user: { id } }
      ).catch((error: unknown) => {
        // What the card then shows is "Not available to you", and not a failure.
        if (isUnavailableSourceRefusal(error)) return "not available";
        throw error;
      });
    expect(await card(READS, { _pendingChange: true })).toBe("not available");
    expect(await card(WORKS, { _pendingChange: true })).toMatchObject({
      op: "count",
    });
    expect(await card(READS, { _waitingForMe: true })).toMatchObject({
      total: 0,
    });
  });

  it("answers a plugin's own read on its transaction, whoever's request it runs in", async () => {
    for (const title of ["held", "quiet"]) {
      const { item } = (await t.nextly.create({
        collection: OWN,
        data: { title, status: "published" },
      } as never)) as unknown as { item: { id: string } };
      if (title === "quiet") continue;
      await t.nextly.update({
        collection: OWN,
        id: item.id,
        data: { title: "a change", _overwrite: true },
      } as never);
    }
    const path = ["plugins", "keeper", "held"];
    const response = await createDynamicHandlers().GET(
      new Request(`http://localhost/api/${path.join("/")}`),
      { params: Promise.resolve({ params: path }) }
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(["held"]);
  });

  it("answers an API key what is given to its roles only where it may work itself", async () => {
    const keys = t.getService("apiKeyService") as unknown as ApiKeyService;
    /** What a key of Bob's finds by each key about the asker, by REST: the areas, or a refusal. */
    const finds = async (kind: Doc) => {
      const { key } = await keys.createApiKey(BOB, {
        name: `key ${JSON.stringify(kind)}`,
        expiresIn: "unlimited",
        ...kind,
      } as never);
      const by = async (name: WorkflowKey) => {
        const { status, json } = await rest(
          key,
          "GET",
          ["collections", POSTS, "entries"],
          undefined,
          `status=all&where=${encodeURIComponent(JSON.stringify({ [name]: true }))}`
        );
        return status === 200
          ? (json.items as Doc[]).map(item => item.area)
          : (json.error as { data: { errors: unknown } }).data.errors;
      };
      return {
        assigned: await by("_assignedToMe"),
        waiting: await by("_waitingForMe"),
      };
    };
    // One that only reads may take no step, whatever roles its maker holds.
    expect(await finds({ tokenType: "read-only" })).toEqual({
      assigned: [unknownFieldProblem("where._assignedToMe", "_assignedToMe")],
      waiting: [unknownFieldProblem("where._waitingForMe", "_waitingForMe")],
    });
    // The desk's own key works there, so what is given to the desk is its to find. Nothing waits
    // for it, and it is told so: approving is a person's step.
    const desks = await finds({
      tokenType: "role-based",
      roleId: await roleId(DESK),
    });
    expect(desks.assigned).toEqual(["desks"]);
    expect(desks.waiting).toEqual([]);
    // And Bob himself, signed in, finds his own and his desk's.
    const { areas } = await learns(BOB, { _assignedToMe: true });
    expect(areas).toEqual([
      ["bobs", 1],
      ["desks", 1],
    ]);
  });

  it("answers the release key to whoever may read releases, whatever else they may", async () => {
    const statusFor = async (name: string, permissions: string[]) => {
      const { key } = await keyHolding(t, permissions, {
        email: `${name}@example.com`,
        name,
      });
      const { status, json } = await rest(
        key,
        "GET",
        ["collections", POSTS, "entries"],
        undefined,
        `where=${encodeURIComponent(JSON.stringify({ _inRelease: true }))}`
      );
      return status === 200
        ? status
        : (json.error as { data: { errors: unknown } }).data.errors;
    };
    const refused = [unknownFieldProblem("where._inRelease", "_inRelease")];
    const read = `read-${POSTS}`;
    expect(await statusFor("both", [read, "read-content-releases"])).toBe(200);
    expect(await statusFor("reads", [read])).toEqual(refused);
    expect(await statusFor("works", [read, `update-${POSTS}`])).toEqual(
      refused
    );
  });
});

const GUIDES = "unpubfilter_guides";
const HOME = "unpubfilter_home";

describeEachDialect("a language's unpublished work", dialect => {
  let guide: string;
  const caller = (id: string) => ({ overrideAccess: false, user: { id } });
  const [ONLY_READS, UPDATES] = ["language-reader", "language-editor"] as const;

  beforeAll(async () => {
    const translated = {
      status: true,
      localized: true,
      versions: { drafts: true },
      access: { read: () => true, update: () => true },
      fields: [text({ name: "title", localized: true })],
    };
    t = await createTestNextly({
      dialect,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      collections: [defineCollection({ slug: GUIDES, ...translated } as never)],
      singles: [defineSingle({ slug: HOME, ...translated } as never)],
    });
    for (const id of [ONLY_READS, UPDATES]) {
      await userWhoMay(t, id, "read", [GUIDES, HOME]);
    }
    await grantTo(t, UPDATES, "update", [GUIDES, HOME]);

    const live = (title: string) => ({ title, status: "published" });
    const { item } = (await t.nextly.create({
      collection: GUIDES,
      locale: "en",
      overrideAccess: true,
      data: live("one"),
    } as never)) as unknown as { item: { id: string } };
    guide = item.id;
    const save = async (locale: string, data: Doc) => {
      const args = {
        locale,
        overrideAccess: true,
        data: { ...data, _overwrite: true },
      };
      await t.nextly.updateSingle({ slug: HOME, ...args } as never);
      await t.nextly.update({
        collection: GUIDES,
        id: guide,
        ...args,
      } as never);
    };
    await save("en", live("one"));
    await save("de", live("eins"));
    // A second later, whatever the clock's resolution: the German is behind it.
    await new Promise(resolve => setTimeout(resolve, 1100));
    await save("en", live("two"));
    // Held beside the live English.
    await save("en", { title: "three" });
  }, 180_000);
  afterAll(async () => {
    await t?.destroy();
    resetHookRegistry();
  });

  type Languages = Record<
    string,
    { translated?: boolean; pendingChange?: boolean; stale?: boolean }
  >;
  const worked = (document: unknown) => {
    const { en, de } = (document as { _translations: Languages })._translations;
    return {
      translated: de?.translated,
      pending: en?.pendingChange === true,
      outOfDate: de?.stale === true,
    };
  };

  it.each([
    [ONLY_READS, false],
    [UPDATES, true],
  ])("in a Single's and an entry's overview: %s: %s", async (id, told) => {
    const singles = t.getService("singleEntryService") as SingleEntryService;
    const single = await singles.get(HOME, {
      locale: "en",
      status: "all",
      translationStatus: true,
      ...caller(id),
    } as never);
    const rows = await rowsWithLanguages(GUIDES, {
      locale: "en",
      ...caller(id),
    });
    const answer = { translated: true, pending: told, outOfDate: told };

    expect(worked(single.data)).toEqual(answer);
    expect(rows.map(worked)).toEqual([answer]);
  });

  it("finds what is out of date for whoever is told of it, and the rest for every reader", async () => {
    const found = async (id: string, state: string) => {
      const args = {
        collection: GUIDES,
        status: "all",
        where: { _translated: { locale: "de", state } },
        ...caller(id),
      };
      const { items } = await t.nextly.find(args as never);
      const { total } = await t.nextly.count(args as never);
      return [items.map(item => (item as Doc).id), total];
    };
    for (const id of [ONLY_READS, UPDATES]) {
      expect(await found(id, "translated")).toEqual([[guide], 1]);
      expect(await found(id, "missing")).toEqual([[], 0]);
    }
    expect(await found(ONLY_READS, "stale")).toEqual([[], 0]);
    expect(await found(UPDATES, "stale")).toEqual([[guide], 1]);
  });
});

const ARTICLES = "unpubfilter_articles";
const ELSEWHERE = "unpubfilter_elsewhere";

/** People by what they hold on ARTICLES, and whether they are told of its unpublished work. */
const PEOPLE = {
  "an own role that only reads": false,
  "an own role that updates another collection": false,
  "an own role that inherits Viewer and only reads": false,
  "an own role that updates": true,
  "an own role that signs off and does not update": true,
  "an own role that inherits Editor": true,
  "a role a plugin bases on Viewer": false,
  "a role a plugin bases on Editor": true,
  "a role a plugin bases on Editor, less all but reading": false,
  "an own role under a preset's slug that only reads": false,
  "Viewer itself": true,
  "a super-admin": true,
} as const;
type Person = keyof typeof PEOPLE;

describeEachDialect("being told of unpublished work", dialect => {
  let worked: string;
  const userIds = new Map<Person, string>();

  /** The stored role under `slug`. */
  async function roleNamed(slug: string) {
    const { items } = await t.nextly.roles.find({ limit: 100 } as never);
    const role = (
      items as unknown as { id: string; slug: string; isSystem: boolean }[]
    ).find(each => each.slug === slug);
    if (!role) throw new Error(`no ${slug} role`);
    return role;
  }

  /** The id of the role Nextly comes with, holding `actions` on ARTICLES. */
  async function builtIn(slug: string, actions: string[]): Promise<string> {
    const role = await roleNamed(slug);
    const { items: permissions } = await t.nextly.permissions.find({
      limit: 1000,
    } as never);
    const { rolePermissions } = getDialectTables(dialect) as unknown as {
      rolePermissions: { roleId: unknown; permissionId: unknown };
    };
    const db = t.adapter.getDrizzle() as unknown as {
      insert(table: unknown): { values(row: unknown): Promise<unknown> };
    };
    const held = await t.adapter.select<{ permissionId: string }>(
      "role_permissions",
      { where: { and: [{ column: "roleId", op: "=", value: role.id }] } }
    );
    for (const action of actions) {
      const permission = (
        permissions as unknown as { id: string; slug: string }[]
      ).find(each => each.slug === `${action}-${ARTICLES}`);
      if (!permission) throw new Error(`no ${action}-${ARTICLES}`);
      if (held.some(each => each.permissionId === permission.id)) continue;
      await db.insert(rolePermissions).values({
        id: randomUUID(),
        roleId: role.id,
        permissionId: permission.id,
        createdAt: new Date(),
      });
    }
    return role.id;
  }

  /** Gives `userId` the role `roleId`, as an assignment is stored. */
  async function give(userId: string, roleId: string): Promise<void> {
    const { userRoles } = getDialectTables(dialect) as unknown as {
      userRoles: unknown;
    };
    const db = t.adapter.getDrizzle() as unknown as {
      insert(table: unknown): { values(row: unknown): Promise<unknown> };
    };
    await db.insert(userRoles).values({
      id: randomUUID(),
      userId,
      roleId,
      createdAt: new Date(),
    });
  }

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      collections: [ARTICLES, ELSEWHERE].map(slug =>
        defineCollection({
          slug,
          status: true,
          localized: true,
          versions: { drafts: true },
          workflow: signOffDesk,
          access: { read: () => true, update: () => true },
          fields: [text({ name: "title" })],
        } as never)
      ),
    });
    await seedLiveAuthor(t);

    const inheriting = async (slug: string, childRoleId: string) => {
      const { item } = (await t.nextly.roles.create({
        data: {
          name: slug,
          slug,
          childRoleIds: [childRoleId],
          // A role that inherits one other holds a permission of its own.
          permissionIds: [await readPermission()],
        },
      } as never)) as unknown as { item: { id: string } };
      return item.id;
    };
    const viewer = await builtIn("viewer", ["read"]);
    const editor = await builtIn("editor", ["read", "update"]);
    for (const [n, person] of (Object.keys(PEOPLE) as Person[]).entries()) {
      const id = `told-${n}`;
      userIds.set(person, id);
      if (person === "a super-admin") {
        await superAdminUser(t, id);
        continue;
      }
      // Read elsewhere alone, so the account is there with nothing here yet.
      await userWhoMay(t, id, "read", [ELSEWHERE]);
    }
    const idOf = (person: Person) => userIds.get(person) as string;
    for (const [person, action] of [
      ["an own role that updates", "update"],
      ["an own role that signs off and does not update", "sign-off"],
    ] as const) {
      await grantTo(t, idOf(person), "publish", [ELSEWHERE]);
      await grantTo(t, idOf(person), action, [ARTICLES]);
      await reads(idOf(person));
    }
    await reads(idOf("an own role that only reads"));
    await reads(idOf("an own role that updates another collection"));
    await grantTo(
      t,
      idOf("an own role that updates another collection"),
      "update",
      [ELSEWHERE]
    );
    await give(
      idOf("an own role that inherits Viewer and only reads"),
      await inheriting("customers", viewer)
    );
    await give(
      idOf("an own role that inherits Editor"),
      await inheriting("desk", editor)
    );
    await give(idOf("Viewer itself"), viewer);

    // Made as a start makes them, after the presets they are based on.
    const based = (
      slug: string,
      basedOn: "viewer" | "editor",
      less = false
    ) => ({
      slug,
      name: slug,
      level: 20,
      owner: "@test/shop",
      basedOn,
      permissionSlugs: less ? [`read-${ARTICLES}`] : [],
      ...(less ? { without: [{ resource: ARTICLES }] } : {}),
    });
    await seedPluginRoles(
      t.adapter,
      [
        based("shop-customer", "viewer"),
        based("shop-editor", "editor"),
        based("shop-reader", "editor", true),
      ],
      consoleLogger
    );
    for (const [person, slug] of [
      ["a role a plugin bases on Viewer", "shop-customer"],
      ["a role a plugin bases on Editor", "shop-editor"],
      ["a role a plugin bases on Editor, less all but reading", "shop-reader"],
    ] as const) {
      const made = await roleNamed(slug);
      // Built in as a preset is, so only its slug tells it from one.
      expect(made.isSystem).toBe(true);
      await give(idOf(person), made.id);
    }
    // A site may have made its own before the preset was there: the preset steps aside here.
    await t.adapter.update(
      "roles",
      { name: "Author aside", slug: "author-aside" },
      { and: [{ column: "slug", op: "=", value: "author" }] }
    );
    await reads(
      idOf("an own role under a preset's slug that only reads"),
      "author"
    );
    expect((await roleNamed("author")).isSystem).toBe(false);

    const { item } = (await t.nextly.create({
      collection: ARTICLES,
      locale: "en",
      overrideAccess: true,
      data: { title: "live", ...publishedPastReview({ status: "published" }) },
    } as never)) as unknown as { item: { id: string } };
    worked = item.id;
    await t.nextly.update({
      collection: ARTICLES,
      id: worked,
      locale: "en",
      overrideAccess: true,
      data: { title: "waiting", _overwrite: true },
    } as never);
    await seedState(t, partOf(ARTICLES, worked, "en"), "legal", {
      definitionHash: workflowDefinitionHash(signOffDesk),
    });
  }, 180_000);
  afterAll(async () => {
    await t?.destroy();
    resetHookRegistry();
  });

  /** The id of the permission to read ARTICLES. */
  async function readPermission(): Promise<string> {
    const { items } = await t.nextly.permissions.find({ limit: 1000 } as never);
    const permission = (
      items as unknown as { id: string; slug: string }[]
    ).find(each => each.slug === `read-${ARTICLES}`);
    if (!permission) throw new Error(`no read-${ARTICLES}`);
    return permission.id;
  }

  /** A read of its own role on ARTICLES, beside whatever else they hold. */
  async function reads(
    userId: string,
    slug = `reads-${userId}`
  ): Promise<void> {
    const { item } = (await t.nextly.roles.create({
      data: {
        name: `Reads ${userId}`,
        slug,
        permissionIds: [await readPermission()],
      },
    } as never)) as unknown as { item: { id: string } };
    await give(userId, item.id);
  }

  /** What one asker learns: by a filter, by a row, and by the document's review state. */
  const told = (row: Doc | undefined, picked: unknown, review: Doc) => ({
    filter: picked,
    row: row !== undefined && "_review" in row,
    pending:
      (row?._translations as { en?: { pendingChange?: boolean } } | undefined)
        ?.en?.pendingChange === true,
    review: review.workflow !== null,
  });
  const answer = (yes: boolean) => ({
    filter: yes ? [worked] : "FILTER_UNKNOWN_FIELD",
    row: yes,
    pending: yes,
    review: yes,
  });

  it.each(Object.entries(PEOPLE) as [Person, boolean][])(
    "%s: %s",
    async (person, yes) => {
      const caller = {
        overrideAccess: false,
        user: { id: userIds.get(person) },
      };
      const list = (more: Doc) =>
        t.nextly.find({ collection: ARTICLES, ...caller, ...more } as never);
      // They may read the collection, whatever they are told of it.
      const rows = await rowsWithLanguages(ARTICLES, {
        reviewState: true,
        ...caller,
      });
      expect(rows).toHaveLength(1);
      const picked = await list({ where: { _pendingChange: true } }).then(
        found => found.items.map(item => (item as Doc).id),
        (error: NextlyError) =>
          (error.publicData as { errors: { code: string }[] }).errors[0]?.code
      );
      const review = await t.nextly.workflows.reviewState({
        document: { collection: ARTICLES, id: worked },
        ...caller,
      } as never);
      expect(told(rows[0], picked, review as never)).toEqual(answer(yes));
    }
  );

  it("lets nobody take a preset's slug, or give a preset another", async () => {
    const own = await roleNamed("customers");
    const viewer = await roleNamed("viewer");
    const refusal = (call: Promise<unknown>) =>
      call.then(
        () => "taken",
        (error: NextlyError) => error.code
      );

    expect({
      made: await refusal(
        t.nextly.roles.create({
          data: {
            name: "Mine",
            slug: "viewer",
            childRoleIds: [own.id, viewer.id],
          },
        } as never)
      ),
      renamed: await refusal(
        t.nextly.roles.update({ id: own.id, data: { slug: "viewer" } } as never)
      ),
      moved: await refusal(
        t.nextly.roles.update({
          id: viewer.id,
          data: { slug: "watcher" },
        } as never)
      ),
    }).toEqual({ made: "DUPLICATE", renamed: "DUPLICATE", moved: "FORBIDDEN" });
    expect((await roleNamed("viewer")).id).toBe(viewer.id);
  });

  it.each([
    [["read"], false],
    [["read", "update"], true],
  ] as const)("an API key that may %s: %s", async (actions, yes) => {
    const name = actions.join("-");
    const { key } = await keyHolding(
      t,
      actions.map(action => `${action}-${ARTICLES}`),
      { email: `key-${name}@example.com`, name: `Key ${name}` }
    );
    const get = (path: string[], query: string) =>
      rest(key, "GET", path, undefined, query);
    const entries = ["collections", ARTICLES, "entries"];
    const listed = await get(
      entries,
      "status=all&reviewState=true&translation-status=1"
    );
    expect(listed.status).toBe(200);
    const filtered = await get(
      entries,
      `where=${encodeURIComponent(JSON.stringify({ _pendingChange: true }))}`
    );
    const picked =
      filtered.status === 200
        ? (filtered.json.items as Doc[]).map(item => item.id)
        : (filtered.json.error as { data: { errors: { code: string }[] } }).data
            .errors[0]?.code;
    const review = await get(
      ["workflows", "review-state"],
      `collection=${ARTICLES}&id=${worked}`
    );
    expect(review.status).toBe(200);
    expect(
      told((listed.json.items as Doc[])[0], picked, review.json as never)
    ).toEqual(answer(yes));
  });
});
