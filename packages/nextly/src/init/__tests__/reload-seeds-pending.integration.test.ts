/**
 * A config reload whose reconcile was interrupted before it seeded heals on the next reload.
 *
 * The reload's reconcile records the columns it adds as seed-pending before it runs, so a process
 * that dies between an ADD and its seed leaves a record the next pass finishes. That only works
 * if the reload's own reconcile pass receives the transition store — the dev start's paths do,
 * and this drives the reload entry point itself to prove the reload's does too.
 *
 * @module init/__tests__/reload-seeds-pending.integration.test
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defineCollection, defineConfig } from "../../config";
import { resolveTransitionStore } from "../../domains/i18n/migration/transition-recorder";
import {
  readI18nSeedPending,
  recordI18nSeedPending,
} from "../../domains/i18n/migration/transition-state";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { reloadNextlyConfig } from "../reload-config";

const loaded = vi.hoisted(() => ({
  config: undefined as unknown,
}));
vi.mock("../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../cli/utils/config-loader")>()),
  loadConfig: async () => ({
    config: loaded.config,
    configPath: "",
    dependencies: [],
  }),
}));

const SLUG = "rlseed";
const TABLE = `dc_${SLUG}`;
const COMPANION = `${TABLE}_locales`;

/** The collection with `extra` shared (its value on the row) or translated (in the companion). */
const configWith = (extraTranslated: boolean) =>
  defineConfig({
    localization: { locales: ["en", "es"], defaultLocale: "en" },
    collections: [
      defineCollection({
        slug: SLUG,
        localized: true,
        fields: [
          { name: "title", type: "text", localized: false },
          { name: "body", type: "text", localized: true },
          {
            name: "extra",
            type: "text",
            ...(extraTranslated ? {} : { localized: false }),
          },
        ] as never,
      }),
    ],
  });

describe.each(getConfiguredTestDialects())(
  "a reload finishes a seed a crashed reconcile left pending (%s)",
  dialect => {
    let handle: TestNextly | undefined;

    const q = (name: string) =>
      dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

    beforeEach(async () => {
      handle = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
      // The reload runs its schema work only under next dev.
      vi.stubEnv("NODE_ENV", "development");
      loaded.config = configWith(false);
      await reloadNextlyConfig();
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      await handle?.destroy();
      handle = undefined;
    });

    it("seeds the pending column and clears the record", async () => {
      // A row whose `extra` value sits on the main column, and a companion row for English.
      await handle!.adapter.executeQuery(
        `INSERT INTO ${q(TABLE)} (${q("id")}, ${q("title")}, ${q("slug")}, ${q("extra")}) VALUES ('e1', 'e1', 'e1', 'Kept')`
      );
      await handle!.adapter.executeQuery(
        `INSERT INTO ${q(COMPANION)} (${q("_parent")}, ${q("_locale")}, ${q("body")}) VALUES ('e1', 'en', 'Hello')`
      );
      // The crash, as the crashed pass left it: the columns were recorded seed-pending, the ADD
      // landed, and the process died before the seed.
      const store = await resolveTransitionStore(
        handle!.adapter as unknown as Parameters<
          typeof resolveTransitionStore
        >[0]
      );
      await recordI18nSeedPending(store, "collection", SLUG, ["extra"], "en");
      await handle!.adapter.executeQuery(
        `ALTER TABLE ${q(COMPANION)} ADD COLUMN ${q("extra")} text`
      );

      // The next reload makes `extra` translated; its afterApply pass re-runs the reconcile with
      // the store, and the pending seed is finished.
      loaded.config = configWith(true);
      await reloadNextlyConfig();

      const rows = (await handle!.adapter.executeQuery(
        `SELECT ${q("_locale")} AS locale, ${q("extra")} AS extra FROM ${q(COMPANION)} WHERE ${q("_parent")} = 'e1' ORDER BY ${q("_locale")}`
      )) as { locale: string; extra: unknown }[];
      expect(rows).toEqual([{ locale: "en", extra: "Kept" }]);
      // The record the crashed pass left is gone.
      expect(
        await readI18nSeedPending(store, "collection", SLUG)
      ).toBeUndefined();
    });
  }
);
