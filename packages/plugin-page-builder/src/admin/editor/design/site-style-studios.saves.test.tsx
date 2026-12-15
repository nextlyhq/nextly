// @vitest-environment jsdom
/**
 * What each Design studio hands its section save, and what it does with the
 * answer: the base its value was built from, so the save is merged onto the
 * newest stored copy, and, after a merged save, the section as stored, so
 * someone else's change appears and the next save builds on it.
 *
 * The site style client is replaced with a recorder, and the builder's
 * panels with ones that keep their props: the panels' own drawing is asserted
 * where it lives. A save stored over someone else's change says so: on the
 * Variables panel's line, and in a toast for shared styles and fonts.
 */
import { act, cleanup, render, renderHook } from "@testing-library/react";
import {
  DEFAULT_FLUID_RANGE,
  fluidValue,
  type NamedClass,
} from "@nextlyhq/blocks-engine";
import type {
  FontsPanelProps,
  SharedStyleChange,
} from "@nextlyhq/builder/shell";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveSiteStyle } from "../../../site-style";

/** Each section save, and what the next one answers. */
const saves = vi.hoisted(() => ({
  calls: [] as {
    section: string;
    value: unknown;
    options: { base?: unknown; hold?: boolean } | undefined;
  }[],
  answer: (): unknown => ({ saved: true, issues: {} }),
  /** How many times a surface asked for the site style to be read again. */
  rereads: 0,
  /** The inverse the last reserved save was handed. */
  inverse: undefined as
    | undefined
    | {
        undo: (held: unknown, replaced?: unknown) => unknown;
        redo: (held: unknown) => unknown;
      },
}));

/** The warnings toasted, with their options. */
const toasts = vi.hoisted(() => ({
  warning: [] as {
    message: string;
    options: { action?: { label: string; onClick: () => void } } | undefined;
  }[],
}));

// "Publish design changes" reads the site style on its own, through a query
// these studios are drawn without; its own tests draw it.
vi.mock("./publish-design-changes", () => ({
  PublishDesignChangesInHeader: () => null,
}));
vi.mock("@nextlyhq/ui", async importOriginal => {
  const actual = await importOriginal<typeof import("@nextlyhq/ui")>();
  return {
    ...actual,
    toast: {
      ...actual.toast,
      warning: (
        message: string,
        options?: { action?: { label: string; onClick: () => void } }
      ) => {
        toasts.warning.push({ message, options });
      },
    },
  };
});

/** The props the builder's panels were last drawn with. */
const panels = vi.hoisted(() => ({
  tokens: undefined as
    | undefined
    | {
        tokens: { tokens: { name: string }[] } | undefined;
        onChange: (next: unknown) => void;
        notice?: { text: string; onReload: () => void };
      },
  fonts: undefined as
    | undefined
    | { onRemoveFamily: (family: unknown) => Promise<string | undefined> },
  /** The variables write made at once the studio hands its import. */
  storeTokensNow: undefined as
    | undefined
    | ((tokens: unknown) => Promise<unknown>),
}));

vi.mock("@nextlyhq/plugin-sdk/client", () => ({ useCan: () => true }));

vi.mock("../../site-style-client", async () => {
  const save = async (section: string, value: unknown, options?: object) => {
    saves.calls.push({ section, value, options });
    return saves.answer();
  };
  const reread = () => {
    saves.rereads += 1;
  };
  // A place in the history saves as a section save does.
  const reserve = (section: string) => ({
    save: (value: unknown, inverse: typeof saves.inverse, options?: object) => {
      saves.inverse = inverse;
      return save(section, value, options);
    },
    cancel: () => {},
  });
  return {
    // Outside an editor: no history, and nothing drawn over the read.
    SiteStyleHistoryContext: (await import("react")).createContext(null),
    SiteStylePreviewContext: (await import("react")).createContext(new Map()),
    useSaveSiteStyle: () => ({ save, reserve, reread }),
    useHeldSiteStyle: () => ({ extend: () => {}, release: async () => {} }),
    useFontCatalogueClient: () => ({
      load: async () => ({ families: [], previewBase: "", fetchedAt: "" }),
      add: async () => undefined,
    }),
  };
});

