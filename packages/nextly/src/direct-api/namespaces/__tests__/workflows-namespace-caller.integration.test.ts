/**
 * `nextly.workflows.*` judges a checked call's reads as the user the call names, whole: the same
 * user `nextly.find` is judged as, with every property a read hook may decide on.
 *
 * The permission checks ask a trimmed caller (an id, a method, roles), and that caller has no
 * claims, name or email. Were the read checks asked as it too, a hook that refuses whoever holds a
 * property would admit a caller `nextly.find` refuses, and a hook that admits only whoever holds
 * one would refuse a caller `nextly.find` admits. So each operation is asked here, for each caller,
 * the question `nextly.find` answers first: one answer through either.
 *
 * A call made for an API key is still judged by the key's own scope, never its owner's.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { apiKeyScope } from "../../../auth/authenticated-scope";
import type { AuthenticatedScope } from "../../../auth/authenticated-scope";
import { defineCollection, text } from "../../../config";
import { workflowDefinitionHash } from "../../../domains/workflows/hash";
import {
  bootSteps,
  entry,
  partOf,
  person,
  seedState,
  stateOf,
  versionOf,
} from "../../../domains/workflows/__tests__/helpers/step-harness";
import { editorial } from "../../../domains/workflows/__tests__/helpers/step-workflows";
import { NextlyError } from "../../../errors";
import {
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { permissionSlug } from "../../../schemas/_zod/rbac";

const READER = "wfc-reader";
const HASH = workflowDefinitionHash(editorial);

/** Read by every caller but a suspended one: a caller whose plan is not known is read. */
const PLANNED = "wfc_planned";
/** Read only by a caller whose tenant claim is `acme`. */
const TENANTED = "wfc_tenanted";

const drafts = { status: true, versions: { drafts: true } } as const;

/**
 * A read hook refusing a caller by a property they may lack. A collection's own `access.read` rule
 * is handed the caller's id alone on every door, so only a read hook can decide on such a
 * property, and it is handed the user the call names.
 */
function refusing(test: (user: Record<string, unknown>) => boolean) {
  return ({ user, data }: { user?: unknown; data?: unknown }) => {
    // Trusted code names no user, and reads every document.
    if (user !== undefined && user !== null && test(user as never)) {
      throw NextlyError.forbidden({
        logContext: { reason: "test-read-hook-refused" },
      });
    }
    return data;
  };
}

const planned = defineCollection({
  slug: PLANNED,
  ...drafts,
  workflow: editorial,
  hooks: { beforeRead: [refusing(user => user.plan === "suspended")] },
  fields: [text({ name: "title" })],
});

const tenanted = defineCollection({
  slug: TENANTED,
  ...drafts,
  workflow: editorial,
  hooks: { beforeRead: [refusing(user => user.tenant !== "acme")] },
  fields: [text({ name: "title" })],
});

/** Read by every caller but one at a `blocked.test` address or named Mallory. */
const ADDRESSED = "wfc_addressed";
const addressed = defineCollection({
  slug: ADDRESSED,
  ...drafts,
  workflow: editorial,
  hooks: {
    beforeRead: [
      refusing(
        user =>
          String(user.email ?? "").endsWith("@blocked.test") ||
          user.name === "Mallory"
      ),
    ],
  },
  fields: [text({ name: "title" })],
});

/** Read by every caller; its read hook keeps each user it is handed, so two calls compare. */
const ROLED = "wfc_roled";
const handed: unknown[] = [];
const roled = defineCollection({
  slug: ROLED,
  ...drafts,
  workflow: editorial,
  hooks: {
    beforeRead: [
      ({ user, data }: { user?: unknown; data?: unknown }) => {
        if (user !== undefined && user !== null) {
          handed.push(JSON.parse(JSON.stringify(user)));
        }
        return data;
      },
    ],
  },
  fields: [text({ name: "title" })],
});

/** Each distinct user `wfc_roled`'s read hook is handed while `call` runs, refused or not. */
async function handedDuring(call: () => Promise<unknown>): Promise<unknown[]> {
  handed.length = 0;
  await answerOf(async () => {
    await call();
    return true;
  });
  const distinct = new Map(handed.map(user => [JSON.stringify(user), user]));
  return [...distinct.values()];
}

