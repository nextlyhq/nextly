/**
 * A save of fields takes along the `admin` options that name them, for a collection, a Single and
 * a field group: the title field and the list columns follow a renamed field, and let a removed
 * one go, with the definition file, the newest migration, the registry and every database the
 * project is deployed to saying the same.
 *
 * The definition file refuses an entity whose options name no field of its own, so a save that
 * left them as they were was refused whole. The dialogs offer neither option: they are set over
 * the API or written into the file, as a collection's list columns are here, which its API does
 * not take.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORAGE_MODES } from "../../../../plugins/__tests__/helpers/dialect-matrix";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";

import { BuilderProject, KINDS, type Kind } from "./helpers/builder-project";

vi.mock("../../../../cli/utils/config-loader", async original => ({
  ...(await original<typeof import("../../../../cli/utils/config-loader")>()),
  loadConfig: async () => {
    const { builderProjectConfig } = await import("./helpers/builder-project");
    const config = builderProjectConfig();
    return { config, appConfig: config, dependencies: [] };
  },
}));

const text = (name: string) => ({ name, type: "text", label: name });
/** The confirmation the Builder sends with the removal of a field. */
const removing = (field: string) => ({
  resolutions: { [field]: { action: "confirm_drop" } },
});
/** The options that name fields, beside two that name none. */
const OPTIONS = {
  icon: "Link",
  order: 5,
  useAsTitle: "headline",
  defaultColumns: ["headline", "teaser"],
};
const TABLE: Record<Kind, string> = {
  collection: "dc_thing",
  single: "single_thing",
  fieldGroup: "fg_thing",
};

const CASES = getConfiguredTestDialects().flatMap(dialect =>
  STORAGE_MODES.map(storage => ({ dialect, ...storage }))
);

describe.each(CASES)(
  "the admin options a save of fields takes along ($dialect, $name)",
  ({ dialect, perLanguageStorage }) => {
    let project: BuilderProject;

    beforeEach(async () => {
      project = await BuilderProject.open(dialect, perLanguageStorage);
    }, 180_000);
    afterEach(() => project.close(), 180_000);

    // As the Schema Builder saves one: the fields, then the settings it shows, without what nobody
    // chose. The server adds none of it.
    it.each(Object.keys(KINDS) as Kind[])(
      "stay without an icon and a history limit nobody chose (%s)",
      async kind => {
        const history = kind === "fieldGroup" ? {} : { versions: true };
        await project.create(kind, {
          label: "Thing",
          ...history,
          fields: [text("headline")],
        });
        await project.saveFields(kind, [text("headline"), text("teaser")]);
        await project.update(kind, { description: "Said later", ...history });

        const url = await project.database();
        const ran = await project.migrate(url);
        expect(ran.code, ran.said).toBe(0);
        const entry = project.entry(kind);
        const held = [
          entry,
          project.recorded(kind),
          await project.row(kind),
          await project.row(kind, url),
        ];
        for (const { admin } of held) {
          expect((admin as { icon?: unknown } | null)?.icon ?? "").toBe("");
        }
        expect(entry).toMatchObject({ description: "Said later" });
        // A Single's server spells its own default out, which means the same.
        expect(entry.versionsMaxPerDoc).toBe(
          kind === "single" ? 50 : undefined
        );
      },
      300_000
    );

    describe.each(Object.keys(KINDS) as Kind[])("%s", kind => {
      /** The entity with its options set, each in the shape its update takes. */
      beforeEach(async () => {
        await project.create(kind, {
          label: "Thing",
          fields: [text("headline"), text("teaser"), text("body")],
        });
        if (kind === "collection") {
          const { defaultColumns, ...sent } = OPTIONS;
          await project.update(kind, sent);
          project.editEntry(kind, ({ admin, ...entry }) => ({
            ...entry,
            admin: { ...(admin as object), defaultColumns },
          }));
          const written = await project.migrateCreate("list_columns");
          expect(written.code, written.said).toBe(0);
        } else {
          await project.update(kind, { admin: OPTIONS });
        }
        expect(project.entry(kind).admin).toEqual(OPTIONS);
        expect(project.recorded(kind).admin).toEqual(OPTIONS);
      }, 180_000);

      /** The file, the newest migration, the registry and a new database all hold `admin`. */
      async function everywhere(admin: Record<string, unknown>) {
        expect(project.entry(kind).admin).toEqual(admin);
        expect(project.recorded(kind).admin).toEqual(admin);
        expect((await project.row(kind)).admin).toEqual(admin);
        const checked = await project.check();
        expect(checked.code, checked.said).toBe(0);
        expect(checked.said).not.toContain("so they are kept:");
        const url = await project.database();
        const ran = await project.migrate(url);
        expect(ran.code, ran.said).toBe(0);
        expect((await project.row(kind, url)).admin).toEqual(admin);
      }

      it("follow a renamed field", async () => {
        await project.saveFields(
          kind,
          [text("title_line"), text("teaser"), text("body")],
          {
            renameResolutions: [
              {
                // The table that holds the field's column on this layout.
                tableName: perLanguageStorage
                  ? `${TABLE[kind]}_locales`
                  : TABLE[kind],
                fromColumn: "headline",
                toColumn: "title_line",
                choice: "rename",
              },
            ],
          }
        );
        await everywhere({
          icon: "Link",
          order: 5,
          useAsTitle: "title_line",
          defaultColumns: ["title_line", "teaser"],
        });
      }, 300_000);

      it("let a removed field go, and say no list columns once none is left", async () => {
        await project.saveFields(
          kind,
          [text("teaser"), text("body")],
          removing("headline")
        );
        await everywhere({
          icon: "Link",
          order: 5,
          defaultColumns: ["teaser"],
        });

        await project.saveFields(kind, [text("body")], removing("teaser"));
        await everywhere({ icon: "Link", order: 5 });
      }, 300_000);

      it("let a removed field go that only the newest migration still names", async () => {
        // As an earlier release left the file: without any `admin` option.
        project.editEntry(kind, ({ admin: _admin, ...entry }) => entry);
        await project.saveFields(
          kind,
          [text("teaser"), text("body")],
          removing("headline")
        );
        await everywhere({
          icon: "Link",
          order: 5,
          defaultColumns: ["teaser"],
        });
      }, 300_000);
    });
  }
);
