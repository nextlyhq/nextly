/**
 * What a person chooses in the Schema Builder reaches every database the
 * project is deployed to, for a collection, a Single and a field group.
 *
 * Each is made in the real new-entity dialog twice, once with nothing chosen
 * and once with an icon and a description, and each is saved twice. The files
 * the saves wrote are read, then deployed as a person deploys them, by the
 * built command line with nobody to ask: `migrate:check` finds nothing
 * unwritten, and `nextly migrate` runs on a database that has the first saves'
 * migrations and on one that holds nothing.
 *
 * The server's save is the one writer of the definition file: the admin once
 * wrote it a second time, with an entry that lacked the icon, and the next
 * deploy then stopped over a setting nobody had changed. So the browser's
 * requests are watched as well.
 *
 * The commands run on a copy of what these saves wrote, in a project whose
 * configuration declares nothing: the playground's own collections are
 * code-first and no migration records them, which the commands rightly stop
 * for. What other specs made is left out of the copy, since some of them leave
 * their collection standing and this project could not deploy it.
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { gotoAdmin } from "./support/admin";
import { LOCK } from "./support/locks";
import { expectOk, removeMigrationsOf } from "./support/runtime-collection";
import { includingHidden, test } from "./support/test";

// Creating entities changes the schema and the dashboard's cards, as for the
// other specs that create one.
test.describe.configure({ lock: [LOCK.dashboard, LOCK.schema] });

const API = "/admin/api";
const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const PLAYGROUND = path.join(ROOT, "apps/playground");
const NEXTLY_PACKAGE = path.join(ROOT, "packages/nextly");
const NEXTLY = path.join(NEXTLY_PACKAGE, "dist/cli/nextly.mjs");
/** The playground's `db.uiSchemaFile` and `db.migrationsDir`, which its server writes. */
const DEFINITION = "ui-schema.json";
const MIGRATIONS = "src/db/migrations";

interface Kind {
  /** What the dialog and the reviews call it. */
  noun: string;
  /** Its folder of the Schema Builder's pages. */
  pages: string;
  /** Its list in the definition file. */
  listed: "collections" | "singles" | "components";
  /** Where the API updates its settings, and how a request names the order. */
  settingsOf: (slug: string) => string;
  order: (order: number) => Record<string, unknown>;
  /** Where the API deletes it. */
  entityAt: (slug: string) => string;
  /** Its registry table. */
  registry: string;
}

const KINDS: readonly Kind[] = [
  {
    noun: "collection",
    pages: "collections",
    listed: "collections",
    settingsOf: slug => `${API}/collections/${slug}`,
    order: order => ({ order }),
    entityAt: slug => `${API}/collections/${slug}`,
    registry: "dynamic_collections",
  },
  {
    noun: "Single",
    pages: "singles",
    listed: "singles",
    settingsOf: slug => `${API}/singles/${slug}/schema`,
    order: order => ({ admin: { order } }),
    entityAt: slug => `${API}/singles/${slug}`,
    registry: "dynamic_singles",
  },
  {
    noun: "field group",
    pages: "field-groups",
    listed: "components",
    settingsOf: slug => `${API}/field-groups/${slug}`,
    order: order => ({ admin: { order } }),
    entityAt: slug => `${API}/field-groups/${slug}`,
    registry: "dynamic_field_groups",
  },
];

/** The definition file: every entity of the Schema Builder, by kind. */
type Definition = Record<Kind["listed"], { slug: string; admin?: unknown }[]>;

/** What a migration's snapshot records of each entity: its tables and its settings. */
interface Snapshot {
  snapshot: { tables: { name: string }[] };
  entities: Record<string, Record<string, unknown>>;
}

function read<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

/** The `admin` options the definition file holds for an entity. */
function inTheFile(kind: Kind, slug: string): unknown {
  const file = read<Definition>(path.join(PLAYGROUND, DEFINITION));
  return file[kind.listed].find(entry => entry.slug === slug)?.admin;
}

/**
 * Makes an entity in the new-entity dialog, choosing `icon` where one is given, and saves it. A
 * chosen one gets its description with it, which the dialog's own settings hold before the save.
 */
