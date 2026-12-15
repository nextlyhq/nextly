// @vitest-environment jsdom

/**
 * The sidebar's card for a header or footer selected on the canvas: what it
 * is, which set it comes from, how many pages show it, and how to change it.
 *
 * @module admin/editor/header-footer/region-card.test
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RegionCardFacts } from "../../page-layout";

vi.mock("../../component-facts-client", () => ({
  useComponentFacts: () => ({ pages: { count: 3, complete: true } }),
}));

/** What the person holds, as their session says. */
const held = new Set<string>();
vi.mock("@nextlyhq/plugin-sdk/client", () => ({
  useCan: (permission: string) => held.has(permission),
}));

// The menu stands for itself: its reads and write are its own test.
vi.mock("./use-a-component", () => ({
  UseAComponent: (props: { area: string; setId: string; current: string }) => (
    <button
      type="button"
      data-testid="use-a-component"
      data-props={JSON.stringify(props)}
    >
      Use a component
    </button>
  ),
}));

// Outside a page's form: the page's own choice is the page-layout tests'.
vi.mock("../../page-layout", async importOriginal => ({
  ...(await importOriginal<typeof import("../../page-layout")>()),
  useMayOfferAnotherPart: () => false,
}));

import { RegionCard, regionRefusal, SelectedRegionCard } from "./region-card";

afterEach(() => {
  cleanup();
  held.clear();
});

const header: RegionCardFacts = {
  area: "header",
  componentId: "h",
  setId: "main",
  setTitle: "Main",
  starter: false,
};

function card(
  props: Partial<React.ComponentProps<typeof RegionCard>> = {}
): HTMLElement {
  render(
    <RegionCard
      facts={header}
      pages={{ count: 11, complete: true }}
      onEdit={vi.fn()}
      onOpenSettings={vi.fn()}
      {...props}
    />
  );
  return screen.getByRole("region", { name: "Site header" });
}

