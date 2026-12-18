// @vitest-environment jsdom
/**
 * A Menu's Links in Content › Links: its rows, every row action by pointer
 * and by keyboard, dragging and keyboard reordering, a label typed and
 * cleared, "Add its sub-pages", and what a row says of a page that is gone
 * or not published.
 *
 * Drawn over a host whose `onCommit` keeps the list it is written, as the
 * block's write path does, so each assertion reads the list as stored.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  HoveredBlockProvider,
  useMenuShownHolders,
  type MenuShown,
} from "../../canvas/hovered-block";
import { OPEN_ITEM_EVENT } from "../asked-setting";
import { MenuPanelContext } from "./menu-phone-control";
import type { EditableProp } from "../inspector";

import type {
  ContentServices,
  SitePage,
  SitePagesQuery,
} from "./content-services";
import { MENU_LINKS_WORDS, MenuLinksControl } from "./menu-links-control";
import { linksOf } from "./menu-link-edits";

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => undefined;
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

afterEach(() => {
  cleanup();
});

/** The site's pages, as the host answers them. */
const SITE: SitePage[] = [
  {
    collection: "pages",
    id: "home",
    title: "Home",
    path: "/",
    published: true,
  },
  {
    collection: "pages",
    id: "about",
    title: "About",
    path: "/about",
    published: true,
  },
  {
    collection: "pages",
    id: "services",
    title: "Services",
    path: "/services",
    published: true,
  },
  {
    collection: "pages",
    id: "repairs",
    title: "Repairs",
    path: "/services/repairs",
    published: true,
  },
  {
    collection: "pages",
    id: "parts",
    title: "Parts",
    path: "/services/parts",
    published: false,
  },
  {
    collection: "pages",
    id: "contact",
    title: "Contact",
    path: "/contact",
    published: true,
  },
];

/** A host answering from `site`, recording each question. */
function sitePages(site: SitePage[]) {
  const asked: SitePagesQuery[] = [];
  const findSitePages = vi.fn(async (query: SitePagesQuery) => {
    asked.push(query);
    if (query.refs !== undefined) {
      return {
        pages: site.filter(page =>
          query.refs?.some(
            ref => ref.collection === page.collection && ref.id === page.id
          )
        ),
      };
    }
    return { pages: site };
  });
  return { findSitePages, asked };
}

const LINKS_SCHEMA: EditableProp["schema"] = {
  label: "Links",
  type: "array",
  of: "object",
  display: "menu-links",
  item: {
    label: { label: "Label", type: "text" },
    href: { label: "Link", role: "content", type: "url" },
    entryCollection: { label: "Linked collection", type: "text" },
    entryId: { label: "Linked entry", type: "text" },
    target: {
      label: "Open in a new tab",
      type: "select",
      options: ["_self", "_blank"],
    },
    rel: { label: "Link relationship", type: "text", group: "advanced" },
    children: { label: "Sub-links", type: "array", of: "object" },
  },
};

const page = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  entryCollection: "pages",
  entryId: id,
  ...extra,
});

/** A picked page with a typed label, named by it where no title is read. */
const named = (id: string) => page(id, { label: id });

/** The control over a stored list it keeps, as the block would. */
function Host({
  initial,
  services,
  onWrite,
}: {
  initial: unknown[];
  services?: ContentServices;
  onWrite?: (next: unknown) => void;
}): React.JSX.Element {
  const [value, setValue] = React.useState<unknown>(initial);
  return (
    <MenuLinksControl
      id="links"
      prop={{
        name: "links",
        schema: LINKS_SCHEMA,
        value,
        supported: true,
        options: [],
        offered: true,
        readOnly: false,
      }}
      disabled={false}
      services={services}
      onCommit={(_, next) => {
        onWrite?.(next);
        setValue(next);
        return undefined;
      }}
    />
  );
}

/** What is stored, each link as its id, a sub-link after a dot. */
function shapeOf(stored: unknown): string[] {
  return linksOf(stored).flatMap(link => [
    link.id,
    ...link.children.map(child => `.${child.id}`),
  ]);
}

