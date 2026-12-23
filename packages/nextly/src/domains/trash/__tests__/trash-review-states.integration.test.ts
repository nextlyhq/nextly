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
 *   start's to follow, not a restore's.
 *
 * @module domains/trash/__tests__/trash-review-states.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { defineCollection, text } from "../../../config";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { VERSION_PINS_TABLE } from "../../versions/version-pins";
import { defineWorkflow } from "../../workflows/define-workflow";
import { workflowDefinitionHash } from "../../workflows/hash";
import {
  publishWorkflows,
  type RegisteredWorkflow,
} from "../../workflows/registry";
import type { ReviewApproval } from "../../workflows/review-state-repository";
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
afterEach(async () => {
  if (booted !== undefined) publishWorkflows(booted);
  booted = undefined;
  await current?.destroy();
  current = undefined;
  vi.unstubAllEnvs();
});

/** Pages on `gated`. */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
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
      const published = await t.nextly
        .update({
          collection: PAGES,
          id,
          data: { status: "published", _overwrite: true },
        } as never)
        .then(
          () => "published",
          (error: unknown) => error
        );
      expect(published).toMatchObject({
        statusCode: 400,
        publicData: {
          errors: [
            expect.objectContaining({ path: "shared", code: "NOT_APPROVED" }),
          ],
        },
      });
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
  }
);
