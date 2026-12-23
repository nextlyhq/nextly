// @vitest-environment jsdom
/**
 * Settings' General tab: the homepage, "Site header" and "Site footer", each
 * picker offering the components marked for its part and None, all saved by
 * the tab's one Save, with the switch for colours on words that are not the
 * site's; nothing is written until Save, and "Discard changes" puts the saved
 * values back. A site that draws its header and footer in
 * code shows neither picker.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  SitePartsRead,
  SitePartsRequest,
  SiteWordColours,
} from "../../library-contract";

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@nextlyhq/ui", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/ui")>()),
  toast: toasts,
}));

let inCode = false;
vi.mock("../header-footer-in-code", () => ({
  HEADER_FOOTER_IN_CODE_LINE: "This site draws its header and footer in code.",
  useHeaderFooterInCode: () => inCode,
}));

const setHomePage = vi.fn<(id: string | null) => Promise<unknown>>();
vi.mock("../home-page-client", () => ({
  useHomePage: () => ({
    state: "ready",
    mode: "pages",
    pages: "pages",
    page: { collection: "pages", id: "h", title: "Home" },
  }),
  useSetHomePage: () => setHomePage,
}));

// The homepage's own picker is tested on its own; here it hands General a
// choice, as its select does.
vi.mock("../editor/site-settings/settings-homepage", () => ({
  HomepageSetting: ({
    draft,
  }: {
    draft: { value?: string; onChange: (id: string) => void };
  }) => (
    <button type="button" onClick={() => draft.onChange("a")}>
      Homepage: {draft.value ?? "h"}
    </button>
  ),
}));

// The builder's canvas reads the page's header and footer through its own
// read, asked again once the site's change.
const askChoicesAgain = vi.fn();
vi.mock("../page-layout", () => ({
  useAskChoicesAgain: () => askChoicesAgain,
}));

let partsRead: SitePartsRead;
const refetch = vi.fn();
const saved = vi.fn<(request: SitePartsRequest) => Promise<SitePartsRead>>();
vi.mock("./site-parts-client", async importOriginal => ({
  ...(await importOriginal<typeof import("./site-parts-client")>()),
  useSiteParts: () => ({
    data: partsRead,
    pending: false,
    error: null,
    fetching: false,
    refetch,
  }),
  saveSiteParts: (request: SitePartsRequest) => saved(request),
}));

let wordColoursRead: SiteWordColours | undefined;
let wordColoursFetching = false;
let wordColoursError: Error | null = null;
const rereadWordColours = vi.fn();
const savedWordColours =
  vi.fn<(allowed: boolean) => Promise<SiteWordColours>>();
vi.mock("./word-colours-client", () => ({
  useSavedWordColours: () => ({
    data: wordColoursRead,
    fetching: wordColoursFetching,
    error: wordColoursError,
    refetch: rereadWordColours,
  }),
  saveCustomWordColours: (allowed: boolean) => savedWordColours(allowed),
}));

// What Radix's select reaches for and jsdom lacks.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

const { GeneralTab } = await import("./general-tab");

beforeEach(() => {
  inCode = false;
  partsRead = {
    header: { kind: "component", id: "h1" },
    footer: null,
    options: {
      header: [
        { id: "h1", title: "Main header" },
        { id: "h2", title: "Promo header" },
      ],
      footer: [{ id: "f1", title: "Main footer" }],
    },
  };
  saved.mockReset();
  saved.mockResolvedValue(partsRead);
  setHomePage.mockReset();
  setHomePage.mockResolvedValue({ page: "a", previous: "h" });
  toasts.success.mockReset();
  toasts.error.mockReset();
  refetch.mockReset();
  askChoicesAgain.mockReset();
  savedWordColours.mockReset();
  savedWordColours.mockImplementation(async allowed => ({
    customWordColours: allowed,
  }));
  rereadWordColours.mockReset();
  wordColoursRead = undefined;
  wordColoursFetching = false;
  wordColoursError = null;
});
afterEach(cleanup);

/** The options a picker offers, opened. */
async function optionsOf(name: string): Promise<(string | null)[]> {
  await userEvent.click(screen.getByRole("combobox", { name }));
  const options = (await screen.findAllByRole("option")).map(
    option => option.textContent
  );
  await userEvent.keyboard("{Escape}");
  return options;
}

