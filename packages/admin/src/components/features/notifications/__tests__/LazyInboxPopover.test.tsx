/**
 * The Inbox popover's own code: fetched as the pointer or the focus reaches
 * the button and not before, waited for under the popover's own name, and
 * asked for again where it did not arrive.
 *
 * Each test imports the button afresh, since what a fetch delivered is kept
 * for the page.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: {
    get: () => Promise.resolve({ total: 0, critical: 0, tabs: {} }),
  },
}));

const POPOVER = "../InboxPopover";

/** What the popover's code draws here: its heading, and that it arrived. */
const arrived = {
  InboxPopover: ({ headingId }: { headingId: string }) => (
    <div>
      <h2 id={headingId}>Inbox</h2>
      <p>The items</p>
    </div>
  ),
};

/** The Inbox button from a fresh page, its popover's code answered by `fetch`. */
async function renderButton(fetch: () => unknown): Promise<HTMLElement> {
  vi.resetModules();
  vi.doMock(POPOVER, () => fetch() as Record<string, unknown>);
  const { InboxButton } = await import("../InboxButton");
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InboxButton />
    </QueryClientProvider>
  );
  return screen.findByTestId("inbox-button");
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.doUnmock(POPOVER);
  vi.restoreAllMocks();
});

describe("the Inbox popover's code", () => {
  it.each([
    ["the pointer", (button: HTMLElement) => fireEvent.pointerEnter(button)],
    ["the focus", (button: HTMLElement) => fireEvent.focus(button)],
  ])(
    "is fetched as %s reaches the button, and not before",
    async (_what, reach) => {
      const fetch = vi.fn(() => arrived);
      const button = await renderButton(fetch);
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(fetch).not.toHaveBeenCalled();

      reach(button);
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("dialog")).toBeNull();
    }
  );

  it("is waited for in a dialog named Inbox, which then shows the items", async () => {
    let arrive: () => void = () => undefined;
    const coming = new Promise<void>(resolve => (arrive = resolve));
    const button = await renderButton(() => coming.then(() => arrived));

    fireEvent.click(button);
    expect(await screen.findByRole("dialog", { name: "Inbox" })).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Loading…");

    arrive();
    expect(await screen.findByText("The items")).toBeVisible();
    expect(screen.getByRole("dialog", { name: "Inbox" })).toBeVisible();
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("is said to be missing where it did not arrive, and Try again fetches it", async () => {
    const fetch = vi
      .fn<() => unknown>()
      .mockImplementationOnce(() => {
        throw new Error("Failed to fetch dynamically imported module");
      })
      .mockImplementation(() => arrived);
    const button = await renderButton(fetch);

    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your Inbox could not be loaded."
    );

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("The items")).toBeVisible();
  });
});
