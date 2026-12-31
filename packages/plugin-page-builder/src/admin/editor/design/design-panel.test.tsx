// @vitest-environment jsdom
/**
 * The Design panel's tabs, from the view the shell keeps.
 *
 * What these pin is that the tab on screen is the one the shell remembers,
 * that a stored view this panel no longer names still opens a tab, that
 * choosing a tab goes back to the shell to be remembered, and that only the
 * open tab's content is mounted — each tab reads the site's style, and a
 * hidden one has no reason to.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as React from "react";
import * as ReactDOM from "react-dom";

import {
  blockStyleFoldId,
  DESIGN_SYSTEM_RIGHT_WORDS,
  FontChoicesContext,
} from "@nextlyhq/builder/shell";

import { DesignHeldForRoleContext } from "../editor-rights";

import {
  DesignFonts,
  DesignGroup,
  DesignPanel,
  DesignReveal,
  FONTS_SCREEN_VIEW,
  ReportStylesMatches,
  designViewOf,
  useDesignBrowse,
  useDesignHeaderSlot,
} from "./design-panel";

import { StyleRevisionContext } from "./site-style-history";

afterEach(cleanup);

function renderPanel(current: string | null, choose = vi.fn()) {
  const mounted: string[] = [];
  const tab = (name: string) => () => {
    mounted.push(name);
    return <p>{name} content</p>;
  };
  render(
    <DesignPanel
      view={{ current, choose }}
      tabs={{
        colours: tab("colours"),
        type: tab("type"),
        spacing: tab("spacing"),
        styles: tab("styles"),
      }}
    />
  );
  return { mounted, choose };
}

describe("DesignPanel", () => {
  it("opens on the tab the shell remembers, and mounts only that one", () => {
    const { mounted } = renderPanel("type");

    expect(
      screen.getByRole("tab", { name: "Text" }).getAttribute("aria-selected")
    ).toBe("true");
    expect(screen.getByText("type content")).toBeTruthy();
    expect(mounted).toEqual(["type"]);
  });

  it("opens on Colours when no tab, or one it does not name, is stored", () => {
    expect(designViewOf(null)).toBe("colours");
    expect(designViewOf("history")).toBe("colours");
    // A name an earlier panel stored is one it does not name: there is no
    // table of old names.
    expect(designViewOf("variables")).toBe("colours");
    expect(designViewOf("classes")).toBe("colours");
    expect(designViewOf("fonts")).toBe("colours");
    renderPanel("history");
    expect(screen.getByText("colours content")).toBeTruthy();
  });

  it("hands a chosen tab to the shell to remember", () => {
    const { choose } = renderPanel("colours");

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Styles" }), {
      button: 0,
    });

    expect(choose).toHaveBeenCalledWith("styles");
  });
});

describe("a style change undone behind the open tab", () => {
  it("mounts the tab afresh, so it reads the section again", () => {
    // The tab holds its own copy while open; one kept across an undo would
    // write the undone value back on its next edit.
    function Studio(): React.JSX.Element {
      const [draft, setDraft] = React.useState("stored");
      return (
        <button type="button" onClick={() => setDraft("edited")}>
          {draft}
        </button>
      );
    }
    const panel = (revision: number, settling = false) => (
      <StyleRevisionContext.Provider value={{ revision, settling }}>
        <DesignPanel
          view={{ current: "colours", choose: vi.fn() }}
          tabs={{
            colours: () => <Studio />,
            type: () => null,
            spacing: () => null,
            styles: () => null,
          }}
        />
      </StyleRevisionContext.Provider>
    );
    const { rerender } = render(panel(0));
    fireEvent.click(screen.getByRole("button", { name: "stored" }));
    expect(screen.getByRole("button", { name: "edited" })).toBeTruthy();

    rerender(panel(0));
    expect(screen.getByRole("button", { name: "edited" })).toBeTruthy();

    rerender(panel(1));
    expect(screen.getByRole("button", { name: "stored" })).toBeTruthy();
  });

  it("mounts the frame afresh too, while keeping it across a change of tab", () => {
    // The frame holds the variables an author is editing, for every tab.
    function Frame({ children }: { children: React.ReactNode }) {
      const [draft, setDraft] = React.useState("stored");
      return (
        <>
          <button type="button" onClick={() => setDraft("edited")}>
            {draft}
          </button>
          {children}
        </>
      );
    }
    const panel = (revision: number, current: string) => (
      <StyleRevisionContext.Provider value={{ revision, settling: false }}>
        <DesignPanel
          view={{ current, choose: vi.fn() }}
          frame={tabs => <Frame>{tabs}</Frame>}
          tabs={{
            colours: () => <p>colours content</p>,
            type: () => <p>type content</p>,
            spacing: () => null,
            styles: () => null,
          }}
        />
      </StyleRevisionContext.Provider>
    );
    const { rerender } = render(panel(0, "colours"));
    fireEvent.click(screen.getByRole("button", { name: "stored" }));
    rerender(panel(0, "type"));
    expect(screen.getByText("type content")).toBeTruthy();
    expect(screen.getByRole("button", { name: "edited" })).toBeTruthy();

    rerender(panel(1, "type"));
    expect(screen.getByRole("button", { name: "stored" })).toBeTruthy();
  });

  it("holds the header's controls inert while a replay settles, as it holds the tab", () => {
    const panel = (settling: boolean) => (
      <StyleRevisionContext.Provider value={{ revision: 0, settling }}>
        <DesignPanel
          view={{ current: "type", choose: vi.fn() }}
          tabs={{
            colours: () => null,
            type: () => null,
            spacing: () => null,
            styles: () => null,
          }}
        />
      </StyleRevisionContext.Provider>
    );
    const { container, rerender } = render(panel(true));
    const actions = () =>
      container.querySelector(".nx-pb-design__actions") as HTMLElement;
    expect(actions().hasAttribute("inert")).toBe(true);
    rerender(panel(false));
    expect(actions().hasAttribute("inert")).toBe(false);
  });

  it("holds the tab inert while a replay settles, so nothing is edited against the old value", () => {
    const panel = (settling: boolean) => (
      <StyleRevisionContext.Provider value={{ revision: 0, settling }}>
        <DesignPanel
          view={{ current: "colours", choose: vi.fn() }}
          tabs={{
            colours: () => <button type="button">a control</button>,
            type: () => null,
            spacing: () => null,
            styles: () => null,
          }}
        />
      </StyleRevisionContext.Provider>
    );
    const { rerender } = render(panel(true));
    const holder = screen.getByText("a control").closest("[aria-busy]");
    expect(holder?.hasAttribute("inert")).toBe(true);
    rerender(panel(false));
    expect(screen.getByText("a control").closest("[inert]")).toBeNull();
  });
});

describe("the panel's header", () => {
  it("says under the title why the panel is read-only for the person's role, and nothing for anyone else", () => {
    const tabs = {
      colours: () => null,
      type: () => null,
      spacing: () => null,
      styles: () => null,
    };
    const { unmount } = render(
      <DesignHeldForRoleContext.Provider value={DESIGN_SYSTEM_RIGHT_WORDS}>
        <DesignPanel
          view={{ current: "colours", choose: vi.fn() }}
          tabs={tabs}
        />
      </DesignHeldForRoleContext.Provider>
    );
    expect(screen.getByText(DESIGN_SYSTEM_RIGHT_WORDS)).toBeTruthy();
    unmount();
    render(
      <DesignPanel view={{ current: "colours", choose: vi.fn() }} tabs={tabs} />
    );
    expect(screen.queryByText(DESIGN_SYSTEM_RIGHT_WORDS)).toBeNull();
  });

  it("is titled Design, above the tabs Colors, Text, Spacing and Styles", () => {
    renderPanel("colours");
    const heading = screen.getByRole("heading", { name: "Design" });
    const tabs = screen.getAllByRole("tab").map(tab => tab.textContent);
    expect(tabs).toEqual(["Colors", "Text", "Spacing", "Styles"]);
    expect(
      heading.compareDocumentPosition(screen.getByRole("tablist")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("gives the open tab a place in the header for its own controls", async () => {
    function Controls(): React.JSX.Element | null {
      const slot = useDesignHeaderSlot();
      return slot === null
        ? null
        : ReactDOM.createPortal(
            <button type="button">Tab control</button>,
            slot
          );
    }
    render(
      <DesignPanel
        view={{ current: "colours", choose: vi.fn() }}
        tabs={{
          colours: () => <Controls />,
          type: () => null,
          spacing: () => null,
          styles: () => null,
        }}
      />
    );
    const control = await screen.findByRole("button", { name: "Tab control" });
    const header = screen.getByRole("heading", {
      name: "Design",
    }).parentElement;
    expect(header?.contains(control)).toBe(true);
  });
});

describe("the Design panel's search and folds", () => {
  /** A store as the author's preferences keep it, in memory. */
  function memoryStore(): {
    read: () => string | null;
    write: (v: string) => void;
    held: () => string | null;
  } {
    let value: string | null = null;
    return {
      read: () => value,
      write: next => {
        value = next;
      },
      held: () => value,
    };
  }

  /** One foldable group, drawn as a Design group is, with its rows. */
  function Group({
    id,
    rows,
  }: {
    id: string;
    rows: string;
  }): React.JSX.Element {
    const { search, folds } = useDesignBrowse();
    const folded = search.trim() === "" && folds?.folded.has(id) === true;
    return (
      <section data-group={id}>
        <button
          type="button"
          aria-expanded={!folded}
          onClick={() => folds?.onFold(id, !folded)}
        >
          {`${id} group`}
        </button>
        {folded ? null : <p>{rows}</p>}
      </section>
    );
  }

  /** A tab that reports a count per tab and lists two foldable groups. */
  function Reporting(): React.JSX.Element {
    const { search, reportMatches } = useDesignBrowse();
    React.useEffect(() => {
      const needle = search.trim();
      reportMatches({
        colours: needle === "" ? 0 : 3,
        type: needle === "" ? 0 : 1,
        spacing: 0,
      });
    }, [search, reportMatches]);
    return (
      <div>
        <Group id="brand" rows="brand rows" />
        <Group id="surfaces" rows="surface rows" />
      </div>
    );
  }

  function renderBrowsing(store = memoryStore(), current = "colours") {
    const tabs = {
      colours: () => <Reporting />,
      type: () => <Group id="type" rows="type rows" />,
      spacing: () => null,
      styles: () => null,
    };
    const view = render(
      <DesignPanel
        view={{ current, choose: vi.fn() }}
        tabs={tabs}
        foldStore={store}
      />
    );
    return { store, view, tabs };
  }

  const tabText = (name: string) =>
    screen.getByRole("tab", { name: new RegExp(`^${name}`) }).textContent;

  it("is one search across the tabs, with each tab's matches beside its name", () => {
    renderBrowsing();
    const search = screen.getByRole("searchbox", { name: "Search Design" });
    // No counts while nothing is searched.
    expect(tabText("Colors")).toBe("Colors");
    fireEvent.change(search, { target: { value: "brand" } });
    expect(tabText("Colors")).toBe("Colors, 3 matches");
    expect(tabText("Text")).toBe("Text, 1 match");
    expect(tabText("Spacing")).toBe("Spacing, 0 matches");
    // A tab that reports nothing shows no count.
    expect(tabText("Styles")).toBe("Styles");
    fireEvent.change(search, { target: { value: "" } });
    expect(tabText("Colors")).toBe("Colors");
  });

  it("says in each tab's search what that tab lists", () => {
    const placeholder = () =>
      screen
        .getByRole("searchbox", { name: "Search Design" })
        .getAttribute("placeholder");
    const expected = {
      colours: "Search colors",
      type: "Search text",
      spacing: "Search spacing",
      styles: "Search styles",
    } as const;
    for (const [tab, words] of Object.entries(expected)) {
      renderBrowsing(memoryStore(), tab);
      expect(placeholder(), tab).toBe(words);
      cleanup();
    }
  });

  it("opens only a tab's first group on a first visit", () => {
    renderBrowsing();
    expect(screen.getByText("brand rows")).toBeTruthy();
    expect(screen.queryByText("surface rows")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "surfaces group" })
        .getAttribute("aria-expanded")
    ).toBe("false");
  });

  it("opens a folded group while a search is on, and folds it again once cleared", () => {
    renderBrowsing();
    expect(screen.queryByText("surface rows")).toBeNull();
    const search = screen.getByRole("searchbox", { name: "Search Design" });
    fireEvent.change(search, { target: { value: "brand" } });
    expect(screen.getByText("surface rows")).toBeTruthy();
    fireEvent.change(search, { target: { value: "" } });
    expect(screen.queryByText("surface rows")).toBeNull();
    expect(screen.getByText("brand rows")).toBeTruthy();
  });

  it("keeps the groups the author opened, as many as they like, across a reload", () => {
    const { store, view } = renderBrowsing();
    fireEvent.click(screen.getByRole("button", { name: "surfaces group" }));
    expect(JSON.parse(store.held() ?? "null")).toEqual({
      colours: ["brand", "surfaces"],
    });
    view.unmount();
    // The same author's store, read again as a reload reads it.
    renderBrowsing(store);
    expect(screen.getByText("brand rows")).toBeTruthy();
    expect(screen.getByText("surface rows")).toBeTruthy();
    cleanup();
    // A fresh profile: nothing stored, the first group alone open.
    renderBrowsing();
    expect(screen.getByText("brand rows")).toBeTruthy();
    expect(screen.queryByText("surface rows")).toBeNull();
  });

  it("keeps the first group closed once the author closes it", () => {
    const { store, view } = renderBrowsing();
    fireEvent.click(screen.getByRole("button", { name: "brand group" }));
    expect(screen.queryByText("brand rows")).toBeNull();
    view.unmount();
    renderBrowsing(store);
    expect(screen.queryByText("brand rows")).toBeNull();
    expect(screen.queryByText("surface rows")).toBeNull();
  });

  it("keeps each tab's first visit its own", () => {
    const store = memoryStore();
    const { view } = renderBrowsing(store);
    fireEvent.click(screen.getByRole("button", { name: "brand group" }));
    view.unmount();
    // The Type tab, never changed, opens on its first group.
    renderBrowsing(store, "type");
    expect(screen.getByText("type rows")).toBeTruthy();
  });

  it("reads anything stored that is not a record of open groups as nothing, and shows the first visit", () => {
    for (const stored of [
      '["brand"]',
      "{not json",
      "null",
      "42",
      '"brand"',
      '{"colours":"brand"}',
    ]) {
      const store = memoryStore();
      store.write(stored);
      expect(() => renderBrowsing(store), stored).not.toThrow();
      expect(screen.getByText("brand rows"), stored).toBeTruthy();
      expect(screen.queryByText("surface rows"), stored).toBeNull();
      cleanup();
    }
  });

  it("keeps the tab's own first group open when a request from another tab opens a group there on a first visit", async () => {
    const store = memoryStore();
    const tabs = {
      colours: () => <Group id="brand" rows="brand rows" />,
      type: () => null,
      spacing: () => null,
      styles: () => (
        <>
          <Group id="buttons" rows="button styles" />
          <Group id="sections" rows="section styles" />
        </>
      ),
    };
    const panel = (
      current: string,
      request?: { view: "styles"; group: string; count: number }
    ) => (
      <DesignPanel
        view={{ current, choose: vi.fn() }}
        tabs={tabs}
        foldStore={store}
        {...(request === undefined ? {} : { revealRequest: request })}
      />
    );
    // jsdom draws no layout, so the reveal's scroll is answered here.
    window.Element.prototype.scrollIntoView ??= () => undefined;
    const { rerender } = render(panel("colours"));
    rerender(panel("styles", { view: "styles", group: "sections", count: 1 }));
    await waitFor(() =>
      expect(screen.getByText("section styles")).toBeTruthy()
    );
    expect(screen.getByText("button styles")).toBeTruthy();
    expect(JSON.parse(store.held() ?? "null")).toEqual({
      styles: ["buttons", "sections"],
    });
  });

  it("opens the tab's declared first group on a first visit, though a part drawn above it arrives late", async () => {
    /** Fonts, a part whose code arrives after the rest of the tab. */
    function LateFonts(): React.JSX.Element | null {
      const [arrived, setArrived] = React.useState(false);
      React.useEffect(() => {
        const timer = window.setTimeout(() => setArrived(true), 20);
        return () => window.clearTimeout(timer);
      }, []);
      return arrived ? <Group id="font-roles" rows="font rows" /> : null;
    }
    const tabs = {
      colours: () => null,
      type: () => (
        <>
          <LateFonts />
          <Group id="site-text" rows="site text rows" />
        </>
      ),
      spacing: () => null,
      styles: () => null,
    };
    render(
      <DesignPanel
        view={{ current: "type", choose: vi.fn() }}
        tabs={tabs}
        foldStore={memoryStore()}
        firstGroups={{ type: "font-roles" }}
      />
    );
    // Before Fonts arrives, the group drawn first is not the one a first
    // visit opens, so it is never shown open.
    expect(screen.queryByText("site text rows")).toBeNull();
    await screen.findByText("font rows");
    expect(screen.queryByText("site text rows")).toBeNull();
  });

  it("reads the author's folds when their store arrives after the panel opened, and builds on them", () => {
    const tabs = {
      colours: () => <Reporting />,
      type: () => null,
      spacing: () => null,
      styles: () => null,
    };
    const view = { current: "colours", choose: vi.fn() };
    const { rerender } = render(<DesignPanel view={view} tabs={tabs} />);
    expect(screen.getByText("brand rows")).toBeTruthy();
    // The author becomes known: their store holds the groups they opened,
    // and the first one, which they folded.
    const store = memoryStore();
    store.write(
      JSON.stringify({
        colours: ["surfaces"],
        type: ["fonts"],
        "~folded": { colours: ["brand"] },
      })
    );
    rerender(<DesignPanel view={view} tabs={tabs} foldStore={store} />);
    expect(screen.queryByText("brand rows")).toBeNull();
    expect(screen.getByText("surface rows")).toBeTruthy();
    // A toggle keeps what the store already held.
    fireEvent.click(screen.getByRole("button", { name: "brand group" }));
    expect(JSON.parse(store.held() ?? "null")).toEqual({
      colours: ["surfaces", "brand"],
      type: ["fonts"],
    });
  });

  it("counts the Styles tab's matches beside its name, whichever tab is open", () => {
    const library = [
      {
        id: "c-card",
        slug: "card",
        label: "Card",
        orderIndex: 0,
        styles: {},
      },
    ];
    render(
      <DesignPanel
        view={{ current: "colours", choose: vi.fn() }}
        tabs={{
          colours: () => <p>colour rows</p>,
          type: () => null,
          spacing: () => null,
          styles: () => null,
        }}
        frame={tabs => (
          <>
            <ReportStylesMatches
              library={library}
              suppliedClassIds={undefined}
              styleContext={undefined}
            />
            {tabs}
          </>
        )}
      />
    );
    fireEvent.change(screen.getByRole("searchbox", { name: "Search Design" }), {
      target: { value: "card" },
    });
    expect(tabText("Styles")).toBe("Styles, 1 match");
  });
});

