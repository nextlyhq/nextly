// @vitest-environment jsdom

/**
 * A block's colour picker in the one order every picker has: the search,
 * Recent, "Not set", "None (transparent)" where no colour makes sense, the
 * site's colours in their groups, then a folded "Custom color…"; a search
 * that is a colour offers "Use …" and "Save as color" first; and Recent
 * keeps the site's colours as the site colours.
 *
 * @module colour-picker-choices.test
 */
import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type SiteTokenSet,
  type StyleValue,
} from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { useEditorState, type EditorState } from "../../store/editor-state";
import { RecentColoursStore } from "../../panels/design/recent-colours";
import type { PreferenceStore } from "../../shell-state";

import { ColourChoices } from "./colour-picker-choices";
import { InheritedSource, InheritedValue } from "./inherited-value";
import {
  SaveColourVariableContext,
  type SaveColourVariable,
} from "./save-colour-variable";
import { StyleInspectorPanel } from "./style-inspector-panel";

afterEach(() => {
  cleanup();
  clearBlocks();
});

beforeAll(() => {
  window.Element.prototype.scrollIntoView = function scrollIntoView(): void {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

/** The site's colours, in two groups, one of them white. */
const TOKENS: SiteTokenSet = {
  tokens: [
    {
      name: "color.brand",
      kind: "color",
      group: "Brand",
      values: { light: "#2563eb" },
    },
    {
      name: "color.accent",
      kind: "color",
      values: { light: "#f59e0b" },
    },
    {
      name: "color.paper",
      kind: "color",
      group: "Surfaces",
      values: { light: "#ffffff" },
    },
    { name: "color.ink", kind: "color", values: { light: "#111827" } },
  ],
};

/** A store over one value, as the host's browser store is. */
function memory(initial: string | null = null): PreferenceStore & {
  readonly value: string | null;
} {
  let value = initial;
  return {
    read: () => value,
    write: (next: string) => {
      value = next;
    },
    get value() {
      return value;
    },
  };
}

function registerBox(): void {
  registerBlocks(
    [
      {
        name: "acme/box",
        version: 1,
        description: "A box.",
        example: { props: {} },
        editor: { label: "Box" },
        props: { text: { type: "text" } },
        supports: { color: { text: true }, background: { color: true } },
        render: () => null,
      },
    ] as never,
    { source: "colour-picker-choices-test" }
  );
}

/** The Style tab over a real editor, holding `base` on its one box. */
function mountLive({
  base = {},
  store = memory(),
  save,
}: {
  base?: Record<string, unknown>;
  store?: PreferenceStore;
  save?: SaveColourVariable;
} = {}): { editor?: EditorState } {
  registerBox();
  const live: { editor?: EditorState } = {};
  function Live(): React.JSX.Element {
    const editor = useEditorState({
      initialDocument: {
        formatVersion: 1,
        kind: "page",
        nodes: [
          {
            id: "a",
            type: "acme/box",
            version: 1,
            props: {},
            styles: { base: { base } },
          },
        ],
      } as unknown as BlockDocument,
    });
    live.editor = editor;
    React.useEffect(() => editor.select("a"), []);
    return <StyleInspectorPanel editor={editor} tokens={TOKENS} />;
  }
  render(
    <RecentColoursStore.Provider value={store}>
      <SaveColourVariableContext.Provider value={save}>
        <Live />
      </SaveColourVariableContext.Provider>
    </RecentColoursStore.Provider>
  );
  return live;
}

const BACKGROUND = /^Color for Background color/;
const TEXT = /^Color for Color/;

const stored = (live: { editor?: EditorState }, key: string): unknown =>
  (
    live.editor?.document.nodes[0]?.styles as
      | { base?: { base?: Record<string, unknown> } }
      | undefined
  )?.base?.base?.[key];

/**
 * Open the picker of one colour row. The background row sits in its own
 * section, which only one of at a time is open, so it is opened first.
 */
const open = (name: RegExp): void => {
  const section = screen.getByRole("button", {
    name: name === BACKGROUND ? /^Background/ : /^Text/,
  });
  if (section.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(section);
  }
  fireEvent.click(screen.getByRole("button", { name }));
};

const list = (): HTMLElement =>
  screen.getByRole("listbox", { name: "Site colors" });
const rows = (): string[] =>
  within(list())
    .queryAllByRole("option")
    .map(row => row.textContent ?? "");
const search = (text: string): void => {
  fireEvent.change(screen.getByRole("combobox", { name: "Search colors" }), {
    target: { value: text },
  });
};

/** The picker's parts, in the order the page holds them. */
function partsInOrder(): string[] {
  const popup = list().closest('[data-slot="popover-content"]');
  expect(popup).not.toBeNull();
  const parts: [string, Element | null][] = [
    ["search", screen.getByRole("combobox", { name: "Search colors" })],
    ["recent", screen.getByRole("group", { name: "Recent" })],
    ["not set", within(list()).getByRole("option", { name: /^Not set/ })],
    [
      "none",
      within(list()).queryByRole("option", { name: "None (transparent)" }),
    ],
    ["brand group", within(list()).getByRole("group", { name: "Brand" })],
    ["surfaces group", within(list()).getByRole("group", { name: "Surfaces" })],
    ["custom", screen.getByRole("button", { name: "Custom color…" })],
  ];
  return parts
    .filter((part): part is [string, Element] => part[1] !== null)
    .sort(([, a], [, b]) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
    )
    .map(([name]) => name);
}

describe("the picker's order", () => {
  it("on a background: search, Recent, Not set, None, the site's colours by group, Custom color", () => {
    mountLive();
    open(BACKGROUND);
    expect(partsInOrder()).toEqual([
      "search",
      "recent",
      "not set",
      "none",
      "brand group",
      "surfaces group",
      "custom",
    ]);
    // The groups hold their own colours, in the site's order.
    expect(
      within(within(list()).getByRole("group", { name: "Surfaces" }))
        .getAllByRole("option")
        .map(row => row.textContent)
    ).toEqual(["Paper", "Ink"]);
  });

  it("heads each colour group with its name as the author typed it", () => {
    // The heading is the group's name, not the picker's own label: it takes
    // the typed-name style (no capitals), as the Colors tab's heading does.
    mountLive();
    open(BACKGROUND);
    const brand = within(list())
      .getByRole("group", { name: "Brand" })
      .closest("li")
      ?.querySelector(".nx-vars__group-name");
    expect(brand?.textContent).toBe("Brand");
    expect(brand?.classList.contains("nx-vars__group-name--typed")).toBe(true);
  });

  it("on a text colour: the same order without None", () => {
    mountLive();
    open(TEXT);
    expect(partsInOrder()).toEqual([
      "search",
      "recent",
      "not set",
      "brand group",
      "surfaces group",
      "custom",
    ]);
    expect(rows().some(row => row.includes("None"))).toBe(false);
  });

  it("keeps Custom color folded with a typed colour stored", () => {
    mountLive({ base: { backgroundColor: "#123456" } });
    open(BACKGROUND);
    expect(
      screen
        .getByRole("button", { name: "Custom color…" })
        .getAttribute("aria-expanded")
    ).toBe("false");
  });
});

describe("None and Not set", () => {
  it("None stores transparent, an ordinary colour value, and marks itself", () => {
    const live = mountLive({ base: { backgroundColor: "#123456" } });
    open(BACKGROUND);
    fireEvent.click(
      within(list()).getByRole("option", { name: "None (transparent)" })
    );
    expect(stored(live, "backgroundColor")).toBe("transparent");
    open(BACKGROUND);
    expect(
      within(list())
        .getByRole("option", { name: "None (transparent)" })
        .hasAttribute("data-current")
    ).toBe(true);
  });

  it("Not set clears the field, so the inherited colour applies", () => {
    const live = mountLive({ base: { backgroundColor: "#123456" } });
    open(BACKGROUND);
    fireEvent.click(within(list()).getByRole("option", { name: /^Not set/ }));
    expect(stored(live, "backgroundColor")).toBeUndefined();
  });

  it("Not set names where the inherited colour comes from, and paints it", () => {
    render(
      <InheritedValue.Provider value="#ff0000">
        <InheritedSource.Provider value="From Site text: Heading 2">
          <ColourChoices
            listing={{
              choices: [],
              tokens: { tokens: [] },
              read: true,
              stored: undefined,
              offersNone: false,
            }}
            onChoose={() => undefined}
            onChosen={() => undefined}
          />
        </InheritedSource.Provider>
      </InheritedValue.Provider>
    );
    const unset = within(list()).getByRole("option", { name: /^Not set/ });
    expect(unset.textContent).toContain("From Site text: Heading 2");
    expect(
      unset
        .querySelector<HTMLElement>('[data-row="unset"]')
        ?.style.getPropertyValue("--nx-swatch")
    ).toBe("#ff0000");
    expect(unset.hasAttribute("data-current")).toBe(true);
  });
});

describe("a search that is a colour", () => {
  const SAVE: SaveColourVariable = () => Promise.resolve("color.white");

  it.each(["white", "#fff", "#FFFFFF", "hsl(0 0% 100%)"])(
    "%s offers Use #FFFFFF, then Save as color, then the site's colours that are white",
    text => {
      mountLive({ save: SAVE });
      open(BACKGROUND);
      search(text);
      // Paper, and the built-in Background, which is white too.
      expect(rows()).toEqual([
        "Use #FFFFFF",
        "Save as color",
        "Background",
        "Paper",
      ]);
    }
  );

  it('"rgb(0 0 0)" offers Use #000000 and no site colour, since none is black', () => {
    mountLive({ save: SAVE });
    open(TEXT);
    search("rgb(0 0 0)");
    expect(rows()).toEqual(["Use #000000", "Save as color"]);
  });

  it("hides Recent while a search is typed, and finds by name otherwise", () => {
    mountLive({ save: SAVE });
    open(TEXT);
    search("acc");
    expect(screen.queryByRole("group", { name: "Recent" })).toBeNull();
    expect(rows()).toEqual(["Accent"]);
  });

  it("Use writes the colour as it says, and closes", () => {
    const live = mountLive({ save: SAVE });
    open(BACKGROUND);
    search("white");
    fireEvent.click(
      within(list()).getByRole("option", { name: "Use #FFFFFF" })
    );
    expect(stored(live, "backgroundColor")).toBe("#FFFFFF");
    expect(screen.queryByRole("listbox", { name: "Site colors" })).toBeNull();
  });

  it("offers no Save as color where the host stores none", () => {
    mountLive();
    open(BACKGROUND);
    search("white");
    expect(rows()).toEqual(["Use #FFFFFF", "Background", "Paper"]);
  });
});

describe("Save as color", () => {
  it("is asked to store the colour named by the word, only on the press, and connects the field", async () => {
    const save = vi.fn<SaveColourVariable>(() =>
      Promise.resolve("color.white")
    );
    const store = memory();
    const live = mountLive({ save, store });
    open(BACKGROUND);
    search("w");
    search("wh");
    search("white");
    // Typing makes nothing.
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(
        within(list()).getByRole("option", { name: "Save as color" })
      );
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ name: "White", value: "#FFFFFF" });
    expect(stored(live, "backgroundColor")).toEqual({ $token: "color.white" });
    // Remembered as the site colour it now is.
    expect(JSON.parse(store.value ?? "[]")).toEqual(["variable:color.white"]);
  });

  it("names any other colour by its capital hex", async () => {
    const save = vi.fn<SaveColourVariable>(() =>
      Promise.resolve("color.1e40af")
    );
    mountLive({ save });
    open(BACKGROUND);
    search("rgb(30 64 175)");
    await act(async () => {
      fireEvent.click(
        within(list()).getByRole("option", { name: "Save as color" })
      );
    });
    expect(save).toHaveBeenCalledWith({ name: "#1E40AF", value: "#1E40AF" });
  });

  it("leaves the field as it was, and says so, when the colour is not stored", async () => {
    const live = mountLive({
      base: { backgroundColor: "#123456" },
      save: () => Promise.resolve(undefined),
    });
    open(BACKGROUND);
    search("white");
    await act(async () => {
      fireEvent.click(
        within(list()).getByRole("option", { name: "Save as color" })
      );
    });
    expect(stored(live, "backgroundColor")).toBe("#123456");
    expect(screen.getByRole("alert").textContent).toBe(
      "This color could not be saved. Try again."
    );
  });
});

describe("what the picker leaves alone", () => {
  it("connects nothing when the picker is closed before a slow save is stored", async () => {
    let finish: (identity: string) => void = () => undefined;
    const save: SaveColourVariable = () =>
      new Promise(resolve => {
        finish = resolve;
      });
    const live = mountLive({ base: { backgroundColor: "#123456" }, save });
    open(BACKGROUND);
    search("white");
    fireEvent.click(
      within(list()).getByRole("option", { name: "Save as color" })
    );
    // Closed while the save is on its way, and the field set another way.
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Search colors" }), {
      key: "Escape",
    });
    await act(async () => {
      finish("color.white");
      await Promise.resolve();
    });
    expect(stored(live, "backgroundColor")).toBe("#123456");
  });

  it('offers no "Use transparent" on a text colour, where None is not offered', () => {
    mountLive({ save: () => Promise.resolve("color.transparent") });
    open(TEXT);
    search("transparent");
    // No site colour here is transparent, so nothing answers.
    expect(rows()).toEqual([]);
    expect(screen.getByText("No colors match this search.")).toBeDefined();
  });

  it("keeps None and Not set out of Recent: neither is a colour", () => {
    const store = memory();
    mountLive({ base: { backgroundColor: "#123456" }, store });
    open(BACKGROUND);
    fireEvent.click(
      within(list()).getByRole("option", { name: "None (transparent)" })
    );
    open(BACKGROUND);
    fireEvent.click(within(list()).getByRole("option", { name: /^Not set/ }));
    expect(store.value).toBeNull();
  });

  it("holds its height while a search narrows the list, so it does not jump", () => {
    const height = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(312);
    try {
      mountLive();
      open(BACKGROUND);
      const area = list().closest<HTMLElement>(
        ".nx-style-inspector__variables"
      );
      expect(area?.style.minHeight).toBe("");
      search("white");
      expect(area?.style.minHeight).toBe("312px");
      search("");
      expect(area?.style.minHeight).toBe("");
    } finally {
      height.mockRestore();
    }
  });
});

