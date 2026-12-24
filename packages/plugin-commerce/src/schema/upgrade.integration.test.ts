/**
 * An install upgrades: the previous migration set, then the current one, and
 * a production boot over the result, on every dialect this machine is
 * configured for.
 *
 * A production install gets commerce's tables only from its migration
 * modules, so this drives the commands a deployment runs, against a database
 * provisioned for the test (`provisionTestDatabase`): first
 * `nextly migrate --step 1`, which applies the first module and stops, as an
 * install made before the second module existed; then a cart stored as that
 * install stores one; then the upgrade. A production boot refuses a configured
 * plugin that `nextly plugins install` has not recorded on the database, and a
 * database made before installs were recorded has no record, so the upgrade
 * runs the install, as an upgrade of such a database must: it records commerce
 * and applies the modules still to apply. A production boot on the same
 * database (`createTestNextly({ database })`) then accepts it, and the cart
 * stored before the upgrade is still served.
 *
 * The same commands make the other side of the schema gate: an install whose
 * newest module is rolled back is behind the schema commerce declares
 * (`schemaVersion`), and a production boot refuses it.
 *
 * The command runs in its own process and reaches the database by its
 * address; the boot reaches it through the harness. Both name the one
 * provisioned database, on SQLite a file in a folder of its own.
 *
 * @module schema/upgrade.integration.test
 */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  provisionTestDatabase,
  type TestDatabase,
} from "@nextlyhq/plugin-sdk/testing";
import { describe, expect, it } from "vitest";

import { createCartService } from "../cart/cart-service";
import { cartDeadline } from "../cart/lifetime";
import { hashCartToken, newCartToken } from "../cart/token";
import { money } from "../money/money";
import { commerce } from "../plugin";
import { createInMemoryCatalogueSource } from "../testing/in-memory-catalogue-source";

import { migrations } from "./migrations";
import { referenceKey } from "./reference-key";

const run = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** The plugin's name, as the install command and the install record know it. */
const PLUGIN = "@nextlyhq/plugin-commerce";

/** The `nextly` command, run in a scratch project as a deployment runs it. */
type NextlyCommand = (
  ...args: string[]
) => Promise<{ stdout: string; stderr: string }>;

/**
 * A scratch project with commerce configured, whose `nextly` command reaches
 * `database` by its address. The command's own environment names the
 * database; this process's is left as it is, and the boot below reaches the
 * same database through the harness.
 */
function project(database: TestDatabase): {
  nextly: NextlyCommand;
  close: () => void;
} {
  const scratch = mkdtempSync(join(tmpdir(), "commerce-upgrade-"));
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: database.url,
  };
  // The command reads its dialect from the address, as a deployment's does.
  delete environment["DB_DIALECT"];
  symlinkSync(join(packageRoot, "node_modules"), join(scratch, "node_modules"));
  writeFileSync(
    join(scratch, "nextly.config.ts"),
    [
      'import { defineConfig } from "nextly/config";',
      `import { commerce } from ${JSON.stringify(join(packageRoot, "src/plugin.ts"))};`,
      'export default defineConfig({ plugins: [commerce({ currency: "USD" })] });',
      "",
    ].join("\n")
  );
  return {
    nextly: (...args: string[]) =>
      run(join(packageRoot, "node_modules/.bin/nextly"), args, {
        cwd: scratch,
        env: environment,
        timeout: 120_000,
      }),
    close: () => rmSync(scratch, { recursive: true, force: true }),
  };
}

