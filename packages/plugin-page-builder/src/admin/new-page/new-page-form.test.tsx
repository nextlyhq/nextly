// @vitest-environment jsdom
/**
 * The New page dialog's body, as an author meets it: only a Title, with the
 * page URL made from it as a hint under it; no header and footer, no "Start
 * from" and no "Type", whatever the collection offers; a missing title said
 * on the Title field, never under the button; "Create page" making the page
 * from its title alone; a refused create; required fields it doesn't ask
 * for; and the question about unsaved work asked before anything is made.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CreatedPageItem,
  CreatePageRequest,
  NewPageFacts,
} from "../../pages-write-contract";
import { pageSlugOfTitle } from "../../pages-write-contract";

/** A refusal as the admin's client raises it: its status and issues. */
class Refused extends Error {
  constructor(
    message: string,
    readonly issues: { path: string; code: string; message: string }[] = [],
    readonly status = 400
  ) {
    super(message);
  }
}

const navigateTo = vi.fn<(href: string) => void>();
const asked: URLSearchParams[] = [];
let facts: (query: URLSearchParams) => NewPageFacts | Promise<NewPageFacts>;

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  apiErrorMessage: (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback,
  validationIssues: (error: unknown) =>
    error instanceof Refused ? error.issues : [],
  isApiError: (error: unknown) => error instanceof Refused,
  navigateTo: (href: string) => navigateTo(href),
  readPluginRoute: async ({ path }: { path: string }) => {
    const query = new URL(path, "http://x").searchParams;
    asked.push(query);
    return facts(query);
  },
}));

const createPage =
  vi.fn<(request: CreatePageRequest) => Promise<CreatedPageItem>>();
vi.mock("../pages-client", () => ({
  createPage: (request: CreatePageRequest) => createPage(request),
}));

/** A starter as the read lists it: its blocks are one Heading. */
function starter(id: string, label: string) {
  return {
    id,
    label,
    description: `${label}, ready made.`,
    document: {
      formatVersion: 1 as const,
      kind: "page" as const,
      nodes: [
        {
          id: `${id}-title`,
          type: "core/heading",
          version: 1,
          props: { text: label, level: 1 },
        },
      ],
    },
  };
}

const { NewPageForm } = await import("./new-page-form");

Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

/**
 * The plugin's own Pages, at `ridgeline.example/<address>`, offering every
 * choice the dialog used to ask about: a header and footer, starter pages
 * and a second kind of page. None of them may reach the dialog.
 */
function pagesFacts(
  query: URLSearchParams,
  over: Partial<NewPageFacts> = {}
): NewPageFacts {
  const title = query.get("title");
  // The route's own rule, so the answer agrees with the hint the dialog
  // makes while the title is typed.
  const slug =
    query.get("slug") ?? (title === null ? "" : pageSlugOfTitle(title));
  return {
    collection: { slug: "pages", label: "Page" },
    collections: [
      { slug: "pages", label: "Page" },
      { slug: "landing", label: "Landing page" },
    ],
    drafts: true,
    headerFooter: true,
    mayUpdate: true,
    starters: [starter("landing", "Landing"), starter("about", "About")],
    address: {
      site: "https://ridgeline.example/",
      before: "/",
      after: "",
      slug,
    },
    ...over,
  };
}

function made(over: Partial<CreatedPageItem> = {}): CreatedPageItem {
  return {
    id: "new",
    collection: "pages",
    collectionLabel: "Page",
    field: "content",
    title: "Pricing",
    status: "draft",
    mayUpdate: true,
    ...over,
  };
}

const onCreated = vi.fn<(page: CreatedPageItem) => void>();
const onCancel = vi.fn();

function mount(props: Partial<Parameters<typeof NewPageForm>[0]> = {}) {
  return render(
    <NewPageForm
      collection="pages"
      onCancel={onCancel}
      onCreated={onCreated}
      {...props}
    />
  );
}

/** The dialog's controls, in the order Tab reaches them. */
function tabOrder(): string[] {
  const form = document.querySelector("form");
  if (form === null) return [];
  return [
    ...form.querySelectorAll<HTMLElement>(
      "input:not([disabled]), button, [role=combobox], [tabindex='0']"
    ),
  ].map(element => {
    const label = element.id
      ? document.querySelector(`label[for="${element.id}"]`)?.textContent
      : null;
    return (
      element.getAttribute("aria-label") ??
      label ??
      element.textContent ??
      ""
    ).trim();
  });
}