describe("Manage fonts… from a Font control in Design", () => {
  /** What a Font control's footer does: the way to the site's fonts. */
  function ManageFonts(): React.JSX.Element {
    const fonts = React.useContext(FontChoicesContext);
    return (
      <button type="button" onClick={() => fonts?.onManageFonts?.()}>
        Manage fonts…
      </button>
    );
  }

  /** The Design panel with a Font control in its Type tab, and the screen. */
  function renderFonts(current: string): {
    choose: ReturnType<typeof vi.fn>;
    rerender: (current: string) => void;
  } {
    const choose = vi.fn();
    const panel = (view: string): React.JSX.Element => (
      <DesignPanel
        view={{ current: view, choose }}
        frame={designTabs => (
          <DesignFonts
            faces={[]}
            fromCode={[]}
            onManageFonts={() => choose(FONTS_SCREEN_VIEW)}
          >
            {designTabs}
          </DesignFonts>
        )}
        fonts={close => (
          <section aria-label="Fonts">
            <ManageFontsInScreen />
            <button type="button" onClick={close}>
              Back to Design
            </button>
          </section>
        )}
        tabs={{
          colours: () => null,
          type: () => (
            <>
              <p>type rows</p>
              <ManageFonts />
              <button type="button" data-fonts-manage="">
                Manage fonts from Type
              </button>
            </>
          ),
          spacing: () => null,
          styles: () => null,
        }}
      />
    );
    const view = render(panel(current));
    return { choose, rerender: next => view.rerender(panel(next)) };
  }

  /** Reads the frame's font choices from inside the screen. */
  function ManageFontsInScreen(): React.JSX.Element {
    const fonts = React.useContext(FontChoicesContext);
    return <p>{fonts === null ? "no fonts" : "the site's fonts"}</p>;
  }

  it("opens the Fonts screen in the panel's place", () => {
    const { choose, rerender } = renderFonts("type");
    fireEvent.click(screen.getByRole("button", { name: "Manage fonts…" }));
    expect(choose).toHaveBeenCalledWith(FONTS_SCREEN_VIEW);
    rerender(FONTS_SCREEN_VIEW);
    expect(screen.getByRole("region", { name: "Fonts" })).toBeTruthy();
    // Over the tabs: none of Design's own controls are left beside it.
    expect(screen.queryByRole("tab", { name: "Text" })).toBeNull();
    expect(screen.queryByText("type rows")).toBeNull();
  });

  it("draws the screen inside the panel's frame, so it reads what the tabs read", () => {
    renderFonts(FONTS_SCREEN_VIEW);
    expect(screen.getByText("the site's fonts")).toBeTruthy();
  });

  it("goes back to the Type tab it opened from", () => {
    const { choose } = renderFonts(FONTS_SCREEN_VIEW);
    fireEvent.click(screen.getByRole("button", { name: "Back to Design" }));
    expect(choose).toHaveBeenCalledWith("type");
  });

  it('hands focus back to Type\'s "Manage fonts…" once the tab is drawn again', async () => {
    const { rerender } = renderFonts(FONTS_SCREEN_VIEW);
    fireEvent.click(screen.getByRole("button", { name: "Back to Design" }));
    rerender("type");
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-fonts-manage")).toBe("")
    );
  });

  it("hands focus to the Type tab when its Manage fonts… is still not drawn", async () => {
    // The part of Type holding the link has not arrived (its code is slow,
    // or failed): focus lands on the tab, not on the gone Back control.
    const choose = vi.fn();
    const panel = (view: string): React.JSX.Element => (
      <DesignPanel
        view={{ current: view, choose }}
        fonts={close => (
          <button type="button" onClick={close}>
            Back to Design
          </button>
        )}
        tabs={{
          colours: () => null,
          type: () => <p>type rows, no link yet</p>,
          spacing: () => null,
          styles: () => null,
        }}
      />
    );
    const view = render(panel(FONTS_SCREEN_VIEW));
    fireEvent.click(screen.getByRole("button", { name: "Back to Design" }));
    view.rerender(panel("type"));
    await waitFor(
      () =>
        expect(document.activeElement).toBe(
          screen.getByRole("tab", { name: "Text" })
        ),
      { timeout: 4000 }
    );
  });

  it("goes back to Type with focus on the Body or Headings picker it is sent to", async () => {
    // A font's "Headings font" link: back to Type, onto that role's picker.
    const choose = vi.fn();
    const panel = (view: string): React.JSX.Element => (
      <DesignPanel
        view={{ current: view, choose }}
        fonts={close => (
          <button
            type="button"
            onClick={() => close('[data-font-role="heading"]')}
          >
            Headings font
          </button>
        )}
        tabs={{
          colours: () => null,
          type: () => (
            <>
              <button type="button" data-font-role="body">
                Body picker
              </button>
              <button type="button" data-font-role="heading">
                Headings picker
              </button>
              <button type="button" data-fonts-manage="">
                Manage fonts…
              </button>
            </>
          ),
          spacing: () => null,
          styles: () => null,
        }}
      />
    );
    const view = render(panel(FONTS_SCREEN_VIEW));
    fireEvent.click(screen.getByRole("button", { name: "Headings font" }));
    expect(choose).toHaveBeenCalledWith("type");
    view.rerender(panel("type"));
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("Headings picker")
    );
  });

  it("puts a Design search away when the screen sends the author to a variable", () => {
    // The screen's "Edit this variable": back to Type, onto the fonts group.
    // A search kept from before the screen opened would hide that group.
    const choose = vi.fn();
    const panel = (view: string): React.JSX.Element => (
      <DesignPanel
        view={{ current: view, choose }}
        fonts={() => (
          <DesignReveal>
            {reveal => (
              <button type="button" onClick={() => reveal("fonts")}>
                Edit this variable
              </button>
            )}
          </DesignReveal>
        )}
        tabs={{
          colours: () => null,
          type: () => <p>type rows</p>,
          spacing: () => null,
          styles: () => null,
        }}
      />
    );
    const view = render(panel("type"));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search Design" }), {
      target: { value: "hero" },
    });
    view.rerender(panel(FONTS_SCREEN_VIEW));
    fireEvent.click(screen.getByRole("button", { name: "Edit this variable" }));
    view.rerender(panel("type"));
    expect(
      (
        screen.getByRole("searchbox", {
          name: "Search Design",
        }) as HTMLInputElement
      ).value
    ).toBe("");
  });

  it('is named apart from every tab, and an older stored "fonts" tab still opens Colours', () => {
    expect(DESIGN_TABS_NAMES).not.toContain(FONTS_SCREEN_VIEW);
    expect(designViewOf("fonts")).toBe("colours");
  });
});