vi.mock("@nextlyhq/builder/shell", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@nextlyhq/builder/shell")>();
  return {
    ...actual,
    // The real header, with the write its import stores variables through kept.
    useVariablesHeader: (
      options: Parameters<typeof actual.useVariablesHeader>[0]
    ) => {
      panels.storeTokensNow = options.storeTokensNow;
      return actual.useVariablesHeader(options);
    },
    TokensPanel: (props: NonNullable<typeof panels.tokens>) => {
      panels.tokens = props;
      return null;
    },
    // The Fonts screen the plugin draws, with the writers it hands the list.
    FontsScreen: (props: NonNullable<typeof panels.fonts>) => {
      panels.fonts = props;
      return null;
    },
  };
});

vi.mock("@nextlyhq/plugin-sdk/admin", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk/admin")>()),
  useUploadMedia: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePluginClientConfig: () => undefined,
  // The author the catalogue keeps the choice to show previews for.
  useCurrentUserId: () => "u1",
}));

const { TokensStudio, VariablesTab, useClassSurface } = await import(
  "./site-style-studios"
);
const { SiteFontsScreen } = await import("./site-style-fonts");

const brand = {
  name: "color.brand",
  kind: "color",
  values: { light: "#123456" },
};
const accent = {
  name: "color.accent",
  kind: "color",
  values: { light: "#654321" },
};
const other = {
  name: "color.other",
  kind: "color",
  values: { light: "#abcdef" },
};

const names = (set: { tokens: { name: string }[] } | undefined) =>
  (set?.tokens ?? []).map(each => each.name);

/**
 * A shared-style change that sets the color, and whose inverse sets back
 * the color the styles it is handed hold: the shape the builder's controls
 * make, without their style addressing.
 */
function setColor(color: unknown): SharedStyleChange {
  return Object.assign(
    (styles: object) => ({
      kind: "write" as const,
      styles: { ...styles, color },
    }),
    {
      invert: (before: { color?: unknown }) => setColor(before.color),
    }
  ) as unknown as SharedStyleChange;
}

/** Conflicts after one refusal naming Sam, exactly one save between. */
const bySam = (entries: unknown[]) => ({
  entries,
  refusal: { changedBy: { name: "Sam", kind: "person" }, oneSaveBetween: true },
});

/** One entry both sides changed differently, mine kept. */
const bothChanged = (key: string, base: unknown, mine: unknown) => ({
  key,
  setting: false,
  kind: "changed",
  kept: "mine",
  base,
  mine,
  theirs: base,
});

beforeEach(() => {
  saves.calls.length = 0;
  saves.answer = () => ({ saved: true, issues: {} });
  saves.rereads = 0;
  saves.inverse = undefined;
  toasts.warning.length = 0;
  panels.tokens = undefined;
  panels.fonts = undefined;
  panels.storeTokensNow = undefined;
});

afterEach(cleanup);

describe("the Variables studio's saves", () => {
  it("hands the set it edited from as the base, and shows a token saved elsewhere once the merge is stored", async () => {
    render(
      <TokensStudio
        merged={{ tokens: [brand] } as never}
        code={undefined}
        pending={false}
      >
        <VariablesTab />
      </TokensStudio>
    );
    // The merge stored another person's token beside this edit.
    saves.answer = () => ({
      saved: true,
      issues: {},
      stored: { tokens: [brand, other, accent] },
    });
    await act(async () => {
      panels.tokens?.onChange({ tokens: [brand, accent] });
    });

    const first = saves.calls[0];
    expect(first?.section).toBe("tokens");
    expect(first?.options?.hold).toBe(true);
    // The base is the set as shown before the edit: brand, and no accent.
    expect(names(first?.options?.base as never)).toEqual(["color.brand"]);
    expect(names(first?.value as never)).toEqual([
      "color.brand",
      "color.accent",
    ]);
    // The studio now shows what was stored, the other token among it.
    expect(names(panels.tokens?.tokens)).toEqual(
      expect.arrayContaining(["color.brand", "color.other", "color.accent"])
    );

    // The next edit is made from that, so its base holds the other token.
    saves.answer = () => ({ saved: true, issues: {} });
    await act(async () => {
      panels.tokens?.onChange({ tokens: [brand, other] });
    });
    expect(names(saves.calls[1]?.options?.base as never)).toEqual(
      expect.arrayContaining(["color.brand", "color.other", "color.accent"])
    );
  });
});

