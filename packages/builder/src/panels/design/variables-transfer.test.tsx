// @vitest-environment jsdom

/**
 * The Design panel's ⋯ menu, as an author meets it: its items and their
 * order, the keyboard, the toast an export ends with and the list of what it
 * did not write, an import refused in part, and the CSS variables it copies.
 */
import {
  compileSiteSheet,
  emitTokenBlocks,
  MAX_TOKEN_LABEL_LENGTH,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { Toaster, toast as toasts } from "@nextlyhq/ui";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import * as React from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { labelNotInName } from "../../shared/label-in-name.fixture";
import { useVariablesTransfer } from "./variables-transfer";

/** The menu and its dialogs, hosted as the Design panel hosts them. */
function Host({
  tokens,
  readOnly = false,
  onChange = () => undefined,
  toaster = true,
  lastGroup,
}: {
  tokens: SiteTokenSet;
  readOnly?: boolean;
  onChange?: (tokens: SiteTokenSet) => void;
  /** Off where the toaster lives above the panel, as in the editor. */
  toaster?: boolean;
  /** The colour group the author last opened in the Colours tab. */
  lastGroup?: string;
}): React.JSX.Element {
  const latest = React.useRef(tokens);
  const transfer = useVariablesTransfer({
    onChange: next => {
      latest.current = next;
      onChange(next);
    },
    currentTokens: () => latest.current,
    readOnly,
  });
  const { noteGroup } = transfer.colours;
  React.useEffect(() => {
    if (lastGroup !== undefined) noteGroup(lastGroup);
  }, [lastGroup, noteGroup]);
  return (
    <>
      <div data-testid="header">{transfer.menu}</div>
      <div data-testid="panel">{transfer.overlays}</div>
      {toaster ? <Toaster /> : null}
    </>
  );
}

/**
 * The Design panel beside a switch to another panel, with the toaster above
 * both, as the editor has it: leaving Design unmounts the menu and its list
 * while a toast it raised is still on screen.
 */
function Switching({ tokens }: { tokens: SiteTokenSet }): React.JSX.Element {
  const [design, setDesign] = React.useState(true);
  return (
    <>
      {design ? <Host tokens={tokens} toaster={false} /> : null}
      <button type="button" onClick={() => setDesign(false)}>
        Layers
      </button>
      <Toaster />
    </>
  );
}

const MORE = "More design actions";

afterEach(() => {
  cleanup();
  // Sonner keeps its toasts in a store of its own module, which outlives the
  // Toaster each test mounts, and a Toaster that mounts is handed every toast
  // still active in it (sonner 2.0.8). Dismissed here, a toast one test leaves
  // on screen does not show again in the next test's Toaster.
  toasts.dismiss();
  vi.useRealTimers();
});

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => undefined;
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  // The toaster follows the device's scheme, which jsdom cannot answer.
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
    }),
  });
  // A download needs an object URL, which jsdom does not make.
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: () => "blob:variables",
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: () => undefined,
  });
});

const WITH_DARK: SiteTokenSet = {
  tokens: [
    {
      name: "color.brand",
      kind: "color",
      values: { light: "#1d2b6b", dark: "#8fa7ff" },
    },
    { name: "space.4", kind: "dimension", values: { light: "1rem" } },
  ],
};

const WITH_SHADOW: SiteTokenSet = {
  tokens: [
    ...WITH_DARK.tokens,
    {
      name: "shadow.card",
      label: "Card shadow",
      kind: "shadow",
      values: { light: "0 1px 2px rgb(0 0 0 / 0.2)" },
    },
  ],
};

async function openMenu(): Promise<HTMLElement> {
  fireEvent.keyDown(screen.getByRole("button", { name: MORE }), {
    key: "Enter",
  });
  return screen.findByRole("menu");
}

/** The design token export's name: its words, then the format it draws. */
const EXPORT_TOKENS = "Export variables (.json), DTCG 2025.10";

