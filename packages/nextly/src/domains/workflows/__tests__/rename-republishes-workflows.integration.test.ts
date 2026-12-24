/**
 * A rename of a Schema Builder collection or Single takes its review workflow with it, in the
 * process that made it, and the publish gate never takes a judgement that has not seen the entity
 * under its new slug as an answer.
 *
 * On every dialect:
 * - a collection renamed through the exported `DynamicCollectionService.updateCollectionMetadata`,
 *   with no restart and no Builder save, is attached to its workflow under the new slug once the
 *   rename returns: an unapproved draft's publish is refused, and a draft approved before the
 *   rename still publishes, its review state and approval moved with it;
 * - so is a Single renamed through the Single registry's `updateSingle`;
 * - where the judgement in force still names the entity by its earlier slug (judging it again did
 *   not run), the gate's own check holds every part back, on the early ask and under the lock, a
 *   publish without review included, and an unpublish is let through;
 * - a rename made while a Builder registry cannot be read neither publishes nor follows a
 *   judgement, as a start holds back, and the gate's check still holds the draft back;
 * - a collection no workflow bears on, renamed, judges nothing again: the judgement in force is
 *   the one before the rename, and its drafts publish.
 *
 * What would separate a sound rename from a broken one: the workflow left on the old slug, so the
 * gate finds none under the new one and lets an unapproved draft through; a refresh that removes
 * the moved review state as a detached workflow's, so an approval is lost; a gate that answers
 * from the judgement alone; and a refresh run for every rename, whatever it renames.
 *
 * @module domains/workflows/__tests__/rename-republishes-workflows.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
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
import type { Logger } from "../../../shared/types";
import type {
  PublishGate,
  PublishGateQuestion,
} from "../../collections/services/publish-gate";
import { DynamicCollectionService } from "../../dynamic-collections/services/dynamic-collection-service";
import type { SingleRegistryService } from "../../singles/services/single-registry-service";
import {
  currentWorkflowJudgement,
  publishWorkflowJudgement,
  workflowAttachedTo,
} from "../registry";
import { takeWorkflowStep, type WorkflowCaller } from "../steps";

import { partOf, person, stateOf, versionOf } from "./helpers/step-harness";

/**
 * Whether the next judgement of the workflows with the Builder's rows reads as one that could not
 * read the collections registry: a stand-in for that registry failing, which would fail the rename
 * itself if it failed for real.
 */
const unreadRegistry = vi.hoisted(() => ({ on: false }));
vi.mock("../../../di/load-dynamic-tables", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../../di/load-dynamic-tables")>();
  return {
    ...actual,
    judgeWorkflowsWithBuilderRows: async (
      ...args: Parameters<typeof actual.judgeWorkflowsWithBuilderRows>
    ) => {
      const judgement = await actual.judgeWorkflowsWithBuilderRows(...args);
      return unreadRegistry.on
        ? { ...judgement, builderRowsUnread: ["dynamic_collections"] }
        : judgement;
    },
  };
});

// This file's own slugs, so files sharing a database never share a table.
const NOTES = "rnw_notes";
const NOTES_RENAMED = "rnw_jottings";
const OPEN = "rnw_open";
const OPEN_RENAMED = "rnw_loose";
const HOME = "rnw_home";
const HOME_RENAMED = "rnw_front";

const SILENT = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
} as unknown as Logger;

const FIELDS = [{ name: "title", type: "text" }];

let current: TestNextly | undefined;

afterEach(async () => {
  unreadRegistry.on = false;
  vi.unstubAllEnvs();
  await current?.destroy();
  current = undefined;
});

const app = (): TestNextly => {
  if (!current) throw new Error("not booted");
  return current;
};

