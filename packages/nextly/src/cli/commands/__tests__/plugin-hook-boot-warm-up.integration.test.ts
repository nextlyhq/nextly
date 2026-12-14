/**
 * A command that boots the app to run plugin hooks (`nextly migrate`'s
 * `onMigrate`, `plugins install`) closes its connection as soon as the hooks
 * are done. The boot starts resolving every translation table's readiness in
 * the background, and the teardown has to leave none of that work running
 * past it: otherwise the read lands on the closed connection and the command
 * ends, after its success line, with a warning that the readiness could not be
 * resolved.
 *
 * Booted for real on SQLite on a file, through the same helper the commands
 * use, with a translated collection so the warm-up has a table to read. The
 * first boot only builds the schema; the second is the command's. A real boot
 * loads the whole service registry, which is why this runs with the
 * integration tests rather than the unit suite. It owns its SQLite file on
 * every dialect's leg, and puts the leg's dialect back after each case.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it } from "vitest";

import type { SanitizedNextlyConfig } from "../../../collections/config/define-config";
import { defineCollection, defineConfig, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { cachedCompanionReadiness } from "../../../domains/i18n/runtime/companion-readiness";
import { companionReadinessWarmedForTests } from "../../../init/warm-companion-readiness";
import { NO_PLUGIN_CONSENT } from "../../../plugins/plugin-consent";
import { createTestNextly } from "../../../plugins/test-nextly";
import type { CommandContext } from "../../program";
import { createLogger } from "../../utils/logger";
import { withBootedPlugins } from "../plugin-hook-boot";

const SLUG = "hookboot_warm_posts";
const COMPANION = `dc_${SLUG}_locales`;
const LOCALIZATION = { locales: ["en", "de"], defaultLocale: "en" };

const translated = () =>
  defineCollection({
    slug: SLUG,
    dbName: `dc_${SLUG}`,
    localized: true,
    fields: [text({ name: "title" })],
  });

let dir: string | undefined;
let open: DrizzleAdapter | undefined;
/** The leg's dialect, which `adapterOnFile` sets to SQLite for the boot. */
const legDialect = process.env.DB_DIALECT;
afterEach(async () => {
  await open?.disconnect().catch(() => {});
  open = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
  if (legDialect === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = legDialect;
});

/** An adapter on this test's database file, which outlives one boot. */
async function adapterOnFile(): Promise<DrizzleAdapter> {
  dir ??= mkdtempSync(join(tmpdir(), "nextly-hookboot-warm-"));
  process.env.DB_DIALECT = "sqlite";
  return (await createAdapter({
    type: "sqlite",
    url: `file:${join(dir, "test.db")}`,
  } as Parameters<typeof createAdapter>[0])) as unknown as DrizzleAdapter;
}

/** The schema, translation table included, made by a boot that then shuts down. */
async function schemaOnFile(): Promise<void> {
  const first = await createTestNextly({
    adapter: await adapterOnFile(),
    localization: LOCALIZATION,
    collections: [translated()],
  });
  await first.destroy();
}

/** A command's logger, with every warning it gives captured. */
function commandLogger(): {
  logger: CommandContext["logger"];
  warned: string[];
} {
  const warned: string[] = [];
  return {
    logger: {
      ...createLogger({ quiet: true }),
      warn: (message: string) => {
        warned.push(message);
      },
    },
    warned,
  };
}

/** Boot as a command boots for its hooks, run `work`, and tear the boot down. */
async function bootForHooks(
  adapter: DrizzleAdapter,
  logger: CommandContext["logger"],
  work: () => Promise<void>
): Promise<void> {
  const appConfig = defineConfig({
    collections: [translated()],
    localization: LOCALIZATION,
  }) as SanitizedNextlyConfig;
  await withBootedPlugins(
    {
      appConfig,
      pluginConsent: NO_PLUGIN_CONSENT,
      adapter,
      logger,
      projectRoot: dir!,
      running: { name: "the test's hooks", logContext: {} },
    },
    Symbol("hooks"),
    work
  );
}

const readinessWarnings = (warned: readonly string[]) =>
  warned.filter(message => /translat/i.test(message));

describe("a command's boot for plugin hooks and the readiness warm-up", () => {
  it("leaves no warm-up read to land on the connection the command closes", async () => {
    await schemaOnFile();
    const adapter = await adapterOnFile();
    open = adapter;
    const { logger, warned } = commandLogger();

    await bootForHooks(adapter, logger, async () => {});
    // What `nextly migrate` does in its `finally`, at once.
    await adapter.disconnect();
    open = undefined;
    await companionReadinessWarmedForTests();

    expect(readinessWarnings(warned)).toEqual([]);
  }, 60_000);

  // The control: with the connection left open, the same boot's warm-up does
  // reach the translation table, so the case above is about its read and the
  // connection, not a boot with nothing to resolve.
  it("resolves the translation table while the connection stays open", async () => {
    await schemaOnFile();
    const adapter = await adapterOnFile();
    open = adapter;
    const { logger, warned } = commandLogger();

    await bootForHooks(adapter, logger, async () => {
      await companionReadinessWarmedForTests();
    });

    expect(cachedCompanionReadiness(adapter, COMPANION)).toBe("ready");
    expect(readinessWarnings(warned)).toEqual([]);
  }, 60_000);
});