async function choose(item: string): Promise<void> {
  await openMenu();
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

/** An item's name as a screen reader reads it. */
function nameOf(item: HTMLElement): string {
  return item.getAttribute("aria-label") ?? item.textContent ?? "";
}

/** The toast that says `text`, once it is drawn. */
async function toastSaying(text: RegExp | string): Promise<HTMLElement> {
  const title = await screen.findByText(text);
  const toast = title.closest("[data-sonner-toast]");
  if (!(toast instanceof HTMLElement)) throw new Error("not in a toast");
  return toast;
}

describe("the More design actions menu", () => {
  it("is one ⋯ button in the header, named for assistive technology", () => {
    render(<Host tokens={WITH_DARK} />);
    const header = screen.getByTestId("header");
    const button = within(header).getByRole("button", { name: MORE });
    // No browser tooltip, and no visible words: an icon with its name.
    expect(button.getAttribute("title")).toBeNull();
    expect(button.textContent).toBe("");
    expect(button.querySelector("svg")).not.toBeNull();
  });

  it("holds the four actions in order, then Paste colors… and Style guide, the export's format drawn as a hint and said in its name", async () => {
    render(<Host tokens={WITH_DARK} />);
    const menu = await openMenu();
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map(nameOf)).toEqual([
      "Import variables…",
      EXPORT_TOKENS,
      "Export for Figma",
      "Copy CSS variables",
      "Paste colors…",
      "Style guide",
    ]);
    const tokensItem = items[1] as HTMLElement;
    const hint = tokensItem.querySelector(".nx-design-more__hint");
    expect(hint?.textContent).toBe("DTCG 2025.10");
    // Every word the item draws, the hint's included, is in its name in
    // order, so a speech-input user saying what they see reaches it; and the
    // format is said once, not again as a description.
    expect(labelNotInName(tokensItem)).toBeNull();
    expect(tokensItem.hasAttribute("aria-describedby")).toBe(false);
    // "DTCG" is the hint and nowhere else.
    for (const item of items) {
      if (item === tokensItem) continue;
      expect(item.textContent).not.toMatch(/DTCG/);
    }
  });

  it("works from the keyboard: Enter opens it on the first item, arrows move, Escape returns to the button", async () => {
    render(<Host tokens={WITH_DARK} />);
    const button = screen.getByRole("button", { name: MORE });
    button.focus();
    const menu = await openMenu();
    const items = within(menu).getAllByRole("menuitem");
    await waitFor(() => expect(document.activeElement).toBe(items[0]));
    fireEvent.keyDown(items[0] as HTMLElement, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(items[1]));
    fireEvent.keyDown(items[1] as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(button);
  });

  it("opens Paste colors beside the menu, and gives focus back to the menu's button when it closes", async () => {
    render(<Host tokens={WITH_DARK} />);
    const button = screen.getByRole("button", { name: MORE });
    const menu = await openMenu();
    fireEvent.click(
      within(menu).getByRole("menuitem", { name: "Paste colors…" })
    );
    const box = await screen.findByRole("dialog", { name: "Paste colors" });
    expect(within(box).getByLabelText("One color per line")).toBeDefined();
    fireEvent.keyDown(box, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Paste colors" })).toBeNull()
    );
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("leaves Import and Paste colors out for an author who may not change the design", async () => {
    render(<Host tokens={WITH_DARK} readOnly />);
    const menu = await openMenu();
    expect(within(menu).getAllByRole("menuitem").map(nameOf)).toEqual([
      EXPORT_TOKENS,
      "Export for Figma",
      "Copy CSS variables",
      // The guide is only looked at, so it stays for a reader.
      "Style guide",
    ]);
  });
});

describe("an export ends with a toast", () => {
  it("names the files in words, and leaves no box behind", async () => {
    render(<Host tokens={WITH_DARK} />);
    await choose(EXPORT_TOKENS);
    await toastSaying(
      "Variables exported: variables, and dark values in a theme file (2 files)"
    );
    // Nothing lasting is drawn in the panel: no report, no Dismiss.
    expect(screen.getByTestId("panel").textContent).toBe("");
    expect(document.querySelector(".nx-vars__report")).toBeNull();
  });

  it("counts one file when no variable has a dark value", async () => {
    render(
      <Host
        tokens={{
          tokens: [
            { name: "space.4", kind: "dimension", values: { light: "1rem" } },
          ],
        }}
      />
    );
    await choose(EXPORT_TOKENS);
    await toastSaying("Variables exported: variables (1 file)");
  });

  it("names the Figma files by mode", async () => {
    render(<Host tokens={WITH_DARK} />);
    await choose("Export for Figma");
    const toast = await toastSaying(
      "Exported for Figma: light mode and dark mode (2 files)"
    );
    // Everything was written, so there is no list to open.
    expect(
      within(toast).queryByRole("button", { name: "What wasn't exported" })
    ).toBeNull();
  });

  it("says nothing was written when the site has no variables", async () => {
    render(<Host tokens={{ tokens: [] }} />);
    await choose("Export for Figma");
    await toastSaying(/No file was written/);
  });
});

describe("What wasn't exported", () => {
  it("lists a shadow left out of Figma, what happened and why", async () => {
    render(<Host tokens={WITH_SHADOW} />);
    await choose("Export for Figma");
    const toast = await toastSaying(
      "Exported for Figma: light mode and dark mode (2 files)"
    );
    fireEvent.click(
      within(toast).getByRole("button", { name: "What wasn't exported" })
    );
    const list = await screen.findByRole("dialog", {
      name: "What wasn't exported",
    });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    const row = rows[0] as HTMLElement;
    expect(within(row).getByText("Card shadow")).toBeDefined();
    expect(within(row).getByText("Left out")).toBeDefined();
    expect(
      within(row).getByText(
        "Figma keeps these as effect styles and text styles; the variables they use are in the file"
      )
    ).toBeDefined();
  });

  it("lists a value the token file keeps only for Nextly", async () => {
    render(
      <Host
        tokens={{
          tokens: [
            {
              name: "space.lead",
              label: "Lead",
              kind: "dimension",
              values: { light: "1.5em" },
            },
          ],
        }}
      />
    );
    await choose(EXPORT_TOKENS);
    const toast = await toastSaying("Variables exported: variables (1 file)");
    fireEvent.click(
      within(toast).getByRole("button", { name: "What wasn't exported" })
    );
    const list = await screen.findByRole("dialog", {
      name: "What wasn't exported",
    });
    const row = within(list).getAllByRole("listitem")[0] as HTMLElement;
    expect(within(row).getByText("Lead")).toBeDefined();
    expect(within(row).getByText("Kept for Nextly only")).toBeDefined();
    expect(
      within(row).getByText("Design tools take sizes in px or rem only.")
    ).toBeDefined();
  });

  it("takes its button off the toast when the author leaves Design", async () => {
    render(<Switching tokens={WITH_SHADOW} />);
    await choose("Export for Figma");
    const toast = await toastSaying(/Exported for Figma/);
    expect(
      within(toast).getByRole("button", { name: "What wasn't exported" })
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Layers" }));
    // The list belonged to the panel that has gone, so a button left on the
    // toast would open nothing, then or after Design comes back.
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "What wasn't exported" })
      ).toBeNull();
    });
  });

  it("takes focus when opened from the toast, and closes with Escape back to the ⋯ button", async () => {
    render(<Host tokens={WITH_SHADOW} />);
    await choose("Export for Figma");
    const toast = await toastSaying(/Exported for Figma/);
    // Pressed as a browser presses it: the button takes focus first. The
    // toaster hands focus back to where it came from when focus leaves it,
    // which must not pull it out of the list just opened.
    const link = within(toast).getByRole("button", {
      name: "What wasn't exported",
    });
    act(() => {
      link.focus();
    });
    fireEvent.click(link);
    const list = await screen.findByRole("dialog", {
      name: "What wasn't exported",
    });
    await waitFor(() =>
      expect(list.contains(document.activeElement)).toBe(true)
    );
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(list.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: MORE })
    );
  });
});