/** Every write, in order. */
function writes() {
  const all: unknown[] = [];
  return { all, onWrite: (next: unknown) => void all.push(next) };
}

/** The row named `title`. */
function row(title: string): HTMLElement {
  const button = screen.getByRole("button", { name: `Move ${title}` });
  const element = button.closest("li");
  if (element === null) throw new Error(`no row for ${title}`);
  return element;
}

/** Opens a row's ⋯ menu from the keyboard, as Radix menus open in jsdom. */
async function openMenu(title: string): Promise<HTMLElement> {
  fireEvent.keyDown(
    screen.getByRole("button", { name: `More actions for ${title}` }),
    { key: "Enter" }
  );
  return screen.findByRole("menu");
}

/** The menu's item names, in order. */
function itemNames(menu: HTMLElement): string[] {
  return within(menu)
    .getAllByRole("menuitem")
    .map(item => item.textContent ?? "");
}

describe("the rows", () => {
  it("names a picked page's row by its page's title, and a typed link's by its label or address", async () => {
    const { findSitePages } = sitePages(SITE);
    render(
      <Host
        initial={[page("about"), { id: "x", href: "https://example.com" }]}
        services={{ findSitePages }}
      />
    );
    expect(
      await screen.findByRole("button", { name: "Move About" })
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Move https://example.com" })
    ).toBeTruthy();
  });

  it("gives a typed link's address, cut short where it is long, as its tooltip", () => {
    const href = "https://www.example.com/parts-and-service/financing-options";
    render(<Host initial={[{ id: "x", label: "Financing", href }]} />);
    const type = row("Financing").querySelector(".nx-form-fields__type");
    expect(type?.textContent).toBe(href);
    expect(type?.getAttribute("title")).toBe(href);
  });

  it("reads where every picked page stands in one read, never one per page", async () => {
    const { findSitePages, asked } = sitePages(SITE);
    render(
      <Host
        initial={[
          page("about"),
          { ...page("services"), children: [page("repairs"), page("parts")] },
        ]}
        services={{ findSitePages }}
      />
    );
    await screen.findByRole("button", { name: "Move Repairs" });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.refs).toHaveLength(4);
  });

  it("reads a menu over the cap in chunks of it", async () => {
    const many = Array.from({ length: 45 }, (_, at) => ({
      collection: "pages",
      id: `p${String(at)}`,
      title: `Page ${String(at)}`,
      path: `/p${String(at)}`,
      published: true,
    }));
    const { findSitePages, asked } = sitePages(many);
    render(
      <Host
        initial={many.map(each => page(each.id))}
        services={{ findSitePages }}
      />
    );
    await screen.findByRole("button", { name: "Move Page 44" });
    expect(asked.map(query => query.refs?.length)).toEqual([20, 20, 5]);
  });

  it("says a page that is gone is not found, and one not published is hidden on the site", async () => {
    const { findSitePages } = sitePages(SITE);
    render(
      <Host
        initial={[
          { ...page("services"), children: [page("parts")] },
          page("deleted", { label: "Old page" }),
        ]}
        services={{ findSitePages }}
      />
    );
    const gone = row("Old page");
    expect(await within(gone).findByText(/Page not found/)).toBeTruthy();
    expect(
      within(gone).getByRole("button", { name: "Pick another page" })
    ).toBeTruthy();
    expect(
      within(row("Parts")).getByText("Not published · hidden on the site")
    ).toBeTruthy();
    // A page that stands is said nothing of.
    expect(
      row("Services").querySelector(":scope > .nx-menu-links__standing")
    ).toBeNull();
  });

  it("says a link with no words is left out of the menu, and Write a label opens its row", async () => {
    const { findSitePages } = sitePages(SITE);
    render(
      <Host
        initial={[
          { id: "typed", href: "/contact" },
          page("about"),
          { id: "labelled", href: "/faq", label: "FAQ" },
        ]}
        services={{ findSitePages }}
      />
    );
    // The page's title stands in for an empty label: nothing to say there.
    await screen.findByRole("button", { name: "Move About" });
    expect(
      row("About").querySelector(":scope > .nx-menu-links__standing")
    ).toBeNull();
    expect(
      row("FAQ").querySelector(":scope > .nx-menu-links__standing")
    ).toBeNull();
    // A typed link with no label has nothing to be drawn with.
    const typed = row("/contact");
    expect(
      within(typed).getByText(/No label · left out of the menu on the site/)
    ).toBeTruthy();
    fireEvent.click(
      within(typed).getByRole("button", { name: "Write a label" })
    );
    const label = (await within(typed).findByLabelText(
      "Label"
    )) as HTMLInputElement;
    // Its note says what an empty label does here: no page title stands in.
    expect(
      within(typed).getByText(
        "Left empty, the link is left out of the menu on the site."
      )
    ).toBeTruthy();
    expect(label.placeholder).toBe("");
  });

  it("says a picked page with no title and no label is left out too, with the same note", async () => {
    const { findSitePages } = sitePages([
      ...SITE,
      {
        collection: "pages",
        id: "blank",
        title: "  ",
        path: "/blank",
        published: true,
      },
    ]);
    render(<Host initial={[page("blank")]} services={{ findSitePages }} />);
    expect(
      await screen.findByText(/No label · left out of the menu on the site/)
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Write a label" }));
    expect(
      await screen.findByText(
        "Left empty, the link is left out of the menu on the site."
      )
    ).toBeTruthy();
  });

  it("says a link with nowhere to go is left out of the menu, and Add a link opens its row", async () => {
    render(
      <Host
        initial={[
          { id: "nowhere", label: "Contact" },
          {
            id: "opener",
            label: "Services",
            children: [{ id: "shop", label: "Shop", href: "/shop" }],
          },
          {
            id: "empty-opener",
            label: "Parts",
            children: [{ id: "nowhere-child", label: "Engines" }],
          },
        ]}
      />
    );
    const nowhere = row("Contact");
    expect(
      within(nowhere).getByText(/No link · left out of the menu on the site/)
    ).toBeTruthy();
    // A top link with a sub-link drawn opens it by its label: it is drawn.
    expect(
      row("Services").querySelector(":scope > .nx-menu-links__standing")
    ).toBeNull();
    // One whose every sub-link is left out is left out with them.
    expect(
      within(row("Parts")).getAllByText(
        /No link · left out of the menu on the site/
      )
    ).toHaveLength(2);
    fireEvent.click(
      within(nowhere).getByRole("button", { name: "Add a link" })
    );
    expect(await within(nowhere).findByLabelText("Label")).toBeTruthy();
  });

  it("says nothing of a top link whose sub-link stands in by its typed address for a page that's gone", async () => {
    const { findSitePages } = sitePages(SITE);
    render(
      <Host
        initial={[
          {
            id: "opener",
            label: "Services",
            children: [page("deleted", { label: "Repairs", href: "/repairs" })],
          },
        ]}
        services={{ findSitePages }}
      />
    );
    // The sub-link's own row says its page is gone, once read.
    expect(
      await within(row("Repairs")).findByText(/Page not found/)
    ).toBeTruthy();
    // Its typed address is drawn in the page's place, so the dropdown is.
    expect(
      row("Services").querySelector(":scope > .nx-menu-links__standing")
    ).toBeNull();
  });

  it("says nothing of a picked page's label until the page is read", async () => {
    const findSitePages = vi.fn(
      () => new Promise<{ pages: SitePage[] }>(() => undefined)
    );
    render(<Host initial={[page("about")]} services={{ findSitePages }} />);
    await waitFor(() => expect(findSitePages).toHaveBeenCalled());
    expect(screen.queryByText(/No label/)).toBeNull();
  });

  it("says nothing of where pages stand when they couldn't be read", async () => {
    const findSitePages = vi.fn(async () => {
      throw new Error("down");
    });
    render(
      <Host
        initial={[page("deleted", { label: "Old page" })]}
        services={{ findSitePages }}
      />
    );
    await waitFor(() => expect(findSitePages).toHaveBeenCalled());
    expect(screen.queryByText(/Page not found/)).toBeNull();
  });
});