describe("the Variables studio's write made at once, for an import", () => {
  const space = {
    name: "space.4",
    kind: "dimension",
    values: { light: "1rem" },
  };
  // The site refuses this value on its own: a dimension it can't read.
  const refusedSpace = { ...space, values: { light: "big" } };

  it("answers that it stored part, and why, once its retry of the rest is stored", async () => {
    render(
      <TokensStudio
        merged={{ tokens: [brand, space] } as never}
        code={undefined}
        pending={false}
      >
        <VariablesTab />
      </TokensStudio>
    );
    let answers = 0;
    saves.answer = () => {
      answers += 1;
      return answers === 1
        ? {
            saved: false,
            issues: { "tokens/space.4": "space.4: the value isn't a size." },
          }
        : { saved: true, issues: {} };
    };
    let stored: unknown;
    await act(async () => {
      stored = await panels.storeTokensNow?.({
        tokens: [brand, refusedSpace, accent],
      });
    });
    // The retry stored the rest: brand and accent, and space as it was.
    expect(saves.calls).toHaveLength(2);
    expect(names(saves.calls[1]?.value as never)).toEqual(
      expect.arrayContaining(["color.brand", "color.accent"])
    );
    expect(stored).toEqual({
      stored: "part",
      why: expect.stringContaining("space.4"),
    });
  });

  it("answers that it stored none when the retry is refused too", async () => {
    render(
      <TokensStudio
        merged={{ tokens: [brand, space] } as never}
        code={undefined}
        pending={false}
      >
        <VariablesTab />
      </TokensStudio>
    );
    saves.answer = () => ({
      saved: false,
      issues: { "tokens/space.4": "space.4: the value isn't a size." },
    });
    let stored: unknown;
    await act(async () => {
      stored = await panels.storeTokensNow?.({
        tokens: [brand, refusedSpace, accent],
      });
    });
    expect(stored).toEqual({ stored: "none" });
  });

  it("answers all for a write stored whole", async () => {
    render(
      <TokensStudio
        merged={{ tokens: [brand] } as never}
        code={undefined}
        pending={false}
      >
        <VariablesTab />
      </TokensStudio>
    );
    let stored: unknown;
    await act(async () => {
      stored = await panels.storeTokensNow?.({ tokens: [brand, accent] });
    });
    expect(stored).toEqual({ stored: "all" });
  });
});

describe("the class surface's saves", () => {
  const style = (id: string, slug: string, orderIndex: number): NamedClass =>
    ({ id, slug, orderIndex, styles: {} }) as NamedClass;
  const card = style("c1", "card", 0);
  const hero = style("c2", "hero", 1);
  const theirs = style("c3", "theirs", 2);
  const promo = style("c4", "promo", 3);

  it("merges from the list it composed against, and builds the next add on the stored merge", async () => {
    // One value across renders, as the read's cached answer is.
    const read = { classes: [card] };
    const { result } = renderHook(() =>
      useClassSurface(read, false, null, undefined)
    );
    saves.answer = () => ({
      saved: true,
      issues: {},
      stored: [card, theirs, hero],
    });
    await act(async () => {
      await result.current.add(hero);
    });
    expect(saves.calls[0]).toMatchObject({
      section: "classes",
      value: [card, hero],
      options: { base: [card] },
    });

    saves.answer = () => ({ saved: true, issues: {} });
    await act(async () => {
      await result.current.add(promo);
    });
    // Built on the merge as stored, someone else's style kept.
    expect(saves.calls[1]).toMatchObject({
      value: [card, theirs, hero, promo],
      options: { base: [card, theirs, hero] },
    });
  });
});