/** Choose files through the hidden input, as the menu's Import does. */
async function chooseFile(name: string, contents: string): Promise<void> {
  const file = new File([contents], name, { type: "application/json" });
  // jsdom's File has no `text()`, which the transfer reads it with.
  Object.defineProperty(file, "text", {
    value: () => Promise.resolve(contents),
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText("Choose variable files to import"), {
      target: { files: [file] },
    });
  });
}

const COLOUR = {
  $type: "color",
  $value: { colorSpace: "srgb", components: [1, 0, 0], hex: "#ff0000" },
};

/**
 * Put the toaster on a clock the test can move: installed before the toast is
 * made, since a timer set on the real clock is out of the fake one's reach.
 * It still advances by itself, so the waits for the dialog and the toast run.
 */
function onATestClock(): void {
  vi.useFakeTimers({ shouldAdvanceTime: true });
}

/** Let a minute pass on the toaster's clock. */
function aMinutePasses(): void {
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
}

describe("an import refused in part", () => {
  it("keeps its message in the panel until it is dismissed, naming each skipped value and why", async () => {
    onATestClock();
    const onChange = vi.fn();
    render(<Host tokens={WITH_DARK} onChange={onChange} />);
    await chooseFile(
      "partly.tokens.json",
      JSON.stringify({
        color: { accent: COLOUR },
        motion: { ease: { $type: "cubicBezier", $value: [0, 0, 1, 1] } },
      })
    );
    const preview = await screen.findByRole("dialog", {
      name: "Import variables",
    });
    fireEvent.click(within(preview).getByRole("button", { name: "Import" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const notice = await within(screen.getByTestId("panel")).findByRole(
      "group",
      { name: "Imported 1 variable. 1 value was skipped:" }
    );
    expect(within(notice).getByText(/"motion\.ease"/).textContent).toMatch(
      /has the type "cubicBezier", which this site has no token kind for/
    );

    // Long after a toast would have gone, it is still there.
    aMinutePasses();
    expect(notice.isConnected).toBe(true);

    fireEvent.click(within(notice).getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(notice.isConnected).toBe(false));
  });

  it("lets a clean import's toast go by itself", async () => {
    // The control for the one above: the same wait does remove a toast that
    // is not asked to stay.
    onATestClock();
    render(<Host tokens={WITH_DARK} />);
    await chooseFile(
      "clean.tokens.json",
      JSON.stringify({ color: { accent: COLOUR } })
    );
    const preview = await screen.findByRole("dialog", {
      name: "Import variables",
    });
    fireEvent.click(within(preview).getByRole("button", { name: "Import" }));
    const toast = await toastSaying("Imported 1 variable.");
    expect(within(toast).queryByRole("button", { name: "Dismiss" })).toBeNull();
    aMinutePasses();
    await waitFor(() => expect(toast.isConnected).toBe(false));
  });

  it("keeps a file it could not read in the panel too, with the reason", async () => {
    render(<Host tokens={WITH_DARK} />);
    await chooseFile("broken.json", "{");
    const notice = await within(screen.getByTestId("panel")).findByRole(
      "group",
      { name: /can't be read/ }
    );
    expect(
      within(notice).getByRole("button", { name: "Dismiss" })
    ).toBeDefined();
  });
});

describe("Copy CSS variables", () => {
  let copied: string[] = [];
  beforeEach(() => {
    copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          copied.push(text);
          return Promise.resolve();
        },
      },
    });
  });

  it("copies the site sheet's variable blocks, light and dark, and says so", async () => {
    render(<Host tokens={WITH_DARK} />);
    await choose("Copy CSS variables");
    await toastSaying(
      "CSS variables copied: light and dark values, named --site-…"
    );
    expect(copied).toHaveLength(1);
    const text = copied[0] ?? "";
    expect(text).toBe(`${emitTokenBlocks(WITH_DARK, ":root").css}\n`);
    const sheet = compileSiteSheet(
      { tokens: WITH_DARK, breakpoints: { viewport: [], container: [] } },
      {}
    ).css;
    expect(sheet).toContain(text.trimEnd());
    expect(text).toContain("--site-color-brand:#1d2b6b");
    expect(text).toContain("--site-color-brand:#8fa7ff");
  });

  it("names the site's own prefix", async () => {
    render(<Host tokens={{ ...WITH_DARK, prefix: "--brand-" }} />);
    await choose("Copy CSS variables");
    await toastSaying(
      "CSS variables copied: light and dark values, named --brand-…"
    );
    expect(copied[0]).toContain("--brand-color-brand:");
  });

  it("says so when the browser refuses the clipboard", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("denied")) },
    });
    render(<Host tokens={WITH_DARK} />);
    await choose("Copy CSS variables");
    await toastSaying(/couldn't be copied/);
  });

  it("names a variable the copy left out, until the author dismisses it", async () => {
    // Two code names that make one CSS name: the sheet writes the first and
    // leaves the second out, and so does the copy.
    render(
      <Host
        tokens={{
          tokens: [
            {
              name: "color.primary-dark",
              kind: "color",
              values: { light: "#111111" },
            },
            {
              name: "color-primary.dark",
              kind: "color",
              values: { light: "#222222" },
            },
          ],
        }}
      />
    );
    await choose("Copy CSS variables");
    const toast = await toastSaying(/1 variable was left out/);
    expect(within(toast).getByText(/color-primary\.dark/)).toBeDefined();
    expect(
      within(toast).getByRole("button", { name: "Dismiss" })
    ).toBeDefined();
    expect(copied[0]).toContain("--site-color-primary-dark:#111111");
  });

  it("is offered to an author who may not change the design", async () => {
    render(<Host tokens={WITH_DARK} readOnly />);
    await choose("Copy CSS variables");
    await toastSaying(/CSS variables copied/);
  });
});

