// @vitest-environment jsdom

/**
 * What the editor hands the Components panel: the very read Add counts its
 * search's matches in, the drag, the place a "+" chose, "Edit component"
 * only where the author may update components, and the search Add's "Open
 * Components" sends it.
 *
 * The panels are replaced with recorders, because what is under test is the
 * props this file passes; what the panel does with them is the builder's
 * suite.
 *
 * @module admin/editor/panels/editor-panels.components.test
 */
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The props each recorder was last drawn with. */
const seen: Record<string, Record<string, unknown>> = {};

/** Where the saved sections' read stands, as the mocked read reports it. */
let patternState = "ready";

vi.mock("@nextlyhq/builder/shell", async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  const recorder =
    (name: string) =>
    (props: Record<string, unknown>): null => {
      seen[name] = props;
      return null;
    };
  return {
    ...real,
    ComponentsPanel: recorder("components"),
    InsertPanel: recorder("add"),
  };
});

// The page counts the Components list reads: none yet, as before an answer.
vi.mock("../../library-lists/used-on-client", () => ({
  useComponentsUsedOn: () => new Map(),
}));

vi.mock("../../pattern-library-client", async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    usePatternLibrary: () => ({
      patterns: [],
      state: patternState,
      truncated: false,
      retry: () => {},
    }),
  };
});

const { editorPanelRenderer, usePanelRequests } = await import(
  "./editor-panels"
);

afterEach(() => {
  cleanup();
  for (const key of Object.keys(seen)) delete seen[key];
});

/** The canvas's drag, one for every panel drawn. */
const beginInsertDrag = vi.fn();

/** A component read, in the shape the editor's mount holds it. */
function read(
  over: Partial<{
    state: string;
    components: readonly { id: string; title: string }[];
  }> = {}
) {
  return {
    definitions: new Map(),
    components: over.components ?? [{ id: "promo", title: "Promo card" }],
    titleOf: () => undefined,
    truncated: false,
    state: over.state ?? "ready",
    retry: vi.fn(),
  };
}

function draw(
  panel: "add" | "components",
  over: {
    offered?: ReturnType<typeof read>;
    library?: ReturnType<typeof read>;
    onEditComponent?: (componentId: string, nodeId?: string) => void;
    mayCreate?: boolean;
    insertInside?: string;
    insertAfter?: string;
    palette?: readonly { name: string }[];
    openComponentsOn?: (query: string) => void;
    componentsSearch?: string;
    onComponentsSearchTaken?: () => void;
  } = {}
): void {
  const offered = over.offered ?? read();
  const renderer = editorPanelRenderer({
    editor: {} as never,
    componentLibrary: (over.library ?? offered) as never,
    componentVerbs: { mayCreate: over.mayCreate ?? false } as never,
    componentView: { onEditComponent: over.onEditComponent },
    drag: { beginInsertDrag } as never,
    offered: offered as never,
    offerablePatterns: patterns => patterns,
    requestPanel: () => {},
    insertInside: over.insertInside,
    insertAfter: over.insertAfter,
    palette: over.palette,
    openComponentsOn: over.openComponentsOn,
    componentsSearch: over.componentsSearch,
    onComponentsSearchTaken: over.onComponentsSearchTaken,
  } as never);
  render(<>{renderer?.(panel, { current: null, choose: () => {} })}</>);
}

describe("the blocks Add offers in a field naming the blocks it accepts", () => {
  it("hands Add the field's blocks alone, where it names them", () => {
    const palette = [{ name: "core/heading" }];
    draw("add", { palette });
    expect(seen.add?.definitions).toBe(palette);
  });

  it("leaves Add its own palette where the field names none", () => {
    draw("add");
    expect(seen.add).toBeDefined();
    expect(seen.add?.definitions).toBeUndefined();
  });
});

