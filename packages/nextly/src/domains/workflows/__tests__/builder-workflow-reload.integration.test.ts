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
 *
 * The plausible broken surface: the reload publishes its judgement, but the configuration the
 * services read keeps the workflows the process started with, so a save judges, and refreshes, by
 * definitions the reload replaced.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../../config";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { reloadNextlyConfig } from "../../../init/reload-config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import { defineWorkflow } from "../define-workflow";
import { workflowAttachedTo, workflowFallbackOf } from "../registry";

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

/** A workflow the configuration lists and attaches nowhere. */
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

const NEWS = "bwr_news";

let current: TestNextly | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  await current?.destroy();
  current = undefined;
});

async function boot(
  dialect: TestDialect,
  workflows: (typeof copyedit)[]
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