/** A kit as people have one: names with spaces, string colors, groups. */
const KIT = JSON.stringify({
  Brand: {
    "Yellow 50": { $type: "color", $value: "#FFFBE0" },
    "Deep Blue": { $type: "color", $value: "rgb(30 64 175)" },
  },
  "Accent Pink": { $type: "color", $value: "hsl(330 80% 60%)" },
  "bad one": { $type: "color", $value: "not a color" },
});

/** A site with two color groups of its own. */
const GROUPED: SiteTokenSet = {
  tokens: [
    {
      name: "color.ink",
      kind: "color",
      group: "Basics",
      values: { light: "#111111" },
    },
    {
      name: "color.sun",
      kind: "color",
      group: "Warm",
      values: { light: "#ffcc00" },
    },
  ],
};

const SKIPPED_LINE =
  "bad one: “not a color” isn't a color. Use a name like Brand blue and a value like #1E40AF.";

/** The import preview once a file is chosen. */
async function previewOf(text: string): Promise<HTMLElement> {
  await chooseFile("kit.tokens.json", text);
  return screen.findByRole("dialog", { name: "Import variables" });
}

/** Pick an option in the preview's group menu. */
async function putInto(preview: HTMLElement, group: string): Promise<void> {
  fireEvent.pointerDown(
    within(preview).getByRole("combobox", {
      name: "Put colors without a group in:",
    }),
    { button: 0, ctrlKey: false, pointerType: "mouse" }
  );
  fireEvent.click(await screen.findByRole("option", { name: group }));
}