describe("the Fonts tab's saves", () => {
  const face = (family: string, id: string) => ({
    family,
    weight: "400",
    style: "normal",
    src: [{ url: `/api/media/${id}/raw`, format: "woff2" as const }],
  });
  const lora = face("Lora", "m1");
  const inter = face("Inter", "m2");
  const added = face("Merriweather", "m3");

  it("removes a family from the faces it read, and builds the next save on the stored merge", async () => {
    render(
      <SiteFontsScreen
        {...({} as FontsPanelProps)}
        storedFaces={[lora, inter]}
        storedPending={false}
        unreadableFonts={[]}
      />
    );
    saves.answer = () => ({ saved: true, issues: {}, stored: [inter, added] });
    await act(async () => {
      await panels.fonts?.onRemoveFamily({ key: "lora", family: "Lora" });
    });
    expect(saves.calls[0]).toMatchObject({
      section: "fonts",
      value: [inter],
      options: { base: [lora, inter] },
    });

    saves.answer = () => ({ saved: true, issues: {} });
    await act(async () => {
      await panels.fonts?.onRemoveFamily({ key: "inter", family: "Inter" });
    });
    // The face stored by someone else is in what the next save is made from.
    expect(saves.calls[1]?.options?.base).toEqual(
      expect.arrayContaining([added])
    );
  });
});

