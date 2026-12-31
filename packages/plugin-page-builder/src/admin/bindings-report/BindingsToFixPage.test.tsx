// @vitest-environment jsdom

/**
 * The "Missing fields" page: its title and the one sentence that explains
 * it, what it says once a finished check found nothing, and its on-screen
 * words, which never say "binding" or "connected fields to fix".
 *
 * @module admin/bindings-report/BindingsToFixPage.test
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
import {
  Children,
  cloneElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

/** What the report answers: its rows and its meta. */
let answer: { items: unknown[]; meta: Record<string, unknown> } | undefined;

/** An action the site accepts, the connection gone and its words kept. */
const REMOVED = {
  refusals: [],
  unbound: { kept: "fallback", value: "About us" },
};

/** Each write the page sent, by its body; answered by `answerWrite`. */
const writes: Array<Record<string, unknown>> = [];
let answerWrite: (body: Record<string, unknown>) => unknown = body =>
  body.dryRun === true
    ? { message: "", item: { ...REMOVED, fingerprint: "fp-1" } }
    : { message: "", item: { ...REMOVED, fingerprint: "fp-2" } };
const refetch = vi.fn();
/** The admin reads asked again, by key. */
const invalidateQueries = vi.fn();

vi.mock("@tanstack/react-query", async importOriginal => ({
  ...(await importOriginal<object>()),
  useQueryClient: () => client,
}));
const client = { invalidateQueries };

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  navigateTo: vi.fn(),
  // A refusal's own reasons, else its message, as the admin's reads them.
  apiErrorMessage: (
    error: Error & { data?: { errors?: { message: string }[] } },
    fallback: string
  ) =>
    error.data?.errors?.map(each => each.message).join(" ") ??
    (error.message || fallback),
  Breadcrumbs: ({ items }: { items: { label: string }[] }) => (
    <nav aria-label="Breadcrumb">{items.map(each => each.label).join(" ")}</nav>
  ),
  // `asChild` hands its props to the one child, as the real Button does.
  Button: ({
    children,
    asChild,
    ...props
  }: {
    children?: ReactNode;
    asChild?: boolean;
  }) =>
    asChild === true && isValidElement(Children.only(children)) ? (
      cloneElement(children as ReactElement<Record<string, unknown>>, props)
    ) : (
      <button type="button" {...props}>
        {children}
      </button>
    ),
  usePluginRoute: () => ({
    data: answer,
    pending: answer === undefined,
    error: null,
    refetch,
    fetching: false,
  }),
  writePluginRoute: async ({
    path,
    body,
  }: {
    path: string;
    body: Record<string, unknown>;
  }) => {
    writes.push({ path, ...body });
    return answerWrite(body);
  },
}));

vi.mock("./words", () => ({
  boundTo: () => "Posts › Title",
  visitorsSee: () => "the fallback",
  whatChanged: () => "The field Title was removed",
  whereBound: () => "Heading",
}));

import { BindingsToFixPage } from "./BindingsToFixPage";

afterEach(() => {
  cleanup();
  answer = undefined;
  writes.length = 0;
  refetch.mockReset();
  invalidateQueries.mockClear();
  vi.useRealTimers();
  answerWrite = body =>
    body.dryRun === true
      ? { message: "", item: { ...REMOVED, fingerprint: "fp-1" } }
      : { message: "", item: { ...REMOVED, fingerprint: "fp-2" } };
});

const CHECKED = "2026-11-12T10:00:00Z";

/** One page with one missing field, as the report answers it. */
function oneMissing() {
  answer = {
    items: [
      {
        documentKey: "collection:pages:p1",
        kind: "collection",
        slug: "pages",
        documentId: "p1",
        place: "pages",
        title: "About us",
        collectionLabel: "Pages",
        checkedAt: CHECKED,
        rows: [
          {
            nodeId: "n1",
            blocksField: "body",
            prop: "text",
            blockLabel: "Heading",
            propLabel: "Text",
            binding: { source: "entry", path: "title" },
            codes: ["binding-field-missing"],
          },
        ],
      },
    ],
    meta: {
      bindings: 1,
      byPlace: { pages: 1 },
      checkedAt: CHECKED,
      checking: false,
      total: 1,
      totalPages: 1,
    },
  };
}