describe("the Components panel the editor offers", () => {
  it("reads the one catalogue Add is handed, so a component is offered in both or neither", () => {
    // The whole library and the offered rows apart, as in a component's own
    // view, so a panel handed the library instead is told from one handed
    // what Add offers.
    const offered = read();
    const library = read();
    draw("add", { offered, library });
    draw("components", { offered, library });

    expect(seen.components?.components).toBe(offered.components);
    expect(seen.components?.components).toBe(seen.add?.components);
    expect(seen.components?.componentDefinitions).toBe(
      seen.add?.componentDefinitions
    );
  });

  it("places through the canvas's drag and the container a '+' chose, as Add does", () => {
    draw("add", { insertInside: "box" });
    draw("components", { insertInside: "box" });

    expect(seen.components?.inside).toBe("box");
    expect(seen.components?.inside).toBe(seen.add?.inside);
    expect(seen.components?.beginInsertDrag).toBe(seen.add?.beginInsertDrag);
  });

  it("places in the gap a '+' chose, in both panels", () => {
    draw("add", { insertAfter: "hero" });
    draw("components", { insertAfter: "hero" });

    expect(seen.add?.after).toBe("hero");
    expect(seen.components?.after).toBe("hero");
  });

  it("offers Edit only where the author may update components", () => {
    const onEditComponent = vi.fn();
    draw("components", { onEditComponent });
    expect(seen.components?.onEditComponent).toBe(onEditComponent);
    cleanup();

    draw("components");
    expect(seen.components).not.toHaveProperty("onEditComponent");
  });

  it("gives each row's menu Where it's used and Delete, and Rename only where Edit is offered", () => {
    draw("components", { onEditComponent: vi.fn() });
    const offered = seen.components?.componentActions as Record<
      string,
      unknown
    >;
    expect(typeof offered.onRename).toBe("function");
    expect(typeof offered.onWhereUsed).toBe("function");
    expect(typeof offered.onDelete).toBe("function");
    cleanup();

    draw("components");
    expect(seen.components?.componentActions).not.toHaveProperty("onRename");
  });

  it("says the read is on its way while it is", () => {
    draw("components", { offered: read({ state: "pending" }) });
    expect(seen.components?.loading).toBe(true);
    cleanup();

    draw("components");
    expect(seen.components?.loading).toBe(false);
  });

  it("counts the components left out of the document being edited", () => {
    // A component's own view offers the library without itself.
    const library = read({
      components: [
        { id: "promo", title: "Promo card" },
        { id: "band", title: "CTA band" },
      ],
    });
    draw("components", {
      library,
      offered: read({ components: [{ id: "band", title: "CTA band" }] }),
    });
    expect(seen.components?.withheld).toBe(1);
    cleanup();

    draw("components", { offered: library });
    expect(seen.components?.withheld).toBe(0);
  });

  it("tells the panel whether the author may make a component", () => {
    draw("components", { mayCreate: true });
    expect(seen.components?.mayCreate).toBe(true);
  });
});

describe("Add's line for a search matching components", () => {
  it("hands Add the way to open Components on its search", () => {
    const openComponentsOn = vi.fn();
    draw("add", { openComponentsOn });
    expect(seen.add?.onOpenComponents).toBe(openComponentsOn);
  });

  it("opens Components on the search it was sent, once", () => {
    const onComponentsSearchTaken = vi.fn();
    draw("components", {
      componentsSearch: "header",
      onComponentsSearchTaken,
    });
    expect(seen.components?.initialQuery).toBe("header");
    expect(seen.components?.onInitialQueryTaken).toBe(onComponentsSearchTaken);
    cleanup();

    // Opened from the rail, with no search waiting: an empty search.
    draw("components");
    expect(seen.components).not.toHaveProperty("initialQuery");
  });

  it("asks for the Components panel and holds the search until Components has it", () => {
    const { result } = renderHook(() => usePanelRequests(null));
    expect(result.current.componentsSearch).toBeUndefined();

    act(() => result.current.openComponentsOn("header"));
    expect(result.current.openPanelRequest).toMatchObject({
      panel: "components",
    });
    expect(result.current.componentsSearch).toBe("header");

    act(() => result.current.onComponentsSearchTaken());
    expect(result.current.componentsSearch).toBeUndefined();
  });

  it("places in Components where Add's switch chose, while that block stays selected", () => {
    const { result, rerender } = renderHook(
      ({ selected }) => usePanelRequests(selected),
      { initialProps: { selected: "hero" as string | null } }
    );
    act(() => result.current.openComponentsOn("promo", { after: "hero" }));
    expect(result.current.insertAfter).toBe("hero");
    expect(result.current.insertInside).toBeUndefined();

    act(() => result.current.openComponentsOn("promo", { inside: "hero" }));
    expect(result.current.insertInside).toBe("hero");

    // Another block selected: the choice was about Hero, and ends.
    rerender({ selected: "other" });
    expect(result.current.insertInside).toBeUndefined();
    expect(result.current.insertAfter).toBeUndefined();
  });
});

describe("the Sections tab's count", () => {
  it("waits for the saved sections to be read", () => {
    patternState = "pending";
    try {
      draw("add");
      expect(seen.add?.library).toMatchObject({ patternsReading: true });
    } finally {
      patternState = "ready";
    }
    cleanup();

    draw("add");
    expect(seen.add?.library).toMatchObject({ patternsReading: false });
  });
});
