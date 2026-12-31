/**
 * A collection list's `_waitingForMe` filter keeps the documents with a part waiting for the
 * reader, by the waiting list's own read (what waits for whom, and what the reader may read), so
 * the list and the "Waiting for my review" view cannot disagree. The list and its count agree.
 * An API key is judged by its own scope: a key scoped to one of its owner's roles keeps only that
 * role's work, never the owner's other roles' or the owner's own, and a scope that names no key
 * keeps nothing. A collection no workflow holds keeps nothing. The filter needs only which
 * documents wait, so it reads no part's last move, which the waiting list's own page still names.
 * On every configured dialect.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import { statementsOf } from "../../../database/__tests__/integration/helpers/count-statements";

import { apiKeyScope } from "../../../auth/authenticated-scope";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { defineCollection, text } from "../../../config";
import {
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { permissionSlug } from "../../../schemas/_zod/rbac";
import type { ApiKeyService } from "../../auth/services/api-key-service";
import { workflowDefinitionHash } from "../hash";
import { entityOf } from "../implicit-stage";
import { takeWorkflowStep } from "../steps";

import {
  bootSteps,
  entry,
  giveRole,
  partOf,
  person,
  role,
  seedState,
  seedStates,
} from "./helpers/step-harness";
import { editorial } from "./helpers/step-workflows";

// Written for per-language storage, as every installation runs it (`storage-layout`).
perLanguageStorageSuite();

const HASH = workflowDefinitionHash(editorial);
const WAITING = { _waitingForMe: true };

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

/** A collection no workflow holds. */
const ledgers = defineCollection({
  slug: "ledgers",
  fields: [text({ name: "title" })],
});

/** The ids a Direct API list keeps under `where` for the person `userId`, and its count. */
async function listedFor(
  app: TestNextly,
  collection: string,
  userId: string,
  where: Record<string, unknown>,
  scope?: ReturnType<typeof apiKeyScope>
): Promise<{ ids: string[]; total: number }> {
  const read = {
    collection,
    where,
    status: "all",
    overrideAccess: false,
    user: { id: userId },
    ...(scope === undefined ? {} : { actor: scope }),
  } as never;
  const listed = await app.nextly.find(read);
  const counted = (await app.nextly.count(read)) as { total: number };
  return {
    ids: listed.items.map(item => String(item.id)).sort(),
    total: counted.total,
  };
}

/** The ids a REST list of `collection` keeps under `where` for a key scoped to `roleId`. */
async function listedForKey(
  app: TestNextly,
  collection: string,
  key: { owner: string; roleId: string },
  where: Record<string, unknown>
): Promise<{ ids: string[]; total: number }> {
  const keys = app.getService("apiKeyService") as unknown as ApiKeyService;
  const { key: token } = await keys.createApiKey(key.owner, {
    name: `key of ${key.owner}`,
    tokenType: "role-based",
    roleId: key.roleId,
    expiresIn: "unlimited",
  });
  const path = ["collections", collection, "entries"];
  const response = await createDynamicHandlers().GET(
    new Request(
      `http://localhost/api/${path.join("/")}?status=all&where=${encodeURIComponent(JSON.stringify(where))}`,
      {
        headers: {
          authorization: `Bearer ${token}`,
          origin: "http://localhost",
        },
      }
    ),
    { params: Promise.resolve({ params: path }) }
  );
  const json = (await response.json()) as {
    items?: { id: unknown }[];
    meta?: { total?: number };
    error?: unknown;
  };
  if (response.status >= 400) {
    throw new Error(`list refused: ${response.status} ${JSON.stringify(json)}`);
  }
  return {
    ids: (json.items ?? []).map(item => String(item.id)).sort(),
    total: Number(json.meta?.total),
  };
}

/**
 * The ids a REST list of `collection` keeps under `where` for the person `userId`, signed in as
 * the admin is: a session, whose request carries a scope of its own (a person's, not a key's).
 */
async function listedForSession(
  collection: string,
  userId: string,
  where: Record<string, unknown>
): Promise<{ ids: string[]; total: number }> {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: `${userId}@example.test`,
      name: userId,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  const path = ["collections", collection, "entries"];
  const response = await createDynamicHandlers().GET(
    new Request(
      `http://localhost/api/${path.join("/")}?status=all&where=${encodeURIComponent(JSON.stringify(where))}`,
      {
        headers: {
          cookie: `nextly_session=${token}`,
          origin: "http://localhost",
        },
      }
    ),
    { params: Promise.resolve({ params: path }) }
  );
  const json = (await response.json()) as {
    items?: { id: unknown }[];
    meta?: { total?: number };
  };
  if (response.status >= 400) {
    throw new Error(`list refused: ${response.status} ${JSON.stringify(json)}`);
  }
  return {
    ids: (json.items ?? []).map(item => String(item.id)).sort(),
    total: Number(json.meta?.total),
  };
}

