// @vitest-environment jsdom
/**
 * Entries and Singles found by title in the palette, as a reader sees them:
 * asked of the server only from two characters, listed first under their own
 * heading with their collection and status, "Edit ↵" on the highlighted one,
 * opened where their collection opens, never replaced by an answer to text
 * the reader has typed past, and the first of them highlighted when they
 * arrive, unless the reader moved the highlight while the search was out.
 *
 * The server is the admin's HTTP client, replaced: each search is answered
 * when the test says, so the order answers arrive in is the test's to choose.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** One row of the search's answer, as the server sends it. */
interface FoundRow {
  kind: "entry" | "single";
  slug: string;
  label: string;
  id: string;
  title: string;
  status?: string;
}

/** A search the client was asked for, answered when the test resolves it. */
interface AskedSearch {
  q: string;
  answer: (rows: FoundRow[]) => void;
}

const asked: AskedSearch[] = [];
/** The Singles the palette lists by name, set per case. */
const listed = vi.hoisted(() => ({
  singles: [] as { slug: string; label: string }[],
}));

vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: {
    get: (path: string) => {
      const url = new URL(path, "http://admin.test");
      if (!url.pathname.endsWith("/admin-search")) {
        return Promise.reject(new Error(`unexpected read: ${path}`));
      }
      return new Promise(resolve => {
        asked.push({
          q: url.searchParams.get("q") ?? "",
          answer: rows =>
            resolve({
              items: rows,
              meta: { total: rows.length, page: 1, limit: 8, totalPages: 1 },
            }),
        });
      });
    },
  },
}));

vi.mock("@admin/hooks/useSidebarContentLists", () => ({
  useEveryListedCollection: () => ({
    items: [],
    isLoading: false,
    error: null,
    retry: vi.fn(),
  }),
  useSidebarSingleList: () => ({
    items: listed.singles,
    isComplete: true,
    error: null,
    retry: vi.fn(),
  }),
}));
vi.mock("@admin/hooks/queries/useContentMenu", () => ({
  useContentMenuCollections: () => ({
    data: [],
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: () => false,
    canAccessCollection: () => false,
    capabilities: { canManageSettings: false },
    content: { isLoading: false, error: null, hasAnswer: true },
  }),
}));
/** Where a document opens: its collection's rule, read by the admin's own code. */
vi.mock("@admin/lib/navigation/useDocumentAddress", () => ({
  useDocumentAddress:
    () =>
    (document: { kind: string; slug: string; id?: string }): string =>
      document.kind === "single"
        ? `/admin/singles/${document.slug}`
        : `/admin/collections/${document.slug}/${document.id}`,
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => ({ showBuilder: false }),
}));
const navigateTo = vi.fn();
vi.mock("@admin/lib/navigation", () => ({
  navigateTo: (path: string) => navigateTo(path),
}));

import { CommandPalette } from "./index";
import { setPaletteOpen } from "./palette-store";

function Bare({ children }: { children: ReactNode }): ReactElement {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function openPalette(): void {
  render(<CommandPalette />, { wrapper: Bare });
  act(() => setPaletteOpen(true));
}

function typeInto(text: string): void {
  fireEvent.change(screen.getByPlaceholderText("Search or jump to…"), {
    target: { value: text },
  });
}

/** The options under a heading, in order. */
function optionsUnder(heading: string): HTMLElement[] {
  const group = [...document.querySelectorAll("[cmdk-group]")].find(
    g => g.querySelector("[cmdk-group-heading]")?.textContent === heading
  );
  if (!(group instanceof HTMLElement)) return [];
  return within(group).queryAllByRole("option");
}

/** The option the palette has highlighted. */
function highlighted(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '[cmdk-item][aria-selected="true"]'
  );
}

/** The heading of each group drawn, in order. */
function headings(): string[] {
  return [...document.querySelectorAll("[cmdk-group-heading]")].map(
    heading => heading.textContent ?? ""
  );
}

/** The search asked for `q`, once the palette has asked for it. */
async function searchFor(q: string): Promise<AskedSearch> {
  let search: AskedSearch | undefined;
  await waitFor(() => {
    search = asked.find(each => each.q === q);
    expect(search, `a search for "${q}"`).toBeDefined();
  });
  return search!;
}

const LAUNCH: FoundRow = {
  kind: "entry",
  slug: "posts",
  label: "Posts",
  id: "p1",
  title: "Spring launch",
  status: "draft",
};
const ABOUT: FoundRow = {
  kind: "single",
  slug: "about",
  label: "About us",
  id: "s1",
  title: "Spring at our company",
};
const LATE: FoundRow = {
  kind: "entry",
  slug: "posts",
  label: "Posts",
  id: "p2",
  title: "Late spring",
};
const SALE: FoundRow = {
  kind: "entry",
  slug: "pages",
  label: "Pages",
  id: "g1",
  title: "Spring sale",
};

