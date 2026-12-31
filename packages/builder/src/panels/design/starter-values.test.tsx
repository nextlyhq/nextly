// @vitest-environment jsdom

/**
 * The starter spacing steps and corner sizes in Design: the add in the empty
 * Radius group, which says what it would bring before it adds anything, never
 * renames, changes or moves what the site has, and is one change; and `space.4`, listed only while used.
 */
import {
  defaultSiteTokens,
  type NamedClass,
  type SiteToken,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  addStarterValues,
  applyWithoutStarters,
  listedWhileUsed,
  planWithoutStarters,
  withoutStartersIf,
} from "./starter-values";
import { TokensPanel } from "./tokens-panel";
import {
  applyImport,
  exportDtcgWithTheme,
  planImport,
} from "./tokens-transfer";
import { DESIGN_TAB_GROUPS, type VariableEntry } from "./tokens-studio";
import type { VariableReach, VariablesAccess } from "./variable-usage";

afterEach(cleanup);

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

/** The host's starter values, as the page builder hands them. */
const STARTER: readonly SiteToken[] = [
  ...(
    [
      ["2xs", "2XS", 4],
      ["xs", "XS", 8],
      ["s", "S", 12],
      ["m", "M", 16],
      ["l", "L", 24],
      ["xl", "XL", 32],
      ["2xl", "2XL", 48],
      ["3xl", "3XL", 64],
    ] as const
  ).map(
    ([code, label, px]): SiteToken => ({
      name: `space.${code}`,
      label,
      kind: "dimension",
      values: { light: `${String(px)}px` },
      group: "Spacing steps",
    })
  ),
  ...(
    [
      ["small", "Small", "4px"],
      ["medium", "Medium", "8px"],
      ["large", "Large", "16px"],
      ["round", "Round", "9999px"],
    ] as const
  ).map(
    ([code, label, value]): SiteToken => ({
      name: `radius.${code}`,
      label,
      kind: "dimension",
      values: { light: value },
    })
  ),
];

const ADD = "Add the starter spacing and radius";

describe("adding the starter values", () => {
  it("adds all twelve after the site's own, as they are", () => {
    const { tokens, added } = addStarterValues({ tokens: [] }, STARTER);
    expect(added).toEqual(STARTER);
    expect(tokens.tokens).toEqual(STARTER);
  });

  it("skips a value whose code name or shown name of its kind the site already uses, and changes nothing the site has", () => {
    const mine: SiteToken[] = [
      // The same code name, the author's own value.
      { name: "radius.small", kind: "dimension", values: { light: "2px" } },
      // Another code name, shown as "M": a spacing value of that name.
      {
        name: "space.mid",
        label: "M",
        kind: "dimension",
        values: { light: "20px" },
      },
      // "Large" as a color is no radius: Large is still added.
      {
        name: "color.large",
        label: "Large",
        kind: "color",
        values: { light: "#123456" },
      },
    ];
    const site: SiteTokenSet = {
      tokens: mine,
      order: ["space.mid", "radius.small"],
    };
    const { tokens, added, skipped } = addStarterValues(site, STARTER);

    expect(added).toHaveLength(10);
    // What was left out is named, so the author can be told before adding.
    expect(skipped.map(token => token.name)).toEqual([
      "space.m",
      "radius.small",
    ]);
    // Nothing the site had is renamed, changed or moved, nor its order.
    expect(tokens.tokens.slice(0, 3)).toEqual(mine);
    expect(tokens.order).toEqual(["space.mid", "radius.small"]);
    const names = tokens.tokens.slice(3).map(token => token.name);
    expect(names).not.toContain("radius.small");
    expect(names).not.toContain("space.m");
    expect(names).toContain("radius.large");
  });

  it("skips a value whose CSS variable another code name already writes", () => {
    // `space-m` writes --site-space-m, as `space.m` would.
    const site: SiteTokenSet = {
      tokens: [
        {
          name: "space-m",
          label: "Custom gap",
          kind: "dimension",
          values: { light: "18px" },
        },
      ],
    };
    const { tokens, added } = addStarterValues(site, STARTER);
    expect(added).toHaveLength(11);
    expect(tokens.tokens.map(token => token.name)).not.toContain("space.m");
  });

  it("adds nothing to a site that already has them all", () => {
    const { added, skipped } = addStarterValues(
      { tokens: [...STARTER] },
      STARTER
    );
    expect(added).toEqual([]);
    expect(skipped).toEqual(STARTER);
  });
});

