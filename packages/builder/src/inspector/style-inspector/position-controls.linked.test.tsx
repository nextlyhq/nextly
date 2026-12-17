// @vitest-environment jsdom
/**
 * Position on a linked Box, Card or Column: its Default is drawn as Relative,
 * so its stretched link fills it, and the control says so. Where a shared
 * style it wears draws it as Default, the link's click area would reach past
 * it, and the control warns instead.
 *
 * Read with the cascade the canvas compiles, which is the page's own compile.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  defaultSiteTokens,
  DOCUMENT_FORMAT_VERSION,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { useEditorState, type EditorState } from "../../store/editor-state";
import {
  drawnRelativeAsLink,
  sharedStyleDrawsDefault,
} from "../../glossary/words";
import { pageStyleTrace } from "../../styles/style-trace";

import { StyleInspectorPanel } from "./style-inspector-panel";

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));

afterEach(() => {
  cleanup();
  clearBlocks();
});

const BREAKPOINTS: BreakpointSet = {
  viewport: [{ id: BASE_BREAKPOINT, label: "Desktop" }],
  container: [],
};

const LINK = { link: "/pricing" };

/** One container on a page, with its props, its own scheme and shared styles. */
function pageOf(
  type: string,
  props: Record<string, unknown>,
  scheme?: string,
  classes?: string[]
): BlockDocument {
  const definition = coreBlocks.find(each => each.name === type);
  if (definition === undefined) throw new Error(`${type} is not a core block`);
  const node: BlockNode = {
    id: "box",
    type,
    version: definition.version,
    props,
    ...(scheme === undefined
      ? {}
      : {
          styles: {
            base: { [BASE_BREAKPOINT]: { position: { type: scheme } } },
          },
        }),
    ...(classes === undefined ? {} : { classes }),
  };
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [node],
  };
}

/** A site with one shared style, worn as `cls-1`, drawing Default. */
const SITE = {
  breakpoints: BREAKPOINTS,
  classes: [
    {
      id: "cls-1",
      slug: "flat",
      orderIndex: 0,
      styles: { base: { [BASE_BREAKPOINT]: { position: { type: "static" } } } },
    },
  ],
} as never;

let editorRef: EditorState | null = null;

function Host({ page }: { page: BlockDocument }): React.JSX.Element {
  const state = useEditorState({ initialDocument: page });
  editorRef = state;
  return (
    <StyleInspectorPanel
      editor={state}
      tokens={{ tokens: defaultSiteTokens() }}
      sideOrientation={{ writingMode: "horizontal-tb", direction: "ltr" }}
      breakpoints={BREAKPOINTS}
      breakpoint={BASE_BREAKPOINT}
      cascade={pageStyleTrace(
        state.document,
        { breakpoints: BREAKPOINTS },
        SITE
      )}
    />
  );
}

/** The container selected, its Position open. */
function mount(page: BlockDocument): void {
  render(<Host page={page} />);
  act(() => editorRef?.select("box"));
  const header = document.querySelector<HTMLElement>(
    '[data-section="position"] [data-slot="accordion-trigger"]'
  );
  if (header !== null && header.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(header);
  }
}

/** What the Position group says about the container's link. */
function linkedNote(): { kind: string | null; text: string | null } | null {
  const group = document.querySelector('[data-property="position"]');
  if (group === null) throw new Error("no Position group");
  const note = group.querySelector("[data-position-linked]");
  return note === null
    ? null
    : {
        kind: note.getAttribute("data-position-linked"),
        text: note.textContent,
      };
}

describe("Position on a linked container", () => {
  it("says a stored Default is drawn as Relative", () => {
    mount(pageOf("core/card", LINK, "static"));
    expect(linkedNote()).toEqual({
      kind: "",
      text: drawnRelativeAsLink("card"),
    });
    expect(drawnRelativeAsLink("card")).toBe(
      "Drawn as Relative, because this card is a link."
    );
  });

  it("says so with no Position set, and names a Box as a box", () => {
    mount(pageOf("core/box", LINK));
    expect(linkedNote()?.text).toBe(drawnRelativeAsLink("box"));
  });

  it("says nothing on a Position that already frames the link", () => {
    for (const scheme of ["relative", "absolute", "fixed", "sticky"]) {
      mount(pageOf("core/card", LINK, scheme));
      expect(linkedNote()).toBeNull();
      cleanup();
    }
  });

  it("says nothing on a container with no link", () => {
    // The control: the note is the link's, so an unlinked Default is the
    // author's Default and drawn as one.
    mount(pageOf("core/card", {}, "static"));
    expect(linkedNote()).toBeNull();
  });

  it("warns where a shared style draws it as Default", () => {
    mount(pageOf("core/card", LINK, undefined, ["cls-1"]));
    expect(linkedNote()).toEqual({
      kind: "shared",
      text: sharedStyleDrawsDefault("card"),
    });
    expect(sharedStyleDrawsDefault("card")).toBe(
      "A shared style draws this card as Default, so only part of it is clickable."
    );
  });

  it("does not warn where the card's own Position overrides the shared style", () => {
    mount(pageOf("core/card", LINK, "relative", ["cls-1"]));
    expect(linkedNote()).toBeNull();
  });

  it("says the card's own Default is drawn as Relative over the shared style", () => {
    // Its own Default outranks the shared style's, and is drawn as Relative.
    mount(pageOf("core/card", LINK, "static", ["cls-1"]));
    expect(linkedNote()?.kind).toBe("");
  });
});
