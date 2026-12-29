/**
 * A trashed entry's review state comes back under the workflow its collection has now, not the
 * one it was deleted under.
 *
 * The trash keeps an entry's review states and the versions workflows pinned for it, and a
 * restore puts them back as rows. While the entry was in the trash its rows were in no table, so
 * the reconcile a start runs over every review state (`followRegisteredWorkflows`) never saw them.
 * A restore now runs that same reconcile over the documents it put back, in its own transaction:
 * a workflow detached or switched removes their states, a stage renamed or removed moves them,
 * and an approval given under an earlier definition is withdrawn unless the workflow keeps it.
 *
 * What would separate a sound restore from a broken one:
 * - a state written under one workflow standing under another whose definition hashes alike, so
 *   a page that workflow never approved publishes;
 * - a renamed stage read as the first stage, a removed one kept, an approval under an earlier
 *   definition left standing;
 * - an entry the deletion took with it left as it was;
 * - the reconcile reaching past the documents restored: another entry's state is the next
 *   start's to follow, not a restore's;
 * - a reconcile run while a Builder registry could not be read, removing the states of entities
 *   it could not see as though their workflows had been taken away, where a start holds back;
 * - a Builder collection renamed since the workflows in force were judged, its states removed
 *   because they name it by its earlier slug; and one renamed with the workflows judged again
 *   since, its states left unfollowed as though they had not been;
 * - a Builder collection the judgement names as fallen back from the workflow its row names by
 *   the attachment rules, or whose workflow was really removed, its states kept as though the
 *   judgement had not seen it; and one named as fallen back for not keeping drafts, while its row
 *   keeps them, its states removed as though that judgement had judged the row;
 * - a reconcile written beside a restore that is then refused, left behind by the rollback.
 *
 * @module domains/trash/__tests__/trash-review-states.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { defineCollection, text } from "../../../config";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { NextlyError } from "../../../errors/nextly-error";
import { resetFilterRegistry } from "../../../filters";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import type { Logger } from "../../../shared/types";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { DynamicCollectionRegistryService } from "../../dynamic-collections/services/dynamic-collection-registry-service";
import {
  addParticipant,
  newSaveKey,
  removeParticipant,
  type ParticipantRunner,
} from "../../public-addresses/participants";
import { memoryParticipant } from "../../public-addresses/__tests__/memory-participant";
import { VERSION_PINS_TABLE } from "../../versions/version-pins";
import { defineWorkflow } from "../../workflows/define-workflow";
import { workflowDefinitionHash } from "../../workflows/hash";
import {
  currentWorkflowJudgement,
  publishWorkflowJudgement,
  publishWorkflows,
  type RegisteredWorkflow,
  type WorkflowFallback,
  workflowAttachedTo,
} from "../../workflows/registry";
import {
  type ReviewApproval,
  type ReviewStatesDb,
  updateReviewState,
} from "../../workflows/review-state-repository";
import { takeWorkflowStep, type WorkflowCaller } from "../../workflows/steps";
import { WORKFLOW_PIN_HOLDER } from "../../workflows/workflow-pins";
import {
  AT,
  partOf,
  person,
  seedState,
  stateOf,
  versionOf,
  workflowEvents,
} from "../../workflows/__tests__/helpers/step-harness";

// Integration files share fixed system-table names, so this file keeps its own slugs.
const PAGES = "trashrev_pages";
// Schema Builder collections: a book is deleted with its author.
const AUTHORS = "trashrev_authors";
const BOOKS = "trashrev_books";
// A Schema Builder collection with a public address, at /go/{handle}, deleted with its author.
const LINKS = "trashrev_links";
// A Schema Builder collection on the built-in Review workflow, and the slug it is renamed to.
const JOTS = "trashrev_jots";
const JOTS_RENAMED = "trashrev_scribbles";

const SILENT = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
} as unknown as Logger;

const APPROVE = {
  name: "approve",
  label: "Approve",
  kind: "approve",
  permission: "sign-off",
  primary: true,
} as const;

/** Draft → Review → Approved, which allows publishing. */
const GATED_STAGES = [
  { name: "draft", label: "Draft" },
  { name: "review", label: "Review" },
  { name: "approved", label: "Approved", allowsPublish: true },
] as const;

