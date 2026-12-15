// @vitest-environment jsdom

/**
 * The Fonts screen as the admin's Settings draws it: the font each job uses
 * on top, "Headings" and "Body text", each with "Change"; the installed fonts
 * below in the admin's standard table, Font, From, Styles and Used; a font in
 * use removed only once the author has been told where and said yes; and one
 * answer to "which font are my headings" here and in Design → Type.
 *
 * @module fonts-panel.jobs.test
 */
import type { FontFaceDef, SiteTokenSet } from "@nextlyhq/blocks-engine";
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
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { FontsScreen, type FontsScreenProps } from "./fonts-panel";
import { SiteFontRoles } from "./site-font-roles";
import { fontRoleSetting, withFontRole } from "./site-font-roles-model";

afterEach(cleanup);
// The font list scrolls its current entry into view, which jsdom lacks.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

const file = (id: string) => [{ url: `/api/media/${id}/raw`, format: "woff2" }];
const google = { kind: "google" as const, id: "heebo", licence: "OFL-1.1" };
const HEEBO: FontFaceDef[] = ["300", "400", "500", "700"].map(weight => ({
  family: "Heebo",
  src: file(weight),
  weight,
  style: "normal",
  source: google,
}));
const BEBAS: FontFaceDef = {
  family: "Bebas Neue",
  src: file("bebas"),
  weight: "400",
  style: "normal",
  source: { kind: "google", id: "bebas-neue", licence: "OFL-1.1" },
};
const BRAND: FontFaceDef = {
  family: "Brand",
  src: file("brand"),
  weight: "400",
  source: { kind: "upload" },
};
const GEIST: FontFaceDef = {
  family: "Geist",
  src: [{ url: "/fonts/geist.woff2" }],
};

/** A site whose body text is Heebo and whose headings are Bebas Neue. */
const BASE: SiteTokenSet = {
  tokens: [
    {
      name: "font.body",
      label: "Body",
      kind: "fontFamily",
      values: { light: "Heebo, sans-serif" },
    },
    {
      name: "font.heading",
      label: "Heading font",
      kind: "fontFamily",
      values: { light: '"Bebas Neue", sans-serif' },
    },
  ],
};
const SITE = withFontRole(
  withFontRole(BASE, "body", "Heebo, sans-serif"),
  "heading",
  '"Bebas Neue", sans-serif'
);

function screenOf(props: Partial<FontsScreenProps> = {}) {
  return render(
    <FontsScreen
      faces={[...HEEBO, BEBAS, BRAND, GEIST]}
      codeFaces={[GEIST]}
      tokens={SITE}
      onTokensChange={() => undefined}
      onAddFace={async () => undefined}
      onRemoveFamily={async () => undefined}
      catalogue={{
        load: async () => ({ families: [] }),
        previewUrl: () => "https://cdn.example/f.woff2",
        add: async () => undefined,
      }}
      {...props}
    />
  );
}

/** The jobs, each as its words: "Headings Bebas Neue Change". */
function jobs(): string[] {
  const list = screen.getByRole("list", { name: "What each font is for" });
  return within(list)
    .getAllByRole("listitem")
    .map(item =>
      [...item.children]
        .map(part => part.textContent?.trim() ?? "")
        .filter(words => words !== "")
        .join(" ")
    );
}

/** The table's header words, the toggle and actions columns included. */
function tableHeaders(): string[] {
  return within(screen.getByRole("table"))
    .getAllByRole("columnheader")
    .map(cell => (cell.textContent ?? "").trim());
}

/**
 * The table's rows below its header, each as its words under the named
 * columns: read by header, since the table puts its Details toggle first.
 */
function tableRows(columns: readonly string[]): string[][] {
  const headers = tableHeaders();
  const at = columns.map(column => headers.indexOf(column));
  const table = screen.getByRole("table");
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map(row => {
      const cells = within(row).getAllByRole("cell");
      return at.map(index =>
        (cells[index]?.textContent ?? "").replace(/\s+/g, " ").trim()
      );
    });
}

