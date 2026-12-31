/**
 * The number of versions a Schema Builder collection or Single keeps is the same in its registry
 * row, its definition file and its migration after every update, on every configured dialect.
 *
 * The settings dialog can set a limit back to the default, which keeps 50. Only the dialog means
 * that by it: a save of fields, and an update that does not name the limit, say nothing about it,
 * and a limit set before has to outlive both. A limit that one of the two records lost made a
 * deployed site keep another number of versions than the site the change was made on, and no
 * check named it.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";

import { BuilderProject } from "./helpers/builder-project";

vi.mock("../../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../cli/utils/config-loader")
  >()),
  loadConfig: async () => {
    const config = (
      await import("./helpers/builder-project")
    ).builderProjectConfig();
    return { config, appConfig: config, dependencies: [] };
  },
}));

const FIELDS = [{ name: "note", type: "text", label: "Note" }];
const MORE_FIELDS = [...FIELDS, { name: "more", type: "text", label: "More" }];

describe.each(getConfiguredTestDialects())(
  "the number of versions kept (%s)",
  dialect => {
    let project: BuilderProject;

    beforeEach(async () => {
      project = await BuilderProject.open(dialect);
    }, 180_000);
    afterEach(() => project.close(), 180_000);

    describe.each(["collection", "single"] as const)("by a %s", kind => {
      beforeEach(() =>
        project.create(kind, {
          label: "Thing",
          status: true,
          versions: true,
          versionsMaxPerDoc: 10,
          fields: FIELDS,
        })
      );

      /** The limit here and on a site the project is deployed to, with nothing left unwritten. */
      async function kept(): Promise<{ here: unknown; deployed: unknown }> {
        const checked = await project.check();
        expect(checked.code, checked.said).toBe(0);
        const url = await project.database();
        const ran = await project.migrate(url);
        expect(ran.code, ran.said).toBe(0);
        const limit = (row: Record<string, unknown>) =>
          (row.versions as { maxPerDoc?: unknown } | null)?.maxPerDoc;
        return {
          here: limit(await project.row(kind)),
          deployed: limit(await project.row(kind, url)),
        };
      }

      it("is the default again where the dialog sets it back", async () => {
        await project.update(kind, { versions: true, versionsMaxPerDoc: null });
        expect(await kept()).toEqual({ here: 50, deployed: 50 });
      }, 300_000);

      it("outlives a save of fields", async () => {
        await project.saveFields(kind, MORE_FIELDS);
        expect(await kept()).toEqual({ here: 10, deployed: 10 });
      }, 300_000);

      it("outlives an update that says nothing about the history", async () => {
        await project.update(kind, { description: "Said later" });
        expect(await kept()).toEqual({ here: 10, deployed: 10 });
      }, 300_000);

      it("outlives an update that sends the switch without a limit", async () => {
        await project.update(kind, { versions: true, description: "Later" });
        expect(await kept()).toEqual({ here: 10, deployed: 10 });
      }, 300_000);

      // Where the row kept the default and the two files an earlier number: the dialog opens with
      // the row's number and sends it, and the save writes the migration the deployed site lacks.
      it("reaches a deployed site that still has an earlier number at the next save", async () => {
        await project.update(kind, { versions: true, versionsMaxPerDoc: 50 });
        const earlier = (entry: Record<string, unknown>) => ({
          ...entry,
          versionsMaxPerDoc: 10,
        });
        project.editEntry(kind, earlier);
        project.editRecord(kind, earlier);

        await project.update(kind, { versions: true, versionsMaxPerDoc: 50 });

        expect(project.newestSettingsChanges()).toContain("versionsMaxPerDoc");
        expect(await kept()).toEqual({ here: 50, deployed: 50 });
      }, 300_000);

      it("is the default where the history is turned off and later on again", async () => {
        await project.update(kind, { versions: false });
        await project.update(kind, { versions: true });
        expect(await kept()).toEqual({ here: 50, deployed: 50 });
      }, 300_000);
    });
  }
);
