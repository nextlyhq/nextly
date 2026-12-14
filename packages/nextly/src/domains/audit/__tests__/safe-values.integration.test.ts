/**
 * The before and after of a short list of safe settings, through their real
 * call sites, on every configured dialect.
 *
 * Each kind on the list is changed the way the admin changes it: a role
 * renamed and its permissions changed (REST), the site's name changed beside
 * its address, a webhook switched off and on again, and a user field made
 * required and put out of use. Each row keeps exactly the listed field's
 * before and after, and the fields beside it in the same save by name only.
 * A post's title changed keeps its name only, and a value handed for a field
 * the list does not name is dropped.
 *
 * Then the read: a reader is shown a pair only on a row they are shown
 * today, a pair stored past the writer that the list does not name is never
 * sent, and an export carries the pairs inside its Details, never as a
 * formula.
 *
 * @module domains/audit/__tests__/safe-values.integration.test
 */
// Sessions sign with `env.NEXTLY_SECRET`; set before any module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  superAdminUser,
} from "../../../__tests__/fixtures/permission-holders";
import {
  insertSecurity,
  page,
  type Item,
} from "../../../api/__tests__/activity-log-requests";
import { defineCollection, text } from "../../../config";
import { container } from "../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import type { GeneralSettingsService } from "../../../services/general-settings/general-settings-service";
import type { WebhookEndpointService } from "../../webhooks/services/webhook-endpoint-service";
import { recordSettingsActivity } from "../record-settings-activity";

import { presetHolder } from "./activity-log-viewers";
import {
  rest,
  securityRows,
  sessionCookie,
  type SecurityRow,
} from "./security-rows-fixture";

const POSTS = "sv_posts";

/**
 * A signed token pasted as the site's name: a 191-character JWT whose
 * claims carry an address, built from parts so no scanner reads it as one.
 */
const JWT = [
  Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
    "base64url"
  ),
  Buffer.from(
    JSON.stringify({
      sub: "1234567890",
      email: "jane.doe@example.com",
      name: "Jane",
      iat: 1516239022,
    })
  ).toString("base64url"),
  "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
].join(".");
const ORIGIN = "http://localhost";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

interface Install {
  t: TestNextly;
  owner: string;
}

async function boot(dialect: TestDialect): Promise<Install> {
  const t = await createTestNextly({
    dialect,
    seedPublic: true,
    collections: [
      defineCollection({ slug: POSTS, fields: [text({ name: "title" })] }),
    ],
  });
  current = t;
  return { t, owner: await superAdminUser(t, "sv-owner") };
}

/** The owner, as a settings recorder is handed its actor. */
const actorOf = (i: Install) => ({ type: "user" as const, id: i.owner });

/** A request through the route handler as the owner, from the admin's origin. */
async function call(
  i: Install,
  method: "POST" | "PATCH",
  path: string[],
  body: unknown
): Promise<Response> {
  return createDynamicHandlers()[method](
    new Request(`${ORIGIN}/api/${path.join("/")}`, {
      method,
      headers: {
        cookie: await sessionCookie(i.owner),
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ params: path }) }
  );
}

/** Assert a response answered `status`, and hand back its JSON. */
async function answered<T>(res: Response, status: number): Promise<T> {
  expect(res.status, await res.clone().text()).toBe(status);
  return (await res.json()) as T;
}

/** The activity rows, each with its metadata decoded. */
async function activityRows(
  t: TestNextly
): Promise<Array<{ collection: string; metadata: Record<string, unknown> }>> {
  const rows = await t.adapter.select<{
    collection: string;
    metadata: unknown;
  }>("activity_log");
  return rows.map(row => ({
    collection: row.collection,
    metadata:
      typeof row.metadata === "string"
        ? (JSON.parse(row.metadata) as Record<string, unknown>)
        : ((row.metadata as Record<string, unknown> | null) ?? {}),
  }));
}

/** Two seeded permissions' ids and slugs, to give and take. */
async function twoPermissions(
  t: TestNextly
): Promise<Array<{ id: string; slug: string }>> {
  const found = await (
    t.nextly as unknown as {
      permissions: {
        find: (a: {
          limit: number;
        }) => Promise<{ items: Array<{ id: string; slug: string }> }>;
      };
    }
  ).permissions.find({ limit: 1000 });
  const sorted = [...found.items].sort((a, b) => a.slug.localeCompare(b.slug));
  expect(sorted.length).toBeGreaterThanOrEqual(2);
  return sorted.slice(0, 2);
}