describe("each row's ⋯ menu", () => {
  it("offers Edit, Add sub-link, Move into dropdown above, Duplicate and Remove on a top link", async () => {
    render(<Host initial={[named("home"), named("about")]} />);
    const menu = await openMenu("about");
    expect(itemNames(menu)).toEqual([
      "Edit",
      "Add sub-link",
      "Move into dropdown above",
      "Duplicate",
      "Remove",
    ]);
  });

  it("offers no second level on a sub-link, and the first link nothing to move into", async () => {
    render(
      <Host initial={[{ ...named("home"), children: [named("about")] }]} />
    );
    expect(itemNames(await openMenu("home"))).toEqual([
      "Edit",
      "Add sub-link",
      "Duplicate",
      "Remove",
    ]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(itemNames(await openMenu("about"))).toEqual([
      "Edit",
      "Move out of dropdown",
      "Duplicate",
      "Remove",
    ]);
  });

  it("Edit opens the row's Label and Link", async () => {
    render(<Host initial={[named("home")]} />);
    const menu = await openMenu("home");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Edit" }));
    expect(await screen.findByLabelText("Label")).toBeTruthy();
  });

  it("Move into dropdown above makes the link the last sub-link of the one above, in one write", async () => {
    const log = writes();
    render(
      <Host initial={[named("home"), named("about")]} onWrite={log.onWrite} />
    );
    const menu = await openMenu("about");
    fireEvent.click(
      within(menu).getByRole("menuitem", { name: "Move into dropdown above" })
    );
    expect(log.all).toHaveLength(1);
    expect(shapeOf(log.all[0])).toEqual(["home", ".about"]);
  });

  it("Duplicate puts a copy right after, and Remove takes the link away, each in one write", async () => {
    const log = writes();
    render(
      <Host initial={[named("home"), named("about")]} onWrite={log.onWrite} />
    );
    fireEvent.click(
      within(await openMenu("home")).getByRole("menuitem", {
        name: "Duplicate",
      })
    );
    expect(log.all).toHaveLength(1);
    const [first, copy, last] = linksOf(log.all[0]);
    expect([first?.id, last?.id]).toEqual(["home", "about"]);
    expect(copy?.entryId).toBe("home");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.click(
      within(await openMenu("about")).getByRole("menuitem", { name: "Remove" })
    );
    expect(log.all).toHaveLength(2);
    expect(shapeOf(log.all[1])).toEqual(["home", copy?.id]);
  });

  it("Move out of dropdown puts a sub-link back after its top link", async () => {
    const log = writes();
    render(
      <Host
        initial={[{ ...named("home"), children: [named("about")] }]}
        onWrite={log.onWrite}
      />
    );
    fireEvent.click(
      within(await openMenu("about")).getByRole("menuitem", {
        name: "Move out of dropdown",
      })
    );
    expect(shapeOf(log.all[0])).toEqual(["home", "about"]);
  });

  it.each([
    ["Edit", ["home", "about"]],
    ["Move into dropdown above", ["home", ".about"]],
    ["Duplicate", ["home", "about", "copy"]],
    ["Remove", ["home"]],
  ] as const)(
    "chooses %s from the keyboard alone: the ⋯ opened with Enter, the item taken with Enter",
    async (item, shape) => {
      const log = writes();
      render(
        <Host initial={[named("home"), named("about")]} onWrite={log.onWrite} />
      );
      const menu = await openMenu("about");
      const choice = within(menu).getByRole("menuitem", { name: item });
      choice.focus();
      fireEvent.keyDown(choice, { key: "Enter" });
      if (item === "Edit") {
        expect(await screen.findByLabelText("Label")).toBeTruthy();
        expect(log.all).toHaveLength(0);
        return;
      }
      await waitFor(() => expect(log.all).toHaveLength(1));
      const stored = shapeOf(log.all[0]);
      // A duplicate's id is new; its place is what is checked.
      expect(
        stored.map(id => (shape.includes(id as never) ? id : "copy"))
      ).toEqual(shape);
    }
  );

  it("chooses Add sub-link from the keyboard, and the picker it opens adds one", async () => {
    const log = writes();
    render(<Host initial={[named("home")]} onWrite={log.onWrite} />);
    const menu = await openMenu("home");
    const choice = within(menu).getByRole("menuitem", { name: "Add sub-link" });
    choice.focus();
    fireEvent.keyDown(choice, { key: "Enter" });
    const search = await screen.findByRole("combobox");
    fireEvent.change(search, { target: { value: "https://example.com/x" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(linksOf(log.all[0])[0]?.children[0]?.href).toBe(
      "https://example.com/x"
    );
  });

  it("chooses Move out of dropdown from the keyboard", async () => {
    const log = writes();
    render(
      <Host
        initial={[{ ...named("home"), children: [named("about")] }]}
        onWrite={log.onWrite}
      />
    );
    const menu = await openMenu("about");
    const choice = within(menu).getByRole("menuitem", {
      name: "Move out of dropdown",
    });
    choice.focus();
    fireEvent.keyDown(choice, { key: "Enter" });
    await waitFor(() => expect(log.all).toHaveLength(1));
    expect(shapeOf(log.all[0])).toEqual(["home", "about"]);
  });

  it("faded at rest by the panel's one row-action rule, which its row's head is named in", () => {
    render(<Host initial={[named("home")]} />);
    const more = screen.getByRole("button", { name: "More actions for home" });
    expect(more.classList.contains("nx-vars__more")).toBe(true);
    expect(more.closest(".nx-menu-links__head")).not.toBeNull();
  });
});

describe("reordering", () => {
  it("moves a link with the arrow keys on its handle, and says where it went", () => {
    const log = writes();
    render(
      <Host
        initial={[named("home"), named("about"), named("contact")]}
        onWrite={log.onWrite}
      />
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "Move contact" }), {
      key: "ArrowUp",
    });
    expect(shapeOf(log.all[0])).toEqual(["home", "contact", "about"]);
    expect(screen.getByRole("status").textContent).toBe(
      "contact moved to position 2 of 3."
    );
  });

  it("moves a link by dragging its handle onto another row", () => {
    const log = writes();
    render(
      <Host
        initial={[named("home"), named("about"), named("contact")]}
        onWrite={log.onWrite}
      />
    );
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => void data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
      effectAllowed: "",
      dropEffect: "",
    };
    fireEvent.dragStart(screen.getByRole("button", { name: "Move home" }), {
      dataTransfer,
    });
    fireEvent.dragOver(row("contact"), { dataTransfer });
    fireEvent.drop(row("contact"), { dataTransfer });
    expect(shapeOf(log.all[0])).toEqual(["about", "contact", "home"]);
  });

  it("never drags a sub-link out to the top level", () => {
    const log = writes();
    render(
      <Host
        initial={[{ ...named("home"), children: [named("about")] }, named("x")]}
        onWrite={log.onWrite}
      />
    );
    const dataTransfer = {
      setData: () => undefined,
      getData: () => "",
      effectAllowed: "",
      dropEffect: "",
    };
    fireEvent.dragStart(screen.getByRole("button", { name: "Move about" }), {
      dataTransfer,
    });
    fireEvent.drop(row("x"), { dataTransfer });
    expect(log.all).toHaveLength(0);
  });
});

describe("a link's own Link field", () => {
  it("names a picked page past the link search's first answer by the menu's own read of it", async () => {
    const { findSitePages } = sitePages(
      SITE.map(each =>
        each.id === "contact" ? { ...each, group: "Pages" } : each
      )
    );
    render(
      <Host
        initial={[page("contact")]}
        services={{
          findSitePages,
          // The search's first answer holds other pages only, as on a site
          // with more pages than one answer.
          findLinkTargets: async () => [
            {
              id: "home",
              collection: "pages",
              group: "Pages",
              title: "Home",
              path: "/",
            },
          ],
        }}
      />
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /^Contact/, expanded: false })
    );
    const chip = await screen.findByRole("button", {
      name: /^Link: Contact, Pages\. Change$/,
    });
    expect(chip.textContent).not.toMatch(/can't open/);
  });
});