/** `gated`'s steps, with the approval needing a comment where `commentRequired`. */
const gatedSteps = (commentRequired = false) =>
  [
    {
      name: "submit",
      label: "Submit",
      kind: "submit",
      from: "draft",
      to: "review",
      primary: true,
    },
    { ...APPROVE, from: "review", to: "approved", commentRequired },
    {
      name: "sendBack",
      label: "Send back",
      kind: "request-changes",
      from: ["review", "approved"],
      to: "draft",
      permission: "sign-off",
    },
  ] as const;

const gated = defineWorkflow({
  slug: "gated",
  label: "Gated",
  stages: [...GATED_STAGES],
  steps: [...gatedSteps()],
});

/** The same definition under another slug: it hashes as `gated` does. */
const gatedCopy = defineWorkflow({
  slug: "gated-copy",
  label: "Gated copy",
  stages: [...GATED_STAGES],
  steps: [...gatedSteps()],
});

/** `gated` with Review renamed to In review. */
const renamed = defineWorkflow({
  slug: "gated",
  label: "Gated",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "inReview", label: "In review", renamedFrom: "review" },
    { name: "approved", label: "Approved", allowsPublish: true },
  ],
  steps: [
    {
      name: "submit",
      label: "Submit",
      kind: "submit",
      from: "draft",
      to: "inReview",
      primary: true,
    },
    { ...APPROVE, from: "inReview", to: "approved" },
    {
      name: "sendBack",
      label: "Send back",
      kind: "request-changes",
      from: ["inReview", "approved"],
      to: "draft",
      permission: "sign-off",
    },
  ],
});

/** `gated` with Approved gone, its parts sent back to Review, and Signed off in its place. */
const remapped = defineWorkflow({
  slug: "gated",
  label: "Gated",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "review", label: "Review" },
    { name: "signedOff", label: "Signed off", allowsPublish: true },
  ],
  removedStages: { approved: "review" },
  steps: [
    {
      name: "submit",
      label: "Submit",
      kind: "submit",
      from: "draft",
      to: "review",
      primary: true,
    },
    { ...APPROVE, from: "review", to: "signedOff" },
    {
      name: "sendBack",
      label: "Send back",
      kind: "request-changes",
      from: ["review", "signedOff"],
      to: "draft",
      permission: "sign-off",
    },
  ],
});

/** `gated` with an approval that needs a comment now: another definition, no stage moved. */
const stricter = (keepApprovals: boolean) =>
  defineWorkflow({
    slug: "gated",
    label: "Gated",
    stages: [...GATED_STAGES],
    steps: [...gatedSteps(true)],
    keepApprovals,
  });

const drafts = { status: true, versions: { drafts: true } } as const;

/** An approval as a reviewer gives one, for a state seeded as approved. */
const APPROVAL: ReviewApproval = {
  versionNo: 1,
  digest: "seeded",
  by: "rita",
  at: AT,
};

let current: TestNextly | undefined;
/** The registry as the boot published it, put back after each case. */
let booted: ReadonlyMap<string, RegisteredWorkflow> | undefined;
/** The address participants a case joined, removed after it. */
const joined: ParticipantRunner[] = [];
afterEach(async () => {
  // Published alone, the registry carries no unread Builder registry of its own.
  if (booted !== undefined) publishWorkflows(booted);
  booted = undefined;
  for (const runner of joined.splice(0)) removeParticipant(runner);
  await current?.destroy();
  current = undefined;
  resetFilterRegistry();
  vi.unstubAllEnvs();
});

/**
 * A plugin standing in for the SEO plugin's settings: a link's address is /go/{handle}.
 */
const linkAddresses = definePlugin({
  name: "@test/trash-review-addresses",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init(ctx) {
    ctx.filters.add(
      "publicAddress.template",
      (value: string | undefined, context: { slug: string }) =>
        context.slug === LINKS ? "/go/{handle}" : value
    );
  },
});

/** Pages on `gated`, with `plugins`. */
async function boot(
  dialect: TestDialect,
  plugins: (typeof linkAddresses)[] = []
): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    plugins,
    collections: [
      defineCollection({
        slug: PAGES,
        ...drafts,
        workflow: gated,
        fields: [text({ name: "title" })],
      }),
    ],
  });
  expect(current.adapter.dialect).toBe(dialect);
  return current;
}

