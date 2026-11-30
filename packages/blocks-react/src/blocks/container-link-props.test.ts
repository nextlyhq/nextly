/**
 * Which containers can be links, and what they store for it.
 *
 * - Box, Card and Column declare the same link settings, stored under the
 *   same names: the address, the entry reference, the new tab, the
 *   relationship and the optional "Screen reader label". Section declares
 *   none.
 * - Each says, under its Link, that a visitor can click anywhere on it.
 * - A linked Card stored before Column could link, and before the label
 *   existed, reads back with every value as it was: it validates, and an
 *   upgrade leaves its props and version untouched.
 *
 * @module blocks/container-link-props.test
 */
import {
  DOCUMENT_FORMAT_VERSION,
  isErrorIssue,
  migrateDocument,
  validateDocument,
  type AnyBlockDefinition,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { createBlockResolver, migrationSourceFor } from "../resolver";

import { box } from "./box";
import { card } from "./card";
import { column } from "./column";
import { coreBlocks } from "./index";
import { section } from "./section";

/** The link settings, by the names they are stored under. */
const LINK_SETTINGS = [
  "link",
  "entryCollection",
  "entryId",
  "target",
  "linkLabel",
  "rel",
] as const;

/** A block's declared link settings, by name. */
function linkSettingsOf(block: AnyBlockDefinition) {
  const props = block.props as Record<string, unknown>;
  return Object.fromEntries(
    LINK_SETTINGS.filter(name => Object.hasOwn(props, name)).map(name => [
      name,
      props[name],
    ])
  );
}

/** A setting's schema without the line that names the block it is on. */
function withoutHint(settings: Record<string, unknown>) {
  const { link, ...rest } = settings as {
    link: Record<string, unknown>;
  } & Record<string, unknown>;
  const { hint: _hint, ...address } = link;
  return { link: address, ...rest };
}

describe("the containers that can be links", () => {
  it("Column declares every link setting Box and Card do, the same way", () => {
    const columnSettings = linkSettingsOf(column as AnyBlockDefinition);
    expect(Object.keys(columnSettings)).toEqual([...LINK_SETTINGS]);
    expect(withoutHint(columnSettings)).toEqual(
      withoutHint(linkSettingsOf(box as AnyBlockDefinition))
    );
    expect(withoutHint(columnSettings)).toEqual(
      withoutHint(linkSettingsOf(card as AnyBlockDefinition))
    );
  });

  it("each is edited in Content › Link, its relationship in Advanced", () => {
    const settings = linkSettingsOf(column as AnyBlockDefinition) as Record<
      string,
      { section?: string; group?: string; role?: string; label?: string }
    >;
    for (const name of [
      "link",
      "entryCollection",
      "entryId",
      "target",
      "linkLabel",
    ]) {
      expect(settings[name]?.section, name).toBe("Link");
    }
    expect(settings.rel?.group).toBe("advanced");
    expect(settings.linkLabel).toEqual({
      label: "Screen reader label",
      role: "content",
      type: "text",
      section: "Link",
      // No preset renders the label yet, and its note says so.
      hint: "Saved now. Screen readers use it once linked blocks name their links with it.",
    });
  });

  it.each([
    [box, "box"],
    [card, "card"],
  ])(
    "says a visitor can click anywhere on a block that draws its link",
    (block, word) => {
      const settings = linkSettingsOf(block as AnyBlockDefinition) as {
        link?: { hint?: string };
      };
      expect(settings.link?.hint).toBe(
        `Visitors can click anywhere on the ${word}.`
      );
    }
  );

  it("says a Column's link is saved, as the column still draws its own tag", () => {
    const settings = linkSettingsOf(column as AnyBlockDefinition) as {
      link?: { hint?: string };
    };
    expect(settings.link?.hint).toBe(
      "Saved now. Visitors can click the column once columns draw their links."
    );
  });

  it("Section declares none of them", () => {
    expect(linkSettingsOf(section as AnyBlockDefinition)).toEqual({});
  });
});

describe("a linked Card stored before Column could link", () => {
  // As a page stored it: a version-1 Card linking by address, opening in a
  // new tab, with its relationship, and no label, which did not exist.
  const STORED = {
    as: "article",
    link: "https://example.com/pricing",
    target: "_blank",
    rel: "sponsored",
  };
  const page: BlockDocument = {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "plan",
        type: "core/card",
        version: 1,
        props: { ...STORED },
        slots: {
          children: [
            {
              id: "plan-name",
              type: "core/heading",
              version: 1,
              props: { text: "Pro", level: "h3" },
            },
          ],
        },
      },
    ],
  };
  const resolver = createBlockResolver(coreBlocks as AnyBlockDefinition[]);

  it("validates as it is", () => {
    const result = validateDocument(page, {
      breakpoints: { viewport: [], container: [] },
      mode: "strict",
      registry: { has: name => resolver.get(name) !== undefined },
    });
    expect(result.issues.filter(isErrorIssue)).toEqual([]);
  });

  it("keeps every value, and its version, through an upgrade", () => {
    const { doc } = migrateDocument(page, migrationSourceFor(resolver));
    const [stored] = doc.nodes;
    expect(stored?.version).toBe(1);
    expect(stored?.props).toEqual(STORED);
  });
});