describe("a save stored over someone else's change", () => {
  const brandMine = { ...brand, values: { light: "#000000" } };
  const BRAND_WORDS =
    "Sam changed Brand while you were editing. Your value was kept. Undo puts theirs back.";

  function variablesStudio() {
    render(
      <TokensStudio
        merged={{ tokens: [brand] } as never}
        code={undefined}
        pending={false}
      >
        <VariablesTab />
      </TokensStudio>
    );
  }

  it("says so on the Variables line, and Reload reads again and drops the studio's copy", async () => {
    variablesStudio();
    saves.answer = () => ({
      saved: true,
      issues: {},
      stored: { tokens: [brandMine, accent] },
      conflicts: bySam([bothChanged("color.brand", brand, brandMine)]),
    });
    await act(async () => {
      panels.tokens?.onChange({ tokens: [brandMine, accent] });
    });
    expect(panels.tokens?.notice?.text).toBe(BRAND_WORDS);
    expect(names(panels.tokens?.tokens)).toContain("color.accent");
    // Variables say it on their own line, not in a toast.
    expect(toasts.warning).toEqual([]);

    act(() => {
      panels.tokens?.notice?.onReload();
    });
    expect(saves.rereads).toBe(1);
    expect(panels.tokens?.notice).toBeUndefined();
    // The studio's own copy is gone: it shows the read again.
    expect(names(panels.tokens?.tokens)).toContain("color.brand");
    expect(names(panels.tokens?.tokens)).not.toContain("color.accent");
  });

  it("clears the line on the next edit, and says nothing for a clean merge", async () => {
    variablesStudio();
    saves.answer = () => ({
      saved: true,
      issues: {},
      conflicts: bySam([bothChanged("color.brand", brand, brandMine)]),
    });
    await act(async () => {
      panels.tokens?.onChange({ tokens: [brandMine] });
    });
    expect(panels.tokens?.notice?.text).toBe(BRAND_WORDS);

    // Merged cleanly: someone else's token kept, and nothing said.
    saves.answer = () => ({
      saved: true,
      issues: {},
      stored: { tokens: [brandMine, other] },
    });
    await act(async () => {
      panels.tokens?.onChange({ tokens: [brandMine, accent] });
    });
    expect(panels.tokens?.notice).toBeUndefined();
    expect(saves.rereads).toBe(0);
  });

  const card = { id: "c1", slug: "card", orderIndex: 0, styles: {} };
  const cardMine = { ...card, label: "My card" };

  it("toasts a shared style's conflict with a Reload that reads again", async () => {
    const read = { classes: [card] as unknown as NamedClass[] };
    const { result } = renderHook(() =>
      useClassSurface(read, false, null, undefined)
    );
    saves.answer = () => ({
      saved: true,
      issues: {},
      stored: [cardMine],
      conflicts: bySam([bothChanged("c1", card, cardMine)]),
    });
    await act(async () => {
      await result.current.rename("c1", { label: "My card", slug: "card" });
    });
    expect(toasts.warning).toHaveLength(1);
    expect(toasts.warning[0]?.message).toBe(
      "Sam changed card (now My card) while you were editing. Your value was kept. Undo puts theirs back."
    );
    expect(toasts.warning[0]?.options?.action?.label).toBe("Reload");
    toasts.warning[0]?.options?.action?.onClick();
    expect(saves.rereads).toBe(1);
  });

  it("undoes a style change merged over theirs back to their value", async () => {
    // Both authors set card's color: mine was kept. Undo puts theirs back,
    // not the color both edits started from.
    const red = { ...card, styles: { color: "red" } };
    const read = { classes: [red] as unknown as NamedClass[] };
    const { result } = renderHook(() =>
      useClassSurface(read, false, null, undefined)
    );
    await act(async () => {
      await result.current.writeStyles("c1", setColor("blue"));
    });
    const held = [{ ...card, styles: { color: "blue" } }];
    const theirs = [{ ...card, styles: { color: "green" } }];
    expect(saves.inverse?.undo(held, theirs)).toMatchObject({
      kind: "write",
      value: [{ id: "c1", styles: { color: "green" } }],
    });
    // A save that met no other author's undoes to where it started.
    expect(saves.inverse?.undo(held)).toMatchObject({
      kind: "write",
      value: [{ id: "c1", styles: { color: "red" } }],
    });
  });

  it("undoes a style change kept over their removal by removing it again", async () => {
    // Another author removed card while mine changed its color: the merge
    // kept card, with mine. Undo removes it again, as the notice says.
    const hero = { id: "c2", slug: "hero", orderIndex: 1, styles: {} };
    const red = { ...card, styles: { color: "red" } };
    const read = { classes: [red, hero] as unknown as NamedClass[] };
    const { result } = renderHook(() =>
      useClassSurface(read, false, null, undefined)
    );
    await act(async () => {
      await result.current.writeStyles("c1", setColor("blue"));
    });
    const held = [{ ...card, styles: { color: "blue" } }, hero];
    expect(saves.inverse?.undo(held, [hero])).toEqual({
      kind: "write",
      value: [hero],
    });
    // Already gone again by the time Undo runs: nothing to write.
    expect(saves.inverse?.undo([hero], [hero])).toEqual({
      kind: "unchanged",
    });
  });

  it("toasts nothing for a shared style merged cleanly", async () => {
    const read = { classes: [card] as unknown as NamedClass[] };
    const { result } = renderHook(() =>
      useClassSurface(read, false, null, undefined)
    );
    saves.answer = () => ({ saved: true, issues: {}, stored: [card] });
    await act(async () => {
      await result.current.add({
        id: "c2",
        slug: "hero",
        orderIndex: 1,
        styles: {},
      } as NamedClass);
    });
    expect(toasts.warning).toEqual([]);
  });

  it("toasts a font's conflict, and Reload drops the faces held ahead of the read", async () => {
    const lora = {
      family: "Lora",
      weight: "400",
      style: "normal",
      src: [{ url: "/api/media/m1/raw", format: "woff2" as const }],
    };
    const loraBold = {
      ...lora,
      weight: "700",
      src: [{ url: "/api/media/m2/raw", format: "woff2" as const }],
    };
    const inter = {
      ...lora,
      family: "Inter",
      src: [{ url: "/api/media/m3/raw", format: "woff2" as const }],
    };
    // A face someone else added meanwhile, which the merge kept.
    const merriweather = {
      ...lora,
      family: "Merriweather",
      src: [{ url: "/api/media/m4/raw", format: "woff2" as const }],
    };
    render(
      <SiteFontsScreen
        {...({} as FontsPanelProps)}
        storedFaces={[lora, inter]}
        storedPending={false}
        unreadableFonts={[]}
      />
    );
    // Removing Lora met a bold face of it someone else added; mine won.
    saves.answer = () => ({
      saved: true,
      issues: {},
      stored: [inter, merriweather],
      conflicts: bySam([
        {
          key: "Lora|700",
          setting: false,
          kind: "removed-by-me",
          kept: "mine",
          base: undefined,
          mine: undefined,
          theirs: loraBold,
        },
      ]),
    });
    await act(async () => {
      await panels.fonts?.onRemoveFamily({ key: "lora", family: "Lora" });
    });
    expect(toasts.warning.map(each => each.message)).toEqual([
      "Sam changed Lora while you were removing it. It was removed. Undo brings it back with their value.",
    ]);
    act(() => {
      toasts.warning[0]?.options?.action?.onClick();
    });
    expect(saves.rereads).toBe(1);

    // The next save is made from the read alone: the stored merge this
    // writer held ahead of the read, Merriweather in it, is dropped.
    saves.answer = () => ({ saved: true, issues: {} });
    await act(async () => {
      await panels.fonts?.onRemoveFamily({ key: "inter", family: "Inter" });
    });
    expect(saves.calls[1]?.options?.base).toEqual([lora, inter]);
  });
});