/** A registration of `workflow`, attached to `collections`, as a start registers one. */
function registered(
  workflow: RegisteredWorkflow["workflow"],
  collections: readonly string[] = [PAGES]
): RegisteredWorkflow {
  return {
    workflow,
    definitionHash: workflowDefinitionHash(workflow),
    configPath: null,
    collections,
    singles: [],
  };
}

/** Registers `entries` in place of what the site registered, as a start after a deploy does. */
function deploy(...entries: RegisteredWorkflow[]): void {
  const previous = publishWorkflows(
    new Map(entries.map(entry => [entry.workflow.slug, entry]))
  );
  booted ??= previous;
}

/**
 * Registers `entries` as a start does that could not read the Builder's collections registry:
 * a Builder collection's workflow is unknown to it, so none is attached.
 */
function deployUnreadBuilder(...entries: RegisteredWorkflow[]): void {
  const previous = publishWorkflowJudgement({
    ...currentWorkflowJudgement(),
    registered: new Map(entries.map(entry => [entry.workflow.slug, entry])),
    builderRowsUnread: ["dynamic_collections"],
  });
  booted ??= previous.registered;
}

/**
 * Registers `entries` as a start does that found `fallbacks`: Builder entities whose workflow could
 * not be used, so none is attached to them.
 */
function deployWithFallbacks(
  fallbacks: readonly WorkflowFallback[],
  ...entries: RegisteredWorkflow[]
): void {
  const previous = publishWorkflowJudgement({
    ...currentWorkflowJudgement(),
    registered: new Map(entries.map(entry => [entry.workflow.slug, entry])),
    fallbacks,
  });
  booted ??= previous.registered;
}

/** A collection made in the Schema Builder; in development it applies at once. */
async function builderCollection(
  name: string,
  fields: Record<string, unknown>[],
  more: Record<string, unknown> = {}
): Promise<void> {
  await dispatchCollections(
    {} as ServiceContainer,
    "createCollection",
    {},
    { name, label: name, fields, ...more }
  );
}

/** An address participant keeping its record in memory, taking part until the case ends. */
function joinAddresses(): ReturnType<typeof memoryParticipant> {
  const participant = memoryParticipant();
  addParticipant(participant.runner, "plugin:test");
  joined.push(participant.runner);
  return participant;
}

/** A never-published page, stored as a draft by trusted code. */
async function page(t: TestNextly, title = "First"): Promise<string> {
  const handler = t.getService("collectionsHandler") as CollectionsHandler;
  const created = await handler.createEntry(
    { collectionName: PAGES, overrideAccess: true },
    { title }
  );
  const id = (created.data as { id?: unknown } | undefined)?.id;
  if (typeof id !== "string") throw new Error("no id from create");
  return id;
}

/** Takes `step` on a page's one part, as a caller that just read it. */
async function take(
  t: TestNextly,
  id: string,
  step: string,
  caller: WorkflowCaller
): Promise<void> {
  const part = partOf(PAGES, id, null);
  const state = await stateOf(t, part);
  await takeWorkflowStep(t.adapter, {
    document: { scopeKind: "collection", scopeSlug: PAGES, entryId: id },
    step,
    parts: [null],
    seen: [
      {
        part: null,
        revision: state?.revision ?? 0,
        version: await versionOf(t, PAGES, id, null),
      },
    ],
    caller,
  });
}

/** Gives a page's part a review state written under `gated`, as a step would have. */
async function seeded(
  t: TestNextly,
  id: string,
  stage: string,
  approval: ReviewApproval | null = null
): Promise<void> {
  await seedState(t, partOf(PAGES, id, null), stage, {
    definitionHash: workflowDefinitionHash(gated),
    approval,
  });
}

/** Deletes a page to the trash. */
async function trash(t: TestNextly, id: string): Promise<void> {
  await t.nextly.delete({ collection: PAGES, id });
  expect(await stateOf(t, partOf(PAGES, id, null))).toBeNull();
}

/** Restores the entry `id` from the trash; whether it was restored. */
async function restore(t: TestNextly, id: string): Promise<boolean> {
  return (await t.nextly.trash.restore({ id })).item.restored;
}

