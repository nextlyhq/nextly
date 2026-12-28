/**
 * Every setting of a Schema Builder entity reaches each database the project is deployed to, and
 * none is taken from one that has it, on every configured dialect.
 *
 * The project is followed from the save to the commands that read what it wrote: the definition
 * file and the migration of a save, `migrate:check`, `nextly migrate` onto a database that holds
 * nothing and onto one already deployed, and a production start that runs its own migrations.
 *
 * Two ways the settings were lost are pinned:
 * - a setting the save wrote into the migration and not into the file, which every command then
 *   read as cleared. One case hands every setting the server takes; another adds one the file
 *   cannot hold, and shows the check naming it;
 * - a file an earlier release left short: its entries carry no `admin` options and no hooks. Read
 *   as it stands, it stopped every deploy, and a migration written from it cleared the options on
 *   the live site. A setting somebody really cleared, in the file or in the Builder, still travels.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";
import type { UpdateSettings } from "../update-save";

import { BuilderProject, KINDS, type Kind } from "./helpers/builder-project";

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
const MORE_FIELDS = [...FIELDS, { name: "more", type: "text", label: "More" }];
const HOOKS = [
  {
    hookId: "auto-slug",
    hookType: "beforeCreate",
    enabled: true,
    config: {},
    order: 0,
  },
];
const ADMIN = {
  icon: "Link",
  group: "Shop",
  order: 5,
  hidden: true,
  sidebarGroup: "shop",
  useAsTitle: "note",
};

/**
 * Every setting a save may name, each off its default. Total over the server's own list of them
 * (`UpdateSettings`), so a setting added there does not compile here until it has a value, and is
 * then followed to the database with the rest.
 */
const EVERY_SETTING: Required<Omit<UpdateSettings, "label">> = {
  labels: { singular: "Thing", plural: "Many things" },
  description: "What it is for",
  ...ADMIN,
  status: true,
  localized: true,
  versions: true,
  versionsMaxPerDoc: 10,
  revalidate: false,
  webhooks: false,
  workflow: "review",
  hooks: HOOKS as Required<UpdateSettings>["hooks"],
};

/** Each kind's create with every setting it has, as its own request spells them. */
const CREATED: Record<Kind, Json> = {
  collection: { ...EVERY_SETTING, fields: FIELDS },
  single: {
    label: "Thing",
    description: EVERY_SETTING.description,
    admin: ADMIN,
    status: true,
    localized: true,
    versions: true,
    versionsMaxPerDoc: 10,
    revalidate: false,
    webhooks: false,
    workflow: "review",
    fields: FIELDS,
  },
  fieldGroup: {
    label: "Thing",
    description: EVERY_SETTING.description,
    admin: { icon: "Link", category: "Layout", order: 5, hidden: true },
    localized: true,
    fields: FIELDS,
  },
};

/** What the new-entity dialog sends where nobody chose anything: an empty icon and description. */
const UNTOUCHED: Record<Kind, Json> = {
  collection: {
    labels: { singular: "Thing", plural: "Things" },
    description: "",
    icon: "",
    status: true,
    localized: false,
    versions: false,
    revalidate: true,
    webhooks: true,
    fields: FIELDS,
  },
  single: {
    label: "Thing",
    description: "",
    admin: { icon: "" },
    status: true,
    fields: FIELDS,
  },
  fieldGroup: {
    label: "Thing",
    description: "",
    admin: { icon: "" },
    fields: FIELDS,
  },
};

/** The same with an icon chosen, and nothing else. */
const withIcon = (kind: Kind): Json => ({
  ...UNTOUCHED[kind],
  ...(kind === "collection" ? { icon: "Link" } : { admin: { icon: "Link" } }),
});

/** An entry as earlier releases left it: no `admin` options, no hooks, the defaults spelled out. */
const short =
  (kind: Kind, admin?: Json) =>
  (entry: Json): Json => {
    const { admin: _admin, hooks: _hooks, description, ...rest } = entry;
    return {
      ...rest,
      ...(description === undefined || description === ""
        ? {}
        : { description }),
      ...(admin === undefined ? {} : { admin }),
      status: entry.status === true,
      localized: entry.localized === true,
      ...(kind === "fieldGroup"
        ? {}
        : {
            versions: entry.versions === true,
            revalidate: entry.revalidate !== false,
            webhooks: entry.webhooks !== false,
          }),
    };
  };

