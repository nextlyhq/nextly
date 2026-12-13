// @vitest-environment jsdom

/**
 * The "Design how each post looks" dialog: its three address states, the
 * start the site's dry run defaults it to, what an editable address is
 * saved as and why it would be refused, that the newest typed address's
 * answer wins, and what "Create and open builder" sends: always a draft,
 * the chosen start, an address only where one may be typed, and the entry
 * the builder previews.
 *
 * The route is replaced by a recorder; what the server refuses on a real
 * site is the integration suite's.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TemplateCreateFacts } from "./TemplateCreateDialog";

/** Each dry run asked, by its action, with a way to answer it. */
const dryRuns: {
  action: Record<string, unknown>;
  answer: (item: Record<string, unknown>) => void;
}[] = [];
/** How a dry run is answered unless a test holds it. */
let answerDryRuns: ((action: Record<string, unknown>) => unknown) | null = null;
const writes: Record<string, unknown>[] = [];
let writeAnswer: () => Promise<unknown> = () =>
  Promise.resolve({
    message: "",
    item: { template: { id: "t7", title: "Post template" } },
  });
const navigated: string[] = [];
const remembered: string[] = [];

let routing: {
  data: { mayManageRouting: boolean } | undefined;
  error: Error | null;
  fetching: boolean;
} = { data: { mayManageRouting: true }, error: null, fetching: false };

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  usePluginRoute: () => ({ ...routing, pending: false, refetch: vi.fn() }),
  writePluginRoute: (args: {
    body: { action: Record<string, unknown>; dryRun?: boolean };
  }) => {
    if (args.body.dryRun === true) {
      return new Promise(resolve => {
        const action = args.body.action;
        const answer = (item: Record<string, unknown>) =>
          resolve({ message: "", item: { dryRun: true, ...item } });
        dryRuns.push({ action, answer });
        if (answerDryRuns !== null) {
          answer(answerDryRuns(action) as Record<string, unknown>);
        }
      });
    }
    writes.push(args.body.action);
    return writeAnswer();
  },
  navigateTo: (to: string) => {
    navigated.push(to);
  },
  apiErrorMessage: (error: Error, fallback: string) =>
    error.message === "" ? fallback : error.message,
  useCurrentUserId: () => "u1",
  devicePreferenceStore: () => ({
    read: () => null,
    write: (value: string) => {
      remembered.push(value);
    },
  }),
}));

const { TemplateCreateDialog, addressOfTyped } = await import(
  "./TemplateCreateDialog"
);

const POSTS: TemplateCreateFacts = {
  collection: "posts",
  singular: "Post",
  plural: "Posts",
  declaredAddress: "/blog",
  templatesCollection: "templates",
  previewEntry: "p1",
};

/** A Schema Builder collection: no address in code. */
const EVENTS: TemplateCreateFacts = {
  ...POSTS,
  collection: "events",
  singular: "Event",
  plural: "Events",
  declaredAddress: null,
  previewEntry: null,
};

/** Every part an Article start can connect. */
const EVERY_PART = ["title", "image", "date", "body"];

/**
 * The site accepts, starts the template from `start`, and says its Article
 * start connects `connects`.
 */
const accepting =
  (start = "article", connects: readonly string[] = EVERY_PART) =>
  () => ({ refusals: [], start, connects });

function show(facts: TemplateCreateFacts, onOpenChange = vi.fn()) {
  render(
    <TemplateCreateDialog open onOpenChange={onOpenChange} facts={facts} />
  );
  return {
    dialog: screen.getByRole("dialog", {
      name: `Design how each ${facts.singular.toLowerCase()} looks`,
    }),
    onOpenChange,
  };
}

const createButton = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "Create and open builder" });

async function createEnabled(dialog: HTMLElement): Promise<HTMLElement> {
  const button = createButton(dialog);
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  return button;
}

beforeEach(() => {
  dryRuns.length = 0;
  writes.length = 0;
  navigated.length = 0;
  remembered.length = 0;
  answerDryRuns = accepting();
  writeAnswer = () =>
    Promise.resolve({
      message: "",
      item: { template: { id: "t7", title: "Post template" } },
    });
  routing = {
    data: { mayManageRouting: true },
    error: null,
    fetching: false,
  };
});

