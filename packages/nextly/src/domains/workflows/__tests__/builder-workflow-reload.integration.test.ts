/**
 * A configuration reload under `next dev` that changes the workflows the configuration lists
 * (`defineConfig({ workflows })`) is what every Schema Builder save after it is judged by, on every
 * configured dialect. The reload is driven through `reloadNextlyConfig` itself, the loader handed
 * each edit.
 *
 * - A reload that removes a listed workflow leaves a Builder collection naming it without one, and
 *   a later save that changes only its description does not put it back: the save is judged by the
 *   workflows the reload landed, which no longer define it, so it is refused.
 * - A reload that adds one lets a Builder collection name it at once.
 * - A reload that removes a listed workflow ends its review cycles: an approval given under it is
 *   gone, so a reload that restores the workflow makes no old approval current again, and the
 *   draft cannot be published without another review.
 * - A reload that adds `renamedFrom` to a stage renamed earlier moves the parts left in the old
 *   name, though the definition hash leaves `renamedFrom` out.
 * - A reload that attaches a workflow stops a scheduled release that would publish a draft no one
 *   reviewed, before its moment, and its owner is told.
 * - A reload that changes the permission a step checks seeds it for each entity on the workflow, a
 *   Builder collection among them, so it can be granted at once.
 *
 * The plausible broken surface: the reload publishes its judgement, but the configuration the
 * services read keeps the workflows the process started with, so a save judges, and refreshes, by
 * definitions the reload replaced.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { grantTo } from "../../../__tests__/fixtures/permission-holders";
import { defineConfig } from "../../../config";
import { container } from "../../../di/container";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { reloadNextlyConfig } from "../../../init/reload-config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { consoleLogger } from "../../../shared/types";
import { seedPlainAuthor } from "../../releases/__tests__/helpers/live-author";
import { defineWorkflow } from "../define-workflow";
import { workflowAttachedTo, workflowFallbackOf } from "../registry";
import { takeWorkflowStep } from "../steps";
import type { Workflow } from "../types";

import {
  arrange,
  hardCodes,
  LATER,
  releaseState,
  stoppedNotices,
} from "./helpers/release-approval-harness";
import { partOf, person, stateOf, versionOf } from "./helpers/step-harness";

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

/** Copy edit, its one step checking `permission`. */
const copyeditChecking = (permission: string) =>
  defineWorkflow({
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
        permission,
      },
    ],
  });

/** A workflow the configuration lists and attaches nowhere. */
const copyedit = copyeditChecking("copyedit");

/**
 * Draft → review → done, its review stage named `review`, then `checking` with no hint, then
 * `checking` again, `renamedFrom: "review"`: the same definition hash as the second.
 */
const triage = (review: string, renamedFrom?: string) =>
  defineWorkflow({
    slug: "triage",
    label: "Triage",
    stages: [
      { name: "draft", label: "Draft" },
      {
        name: review,
        label: "Review",
        ...(renamedFrom === undefined ? {} : { renamedFrom }),
      },
      { name: "done", label: "Done", allowsPublish: true },
    ],
    steps: [
      {
        name: "submit",
        label: "Submit",
        kind: "submit",
        from: "draft",
        to: review,
      },
      {
        name: "approve",
        label: "Approve",
        kind: "approve",
        from: review,
        to: "done",
        permission: "triage",
      },
    ],
  });

const NEWS = "bwr_news";

let current: TestNextly | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  await current?.destroy();
  current = undefined;
});

async function boot(
  dialect: TestDialect,
  workflows: Workflow[]
): Promise<void> {
  current = await createTestNextly({ dialect, workflows });
  // The Builder applies what it saves, and a reload applies the configuration, only in development.
  vi.stubEnv("NODE_ENV", "development");
}

/** Saves through the Builder's own routes. */
async function builderCreate(settings: Record<string, unknown>) {
  await dispatchCollections(
    {} as ServiceContainer,
    "createCollection",
    {},
    {
      name: NEWS,
      label: "News",
      fields: [{ name: "title", type: "text" }],
      ...settings,
    }
  );
}
async function builderUpdate(settings: Record<string, unknown>) {
  await dispatchCollections(
    {} as ServiceContainer,
    "updateCollection",
    { collectionName: NEWS },
    settings
  );
}

