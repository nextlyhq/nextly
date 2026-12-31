/**
 * The start's seed of a fresh site's starter header and footer runs in the
 * background, and a command that boots the site to run a plugin hook
 * (`nextly migrate`'s `onMigrate`, `nextly plugins install`'s `onInstall`)
 * tears the site down as soon as the hook returns: it destroys the plugins
 * and clears the services. So the page builder's teardown waits for the seed,
 * which then either finishes or fails and removes what it made while the
 * services it removes them through are still there.
 *
 * The seed is held deterministically after its first starter component is
 * written, by an `afterCreate` hook on the components that waits while the
 * case holds it, and the teardown begins while it waits, as a command's does.
 *
 * What separates a correct teardown from a plausibly broken one: a teardown
 * that does not wait lets the seed go on against cleared services, so its
 * next write fails and so does the removal of the component it already made.
 * The site is left with one starter component and no record of a starter, and
 * the next start seeds a second pair beside it: the duplicate starter headers
 * and footers a site collects with every command it runs.
 *
 * @module __tests__/start-seed-teardown.integration.test
 */
import { definePlugin } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly as createTestNextlyAfterSeed,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { createTestNextly } from "nextly/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { COMPONENTS_SLUG } from "../collections/components";
import { SEED_TEARDOWN_WAIT_MS } from "../default-layout/install";
import { STARTER_OPTION } from "../default-layout/starter-record";
import { pageBuilder } from "../plugin";

import {
  adapterOn,
  siteDatabase,
  type SiteDatabase,
} from "./site-database-harness";

/**
 * Component writes held while `hold` is set: the first one written waits for
 * it to be let go. Set only for the start the case tears down.
 */
let hold: {
  readonly released: Promise<void>;
  readonly reached: () => void;
} | null = null;

/** A plugin whose `afterCreate` on the components waits while a case holds it. */
const holdingComponentWrites = definePlugin({
  name: "@t/holding-component-writes",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init(ctx) {
    ctx.hooks.on("afterCreate", COMPONENTS_SLUG, async () => {
      const current = hold;
      if (current === null) return;
      hold = null;
      current.reached();
      await current.released;
    });
  },
});

/** A plugin whose start fails, after the page builder's has begun its seed. */
const failingStart = definePlugin({
  name: "@t/failing-start",
  version: "1.0.0",
  nextly: ">=0.0.0",
  onReady() {
    throw new Error("This start fails on purpose.");
  },
});

/**
 * How long a failed start may take to give up before it counts as stuck:
 * well inside the teardown's bound on its wait for the seed, so a start that
 * gives up only once that bound runs out counts as stuck too.
 */
const FAILED_START_MS = SEED_TEARDOWN_WAIT_MS / 2;

/** What the site's database holds of the starter, read past any boot. */
interface StarterRows {
  readonly components: readonly string[];
  readonly claim: string | null;
}

/** The components stored and the starter's record, read on a connection of its own. */
async function starterRows(on: SiteDatabase): Promise<StarterRows> {
  const adapter = await adapterOn(on);
  try {
    const q = (name: string) =>
      on.dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
    const components = await adapter.executeQuery<{ id: unknown }>(
      `SELECT ${q("id")} FROM ${q(`dc_${COMPONENTS_SLUG}`)}`
    );
    const [claim] = await adapter.executeQuery<{ value: unknown }>(
      `SELECT ${q("value")} FROM ${q("page_builder__site_options")} WHERE ${q("name")} = '${STARTER_OPTION}'`
    );
    return {
      components: components.map(row => String(row.id)),
      claim: typeof claim?.value === "string" ? claim.value : null,
    };
  } finally {
    await adapter.disconnect();
  }
}

/** Whether `rows` is a whole starter: none at all, or two that the record names. */
function expectWholeStarter(rows: StarterRows): void {
  expect([0, 2]).toContain(rows.components.length);
  if (rows.components.length === 2) {
    expect(rows.claim).not.toBeNull();
    for (const id of rows.components) expect(rows.claim).toContain(id);
  }
}

describe.each(getConfiguredTestDialects())(
  "the start's starter seed at teardown (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    let database: SiteDatabase | undefined;

    afterEach(async () => {
      hold = null;
      await current?.destroy();
      current = undefined;
      await database?.drop();
      database = undefined;
      vi.unstubAllEnvs();
    });

    it("leaves a whole starter or none when the site is torn down mid-seed, and the next start adds none", async () => {
      const on = await siteDatabase(dialect, "pb_seed_teardown");
      database = on;

      // A fresh site whose seed is held once its first starter component is
      // written, and which is torn down while it waits, as a command booted
      // for a hook is. Booted without waiting for the seed, as a command's
      // boot hands the site to its hook.
      let release!: () => void;
      let reached!: () => void;
      const waiting = new Promise<void>(resolve => {
        reached = resolve;
      });
      hold = {
        released: new Promise<void>(resolve => {
          release = resolve;
        }),
        reached,
      };
      const t = await createTestNextly({
        adapter: await adapterOn(on),
        plugins: [pageBuilder(), holdingComponentWrites],
      });
      current = t;
      await waiting;
      // Let go once the teardown has begun: a teardown that waits for the
      // seed lets it end first; one that does not has cleared the services.
      const teardown = t.destroy();
      current = undefined;
      const letGo = new Promise<void>(resolve =>
        setTimeout(() => {
          release();
          resolve();
        }, 200)
      );
      await teardown;
      // A seed the teardown left running goes on once let go: given the
      // time to fail, and to fail to remove what it made.
      await letGo;
      await new Promise(resolve => setTimeout(resolve, 1000));

      const afterTeardown = await starterRows(on);
      expectWholeStarter(afterTeardown);

      // The next start, waited for until its own seed has run, makes the
      // starter only where none was made, and never a second one.
      current = await createTestNextlyAfterSeed({
        adapter: await adapterOn(on),
        plugins: [pageBuilder()],
      });
      await current.destroy();
      current = undefined;
      const afterNextStart = await starterRows(on);
      expectWholeStarter(afterNextStart);
      expect(afterNextStart.components).toHaveLength(2);
      if (afterTeardown.components.length === 2) {
        expect(afterNextStart).toEqual(afterTeardown);
      }
    }, 300_000);

    it("lets a start that fails after the seed began give up at once, and the seed writes nothing", async () => {
      const on = await siteDatabase(dialect, "pb_seed_failed_start");
      database = on;
      // A fresh site: its seed waits for the boot to finish before it writes.
      // The boot's rollback tears the page builder down while it waits, and
      // waits for that teardown, so a teardown waiting for the seed would
      // wait on itself until its bound ran out.
      const started = createTestNextly({
        adapter: await adapterOn(on),
        plugins: [pageBuilder(), failingStart],
      });
      const outcome = await Promise.race([
        started.then(
          (t: TestNextly) => {
            current = t;
            return "started";
          },
          (error: unknown) =>
            error instanceof Error ? error.message : String(error)
        ),
        new Promise<string>(resolve =>
          setTimeout(() => resolve("stuck"), FAILED_START_MS)
        ),
      ]);
      // Refused, with the boot's own error, rather than stuck or started.
      expect(["started", "stuck"]).not.toContain(outcome);
      expect((await starterRows(on)).components).toEqual([]);
    }, 120_000);
  }
);