describe.each(getConfiguredTestDialects())(
  "a list's waiting filter (%s)",
  dialect => {
    it("keeps the documents with a part waiting for the reader, and counts what it lists", async () => {
      t = await bootSteps(dialect, undefined, { collections: [ledgers] });
      await person(t, "sam", [
        ["read", "pages"],
        ["sign-off", "pages"],
        ["read", "ledgers"],
      ]);
      // Bob may clear legal checks too: work assigned to him waits for him, not for Sam.
      await person(t, "bob", [
        ["read", "pages"],
        ["sign-off", "pages"],
      ]);
      // Sam is on the legal desk too: work assigned to the desk is his as much as his own.
      const desk = await role(t, "legal-desk", [["sign-off", "pages"]]);
      await giveRole(t, "sam", desk);
      const unassigned = await entry(t, "pages");
      const toSam = await entry(t, "pages");
      const toDesk = await entry(t, "pages");
      const toBob = await entry(t, "pages");
      // In Writing, whose step needs an update Sam does not hold.
      const writing = await entry(t, "pages");
      for (const [id, stage, assignee] of [
        [unassigned, "legal", undefined],
        [toSam, "legal", { kind: "user" as const, id: "sam" }],
        [toDesk, "legal", { kind: "role" as const, id: desk }],
        [toBob, "legal", { kind: "user" as const, id: "bob" }],
        [writing, "writing", undefined],
      ] as const) {
        await seedState(t, partOf("pages", id, null), stage, {
          definitionHash: HASH,
          ...(assignee ? { assignee } : {}),
        });
      }

      expect(await listedFor(t, "pages", "sam", WAITING)).toEqual({
        ids: [unassigned, toSam, toDesk].sort(),
        total: 3,
      });
      expect(await listedFor(t, "pages", "bob", WAITING)).toEqual({
        ids: [unassigned, toBob].sort(),
        total: 2,
      });
      // Signed in as the admin is: a session's request carries a person's scope, and the list
      // keeps the same documents, and assigned-to-me those assigned to Sam by name or to his role.
      expect(await listedForSession("pages", "sam", WAITING)).toEqual({
        ids: [unassigned, toSam, toDesk].sort(),
        total: 3,
      });
      expect(
        await listedForSession("pages", "sam", { _assignedToMe: true })
      ).toEqual({ ids: [toSam, toDesk].sort(), total: 2 });
      // A collection no workflow holds has nothing waiting: nothing, and no refusal.
      expect(await listedFor(t, "ledgers", "sam", WAITING)).toEqual({
        ids: [],
        total: 0,
      });
    });

    it("reads no part's last move for the filter, while the waiting list's page names each", async () => {
      t = await bootSteps(dialect);
      await person(t, "sam", [
        ["read", "pages"],
        ["sign-off", "pages"],
      ]);
      // Each Page sent to Legal check by a step, so each part has a last move to read.
      const ids: string[] = [];
      for (let n = 0; n < 3; n += 1) {
        const id = await entry(t, "pages");
        // Seen as the document's own review read gives it, as a caller who just read it sends.
        const review = (await t.nextly.workflows.reviewState({
          document: { collection: "pages", id },
        })) as unknown as {
          parts: { part: string | null; revision: number; version: string }[];
        };
        const shared = review.parts.find(part => part.part === null);
        await takeWorkflowStep(t.adapter, {
          document: {
            scopeKind: "collection",
            scopeSlug: "pages",
            entryId: id,
          },
          step: "send",
          parts: [null],
          seen: [
            {
              part: null,
              revision: shared?.revision ?? 0,
              version: String(shared?.version),
            },
          ],
          caller: { kind: "system" },
        });
        ids.push(id);
      }
      const eventReads = (statements: readonly string[]) =>
        statements.filter(statement =>
          statement.includes("nextly_content_event")
        );

      let kept: { ids: string[]; total: number } = { ids: [], total: 0 };
      const filtered = await statementsOf(dialect, async () => {
        kept = await listedFor(t!, "pages", "sam", WAITING);
      });
      // The filter kept every waiting Page, and asked the content events nothing to do so.
      expect(kept).toEqual({ ids: [...ids].sort(), total: 3 });
      expect(eventReads(filtered), eventReads(filtered).join("\n")).toEqual([]);

      // The waiting list's own page reads them: each item names its last move.
      const { waitingPage } = await import("../../../api/workflows");
      let page: { items: { lastMove: unknown }[] } = { items: [] };
      const paged = await statementsOf(dialect, async () => {
        page = (await waitingPage(
          {
            user: { id: "sam" } as never,
            scope: undefined,
            caller: { kind: "user", userId: "sam" },
          },
          { page: 1, limit: 50 }
        )) as unknown as { items: { lastMove: unknown }[] };
      });
      expect(page.items).toHaveLength(3);
      for (const item of page.items) {
        expect(item.lastMove).toMatchObject({
          kind: "workflow-submit",
          to: "legal",
        });
      }
      expect(eventReads(paged)).toHaveLength(2);
    });

    it("marks the list's total a floor when there is more waiting than the filter reads", async () => {
      // 1,001 pages waiting for Sam: one more than the filter reads at most, so the list keeps the
      // documents it read and says that more may wait. One page is created; the rest are copies
      // of its row under new ids, written at once, so the case stays quick.
      t = await bootSteps(dialect);
      const app = t;
      await person(app, "sam", [
        ["read", "pages"],
        ["sign-off", "pages"],
      ]);
      const first = await entry(app, "pages");
      const entity = await entityOf({
        scopeKind: "collection",
        scopeSlug: "pages",
      });
      if (!entity) throw new Error("no pages in the registry");
      const row = await app.adapter.selectOne<Record<string, unknown>>(
        entity.tableName,
        { where: { and: [{ column: "id", op: "=", value: first }] } }
      );
      if (!row) throw new Error("no row for the first page");
      const ids = [first, ...Array.from({ length: 1000 }, () => randomUUID())];
      // In batches, each under SQLite's 999 bound values however many columns a row has.
      // Each under a slug of its own, which the table keeps unique.
      const copies = ids
        .slice(1)
        .map(id => ({ ...row, id, slug: `page-${id}` }));
      for (let at = 0; at < copies.length; at += 25) {
        await app.adapter.insertMany(
          entity.tableName,
          copies.slice(at, at + 25)
        );
      }
      // In batched inserts, as the rows above are: a thousand statements one by one is slow on a
      // busy database.
      await seedStates(
        app,
        ids.map(id => partOf("pages", id, null)),
        "legal",
        { definitionHash: HASH }
      );

      const listed = await app.nextly.find({
        collection: "pages",
        where: WAITING,
        status: "all",
        overrideAccess: false,
        user: { id: "sam" },
        limit: 5,
      } as never);
      expect(listed.items).toHaveLength(5);
      expect(listed.meta).toMatchObject({ totalCapped: true });
    });

    it("leaves out a part in a language the reader may not read, from the waiting list and its count alike", async () => {
      // Letters are read in every language but Spanish. A Spanish part waiting in Legal check is
      // not Sam's to see: neither the waiting list nor the list's filter names or counts it.
      t = await bootSteps(dialect);
      await person(t, "sam", [
        ["read", "letters"],
        ["sign-off", "letters"],
      ]);
      const spanishOnly = await entry(t, "letters");
      await seedState(t, partOf("letters", spanishOnly, "es"), "legal", {
        definitionHash: HASH,
      });
      const english = await entry(t, "letters");
      await seedState(t, partOf("letters", english, "en"), "legal", {
        definitionHash: HASH,
      });

      const waiting = (await t.nextly.workflows.waiting({
        overrideAccess: false,
        user: { id: "sam" },
        limit: 20,
      } as never)) as unknown as {
        items: { document: { entryId: string }; part: string | null }[];
        meta: { total: number };
      };
      expect(
        waiting.items.map(item => [item.document.entryId, item.part])
      ).toEqual([[english, "en"]]);
      expect(waiting.meta.total).toBe(1);

      expect(await listedFor(t, "letters", "sam", WAITING)).toEqual({
        ids: [english],
        total: 1,
      });
    });

    it("keeps for a key scoped to one role only that role's work, and nothing for a scope that names no key", async () => {
      t = await bootSteps(dialect);
      await person(t, "olga", []);
      const deskA = await role(t, "desk-a", [
        ["read", "pages"],
        ["update", "pages"],
      ]);
      const deskB = await role(t, "desk-b", [
        ["read", "pages"],
        ["update", "pages"],
      ]);
      await giveRole(t, "olga", deskA);
      await giveRole(t, "olga", deskB);
      const toA = await entry(t, "pages");
      const toB = await entry(t, "pages");
      const toOlga = await entry(t, "pages");
      for (const [id, assignee] of [
        [toA, { kind: "role" as const, id: deskA }],
        [toB, { kind: "role" as const, id: deskB }],
        [toOlga, { kind: "user" as const, id: "olga" }],
      ] as const) {
        await seedState(t, partOf("pages", id, null), "writing", {
          definitionHash: HASH,
          assignee,
        });
      }

      // The key acts as desk-a alone: not the owner's other role's work, nor the owner's own.
      expect(
        await listedForKey(
          t,
          "pages",
          { owner: "olga", roleId: deskA },
          WAITING
        )
      ).toEqual({ ids: [toA], total: 1 });
      // Olga herself, as a person, has all three waiting.
      expect(await listedFor(t, "pages", "olga", WAITING)).toEqual({
        ids: [toA, toB, toOlga].sort(),
        total: 3,
      });
      // A key's scope built by hand names no key: nothing, and no refusal.
      const handBuilt = apiKeyScope(
        [
          ["read", "pages"],
          ["update", "pages"],
        ].map(([action, resource]) => ({
          slug: permissionSlug(action, resource),
          action,
          resource,
        })),
        ["desk-a"]
      );
      expect(await listedFor(t, "pages", "olga", WAITING, handBuilt)).toEqual({
        ids: [],
        total: 0,
      });
    });
  }
);
