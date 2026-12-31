/**
 * The language a page tool is asked for: taken only where a page's blocks have a value for each.
 *
 * What separates it from a plausible broken one: one that asks only whether the site has the language
 * takes German for blocks every language shares, and a change of them shows in English too.
 */
import { describe, expect, it } from "vitest";

import type { Definition } from "../plugin-definition/state";

import { keptPerLanguage, languageOf, type PlanContext } from "./site";

/** A site with `locales`, whose pages keep `translated` per language. */
function siteWith(locales: readonly string[], translated: readonly string[]) {
  const asked: unknown[] = [];
  const fields = ["title", "content", "noHeaderFooter"].map(name => ({
    name,
    ...(translated.includes(name) ? { translated: true } : {}),
  }));
  const context = {
    site: {
      nextly: {
        fields: {
          describe: (args: unknown) => {
            asked.push(args);
            return Promise.resolve({ kind: "described", source: { fields } });
          },
        },
      },
    },
  } as unknown as PlanContext;
  const def = {
    state: { site: { collections: { pages: "site_pages" } } },
    requireInstalled: () => ({ locales: () => locales }),
  } as unknown as Definition;
  return { context, def, asked };
}

const refusalOf = (locale: string, site: ReturnType<typeof siteWith>) =>
  languageOf(site.context, site.def, locale).then(
    () => "taken",
    (error: unknown) =>
      (error as { publicData: { errors: { code: string }[] } }).publicData
        .errors[0]?.code
  );

describe("the language a page tool is asked for", () => {
  it("is taken where the blocks are kept per language, and refused where every language shares them", async () => {
    const own = siteWith(["en", "de"], ["title", "content"]);
    expect(await languageOf(own.context, own.def, "de")).toEqual({
      locale: "de",
    });
    // Under the name the site gave the pages.
    expect(own.asked).toEqual([{ collection: "site_pages" }]);
    for (const shared of [["title"], []]) {
      const site = siteWith(["en", "de"], shared);
      expect(await refusalOf("de", site)).toBe("SAME_IN_EVERY_LANGUAGE");
      expect(await refusalOf("en", site)).toBe("SAME_IN_EVERY_LANGUAGE");
      expect(await keptPerLanguage(site.context, site.def)).toEqual(shared);
    }
  });

  it("is refused where the site doesn't have it, and asks nothing where none is named", async () => {
    const site = siteWith(["en", "de"], ["content"]);
    expect(await refusalOf("fr", site)).toBe("UNKNOWN_LANGUAGE");
    expect(await languageOf(site.context, site.def, undefined)).toEqual({});
    expect(site.asked).toEqual([]);
    expect(await refusalOf("en", siteWith([], []))).toBe("UNKNOWN_LANGUAGE");
  });
});