describe("a block style action's whole-list write", () => {
  const text = {
    id: "look:core/button:text",
    slug: "button-text",
    label: "Text",
    orderIndex: 0,
    blockType: "core/button",
    styles: {},
  } as NamedClass;
  const ghost = {
    id: "ghost",
    slug: "button-ghost",
    label: "Ghost",
    orderIndex: 1,
    blockType: "core/button",
    styles: {},
  } as NamedClass;

  it("stores what differs from the site's code, as one place in the history", async () => {
    // The code supplies Text; hiding it stores only the override.
    const read = { classes: [text] as NamedClass[] };
    const { result } = renderHook(() =>
      useClassSurface(read, false, null, { classes: [text] })
    );
    let refused: string | undefined = "not answered";
    await act(async () => {
      refused = await result.current.edit(existing => ({
        classes: existing.map(entry => ({ ...entry, hidden: true as const })),
      }));
    });
    expect(refused).toBeUndefined();
    expect(saves.calls).toHaveLength(1);
    expect(saves.calls[0]?.section).toBe("classes");
    expect(saves.calls[0]?.value).toEqual([{ ...text, hidden: true }]);
    // Composed against the list it read: nothing stored before.
    expect(saves.calls[0]?.options?.base).toEqual([]);
  });

  it("composes against the write queued before it, never the list both started from", async () => {
    const read = { classes: [ghost] as NamedClass[] };
    const { result } = renderHook(() =>
      useClassSurface(read, false, null, undefined)
    );
    await act(async () => {
      await Promise.all([
        result.current.edit(existing => ({
          classes: existing.map(entry => ({ ...entry, label: "Soft" })),
        })),
        result.current.edit(existing => ({
          classes: [...existing, { ...ghost, id: "copy", slug: "button-copy" }],
        })),
      ]);
    });
    expect(saves.calls.map(call => call.value)).toEqual([
      [{ ...ghost, label: "Soft" }],
      [
        { ...ghost, label: "Soft" },
        { ...ghost, id: "copy", slug: "button-copy" },
      ],
    ]);
  });

  it("answers a plan's refusal without storing, and a refused save in its words", async () => {
    const read = { classes: [ghost] as NamedClass[] };
    const { result } = renderHook(() =>
      useClassSurface(read, false, null, undefined)
    );
    let planned: string | undefined;
    await act(async () => {
      planned = await result.current.edit(() => ({ reason: "Taken." }));
    });
    expect(planned).toBe("Taken.");
    expect(saves.calls).toHaveLength(0);

    saves.answer = () => ({
      saved: false,
      issues: {
        classes:
          'classes[0] is a built-in block style, "Text", so it can\'t be renamed.',
      },
    });
    let stored: string | undefined;
    await act(async () => {
      stored = await result.current.edit(existing => ({
        classes: [...existing],
      }));
    });
    expect(stored).toBe(
      'classes[0] is a built-in block style, "Text", so it can\'t be renamed.'
    );
  });
});