afterEach(cleanup);

describe("addressOfTyped", () => {
  it("gives a typed address its one spelling, or says nothing usable is left", () => {
    expect(addressOfTyped("blog")).toBe("/blog");
    expect(addressOfTyped("  My Blog ")).toBe("/my-blog");
    expect(addressOfTyped("/News//2026/")).toBe("/news/2026");
    expect(addressOfTyped("a - /b")).toBe("/a/b");
    expect(addressOfTyped("")).toBe("");
    expect(addressOfTyped("!!!")).toBeNull();
  });
});

describe("the address", () => {
  it("is read-only where the collection's address is set in code, and sends none", async () => {
    const { dialog } = show(POSTS);
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(
      within(dialog).getByText(
        "Each post gets a page at /blog/<post address>. Set in code by your developer."
      )
    ).toBeTruthy();
    fireEvent.click(await createEnabled(dialog));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      kind: "create-template",
      collection: "posts",
      start: "article",
    });
  });

  it("is editable for someone who may manage template routing, and sent as typed in its one spelling", async () => {
    const { dialog } = show(EVENTS);
    const input = within(dialog).getByRole("textbox", { name: "Address" });
    // Offered filled with the collection's own name.
    expect((input as HTMLInputElement).value).toBe("events");
    expect(
      within(dialog).getByText(
        "Each event gets a page at /events/<event address>. Only someone with the “Manage template routing” permission can change it."
      )
    ).toBeTruthy();
    fireEvent.change(input, { target: { value: "" } });
    expect(
      within(dialog).getByText(
        "Leave it empty to set it later. Events won't get pages until it's set."
      )
    ).toBeTruthy();
    fireEvent.change(input, { target: { value: "My Events" } });
    expect(
      within(dialog).getByText(
        "Will be saved as /my-events. Each event gets a page at /my-events/<event address>."
      )
    ).toBeTruthy();
    await waitFor(() =>
      expect(dryRuns.at(-1)?.action).toEqual({
        kind: "create-template",
        collection: "events",
        address: "/my-events",
      })
    );
    fireEvent.click(await createEnabled(dialog));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      kind: "create-template",
      collection: "events",
      start: "article",
      address: "/my-events",
    });
  });

  it("asks for an admin where the person may not manage template routing, and sends no address", async () => {
    routing = {
      data: { mayManageRouting: false },
      error: null,
      fetching: false,
    };
    const { dialog } = show(EVENTS);
    expect(within(dialog).queryByRole("textbox")).toBeNull();
    expect(
      within(dialog).getByText("Ask an admin to set the address")
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Events won't get pages until it's set. You can design them now."
      )
    ).toBeTruthy();
    fireEvent.click(await createEnabled(dialog));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).not.toHaveProperty("address");
    // Nor was one judged.
    expect(dryRuns.every(run => !("address" in run.action))).toBe(true);
  });

  it("asks for an admin where whether the person may set it couldn't be checked", () => {
    routing = { data: undefined, error: new Error("down"), fetching: false };
    const { dialog } = show(EVENTS);
    expect(
      within(dialog).getByText("Ask an admin to set the address")
    ).toBeTruthy();
  });

  it("says why the site would refuse an address, and holds Create", async () => {
    answerDryRuns = action =>
      action.address === "/blog"
        ? {
            refusals: [
              '"/blog" is the address the collection "posts" is given in code. Each collection needs an address of its own.',
            ],
            start: "article",
          }
        : { refusals: [], start: "article" };
    const { dialog } = show(EVENTS);
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "blog" },
    });
    expect(
      await within(dialog).findByText(
        '"/blog" is the address the collection "posts" is given in code. Each collection needs an address of its own.'
      )
    ).toBeTruthy();
    expect(createButton(dialog).hasAttribute("disabled")).toBe(true);
  });

  it("holds Create while nothing usable is typed", () => {
    const { dialog } = show(EVENTS);
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "!!!" },
    });
    expect(
      within(dialog).getByText("Use letters, numbers and hyphens, like /blog.")
    ).toBeTruthy();
    expect(createButton(dialog).hasAttribute("disabled")).toBe(true);
  });

  it("keeps the newest typed address's answer when an earlier one arrives late", async () => {
    answerDryRuns = null;
    const { dialog } = show(EVENTS);
    // The opening question, with the address it is offered filled with.
    await waitFor(() => expect(dryRuns).toHaveLength(1));
    dryRuns[0]?.answer({ refusals: [], start: "article" });
    const input = within(dialog).getByRole("textbox");
    fireEvent.change(input, { target: { value: "news" } });
    await waitFor(() => expect(dryRuns).toHaveLength(2));
    fireEvent.change(input, { target: { value: "launches" } });
    await waitFor(() => expect(dryRuns).toHaveLength(3));
    expect(dryRuns[2]?.action).toMatchObject({ address: "/launches" });
    // The newest is accepted first; the older refusal lands after it.
    dryRuns[2]?.answer({ refusals: [], start: "article" });
    dryRuns[1]?.answer({ refusals: ["News is taken."], start: "article" });
    await createEnabled(dialog);
    expect(within(dialog).queryByText("News is taken.")).toBeNull();
  });

  it("says a refusal of the create itself, and a check that failed, where the address is set in code", async () => {
    answerDryRuns = () => ({
      refusals: [
        'The collection "posts" already has a template: "Post template".',
      ],
      start: "article",
    });
    const { dialog } = show(POSTS);
    expect(
      await within(dialog).findByText(
        'The collection "posts" already has a template: "Post template".'
      )
    ).toBeTruthy();
    expect(createButton(dialog).hasAttribute("disabled")).toBe(true);
    cleanup();

    answerDryRuns = null;
    const again = show(POSTS).dialog;
    await waitFor(() => expect(dryRuns.length).toBeGreaterThan(0));
    // The first check answers nothing usable, so it failed; Retry asks
    // again, and its yes lets Create be pressed.
    const first = dryRuns.at(-1);
    answerDryRuns = accepting();
    first?.answer({ refusals: [] });
    fireEvent.click(
      await within(again).findByRole("button", { name: "Retry" })
    );
    await createEnabled(again);
  });
});

