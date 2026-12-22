/**
 * Every start tells its plugins what it began for (`ctx.startPurpose`), so a
 * plugin leaves out background work only a start that goes on running can
 * finish:
 *
 * - `serve` for a start that answers requests;
 * - `build` inside `next build`;
 * - `plugin-hooks` for a command that boots the site only to run plugin hooks
 *   (`nextly migrate`'s `onMigrate`, `nextly plugins install`) and tears it
 *   down as soon as they return, booted here through the very helper those
 *   commands use.
 *
 * Each case reads the value a plugin's `init` was handed. What separates a
 * correct start from a plausibly broken one: a value read from the
 * environment alone would call the command's boot `serve`, and one that the
 * command set and never put back would leave the next start `plugin-hooks`.
 *
 * Booted for real on SQLite: a plugin context is made only by a boot.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SanitizedNextlyConfig } from "../../../collections/config/define-config";
import { defineConfig } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { NO_PLUGIN_CONSENT } from "../../../plugins/plugin-consent";
import { definePlugin } from "../../../plugins/plugin-context";
import { createTestNextly } from "../../../plugins/test-nextly";
import { createLogger } from "../../utils/logger";
import { withBootedPlugins } from "../plugin-hook-boot";

/** What each boot's plugin was told it started for, in order. */
const heard: unknown[] = [];

const listening = () =>
  definePlugin({
    name: "@t/start-purpose",
    version: "1.0.0",
    nextly: ">=0.0.0",
    init(ctx) {
      heard.push(ctx.startPurpose);
    },
  });

let dir: string | undefined;
let open: DrizzleAdapter | undefined;
const legDialect = process.env.DB_DIALECT;

afterEach(async () => {
  heard.length = 0;
  vi.unstubAllEnvs();
  await open?.disconnect().catch(() => {});
  open = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
  if (legDialect === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = legDialect;
});

/** An adapter on this test's own SQLite file, which outlives one boot. */
async function adapterOnFile(): Promise<DrizzleAdapter> {
  dir ??= mkdtempSync(join(tmpdir(), "nextly-start-purpose-"));
  process.env.DB_DIALECT = "sqlite";
  return (await createAdapter({
    type: "sqlite",
    url: `file:${join(dir, "test.db")}`,
  } as Parameters<typeof createAdapter>[0])) as unknown as DrizzleAdapter;
}

/** One boot as the test harness makes it, torn down at once. */
async function harnessBoot(
  options: { startPurpose?: "plugin-hooks" } = {}
): Promise<void> {
  const t = await createTestNextly({
    adapter: await adapterOnFile(),
    plugins: [listening()],
    ...options,
  });
  await t.destroy();
}

describe("what a start tells its plugins it began for", () => {
  it("is serve for a start that answers requests", async () => {
    await harnessBoot();
    expect(heard).toEqual(["serve"]);
  }, 60_000);

  it("is build inside next build", async () => {
    // The database first, as a deploy migrates before it builds: a build
    // refuses a SQLite file that is not there.
    await harnessBoot();
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    await harnessBoot();
    expect(heard).toEqual(["serve", "build"]);
  }, 60_000);

  it("is plugin-hooks for a command's boot, and serve again for the next start", async () => {
    // The schema first, as the site's own start would have made it.
    await harnessBoot();
    const adapter = await adapterOnFile();
    open = adapter;
    await withBootedPlugins(
      {
        appConfig: defineConfig({
          plugins: [listening()],
        }) as SanitizedNextlyConfig,
        pluginConsent: NO_PLUGIN_CONSENT,
        adapter,
        logger: createLogger({ quiet: true }),
        projectRoot: dir!,
        running: { name: "the test's hooks", logContext: {} },
      },
      Symbol("hooks"),
      async () => {}
    );
    await adapter.disconnect();
    open = undefined;
    await harnessBoot();
    expect(heard).toEqual(["serve", "plugin-hooks", "serve"]);
  }, 60_000);

  it("is plugin-hooks for the harness asked to boot as a command does", async () => {
    await harnessBoot({ startPurpose: "plugin-hooks" });
    expect(heard).toEqual(["plugin-hooks"]);
  }, 60_000);
});