beforeEach(() => {
  asked.length = 0;
  listed.singles = [];
  navigateTo.mockClear();
});

afterEach(() => {
  cleanup();
  act(() => setPaletteOpen(false));
});

describe("entries found by title", () => {
  it("asks the server nothing for one character, and asks once there are two", async () => {
    openPalette();

    typeInto("s");
    // Longer than the wait before a search is asked, so one would have gone.
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(asked).toEqual([]);

    typeInto("sp");
    const search = await searchFor("sp");
    expect(search.q).toBe("sp");
  });

  it("lists them first, under Entries, with their collection and status, and Edit ↵ on the highlighted one", async () => {
    openPalette();
    typeInto("spring");
    const search = await searchFor("spring");

    act(() => search.answer([LAUNCH, ABOUT]));

    await waitFor(() => expect(optionsUnder("Entries")).toHaveLength(2));
    expect(headings()[0]).toBe("Entries");
    const [launch, about] = optionsUnder("Entries");
    expect(launch).toHaveTextContent("Spring launch");
    expect(launch).toHaveTextContent("Posts");
    expect(launch).toHaveTextContent("Draft");
    // A Single, named as itself, and with no status where none is answered.
    expect(about).toHaveTextContent("Spring at our company");
    expect(about).toHaveTextContent("About us");
    expect(about).not.toHaveTextContent("Draft");
    expect(about).not.toHaveTextContent("Published");
    // The highlighted one, and only it, says what Enter does.
    expect(launch).toHaveAttribute("aria-selected", "true");
    expect(launch).toHaveTextContent("Edit ↵");
    expect(about).not.toHaveTextContent("Edit ↵");
  });

  it("opens the entry where its collection opens, on Enter", async () => {
    openPalette();
    typeInto("spring");
    const search = await searchFor("spring");
    act(() => search.answer([LAUNCH]));
    await waitFor(() => expect(optionsUnder("Entries")).toHaveLength(1));

    fireEvent.keyDown(screen.getByPlaceholderText("Search or jump to…"), {
      key: "Enter",
    });

    expect(navigateTo).toHaveBeenCalledWith("/admin/collections/posts/p1");
  });

  it("never lets a slow answer to earlier text replace the answer to the later text", async () => {
    openPalette();
    typeInto("sp");
    const earlier = await searchFor("sp");
    typeInto("spring s");
    const later = await searchFor("spring s");

    // The later text's answer arrives first, the earlier one after it.
    act(() => later.answer([SALE]));
    await waitFor(() =>
      expect(optionsUnder("Entries").map(o => o.textContent)).toEqual([
        expect.stringContaining("Spring sale"),
      ])
    );
    act(() => earlier.answer([LAUNCH, ABOUT]));

    // Still the later text's rows: the earlier answer is dropped.
    await new Promise(resolve => setTimeout(resolve, 50));
    const titles = optionsUnder("Entries").map(o => o.textContent ?? "");
    expect(titles).toHaveLength(1);
    expect(titles[0]).toContain("Spring sale");
  });

  it("highlights the first entry when the answer arrives, rather than keeping the row highlighted before it", async () => {
    // Two Singles whose names match: the palette highlights one of them as
    // the text is typed, before the server has answered.
    listed.singles = [
      { slug: "office", label: "Springfield office" },
      { slug: "fair", label: "Spring fair" },
    ];
    openPalette();
    typeInto("spring");
    const search = await searchFor("spring");
    await waitFor(() => expect(highlighted()).toHaveTextContent(/Spring/));
    expect(optionsUnder("Singles")).toContain(highlighted());

    act(() => search.answer([LAUNCH, SALE]));

    await waitFor(() => expect(optionsUnder("Entries")).toHaveLength(2));
    const [launch] = optionsUnder("Entries");
    await waitFor(() => expect(highlighted()).toBe(launch));
    expect(launch).toHaveTextContent("Edit ↵");
    // Enter opens the entry drawn on top.
    fireEvent.keyDown(screen.getByPlaceholderText("Search or jump to…"), {
      key: "Enter",
    });
    expect(navigateTo).toHaveBeenCalledWith("/admin/collections/posts/p1");
  });

  it("leaves the highlight where the person moved it before the answer arrived", async () => {
    listed.singles = [
      { slug: "office", label: "Springfield office" },
      { slug: "fair", label: "Spring fair" },
    ];
    openPalette();
    typeInto("spring");
    const search = await searchFor("spring");
    await waitFor(() => expect(highlighted()).toHaveTextContent(/Spring/));
    const first = highlighted();
    // The person moves down to the other Single while the search is out.
    fireEvent.keyDown(screen.getByPlaceholderText("Search or jump to…"), {
      key: "ArrowDown",
    });
    const chosen = highlighted();
    expect(chosen).not.toBe(first);
    expect(optionsUnder("Singles")).toContain(chosen);

    act(() => search.answer([LAUNCH, SALE]));

    await waitFor(() => expect(optionsUnder("Entries")).toHaveLength(2));
    // Given time to move it, the highlight stays where the person put it.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(highlighted()).toBe(chosen);
  });

  it("leaves no listener behind once the palette closes", async () => {
    // The listeners that watch for the person moving the highlight are on the
    // palette's element, so they must go when the palette does.
    const add = vi.spyOn(EventTarget.prototype, "addEventListener");
    const remove = vi.spyOn(EventTarget.prototype, "removeEventListener");
    try {
      openPalette();
      typeInto("spring");
      await searchFor("spring");

      act(() => setPaletteOpen(false));

      const onPalette = (target: unknown) =>
        target instanceof Element && target.matches("[cmdk-root]");
      const watching = add.mock.calls.filter(
        ([type], index) =>
          (type === "keydown" || type === "pointermove") &&
          onPalette(add.mock.contexts[index])
      );
      expect(watching.length).toBe(2);
      for (const [type, listener] of watching) {
        expect(remove).toHaveBeenCalledWith(type, listener);
      }
    } finally {
      add.mockRestore();
      remove.mockRestore();
    }
  });

  it("keeps the order the server answered, its title starting with the text first, and highlights that one", async () => {
    openPalette();
    typeInto("spring");
    const search = await searchFor("spring");

    // The server ranks a title starting with the text above one containing it.
    act(() => search.answer([LAUNCH, LATE]));

    await waitFor(() => expect(optionsUnder("Entries")).toHaveLength(2));
    expect(optionsUnder("Entries").map(o => o.textContent ?? "")).toEqual([
      expect.stringContaining("Spring launch"),
      expect.stringContaining("Late spring"),
    ]);
    await waitFor(() => expect(highlighted()).toBe(optionsUnder("Entries")[0]));
  });

  it("never drops a row the server answered, even one the palette's own matching would not keep", async () => {
    openPalette();
    // The server folds case as the database does: "ος" is in "ΟΣΑ".
    typeInto("ος");
    const search = await searchFor("ος");

    act(() => search.answer([{ ...LAUNCH, id: "p3", title: "ΟΣΑ" }]));

    await waitFor(() =>
      expect(optionsUnder("Entries").map(o => o.textContent ?? "")).toEqual([
        expect.stringContaining("ΟΣΑ"),
      ])
    );
  });

  it("keeps the Entries group above the others, even under a Single whose name is the text itself", async () => {
    listed.singles = [{ slug: "spring", label: "Spring" }];
    openPalette();
    typeInto("spring");
    const search = await searchFor("spring");

    act(() => search.answer([LATE]));

    await waitFor(() => expect(optionsUnder("Entries")).toHaveLength(1));
    expect(optionsUnder("Singles")).toHaveLength(1);
    expect(headings()[0]).toBe("Entries");
  });

  it("leaves the highlight where the person moved it with Ctrl held, before the answer arrived", async () => {
    listed.singles = [
      { slug: "office", label: "Springfield office" },
      { slug: "fair", label: "Spring fair" },
    ];
    openPalette();
    typeInto("spring");
    const search = await searchFor("spring");
    await waitFor(() => expect(highlighted()).toHaveTextContent(/Spring/));
    const first = highlighted();
    // Ctrl+ArrowDown moves the highlight as ArrowDown does.
    fireEvent.keyDown(screen.getByPlaceholderText("Search or jump to…"), {
      key: "ArrowDown",
      ctrlKey: true,
    });
    const chosen = highlighted();
    expect(chosen).not.toBe(first);

    act(() => search.answer([LAUNCH, SALE]));

    await waitFor(() => expect(optionsUnder("Entries")).toHaveLength(2));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(highlighted()).toBe(chosen);
  });

  it("highlights the first entry again when the same text is typed again", async () => {
    listed.singles = [{ slug: "office", label: "Springfield office" }];
    openPalette();
    typeInto("spring");
    const search = await searchFor("spring");
    act(() => search.answer([LAUNCH]));
    await waitFor(() => expect(highlighted()).toBe(optionsUnder("Entries")[0]));

    // Cut back to one character, so the rows go, then the same text again.
    // Its rows come back from the kept answer, or from a second search where
    // the answer was let go (this test's client keeps none it is not using).
    typeInto("s");
    await waitFor(() => expect(optionsUnder("Entries")).toHaveLength(0));
    // Longer than the wait before a search is asked, so the search moves to
    // the one character: the rows come back only after the text does.
    await new Promise(resolve => setTimeout(resolve, 400));
    typeInto("spring");
    await new Promise(resolve => setTimeout(resolve, 400));
    const again = asked.filter(each => each.q === "spring");
    if (again.length > 1) act(() => again.at(-1)!.answer([LAUNCH]));

    await waitFor(() => expect(optionsUnder("Entries")).toHaveLength(1));
    await waitFor(() => expect(highlighted()).toBe(optionsUnder("Entries")[0]));
  });
});
