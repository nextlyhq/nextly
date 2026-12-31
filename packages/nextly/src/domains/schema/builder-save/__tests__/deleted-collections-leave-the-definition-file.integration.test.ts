/**
 * A collection deleted in the Schema Builder leaves the definition file with the delete, alone and
 * with others in one request, and every other entry stays, on every configured dialect.
 *
 * The server's delete is the file's one writer. An entry left behind would bring the collection
 * back in the next migration; one taken out beside it would drop a collection nobody deleted.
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

describe.each(getConfiguredTestDialects())(
  "collections deleted in the Schema Builder (%s)",
  dialect => {
    let project: BuilderProject;

    beforeEach(async () => {
      project = await BuilderProject.open(dialect);
      for (const name of ["posts", "tags", "notes", "kept"]) {
        await project.create("collection", {
          name,
          label: name,
          icon: "Link",
          fields: FIELDS,
        });
      }
      await project.create("single", { label: "Thing", fields: FIELDS });
    }, 180_000);
    afterEach(() => project.close(), 180_000);

    it.each([
      ["one collection", ["posts"], ["tags", "notes", "kept"]],
      [
        "several collections in one request",
        ["posts", "tags", "notes"],
        ["kept"],
      ],
    ])(
      "takes %s out of the definition file and leaves every other entry",
      async (_what, deleted, left) => {
        await project.deleteCollections(deleted);

        expect(project.listed("collection")).toEqual(left);
        expect(project.listed("single")).toEqual(["thing"]);
        const checked = await project.check();
        expect(checked.code, checked.said).toBe(0);
      },
      300_000
    );
  }
);