/**
 * A site with two Schema Builder collections, notes on the built-in Review and open on none, made
 * through the Builder's own route.
 */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({ dialect });
  expect(current.adapter.dialect).toBe(dialect);
  // The Builder applies what it saves only in development.
  vi.stubEnv("NODE_ENV", "development");
  for (const [name, workflow] of [
    [NOTES, "review"],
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
  expect(workflowAttachedTo("collection", NOTES)?.workflow.slug).toBe("review");
  return current;
}

/** Renames a collection through the exported collections service, as an application would. */
async function renameCollection(from: string, to: string): Promise<void> {
  await new DynamicCollectionService(
    app().adapter,
    SILENT
  ).updateCollectionMetadata(from, { slug: to });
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

/** The workflow's publish gate holding the shared part back, as a publish meets it. */
const NOT_APPROVED = {
  statusCode: 400,
  publicData: {
    errors: [expect.objectContaining({ path: "shared", code: "NOT_APPROVED" })],
  },
};

/** Takes `step` on a note's one part, as a caller that just read it. */
async function take(
  id: string,
  step: string,
  caller: WorkflowCaller
): Promise<void> {
  const state = await stateOf(app(), partOf(NOTES, id, null));
  await takeWorkflowStep(app().adapter, {
    document: { scopeKind: "collection", scopeSlug: NOTES, entryId: id },
    step,
    parts: [null],
    seen: [
      {
        part: null,
        revision: state?.revision ?? 0,
        version: await versionOf(app(), NOTES, id, null),
      },
    ],
    caller,
  });
}

const gate = (): PublishGate => container.get<PublishGate>("publishGate");

/** The question core asks to publish a never-published document whole, as trusted code. */
function question(
  entryId: string,
  extra: Partial<PublishGateQuestion> = {}
): PublishGateQuestion {
  return {
    scope: { kind: "collection", slug: NOTES_RENAMED },
    entryId,
    direction: "publish",
    parts: [{ kind: "shared" }],
    live: { languages: [], shared: false },
    caller: { kind: "trusted" },
    ...extra,
  };
}

/** The gate's verdict under the lock, on a transaction as core asks it. */
async function verdictOn(q: PublishGateQuestion) {
  return app().adapter.transaction(async tx => gate().judge(tx, q));
}

describe.each(getConfiguredTestDialects())(
  "a renamed Builder entity's workflow (%s)",
  dialect => {
    it("follows a collection renamed through the exported service, with no restart: an unapproved draft is refused", async () => {
      await boot(dialect);
      const id = await draftOf(NOTES);

      await renameCollection(NOTES, NOTES_RENAMED);

      expect(
        workflowAttachedTo("collection", NOTES_RENAMED)?.workflow.slug
      ).toBe("review");
      expect(workflowAttachedTo("collection", NOTES)).toBeUndefined();
      expect(await publishing(NOTES_RENAMED, id)).toMatchObject(NOT_APPROVED);
      expect(await statusOf(NOTES_RENAMED, id)).toBe("draft");
    });

    it("keeps an approval given before the rename: the approved draft publishes under the new slug", async () => {
      await boot(dialect);
      const id = await draftOf(NOTES);
      const rita = await person(app(), "rita", [["approve", NOTES]]);
      await take(id, "submit", { kind: "system" });
      await take(id, "approve", rita);

      await renameCollection(NOTES, NOTES_RENAMED);

      // Moved with the rename, and not removed by the judgement that follows it.
      expect(
        await stateOf(app(), partOf(NOTES_RENAMED, id, null))
      ).toMatchObject({
        stage: "approved",
        workflow: "review",
        approval: expect.objectContaining({ by: "rita" }),
      });
      expect(await publishing(NOTES_RENAMED, id)).toBe("published");
      expect(await statusOf(NOTES_RENAMED, id)).toBe("published");
    });

    it("follows a Single renamed through the Single registry: an unapproved publish is refused", async () => {
      await boot(dialect);
      await dispatchSingles(
        "createSingle",
        {},
        {
          slug: HOME,
          label: HOME,
          status: true,
          versions: true,
          workflow: "review",
          fields: FIELDS,
        }
      );
      expect(workflowAttachedTo("single", HOME)?.workflow.slug).toBe("review");

      await (
        app().getService("singleRegistryService") as SingleRegistryService
      ).updateSingle(HOME, { slug: HOME_RENAMED });

      expect(workflowAttachedTo("single", HOME_RENAMED)?.workflow.slug).toBe(
        "review"
      );
      expect(workflowAttachedTo("single", HOME)).toBeUndefined();
      const refused = await app()
        .nextly.updateSingle({
          slug: HOME_RENAMED as never,
          data: { title: "Live", status: "published", _overwrite: true },
        } as never)
        .then(
          () => "published",
          (error: unknown) => error
        );
      expect(refused).toMatchObject(NOT_APPROVED);
    });

    it("is held back by the gate's own check where the judgement in force still names the earlier slug", async () => {
      await boot(dialect);
      const id = await draftOf(NOTES);
      // The judgement as it stood before the rename, put back once it returns: as where judging
      // the workflows again after it did not run.
      const before = currentWorkflowJudgement();
      await renameCollection(NOTES, NOTES_RENAMED);
      publishWorkflowJudgement(before);
      expect(workflowAttachedTo("collection", NOTES_RENAMED)).toBeUndefined();

      const early = await gate().refusals(question(id));
      const locked = await verdictOn(question(id));
      const withoutReview = await gate().refusals(
        question(id, { withoutReview: { reason: "Urgent fix" } })
      );
      const unpublish = await verdictOn(
        question(id, {
          direction: "unpublish",
          live: { languages: [], shared: true },
        })
      );

      const held = expect.objectContaining({
        part: { kind: "shared" },
        code: "NOT_APPROVED",
        message: expect.stringContaining('"review"'),
      });
      expect(early).toEqual([held]);
      expect(locked.refusals).toEqual([held]);
      expect(withoutReview).toEqual([held]);
      expect(unpublish.refusals).toEqual([]);
      expect(await publishing(NOTES_RENAMED, id)).toMatchObject(NOT_APPROVED);
      expect(await statusOf(NOTES_RENAMED, id)).toBe("draft");
      // The control: a Builder collection that names no workflow is let through.
      const open = await draftOf(OPEN);
      expect(await publishing(OPEN, open)).toBe("published");
    });

    it("neither publishes nor follows a judgement while a Builder registry cannot be read, and the gate holds the draft back", async () => {
      await boot(dialect);
      const id = await draftOf(NOTES);
      await take(id, "submit", { kind: "system" });
      const before = currentWorkflowJudgement();

      unreadRegistry.on = true;
      await renameCollection(NOTES, NOTES_RENAMED);
      unreadRegistry.on = false;

      // The judgement in force is the one before the rename, and the moved state is kept as it
      // was, not removed as a detached workflow's.
      expect(currentWorkflowJudgement().registered).toBe(before.registered);
      expect(
        await stateOf(app(), partOf(NOTES_RENAMED, id, null))
      ).toMatchObject({ stage: "inReview", workflow: "review" });
      expect(await publishing(NOTES_RENAMED, id)).toMatchObject(NOT_APPROVED);
      expect(await statusOf(NOTES_RENAMED, id)).toBe("draft");
    });

    it("judges nothing again for a collection no workflow bears on", async () => {
      await boot(dialect);
      const id = await draftOf(OPEN);
      const before = currentWorkflowJudgement();

      await renameCollection(OPEN, OPEN_RENAMED);

      expect(currentWorkflowJudgement().registered).toBe(before.registered);
      expect(currentWorkflowJudgement().fallbacks).toBe(before.fallbacks);
      expect(workflowAttachedTo("collection", OPEN_RENAMED)).toBeUndefined();
      expect(workflowAttachedTo("collection", NOTES)?.workflow.slug).toBe(
        "review"
      );
      expect(await publishing(OPEN_RENAMED, id)).toBe("published");
    });
  }
);