async function chooseRemove(family: string): Promise<void> {
  // The table's own row, not the card view's narrow copy of it.
  const table = screen.getByRole("table");
  const trigger = within(table).getByRole("button", {
    name: `Actions for ${family}`,
  });
  // Enter as a browser presses it, a keydown and then the button's click: the
  // table draws a plain button that opens on its click, and once used, a menu
  // trigger that opens on the key.
  fireEvent.keyDown(trigger, { key: "Enter" });
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
}

describe("the jobs on top", () => {
  it("shows the font Headings and Body text use, each with Change", () => {
    screenOf();
    expect(jobs()).toEqual([
      "Headings Bebas Neue Change",
      "Body text Heebo Change",
    ]);
  });

  it("changes a job's font through the list Design → Type opens", async () => {
    const onTokensChange = vi.fn();
    screenOf({ onTokensChange });
    fireEvent.click(screen.getByRole("button", { name: "Change Headings" }));
    fireEvent.click(await screen.findByRole("option", { name: /^Heebo/ }));
    const [written] = onTokensChange.mock.calls.at(-1) ?? [];
    expect(fontRoleSetting(written as SiteTokenSet, "heading")).toEqual({
      kind: "set",
      stack: expect.stringMatching(/^"?Heebo"?/),
    });
  });

  it("shows the jobs, without Change, to a role without the grant", () => {
    screenOf({ readOnly: true });
    expect(jobs()).toEqual(["Headings Bebas Neue", "Body text Heebo"]);
  });

  it("says Headings take the body text's font while nothing sets them", () => {
    screenOf({ tokens: withFontRole(BASE, "body", "Heebo, sans-serif") });
    expect(jobs()[0]).toBe("Headings Same as body Change");
  });
});

describe("the installed fonts", () => {
  it("are listed in the admin's table: Font, From, Styles and Used", () => {
    screenOf();
    const columns = ["Font", "From", "Styles", "Used"];
    expect(tableHeaders().filter(text => columns.includes(text))).toEqual(
      columns
    );
    expect(tableRows(columns)).toEqual([
      ["Bebas Neue", "Google Fonts", "1 style", "Headings"],
      ["Brand", "Uploaded", "1 style", "Not used"],
      ["Geist", "Your site's code", "1 style", "Not used"],
      ["Heebo", "Google Fonts", "4 styles", "Body text"],
    ]);
  });

  it("never says Font variables", () => {
    screenOf();
    expect(document.body.textContent).not.toMatch(/font variables/i);
  });

  it("offers adding a font from Add font", async () => {
    screenOf();
    const add = screen.getByRole("button", { name: "Add font" });
    fireEvent.keyDown(add, { key: "Enter" });
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map(item => item.textContent)
    ).toEqual(["From Google Fonts", "Upload a font file"]);
  });
});