const EACH_KIND = Object.keys(KINDS) as Kind[];

describe.each(getConfiguredTestDialects())(
  "a Schema Builder entity's settings (%s)",
  dialect => {
    let project: BuilderProject;

    beforeEach(async () => {
      project = await BuilderProject.open(dialect);
    }, 180_000);
    afterEach(() => project.close(), 180_000);

    /** The project deployed to a new database, which must work with nobody to ask. */
    async function deploy(): Promise<string> {
      const url = await project.database();
      const ran = await project.migrate(url);
      expect(ran.code, ran.said).toBe(0);
      return url;
    }

    /** `migrate:check` finds nothing unwritten; answers what it said. */
    async function nothingUnwritten(): Promise<string> {
      const checked = await project.check();
      expect(checked.code, checked.said).toBe(0);
      return checked.said;
    }

    describe.each(EACH_KIND)("%s", kind => {
      for (const [which, sent] of [
        ["every setting off its default", CREATED[kind]],
        ["nothing chosen in the dialog", UNTOUCHED[kind]],
        ["only an icon chosen", withIcon(kind)],
      ] as const) {
        it(`reaches an empty database whole, with ${which}`, async () => {
          await project.create(kind, sent);
          const made = await project.row(kind);
          await nothingUnwritten();

          const url = await deploy();

          expect(await project.row(kind, url)).toEqual(made);
        }, 300_000);
      }

      it("is reported where the migration holds a setting the file does not", async () => {
        await project.create(kind, UNTOUCHED[kind]);
        project.editRecord(kind, settings => ({ ...settings, madeUp: true }));

        const checked = await project.check();

        expect(checked.code).toBe(2);
        expect(checked.said).toContain("madeUp (cleared)");
      }, 300_000);

      it("is kept over a file an earlier release left short, on a new database and a deployed one", async () => {
        await project.create(kind, CREATED[kind]);
        const made = await project.row(kind);
        const deployed = await deploy();
        project.editEntry(kind, short(kind));
        const files = project.migrationFiles();

        // Nothing stops, each command says what it kept, and no migration is left to write.
        expect(await nothingUnwritten()).toContain("so they are kept:");
        const created = await project.migrateCreate("upgrade");
        expect(created.code, created.said).toBe(0);
        expect(created.said).toContain("admin.icon");
        expect(project.migrationFiles()).toEqual(files);
        const again = await project.migrate(deployed);
        expect(again.code, again.said).toBe(0);
        expect(again.said).toContain("admin.icon");
        expect(await project.row(kind, deployed)).toEqual(made);
        expect(await project.row(kind, await deploy())).toEqual(made);
      }, 300_000);

      // The commonest short file: nothing was chosen, so there is nothing to keep or to name.
      it("is up to date over such a file where nothing was chosen, and names nothing", async () => {
        await project.create(kind, UNTOUCHED[kind]);
        const made = await project.row(kind);
        project.editEntry(kind, short(kind));

        expect(await nothingUnwritten()).not.toContain("so they are kept:");
        expect(await project.row(kind, await deploy())).toEqual(made);
      }, 300_000);

      it("starts a production site that runs its own migrations over such a file", async () => {
        await project.create(kind, withIcon(kind));
        const made = await project.row(kind);
        project.editEntry(kind, short(kind));
        const url = await project.database();

        const warned = await project.productionStart(url);

        expect(await project.row(kind)).toEqual(made);
        expect(warned).toContain("so they are kept: admin.icon");
      }, 300_000);

      it("is written back whole by the next save over such a file, of settings or of fields", async () => {
        await project.create(kind, {
          ...CREATED[kind],
          localized: false,
        });
        const made = await project.row(kind);
        const deployed = await deploy();

        project.editEntry(kind, short(kind));
        await project.saveFields(kind, MORE_FIELDS);
        expect(project.newestSettingsChanges()).not.toContain("(cleared)");
        expect(await project.row(kind)).toEqual(made);

        project.editEntry(kind, short(kind));
        await project.update(kind, { description: "Said later" });
        expect(project.newestSettingsChanges()).not.toContain("(cleared)");
        expect(await nothingUnwritten()).not.toContain("so they are kept:");

        const ran = await project.migrate(deployed);
        expect(ran.code, ran.said).toBe(0);
        expect(await project.row(kind, deployed)).toEqual({
          ...made,
          description: "Said later",
        });
      }, 300_000);

      it("stays cleared where a person cleared it in the file, with its empty value", async () => {
        await project.create(kind, CREATED[kind]);
        const deployed = await deploy();
        project.editEntry(kind, entry => ({
          ...entry,
          admin: { ...(entry.admin as Json), icon: "" },
        }));

        const checked = await project.check();
        expect(checked.code).toBe(2);
        expect(checked.said).toContain("admin.icon");
        expect(checked.said).not.toContain("so they are kept:");

        const created = await project.migrateCreate("no icon");
        expect(created.code, created.said).toBe(0);
        const ran = await project.migrate(deployed);
        expect(ran.code, ran.said).toBe(0);
        expect((await project.row(kind, deployed)).admin).toMatchObject({
          icon: "",
        });
      }, 300_000);

      it("gets its icon back by one save where an earlier upgrade's migration cleared it", async () => {
        await project.create(kind, withIcon(kind));
        // What `migrate:create` recorded of a short file: the entry and the record agree.
        project.editEntry(kind, short(kind));
        project.editRecord(kind, short(kind));
        expect(await nothingUnwritten()).not.toContain("so they are kept:");

        await project.update(
          kind,
          kind === "collection"
            ? { icon: "Link", description: "Said later" }
            : { admin: { icon: "Link" }, description: "Said later" }
        );

        await nothingUnwritten();
        expect((await project.row(kind, await deploy())).admin).toMatchObject({
          icon: "Link",
        });
      }, 300_000);
    });

    // A title field chosen beside options the API set: one option said is no sign the rest are.
    it("keeps the options missing beside one the file says", async () => {
      await project.create("collection", {
        ...CREATED.collection,
        localized: false,
      });
      const made = await project.row("collection");
      const deployed = await deploy();
      project.editEntry(
        "collection",
        short("collection", { useAsTitle: "note" })
      );

      const said = await nothingUnwritten();
      expect(said).toContain("admin.group");
      expect(said).toContain("admin.icon");
      await project.saveFields("collection", MORE_FIELDS);
      expect(project.newestSettingsChanges()).not.toContain("(cleared)");
      const ran = await project.migrate(deployed);
      expect(ran.code, ran.said).toBe(0);
      expect((await project.row("collection", deployed)).admin).toEqual(
        made.admin
      );
    }, 300_000);

    // In development a push changes a translated collection's tables, where any other save runs its
    // file: the entry is the save's either way.
    it("is whole in the file after a translated collection's saves of fields and of settings", async () => {
      await project.create("collection", CREATED.collection);
      await project.saveFields("collection", MORE_FIELDS);
      await project.update("collection", { description: "Said later" });

      const { fields: _fields, ...settings } = project.entry("collection");
      expect({
        ...settings,
        ...(settings.admin as Json),
      }).toMatchObject({ ...EVERY_SETTING, description: "Said later" });
      const url = await deploy();
      expect(await project.row("collection", url)).toEqual(
        await project.row("collection")
      );
    }, 300_000);

    // An option can decide the field's column, so one the file lost is named, never guessed.
    it("names a field's option the file lost, and says how to put it back", async () => {
      const amount = { name: "amount", type: "number", label: "Amount" };
      await project.create("collection", {
        label: "Thing",
        fields: [{ ...amount, options: { format: "integer" } }],
      });
      project.editEntry("collection", entry => ({
        ...entry,
        fields: [{ ...amount, options: {} }],
      }));

      for (const ran of [
        await project.check(),
        await project.migrate(await project.database()),
      ]) {
        expect(ran.code).not.toBe(0);
        expect(ran.said).toContain("options.format (cleared)");
        expect(ran.said).toContain("put each back where the field is declared");
      }
    }, 300_000);

    it("removes stored hooks a person cleared, and keeps them where the file only leaves them out", async () => {
      await project.create("collection", CREATED.collection);
      const deployed = await deploy();

      project.editEntry("collection", ({ hooks: _hooks, ...entry }) => entry);
      expect(await nothingUnwritten()).toContain("kept: hooks");

      project.editEntry("collection", entry => ({ ...entry, hooks: [] }));
      const created = await project.migrateCreate("no hooks");
      expect(created.code, created.said).toBe(0);
      const ran = await project.migrate(deployed);
      expect(ran.code, ran.said).toBe(0);
      expect((await project.row("collection", deployed)).hooks).toEqual([]);
    }, 300_000);
  }
);