type Answer = "admitted" | "refused";
type CallUser = { id: string } & Record<string, unknown>;

/** A checked call for `user`, made for an API key holding `scope` where one is given. */
interface Caller {
  user: CallUser;
  scope?: AuthenticatedScope;
}

const callArgs = ({ user, scope }: Caller): Record<string, unknown> => ({
  overrideAccess: false,
  user,
  ...(scope === undefined ? {} : { actor: scope, apiKeyId: "key-1" }),
});

/** Whether `call` admits its caller: a refusal, not found or forbidden, is `refused`. */
async function answerOf(call: () => Promise<boolean>): Promise<Answer> {
  try {
    return (await call()) ? "admitted" : "refused";
  } catch (error) {
    if (NextlyError.isNotFound(error) || NextlyError.isForbidden(error)) {
      return "refused";
    }
    throw error;
  }
}

/** The answer `nextly.find` gives `caller` for the document `id` of `slug`. */
function findAnswer(
  t: TestNextly,
  slug: string,
  id: string,
  caller: Caller
): Promise<Answer> {
  return answerOf(async () => {
    const found = (await t.nextly.find({
      collection: slug as never,
      where: { id: { equals: id } },
      status: "all",
      ...callArgs(caller),
    } as never)) as { items: { id?: unknown }[] };
    return found.items.some(item => item.id === id);
  });
}

/** The one step a caller who just read a document's shared part sends: Send, out of Writing. */
async function sendSeen(t: TestNextly, slug: string, id: string) {
  return {
    document: { collection: slug, id },
    parts: [null],
    seen: [
      { part: null, revision: 0, version: await versionOf(t, slug, id, null) },
    ],
  };
}

/** Assigns the document's shared part to the reader, from where it stands now. */
const assignment = (slug: string, id: string) => ({
  document: { collection: slug, id },
  part: null,
  revision: 0,
  assignee: { kind: "user" as const, id: READER },
});

/** Each operation, asked whether it admits `caller` to a document of `slug` of its own. */
const OPERATIONS: Record<
  string,
  (t: TestNextly, slug: string, caller: Caller) => Promise<Answer>
> = {
  async reviewState(t, slug, caller) {
    const id = await entry(t, slug);
    return answerOf(async () => {
      await t.nextly.workflows.reviewState({
        ...callArgs(caller),
        document: { collection: slug, id },
      } as never);
      return true;
    });
  },
  async takeStep(t, slug, caller) {
    const id = await entry(t, slug);
    const answer = await answerOf(async () => {
      await t.nextly.workflows.takeStep({
        ...callArgs(caller),
        ...(await sendSeen(t, slug, id)),
        step: "send",
      } as never);
      return true;
    });
    // A refused step moves nothing.
    const stage = (await stateOf(t, partOf(slug, id, null)))?.stage;
    expect(stage).toBe(answer === "admitted" ? "legal" : undefined);
    return answer;
  },
  async assign(t, slug, caller) {
    const id = await entry(t, slug);
    return answerOf(async () => {
      await t.nextly.workflows.assign({
        ...callArgs(caller),
        assignments: [assignment(slug, id)],
      } as never);
      return true;
    });
  },
  async stepMany(t, slug, caller) {
    const id = await entry(t, slug);
    return answerOf(async () => {
      const answer = await t.nextly.workflows.stepMany({
        ...callArgs(caller),
        step: "send",
        documents: [await sendSeen(t, slug, id)],
      } as never);
      return answer.moved.some(each => each.document.entryId === id);
    });
  },
  async assignMany(t, slug, caller) {
    const id = await entry(t, slug);
    return answerOf(async () => {
      const answer = await t.nextly.workflows.assignMany({
        ...callArgs(caller),
        assignments: [assignment(slug, id)],
      } as never);
      return answer.assigned.some(each => each.entryId === id);
    });
  },
  async waiting(t, slug, caller) {
    const id = await entry(t, slug);
    await seedState(t, partOf(slug, id, null), "writing", {
      definitionHash: HASH,
      assignee: { kind: "user", id: READER },
    });
    return answerOf(async () => {
      const answer = await t.nextly.workflows.waiting({
        ...callArgs(caller),
        limit: 100,
      } as never);
      return answer.items.some(item => item.document.entryId === id);
    });
  },
};

