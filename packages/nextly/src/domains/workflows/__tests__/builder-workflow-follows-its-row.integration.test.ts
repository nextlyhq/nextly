/**
 * A Schema Builder collection's or Single's review workflow governs its publishes as its registry
 * row names it, where the judgement in force records the entity as fallen back from another
 * workflow, or as fallen back from its workflow for not keeping drafts while its row keeps them.
 *
 * Each case starts from a judgement that records a Builder collection (and a Single, where the
 * case names one) as fallen back from `copyedit`, a workflow the configuration in force does not
 * define, beside a second collection the judgement records nothing for; and, where the case asks
 * for them, a Builder collection and a Single on the built-in Review whose rows keep no history,
 * recorded as fallen back from Review by the `drafts` rule. The first row then names Review, and
 * the others come to keep drafts:
 * - through the registry upsert `nextly migrate` applies from the Schema Builder's definition file
 *   (`buildCollectionMetadataUpsert`), with no judgement made in this process: the publish gate
 *   holds a never-approved draft back with `NOT_APPROVED` on the early ask, under the lock and
 *   through the Direct API, and a release's approval check holds it as a member, as for a row the
 *   judgement records nothing for;
 * - through the exported collections service (`DynamicCollectionService.updateCollectionMetadata`)
 *   or the Single registry (`updateSingle`): the workflows are judged again once the write commits,
 *   Review is attached, and the draft is held as Review holds it;
 * - and a restore from the trash keeps an entry's review state as kept while the judgement in
 *   force records the fallback.
 *
 * The controls: a row the judgement records nothing for is held alike; a row judged again, with
 * Review attached, is held alike; a write that sends the workflow, or the drafts settings, the row
 * holds judges nothing again, and a Schema Builder save of the drafts settings is judged once; a
 * row naming the workflow the fallback names, or one this process does not offer, has no workflow,
 * so its drafts publish; and so does a row that keeps drafts where the fallback recorded for it is
 * the `attachment` or `fields` rule's, which read more than the row.
 *
 * @module domains/workflows/__tests__/builder-workflow-follows-its-row.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../../config";
import { container } from "../../../di/container";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { dispatchSingles } from "../../../dispatcher/handlers/single-dispatcher";
import { reloadNextlyConfig } from "../../../init/reload-config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { Logger } from "../../../shared/types";
import type {
  PublishGate,
  PublishGateQuestion,
} from "../../collections/services/publish-gate";
import { refreshAfterBuilderSave } from "../../dynamic-collections/services/builder-workflow-refresh";
import { DynamicCollectionService } from "../../dynamic-collections/services/dynamic-collection-service";
import { loadUiSchema } from "../../schema/ui-schema/loader";
import { buildCollectionMetadataUpsert } from "../../schema/ui-schema/metadata-sql";
import type { SingleRegistryService } from "../../singles/services/single-registry-service";
import { resolveBuilderVersions } from "../../versions/builder-versions";
import { defineWorkflow } from "../define-workflow";
import {
  currentWorkflowJudgement,
  publishWorkflowJudgement,
  type WorkflowFallback,
  workflowAttachedTo,
  workflowFallbackOf,
} from "../registry";
import { releaseApprovalSource } from "../release-approval-source";
import { takeWorkflowStep } from "../steps";

import {
  partOf,
  stateOf,
  versionOf,
  workflowEvents,
} from "./helpers/step-harness";

/** The configuration a reload loads, as the loader handed each edit under `next dev` returns it. */
const loaded = vi.hoisted(() => ({
  config: undefined as unknown,
}));
vi.mock("../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../cli/utils/config-loader")
  >()),
  loadConfig: async () => ({
    config: loaded.config,
    configPath: "",
    dependencies: [],
  }),
}));

/** A workflow the configuration lists and attaches nowhere, which a Builder entity may name. */
const copyedit = defineWorkflow({
  slug: "copyedit",
  label: "Copy edit",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "edited", label: "Edited", allowsPublish: true },
  ],
  steps: [
    {
      name: "edit",
      label: "Edit",
      kind: "approve",
      from: "draft",
      to: "edited",
      permission: "copyedit",
    },
  ],
});