/** A role made, renamed with its description changed, and its grants moved. */
async function changeARole(
  i: Install,
  newName: string
): Promise<{ given: string; taken: string }> {
  const [kept, gainedLater] = await twoPermissions(i.t);
  const made = await answered<{ item: { id: string } }>(
    await rest({ session: i.owner }, "POST", ["roles"], {
      name: "Editors",
      slug: "sv-editors",
      description: "Writes posts",
      permissionIds: [kept.id],
    }),
    201
  );
  await answered(
    await rest({ session: i.owner }, "PATCH", ["roles", made.item.id], {
      name: newName,
      description: "Writes pages",
    }),
    200
  );
  await answered(
    await rest(
      { session: i.owner },
      "PATCH",
      ["roles", made.item.id, "permissions"],
      { permissionIds: [gainedLater.id] }
    ),
    200
  );
  return { given: gainedLater.slug, taken: kept.slug };
}

/** The site renamed twice, first from no name at all, its address beside it. */
async function renameTheSite(i: Install): Promise<void> {
  const settings = container.get<GeneralSettingsService>(
    "generalSettingsService"
  );
  await settings.updateSettings(
    { applicationName: "Acme", siteUrl: "https://acme.example" },
    actorOf(i)
  );
  await settings.updateSettings(
    { applicationName: "Acme Studio", siteUrl: "https://studio.example" },
    actorOf(i)
  );
}

/** A webhook switched off with its address changed, then on again. */
async function switchAWebhook(i: Install): Promise<void> {
  const endpoints = i.t.getService(
    "webhookEndpointService"
  ) as unknown as WebhookEndpointService;
  const { endpoint } = await endpoints.createEndpoint(
    {
      name: "Order sync",
      url: "https://93.184.216.34/orders",
      eventTypes: ["entry.updated"],
    } as never,
    i.owner,
    actorOf(i)
  );
  await endpoints.updateEndpoint(
    endpoint.id,
    { enabled: false, url: "https://93.184.216.34/orders/next" },
    actorOf(i)
  );
  await endpoints.updateEndpoint(endpoint.id, { enabled: true }, actorOf(i));
}

/** A user field made, then made required and put out of use, relabelled. */
async function changeAUserField(i: Install): Promise<void> {
  const made = await answered<{ item: { id: string } }>(
    await call(i, "POST", ["user-fields"], {
      name: "deskPhone",
      label: "Desk phone",
      type: "text",
    }),
    201
  );
  await answered(
    await call(i, "PATCH", ["user-fields", made.item.id], {
      required: true,
      isActive: false,
      label: "Office phone",
    }),
    200
  );
}

/** A post saved, then its title changed. */
async function retitleAPost(i: Install): Promise<void> {
  const as = {
    overrideAccess: true as const,
    user: { id: i.owner, email: "sv-owner@example.test" },
    actor: { type: "user" as const, id: i.owner },
  };
  const handler = i.t.getService("collectionsHandler");
  const created = await handler.createEntry(
    { collectionName: POSTS, ...as },
    { title: "Spring menu" }
  );
  await handler.updateEntry(
    {
      collectionName: POSTS,
      entryId: (created.data as { id: string }).id,
      ...as,
    },
    { title: "Summer menu", _overwrite: true }
  );
}

/** The one security row of `kind`. */
function only(rows: SecurityRow[], kind: string): SecurityRow {
  const found = rows.filter(row => row.kind === kind);
  expect(found, kind).toHaveLength(1);
  return found[0];
}

