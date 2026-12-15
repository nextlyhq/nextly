/**
 * The start-up passes over the address store run in the background, and a
 * site torn down while they run closes its database under them: a command
 * that boots the site for a plugin hook (`nextly migrate`'s `onMigrate`)
 * does so as soon as the hook returns. So the teardown stops the passes and
 * waits for them first, and a start that stopped part way leaves the claims
 * to the next one.
 *
 * What separates a correct teardown from a plausibly broken one: a pass left
 * running logs, after the teardown returns, that it could not read the
 * pages (or what the store follows from) through the closed connection; and
 * a teardown that stopped the passes for good, or recorded a part-way start
 * as settled, would leave the next normal start's pages unclaimed.
 *
 * @module __tests__/address-claims-teardown.integration.test
 */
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

/** How long a pass left running has to show itself after the teardown. */
const AFTER_TEARDOWN_MS = 1500;

/** The warnings of the address store's start-up passes. */
const ADDRESS_STORE_WARNING = /addresses to claim|address store|not connected/i;

describe.each(getConfiguredTestDialects())(
  "the address store's start-up passes at teardown (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    let database: SiteDatabase | undefined;

    afterEach(async () => {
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
        plugins: [pageBuilder()],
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
      for (let n = 1; n <= 30; n += 1) {
        await savePage(t, `Page ${n}`, `page-${n}`);
      }
      const settled = await held(t);
      expect(settled.filter(row => row.includes("pages:"))).toHaveLength(30);
      // Removed behind the store's back, so the next start's passes have
      // every page to claim again.
      for (const row of await claimRows(t)) {
        if (row.holderCollection !== "pages") continue;
        await t.nextly.delete({
          collection: ADDRESS_CLAIMS_SLUG,
          id: String(row.id),
          overrideAccess: true,
        });
      }

      // A start torn down at once, as a command booted for a hook is: its
      // passes are under way in the background as the teardown begins.
      const warned: string[] = [];
      t = await boot(on, warned);
      await t.destroy();
      current = undefined;
      await new Promise(resolve => setTimeout(resolve, AFTER_TEARDOWN_MS));
      expect(warned.filter(line => ADDRESS_STORE_WARNING.test(line))).toEqual(
        []
      );

      // A normal start claims every page again.
      t = await boot(on);
      await startupSettled(t);
      expect(await held(t)).toEqual(settled);
    }, 300_000);
  }
);
