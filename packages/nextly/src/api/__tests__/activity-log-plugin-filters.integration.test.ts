/**
 * A plugin adds filters to the Activity log through `contributes.audit.filters`,
 * on every configured dialect: an AI-app plugin narrowing the log to one
 * connection or one app.
 *
 * - With the plugin, the filter choices list its filters, under their full
 *   names, with the choices it gives the reader; the read narrows by each, in
 *   the database, on the column it declared.
 * - Without it, no plugin filter is offered and the parameter does nothing.
 * - A removed plugin's row is found by the entry it names only where the reader
 *   may read that entry. Where nobody can check any more who may, an owner is
 *   shown the row without the entry's id, and a filter by the entry, which
 *   would tell it, doesn't find the row.
 * - A plugin declaring a filter on any column but the four that record who
 *   stood behind a row stops the app from starting, naming the plugin.
 *
 * @module api/__tests__/activity-log-plugin-filters.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../config";
import type { PluginDefinition } from "../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";

import {
  at,
  emptyTheLog,
  get,
  insertActivity,
  insertSecurity,
  walk,
} from "./activity-log-requests";

/** An AI-app plugin's filters: by connection (the credential) and by app. */
const AI_APPS = {
  name: "@acme/ai",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    audit: {
      kinds: [],
      filters: [
        {
          name: "connection",
          label: "Connection",
          column: "credentialId",
          choices: ({ userId }: { userId: string }) => [
            { value: "conn-1", label: `ChatGPT, connected by ${userId}` },
          ],
        },
        { name: "app", label: "AI app", column: "agentName" },
      ],
    },
  },
} as unknown as PluginDefinition;

/**
 * A page-building plugin's kinds: one naming a document in its facts, as the
 * page builder's code and CSS saves do; one declared the older way, listing
 * no facts; and one whose facts name no document, the control.
 */
const PAGES = {
  name: "@acme/pages",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    audit: {
      kinds: [
        {
          kind: "acme-pages.page-code-saved",
          metadataKeys: ["collection", "entryId", "field"],
        },
        { kind: "acme-pages.older" },
        { kind: "acme-pages.site-code-saved", metadataKeys: ["sha256"] },
      ],
    },
  },
} as unknown as PluginDefinition;

/** The same plugin, with a filter on a column no filter may match. */
const REACHING = {
  name: "@acme/reaching",
  version: "1.0.0",
  nextly: "*",
  contributes: {
    audit: {
      kinds: [],
      filters: [{ name: "person", label: "Person", column: "userId" }],
    },
  },
} as unknown as PluginDefinition;

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(
  dialect: TestDialect,
  plugins: PluginDefinition[],
  collections: Parameters<typeof defineCollection>[0][] = []
): Promise<{ t: TestNextly; owner: string }> {
  const t = await createTestNextly({
    dialect,
    seedPublic: true,
    plugins,
    collections: collections.map(collection => defineCollection(collection)),
  });
  current = t;
  const owner = await superAdminUser(t, "alp-owner");
  await emptyTheLog(t);
  // Three agent rows: two connections of one app, and another app.
  await insertActivity(
    t,
    [
      ["chatgpt-1", "ChatGPT", "conn-1"],
      ["chatgpt-2", "ChatGPT", "conn-2"],
      ["claude", "Claude", "conn-3"],
    ].map(([id, agent, credential], i) => ({
      id,
      createdAt: at(i),
      actorType: "user",
      userId: owner,
      agentName: agent,
      credentialId: credential,
      door: "chat-app",
      collection: "email-providers",
      subjectKind: "settings",
    }))
  );
  return { t, owner };
}

const idsOf = async (owner: string, search: Record<string, string>) =>
  (await walk(owner, search)).items.map(item => item.id).sort();

