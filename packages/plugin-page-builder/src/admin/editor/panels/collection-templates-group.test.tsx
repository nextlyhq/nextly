// @vitest-environment jsdom
/**
 * The Pages panel's "Collection templates" group: a row per template with
 * its picture, its collection's name and the entries it draws, opening it in
 * the builder; "+ New collection template" only for collections with none
 * that have a public address, to an author who may make one, each asked for
 * in the dialog a first template is made from, and never a collection with
 * no address; the empty state, which explains templates and offers one for
 * each collection with pages; folding; and hidden from an author who may not
 * read templates.
 */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface RouteRead {
  plugin: string;
  path: string;
}
const routeReads: RouteRead[] = [];
const refetch = vi.fn();

let panel: { data?: unknown; error?: unknown } = {};
let choices: { data?: unknown; error?: unknown } = {};

const navigated: string[] = [];

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  usePluginRoute: (read: RouteRead) => {
    routeReads.push(read);
    const answer = read.path.startsWith("/templates/collection-choices")
      ? choices
      : read.path === "/templates/routing"
        ? { data: { mayManageRouting: true } }
        : panel;
    return {
      data: answer.data,
      error: answer.error ?? null,
      pending: answer.data === undefined && answer.error === undefined,
      fetching: false,
      refetch,
    };
  },
  navigateTo: (href: string) => navigated.push(href),
  useCurrentUserId: () => "u1",
  devicePreferenceStore: () => ({ read: () => null, write: () => undefined }),
}));

vi.mock("../../header-footer-pictures", () => ({
  useDocumentPictures: () => (documents: readonly unknown[]) => (
    <span data-testid="template-picture">{documents.length}</span>
  ),
}));

const actions = vi.hoisted(() => ({
  run: vi.fn(async (action: { collection: string }) => ({
    dryRun: false,
    kind: "create-template",
    template: {
      id: `new-${action.collection}`,
      title: "x",
      collection: action.collection,
      status: "draft",
    },
    refusals: [],
  })),
}));
vi.mock("../../entry-designs-client", async importOriginal => ({
  ...(await importOriginal<typeof import("../../entry-designs-client")>()),
  // A dry run, which the dialog asks as it opens, accepts and starts from
  // Article; anything else is the create, recorded.
  runTemplateAction: (action: { collection: string }, dryRun?: boolean) =>
    dryRun === true
      ? Promise.resolve({
          dryRun: true,
          kind: "create-template",
          refusals: [],
          start: "article",
        })
      : actions.run(action),
}));

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@nextlyhq/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/ui")>()),
  toast: toasts,
}));

Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

const { CollectionTemplatesGroup } = await import(
  "./collection-templates-group"
);

const template = (
  id: string,
  collection: string,
  label: string,
  extra = {}
) => ({
  id,
  title: label,
  collection,
  collectionLabel: label,
  alternate: false,
  published: true,
  document: { formatVersion: 1, kind: "template", nodes: [] },
  use: { entries: 10, total: 10, own: 0 },
  address: "/blog",
  ...extra,
});

const folds = { folded: new Set<string>(), onFold: vi.fn() };
/** Whether the author may create a template, as the panel read says. */
let mayCreate = true;

beforeEach(() => {
  mayCreate = true;
  routeReads.length = 0;
  navigated.length = 0;
  folds.folded = new Set();
  folds.onFold.mockClear();
  actions.run.mockClear();
  toasts.error.mockClear();
  panel = {
    data: {
      items: [
        template("t1", "posts", "Blog post"),
        template("t2", "events", "Event", {
          use: { entries: 1, total: 1, own: 0 },
          published: false,
        }),
      ],
      meta: {
        templatesCollection: "templates",
        canCreateTemplates: mayCreate,
        definitions: {},
        // Products is shown by the site's own route, so it has pages but
        // the page builder has no address for it yet.
        withPages: [
          { collection: "events", label: "Event", address: null },
          { collection: "posts", label: "Blog post", address: "/blog" },
          { collection: "products", label: "Product", address: null },
        ],
      },
    },
  };
  choices = {
    data: {
      items: [
        { slug: "events", label: "Events", singular: "Event" },
        { slug: "posts", label: "Blog posts", singular: "Blog post" },
        { slug: "products", label: "Products", singular: "Product" },
      ],
      meta: {},
    },
  };
});
afterEach(cleanup);

