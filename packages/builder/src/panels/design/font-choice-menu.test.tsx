// @vitest-environment jsdom

/**
 * Design's font list and weight items: a search over every list, each name
 * drawn in its own font once its row scrolls into view (never every font at
 * once), still read as plain text, and "Manage fonts…" last; a weight menu
 * lists the font's own weights first, the others under "Not in this font".
 */
import type { FontFaceDef } from "@nextlyhq/blocks-engine";
import { Select, SelectContent, SelectTrigger } from "@nextlyhq/ui";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  FontChoiceList,
  FontWeightItems,
  weightSections,
  type FontListEntry,
} from "./font-choice-menu";

const BEBAS: FontFaceDef = {
  family: "Bebas Neue",
  src: [{ url: "/api/media/bebas-neue.woff2", format: "woff2" }],
  weight: "400",
};

const CHOICES: readonly FontListEntry[] = [
  {
    key: "own",
    group: "start",
    label: "Your site's own font",
    drawn: undefined,
  },
  {
    key: "bebas",
    group: "site",
    label: "Bebas Neue",
    drawn: '"Bebas Neue", sans-serif',
  },
  { key: "serif", group: "system", label: "Serif", drawn: "serif" },
];

const GROUPS = [
  { group: "start", heading: "" },
  { group: "site", heading: "On this site" },
  { group: "system", heading: "System" },
];

/** What the IntersectionObserver stub was asked to watch, by element. */
let watched: { element: Element; report: (seen: boolean) => void }[] = [];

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
});

afterEach(() => {
  cleanup();
  document.head.innerHTML = "";
  watched = [];
  delete (window as unknown as Record<string, unknown>).IntersectionObserver;
});

/** An IntersectionObserver that reports only when the test says so. */
function stubObserver(): void {
  (window as unknown as Record<string, unknown>).IntersectionObserver =
    class IntersectionObserver {
      private readonly callback: IntersectionObserverCallback;
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback;
      }
      observe(element: Element): void {
        watched.push({
          element,
          report: seen =>
            this.callback(
              [{ isIntersecting: seen, target: element } as never],
              this as never
            ),
        });
      }
      unobserve(): void {}
      disconnect(): void {}
    };
}

function mount(onManageFonts?: () => void): ReturnType<typeof vi.fn> {
  const onPick = vi.fn();
  render(
    <FontChoiceList
      choices={CHOICES}
      currentKey="own"
      onPick={onPick}
      label="Headings font"
      groups={GROUPS}
      faces={[BEBAS]}
      {...(onManageFonts === undefined ? {} : { onManageFonts })}
    />
  );
  return onPick;
}

/** The family an option's name is drawn in, as the browser would read it. */
function drawnFamily(name: string): string {
  const option = screen.getByRole("option", { name });
  const shown = option.querySelector<HTMLElement>(".nx-font-pick__name");
  return shown === null ? "" : getComputedStyle(shown).fontFamily;
}

describe("the font list", () => {
  it("is searchable however short, with its sections and Manage fonts… last", () => {
    mount(() => {});
    const search = screen.getByRole("combobox", { name: "Search fonts" });
    const list = screen.getByRole("listbox", { name: "Headings font" });
    expect(within(list).getAllByRole("option")[0]?.textContent).toBe(
      "Your site's own font"
    );
    expect(
      within(list)
        .getAllByRole("group")
        .map(group => group.getAttribute("aria-label"))
        // The entry writing nothing leads the list unnamed.
        .filter(Boolean)
    ).toEqual(["On this site", "System"]);
    const manage = screen.getByRole("button", { name: "Manage fonts…" });
    // After the list, its last part.
    expect(
      list.compareDocumentPosition(manage) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.change(search, { target: { value: "beb" } });
    expect(
      within(list)
        .getAllByRole("option")
        .map(option => option.textContent)
    ).toEqual(["Bebas Neue"]);
  });

  it("draws each name in its font, a site font through its preview-only name", () => {
    mount();
    expect(drawnFamily("Bebas Neue")).toMatch(/^"?nx-panel-font-\d+"?,/);
    expect(drawnFamily("Serif")).toBe("serif");
    // The entry that writes nothing has no font of its own to draw.
    expect(drawnFamily("Your site's own font")).toBe("");
    // The name stays text a screen reader reads, not a picture of it.
    expect(screen.getByRole("option", { name: "Bebas Neue" }).textContent).toBe(
      "Bebas Neue"
    );
  });

  it("loads a font only once its row scrolls into view", () => {
    stubObserver();
    mount();
    // Nothing is written while no row has been seen.
    expect(drawnFamily("Bebas Neue")).toBe("");
    expect(
      document.head.querySelector("style[data-nx-panel-fonts]")
    ).toBeNull();
    const row = watched.find(each =>
      each.element.closest("[role=option]")?.textContent?.includes("Bebas")
    );
    act(() => row?.report(true));
    expect(drawnFamily("Bebas Neue")).toMatch(/nx-panel-font-\d+/);
    expect(
      document.head.querySelector("style[data-nx-panel-fonts]")?.textContent
    ).toContain("/api/media/bebas-neue.woff2");
  });

  it("picks by keyboard from the search, as every picker does", () => {
    const onPick = mount();
    const search = screen.getByRole("combobox", { name: "Search fonts" });
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onPick).toHaveBeenCalledWith(CHOICES[1]);
  });
});

describe("a weight menu's items", () => {
  it("lists a 400-only font's own weight first, the others under Not in this font", () => {
    render(
      <Select open value="400">
        <SelectTrigger aria-label="Weight" />
        <SelectContent>
          <FontWeightItems own={new Set([400])} />
        </SelectContent>
      </Select>
    );
    const options = screen
      .getAllByRole("option", { hidden: true })
      .map(option => option.textContent);
    expect(options[0]).toBe("Regular 400");
    const faked = screen.getByRole("group", {
      name: "Not in this font",
      hidden: true,
    });
    expect(
      within(faked)
        .getAllByRole("option", { hidden: true })
        .map(option => option.textContent)
    ).toEqual(
      [
        "Thin 100",
        "Extra light 200",
        "Light 300",
        "Medium 500",
        "Semi bold 600",
        "Bold 700",
        "Extra bold 800",
        "Black 900",
      ].map(name => `${name}Browsers fake this weight`)
    );
  });

  it("lists every weight as the font's own while its weights aren't known", () => {
    expect(weightSections(undefined).faked).toEqual([]);
    expect(weightSections(undefined).own).toHaveLength(9);
  });

  it("marks no weight faked where the site has no font files, so the device draws it", () => {
    expect(weightSections(new Set()).faked).toEqual([]);
    expect(weightSections(new Set()).own).toHaveLength(9);
  });
});
