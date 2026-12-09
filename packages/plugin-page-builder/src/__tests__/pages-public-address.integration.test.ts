/**
 * Where the site serves its pages, as their public address: the host's
 * `pagePreviewPath`, or each page's slug at the root where it names none.
 *
 * A `pagePreviewPath` the page builder serves pages at but that cannot be a
 * public address (a placeholder inside a segment, such as `/{slug}.html`)
 * leaves the site starting as it did: its pages are served and previewed at
 * it, but they declare no public address, so no sitemap or canonical link
 * names them, and the start says once why and what to use instead.
 */
import { publicAddressOf } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { pageBuilder } from "../plugin";

/** A logger keeping what the start warned. */
function recording() {
  const warned: string[] = [];
  const quiet = () => {};
  return {
    warned,
    logger: {
      debug: quiet,
      info: quiet,
      warn: (message: string) => {
        warned.push(message);
      },
      error: quiet,
    },
  };
}

describe.each(getConfiguredTestDialects())(
  "the pages' public address (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    it("is each page's slug at the root where the host names no path", async () => {
      current = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        plugins: [pageBuilder()],
      });
      expect(
        await publicAddressOf(
          { kind: "collection", slug: "pages" },
          {
            id: "1",
            slug: "about",
          }
        )
      ).toEqual({ status: "resolved", path: "/about" });
    });

    it("is left out, with one warning naming the fix, where the host's path can't be one", async () => {
      const { warned, logger } = recording();
      current = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        plugins: [pageBuilder({ pagePreviewPath: "/{slug}.html" })],
        logger: logger as never,
      });
      expect(
        await publicAddressOf(
          { kind: "collection", slug: "pages" },
          {
            id: "1",
            slug: "about",
          }
        )
      ).toEqual({ status: "none" });
      const about = warned.filter(message => message.includes("/{slug}.html"));
      expect(about).toHaveLength(1);
      expect(about[0]).toContain('"/{slug}"');
    });
  }
);
