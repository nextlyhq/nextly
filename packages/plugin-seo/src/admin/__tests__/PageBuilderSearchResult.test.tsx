// @vitest-environment jsdom
/**
 * What the Page Builder shows of a page's search result, as the SEO plugin
 * draws it: nothing on General where the plugin edits SEO for the page's
 * type (its SEO tab is the page's one panel), the tab's own answer in one
 * line in the right panel, with the way to the tab, and, where it does not edit the type, that SEO is turned off
 * for it, with the way to the settings only for someone who may change them.
 */
import "./dom-setup";

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { getBrandingCss } from "nextly/config";
import { useForm, type FieldValues } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  compositeOver,
  contrastRatio,
} from "../../../../ui/src/styles/contrast/color";
import {
  parseThemeScale,
  parseThemeTokens,
} from "../../../../ui/src/styles/contrast/parse-theme";
import { resolveColor } from "../../../../ui/src/styles/contrast/resolve";
import type { Levels } from "../../resolver/order";
import type { SeoTabContext } from "../../tab/contract";

const handed = vi.hoisted(() => ({
  /** Whether the admin draws the SEO tab on the page's edit page. */
  applies: true,
  /** What the block asked the admin, each time. */
  asked: [] as unknown[][],
  /** The settings document route's answer; undefined where it refused. */
  settings: undefined as { canChange: boolean } | undefined,
  /** Each document the page's SEO answer was read for. */
  resolved: [] as Record<string, unknown>[],
  answer: undefined as unknown,
  /** Whether the page's SEO answer is refused, as for a reader who may not. */
  refuse: false,
  /** The page's fields as the editor's second view; null where it has none. */
  details: null as {
    shown: boolean;
    show: (shown: boolean, at?: { tab?: string | null }) => void;
  } | null,
}));

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  useContributionApplies: (...args: unknown[]) => {
    handed.asked.push(args);
    return handed.applies;
  },
  usePluginRoute: () => ({
    data: handed.settings,
    pending: false,
    error: handed.settings === undefined ? new Error("Forbidden") : null,
    fetching: false,
    refetch: () => {},
  }),
  writePluginRoute: (request: { body: Record<string, unknown> }) => {
    handed.resolved.push(request.body);
    return handed.refuse
      ? Promise.reject(new Error("Forbidden"))
      : Promise.resolve(handed.answer);
  },
  useDocumentLocale: () => null,
  useDocumentDetails: () => handed.details,
  humanizeFieldName: (name: string) =>
    name.charAt(0).toUpperCase() + name.slice(1),
  navigateTo: () => {},
}));

const { PageBuilderSearchResult } = await import("../PageBuilderSearchResult");

afterEach(() => {
  cleanup();
  handed.applies = true;
  handed.asked = [];
  handed.settings = undefined;
  handed.resolved = [];
  handed.refuse = false;
  handed.details = null;
});

/** The right panel's line. */
const line = () => screen.getByTestId("seo-search-line").textContent;

/** A page's levels: its title made by the type's title pattern. */
const LEVELS: Levels = {
  page: {},
  code: {},
  template: {},
  pattern: {
    title: { value: "Pricing | Ridgeline", pattern: "{Title} | {Site name}" },
  },
  content: {
    title: { value: "Pricing", field: "title" },
    description: { value: "Fixed quotes for every survey.", field: "excerpt" },
  },
  site: { title: "Ridgeline", productionAddresses: ["https://ridgeline.com"] },
  address: "/pricing",
};

const ANSWER: SeoTabContext = {
  levels: LEVELS,
  site: { name: "Ridgeline", origin: "https://ridgeline.com" },
  typeLabel: "Page",
  fieldLabels: { title: "Title" },
  fields: ["metaTitle", "metaDescription", "socialTitle"],
  mayChange: true,
};

const PAGE = {
  userId: "u1",
  document: "page" as const,
  collection: "pages",
  entryId: "p1",
  draws: null,
};