/** The same person, named with the properties a read rule or hook decides on. */
const CALLERS: { name: string; slug: string; user: CallUser }[] = [
  { name: "a caller with no plan", slug: PLANNED, user: { id: READER } },
  {
    name: "a suspended caller",
    slug: PLANNED,
    user: { id: READER, plan: "suspended" },
  },
  {
    name: "a caller whose tenant claim is admitted",
    slug: TENANTED,
    user: { id: READER, tenant: "acme" },
  },
  {
    name: "a caller whose tenant claim is not",
    slug: TENANTED,
    user: { id: READER, tenant: "rival" },
  },
  {
    name: "a caller at an open address",
    slug: ADDRESSED,
    user: { id: READER, email: "reader@open.test", name: "Reader" },
  },
  {
    name: "a caller at a blocked address",
    slug: ADDRESSED,
    user: { id: READER, email: "reader@blocked.test", name: "Reader" },
  },
  {
    name: "a caller named Mallory",
    slug: ADDRESSED,
    user: { id: READER, email: "reader@open.test", name: "Mallory" },
  },
];

/** What `nextly.find` must answer each caller, so a case cannot pass on a probe that broke. */
const EXPECTED: Record<string, Answer> = {
  "a caller with no plan": "admitted",
  "a suspended caller": "refused",
  "a caller whose tenant claim is admitted": "admitted",
  "a caller whose tenant claim is not": "refused",
  "a caller at an open address": "admitted",
  "a caller at a blocked address": "refused",
  "a caller named Mallory": "refused",
};