// This file's own slugs, so files sharing a database never share a table.
/** Names `copyedit`, which the configuration in force does not define: recorded as fallen back. */
const NOTES = "bwr_notes";
/** Names no workflow when the judgement is made: recorded as nothing. */
const OPEN = "bwr_open";
/** A Single naming `copyedit`, recorded as fallen back, where a case asks for it. */
const HOME = "bwr_home";
/** Names Review with no history kept: recorded as fallen back by the `drafts` rule. */
const DESK = "bwr_desk";
/** A Single naming Review with no history kept, recorded alike, where a case asks for it. */
const BANNER = "bwr_banner";

/** The history setting the Schema Builder stores for an entity on a workflow: drafts kept. */
const WITH_DRAFTS = resolveBuilderVersions(true, undefined, "review");

const FIELDS = [{ name: "title", type: "text" }];

const SILENT = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
} as unknown as Logger;

let current: TestNextly | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  await current?.destroy();
  current = undefined;
});

const app = (): TestNextly => {
  if (!current) throw new Error("not booted");
  return current;
};

/**
 * A site whose configuration lists `copyedit`, with two Schema Builder collections made through
 * the Builder's own route, notes on `copyedit` and open on none, and a Single on `copyedit` where
 * `single` asks for one; then a configuration in force that does not list `copyedit`, so the
 * judgement records notes (and the Single) as fallen back from it. Where `draftsOff` asks, a
 * collection (desk) and a Single (banner) on Review too, whose rows then keep no history, as a
 * definition replayed by `nextly migrate` with history off leaves them, so the same judgement
 * records them as fallen back from Review by the `drafts` rule.
 */
async function boot(
  dialect: TestDialect,
  {
    single = false,
    draftsOff = false,
  }: { single?: boolean; draftsOff?: boolean } = {}
): Promise<void> {
  current = await createTestNextly({ dialect, workflows: [copyedit] });
  expect(current.adapter.dialect).toBe(dialect);
  // The Builder applies what it saves, and a reload applies the configuration, only in development.
  vi.stubEnv("NODE_ENV", "development");
  for (const [name, workflow] of [
    [NOTES, "copyedit"],
    [OPEN, undefined],
  ] as const) {
    await dispatchCollections(
      {} as ServiceContainer,
      "createCollection",
      {},
      {
        name,
        label: name,
        status: true,
        versions: true,
        fields: FIELDS,
        ...(workflow === undefined ? {} : { workflow }),
      }
    );
  }
  if (single) {
    await dispatchSingles(
      "createSingle",
      {},
      {
        slug: HOME,
        label: HOME,
        status: true,
        versions: true,
        workflow: "copyedit",
        fields: FIELDS,
      }
    );
    expect(workflowAttachedTo("single", HOME)?.workflow.slug).toBe("copyedit");
  }
  expect(workflowAttachedTo("collection", NOTES)?.workflow.slug).toBe(
    "copyedit"
  );
  if (draftsOff) await reviewEntitiesWithoutHistory();

  loaded.config = defineConfig({ workflows: [] });
  await reloadNextlyConfig();
  expect(workflowAttachedTo("collection", NOTES)).toBeUndefined();
  expect(workflowFallbackOf("collection", NOTES)).toMatchObject({
    workflow: "copyedit",
    reason: "missing",
  });
  expect(workflowFallbackOf("collection", OPEN)).toBeNull();
  if (single) {
    expect(workflowFallbackOf("single", HOME)).toMatchObject({
      workflow: "copyedit",
      reason: "missing",
    });
  }
  if (draftsOff) {
    for (const [kind, slug] of [
      ["collection", DESK],
      ["single", BANNER],
    ] as const) {
      expect(workflowAttachedTo(kind, slug)).toBeUndefined();
      // Recorded for not keeping drafts, in the words the `drafts` rule says it with.
      expect(workflowFallbackOf(kind, slug)).toMatchObject({
        workflow: "review",
        reason: "cannot-attach",
        why: expect.stringContaining("it does not keep drafts"),
      });
    }
  }
}

/**
 * The desk collection and the banner Single, made on Review through the Builder's own routes, then
 * their rows' history turned off outside the Builder.
 */
