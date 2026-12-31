/**
 * A site config whose `admin.dashboard.hide` names retired cards, started as
 * an app starts: `defineConfig`, the sanitizer and `getNextly`.
 *
 * The site hid the cards because it wanted them gone, and they are gone, so the
 * start goes on and one warning tells the author what replaced each, to remove
 * the entry. The same card named in `overrides` asks for something that cannot
 * be drawn, and that start is refused with what replaced it.
 *
 * The whole road is what each case starts: the config passes through the
 * sanitizer and the service registration before the dashboard check reads it,
 * and any of them dropping `hide` would let the check pass for the wrong
 * reason. SQLite only: the check reads the config, never the database, so
 * another dialect adds nothing.
 */
// Set before the start (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineConfig } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { shutdownServices } from "../../../di/register";
import { getNextly, shutdownNextly, startSettled } from "../../../init";
import * as loggerModule from "../../../observability/logger";
import { createTestNextly } from "../../../plugins/test-nextly";
import { resetDispatcherForTests } from "../../../route-handler/auth-handler";
import { _resetEnvCache } from "../../../shared/lib/env";
import { sanitizeConfig } from "../../../shared/types/config";
import { allWidgets } from "../canonical";
import { defaultLayoutPlacements } from "../default-layout";
import { siteDashboardRules } from "../site-rules";

type SiteDashboard = NonNullable<
  NonNullable<Parameters<typeof defineConfig>[0]["admin"]>["dashboard"]
>;

const RETIRED_HIDDEN = "site-dashboard-hides-retired-card";

describe("a site config hiding retired cards, started (sqlite)", () => {
  let url: string;
  let dir: string;
  let warned: { kind?: unknown; message?: unknown }[];
  /** The adapter the case under test started the site on. */
  let supplied: DrizzleAdapter | undefined;

  const adapterFor = (): Promise<DrizzleAdapter> =>
    createAdapter({ type: "sqlite", url } as Parameters<
      typeof createAdapter
    >[0]) as Promise<DrizzleAdapter>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "nextly-retired-hidden-"));
    url = `file:${join(dir, "start.db")}`;
    vi.stubEnv("DB_DIALECT", "sqlite");
    vi.stubEnv("DATABASE_URL", url);
    _resetEnvCache();
    // Migrated, as a deployment that ran `nextly migrate`.
    await createTestNextly({ adapter: (await adapterFor()) as never });
    await shutdownServices();
    // Every warning the start logs is still logged; the ones it gives are
    // kept here to be read.
    warned = [];
    const real = loggerModule.getNextlyLogger;
    vi.spyOn(loggerModule, "getNextlyLogger").mockImplementation(() => {
      const logger = real();
      return new Proxy(logger, {
        get(target, key) {
          if (key === "warn") {
            return (entry: (typeof warned)[number]) => {
              warned.push(entry);
              return target.warn(entry as never);
            };
          }
          const value: unknown = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });
  }, 180_000);

  afterEach(async () => {
    await shutdownNextly();
    await shutdownServices();
    // A refused start leaves the adapter this suite supplied connected, as
    // the caller's to close (`registerServices`), and `shutdownServices` acts
    // only on a registration that completed. Closed here unless the started
    // site's shutdown already closed it, before its directory goes.
    if (supplied?.isConnected() === true) await supplied.disconnect();
    supplied = undefined;
    resetDispatcherForTests();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    _resetEnvCache();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Start the site with `dashboard` as its `admin.dashboard`. */
  async function startWith(dashboard: SiteDashboard): Promise<void> {
    supplied = await adapterFor();
    await getNextly({
      config: sanitizeConfig(defineConfig({ admin: { dashboard } })) as never,
      adapter: supplied,
    });
    await startSettled();
  }

  it("starts, warning once of each retired card hide names with what replaced it", async () => {
    await startWith({
      hide: [
        "core/content-table",
        "core/quick-create",
        "single/home-card",
        "core/team",
      ],
    });

    const told = warned.filter(entry => entry.kind === RETIRED_HIDDEN);
    expect(told).toHaveLength(1);
    const message = String(told[0]?.message);
    expect(message).toContain(
      `- "core/content-table" is a retired card: every collection and Single is listed in the Content menu.`
    );
    expect(message).toContain(
      `- "core/quick-create" is a retired card: creating entries now lives in the dashboard header's New button.`
    );
    expect(message).toContain(
      `- "single/home-card" is a retired card: core no longer makes a card per Single.`
    );
    // A live widget hide names is hidden, and not warned of.
    expect(message).not.toContain("core/team");
    expect([...siteDashboardRules().hidden]).toContain("core/team");

    // The started site draws its dashboard: the default a person following it
    // is given, without the retired card.
    const drawn = defaultLayoutPlacements(allWidgets()).map(p => p.widgetId);
    expect(drawn).toContain("core/continue");
    expect(drawn).not.toContain("core/content-table");
  }, 180_000);

  it("refuses to start when overrides names the retired Content card, saying what replaced it", async () => {
    const refused: unknown = await startWith({
      overrides: { "core/content-table": { title: "Content" } },
    }).then(
      () => undefined,
      (error: unknown) => error
    );
    // The control for the case above: the same card, named where it would be
    // drawn, stops the start.
    expect(refused).toBeDefined();
    const said = refused as { logMessage?: unknown; message?: unknown };
    expect(`${String(said.logMessage)}\n${String(said.message)}`).toContain(
      `overrides names "core/content-table", which is a retired card: every collection and Single is listed in the Content menu.`
    );
    expect(warned.filter(entry => entry.kind === RETIRED_HIDDEN)).toEqual([]);
  }, 180_000);
});
