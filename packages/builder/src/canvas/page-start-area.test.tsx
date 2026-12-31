// @vitest-environment jsdom

/**
 * An empty page's start area: no word of ready-made pages while none is
 * offered, and, once some are, its starter tiles: each is a picture of a
 * page beside the button that starts the page from it.
 *
 * A starter's picture draws the page's own blocks, and a contact page's form
 * draws a submit button of its own. Drawn inside the tile's button, that is a
 * button inside a button, which HTML forbids, and the picture's words become
 * the button's visible text while its name is the title alone, which a voice
 * user can't say. So the picture sits beside the button, hidden from
 * assistive technology and inert, and the button holds only the title.
 *
 * `fireEvent` rather than `@testing-library/user-event`, as the package's
 * other suites: a native button's Enter and Space are its click, which is
 * what is fired; the real keys are the end-to-end suite's.
 *
 * @module page-start-area.test
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StartArea, type StarterPage } from "./page-start-area";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const EMPTY = { formatVersion: 1, kind: "page", nodes: [] } as BlockDocument;

/** What a picture of a contact page draws: a form and its submit button. */
function ContactPicture(): React.JSX.Element {
  return (
    <span className="test-picture">
      <span>Get in touch</span>
      <a href="/contact">Contact us</a>
      <form>
        <input aria-label="Your message" />
        <button type="submit">Send</button>
      </form>
    </span>
  );
}

const REASON = "Uses the Form block, which this site doesn't have.";

const STARTERS: readonly StarterPage[] = [
  { id: "contact", title: "Contact", picture: <ContactPicture /> },
  {
    id: "booking",
    title: "Booking",
    picture: <ContactPicture />,
    unavailable: REASON,
  },
];

/** Anything a person can press, follow, type into or tab to. */
const INTERACTIVE =
  "a[href], button, input, select, textarea, [tabindex], [contenteditable]";

function mount(onStarter = vi.fn()) {
  render(
    <StartArea
      document={EMPTY}
      place={{ x: 0, y: 0 }}
      dragging={false}
      onStart={() => undefined}
      starters={STARTERS}
      onStarter={onStarter}
    />
  );
  // The tiles open from their folded line.
  fireEvent.click(
    screen.getByRole("button", { name: /^Or start from a ready-made page/ })
  );
  return onStarter;
}

/** Each tile in the row, in order. */
function tiles(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>(".nx-page-start__tiles > li"),
  ];
}

/** The button a person presses to start from `title`. */
function chooser(title: string): HTMLElement {
  return screen.getByRole("button", { name: title });
}

/** Every button's accessible name, as the role query computes it. */
function accessibleNames(): Map<HTMLElement, string> {
  const names = new Map<HTMLElement, string>();
  screen.getAllByRole("button", {
    name: (name, element) => {
      names.set(element as HTMLElement, name);
      return true;
    },
  });
  return names;
}

/** An element's visible text, its runs of space as one. */
function visibleText(element: Element): string {
  return (element.textContent ?? "").replace(/\s+/g, " ").trim();
}

describe("an empty page with no starter page offered", () => {
  it.each([
    ["none passed", undefined],
    ["an empty list", [] as readonly StarterPage[]],
  ])(
    "says nothing of ready-made pages (%s), and still offers Add a block",
    (_case, starters) => {
      render(
        <StartArea
          document={EMPTY}
          title="Black Friday"
          place={{ x: 0, y: 0 }}
          dragging={false}
          onStart={() => undefined}
          starters={starters}
          onStarter={vi.fn()}
        />
      );
      expect(screen.getByRole("button", { name: "Add a block" })).toBeTruthy();
      expect(screen.queryByText(/ready-made/i)).toBeNull();
      expect(screen.queryByRole("button", { name: /ready-made/i })).toBeNull();
      expect(document.querySelector(".nx-page-start__starters")).toBeNull();
    }
  );

  it("offers the line once a starter page is offered, with how many there are", () => {
    render(
      <StartArea
        document={EMPTY}
        place={{ x: 0, y: 0 }}
        dragging={false}
        onStart={() => undefined}
        starters={STARTERS}
        onStarter={vi.fn()}
      />
    );
    expect(
      screen.getByRole("button", {
        name: "Or start from a ready-made page (2)",
      })
    ).toBeTruthy();
  });
});

describe("a starter tile", () => {
  it("puts no button, link or field inside another, and React says nothing about nesting", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mount();
    expect(tiles()).toHaveLength(2);
    for (const tile of tiles()) {
      for (const control of tile.querySelectorAll(INTERACTIVE)) {
        // No interactive element has an interactive ancestor in its tile.
        const outer = control.parentElement?.closest(INTERACTIVE);
        expect(
          outer === null || outer === undefined || !tile.contains(outer),
          `${control.outerHTML} sits inside ${outer?.outerHTML ?? ""}`
        ).toBe(true);
      }
    }
    const nesting = logged.mock.calls
      .map(call => call.map(String).join(" "))
      .filter(line => /descendant of|cannot contain a nested/.test(line));
    expect(nesting).toEqual([]);
  });

  it("draws its picture hidden from assistive technology and inert, beside its button", () => {
    mount();
    for (const title of ["Contact", "Booking"]) {
      const button = chooser(title);
      const tile = button.closest("li");
      const picture = tile?.querySelector(".test-picture");
      expect(picture, `${title}'s picture is drawn`).toBeTruthy();
      expect(button.contains(picture ?? null)).toBe(false);
      const hidden = picture?.closest('[aria-hidden="true"]');
      const inert = picture?.closest("[inert]");
      expect(hidden !== null && tile?.contains(hidden ?? null)).toBe(true);
      expect(inert !== null && tile?.contains(inert ?? null)).toBe(true);
    }
  });

  it("is named by its title, which starts the name and is all the button shows", () => {
    mount();
    const names = accessibleNames();
    for (const title of ["Contact", "Booking"]) {
      const button = chooser(title);
      const name = names.get(button) ?? "";
      expect(name.startsWith(title)).toBe(true);
      // What a voice user reads on the button is in its name, first.
      expect(name.startsWith(visibleText(button))).toBe(true);
    }
  });

  it("still says why a starter the site can't use is dimmed, as its description", () => {
    mount();
    const button = chooser("Booking");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    const described = (button.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map(id => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    expect(described).toContain("Not available on this site");
    expect(described).toContain(REASON);
    // The words are on the tile, readable, over its picture.
    const tile = button.closest("li");
    const box = tile?.querySelector(".nx-page-start__tile-picture");
    expect(box?.textContent).toContain(REASON);
    expect(box?.closest('[aria-hidden="true"]') ?? null).toBeNull();
  });

  it("starts the page from a click or the keyboard, and nothing from an unavailable one", () => {
    const onStarter = mount();
    const contact = chooser("Contact");
    // A native button in the tab order: Enter and Space press it.
    expect(contact.tagName).toBe("BUTTON");
    expect(contact.tabIndex).toBe(0);
    contact.focus();
    expect(document.activeElement).toBe(contact);
    fireEvent.click(contact);
    expect(onStarter).toHaveBeenCalledWith("contact");
    onStarter.mockClear();
    const booking = chooser("Booking");
    expect(booking.tabIndex).toBe(0);
    fireEvent.click(booking);
    expect(onStarter).not.toHaveBeenCalled();
  });
});