describe("importing a kit with grouped colors", () => {
  it("shows each new group of the file with its colors, marked as new", async () => {
    render(<Host tokens={GROUPED} />);
    const preview = await previewOf(KIT);
    const brand = within(preview).getByRole("listitem", { name: /^Brand/ });
    expect(within(brand).getByText("New group")).toBeDefined();
    expect(within(brand).getByText("Yellow 50, Deep Blue")).toBeDefined();
  });

  it("asks where colors without a group go: the kit's groups, the file's, and New group…", async () => {
    render(<Host tokens={GROUPED} />);
    const preview = await previewOf(KIT);
    const asked = within(preview).getByRole("region", {
      name: "Colors without a group",
    });
    expect(within(asked).getByText("Accent Pink")).toBeDefined();
    const menu = within(asked).getByRole("combobox", {
      name: "Put colors without a group in:",
    });
    // It starts on the kit's last group, where such a color always landed.
    expect(menu.textContent).toBe("Warm");
    fireEvent.pointerDown(menu, {
      button: 0,
      ctrlKey: false,
      pointerType: "mouse",
    });
    const options = await screen.findAllByRole("option");
    expect(options.map(option => option.textContent)).toEqual([
      "Basics",
      "Warm",
      "Brand",
      "New group…",
    ]);
  });

  it("starts the question on the group last opened in the Colours tab", async () => {
    render(<Host tokens={GROUPED} lastGroup="Basics" />);
    const preview = await previewOf(KIT);
    expect(
      within(preview).getByRole("combobox", {
        name: "Put colors without a group in:",
      }).textContent
    ).toBe("Basics");
  });

  it("puts them in the group chosen, as one change", async () => {
    const onChange = vi.fn();
    render(<Host tokens={GROUPED} onChange={onChange} />);
    const preview = await previewOf(KIT);
    await putInto(preview, "Basics");
    fireEvent.click(within(preview).getByRole("button", { name: "Import" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const stored = onChange.mock.calls[0]?.[0] as SiteTokenSet;
    const pink = stored.tokens.find(token => token.label === "Accent Pink");
    expect(pink?.group).toBe("Basics");
    expect(
      stored.tokens.find(token => token.label === "Yellow 50")?.group
    ).toBe("Brand");
  });

  it("makes a new group from a name typed for it, and waits for the name", async () => {
    const onChange = vi.fn();
    render(<Host tokens={GROUPED} onChange={onChange} />);
    const preview = await previewOf(KIT);
    await putInto(preview, "New group…");
    const importing = within(preview).getByRole("button", { name: "Import" });
    expect(importing).toHaveProperty("disabled", true);
    fireEvent.change(
      within(preview).getByRole("textbox", { name: "Group name" }),
      {
        target: { value: "Accents" },
      }
    );
    fireEvent.click(importing);
    const stored = onChange.mock.calls[0]?.[0] as SiteTokenSet;
    expect(
      stored.tokens.find(token => token.label === "Accent Pink")?.group
    ).toBe("Accents");
  });

  it("asks nothing where no group could be offered, and imports at once", async () => {
    const onChange = vi.fn();
    render(<Host tokens={{ tokens: [] }} onChange={onChange} />);
    const preview = await previewOf(
      JSON.stringify({ "Accent Pink": { $type: "color", $value: "#e85c9f" } })
    );
    expect(
      within(preview).queryByRole("region", { name: "Colors without a group" })
    ).toBeNull();
    fireEvent.click(within(preview).getByRole("button", { name: "Import" }));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("lists the colors it asks nothing about, by name", async () => {
    render(<Host tokens={{ tokens: [] }} />);
    const preview = await previewOf(
      JSON.stringify({ "Accent Pink": { $type: "color", $value: "#e85c9f" } })
    );
    const colors = within(preview).getByRole("listitem", { name: "Colors" });
    expect(within(colors).getByText("Accent Pink")).toBeDefined();
  });

  it("takes a new group's name only where it can be stored", async () => {
    render(<Host tokens={GROUPED} />);
    const preview = await previewOf(KIT);
    await putInto(preview, "New group…");
    const name = within(preview).getByRole("textbox", { name: "Group name" });
    expect(name).toHaveProperty("maxLength", MAX_TOKEN_LABEL_LENGTH);
    fireEvent.change(name, {
      target: { value: "g".repeat(MAX_TOKEN_LABEL_LENGTH + 1) },
    });
    expect(
      within(preview).getByRole("button", { name: "Import" })
    ).toHaveProperty("disabled", true);
  });

  it("asks nothing when every new color has a group", async () => {
    render(<Host tokens={GROUPED} />);
    const preview = await previewOf(
      JSON.stringify({ Brand: { Blue: { $type: "color", $value: "#00f" } } })
    );
    expect(
      within(preview).queryByRole("combobox", {
        name: "Put colors without a group in:",
      })
    ).toBeNull();
  });
});

describe("a value an import can't take", () => {
  it("says what would work in the preview, with an example", async () => {
    render(<Host tokens={GROUPED} />);
    const preview = await previewOf(KIT);
    expect(within(preview).getByText(SKIPPED_LINE)).toBeDefined();
  });

  it("stays in the panel after the import until it is dismissed", async () => {
    onATestClock();
    render(<Host tokens={GROUPED} />);
    const preview = await previewOf(KIT);
    fireEvent.click(within(preview).getByRole("button", { name: "Import" }));
    const panel = screen.getByTestId("panel");
    const head = "Imported 3 variables. 1 value was skipped:";
    const notice = await within(panel).findByRole("group", { name: head });
    expect(within(notice).getByText(SKIPPED_LINE)).toBeDefined();
    // Drawn in the live region that was there before it.
    expect(within(panel).getByRole("status").contains(notice)).toBe(true);
    aMinutePasses();
    expect(notice.isConnected).toBe(true);
    fireEvent.click(within(notice).getByRole("button", { name: "Dismiss" }));
    expect(within(panel).queryByRole("group", { name: head })).toBeNull();
    // Focus goes back to the menu the import came from.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: MORE })
    );
  });

  it("is cleared when the next import starts", async () => {
    render(<Host tokens={GROUPED} />);
    const preview = await previewOf(KIT);
    fireEvent.click(within(preview).getByRole("button", { name: "Import" }));
    const panel = screen.getByTestId("panel");
    const first = "Imported 3 variables. 1 value was skipped:";
    await within(panel).findByRole("group", { name: first });
    await choose("Import variables…");
    expect(within(panel).queryByRole("group", { name: first })).toBeNull();
    // A second import's own messages are its alone.
    const second = await previewOf(
      JSON.stringify({
        Good: { $type: "color", $value: "#00f" },
        "Other bad": { $type: "color", $value: "nope" },
      })
    );
    expect(within(second).queryByText(SKIPPED_LINE)).toBeNull();
    fireEvent.click(within(second).getByRole("button", { name: "Import" }));
    const notice = await within(panel).findByRole("group", {
      name: "Imported 1 variable. 1 value was skipped:",
    });
    expect(within(notice).queryByText(SKIPPED_LINE)).toBeNull();
    expect(within(notice).getByText(/^Other bad: “nope”/)).toBeDefined();
  });
});

describe("a light-only file changing a color with a dark value", () => {
  /** The brand color in a new red, and no dark value for it. */
  const LIGHT_ONLY = JSON.stringify({ color: { brand: COLOUR } });
  const REMOVE =
    "Remove this site's dark values from the colors this file changes";

  it("says in the color's row that its dark value stays", async () => {
    render(<Host tokens={WITH_DARK} />);
    const preview = await previewOf(LIGHT_ONLY);
    expect(
      within(preview).getByText("#8fa7ff → kept (the file has none)")
    ).toBeDefined();
  });

  it("offers, unticked, to remove it, and keeps it when left unticked", async () => {
    const onChange = vi.fn();
    render(<Host tokens={WITH_DARK} onChange={onChange} />);
    const preview = await previewOf(LIGHT_ONLY);
    const offer = within(preview).getByRole("checkbox", { name: REMOVE });
    expect(offer.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(within(preview).getByRole("button", { name: "Import" }));
    const stored = onChange.mock.calls[0]?.[0] as SiteTokenSet;
    expect(
      stored.tokens.find(token => token.name === "color.brand")?.values
    ).toEqual({ light: "#ff0000", dark: "#8fa7ff" });
  });

  it("ticked, says none in the row and stores the light value alone", async () => {
    const onChange = vi.fn();
    render(<Host tokens={WITH_DARK} onChange={onChange} />);
    const preview = await previewOf(LIGHT_ONLY);
    fireEvent.click(within(preview).getByRole("checkbox", { name: REMOVE }));
    expect(within(preview).getByText("#8fa7ff → none")).toBeDefined();
    fireEvent.click(within(preview).getByRole("button", { name: "Import" }));
    expect(onChange).toHaveBeenCalledTimes(1);
    const stored = onChange.mock.calls[0]?.[0] as SiteTokenSet;
    expect(
      stored.tokens.find(token => token.name === "color.brand")?.values
    ).toEqual({ light: "#ff0000" });
  });
});