describe("space.4, listed only while used", () => {
  const entry = (identity: string) =>
    ({ row: { identity } }) as unknown as VariableEntry;
  const groups = [{ entries: [entry("space.4"), entry("space.m")] }];
  const ids = (shown: { entries: readonly VariableEntry[] }[]) =>
    shown.flatMap(group => group.entries.map(e => e.row.identity));

  it("is left out while counted unused, and listed while used, on the page, or still counting", () => {
    expect(ids(listedWhileUsed(groups, () => "unused", undefined))).toEqual([
      "space.m",
    ]);
    expect(ids(listedWhileUsed(groups, () => "used", undefined))).toEqual([
      "space.4",
      "space.m",
    ]);
    expect(
      ids(listedWhileUsed(groups, () => "unused", new Set(["space.4"])))
    ).toEqual(["space.4", "space.m"]);
    expect(ids(listedWhileUsed(groups, () => "counting", undefined))).toEqual([
      "space.4",
      "space.m",
    ]);
  });

  it("stays while its editor is open, though the count then calls it unused", () => {
    const open = [
      { entries: [{ row: { identity: "space.4", key: "space.4#0" } }] },
    ] as unknown as {
      entries: VariableEntry[];
    }[];
    expect(
      ids(listedWhileUsed(open, () => "unused", undefined, "space.4#0"))
    ).toEqual(["space.4"]);
    // CONTROL: closed, it goes.
    expect(ids(listedWhileUsed(open, () => "unused", undefined, null))).toEqual(
      []
    );
  });

  it("leaves any other unused variable listed", () => {
    expect(
      ids(
        listedWhileUsed(
          [{ entries: [entry("space.section-y"), entry("radius.round")] }],
          () => "unused",
          undefined
        )
      )
    ).toEqual(["space.section-y", "radius.round"]);
  });
});

/** A count of no use at all, complete. */
const UNUSED: VariableReach = {
  documents: 0,
  byKind: { pages: 0, components: 0, patterns: 0, layouts: 0 },
  sharedStyles: [],
  blockDefaults: [],
  variables: [],
  siteText: [],
  complete: true,
};

/** A host counting `used` as used in one page, and every other variable unused. */
function counts(used: readonly string[] = []): VariablesAccess {
  return {
    usage: async ids => ({
      whole: true,
      counting: false,
      variables: new Map(
        ids.map(id => [
          id,
          used.includes(id)
            ? {
                ...UNUSED,
                documents: 1,
                byKind: { ...UNUSED.byKind, pages: 1 },
              }
            : UNUSED,
        ])
      ),
    }),
    uses: async () => ({
      items: [],
      total: 0,
      hidden: 0,
      hasNext: false,
      complete: true,
    }),
  };
}

function SpacingTab({
  tokens,
  starter = STARTER,
  readOnly,
  usage,
  usedOnPage,
  onChange,
}: {
  tokens: SiteTokenSet;
  /** The host's values; null for a host that gives none. */
  starter?: readonly SiteToken[] | null;
  readOnly?: boolean;
  usage?: VariablesAccess;
  usedOnPage?: ReadonlySet<string>;
  onChange?: (tokens: SiteTokenSet) => void;
}): React.JSX.Element {
  const [set, setSet] = React.useState(tokens);
  const latest = React.useRef(set);
  return (
    <TokensPanel
      tokens={set}
      currentTokens={() => latest.current}
      onChange={next => {
        onChange?.(next);
        latest.current = next;
        setSet(next);
      }}
      groups={DESIGN_TAB_GROUPS.spacing}
      {...(starter === null ? {} : { starter })}
      {...(readOnly === undefined ? {} : { readOnly })}
      {...(usage === undefined ? {} : { usage })}
      {...(usedOnPage === undefined ? {} : { usedOnPage })}
    />
  );
}