/** The dialog's Create, once the site's dry run has let it be pressed. */
async function createButton(dialog: HTMLElement): Promise<HTMLElement> {
  const button = within(dialog).getByRole("button", {
    name: "Create and open builder",
  });
  await vi.waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  return button;
}

function rows(): HTMLElement[] {
  return within(
    screen.getByRole("list", { name: "Collection templates" })
  ).getAllByRole("listitem");
}

describe("the Collection templates group", () => {
  it("shows each template's picture, its collection and the entries it draws", () => {
    render(<CollectionTemplatesGroup folds={folds} />);
    expect(rows().map(row => row.textContent)).toEqual([
      expect.stringContaining("Blog postUsed by 10 entries"),
      expect.stringContaining("EventUsed by 1 entry · Draft"),
      expect.stringContaining("New collection template"),
    ]);
    expect(screen.getAllByTestId("template-picture")).toHaveLength(2);
  });

  it("marks every template Linked, said after its collection", () => {
    render(<CollectionTemplatesGroup folds={folds} />);
    const blog = screen.getByRole("button", { name: /^Blog post/ });
    expect(blog.querySelector(".nx-reuse-mark")?.textContent).toBe("Linked");
    expect(
      document.getElementById(blog.getAttribute("aria-describedby") ?? "")
        ?.textContent
    ).toBe("Linked");
    expect(
      screen
        .getByRole("button", { name: /^Event/ })
        .querySelector(".nx-reuse-mark")
    ).not.toBeNull();
  });

  it("marks a template whose collection has no address, from the panel's one read", () => {
    panel = {
      data: {
        items: [
          template("t1", "posts", "Blog post", { address: null }),
          template("t2", "events", "Event", {
            use: { entries: 1, total: 1, own: 0 },
            published: false,
          }),
        ],
        meta: {
          templatesCollection: "templates",
          canCreateTemplates: true,
          definitions: {},
          withPages: [
            { collection: "products", label: "Product", address: null },
          ],
        },
      },
    };
    render(<CollectionTemplatesGroup folds={folds} />);
    expect(rows().map(row => row.textContent)).toEqual([
      expect.stringContaining("Blog postUsed by 10 entries · No address"),
      expect.stringContaining("EventUsed by 1 entry · Draft"),
      expect.stringContaining("New collection template"),
    ]);
    expect(rows()[1]?.textContent).not.toContain("No address");
    // No read per row: the panel's read and the collection choices alone.
    expect([...new Set(routeReads.map(r => r.path))].sort()).toEqual([
      "/templates/collection-choices",
      "/templates/panel",
    ]);
  });

  it("opens a template in the builder", async () => {
    render(<CollectionTemplatesGroup folds={folds} />);
    await userEvent.click(screen.getByRole("button", { name: /^Blog post/ }));
    expect(navigated).toEqual(["/admin/collections/templates/t1/builder"]);
  });

  it("offers a first template for collections with none, asked for in the dialog, and opens it once made", async () => {
    const { rerender } = render(<CollectionTemplatesGroup folds={folds} />);
    await userEvent.click(
      screen.getByRole("button", { name: /New collection template/ })
    );
    // A first template for Products, then another for each collection
    // that has its default.
    expect(
      screen.getAllByRole("menuitem").map(entry => entry.textContent)
    ).toEqual([
      "Products",
      "Another template for events…",
      "Another template for blog posts…",
    ]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Products" }));
    // The dialog, named for one product; nothing is made until it is confirmed.
    const dialog = await screen.findByRole("dialog", {
      name: "Design how each product looks",
    });
    expect(actions.run).not.toHaveBeenCalled();
    await userEvent.click(await createButton(dialog));
    // A collection the site's own route shows, with no page builder address
    // yet: offered filled with its own name to someone who may manage
    // template routing, and sent.
    expect(actions.run).toHaveBeenCalledWith({
      kind: "create-template",
      collection: "products",
      start: "article",
      address: "/products",
    });
    await vi.waitFor(() =>
      expect(navigated).toEqual([
        "/admin/collections/templates/new-products/builder",
      ])
    );
    // The builder did not open, and the panel's reads come back with the
    // template listed: the dialog stays, offering the template it made.
    choices = {
      data: {
        items: [
          { slug: "events", label: "Events", singular: "Event" },
          { slug: "posts", label: "Blog posts", singular: "Blog post" },
        ],
        meta: {},
      },
    };
    rerender(<CollectionTemplatesGroup folds={folds} />);
    expect(
      within(
        screen.getByRole("dialog", { name: "Design how each product looks" })
      ).getByRole("button", { name: "Open the x template" })
    ).toBeTruthy();
  });

  it("offers no new template to an author who may not make one", () => {
    choices = { error: Object.assign(new Error("No"), { status: 403 }) };
    render(<CollectionTemplatesGroup folds={folds} />);
    expect(
      screen.queryByRole("button", { name: /New collection template/ })
    ).toBeNull();
    cleanup();
    choices = {
      data: {
        items: [{ slug: "posts", label: "Blog posts", singular: "Blog post" }],
        meta: {},
      },
    };
    mayCreate = false;
    panel = {
      data: {
        items: [template("t1", "posts", "Blog post")],
        meta: {
          templatesCollection: "templates",
          canCreateTemplates: false,
          definitions: {},
          withPages: [
            { collection: "posts", label: "Blog post", address: "/blog" },
          ],
        },
      },
    };
    render(<CollectionTemplatesGroup folds={folds} />);
    expect(
      screen.queryByRole("button", { name: /New collection template/ })
    ).toBeNull();
  });

  it("lists a collection's alternates after its default, by their own names, the default marked", () => {
    panel = {
      data: {
        items: [
          template("t1", "posts", "Blog post", { title: "Blog post" }),
          template("a1", "posts", "Blog post", {
            title: "Blog post · Featured",
            alternate: true,
            use: { entries: 3, total: 10, own: 0, picked: 0 },
          }),
          template("t2", "events", "Event"),
        ],
        meta: {
          templatesCollection: "templates",
          canCreateTemplates: true,
          definitions: {},
          withPages: [],
        },
      },
    };
    render(<CollectionTemplatesGroup folds={folds} />);
    expect(rows().map(row => row.textContent)).toEqual([
      expect.stringContaining("Blog postDefault · Used by 10 entries"),
      expect.stringContaining("Blog post · FeaturedUsed by 3 entries"),
      // A collection with its default alone is not marked.
      expect.stringMatching(/EventUsed by 10 entries(?!.*Default)/),
    ]);
    // A narrow panel cuts the note short; its whole text is its title.
    expect(
      screen.getByText("Default · Used by 10 entries").getAttribute("title")
    ).toBe("Default · Used by 10 entries");
  });

  it("asks another template's name in the dialog, with no address, and makes it under that name", async () => {
    panel = {
      data: {
        items: [template("t1", "posts", "Blog post", { title: "Blog post" })],
        meta: {
          templatesCollection: "templates",
          canCreateTemplates: true,
          definitions: {},
          withPages: [
            { collection: "posts", label: "Blog post", address: "/blog" },
          ],
        },
      },
    };
    choices = {
      data: {
        items: [{ slug: "posts", label: "Blog posts", singular: "Blog post" }],
        meta: {},
      },
    };
    render(<CollectionTemplatesGroup folds={folds} />);
    await userEvent.click(
      screen.getByRole("button", { name: /New collection template/ })
    );
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Another template for blog posts…" })
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Another template for blog posts",
    });
    expect(
      within(dialog).queryByRole("textbox", { name: "Address" })
    ).toBeNull();
    // Nothing to make until it is named.
    expect(
      within(dialog)
        .getByRole("button", { name: "Create and open builder" })
        .hasAttribute("disabled")
    ).toBe(true);
    await userEvent.type(
      within(dialog).getByRole("textbox", { name: "Name" }),
      "Blog post · Featured"
    );
    await userEvent.click(await createButton(dialog));
    expect(actions.run).toHaveBeenCalledWith({
      kind: "create-template",
      collection: "posts",
      start: "article",
      title: "Blog post · Featured",
    });
  });

  it("offers no new template to an author who may change templates but not create one", () => {
    mayCreate = false;
    panel = {
      data: {
        items: [template("t1", "posts", "Blog post")],
        meta: {
          templatesCollection: "templates",
          canCreateTemplates: false,
          definitions: {},
          withPages: [],
        },
      },
    };
    render(<CollectionTemplatesGroup folds={folds} />);
    expect(
      screen.queryByRole("button", { name: /New collection template/ })
    ).toBeNull();
  });

  it("explains templates when there are none, and offers one for each collection that has pages", async () => {
    panel = {
      data: {
        items: [],
        meta: {
          templatesCollection: "templates",
          canCreateTemplates: true,
          definitions: {},
          withPages: [
            { collection: "articles", label: "Article", address: "/articles" },
            { collection: "posts", label: "Blog post", address: "/blog" },
          ],
        },
      },
    };
    choices = {
      data: {
        items: [
          { slug: "articles", label: "Articles", singular: "Article" },
          { slug: "posts", label: "Blog posts", singular: "Blog post" },
          { slug: "products", label: "Products", singular: "Product" },
        ],
        meta: {},
      },
    };
    const { container } = render(<CollectionTemplatesGroup folds={folds} />);
    expect(
      screen.getByText(
        "Each article can have its own page on your site, all with one shared design. Design it once, and every article follows."
      )
    ).toBeTruthy();
    // The picture: the form, the shared design, and the page at the first
    // collection's real address.
    const picture = container.querySelector("[data-template-intro-picture]");
    expect(picture?.textContent).toBe(
      "Article formShared design/articles/helloIts page"
    );
    expect(
      screen
        .getAllByRole("button", { name: /^Design how each/ })
        .map(button => button.textContent)
    ).toEqual([
      "Design how each article looks",
      "Design how each blog post looks",
    ]);
    // Each collection it would list is already offered above, so the
    // menu is not drawn a second time.
    expect(
      screen.queryByRole("button", { name: /New collection template/ })
    ).toBeNull();
    expect(
      screen.queryByText("Design every entry of a collection at once.")
    ).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Design how each blog post looks" })
    );
    // The dialog, with the address the collection's code sets, read-only.
    const dialog = await screen.findByRole("dialog", {
      name: "Design how each blog post looks",
    });
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(
      within(dialog).getByText(
        "Each blog post gets a page at /blog/<blog post address>. Set in code by your developer."
      )
    ).toBeTruthy();
    expect(actions.run).not.toHaveBeenCalled();
    await userEvent.click(await createButton(dialog));
    expect(actions.run).toHaveBeenCalledTimes(1);
    expect(actions.run).toHaveBeenCalledWith({
      kind: "create-template",
      collection: "posts",
      start: "article",
    });
    await vi.waitFor(() =>
      expect(navigated).toEqual([
        "/admin/collections/templates/new-posts/builder",
      ])
    );
    // Where the builder did not open, the dialog offers the template it
    // made; closed, every collection stays on offer.
    expect(
      within(dialog).getByRole("button", { name: "Open the x template" })
    ).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(
      screen.getAllByRole("button", { name: /^Design how each/ })
    ).toHaveLength(2);
  });

  it("keeps the dialog, and the template it made, when the group goes from none to one", async () => {
    panel = {
      data: {
        items: [],
        meta: {
          templatesCollection: "templates",
          canCreateTemplates: true,
          definitions: {},
          withPages: [
            { collection: "posts", label: "Blog post", address: "/blog" },
          ],
        },
      },
    };
    const { rerender } = render(<CollectionTemplatesGroup folds={folds} />);
    await userEvent.click(
      screen.getByRole("button", { name: "Design how each blog post looks" })
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Design how each blog post looks",
    });
    await userEvent.click(await createButton(dialog));
    await vi.waitFor(() => expect(navigated).toHaveLength(1));
    // The builder did not open, and the panel's read comes back with the
    // template it made listed: the group now draws rows.
    panel = {
      data: {
        items: [template("new-posts", "posts", "Blog post")],
        meta: {
          templatesCollection: "templates",
          canCreateTemplates: true,
          definitions: {},
          withPages: [
            { collection: "posts", label: "Blog post", address: "/blog" },
          ],
        },
      },
    };
    rerender(<CollectionTemplatesGroup folds={folds} />);
    expect(
      within(
        screen.getByRole("dialog", { name: "Design how each blog post looks" })
      ).getByRole("button", { name: "Open the x template" })
    ).toBeTruthy();
  });

  it("explains templates for any entry, with no offer and no menu, where no collection has pages", () => {
    panel = {
      data: {
        items: [],
        meta: {
          templatesCollection: "templates",
          canCreateTemplates: true,
          definitions: {},
          withPages: [],
        },
      },
    };
    const { container } = render(<CollectionTemplatesGroup folds={folds} />);
    expect(
      screen.getByText(
        "Each entry can have its own page on your site, all with one shared design. Design it once, and every entry follows."
      )
    ).toBeTruthy();
    expect(
      container.querySelector("[data-template-intro-picture]")?.textContent
    ).toBe("Entry formShared design/…/helloIts page");
    expect(
      screen.queryByRole("button", { name: /^Design how each/ })
    ).toBeNull();
    // Products has no public address, so nothing suggests it a template.
    expect(
      screen.queryByRole("button", { name: /New collection template/ })
    ).toBeNull();
  });

  it("offers no ‘Design how each’ button to an author who may not make a template", () => {
    panel = {
      data: {
        items: [],
        meta: {
          templatesCollection: "templates",
          canCreateTemplates: false,
          definitions: {},
          withPages: [
            { collection: "posts", label: "Blog post", address: "/blog" },
          ],
        },
      },
    };
    render(<CollectionTemplatesGroup folds={folds} />);
    expect(
      screen.getByText(/Each blog post can have its own page/)
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^Design how each/ })
    ).toBeNull();
  });

  it("offers in the menu only the collections with an address and no template, never one with no address", async () => {
    // Posts has a template; Articles' address is declared in code, Stories'
    // is the site's own (no page builder address yet); Products has none.
    panel = {
      data: {
        items: [template("t1", "posts", "Blog post")],
        meta: {
          templatesCollection: "templates",
          canCreateTemplates: true,
          definitions: {},
          withPages: [
            { collection: "articles", label: "Article", address: "/articles" },
            { collection: "posts", label: "Blog post", address: "/blog" },
            { collection: "stories", label: "Story", address: null },
          ],
        },
      },
    };
    choices = {
      data: {
        items: [
          { slug: "articles", label: "Articles", singular: "Article" },
          { slug: "posts", label: "Blog posts", singular: "Blog post" },
          { slug: "products", label: "Products", singular: "Product" },
          { slug: "stories", label: "Stories", singular: "Story" },
        ],
        meta: {},
      },
    };
    render(<CollectionTemplatesGroup folds={folds} />);
    await userEvent.click(
      screen.getByRole("button", { name: /New collection template/ })
    );
    const menu = screen.getByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map(entry => entry.textContent)
    ).toEqual(["Articles", "Stories", "Another template for blog posts…"]);
    // No second list of the collections a template is not meant for.
    expect(within(menu).queryByRole("group")).toBeNull();
    expect(within(menu).queryByText("Other collections")).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "Stories" }));
    // The site's own route serves it, so the page builder has no address
    // for it yet: the dialog offers one for typing to someone who may
    // manage template routing.
    const dialog = await screen.findByRole("dialog", {
      name: "Design how each story looks",
    });
    expect(
      within(dialog).getByRole("textbox", { name: "Address" })
    ).toBeTruthy();
    expect(actions.run).not.toHaveBeenCalled();
  });

  it("offers no first template where every collection without one has no address, only another for the one with its default", async () => {
    panel = {
      data: {
        items: [template("t1", "posts", "Blog post")],
        meta: {
          templatesCollection: "templates",
          canCreateTemplates: true,
          definitions: {},
          withPages: [
            { collection: "posts", label: "Blog post", address: "/blog" },
          ],
        },
      },
    };
    choices = {
      data: {
        items: [
          { slug: "posts", label: "Blog posts", singular: "Blog post" },
          { slug: "categories", label: "Categories", singular: "Category" },
        ],
        meta: {},
      },
    };
    render(<CollectionTemplatesGroup folds={folds} />);
    // The template's own row is there, so the group is drawn.
    expect(screen.getByText("Blog post")).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: /New collection template/ })
    );
    expect(
      screen.getAllByRole("menuitem").map(entry => entry.textContent)
    ).toEqual(["Another template for blog posts…"]);
  });

  it("is hidden from an author who may not read templates", () => {
    panel = { error: Object.assign(new Error("No"), { status: 403 }) };
    const { container } = render(<CollectionTemplatesGroup folds={folds} />);
    expect(container.textContent).toBe("");
  });

  it("folds", async () => {
    render(<CollectionTemplatesGroup folds={folds} />);
    await act(async () => {
      await userEvent.click(
        screen.getByRole("button", { name: "Collection templates, 2" })
      );
    });
    expect(folds.onFold).toHaveBeenCalledWith("collection-templates", true);
  });
});