describe("a text style the site's code makes fluid, on a site storing another range", () => {
  const SIZES = { small: 16, large: 32 };
  const NEW = { min: 400, max: 800 };
  /** The code's text style, its Desktop size made across the code's range. */
  const codeLead = (locked?: true): NamedClass =>
    ({
      id: "t-code-lead",
      slug: "code-lead",
      label: "Code lead",
      orderIndex: 0,
      role: "text",
      styles: {
        base: { base: { fontSize: fluidValue(SIZES, DEFAULT_FLUID_RANGE) } },
      },
      fluidSizes: { base: SIZES },
      ...(locked === undefined ? {} : { locked }),
    }) as NamedClass;
  const card = {
    id: "c-card",
    slug: "card",
    label: "Card",
    orderIndex: 1,
    styles: {},
  } as NamedClass;
  /**
   * The surface as the editor has it: the code's classes as the config, and
   * the read the canvas draws, the code over the stored tier holding the
   * site's range and the site's own style.
   */
  const surfaceOver = (code: NamedClass) => {
    const config = { classes: [code] };
    const read = resolveSiteStyle(config, {
      tokens: { tokens: [], fluidRange: NEW },
      classes: [card],
    });
    return renderHook(() => useClassSurface(read, false, null, config)).result;
  };
  const ids = (value: unknown) =>
    (value as readonly NamedClass[]).map(entry => entry.id);

  it.each([
    ["unlocked", undefined],
    ["locked", true as const],
  ])(
    "stores no override of it (%s) when another style is created",
    async (_name, locked) => {
      const result = surfaceOver(codeLead(locked));
      await act(async () => {
        await result.current.add({
          id: "c-new",
          slug: "new",
          orderIndex: 2,
          styles: {},
        } as NamedClass);
      });
      expect(saves.calls).toHaveLength(1);
      expect(ids(saves.calls[0]?.value)).toEqual(["c-card", "c-new"]);
      expect(ids(saves.calls[0]?.options?.base)).toEqual(["c-card"]);
    }
  );

  it("stores no override of it when another style is renamed", async () => {
    const result = surfaceOver(codeLead());
    await act(async () => {
      await result.current.rename("c-card", {
        label: "Panel",
        slug: "panel",
      });
    });
    expect(saves.calls).toHaveLength(1);
    expect(ids(saves.calls[0]?.value)).toEqual(["c-card"]);
  });

  it("stores no override of it from a whole-list edit of another style", async () => {
    const result = surfaceOver(codeLead());
    await act(async () => {
      await result.current.edit(existing => ({
        classes: existing.map(entry =>
          entry.id === "c-card" ? { ...entry, hidden: true as const } : entry
        ),
      }));
    });
    expect(ids(saves.calls[0]?.value)).toEqual(["c-card"]);
  });

  it("starts an edit of it from the size the site's range gives it", async () => {
    // The positive control: the surface does hold the style, and an edit of
    // it stores the override made from the size drawn, not the code's clamp.
    const result = surfaceOver(codeLead());
    await act(async () => {
      await result.current.writeStyles("t-code-lead", setColor("red"));
    });
    const stored = (saves.calls[0]?.value as NamedClass[] | undefined)?.find(
      entry => entry.id === "t-code-lead"
    );
    expect(stored?.styles).toMatchObject({
      base: { base: { fontSize: fluidValue(SIZES, NEW) } },
    });
  });
});

/**
 * A change that sets one device's size at rest (or, with `undefined`, clears
 * it, as Reset does), and whose inverse sets back the size it replaced.
 */
