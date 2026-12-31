/**
 * Every schema save of a Schema Builder collection or Single that names a review workflow is
 * judged before it writes, and keeps what the workflow needs, on every road a schema save takes.
 *
 * On every dialect:
 * - the standalone schema routes (`nextly/api/collections-schema-detail`,
 *   `nextly/api/singles-schema-detail`) take no workflow but keep the stored one: saving history
 *   on keeps its drafts and the attachment, and switching history off is refused, the row as it
 *   was;
 * - a save that only turns localization off is refused, before it writes, where the draft split
 *   would then read a localized field group from a document with no language;
 * - a save that changes nothing a workflow reads (its description) is judged all the same: where
 *   the entity could no longer keep drafts, it is refused, and where it can, it goes through;
 * - a create whose slug would take another entity's workflow from it (its `publish` permission is
 *   that entity's `publish-without-review`) is refused, and writes no row; an entity whose own
 *   workflow is already refused stops no other save;
 * - a Single update is settled from the row as the schema lock holds it: a save that attached
 *   Review between the update's first read and its write is what a history-off update is judged
 *   against, and refused by.
 *
 * - a workflow named through the exported collections service, with no Builder route in between,
 *   is in force as soon as the save returns: the publish gate holds an unapproved publish;
 * - a save's refresh of the workflows runs in the save's own critical section: a save made while
 *   an earlier save's refresh is still reading is refused until it ends, so the earlier refresh
 *   never publishes its older judgement over the later save's attachment;
 * - a confirmed schema change (`applySchemaChanges`, `applySingleSchemaChanges`) is judged as every
 *   schema save is: a password field added to an entity on Review is refused before any DDL, the
 *   row and the table as they were; and one that removes the field Review fell back for attaches
 *   it again in the process that made it.
 *
 * On SQLite, where a deploy boots again on the same database: a collection handed to the Schema
 * Builder whose old code entry remains in the configuration is the Builder's, so the workflow its
 * Builder save names is attached at once and at the next start.
 *
 * The localized-field-group rule applies only to a database laid out as an earlier release laid
 * it out (`setPerLanguageStorage(false)`); every installation today keeps every translatable field
 * per language. It is the one setting a workflow's attachment depends on that a save of
 * localization changes, so these tests stand in for that layout after the entity is made.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PATCH as patchCollectionRoute } from "../../../api/collections-schema-detail";
import { PATCH as patchSingleRoute } from "../../../api/singles-schema-detail";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { resetSessionStandingForTests } from "../../../auth/session/session-standing";
import { defineFieldGroup, text } from "../../../config";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { dispatchSingles } from "../../../dispatcher/handlers/single-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineCollection } from "../../../collections/config/define-collection";
import { container } from "../../../di/container";
import { clearServices } from "../../../di/register";
import { CollectionRegistryService } from "../../collections/services/collection-registry-service";
import { clearRegistryRowCache } from "../../dynamic-collections/services/collection-row-cache";
import { DEMOTED_FROM_CODE } from "../../schema/pipeline/demoted-from-code";
import { SingleRegistryService } from "../../singles/services/single-registry-service";
import { resolveBuilderVersions } from "../../versions/builder-versions";
import { setPerLanguageStorage } from "../../i18n/per-language-storage";
import { workflowAttachedTo, workflowFallbackOf } from "../registry";
import { refreshAfterBuilderSave } from "../../dynamic-collections/services/builder-workflow-refresh";

// Runs on per-language storage, as every installation does; a test standing in for the earlier
// layout moves the hook itself, and the harness puts it back before the next test.
perLanguageStorageSuite();

/**
 * Creates an entry of `slug` by trusted code and publishes it through the Direct API: what any
 * refusal says (from a throw or a failed answer, as text, empty where none), and the status the
 * entry then holds.
 */