describe("a search across groups", () => {
  it("lists the best match first, whichever group it is in, and Enter picks it", () => {
    registerBox();
    const live: { editor?: EditorState } = {};
    const grouped: SiteTokenSet = {
      tokens: [
        {
          name: "color.accent-muted",
          kind: "color",
          label: "Accent muted",
          group: "Early",
          values: { light: "#aabbcc" },
        },
        {
          name: "color.accent",
          kind: "color",
          label: "Accent",
          group: "Late",
          values: { light: "#112233" },
        },
      ],
    };
    function Live(): React.JSX.Element {
      const editor = useEditorState({
        initialDocument: {
          formatVersion: 1,
          kind: "page",
          nodes: [
            { id: "a", type: "acme/box", version: 1, props: {}, styles: {} },
          ],
        } as unknown as BlockDocument,
      });
      live.editor = editor;
      React.useEffect(() => editor.select("a"), []);
      return <StyleInspectorPanel editor={editor} tokens={grouped} />;
    }
    render(<Live />);
    open(TEXT);
    search("accent");
    expect(rows().slice(0, 2)).toEqual(["Accent", "Accent muted"]);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Search colors" }), {
      key: "Enter",
    });
    expect(stored(live, "color")).toEqual({ $token: "color.accent" });
  });
});