async function create(
  page: Page,
  kind: Kind,
  slug: string,
  icon?: string
): Promise<void> {
  // Owed before the first file is written, so a failure here leaves none.
  await removeMigrationsOf(slug);
  await gotoAdmin(page, `/builder/${kind.pages}/new`);
  const dialog = page.getByRole("dialog", { name: `New ${kind.noun}` });
  await dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Definition file");
  await dialog.getByLabel("API address").fill(slug);
  if (icon !== undefined) {
    await dialog.getByRole("button", { name: "Icon: Select icon..." }).click();
    await page.getByPlaceholder("Search icons...").fill(icon);
    await page.getByTitle(icon, { exact: true }).click();
  }
  const make = dialog.getByRole("button", { name: "Create", exact: true });
  await expect(make).toBeEnabled({ timeout: 15_000 });
  await make.click();
  await expect(page).toHaveURL(
    new RegExp(`/admin/builder/${kind.pages}/${slug}$`)
  );
  if (icon !== undefined) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settings = page.getByRole("dialog");
    await settings
      .getByRole("textbox", { name: "Description" })
      .fill("What it is for");
    await settings.getByRole("button", { name: "Save", exact: true }).click();
  }
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await landed(page);
}

/** The save has landed, and nothing on screen says the file was not written. */
async function landed(page: Page): Promise<void> {
  await expect(page.getByText("No unsaved changes")).toBeVisible({
    timeout: 60_000,
  });
  await expect(includingHidden(page).getByText(/ui-schema\.json/)).toHaveCount(
    0
  );
}

/** Opens an entity's settings, makes the changes, and saves them through their review. */
async function saveSettings(
  page: Page,
  kind: Kind,
  slug: string,
  changes: Readonly<Record<string, string>>
): Promise<void> {
  // Opened again, so the editor starts from what the server holds now.
  await gotoAdmin(page, `/builder/${kind.pages}/${slug}`);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog");
  for (const [name, value] of Object.entries(changes)) {
    await settings.getByRole("textbox", { name }).fill(value);
  }
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Save", exact: true })
    .click();
  await landed(page);
}

/** A project of the test's own that the playground's files are deployed from. */
class Deployment {
  private readonly work = mkdtempSync(
    path.join(tmpdir(), "nextly-definition-file-")
  );
  private readonly project = path.join(this.work, "project");

  constructor() {
    mkdirSync(path.join(this.project, "node_modules"), { recursive: true });
    symlinkSync(
      NEXTLY_PACKAGE,
      path.join(this.project, "node_modules", "nextly")
    );
    writeFileSync(
      path.join(this.project, "package.json"),
      JSON.stringify({ name: "deployed", private: true, type: "module" })
    );
    writeFileSync(
      path.join(this.project, "nextly.config.ts"),
      [
        'import { defineConfig } from "nextly/config";',
        "",
        `export default defineConfig({ collections: [], db: { uiSchemaFile: "./${DEFINITION}", migrationsDir: "./${MIGRATIONS}" } });`,
        "",
      ].join("\n")
    );
  }

  /**
   * Takes what the saves of `slugs` wrote so far, as a commit would: their entries of the
   * definition file, and their migrations, which carry the slug in their name, each with its
   * snapshot. A snapshot records the whole schema, so the entities of other specs are taken out of
   * it as they are left out of the file.
   */
  take(slugs: readonly string[]): void {
    const ours = (name: string) => slugs.some(slug => name.includes(slug));
    const from = path.join(PLAYGROUND, MIGRATIONS);
    const to = path.join(this.project, MIGRATIONS);
    mkdirSync(path.join(to, "meta"), { recursive: true });

    const definition = read<Definition>(path.join(PLAYGROUND, DEFINITION));
    for (const { listed } of KINDS) {
      definition[listed] = definition[listed].filter(entry => ours(entry.slug));
    }
    writeFileSync(
      path.join(this.project, DEFINITION),
      JSON.stringify(definition)
    );

    for (const file of readdirSync(from)) {
      if (!file.endsWith(".sql") || !ours(file)) continue;
      cpSync(path.join(from, file), path.join(to, file));
      const meta = path.join("meta", file.replace(/\.sql$/, ".snapshot.json"));
      const record = read<Snapshot>(path.join(from, meta));
      record.snapshot.tables = record.snapshot.tables.filter(table =>
        ours(table.name)
      );
      for (const [entities, held] of Object.entries(record.entities)) {
        record.entities[entities] = Object.fromEntries(
          Object.entries(held).filter(([slug]) => ours(slug))
        );
      }
      writeFileSync(path.join(to, meta), JSON.stringify(record));
    }
  }