function setSize(device: string, size: unknown): SharedStyleChange {
  type Styles = { base?: Record<string, Record<string, unknown>> };
  return Object.assign(
    (styles: Styles) => {
      const atRest = styles.base ?? {};
      const { fontSize: _was, ...rest } = atRest[device] ?? {};
      const values = size === undefined ? rest : { ...rest, fontSize: size };
      return {
        kind: "write" as const,
        styles: { ...styles, base: { ...atRest, [device]: values } },
      };
    },
    {
      invert: (before: Styles) =>
        setSize(device, before.base?.[device]?.fontSize),
    }
  ) as unknown as SharedStyleChange;
}

describe("a text style's size edited by hand", () => {
  const SIZES = { small: 16, large: 32 };
  const MADE = "clamp(1rem, 0.6087rem + 1.7391vw, 2rem)";
  const TYPED = "clamp(1rem, 2vw, 3rem)";
  /** A text style whose Desktop and Mobile sizes were made with "Fluid…". */
  const lead = {
    id: "t-lead",
    slug: "lead",
    orderIndex: 0,
    role: "text",
    styles: { base: { base: { fontSize: MADE }, mobile: { fontSize: MADE } } },
    fluidSizes: { base: SIZES, mobile: SIZES },
  };
  const surface = () =>
    renderHook(() =>
      useClassSurface(
        { classes: [lead] as unknown as NamedClass[] },
        false,
        null,
        undefined
      )
    ).result;
  const savedLead = (): Record<string, unknown> | undefined =>
    (saves.calls.at(-1)?.value as Record<string, unknown>[] | undefined)?.find(
      entry => entry.id === "t-lead"
    );

  it("drops that device's fluid sizes in the same write, keeping the typed size", async () => {
    const result = surface();
    await act(async () => {
      await result.current.writeStyles("t-lead", setSize("base", TYPED));
    });
    expect(saves.calls).toHaveLength(1);
    expect(savedLead()).toMatchObject({
      styles: { base: { base: { fontSize: TYPED } } },
      fluidSizes: { mobile: SIZES },
    });
    expect(savedLead()?.fluidSizes).not.toHaveProperty("base");
  });

  it("drops them on a Reset too, and the field once none is left", async () => {
    const result = surface();
    const one = { ...lead, fluidSizes: { base: SIZES } };
    await act(async () => {
      await result.current.writeStyles("t-lead", setSize("base", undefined));
    });
    expect(savedLead()?.fluidSizes).toEqual({ mobile: SIZES });
    const single = renderHook(() =>
      useClassSurface(
        { classes: [one] as unknown as NamedClass[] },
        false,
        null,
        undefined
      )
    ).result;
    await act(async () => {
      await single.current.writeStyles("t-lead", setSize("base", "20px"));
    });
    expect(savedLead()).not.toHaveProperty("fluidSizes");
  });

  it("keeps them where the edit leaves the size as it was", async () => {
    const result = surface();
    await act(async () => {
      await result.current.writeStyles("t-lead", setColor("blue"));
    });
    expect(savedLead()?.fluidSizes).toEqual({ base: SIZES, mobile: SIZES });
  });

  it("puts the sizes back with the size on Undo, and drops them again on Redo", async () => {
    const result = surface();
    await act(async () => {
      await result.current.writeStyles("t-lead", setSize("base", TYPED));
    });
    const held = [savedLead()];
    const undone = saves.inverse?.undo(held) as {
      kind: string;
      value: Record<string, unknown>[];
    };
    expect(undone.kind).toBe("write");
    expect(undone.value[0]).toMatchObject({
      styles: { base: { base: { fontSize: MADE } } },
      fluidSizes: { base: SIZES, mobile: SIZES },
    });
    const redone = saves.inverse?.redo(undone.value) as {
      kind: string;
      value: Record<string, unknown>[];
    };
    expect(redone.value[0]?.fluidSizes).toEqual({ mobile: SIZES });
  });
});