/** Publishes a page as trusted code: "published", or the refusal it met. */
async function publishing(t: TestNextly, id: string): Promise<unknown> {
  return t.nextly
    .update({
      collection: PAGES,
      id,
      data: { status: "published", _overwrite: true },
    } as never)
    .then(
      () => "published",
      (error: unknown) => error
    );
}

/** The workflow's publish gate holding a page's shared part back, as it refuses. */
const NOT_APPROVED = {
  statusCode: 400,
  publicData: {
    errors: [expect.objectContaining({ path: "shared", code: "NOT_APPROVED" })],
  },
};

/** An entry made through the ordinary write; its id. */
async function made(
  t: TestNextly,
  collection: string,
  data: Record<string, unknown>
): Promise<string> {
  return String((await t.nextly.create({ collection, data })).item.id);
}

/**
 * A Schema Builder collection of jots on the built-in Review workflow, named in the Builder, and
 * one jot holding an approval given under an earlier definition, deleted to the trash: its id and
 * its state as the trash kept it.
 */
async function jotInTrash(
  t: TestNextly
): Promise<{ jot: string; before: Awaited<ReturnType<typeof stateOf>> }> {
  await builderCollection(JOTS, [{ name: "body", type: "text" }], {
    status: true,
    versions: true,
    workflow: "review",
  });
  expect(workflowAttachedTo("collection", JOTS)?.workflow.slug).toBe("review");
  const jot = await made(t, JOTS, { body: "Hello" });
  const part = partOf(JOTS, jot, null);
  // Approved under an earlier definition, through the repository a step writes with: a state the
  // save left is moved there, else one is seeded there.
  const saved = await stateOf(t, part);
  const change = {
    stage: "approved",
    definitionHash: "an-earlier-definition",
    approval: APPROVAL,
  };
  if (saved === null) {
    await seedState(t, part, change.stage, change);
  } else {
    expect(
      await updateReviewState(
        t.adapter as unknown as ReviewStatesDb,
        part,
        saved.revision,
        change,
        "review"
      )
    ).toBe(true);
  }
  const before = await stateOf(t, part);
  expect(before).toMatchObject({
    stage: "approved",
    approval: expect.objectContaining({ digest: "seeded" }),
  });
  await t.nextly.delete({ collection: JOTS, id: jot });
  return { jot, before };
}

/** Renames the jots through the collection registry, as the exported collections service does. */
async function renameJots(t: TestNextly): Promise<void> {
  await new DynamicCollectionRegistryService(
    t.adapter,
    SILENT
  ).updateCollectionMetadata(JOTS, { slug: JOTS_RENAMED });
}

/** The kinds of a page's workflow events, oldest first. */
async function workflowKinds(t: TestNextly, id: string): Promise<string[]> {
  return (await workflowEvents(t, PAGES, id)).map(event => event.kind);
}

