/**
 * A collection or Single made in the Schema Builder names its review workflow, and gets what a
 * code attachment gets.
 *
 * On every dialect, through the Builder's own saves:
 * - the choice is stored in the definition file and mirrored on the registry row, the workflow's
 *   step permissions are seeded, and it is attached as a code attachment is;
 * - an unapproved publish is held back on each door the publish gate guards, and goes through
 *   once approved;
 * - a Single may name a workflow the code attaches;
 * - a save naming a workflow the site does not define is refused and writes nothing.
 * - a save that attaches a workflow stops a scheduled release holding a draft no one reviewed;
 * - a review state that records no workflow (written before the slug was recorded) is stamped
 *   with its collection's at reconciliation, approval kept, so a later change of slug withdraws it.
 *
 * On SQLite, where a deploy boots again on the same database (the harness releases a
 * server-backed one when the next instance boots):
 * - changing the workflow keeps published entries live and reads every draft at the new
 *   workflow's first stage; removing it removes review state, recorded, and frees the draft;
 * - a workflow the code no longer defines, or a collection that no longer keeps drafts: the site
 *   starts, the collection has no workflow, its review state is removed and recorded, and the
 *   fallback is logged and kept for the admin;
 * - an upgrade from a release whose registry has no workflow column attaches nothing;
 * - an upgrade's review states, which record no workflow, are stamped at the start, so a later
 *   change of slug withdraws their approvals.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

import { defineCollection, defineConfig, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { judgeWorkflowsWithBuilderRows } from "../../../di/load-dynamic-tables";
import { getNextly, shutdownNextly } from "../../../init";
import { seedBuilderCollection } from "../../../plugins/__tests__/seed-builder-entity";
import { resetDispatcherForTests } from "../../../route-handler/auth-handler";
import { _resetEnvCache } from "../../../shared/lib/env";
import { refreshAfterBuilderSave } from "../../dynamic-collections/services/builder-workflow-refresh";
import { resolveBuilderVersions } from "../../versions/builder-versions";
import { reviewWorkflow } from "../preset";
import { grantTo } from "../../../__tests__/fixtures/permission-holders";
import { seedPlainAuthor } from "../../releases/__tests__/helpers/live-author";
import { clearServices, shutdownServices } from "../../../di/register";
import { reconcileCore } from "../../schema/migrate/core-reconcile";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { dispatchSingles } from "../../../dispatcher/handlers/single-dispatcher";
import { wrapCollectionsForPlugin } from "../../../plugins/service-opts";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { CollectionService } from "../../collections/services/collection-service";
import { defineWorkflow } from "../define-workflow";
import { followWorkflowsAfterMigrate } from "../../../cli/commands/follow-workflows";
import { workflowDefinitionHash } from "../hash";
import { restampReviewStates } from "../review-state-repository";
import { followRegisteredWorkflows } from "../follow-registered";
import {
  publishWorkflows,
  registeredWorkflows,
  workflowAttachedTo,
  workflowFallbackOf,
  type WorkflowFallback,
} from "../registry";
import type { Workflow } from "../types";
import { takeWorkflowStep, type WorkflowCaller } from "../steps";

import {
  arrange,
  hardCodes,
  LATER,
  releaseState,
  stoppedNotices,
} from "./helpers/release-approval-harness";
import {
  partOf,
  person,
  seedState,
  stateOf,
  versionOf,
  workflowEvents,
} from "./helpers/step-harness";

/** Slugs of this file's own, so files sharing a database never share a table. */
const NEWS = "bw_news";
const HOME = "bw_home";
const MEMOS = "bw_memos";

/** A workflow the code defines, attached to Memos, which a Builder entity may name too. */
const legal = defineWorkflow({
  slug: "legal",
  label: "Legal check",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "cleared", label: "Cleared", allowsPublish: true },
  ],
  steps: [
    {
      name: "clear",
      label: "Clear",
      kind: "approve",
      from: "draft",
      to: "cleared",
      permission: "clear",
    },
  ],
});

/** A code workflow sharing a stage name (`approved`) with the built-in Review. */
const twin = defineWorkflow({
  slug: "twin",
  label: "Twin",
  stages: [
    { name: "drafting", label: "Drafting" },
    { name: "approved", label: "Approved", allowsPublish: true },
  ],
  steps: [
    {
      name: "approve",
      label: "Approve",
      kind: "approve",
      from: "drafting",
      to: "approved",
      permission: "approve",
    },
  ],
});

const twins = defineCollection({
  slug: "bw_twins",
  status: true,
  versions: { drafts: true },
  workflow: twin,
  fields: [text({ name: "title" })],
});

const memos = defineCollection({
  slug: MEMOS,
  status: true,
  versions: { drafts: true },
  workflow: legal,
  fields: [text({ name: "title" })],
});

/** The built-in Review's definition under another slug: its definition hash is Review's. */
const echo = reviewWorkflow({ slug: "echo" });