async function publishOutcome(
  handler: CollectionsHandler,
  slug: string
): Promise<{ refusal: string; status: unknown }> {
  const created = await handler.createEntry(
    { collectionName: slug, overrideAccess: true },
    { title: "First" }
  );
  const id = (created.data as { id?: string } | undefined)?.id;
  if (typeof id !== "string") throw new Error(`no entry of ${slug}`);
  let refusal = "";
  try {
    const answer = (await app().nextly.publish({
      collection: slug as never,
      id,
      locales: "all",
      data: { _overwrite: true },
    } as never)) as { success?: unknown } | null;
    if (answer !== null && answer.success === false) {
      refusal = JSON.stringify(answer);
    }
  } catch (error) {
    refusal = JSON.stringify({
      ...(error as object),
      message: error instanceof Error ? error.message : String(error),
    });
  }
  const doc = (await app().nextly.findByID({
    collection: slug as never,
    id,
    overrideAccess: true,
    status: "all",
  } as never)) as { status?: unknown } | null;
  return { refusal, status: doc?.status };
}

/** Slugs of this file's own, so files sharing a database never share a table. */
const NEWS = "bws_news";
const HOME = "bws_home";
const SEO = "bws_seo";

/** A field group translated per language, which a document with no language cannot draft. */
const seo = defineFieldGroup({
  slug: SEO,
  localized: true,
  fields: [text({ name: "caption" })],
});

const FIELDS = [
  { name: "title", type: "text" },
  { name: "seo", type: "component", component: SEO },
];

type Doc = Record<string, unknown>;
type Kind = "collection" | "single";

let current: TestNextly | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  try {
    await current?.destroy();
  } finally {
    current = undefined;
    resetSessionStandingForTests();
  }
});

const app = (): TestNextly => {
  if (!current) throw new Error("not booted");
  return current;
};

/** A collection declared in code that a demote then hands to the Schema Builder. */
const HANDED = "bws_handed";
const handed = defineCollection({
  slug: HANDED,
  status: true,
  fields: [text({ name: "title" })],
});

async function boot(
  dialect: TestDialect,
  options: { adapter?: TestNextly["adapter"]; withHanded?: boolean } = {}
): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    fieldGroups: [seo],
    localization: { locales: ["en", "es"], defaultLocale: "en" },
    ...(options.withHanded === true ? { collections: [handed] } : {}),
    ...(options.adapter ? { adapter: options.adapter } : {}),
  });
  expect(current.adapter.dialect).toBe(dialect);
  // The Builder applies what it saves only in development.
  vi.stubEnv("NODE_ENV", "development");
  return current;
}

/** Makes `kind`'s entity through the Builder's own route, on the built-in Review. */
async function make(kind: Kind, settings: Doc = {}): Promise<void> {
  const shared = {
    status: true,
    versions: true,
    workflow: "review",
    fields: FIELDS,
    ...settings,
  };
  if (kind === "collection") {
    await dispatchCollections(
      {} as ServiceContainer,
      "createCollection",
      {},
      { name: NEWS, label: "News", ...shared }
    );
  } else {
    await dispatchSingles(
      "createSingle",
      {},
      { slug: HOME, label: "Home", ...shared }
    );
  }
}

/** Saves `kind`'s entity's schema through the Builder's own route. */
async function builderSave(kind: Kind, body: Doc): Promise<unknown> {
  return kind === "collection"
    ? dispatchCollections(
        {} as ServiceContainer,
        "updateCollection",
        { collectionName: NEWS },
        body
      )
    : dispatchSingles("updateSingleSchema", { slug: HOME }, body);
}

const SLUG: Record<Kind, string> = { collection: NEWS, single: HOME };
const TABLE: Record<Kind, string> = {
  collection: "dynamic_collections",
  single: "dynamic_singles",
};

/** The registry row as stored. */
async function rowOf(kind: Kind): Promise<Doc | undefined> {
  const rows = await (
    app().adapter as unknown as DrizzleAdapter
  ).executeQuery<Doc>(
    `SELECT * FROM ${TABLE[kind]} WHERE slug = '${SLUG[kind]}'`
  );
  return rows[0];
}

/** Whether a registry row's history keeps drafts: its JSON as a string on SQLite. */
function draftsKept(row: Doc | undefined): boolean {
  const raw = row?.versions;
  const versions = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
    drafts?: { enabled?: boolean };
  } | null;
  return versions?.drafts?.enabled === true;
}