describe.each(getConfiguredTestDialects())(
  "a reload that changes the listed workflows, then a Builder save (%s)",
  dialect => {
    it("a reload removes a listed workflow: a description-only save does not put it back", async () => {
      await boot(dialect, [copyedit]);
      await builderCreate({
        status: true,
        versions: true,
        workflow: "copyedit",
      });
      expect(workflowAttachedTo("collection", NEWS)?.workflow.slug).toBe(
        "copyedit"
      );

      loaded.config = defineConfig({ workflows: [] });
      await reloadNextlyConfig();
      expect(workflowAttachedTo("collection", NEWS)).toBeUndefined();
      expect(workflowFallbackOf("collection", NEWS)?.reason).toBe("missing");

      // Judged by the workflows the reload landed, which no longer define `copyedit`.
      await expect(
        builderUpdate({ description: "Edited" })
      ).rejects.toMatchObject({
        publicData: { errors: [expect.objectContaining({ path: "workflow" })] },
      });
      expect(workflowAttachedTo("collection", NEWS)).toBeUndefined();
      expect(workflowFallbackOf("collection", NEWS)?.reason).toBe("missing");
    });

    it("a reload that removes a listed workflow ends its approvals, so restoring it revives none", async () => {
      await boot(dialect, [copyedit]);
      await builderCreate({
        status: true,
        versions: true,
        workflow: "copyedit",
      });
      const handler = current!.getService(
        "collectionsHandler"
      ) as CollectionsHandler;
      const created = await handler.createEntry(
        { collectionName: NEWS, overrideAccess: true },
        { title: "Held" }
      );
      const id = (created.data as { id?: string } | undefined)?.id as string;
      const part = partOf(NEWS, id, null);
      const editor = await person(current!, "edith", [["copyedit", NEWS]]);
      await takeWorkflowStep(current!.adapter, {
        document: { scopeKind: "collection", scopeSlug: NEWS, entryId: id },
        step: "edit",
        parts: [null],
        seen: [
          {
            part: null,
            revision: 0,
            version: await versionOf(current!, NEWS, id, null),
          },
        ],
        caller: editor,
      });
      expect((await stateOf(current!, part))?.approval).not.toBeNull();

      loaded.config = defineConfig({ workflows: [] });
      await reloadNextlyConfig();
      loaded.config = defineConfig({ workflows: [copyedit] });
      await reloadNextlyConfig();

      expect(workflowAttachedTo("collection", NEWS)?.workflow.slug).toBe(
        "copyedit"
      );
      expect(await stateOf(current!, part)).toBeNull();
      let refused = false;
      try {
        const answer = (await current!.nextly.publish({
          collection: NEWS as never,
          id,
          locales: "all",
          data: { _overwrite: true },
        } as never)) as { success?: unknown } | null;
        refused = answer !== null && answer.success === false;
      } catch {
        refused = true;
      }
      expect(refused).toBe(true);
    });

    it("a reload that attaches a workflow stops a scheduled release holding an unreviewed draft", async () => {
      await boot(dialect, [copyedit]);
      await builderCreate({
        status: true,
        versions: true,
        workflow: "copyedit",
      });
      // Removed by a reload: the collection has no workflow, and its draft no publish gate.
      loaded.config = defineConfig({ workflows: [] });
      await reloadNextlyConfig();
      expect(workflowAttachedTo("collection", NEWS)).toBeUndefined();
      const handler = current!.getService(
        "collectionsHandler"
      ) as CollectionsHandler;
      const created = await handler.createEntry(
        { collectionName: NEWS, overrideAccess: true },
        { title: "Unreviewed" }
      );
      const id = (created.data as { id?: string } | undefined)?.id as string;
      const author = await seedPlainAuthor(current!);
      for (const action of ["read", "update", "publish", "unpublish"]) {
        await grantTo(current!, author, action, [NEWS]);
      }
      const arranged = await arrange(
        current!,
        [
          {
            scopeKind: "collection",
            scopeSlug: NEWS,
            entryId: id,
            action: "publish",
          },
        ],
        LATER,
        { author }
      );
      expect(await hardCodes(current!, arranged.releaseId)).toEqual([]);

      // Restored: the Builder collection's choice is attached again.
      loaded.config = defineConfig({ workflows: [copyedit] });
      await reloadNextlyConfig();

      expect(workflowAttachedTo("collection", NEWS)?.workflow.slug).toBe(
        "copyedit"
      );
      expect(await releaseState(current!, arranged.releaseId)).toBe("blocked");
      expect(await stoppedNotices(current!, arranged)).toBe(1);
      expect(await hardCodes(current!, arranged.releaseId)).toEqual([
        "NOT_APPROVED",
      ]);
    });

    it("a reload that adds `renamedFrom` to a stage renamed earlier moves the parts left in the old name", async () => {
      await boot(dialect, [triage("review")]);
      await builderCreate({ status: true, versions: true, workflow: "triage" });
      const handler = current!.getService(
        "collectionsHandler"
      ) as CollectionsHandler;
      const created = await handler.createEntry(
        { collectionName: NEWS, overrideAccess: true },
        { title: "Waiting" }
      );
      const id = (created.data as { id?: string } | undefined)?.id as string;
      const part = partOf(NEWS, id, null);
      await takeWorkflowStep(current!.adapter, {
        document: { scopeKind: "collection", scopeSlug: NEWS, entryId: id },
        step: "submit",
        parts: [null],
        seen: [
          {
            part: null,
            revision: 0,
            version: await versionOf(current!, NEWS, id, null),
          },
        ],
        caller: { kind: "system" },
      });
      expect((await stateOf(current!, part))?.stage).toBe("review");

      // Renamed with no hint: the part is left in a stage the workflow no longer has.
      loaded.config = defineConfig({ workflows: [triage("checking")] });
      await reloadNextlyConfig();
      expect((await stateOf(current!, part))?.stage).toBe("review");

      // The hint added: the definition hash is the same, but the sweep has a move to make.
      loaded.config = defineConfig({
        workflows: [triage("checking", "review")],
      });
      await reloadNextlyConfig();
      expect((await stateOf(current!, part))?.stage).toBe("checking");
    });

    it("a reload that changes a step's permission seeds it for the Builder collection on the workflow", async () => {
      await boot(dialect, [copyedit]);
      await builderCreate({
        status: true,
        versions: true,
        workflow: "copyedit",
      });
      const seeded = async (slug: string) =>
        (
          await current!.adapter.select<{ slug: string }>("permissions", {
            columns: ["slug"],
            where: { and: [{ column: "slug", op: "=", value: slug }] },
          })
        ).length;
      expect(await seeded(`copyedit-${NEWS}`)).toBe(1);
      expect(await seeded(`proofread-${NEWS}`)).toBe(0);

      loaded.config = defineConfig({
        workflows: [copyeditChecking("proofread")],
      });
      await reloadNextlyConfig();

      expect(await seeded(`proofread-${NEWS}`)).toBe(1);
    });

    it("a reload whose seeding reports a failed permission warns, and the reload still lands", async () => {
      await boot(dialect, [copyedit]);
      await builderCreate({
        status: true,
        versions: true,
        workflow: "copyedit",
      });
      // The seeder catches each insert's failure and counts it rather than
      // throwing, so only its returned count can tell the reload one failed.
      const seeder = container.get<{
        seedCollectionPermissions(slug: string): Promise<unknown>;
      }>("permissionSeedService");
      const seeding = vi
        .spyOn(seeder, "seedCollectionPermissions")
        .mockResolvedValue({
          created: 0,
          skipped: 0,
          errors: 1,
          total: 1,
          newPermissionIds: [],
        });
      const warn = vi.spyOn(consoleLogger, "warn");
      try {
        loaded.config = defineConfig({
          workflows: [copyeditChecking("proofread")],
        });
        await reloadNextlyConfig();
        expect(seeding).toHaveBeenCalledWith(NEWS);
        expect(
          warn.mock.calls.some(([message]) =>
            String(message).includes("were not all seeded")
          )
        ).toBe(true);
        expect(workflowAttachedTo("collection", NEWS)?.workflow.slug).toBe(
          "copyedit"
        );
      } finally {
        seeding.mockRestore();
        warn.mockRestore();
      }
    });

    it("a reload adds a listed workflow: a Builder collection may name it at once", async () => {
      await boot(dialect, []);

      loaded.config = defineConfig({ workflows: [copyedit] });
      await reloadNextlyConfig();
      await builderCreate({
        status: true,
        versions: true,
        workflow: "copyedit",
      });

      expect(workflowAttachedTo("collection", NEWS)?.workflow.slug).toBe(
        "copyedit"
      );
    });
  }
);
