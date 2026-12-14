/**
 * What a language a restore drops is judged as holding: each field group's
 * instance as held, its translated values emptied at every depth.
 */
import { describe, expect, it } from "vitest";

import type { SharedStructureShape } from "../../../i18n/shared-structure";
import { droppedLanguageValues, droppedLanguages } from "../dropped-language";

/** A field group with a translated title, and a panel and rows keeping their own text. */
const SEO: SharedStructureShape = {
  kind: "group",
  texts: ["title"],
  inner: {
    panel: { kind: "group", texts: ["heading"], inner: {} },
    rows: { kind: "repeater", texts: ["caption"], inner: {} },
  },
};

describe("a dropped language's values", () => {
  it("empties each translated value of a field group, at every depth, and keeps what every language shares", () => {
    const held = {
      title: "Hallo",
      seo: {
        id: "s",
        weight: 1,
        title: "Hallo",
        panel: { heading: "Kopf", tone: "warm" },
        rows: [{ id: "r", caption: "Zeile", size: 2 }],
      },
      links: [{ id: "a", weight: 3, title: "Verweis" }],
    };

    expect(
      droppedLanguageValues(
        held,
        new Map([
          ["seo", SEO],
          ["links", SEO],
        ])
      )
    ).toEqual({
      seo: {
        id: "s",
        weight: 1,
        title: null,
        panel: { heading: null, tone: "warm" },
        rows: [{ id: "r", caption: null, size: 2 }],
      },
      links: [{ id: "a", weight: 3, title: null }],
    });
  });

  it("empties only what an instance's own type translates", () => {
    const zone: SharedStructureShape = {
      kind: "group",
      texts: ["caption"],
      inner: {},
      byType: {
        a: { kind: "group", texts: ["caption"], inner: {} },
        b: { kind: "group", texts: [], inner: {} },
      },
    };
    expect(
      droppedLanguageValues(
        {
          blocks: [
            { id: "1", _componentType: "a", caption: "Eins" },
            { id: "2", _componentType: "b", caption: "Zwei" },
          ],
        },
        new Map([["blocks", zone]])
      )
    ).toEqual({
      blocks: [
        { id: "1", _componentType: "a", caption: null },
        { id: "2", _componentType: "b", caption: "Zwei" },
      ],
    });
  });

  it("CONTROL: a field group holding nothing in the language gives nothing to judge", () => {
    expect(
      droppedLanguageValues({ seo: null }, new Map([["seo", SEO]]))
    ).toEqual({});
  });

  it("names the site's languages a restore drops, and none for a document with no languages", () => {
    const site = [{ code: "en" }, { code: "de" }, { code: "fr" }];
    expect(
      droppedLanguages(site, [{ locale: "en" }], {
        localizedFields: [{ name: "title" }],
      })
    ).toEqual({ locales: ["de", "fr"], translated: ["title"] });
    expect(droppedLanguages(site, [{ locale: null }], null)).toEqual({
      locales: [],
      translated: [],
    });
  });
});