describe.each(getConfiguredTestDialects())(
  "nextly.workflows judges reads as the call's whole user (%s)",
  dialect => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await bootSteps(dialect, undefined, {
        collections: [planned, tenanted, addressed, roled],
      });
      await person(t, READER, [
        ["read", PLANNED],
        ["update", PLANNED],
        ["read", TENANTED],
        ["update", TENANTED],
        ["read", ADDRESSED],
        ["update", ADDRESSED],
        ["read", ROLED],
        ["update", ROLED],
      ]);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    describe.each(Object.keys(OPERATIONS))("%s", operation => {
      it.each(CALLERS)(
        "answers $name as nextly.find does",
        async ({ name, slug, user }) => {
          const probe = await entry(t, slug);
          const found = await findAnswer(t, slug, probe, { user });
          expect(found).toBe(EXPECTED[name]);

          const answered = await OPERATIONS[operation](t, slug, { user });

          expect(answered).toBe(found);
        }
      );
    });

    describe("a call made for an API key", () => {
      const keyHolding = (actions: readonly string[]) =>
        apiKeyScope(
          actions.map(action => ({
            slug: permissionSlug(action, PLANNED),
            action,
            resource: PLANNED,
          }))
        );

      it("is judged by the key's own scope, never its owner's", async () => {
        // The owner may read and edit; the key may only edit.
        const narrow: Caller = {
          user: { id: READER },
          scope: keyHolding(["update"]),
        };
        const probe = await entry(t, PLANNED);
        expect(await findAnswer(t, PLANNED, probe, { user: narrow.user })).toBe(
          "admitted"
        );
        expect(await findAnswer(t, PLANNED, probe, narrow)).toBe("refused");

        expect(await OPERATIONS.reviewState(t, PLANNED, narrow)).toBe(
          "refused"
        );
        expect(await OPERATIONS.takeStep(t, PLANNED, narrow)).toBe("refused");
      });

      it("is read with the call's whole user beside the key's scope", async () => {
        const scope = keyHolding(["read", "update"]);
        const open: Caller = { user: { id: READER }, scope };
        const suspended: Caller = {
          user: { id: READER, plan: "suspended" },
          scope,
        };
        const probe = await entry(t, PLANNED);
        expect(await findAnswer(t, PLANNED, probe, open)).toBe("admitted");
        expect(await findAnswer(t, PLANNED, probe, suspended)).toBe("refused");

        expect(await OPERATIONS.reviewState(t, PLANNED, open)).toBe("admitted");
        expect(await OPERATIONS.reviewState(t, PLANNED, suspended)).toBe(
          "refused"
        );
      });
    });

    describe("definitionOf", () => {
      const definitionOf = (args: Record<string, unknown>) =>
        t.nextly.workflows.definitionOf(args as never);
      const reader = { overrideAccess: false, user: { id: READER } };

      it("answers the stages and steps of the workflow attached, for its reader and for trusted code", async () => {
        const read = await definitionOf({ ...reader, collection: PLANNED });
        expect(read.workflow?.slug).toBe(editorial.slug);
        expect(read.workflow?.stages.map(stage => stage.name)).toEqual(
          editorial.stages.map(stage => stage.name)
        );
        expect(
          await definitionOf({ overrideAccess: true, collection: PLANNED })
        ).toEqual(read);
      });

      it("answers one who may not read the collection as it answers a name nothing has", async () => {
        const stranger = { overrideAccess: false, user: { id: "nobody" } };
        const refusal = async (collection: string) => {
          try {
            await definitionOf({ ...stranger, collection });
          } catch (error) {
            if (NextlyError.is(error)) {
              return { code: error.code, message: error.publicMessage };
            }
            throw error;
          }
          return "answered";
        };
        const unreadable = await refusal(PLANNED);
        expect(unreadable).toMatchObject({ code: "NOT_FOUND" });
        expect(await refusal("wfc_nothing")).toEqual(unreadable);
      });

      it("refuses a call naming both a collection and a Single", async () => {
        await expect(
          definitionOf({ ...reader, collection: PLANNED, single: "home" })
        ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      });
    });

    describe("the user a read hook is handed", () => {
      /** A key scope holding `actions` on `wfc_roled`, naming its own role list. */
      const roledKey = (actions: readonly string[]) =>
        apiKeyScope(
          actions.map(action => ({
            slug: permissionSlug(action, ROLED),
            action,
            resource: ROLED,
          })),
          ["named-by-the-key"]
        );

      /** The read `nextly.find` makes of document `id` for `caller`, and the workflow call's. */
      const reads = (caller: Caller, id: string) => ({
        find: () =>
          t.nextly.find({
            collection: ROLED as never,
            where: { id: { equals: id } },
            status: "all",
            ...callArgs(caller),
          } as never),
        reviewState: () =>
          t.nextly.workflows.reviewState({
            ...callArgs(caller),
            document: { collection: ROLED, id },
          } as never),
      });

      it("carries the roles a call names, as nextly.find hands them", async () => {
        // Beside the reader's own role, one the stored roles do not hold: a user read back from
        // storage would carry the first alone.
        const caller: Caller = {
          user: {
            id: READER,
            roles: [`holds-${READER}`, "named-by-the-call"],
          },
        };
        const id = await entry(t, ROLED);
        const call = reads(caller, id);

        const byFind = await handedDuring(call.find);
        const byWorkflow = await handedDuring(call.reviewState);

        expect(byFind).toEqual([caller.user]);
        expect(byWorkflow).toEqual(byFind);
      });

      it("carries a key call's user, its roles and not the key's, as nextly.find hands them", async () => {
        const caller: Caller = {
          user: { id: READER, roles: [`holds-${READER}`] },
          scope: roledKey(["read", "update"]),
        };
        const id = await entry(t, ROLED);
        const call = reads(caller, id);

        const byFind = await handedDuring(call.find);
        const byWorkflow = await handedDuring(call.reviewState);

        expect(byFind).toEqual([caller.user]);
        expect(byWorkflow).toEqual(byFind);
      });

      it("still refuses a key what its own scope cannot read, though its owner's roles could", async () => {
        const owner: Caller = {
          user: { id: READER, roles: [`holds-${READER}`] },
        };
        const key: Caller = { ...owner, scope: roledKey(["update"]) };
        const id = await entry(t, ROLED);

        expect(await findAnswer(t, ROLED, id, owner)).toBe("admitted");
        expect(await findAnswer(t, ROLED, id, key)).toBe("refused");
        expect(await OPERATIONS.reviewState(t, ROLED, owner)).toBe("admitted");
        expect(await OPERATIONS.reviewState(t, ROLED, key)).toBe("refused");
        expect(await OPERATIONS.takeStep(t, ROLED, key)).toBe("refused");
      });
    });
  }
);
