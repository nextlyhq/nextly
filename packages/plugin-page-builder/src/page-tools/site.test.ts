/**
 * What the page tools read of a site: the language one is asked for, taken only where a page's blocks
 * have a value for each, and the blocks of a page.
 *
 * What separates it from a plausible broken one: one that asks only whether the site has the language
 * takes German for blocks every language shares, and a change of them shows in English too; and one
 * that reads what it can't make out as an empty page saves one block in the place of all of it.
 */
import { createBlockRegistry } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import type { Definition } from "../plugin-definition/state";

import {
  documentIn,
  emptyPage,
  keptPerLanguage,
  languageOf,
  type PlanContext,
} from "./site";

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

describe("the blocks of a stored page", () => {
  const def = {
    blocks: createBlockRegistry(),
  } as unknown as Definition;
  const nodes = [{ id: "a", type: "acme/text", version: 1, props: {} }];
  const page = { formatVersion: 1, kind: "page", nodes };

  it("are read as they are, and none where nothing is stored", () => {
    expect(documentIn({ content: page }, def).nodes).toEqual(nodes);
    for (const row of [{}, { content: null }, { content: "" }]) {
      expect(documentIn(row, def), JSON.stringify(row)).toEqual(emptyPage());
    }
  });

  it("are refused where what is stored is no list of blocks, and never read as none", () => {
    for (const content of [
      { formatVersion: 1, kind: "page" },
      { ...page, nodes: { a: nodes[0] } },
      { ...page, nodes: [...nodes, null] },
      { ...page, nodes: ["words"] },
      { ...page, nodes: [{ ...nodes[0], id: undefined }] },
      { ...page, nodes: [{ ...nodes[0], props: null }] },
      { ...page, nodes: [{ ...nodes[0], slots: { children: "words" } }] },
      { ...page, nodes: [{ ...nodes[0], slots: { children: [null] } }] },
      { ...page, nodes: [{ ...nodes[0], slots: [] }] },
      [],
      "<p>Written before</p>",
      7,
    ]) {
      expect(
        () => documentIn({ content }, def),
        JSON.stringify(content)
      ).toThrow("can't be read as blocks");
    }
  });
});