describe("the Missing fields page", () => {
  it("is titled Missing fields and explains itself in one sentence", () => {
    oneMissing();
    render(<BindingsToFixPage />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Missing fields" })
    ).toBeTruthy();
    // The breadcrumb's last step names the same page.
    expect(
      screen.getByRole("navigation", { name: "Breadcrumb" }).textContent
    ).toContain("Missing fields");
    expect(
      screen.getByText(
        "These blocks show a field that was changed or removed. Open one to pick another field, or disconnect it."
      )
    ).toBeTruthy();
  });

  it("says all fields are connected once a finished check found none", () => {
    answer = {
      items: [],
      meta: {
        bindings: 0,
        byPlace: {},
        checkedAt: CHECKED,
        checking: false,
        total: 0,
        totalPages: 0,
      },
    };
    render(<BindingsToFixPage />);
    expect(screen.getByText("All fields connected")).toBeTruthy();
  });

  it("never says binding or connected fields to fix on screen", () => {
    oneMissing();
    const { container } = render(<BindingsToFixPage />);
    // The control: the row is drawn, so its words are in what is searched.
    expect(container.textContent).toContain("About us");
    expect(container.textContent).not.toMatch(/\bbindings?\b/i);
    expect(container.textContent).not.toMatch(/connected fields? to fix/i);
  });
});

/** A row of the page, as the report answers it, with its document. */
function rowItem(
  item: Record<string, unknown>,
  row: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    documentKey: `${String(item.kind)}:${String(item.slug)}:${String(item.documentId ?? "")}`,
    place: "pages",
    title: "About us",
    collectionLabel: "Pages",
    checkedAt: CHECKED,
    ...item,
    rows: [
      {
        nodeId: "n1",
        blocksField: "body",
        prop: "text",
        blockLabel: "Heading",
        propLabel: "Text",
        binding: { source: "entry", path: "title" },
        codes: ["binding-field-missing"],
        ...row,
      },
    ],
  };
}

/** The report answering just these documents. */
function reportOf(...items: Record<string, unknown>[]): void {
  answer = {
    items,
    meta: {
      bindings: items.length,
      byPlace: { pages: items.length },
      checkedAt: CHECKED,
      checking: false,
      total: items.length,
      totalPages: 1,
    },
  };
}

/** One page with two missing fields: a heading's text, then a card's title. */
function twoRowsOn(documentId: string): Record<string, unknown> {
  const item = rowItem({ kind: "collection", slug: "pages", documentId });
  const [row] = item.rows as Array<Record<string, unknown>>;
  return {
    ...item,
    rows: [row, { ...row, nodeId: "n2", prop: "title", propLabel: "Title" }],
  };
}

/** The table row of the document titled `title`. */
const tableRow = (title: string): HTMLElement =>
  screen.getByText(title).closest("tr") as HTMLElement;

