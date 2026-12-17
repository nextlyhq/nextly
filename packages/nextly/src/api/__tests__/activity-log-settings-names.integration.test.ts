/**
 * A settings row names what it is about, through the Activity log's route, on
 * every configured dialect.
 *
 * - A webhook's rows, written by the webhook service as a person makes,
 *   changes and deletes it, each carry the endpoint's name its row stored,
 *   its deletion's row included, and never its address.
 * - A Schema Builder save carries the type's label its row stored.
 * - A row that stored no name reads without one, and so does a row from
 *   before rows stated their kind, which may be a removed collection's
 *   document's: the visibility pass takes its title out for the owner it
 *   shows the row to, so this holds the name to that redaction.
 * - Who reads the rows is unchanged: a reader of webhooks sees the webhook's
 *   rows with the name, and a reader of the log alone sees neither area.
 *
 * @module api/__tests__/activity-log-settings-names.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import {
  superAdminUser,
  userWhoMay,
} from "../../__tests__/fixtures/permission-holders";
import { runWithRequestCaller } from "../../auth/caller-scope";
import { recordSchemaSave } from "../../domains/schema/builder-save/schema-activity";
import type { WebhookEndpointService } from "../../domains/webhooks/services/webhook-endpoint-service";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";

import {
  at,
  emptyTheLog,
  insertActivity,
  walk,
  type Item,
} from "./activity-log-requests";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** An address with a path and a token, which no row may carry. */
const URL_WITH_TOKEN = "https://93.184.216.34/hooks/s3cret-path?token=abc123";

/** Boots an install, its owner, and the rows of a webhook and a Builder save. */
async function boot(
  dialect: TestDialect
): Promise<{ t: TestNextly; owner: string }> {
  const t = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
  current = t;
  const owner = await superAdminUser(t, "names-owner");
  await emptyTheLog(t);
  const endpoints = t.getService(
    "webhookEndpointService"
  ) as unknown as WebhookEndpointService;
  const person = { type: "user" as const, id: owner };
  const { endpoint } = await endpoints.createEndpoint(
    {
      name: "Order sync",
      url: URL_WITH_TOKEN,
      eventTypes: ["entry.updated"],
    } as never,
    owner,
    person
  );
  await endpoints.updateEndpoint(
    endpoint.id,
    { url: "https://93.184.216.34/hooks/other" } as never,
    person
  );
  await endpoints.deleteEndpoint(endpoint.id, person);
  await runWithRequestCaller(
    { userId: owner, actor: { type: "user", id: owner } },
    () =>
      recordSchemaSave(t.adapter as never, {
        slug: "posts",
        change: "create",
        previous: null,
        entity: {
          slug: "posts",
          labels: { singular: "Post", plural: "Posts" },
          fields: [{ name: "title", type: "text" }],
        } as never,
      })
  );
  return { t, owner };
}

/** The items of `slug`'s settings rows, by action. */
function rowsOf(items: readonly Item[], slug: string): Item[] {
  return items.filter(
    item => item.target?.kind === "settings" && item.target.slug === slug
  );
}

describe.each(getConfiguredTestDialects())(
  "a settings row's stored name in the Activity log (%s)",
  dialect => {
    it("names a webhook and a content type by the names their rows stored, a deleted webhook included", async () => {
      const { owner } = await boot(dialect);
      const { items } = await walk(owner, {});
      const hooks = rowsOf(items, "webhooks");
      // The control: the service wrote a row for each change.
      expect(hooks.map(item => item.what.action).sort()).toEqual([
        "create",
        "delete",
        "update",
      ]);
      for (const item of hooks) {
        expect(item.target, item.what.action).toEqual({
          kind: "settings",
          slug: "webhooks",
          label: "Order sync",
        });
      }
      expect(rowsOf(items, "schema").map(item => item.target)).toEqual([
        { kind: "settings", slug: "schema", label: "Post" },
      ]);
      // A row names the endpoint, never where it sends.
      expect(JSON.stringify(items)).not.toMatch(/s3cret|93\.184|token=/);
    });

    it("reads a row that stored no name, and one from before rows stated their kind, without one", async () => {
      const { t, owner } = await boot(dialect);
      await insertActivity(t, [
        {
          id: "a-no-name",
          createdAt: at(0),
          actorType: "user",
          userId: owner,
          collection: "webhooks",
          subjectKind: "settings",
          entryId: "wh-old",
          entryTitle: null,
          metadata: { changedFields: ["url"] },
        },
        {
          id: "a-unstated",
          createdAt: at(1),
          actorType: "user",
          userId: owner,
          collection: "webhooks",
          subjectKind: null,
          entryId: "doc-1",
          entryTitle: "A removed collection's document",
        },
      ]);
      const { items } = await walk(owner, {});
      const byId = new Map(items.map(item => [item.id, item]));
      expect(byId.get("activity:a-no-name")?.target).toEqual({
        kind: "settings",
        slug: "webhooks",
      });
      // Shown to the owner, about the area alone: the title it stored may be
      // a removed collection's document's, which the visibility pass takes
      // out with the row's other details.
      expect(byId.get("activity:a-unstated")?.target).toEqual({
        kind: "settings",
        slug: "webhooks",
      });
    });

    it("shows the named rows to a reader of webhooks, and none to a reader of the log alone", async () => {
      const { t } = await boot(dialect);
      const hooksReader = await userWhoMay(t, "names-hooks-reader", "read", [
        "activity-log",
        "webhooks",
      ]);
      const logOnly = await userWhoMay(t, "names-log-reader", "read", [
        "activity-log",
      ]);
      const seenByHooksReader = (await walk(hooksReader, {})).items;
      expect(rowsOf(seenByHooksReader, "webhooks")).toHaveLength(3);
      for (const item of rowsOf(seenByHooksReader, "webhooks")) {
        expect(item.target).toMatchObject({ label: "Order sync" });
      }
      // Schema rows are an owner's alone.
      expect(rowsOf(seenByHooksReader, "schema")).toEqual([]);
      const seenByLogOnly = (await walk(logOnly, {})).items;
      expect(rowsOf(seenByLogOnly, "webhooks")).toEqual([]);
      expect(rowsOf(seenByLogOnly, "schema")).toEqual([]);
      expect(JSON.stringify(seenByLogOnly)).not.toContain("Order sync");
      expect(JSON.stringify(seenByLogOnly)).not.toContain('"Post"');
    });
  }
);