describe("the selected header's card", () => {
  it("says what it is, where it comes from and how many pages show it", () => {
    const shown = card();
    expect(
      screen.getByRole("heading", { level: 2, name: "Site header" })
    ).toBeTruthy();
    expect(shown.textContent).toContain(
      "From the Main header & footer. It shows on 11 pages, so changes here change all of them."
    );
    expect(shown.textContent).toContain(
      "To use a different header on this page, change it in Page settings."
    );
  });

  it("offers Edit header, and Page settings as a link that opens them", () => {
    const onEdit = vi.fn();
    const onOpenSettings = vi.fn();
    card({ onEdit, onOpenSettings });
    fireEvent.click(screen.getByRole("button", { name: "Edit header" }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Page settings" }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("says the same for a footer, in its own words", () => {
    render(
      <RegionCard
        facts={{ ...header, area: "footer", componentId: "f" }}
        pages={{ count: 1, complete: true }}
        onEdit={vi.fn()}
        onOpenSettings={vi.fn()}
      />
    );
    const shown = screen.getByRole("region", { name: "Site footer" });
    expect(shown.textContent).toContain(
      "From the Main header & footer. It shows on 1 page, so changes here change all of them."
    );
    expect(shown.textContent).toContain(
      "To use a different footer on this page, change it in Page settings."
    );
    expect(screen.getByRole("button", { name: "Edit footer" })).toBeTruthy();
  });

  it("says at least N where the count is a floor, and no number until it is known", () => {
    card({ pages: { count: 40, complete: false } });
    expect(screen.getByRole("region").textContent).toContain(
      "It shows on at least 40 pages, so changes here change all of them."
    );
    cleanup();
    card({ pages: undefined });
    const shown = screen.getByRole("region").textContent ?? "";
    expect(shown).toContain(
      "From the Main header & footer. Changes here change every page that shows it."
    );
    expect(shown).not.toMatch(/\d/);
  });

  it("shows no Edit header to someone who may not edit components, and says who can", () => {
    const shown = card({ onEdit: undefined });
    expect(screen.queryByRole("button", { name: "Edit header" })).toBeNull();
    expect(shown.textContent).toContain(
      "You can't change the site header. Ask someone who can edit components."
    );
    // The rest of the card is the same.
    expect(shown.textContent).toContain("It shows on 11 pages");
    expect(screen.getByRole("button", { name: "Page settings" })).toBeTruthy();
  });

  it("says which part has changes a visitor does not see yet", () => {
    card({
      facts: { ...header, note: "Draft changes not live: header component" },
    });
    expect(screen.getByRole("region").textContent).toContain(
      "Draft changes not live: header component"
    );
  });
});

describe("a header the page or the site chose on its own", () => {
  it("says the page chose it, by its own name", () => {
    const shown = card({
      facts: { ...header, setId: "promo", setTitle: "Promo", from: "page" },
    });
    expect(shown.textContent).toContain(
      "Promo, chosen for this page. It shows on 11 pages"
    );
  });

  it("says it is the site's default header", () => {
    const shown = card({
      facts: {
        ...header,
        setTitle: "Main header",
        from: "site",
        isDefault: true,
      },
    });
    expect(shown.textContent).toContain("The site's default header.");
  });

  it("puts the page's own choice beside Edit, in place of the Page settings line", () => {
    const shown = card({
      another: <button type="button">Use another header on this page</button>,
    });
    const actions = shown.querySelector(".nx-pb-region-card__actions");
    expect(actions?.textContent).toContain("Edit header");
    expect(actions?.textContent).toContain("Use another header on this page");
    expect(shown.textContent).not.toContain("change it in Page settings");
  });

  it("offers no starter replacement where the part comes from no set", () => {
    render(
      <SelectedRegionCard
        facts={{ ...header, starter: true, from: "site", setId: "h" }}
        onEdit={vi.fn()}
        onOpenSettings={vi.fn()}
      />
    );
    expect(screen.queryByTestId("use-a-component")).toBeNull();
  });
});

describe("the starter's card", () => {
  it("offers a way to replace it beside Edit header, and keeps the rest of the card", () => {
    const shown = card({
      replace: <button type="button">Use a component</button>,
    });
    const edit = screen.getByRole("button", { name: "Edit header" });
    const replace = screen.getByRole("button", { name: "Use a component" });
    expect(edit.parentElement).toBe(replace.parentElement);
    expect(shown.textContent).toContain("It shows on 11 pages");
  });

  it("offers it even to someone who may not edit components, whose set rights the menu asks", () => {
    card({
      onEdit: undefined,
      replace: <button type="button">Use a component</button>,
    });
    expect(screen.queryByRole("button", { name: "Edit header" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Use a component" })
    ).toBeTruthy();
  });

  it("is offered on the selected region's card while it shows the starter, for the set it comes from", () => {
    render(
      <SelectedRegionCard
        facts={{ ...header, starter: true, componentId: "starter-h" }}
        onEdit={vi.fn()}
        onOpenSettings={vi.fn()}
      />
    );
    expect(
      JSON.parse(
        screen.getByTestId("use-a-component").getAttribute("data-props") ?? ""
      )
    ).toEqual({ area: "header", setId: "main", current: "starter-h" });
  });

  it("is not offered for a header that is not the starter", () => {
    render(
      <SelectedRegionCard
        facts={header}
        onEdit={vi.fn()}
        onOpenSettings={vi.fn()}
      />
    );
    expect(screen.queryByTestId("use-a-component")).toBeNull();
    expect(screen.getByRole("button", { name: "Edit header" })).toBeTruthy();
  });
});

describe("the card on a Single, which always shows the site default", () => {
  const single: RegionCardFacts = { ...header, isDefault: true, single: true };

  it("says the page always shows the default, and sends a different one to the site's Settings", () => {
    const onOpenSettings = vi.fn();
    const onShowSiteSettings = vi.fn();
    const shown = card({ facts: single, onOpenSettings, onShowSiteSettings });
    expect(shown.textContent).toContain(
      "This page always shows the site's default header. To change it, go to Settings."
    );
    // Its settings hold no header choice, so none is offered, and no list
    // of headers and footers is named.
    expect(shown.textContent).not.toContain("Page settings");
    expect(shown.textContent).not.toContain("Headers & footers");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(onShowSiteSettings).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).not.toHaveBeenCalled();
  });

  it("says the same for a footer, and keeps Edit", () => {
    render(
      <RegionCard
        facts={{ ...single, area: "footer", componentId: "f" }}
        pages={{ count: 1, complete: true }}
        onEdit={vi.fn()}
        onOpenSettings={vi.fn()}
        onShowSiteSettings={vi.fn()}
      />
    );
    const shown = screen.getByRole("region", { name: "Site footer" });
    expect(shown.textContent).toContain(
      "This page always shows the site's default footer. To change it, go to Settings."
    );
    expect(screen.getByRole("button", { name: "Edit footer" })).toBeTruthy();
  });

  it("links to Settings for those who may manage the site, and names it alone for anyone else", () => {
    const onShowSiteSettings = vi.fn();
    const shown = (...permissions: string[]): HTMLElement => {
      cleanup();
      held.clear();
      for (const permission of permissions) held.add(permission);
      render(
        <SelectedRegionCard
          facts={single}
          onEdit={vi.fn()}
          onOpenSettings={vi.fn()}
          onShowSiteSettings={onShowSiteSettings}
        />
      );
      return screen.getByRole("region", { name: "Site header" });
    };
    // Someone who may change the design alone would reach Settings, and find
    // no header to choose there.
    for (const permissions of [[], ["update-site-style"]]) {
      expect(shown(...permissions).textContent).toContain(
        "To change it, go to Settings."
      );
      expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
    }
    shown("manage-page-builder-site");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(onShowSiteSettings).toHaveBeenCalledTimes(1);
  });

  it("names Settings without a link where nothing opens it", () => {
    const shown = card({ facts: single });
    expect(shown.textContent).toContain("go to Settings.");
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
  });
});

describe("Delete on a selected header or footer", () => {
  it("is refused in words that say where it is changed", () => {
    expect(regionRefusal("header")).toBe(
      "The site header isn't part of this page. Change it in Page settings."
    );
    expect(regionRefusal("footer")).toBe(
      "The site footer isn't part of this page. Change it in Page settings."
    );
  });

  it("sends a Single's author to Settings, where the site's header is chosen", () => {
    expect(regionRefusal("header", { single: true })).toBe(
      "The site header isn't part of this page. Change it in Settings."
    );
    expect(regionRefusal("footer", { single: true })).toBe(
      "The site footer isn't part of this page. Change it in Settings."
    );
  });
});