/** A super-admin's session headers: the first user created is the super-admin. */
async function superAdminSession(): Promise<Record<string, string>> {
  const seeder = app().getService("permissionSeedService") as unknown as {
    seedSystemPermissions: () => Promise<unknown>;
  };
  await seeder.seedSystemPermissions();
  const direct = app().nextly as unknown as {
    users: {
      create(a: {
        email: string;
        password: string;
        data: Record<string, unknown>;
      }): Promise<{ item: { id: string } }>;
    };
  };
  const userId = (
    await direct.users.create({
      email: "owner@example.com",
      password: "Password123!",
      data: { name: "Owner", isActive: true },
    })
  ).item.id;
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: "owner@example.com",
      name: "Owner",
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  return {
    cookie: `nextly_session=${token}`,
    // The admin's own origin, as its pages name it: a write the session
    // makes from nowhere the site accepts is refused before it runs.
    origin: "http://localhost",
    "content-type": "application/json",
  };
}

/** Sends `body` to `kind`'s standalone schema route's PATCH, answering its status. */
async function routeSave(kind: Kind, body: Doc): Promise<number> {
  const path =
    kind === "collection" ? "/api/collections/schema" : "/api/singles/schema";
  const request = new Request(`http://localhost${path}/${SLUG[kind]}`, {
    method: "PATCH",
    headers: await superAdminSession(),
    body: JSON.stringify(body),
  });
  const params = { params: Promise.resolve({ slug: SLUG[kind] }) };
  const response =
    kind === "collection"
      ? await patchCollectionRoute(request, params)
      : await patchSingleRoute(request, params);
  return response.status;
}

const KINDS: readonly Kind[] = ["collection", "single"];

describe.each(getConfiguredTestDialects())(
  "every schema save of a Builder entity naming a workflow is judged (%s)",
  dialect => {
    it.each(KINDS)(
      "the %s schema route keeps drafts and the workflow when history is saved on",
      async kind => {
        await boot(dialect);
        await make(kind);

        expect(await routeSave(kind, { versions: true })).toBe(200);

        const row = await rowOf(kind);
        expect(row?.workflow).toBe("review");
        expect(draftsKept(row)).toBe(true);
        expect(workflowAttachedTo(kind, SLUG[kind])?.workflow.slug).toBe(
          "review"
        );
      }
    );

    it.each(KINDS)(
      "the %s schema route refuses switching history off, and stores nothing",
      async kind => {
        await boot(dialect);
        await make(kind);

        expect(await routeSave(kind, { versions: false })).toBe(400);

        const row = await rowOf(kind);
        expect(row?.workflow).toBe("review");
        expect(draftsKept(row)).toBe(true);
        expect(workflowAttachedTo(kind, SLUG[kind])?.workflow.slug).toBe(
          "review"
        );
      }
    );

    it.each(KINDS)(
      "refuses a %s save that only turns localization off where its drafts would then mix languages, before it writes",
      async kind => {
        await boot(dialect);
        await make(kind, { localized: true });
        setPerLanguageStorage(false);

        await expect(
          builderSave(kind, { localized: false })
        ).rejects.toMatchObject({
          publicData: {
            errors: [expect.objectContaining({ path: "workflow" })],
          },
        });
        const row = await rowOf(kind);
        expect(row?.localized === true || row?.localized === 1).toBe(true);
      }
    );

    it.each(KINDS)(
      "judges a %s save that changes nothing a workflow reads: refused where it could no longer keep drafts, through where it can",
      async kind => {
        await boot(dialect);
        await make(kind);

        // Its drafts are keyed by language: the save is judged and goes through.
        await builderSave(kind, { description: "Kept" });
        expect((await rowOf(kind))?.description).toBe("Kept");

        // In the earlier layout its drafts would mix languages: the same save is refused.
        setPerLanguageStorage(false);
        await expect(
          builderSave(kind, { description: "Changed" })
        ).rejects.toMatchObject({
          publicData: {
            errors: [expect.objectContaining({ path: "workflow" })],
          },
        });
        expect((await rowOf(kind))?.description).toBe("Kept");
      }
    );
  }
);

