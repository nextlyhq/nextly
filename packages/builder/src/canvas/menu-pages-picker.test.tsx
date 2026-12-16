// @vitest-environment jsdom
/**
 * A new Menu's first question: the site's pages to tick, published first in
 * the Pages panel's order, "Add links" as one step with the insert, and
 * "Start empty", which saves no sample link.
 */
import {
  clearBlocks,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { menu } from "@nextlyhq/blocks-react/blocks";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { useEditorState } from "../store/editor-state";
import type {
  SitePage,
  SitePagesQuery,
} from "../inspector/content/content-services";
import { linksOf } from "../inspector/content/menu-link-edits";
import type { BuilderOp } from "../op-vocabulary";

import { firstAddChooserOf } from "./first-add";
import { MENU_PAGES_WORDS, MenuPagesPicker } from "./menu-pages-picker";

beforeAll(() => {
  registerBlocks([menu] as never, { source: "menu-pages-picker-test" });
});
afterAll(() => clearBlocks());
afterEach(() => cleanup());

const PAGES: SitePage[] = [
  {
    collection: "pages",
    id: "about",
    title: "About",
    path: "/about",
    published: true,
  },
  {
    collection: "pages",
    id: "draft",
    title: "Coming soon",
    path: "/soon",
    published: false,
  },
  {
    collection: "pages",
    id: "home",
    title: "Home",
    path: "/",
    published: true,
  },
  {
    collection: "pages",
    id: "services",
    title: "Services",
    path: "/services",
    published: true,
  },
];

const START: BlockDocument = { formatVersion: 1, kind: "page", nodes: [] };

const newMenu = (): BlockNode => ({
  id: "m",
  type: "core/menu",
  version: 1,
  props: { links: [] },
});

/** The editor with a Menu just added and selected, as the inserters do. */
function added() {
  const hook = renderHook(() => useEditorState({ initialDocument: START }));
  const op: BuilderOp = { kind: "insert", node: newMenu(), at: { index: 0 } };
  act(() => {
    hook.result.current.apply(op);
    hook.result.current.select("m");
  });
  return hook;
}

function picker(
  hook: ReturnType<typeof added>,
  find: (query: SitePagesQuery) => Promise<{ pages: SitePage[]; next?: string }>
) {
  const firstAdd = hook.result.current.firstAdd;
  if (firstAdd === undefined) throw new Error("no first-add step");
  return render(
    <MenuPagesPicker
      firstAdd={firstAdd}
      document={hook.result.current.document}
      services={{ findSitePages: find }}
    />
  );
}

/** The pages listed, in order, by their words. */
function listed(): string[] {
  return within(screen.getByRole("list", { name: "Pages" }))
    .getAllByRole("listitem")
    .map(item => item.textContent ?? "");
}

describe("a new Menu's first question", () => {
  it("is what a Menu asks when it is first added", () => {
    expect(firstAddChooserOf("core/menu")).toBe("menu-pages");
    expect(added().result.current.firstAdd?.chooser).toBe("menu-pages");
  });

  it("lists the site's pages published first, each group in the order the host gave", async () => {
    const hook = added();
    picker(hook, async () => ({ pages: PAGES }));
    expect(screen.getByText(MENU_PAGES_WORDS.question)).toBeTruthy();
    await screen.findByRole("list", { name: "Pages" });
    expect(listed()).toEqual([
      "About/about",
      "Home/",
      "Services/services",
      "Coming soon/soonDraft",
    ]);
  });

  it("makes the ticked pages the menu's links, picked by reference, in one undo step with the insert", async () => {
    const hook = added();
    picker(hook, async () => ({ pages: PAGES }));
    // Ticked out of order: the links come in the order listed.
    fireEvent.click(await screen.findByRole("checkbox", { name: /Services/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /About/ }));
    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: MENU_PAGES_WORDS.addLinks })
      );
    });
    const stored = findNode(hook.result.current.document.nodes, "m")?.props
      .links;
    expect(
      linksOf(stored).map(link => [
        link.entryCollection,
        link.entryId,
        link.label,
      ])
    ).toEqual([
      ["pages", "about", ""],
      ["pages", "services", ""],
    ]);
    expect(hook.result.current.undoDepth).toBe(1);
    act(() => {
      hook.result.current.undo();
    });
    expect(hook.result.current.document.nodes).toEqual([]);
  });

  it("keeps Add links off until a page is ticked", async () => {
    const hook = added();
    picker(hook, async () => ({ pages: PAGES }));
    await screen.findByRole("list", { name: "Pages" });
    expect(
      (
        screen.getByRole("button", {
          name: MENU_PAGES_WORDS.addLinks,
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
  });

  it("Start empty keeps the Menu with no links, and saves no sample", async () => {
    const hook = added();
    picker(hook, async () => ({ pages: PAGES }));
    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: MENU_PAGES_WORDS.startEmpty })
      );
    });
    expect(hook.result.current.firstAdd).toBeUndefined();
    expect(findNode(hook.result.current.document.nodes, "m")?.props).toEqual({
      links: [],
    });
    expect(hook.result.current.undoDepth).toBe(1);
  });

  it("Escape starts empty too", () => {
    const hook = added();
    picker(hook, async () => ({ pages: PAGES }));
    act(() => {
      fireEvent.keyDown(screen.getByRole("group"), { key: "Escape" });
    });
    expect(hook.result.current.firstAdd).toBeUndefined();
  });

  it("offers a search where the site has more pages than one answer, asking once per search", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const find = vi.fn(async (query: SitePagesQuery) =>
        query.search === undefined
          ? { pages: PAGES, next: "more" }
          : {
              pages: PAGES.filter(page =>
                page.title.includes(query.search ?? "")
              ),
            }
      );
      const hook = added();
      picker(hook, find);
      const search = await screen.findByRole("searchbox", {
        name: MENU_PAGES_WORDS.search,
      });
      fireEvent.change(search, { target: { value: "Serv" } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(find).toHaveBeenCalledTimes(2);
      expect(find.mock.calls[1]?.[0].search).toBe("Serv");
      expect(listed()).toEqual(["Services/services"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says so where the pages couldn't be listed, and Start empty still works", async () => {
    const hook = added();
    picker(hook, async () => {
      throw new Error("down");
    });
    expect(await screen.findByText(MENU_PAGES_WORDS.failed)).toBeTruthy();
    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: MENU_PAGES_WORDS.startEmpty })
      );
    });
    expect(hook.result.current.firstAdd).toBeUndefined();
  });
});