/** Review's definition under `slug`, its review stage renamed (`renamedFrom`): a rename alone. */
const reviewRenamed = (slug: string) =>
  defineWorkflow({
    slug,
    label: "Review",
    stages: [
      { name: "drafting", label: "Drafting" },
      { name: "underReview", label: "In review", renamedFrom: "inReview" },
      { name: "approved", label: "Approved", allowsPublish: true },
    ],
    steps: [
      {
        name: "submit",
        label: "Submit for review",
        kind: "submit",
        from: "drafting",
        to: "underReview",
      },
      {
        name: "approve",
        label: "Approve",
        kind: "approve",
        from: "underReview",
        to: "approved",
        permission: "approve",
        primary: true,
      },
      {
        name: "requestChanges",
        label: "Request changes",
        kind: "request-changes",
        from: ["underReview", "approved"],
        to: "drafting",
        permission: "approve",
      },
    ],
    onEdit: { to: "underReview" },
    afterPublish: "drafting",
  });

/** A code collection, attached in one configuration to `desk` and in the next to `echo`. */
const CODED = "bw_coded";
const coded = (workflow: Workflow) =>
  defineCollection({
    slug: CODED,
    status: true,
    versions: { drafts: true },
    workflow,
    fields: [text({ name: "title" })],
  });

type Doc = Record<string, unknown>;

let current: TestNextly | undefined;
const warned: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await current?.destroy();
  current = undefined;
  warned.length = 0;
});

const app = (): TestNextly => {
  if (!current) throw new Error("not booted");
  return current;
};

/** A logger that keeps what a start warns of. */
const logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: (message: unknown) => {
    warned.push(String(message));
  },
  error: () => undefined,
};

/** Boots with Memos (on `legal`) in code, and, where `withLegal` is false, without either. */
async function boot(
  dialect: TestDialect,
  options: {
    adapter?: TestNextly["adapter"];
    withLegal?: boolean;
    /** Code collections beside Memos and Twins. */
    alsoCollections?: ReturnType<typeof defineCollection>[];
    /** The workflows the configuration lists. */
    workflows?: ReturnType<typeof reviewWorkflow>[];
  } = {}
): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    logger: logger as never,
    collections: [
      ...(options.withLegal === false ? [] : [memos, twins]),
      ...(options.alsoCollections ?? []),
    ],
    ...(options.workflows ? { workflows: options.workflows } : {}),
    ...(options.adapter ? { adapter: options.adapter } : {}),
  });
  expect(current.adapter.dialect).toBe(dialect);
  // The Builder applies what it saves only in development.
  vi.stubEnv("NODE_ENV", "development");
  return current;
}

/** Boots again on the same database, as a deploy's start does (SQLite only). */
async function redeploy(
  options: Omit<Parameters<typeof boot>[1] & object, "adapter"> = {}
) {
  const adapter = app().adapter;
  clearServices();
  vi.unstubAllEnvs();
  return boot("sqlite", { adapter, ...options });
}

/** Creates a Builder collection through the Builder's own route. */
async function builderCollection(slug: string, settings: Doc): Promise<void> {
  await dispatchCollections(
    {} as ServiceContainer,
    "createCollection",
    {},
    {
      name: slug,
      label: "News",
      fields: [{ name: "title", type: "text" }],
      ...settings,
    }
  );
}

/** Saves a Builder collection's settings through the Builder's own route. */
async function builderUpdate(slug: string, settings: Doc): Promise<void> {
  await dispatchCollections(
    {} as ServiceContainer,
    "updateCollection",
    { collectionName: slug },
    settings
  );
}

/** The registry row as stored. */
async function rowOf(table: string, slug: string): Promise<Doc | undefined> {
  const rows = await (
    app().adapter as unknown as DrizzleAdapter
  ).executeQuery<Doc>(`SELECT * FROM ${table} WHERE slug = '${slug}'`);
  return rows[0];
}

/** The definition file the Builder wrote. */
function definition(): {
  collections: Doc[];
  singles: Doc[];
} {
  return JSON.parse(
    readFileSync(join(app().basePath, "ui-schema.json"), "utf-8")
  ) as { collections: Doc[]; singles: Doc[] };
}

/** The permissions stored for `slug`, by slug. */
async function permissionsOf(slug: string): Promise<string[]> {
  const rows = await (app().adapter as unknown as DrizzleAdapter).executeQuery<{
    slug: string;
  }>(`SELECT slug FROM permissions WHERE slug LIKE '%-${slug}'`);
  return rows.map(row => row.slug).sort();
}

const handlerOf = () =>
  app().getService("collectionsHandler") as CollectionsHandler;

/** A never-published document of `slug`, stored as a draft by trusted code. */
async function draftOf(slug: string): Promise<string> {
  const created = await handlerOf().createEntry(
    { collectionName: slug, overrideAccess: true },
    { title: "First" }
  );
  const id = (created.data as { id?: string } | undefined)?.id;
  if (typeof id !== "string") {
    throw new Error(`no draft of ${slug}: ${created.message}`);
  }
  return id;
}