describe("a link's label", () => {
  it("shows the page's title in its place while empty, keeps a typed one, and goes back to the title when cleared", async () => {
    const { findSitePages } = sitePages(SITE);
    const log = writes();
    render(
      <Host
        initial={[page("about")]}
        services={{ findSitePages }}
        onWrite={log.onWrite}
      />
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /^About/, expanded: false })
    );
    const label = (await screen.findByLabelText("Label")) as HTMLInputElement;
    expect(label.placeholder).toBe("About");
    expect(label.value).toBe("");
    fireEvent.change(label, { target: { value: "About us" } });
    fireEvent.blur(label);
    expect(linksOf(log.all.at(-1))[0]?.label).toBe("About us");
    // The row is named by the label now.
    expect(screen.getByRole("button", { name: "Move About us" })).toBeTruthy();
    fireEvent.change(label, { target: { value: "" } });
    fireEvent.blur(label);
    expect(log.all.at(-1)).toEqual([
      { id: "about", entryCollection: "pages", entryId: "about" },
    ]);
    expect(screen.getByRole("button", { name: "Move About" })).toBeTruthy();
  });
});

describe("Add its sub-pages", () => {
  it("adds the pages under the page's address as sub-links, once, in one write", async () => {
    const site = [
      ...SITE,
      {
        collection: "pages",
        id: "servicesx",
        title: "Services X",
        path: "/servicesx",
        published: true,
      },
    ];
    const { findSitePages } = sitePages(site);
    const log = writes();
    render(
      <Host
        initial={[page("services")]}
        services={{ findSitePages }}
        onWrite={log.onWrite}
      />
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Services/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Add its sub-pages" })
    );
    await waitFor(() => expect(log.all).toHaveLength(1));
    expect(
      linksOf(log.all[0])[0]?.children.map(child => child.entryId)
    ).toEqual(["repairs", "parts"]);
    expect(screen.getByRole("status").textContent).toBe(
      "Added 2 pages under /services."
    );
  });

  it("does not bring in a page added to the site after it ran", async () => {
    const site = [...SITE];
    const { findSitePages } = sitePages(site);
    const log = writes();
    render(
      <Host
        initial={[page("services")]}
        services={{ findSitePages }}
        onWrite={log.onWrite}
      />
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Services/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Add its sub-pages" })
    );
    await waitFor(() => expect(log.all).toHaveLength(1));
    site.push({
      collection: "pages",
      id: "sales",
      title: "Sales",
      path: "/services/sales",
      published: true,
    });
    // The rows are what was stored; nothing reads the site's pages into it.
    await screen.findByRole("button", { name: "Move Repairs" });
    expect(screen.queryByRole("button", { name: "Move Sales" })).toBeNull();
    expect(log.all).toHaveLength(1);
  });

  it("writes through the block's newest write path once the pages are read, and not at all once the panel has gone", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const findSitePages = vi.fn(async (query: SitePagesQuery) => {
      // The walk for sub-pages waits; the read by reference answers at once.
      if (query.refs === undefined) await held;
      return {
        pages: SITE.filter(
          page =>
            query.refs === undefined ||
            query.refs.some(ref => ref.id === page.id)
        ),
      };
    });
    const commits: string[] = [];
    const prop = {
      name: "links",
      schema: LINKS_SCHEMA,
      value: [page("services")] as unknown,
      supported: true,
      options: [],
      offered: true,
      readOnly: false,
    };
    const control = (generation: string) => (
      <MenuLinksControl
        id="links"
        prop={prop}
        disabled={false}
        services={{ findSitePages }}
        onCommit={() => {
          commits.push(generation);
          return undefined;
        }}
      />
    );
    const view = render(control("before"));
    fireEvent.click(await screen.findByRole("button", { name: /^Services/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Add its sub-pages" })
    );
    // Another edit of the block lands while the pages are read: the panel is
    // drawn again with the write path that holds it.
    view.rerender(control("after"));
    release();
    await waitFor(() => expect(commits).toHaveLength(1));
    expect(commits).toEqual(["after"]);
  });

  it("writes nothing when the pages land after the panel has gone", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const { findSitePages: answer } = sitePages(SITE);
    const findSitePages = vi.fn(async (query: SitePagesQuery) => {
      if (query.refs === undefined) await held;
      return answer(query);
    });
    const log = writes();
    const view = render(
      <Host
        initial={[page("services")]}
        services={{ findSitePages }}
        onWrite={log.onWrite}
      />
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Services/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Add its sub-pages" })
    );
    view.unmount();
    release();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(log.all).toHaveLength(0);
  });

  it("isn't offered on the home page, a typed link or a sub-link", async () => {
    const { findSitePages } = sitePages(SITE);
    render(
      <Host
        initial={[
          page("home"),
          { id: "t", label: "Shop", href: "/shop" },
          { ...page("services"), children: [page("repairs")] },
        ]}
        services={{ findSitePages }}
      />
    );
    for (const name of [/^Home/, /^Shop/, /^Repairs/]) {
      fireEvent.click(await screen.findByRole("button", { name }));
    }
    await screen.findAllByLabelText("Label");
    expect(
      screen.queryByRole("button", { name: "Add its sub-pages" })
    ).toBeNull();
  });
});