describe.each(getConfiguredTestDialects())(
  "a plugin's Activity log filters (%s)",
  dialect => {
    it("are offered with their choices, and narrow the read by their column", async () => {
      const { owner } = await boot(dialect, [AI_APPS]);
      const choices = (await (
        await get(owner, ["activity-log", "filters"])
      ).json()) as { plugins: unknown[] };
      expect(choices.plugins).toEqual([
        {
          parameter: "acme-ai.connection",
          label: "Connection",
          choices: [
            { value: "conn-1", label: `ChatGPT, connected by ${owner}` },
          ],
        },
        { parameter: "acme-ai.app", label: "AI app" },
      ]);
      expect(await idsOf(owner, { "acme-ai.connection": "conn-1" })).toEqual([
        "activity:chatgpt-1",
      ]);
      expect(await idsOf(owner, { "acme-ai.app": "ChatGPT" })).toEqual([
        "activity:chatgpt-1",
        "activity:chatgpt-2",
      ]);
      // Combined with core's filters like any other.
      expect(
        await idsOf(owner, { "acme-ai.app": "ChatGPT", agent: "Claude" })
      ).toEqual([]);
    });

    it("are not offered without the plugin, and its parameter does nothing", async () => {
      const { owner } = await boot(dialect, []);
      const choices = (await (
        await get(owner, ["activity-log", "filters"])
      ).json()) as { plugins: unknown[] };
      expect(choices.plugins).toEqual([]);
      expect(await idsOf(owner, { "acme-ai.connection": "conn-1" })).toEqual([
        "activity:chatgpt-1",
        "activity:chatgpt-2",
        "activity:claude",
      ]);
    });

    it("find a plugin's rows about a document by the target filter, from the facts its kinds declare", async () => {
      const { t, owner } = await boot(dialect, [PAGES]);
      const security = (
        id: string,
        kind: string,
        metadata: Record<string, string>,
        second: number
      ) => ({
        id,
        kind,
        createdAt: at(10 + second),
        actorKind: "staff",
        actorUserId: owner,
        metadata,
      });
      await insertSecurity(t, [
        security(
          "code-p1",
          "acme-pages.page-code-saved",
          { collection: "posts", entryId: "p1", field: "code" },
          0
        ),
        security(
          "code-p2",
          "acme-pages.page-code-saved",
          { collection: "posts", entryId: "p2", field: "code" },
          1
        ),
        // Written while the plugin still listed its facts; it lists none now.
        security(
          "older-p1",
          "acme-pages.older",
          { collection: "posts", entryId: "p1" },
          2
        ),
        security(
          "site",
          "acme-pages.site-code-saved",
          { sha256: "3f2a1c9" },
          3
        ),
        // A plugin since removed: nothing declares its kind now, so its row is
        // held to the entry it names, in a collection this site hasn't got:
        // nobody can check who may read it.
        security(
          "removed-p1",
          "gone-plugin.page-saved",
          { collection: "posts", entryId: "p1" },
          4
        ),
      ]);
      // With no target asked for, the owner is shown the removed plugin's row,
      // without the entry's id. The control: a running plugin's row about the
      // same entry keeps it.
      const { items } = await walk(owner, {});
      const targetOf = (id: string) =>
        items.find(item => item.id === id)?.target;
      expect(targetOf("security:removed-p1")).toEqual({
        kind: "collection",
        slug: "posts",
      });
      expect(targetOf("security:code-p1")).toEqual({
        kind: "entry",
        slug: "posts",
        id: "p1",
        exists: true,
      });
      // So the filter by the entry leaves the row out: finding it would tell
      // the id after all.
      expect(await idsOf(owner, { target: "entry:posts:p1" })).toEqual([
        "security:code-p1",
        "security:older-p1",
      ]);
      expect(await idsOf(owner, { target: "collection:posts" })).toEqual([
        "security:code-p1",
        "security:code-p2",
        "security:older-p1",
        "security:removed-p1",
      ]);
      // The control: every row is listed with no target asked for.
      expect(await idsOf(owner, { type: "data" })).toEqual(
        expect.arrayContaining(["security:site", "security:code-p1"])
      );
    });

    it("find a removed plugin's row by its entry where the reader may read the entry, and not one about an entry that is gone", async () => {
      const { t, owner } = await boot(
        dialect,
        [PAGES],
        [{ slug: "posts", fields: [text({ name: "title" })] }]
      );
      const { item } = await t.nextly.create({
        collection: "posts",
        data: { title: "A post" },
        overrideAccess: true,
      });
      const entry = String((item as { id: unknown }).id);
      await insertSecurity(
        t,
        [
          { id: "removed-live", entryId: entry },
          { id: "removed-gone", entryId: "no-such-entry" },
        ].map(({ id, entryId }, i) => ({
          id,
          kind: "gone-plugin.page-saved",
          createdAt: at(i),
          actorKind: "staff",
          actorUserId: owner,
          metadata: { collection: "posts", entryId },
        }))
      );
      // The planted rows alone: the create's own rows are about the entry too.
      const plantedBy = async (target: string) =>
        (await idsOf(owner, { target })).filter(id =>
          id.startsWith("security:removed-")
        );
      expect(await plantedBy(`entry:posts:${entry}`)).toEqual([
        "security:removed-live",
      ]);
      expect(await plantedBy("entry:posts:no-such-entry")).toEqual([]);
      expect(await plantedBy("collection:posts")).toEqual([
        "security:removed-gone",
        "security:removed-live",
      ]);
    });

    it("show each row only the facts its kind declares now, a core kind's and a plugin's, and none for a kind nothing declares", async () => {
      const { t, owner } = await boot(dialect, [PAGES]);
      await emptyTheLog(t);
      // Raw rows, as a row written before facts were projected, or by a
      // writer that went around the projection, holds them: each carries a
      // key its kind does not declare.
      const planted = { planted: "a value nobody reviewed" };
      await insertActivity(t, [
        {
          id: "providers",
          createdAt: at(9),
          actorType: "user",
          userId: owner,
          collection: "email-providers",
          subjectKind: "settings",
          metadata: {
            providerType: "smtp",
            changedFields: ["host"],
            ...planted,
          },
        },
      ]);
      const security = (
        id: string,
        kind: string,
        metadata: Record<string, string>,
        second: number
      ) => ({
        id,
        kind,
        createdAt: at(second),
        actorKind: "staff",
        actorUserId: owner,
        metadata: { ...metadata, ...planted },
      });
      await insertSecurity(t, [
        security("key", "api-key-created", { apiKeyId: "k1", name: "Till" }, 8),
        security(
          "code",
          "acme-pages.page-code-saved",
          { collection: "posts", entryId: "p1", field: "code" },
          7
        ),
        security("older", "acme-pages.older", { collection: "posts" }, 6),
        security("removed", "gone-plugin.page-saved", { entryId: "p1" }, 5),
      ]);
      const read = await walk(owner, {});
      const factsOf = (id: string) =>
        read.items.find(item => item.id === id)?.facts;
      // The declared keys still come through, and the planted one does not.
      expect(factsOf("activity:providers")).toEqual({ providerType: "smtp" });
      expect(
        read.items.find(item => item.id === "activity:providers")?.changedFields
      ).toEqual(["host"]);
      expect(factsOf("security:key")).toEqual({ apiKeyId: "k1", name: "Till" });
      expect(factsOf("security:code")).toEqual({
        collection: "posts",
        entryId: "p1",
        field: "code",
      });
      // A kind declared with no facts, and one nothing declares now, show
      // none.
      expect(factsOf("security:older")).toBeUndefined();
      expect(factsOf("security:removed")).toBeUndefined();
      expect(JSON.stringify(read.items)).not.toContain("a value nobody");
    });

    it("stop the app from starting when one names a column no filter may match", async () => {
      await expect(
        createTestNextly({ dialect, plugins: [REACHING] })
      ).rejects.toMatchObject({
        logContext: expect.objectContaining({
          reason: "plugin-audit-filter-column",
          plugin: "@acme/reaching",
          column: "userId",
        }),
      });
    });
  }
);