const title = () => screen.getByRole("textbox", { name: "Title" });

/** The line under Title that gives the page URL. */
const hint = () =>
  document.querySelector<HTMLElement>("[data-slot=new-page-url]");

/** Once the read has answered: the collection's facts are on screen. */
async function settled(): Promise<void> {
  await waitFor(() => expect(asked.length).toBeGreaterThan(0));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Create page" })).toBeTruthy()
  );
}

beforeEach(() => {
  facts = query => pagesFacts(query);
  asked.length = 0;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("what the dialog asks", () => {
  it("only the title, focused, then Cancel and Create page", async () => {
    mount();
    await settled();
    expect(document.activeElement).toBe(title());
    const form = document.querySelector("form") as HTMLElement;
    expect(within(form).getAllByRole("textbox")).toEqual([title()]);
    expect(tabOrder()).toEqual(["Title", "Cancel", "Create page"]);
  });

  it("never the header and footer, Start from or Type, though the collection offers each", async () => {
    mount();
    await settled();
    await userEvent.type(title(), "Black Friday");
    expect(screen.queryByText(/header/i)).toBeNull();
    expect(screen.queryByText(/footer/i)).toBeNull();
    expect(screen.queryByText("Start from")).toBeNull();
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText("Type")).toBeNull();
    expect(screen.queryByText("Landing")).toBeNull();
  });

  it("no address to type: the page URL is a hint made from the title", async () => {
    mount();
    await settled();
    expect(screen.queryByRole("textbox", { name: "Address" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Change the address" })
    ).toBeNull();
    await userEvent.type(title(), "Black Friday");
    await waitFor(() =>
      expect(hint()?.textContent).toBe(
        "Page URL: /black-friday · change it any time in Page settings"
      )
    );
    // Read with the field: the hint is its description.
    const describedBy = title().getAttribute("aria-describedby") ?? "";
    expect(describedBy.split(" ")).toContain(hint()?.id);
  });
});

describe("the page URL hint", () => {
  it("follows the title as it is typed, by the route's own rule", async () => {
    mount();
    await settled();
    await userEvent.type(title(), "Café Menu");
    await waitFor(() =>
      expect(hint()?.textContent).toBe(
        "Page URL: /café-menu · change it any time in Page settings"
      )
    );
  });

  it("shows a page served under a path with that path", async () => {
    facts = query =>
      pagesFacts(query, {
        address: {
          site: "https://ridgeline.example/",
          before: "/blog/",
          after: "",
          slug: query.get("title")?.toLowerCase() ?? "",
        },
      });
    mount();
    await settled();
    await userEvent.type(title(), "Hello");
    await waitFor(() =>
      expect(hint()?.textContent).toBe(
        "Page URL: /blog/hello · change it any time in Page settings"
      )
    );
  });

  it("says before creating that the URL made from the title is in use, and gives the one the page gets", async () => {
    facts = query =>
      pagesFacts(query, {
        address: {
          site: "https://ridgeline.example/",
          before: "/",
          after: "",
          slug: "pricing-2",
          wanted: "pricing",
        },
      });
    mount();
    await userEvent.type(title(), "Pricing");
    expect(
      await screen.findByText(
        "/pricing is in use, so this page gets /pricing-2."
      )
    ).toBeTruthy();
    await waitFor(() =>
      expect(hint()?.textContent).toBe(
        "Page URL: /pricing-2 · change it any time in Page settings"
      )
    );
    // Read with the field, as the hint is.
    const moved = screen.getByText(
      "/pricing is in use, so this page gets /pricing-2."
    );
    expect(
      (title().getAttribute("aria-describedby") ?? "").split(" ")
    ).toContain(moved.id);
  });

  it("never shows an answer read for an earlier title: until the read answers, the URL follows the title as typed", async () => {
    facts = query =>
      pagesFacts(query, {
        address: {
          site: "https://ridgeline.example/",
          before: "/",
          after: "",
          slug: "pricing-2",
          wanted: "pricing",
        },
      });
    mount();
    await userEvent.type(title(), "Pricing");
    await waitFor(() =>
      expect(hint()?.textContent).toBe(
        "Page URL: /pricing-2 · change it any time in Page settings"
      )
    );
    // The read for the longer title never answers.
    facts = () => new Promise<NewPageFacts>(() => {});
    await userEvent.type(title(), " plans");
    expect(hint()?.textContent).toBe(
      "Page URL: /pricing-plans · change it any time in Page settings"
    );
    expect(screen.queryByText(/is in use/)).toBeNull();
  });

  it("marks where the title's part goes while the title is blank, whatever the read answers for no title", async () => {
    facts = query =>
      pagesFacts(query, {
        address: {
          site: "https://ridgeline.example/",
          before: "/",
          after: "",
          slug: "page",
        },
      });
    mount();
    await settled();
    expect(hint()?.textContent).toBe(
      "Page URL: /… · change it any time in Page settings"
    );
    await userEvent.type(title(), "   ");
    expect(hint()?.textContent).toBe(
      "Page URL: /… · change it any time in Page settings"
    );
  });

  it("is left out where the collection's pages have no URL of their own", async () => {
    facts = query => pagesFacts(query, { address: null });
    mount();
    await settled();
    await userEvent.type(title(), "Footer links");
    expect(hint()).toBeNull();
    expect(screen.queryByText(/Page URL/)).toBeNull();
  });
});

describe("how the page is saved", () => {
  it("says nothing for a collection with drafts: the page editor shows it is a draft", async () => {
    mount();
    await settled();
    expect(screen.queryByText("Saved as a draft.")).toBeNull();
    expect(
      screen.queryByText("Visitors can see it as soon as it is created.")
    ).toBeNull();
  });

  it("says visitors see it at once for a collection without drafts", async () => {
    facts = query => pagesFacts(query, { drafts: false });
    mount();
    expect(
      await screen.findByText("Visitors can see it as soon as it is created.")
    ).toBeTruthy();
  });
});

describe("a missing title", () => {
  /** The footer, where Cancel and Create page are. */
  const footer = () =>
    document.querySelector<HTMLElement>("[data-slot=new-page-footer]");

  it("is said on the Title field when Create page is pressed, not under the button, and makes nothing", async () => {
    mount();
    await settled();
    const create = screen.getByRole("button", { name: "Create page" });
    // Pressable, so pressing it can say what is missing.
    expect((create as HTMLButtonElement).disabled).toBe(false);
    expect(create.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    await userEvent.click(create);
    const problem = await screen.findByRole("alert");
    expect(problem.textContent).toBe("Give the page a title to create it.");
    expect(title().getAttribute("aria-invalid")).toBe("true");
    expect(
      (title().getAttribute("aria-describedby") ?? "").split(" ")
    ).toContain(problem.id);
    // On the field: in Title's own row, and nowhere in the footer.
    expect(problem.closest("[data-slot=new-page-title]")).not.toBeNull();
    expect(footer()?.contains(problem)).toBe(false);
    expect(footer()?.textContent).not.toContain("title");
    expect(document.activeElement).toBe(title());
    expect(createPage).not.toHaveBeenCalled();
  });

  it("counts a title of spaces as missing, by Enter too", async () => {
    mount();
    await settled();
    await userEvent.type(title(), "   {Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Give the page a title to create it."
    );
    expect(createPage).not.toHaveBeenCalled();
  });

  it("goes once a title is typed", async () => {
    mount();
    await settled();
    await userEvent.click(screen.getByRole("button", { name: "Create page" }));
    await screen.findByRole("alert");
    await userEvent.type(title(), "A");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(title().getAttribute("aria-invalid")).toBeNull();
  });
});

describe("a collection that holds no pages", () => {
  it("is handed on, once the read refuses the collection", async () => {
    const onHoldsNoPages = vi.fn();
    facts = () => {
      throw new Refused("Forbidden", [], 403);
    };
    mount({ collection: "snippets", onHoldsNoPages });
    await waitFor(() => expect(onHoldsNoPages).toHaveBeenCalledTimes(1));
  });

  it("is not assumed when the read fails for another reason", async () => {
    const onHoldsNoPages = vi.fn();
    facts = () => {
      throw new Error("offline");
    };
    mount({ onHoldsNoPages });
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
    await new Promise(done => setTimeout(done, 20));
    expect(onHoldsNoPages).not.toHaveBeenCalled();
  });
});

describe("creating", () => {
  it("creates from the title alone, and hands the page back", async () => {
    createPage.mockResolvedValue(made());
    mount();
    await settled();
    await userEvent.type(title(), "Pricing");
    await userEvent.click(screen.getByRole("button", { name: "Create page" }));
    // Nothing else: the URL is made from the title, the header and footer
    // are the site's, and the page starts empty.
    expect(createPage).toHaveBeenCalledWith({
      collection: "pages",
      title: "Pricing",
    });
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(made()));
  });

  it("creates by Enter in Title", async () => {
    createPage.mockResolvedValue(made());
    mount();
    await settled();
    await userEvent.type(title(), "Pricing{Enter}");
    expect(createPage).toHaveBeenCalledTimes(1);
  });

  it("says Create page for an author who may not change what they make too", async () => {
    facts = query => pagesFacts(query, { mayUpdate: false });
    mount();
    await settled();
    expect(screen.getByRole("button", { name: "Create page" })).toBeTruthy();
  });

  it("never creates because focus left a field", async () => {
    mount();
    await settled();
    await userEvent.type(title(), "Pricing");
    await userEvent.click(document.body);
    await userEvent.tab();
    expect(createPage).not.toHaveBeenCalled();
  });

  it("keeps the dialog open with the server's reason when a create is refused", async () => {
    createPage.mockRejectedValue(new Refused("You can't create pages."));
    mount();
    await settled();
    await userEvent.type(title(), "Pricing{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "You can't create pages."
    );
    expect(onCreated).not.toHaveBeenCalled();
    expect((title() as HTMLInputElement).value).toBe("Pricing");
  });

  it("shows the server's refusal of the title on the Title field", async () => {
    createPage.mockRejectedValue(
      new Refused("Validation failed.", [
        { path: "title", code: "TOO_LONG", message: "That title is too long" },
      ])
    );
    mount();
    await settled();
    await userEvent.type(title(), "Pricing{Enter}");
    const problem = await screen.findByRole("alert");
    expect(problem.textContent).toBe("That title is too long");
    expect(problem.closest("[data-slot=new-page-title]")).not.toBeNull();
    expect(title().getAttribute("aria-invalid")).toBe("true");
  });

  it("says a refusal of the URL above the buttons, there being no field for it", async () => {
    createPage.mockRejectedValue(
      new Refused("Validation failed.", [
        {
          path: "slug",
          code: "TAKEN",
          message: "That address is used by another page",
        },
      ])
    );
    mount();
    await settled();
    await userEvent.type(title(), "Pricing{Enter}");
    const problem = await screen.findByRole("alert");
    expect(problem.textContent).toBe("That address is used by another page");
    expect(problem.closest("[data-slot=new-page-title]")).toBeNull();
  });

  it("names a required field it doesn't ask for with the server's words, and offers the form", async () => {
    createPage.mockRejectedValue(
      new Refused("Validation failed.", [
        { path: "category", code: "REQUIRED", message: "Category is required" },
      ])
    );
    mount();
    await settled();
    await userEvent.type(title(), "Launch{Enter}");
    const needed = await screen.findByText("This page also needs:");
    const box = needed.closest(
      "[data-slot=new-page-also-needed]"
    ) as HTMLElement;
    expect(within(box).getByText("Category")).toBeTruthy();
    expect(within(box).getByText("Category is required")).toBeTruthy();
    await userEvent.click(
      within(box).getByRole("button", { name: "Open the form" })
    );
    expect(navigateTo).toHaveBeenCalledWith("/admin/collections/pages/create");
  });

  /** A create that lands only when `land` is called. */
  function slowCreate(): { land: () => Promise<void> } {
    let resolve: (page: CreatedPageItem) => void = () => {};
    createPage.mockImplementation(
      () =>
        new Promise<CreatedPageItem>(done => {
          resolve = done;
        })
    );
    return {
      land: async () => {
        resolve(made());
        // Let the create's continuation run.
        await new Promise(done => setTimeout(done, 0));
      },
    };
  }

  it("says Creating… while the create is on its way", async () => {
    const slow = slowCreate();
    mount();
    await settled();
    await userEvent.type(title(), "Pricing{Enter}");
    expect(
      await screen.findByRole("button", { name: "Creating…" })
    ).toHaveProperty("disabled", true);
    await slow.land();
  });

  it("never opens a page whose create lands after the dialog was closed", async () => {
    const slow = slowCreate();
    const view = mount();
    await settled();
    await userEvent.type(title(), "Pricing{Enter}");
    await waitFor(() => expect(createPage).toHaveBeenCalled());
    // Escape, a click outside, or opening it again: the form is gone.
    view.unmount();
    await slow.land();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("never opens a page whose create lands after Cancel", async () => {
    const slow = slowCreate();
    mount();
    await settled();
    await userEvent.type(title(), "Pricing{Enter}");
    await waitFor(() => expect(createPage).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalled();
    await slow.land();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("closes on Cancel without creating", async () => {
    mount();
    await userEvent.type(title(), "A");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalled();
    expect(createPage).not.toHaveBeenCalled();
  });
});

describe("unsaved work on the page on screen", () => {
  function unsaved(answer: "saved" | "discard" | "keep") {
    const order: string[] = [];
    createPage.mockImplementation(async () => {
      order.push("create");
      return made();
    });
    onCreated.mockImplementation(() => order.push("open"));
    return {
      order,
      ask: {
        ask: vi.fn(async () => {
          order.push("ask");
          return answer;
        }),
        leaveWithoutWarning: vi.fn(() => order.push("leave without warning")),
      },
    };
  }

  async function press() {
    await settled();
    await userEvent.type(title(), "Pricing{Enter}");
  }

  it("asks nothing, and makes nothing, while the title is missing", async () => {
    const { order, ask } = unsaved("saved");
    mount({ unsaved: ask });
    await settled();
    await userEvent.click(screen.getByRole("button", { name: "Create page" }));
    await screen.findByRole("alert");
    expect(order).toEqual([]);
  });

  it("makes nothing on Keep editing", async () => {
    const { order, ask } = unsaved("keep");
    mount({ unsaved: ask });
    await press();
    await waitFor(() => expect(ask.ask).toHaveBeenCalled());
    expect(order).toEqual(["ask"]);
    expect(createPage).not.toHaveBeenCalled();
  });

  it("creates once the page is saved", async () => {
    const { order, ask } = unsaved("saved");
    mount({ unsaved: ask });
    await press();
    await waitFor(() => expect(order).toEqual(["ask", "create", "open"]));
  });

  it("on Discard creates first, and only then lets the move go unasked", async () => {
    const { order, ask } = unsaved("discard");
    mount({ unsaved: ask });
    await press();
    await waitFor(() =>
      expect(order).toEqual(["ask", "create", "leave without warning", "open"])
    );
  });

  it("on Discard lets nothing go unasked when the dialog closed before the create landed", async () => {
    const { ask } = unsaved("discard");
    let resolve: (page: CreatedPageItem) => void = () => {};
    createPage.mockImplementation(
      () =>
        new Promise<CreatedPageItem>(done => {
          resolve = done;
        })
    );
    const view = mount({ unsaved: ask });
    await press();
    await waitFor(() => expect(createPage).toHaveBeenCalled());
    view.unmount();
    resolve(made());
    await new Promise(done => setTimeout(done, 0));
    expect(ask.leaveWithoutWarning).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("on Discard keeps the page on screen as it was when the create fails", async () => {
    const { order, ask } = unsaved("discard");
    createPage.mockImplementation(async () => {
      order.push("create");
      throw new Refused("The server is busy.");
    });
    mount({ unsaved: ask });
    await press();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The server is busy."
    );
    expect(order).toEqual(["ask", "create"]);
    expect(ask.leaveWithoutWarning).not.toHaveBeenCalled();
  });
});

describe("the title's limit", () => {
  /** The count under Title, once the title nears the limit. */
  const left = () =>
    document.querySelector<HTMLElement>("[data-slot=title-characters-left]");
  const typed = () => (title() as HTMLInputElement).value;

  it("shows no count far from the limit, and the characters left from 160", async () => {
    mount();
    await settled();
    await userEvent.click(title());
    await userEvent.paste("t".repeat(159));
    expect(left()).toBeNull();
    await userEvent.type(title(), "t");
    expect(left()?.textContent).toBe("40 characters left");
    expect(
      (title().getAttribute("aria-describedby") ?? "").split(" ")
    ).toContain(left()?.id);
  });

  it("keeps text past 200 in the field, with the error on it, and creates nothing until it is shortened", async () => {
    mount();
    await settled();
    await userEvent.click(title());
    await userEvent.paste("t".repeat(210));
    // Nothing is cut.
    expect(typed()).toHaveLength(210);
    expect(left()?.textContent).toBe("10 characters over the limit");
    const problem = await screen.findByRole("alert");
    expect(problem.textContent).toBe("Title must be 200 characters or less.");
    expect(problem.closest("[data-slot=new-page-title]")).not.toBeNull();
    expect(title().getAttribute("aria-invalid")).toBe("true");

    await userEvent.click(screen.getByRole("button", { name: "Create page" }));
    expect(createPage).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(title());

    await userEvent.type(title(), "{Backspace}".repeat(10));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(left()?.textContent).toBe("0 characters left");
  });

  it("counts characters as people see them: 200 Urdu letters with their marks are 200, and are created", async () => {
    createPage.mockResolvedValue(made());
    const urdu = "کِ".repeat(200);
    mount();
    await settled();
    await userEvent.click(title());
    await userEvent.paste(urdu);
    expect(left()?.textContent).toBe("0 characters left");
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Create page" }));
    expect(createPage).toHaveBeenCalledWith({
      collection: "pages",
      title: urdu,
    });
  });

  it("refuses a title of zero-width characters as missing", async () => {
    mount();
    await settled();
    await userEvent.click(title());
    await userEvent.paste("​⁠﻿");
    await userEvent.keyboard("{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Give the page a title to create it."
    );
    expect(createPage).not.toHaveBeenCalled();
  });

  it("waits for an input method's composition to end before counting or refusing", async () => {
    mount();
    await settled();
    await userEvent.click(title());
    await userEvent.paste("t".repeat(199));
    expect(left()?.textContent).toBe("1 character left");
    fireEvent.compositionStart(title());
    fireEvent.change(title(), { target: { value: `${"t".repeat(199)}کِتا` } });
    // Mid-composition: still the count from before it, and no refusal.
    expect(left()?.textContent).toBe("1 character left");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.compositionEnd(title());
    expect(left()?.textContent).toBe("2 characters over the limit");
    expect(screen.getByRole("alert").textContent).toBe(
      "Title must be 200 characters or less."
    );
  });
});

describe("the note beside a fallback address", () => {
  /** The note saying the page takes the fallback address. */
  const note = () =>
    document.querySelector<HTMLElement>("[data-slot=new-page-url-fallback]");

  it("says the page will use /page where the title leaves no words for the address", async () => {
    facts = query =>
      pagesFacts(query, {
        address: { site: null, before: "/", after: "", slug: "page" },
      });
    mount();
    await settled();
    await userEvent.type(title(), "########");
    await waitFor(() =>
      expect(note()?.textContent).toBe(
        "This page will use /page. You can edit the address."
      )
    );
    // Beside the address, and read with the field.
    expect(note()?.closest("[data-slot=new-page-title]")).not.toBeNull();
    expect(
      (title().getAttribute("aria-describedby") ?? "").split(" ")
    ).toContain(note()?.id);
  });

  it("names the address the page will get where /page is taken", async () => {
    facts = query =>
      pagesFacts(query, {
        address: {
          site: null,
          before: "/",
          after: "",
          slug: "page-2",
          wanted: "page",
        },
      });
    mount();
    await settled();
    await userEvent.type(title(), "########");
    await waitFor(() =>
      expect(note()?.textContent).toBe(
        "This page will use /page-2. You can edit the address."
      )
    );
  });

  it("says nothing for a title whose own words make the address, markup-looking or spelled Page", async () => {
    facts = query =>
      pagesFacts(query, {
        address: {
          site: null,
          before: "/",
          after: "",
          slug: query.get("title") === "Page" ? "page" : "why-h1-matters",
        },
      });
    mount();
    await settled();
    await userEvent.type(title(), "Why <h1> matters");
    await waitFor(() =>
      expect(hint()?.textContent).toBe(
        "Page URL: /why-h1-matters · change it any time in Page settings"
      )
    );
    expect(note()?.textContent ?? "").toBe("");
    await userEvent.clear(title());
    await userEvent.type(title(), "Page");
    await waitFor(() =>
      expect(hint()?.textContent).toBe(
        "Page URL: /page · change it any time in Page settings"
      )
    );
    expect(note()?.textContent ?? "").toBe("");
  });
});
