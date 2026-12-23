// @vitest-environment jsdom
/**
 * The notice an author gets when the header (or footer) they published now
 * fills the site default, as the admin draws it: both lines, word for word,
 * and "Change in Settings" opening the site's Settings, where the default
 * header and footer are chosen. And when the
 * screen asks for it: once the component is live with nothing unpublished,
 * never for any other document.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FillNoticesResult } from "../default-layout/fill-notice-contract";

type Status = { status: string; hasWorkingDraft: boolean } | null;
let status: Status = null;
/** When the document was last stored, as the editor's save state says. */
let storedAt = new Date(1_000);
const writes: Array<{ path: string }> = [];
let answer: { item?: FillNoticesResult } | undefined;
/** Where a test holds the answer back, what it waits for. */
let held: Promise<void> | undefined;
const navigateTo = vi.fn();

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  navigateTo: (href: string) => navigateTo(href),
  useDocumentStatus: () => status,
  useDocumentActions: () => ({ saveState: { kind: "saved", at: storedAt } }),
  writePluginRoute: async (write: { path: string }) => {
    writes.push(write);
    await held;
    return answer;
  },
}));

/** Whether the person may manage the site, once their permissions are known. */
let mayManageSite = true;
vi.mock("@nextlyhq/plugin-sdk/client", () => ({
  useCan: (permission: string) =>
    permission === "manage-page-builder-site" && mayManageSite,
}));

// The toaster follows the system theme, which jsdom cannot answer.
window.matchMedia = ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => false,
})) as typeof window.matchMedia;

const { Toaster, toast } = await import("@nextlyhq/ui");
const { sayFillNotices, showFillNotices, useFilledDefaultNotice } =
  await import("./filled-default-notice");

const SETTINGS = "/admin/plugins/nextlyhq-plugin-page-builder/settings";

const filled = (
  area: "header" | "footer",
  title: string
): FillNoticesResult => ({
  fills: [{ area, component: { id: `${area}-1`, title } }],
});

function Screen({ isComponent }: { isComponent: boolean }) {
  useFilledDefaultNotice(isComponent ? "component" : "page");
  return null;
}

beforeEach(() => {
  status = null;
  storedAt = new Date(1_000);
  writes.length = 0;
  answer = undefined;
  held = undefined;
  mayManageSite = true;
  navigateTo.mockClear();
});

afterEach(async () => {
  // Every toast closed and gone before the toaster unmounts: a toast removes
  // itself on a timer after it closes, and one still pending when the file's
  // environment is torn down fires with no window to update.
  act(() => {
    toast.dismiss();
  });
  await waitFor(() => {
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  });
  cleanup();
});