  /** Runs the built command line against `database`, with nobody to ask, and holds it to exit 0. */
  run(command: "migrate:check" | "migrate", database: string): void {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DB_DIALECT: "sqlite",
      DATABASE_URL: `file:${this.at(database)}`,
      NEXTLY_TELEMETRY_DISABLED: "1",
    };
    // A consent in the environment would answer the question nobody may be asked.
    delete env.NEXTLY_ACCEPT_DATA_LOSS;
    const ran = spawnSync(process.execPath, [NEXTLY, command], {
      cwd: this.project,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 3 * 60 * 1000,
    });
    expect(
      ran.status,
      `nextly ${command} on the ${database} database\n${ran.stdout}\n${ran.stderr}`
    ).toBe(0);
  }

  /** The `admin` options `database` holds for an entity. */
  admin(database: string, kind: Kind, slug: string): unknown {
    const db = new DatabaseSync(this.at(database), { readOnly: true });
    try {
      const row = db
        .prepare(`SELECT admin FROM ${kind.registry} WHERE slug = ?`)
        .get(slug) as { admin: string | null } | undefined;
      return row?.admin == null ? row?.admin : JSON.parse(row.admin);
    } finally {
      db.close();
    }
  }

  private at(database: string): string {
    return path.join(this.work, `${database}.db`);
  }

  remove(): void {
    if (existsSync(this.work)) rmSync(this.work, { recursive: true });
  }
}

/** Deletes what a test made, unless it never got that far. */
async function remove(api: APIRequestContext, at: string): Promise<void> {
  const removed = await api.delete(at);
  if (removed.status() === 404) return;
  await expectOk(removed, `removing ${at}`);
}

for (const kind of KINDS) {
  test(`Schema Builder to deployed database: a ${kind.noun} with nothing chosen and one with an icon, each saved twice`, async ({
    page,
  }) => {
    // Two creates, two settings saves and five runs of the command line: past
    // the default budget on a loaded machine.
    test.setTimeout(6 * 60_000);
    const api = page.context().request;
    // Named here, so a retry makes entities of its own.
    const stamp = Date.now();
    const plain = `definition_plain_${stamp}`;
    const chosen = `definition_icon_${stamp}`;
    const deployment = new Deployment();
    const written: string[] = [];
    page.on("request", request => {
      if (request.url().includes("/_dev/schema")) written.push(request.url());
    });
    try {
      await create(page, kind, plain);
      expect(inTheFile(kind, plain)).toMatchObject({ icon: "" });
      await create(page, kind, chosen, "Link");
      expect(inTheFile(kind, chosen)).toMatchObject({ icon: "Link" });
      deployment.take([plain, chosen]);
      deployment.run("migrate:check", "existing");
      deployment.run("migrate", "existing");

      // An option no dialog offers, which the second save must leave alone.
      await expectOk(
        await api.patch(kind.settingsOf(chosen), { data: kind.order(5) }),
        "setting the order"
      );
      await saveSettings(page, kind, plain, { "Singular name": "Renamed" });
      await saveSettings(page, kind, chosen, { Description: "Said later" });
      const after = { icon: "Link", order: 5 };
      expect(inTheFile(kind, chosen)).toMatchObject(after);
      // What the admin draws for an entity without an icon is not stored.
      expect(inTheFile(kind, plain)).toMatchObject({ icon: "" });

      deployment.take([plain, chosen]);
      deployment.run("migrate:check", "existing");
      for (const database of ["existing", "empty"]) {
        deployment.run("migrate", database);
        expect(deployment.admin(database, kind, chosen)).toMatchObject(after);
        expect(deployment.admin(database, kind, plain)).toEqual(
          inTheFile(kind, plain)
        );
      }
      expect(written, "requests that write the file beside the save").toEqual(
        []
      );
    } finally {
      deployment.remove();
      // Both are tried, so one that cannot be deleted leaves only itself behind.
      try {
        await remove(api, kind.entityAt(chosen));
      } finally {
        await remove(api, kind.entityAt(plain));
      }
    }
  });
}