/** The names listed in one group, by its heading. */
const namesIn = (heading: string): string[] => {
  const region = screen.getByRole("region", { name: heading });
  return [...region.querySelectorAll(".nx-vars__row .nx-vars__name")].map(
    name => name.textContent ?? ""
  );
};

const ENGINE: SiteTokenSet = { tokens: defaultSiteTokens() };
const FRESH: SiteTokenSet = {
  tokens: [...defaultSiteTokens(), ...STARTER],
};

describe("a new site's Spacing tab", () => {
  it("lists the steps and corners, Round as a pill, and not Space 4 while nothing uses it", async () => {
    render(<SpacingTab tokens={FRESH} usage={counts()} />);
    await vi.waitFor(() => expect(namesIn("Spacing")).not.toContain("Space 4"));
    expect(namesIn("Spacing steps")).toEqual([
      "2XS",
      "XS",
      "S",
      "M",
      "L",
      "XL",
      "2XL",
      "3XL",
    ]);
    expect(namesIn("Radius")).toEqual(["Small", "Medium", "Large", "Round"]);
    const round = screen
      .getByRole("region", { name: "Radius" })
      .querySelector('[data-variable-key="radius.round"]');
    // The value drawn on the row; the whole value stays in its name.
    const chip = round?.querySelector(".nx-vars__chip");
    expect(chip?.textContent).toBe("pill");
    // Radius holds values: no add is offered.
    expect(screen.queryByRole("button", { name: ADD })).toBeNull();
  });

  it("lists Space 4 while a page uses it", async () => {
    render(<SpacingTab tokens={FRESH} usage={counts(["space.4"])} />);
    await vi.waitFor(() => expect(namesIn("Spacing")).toContain("Space 4"));
  });

  it("lists Space 4 while the open page uses it, before any count says so", async () => {
    render(
      <SpacingTab
        tokens={FRESH}
        usage={counts()}
        usedOnPage={new Set(["space.4"])}
      />
    );
    // Wait for the counts, which call it unused.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(namesIn("Spacing")).toContain("Space 4");
  });
});

