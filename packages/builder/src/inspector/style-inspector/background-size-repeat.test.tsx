// @vitest-environment jsdom
/**
 * A background's size choices in the Style tab, with a real editor: Cover,
 * Fit and Tile each write the size and the repeat, and a Repeat changed on
 * its own afterwards makes the size read Custom, as any other size does.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  defaultSiteTokens,
  DOCUMENT_FORMAT_VERSION,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { useEditorState, type EditorState } from "../../store/editor-state";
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
  viewport: [
    { id: BASE_BREAKPOINT, label: "Desktop" },
    { id: "mobile", label: "Phone", maxWidth: 600 },
  ],
  container: [],
} as BreakpointSet;

/** A Section with a background image, styled as given besides. */
function pageOf(background: Record<string, unknown>): BlockDocument {
  const definition = coreBlocks.find(each => each.name === "core/section");
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "section",
        type: "core/section",
        version: definition!.version,
        props: {},
        styles: {
          base: {
            [BASE_BREAKPOINT]: {
              background: { url: "/hero.jpg", ...background },
            },
          },
        },
      } as BlockNode,
    ],
  } as BlockDocument;
}

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

/** The Style tab, with the cascade the canvas compiles from the document. */
function Host({
  page,
  site,
}: {
  page: BlockDocument;
  site?: never;
}): React.JSX.Element {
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
        site
      )}
    />
  );
}

/** The Section selected, its Background open. */
function mount(page: BlockDocument, site?: never): void {
  render(<Host page={page} site={site} />);
  act(() => editor().select("section"));
  const header = document.querySelector<HTMLElement>(
    '[data-section="background"] [data-slot="accordion-trigger"]'
  );
  if (header !== null && header.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(header);
  }
}

/** The size choices. */
function sizes(): HTMLElement {
  return screen.getByRole("radiogroup", { name: /^Size/ });
}

/** What the size reads, under its choices. */
function readout(): string | null | undefined {
  return document.querySelector(".nx-background-size__readout b")?.textContent;
}

/** The choice pressed, if any. */
function pressed(): string[] {
  return (
    within(sizes())
      .getAllByRole("radio")
      .filter(radio => radio.getAttribute("aria-checked") === "true")
      // Each choice is an icon, named by its words.
      .map(radio => radio.getAttribute("aria-label") ?? "")
  );
}

/** The Section's stored background on every device. */
function stored(): Record<string, unknown> | undefined {
  const styles = findNode(editor().document.nodes, "section")?.styles as
    | { base?: { base?: { background?: Record<string, unknown> } } }
    | undefined;
  return styles?.base?.base?.background;
}

describe("a background's size choices", () => {
  it.each([
    ["Cover", "cover", "no-repeat"],
    ["Fit", "contain", "no-repeat"],
    ["Tile", "auto", "repeat"],
  ])(
    "%s writes the size and the repeat, and reads back as itself",
    (name, size, repeat) => {
      mount(pageOf({}));
      fireEvent.click(within(sizes()).getByRole("radio", { name }));
      expect(stored()).toMatchObject({ size, repeat });
      expect(pressed()).toEqual([name]);
      expect(readout()).toBe(name);
    }
  );

  it("reads Custom once the Repeat is changed on its own", () => {
    mount(pageOf({}));
    fireEvent.click(within(sizes()).getByRole("radio", { name: "Cover" }));
    fireEvent.click(screen.getByRole("combobox", { name: /^Repeat/ }));
    fireEvent.click(screen.getByRole("option", { name: "Tile across" }));
    expect(stored()).toMatchObject({ size: "cover", repeat: "repeat-x" });
    expect(pressed()).toEqual([]);
    expect(readout()).toBe("Custom: cover");
  });

  it("reads a choice's size with no repeat set as Custom, since CSS tiles it", () => {
    mount(pageOf({ size: "contain" }));
    expect(pressed()).toEqual([]);
    expect(readout()).toBe("Custom: contain");
  });

  it("reads any other size as Custom", () => {
    mount(pageOf({ size: "50% auto", repeat: "no-repeat" }));
    expect(pressed()).toEqual([]);
    expect(readout()).toBe("Custom: 50% auto");
  });

  it("reads the repeat a shared style sets beside a size set here", () => {
    const page = pageOf({ size: "cover" });
    (page.nodes[0] as { classes?: string[] }).classes = ["cls-1"];
    mount(page, {
      breakpoints: BREAKPOINTS,
      classes: [
        {
          id: "cls-1",
          slug: "hero",
          orderIndex: 0,
          styles: {
            base: {
              [BASE_BREAKPOINT]: { background: { repeat: "no-repeat" } },
            },
          },
        },
      ],
    } as never);
    expect(pressed()).toEqual(["Cover"]);
    expect(readout()).toBe("Cover");
  });

  it("reads Cover a shared style sets, size and repeat, as inherited", () => {
    const page = pageOf({});
    (page.nodes[0] as { classes?: string[] }).classes = ["cls-1"];
    mount(page, {
      breakpoints: BREAKPOINTS,
      classes: [
        {
          id: "cls-1",
          slug: "hero",
          orderIndex: 0,
          styles: {
            base: {
              [BASE_BREAKPOINT]: {
                background: { size: "cover", repeat: "no-repeat" },
              },
            },
          },
        },
      ],
    } as never);
    expect(pressed()).toEqual([]);
    expect(readout()).toBe("Cover, inherited");
  });
});