describe.each(getConfiguredTestDialects())(
  "the before and after of a safe setting (%s)",
  dialect => {
    it("keeps a role's new name and its permissions moved; its description by name only", async () => {
      const i = await boot(dialect);
      const { given, taken } = await changeARole(i, "Content editors");
      const rows = await securityRows(i.t, [
        "role-updated",
        "role-permissions-changed",
      ]);
      const renamed = only(rows, "role-updated").metadata;
      expect(renamed).toMatchObject({
        role: "sv-editors",
        values: { name: { before: "Editors", after: "Content editors" } },
      });
      expect(renamed?.changed).toEqual(
        expect.arrayContaining(["name", "description"])
      );
      expect(Object.keys(renamed?.values as object)).toEqual(["name"]);
      expect(JSON.stringify(only(rows, "role-updated").raw)).not.toContain(
        "Writes"
      );
      expect(only(rows, "role-permissions-changed").metadata).toMatchObject({
        added: [given],
        removed: [taken],
      });
    });

    it("keeps the site's name, a first one from none; its address by name only", async () => {
      const i = await boot(dialect);
      await renameTheSite(i);
      const general = (await activityRows(i.t)).filter(
        row => row.collection === "settings" && row.metadata.area === "general"
      );
      expect(general.map(row => row.metadata.values)).toEqual(
        expect.arrayContaining([
          { applicationName: { before: null, after: "Acme" } },
          { applicationName: { before: "Acme", after: "Acme Studio" } },
        ])
      );
      expect(general).toHaveLength(2);
      for (const row of general) {
        expect(row.metadata.changedFields).toEqual([
          "applicationName",
          "siteUrl",
        ]);
        expect(JSON.stringify(row.metadata)).not.toContain("example");
      }
    });

    it("keeps no part of a long credential pasted as the site's name, and cuts a long plain one", async () => {
      const i = await boot(dialect);
      const settings = container.get<GeneralSettingsService>(
        "generalSettingsService"
      );
      await settings.updateSettings({ applicationName: "Acme" }, actorOf(i));
      await settings.updateSettings({ applicationName: JWT }, actorOf(i));
      // Back from the token: its before holds it, so no pair either.
      await settings.updateSettings({ applicationName: "Acme" }, actorOf(i));
      await settings.updateSettings(
        { applicationName: "D".repeat(150) },
        actorOf(i)
      );
      const general = (await activityRows(i.t)).filter(
        row => row.collection === "settings" && row.metadata.area === "general"
      );
      // The control: all four saves wrote their row.
      expect(general).toHaveLength(4);
      // The two touching the token keep the field's name and no pair.
      expect(
        general.filter(row => row.metadata.values === undefined)
      ).toHaveLength(2);
      const stored = JSON.stringify(general);
      // Neither the token nor any piece of its claims, the cut fragment's
      // opening included, is stored.
      expect(stored).not.toContain(JWT.slice(0, 40));
      expect(stored).not.toContain(JWT.split(".")[1].slice(0, 20));
      expect(general.map(row => row.metadata.values)).toEqual(
        expect.arrayContaining([
          { applicationName: { before: null, after: "Acme" } },
          {
            applicationName: { before: "Acme", after: `${"D".repeat(99)}…` },
          },
        ])
      );
      const read = (await page(i.owner, { limit: "100" })).items;
      expect(JSON.stringify(read)).not.toContain(JWT.slice(0, 40));
    });

    it("keeps a webhook switched off and on, read as a switch on every dialect; its address by name only", async () => {
      const i = await boot(dialect);
      await switchAWebhook(i);
      const switched = (await activityRows(i.t)).filter(
        row =>
          row.collection === "webhooks" &&
          typeof row.metadata.operation === "string"
      );
      const byOperation = Object.fromEntries(
        switched.map(row => [row.metadata.operation, row.metadata])
      );
      expect(byOperation["switched-off"]).toMatchObject({
        changedFields: ["url", "enabled"],
        values: { enabled: { before: true, after: false } },
      });
      // Before reads false on every dialect, a switch's state rather than
      // a number. Both readers hand back a boolean today; the turn of a
      // stored 0 or 1 into one is held by the unit suite (`safe-values`).
      expect(byOperation["switched-on"]).toMatchObject({
        changedFields: ["enabled"],
        values: { enabled: { before: false, after: true } },
      });
      expect(JSON.stringify(byOperation["switched-off"])).not.toContain(
        "93.184"
      );
    });

    it("keeps a user field's Required and Active; its label by name only", async () => {
      const i = await boot(dialect);
      await changeAUserField(i);
      const changed = (await activityRows(i.t)).filter(
        row =>
          row.collection === "settings" &&
          row.metadata.area === "user-fields" &&
          row.metadata.values !== undefined
      );
      expect(changed).toHaveLength(1);
      expect(changed[0].metadata).toMatchObject({
        changedFields: expect.arrayContaining([
          "label",
          "required",
          "isActive",
        ]),
        values: {
          required: { before: false, after: true },
          isActive: { before: true, after: false },
        },
      });
      expect(Object.keys(changed[0].metadata.values as object).sort()).toEqual([
        "isActive",
        "required",
      ]);
      expect(JSON.stringify(changed[0].metadata)).not.toContain("phone");
    });

    it("keeps a post's changed title by name only, and drops a value handed for an unlisted field", async () => {
      const i = await boot(dialect);
      await retitleAPost(i);
      await recordSettingsActivity({
        action: "update",
        collection: "settings",
        entityId: "site",
        entityTitle: "Site settings",
        changedFields: ["siteUrl"],
        metadata: {
          area: "general",
          values: {
            siteUrl: {
              before: "https://old.example",
              after: "https://new.example",
            },
          },
        },
        actor: actorOf(i),
        required: true,
      });
      const rows = await activityRows(i.t);
      const post = rows.filter(row => row.collection === POSTS);
      expect(
        post.some(row =>
          (row.metadata.changedFields as string[] | undefined)?.includes(
            "title"
          )
        )
      ).toBe(true);
      for (const row of rows) {
        expect(row.metadata, row.collection).not.toHaveProperty("values");
      }
      // The control: the seam's row was written, its value dropped.
      expect(
        rows.some(
          row =>
            row.collection === "settings" &&
            JSON.stringify(row.metadata.changedFields) === '["siteUrl"]'
        )
      ).toBe(true);
    });

    it("shows a pair only on a row its reader is shown today, and never one the list does not name", async () => {
      const i = await boot(dialect);
      await changeARole(i, "Content editors");
      await renameTheSite(i);
      await switchAWebhook(i);
      // A row written past the writer, holding a pair the list does not
      // name beside the one it does.
      await insertSecurity(i.t, [
        {
          kind: "role-updated",
          actorKind: "user",
          actorUserId: i.owner,
          createdAt: new Date(),
          metadata: {
            role: "sv-planted",
            changed: ["name", "description"],
            values: {
              name: { before: "Planted", after: "Planted again" },
              description: { before: "Hidden text", after: "More hidden" },
            },
          },
        },
      ]);

      const valuesOf = (items: Item[], kind: string) =>
        items
          .filter(item => item.kind.id === kind)
          .map(item => (item.facts as Record<string, unknown>)?.values);

      const owner = (await page(i.owner, { limit: "100" })).items;
      expect(valuesOf(owner, "role-updated")).toEqual(
        expect.arrayContaining([
          { name: { before: "Editors", after: "Content editors" } },
          { name: { before: "Planted", after: "Planted again" } },
        ])
      );
      expect(JSON.stringify(owner)).not.toContain("Hidden text");
      expect(valuesOf(owner, "webhooks")).toEqual(
        expect.arrayContaining([{ enabled: { before: true, after: false } }])
      );

      // A reader of webhooks alone: the webhook's switch, and no settings or
      // role row, so none of their pairs.
      const hooks = await presetHolder(i.t, "editor");
      await grantTo(i.t, hooks, "read", ["activity-log", "webhooks"]);
      const seenByHooks = (await page(hooks, { limit: "100" })).items;
      expect(valuesOf(seenByHooks, "webhooks")).toEqual(
        expect.arrayContaining([{ enabled: { before: true, after: false } }])
      );
      expect(JSON.stringify(seenByHooks)).not.toContain("Acme");
      expect(JSON.stringify(seenByHooks)).not.toContain("Content editors");

      // A reader of the site's settings alone: the site's name, and no
      // webhook's switch.
      const site = await presetHolder(i.t, "editor");
      await grantTo(i.t, site, "read", ["activity-log", "settings"]);
      const seenBySite = (await page(site, { limit: "100" })).items;
      expect(JSON.stringify(seenBySite)).toContain("Acme Studio");
      expect(valuesOf(seenBySite, "webhooks")).toEqual([]);
      expect(JSON.stringify(seenBySite)).not.toContain("Content editors");
    });

    it("exports the pairs inside Details, as JSON and as CSV, never as a formula", async () => {
      const i = await boot(dialect);
      const formula = '=HYPERLINK("x")';
      await changeARole(i, formula);
      const exported = async (format: "json" | "csv") => {
        const path = ["activity-log", "export"];
        const response = await createDynamicHandlers().POST(
          new Request(`${ORIGIN}/api/${path.join("/")}`, {
            method: "POST",
            headers: {
              cookie: await sessionCookie(i.owner),
              origin: ORIGIN,
              "content-type": "application/json",
            },
            body: JSON.stringify({ format, filters: { type: "people" } }),
          }),
          { params: Promise.resolve({ params: path }) }
        );
        expect(response.status).toBe(200);
        return new TextDecoder("utf-8", { ignoreBOM: true }).decode(
          await response.arrayBuffer()
        );
      };

      const json = JSON.parse(await exported("json")) as {
        rows: Array<{ kind: { id: string }; facts?: Record<string, unknown> }>;
      };
      expect(
        json.rows.find(row => row.kind.id === "role-updated")?.facts?.values
      ).toEqual({ name: { before: "Editors", after: formula } });

      const csv = await exported("csv");
      // The pair is inside the Details JSON, which opens with a brace.
      const cell = csv
        .split("\r\n")
        .flatMap(line => line.match(/"\{[^\r\n]*?\}"/g) ?? [])
        .find(each => each.includes("HYPERLINK"));
      expect(cell).toBeDefined();
      expect(cell?.startsWith('"{')).toBe(true);
      expect(csv).not.toMatch(/(^|,)"=HYPERLINK/m);
    });
  }
);