/** The status the row stores for a document. */
async function storedStatus(slug: string, id: string): Promise<unknown> {
  const doc = (await app().nextly.findByID({
    collection: slug as never,
    id,
    overrideAccess: true,
    status: "all",
  } as never)) as Doc | null;
  return doc?.status;
}

/** Whether a registry row's history keeps drafts: its JSON as a string on SQLite, an object elsewhere. */
function draftsKept(row: Doc | undefined): boolean {
  const raw = row?.versions;
  const versions = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
    drafts?: { enabled?: boolean };
  } | null;
  return versions?.drafts?.enabled === true;
}

/** The title a visitor reads: the live row's. */
async function liveTitle(slug: string, id: string): Promise<unknown> {
  const doc = (await app().nextly.findByID({
    collection: slug as never,
    id,
    overrideAccess: true,
  } as never)) as Doc | null;
  return doc?.title;
}

/** Whether a call was refused: a thrown error, or an answer that says it failed. */
async function refusedBy(call: () => Promise<unknown>): Promise<boolean> {
  try {
    const answer = (await call()) as { success?: unknown } | null;
    return answer !== null && answer.success === false;
  } catch {
    return true;
  }
}

/** Takes `step` on a collection document's shared part. */
async function take(
  slug: string,
  id: string,
  step: string,
  caller: WorkflowCaller
) {
  const state = await stateOf(app(), partOf(slug, id, null));
  return takeWorkflowStep(app().adapter, {
    document: { scopeKind: "collection", scopeSlug: slug, entryId: id },
    step,
    parts: [null],
    seen: [
      {
        part: null,
        revision: state?.revision ?? 0,
        version: await versionOf(app(), slug, id, null),
      },
    ],
    caller,
  });
}

/** A draft of `slug` submitted and approved by Rita, who holds `approve` on it. */
async function approvedDraft(slug: string): Promise<string> {
  const rita = await person(app(), `rita-${slug}`, [["approve", slug]]);
  const id = await draftOf(slug);
  await take(slug, id, "submit", { kind: "system" });
  await take(slug, id, "approve", rita);
  expect(
    (await stateOf(app(), partOf(slug, id, null)))?.approval
  ).not.toBeNull();
  return id;
}

/** The workflow slug the part's stored review state was written under, as the row holds it. */
async function stampOf(slug: string, id: string): Promise<unknown> {
  const rows = await (
    app().adapter as unknown as DrizzleAdapter
  ).executeQuery<Doc>(
    `SELECT workflow FROM nextly_review_states WHERE scope_slug = '${slug}' AND entry_id = '${id}'`
  );
  return rows[0]?.workflow;
}

/**
 * A release, scheduled far ahead, that publishes `id` of `slug`, its member added by an author
 * who may write it.
 */
async function arrangeRelease(slug: string, id: string) {
  const author = await seedPlainAuthor(app());
  for (const action of ["read", "update", "publish", "unpublish"]) {
    await grantTo(app(), author, action, [slug]);
  }
  return arrange(
    app(),
    [
      {
        scopeKind: "collection",
        scopeSlug: slug,
        entryId: id,
        action: "publish",
      },
    ],
    LATER,
    { author }
  );
}

/** Each door the publish gate guards, publishing a whole document of `slug`. */
const DOORS: ReadonlyArray<{
  name: string;
  publish: (slug: string, id: string) => Promise<unknown>;
}> = [
  {
    name: "Direct API publish, trusted",
    publish: (slug, id) =>
      app().nextly.publish({
        collection: slug as never,
        id,
        locales: "all",
        data: { _overwrite: true },
      }),
  },
  {
    name: "Direct API update carrying a status, trusted",
    publish: (slug, id) =>
      app().nextly.update({
        collection: slug as never,
        id,
        data: { status: "published", _overwrite: true },
      } as never),
  },
  {
    name: "the collections handler's update carrying a status",
    publish: (slug, id) =>
      handlerOf().updateEntry(
        { collectionName: slug, entryId: id, overrideAccess: true },
        { status: "published", _overwrite: true }
      ),
  },
  {
    name: "a plugin's service update carrying a status",
    publish: (slug, id) =>
      wrapCollectionsForPlugin(
        app().getService("collectionService") as unknown as CollectionService
      ).updateEntry(
        slug,
        id,
        { status: "published", _overwrite: true },
        { as: "system" }
      ),
  },
];