/** Runs `work` with the environment a production boot requires. */
async function asProduction<T>(work: () => Promise<T>): Promise<T> {
  // A throwaway secret for these boots alone, never a real one.
  const production: Record<string, string> = {
    NODE_ENV: "production",
    NEXTLY_SECRET: "test-only-secret-for-the-upgrade-boot-0123456789",
    NEXT_PUBLIC_APP_URL: "http://localhost",
  };
  const previous = Object.fromEntries(
    Object.keys(production).map(key => [key, process.env[key]])
  );
  Object.assign(process.env, production);
  try {
    return await work();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/**
 * The app's migration for the products collection commerce contributes, written as a shop
 * commits it before it deploys. Commerce's own modules carry its tables, but a collection a
 * plugin contributes is the app's, created by the app's migrations, and `nextly migrate` refuses
 * a configuration whose collections no migration records.
 */
async function appMigrationWritten(nextly: NextlyCommand): Promise<void> {
  await nextly(
    "migrate:create",
    "--name",
    "commerce_products",
    "--non-interactive"
  );
}

/**
 * Insert one row as the install's own code would have stored it, in the
 * dialect's own terms: PostgreSQL numbers its placeholders, and SQLite keeps
 * a timestamp as whole seconds where the server dialects take a date.
 */
async function inserted(
  database: TestDatabase,
  table: string,
  row: Record<string, string | number | Date>
): Promise<void> {
  const columns = Object.keys(row);
  const values = Object.values(row).map(value =>
    value instanceof Date && database.dialect === "sqlite"
      ? Math.floor(value.getTime() / 1000)
      : value
  );
  const marks = columns.map((_, i) =>
    database.dialect === "postgresql" ? `$${i + 1}` : "?"
  );
  await database.adapter.executeQuery(
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${marks.join(", ")})`,
    values
  );
}

describe.each(getConfiguredTestDialects())(
  "commerce's migrations on an existing install (%s)",
  dialect => {
    it("apply the previous set, then the current one, and a production boot serves the cart stored before", async () => {
      expect(migrations.length).toBeGreaterThanOrEqual(2);
      const database = await provisionTestDatabase(dialect);
      const { nextly, close } = project(database);

      let booted: Awaited<ReturnType<typeof createTestNextly>> | undefined;
      try {
        await appMigrationWritten(nextly);
        // The install as it was: commerce's first module applied, and only it.
        const first = await nextly("migrate", "--step", "1");
        expect(first.stdout).toContain("Plugin migrations: 1 applied");

        // A cart that install stored, its token known to the test.
        const token = newCartToken();
        const stored = new Date();
        await inserted(database, "commerce__carts", {
          id: "01a1394a-0000-7000-8000-000000000001",
          token_hash: hashCartToken(token),
          currency: "USD",
          version: 0,
          expires_at: cartDeadline(stored, 30),
          created_at: stored,
          updated_at: stored,
        });
        await inserted(database, "commerce__cart_lines", {
          id: "01a1394a-0000-7000-8000-000000000002",
          cart_id: "01a1394a-0000-7000-8000-000000000001",
          reference: "bolt",
          reference_key: referenceKey("bolt"),
          quantity: 3,
          seen_unit_price_amount: 25,
          seen_unit_price_currency: "USD",
          created_at: stored,
          updated_at: stored,
        });

        // The upgrade. The database has no install record, so it is installed,
        // as an upgrade of such a database must be: the install records commerce
        // and applies every module still to apply.
        await nextly("plugins", "install", PLUGIN);

        const source = createInMemoryCatalogueSource({
          currency: "USD",
          items: [
            {
              reference: "bolt",
              name: "Bolt",
              price: { kind: "listed", unitPrice: money(25, "USD") },
              stock: { kind: "untracked" },
            },
          ],
        }).source;
        const plugin = commerce({ currency: "USD", catalogue: source });
        const init = plugin.init;
        let captured: PluginContext | undefined;
        // A production boot refuses a database behind the plugin's schema, so
        // booting at all shows the upgrade reached it.
        booted = await asProduction(() =>
          createTestNextly({
            database,
            plugins: [
              {
                ...plugin,
                init: async ctx => {
                  captured = ctx;
                  await init?.(ctx);
                },
              },
            ],
          })
        );
        if (!captured) throw new Error("commerce's init did not run");

        const cart = createCartService({
          db: captured.db,
          source,
          currency: "USD",
          lifetimeDays: 30,
        });
        const read = await cart.get({ token });
        expect(read.cart.lines.map(l => [l.reference, l.quantity])).toEqual([
          ["bolt", 3],
        ]);
      } finally {
        await booted?.destroy();
        await database.release();
        close();
      }
    }, 240_000);

    it("refuses a production boot over an install whose newest module was rolled back", async () => {
      const database = await provisionTestDatabase(dialect);
      const { nextly, close } = project(database);
      try {
        // A deployment's order: the migrations, then the install.
        await appMigrationWritten(nextly);
        await nextly("migrate");
        await nextly("plugins", "install", PLUGIN);
        // The newest module undone: commerce is installed, and its schema is
        // behind the one it declares.
        const down = await nextly(
          "migrate:down",
          "--plugin",
          PLUGIN,
          "--allow-data-loss"
        );
        const newest = migrations[migrations.length - 1];
        if (!newest) throw new Error("commerce ships no migrations");
        expect(down.stdout).toContain(newest.name);

        const failure = await asProduction(() =>
          createTestNextly({
            database,
            plugins: [commerce({ currency: "USD" })],
          })
        ).then(
          async booted => {
            await booted.destroy();
            return undefined;
          },
          (error: unknown) => error
        );

        expect(NextlyError.is(failure) ? failure.code : String(failure)).toBe(
          "PLUGIN_SCHEMA_BEHIND"
        );
      } finally {
        await database.release();
        close();
      }
    }, 240_000);
  }
);
