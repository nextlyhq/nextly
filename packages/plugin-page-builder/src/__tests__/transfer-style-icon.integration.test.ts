/**
 * A block style's icon travels in a transfer file through the real routes: a
 * component whose Button wears a style with an icon is exported from one
 * site, the file carries the icon and its place, and the import into another
 * site stores the style with both.
 *
 * @module __tests__/transfer-style-icon.integration.test
 */

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { NamedClass } from "@nextlyhq/blocks-engine";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { COMPONENTS_SLUG } from "../collections/components";
import { pageBuilder } from "../plugin";
import { loadSiteStyle } from "../site-style-load";
import { SITE_STYLE_SLUG } from "../site-style-storage";
import type { ImportResult, TransferFile } from "../transfer/transfer-contract";

import {
  created,
  holding,
  person,
  post,
  READS_EVERYTHING,
  unique,
} from "./transfer-harness";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";

/** Everything an import of a component and its styles writes. */
const WRITES = [
  ...READS_EVERYTHING,
  "create-components",
  "publish-components",
  "update-site-style",
  ...PAGE_EDITOR_PERMISSIONS,
];

const ARROW: NamedClass = {
  id: "look-transfer-arrow",
  slug: "button-transfer-arrow",
  label: "Primary with arrow",
  orderIndex: 40,
  blockType: "core/button",
  styles: { base: { base: { color: "#ffffff" } } },
  icon: "lucide:arrow-right",
  iconPlace: "before",
};

describe.each(getConfiguredTestDialects())(
  "a style's icon in a transfer file (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(): Promise<TestNextly> {
      await current?.destroy();
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        seedPublic: true,
      });
      // The first user is the super admin, made here so no author is one.
      await person(current, "owner");
      return current;
    }

    it("is exported with the style, and imported with its place", async () => {
      // The source site: the style, and a component whose Button wears it.
      const source = await boot();
      await source.nextly.updateSingle({
        slug: SITE_STYLE_SLUG,
        data: { classes: [ARROW], _overwrite: true },
        overrideAccess: true,
      });
      const componentId = await created(source, COMPONENTS_SLUG, {
        title: "Hero",
        slug: unique("hero"),
        status: "published",
        content: {
          formatVersion: 1,
          kind: "component",
          nodes: [
            {
              id: "cta",
              type: "core/button",
              version: 1,
              props: { label: "Shop", type: "button" },
              classes: [ARROW.id],
            },
          ],
        },
      });
      const reader = await holding(source, READS_EVERYTHING);
      const answer = await post(reader.cookie, [
        "transfer",
        "components",
        componentId,
        "export",
      ]);
      expect(answer.status).toBe(200);
      // Through JSON, as the file is downloaded and uploaded.
      const file = JSON.parse(JSON.stringify(answer.body)) as TransferFile;
      expect(file.classes.find(entry => entry.id === ARROW.id)).toMatchObject({
        icon: "lucide:arrow-right",
        iconPlace: "before",
      });

      // Another site: the import stores the style, icon and place.
      const target = await boot();
      const writer = await holding(target, WRITES);
      const seen = await post(writer.cookie, ["transfer", "import"], {
        file,
        choices: {},
        dryRun: true,
      });
      expect(seen.status).toBe(200);
      const applied = await post(writer.cookie, ["transfer", "import"], {
        file,
        choices: {},
        expect: (seen.body.item as ImportResult).preview.fingerprint,
      });
      expect(applied.status).toBeLessThan(300);
      // The imported style waits for Publish, as every design change does;
      // published, the live site draws it.
      const published = await post(
        writer.cookie,
        ["site", "style", "changes", "publish"],
        { all: true }
      );
      expect(published.status).toBe(200);
      const style = await loadSiteStyle({ nextly: target.nextly as never });
      expect(
        style?.classes?.find(entry => entry.slug === ARROW.slug)
      ).toMatchObject({
        blockType: "core/button",
        icon: "lucide:arrow-right",
        iconPlace: "before",
      });
    });
  }
);