describe("the add in an empty Radius group", () => {
  const summary = () => screen.getByRole("dialog", { name: ADD });
  /** What one group's card in the summary says it would add. */
  const card = (group: string) =>
    within(summary()).getByRole("listitem", { name: group }).textContent;

  it("says what would be added by group, and adds nothing until it is confirmed", () => {
    const onChange = vi.fn();
    render(<SpacingTab tokens={ENGINE} onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: ADD }));

    expect(card("Spacing steps")).toContain("2XS, XS, S, M, L, XL, 2XL, 3XL");
    expect(card("Radius")).toContain("Small, Medium, Large, Round");
    expect(
      within(summary()).queryByText("Already on this site, left as they are")
    ).toBeNull();
    fireEvent.click(within(summary()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(namesIn("Radius")).toEqual([]);
  });

  it("names a value the site has already, and counts only the rest", () => {
    const onChange = vi.fn();
    const mine: SiteToken = {
      name: "space.mid",
      label: "M",
      kind: "dimension",
      values: { light: "20px" },
    };
    render(
      <SpacingTab
        tokens={{ tokens: [...defaultSiteTokens(), mine] }}
        onChange={onChange}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: ADD }));

    expect(card("Spacing steps")).toContain("2XS, XS, S, L, XL, 2XL, 3XL");
    const left = within(summary()).getByText(
      "Already on this site, left as they are"
    );
    expect(left.parentElement?.querySelector("p")?.textContent).toBe("M");
    fireEvent.click(
      within(summary()).getByRole("button", { name: "Add 11 values" })
    );
    const next = onChange.mock.calls[0]?.[0] as SiteTokenSet;
    expect(next.tokens).toContainEqual(mine);
    expect(next.tokens.map(token => token.name)).not.toContain("space.m");
  });

  it("adds the twelve values in one change, and goes once Radius holds them", () => {
    const onChange = vi.fn();
    render(<SpacingTab tokens={ENGINE} onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: ADD }));
    fireEvent.click(
      within(summary()).getByRole("button", { name: "Add 12 values" })
    );

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0]?.[0] as SiteTokenSet;
    expect(next.tokens.slice(-12)).toEqual(STARTER);
    expect(namesIn("Radius")).toEqual(["Small", "Medium", "Large", "Round"]);
    expect(namesIn("Spacing steps")).toHaveLength(8);
    expect(screen.queryByRole("button", { name: ADD })).toBeNull();
  });

  it("is offered beside Add radius only to an author who may edit the design, and only where the host has values", () => {
    const { unmount } = render(<SpacingTab tokens={ENGINE} readOnly />);
    expect(screen.queryByRole("button", { name: ADD })).toBeNull();
    unmount();
    const { unmount: second } = render(
      <SpacingTab tokens={ENGINE} starter={null} />
    );
    expect(screen.queryByRole("button", { name: ADD })).toBeNull();
    second();
    // CONTROL: the same site, editable, with the host's values.
    render(<SpacingTab tokens={ENGINE} />);
    expect(screen.getByRole("button", { name: ADD })).toBeDefined();
    expect(screen.getByRole("button", { name: "Add radius" })).toBeDefined();
  });

  it("is not offered once Radius holds a value", () => {
    render(
      <SpacingTab
        tokens={{
          tokens: [
            ...defaultSiteTokens(),
            {
              name: "radius.card",
              kind: "dimension",
              values: { light: "6px" },
            },
          ],
        }}
      />
    );
    expect(screen.queryByRole("button", { name: ADD })).toBeNull();
  });
});

