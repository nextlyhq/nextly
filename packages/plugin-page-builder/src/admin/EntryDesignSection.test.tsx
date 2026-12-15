// @vitest-environment jsdom

/**
 * The Design card of an entry's side panel: what it says in each state the
 * read can answer, which template action each control runs, that its Preview
 * opens the document's preview beside the form where the editor offers that,
 * that it draws nothing where it does not apply, so the panel leaves no
 * heading, that removing an own design or making it a template is offered
 * only once its dry run says the site would accept it, that an entry picks
 * among its collection's templates, the default first, and that nothing
 * offers an entry a new design of its own.
 *
 * The read and the route are replaced by recorders; what the route answers
 * on a real site is the integration suite's.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type {
  EntryDesignItem,
  EntryDesignsResponse,
} from "../templates/entry-designs-contract";

const writes: { action: Record<string, unknown> }[] = [];
let writeAnswer: () => Promise<unknown> = () =>
  Promise.resolve({ message: "", item: {} });
/** The actions sent as dry runs, kept apart from the writes they precede. */
const dryRuns: Record<string, unknown>[] = [];
let dryRunAnswer: () => Promise<unknown> = () => judged([]);

/** A dry run's answer, refusing in `refusals`' words or accepting. */
function judged(refusals: string[]): Promise<unknown> {
  return Promise.resolve({
    message: "",
    item: { dryRun: true, kind: "remove-entry-design", refusals },
  });
}
let read: {
  data: EntryDesignsResponse | undefined;
  error: Error | null;
} = { data: undefined, error: null };
const refetch = vi.fn();
/** The surrounding document's saved state, as the editor reports it. */
let documentStatus: { status: string; hasWorkingDraft: boolean } | null = {
  status: "published",
  hasWorkingDraft: false,
};
/** What a fresh read of the entry's design answers, as "View page" asks. */
let freshRead: () => Promise<unknown> = () => Promise.resolve(undefined);
const navigated: string[] = [];
const toasts = { success: vi.fn(), error: vi.fn() };

const asked: string[] = [];

/** What the admin's preference store holds, by key, for this case. */
const stored = new Map<string, string>();

/** The surrounding editor's preview, as `useDocumentPreview` answers it. */
let documentPreview: {
  open: ReturnType<typeof vi.fn>;
  openBeside?: ReturnType<typeof vi.fn>;
} | null = null;

/** What the routing read answers: whether the caller may manage routing. */
let routing: {
  data: { mayManageRouting: boolean } | undefined;
  error: Error | null;
} = { data: { mayManageRouting: true }, error: null };

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  usePluginRoute: ({ path }: { path: string }) => {
    asked.push(path);
    if (path === "/templates/routing") {
      return { ...routing, pending: false, fetching: false, refetch };
    }
    return { ...read, pending: false, fetching: false, refetch };
  },
  writePluginRoute: (args: {
    body: { action: Record<string, unknown>; dryRun?: boolean };
  }) => {
    if (args.body.dryRun === true) {
      dryRuns.push(args.body.action);
      return dryRunAnswer();
    }
    writes.push(args.body);
    return writeAnswer();
  },
  readPluginRoute: () => freshRead(),
  useDocumentStatus: () => documentStatus,
  navigateTo: (to: string) => {
    navigated.push(to);
  },
  apiErrorMessage: (error: Error, fallback: string) =>
    error.message === "" ? fallback : error.message,
  useDocumentPreview: () => documentPreview,
  useCurrentUserId: () => "u1",
  devicePreferenceStore: (key: string) => ({
    read: () => stored.get(key) ?? null,
    write: (value: string) => {
      stored.set(key, value);
    },
  }),
}));

vi.mock("@nextlyhq/ui", async importOriginal => {
  const real = await importOriginal<Record<string, unknown>>();
  return { ...real, toast: toasts };
});

const { EntryDesignSection, entryDesignStateOf } = await import(
  "./EntryDesignSection"
);
const { TemplateIntro } = await import("./TemplateIntro");
const { rememberedEntry, templatePreviewStore } = await import(
  "./editor/templates/template-preview-memory"
);

/** The entry the builder will preview template `id` with, for this author. */
const previewedWith = (id: string) =>
  rememberedEntry(templatePreviewStore("u1"), id);