/** The block as the Page Builder draws it, over the page's own form. */
function Block({
  at,
  values = { title: "Pricing" },
  document = "page",
}: {
  at: "general" | "panel";
  values?: FieldValues;
  document?: "page" | "template";
}) {
  const form = useForm<FieldValues>({ defaultValues: values });
  return (
    <PageBuilderSearchResult
      context={{ ...PAGE, document }}
      at={at}
      typePlural="Pages"
      control={form.control}
      design={{ formatVersion: 1, kind: "page", nodes: [] }}
      designField="layout"
    />
  );
}

describe("the page's search result in the Page Builder", () => {
  it("draws nothing on General where the plugin edits SEO for the page's type, as asked of the edit page's own rule", () => {
    const { container } = render(<Block at="general" />);
    expect(handed.asked.at(-1)).toEqual([
      "collection.edit",
      "nextlyhq-plugin-seo.tab",
      { kind: "collection", slug: "pages" },
    ]);
    // No second preview beside the SEO tab, and no word that SEO is missing.
    expect(container.textContent).toBe("");
  });

  it("says in the right panel, in one line, that the page has a title and a description, by the tab's own answer", async () => {
    handed.answer = ANSWER;
    render(
      <Block
        at="panel"
        values={{ title: "Pricing", seo: { socialTitle: "Shared: Pricing" } }}
      />
    );
    await waitFor(() => expect(line()).toBe("Title and description set"));
    // The line alone: the result itself is the tab's to draw.
    expect(screen.queryByTestId("seo-search-result")).toBeNull();
    // Read for the page as typed, with the design on screen at its path.
    expect(handed.resolved.at(-1)).toMatchObject({
      kind: "collection",
      slug: "pages",
      id: "p1",
      document: {
        title: "Pricing",
        seo: { socialTitle: "Shared: Pricing" },
        layout: { kind: "page" },
      },
    });
  });

  it("says what the page is missing, and follows what is typed for it", async () => {
    handed.answer = {
      ...ANSWER,
      levels: { ...LEVELS, content: {} },
    } satisfies SeoTabContext;
    render(<Block at="panel" />);
    await waitFor(() => expect(line()).toBe("No description yet"));
    cleanup();

    render(
      <Block
        at="panel"
        values={{ title: "Pricing", seo: { metaDescription: "Fixed quotes." } }}
      />
    );
    await waitFor(() => expect(line()).toBe("Title and description set"));
  });

  it("says a page kept out of search is hidden, whatever else it has", async () => {
    handed.answer = ANSWER;
    render(
      <Block at="panel" values={{ title: "Pricing", seo: { noindex: true } }} />
    );
    await waitFor(() => expect(line()).toBe("Hidden from search"));
  });

  it("opens the page's fields at the SEO tab, and offers no way there where the editor has none", async () => {
    handed.answer = ANSWER;
    const show = vi.fn();
    handed.details = { shown: false, show };
    render(<Block at="panel" />);
    fireEvent.click(await screen.findByRole("button", { name: "Open SEO" }));
    expect(show).toHaveBeenCalledWith(true, { tab: "nextlyhq-plugin-seo.tab" });
    cleanup();

    handed.details = null;
    render(<Block at="panel" />);
    await waitFor(() => expect(line()).toBe("Title and description set"));
    expect(screen.queryByRole("button", { name: "Open SEO" })).toBeNull();
  });

  it("says so in the right panel where the page's SEO answer cannot be read, rather than reading forever", async () => {
    handed.refuse = true;
    render(<Block at="panel" />);
    expect(
      await screen.findByText(
        "This page's search result could not be read just now."
      )
    ).toBeTruthy();
  });

  it("says SEO is turned off for the type where the plugin does not edit it, with the settings for someone who may change them", () => {
    handed.applies = false;
    handed.settings = { canChange: true };
    render(<Block at="general" />);
    expect(screen.getByText("SEO is turned off for Pages.")).toBeTruthy();
    const link = screen.getByRole("link", { name: "SEO settings" });
    expect(link.getAttribute("href")).toBe(
      "/admin/plugins/nextlyhq-plugin-seo/settings?tab=types"
    );
    // And no preview at all.
    expect(screen.queryByTestId("seo-search-result")).toBeNull();
    cleanup();

    // Someone who may read but not change the settings: no way there.
    handed.settings = { canChange: false };
    render(<Block at="panel" />);
    expect(screen.getByText("SEO is turned off for Pages.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "SEO settings" })).toBeNull();
    cleanup();

    // Someone the settings route refuses: no way there either.
    handed.settings = undefined;
    render(<Block at="general" />);
    expect(screen.getByText("SEO is turned off for Pages.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "SEO settings" })).toBeNull();
  });

  // `--nx-primary` is a fill a site's brand may set to any colour. As the
  // words of a link, the e2e suite's indigo read 4.35:1 on the light page and
  // 4.19:1 on the dark one, under AA's 4.5:1 for small text. The link reads
  // in the text colour instead, underlined so it still reads as a link.
  it("draws SEO settings in a colour that reads on any surface, in light and dark, under an indigo brand", () => {
    handed.applies = false;
    handed.settings = { canChange: true };
    render(<Block at="general" />);
    const link = screen.getByRole("link", { name: "SEO settings" });
    const classes = (link.getAttribute("class") ?? "").split(/\s+/);
    const lowest = lowestRatioUnderIndigo(classes);
    expect(
      lowest.ratio,
      `${lowest.ink} reads ${lowest.ratio.toFixed(2)}:1 on ${lowest.where}`
    ).toBeGreaterThanOrEqual(4.5);
    expect(classes).toContain("underline");
  });

  it("leaves a design's search and sharing to its SEO tab", () => {
    handed.applies = false;
    const { container } = render(<Block at="general" document="template" />);
    expect(container.textContent).toBe("");
  });
});

/**
 * The lowest contrast the colour of the element's `text-<token>` class
 * reaches on the page, a card and a popover, in light and dark, with the
 * admin's theme branded the way its server stylesheet brands it for the e2e
 * suite's indigo `#6366f1`. jsdom computes no stylesheet, so the colours are
 * resolved from the theme file.
 */
function lowestRatioUnderIndigo(classes: string[]): {
  ink: string;
  ratio: number;
  where: string;
} {
  const here = dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(
    resolve(here, "../../../../ui/src/styles/theme.css"),
    "utf8"
  );
  const theme = parseThemeTokens(css);
  const scale = parseThemeScale(css);
  // The class that paints the words: `text-sm` sizes them, so only a class
  // naming a theme colour counts.
  const ink =
    classes.find(name => scale.has(`--color-${name.replace(/^text-/, "")}`)) ??
    "";
  if (!ink.startsWith("text-")) throw new Error("no text colour class");
  const token = ink.replace(/^text-/, "");
  const brand = [
    ...(getBrandingCss({ colors: { primary: "#6366f1" } }) ?? "").matchAll(
      /(--nx-[\w-]+)\s*:\s*([^;]+);/g
    ),
  ].map(([, name, value]): [string, string] => [
    name ?? "",
    (value ?? "").trim(),
  ]);
  const measured = (["light", "dark"] as const).flatMap(mode => {
    const ctx = { tokens: new Map([...theme[mode], ...brand]), scale };
    return ["background", "card", "popover"].map(surface => {
      const ground = resolveColor(`var(--color-${surface})`, ctx);
      const ink = compositeOver(
        resolveColor(`var(--color-${token})`, ctx),
        ground
      );
      return {
        ratio: contrastRatio(ink, ground),
        where: `${mode} ${surface}`,
      };
    });
  });
  measured.sort((a, b) => a.ratio - b.ratio);
  const [lowest] = measured;
  if (!lowest) throw new Error("nothing measured");
  return { ink, ...lowest };
}