describe.each(getConfiguredTestDialects())(
  "a Schema Builder collection names its review workflow (%s)",
  dialect => {
    it("stores the built-in Review in the definition file and on the row, seeds its step permissions, and attaches it", async () => {
      await boot(dialect);
      await builderCollection(NEWS, {
        status: true,
        versions: true,
        workflow: "review",
      });

      const entry = definition().collections.find(each => each.slug === NEWS);
      expect(entry).toMatchObject({
        status: true,
        versions: true,
        workflow: "review",
      });
      expect((await rowOf("dynamic_collections", NEWS))?.workflow).toBe(
        "review"
      );

      const attached = workflowAttachedTo("collection", NEWS);
      expect(attached?.workflow.slug).toBe("review");
      expect(attached?.builtIn).toBe(true);
      expect(attached?.setInBuilder?.collections).toEqual([NEWS]);

      // The step the built-in Review names a permission for, seeded as a code attachment's is.
      expect(await permissionsOf(NEWS)).toContain(`approve-${NEWS}`);
    });

    it("writes the choice on the row outside development too, where the save runs nothing and the deploy's migrate applies its files", async () => {
      await boot(dialect);
      vi.unstubAllEnvs();
      await builderCollection(NEWS, {
        status: true,
        versions: true,
        workflow: "review",
      });

      const row = await rowOf("dynamic_collections", NEWS);
      expect(row?.migration_status).toBe("pending");
      expect(row?.workflow).toBe("review");
      expect(
        definition().collections.find(each => each.slug === NEWS)
      ).toMatchObject({ workflow: "review" });
    });

    it.each(DOORS.map(door => [door.name, door] as const))(
      "holds back an unapproved publish, and lets it through once approved: %s",
      async (_name, door) => {
        await boot(dialect);
        await builderCollection(NEWS, {
          status: true,
          versions: true,
          workflow: "review",
        });
        const held = await draftOf(NEWS);

        expect(await refusedBy(() => door.publish(NEWS, held))).toBe(true);
        expect(await storedStatus(NEWS, held)).not.toBe("published");

        const rita = await person(app(), "rita", [["approve", NEWS]]);
        const approved = await draftOf(NEWS);
        await take(NEWS, approved, "submit", { kind: "system" });
        await take(NEWS, approved, "approve", rita);
        await door.publish(NEWS, approved);
        expect(await storedStatus(NEWS, approved)).toBe("published");
      }
    );

    it("lets a Builder Single name a workflow the code attaches, stored, seeded and attached", async () => {
      await boot(dialect);
      await dispatchSingles(
        "createSingle",
        {},
        {
          slug: HOME,
          label: "Home",
          status: true,
          versions: true,
          workflow: "legal",
          fields: [{ name: "headline", type: "text" }],
        }
      );

      expect(
        definition().singles.find(each => each.slug === HOME)
      ).toMatchObject({ workflow: "legal" });
      expect((await rowOf("dynamic_singles", HOME))?.workflow).toBe("legal");
      const attached = workflowAttachedTo("single", HOME);
      expect(attached?.workflow.slug).toBe("legal");
      expect(attached?.definitionHash).toBe(workflowDefinitionHash(legal));
      expect(attached?.collections).toEqual([MEMOS]);
      expect(attached?.setInBuilder?.singles).toEqual([HOME]);
      expect(await permissionsOf(HOME)).toContain(`clear-${HOME}`);
    });

    it("refuses switching history off while it names a workflow, and stores nothing", async () => {
      await boot(dialect);
      await builderCollection(NEWS, {
        status: true,
        versions: true,
        workflow: "review",
      });

      await expect(
        builderUpdate(NEWS, { versions: false })
      ).rejects.toMatchObject({
        publicData: { errors: [expect.objectContaining({ path: "workflow" })] },
      });
      const row = await rowOf("dynamic_collections", NEWS);
      expect(row?.workflow).toBe("review");
      expect(draftsKept(row)).toBe(true);
      expect(workflowAttachedTo("collection", NEWS)?.workflow.slug).toBe(
        "review"
      );
    });

    it("withdraws an approval when the collection changes to a workflow of another slug with the same definition", async () => {
      expect(workflowDefinitionHash(echo)).toBe(
        workflowDefinitionHash(reviewWorkflow())
      );
      await boot(dialect, { workflows: [echo] });
      await builderCollection(NEWS, {
        status: true,
        versions: true,
        workflow: "review",
      });
      const id = await approvedDraft(NEWS);

      await builderUpdate(NEWS, { workflow: "echo" });

      expect(workflowAttachedTo("collection", NEWS)?.workflow.slug).toBe(
        "echo"
      );
      expect(await stateOf(app(), partOf(NEWS, id, null))).toBeNull();
      expect(
        (await workflowEvents(app(), NEWS, id)).map(event => event.kind)
      ).toContain("workflow-detached");
      expect(await refusedBy(() => DOORS[0]!.publish(NEWS, id))).toBe(true);
      expect(await storedStatus(NEWS, id)).not.toBe("published");
    });

    it("keeps an approval when the same workflow is saved again", async () => {
      await boot(dialect, { workflows: [echo] });
      await builderCollection(NEWS, {
        status: true,
        versions: true,
        workflow: "review",
      });
      const id = await approvedDraft(NEWS);

      await builderUpdate(NEWS, { workflow: "review" });

      expect(
        (await stateOf(app(), partOf(NEWS, id, null)))?.approval
      ).not.toBeNull();
      await DOORS[0]!.publish(NEWS, id);
      expect(await storedStatus(NEWS, id)).toBe("published");
    });

    it("stamps a state that records no workflow with its collection's at reconciliation, approval kept, so a later change of slug withdraws it", async () => {
      await boot(dialect, { workflows: [echo] });
      await builderCollection(NEWS, {
        status: true,
        versions: true,
        workflow: "review",
      });
      const id = await approvedDraft(NEWS);
      // A review state written before the release that records the workflow.
      await (app().adapter as unknown as DrizzleAdapter).executeQuery(
        "UPDATE nextly_review_states SET workflow = NULL"
      );

      // The reconciliation a start runs, on the workflows it registered.
      await followRegisteredWorkflows(
        app().adapter as unknown as DrizzleAdapter,
        registeredWorkflows()
      );

      expect(await stampOf(NEWS, id)).toBe("review");
      expect(
        (await stateOf(app(), partOf(NEWS, id, null)))?.approval
      ).not.toBeNull();

      // The same definition under another slug: the approval is withdrawn.
      await builderUpdate(NEWS, { workflow: "echo" });

      expect(await stateOf(app(), partOf(NEWS, id, null))).toBeNull();
      expect(await refusedBy(() => DOORS[0]!.publish(NEWS, id))).toBe(true);
      expect(await storedStatus(NEWS, id)).not.toBe("published");
    });

    it("stops a scheduled release holding an unreviewed draft when a save attaches a workflow", async () => {
      await boot(dialect);
      await builderCollection(NEWS, { status: true, versions: true });
      const id = await draftOf(NEWS);
      const arranged = await arrangeRelease(NEWS, id);
      expect(await hardCodes(app(), arranged.releaseId)).toEqual([]);

      await builderUpdate(NEWS, { workflow: "review" });

      expect(await releaseState(app(), arranged.releaseId)).toBe("blocked");
      expect(await stoppedNotices(app(), arranged)).toBe(1);
      expect(await hardCodes(app(), arranged.releaseId)).toEqual([
        "NOT_APPROVED",
      ]);
    });

    it("records on every review-state write the workflow it was written under", async () => {
      await boot(dialect);
      await builderCollection(NEWS, {
        status: true,
        versions: true,
        workflow: "review",
      });
      const db = app().adapter as unknown as DrizzleAdapter;
      const clear = (id: string) =>
        db.executeQuery(
          `UPDATE nextly_review_states SET workflow = NULL WHERE entry_id = '${id}'`
        );
      const rita = await person(app(), "rita", [["approve", NEWS]]);
      const id = await draftOf(NEWS);

      // A part's first review state.
      await take(NEWS, id, "submit", { kind: "system" });
      expect(await stampOf(NEWS, id)).toBe("review");
      // A step on a state that holds none yet.
      await clear(id);
      await take(NEWS, id, "approve", rita);
      expect(await stampOf(NEWS, id)).toBe("review");
      // A definition's states pointed at another hash.
      await clear(id);
      const hash = workflowDefinitionHash(reviewWorkflow());
      await restampReviewStates(
        db,
        { scopeKind: "collection", scopeSlug: NEWS },
        hash,
        hash,
        "review"
      );
      expect(await stampOf(NEWS, id)).toBe("review");
    });

    it("refuses a save naming a workflow the site does not define, and writes nothing", async () => {
      await boot(dialect);

      await expect(
        builderCollection(NEWS, {
          status: true,
          versions: true,
          workflow: "gone",
        })
      ).rejects.toMatchObject({
        publicData: { errors: [expect.objectContaining({ path: "workflow" })] },
      });
      expect(await rowOf("dynamic_collections", NEWS)).toBeUndefined();
      expect(workflowAttachedTo("collection", NEWS)).toBeUndefined();
    });
  }
);