describe("Recent, with the site's colours", () => {
  it("holds three site colours applied, newest first, and applies one connected", () => {
    const store = memory();
    const live = mountLive({ store });
    for (const name of ["Brand", "Paper", "Ink"]) {
      open(BACKGROUND);
      fireEvent.click(within(list()).getByRole("option", { name }));
    }
    open(TEXT);
    const recent = screen.getByRole("group", { name: "Recent" });
    expect(
      within(recent)
        .getAllByRole("button")
        .map(swatch => swatch.getAttribute("aria-label"))
    ).toEqual(["Ink", "Paper", "Brand"]);
    fireEvent.click(within(recent).getByRole("button", { name: "Paper" }));
    // The site colour itself, not the white it gives today.
    expect(stored(live, "color")).toEqual({ $token: "color.paper" });
  });

  it("leaves out a site colour the site no longer has", () => {
    mountLive({ store: memory('["variable:color.gone","#ff0000"]') });
    open(TEXT);
    const recent = screen.getByRole("group", { name: "Recent" });
    expect(
      within(recent)
        .getAllByRole("button")
        .map(swatch => swatch.getAttribute("aria-label"))
    ).toEqual(["#ff0000"]);
  });
});

/** A value the list may be handed, for the type check of `onChoose`. */
export type Chosen = StyleValue | null;
