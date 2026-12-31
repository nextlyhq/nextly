// @vitest-environment jsdom

/**
 * An entry's shared frame on the canvas: drawn above and below the page,
 * between its header and footer, quietened and out of reach, a press on it
 * changing nothing, with "Edit frame" only where the host offers it.
 */
import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { NODE_ID_ATTRIBUTE } from "@nextlyhq/blocks-react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { CHROME_ATTRIBUTE, Canvas } from "./canvas";
import {
  ENTRY_FRAME_ATTRIBUTE,
  EntryFrameContext,
  type CanvasEntryFrame,
} from "./canvas-entry-frame";
import { CANVAS_FRAME_SHEET } from "./canvas-frame-sheet";
import type { CanvasRegion } from "./canvas-regions";

afterEach(cleanup);

beforeAll(() => {
  registerBlocks(
    [
      {
        name: "acme/frame-text",
        version: 1,
        description: "A block.",
        example: { props: {} },
        render: ({
          className,
          props,
        }: {
          className: string;
          props: { text?: string; href?: string };
        }) =>
          props.href === undefined
            ? createElement("p", { className }, props.text)
            : createElement("a", { className, href: props.href }, props.text),
      },
    ] as never,
    { source: "canvas-entry-frame-test" }
  );
});

afterAll(clearBlocks);

function documentOf(kind: string, id: string, text: string, href?: string) {
  return {
    formatVersion: 1,
    kind,
    nodes: [
      {
        id,
        type: "acme/frame-text",
        version: 1,
        props: href === undefined ? { text } : { text, href },
      },
    ],
  } as unknown as BlockDocument;
}

const page = documentOf("page", "story", "Our own story");

function frameOf(extra: Partial<CanvasEntryFrame> = {}): CanvasEntryFrame {
  return {
    before: documentOf("template", "strip", "Client, date, industry", "/x"),
    after: documentOf("template", "related", "Related case studies"),
    tag: "Shared frame · Case study",
    label: "Shared frame from Case study, not edited here.",
    ...extra,
  };
}

function header(): CanvasRegion {
  return {
    area: "header",
    document: documentOf("page", "h", "Site header words"),
    label: "Site header, from Main",
    badge: "Site header · Main",
    name: "Site header",
  };
}

const sheet = { breakpoints: { viewport: [], container: [] } };

function renderCanvas(
  entryFrame: CanvasEntryFrame | undefined,
  regions?: readonly CanvasRegion[]
) {
  const onSelect = vi.fn();
  render(
    <EntryFrameContext.Provider value={entryFrame}>
      <Canvas
        document={page}
        siteStyles={sheet as never}
        regions={regions}
        onSelect={onSelect}
        selectedId="story"
        render={{ styleContext: sheet } as never}
      />
    </EntryFrameContext.Provider>
  );
  return onSelect;
}

/** A drawn frame part, by the side of the page it is on. */
function partOn(side: "before" | "after"): HTMLElement {
  const part = document.querySelector<HTMLElement>(
    `[${ENTRY_FRAME_ATTRIBUTE}="${side}"]`
  );
  expect(part).not.toBeNull();
  return part as HTMLElement;
}

describe("an entry's shared frame on the canvas", () => {
  it("draws the frame's top after the header and before the page, and its bottom after the page", () => {
    renderCanvas(frameOf(), [header()]);
    const text = document.body.textContent ?? "";
    const at = (words: string) => text.indexOf(words);
    expect(at("Site header words")).toBeGreaterThanOrEqual(0);
    expect(at("Site header words")).toBeLessThan(at("Client, date, industry"));
    expect(at("Client, date, industry")).toBeLessThan(at("Our own story"));
    expect(at("Related case studies")).toBeGreaterThan(at("Our own story"));
  });

  it("draws the frame's blocks inert, hidden from assistive technology and with no address, as chrome", () => {
    renderCanvas(frameOf());
    for (const side of ["before", "after"] as const) {
      const part = partOn(side);
      expect(part.hasAttribute(CHROME_ATTRIBUTE)).toBe(true);
      const content = part.querySelector(".nx-canvas-region__content");
      expect(content?.hasAttribute("inert")).toBe(true);
      expect(content?.getAttribute("aria-hidden")).toBe("true");
      expect(part.querySelector(`[${NODE_ID_ATTRIBUTE}]`)).toBeNull();
    }
    // The page's own block keeps its address: only the frame is out of reach.
    expect(
      document.querySelector(`[${NODE_ID_ATTRIBUTE}="story"]`)
    ).not.toBeNull();
    // Each part is one group, named for what it is.
    expect(
      screen.getAllByRole("group", {
        name: "Shared frame from Case study, not edited here.",
      })
    ).toHaveLength(2);
  });

  it("changes nothing when the frame is pressed: the selection stays", () => {
    const onSelect = renderCanvas(frameOf());
    const strip = partOn("before");
    fireEvent.pointerDown(strip);
    fireEvent.click(strip);
    fireEvent.doubleClick(strip);
    fireEvent.click(partOn("after"));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("offers Edit frame, saying it opens a new tab, only where the host gives it", () => {
    const onEdit = vi.fn();
    renderCanvas(
      frameOf({
        edit: {
          text: "Edit frame",
          hint: "Opens the frame in a new tab",
          onEdit,
        },
      })
    );
    const buttons = screen.getAllByRole("button", {
      name: "Edit frame. Opens the frame in a new tab",
    });
    // On each part's bar.
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.getAttribute("title")).toBe(
      "Opens the frame in a new tab"
    );
    fireEvent.click(buttons[0] as HTMLElement);
    expect(onEdit).toHaveBeenCalledTimes(1);
    cleanup();
    renderCanvas(frameOf());
    expect(screen.queryByRole("button", { name: /Edit frame/ })).toBeNull();
    expect(screen.getAllByText("Shared frame · Case study")).toHaveLength(2);
  });

  it("draws only the parts it is given, and the page alone without a frame", () => {
    renderCanvas(frameOf({ after: undefined, note: "Not drawn in it." }));
    expect(partOn("before").textContent).toContain("Not drawn in it.");
    expect(
      document.querySelector(`[${ENTRY_FRAME_ATTRIBUTE}="after"]`)
    ).toBeNull();
    cleanup();
    renderCanvas(undefined);
    expect(document.querySelector(`[${ENTRY_FRAME_ATTRIBUTE}]`)).toBeNull();
    expect(document.body.textContent).toContain("Our own story");
  });

  it("styles the frame with no hover ring, a dashed edge and its bar in the frame sheet", () => {
    const at = CANVAS_FRAME_SHEET.indexOf(
      ".nx-canvas-region.nx-canvas-entry-frame {"
    );
    expect(at).toBeGreaterThan(-1);
    const rules = CANVAS_FRAME_SHEET.slice(at);
    expect(rules).toMatch(/\.nx-canvas-entry-frame \{[^}]*dashed/);
    expect(rules).toMatch(
      /\.nx-canvas-entry-frame:hover::after \{\s*display: none;/
    );
    expect(rules).toContain(".nx-canvas-entry-frame__bar {");
  });
});