/** The collection whose `review` a slug `without-review-<its slug>` would take, and that slug. */
const POSTS = "bws-posts";
const TAKER = `without-review-${POSTS}`;

describe.each(getConfiguredTestDialects())(
  "a save never takes another entity's workflow, and is settled under the schema lock (%s)",
  dialect => {
    it.each(KINDS)(
      "refuses creating a %s whose publish permission is another collection's Review permission, and writes no row",
      async kind => {
        await boot(dialect);
        await dispatchCollections(
          {} as ServiceContainer,
          "createCollection",
          {},
          {
            name: POSTS,
            label: "Posts",
            status: true,
            versions: true,
            workflow: "review",
            fields: [{ name: "title", type: "text" }],
          }
        );
        expect(workflowAttachedTo("collection", POSTS)?.workflow.slug).toBe(
          "review"
        );

        const create =
          kind === "collection"
            ? dispatchCollections(
                {} as ServiceContainer,
                "createCollection",
                {},
                {
                  name: TAKER,
                  label: "Taker",
                  fields: [{ name: "title", type: "text" }],
                }
              )
            : dispatchSingles(
                "createSingle",
                {},
                {
                  slug: TAKER,
                  label: "Taker",
                  fields: [{ name: "title", type: "text" }],
                }
              );
        await expect(create).rejects.toMatchObject({
          publicData: {
            errors: [
              expect.objectContaining({
                path: "slug",
                message: expect.stringContaining(
                  `would leave \`${POSTS}\` without its workflow \`review\``
                ),
              }),
            ],
          },
        });
        const rows = await (
          app().adapter as unknown as DrizzleAdapter
        ).executeQuery<Doc>(
          `SELECT slug FROM ${TABLE[kind]} WHERE slug = '${TAKER}'`
        );
        expect(rows).toEqual([]);
        expect(workflowAttachedTo("collection", POSTS)?.workflow.slug).toBe(
          "review"
        );
      }
    );

    it("lets an unrelated save through while another entity's workflow is already refused", async () => {
      await boot(dialect);
      // News names Review, then, in the earlier layout, can no longer keep drafts.
      await make("collection");
      setPerLanguageStorage(false);

      await make("single", { workflow: null });
      expect((await rowOf("single"))?.slug).toBe(HOME);
    });

    it("judges a Single update against the row the schema lock holds: Review attached since its first read refuses history off", async () => {
      await boot(dialect);
      await make("single", { workflow: null });
      // The update's first read, before the lock, answers the row as it was; another save then
      // names Review before this update takes the lock.
      const original = SingleRegistryService.prototype.getSingleForWrite;
      const spy = vi
        .spyOn(SingleRegistryService.prototype, "getSingleForWrite")
        .mockImplementationOnce(async function (
          this: SingleRegistryService,
          slug: string
        ) {
          const before = await original.call(this, slug);
          await builderSave("single", { workflow: "review" });
          return before;
        });
      try {
        await expect(
          builderSave("single", { versions: false })
        ).rejects.toMatchObject({
          publicData: {
            errors: [expect.objectContaining({ path: "workflow" })],
          },
        });
      } finally {
        spy.mockRestore();
      }
      const row = await rowOf("single");
      expect(row?.workflow).toBe("review");
      expect(draftsKept(row)).toBe(true);
      expect(workflowAttachedTo("single", HOME)?.workflow.slug).toBe("review");
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a workflow named through the exported collections service (%s)",
  dialect => {
    it("is in force once the update returns: the publish gate holds an unapproved publish", async () => {
      await boot(dialect);
      const handler = app().getService(
        "collectionsHandler"
      ) as CollectionsHandler;
      const SERVED = "bws_served";
      // A control on the same terms but for its workflow: its publish goes through.
      const OPEN = "bws_open";
      for (const name of [SERVED, OPEN]) {
        await handler.createCollection({
          name,
          label: name,
          status: true,
          versions: true,
          fields: [{ name: "title", type: "text" }],
        } as never);
      }

      await handler.updateCollection(
        { collectionName: SERVED },
        { workflow: "review" }
      );

      expect(workflowAttachedTo("collection", SERVED)?.workflow.slug).toBe(
        "review"
      );
      expect(workflowAttachedTo("collection", OPEN)).toBeUndefined();
      const held = await publishOutcome(handler, SERVED);
      const open = await publishOutcome(handler, OPEN);
      // Refused by the publish gate itself, for want of an approval.
      expect(held.refusal).toContain("NOT_APPROVED");
      expect(held.status).not.toBe("published");
      expect(open.refusal).toBe("");
      expect(open.status).toBe("published");
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a save's workflows refresh, and a confirmed schema change, against other saves (%s)",
  dialect => {
    it("refuses a save made while an earlier save's refresh is reading, so the later attachment survives", async () => {
      await boot(dialect);
      await make("collection");
      // The registry read the earlier save's refresh makes, once that save has removed the
      // workflow: before it answers, another save names Review again.
      const adapter = container.get<DrizzleAdapter>("adapter");
      const read = adapter.executeQuery.bind(adapter);
      // The later save runs as another request does, outside the earlier save's async context: work
      // started inside a lock holder's context would run in its claim.
      const asAnotherRequest = AsyncLocalStorage.snapshot();
      let later: "refused" | "saved" | undefined;
      const spy = vi
        .spyOn(adapter, "executeQuery")
        .mockImplementation(async (...args: Parameters<typeof read>) => {
          const rows = await read(...args);
          const sql = String(args[0]);
          const news = (rows as Doc[]).find(row => row.slug === NEWS);
          if (
            later === undefined &&
            sql.includes("FROM dynamic_collections") &&
            news !== undefined &&
            (news.workflow === null || news.workflow === undefined)
          ) {
            later = "saved";
            try {
              await asAnotherRequest(() =>
                builderSave("collection", { workflow: "review" })
              );
            } catch {
              later = "refused";
            }
          }
          return rows;
        });
      try {
        await builderSave("collection", { workflow: null });
      } finally {
        spy.mockRestore();
      }
      // Held off while the earlier save's refresh ran, the later save is made again once it ended.
      expect(later).toBe("refused");
      await builderSave("collection", { workflow: "review" });

      expect((await rowOf("collection"))?.workflow).toBe("review");
      expect(workflowAttachedTo("collection", NEWS)?.workflow.slug).toBe(
        "review"
      );
    });

    it.each(KINDS)(
      "refuses a confirmed schema change adding a password field to a %s on Review, before any DDL",
      async kind => {
        await boot(dialect);
        await make(kind);
        const before = await rowOf(kind);
        const fields = [...FIELDS, { name: "secret", type: "password" }];
        const confirm = {
          fields,
          confirmed: true,
          schemaVersion: Number(before?.schema_version ?? 1),
        };

        await expect(
          kind === "collection"
            ? dispatchCollections(
                {} as ServiceContainer,
                "applySchemaChanges",
                { collectionName: NEWS },
                confirm
              )
            : dispatchSingles(
                "applySingleSchemaChanges",
                { slug: HOME },
                confirm
              )
        ).rejects.toMatchObject({
          publicData: {
            errors: [expect.objectContaining({ path: "workflow" })],
          },
        });

        const after = await rowOf(kind);
        expect(after?.schema_version).toEqual(before?.schema_version);
        expect(JSON.stringify(after?.fields)).not.toContain("secret");
        await expect(
          (app().adapter as unknown as DrizzleAdapter).executeQuery(
            `SELECT secret FROM ${String(before?.table_name)}`
          )
        ).rejects.toThrow();
      }
    );

    it.each(KINDS)(
      "attaches Review again once a confirmed schema change removes the field it fell back for, on a %s",
      async kind => {
        await boot(dialect);
        await make(kind, {
          workflow: undefined,
          fields: [...FIELDS, { name: "secret", type: "password" }],
        });
        // Review named in the definition file and on the row, as a definition `nextly migrate`
        // replayed would leave them: a password field is one its drafts cannot hold, so it falls
        // back.
        const file = join(app().basePath, "ui-schema.json");
        const definition = JSON.parse(readFileSync(file, "utf-8")) as Record<
          string,
          Doc[]
        >;
        const entry = definition[
          kind === "collection" ? "collections" : "singles"
        ]?.find(each => each.slug === SLUG[kind]);
        if (!entry) throw new Error(`no ${SLUG[kind]} in the definition file`);
        Object.assign(entry, { workflow: "review", drafts: true });
        writeFileSync(file, JSON.stringify(definition, null, 2));
        const versions = JSON.stringify(
          resolveBuilderVersions(true, undefined, "review")
        );
        await (app().adapter as unknown as DrizzleAdapter).executeQuery(
          `UPDATE ${TABLE[kind]} SET workflow = 'review', versions = '${versions}' WHERE slug = '${SLUG[kind]}'`
        );
        clearRegistryRowCache();
        await refreshAfterBuilderSave(
          {},
          { kind, slug: SLUG[kind], workflow: "review" }
        );
        expect(workflowFallbackOf(kind, SLUG[kind])?.reason).toBe(
          "cannot-attach"
        );
        const before = await rowOf(kind);

        const confirm = {
          fields: FIELDS,
          confirmed: true,
          schemaVersion: Number(before?.schema_version ?? 1),
          // The drop of the field's column confirmed, as the dialog confirms it.
          eventResolutions: [
            {
              kind: "confirm_drop",
              eventId: `destructive_drop:${String(before?.table_name)}.secret`,
            },
          ],
        };
        await (kind === "collection"
          ? dispatchCollections(
              {} as ServiceContainer,
              "applySchemaChanges",
              { collectionName: NEWS },
              confirm
            )
          : dispatchSingles(
              "applySingleSchemaChanges",
              { slug: HOME },
              confirm
            ));

        expect(JSON.stringify((await rowOf(kind))?.fields)).not.toContain(
          "secret"
        );
        expect(workflowAttachedTo(kind, SLUG[kind])?.workflow.slug).toBe(
          "review"
        );
        expect(workflowFallbackOf(kind, SLUG[kind])).toBeNull();
      }
    );
  }
);

describe.skipIf(!getConfiguredTestDialects().includes("sqlite"))(
  "a collection handed to the Schema Builder whose code entry remains (sqlite)",
  () => {
    it("attaches the workflow its row names, after a save and at the next start", async () => {
      await boot("sqlite", { withHanded: true });
      // The hand-over `nextly db:sync --demote` makes: the Builder's, unlocked, with its mark.
      await new CollectionRegistryService(
        app().adapter as never,
        console as never
      ).updateCollection(
        HANDED,
        { source: "ui", locked: false, configPath: DEMOTED_FROM_CODE },
        { handOver: "builder" }
      );
      // Its Builder definition names Review, as the deploy's `nextly migrate` writes the row.
      const versions = JSON.stringify(
        resolveBuilderVersions(true, undefined, "review")
      );
      await (app().adapter as unknown as DrizzleAdapter).executeQuery(
        `UPDATE dynamic_collections SET workflow = 'review', versions = '${versions}' WHERE slug = '${HANDED}'`
      );
      clearRegistryRowCache();

      // A save through the schema route, which keeps the workflow the row names.
      const request = new Request(
        `http://localhost/api/collections/schema/${HANDED}`,
        {
          method: "PATCH",
          headers: await superAdminSession(),
          body: JSON.stringify({ description: "Handed" }),
        }
      );
      const response = await patchCollectionRoute(request, {
        params: Promise.resolve({ slug: HANDED }),
      });
      expect(response.status).toBe(200);
      const attached = workflowAttachedTo("collection", HANDED);
      expect(attached?.workflow.slug).toBe("review");
      expect(attached?.setInBuilder?.collections).toEqual([HANDED]);

      // The next start, on the same database, with the old entry still in the configuration.
      const adapter = app().adapter;
      clearServices();
      vi.unstubAllEnvs();
      await boot("sqlite", { adapter, withHanded: true });
      expect(workflowAttachedTo("collection", HANDED)?.workflow.slug).toBe(
        "review"
      );
    });
  }
);
