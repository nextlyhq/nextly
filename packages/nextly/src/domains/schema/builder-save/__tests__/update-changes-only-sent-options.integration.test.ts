/**
 * An update of a Schema Builder entity changes only the admin options it sends, for a collection, a
 * Single and a field group, on every configured dialect.
 *
 * The settings dialog knows some of the options (the icon, a field group's category) and the API
 * sets others: the menu group, the order, `hidden`, the sidebar group, the title field. One
 * ordinary save in the dialog has to leave those as they were, in the database, in the definition
 * file and in the migration a deploy applies. An option is cleared by sending its empty value; the
 * Content menu group of a collection or a Single goes with the older `sidebarGroup` it replaces,
 * since an empty group is no group, the default heading.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";

import { BuilderProject, type Kind } from "./helpers/builder-project";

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

type Json = Record<string, unknown>;

const FIELDS = [{ name: "note", type: "text", label: "Note" }];
/** What the API sets and no dialog offers. */
const BY_API = {
  group: "Shop",
  order: 5,
  hidden: true,
  sidebarGroup: "shop",
  useAsTitle: "note",
};

/** An update of these options, as each kind's own request spells them. */
const options = (kind: Kind, admin: Json): Json =>
  kind === "collection" ? admin : { admin };

describe.each(getConfiguredTestDialects())(
  "an update's admin options (%s)",
  dialect => {
    let project: BuilderProject;

    beforeEach(async () => {
      project = await BuilderProject.open(dialect);
    }, 180_000);
    afterEach(() => project.close(), 180_000);

    describe.each(["collection", "single", "fieldGroup"] as const)(
      "of a %s",
      kind => {
        beforeEach(() =>
          project.create(kind, {
            label: "Thing",
            fields: FIELDS,
            ...options(kind, { icon: "Link", ...BY_API }),
          })
        );

        /** The options here, in the file, and on a site the project is deployed to. */
        async function everywhere(): Promise<unknown[]> {
          const checked = await project.check();
          expect(checked.code, checked.said).toBe(0);
          const url = await project.database();
          const ran = await project.migrate(url);
          expect(ran.code, ran.said).toBe(0);
          return [
            (await project.row(kind)).admin,
            project.entry(kind).admin,
            (await project.row(kind, url)).admin,
          ];
        }

        it("leaves every option the dialog does not send as it was", async () => {
          const sent =
            kind === "fieldGroup"
              ? { icon: "Star", category: "Layout" }
              : { icon: "Star" };
          await project.update(kind, {
            description: "Said later",
            ...options(kind, sent),
          });

          const after = { ...BY_API, ...sent };
          expect(await everywhere()).toEqual([after, after, after]);
        }, 300_000);

        it("clears the one option whose empty value it sends", async () => {
          await project.update(kind, options(kind, { group: "" }));

          // A field group is in no Content menu: its group is an option like any other.
          const {
            group: _group,
            sidebarGroup: _sidebarGroup,
            ...rest
          } = BY_API;
          const after =
            kind === "fieldGroup"
              ? { icon: "Link", ...BY_API, group: "" }
              : { icon: "Link", ...rest };
          expect(await everywhere()).toEqual([after, after, after]);
        }, 300_000);
      }
    );
  }
);
