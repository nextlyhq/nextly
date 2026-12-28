/**
 * The selected block's settings as index entries: what each tab draws, and
 * what counts as set.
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
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { inspectSelection } from "./inspector";
import { contentEntries, advancedEntries } from "./settings-entries";
import { entryMatches } from "./settings-index";

beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));
afterEach(() => clearBlocks());

function pageWith(node: Partial<BlockNode> & { type: string }): BlockDocument {
  const block = coreBlocks.find(each => each.name === node.type);
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [{ id: "a", version: block?.version ?? 1, props: {}, ...node }],
  } as BlockDocument;
}

function entriesOf(document: BlockDocument) {
  const inspection = inspectSelection(document, "a");
  if (inspection === null) throw new Error("nothing inspected");
  return contentEntries(inspection, findNode(document.nodes, "a"));
}

describe("a Columns row's Content", () => {
  it("indexes the builder's Layout and Stack on, set as the row stores them", () => {
    const entries = entriesOf(
      pageWith({
        type: "core/columns",
        props: { as: "div" },
        styles: { base: { base: { gridTemplateColumns: "1fr 2fr" } } },
        slots: { children: [] },
      })
    );
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    expect(byId.get("columnsLayout")).toMatchObject({
      tab: "content",
      label: "Layout",
      set: true,
    });
    expect(byId.get("columnsLayout")?.options).toContain("Wide left");
    // A site with no tablet or mobile tier draws no Stack on.
    expect(byId.has("stackOn")).toBe(false);
  });

  it("indexes Stack on where the site has a tier to stack at", () => {
    const document = pageWith({
      type: "core/columns",
      props: { as: "div" },
      slots: { children: [] },
    });
    const inspection = inspectSelection(document, "a")!;
    const entries = contentEntries(inspection, findNode(document.nodes, "a"), {
      viewport: [{ id: "md", label: "Tablet", maxWidth: 1024 }],
      container: [],
    } as never);
    expect(entries.find(entry => entry.id === "stackOn")).toMatchObject({
      set: false,
    });
  });
});

describe("a setting bound to data", () => {
  it("counts as set, with no value of its own", () => {
    const entries = entriesOf(
      pageWith({
        type: "core/button",
        props: { type: "button" },
        bindings: { label: { kind: "field", field: "title" } },
      } as never)
    );
    expect(entries.find(entry => entry.id === "label")).toMatchObject({
      set: true,
    });
  });
});

describe("Inside its parent's Width and Height under Set here", () => {
  it("are set by what each axis writes, a width in Size included", async () => {
    const { styleEntries } = await import("./settings-entries");
    const { inspectStyle } = await import("./style-inspector/style-inspector");
    const document = pageWith({
      type: "core/button",
      props: { type: "button" },
      styles: { base: { base: { width: "200px", order: "2" } } },
    } as never);
    const inspection = inspectSelection(document, "a");
    const style = inspectStyle(document, "a");
    const entries = styleEntries(
      style?.sections ?? [],
      inspection,
      undefined,
      "row"
    );
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    expect(byId.get("child:width")?.set).toBe(true);
    // Found by the CSS each choice writes, the longhands included.
    expect(byId.get("child:width")?.css).toContain("flex-grow");
    // An order says nothing of the height.
    expect(byId.get("child:height")?.set).toBe(false);
  });
});

describe("Inside its parent's entries with lines running down", () => {
  it("give a vertical Row's grow to Height, as its controls draw it", async () => {
    const { styleEntries } = await import("./settings-entries");
    const { inspectStyle } = await import("./style-inspector/style-inspector");
    const document = pageWith({
      type: "core/button",
      props: { type: "button" },
    } as never);
    const entries = styleEntries(
      inspectStyle(document, "a")?.sections ?? [],
      inspectSelection(document, "a"),
      undefined,
      "row",
      { writingMode: "vertical-rl", rtl: false }
    );
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    expect(byId.get("child:height")?.css).toContain("flex-grow");
    expect(byId.get("child:width")?.css).not.toContain("flex-grow");
  });
});

describe("Inside its parent's Align, found where it is drawn", () => {
  const widthUnder = async (parent: "flow" | "column" | "grid" | "row") => {
    const { styleEntries } = await import("./settings-entries");
    const { inspectStyle } = await import("./style-inspector/style-inspector");
    const document = pageWith({ type: "core/image", props: {} } as never);
    return styleEntries(
      inspectStyle(document, "a")?.sections ?? [],
      inspectSelection(document, "a"),
      undefined,
      parent
    ).find(entry => entry.id === "child:width");
  };

  it("indexes Align's name and choices with Width, whose slot draws it", async () => {
    for (const parent of ["flow", "column", "grid"] as const) {
      const width = await widthUnder(parent);
      expect(width?.options).toEqual(
        expect.arrayContaining([
          "Fill",
          "Fit",
          "Fixed",
          "Align",
          "Left",
          "Center",
          "Right",
        ])
      );
    }
    // Found by the CSS each place writes too: a Stack's flow places by margins.
    expect((await widthUnder("flow"))?.css).toEqual(
      expect.arrayContaining(["margin-inline-start", "margin-inline-end"])
    );
    expect((await widthUnder("grid"))?.css).toContain("justify-self");
  });

  it("offers no Align words under a Row, which places its blocks by Spread", async () => {
    const width = await widthUnder("row");
    expect(width?.options).toEqual(["Fill", "Fit", "Fixed"]);
  });
  it("offers a line's Width as the panel draws it: Fill and Fixed, no Fit", async () => {
    const { styleEntries } = await import("./settings-entries");
    const { inspectStyle } = await import("./style-inspector/style-inspector");
    const document = pageWith({ type: "core/divider", props: {} } as never);
    const width = (family?: "line") =>
      styleEntries(
        inspectStyle(document, "a")?.sections ?? [],
        inspectSelection(document, "a"),
        undefined,
        "row",
        undefined,
        undefined,
        undefined,
        undefined,
        family
      ).find(entry => entry.id === "child:width");
    expect(width("line")?.options).toEqual(["Fill", "Fixed"]);
    // Before the canvas has said it draws a line, every choice, as drawn.
    expect(width()?.options).toEqual(["Fill", "Fit", "Fixed"]);
  });
});

describe("a container's search snippets switch", () => {
  const LABEL = "Leave this text out of Google's search snippets";

  function entry() {
    const document = pageWith({
      type: "core/section",
      props: {},
      slots: { children: [] },
    });
    const inspection = inspectSelection(document, "a");
    if (inspection === null) throw new Error("nothing inspected");
    const found = advancedEntries(
      inspection,
      findNode(document.nodes, "a")
    ).find(each => each.id === "neverQuote");
    if (found === undefined) throw new Error("no switch indexed");
    return found;
  }

  it("is indexed by what it says it does", () => {
    expect(entry()).toMatchObject({ tab: "advanced", label: LABEL });
  });

  it.each(["search", "snippet", "nosnippet", "snippets", "search previews"])(
    "is found by %j",
    query => {
      expect(entryMatches(entry(), query)).toBe(true);
    }
  );
});

describe("a container's Arrange, as the canvas reads the block", () => {
  /** A block's Arrange entries, its rows placed as the canvas draws a div. */
  const arrangeOf = async (
    node: Partial<BlockNode> & { type: string },
    options: { shared?: boolean; folded?: boolean } = {}
  ) => {
    const { arrangeEntries } = await import("./settings-entries");
    const { inspectStyle } = await import("./style-inspector/style-inspector");
    const { arrangeCssProperties } = await import(
      "./style-inspector/css-properties"
    );
    const document = pageWith(node);
    const sections =
      inspectStyle(
        document,
        "a",
        options.folded === false
          ? undefined
          : ({
              cascade: { trace: [], subject: { nodeId: "a", tag: "div" } },
            } as never)
      )?.sections ?? [];
    const drawn = arrangeCssProperties(sections, {
      blockType: options.shared === true ? undefined : node.type,
    }).sections;
    return { entries: arrangeEntries(drawn, sections, node.type), drawn };
  };
  const box = (styles?: Record<string, string>) =>
    ({
      type: "core/box",
      props: { as: "div" },
      ...(styles === undefined ? {} : { styles: { base: { base: styles } } }),
      slots: { children: [] },
    }) as never;

  it("is found in Layout by its name, its ways and its rows' names", async () => {
    const { entries } = await arrangeOf(box());
    for (const word of ["arrange", "row", "grid", "align", "spread"]) {
      expect(
        entries.some(
          entry =>
            entry.id === "arrange" &&
            entry.section === "layout" &&
            entryMatches(entry, word)
        ),
        word
      ).toBe(true);
    }
    // Found by its words, not by every word.
    expect(entries.some(entry => entryMatches(entry, "opacity"))).toBe(false);
  });

  it("is not listed for a Columns row, which lays out by its tiles, even while a shared style is edited", async () => {
    const columns = {
      type: "core/columns",
      props: { as: "div" },
      slots: { children: [] },
    } as never;
    for (const shared of [false, true]) {
      const { entries, drawn } = await arrangeOf(columns, {
        shared,
        folded: false,
      });
      // The positive control: its Layout does offer a display, so only the
      // block's own type keeps Arrange out.
      expect(
        drawn.some(section =>
          section.properties.some(
            each => each.property === "display" && each.offered
          )
        ),
        `shared ${String(shared)}`
      ).toBe(true);
      expect(entries, `shared ${String(shared)}`).toEqual([]);
    }
  });

  it("counts as set where the block stores a way of its own, and not for a gap alone, which its Gap row counts", async () => {
    const set = async (styles?: Record<string, string>) =>
      (await arrangeOf(box(styles), { folded: false })).entries[0]?.set;
    expect(await set({ display: "flex", flexDirection: "row" })).toBe(true);
    expect(await set()).toBe(false);
    expect(await set({ gap: "12px" })).toBe(false);
  });
});