async function reviewEntitiesWithoutHistory(): Promise<void> {
  await dispatchCollections(
    {} as ServiceContainer,
    "createCollection",
    {},
    {
      name: DESK,
      label: DESK,
      status: true,
      versions: true,
      fields: FIELDS,
      workflow: "review",
    }
  );
  await dispatchSingles(
    "createSingle",
    {},
    {
      slug: BANNER,
      label: BANNER,
      status: true,
      versions: true,
      workflow: "review",
      fields: FIELDS,
    }
  );
  expect(workflowAttachedTo("collection", DESK)?.workflow.slug).toBe("review");
  expect(workflowAttachedTo("single", BANNER)?.workflow.slug).toBe("review");
  for (const [table, slug] of [
    ["dynamic_collections", DESK],
    ["dynamic_singles", BANNER],
  ] as const) {
    await app().adapter.executeQuery(
      `UPDATE ${table} SET versions = NULL WHERE slug = '${slug}'`
    );
  }
}

/**
 * Applies to the database the registry row `nextly migrate` writes for `slug` from the Schema
 * Builder's definition file, with `workflow` named in it: the upsert `migrate:create` puts in a
 * migration file.
 */
async function deployNames(slug: string, workflow: string): Promise<void> {
  const manifest = await loadUiSchema({
    projectRoot: app().basePath,
    uiSchemaFile: "./ui-schema.json",
  });
  const entity = (manifest.collections ?? []).find(each => each.slug === slug);
  if (entity === undefined) {
    throw new Error(`the definition file names no collection ${slug}`);
  }
  await app().adapter.executeQuery(
    buildCollectionMetadataUpsert(
      { ...entity, workflow },
      app().adapter.dialect as Parameters<
        typeof buildCollectionMetadataUpsert
      >[1]
    )
  );
}

/** The workflow `slug`'s registry row in `table` names, as stored. */
async function storedWorkflowOf(
  table: "dynamic_collections" | "dynamic_singles",
  slug: string
): Promise<unknown> {
  const [row] = await app().adapter.executeQuery<{ workflow: unknown }>(
    `SELECT workflow FROM ${table} WHERE slug = '${slug}'`
  );
  return row?.workflow;
}

/** Whether `slug`'s registry row in `table` stores a history setting at all. */
async function storesHistory(
  table: "dynamic_collections" | "dynamic_singles",
  slug: string
): Promise<boolean> {
  const [row] = await app().adapter.executeQuery<{ versions: unknown }>(
    `SELECT versions FROM ${table} WHERE slug = '${slug}'`
  );
  return row?.versions !== null && row?.versions !== undefined;
}

/** A judgement in force with `fallback` recorded for `slug` in place of what it records there. */
function recordedInstead(slug: string, fallback: WorkflowFallback): void {
  const judged = currentWorkflowJudgement();
  publishWorkflowJudgement({
    ...judged,
    fallbacks: [
      ...judged.fallbacks.filter(each => each.slug !== slug),
      fallback,
    ],
  });
}

/** A never-published draft of `collection`, stored by trusted code: its id. */
async function draftOf(collection: string): Promise<string> {
  const handler = app().getService("collectionsHandler") as CollectionsHandler;
  const created = await handler.createEntry(
    { collectionName: collection, overrideAccess: true },
    { title: "First" }
  );
  const id = (created.data as { id?: unknown } | undefined)?.id;
  if (typeof id !== "string") throw new Error(`no id from ${collection}`);
  return id;
}

/** Publishes an entry as trusted code: "published", or the refusal it met. */
async function publishing(collection: string, id: string): Promise<unknown> {
  return app()
    .nextly.update({
      collection,
      id,
      data: { status: "published", _overwrite: true },
    } as never)
    .then(
      () => "published",
      (error: unknown) => error
    );
}

/** The status an entry holds, drafts included. */
async function statusOf(collection: string, id: string): Promise<unknown> {
  const doc = (await app().nextly.findByID({
    collection,
    id,
    status: "all",
  } as never)) as unknown as { status?: unknown };
  return doc.status;
}

/** Single `slug`'s document as stored, drafts included: its id and status. */
async function singleDoc(
  slug: string
): Promise<{ id: string; status: unknown }> {
  const doc = (await app().nextly.findSingle({
    slug: slug as never,
    status: "all",
  } as never)) as unknown as { id?: unknown; status?: unknown };
  return { id: String(doc.id), status: doc.status };
}

/** Publishes Single `slug` as trusted code: "published", or the refusal it met. */
async function publishingSingle(slug: string): Promise<unknown> {
  return app()
    .nextly.updateSingle({
      slug: slug as never,
      data: { title: "Live", status: "published", _overwrite: true },
    } as never)
    .then(
      () => "published",
      (error: unknown) => error
    );
}