describe("the start", () => {
  it("is Article where the site's dry run says so, with the title named", async () => {
    const { dialog } = show(POSTS);
    const article = await within(dialog).findByRole("radio", {
      name: /Article/,
    });
    await waitFor(() =>
      expect(article.getAttribute("aria-checked")).toBe("true")
    );
    expect(
      within(dialog).getByText("Title, image, date and body, already connected")
    ).toBeTruthy();
  });

  it("is Blank where the collection has no title field, and the author may choose either", async () => {
    answerDryRuns = accepting("blank", ["image", "date", "body"]);
    const { dialog } = show(POSTS);
    const blank = within(dialog).getByRole("radio", { name: /Blank/ });
    await waitFor(() =>
      expect(blank.getAttribute("aria-checked")).toBe("true")
    );
    expect(
      within(dialog).getByText("Image, date and body, already connected")
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("radio", { name: /Article/ }));
    fireEvent.click(await createEnabled(dialog));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ start: "article" });
  });

  it("names only the parts the site says Article connects, and its picture draws only those", async () => {
    answerDryRuns = accepting("article", ["title", "date", "body"]);
    const { dialog } = show(POSTS);
    expect(
      await within(dialog).findByText("Title, date and body, already connected")
    ).toBeTruthy();
    const article = within(dialog).getByRole("radio", { name: /Article/ });
    const picture = article
      .closest("label")
      ?.querySelectorAll("[data-article-part]");
    expect(
      [...(picture ?? [])].map(bar => bar.getAttribute("data-article-part"))
    ).toEqual(["date", "title", "body", "body"]);
  });

  it("names every part and draws every bar until the site has said", async () => {
    answerDryRuns = null;
    const { dialog } = show(POSTS);
    expect(
      within(dialog).getByText("Title, image, date and body, already connected")
    ).toBeTruthy();
    const article = within(dialog).getByRole("radio", { name: /Article/ });
    const picture = article
      .closest("label")
      ?.querySelectorAll("[data-article-part]");
    expect(
      [...(picture ?? [])].map(bar => bar.getAttribute("data-article-part"))
    ).toEqual(["date", "title", "image", "body", "body"]);
  });
});