/** A read's answer for Posts, with the template and own designs given. */
function answer(
  overrides: {
    template?: EntryDesignsResponse["meta"]["template"];
    items?: EntryDesignItem[];
    templateAllowed?: boolean;
    templateReadable?: boolean;
    mayCreateTemplate?: boolean;
    alternates?: EntryDesignsResponse["meta"]["alternates"];
    picks?: EntryDesignsResponse["meta"]["picks"];
    mayPick?: boolean;
    mayMakeTemplate?: boolean;
    servedBySite?: EntryDesignsResponse["meta"]["servedBySite"];
    address?: string | null;
    entryPage?: string | null;
    hasPages?: boolean;
    names?: EntryDesignsResponse["meta"]["names"];
  } = {}
): EntryDesignsResponse {
  const { items = [], template: given, ...rest } = overrides;
  const template =
    given === undefined
      ? ({ id: "t1", title: "Blog post", status: "published" } as const)
      : given;
  return {
    items,
    meta: {
      total: items.length,
      page: 1,
      limit: 500,
      totalPages: items.length === 0 ? 0 : 1,
      hasNext: false,
      hasPrev: false,
      template,
      templateReadable: true,
      templateAllowed: true,
      // As the route answers them: a template to create only where there is
      // none, a pick only where there is a default.
      mayCreateTemplate: template === null,
      alternates: [],
      picks: {},
      mayPick: template !== null,
      mayMakeTemplate: true,
      servedBySite: null,
      // Served by the page builder unless a test takes the address away.
      address: "/blog",
      entryPage: null,
      entry: "p1",
      templatesCollection: "templates",
      names: { singular: "Post", plural: "Posts" },
      collection: "posts",
      // What the test states, over the route's answers above.
      ...rest,
      // As the route derives it: an address (Posts' is declared in code),
      // the site's own route, or a template give the collection pages.
      hasPages:
        rest.hasPages ??
        ((rest.address === undefined ? "/blog" : rest.address) !== null ||
          (rest.servedBySite ?? null) !== null ||
          template !== null),
    },
  };
}

function design(status: "draft" | "published"): EntryDesignItem {
  return {
    id: "d1",
    entryId: "p1",
    title: "Ten years of field notes",
    status,
    updatedAt: "2026-11-07T09:12:00Z",
  };
}

function section(actionsDisabled = false) {
  return render(
    <EntryDesignSection
      collectionSlug="posts"
      entryId="p1"
      documentLock={{ readOnly: actionsDisabled, actionsDisabled }}
      mayWrite={() => !actionsDisabled}
      documentChanged={() => {}}
    />
  );
}

beforeEach(() => {
  stored.clear();
  asked.length = 0;
  writes.length = 0;
  dryRuns.length = 0;
  dryRunAnswer = () => judged([]);
  navigated.length = 0;
  refetch.mockReset();
  documentStatus = { status: "published", hasWorkingDraft: false };
  freshRead = () => Promise.resolve(undefined);
  toasts.success.mockReset();
  toasts.error.mockReset();
  writeAnswer = () => Promise.resolve({ message: "", item: {} });
  documentPreview = { open: vi.fn(), openBeside: vi.fn() };
});

afterEach(() => {
  cleanup();
  read = { data: undefined, error: null };
  routing = { data: { mayManageRouting: true }, error: null };
});

/** Words that offered a new own design, which no state says any more. */
const GIVE = /its own design$|Give this/;

beforeAll(() => {
  // Radix Select measures and captures the pointer; jsdom does neither.
  const proto = Element.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture = () => false;
  proto.releasePointerCapture = () => {};
  proto.scrollIntoView = () => {};
});

/** Posts' alternates, as the read lists them by name. */
const ALTERNATES = [
  { id: "a1", title: "Blog post · Featured", status: "published" },
  { id: "a2", title: "Blog post · Long read", status: "draft" },
] as const;

/** Open the card's template picker, by its name. */
async function openPicker(): Promise<HTMLElement> {
  const trigger = screen.getByRole("combobox", { name: "Collection template" });
  await act(async () => {
    fireEvent.keyDown(trigger, { key: "Enter" });
  });
  return trigger;
}

