/**
 * What the open page uses: the variables, for the Colours tab's "Used on
 * this page", and the shared styles it draws with, for the page's Publish,
 * which offers the design changes waiting on them. Read from the documents
 * the page draws (the editor's, and the header and footer drawn around it,
 * so an edit not yet saved counts at once; or the documents a publish
 * stores), with every component inlined as the canvas draws it (a
 * placement's override or variant included), the shared styles and block
 * looks its blocks wear, the site's own look of each block type it draws,
 * the site's text (which every page takes), and each variable a used
 * variable names through `var()`.
 *
 * Each part is read by the walk the site's usage index records with
 * (`documentTokenUsage`, `classUsageOf`, `variablesAsked`, `variablesUsing`),
 * so the filter and the counts agree on what a use is. Both answers come
 * from one walk of the page (`readPage`), so the variables a page uses are
 * always the ones its shared styles name; and the variables some styles
 * name (`variablesStylesName`, which the page's Publish reads the new
 * variables its styles need from) are read as that walk reads a style's.
 *
 * @module used-on-page
 */
import {
  documentTokenUsage,
  namedClassesRead,
  ownLooksRead,
  selectNodes,
  resolveComponentInstances,
  resolveSiteText,
  starredLookReach,
  siteTextUses,
  styleEnvelopeProperties,
  styleEnvelopeTokens,
  textStylesOf,
  tokenIdentity,
  usableNamedClasses,
  type BlockDocument,
  type ComponentLookup,
  type DocumentLimits,
  type NamedClass,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";

import { classUsageOf } from "../../../class-usage";
import {
  usageKeysOf,
  variablesAsked,
  variablesUsing,
  type VariablesAsked,
} from "../../../token-usage";

/** One document the page draws, with the components it reaches. */
export interface PageDocument {
  readonly document: BlockDocument;
  readonly components: ComponentLookup;
}

/** What one walk of the page's documents finds. */
interface PageReading {
  /** The variables its blocks name, by identity. */
  readonly ids: Set<string>;
  /** The custom properties its blocks read through `var()`. */
  readonly properties: Set<string>;
  /** The shared styles and looks its blocks wear, by id. */
  readonly worn: Set<string>;
  /** The block types it draws. */
  readonly types: Set<string>;
  /** Each block it draws, by its type and the classes it lists. */
  readonly blocks: { readonly type: string; readonly classes: unknown[] }[];
}

/** Walks every document the page draws, once. */
function readPage(
  parts: readonly PageDocument[],
  limits: DocumentLimits,
  classes: readonly NamedClass[]
): PageReading {
  const reading: PageReading = {
    ids: new Set(),
    properties: new Set(),
    worn: new Set(),
    types: new Set(),
    blocks: [],
  };
  for (const part of parts) readPart(part, limits, classes, reading);
  return reading;
}

/**
 * The site's shared styles the page draws with: those its blocks wear, the
 * site's own look of each block type it draws, and each type's ★ look on its
 * blocks wearing none of the type's looks, which no block names either: the
 * blocks the compiler's ★ rule reaches, by the engine's one selection of
 * them (`starredLookReach`), over the classes a compile writes; and the text
 * styles the site's text follows (`siteText`). A worn id the site holds no
 * style for draws nothing, so it is not one.
 */
function stylesDrawn(
  reading: PageReading,
  classes: readonly NamedClass[],
  siteText: SiteTokenSet["siteText"]
): NamedClass[] {
  const written = usableNamedClasses(namedClassesRead(classes));
  return [
    ...classes.filter(style => reading.worn.has(style.id)),
    ...ownLooksRead(classes).filter(
      look => look.blockType !== undefined && reading.types.has(look.blockType)
    ),
    ...starredLookReach(written, reading.blocks)
      .filter(reach => reach.reached.length > 0)
      .map(reach => reach.look),
    ...textStylesFollowed(siteText, classes),
  ];
}

/**
 * The text styles the rows of the site's text follow: drawn wherever a page
 * has such text, with no block naming them, so every page counts as drawing
 * them, as it counts as using the variables of the rows. Those the compiler
 * writes only (`textStylesOf`), and never for Links, which follow none.
 */
function textStylesFollowed(
  siteText: SiteTokenSet["siteText"],
  classes: readonly NamedClass[]
): NamedClass[] {
  const { link: _link, ...rows } = resolveSiteText(siteText);
  const followed = new Set(Object.values(rows).map(row => row.textStyle));
  return textStylesOf(classes).filter(style => followed.has(style.id));
}

/**
 * The shared styles the page draws with, by id: what the page's Publish
 * compares with the design changes waiting, so a page publishes knowing
 * which of its styles are not live yet. `classes` is the site's styles as
 * the builder draws them, so a style made since the last publish counts;
 * `siteText` is the site's text rows the page goes live under.
 */
export function sharedStylesOnPage(
  parts: readonly PageDocument[],
  limits: DocumentLimits,
  classes: readonly NamedClass[],
  siteText?: SiteTokenSet["siteText"]
): ReadonlySet<string> {
  return new Set(
    stylesDrawn(readPage(parts, limits, classes), classes, siteText).map(
      style => style.id
    )
  );
}

/** The variables the page uses, by identity: "Used on this page". */
export function usedOnPage(
  parts: readonly PageDocument[],
  limits: DocumentLimits,
  tokens: SiteTokenSet | undefined,
  classes: readonly NamedClass[] = []
): ReadonlySet<string> {
  const reading = readPage(parts, limits, classes);
  const { ids, properties } = reading;
  // The variables the shared styles it draws with name.
  addStyleReferences(
    stylesDrawn(reading, classes, tokens?.siteText),
    ids,
    properties
  );
  // The site's text, which every page's body, headings, links, buttons and
  // captions take: a row's reference by identity, or its `var()` by property.
  for (const key of siteTextUses(tokens?.siteText).keys()) {
    (key.startsWith("--") ? properties : ids).add(key);
  }
  return variablesReferenced(ids, properties, tokens);
}

/**
 * The site's variables `styles` name, by identity: through `$token`, through
 * `var()` of the property a variable is written under, and each variable
 * those name in turn, as "Used on this page" reads the styles a page draws
 * with. What the page's Publish reads the new variables its styles need from.
 */
export function variablesStylesName(
  styles: readonly NamedClass[],
  tokens: SiteTokenSet
): ReadonlySet<string> {
  const ids = new Set<string>();
  const properties = new Set<string>();
  addStyleReferences(styles, ids, properties);
  return variablesReferenced(ids, properties, tokens);
}

/** Adds what each of `styles` references: its `$token` ids and `var()` properties. */
function addStyleReferences(
  styles: readonly NamedClass[],
  ids: Set<string>,
  properties: Set<string>
): void {
  for (const style of styles) {
    styleEnvelopeTokens(style.styles, ids);
    styleEnvelopeProperties(style.styles, properties);
  }
}

/**
 * The site's variables `ids` and `properties` reference, by identity, with
 * each variable those name through `var()` where the site's are known.
 */
function variablesReferenced(
  ids: ReadonlySet<string>,
  properties: ReadonlySet<string>,
  tokens: SiteTokenSet | undefined
): Set<string> {
  const asked = variablesAsked(
    (tokens?.tokens ?? []).map(tokenIdentity),
    tokens?.prefix
  );
  const used = asked.identitiesIn(
    usageKeysOf({ ids: [...ids], properties: [...properties] })
  );
  return tokens === undefined ? used : withNamedVariables(used, tokens, asked);
}

/**
 * What one document references, as the canvas composes it: every component
 * inlined, a placement's override or variant applied, and one placed under a
 * condition expanded too, since a visitor may see it.
 */
function readPart(
  { document, components }: PageDocument,
  limits: DocumentLimits,
  /** The site's styles, so a copy wears the block style the page draws. */
  classes: readonly NamedClass[],
  into: PageReading
): void {
  const rendered = resolveComponentInstances(document, components, {
    limits,
    conditioned: "carry",
    namedClasses: classes,
  }).document;
  const usage = documentTokenUsage(rendered, limits);
  for (const id of usage.ids) into.ids.add(id);
  for (const property of usage.properties) into.properties.add(property);
  for (const id of classUsageOf(rendered, limits).ids) into.worn.add(id);
  for (const { node } of selectNodes(rendered, limits).nodes) {
    into.types.add(node.type);
    into.blocks.push({
      type: node.type,
      classes: Array.isArray(node.classes) ? node.classes : [],
    });
  }
}

/**
 * The variables used, with each variable a used one names through `var()`,
 * and those it names in turn: a shadow on the page uses its colour.
 */
function withNamedVariables(
  used: Set<string>,
  tokens: SiteTokenSet,
  asked: VariablesAsked
): Set<string> {
  const naming = [...variablesUsing(tokens, asked)];
  for (let grew = true; grew; ) {
    grew = false;
    for (const [identity, namers] of naming) {
      if (used.has(identity) || !namers.some(namer => used.has(namer.id))) {
        continue;
      }
      used.add(identity);
      grew = true;
    }
  }
  return used;
}