describe("the notice that a first header now fills the default", () => {
  it("says the header now shows on every page, that pages with their own keep theirs, and links to the site's Settings", async () => {
    render(<Toaster />);
    act(() => showFillNotices(filled("header", "Acme header"), true));
    expect(
      await screen.findByText("Acme header now shows on every page.")
    ).toBeTruthy();
    expect(
      screen.getByText("Pages that chose a different header keep theirs.")
    ).toBeTruthy();
    // A click alone: the toast's swipe handling asks for pointer capture,
    // which jsdom does not have.
    fireEvent.click(screen.getByRole("button", { name: "Change in Settings" }));
    expect(navigateTo).toHaveBeenCalledWith(SETTINGS);
    // No list of headers and footers of its own is named.
    expect(
      screen.queryByRole("button", { name: /Header & footer/ })
    ).toBeNull();
  });

  it("says footer for a footer", async () => {
    render(<Toaster />);
    act(() => showFillNotices(filled("footer", "Acme footer"), true));
    expect(
      await screen.findByText("Acme footer now shows on every page.")
    ).toBeTruthy();
    expect(
      screen.getByText("Pages that chose a different footer keep theirs.")
    ).toBeTruthy();
  });

  it("offers the way to Settings to those who may manage the site, once their permissions say so", async () => {
    status = { status: "published", hasWorkingDraft: false };
    const screenOf = () => (
      <>
        <Toaster />
        <Screen isComponent />
      </>
    );
    mayManageSite = false;
    answer = { item: filled("header", "Acme header") };
    const view = render(screenOf());
    expect(
      await screen.findByText("Acme header now shows on every page.")
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Change in Settings" })
    ).toBeNull();

    // Permissions arriving ask for nothing again; the next fill has the way.
    mayManageSite = true;
    view.rerender(screenOf());
    expect(writes).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Change in Settings" })
    ).toBeNull();
    answer = { item: filled("footer", "Acme footer") };
    storedAt = new Date(2_000);
    view.rerender(screenOf());
    expect(
      await screen.findByRole("button", { name: "Change in Settings" })
    ).toBeTruthy();
    expect(writes).toHaveLength(2);
  });

  it.each([
    ["the component's own screen", true],
    ["a header published in place", false],
  ])(
    "goes by the permissions as they stand when the answer comes, on %s",
    async (_where, ownScreen) => {
      if (ownScreen) status = { status: "published", hasWorkingDraft: false };
      const screenOf = () => (
        <>
          <Toaster />
          <Screen isComponent={ownScreen} />
        </>
      );
      mayManageSite = false;
      answer = { item: filled("header", "Acme header") };
      let release = () => {};
      held = new Promise(resolve => {
        release = resolve;
      });
      const view = render(screenOf());
      if (!ownScreen) void sayFillNotices(() => mayManageSite);
      expect(writes).toHaveLength(1);

      mayManageSite = true;
      view.rerender(screenOf());
      act(() => release());
      expect(
        await screen.findByRole("button", { name: "Change in Settings" })
      ).toBeTruthy();
      expect(writes).toHaveLength(1);
    }
  );

  it("asks once the component is live with nothing unpublished, and says what it is answered", async () => {
    status = { status: "draft", hasWorkingDraft: false };
    const view = render(
      <>
        <Toaster />
        <Screen isComponent />
      </>
    );
    expect(writes).toEqual([]);

    // The publish lands.
    answer = { item: filled("header", "Acme header") };
    status = { status: "published", hasWorkingDraft: false };
    view.rerender(
      <>
        <Toaster />
        <Screen isComponent />
      </>
    );
    expect(
      await screen.findByText("Acme header now shows on every page.")
    ).toBeTruthy();
    expect(writes).toEqual([
      expect.objectContaining({ path: "/default-layout/fill-notices" }),
    ]);

    // An edit not yet published, then its publish: asked again, told
    // nothing new.
    answer = { item: { fills: [] } };
    status = { status: "published", hasWorkingDraft: true };
    view.rerender(
      <>
        <Toaster />
        <Screen isComponent />
      </>
    );
    status = { status: "published", hasWorkingDraft: false };
    view.rerender(
      <>
        <Toaster />
        <Screen isComponent />
      </>
    );
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(
      screen.getAllByText("Acme header now shows on every page.")
    ).toHaveLength(1);
  });

  it("asks again after publishing changes to a component that stays live", async () => {
    status = { status: "published", hasWorkingDraft: false };
    const view = render(
      <>
        <Toaster />
        <Screen isComponent />
      </>
    );
    await waitFor(() => expect(writes).toHaveLength(1));

    // "Use as: Header" chosen and published directly: still live, stored
    // again, and this time the server has a fill to tell.
    answer = { item: filled("header", "Acme header") };
    storedAt = new Date(2_000);
    view.rerender(
      <>
        <Toaster />
        <Screen isComponent />
      </>
    );
    expect(
      await screen.findByText("Acme header now shows on every page.")
    ).toBeTruthy();
    expect(writes).toHaveLength(2);
  });

  it("never asks for a page", () => {
    status = { status: "published", hasWorkingDraft: false };
    render(<Screen isComponent={false} />);
    expect(writes).toEqual([]);
  });
});