describe("removing a font", () => {
  it("asks about the next font afresh, with no refusal the last one met", async () => {
    screenOf({ onRemoveFamily: async () => "The save failed." });
    await chooseRemove("Brand");
    fireEvent.click(
      within(screen.getByRole("group", { name: "Remove Brand" })).getByRole(
        "button",
        { name: "Remove Brand" }
      )
    );
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "The save failed."
    );
    await chooseRemove("Heebo");
    const ask = screen.getByRole("group", { name: "Remove Heebo" });
    expect(within(ask).queryByRole("alert")).toBeNull();
  });

  it("keeps focus on the screen after a removal where there is no Add font", async () => {
    const onRemoveFamily = vi.fn(async () => undefined);
    screenOf({ onRemoveFamily, onAddFace: undefined, catalogue: undefined });
    expect(screen.queryByRole("button", { name: /^Add font/ })).toBeNull();
    await chooseRemove("Brand");
    fireEvent.click(
      within(screen.getByRole("group", { name: "Remove Brand" })).getByRole(
        "button",
        { name: "Remove Brand" }
      )
    );
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: "Remove Brand" })).toBeNull()
    );
    expect(document.activeElement).not.toBe(document.body);
    expect(
      document.activeElement?.closest("[data-fonts-screen]")
    ).not.toBeNull();
  });

  it("leaves the next font's question open when the last removal answers late", async () => {
    let answer: (refusal: string | undefined) => void = () => undefined;
    const onRemoveFamily = vi.fn(
      () =>
        new Promise<string | undefined>(resolve => {
          answer = resolve;
        })
    );
    screenOf({ onRemoveFamily });
    await chooseRemove("Brand");
    fireEvent.click(
      within(screen.getByRole("group", { name: "Remove Brand" })).getByRole(
        "button",
        { name: "Remove Brand" }
      )
    );
    await waitFor(() => expect(onRemoveFamily).toHaveBeenCalledTimes(1));
    await chooseRemove("Heebo");
    await act(async () => answer(undefined));
    expect(screen.getByRole("group", { name: "Remove Heebo" })).toBeTruthy();
  });

  it("asks before removing a font a job uses, saying where it is used", async () => {
    const onRemoveFamily = vi.fn(async () => undefined);
    screenOf({ onRemoveFamily });
    await chooseRemove("Heebo");
    const ask = screen.getByRole("group", { name: "Remove Heebo" });
    expect(ask.textContent).toMatch(/used for Body text/);
    expect(onRemoveFamily).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Keep" }));
    expect(onRemoveFamily).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Remove Heebo" })).toBeNull();
    await chooseRemove("Heebo");
    fireEvent.click(
      within(screen.getByRole("group", { name: "Remove Heebo" })).getByRole(
        "button",
        { name: "Remove Heebo" }
      )
    );
    await waitFor(() => expect(onRemoveFamily).toHaveBeenCalledTimes(1));
    expect(onRemoveFamily).toHaveBeenCalledWith(
      expect.objectContaining({ family: "Heebo" })
    );
  });

  it("asks before removing a font nothing uses too, keeping the files", async () => {
    screenOf();
    await chooseRemove("Brand");
    expect(
      screen.getByRole("group", { name: "Remove Brand" }).textContent
    ).toMatch(/files stay in your media library/);
  });

  it("offers no Remove for a font only the site's code supplies", () => {
    screenOf();
    expect(
      within(screen.getByRole("table")).queryByRole("button", {
        name: "Actions for Geist",
      })
    ).toBeNull();
  });
});

describe("one answer to which font the headings are", () => {
  it("is the same in Design → Type and on the Fonts screen after a change", async () => {
    function Both(): React.JSX.Element {
      const [tokens, setTokens] = React.useState(SITE);
      const faces = [...HEEBO, BEBAS, BRAND];
      return (
        <>
          <SiteFontRoles
            tokens={tokens}
            onChange={setTokens}
            readOnly={false}
            faces={faces}
            fromCode={[]}
          />
          <FontsScreen
            faces={faces}
            tokens={tokens}
            onTokensChange={setTokens}
          />
        </>
      );
    }
    render(<Both />);
    fireEvent.click(screen.getByRole("button", { name: "Change Headings" }));
    fireEvent.click(await screen.findByRole("option", { name: /^Brand/ }));
    await waitFor(() => expect(jobs()[0]).toBe("Headings Brand Change"));
    expect(
      screen.getByRole("button", { name: "Headings font (Brand)" })
    ).toBeTruthy();
  });

  it("is written alike by the jobs' Change and by Design → Type's own picker", async () => {
    const faces = [...HEEBO, BEBAS, BRAND];
    const fromType = vi.fn();
    render(
      <SiteFontRoles
        tokens={SITE}
        onChange={fromType}
        readOnly={false}
        faces={faces}
        fromCode={[]}
      />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Headings font (Bebas Neue)" })
    );
    fireEvent.click(await screen.findByRole("option", { name: /^Brand/ }));
    cleanup();
    const fromJobs = vi.fn();
    render(
      <FontsScreen faces={faces} tokens={SITE} onTokensChange={fromJobs} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Change Headings" }));
    fireEvent.click(await screen.findByRole("option", { name: /^Brand/ }));
    expect(fromType).toHaveBeenCalledTimes(1);
    expect(fromJobs.mock.calls).toEqual(fromType.mock.calls);
  });
});
