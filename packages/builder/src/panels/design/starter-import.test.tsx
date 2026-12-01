// @vitest-environment jsdom

/**
 * The import preview's offer to remove the starter spacing steps and
 * corners: made, unticked, only where the file brings spacing or radius of
 * its own and the site's starter values are unchanged and unused; ticked,
 * the import removes them in the same change.
 */
import type { SiteToken, SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { StarterValuesSource } from "./starter-values";
import { exportDtcgWithTheme } from "./tokens-transfer";
import type { VariableReach, VariablesAccess } from "./variable-usage";
import { useVariablesTransfer } from "./variables-transfer";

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

const STARTER: readonly SiteToken[] = [
  {
    name: "space.m",
    label: "M",
    kind: "dimension",
    values: { light: "16px" },
    group: "Spacing steps",
  },
  {
    name: "radius.round",
    label: "Round",
    kind: "dimension",
    values: { light: "9999px" },
  },
];

const SITE: SiteTokenSet = {
  tokens: [
    { name: "color.brand", kind: "color", values: { light: "#123456" } },
    ...STARTER,
  ],
  order: ["space.m", "radius.round"],
};

const OFFER = "Remove the starter spacing steps and corners";

const UNUSED: VariableReach = {
  documents: 0,
  byKind: { pages: 0, components: 0, patterns: 0, layouts: 0 },
  sharedStyles: [],
  blockDefaults: [],
  variables: [],
  siteText: [],
  complete: true,
};

/** A host counting `used` in one page, every other variable unused. */
function counts(used: readonly string[] = []): VariablesAccess {
  return {
    usage: async ids => ({
      whole: true,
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

function Host({
  tokens,
  starter,
  onChange,
}: {
  tokens: SiteTokenSet;
  starter: StarterValuesSource | undefined;
  onChange: (tokens: SiteTokenSet) => void;
}): React.JSX.Element {
  const latest = React.useRef(tokens);
  const transfer = useVariablesTransfer({
    onChange: next => {
      latest.current = next;
      onChange(next);
    },
    currentTokens: () => latest.current,
    readOnly: false,
    ...(starter === undefined ? {} : { starter }),
  });
  return (
    <>
      {transfer.menu}
      {transfer.overlays}
    </>
  );
}

/** A DTCG file holding the variables given, by group then name. */
function file(groups: Record<string, Record<string, unknown>>): string {
  return JSON.stringify(groups);
}

const GUTTER = file({
  space: {
    gutter: { $type: "dimension", $value: { value: 20, unit: "px" } },
  },
});

const COLOURS_ONLY = file({
  color: {
    accent: {
      $type: "color",
      $value: { colorSpace: "srgb", components: [1, 0, 0], hex: "#ff0000" },
    },
  },
});

async function importing(
  contents: string,
  props: {
    tokens?: SiteTokenSet;
    starter?: StarterValuesSource | undefined;
  } = {}
): Promise<ReturnType<typeof vi.fn>> {
  const onChange = vi.fn();
  render(
    <Host
      tokens={props.tokens ?? SITE}
      starter={
        "starter" in props
          ? props.starter
          : { values: STARTER, usage: counts() }
      }
      onChange={onChange}
    />
  );
  const chosen = new File([contents], "kit.tokens.json", {
    type: "application/json",
  });
  Object.defineProperty(chosen, "text", {
    value: () => Promise.resolve(contents),
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText("Choose variable files to import"), {
      target: { files: [chosen] },
    });
  });
  // The use read gives up after a few seconds: wait past it.
  await screen.findByRole(
    "dialog",
    { name: "Import variables" },
    { timeout: 6_000 }
  );
  return onChange;
}

const names = (set: SiteTokenSet): string[] =>
  set.tokens.map(token => token.name);

describe("the offer to remove the starter values on import", () => {
  it("is made unticked for a file bringing its own spacing, and removes them only when ticked", async () => {
    const onChange = await importing(GUTTER);
    const offer = screen.getByRole("checkbox", { name: OFFER });
    expect(offer.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(offer);
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    const stored = onChange.mock.calls.at(-1)?.[0] as SiteTokenSet;
    expect(names(stored)).toEqual(["color.brand", "space.gutter"]);
    expect(stored.order ?? []).not.toContain("space.m");
  });

  it("plans a ticked import without them, so a kit's own M under another code name arrives", async () => {
    // A real export of a kit whose spacing value is also called "M".
    const [kit] = exportDtcgWithTheme({
      tokens: [
        {
          name: "spacing.m",
          label: "M",
          kind: "dimension",
          values: { light: "20px" },
        },
      ],
    });
    const onChange = await importing(kit?.text ?? "");
    // Unticked, the kit's M and the starter M would share a name.
    expect(screen.getByText("Names used twice")).toBeDefined();

    fireEvent.click(screen.getByRole("checkbox", { name: OFFER }));
    expect(screen.queryByText("Names used twice")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    expect(screen.queryByText(/give two variables the same name/)).toBeNull();
    const stored = onChange.mock.calls.at(-1)?.[0] as SiteTokenSet;
    expect(names(stored)).toEqual(["color.brand", "spacing.m"]);
    expect(stored.order ?? []).not.toContain("space.m");
  });

  it("keeps them when left unticked", async () => {
    const onChange = await importing(GUTTER);
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    const stored = onChange.mock.calls.at(-1)?.[0] as SiteTokenSet;
    expect(names(stored)).toEqual(
      expect.arrayContaining(["space.m", "radius.round", "space.gutter"])
    );
  });

  it("is not made once a starter value is used", async () => {
    await importing(GUTTER, {
      starter: { values: STARTER, usage: counts(["radius.round"]) },
    });
    expect(screen.queryByRole("checkbox", { name: OFFER })).toBeNull();
  });

  it("is not made while the open page uses a starter value it hasn't saved", async () => {
    // Counted unused: the use is on the open page, not yet saved.
    await importing(GUTTER, {
      starter: {
        values: STARTER,
        usage: counts(),
        onPage: () => new Set(["space.m"]),
      },
    });
    expect(screen.queryByRole("checkbox", { name: OFFER })).toBeNull();
    cleanup();
    // CONTROL: an open page using none of them.
    await importing(GUTTER, {
      starter: {
        values: STARTER,
        usage: counts(),
        onPage: () => new Set(["color.brand"]),
      },
    });
    expect(screen.getByRole("checkbox", { name: OFFER })).toBeDefined();
  });

  it("is not made while a block type's own defaults read a starter value", async () => {
    const withDefaults: VariablesAccess = {
      ...counts(),
      usage: async ids => ({
        whole: true,
        variables: new Map(
          ids.map(id => [
            id,
            id === "space.m"
              ? { ...UNUSED, blockDefaults: ["acme/card"] }
              : UNUSED,
          ])
        ),
      }),
    };
    await importing(GUTTER, {
      starter: { values: STARTER, usage: withDefaults },
    });
    expect(screen.queryByRole("checkbox", { name: OFFER })).toBeNull();
  });

  it("is not made once a starter value is changed", async () => {
    await importing(GUTTER, {
      tokens: {
        ...SITE,
        tokens: SITE.tokens.map(token =>
          token.name === "space.m"
            ? { ...token, values: { light: "18px" } }
            : token
        ),
      },
    });
    expect(screen.queryByRole("checkbox", { name: OFFER })).toBeNull();
  });

  it("is not made, and the preview still opens, when the use read doesn't answer", async () => {
    const silent: VariablesAccess = {
      ...counts(),
      usage: () => new Promise(() => undefined),
    };
    await importing(GUTTER, { starter: { values: STARTER, usage: silent } });
    expect(screen.queryByRole("checkbox", { name: OFFER })).toBeNull();
  }, 15_000);

  it("is not made for a file with no spacing or radius, nor where use can't be read", async () => {
    await importing(COLOURS_ONLY);
    expect(screen.queryByRole("checkbox", { name: OFFER })).toBeNull();
    cleanup();
    await importing(GUTTER, { starter: { values: STARTER } });
    expect(screen.queryByRole("checkbox", { name: OFFER })).toBeNull();
    cleanup();
    // CONTROL: the same file and site, with use read, are offered it.
    await importing(GUTTER);
    expect(screen.getByRole("checkbox", { name: OFFER })).toBeDefined();
  });
});