describe("removing the starter values on import", () => {
  const site: SiteTokenSet = {
    tokens: [...STARTER],
    order: ["space.m", "radius.round"],
  };

  it("removes only the starter values nothing the import brings names", () => {
    const applied = {
      tokens: {
        ...site,
        tokens: [
          ...site.tokens,
          // An imported variable naming a starter value through var().
          {
            name: "space.gutter",
            kind: "dimension" as const,
            values: { light: "calc(var(--site-space-l) * 2)" },
          },
        ],
      },
      // An imported text style naming another.
      classes: {
        add: [
          {
            id: "lead",
            styles: { base: { base: { padding: { $token: "space.m" } } } },
          },
        ],
      },
    };
    const kept = withoutStartersIf(applied, true, {
      values: STARTER,
    }).tokens.tokens.map(token => token.name);

    expect(kept).toEqual(
      expect.arrayContaining(["space.m", "space.l", "space.gutter"])
    );
    expect(kept).not.toContain("radius.round");
    expect(kept).not.toContain("space.xs");
  });

  it("keeps what a starter value the import changed names, and what those name in turn", () => {
    // The host's S names XS; the site holds them as given.
    const host = STARTER.map(token =>
      token.name === "space.s"
        ? { ...token, values: { light: "calc(var(--site-space-xs) + 4px)" } }
        : token
    );
    const applied = {
      tokens: {
        tokens: [
          // The import changed M to name S: M stays, so S stays, so XS stays.
          ...host.map(token =>
            token.name === "space.m"
              ? { ...token, values: { light: "calc(var(--site-space-s) * 2)" } }
              : token
          ),
          {
            name: "space.gutter",
            kind: "dimension" as const,
            values: { light: "20px" },
          },
        ],
      },
    };
    const names = withoutStartersIf(applied, true, {
      values: host,
    }).tokens.tokens.map(token => token.name);

    expect(names).toEqual(
      expect.arrayContaining(["space.m", "space.s", "space.xs", "space.gutter"])
    );
    expect(names).not.toContain("space.l");
    expect(names).not.toContain("radius.round");
  });

  it("reads a var() reference however it is spelled, as the engine does", () => {
    const applied = {
      tokens: {
        tokens: [
          ...STARTER,
          {
            name: "space.gutter",
            kind: "dimension" as const,
            // `\6d` is an escaped "m": the property is --site-space-m.
            values: { light: "calc(var(--site-space-\\6d) * 2)" },
          },
        ],
      },
    };
    const names = withoutStartersIf(applied, true, {
      values: STARTER,
    }).tokens.tokens.map(token => token.name);
    expect(names).toContain("space.m");
    expect(names).not.toContain("space.l");
  });

  it("keeps a starter value a text style from the file names, through a real import", () => {
    const lead: NamedClass = {
      id: "ts-lead",
      slug: "lead",
      label: "Lead",
      orderIndex: 0,
      role: "text",
      styles: { base: { base: { letterSpacing: { $token: "space.m" } } } },
    };
    const source: SiteTokenSet = {
      tokens: [
        ...STARTER.filter(token => token.name === "space.m"),
        {
          name: "space.gutter",
          kind: "dimension",
          values: { light: "20px" },
        },
      ],
    };
    const into: SiteTokenSet = { tokens: [...STARTER] };
    const plan = planImport(
      exportDtcgWithTheme(source, [lead]).map(file => ({
        name: file.filename,
        text: file.text,
      })),
      into,
      { textStyles: [] }
    );
    if (!plan.ok) throw new Error(plan.error);
    expect(plan.extras.textStyles.added.map(style => style.id)).toEqual([
      "ts-lead",
    ]);
    const applied = applyImport(plan, into, new Map());
    if (!applied.ok) throw new Error(applied.error);

    const names = withoutStartersIf(
      applied,
      true,
      { values: STARTER },
      plan.extras
    ).tokens.tokens.map(token => token.name);

    expect(names).toContain("space.m");
    expect(names).toContain("space.gutter");
    expect(names).not.toContain("space.l");
  });

  it("applies a ticked import without them, keeping in its place one the file's text style names", () => {
    const lead: NamedClass = {
      id: "ts-lead",
      slug: "lead",
      label: "Lead",
      orderIndex: 0,
      role: "text",
      styles: { base: { base: { letterSpacing: { $token: "space.m" } } } },
    };
    const files = exportDtcgWithTheme(
      {
        tokens: [
          {
            name: "space.gutter",
            kind: "dimension",
            values: { light: "20px" },
          },
        ],
      },
      [lead]
    ).map(file => ({ name: file.filename, text: file.text }));
    const into: SiteTokenSet = {
      tokens: [
        { name: "color.brand", kind: "color", values: { light: "#123456" } },
        ...STARTER,
      ],
      order: ["space.m", "radius.round"],
    };
    const whole = planImport(files, into, { textStyles: [] });
    if (!whole.ok) throw new Error(whole.error);
    const plan = planWithoutStarters(whole, into, STARTER, bare =>
      planImport(files, bare, { textStyles: [] })
    );
    if (!plan.ok) throw new Error(plan.error);

    const applied = applyWithoutStarters(plan, into, new Map(), {}, STARTER);
    if (!applied.ok) throw new Error(applied.error);
    expect(applied.tokens.tokens.map(token => token.name)).toEqual([
      "color.brand",
      "space.m",
      "space.gutter",
    ]);
    expect(applied.tokens.order).toEqual(["space.m"]);
  });

  it("removes nothing unticked", () => {
    const applied = { tokens: site };
    expect(withoutStartersIf(applied, false, { values: STARTER })).toBe(
      applied
    );
  });
});