const gate = (): PublishGate => container.get<PublishGate>("publishGate");

/** The question core asks to publish a never-published document whole, as trusted code. */
function question(
  scope: PublishGateQuestion["scope"],
  entryId: string
): PublishGateQuestion {
  return {
    scope,
    entryId,
    direction: "publish",
    parts: [{ kind: "shared" }],
    live: { languages: [], shared: false },
    caller: { kind: "trusted" },
  };
}

/** The gate's verdict under the lock, on a transaction as core asks it. */
async function verdictOn(q: PublishGateQuestion) {
  return app().adapter.transaction(async tx => gate().judge(tx, q));
}

/** The workflow's publish gate holding the shared part back, as a publish meets it. */
const NOT_APPROVED = {
  statusCode: 400,
  publicData: {
    errors: [expect.objectContaining({ path: "shared", code: "NOT_APPROVED" })],
  },
};

/** One refusal of the shared part, as the gate answers it. */
const HELD = expect.objectContaining({
  part: { kind: "shared" },
  code: "NOT_APPROVED",
});

/** Every answer a publish of collection `slug`'s draft `id` meets: early, under the lock, as a write. */
async function answersFor(slug: string, id: string) {
  const asked = question({ kind: "collection", slug }, id);
  const early = await gate().refusals(asked);
  const locked = (await verdictOn(asked)).refusals;
  const publish = await publishing(slug, id);
  return { early, locked, publish, status: await statusOf(slug, id) };
}

/** The workflows judged again with the Builder's rows as they stand, as a start judges them. */
async function judgeAgain(slug: string): Promise<void> {
  await refreshAfterBuilderSave({}, { kind: "collection", slug });
}

