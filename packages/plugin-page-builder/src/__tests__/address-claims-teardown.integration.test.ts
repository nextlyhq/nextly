/**
 * The start-up passes over the address store run in the background, and a
 * site torn down while they run closes its database under them: a command
 * that boots the site for a plugin hook (`nextly migrate`'s `onMigrate`)
 * does so as soon as the hook returns. So the teardown stops the passes and
 * waits for them first, and a start that stopped part way leaves the claims
 * to the next one.
 *
 * The pages' pass is held part way through deterministically, by a read hook
 * on the pages that waits while the case holds it, and the teardown begins
 * while it waits, as a command's does.
 *
 * What separates a correct teardown from a plausibly broken one: a pass left
 * running reads through the closed connection once it is let go, and says it
 * could not read the pages; and a teardown that stopped the passes for good,
 * or recorded a part-way start as settled, would leave the next normal
 * start's pages unclaimed.
 *
 * @module __tests__/address-claims-teardown.integration.test
 */
import { definePlugin } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ADDRESS_CLAIMS_SLUG } from "../collections/address-claims";
import { pageBuilder } from "../plugin";

import {
  claimRows,
  held,
  postsCollection,
  savePage,
  startupSettled,
} from "./entry-page-claims-harness";
import {
  adapterOn,
  siteDatabase,
  type SiteDatabase,
} from "./site-database-harness";

/** The warnings of the address store's start-up passes, or a closed pool's. */
const ADDRESS_STORE_WARNING = /addresses to claim|address store|not connected/i;

/**
 * Page reads held while `hold` is set: each waits for it to be let go. Set
 * only for the start the case tears down, so its pages' pass is under way.
 */
let hold: {
  readonly released: Promise<void>;
  readonly reached: () => void;
} | null = null;

/** A plugin whose read hook on the pages waits while a case holds them. */
const holdingPageReads = definePlugin({
  name: "@t/holding-page-reads",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init(ctx) {
    ctx.hooks.on("afterRead", "pages", async hook => {
      const current = hold;
      if (current !== null) {
        current.reached();
        await current.released;
      }
      return (hook as { data?: unknown }).data;
    });
  },
});

/** A plugin whose start fails, after the page builder's has begun its passes. */
const failingStart = definePlugin({
  name: "@t/failing-start",
  version: "1.0.0",
  nextly: ">=0.0.0",
  onReady() {
    throw new Error("This start fails on purpose.");
  },
});

/** How long a failed start may take to give up before it counts as stuck. */
const FAILED_START_MS = 30_000;

describe.each(getConfiguredTestDialects())(
  "the address store's start-up passes at teardown (%s)",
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

    /** The site on `on`, its warnings collected in `warned` where given. */
    async function boot(on: SiteDatabase, warned?: string[]) {
      await current?.destroy();
      current = await createTestNextly({
        adapter: await adapterOn(on),
        plugins: [pageBuilder(), holdingPageReads],
        collections: [postsCollection()],
        ...(warned === undefined
          ? {}
          : {
              logger: {
                debug() {},
                info() {},
                warn(message: string) {
                  warned.push(message);
                },
                error(message: string) {
                  warned.push(message);
                },
              },
            }),
      });
      return current;
    }

    it("waits for the passes before the database closes, and the next start still claims the pages", async () => {
      const on = await siteDatabase(dialect, "pb_claims_teardown");
      database = on;
      let t = await boot(on);
      await startupSettled(t);
      for (let n = 1; n <= 3; n += 1) {
        await savePage(t, `Page ${n}`, `page-${n}`);
      }
      const settled = await held(t);
      expect(settled.filter(row => row.includes("pages:"))).toHaveLength(3);
      // Removed behind the store's back, so the next start's pages' pass has
      // every page to claim again.
      for (const row of await claimRows(t)) {
        if (row.holderCollection !== "pages") continue;
        await t.nextly.delete({
          collection: ADDRESS_CLAIMS_SLUG,
          id: String(row.id),
          overrideAccess: true,
        });
      }
      expect((await held(t)).filter(row => row.includes("pages:"))).toEqual([]);

      // A start whose pages' pass is held at its first read of the pages,
      // torn down while it waits, as a command booted for a hook is.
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
      const warned: string[] = [];
      t = await boot(on, warned);
      await waiting;
      // Let go once the teardown has begun: a teardown that waits for the
      // pass lets it end first; one that does not has closed the database.
      const teardown = t.destroy();
      current = undefined;
      const letGo = new Promise<void>(resolve =>
        setTimeout(() => {
          release();
          resolve();
        }, 200)
      );
      await teardown;
      hold = null;
      // A pass the teardown left running ends after it, once let go: given
      // the time to reach the closed database and say so.
      await letGo;
      await new Promise(resolve => setTimeout(resolve, 1000));
      expect(warned.filter(line => ADDRESS_STORE_WARNING.test(line))).toEqual(
        []
      );

      // A normal start claims every page again.
      t = await boot(on);
      await startupSettled(t);
      expect(await held(t)).toEqual(settled);
    }, 300_000);

    it("lets a start that fails after the passes began give up, rather than wait on itself", async () => {
      const on = await siteDatabase(dialect, "pb_claims_failed_start");
      database = on;
      // A fresh site: its start's passes have everything to settle, and the
      // pages' pass waits for the boot to finish before it reads a page. The
      // boot's rollback tears the page builder down while it waits.
      const started = createTestNextly({
        adapter: await adapterOn(on),
        plugins: [pageBuilder(), failingStart],
        collections: [postsCollection()],
      });
      const outcome = await Promise.race([
        started.then(
          () => "started",
          (error: unknown) =>
            error instanceof Error ? error.message : String(error)
        ),
        new Promise<string>(resolve =>
          setTimeout(() => resolve("stuck"), FAILED_START_MS)
        ),
      ]);
      // Refused, with the boot's own error, rather than stuck or started.
      expect(["started", "stuck"]).not.toContain(outcome);
    }, 120_000);
  }
);