describe("the entry's Design section", () => {
  it("draws nothing until the read has answered, so no empty heading shows", () => {
    const { container } = section();
    expect(container.innerHTML).toBe("");
  });

  it("draws nothing for a collection that cannot have a template", () => {
    read = {
      data: answer({ template: null, templateAllowed: false }),
      error: null,
    };
    const { container } = section();
    expect(container.innerHTML).toBe("");
  });

  it("says Shown with: Blog post, with Edit template, which opens the template previewing this post", async () => {
    read = { data: answer(), error: null };
    section();

    // The card's heading, so a reader moving by headings reaches the name.
    const heading = screen.getByRole("heading", {
      name: "Shown with: Blog post",
    });
    // The side panel is narrow: the name wraps, never cut to "Blog…".
    expect(heading.className).not.toMatch(/\btruncate\b/);
    expect(heading.className).toMatch(/\bbreak-words\b/);
    // Edit template leads the row under the name, Preview after it.
    const row = screen.getByRole("button", { name: "Edit template" })
      .parentElement as HTMLElement;
    expect(
      within(row)
        .getAllByRole("button")
        .map(button => button.textContent)
    ).toEqual(["Edit template", "Preview"]);
    // No sentence under the line, and no own design on its face.
    expect(screen.queryByText(/Every post uses it/)).toBeNull();
    expect(screen.queryByText(GIVE)).toBeNull();

    expect(previewedWith("t1")).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Edit template" }));
    expect(navigated).toEqual(["/admin/collections/templates/t1/builder"]);
    // The builder previews the post it was opened from.
    expect(previewedWith("t1")).toBe("p1");
  });

  it("offers no design of its own in any state, and no menu to hold one", () => {
    const states = [
      answer(),
      answer({ alternates: [...ALTERNATES] }),
      answer({ template: { id: "t1", title: "Blog post", status: "draft" } }),
      answer({ items: [design("published")] }),
      answer({ items: [design("draft")] }),
      answer({ address: null }),
    ];
    for (const data of states) {
      read = { data, error: null };
      const { unmount } = section();
      expect(screen.queryByText(GIVE)).toBeNull();
      expect(
        screen.queryByRole("button", { name: "More design actions" })
      ).toBeNull();
      unmount();
    }
  });

  it("draws nothing where the templates were withheld from the reader", () => {
    // Not "no published template": the read could not say what is stored.
    read = {
      data: answer({ template: null, templateReadable: false }),
      error: null,
    };
    const { container } = section();
    expect(container.innerHTML).toBe("");
  });

  it("asks about this entry alone, never the collection's capped list", () => {
    read = { data: answer(), error: null };
    section();
    expect([...new Set(asked)]).toEqual([
      "/templates/entry-designs?collection=posts&entry=p1",
    ]);
  });

  it("ends the line with View page, the entry's own page, where it has one", () => {
    read = { data: answer({ entryPage: "/blog/hello" }), error: null };
    section();
    const page = screen.getByRole("link", { name: "View page" });
    expect(page.getAttribute("href")).toBe("/blog/hello");
    expect(page.getAttribute("target")).toBe("_blank");
    // Readable whatever the site's brand colour: the text colour, and
    // underlined at rest, as the admin's other small links are.
    const classes = page.className.split(/\s+/);
    expect(classes).toContain("text-foreground");
    expect(classes).toContain("underline");
    expect(classes).not.toContain("text-primary");
  });

  it("goes, when pressed, to the page as the site answers it now: a slug saved since is followed", async () => {
    // Saved on a published post of a collection without drafts: its state
    // did not change, so only the press can know the new address.
    read = { data: answer({ entryPage: "/blog/hello" }), error: null };
    freshRead = () =>
      Promise.resolve(answer({ entryPage: "/blog/hello-again" }));
    const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as never);
    section();
    fireEvent.click(screen.getByRole("link", { name: "View page" }));
    // Opened at once, while the press is the browser's to allow.
    expect(open).toHaveBeenCalledWith("", "_blank");
    expect(tab.opener).toBeNull();
    await waitFor(() => expect(tab.location.href).toBe("/blog/hello-again"));
    open.mockRestore();
  });

  it("leaves the link to open its own address where the browser refuses the tab", () => {
    read = { data: answer({ entryPage: "/blog/hello" }), error: null };
    let asked = 0;
    freshRead = () => {
      asked += 1;
      return Promise.resolve(answer({ entryPage: "/blog/hello" }));
    };
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    section();
    // Not prevented: the link's own navigation goes ahead.
    expect(
      fireEvent.click(screen.getByRole("link", { name: "View page" }))
    ).toBe(true);
    expect(asked).toBe(0);
    open.mockRestore();
  });

  it("says, when pressed, that the post has no page now, and closes the tab", async () => {
    read = { data: answer({ entryPage: "/blog/hello" }), error: null };
    freshRead = () => Promise.resolve(answer({ entryPage: null }));
    const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as never);
    section();
    fireEvent.click(screen.getByRole("link", { name: "View page" }));
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "This post has no page on the site now."
      )
    );
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.href).toBe("");
    open.mockRestore();
  });

  it("says, when the fresh read fails, that the address couldn't be checked, never that the page is gone", async () => {
    read = { data: answer({ entryPage: "/blog/hello" }), error: null };
    freshRead = () => Promise.reject(new Error("Failed to fetch"));
    const tab = { opener: {}, location: { href: "" }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as never);
    section();
    fireEvent.click(screen.getByRole("link", { name: "View page" }));
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "The address of this post's page couldn't be checked. Try again."
      )
    );
    expect(toasts.error).not.toHaveBeenCalledWith(
      "This post has no page on the site now."
    );
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.href).toBe("");
    open.mockRestore();
  });

  it("reads the card again when the document's saved state changes, and not before", () => {
    read = { data: answer({ entryPage: "/blog/hello" }), error: null };
    const view = section();
    expect(refetch).not.toHaveBeenCalled();
    // Drawn again with the same state: nothing to read.
    view.rerender(
      <EntryDesignSection
        collectionSlug="posts"
        entryId="p1"
        documentLock={{ readOnly: false, actionsDisabled: false }}
        mayWrite={() => true}
        documentChanged={() => {}}
      />
    );
    expect(refetch).not.toHaveBeenCalled();
    // Unpublished: where its page is may have changed.
    documentStatus = { status: "draft", hasWorkingDraft: false };
    view.rerender(
      <EntryDesignSection
        collectionSlug="posts"
        entryId="p1"
        documentLock={{ readOnly: false, actionsDisabled: false }}
        mayWrite={() => true}
        documentChanged={() => {}}
      />
    );
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("offers no View page where the entry has no page of its own", () => {
    read = { data: answer(), error: null };
    section();
    expect(screen.queryByRole("link", { name: "View page" })).toBeNull();
  });

  it("names the template plainly, with no picker, where the collection has only its default", () => {
    read = { data: answer(), error: null };
    section();
    expect(
      screen.queryByRole("combobox", { name: "Collection template" })
    ).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Shown with: Blog post" })
    ).toBeTruthy();
  });

  it("picks among the templates in place of the name, the default first and named so, then the alternates by name", async () => {
    read = { data: answer({ alternates: [...ALTERNATES] }), error: null };
    section();
    const trigger = await openPicker();
    expect(trigger.textContent).toBe("Blog post (default)");
    expect(screen.getAllByRole("option").map(o => o.textContent)).toEqual([
      "Blog post (default)",
      "Blog post · Featured",
      "Blog post · Long read",
    ]);
    await act(async () => {
      fireEvent.click(
        screen.getByRole("option", { name: "Blog post · Featured" })
      );
    });
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(writes).toEqual([
      {
        action: {
          kind: "pick-entry-template",
          collection: "posts",
          entry: "p1",
          template: "a1",
        },
      },
    ]);
    expect(toasts.success).toHaveBeenCalledWith(
      "Now shown with Blog post · Featured"
    );
  });

  it("shows the picked template, edits it, and picks the default back as none", async () => {
    read = {
      data: answer({ alternates: [...ALTERNATES], picks: { p1: "a1" } }),
      error: null,
    };
    section();
    const trigger = await openPicker();
    expect(trigger.textContent).toBe("Blog post · Featured");
    await act(async () => {
      fireEvent.click(
        screen.getByRole("option", { name: "Blog post (default)" })
      );
    });
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.action).toEqual({
      kind: "pick-entry-template",
      collection: "posts",
      entry: "p1",
      template: null,
    });
    fireEvent.click(screen.getByRole("button", { name: "Edit template" }));
    expect(navigated).toEqual(["/admin/collections/templates/a1/builder"]);
  });

  it("says a picked template not published yet leaves the default drawing the entry", () => {
    read = {
      data: answer({ alternates: [...ALTERNATES], picks: { p1: "a2" } }),
      error: null,
    };
    section();
    expect(screen.getByText("Draft")).toBeTruthy();
    expect(
      screen.getByText(
        "Blog post · Long read isn't published yet. Visitors see the Blog post template until it is."
      )
    ).toBeTruthy();
  });

  it("names the picked template plainly to an author who may not update the entry", () => {
    read = {
      data: answer({
        alternates: [...ALTERNATES],
        picks: { p1: "a1" },
        mayPick: false,
      }),
      error: null,
    };
    section();
    expect(
      screen.queryByRole("combobox", { name: "Collection template" })
    ).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Shown with: Blog post · Featured" })
    ).toBeTruthy();
  });

  it("holds the picker while the document's changes are held", () => {
    read = { data: answer({ alternates: [...ALTERNATES] }), error: null };
    section(true);
    expect(
      screen
        .getByRole("combobox", { name: "Collection template" })
        .hasAttribute("disabled")
    ).toBe(true);
  });

  it("says a refused pick in the site's own words, and keeps what is stored", async () => {
    read = { data: answer({ alternates: [...ALTERNATES] }), error: null };
    writeAnswer = () =>
      Promise.reject(new Error('That is not one of the templates of "posts".'));
    section();
    await openPicker();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("option", { name: "Blog post · Featured" })
      );
    });
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        'That is not one of the templates of "posts".'
      )
    );
    expect(refetch).not.toHaveBeenCalled();
    expect(
      screen.getByRole("combobox", { name: "Collection template" }).textContent
    ).toBe("Blog post (default)");
  });

  it("says visitors still see the template while the own design is not published", () => {
    read = { data: answer({ items: [design("draft")] }), error: null };
    section();

    // One pill, dashed, saying it is not published: never a second status.
    expect(screen.getByText("Own design · not published")).toBeTruthy();
    expect(screen.queryByText("Own design")).toBeNull();
    expect(
      screen.getByText(
        "Visitors still see the Blog post template until you publish this design."
      )
    ).toBeTruthy();
    // Not the template's card: it names no template as the design.
    expect(screen.queryByText(/Shown with/)).toBeNull();
    expect(screen.getByRole("button", { name: "Preview" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Edit design" }));
    expect(navigated).toEqual(["/admin/collections/templates/d1/builder"]);
  });

  it("says visitors see a published own design", () => {
    read = { data: answer({ items: [design("published")] }), error: null };
    section();
    expect(screen.getByText("Own design")).toBeTruthy();
    expect(
      screen.getByText(
        "Visitors see this post's own design. Changes to the Blog post template don't reach it."
      )
    ).toBeTruthy();
    expect(
      screen.getByText("Deleting this post deletes its own design too.")
    ).toBeTruthy();
  });

  it("draws Remove own design… in the destructive text pairing that passes AA in both schemes", () => {
    read = { data: answer({ items: [design("published")] }), error: null };
    section();
    const classes = screen
      .getByRole("button", { name: "Remove own design…" })
      .className.split(/\s+/);
    // The base red alone is under 4.5:1 on the light card; light mode reads
    // the darker shade, and dark mode the base, which passes on dark.
    expect(classes).toContain("text-destructive-700");
    expect(classes).toContain("dark:text-destructive");
    expect(classes).not.toContain("text-destructive");
  });

  it("confirms the removal in the page builder's confirming red", async () => {
    read = { data: answer({ items: [design("published")] }), error: null };
    section();
    fireEvent.click(screen.getByRole("button", { name: "Remove own design…" }));
    const classes = (await confirmButton()).className.split(/\s+/);
    // The deeper shade under the white label in light; the solid red in dark.
    expect(classes).toContain("bg-destructive-700");
    expect(classes).toContain("dark:bg-destructive-solid");
  });

  it("confirms before removing the own design, and keeps it on Keep it", async () => {
    read = { data: answer({ items: [design("published")] }), error: null };
    section();

    fireEvent.click(screen.getByRole("button", { name: "Remove own design…" }));
    expect(
      await screen.findByRole("alertdialog", {
        name: "Remove this post's own design?",
      })
    ).toBeTruthy();
    expect(
      screen.getByText(
        '"Ten years of field notes" will be shown with the Blog post template again. The own design and its history are deleted.'
      )
    ).toBeTruthy();

    // Wait for the check, so Keep it is the only thing that stops it.
    await confirmButton();
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(writes).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Remove own design…" }));
    fireEvent.click(await confirmButton());
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(writes).toEqual([
      {
        action: {
          kind: "remove-entry-design",
          collection: "posts",
          entry: "p1",
        },
      },
    ]);
    expect(toasts.success).toHaveBeenCalledWith(
      "Own design removed · shown with Blog post again"
    );
  });

  it("says Shown with: a draft template, marked Draft, with what publishing it does and Edit template", () => {
    read = {
      data: answer({
        template: { id: "t1", title: "Blog post", status: "draft" },
      }),
      error: null,
    };
    section();
    expect(
      screen.getByRole("heading", { name: "Shown with: Blog post" })
    ).toBeTruthy();
    expect(screen.getByText("Draft")).toBeTruthy();
    expect(
      screen.getByText("Posts follow it once it's published.")
    ).toBeTruthy();
    expect(screen.queryByText("Design: none yet")).toBeNull();
    // Not a page on the site yet, so there is nothing of it to preview.
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
    expect(previewedWith("t1")).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Edit template" }));
    expect(navigated).toEqual(["/admin/collections/templates/t1/builder"]);
    // The builder previews the post it was opened from.
    expect(previewedWith("t1")).toBe("p1");
  });

  it("explains collection templates where there is none, with the picture at the collection's address, and makes one", async () => {
    read = { data: answer({ template: null }), error: null };
    dryRunAnswer = () =>
      Promise.resolve({
        message: "",
        item: { dryRun: true, refusals: [], start: "article" },
      });
    writeAnswer = () =>
      Promise.resolve({
        message: "",
        item: { template: { id: "t7", title: "Post template" } },
      });
    const { container } = section();
    expect(
      screen.getByRole("heading", { name: "Design: none yet" })
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Each post can have its own page on your site, all with one shared design. Design it once, and every post follows."
      )
    ).toBeTruthy();
    expect(screen.queryByText(/isn't shown as a page on the site/)).toBeNull();
    // Post form → shared design → the page at the declared address.
    expect(
      container.querySelector("[data-template-intro-picture]")?.textContent
    ).toBe("Post formShared design/blog/hello/blog/hello");
    // Read aloud as one image, with the page's address.
    expect(
      screen.getByRole("img", {
        name: "Post form, then one shared design, then the post's page at /blog/hello",
      })
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Design how each post looks" })
    );
    // A dialog, not a template: nothing is made until it is confirmed.
    const dialog = await screen.findByRole("dialog", {
      name: "Design how each post looks",
    });
    expect(writes).toEqual([]);
    const create = await within(dialog).findByRole("button", {
      name: "Create and open builder",
    });
    await waitFor(() => expect(create.hasAttribute("disabled")).toBe(false));
    fireEvent.click(create);
    await waitFor(() => expect(navigated).toHaveLength(1));
    expect(navigated).toEqual(["/admin/collections/templates/t7/builder"]);
    expect(writes).toEqual([
      {
        action: {
          kind: "create-template",
          collection: "posts",
          start: "article",
        },
      },
    ]);
  });

  it("draws the picture without an address where none is known", () => {
    render(<TemplateIntro singular="Post" address={null} place="card" />);
    expect(
      screen.getByRole("img", {
        name: "Post form, then one shared design, then the post's page at /…/hello",
      })
    ).toBeTruthy();
  });

  it("explains, without the offer, to an author who may not create a template", () => {
    read = {
      data: answer({ template: null, mayCreateTemplate: false }),
      error: null,
    };
    section();
    expect(screen.getByText(/Each post can have its own page/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Design how each post looks" })
    ).toBeNull();
  });

  it("draws no section, and offers no template, on a collection with no public address, such as Categories", () => {
    // Everything but the address as on Posts: no template yet, and an author
    // who may make one, so only the missing address keeps the offer away.
    const facts = {
      template: null,
      mayCreateTemplate: true,
      templateAllowed: true,
      names: { singular: "Category", plural: "Categories" },
    };
    read = {
      data: answer({ ...facts, address: "/categories" }),
      error: null,
    };
    const addressed = section();
    // With an address, the same collection is offered its first template.
    expect(
      screen.getByRole("button", { name: "Design how each category looks" })
    ).toBeTruthy();
    addressed.unmount();

    read = {
      data: answer({ ...facts, address: null, servedBySite: null }),
      error: null,
    };
    const { container } = section();
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the site's own page card on a collection with only a public address in code, at the entry's address", () => {
    // No template address in code and no template: the site's own route
    // is what gives the collection pages.
    read = {
      data: answer({
        template: null,
        address: null,
        servedBySite: { address: "/blog/field-notes" },
      }),
      error: null,
    };
    section();
    expect(
      screen.getByRole("heading", { name: "Design: your site's own page" })
    ).toBeTruthy();
    expect(screen.queryByText(/isn't shown as a page on the site/)).toBeNull();
    expect(
      screen.getByText(
        /Posts are shown on the site by its own page, not by a template\. This post is at/
      )
    ).toBeTruthy();
    const link = screen.getByRole("link", { name: "/blog/field-notes" });
    expect(link.getAttribute("href")).toBe("/blog/field-notes");
    // The template stays on offer, as the way to design posts here instead.
    expect(
      screen.getByRole("button", { name: "Design how each post looks" })
    ).toBeTruthy();
  });

  it("says the site's own page shows the entry where its address is not known yet, and offers its draft template", () => {
    read = {
      data: answer({
        template: { id: "t1", title: "Blog post", status: "draft" },
        servedBySite: { address: null },
      }),
      error: null,
    };
    section();
    expect(
      screen.getByText(
        "Posts are shown on the site by its own page, not by a template."
      )
    ).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Open the Blog post template" })
    ).toBeTruthy();
  });

  it("says a failed read, with a way to ask again", () => {
    read = { data: undefined, error: new Error("offline") };
    section();
    expect(screen.getByRole("alert").textContent).toContain(
      "This design couldn't be loaded."
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalled();
  });
});

describe("a collection with no address", () => {
  const NOT_SHOWN =
    "The design is ready, but no posts are shown as pages yet: they have no address.";

  it("says no post is shown as a page yet, and offers to set the address to someone who may", () => {
    // A page named without an address is still no page to view.
    read = {
      data: answer({ address: null, entryPage: "/blog/hello" }),
      error: null,
    };
    section();
    expect(screen.queryByRole("link", { name: "View page" })).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Shown with: Blog post" })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit template" })).toBeTruthy();
    expect(screen.getByText(NOT_SHOWN)).toBeTruthy();
    // Never the line that says every post is drawn with it.
    expect(screen.queryByText(/Every post uses it/)).toBeNull();
    expect(asked).toContain("/templates/routing");

    fireEvent.click(screen.getByRole("button", { name: "Set the address" }));
    // The template's own form, where its Address is set.
    expect(navigated).toEqual(["/admin/collections/templates/t1"]);
  });

  it("says who can set it to someone who may not manage template routing", () => {
    read = { data: answer({ address: null }), error: null };
    routing = { data: { mayManageRouting: false }, error: null };
    section();
    expect(screen.getByText(NOT_SHOWN)).toBeTruthy();
    expect(
      screen.getByText(
        "Someone with the “Manage template routing” permission can set the address."
      )
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Set the address" })
    ).toBeNull();
  });

  it("offers nothing to set until the routing answer is in, and says who can when it fails", () => {
    read = { data: answer({ address: null }), error: null };
    routing = { data: undefined, error: null };
    section();
    expect(screen.getByText(NOT_SHOWN)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Set the address" })
    ).toBeNull();
    expect(screen.queryByText(/Someone who manages/)).toBeNull();
    cleanup();

    routing = { data: undefined, error: new Error("offline") };
    section();
    expect(
      screen.queryByRole("button", { name: "Set the address" })
    ).toBeNull();
    expect(
      screen.getByText(
        "Someone with the “Manage template routing” permission can set the address."
      )
    ).toBeTruthy();
  });

  it("says the same for an entry with its own published design", () => {
    read = {
      data: answer({ address: null, items: [design("published")] }),
      error: null,
    };
    section();
    expect(screen.getByText(NOT_SHOWN)).toBeTruthy();
    expect(
      screen.queryByText(/Visitors see this post's own design/)
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Set the address" }));
    expect(navigated).toEqual(["/admin/collections/templates/t1"]);
  });

  it("never calls a draft own design ready, nor says visitors see the template", () => {
    read = {
      data: answer({ address: null, items: [design("draft")] }),
      error: null,
    };
    section();
    // No entry is a page, so no visitor sees the template either.
    expect(
      screen.getByText("Visitors don't see this design until you publish it.")
    ).toBeTruthy();
    expect(screen.queryByText(NOT_SHOWN)).toBeNull();
    expect(screen.queryByText(/Visitors still see/)).toBeNull();
  });

  it("keeps its one line, and asks nothing of routing, where the collection has an address", () => {
    read = { data: answer({ address: "/blog" }), error: null };
    section();
    expect(
      screen.getByRole("heading", { name: "Shown with: Blog post" })
    ).toBeTruthy();
    expect(screen.queryByText(NOT_SHOWN)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Set the address" })
    ).toBeNull();
    expect(asked).not.toContain("/templates/routing");
  });

  it("says the site's own page shows the entries where the site declares where they are", () => {
    read = {
      data: answer({ address: null, servedBySite: { address: "/stories/a" } }),
      error: null,
    };
    section();
    expect(
      screen.getByRole("heading", { name: "Design: your site's own page" })
    ).toBeTruthy();
    expect(screen.queryByText(NOT_SHOWN)).toBeNull();
    expect(screen.queryByText(/Every post uses it/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Open the Blog post template" })
    ).toBeTruthy();
  });
});

describe("the card's Preview", () => {
  it("opens the preview beside the form where the editor offers that", () => {
    read = { data: answer(), error: null };
    section();
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(documentPreview?.openBeside).toHaveBeenCalledTimes(1);
    expect(documentPreview?.open).not.toHaveBeenCalled();
  });

  it("opens it in a new tab where the editor has no preview beside the form", () => {
    read = { data: answer(), error: null };
    documentPreview = { open: vi.fn() };
    section();
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(documentPreview.open).toHaveBeenCalledTimes(1);
  });

  it("is offered beside an own design too", () => {
    read = { data: answer({ items: [design("published")] }), error: null };
    section();
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(documentPreview?.openBeside).toHaveBeenCalledTimes(1);
  });

  it("leaves no empty row where there is neither a preview nor an offer", () => {
    read = { data: answer(), error: null };
    documentPreview = null;
    const { container } = section();
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
    // The actions row is the card's one wrapping row; with nothing to hold
    // it is not drawn, so the card's spacing has no gap where it was.
    expect(container.querySelectorAll(".flex-wrap")).toHaveLength(0);
  });

  it("is not offered where the editor offers no preview", () => {
    read = { data: answer(), error: null };
    documentPreview = null;
    section();
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
    // The rest of the card stands.
    expect(screen.getByRole("button", { name: "Edit template" })).toBeTruthy();
  });
});

describe("making an own design a template", () => {
  it("is offered on an own design, published or not, with what it does", () => {
    for (const status of ["published", "draft"] as const) {
      read = { data: answer({ items: [design(status)] }), error: null };
      const { unmount } = section();
      expect(
        screen.getByRole("button", { name: "Make it a template" })
      ).toBeTruthy();
      expect(
        screen.getByText(
          "Turn this design into a template other posts can pick. This post keeps using it."
        )
      ).toBeTruthy();
      unmount();
    }
  });

  it("is not offered to an author who may not make templates, nor where the collection has no default", () => {
    read = {
      data: answer({ items: [design("published")], mayMakeTemplate: false }),
      error: null,
    };
    const first = section();
    expect(
      screen.queryByRole("button", { name: "Make it a template" })
    ).toBeNull();
    first.unmount();
    read = {
      data: answer({ items: [design("published")], template: null }),
      error: null,
    };
    section();
    expect(
      screen.queryByRole("button", { name: "Make it a template" })
    ).toBeNull();
  });

  it("asks the name, the entry's title to start with, checks it first, and makes the template under it", async () => {
    read = { data: answer({ items: [design("published")] }), error: null };
    dryRunAnswer = () => judged([]);
    section();
    fireEvent.click(screen.getByRole("button", { name: "Make it a template" }));
    const name = screen.getByLabelText("Name");
    expect((name as HTMLInputElement).value).toBe("Ten years of field notes");
    await waitFor(() =>
      expect(dryRuns).toContainEqual({
        kind: "make-entry-design-a-template",
        collection: "posts",
        entry: "p1",
        title: "Ten years of field notes",
      })
    );
    fireEvent.change(name, { target: { value: "Blog post · Notes" } });
    await waitFor(() =>
      expect(dryRuns).toContainEqual(
        expect.objectContaining({ title: "Blog post · Notes" })
      )
    );
    const dialog = screen.getByRole("alertdialog");
    const button = within(dialog).getByRole("button", {
      name: "Make it a template",
    });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(writes).toEqual([
      {
        action: {
          kind: "make-entry-design-a-template",
          collection: "posts",
          entry: "p1",
          title: "Blog post · Notes",
        },
      },
    ]);
    expect(toasts.success).toHaveBeenCalledWith(
      "Blog post · Notes is now a template"
    );
  });

  it("says a taken name in the site's own words and offers nothing to confirm", async () => {
    read = { data: answer({ items: [design("published")] }), error: null };
    dryRunAnswer = () =>
      judged([
        'The collection "posts" already has a template named "Blog post". Give this one another name.',
      ]);
    section();
    fireEvent.click(screen.getByRole("button", { name: "Make it a template" }));
    const dialog = screen.getByRole("alertdialog");
    expect(
      await within(dialog).findByText(
        'The collection "posts" already has a template named "Blog post". Give this one another name.'
      )
    ).toBeTruthy();
    expect(
      within(dialog)
        .getByRole("button", { name: "Make it a template" })
        .hasAttribute("disabled")
    ).toBe(true);
    expect(writes).toEqual([]);
  });
});

/** The confirming button, once the dry run has settled it. */
async function confirmButton(): Promise<HTMLElement> {
  const button = await screen.findByRole("button", {
    name: "Remove own design",
  });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  return button;
}

/** The removal as the section sends it, dry run or not. */
const REMOVAL = {
  kind: "remove-entry-design",
  collection: "posts",
  entry: "p1",
};

describe("removing an own design, checked first", () => {
  beforeEach(() => {
    read = { data: answer({ items: [design("published")] }), error: null };
  });

  it("asks the site as the confirmation opens, and each time it opens", async () => {
    section();
    expect(dryRuns).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Remove own design…" }));
    await confirmButton();
    expect(dryRuns).toEqual([REMOVAL]);

    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Remove own design…" }));
    await confirmButton();
    expect(dryRuns).toEqual([REMOVAL, REMOVAL]);
    expect(writes).toEqual([]);
  });

  it("says the site's refusal before anything is confirmed, and offers no removal", async () => {
    dryRunAnswer = () =>
      judged(["An own design under review can't be removed."]);
    section();
    fireEvent.click(screen.getByRole("button", { name: "Remove own design…" }));

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("This can't be removed.")).toBeTruthy();
    expect(
      within(alert).getByText("An own design under review can't be removed.")
    ).toBeTruthy();
    const button = screen.getByRole("button", { name: "Remove own design" });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    // Only the dry run was sent: the refused removal is never attempted.
    expect(writes).toEqual([]);
    expect(refetch).not.toHaveBeenCalled();
  });

  it("says it is checking, and holds the removal, while the dry run is out", async () => {
    dryRunAnswer = () => new Promise(() => {});
    section();
    fireEvent.click(screen.getByRole("button", { name: "Remove own design…" }));
    expect((await screen.findByRole("status")).textContent).toBe(
      "Checking whether it can be removed…"
    );
    expect(
      screen
        .getByRole("button", { name: "Remove own design" })
        .hasAttribute("disabled")
    ).toBe(true);
  });

  it("offers a retry when the dry run fails, and the removal once it answers", async () => {
    dryRunAnswer = () => Promise.reject(new Error(""));
    section();
    fireEvent.click(screen.getByRole("button", { name: "Remove own design…" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Whether it can be removed couldn't be checked."
    );
    expect(
      screen
        .getByRole("button", { name: "Remove own design" })
        .hasAttribute("disabled")
    ).toBe(true);

    dryRunAnswer = () => judged([]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await confirmButton();
    expect(dryRuns).toEqual([REMOVAL, REMOVAL]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a refusal the confirmed removal meets after its dry run, and stays open", async () => {
    // The dry run accepted, then something changed before the removal: the
    // server judges it again, and its refusal is said in the dialog.
    writeAnswer = () => Promise.reject(new Error("Refused by a rule."));
    section();
    fireEvent.click(screen.getByRole("button", { name: "Remove own design…" }));
    fireEvent.click(await confirmButton());

    expect(await screen.findByText("Refused by a rule.")).toBeTruthy();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(writes).toEqual([{ action: REMOVAL }]);
    expect(refetch).not.toHaveBeenCalled();
    expect(toasts.success).not.toHaveBeenCalled();
  });
});

describe("entryDesignStateOf", () => {
  it("keeps an own design whatever its collection's template is", () => {
    expect(
      entryDesignStateOf(
        answer({ template: null, items: [design("draft")] }),
        "p1"
      ).kind
    ).toBe("own");
  });

  it("reads a collection the site's own page shows as that, not as off the site", () => {
    expect(
      entryDesignStateOf(
        answer({ template: null, servedBySite: { address: "/blog/a" } }),
        "p1"
      )
    ).toEqual({ kind: "served-by-site", address: "/blog/a" });
    // A published template still draws the entry where the page builder
    // serves it; the route says nothing of the site's page then.
    expect(entryDesignStateOf(answer(), "p1").kind).toBe("uses-template");
  });

  it("reads a published template with no address as drawing no entry yet", () => {
    expect(entryDesignStateOf(answer({ address: null }), "p1").kind).toBe(
      "no-address"
    );
    // The site's own page shows them, so that is what is said.
    expect(
      entryDesignStateOf(
        answer({ address: null, servedBySite: { address: "/stories/a" } }),
        "p1"
      )
    ).toEqual({ kind: "served-by-site", address: "/stories/a" });
  });

  it("reads a collection with no pages as drawing nothing, unless an entry has its own design", () => {
    const categories = answer({
      template: null,
      address: null,
      hasPages: false,
    });
    expect(entryDesignStateOf(categories, "p1").kind).toBe("not-drawn");
    expect(
      entryDesignStateOf({ ...categories, items: [design("draft")] }, "p1").kind
    ).toBe("own");
    // Posts, whose address is declared in code, has pages.
    expect(entryDesignStateOf(answer({ template: null }), "p1").kind).toBe(
      "no-published-template"
    );
  });

  it("reads another entry's own design as no own design of this one", () => {
    expect(
      entryDesignStateOf(answer({ items: [design("draft")] }), "p2").kind
    ).toBe("uses-template");
  });
});