describe.each(getConfiguredTestDialects())(
  "a restored entry's review state on %s",
  dialect => {
    it("comes back at its proper stage under a workflow of another slug, and cannot publish past a step that workflow never took", async () => {
      const t = await boot(dialect);
      const id = await page(t);
      const other = await page(t, "Never trashed");
      await seeded(t, other, "approved", APPROVAL);
      const rita = await person(t, "rita", [["sign-off", PAGES]]);
      await take(t, id, "submit", { kind: "system" });
      await take(t, id, "approve", rita);
      expect(await stateOf(t, partOf(PAGES, id, null))).toMatchObject({
        stage: "approved",
        workflow: "gated",
        approval: expect.objectContaining({ by: "rita" }),
      });
      await trash(t, id);
      // Pages go through `gated-copy` now: the same definition, so the same hash, but a workflow
      // that never approved this page.
      deploy(registered(gatedCopy));

      expect(await restore(t, id)).toBe(true);

      // Published by trusted code, the page is held by the workflow's publish gate: under
      // `gated-copy` it has no approval, and it reads at that workflow's first stage, which does
      // not allow publishing.
      expect(await publishing(t, id)).toMatchObject(NOT_APPROVED);
      const stored = (await t.nextly.findByID({
        collection: PAGES,
        id,
        status: "all",
      } as never)) as unknown as { status?: unknown };
      expect(stored.status).toBe("draft");
      // Its state under `gated` is removed, as a start removes a switched workflow's, recorded,
      // and the versions `gated` pinned for it are released.
      expect(await stateOf(t, partOf(PAGES, id, null))).toBeNull();
      expect(await workflowKinds(t, id)).toContain("workflow-detached");
      const pins = await t.adapter.select(VERSION_PINS_TABLE, {
        where: {
          and: [
            { column: "entryId", op: "=", value: id },
            { column: "holder", op: "=", value: WORKFLOW_PIN_HOLDER },
          ],
        },
      });
      expect(pins).toEqual([]);
      // Another page's state under `gated` is the next start's to remove, not the restore's.
      expect(await stateOf(t, partOf(PAGES, other, null))).toMatchObject({
        stage: "approved",
        workflow: "gated",
      });
    });

    it("removes the review state of an entry whose collection has no workflow now", async () => {
      const t = await boot(dialect);
      const id = await page(t);
      const other = await page(t, "Never trashed");
      await seeded(t, id, "approved", APPROVAL);
      await seeded(t, other, "approved", APPROVAL);
      await trash(t, id);
      deploy();

      expect(await restore(t, id)).toBe(true);

      expect(await stateOf(t, partOf(PAGES, id, null))).toBeNull();
      expect(await workflowKinds(t, id)).toContain("workflow-detached");
      expect(await stateOf(t, partOf(PAGES, other, null))).toMatchObject({
        stage: "approved",
      });
      expect(await workflowKinds(t, other)).not.toContain("workflow-detached");
    });

    it("follows a stage renamed while it was in the trash, keeping what it held", async () => {
      const t = await boot(dialect);
      const id = await page(t);
      const other = await page(t, "Never trashed");
      await seeded(t, id, "review");
      await seeded(t, other, "review");
      await trash(t, id);
      deploy(registered(renamed));

      expect(await restore(t, id)).toBe(true);

      // In the stage under its new name, under the definition the rename restamps it to.
      expect(await stateOf(t, partOf(PAGES, id, null))).toMatchObject({
        stage: "inReview",
        definitionHash: workflowDefinitionHash(renamed),
        workflow: "gated",
      });
      expect(await workflowKinds(t, id)).toContain("workflow-stage-renamed");
      // Another page is neither moved nor restamped: the next start follows it.
      expect(await stateOf(t, partOf(PAGES, other, null))).toMatchObject({
        stage: "review",
        definitionHash: workflowDefinitionHash(gated),
      });
    });

    it("moves it out of a stage removed while it was in the trash, its approval withdrawn", async () => {
      const t = await boot(dialect);
      const id = await page(t);
      await seeded(t, id, "approved", APPROVAL);
      await trash(t, id);
      deploy(registered(remapped));

      expect(await restore(t, id)).toBe(true);

      expect(await stateOf(t, partOf(PAGES, id, null))).toMatchObject({
        stage: "review",
        approval: null,
        definitionHash: workflowDefinitionHash(remapped),
      });
      expect(await workflowKinds(t, id)).toContain("workflow-stage-removed");
    });

    it("withdraws an approval given under an earlier definition, and only the restored entry's", async () => {
      const t = await boot(dialect);
      const id = await page(t, "Restored");
      const other = await page(t, "Never trashed");
      await seeded(t, id, "approved", APPROVAL);
      await seeded(t, other, "approved", APPROVAL);
      await trash(t, id);
      const now = registered(stricter(false));
      deploy(now);

      expect(await restore(t, id)).toBe(true);

      // Moved where the definition sends a withdrawn approval: its first stage.
      expect(await stateOf(t, partOf(PAGES, id, null))).toMatchObject({
        stage: "draft",
        approval: null,
        definitionHash: now.definitionHash,
      });
      expect(await workflowKinds(t, id)).toContain(
        "workflow-approval-withdrawn-by-definition"
      );
      // Another page's state is the next start's to follow: the restore leaves it as it is.
      expect(await stateOf(t, partOf(PAGES, other, null))).toMatchObject({
        stage: "approved",
        approval: expect.objectContaining({ digest: "seeded" }),
        definitionHash: workflowDefinitionHash(gated),
      });
    });

    it("keeps an approval given under an earlier definition where the workflow keeps approvals", async () => {
      const t = await boot(dialect);
      const id = await page(t);
      await seeded(t, id, "approved", APPROVAL);
      await trash(t, id);
      deploy(registered(stricter(true)));

      expect(await restore(t, id)).toBe(true);

      expect(await stateOf(t, partOf(PAGES, id, null))).toMatchObject({
        stage: "approved",
        approval: expect.objectContaining({ digest: "seeded" }),
      });
    });

    it("puts its review state back as it was where the workflow is unchanged", async () => {
      const t = await boot(dialect);
      const id = await page(t);
      await seeded(t, id, "approved", APPROVAL);
      await trash(t, id);

      expect(await restore(t, id)).toBe(true);

      expect(await stateOf(t, partOf(PAGES, id, null))).toMatchObject({
        stage: "approved",
        approval: expect.objectContaining({ digest: "seeded" }),
        definitionHash: workflowDefinitionHash(gated),
        workflow: "gated",
      });
      expect(await workflowKinds(t, id)).not.toContain("workflow-detached");
    });

    it("follows the workflow of each entry the deletion took with it, under its own collection", async () => {
      vi.stubEnv("NODE_ENV", "development");
      const t = await boot(dialect);
      for (const [name, fields] of [
        [AUTHORS, [{ name: "name", type: "text" }]],
        [
          BOOKS,
          [
            { name: "name", type: "text" },
            {
              name: "writtenBy",
              type: "relationship",
              options: {
                target: AUTHORS,
                relationType: "manyToOne",
                onDelete: "cascade",
              },
            },
          ],
        ],
      ] as const) {
        await dispatchCollections(
          {} as ServiceContainer,
          "createCollection",
          {},
          { name, label: name, fields }
        );
      }
      // Books go through `gated` too.
      deploy(registered(gated, [PAGES, BOOKS]));
      const author = String(
        (await t.nextly.create({ collection: AUTHORS, data: { name: "Ada" } }))
          .item.id
      );
      const book = String(
        (
          await t.nextly.create({
            collection: BOOKS,
            data: { name: "Notes", writtenBy: author },
          })
        ).item.id
      );
      await seedState(t, partOf(BOOKS, book, null), "approved", {
        definitionHash: workflowDefinitionHash(gated),
        approval: APPROVAL,
      });
      await t.nextly.delete({ collection: AUTHORS, id: author });
      expect(await stateOf(t, partOf(BOOKS, book, null))).toBeNull();
      // Books go through `gated-copy` now.
      deploy(registered(gated), registered(gatedCopy, [BOOKS]));

      expect(await t.nextly.trash.restore({ id: author })).toMatchObject({
        item: { restored: true },
      });

      expect(await stateOf(t, partOf(BOOKS, book, null))).toBeNull();
      expect(
        (await workflowEvents(t, BOOKS, book)).map(event => event.kind)
      ).toContain("workflow-detached");
    });

    it("picks up a workflow attached while it was in the trash, held at that workflow's first stage", async () => {
      const t = await boot(dialect);
      // Pages went through no workflow when this one was deleted, so it kept no review state.
      deploy();
      const id = await page(t);
      await trash(t, id);
      deploy(registered(gated));

      expect(await restore(t, id)).toBe(true);

      // No state: it reads as `gated`'s first stage, and the gate holds its publish.
      expect(await stateOf(t, partOf(PAGES, id, null))).toBeNull();
      expect(await publishing(t, id)).toMatchObject(NOT_APPROVED);
      expect(await workflowKinds(t, id)).not.toContain("workflow-detached");
    });

    it("is left as kept while a Builder registry cannot be read, as a start leaves it", async () => {
      vi.stubEnv("NODE_ENV", "development");
      const t = await boot(dialect);
      await builderCollection(AUTHORS, [{ name: "name", type: "text" }]);
      // Authors go through `gated`, as a start that read the Builder's registry registers them.
      deploy(registered(gated, [PAGES, AUTHORS]));
      const author = await made(t, AUTHORS, { name: "Ada" });
      await seedState(t, partOf(AUTHORS, author, null), "approved", {
        definitionHash: workflowDefinitionHash(gated),
        approval: APPROVAL,
      });
      await t.nextly.delete({ collection: AUTHORS, id: author });
      // A start that could not read that registry attaches no workflow to authors.
      deployUnreadBuilder(registered(gated));

      expect(await t.nextly.trash.restore({ id: author })).toMatchObject({
        item: { restored: true },
      });

      // Not taken for a workflow taken away: the state, its approval and history stay as kept,
      // for the next start that reads the registry to follow.
      expect(await stateOf(t, partOf(AUTHORS, author, null))).toMatchObject({
        stage: "approved",
        workflow: "gated",
        approval: expect.objectContaining({ digest: "seeded" }),
      });
      expect(
        (await workflowEvents(t, AUTHORS, author)).map(event => event.kind)
      ).not.toContain("workflow-detached");
    });

    it("leaves nothing of what it followed where the restore is refused after it, and follows once when it goes through", async () => {
      vi.stubEnv("NODE_ENV", "development");
      const t = await boot(dialect, [linkAddresses]);
      const addresses = joinAddresses();
      await builderCollection(AUTHORS, [{ name: "name", type: "text" }]);
      await builderCollection(LINKS, [
        { name: "title", type: "text" },
        { name: "handle", type: "text" },
        {
          name: "author",
          type: "relationship",
          options: {
            target: AUTHORS,
            relationType: "manyToOne",
            onDelete: "cascade",
          },
        },
      ]);
      deploy(registered(gated, [PAGES, AUTHORS]));
      const author = await made(t, AUTHORS, { name: "Ada" });
      const link = await made(t, LINKS, {
        title: "First",
        handle: "x",
        author,
      });
      await seedState(t, partOf(AUTHORS, author, null), "approved", {
        definitionHash: workflowDefinitionHash(gated),
        approval: APPROVAL,
      });
      await t.nextly.delete({ collection: AUTHORS, id: author });
      // The link's claim let go by hand, as the delete lets it go, so the restore is judged alone.
      await t.adapter.transaction(tx =>
        addresses.runner.record(
          [{ holder: { collection: LINKS, id: link }, holds: [] }],
          tx,
          newSaveKey()
        )
      );
      // Meanwhile another link takes /go/x, and authors' workflow is taken away.
      const second = await made(t, LINKS, { title: "Second", handle: "x" });
      deploy(registered(gated));

      const refused = await t.nextly.trash.restore({ id: author }).then(
        () => "restored",
        (error: unknown) => (NextlyError.is(error) ? error.code : error)
      );

      // Refused by the address, after the follow ran on the same transaction: rolled back whole,
      // so no removal of its state is recorded and the record still keeps it.
      expect(refused).toBe("DUPLICATE");
      expect(
        (await workflowEvents(t, AUTHORS, author)).map(event => event.kind)
      ).not.toContain("workflow-detached");
      expect(
        (await t.nextly.trash.list({})).items.map(item => item.itemId)
      ).toEqual([author]);

      // Once the address is free the restore goes through, and its state is removed once.
      await t.nextly.update({
        collection: LINKS,
        id: second,
        data: { handle: "y", _overwrite: true },
      } as never);
      expect(await t.nextly.trash.restore({ id: author })).toMatchObject({
        item: { restored: true },
      });
      expect(await stateOf(t, partOf(AUTHORS, author, null))).toBeNull();
      expect(
        (await workflowEvents(t, AUTHORS, author)).filter(
          event => event.kind === "workflow-detached"
        )
      ).toHaveLength(1);
    });

    it("keeps the state of an entry whose Builder collection was renamed since, while the workflows in force name it by its earlier slug", async () => {
      vi.stubEnv("NODE_ENV", "development");
      const t = await boot(dialect);
      const { jot, before } = await jotInTrash(t);
      // Renamed while the jot is in the trash, through the registry, with the workflows in force
      // put back as they stood before it: as where judging them again after the rename did not
      // run, so they still name the collection by its earlier slug.
      const judged = currentWorkflowJudgement();
      await renameJots(t);
      publishWorkflowJudgement(judged);
      expect(workflowAttachedTo("collection", JOTS_RENAMED)).toBeUndefined();

      expect(await t.nextly.trash.restore({ id: jot })).toMatchObject({
        item: { restored: true },
      });

      // Its own row still names Review, so its state is no detached workflow's: kept as it was.
      expect(await stateOf(t, partOf(JOTS_RENAMED, jot, null))).toMatchObject({
        stage: before?.stage,
        workflow: "review",
        approval: expect.objectContaining({ digest: "seeded" }),
      });
      expect(
        (await workflowEvents(t, JOTS_RENAMED, jot)).map(event => event.kind)
      ).not.toContain("workflow-detached");
    });

    it("follows the workflow of an entry whose Builder collection was renamed since, the rename having judged the workflows again", async () => {
      vi.stubEnv("NODE_ENV", "development");
      const t = await boot(dialect);
      const { jot } = await jotInTrash(t);

      await renameJots(t);
      expect(
        workflowAttachedTo("collection", JOTS_RENAMED)?.workflow.slug
      ).toBe("review");
      expect(await t.nextly.trash.restore({ id: jot })).toMatchObject({
        item: { restored: true },
      });

      // Followed under the new slug as a start would follow it: still Review's, with the approval
      // given under an earlier definition withdrawn, since Review keeps no approvals.
      expect(await stateOf(t, partOf(JOTS_RENAMED, jot, null))).toMatchObject({
        workflow: "review",
        approval: null,
      });
      expect(
        (await workflowEvents(t, JOTS_RENAMED, jot)).map(event => event.kind)
      ).not.toContain("workflow-detached");
    });

    it("keeps the state of an entry whose Builder collection the judgement names as fallen back from its workflow for not keeping drafts, where its row keeps them", async () => {
      vi.stubEnv("NODE_ENV", "development");
      const t = await boot(dialect);
      const { jot, before } = await jotInTrash(t);
      // A judgement of the jots' row that found Review could not be used by the `drafts` rule: none
      // is attached, and the jots are named as fallen back from it. Their row keeps drafts (Status
      // and Version history on), which that rule reads from the row alone, so the fallback is no
      // answer for it.
      deployWithFallbacks(
        [
          {
            kind: "collection",
            slug: JOTS,
            workflow: "review",
            reason: "cannot-attach",
            rule: "drafts",
            why: "it does not keep drafts.",
          },
        ],
        registered(gated)
      );

      expect(await t.nextly.trash.restore({ id: jot })).toMatchObject({
        item: { restored: true },
      });

      // Its own row keeps drafts and names Review: kept as it was, not removed as a detached
      // workflow's.
      expect(await stateOf(t, partOf(JOTS, jot, null))).toMatchObject({
        stage: before?.stage,
        workflow: "review",
      });
      expect(
        (await workflowEvents(t, JOTS, jot)).map(event => event.kind)
      ).not.toContain("workflow-detached");
    });

    it("removes the state of an entry whose Builder collection the judgement names as fallen back from the workflow its row names by the attachment rules", async () => {
      vi.stubEnv("NODE_ENV", "development");
      const t = await boot(dialect);
      const { jot } = await jotInTrash(t);
      // A judgement that found Review could not be attached beside the other entities: none is
      // attached, and the jots are named as fallen back from Review, the workflow their row names.
      // That rule reads more than the row, so the fallback answers it.
      deployWithFallbacks(
        [
          {
            kind: "collection",
            slug: JOTS,
            workflow: "review",
            reason: "cannot-attach",
            rule: "attachment",
            why: "a permission it seeds would be another entity's.",
          },
        ],
        registered(gated)
      );

      expect(await t.nextly.trash.restore({ id: jot })).toMatchObject({
        item: { restored: true },
      });

      // Judged under its slug and attached to nothing: detached, as a start detaches it.
      expect(await stateOf(t, partOf(JOTS, jot, null))).toBeNull();
      expect(
        (await workflowEvents(t, JOTS, jot)).map(event => event.kind)
      ).toContain("workflow-detached");
    });

    it("removes the state of an entry whose Builder collection's workflow was removed while it was in the trash", async () => {
      vi.stubEnv("NODE_ENV", "development");
      const t = await boot(dialect);
      const { jot } = await jotInTrash(t);
      // Removed in the Schema Builder, which judges the workflows again: the row names none now.
      await dispatchCollections(
        {} as ServiceContainer,
        "updateCollection",
        { collectionName: JOTS },
        { workflow: null }
      );
      expect(workflowAttachedTo("collection", JOTS)).toBeUndefined();

      expect(await t.nextly.trash.restore({ id: jot })).toMatchObject({
        item: { restored: true },
      });

      // Not kept as though the judgement had not seen it: detached, as a start detaches it.
      expect(await stateOf(t, partOf(JOTS, jot, null))).toBeNull();
      expect(
        (await workflowEvents(t, JOTS, jot)).map(event => event.kind)
      ).toContain("workflow-detached");
    });
  }
);