describe.skipIf(!getConfiguredTestDialects().includes("sqlite"))(
  "a deploy that changes a Builder collection's workflow (sqlite)",
  () => {
    /** News on Review, with one published entry and one draft in review. */
    async function newsInReview() {
      await boot("sqlite");
      await builderCollection(NEWS, {
        status: true,
        versions: true,
        workflow: "review",
      });
      const rita = await person(app(), "rita", [["approve", NEWS]]);
      const live = await draftOf(NEWS);
      await take(NEWS, live, "submit", { kind: "system" });
      await take(NEWS, live, "approve", rita);
      await app().nextly.publish({
        collection: NEWS as never,
        id: live,
        locales: "all",
        data: { _overwrite: true },
      });
      const draft = await draftOf(NEWS);
      await take(NEWS, draft, "submit", { kind: "system" });
      expect(await storedStatus(NEWS, live)).toBe("published");
      expect((await stateOf(app(), partOf(NEWS, draft, null)))?.stage).toBe(
        "inReview"
      );
      return { live, draft };
    }

    it("changing it keeps published entries live and reads every draft at the new first stage", async () => {
      const { live, draft } = await newsInReview();

      await builderUpdate(NEWS, { workflow: "legal" });

      expect(workflowAttachedTo("collection", NEWS)?.definitionHash).toBe(
        workflowDefinitionHash(legal)
      );
      expect(await storedStatus(NEWS, live)).toBe("published");
      // `inReview` is no stage of Legal's: the part reads at its first stage, and its publish is
      // held there.
      const { reviewStateOf } = await import("../review-api");
      const shown = await reviewStateOf(
        app().adapter,
        {
          scopeKind: "collection",
          scopeSlug: NEWS,
          entryId: draft,
        },
        { kind: "system" }
      );
      expect(shown.workflow?.slug).toBe("legal");
      expect(shown.parts).toEqual([
        expect.objectContaining({
          part: null,
          stage: "draft",
          publishable: false,
          approval: null,
        }),
      ]);
      expect(await refusedBy(() => DOORS[0]!.publish(NEWS, draft))).toBe(true);
    });

    it("removing it removes review state, recorded, and frees the draft to publish", async () => {
      const { live, draft } = await newsInReview();

      await builderUpdate(NEWS, { workflow: null });

      expect(
        definition().collections.find(each => each.slug === NEWS)
      ).not.toHaveProperty("workflow");
      expect(
        (await rowOf("dynamic_collections", NEWS))?.workflow ?? null
      ).toBeNull();
      expect(workflowAttachedTo("collection", NEWS)).toBeUndefined();
      expect(await stateOf(app(), partOf(NEWS, draft, null))).toBeNull();
      expect(
        (await workflowEvents(app(), NEWS, draft)).map(event => event.kind)
      ).toContain("workflow-detached");
      expect(await storedStatus(NEWS, live)).toBe("published");
      await DOORS[0]!.publish(NEWS, draft);
      expect(await storedStatus(NEWS, draft)).toBe("published");
    });

    it("starts with no workflow where the code no longer defines it: review state removed and recorded, the fallback logged and kept", async () => {
      await boot("sqlite");
      await builderCollection(NEWS, {
        status: true,
        versions: true,
        workflow: "legal",
      });
      const draft = await draftOf(NEWS);
      await seedState(app(), partOf(NEWS, draft, null), "draft", {
        definitionHash: workflowDefinitionHash(legal),
      });

      await redeploy({ withLegal: false });

      expect(workflowAttachedTo("collection", NEWS)).toBeUndefined();
      const fallback = workflowFallbackOf("collection", NEWS);
      expect(fallback).toMatchObject({
        slug: NEWS,
        workflow: "legal",
        reason: "missing",
      } satisfies Partial<WorkflowFallback>);
      expect(warned).toContainEqual(
        expect.stringContaining(
          `Collection \`${NEWS}\` names the workflow \`legal\` in ./ui-schema.json`
        )
      );
      expect(await stateOf(app(), partOf(NEWS, draft, null))).toBeNull();
      expect(
        (await workflowEvents(app(), NEWS, draft)).map(event => event.kind)
      ).toContain("workflow-detached");
      await DOORS[0]!.publish(NEWS, draft);
      expect(await storedStatus(NEWS, draft)).toBe("published");
    });

    it("says the workflow a Single and a collection fell back from on the Schema Builder's own schema reads", async () => {
      await boot("sqlite");
      await builderCollection(NEWS, {
        status: true,
        versions: true,
        workflow: "legal",
      });
      await dispatchSingles(
        "createSingle",
        {},
        {
          slug: HOME,
          label: "Home",
          status: true,
          versions: true,
          workflow: "legal",
          fields: [{ name: "headline", type: "text" }],
        }
      );

      await redeploy({ withLegal: false });

      const read = async (answer: Promise<unknown>) =>
        (await (answer as Promise<Response>)).json() as Promise<Doc>;
      const single = await read(
        dispatchSingles("getSingleSchema", { slug: HOME }, undefined)
      );
      const collection = await read(
        dispatchCollections(
          {} as ServiceContainer,
          "getCollection",
          { collectionName: NEWS },
          undefined
        )
      );
      for (const [kind, slug, doc] of [
        ["single", HOME, single],
        ["collection", NEWS, collection],
      ] as const) {
        expect(doc.workflow, kind).toBeNull();
        expect(doc.workflowFallback, kind).toMatchObject({
          kind,
          slug,
          workflow: "legal",
          reason: "missing",
        });
      }
    });

    it("withdraws an approval when a restart attaches a code collection to a workflow of another slug with the same definition", async () => {
      const desk = reviewWorkflow({ slug: "desk" });
      expect(workflowDefinitionHash(desk)).toBe(workflowDefinitionHash(echo));
      await boot("sqlite", { alsoCollections: [coded(desk)] });
      const id = await approvedDraft(CODED);

      await redeploy({ alsoCollections: [coded(echo)] });

      expect(workflowAttachedTo("collection", CODED)?.workflow.slug).toBe(
        "echo"
      );
      expect(await stateOf(app(), partOf(CODED, id, null))).toBeNull();
      expect(await refusedBy(() => DOORS[0]!.publish(CODED, id))).toBe(true);
    });

    it("keeps the recorded workflow through a `nextly migrate` rename in a fresh process, so a later switch still withdraws", async () => {
      const desk = reviewWorkflow({ slug: "desk" });
      await boot("sqlite", { alsoCollections: [coded(desk)] });
      const id = await approvedDraft(CODED);

      // `nextly migrate` in a process of its own: nothing published, the renamed definition judged.
      const deskRenamed = reviewRenamed("desk");
      const previous = publishWorkflows(new Map());
      try {
        await followWorkflowsAfterMigrate(
          defineConfig({ collections: [memos, twins, coded(deskRenamed)] }),
          null,
          app().adapter,
          logger as never
        );
      } finally {
        publishWorkflows(previous);
      }
      expect(await stampOf(CODED, id)).toBe("desk");
      expect(
        (await stateOf(app(), partOf(CODED, id, null)))?.approval
      ).not.toBeNull();

      // The same definition under another slug, at the next start: the approval is withdrawn.
      await redeploy({ alsoCollections: [coded(reviewRenamed("echo"))] });

      expect(await stateOf(app(), partOf(CODED, id, null))).toBeNull();
      expect(await refusedBy(() => DOORS[0]!.publish(CODED, id))).toBe(true);
    });

    it("withdraws nothing on an upgrade, where every review state records no workflow yet", async () => {
      await boot("sqlite");
      await builderCollection(NEWS, {
        status: true,
        versions: true,
        workflow: "review",
      });
      const id = await approvedDraft(NEWS);
      // A review state written before the release that records the workflow.
      await (app().adapter as unknown as DrizzleAdapter).executeQuery(
        "UPDATE nextly_review_states SET workflow = NULL"
      );

      await redeploy();

      expect(
        (await stateOf(app(), partOf(NEWS, id, null)))?.approval
      ).not.toBeNull();
      await DOORS[0]!.publish(NEWS, id);
      expect(await storedStatus(NEWS, id)).toBe("published");
    });

    it("stamps an upgraded state at the start, approval kept, so a later change of slug withdraws it", async () => {
      const desk = reviewWorkflow({ slug: "desk" });
      await boot("sqlite", { alsoCollections: [coded(desk)] });
      const id = await approvedDraft(CODED);
      // A review state written before the release that records the workflow.
      await (app().adapter as unknown as DrizzleAdapter).executeQuery(
        "UPDATE nextly_review_states SET workflow = NULL"
      );

      await redeploy({ alsoCollections: [coded(desk)] });

      expect(await stampOf(CODED, id)).toBe("desk");
      expect(
        (await stateOf(app(), partOf(CODED, id, null)))?.approval
      ).not.toBeNull();

      // The same definition under another slug, at the next start: the approval is withdrawn.
      await redeploy({ alsoCollections: [coded(echo)] });

      expect(await stateOf(app(), partOf(CODED, id, null))).toBeNull();
      expect(await refusedBy(() => DOORS[0]!.publish(CODED, id))).toBe(true);
    });

    it("starts with no workflow where the collection no longer keeps drafts", async () => {
      await boot("sqlite");
      await builderCollection(NEWS, {
        status: true,
        versions: true,
        workflow: "review",
      });
      // History turned off outside the Builder, as a hand-edited definition replayed by `nextly
      // migrate` would leave it.
      await (app().adapter as unknown as DrizzleAdapter).executeQuery(
        `UPDATE dynamic_collections SET versions = NULL WHERE slug = '${NEWS}'`
      );

      await redeploy();

      expect(workflowAttachedTo("collection", NEWS)).toBeUndefined();
      expect(workflowFallbackOf("collection", NEWS)).toMatchObject({
        reason: "cannot-attach",
        rule: "drafts",
        why: "it does not keep drafts: turn on Status and Version history for this collection in the Schema Builder.",
      });
    });

    it("attaches nothing on an upgrade from a release whose registry has no workflow column", async () => {
      await boot("sqlite");
      await builderCollection(NEWS, { status: true, versions: true });
      const draft = await draftOf(NEWS);
      // The definition file as the previous release wrote it: no workflow key.
      expect(
        definition().collections.find(each => each.slug === NEWS)
      ).not.toHaveProperty("workflow");
      // The registry as the previous release left it.
      for (const table of ["dynamic_collections", "dynamic_singles"]) {
        await (app().adapter as unknown as DrizzleAdapter).executeQuery(
          `ALTER TABLE ${table} DROP COLUMN workflow`
        );
      }

      // The upgrade's `nextly migrate` brings the core tables up, the column added empty.
      await reconcileCore({
        db: app().adapter.getDrizzle(),
        dialect: "sqlite",
        logger: { info: () => {}, warn: () => {} },
      });
      expect(
        (await rowOf("dynamic_collections", NEWS))?.workflow ?? null
      ).toBeNull();

      await redeploy();

      expect(workflowAttachedTo("collection", NEWS)).toBeUndefined();
      expect(workflowFallbackOf("collection", NEWS)).toBeNull();
      // Publishing works as it did before the upgrade.
      await DOORS[0]!.publish(NEWS, draft);
      expect(await storedStatus(NEWS, draft)).toBe("published");
    });

    it("a change to another workflow and back never revives an earlier approval", async () => {
      const { draft } = await newsInReview();
      const rita = await person(app(), "ann", [["approve", NEWS]]);
      await take(NEWS, draft, "approve", rita);
      expect(
        (await stateOf(app(), partOf(NEWS, draft, null)))?.approval
      ).not.toBeNull();

      // To Twin, which has a stage of the same name, and back to Review before any restart.
      await builderUpdate(NEWS, { workflow: "twin" });
      await builderUpdate(NEWS, { workflow: "review" });

      expect(
        (await stateOf(app(), partOf(NEWS, draft, null)))?.approval ?? null
      ).toBeNull();
      expect(await refusedBy(() => DOORS[0]!.publish(NEWS, draft))).toBe(true);
      expect(await storedStatus(NEWS, draft)).not.toBe("published");
    });

    it("removing it leaves drafts on: an edit held as a draft stays, and publishing promotes it", async () => {
      const { live } = await newsInReview();
      // An edit to the live entry, held as a working draft beside it.
      await handlerOf().updateEntry(
        { collectionName: NEWS, entryId: live, overrideAccess: true },
        { title: "Edited", _overwrite: true }
      );
      expect(await liveTitle(NEWS, live)).toBe("First");

      await builderUpdate(NEWS, { workflow: null });

      const entry = definition().collections.find(each => each.slug === NEWS);
      expect(entry).not.toHaveProperty("workflow");
      expect(entry).toMatchObject({ drafts: true });
      expect(draftsKept(await rowOf("dynamic_collections", NEWS))).toBe(true);
      await DOORS[0]!.publish(NEWS, live);
      expect(await liveTitle(NEWS, live)).toBe("Edited");
    });

    it("removes no review state when a registry read fails", async () => {
      await boot("sqlite");
      await builderCollection(NEWS, {
        status: true,
        versions: true,
        workflow: "review",
      });
      const draft = await draftOf(NEWS);
      await take(NEWS, draft, "submit", { kind: "system" });
      const adapter = app().adapter as unknown as DrizzleAdapter;
      const read = adapter.executeQuery.bind(adapter);
      const failing = vi
        .spyOn(adapter, "executeQuery")
        .mockImplementation(((sql: string, ...rest: unknown[]) =>
          /from\s+dynamic_collections/i.test(sql)
            ? Promise.reject(new Error("connection reset"))
            : read(sql, ...(rest as []))) as never);

      await expect(
        judgeWorkflowsWithBuilderRows(adapter, {}, null)
      ).rejects.toThrow("connection reset");
      // The save's refresh judges again: it must not follow a judgement made without the rows.
      await refreshAfterBuilderSave(
        { workflow: "review" },
        { kind: "collection", slug: NEWS }
      );
      failing.mockRestore();

      expect((await stateOf(app(), partOf(NEWS, draft, null)))?.stage).toBe(
        "inReview"
      );
    });

    it("gives a start through getNextly the workflows the configuration lists", async () => {
      const dir = mkdtempSync(join(tmpdir(), "nextly-bw-listed-"));
      const url = `file:${join(dir, "listed.db")}`;
      try {
        // A site the Builder made: News names `legal`, which only the configuration lists, and
        // Notes names `review`, which the configuration's own Review takes the place of.
        const setup = (await createAdapter({
          type: "sqlite",
          url,
        } as Parameters<typeof createAdapter>[0])) as DrizzleAdapter;
        await createTestNextly({ adapter: setup as never });
        for (const [slug, workflow] of [
          [NEWS, "legal"],
          ["bw_notes", "review"],
        ] as const) {
          await seedBuilderCollection(setup, {
            slug,
            fields: [{ name: "headline", type: "text" }],
            status: true,
            versions: resolveBuilderVersions(true, undefined, workflow),
          });
          await setup.executeQuery(
            `UPDATE dynamic_collections SET workflow = '${workflow}' WHERE slug = '${slug}'`
          );
        }
        await shutdownServices();
        await setup.disconnect();

        vi.stubEnv("DB_DIALECT", "sqlite");
        vi.stubEnv("DATABASE_URL", url);
        _resetEnvCache();
        const ownReview = reviewWorkflow({ label: "Editorial review" });
        await getNextly({
          config: defineConfig({ workflows: [legal, ownReview] }),
        });

        expect(workflowAttachedTo("collection", NEWS)?.workflow.slug).toBe(
          "legal"
        );
        expect(workflowFallbackOf("collection", NEWS)).toBeNull();
        const notes = workflowAttachedTo("collection", "bw_notes");
        expect(notes?.workflow.label).toBe("Editorial review");
        expect(notes?.builtIn).toBeUndefined();
      } finally {
        await shutdownNextly();
        await shutdownServices();
        resetDispatcherForTests();
        vi.unstubAllEnvs();
        _resetEnvCache();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
);
