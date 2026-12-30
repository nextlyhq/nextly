/**
 * What the site offers its pages: its design tokens, shared styles and screen sizes, its languages,
 * the collections a list can show, and its Layouts.
 *
 * The design is the published one, which every page a visitor opens is drawn with, so whoever may
 * read the pages may have it. Collections and Layouts are asked for as the person: one they may
 * read nothing of is left out as if the site had none.
 *
 * @module page-tools/site-context
 */
import { tokenDisplayLabel, tokenIdentity } from "@nextlyhq/blocks-engine";
import { getCachedNextly } from "@nextlyhq/plugin-sdk";

import { readLayoutSettings } from "../default-layout/store";
import type { Definition } from "../plugin-definition/state";
import { siteBreakpoints } from "../site-style";
import { loadSiteStyle } from "../site-style-load";

import type {
  BreakpointItem,
  ContextPart,
  LanguageItem,
  LayoutItem,
  NamedItem,
  Part,
  SiteContextInput,
  SiteContextOutput,
  StyleItem,
  TokenItem,
} from "./reading-shapes";
import {
  contentOf,
  isNotTheirs,
  slugsOf,
  textIn,
  type RunContext,
} from "./site";

/** The most items of a part, where every part is told and where one is asked for alone. */
const FEW = 50;
const MANY = 200;

/** The start of the slugs of the tables the page builder keeps for itself. */
const ITS_OWN = "nx_";

/** What one part is asked for. */
interface Asked {
  readonly most: number;
  readonly after: string | undefined;
}

/** The items of `all` after the last one had, at most as many as asked for. */
function some<T extends { readonly id: string }>(
  all: readonly T[],
  { most, after }: Asked
): { items: T[]; more: boolean } {
  const start =
    after === undefined ? 0 : all.findIndex(({ id }) => id === after) + 1;
  return {
    items: all.slice(start, start + most),
    more: all.length > start + most,
  };
}

/** The design as every visitor's page is drawn with it. */
const designOf = async (def: Definition) =>
  loadSiteStyle({
    nextly: await getCachedNextly(),
    ...(def.opts.siteStyle === undefined
      ? {}
      : { defaults: def.opts.siteStyle }),
    blocks: def.blocks,
  });

type Design = Awaited<ReturnType<typeof designOf>>;

const tokensOf = ({ tokens }: Design, asked: Asked): Part<TokenItem> =>
  some(
    (tokens?.tokens ?? []).map(token => ({
      id: tokenIdentity(token),
      name: tokenDisplayLabel(token),
      kind: token.kind,
      values: { ...token.values },
    })),
    asked
  );

const stylesOf = ({ classes }: Design, asked: Asked): Part<StyleItem> =>
  some(
    (classes ?? [])
      // A block type's own look is on every block of it, and no block names it.
      .filter(style => style.isDefault !== true)
      .map(({ id, slug, label, blockType }) => ({
        id,
        name: label ?? slug,
        ...(blockType === undefined ? {} : { block: blockType }),
      })),
    asked
  );

function breakpointsOf(design: Design, asked: Asked): Part<BreakpointItem> {
  const { viewport, container } = siteBreakpoints(design);
  const told = (of: "viewport" | "container") =>
    (of === "viewport" ? viewport : container).map(
      ({ id, label, maxWidth }) => ({
        id,
        name: label,
        of,
        ...(maxWidth === undefined ? {} : { maxWidth }),
      })
    );
  return some([...told("viewport"), ...told("container")], asked);
}

const languagesOf = (def: Definition, asked: Asked): Part<LanguageItem> =>
  some(
    def
      .requireInstalled()
      .locales()
      .map(id => ({
        id,
        isDefault: id === def.state.site?.defaultLanguage,
      })),
    asked
  );

/** The collections the person may read, each asked for as them. */
async function collectionsOf(
  context: RunContext,
  def: Definition,
  { most, after }: Asked
): Promise<Part<NamedItem>> {
  const slugs = [...((await def.requireInstalled().collectionSlugs()) ?? [])]
    .filter(slug => !slug.startsWith(ITS_OWN))
    .sort();
  const items: NamedItem[] = [];
  for (const slug of slugs) {
    if (after !== undefined && slug <= after) continue;
    const described = await contentOf(context).fields.describe({
      collection: slug,
    });
    if (described.kind !== "described") continue;
    // One more than is shown is enough to say that more follow.
    if (items.length === most) return { items, more: true };
    items.push({ id: slug, name: described.source.label ?? slug });
  }
  return { items, more: false };
}

/** The published Layouts the person may read, and which of them pages use unless they say. */
async function layoutsOf(
  context: RunContext,
  def: Definition,
  { most, after }: Asked
): Promise<Part<LayoutItem>> {
  const layouts = slugsOf(def).layouts;
  let found: { readonly items: readonly unknown[] };
  try {
    found = await contentOf(context).find({
      collection: layouts,
      status: "published",
      sort: "id",
      // One more than is shown, to know whether more follow.
      limit: most + 1,
      depth: 0,
      select: { id: true, title: true },
      ...(after === undefined
        ? {}
        : { where: { id: { greater_than: after } } }),
    });
  } catch (error) {
    if (!isNotTheirs(error)) throw error;
    return {
      items: [],
      more: false,
      note: "You may not read this site's Layouts, so none is listed.",
    };
  }
  const settings = def.state.defaultLayoutSetup;
  const isDefault =
    settings === null
      ? null
      : (await readLayoutSettings(await getCachedNextly(), settings.slugs))
          .defaultLayout;
  const items = found.items.slice(0, most).flatMap(row => {
    const { id, title } = row as Record<string, unknown>;
    const of = typeof id === "number" ? String(id) : textIn(id);
    return of === undefined
      ? []
      : [{ id: of, name: textIn(title) ?? of, isDefault: of === isDefault }];
  });
  return { items, more: found.items.length > most };
}

/** What the site offers its pages, every part or the one asked for. */
export async function siteContext(
  context: RunContext,
  def: Definition,
  { part, after }: SiteContextInput
): Promise<SiteContextOutput> {
  const asked: Asked = {
    most: part === undefined ? FEW : MANY,
    after: part === undefined ? undefined : after,
  };
  const wants = (each: ContextPart) => part === undefined || part === each;
  const design =
    wants("tokens") || wants("styles") || wants("breakpoints")
      ? await designOf(def)
      : undefined;
  return {
    ...(design !== undefined && wants("tokens")
      ? { tokens: tokensOf(design, asked) }
      : {}),
    ...(design !== undefined && wants("styles")
      ? { styles: stylesOf(design, asked) }
      : {}),
    ...(design !== undefined && wants("breakpoints")
      ? { breakpoints: breakpointsOf(design, asked) }
      : {}),
    ...(wants("languages") ? { languages: languagesOf(def, asked) } : {}),
    ...(wants("collections")
      ? { collections: await collectionsOf(context, def, asked) }
      : {}),
    ...(wants("layouts")
      ? { layouts: await layoutsOf(context, def, asked) }
      : {}),
  };
}
