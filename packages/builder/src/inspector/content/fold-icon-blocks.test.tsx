// @vitest-environment jsdom

/**
 * The fold icon on every block that folds: a Table of contents chooses its
 * icon as an Accordion does, in the same Content section with the same
 * words, and a plugin's block gets the row from its own `supports`.
 *
 * @module fold-icon-blocks.test
 */
import {
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EditorState } from "../../store/editor-state";
import { builderContentSectionsOf, inspectSelection } from "../inspector";
import { contentEntries } from "../settings-entries";

import {
  AccordionIconField,
  accordionContentSections,
} from "./accordion-icon-field";
import { accordionIconOf, offersFoldIcon } from "./accordion-icon";

beforeEach(() => {
  registerBlocks(coreBlocks as never, { source: "core" });
  registerBlocks(
    [
      plugin("acme/faq", { disclosure: true, spacing: true }),
      plugin("acme/card", { spacing: true, border: true }),
    ] as never,
    { source: "fold-icon-test" }
  );
});
afterEach(() => {
  cleanup();
  clearBlocks();
});

/** A made-up plugin block offering these groups and no props. */
function plugin(name: string, supports: Record<string, boolean>): unknown {
  return {
    name,
    version: 1,
    description: name,
    example: { props: {} },
    props: {},
    supports,
    render: () => null,
  };
}

/** A page holding one block of a type, with its own styles. */
function pageWith(type: string, styles?: BlockNode["styles"]): BlockDocument {
  const version = coreBlocks.find(each => each.name === type)?.version ?? 1;
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "a",
        type,
        version,
        props: {},
        ...(styles === undefined ? {} : { styles }),
      } as BlockNode,
    ],
  };
}

/** The Content sections the Find a setting index reads, in the tab's order. */
function contentSectionsOf(type: string): string[] {
  const document = pageWith(type);
  const inspection = inspectSelection(document, "a");
  if (inspection === null) throw new Error(`${type} is not inspectable`);
  const entries = contentEntries(inspection, findNode(document.nodes, "a"));
  return [...new Set(entries.map(entry => entry.sectionLabel))];
}

/** The Icon row's tiles as drawn for a block, and the one chosen. */
function drawnTiles(document: BlockDocument, apply = vi.fn()) {
  render(
    <AccordionIconField
      editor={{ document, apply } as unknown as EditorState}
      nodeId="a"
      heldBy={undefined}
    />
  );
  const group = screen.getByRole("radiogroup", { name: "Icon" });
  const radios = [...group.querySelectorAll('[role="radio"]')];
  return {
    words: radios.map(each => each.textContent),
    chosen: radios
      .filter(each => each.getAttribute("aria-checked") === "true")
      .map(each => each.textContent),
  };
}

describe("the blocks offered a fold icon", () => {
  it("are those whose supports offer the disclosure icon, read from the block", () => {
    expect(offersFoldIcon("core/accordion")).toBe(true);
    expect(offersFoldIcon("core/table-of-contents")).toBe(true);
    expect(offersFoldIcon("acme/faq")).toBe(true);
    // A block that doesn't fold, core or a plugin's, is offered none.
    expect(offersFoldIcon("core/accordion-item")).toBe(false);
    expect(offersFoldIcon("acme/card")).toBe(false);
    expect(offersFoldIcon("acme/unknown")).toBe(false);
  });

  it("each get one Content section, Icon, as an Accordion has", () => {
    expect(builderContentSectionsOf("core/accordion")).toEqual(["Icon"]);
    expect(builderContentSectionsOf("core/table-of-contents")).toEqual([
      "Icon",
    ]);
    expect(builderContentSectionsOf("acme/faq")).toEqual(["Icon"]);
    expect(builderContentSectionsOf("acme/card")).toEqual([]);
  });
});

describe("a Table of contents' fold icon", () => {
  it("comes after its own Content sections, as an Accordion's does", () => {
    const toc = contentSectionsOf("core/table-of-contents");
    expect(toc.at(-1)).toBe("Icon");
    expect(toc.length).toBeGreaterThan(1);
    expect(contentSectionsOf("core/accordion").at(-1)).toBe("Icon");
  });

  it("is drawn by the builder in the Content tab", () => {
    const document = pageWith("core/table-of-contents");
    const editor = { document, apply: vi.fn() } as unknown as EditorState;
    const sections = accordionContentSections(
      { editor, nodeId: "a", designHeldBy: undefined },
      builderContentSectionsOf("core/table-of-contents")
    );
    expect(sections.map(each => each.label)).toEqual(["Icon"]);
  });

  it("offers the Accordion's words, + / −, Chevron and None", () => {
    const toc = drawnTiles(pageWith("core/table-of-contents"));
    cleanup();
    const accordion = drawnTiles(pageWith("core/accordion"));
    expect(toc.words).toEqual(["+ / −", "Chevron", "None"]);
    expect(toc.words).toEqual(accordion.words);
  });

  it("claims no tile while it keeps the browser's marker, as a stored one draws", () => {
    // Nothing chosen: the browser's own marker shows, which none of the
    // three is, so no tile says it is chosen.
    expect(drawnTiles(pageWith("core/table-of-contents")).chosen).toEqual([]);
    cleanup();
    const chevron = pageWith("core/table-of-contents", {
      base: { base: { disclosureIcon: "chevron" } },
    });
    expect(drawnTiles(chevron).chosen).toEqual(["Chevron"]);
    expect(accordionIconOf(chevron.nodes[0] as BlockNode)).toBe("chevron");
  });

  it("writes the Table of contents' own icon at its base values", () => {
    const apply = vi.fn();
    drawnTiles(pageWith("core/table-of-contents"), apply);
    fireEvent.click(screen.getByRole("radio", { name: "Chevron" }));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(apply.mock.calls[0])).toContain(
      '"disclosureIcon":"chevron"'
    );
  });
});

describe("a plugin block that folds", () => {
  it("gets the Icon row from its own supports", () => {
    const document = pageWith("acme/faq");
    const editor = { document, apply: vi.fn() } as unknown as EditorState;
    const sections = accordionContentSections(
      { editor, nodeId: "a", designHeldBy: undefined },
      builderContentSectionsOf("acme/faq")
    );
    expect(sections.map(each => each.label)).toEqual(["Icon"]);
    expect(drawnTiles(document).words).toEqual(["+ / −", "Chevron", "None"]);
  });
});