describe("Create and open builder", () => {
  it("opens the builder previewing the entry the dialog was asked from", async () => {
    const { dialog } = show(POSTS);
    fireEvent.click(await createEnabled(dialog));
    await waitFor(() => expect(navigated).toHaveLength(1));
    expect(navigated[0]).toBe("/admin/collections/templates/t7/builder");
    expect(remembered.map(value => JSON.parse(value) as unknown)).toEqual([
      [["t7", "p1"]],
    ]);
  });

  it("remembers no entry from the Pages panel, so the builder previews the most recent", async () => {
    routing = {
      data: { mayManageRouting: false },
      error: null,
      fetching: false,
    };
    const { dialog } = show(EVENTS);
    fireEvent.click(await createEnabled(dialog));
    await waitFor(() => expect(navigated).toHaveLength(1));
    expect(navigated[0]).toBe("/admin/collections/templates/t7/builder");
    expect(remembered).toEqual([]);
  });

  it("creates on Enter in the address, inside a host that holds back Enter for forms outside a section", async () => {
    // The admin's side panel holds back the browser's Enter-to-submit for
    // any input whose form lies outside the section, and a dialog's form is
    // portaled outside it. A stand-in for that host's guard, as it acts.
    const guard = (event: React.KeyboardEvent<HTMLDivElement>) => {
      const input = event.target;
      if (
        event.key === "Enter" &&
        input instanceof HTMLInputElement &&
        input.form !== null &&
        !event.currentTarget.contains(input.form)
      ) {
        event.preventDefault();
      }
    };
    render(
      <div className="contents" onKeyDownCapture={guard}>
        <TemplateCreateDialog open onOpenChange={vi.fn()} facts={EVENTS} />
      </div>
    );
    const dialog = screen.getByRole("dialog", {
      name: "Design how each event looks",
    });
    await createEnabled(dialog);
    fireEvent.keyDown(within(dialog).getByRole("textbox"), { key: "Enter" });
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ address: "/events" });
  });

  it("freezes the dialog while it creates: no change, no dismissing", async () => {
    let finish: (value: unknown) => void = () => undefined;
    writeAnswer = () =>
      new Promise(resolve => {
        finish = resolve;
      });
    const { dialog, onOpenChange } = show(EVENTS);
    const input = within(dialog).getByRole("textbox");
    fireEvent.change(input, { target: { value: "events" } });
    fireEvent.click(await createEnabled(dialog));
    await within(dialog).findByText("Creating…");
    expect(input.hasAttribute("disabled")).toBe(true);
    for (const radio of within(dialog).getAllByRole("radio")) {
      expect(radio.hasAttribute("disabled")).toBe(true);
    }
    expect(
      within(dialog)
        .getByRole("button", { name: "Cancel" })
        .hasAttribute("disabled")
    ).toBe(true);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalled();
    finish({
      message: "",
      item: { template: { id: "t7", title: "Event template" } },
    });
    await waitFor(() => expect(navigated).toHaveLength(1));
  });

  it("says a refusal in the dialog, which stays open with what was typed", async () => {
    writeAnswer = () =>
      Promise.reject(
        new Error('The collection "events" already has a template.')
      );
    const { dialog } = show(EVENTS);
    const input = within(dialog).getByRole("textbox");
    fireEvent.change(input, { target: { value: "events" } });
    fireEvent.click(await createEnabled(dialog));
    expect(
      await within(dialog).findByText(
        'The collection "events" already has a template.'
      )
    ).toBeTruthy();
    expect((input as HTMLInputElement).value).toBe("events");
    expect(navigated).toEqual([]);
  });
});
