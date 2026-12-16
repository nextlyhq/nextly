// @vitest-environment jsdom

/**
 * The Page Builder overview: the bindings to fix first, and only while there
 * are any; the libraries the route answers, each with its count and, where
 * the reader may create, its New; and the collections and Singles that use
 * the builder, each opening its list or edit page, or how to add the field.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import {
  Children,
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BINDINGS_TO_FIX_PAGE_HREF } from "../../bindings-report/contract";
import {
  LIBRARY_KINDS,
  type PageBuilderOverview as Overview,
} from "../../overview/contract";

let overview: Overview | undefined;
let bindings = 0;
let checkedAt: string | null = "2026-11-12T10:00:00Z";
let checking = false;
const asked: string[] = [];

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  usePluginRoute: ({ path }: { path: string }) => {
    asked.push(path);
    const data = path.startsWith("/bindings-to-fix")
      ? {
          items: [],
          meta: {
            bindings,
            checkedAt,
            checking,
            total: 0,
            totalPages: 0,
          },
        }
      : overview;
    return {
      data,
      pending: data === undefined,
      error: null,
      refetch: () => {},
    };
  },
  navigateTo: () => undefined,
  PageFrame: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PageHeader: ({
    title,
    description,
  }: {
    title: string;
    description: string;
  }) => (
    <header>
      <h1>{title}</h1>
      <p>{description}</p>
    </header>
  ),
  Card: ({ children, ...props }: { children?: ReactNode }) => (
    <div {...props}>{children}</div>
  ),
  // `asChild` hands its props to the one child, as the real Button does.
  Button: ({
    asChild,
    children,
    ...props
  }: {
    asChild?: boolean;
    children?: ReactNode;
  }) =>
    asChild && isValidElement(Children.only(children)) ? (
      cloneElement(children as ReactElement<Record<string, unknown>>, props)
    ) : (
      <button type="button" {...props}>
        {children}
      </button>
    ),
}));

const { PageBuilderOverview } = await import("./PageBuilderOverview");

afterEach(() => {
  cleanup();
  asked.length = 0;
});

const LIBRARIES: Overview["libraries"] = [
  { kind: "patterns", collection: "patterns", count: 12, mayCreate: true },
  { kind: "components", collection: "components", count: 8, mayCreate: false },
  {
    kind: "templates",
    collection: "site-templates",
    count: 5,
    mayCreate: true,
  },
];

const USES: Overview["usedIn"] = [
  {
    kind: "collection",
    slug: "pages",
    label: "Pages",
    field: "Layout",
    entries: 27,
  },
  { kind: "single", slug: "homepage", label: "Homepage", field: "Layout" },
];

function show(
  answer: Overview,
  toFix: number,
  checked: string | null = "2026-11-12T10:00:00Z",
  rechecking = false
) {
  overview = answer;
  bindings = toFix;
  checkedAt = checked;
  checking = rechecking;
  render(<PageBuilderOverview />);
}

describe("the overview's bindings to fix", () => {
  it("leads the page while there are any, with a link to review them", () => {
    show({ libraries: LIBRARIES, usedIn: USES }, 2);
    const notice = screen.getByTestId("overview-bindings");
    expect(notice.textContent).toContain("2 missing fields.");
    expect(notice.textContent).toContain(
      "A field changed after these blocks were connected to it."
    );
    expect(
      within(notice).getByRole("link", { name: "Review" }).getAttribute("href")
    ).toBe(BINDINGS_TO_FIX_PAGE_HREF);
    // First: before the libraries.
    const library = screen.getByRole("region", { name: "Linked" });
    expect(
      notice.compareDocumentPosition(library) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    // Read by the report's own request, as the dashboard card reads it.
    expect(asked).toContain("/bindings-to-fix");
  });

  it("says one missing field in the singular", () => {
    show({ libraries: LIBRARIES, usedIn: USES }, 1);
    expect(screen.getByTestId("overview-bindings").textContent).toContain(
      "1 missing field."
    );
  });

  it("says all fields are connected while there is nothing to fix", () => {
    show({ libraries: LIBRARIES, usedIn: USES }, 0);
    expect(screen.queryByTestId("overview-bindings")).toBeNull();
    expect(screen.getByText("All fields connected")).toBeDefined();
    // The control: the rest of the page is drawn.
    expect(screen.getByRole("region", { name: "Linked" })).toBeDefined();
  });

  it("claims nothing before the fields were ever checked", () => {
    show({ libraries: LIBRARIES, usedIn: USES }, 0, null);
    expect(screen.queryByTestId("overview-bindings")).toBeNull();
    expect(screen.queryByText("All fields connected")).toBeNull();
  });

  it("claims nothing while the fields are being checked again", () => {
    show(
      { libraries: LIBRARIES, usedIn: USES },
      0,
      "2026-11-12T10:00:00Z",
      true
    );
    expect(screen.queryByText("All fields connected")).toBeNull();
  });

  it("never says all fields are connected while some are missing", () => {
    show({ libraries: LIBRARIES, usedIn: USES }, 3);
    expect(screen.getByTestId("overview-bindings").textContent).toContain(
      "3 missing fields."
    );
    expect(screen.queryByText("All fields connected")).toBeNull();
  });
});

describe("the overview's libraries", () => {
  it("draws each library with its count, description and New", () => {
    show({ libraries: LIBRARIES, usedIn: USES }, 0);
    const patterns = screen.getByTestId("overview-library-patterns");
    expect(
      within(patterns)
        .getByRole("link", { name: "Sections" })
        .getAttribute("href")
    ).toBe("/admin/collections/patterns");
    expect(
      within(patterns).getByTestId("overview-library-count").textContent
    ).toBe("12");
    expect(
      within(patterns)
        .getByRole("link", { name: "New section" })
        .getAttribute("href")
    ).toBe("/admin/collections/patterns/create");

    // By the slug the site registered, which the route answers.
    const templates = screen.getByTestId("overview-library-templates");
    expect(
      within(templates)
        .getByRole("link", { name: "New collection template" })
        .getAttribute("href")
    ).toBe("/admin/collections/site-templates/create");

    const counts = ["patterns", "components", "templates"].map(
      kind =>
        within(screen.getByTestId(`overview-library-${kind}`)).getByTestId(
          "overview-library-count"
        ).textContent
    );
    expect(counts).toEqual(["12", "8", "5"]);
  });

  it("names each library once, and says what it is in one line", () => {
    show({ libraries: LIBRARIES, usedIn: USES }, 0);
    const said = ["patterns", "components", "templates"].map(kind => {
      const card = screen.getByTestId(`overview-library-${kind}`);
      // The card's first link is its name, its one paragraph says what
      // the library is, and its last link makes a new one.
      const links = within(card).getAllByRole("link");
      return [
        links[0]?.textContent,
        card.querySelector("p")?.textContent,
        links.at(-1)?.textContent,
      ];
    });
    expect(said).toEqual([
      [
        "Sections",
        "Ready-made parts of a page. Add one, then change it freely.",
        "New section",
      ],
      [
        "Components",
        "Built once, used on many pages. Edit it once and every page updates.",
        "Components",
      ],
      [
        "Collection templates",
        "The design every blog post (or other entry) uses. Edit it once for all entries.",
        "New collection template",
      ],
    ]);
  });

  it("groups the reusable things under Linked and Copies, explaining each in one line", () => {
    show({ libraries: LIBRARIES, usedIn: USES }, 0);
    const linked = screen.getByRole("region", { name: "Linked" });
    const copies = screen.getByRole("region", { name: "Copies" });
    const cardsIn = (group: HTMLElement) =>
      [...group.querySelectorAll("[data-testid^='overview-library-']")]
        .map(card => card.getAttribute("data-testid"))
        .filter(id => id !== "overview-library-count");
    expect(cardsIn(linked)).toEqual([
      "overview-library-components",
      "overview-library-templates",
    ]);
    expect(cardsIn(copies)).toEqual(["overview-library-patterns"]);
    // Each group's heading is its mark, and one line says what it means.
    const heading = within(linked).getByRole("heading", { level: 2 });
    expect(heading.querySelector(".nx-reuse-mark")?.textContent).toBe("Linked");
    expect(
      within(copies)
        .getByRole("heading", { level: 2 })
        .querySelector(".nx-reuse-mark")?.textContent
    ).toBe("Copies");
    expect(
      within(linked).getByText(
        "Change it once, and every page that uses it changes."
      )
    ).toBeTruthy();
    expect(
      within(copies).getByText(
        "Added to a page as a copy. Change it there freely; nothing else changes. Starter pages work the same way."
      )
    ).toBeTruthy();
  });

  it("draws no group the reader can read nothing in", () => {
    show({ libraries: LIBRARIES.slice(1), usedIn: USES }, 0);
    expect(screen.getByRole("region", { name: "Linked" })).toBeDefined();
    expect(screen.queryByRole("region", { name: "Copies" })).toBeNull();
  });

  it("offers no New where the reader may not create", () => {
    show({ libraries: LIBRARIES, usedIn: USES }, 0);
    const components = screen.getByTestId("overview-library-components");
    expect(within(components).queryByRole("link", { name: /^New/ })).toBeNull();
    // The control: the card is drawn, with its count.
    expect(
      within(components).getByTestId("overview-library-count").textContent
    ).toBe("8");
  });

  it("draws no header & footer card: headers and footers are components", () => {
    // Every library the overview can be answered with, each readable.
    show(
      {
        libraries: LIBRARY_KINDS.map(kind => ({
          kind,
          collection: kind,
          count: 1,
          mayCreate: true,
        })),
        usedIn: USES,
      },
      0
    );
    expect(screen.queryByTestId("overview-library-layouts")).toBeNull();
    expect(screen.queryByText(/header & footer/i)).toBeNull();
    expect(screen.queryByText(/layouts/i)).toBeNull();
  });

  it("draws only the libraries the route answers", () => {
    show({ libraries: LIBRARIES.slice(0, 1), usedIn: USES }, 0);
    expect(screen.getByTestId("overview-library-patterns")).toBeDefined();
    expect(screen.queryByTestId("overview-library-layouts")).toBeNull();
  });
});

describe("where the overview says the builder is used", () => {
  it("opens a collection's list and a Single's edit page", () => {
    show({ libraries: LIBRARIES, usedIn: USES }, 0);
    const uses = screen.getByRole("region", { name: "Where it is used" });
    expect(
      within(uses).getByRole("link", { name: "Pages" }).getAttribute("href")
    ).toBe("/admin/collections/pages");
    expect(
      within(uses).getByRole("link", { name: "Homepage" }).getAttribute("href")
    ).toBe("/admin/singles/homepage");
    expect(uses.textContent).toContain("27 entries");
    expect(uses.textContent).toContain("Single");
    expect(uses.textContent).toContain("Layout field");
    expect(within(uses).queryByTestId("overview-uses-empty")).toBeNull();
  });

  it("says how to add the field where nothing uses it", () => {
    show({ libraries: LIBRARIES, usedIn: [] }, 0);
    const uses = screen.getByRole("region", { name: "Where it is used" });
    const empty = within(uses).getByTestId("overview-uses-empty");
    expect(empty.textContent).toContain(
      "No collection or Single has a Page Builder field yet."
    );
    expect(empty.textContent).toContain(
      "Add one in the Schema Builder (choose Blocks) or in code"
    );
    expect(within(uses).queryAllByRole("link")).toHaveLength(0);
  });
});