/** The four tabs' names, which the screen's view must not be one of. */
const DESIGN_TABS_NAMES = ["colours", "type", "spacing", "styles"];

describe("a group asked for from outside the panel", () => {
  // The block panel's "Edit block styles" asks for one block type's styles:
  // the Styles tab, the type's group opened, brought to the top and focused.
  const GROUP = blockStyleFoldId("core/section");

  /** The type's group, drawn only once the tab's read has landed. */
  function LateGroup(): React.JSX.Element | null {
    const [drawn, setDrawn] = React.useState(false);
    React.useEffect(() => {
      const timer = window.setTimeout(() => setDrawn(true), 120);
      return () => window.clearTimeout(timer);
    }, []);
    return drawn ? (
      <DesignGroup id={GROUP} heading="Section" count={2}>
        <p>section styles</p>
      </DesignGroup>
    ) : null;
  }

  function renderAsked(
    current: string,
    request: { view: "styles"; group: string; count: number } | undefined,
    onRevealed = vi.fn()
  ) {
    // Folded by the author earlier: the tab kept with nothing open.
    let folded = JSON.stringify({ styles: [] });
    const store = {
      read: () => folded,
      write: (next: string) => {
        folded = next;
      },
    };
    const panel = (next: typeof request, view = current): React.JSX.Element => (
      <DesignPanel
        view={{ current: view, choose: vi.fn() }}
        foldStore={store}
        {...(next === undefined ? {} : { revealRequest: next })}
        onRevealed={onRevealed}
        tabs={{
          colours: () => null,
          type: () => null,
          spacing: () => null,
          styles: () => <LateGroup />,
        }}
      />
    );
    const view = render(panel(request));
    return { onRevealed, rerender: view.rerender, panel };
  }

  /** scrollIntoView, which jsdom lacks, recorded with where it aligned. */
  function recordScrolls(): {
    scrolled: { element: Element; block: unknown }[];
    restore: () => void;
  } {
    const scrolled: { element: Element; block: unknown }[] = [];
    if (!("scrollIntoView" in window.Element.prototype)) {
      Object.defineProperty(window.Element.prototype, "scrollIntoView", {
        configurable: true,
        writable: true,
        value: () => undefined,
      });
    }
    const spy = vi
      .spyOn(window.Element.prototype, "scrollIntoView")
      .mockImplementation(function (
        this: Element,
        options?: boolean | ScrollIntoViewOptions
      ) {
        scrolled.push({
          element: this,
          block: typeof options === "object" ? options.block : undefined,
        });
      });
    return { scrolled, restore: () => spy.mockRestore() };
  }

  it("opens the type's folded group once it is drawn, at the top, focused", async () => {
    const { scrolled, restore } = recordScrolls();
    try {
      const { onRevealed } = renderAsked("styles", {
        view: "styles",
        group: GROUP,
        count: 1,
      });
      await waitFor(() =>
        expect(screen.getByText("section styles")).toBeTruthy()
      );
      await waitFor(() =>
        expect(
          scrolled.some(
            each =>
              each.element.getAttribute("data-group") === GROUP &&
              each.block === "start"
          )
        ).toBe(true)
      );
      expect(document.activeElement?.textContent).toMatch(/^Section/);
      expect(onRevealed).toHaveBeenCalledWith(1);
    } finally {
      restore();
    }
  });

  it("keeps a group's heading in view when the author folds it from far down its rows", async () => {
    // The heading is held at the top while the rows scroll under it: folded
    // there, the rows go and the heading is above what the tab then shows.
    const { scrolled, restore } = recordScrolls();
    try {
      renderAsked("styles", undefined);
      // The tab's first group, which its record never named: open.
      expect(await screen.findByText("section styles")).toBeTruthy();
      const toggle = (): HTMLElement =>
        screen.getByRole("button", { name: /^Section/ });
      fireEvent.click(toggle());
      expect(screen.queryByText("section styles")).toBeNull();
      const seen = () =>
        scrolled.map(each => [
          each.element.getAttribute("data-group"),
          each.block,
        ]);
      await waitFor(() => expect(seen()).toEqual([[GROUP, "nearest"]]));
      // Opening it moves nothing: its heading is where the author pressed.
      fireEvent.click(toggle());
      expect(screen.getByText("section styles")).toBeTruthy();
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(seen()).toEqual([[GROUP, "nearest"]]);
    } finally {
      restore();
    }
  });

  it("puts a Design search away, which would hide the group", async () => {
    const { rerender, panel, onRevealed } = renderAsked("styles", undefined);
    const search = screen.getByRole("searchbox", { name: "Search Design" });
    fireEvent.change(search, { target: { value: "hero" } });
    rerender(panel({ view: "styles", group: GROUP, count: 1 }));
    expect((search as HTMLInputElement).value).toBe("");
    await waitFor(() =>
      expect(screen.getByText("section styles")).toBeTruthy()
    );
    expect(onRevealed).toHaveBeenCalledTimes(1);
  });

  it("waits for its tab, and answers each request once", () => {
    const request = { view: "styles" as const, group: GROUP, count: 1 };
    const { rerender, panel, onRevealed } = renderAsked("colours", request);
    // Another tab open: nothing answered yet.
    expect(onRevealed).not.toHaveBeenCalled();
    rerender(panel(request, "styles"));
    expect(onRevealed).toHaveBeenCalledTimes(1);
    // The same request drawn again is not a second one.
    rerender(panel({ ...request }, "styles"));
    expect(onRevealed).toHaveBeenCalledTimes(1);
    rerender(panel({ ...request, count: 2 }, "styles"));
    expect(onRevealed).toHaveBeenLastCalledWith(2);
  });
});