describe("each row of the Missing fields page", () => {
  it("offers Pick another field and Disconnect as well as opening it", () => {
    reportOf(rowItem({ kind: "collection", slug: "pages", documentId: "p1" }));
    render(<BindingsToFixPage />);
    const row = within(tableRow("About us"));
    const open = row.getByRole("link", { name: /in the editor$/ });
    const pick = row.getByRole("link", { name: /^Pick another field/ });
    expect(row.getByRole("button", { name: /^Disconnect/ })).toBeTruthy();
    // Pick opens the editor where Open does, asking for the setting's
    // field picker by the prop's name.
    const opened = new URL(open.getAttribute("href") ?? "", "http://x");
    const picked = new URL(pick.getAttribute("href") ?? "", "http://x");
    expect(picked.pathname).toBe(opened.pathname);
    expect(picked.searchParams.get("block")).toBe("n1");
    expect(picked.searchParams.get("field")).toBe("body");
    expect(picked.searchParams.get("pick")).toBe("text");
    expect(opened.searchParams.get("pick")).toBeNull();
  });

  it("disconnects by a dry run, then the write the dry run answered for, and the row goes", async () => {
    reportOf(rowItem({ kind: "collection", slug: "pages", documentId: "p1" }));
    render(<BindingsToFixPage />);
    fireEvent.click(
      within(tableRow("About us")).getByRole("button", { name: /^Disconnect/ })
    );
    await waitFor(() => expect(writes).toHaveLength(2));
    const request = {
      path: "/pages/actions",
      page: { collection: "pages", id: "p1", field: "body" },
      action: { kind: "unbind-prop", nodeId: "n1", prop: "text" },
    };
    expect(writes[0]).toEqual({ ...request, dryRun: true });
    expect(writes[1]).toEqual({ ...request, expect: "fp-1" });
    await waitFor(() => expect(screen.queryByText("About us")).toBeNull());
    expect(screen.getByText("Disconnected.")).toBeTruthy();
    expect(refetch).toHaveBeenCalled();
  });

  /** The page's blocks as the API answers them, the heading still connected. */
  const stillConnected = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "n1",
        type: "core/heading",
        version: 1,
        props: { text: "About us" },
        bindings: { text: { $bind: "headline" } },
      },
    ],
  };

  it("writes nothing where the dry run shows the site would put the connection back", async () => {
    answerWrite = () => ({
      message: "",
      item: { refusals: [], fingerprint: "fp-1", document: stillConnected },
    });
    reportOf(rowItem({ kind: "collection", slug: "pages", documentId: "p1" }));
    render(<BindingsToFixPage />);
    fireEvent.click(
      within(tableRow("About us")).getByRole("button", { name: /^Disconnect/ })
    );
    expect(await screen.findByText(/puts this connection back/)).toBeTruthy();
    expect(writes).toHaveLength(1);
    expect(screen.getByText("About us")).toBeTruthy();
    expect(screen.queryByText("Disconnected.")).toBeNull();
  });

  it.each([
    ["still holds the connection", { document: stillConnected }],
    ["doesn't say what was stored", {}],
  ])(
    "keeps the row when a write that went through %s",
    async (_what, stored) => {
      answerWrite = body =>
        body.dryRun === true
          ? { message: "", item: { ...REMOVED, fingerprint: "fp-1" } }
          : {
              message: "",
              item: { refusals: [], fingerprint: "fp-2", ...stored },
            };
      reportOf(
        rowItem({ kind: "collection", slug: "pages", documentId: "p1" })
      );
      render(<BindingsToFixPage />);
      fireEvent.click(
        within(tableRow("About us")).getByRole("button", {
          name: /^Disconnect/,
        })
      );
      expect(await screen.findByText(/puts this connection back/)).toBeTruthy();
      expect(writes).toHaveLength(2);
      expect(screen.getByText("About us")).toBeTruthy();
      expect(screen.queryByText("Disconnected.")).toBeNull();
      expect(screen.queryByText("All fields connected")).toBeNull();
    }
  );

  it("takes the row off where the connection is gone, though the site stored other words in its place", async () => {
    const [block] = stillConnected.nodes;
    const { bindings: _gone, ...without } = block!;
    answerWrite = body => ({
      message: "",
      item: {
        refusals: [],
        fingerprint: body.dryRun === true ? "fp-1" : "fp-2",
        document: { ...stillConnected, nodes: [without] },
      },
    });
    reportOf(rowItem({ kind: "collection", slug: "pages", documentId: "p1" }));
    render(<BindingsToFixPage />);
    fireEvent.click(
      within(tableRow("About us")).getByRole("button", { name: /^Disconnect/ })
    );
    await waitFor(() => expect(screen.queryByText("About us")).toBeNull());
    expect(screen.getByText("Disconnected.")).toBeTruthy();
  });

  it("writes nothing when the dry run says the site would refuse it, and keeps the row", async () => {
    answerWrite = () => ({
      message: "",
      item: { refusals: ["This page is locked."], fingerprint: "fp-1" },
    });
    reportOf(rowItem({ kind: "collection", slug: "pages", documentId: "p1" }));
    render(<BindingsToFixPage />);
    fireEvent.click(
      within(tableRow("About us")).getByRole("button", { name: /^Disconnect/ })
    );
    expect(await screen.findByText("This page is locked.")).toBeTruthy();
    expect(writes).toHaveLength(1);
    expect(screen.getByText("About us")).toBeTruthy();
  });

  it("keeps the row and says why when the write is refused", async () => {
    answerWrite = body => {
      if (body.dryRun === true) {
        return { message: "", item: { ...REMOVED, fingerprint: "fp-1" } };
      }
      throw new Error("Someone saved this page meanwhile.");
    };
    reportOf(rowItem({ kind: "collection", slug: "pages", documentId: "p1" }));
    render(<BindingsToFixPage />);
    fireEvent.click(
      within(tableRow("About us")).getByRole("button", { name: /^Disconnect/ })
    );
    expect(
      await screen.findByText("Someone saved this page meanwhile.")
    ).toBeTruthy();
    expect(screen.getByText("About us")).toBeTruthy();
  });

  it("says the reasons a refusal carries, not only that there was one", async () => {
    // As the admin throws the route's refusal: its reasons under `data`.
    answerWrite = () => {
      throw Object.assign(
        new Error(
          "The action cannot be applied as it stands. Nothing was written."
        ),
        {
          data: {
            errors: [
              {
                path: "action",
                code: "REFUSED",
                message: "The block is gone.",
              },
              { path: "action", code: "REFUSED", message: "It moved." },
            ],
          },
        }
      );
    };
    reportOf(rowItem({ kind: "collection", slug: "pages", documentId: "p1" }));
    render(<BindingsToFixPage />);
    fireEvent.click(
      within(tableRow("About us")).getByRole("button", { name: /^Disconnect/ })
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The block is gone. It moved."
    );
  });

  it("offers no Disconnect on a Single, a header & footer region or a placed component, and still Pick where the block opens", () => {
    reportOf(
      rowItem({ kind: "single", slug: "homepage", title: "Homepage" }),
      rowItem(
        {
          kind: "collection",
          slug: "pages",
          documentId: "p2",
          title: "Region",
        },
        { opens: { slug: "components", id: "c1" } }
      ),
      rowItem(
        {
          kind: "collection",
          slug: "pages",
          documentId: "p3",
          title: "Placed",
        },
        { component: "c9" }
      )
    );
    render(<BindingsToFixPage />);
    for (const title of ["Homepage", "Region", "Placed"]) {
      expect(
        within(tableRow(title)).queryByRole("button", { name: /^Disconnect/ }),
        title
      ).toBeNull();
      // CONTROL: the row is drawn, with its way into the editor.
      expect(
        within(tableRow(title)).getByRole("link", { name: /in the editor$/ })
      ).toBeTruthy();
    }
    expect(
      within(tableRow("Homepage")).getByRole("link", {
        name: /^Pick another field/,
      })
    ).toBeTruthy();
    // The region opens the component's own builder, with no block to pick on;
    // the placed component opens at its placement, whose own settings are not
    // the inner block's the row names, so a Pick there would open nothing.
    for (const title of ["Region", "Placed"]) {
      expect(
        within(tableRow(title)).queryByRole("link", {
          name: /^Pick another field/,
        }),
        title
      ).toBeNull();
    }
  });

  it("offers neither Pick nor Disconnect in another language, which the editor doesn't open", () => {
    reportOf(
      rowItem(
        { kind: "collection", slug: "pages", documentId: "p1" },
        { inAnotherLanguage: true, locale: "fr" }
      )
    );
    render(<BindingsToFixPage />);
    const row = within(tableRow("About us"));
    // CONTROL: the row is drawn, saying where the value is.
    expect(tableRow("About us").textContent).toContain("In the fr version");
    expect(row.queryByRole("link", { name: /^Pick another field/ })).toBeNull();
    expect(row.queryByRole("button", { name: /^Disconnect/ })).toBeNull();
  });

  it("shows that nothing is missing once its last row is disconnected", async () => {
    reportOf(rowItem({ kind: "collection", slug: "pages", documentId: "p1" }));
    render(<BindingsToFixPage />);
    fireEvent.click(screen.getByRole("button", { name: /^Disconnect/ }));
    // Not an empty table: the whole report was on screen, and nothing is left.
    expect(await screen.findByText("All fields connected")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("hands focus to the next row once a row goes, and to the heading after the last", async () => {
    reportOf(twoRowsOn("p1"));
    render(<BindingsToFixPage />);
    const [first] = screen.getAllByRole("button", { name: /^Disconnect/ });
    first!.focus();
    fireEvent.click(first!);
    // The next row's first action: its way into the editor.
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toMatch(
        /^Open .* in the editor$/
      )
    );
    expect(screen.getAllByRole("button", { name: /^Disconnect/ })).toHaveLength(
      1
    );
    fireEvent.click(screen.getByRole("button", { name: /^Disconnect/ }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: "Missing fields" })
      )
    );
  });

  it("disconnects one row of a page at a time, so the second write never meets the first", async () => {
    let finish: (value: unknown) => void = () => undefined;
    answerWrite = body =>
      body.dryRun === true
        ? new Promise(resolve => {
            finish = () =>
              resolve({
                message: "",
                item: { ...REMOVED, fingerprint: "fp-1" },
              });
          })
        : { message: "", item: { ...REMOVED, fingerprint: "fp-2" } };
    reportOf(twoRowsOn("p1"));
    render(<BindingsToFixPage />);
    const [first, second] = screen.getAllByRole("button", {
      name: /^Disconnect/,
    });
    fireEvent.click(first!);
    // While the first is written, the same page's other row waits.
    await waitFor(() => expect(writes).toHaveLength(1));
    expect((second as HTMLButtonElement).disabled).toBe(true);
    finish(undefined);
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: /^Disconnect/,
          }) as HTMLButtonElement
        ).disabled
      ).toBe(false)
    );
  });

  it("keeps a row's refusal when the report drops a row listed before it", async () => {
    answerWrite = body =>
      (body.action as { nodeId?: string }).nodeId === "n2"
        ? {
            message: "",
            item: { refusals: ["This page is locked."], fingerprint: "fp-1" },
          }
        : { message: "", item: { ...REMOVED, fingerprint: "fp-1" } };
    reportOf(twoRowsOn("p1"));
    const view = render(<BindingsToFixPage />);
    fireEvent.click(screen.getAllByRole("button", { name: /^Disconnect/ })[1]!);
    expect(await screen.findByText("This page is locked.")).toBeTruthy();
    // The report read again, without the first row: the second's words stay.
    const [, kept] = twoRowsOn("p1").rows as unknown[];
    reportOf({ ...twoRowsOn("p1"), rows: [kept] });
    view.rerender(<BindingsToFixPage />);
    expect(screen.getByText("This page is locked.")).toBeTruthy();
  });

  it("offers no Pick for a setting the block no longer has, and still Disconnect", () => {
    // The block's type dropped the setting: the editor draws no field for
    // it, so there is no picker to open, but the connection can still go.
    reportOf(
      rowItem(
        { kind: "collection", slug: "pages", documentId: "p1" },
        { codes: ["binding-prop-missing"] }
      )
    );
    render(<BindingsToFixPage />);
    const row = within(tableRow("About us"));
    expect(row.getByRole("button", { name: /^Disconnect/ })).toBeTruthy();
    expect(row.queryByRole("link", { name: /^Pick another field/ })).toBeNull();
  });

  it("offers no Disconnect for blocks inside a group, which the page actions API can't reach, and still Pick", () => {
    reportOf(
      rowItem(
        { kind: "collection", slug: "pages", documentId: "p1" },
        { blocksField: "hero.body" }
      )
    );
    render(<BindingsToFixPage />);
    const row = within(tableRow("About us"));
    expect(row.queryByRole("button", { name: /^Disconnect/ })).toBeNull();
    expect(row.getByRole("link", { name: /^Pick another field/ })).toBeTruthy();
  });

  it("offers no Disconnect where each entry or list item shows its own value", () => {
    reportOf(
      rowItem(
        { kind: "collection", slug: "pages", documentId: "p1" },
        { codes: ["binding-type-misfit"], valueVaries: true }
      )
    );
    render(<BindingsToFixPage />);
    const row = within(tableRow("About us"));
    // CONTROL: the row is drawn, with its other two ways to fix it.
    expect(row.getByRole("link", { name: /in the editor$/ })).toBeTruthy();
    expect(row.getByRole("link", { name: /^Pick another field/ })).toBeTruthy();
    expect(row.queryByRole("button", { name: /^Disconnect/ })).toBeNull();
  });

  it("doesn't say all fields are connected while a check is running", async () => {
    reportOf(rowItem({ kind: "collection", slug: "pages", documentId: "p1" }));
    answer!.meta.checking = true;
    render(<BindingsToFixPage />);
    fireEvent.click(screen.getByRole("button", { name: /^Disconnect/ }));
    expect(
      await screen.findByText("Nothing left to fix on this list.")
    ).toBeTruthy();
    expect(screen.queryByText("All fields connected")).toBeNull();
  });

  it("asks the report until the disconnected row is judged, then the panel's number", async () => {
    vi.useFakeTimers();
    reportOf(rowItem({ kind: "collection", slug: "pages", documentId: "p1" }));
    const view = render(<BindingsToFixPage />);
    fireEvent.click(screen.getByRole("button", { name: /^Disconnect/ }));
    await vi.advanceTimersByTimeAsync(0);
    // Asked at once, and again while the answer still counts the row.
    expect(refetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4_100);
    expect(refetch).toHaveBeenCalledTimes(3);
    // The panel's number would still count it, so it isn't asked yet.
    expect(invalidateQueries).not.toHaveBeenCalled();

    reportOf();
    view.rerender(<BindingsToFixPage />);
    expect(invalidateQueries).toHaveBeenCalledExactlyOnceWith({
      queryKey: ["plugin-panel-numbers", "@nextlyhq/plugin-page-builder"],
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refetch).toHaveBeenCalledTimes(3);
  });

  it("stops asking for a row nothing judges", async () => {
    vi.useFakeTimers();
    reportOf(rowItem({ kind: "collection", slug: "pages", documentId: "p1" }));
    render(<BindingsToFixPage />);
    fireEvent.click(screen.getByRole("button", { name: /^Disconnect/ }));
    await vi.advanceTimersByTimeAsync(70_000);
    const asked = refetch.mock.calls.length;
    // CONTROL: it did keep asking for a while.
    expect(asked).toBeGreaterThan(10);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refetch).toHaveBeenCalledTimes(asked);
  });

  describe("a connection that comes back after its Disconnect", () => {
    const about = (checkedAt = CHECKED) =>
      rowItem({
        kind: "collection",
        slug: "pages",
        documentId: "p1",
        checkedAt,
      });
    const other = rowItem({
      kind: "collection",
      slug: "pages",
      documentId: "p2",
      title: "Contact",
    });
    /** Lets `ms` go by, and the page draw what that changed. */
    const pass = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    /** The page with About us's row just disconnected, the report as it was. */
    async function disconnected(...items: Record<string, unknown>[]) {
      vi.useFakeTimers();
      reportOf(...items);
      const view = render(<BindingsToFixPage />);
      fireEvent.click(
        within(tableRow("About us")).getByRole("button", {
          name: /^Disconnect/,
        })
      );
      await pass(0);
      expect(screen.queryByText("About us")).toBeNull();
      return {
        /** The report answering `items` next. */
        next: (...items: Record<string, unknown>[]) => {
          reportOf(...items);
          view.rerender(<BindingsToFixPage />);
        },
        rerender: () => view.rerender(<BindingsToFixPage />),
      };
    }

    it("is listed again once the report had let it go", async () => {
      const report = await disconnected(about(), other);
      // An answer from before the write: the row isn't brought back by it.
      report.next(about(), other);
      expect(screen.queryByText("About us")).toBeNull();
      report.next(other);
      expect(screen.queryByText("About us")).toBeNull();
      report.next(about("2026-11-12T10:05:00Z"), other);
      expect(screen.getByText("About us")).toBeTruthy();
    });

    it("is listed, not called all connected, when it is the only one", async () => {
      const report = await disconnected(about());
      report.next();
      expect(screen.getByText("All fields connected")).toBeTruthy();
      report.next(about("2026-11-12T10:05:00Z"));
      expect(screen.getByText("About us")).toBeTruthy();
      expect(screen.queryByText("All fields connected")).toBeNull();
    });

    it("is listed though it came back before the report had let it go", async () => {
      const report = await disconnected(about(), other);
      // Another check answered with the row: it may have read the page before
      // the write, so the row isn't brought back for a moment.
      report.next(about("2026-11-12T10:00:05Z"), other);
      await pass(5_000);
      report.rerender();
      expect(screen.queryByText("About us")).toBeNull();
      // Still listed long after: it is broken again.
      await pass(30_000);
      report.rerender();
      expect(screen.getByText("About us")).toBeTruthy();
    });

    it("is asked about later, though the report had let it go and nothing else asks", async () => {
      const report = await disconnected(about());
      report.next();
      expect(screen.getByText("All fields connected")).toBeTruthy();
      // CONTROL: the report let the row go, so it isn't asked every two
      // seconds any more.
      const asked = refetch.mock.calls.length;
      await pass(20_000);
      expect(refetch).toHaveBeenCalledTimes(asked);
      // The connection comes back meanwhile; the later check answers it.
      refetch.mockImplementation(() =>
        report.next(about("2026-11-12T10:00:25Z"))
      );
      await pass(10_000);
      expect(refetch).toHaveBeenCalledTimes(asked + 1);
      expect(screen.getByText("About us")).toBeTruthy();
      expect(screen.queryByText("All fields connected")).toBeNull();
      // Once more for one judged just after that, then no more.
      await pass(30_000);
      expect(refetch).toHaveBeenCalledTimes(asked + 2);
      await pass(120_000);
      expect(refetch).toHaveBeenCalledTimes(asked + 2);
    });

    it("isn't listed for an answer that only leaves it off this page of the list", async () => {
      const report = await disconnected(about(), other);
      // One of the two the report counts in its place: the row is on another
      // page of a long list, so nothing says it was let go.
      reportOf(other);
      answer!.meta.byPlace = { pages: 2 };
      answer!.meta.bindings = 2;
      report.rerender();
      report.next(about(), other);
      expect(screen.queryByText("About us")).toBeNull();
    });
  });
});