describe("Add link", () => {
  it("opens the site's link picker, and a pasted link is added in one write", async () => {
    const log = writes();
    render(<Host initial={[]} onWrite={log.onWrite} />);
    fireEvent.click(
      screen.getByRole("button", { name: MENU_LINKS_WORDS.addLink })
    );
    const search = await screen.findByRole("combobox");
    fireEvent.change(search, { target: { value: "https://example.com" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(log.all).toHaveLength(1);
    expect(linksOf(log.all[0])[0]).toMatchObject({
      href: "https://example.com",
    });
  });

  it("links a picked page by reference, so it follows a rename and a new address", async () => {
    const log = writes();
    render(
      <Host
        initial={[]}
        onWrite={log.onWrite}
        services={{
          findLinkTargets: async () => [
            {
              id: "about",
              collection: "pages",
              group: "Pages",
              title: "About",
              path: "/about",
            },
          ],
        }}
      />
    );
    fireEvent.click(
      screen.getByRole("button", { name: MENU_LINKS_WORDS.addLink })
    );
    fireEvent.click(await screen.findByRole("option", { name: /About/ }));
    expect(linksOf(log.all[0])[0]).toMatchObject({
      entryCollection: "pages",
      entryId: "about",
    });
    expect(linksOf(log.all[0])[0]?.href).toBeUndefined();
  });

  it("opens when an ask names it, as the canvas's empty state asks", async () => {
    const { container } = render(<Host initial={[]} />);
    const add = container.querySelector('[data-setting-item="add-link"]');
    add?.dispatchEvent(new CustomEvent(OPEN_ITEM_EVENT));
    expect(await screen.findByRole("combobox")).toBeTruthy();
  });

  it("adds nothing more when an ask opens it again after a link was added, and it is left untouched", async () => {
    const log = writes();
    const { container } = render(<Host initial={[]} onWrite={log.onWrite} />);
    const add = container.querySelector('[data-setting-item="add-link"]');
    add?.dispatchEvent(new CustomEvent(OPEN_ITEM_EVENT));
    const search = await screen.findByRole("combobox");
    fireEvent.change(search, { target: { value: "https://example.com/x" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(log.all).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    // Opened again by an ask, not its own button: the address added last
    // time must not come back and be added again as the picker is left.
    add?.dispatchEvent(new CustomEvent(OPEN_ITEM_EVENT));
    const reopened = await screen.findByRole<HTMLInputElement>("combobox");
    expect(reopened.value).toBe("");
    fireEvent.keyDown(reopened, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    expect(log.all).toHaveLength(1);
  });
});

describe("typing that starts on Add link before its search has focus", () => {
  // Typing the moment "Add link" is pressed can land before the list's
  // search has focus; those letters belong in the search.
  const addLink = () =>
    screen.getByRole("button", { name: MENU_LINKS_WORDS.addLink });

  it("starts the search with every letter, rather than losing one", () => {
    render(
      <Host initial={[]} services={{ findLinkTargets: async () => [] }} />
    );
    addLink().focus();
    const slash = new KeyboardEvent("keydown", {
      key: "/",
      bubbles: true,
      cancelable: true,
    });
    React.act(() => {
      addLink().dispatchEvent(slash);
    });
    // Taken here, so no shortcut on the page acts on it as well.
    expect(slash.defaultPrevented).toBe(true);
    const field = screen.getByRole("combobox") as HTMLInputElement;
    // The search has focus with the caret after the letter, not the letter
    // selected for the next one to replace.
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([1, 1]);
  });

  it("takes a character typed with Option or AltGr, not a Cmd or Ctrl shortcut", () => {
    render(
      <Host initial={[]} services={{ findLinkTargets: async () => [] }} />
    );
    addLink().focus();
    fireEvent.keyDown(addLink(), { key: "c", metaKey: true });
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.keyDown(addLink(), { key: "@", ctrlKey: true, altKey: true });
    expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("@");
  });

  it("leaves Space and a modified key to the button and the page", () => {
    render(
      <Host initial={[]} services={{ findLinkTargets: async () => [] }} />
    );
    addLink().focus();
    fireEvent.keyDown(addLink(), { key: "a", ctrlKey: true });
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});

describe("an ask naming a row", () => {
  it("opens that row", async () => {
    const { container } = render(
      <Host initial={[page("home"), page("about")]} />
    );
    const item = container.querySelector('[data-setting-item="about"]');
    item?.dispatchEvent(new CustomEvent(OPEN_ITEM_EVENT));
    const opened = await screen.findByLabelText("Label");
    expect(opened.closest("li")).toBe(item);
  });
});

describe("the row open in the panel, for the canvas", () => {
  let holders: MenuShown | undefined;
  function Holders(): null {
    holders = useMenuShownHolders();
    return null;
  }

  it("says which link's row is open, so its dropdown shows open on the canvas", () => {
    const { unmount } = render(
      <HoveredBlockProvider>
        <Holders />
        <MenuPanelContext.Provider value={{ nodeId: "m", sizes: undefined }}>
          <Host
            initial={[
              named("home"),
              page("services", {
                label: "services",
                children: [named("repairs")],
              }),
            ]}
          />
        </MenuPanelContext.Provider>
      </HoveredBlockProvider>
    );
    expect(holders?.link.get()).toBeNull();
    const title = (name: string) =>
      within(row(name)).getAllByRole("button", { expanded: false })[0]!;
    fireEvent.click(title("services"));
    expect(holders?.link.get()).toEqual({ menu: "m", link: "services" });
    fireEvent.click(
      within(row("services")).getAllByRole("button", { expanded: true })[0]!
    );
    expect(holders?.link.get()).toBeNull();
    fireEvent.click(title("home"));
    expect(holders?.link.get()).toEqual({ menu: "m", link: "home" });
    // Nothing stays open once the panel goes.
    unmount();
    expect(holders?.link.get()).toBeNull();
  });
});