describe("Settings' General tab", () => {
  it("offers Site header and Site footer, each with its components and None", async () => {
    render(<GeneralTab />);
    expect(
      screen.getByRole("combobox", { name: "Site header" }).textContent
    ).toContain("Main header");
    expect(await optionsOf("Site header")).toEqual([
      "Main header",
      "Promo header",
      "None",
    ]);
    // Never chosen: the picker asks for one.
    expect(
      screen.getByRole("combobox", { name: "Site footer" }).textContent
    ).toContain("Choose a footer");
    expect(await optionsOf("Site footer")).toEqual(["Main footer", "None"]);
  });

  it("writes nothing until Save, then saves the header, the footer and the homepage together", async () => {
    render(<GeneralTab />);
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toHaveProperty("disabled", true);

    await userEvent.click(
      screen.getByRole("combobox", { name: "Site header" })
    );
    await userEvent.click(screen.getByRole("option", { name: "Promo header" }));
    await userEvent.click(
      screen.getByRole("combobox", { name: "Site footer" })
    );
    await userEvent.click(screen.getByRole("option", { name: "None" }));
    await userEvent.click(screen.getByRole("button", { name: "Homepage: h" }));
    expect(saved).not.toHaveBeenCalled();
    expect(setHomePage).not.toHaveBeenCalled();

    await userEvent.click(save);
    await waitFor(() =>
      expect(toasts.success).toHaveBeenCalledWith("Settings saved.")
    );
    expect(saved).toHaveBeenCalledTimes(1);
    expect(saved).toHaveBeenCalledWith({
      header: { kind: "component", id: "h2" },
      footer: { kind: "none" },
    });
    expect(setHomePage).toHaveBeenCalledWith("a");
    // The canvas behind the builder's dialog draws the new header and footer.
    expect(askChoicesAgain).toHaveBeenCalled();
  });

  it("shows what it saved until the read catches up, with nothing left to save", async () => {
    saved.mockResolvedValue({
      ...partsRead,
      header: { kind: "component", id: "h2" },
      version: "2",
    });
    render(<GeneralTab />);
    await userEvent.click(
      screen.getByRole("combobox", { name: "Site header" })
    );
    await userEvent.click(screen.getByRole("option", { name: "Promo header" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(toasts.success).toHaveBeenCalledWith("Settings saved.")
    );
    // The read still holds Main header: the save's own answer is shown.
    expect(
      screen.getByRole("combobox", { name: "Site header" }).textContent
    ).toContain("Promo header");
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty(
      "disabled",
      true
    );
  });

  it("sends only what changed: the homepage alone writes no header or footer", async () => {
    render(<GeneralTab />);
    await userEvent.click(screen.getByRole("button", { name: "Homepage: h" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(setHomePage).toHaveBeenCalledWith("a"));
    expect(saved).not.toHaveBeenCalled();
  });

  it("puts the saved values back on Discard changes", async () => {
    const editing = vi.fn();
    render(<GeneralTab onEditingChange={editing} />);
    await userEvent.click(
      screen.getByRole("combobox", { name: "Site header" })
    );
    await userEvent.click(screen.getByRole("option", { name: "None" }));
    expect(editing).toHaveBeenLastCalledWith(true);

    await userEvent.click(
      screen.getByRole("button", { name: "Discard changes" })
    );
    expect(
      screen.getByRole("combobox", { name: "Site header" }).textContent
    ).toContain("Main header");
    expect(editing).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty(
      "disabled",
      true
    );
  });

  it("shows the placeholder again when a choice on a part never chosen is discarded", async () => {
    render(<GeneralTab />);
    const footer = screen.getByRole("combobox", { name: "Site footer" });
    await userEvent.click(footer);
    await userEvent.click(screen.getByRole("option", { name: "None" }));
    expect(footer.textContent).toContain("None");
    await userEvent.click(
      screen.getByRole("button", { name: "Discard changes" })
    );
    expect(footer.textContent).toContain("Choose a footer");
  });

  it("reads the saved values again after a refused save, so the next save is made from them", async () => {
    saved.mockRejectedValue(new Error("Someone changed these settings."));
    render(<GeneralTab />);
    await userEvent.click(
      screen.getByRole("combobox", { name: "Site header" })
    );
    await userEvent.click(screen.getByRole("option", { name: "None" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "Someone changed these settings."
      )
    );
    expect(refetch).toHaveBeenCalled();
  });

  it("says why a save was refused, and keeps the choice", async () => {
    saved.mockRejectedValue(
      new Error(
        "Only a published component can be the site header. Publish it first."
      )
    );
    render(<GeneralTab />);
    await userEvent.click(
      screen.getByRole("combobox", { name: "Site header" })
    );
    await userEvent.click(screen.getByRole("option", { name: "Promo header" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "Only a published component can be the site header. Publish it first."
      )
    );
    expect(
      screen.getByRole("combobox", { name: "Site header" }).textContent
    ).toContain("Promo header");
  });

  it("shows neither picker where the site draws its header and footer in code", () => {
    inCode = true;
    render(<GeneralTab />);
    expect(screen.queryByRole("combobox", { name: "Site header" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Site footer" })).toBeNull();
    expect(
      screen.getByText("This site draws its header and footer in code.")
    ).toBeTruthy();
  });
});

describe("the switch for colors on words that are not the site's", () => {
  const theSwitch = () =>
    screen.getByRole("switch", { name: "Custom colors for words" });
  const isOn = () => theSwitch().getAttribute("aria-checked");

  it("is not drawn until it is read, then shows what is saved", () => {
    const page = render(<GeneralTab />);
    expect(screen.queryByRole("switch")).toBeNull();
    wordColoursRead = { customWordColours: false };
    page.rerender(<GeneralTab />);
    expect(isOn()).toBe("false");
    wordColoursRead = { customWordColours: true };
    page.rerender(<GeneralTab />);
    expect(isOn()).toBe("true");
  });

  it("is written by Save alone, read again, and stays as saved until that arrives", async () => {
    wordColoursRead = { customWordColours: false };
    const page = render(<GeneralTab />);
    await userEvent.click(theSwitch());
    expect(isOn()).toBe("true");
    expect(savedWordColours).not.toHaveBeenCalled();

    const save = screen.getByRole("button", { name: "Save" });
    await userEvent.click(save);
    await waitFor(() =>
      expect(toasts.success).toHaveBeenCalledWith("Settings saved.")
    );
    expect(savedWordColours.mock.calls).toEqual([[true]]);
    // Nothing else was chosen, so nothing else is written.
    expect(saved).not.toHaveBeenCalled();
    expect(setHomePage).not.toHaveBeenCalled();
    expect(rereadWordColours).toHaveBeenCalledTimes(1);
    // The read still says off: the save's own answer is shown.
    expect(isOn()).toBe("true");
    expect(save).toHaveProperty("disabled", true);
    // Then whatever is read next, such as someone else's change.
    wordColoursRead = { customWordColours: false };
    page.rerender(<GeneralTab />);
    expect(isOn()).toBe("false");
  });

  it("shows what is stored once it is read again, though the read keeps the same object", async () => {
    // Someone else stored off again before the read: it comes back equal to
    // the one before, and the read keeps the very same object.
    const before = { customWordColours: false };
    wordColoursRead = before;
    const page = render(<GeneralTab />);
    await userEvent.click(theSwitch());
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(toasts.success).toHaveBeenCalledWith("Settings saved.")
    );
    expect(rereadWordColours).toHaveBeenCalledTimes(1);
    expect(isOn()).toBe("true");
    wordColoursFetching = true;
    page.rerender(<GeneralTab />);
    // Still on its way: the save's own answer.
    expect(isOn()).toBe("true");
    wordColoursFetching = false;
    page.rerender(<GeneralTab />);
    expect(wordColoursRead).toBe(before);
    expect(isOn()).toBe("false");
  });

  it("stays as saved where the read after the save fails, until one succeeds", async () => {
    // A failed read keeps its last answer: the one from before the save.
    wordColoursRead = { customWordColours: false };
    const page = render(<GeneralTab />);
    await userEvent.click(theSwitch());
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(toasts.success).toHaveBeenCalledWith("Settings saved.")
    );
    wordColoursFetching = true;
    page.rerender(<GeneralTab />);
    wordColoursFetching = false;
    wordColoursError = new Error("The site did not answer.");
    page.rerender(<GeneralTab />);
    expect(isOn()).toBe("true");
    // The next read succeeds, and finds off stored again.
    wordColoursFetching = true;
    page.rerender(<GeneralTab />);
    expect(isOn()).toBe("true");
    wordColoursFetching = false;
    wordColoursError = null;
    page.rerender(<GeneralTab />);
    expect(isOn()).toBe("false");
  });

  it("is not read again by a save that left it alone", async () => {
    wordColoursRead = { customWordColours: false };
    render(<GeneralTab />);
    await userEvent.click(screen.getByRole("button", { name: "Homepage: h" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(setHomePage).toHaveBeenCalledWith("a"));
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    expect(savedWordColours).not.toHaveBeenCalled();
    expect(rereadWordColours).not.toHaveBeenCalled();
  });

  it("goes back to what is saved on Discard changes", async () => {
    wordColoursRead = { customWordColours: true };
    render(<GeneralTab />);
    await userEvent.click(theSwitch());
    expect(isOn()).toBe("false");
    await userEvent.click(
      screen.getByRole("button", { name: "Discard changes" })
    );
    expect(isOn()).toBe("true");
    expect(savedWordColours).not.toHaveBeenCalled();
  });

  it("says why its save was refused, and keeps the choice", async () => {
    savedWordColours.mockRejectedValue(new Error("You can't change this."));
    wordColoursRead = { customWordColours: false };
    render(<GeneralTab />);
    await userEvent.click(theSwitch());
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith("You can't change this.")
    );
    expect(isOn()).toBe("true");
  });
});