describe.each(getConfiguredTestDialects())(
  "a Builder entity's workflow, as its row names it beside a recorded fallback (%s)",
  dialect => {
    it("control: holds a draft of a collection the judgement records nothing for, once the migration a deploy applies names Review on its row", async () => {
      await boot(dialect);

      await deployNames(OPEN, "review");
      expect(await storedWorkflowOf("dynamic_collections", OPEN)).toBe(
        "review"
      );
      expect(workflowAttachedTo("collection", OPEN)).toBeUndefined();

      const id = await draftOf(OPEN);
      const locked = (
        await verdictOn(question({ kind: "collection", slug: OPEN }, id))
      ).refusals;
      const publish = await publishing(OPEN, id);
      expect({ locked, publish, status: await statusOf(OPEN, id) }).toEqual({
        locked: [HELD],
        publish: expect.objectContaining(NOT_APPROVED),
        status: "draft",
      });
    });

    it("holds a draft of a collection whose row names Review after the judgement recorded a fallback, the row written by the migration a deploy applies", async () => {
      await boot(dialect);
      const fallbacks = currentWorkflowJudgement().fallbacks;

      await deployNames(NOTES, "review");
      // The row names Review, and the judgement in force is the one that recorded the fallback.
      expect(await storedWorkflowOf("dynamic_collections", NOTES)).toBe(
        "review"
      );
      expect(currentWorkflowJudgement().fallbacks).toBe(fallbacks);
      expect(workflowAttachedTo("collection", NOTES)).toBeUndefined();

      const id = await draftOf(NOTES);
      expect(await answersFor(NOTES, id)).toEqual({
        early: [HELD],
        locked: [HELD],
        publish: expect.objectContaining(NOT_APPROVED),
        status: "draft",
      });
    });

    it("holds a draft of a collection the exported collections service names Review after the judgement recorded a fallback, Review attached once the write returns", async () => {
      await boot(dialect);
      const id = await draftOf(NOTES);

      await new DynamicCollectionService(
        app().adapter,
        SILENT
      ).updateCollectionMetadata(NOTES, { workflow: "review" });

      expect({
        stored: await storedWorkflowOf("dynamic_collections", NOTES),
        attached: workflowAttachedTo("collection", NOTES)?.workflow.slug,
        fallback: workflowFallbackOf("collection", NOTES),
        ...(await answersFor(NOTES, id)),
      }).toEqual({
        stored: "review",
        attached: "review",
        fallback: null,
        early: [HELD],
        locked: [HELD],
        publish: expect.objectContaining(NOT_APPROVED),
        status: "draft",
      });
    });

    it("holds a draft of a Single the Single registry names Review after the judgement recorded a fallback, Review attached once the write returns", async () => {
      await boot(dialect, { single: true });
      await app().nextly.updateSingle({
        slug: HOME as never,
        data: { title: "Draft", _overwrite: true },
      } as never);
      const draft = await singleDoc(HOME);

      await (
        app().getService("singleRegistryService") as SingleRegistryService
      ).updateSingle(HOME, { workflow: "review" });

      const asked = question({ kind: "single", slug: HOME }, draft.id);
      expect({
        stored: await storedWorkflowOf("dynamic_singles", HOME),
        attached: workflowAttachedTo("single", HOME)?.workflow.slug,
        fallback: workflowFallbackOf("single", HOME),
        early: await gate().refusals(asked),
        locked: (await verdictOn(asked)).refusals,
        publish: await publishingSingle(HOME),
        status: (await singleDoc(HOME)).status,
      }).toEqual({
        stored: "review",
        attached: "review",
        fallback: null,
        early: [HELD],
        locked: [HELD],
        publish: expect.objectContaining(NOT_APPROVED),
        status: draft.status,
      });
      expect(draft.status).not.toBe("published");
    });

    it("holds a draft under every question asked where the judgement records a fallback and the row names Review, this process judging nothing again", async () => {
      await boot(dialect);
      // The judgement the process holds from its start on: nothing below judges again.
      const judged = currentWorkflowJudgement();
      const id = await draftOf(NOTES);
      const open = await draftOf(OPEN);

      await deployNames(NOTES, "review");
      const asked = question({ kind: "collection", slug: NOTES }, id);
      const answers = {
        early: await gate().refusals(asked),
        locked: (await verdictOn(asked)).refusals,
        release: await releaseApprovalSource(
          container.get<DrizzleAdapter>("adapter")
        ).check(
          [
            {
              id: "held",
              scopeKind: "collection",
              scopeSlug: NOTES,
              entryId: id,
              action: "publish",
            },
            {
              id: "open",
              scopeKind: "collection",
              scopeSlug: OPEN,
              entryId: open,
              action: "publish",
            },
          ] as never,
          {} as never
        ),
        publish: await publishing(NOTES, id),
        status: await statusOf(NOTES, id),
      };

      expect(answers).toEqual({
        early: [HELD],
        locked: [HELD],
        release: [
          {
            memberId: "held",
            code: "NOT_APPROVED",
            detail: { workflow: "review" },
          },
        ],
        publish: expect.objectContaining(NOT_APPROVED),
        status: "draft",
      });
      expect(currentWorkflowJudgement().registered).toBe(judged.registered);
      expect(currentWorkflowJudgement().fallbacks).toBe(judged.fallbacks);
    });

    it("holds a draft of a collection whose row keeps drafts after the judgement recorded a fallback for not keeping them, the row written by the migration a deploy applies", async () => {
      await boot(dialect, { draftsOff: true });
      const fallbacks = currentWorkflowJudgement().fallbacks;

      await deployNames(DESK, "review");
      // The row keeps drafts and names Review, and the judgement in force is the one that recorded
      // the fallback.
      expect(await storesHistory("dynamic_collections", DESK)).toBe(true);
      expect(currentWorkflowJudgement().fallbacks).toBe(fallbacks);
      expect(workflowAttachedTo("collection", DESK)).toBeUndefined();

      const id = await draftOf(DESK);
      expect(await answersFor(DESK, id)).toEqual({
        early: [HELD],
        locked: [HELD],
        publish: expect.objectContaining(NOT_APPROVED),
        status: "draft",
      });
    });

    it("holds a draft under every question asked where the judgement records a fallback for not keeping drafts and the row keeps them, this process judging nothing again", async () => {
      await boot(dialect, { draftsOff: true });
      // The judgement the process holds from its start on: nothing below judges again.
      const judged = currentWorkflowJudgement();

      await deployNames(DESK, "review");
      const id = await draftOf(DESK);
      const open = await draftOf(OPEN);
      const asked = question({ kind: "collection", slug: DESK }, id);
      const answers = {
        early: await gate().refusals(asked),
        locked: (await verdictOn(asked)).refusals,
        release: await releaseApprovalSource(
          container.get<DrizzleAdapter>("adapter")
        ).check(
          [
            {
              id: "held",
              scopeKind: "collection",
              scopeSlug: DESK,
              entryId: id,
              action: "publish",
            },
            {
              id: "open",
              scopeKind: "collection",
              scopeSlug: OPEN,
              entryId: open,
              action: "publish",
            },
          ] as never,
          {} as never
        ),
        publish: await publishing(DESK, id),
        status: await statusOf(DESK, id),
      };

      expect(answers).toEqual({
        early: [HELD],
        locked: [HELD],
        release: [
          {
            memberId: "held",
            code: "NOT_APPROVED",
            detail: { workflow: "review" },
          },
        ],
        publish: expect.objectContaining(NOT_APPROVED),
        status: "draft",
      });
      expect(currentWorkflowJudgement().registered).toBe(judged.registered);
      expect(currentWorkflowJudgement().fallbacks).toBe(judged.fallbacks);
    });

    it("holds a draft of a collection the exported collections service gives drafts after the judgement recorded a fallback for not keeping them, Review attached once the write returns", async () => {
      await boot(dialect, { draftsOff: true });

      await new DynamicCollectionService(
        app().adapter,
        SILENT
      ).updateCollectionMetadata(DESK, { versions: WITH_DRAFTS });
      const id = await draftOf(DESK);

      expect({
        history: await storesHistory("dynamic_collections", DESK),
        attached: workflowAttachedTo("collection", DESK)?.workflow.slug,
        fallback: workflowFallbackOf("collection", DESK),
        ...(await answersFor(DESK, id)),
      }).toEqual({
        history: true,
        attached: "review",
        fallback: null,
        early: [HELD],
        locked: [HELD],
        publish: expect.objectContaining(NOT_APPROVED),
        status: "draft",
      });
    });

    it("holds a draft of a Single the Single registry gives drafts after the judgement recorded a fallback for not keeping them, Review attached once the write returns", async () => {
      await boot(dialect, { draftsOff: true });

      await (
        app().getService("singleRegistryService") as SingleRegistryService
      ).updateSingle(BANNER, { versions: WITH_DRAFTS });
      await app().nextly.updateSingle({
        slug: BANNER as never,
        data: { title: "Draft", _overwrite: true },
      } as never);
      const draft = await singleDoc(BANNER);

      const asked = question({ kind: "single", slug: BANNER }, draft.id);
      expect({
        history: await storesHistory("dynamic_singles", BANNER),
        attached: workflowAttachedTo("single", BANNER)?.workflow.slug,
        fallback: workflowFallbackOf("single", BANNER),
        early: await gate().refusals(asked),
        locked: (await verdictOn(asked)).refusals,
        publish: await publishingSingle(BANNER),
        status: (await singleDoc(BANNER)).status,
      }).toEqual({
        history: true,
        attached: "review",
        fallback: null,
        early: [HELD],
        locked: [HELD],
        publish: expect.objectContaining(NOT_APPROVED),
        status: draft.status,
      });
      expect(draft.status).not.toBe("published");
    });

    it("control: lets a draft through where the row keeps drafts and the fallback recorded for it is the attachment or fields rule's", async () => {
      await boot(dialect, { draftsOff: true });
      await deployNames(DESK, "review");
      expect(await storesHistory("dynamic_collections", DESK)).toBe(true);

      for (const rule of ["attachment", "fields"] as const) {
        recordedInstead(DESK, {
          kind: "collection",
          slug: DESK,
          workflow: "review",
          reason: "cannot-attach",
          rule,
          why: "it cannot be attached.",
        });
        const id = await draftOf(DESK);
        expect({ rule, publish: await publishing(DESK, id) }).toEqual({
          rule,
          publish: "published",
        });
      }
    });

    it("control: a Schema Builder save of the drafts settings of a collection the judgement records a fallback for judges the workflows once", async () => {
      await boot(dialect, { draftsOff: true });
      // The warnings a judgement of the Builder's rows logs, one for each fallback it records: notes
      // stays fallen back from `copyedit`, so each judgement made warns of it once.
      const logger = container.get<Logger>("logger");
      const warned: string[] = [];
      container.register(
        "logger",
        () =>
          new Proxy(logger, {
            get(target, property, receiver) {
              const value: unknown = Reflect.get(target, property, receiver);
              if (property !== "warn" || typeof value !== "function") {
                return typeof value === "function" ? value.bind(target) : value;
              }
              return (message: unknown, ...rest: unknown[]) => {
                warned.push(String(message));
                return Reflect.apply(value, target, [message, ...rest]);
              };
            },
          })
      );
      try {
        await dispatchCollections(
          {} as ServiceContainer,
          "updateCollection",
          { collectionName: DESK },
          { versions: true }
        );
      } finally {
        container.register("logger", () => logger);
      }

      expect(workflowAttachedTo("collection", DESK)?.workflow.slug).toBe(
        "review"
      );
      expect(
        warned.filter(message => message.includes(`\`${NOTES}\``))
      ).toHaveLength(1);
    });

    it("control: holds the same draft once the workflows are judged again and Review is attached", async () => {
      await boot(dialect);
      await deployNames(NOTES, "review");
      const id = await draftOf(NOTES);

      await judgeAgain(NOTES);
      expect(workflowAttachedTo("collection", NOTES)?.workflow.slug).toBe(
        "review"
      );
      expect(workflowFallbackOf("collection", NOTES)).toBeNull();

      expect(await answersFor(NOTES, id)).toEqual({
        early: [HELD],
        locked: [HELD],
        publish: expect.objectContaining(NOT_APPROVED),
        status: "draft",
      });
    });

    it("control: judges nothing again for a write through the exported collections service that sends the workflow, or the drafts settings, the row holds", async () => {
      await boot(dialect, { draftsOff: true });
      const judged = currentWorkflowJudgement();

      const collections = new DynamicCollectionService(app().adapter, SILENT);
      await collections.updateCollectionMetadata(NOTES, {
        workflow: "copyedit",
      });
      await collections.updateCollectionMetadata(DESK, {
        status: true,
        versions: null,
      });

      expect(currentWorkflowJudgement().registered).toBe(judged.registered);
      expect(currentWorkflowJudgement().fallbacks).toBe(judged.fallbacks);
    });

    it("control: lets a draft through where the row names the workflow the fallback names, or one this process does not offer", async () => {
      await boot(dialect);

      const named = await draftOf(NOTES);
      expect(await publishing(NOTES, named)).toBe("published");

      await deployNames(NOTES, "legal");
      expect(await storedWorkflowOf("dynamic_collections", NOTES)).toBe(
        "legal"
      );
      const unoffered = await draftOf(NOTES);
      expect(await publishing(NOTES, unoffered)).toBe("published");
      expect(workflowFallbackOf("collection", NOTES)).toMatchObject({
        workflow: "copyedit",
      });
    });

    it("keeps a restored entry's review state as kept, where the judgement in force records a fallback and the collection's row names Review", async () => {
      await boot(dialect);
      // The judgement that recorded the fallback, held to restore under below.
      const judgedBefore = currentWorkflowJudgement();
      await deployNames(NOTES, "review");
      // Judged again with the row naming Review, which is attached: a draft submitted under it,
      // then deleted to the trash.
      await judgeAgain(NOTES);
      expect(workflowAttachedTo("collection", NOTES)?.workflow.slug).toBe(
        "review"
      );
      const id = await draftOf(NOTES);
      const fresh = await stateOf(app(), partOf(NOTES, id, null));
      await takeWorkflowStep(app().adapter, {
        document: { scopeKind: "collection", scopeSlug: NOTES, entryId: id },
        step: "submit",
        parts: [null],
        seen: [
          {
            part: null,
            revision: fresh?.revision ?? 0,
            version: await versionOf(app(), NOTES, id, null),
          },
        ],
        caller: { kind: "system" },
      });
      expect(await stateOf(app(), partOf(NOTES, id, null))).toMatchObject({
        stage: "inReview",
        workflow: "review",
      });
      await app().nextly.delete({ collection: NOTES, id });

      // Restored under the judgement that records the fallback.
      publishWorkflowJudgement(judgedBefore);
      expect(workflowFallbackOf("collection", NOTES)).not.toBeNull();
      expect((await app().nextly.trash.restore({ id })).item.restored).toBe(
        true
      );

      expect({
        state: await stateOf(app(), partOf(NOTES, id, null)),
        events: (await workflowEvents(app(), NOTES, id)).map(
          event => event.kind
        ),
      }).toEqual({
        state: expect.objectContaining({
          stage: "inReview",
          workflow: "review",
        }),
        events: expect.not.arrayContaining(["workflow-detached"]),
      });
    });
  }
);
