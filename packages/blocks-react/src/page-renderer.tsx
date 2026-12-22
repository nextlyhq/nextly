import {
  compileSiteSheet,
  compileSiteTokenSheet,
  DOCUMENT_FORMAT_VERSION,
  isDefaultLook,
  ownLooksRead,
  PAGE_ROOT_CLASS,
  resolveSiteTokens,
  styleIconsKey,
  styleIconsOf,
  type BindingRun,
  type BlockDocument,
  type CustomCssPolicy,
  type NamedClass,
  type DefinitionsById,
  type DocumentLimits,
  type SiteSheetArtifact,
  type SiteSheetInput,
  type SiteTextMap,
  type StyleCompileContext,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";
import type { ReactElement, ReactNode } from "react";

import {
  BlockList,
  type BoundaryBindings,
  type BoundaryConditions,
  type ItemHiddenAs,
} from "./block-boundary";
import {
  createStandaloneContext,
  type BindingIssuesHandler,
  type BlockHostPolicy,
  type PageBindings,
  type PageContext,
  type PageIssue,
} from "./context";
import {
  contextWith,
  pageOutline,
  withOutline,
  type OutlineArea,
  type OutlinePart,
} from "./outline";
import { BlockPlaceholder } from "./placeholder";
import {
  heldConditionsOf,
  pageBindingRun,
  readStagesFor,
  rendersOwnMarkup,
  type DocumentReadStages,
  type PreparedDocument,
} from "./prepare-document";
import { registeredBlocks, type BlockResolver } from "./resolver";
import { withScrollingMarked } from "./scrolling-blocks";
import {
  blockPartsFor,
  drawlessTestFor,
  effectiveCompile,
  gatedEntriesCoverRemovedNodes,
  gatedMapCoversPrunedNodes,
  hasDuplicateNodeIds,
  migrationChangedWhatDraws,
  itemDecidedRules,
  readableGatedRules,
  resolvePageStyles,
  styleTextForInjection,
  UNIDENTIFIED_FETCH_POLICY,
  type PageStyles,
} from "./styles";
import { pruneNodes, type EntryJudgement } from "./visibility";

export interface PageRendererProps {
  /** The stored document to render. */
  document: BlockDocument;
  /**
   * What every block render receives. Defaults to a context wired to nothing,
   * which is what makes a document renderable with no CMS present.
   */
  context?: PageContext;
  /**
   * Where block definitions come from. Defaults to this bundle's registry,
   * which the admin's editor fills in the browser. A server holds a registry
   * per site and fills none here, so a server render passes its site's
   * blocks (the Next.js routes do).
   */
  blocks?: BlockResolver;
  /**
   * The component definitions this page may inline, at the posture the caller
   * chose — drafts for the editor, published for a served page.
   *
   * Passed through to the shared pipeline rather than resolved here, so this
   * renderer and every other reader of the same document compose it the same
   * way. Absent, an instance renders the marker that says its component could
   * not be loaded, which is the honest answer for a reader that did not fetch
   * one.
   */
  definitions?: DefinitionsById;
  /**
   * The stylesheet compiled when the document was saved, with the class each
   * node was assigned. Supplying it is the normal path.
   */
  styles?: PageStyles;
  /**
   * Compile the stylesheet during this render instead, for a consumer with no
   * write path. Ignored when `styles` is supplied.
   */
  styleContext?: StyleCompileContext;
  /**
   * The host's checker for custom CSS, for a render whose compile context the
   * site's styles supply rather than `styleContext`. Joined to whichever
   * context the render compiles with; a `styleContext` stating its own wins.
   * Absent, and with none on the context, the page draws no custom CSS.
   *
   * @experimental
   */
  customCss?: CustomCssPolicy;
  /**
   * The site's design tokens, fonts and named classes, compiled into the sheet
   * every page shares and emitted BEFORE the page's own.
   *
   * **Order is the cascade and is not negotiable.** `compileSiteSheet` emits
   * font faces, then tokens, then block-type defaults, then named classes; the
   * page sheet is appended after, which is what lets a node's own value beat a
   * class and a class beat a block default. Emitting these in the other order
   * would invert every one of those.
   *
   * **Its tokens LAYER over the defaults rather than replacing them**, through
   * `resolveSiteTokens`. A site that supplied one brand colour and thereby lost
   * `content.width` and `space.4` would break every block reading those, and
   * break it silently: an unresolved custom property invalidates the
   * declaration rather than reporting anything.
   *
   * **Omitting it still emits the DEFAULT token set.** This was opt-in when the
   * prop was introduced, on the argument that a standalone consumer owns its own
   * `<head>`. That argument does not survive contact with what the asymmetry
   * cost: a block could not reference a token at all, because a default reading
   * `color.surface` would resolve on a Nextly route and silently resolve to
   * nothing here. So `core/card` shipped with no background and no border, and
   * `badge` was unbuildable — and the pressure that produced six blocks reaching
   * for the admin `--nx-*` namespace stayed exactly where it was.
   *
   * What a host receives unasked is a block of `--site-*` custom-property
   * DEFINITIONS. They are additive and namespaced, and the engine reserves that
   * prefix — `safeTokenPrefix` refuses `--nx-` and `--tw-` precisely so a site
   * cannot restyle surfaces it does not own — so they cannot collide with a
   * host's own variables. A host that wants its own set supplies one; a host
   * that wants NONE passes `siteStyles={false}` — an explicit refusal rather
   * than an empty token list, because `resolveSiteTokens` LAYERS, so an empty
   * override means "no overrides" and still yields every default. A test found
   * that: the opt-out did not exist until it was given its own value.
   *
   * A sheet needs a breakpoint set to compile the block-default tier under, and
   * it is taken from the RECONCILED compile context rather than from
   * `styleContext` alone — a consumer rendering a stored artifact supplies no
   * context of its own and would otherwise get no sheet, which is the ordinary
   * production path.
   */
  siteStyles?: SiteSheetInput | false;
  /**
   * Where the site's font faces are served as a stylesheet of their own,
   * from the name of their bytes (`SiteSheetArtifact.fonts.contentHash`).
   * Given, the page links that stylesheet (`<link rel="stylesheet">`,
   * hoisted into the head once per page) and the site sheet drawn inline
   * carries no `@font-face`. Absent, the font faces stay in the inline
   * sheet, as before.
   *
   * @experimental
   */
  fontsStylesheet?: (contentHash: string) => string;
  /**
   * Shown in place of an asynchronous block until its output arrives.
   *
   * Given, each asynchronous block streams in a Suspense boundary of its own.
   * Absent, as on a published page, each is drawn in place and the page waits
   * for it, so the HTML holds every block for a visitor without JavaScript:
   * React sends a boundary's content in a hidden part that only its script
   * reveals. An editor surface (`nodeAttribute`, `keepAsyncOutputs`) always
   * streams.
   */
  blockFallback?: ReactNode;
  /**
   * The caps this site holds its documents to, used while repairing the stored
   * shape. A site that raised `maxNodes` for long pages validates and compiles
   * against that number, so repairing against the default would truncate
   * content that is legitimately there. Falls back to the compile context's
   * limits, then to the engine defaults.
   */
  limits?: DocumentLimits;
  /**
   * Site-operator decisions the blocks enforce. See {@link BlockHostPolicy}.
   *
   * THE ONLY place a policy is configured. It is not read from `context`, which
   * carries no such field: the policy is the renderer's and reaches each block
   * as a render argument, so the host's context object is passed through
   * untouched rather than copied to carry it.
   *
   * Omitted means the host configured nothing. What that GRANTS differs per
   * field and is documented on each: `trustedFrameOrigins` defaults closed and
   * grants nothing, while `remotePatterns` defaults open and asks nothing, so
   * omitting this does not deny remote fetches.
   */
  hostPolicy?: BlockHostPolicy;
  /**
   * Emit `data-nx-node="<node id>"` on each block's root element.
   *
   * OFF by default: a published page should not carry editor concerns. An editor
   * turns it on to get a stable address per node — and it is the ONLY per-node
   * hook that reaches the DOM independently of styling, because a node with no
   * compiled styles receives only the block-TYPE class.
   */
  nodeAttribute?: boolean;
  /**
   * Keep each async block's output between draws, as the editor's canvas does
   * for its page, so drawing again does not run the block again and blink it
   * out while the new output settles.
   *
   * On wherever `nodeAttribute` is. This turns it on for an editor surface that
   * draws without node addresses: a Layout's header and footer around the
   * canvas, a page's small preview. The outputs are kept per `context`, so the
   * surface hands the same context to each draw. Never on a published page,
   * which is rendered per request: an output kept across requests would serve
   * one request's data to the next.
   */
  keepAsyncOutputs?: boolean;
  /**
   * What the page's bindings read, already read with the public's access.
   *
   * Absent, no binding is filled and every bound prop shows its own value,
   * which is what an editor drawing a document without its data wants. Given,
   * each binding is checked and filled before blocks render, from these
   * sources only: never from `context.entry`, which a route may have read with
   * more access than a visitor has.
   *
   * @experimental
   */
  bindings?: PageBindings;
  /**
   * Told about each binding this render could not use as stored. A throw from
   * it is contained.
   *
   * @experimental
   */
  onBindingIssues?: BindingIssuesHandler;
  /**
   * The document as this package's route already prepared it, so a page is
   * prepared once per render. Used only when it is one the package made, for
   * this document object under these blocks, definitions and caps; anything
   * else, a hand-built or copied value included, is ignored and the whole
   * pipeline runs.
   *
   * @internal Set by this package's route.
   * @experimental
   */
  prepared?: PreparedDocument;
  /**
   * What to draw in place of a block a list's item hides, for an editor
   * showing where such blocks sit: the node it returns is drawn in the
   * block's place, and nothing is drawn when it returns nothing.
   *
   * Absent, a block an item hides is not drawn, as on every published page.
   * It is never called for a block the item shows, nor outside a list.
   *
   * @experimental
   */
  itemHiddenAs?: ItemHiddenAs;
  /**
   * Judge the page's conditions for an entry as an editor shows the page to a
   * visitor reading it: every block, a placed component's own among them,
   * judged as the page's route judges it, one they hide drawn as the node the
   * judgement gives. Absent, as on every published page, nothing changes.
   *
   * @experimental
   */
  entryJudged?: EntryJudgement;
}

/**
 * A report of binding problems that tells its handler about each one once,
 * however many list items meet it, and never lets the handler fail the page.
 */
function bindingIssueReport(
  handler: BindingIssuesHandler | undefined
): (issues: readonly PageIssue[]) => void {
  const seen = new Set<string>();
  return issues => {
    if (handler === undefined) return;
    const fresh = issues.filter(issue => {
      // A binding is placed by its prop, a condition by where it is stored.
      const at = "prop" in issue ? issue.prop : issue.path;
      const key = `${issue.nodeId}\u0000${at}\u0000${issue.code}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (fresh.length === 0) return;
    try {
      handler(fresh);
    } catch {
      // A report is the host's code; a failing one costs the report, not the page.
    }
  };
}

/**
 * Drop the subtrees the renderer replaces with a placeholder, over the slots the
 * BOUNDARY renders.
 *
 * Deliberately NOT `prepare-document`'s pass of the same name, which walks only
 * the slots a definition declares. That is right for the document a reader is
 * handed: an undeclared slot is not on the page, and compiling its descendants'
 * rules would publish markup nobody receives. It is wrong here, because
 * `renderSlot(name: string)` lets a block render a stored slot its definition
 * never declared — and those children DO reach the page, so a style input that
 * dropped them would withhold rules for markup that is rendered.
 *
 * Two questions, two passes. `pruneNodes` is the shared walk, so their identity
 * behaviour cannot diverge even though what they keep does.
 *
 * Exported to the package rather than kept local because it is half the answer
 * to "which tree does this page's sheet describe", and the editor's cascade read
 * has to ask that same question. Rebuilding it there from `rendersOwnMarkup`
 * would be a second implementation of one pass, which is the drift this file
 * already argues against. Not on the public entry: it is an internal derivation,
 * not a surface a host composes with.
 */
export function pruneRenderedPlaceholders(
  document: BlockDocument,
  resolver: BlockResolver
): BlockDocument {
  return pruneNodes(document, node => rendersOwnMarkup(node, resolver));
}

/**
 * Which side of the render each site-level input belongs to.
 *
 * A `SiteSheetInput` field is read by both compiles or by the sheet alone. When
 * both read it, one render must resolve it once or the two disagree invisibly,
 * each internally consistent and neither reporting anything.
 *
 * - `breakpoints` decides which at-rules every tier is emitted under, and is
 *   required on the compile context. A set that reached only the sheet puts the
 *   block-default and class tiers under at-rules the page's own values never
 *   use, and drops any value stored under an id the other set omits.
 * - `classes` is reconciled onto the PAGE context only. The sheet always writes
 *   the site's library; the page compile attributes from the context's list
 *   when it states one, because a context stating its own defers ATTRIBUTION
 *   while the rules stay in the sheet. Resolving it back onto the sheet drops
 *   the library whenever a context defers.
 * - `blockBases` is the same shape one level along: the sheet emits the
 *   `.nx-bt-*` rules and the page compile decides which of them a node
 *   inherits, and the page sheet is appended after the shared one.
 * - `tokenPrefix` separates declaration from reference. The sheet DECLARES the
 *   custom properties and the page compile REFERENCES them, so a prefix that
 *   reaches only one leaves every reference pointing at a property nothing
 *   declared — and an unresolved custom property invalidates the declaration
 *   rather than reporting.
 * - `mayFetchUrl` is reconciled a level up, in `effectiveCompile`, which derives
 *   one predicate and hands the same object to both. It has its own role rather
 *   than sharing one, so nothing here promises a reconciliation that happens
 *   elsewhere — but the context handed to that reconciler has to CARRY the
 *   site's predicate, or the reconciliation is over a value it never saw.
 * - `fonts` and `tokens` are the sheet's alone: it emits `@font-face` and the
 *   token blocks, and the page compile emits neither and reads neither.
 *   `fontsLinked` too: it decides only whether the sheet carries its font
 *   faces or leaves them to the linked stylesheet (`fontsStylesheet`).
 */
interface SiteInputRoles {
  breakpoints: "reconciled-here";
  classes: "reconciled-here";
  blockBases: "reconciled-here";
  tokenPrefix: "reconciled-here";
  previewContainer: "reconciled-here";
  previewStates: "reconciled-here";
  mayFetchUrl: "reconciled-elsewhere";
  fonts: "sheet-only";
  fontsLinked: "sheet-only";
  tokens: "sheet-only";
}

/**
 * The inputs the resolver below must produce, taken from the table itself.
 *
 * Indexed by every `SiteSheetInput` key rather than by the table's own keys,
 * which is what makes the table exhaustive: a field added there and not
 * classified here cannot index `SiteInputRoles` and the type fails to compile.
 * Purely a type, so nothing exists at runtime to be unused.
 */
type ReconciledHere = {
  [K in keyof Required<SiteSheetInput>]: SiteInputRoles[K] extends "reconciled-here"
    ? K
    : never;
}[keyof Required<SiteSheetInput>];

/** The name an input takes on the compile context, where it differs. */
type ContextKey<K> = K extends "classes" ? "namedClasses" : K;

/**
 * What `sharedStyleInputs` must return: every reconciled-here key, present.
 *
 * Required rather than optional on purpose. An optional key can be left out
 * silently, which is exactly the gap this table is meant to close — a field
 * classified as reconciled here and then never reconciled.
 */
type ResolvedShared = {
  [K in ReconciledHere as ContextKey<K>]:
    | NonNullable<Required<SiteSheetInput>[K]>
    | undefined;
} & {
  /**
   * The site's text, which the sheet's token set carries and the page compile
   * reads: its element tier and the blocks drawing a button or a caption are
   * compiled from it. Reconciled here although `tokens` is the sheet's,
   * because only this one part of the set is read by both compiles.
   */
  siteText: SiteTextMap | undefined;
};

/**
 * What {@link sharedStyleInputs} RETURNS: the same inputs as a context patch,
 * with unstated keys absent rather than present and undefined.
 *
 * Each value may be `null`, and that is not a nicety. `firstStated` skips only
 * `undefined`, so a stored `null` is KEPT and means something: a site stating a
 * null breakpoint set defines no viewport tiers, and that answer outranks a
 * route context which has some — `canvas.test.tsx` pins it, because reading it
 * as absent turns preview on for a canvas left on the unconditional tier.
 * Published without the null, a consumer is told to check only for `undefined`
 * and dereferences a value the renderer explicitly supports.
 *
 * Stated separately from {@link ResolvedShared} rather than by widening it,
 * because the two answer different questions. This one describes what the
 * reconciler RETURNS, nulls included; that one describes what may be spread
 * into a compile context, whose slots are declared as values. Everything
 * between them is {@link withoutStatedNulls}, which is where a stated null
 * stops being a value and becomes an absence.
 *
 * Named distinctly from the cache stamp's input projection in
 * `shared-style-inputs.ts`, which is a different type for a different job and
 * requires `breakpoints`. Under one name a caller writing
 * `const value: Inputs = sharedStyleInputs(undefined, undefined)` does not
 * compile, because the reconciler may legally resolve nothing — a published
 * type unusable with the function published beside it.
 */
export type ReconciledStyleInputs = Partial<{
  [K in keyof ResolvedShared]: ResolvedShared[K] | null;
}>;

/**
 * The reconciled inputs with every stated NULL dropped.
 *
 * `firstStated` keeps a stored `null` because it OUTRANKS a lower tier — a site
 * stating null for a field is saying it has none, and that has to beat a route
 * context which has some. That is a fact about the reconciliation, and it is
 * settled by the time these reach a compile: what the compiler needs is the
 * value, and "the site has none" is the absent key.
 *
 * A compile context declares these slots as values rather than nullable ones,
 * so a null spread into one was a lie no type was catching. Dropping the key
 * states the same thing in the shape the compiler declares.
 *
 * `breakpoints` is excluded and handled by {@link statedBreakpoints}, because
 * absent means something different for it: a missing set falls through to
 * whatever the route context carries, which is exactly what a stated null
 * exists to override. Its "none" is an empty set rather than an absence.
 */
/**
 * The reconciled inputs as a compile patch: every stated NULL turned into an
 * absence, and every key present.
 *
 * `firstStated` keeps a stored `null` because it OUTRANKS a lower tier — a site
 * stating null for a field is saying it has none, and that has to beat a route
 * context which has some. That contest is over by the time these reach a
 * compile; what is left is a value, and "the site has none" is `undefined`.
 *
 * EVERY key is returned, set to `undefined` where nothing was stated. That is
 * what makes the override work: this is spread OVER a route context, and an
 * absent key would leave the route's own value standing — so a site's null
 * would silently fail to override the very value it was stated to beat.
 *
 * And it is what makes the exhaustiveness real. The return type is not
 * `Partial`, so omitting a key does not compile: a field added to the
 * reconciliation and forgotten here fails the build rather than disappearing
 * from every compile. A `Partial` return accepts any subset, which is a promise
 * this function cannot keep.
 *
 * `breakpoints` is excluded and handled by {@link statedBreakpoints}, because
 * absent means something different for it: a compile context declares it as a
 * set rather than an optional, so `undefined` is not a legal value there. Its
 * "none" is an empty set.
 */
export function withoutStatedNulls(
  shared: ReconciledStyleInputs
): Omit<ResolvedShared, "breakpoints"> {
  return {
    namedClasses: shared.namedClasses ?? undefined,
    blockBases: shared.blockBases ?? undefined,
    tokenPrefix: shared.tokenPrefix ?? undefined,
    previewContainer: shared.previewContainer ?? undefined,
    previewStates: shared.previewStates ?? undefined,
    siteText: shared.siteText ?? undefined,
  };
}

/**
 * A stated set, or the empty one a stated NULL means.
 *
 * `firstStated` keeps a stored `null`, and it is an answer rather than an
 * absence: the site defines no viewport tiers, and that outranks a route
 * context which has some. A compile context declares `breakpoints` as a set,
 * so the null cannot be handed on as it stands — an empty set is the same
 * statement in the shape the compiler declares, and yields the same contexts.
 *
 * Normalised at the COMPILE boundary rather than inside the reconciler, which
 * has to go on reporting what was stated: a surface asking which breakpoints a
 * page compiles against needs to tell "the site said none" from "nobody said
 * anything", and an empty set collapses those into one.
 */
export function statedBreakpoints(
  set: BreakpointSet | null | undefined
): BreakpointSet | undefined {
  if (set === undefined) return undefined;
  return set ?? { viewport: [], container: [] };
}

/**
 * Resolve every shared input once, so the compiles cannot disagree.
 *
 * PUBLISHED from the package entry, and it was not always. The reason it was
 * withheld is the reason it is now out: a third compile exists — the editor
 * asks for the cascade behind the page so its inspector can say where a value
 * came from — and a context assembled independently there carries no named
 * classes, so a value from `.card` reports as coming from nowhere. Withholding
 * this left that assembly as the only option; publishing it makes asking the
 * cheaper one.
 *
 * The defect this exists to prevent is not a wrong precedence — it is two
 * computations of one question. Each field therefore keeps the precedence it
 * already had, and only the number of places that decide changes:
 *
 * - `breakpoints` and `blockBases` take the site's when it has one. The site
 *   tier is the stored one, and stored overrides code, which is the layering
 *   every global-styles system uses.
 * - `namedClasses` lets a context that states its own outrank the site's, the
 *   rule this render already applied. This one is applied to the PAGE context
 *   only: the sheet keeps emitting the site's library, because deferring means
 *   deferring attribution, not losing the rules.
 * - `tokenPrefix` follows the sheet, which reads `tokenPrefix` then the token
 *   set's own `prefix`; the context's is the last fallback rather than the
 *   first, because the declaration site is what a reference has to match.
 *
 * Only defined values are returned, so spreading this over a context adds no
 * key the caller did not have.
 */
export function sharedStyleInputs(
  styleContext: StyleCompileContext | undefined,
  site: SiteSheetInput | undefined
): ReconciledStyleInputs {
  // Both tiers normalised once. Every field below would otherwise repeat the
  // same two absence checks, and the resolution is easier to read as a list of
  // precedences than as a list of optional chains.
  const route: Partial<StyleCompileContext> = styleContext ?? {};
  const stored: Partial<SiteSheetInput> = site ?? {};
  return defined({
    breakpoints: firstStated(stored.breakpoints, route.breakpoints),
    namedClasses: withSiteOwnLooks(
      firstStated(route.namedClasses, stored.classes),
      stored.classes
    ),
    blockBases: firstStated(stored.blockBases, route.blockBases),
    tokenPrefix: firstStated(
      stored.tokenPrefix,
      stored.tokens?.prefix,
      route.tokenPrefix
    ),
    // Reconciled from BOTH tiers, like every other shared field. Read from the
    // route alone, a caller stating it on `siteStyles` would have it reach the
    // site sheet through `...siteInput` while the page context compiled node
    // rules published — one render carrying two answers to one breakpoint.
    //
    // The route wins where both state it: which surface is doing the previewing
    // is a fact about this render, while the stored tier describes the site.
    previewContainer: firstStated(
      route.previewContainer,
      stored.previewContainer
    ),
    // The same precedence, for the same reason: whether this surface is
    // previewing an interaction state is a fact about THIS render, while a
    // stored tier describes the site. A site record has no business turning
    // forceable states on for a published page.
    previewStates: firstStated(route.previewStates, stored.previewStates),
    // The site's own text first, as its stored bases are: the rows describe
    // the site, and a route context's map is the fallback for a host that
    // states its text in code rather than on a token set.
    siteText: firstStated(stored.tokens?.siteText, route.siteText),
  });
}

/**
 * The page context's classes with the site's own looks in place of any the
 * context states: a block type's own look edits its base for every page on
 * the site, so it is a fact about the site, as the stored bases are, and a
 * route stating its own classes for attribution must not lose it. An own look
 * is never written as a class, so this changes no class rule, only the bases.
 */
function withSiteOwnLooks(
  classes: StyleCompileContext["namedClasses"],
  site: SiteSheetInput["classes"]
): StyleCompileContext["namedClasses"] {
  if (classes === site || !Array.isArray(classes) || !Array.isArray(site)) {
    return classes;
  }
  const siteOwn = ownLooksRead(site);
  // Unchanged where neither tier holds one, so the stamp keeps its identity.
  if (siteOwn.length === 0 && !classes.some(isDefaultLook)) return classes;
  return [
    ...classes.filter((entry: NamedClass) => !isDefaultLook(entry)),
    ...siteOwn,
  ];
}

/**
 * The context a page's OWN sheet is compiled under, given the route's compile
 * context and the site's style inputs.
 *
 * One derivation, shared by this renderer and by a route drawing several
 * documents on one page (a page and the regions around it). Only one of those
 * documents may emit the site sheet, and the others are rendered with
 * `siteStyles={false}`; handing them THIS context keeps their node rules
 * compiled exactly as they would be beside the sheet, rather than losing the
 * site's breakpoints, classes, block bases and prefix along with it.
 */
export function pageCompileContext(
  styleContext: StyleCompileContext | undefined,
  siteInput: SiteSheetInput | undefined,
  shared: ReconciledStyleInputs = sharedStyleInputs(styleContext, siteInput)
): StyleCompileContext | undefined {
  // Present whenever the render knows this site's breakpoints, whether they came
  // from a compile context or from `siteStyles`. Taking only the context leaves
  // the documented normal path — a route that supplies a stored artifact and the
  // site's styles, and compiles nothing itself — with no identity to compare a
  // stamp against and no inputs to recompile from, so a stored sheet is reused
  // however far the site's classes, prefix or breakpoints have moved since.
  //
  // Breakpoints are the condition because they are the one field a compile
  // cannot proceed without, and because it is already the condition this render
  // uses to decide whether a site sheet can be built at all. A render that knows
  // them can compile both sheets; one that does not can compile neither, and
  // there the stored artifact is all there is.
  const pageBreakpoints = statedBreakpoints(shared.breakpoints);
  if (styleContext !== undefined) {
    return {
      ...styleContext,
      ...withoutStatedNulls(shared),
      // Resolved rather than spread, so the normalised set replaces the null
      // the reconciler may legitimately have stated.
      breakpoints: pageBreakpoints ?? styleContext.breakpoints,
    };
  }
  if (pageBreakpoints === undefined) return undefined;
  return {
    ...withoutStatedNulls(shared),
    breakpoints: pageBreakpoints,
    // The site's own fetch predicate, handed to the reconciler rather than
    // reconciled here. `effectiveCompile` derives ONE predicate and gives it to
    // both compiles — but only from what the context it is passed carries, and
    // a synthesized context that omitted this would leave the site sheet
    // judging a `url(...)` by the site's rules while the page sheet beside it
    // judged the same value by the host's alone. The site sheet is emitted
    // FIRST, so a page sheet cannot retract what it published.
    //
    // It carries no identity — `SiteSheetInput` has no `fetchPolicyId`, because
    // the site artifact is addressed by the hash of its own bytes and needs
    // none. So a page compiled under it is compiled under an ANONYMOUS
    // predicate, and `effectiveCompile` already states what that means: no
    // stored sheet can be judged against a predicate nothing can name, so every
    // one of them is recompiled. That cost is the site opting into its own
    // predicate, and it is the same answer a caller gets for passing one on the
    // style context.
    ...(siteInput?.mayFetchUrl === undefined
      ? {}
      : { mayFetchUrl: siteInput.mayFetchUrl }),
  };
}

/**
 * A compile context with the host's custom CSS checker joined, where the
 * render was handed one and the context states none of its own. A render with
 * no context compiles nothing, so there is nothing to join it to.
 */
function withCustomCss(
  context: StyleCompileContext | undefined,
  customCss: CustomCssPolicy | undefined
): StyleCompileContext | undefined {
  if (context === undefined || customCss === undefined) return context;
  return context.customCss === undefined ? { ...context, customCss } : context;
}

/** The first tier that stated this input, in the precedence its field has. */
function firstStated<T>(...tiers: readonly (T | undefined)[]): T | undefined {
  return tiers.find(tier => tier !== undefined);
}

/**
 * The same object without its unstated keys.
 *
 * Spreading a key whose value is `undefined` is not the same as omitting it:
 * the context would then carry the key, and a reader asking whether it was
 * stated gets the wrong answer.
 */
function defined(value: ResolvedShared): ReconciledStyleInputs {
  return Object.fromEntries(
    Object.entries(value).filter(([, stated]) => stated !== undefined)
  );
}

/**
 * Renders a block document as React.
 *
 * A Server Component, and synchronous: nothing at this level needs to wait, so
 * the page's own shell is not held behind a promise. Individual blocks that ARE
 * asynchronous suspend on their own, and stream in independently.
 *
 * Three things happen here that cannot happen inside a block:
 *
 * 1. **Migration.** Stored nodes carry the schema version they were written
 *    against, and the forgiving pass brings each one up to its block's current
 *    version. Nodes that cannot be upgraded are flagged rather than dropped, so
 *    a document that outran a block's migrations still renders everything else.
 * 2. **Styles.** The stylesheet and the node-to-class map are resolved once for
 *    the whole document, because the class a node gets depends on every other
 *    node's id — two ids can hash alike, and only a pass over all of them sees
 *    it.
 * 3. **The page root.** The compiler anchors every selector at the page root
 *    class, so the element carrying it has to exist or no rule matches
 *    anything.
 */
export function PageRenderer({
  document,
  context,
  blocks,
  definitions,
  styles,
  styleContext,
  customCss,
  siteStyles,
  fontsStylesheet,
  nodeAttribute,
  keepAsyncOutputs,
  blockFallback,
  limits,
  hostPolicy,
  bindings,
  onBindingIssues,
  prepared,
  itemHiddenAs,
  entryJudged,
}: PageRendererProps): ReactElement {
  const resolver = blocks ?? registeredBlocks();
  // Passed through untouched. The policy travels beside the context rather than
  // on it, so a host's own object is never copied — and no copy of it is
  // faithful, since a class-based context loses prototype methods to a spread
  // and native private fields to any clone at all.
  const pageContext = context ?? createStandaloneContext();

  // Migrated against the SAME resolver that will render, so the versions nodes
  // are upgraded to are the versions the definitions doing the rendering
  // expect. Reading migrations from another registry while rendering from a
  // fixture set would produce props no one asked for and no error to explain
  // them.
  // The shape is made sound before anything walks it. The engine's migrator,
  // tree helpers and style compiler all assume a well-formed forest, and this
  // renderer is handed whatever the database returned — a slot holding an
  // object instead of a list would otherwise throw here, in the page component
  // itself, where no per-block boundary can contain it.
  // A document written by a newer formatter is refused rather than read. The
  // envelope itself may mean something different, so migrating and rendering
  // whatever sits under `nodes` shows content that was never authored this way
  // — worse than showing nothing, because nothing announces itself.
  // The ENVELOPE is database input too, and it is read before any of the
  // repair passes that make its contents safe. A corrupt JSON column holding
  // `null` throws on the first property access below, in the page component
  // itself, where no block boundary exists to contain it. (A primitive does
  // not throw — it just reads `undefined` — but it is no more renderable, so
  // both are refused the same way.)
  if (
    typeof document !== "object" ||
    document === null ||
    Array.isArray(document)
  ) {
    return (
      <div className={PAGE_ROOT_CLASS}>
        <BlockPlaceholder reason="unsupported-format" type="document" />
      </div>
    );
  }

  if (document.formatVersion !== DOCUMENT_FORMAT_VERSION) {
    return (
      <div className={PAGE_ROOT_CLASS}>
        <BlockPlaceholder
          reason="unsupported-format"
          type={`formatVersion ${String(document.formatVersion)}`}
        />
      </div>
    );
  }

  // The shared pipeline, reporting every state it passed through. The passes and
  // their order live in one place now; what stays here is the artifact question
  // this file alone can answer — whether a stored stylesheet still describes the
  // tree that renders — which reads those states rather than recomputing them.
  // One pass for the whole render, shared by the page's bindings and every
  // list item's, so each formatter is built once.
  // Every site-level input BOTH compiles read, resolved once. See
  // `sharedStyleInputs` for why one resolution rather than one per consumer.
  // Before the read: a component copy wears the block style its style
  // property names from the same styles the page is compiled with.
  const siteInput = siteStyles === false ? undefined : siteStyles;
  const shared = sharedStyleInputs(styleContext, siteInput);
  const tokenPrefix = shared.tokenPrefix ?? undefined;
  const blockPolicy = tokenPrefix ? { ...hostPolicy, tokenPrefix } : hostPolicy;
  const { bindingRun, stages } = rendererReading(
    {
      document,
      blocks,
      definitions,
      limits,
      styleContext,
      bindings,
      prepared,
      itemHiddenAs,
      entryJudged,
      namedClasses: shared.namedClasses ?? undefined,
    },
    pageContext,
    resolver
  );
  // `null` here means only an unreadable ENVELOPE, which the two guards above
  // already answered. Kept because unreachability is a property of the current
  // call graph rather than of the code, and this guard costs a comparison over a
  // value already in hand.
  if (stages === null) {
    return (
      <div className={PAGE_ROOT_CLASS}>
        <BlockPlaceholder reason="unsupported-format" type="document" />
      </div>
    );
  }
  const {
    sanitized,
    resolved,
    migrated: doc,
    gated: pruned,
    deduped: visible,
    bound,
  } = stages;

  // What the boundary needs to hand blocks their bound values and to fill the
  // list items' bindings, with the page's own problems reported first.
  const report = bindingIssueReport(onBindingIssues);
  report(stages.bindingIssues);
  const boundaryBindings: BoundaryBindings | undefined =
    bindingRun === undefined
      ? undefined
      : {
          run: bindingRun,
          bound: stages.boundValues,
          report,
        };

  // The scope comes from whichever input supplied the stylesheet, never from a
  // separate prop. Two inputs would have to agree, and when they did not the
  // root would carry a class the selectors never mention, so every compiled rule
  // would match nothing while both inputs looked correct on their own. Gating
  // runs before styles are resolved, so the stylesheet and the markup are
  // compiled from the same document.

  // Whether the tree that renders is the tree the stored stylesheet was
  // compiled from. Each pass returns its input unchanged when it had nothing to
  // do, so identity is the signal — and gating is only one of three ways the
  // answer can be no. Shape repair drops nodes whose identity fields are
  // unreadable, and address repair drops a repeat and strips a duplicated
  // `cssId`; in every case the stored sheet still carries rules for something
  // that is no longer on the page, and with duplicate node ids those rules
  // target the class the SURVIVING node now wears. So the sheet is recompiled
  // where it can be and withheld where it cannot, for any of the three.
  //
  // A knowable placeholder counts as a fourth. Such a node emits only a hidden
  // marker, so a stored sheet compiled for the markup it WOULD have rendered
  // ships rules for content that is not on the page, including whatever those
  // rules reference. Identity alone misses it: the node is skipped by the
  // predicate above, so when nothing else collided the tree comes back
  // unchanged and the stale sheet would be trusted. Skipping the reservation
  // and then trusting the sheet is worse than either on its own, because the
  // colliding case previously repaired the tree and therefore recompiled.
  // Gating is the one repair cause a stored artifact can answer on its own: an
  // artifact carrying `gated` holds each conditioned node's rules separately, so
  // the reader appends the survivors instead of recompiling the whole sheet or
  // withholding it. A MISSING map is not the same as an empty one — it means the
  // sheet was compiled before the split existed and knows nothing about gating —
  // so only a READABLE map licenses skipping the recompile. Read through the same
  // helper the delivery uses: a malformed map counting as coverage here while the
  // delivery refuses to read it is how the stale sheet shipped.
  //
  // Duplicate ids in the STORED document disqualify it, even when pruning makes
  // them disappear. The compiler writes no node-local rules at all for an id more
  // than one node carries, since they cannot be styled apart; if one of the pair
  // was the gated one, pruning removes it and the collision is gone from the tree
  // that renders — `visible === pruned`, nothing to repair — while the stored
  // sheet is still missing the SURVIVOR's rules. The pre-prune document is the
  // only place that evidence still exists.
  const gatedRules = readableGatedRules(styles);
  const gatingCoveredByArtifact =
    pruned !== doc &&
    gatedRules !== undefined &&
    gatedMapCoversPrunedNodes(doc, pruned, gatedRules) &&
    !hasDuplicateNodeIds(doc);

  // A node whose block declares it draws nothing is dropped from the style input
  // for the same reason a gated one is: every rule compiled for the markup it
  // would have drawn matches nothing and ships anyway, publishing whatever those
  // rules named. It is dropped only where doing so does not cost the page its
  // stylesheet, which is the whole difference between this and the passes above.
  //
  // It costs nothing exactly when the artifact already holds those rules per
  // node, as it does for a gated one: the compiler is told which nodes draw
  // nothing through the same rule used here, so a sheet compiled since carries an
  // entry for each of them and the reader appends only survivors.
  //
  // Nothing is dropped on a render that COMPILES, and nothing needs to be. The
  // compiler holds a drawless node's rules back at the source, into `gated`
  // rather than into `css`, so a sheet built on this render never contained them
  // — pruning the tree first would change which rules exist, not which ship, and
  // would cost an identity comparison the repair decision reads.
  //
  // What is left is the ordinary published page with a sheet stored before any of
  // this existed, and there the node STAYS: its unused rules ship, as they always
  // have. That is the deliberate direction. An image waiting for its picture is
  // an authoring state, not a failure, and blanking every rule on the page over
  // it would be a far larger regression than the bytes it saves. Republishing the
  // page compiles the entries and the drop starts working, with nothing to
  // invalidate by hand.
  // Asked through the SAME derivation `resolvePageStyles` will use, so what is
  // pruned here and what the compiler gated cannot describe different nodes.
  // Only walked when a gated map could cover the drop. Without one the answer is
  // fixed — the node stays — so asking every block would run each plugin's
  // `rendersNothing` over the whole tree to reach a conclusion already known.
  // That is the standalone compile path, where the compiler holds those rules
  // back at the source and nothing here needs to.
  //
  // Asked of the BOUND tree, because whether a block draws is a question about
  // the props it renders with: an image waiting for its picture that a binding
  // fills draws, and its rules must ship.
  const drawsNothing = drawlessTestFor(resolver);
  const drawlessDropped =
    gatedRules === undefined
      ? bound
      : pruneNodes(bound, node => !drawsNothing(node));
  const drawlessCoveredByArtifact =
    drawlessDropped !== bound &&
    gatedRules !== undefined &&
    gatedEntriesCoverRemovedNodes(bound, drawlessDropped, gatedRules) &&
    !hasDuplicateNodeIds(doc);
  const drawlessInput = drawlessCoveredByArtifact ? drawlessDropped : bound;
  // Compiled from a tree with the knowable placeholders removed, while the
  // render keeps them so their placeholders still appear.
  const styleInput = pruneRenderedPlaceholders(drawlessInput, resolver);

  // Whether a knowable placeholder was removed AT ALL, asked of `bound` rather
  // than of what the drawless drop left. The two passes can reject the SAME node
  // — a migration-failed node whose last stored props also make its block declare
  // it draws nothing — and then the drawless drop takes it first, the placeholder
  // pass finds nothing to do, and comparing that pass against its own input reads
  // as "no placeholder was removed". The artifact covers the node's own rules, so
  // the drop is honest; what it cannot cover is the rest of what a placeholder
  // means for the sheet, and that answer must not depend on which pass reached
  // the node first.
  const placeholderDropped = pruneRenderedPlaceholders(bound, resolver);

  // Each pass contributes against the SAME base for the same reason. Folding
  // them into one `styleInput !== bound` would let a covered drawless drop
  // excuse a placeholder removal in the same step, and only a recompile can
  // answer for that one.
  const repairedDocument =
    sanitized !== document ||
    // Composition is a sixth, and the only one that ADDS nodes rather than
    // removing them: a stored sheet names the page's own ids, and an inlined
    // component's are not among them.
    //
    // Redundant today with the artifact's own unaccounted-node check, for the
    // reason recorded beside the same clause in `read-page.ts` — every node
    // gets a class, so a replaced instance always trips that one first. Kept
    // because the redundancy is a property of class assignment rather than of
    // composition, and inheriting a guarantee from something that never
    // promised it is how one lapses without a failing test.
    resolved !== sanitized ||
    (pruned !== doc && !gatingCoveredByArtifact) ||
    visible !== pruned ||
    // Filling bindings is deliberately NOT among them. It changes props only,
    // never an id, a class or a style, so the stored sheet still describes
    // every node; the two comparisons below are made against the bound tree
    // for that reason, rather than against the tree before it.
    (drawlessInput !== bound && !drawlessCoveredByArtifact) ||
    placeholderDropped !== bound ||
    // Asked through the SAME function the exported read path uses. A migration
    // can turn a node that drew into one that draws nothing, and no comparison
    // above can see it: every pass returns what it was given, because nothing
    // was removed. Answering it here as well is the point — the two paths
    // agreeing is what stops a page rendered through this component keeping
    // rules the exported reader withholds for the same document.
    migrationChangedWhatDraws(stages, resolver, styles);

  // Reconciled through the SAME derivation every entry point that resolves a
  // stored page uses. What a caller supplies is not what a page compiles with:
  // the scope lives on the artifact, the caps come from this prop, and a
  // caller's own fetch predicate needs an identity before a stored sheet can be
  // judged against it.
  const pageStyleContext = withCustomCss(
    pageCompileContext(styleContext, siteInput, shared),
    customCss
  );

  const {
    context: compileContext,
    fetchPolicyId,
    mayFetchUrl,
  } = effectiveCompile({
    styleContext: pageStyleContext,
    styles,
    limits,
    remotePatterns: hostPolicy?.remotePatterns,
  });

  const resolvedStyles = resolvePageStyles(
    styleInput,
    styles,
    compileContext,
    resolver,
    repairedDocument,
    {
      fetchPolicyId,
      ...(mayFetchUrl === undefined ? {} : { mayFetchUrl }),
      // This tree is the one drawn: a conditioned block still in it was kept
      // because its conditions held, so a compile serves its rules.
      drawn: true,
      // The tree the stored artifact describes. This render prunes before it
      // resolves — a gated drop and a drawless drop are both covered by the
      // artifact and licensed to keep it — and both can remove the last node of
      // a type, so anything derived from `styleInput` for the identity would
      // drop that type's defaults and refuse the artifact those passes exist to
      // preserve. This is the only place that still holds the wider tree.
      storedDocument: doc,
    }
  );
  const { css, classes, scope } = resolvedStyles;
  // The rules of each block a list's item decides, served beside the first
  // instance a list draws, so a block no item shows publishes nothing.
  const itemRules = itemDecidedRules(resolvedStyles, styleInput, drawsNothing);
  // Threaded apart from the bindings, so a page drawn with list data and no
  // bindings still decides its items' conditions and serves their rules.
  const boundaryConditions: BoundaryConditions = {
    // The blocks the route kept because their conditions held for the page's
    // entry, drawn where any other conditioned block is not.
    held: heldConditionsOf(prepared),
    report,
    ...(itemHiddenAs === undefined ? {} : { hiddenAs: itemHiddenAs }),
    ...(itemRules.size === 0
      ? {}
      : { itemRules, itemRulesServed: new Set<string>() }),
  };
  const rootClassName = scope ? `${PAGE_ROOT_CLASS} ${scope}` : PAGE_ROOT_CLASS;
  // The blocks draw with the page's outline on their context: the one the
  // host set for a page drawn in parts, else this document's own, read off
  // the tree this render draws (after its bindings, without placeholders).
  // And with the icon each block's styles give it, read from the same
  // reconciled styles the page is compiled with, so a Button draws the icon
  // of the style whose values it shows.
  const blockContext = withStyleIcon(
    blockContextOf(pageContext, scope, mayFetchUrl),
    shared.namedClasses
  );
  const drawnContext =
    pageContext.outline === undefined
      ? withOutline(
          blockContext,
          pageOutline([
            {
              area: "content",
              nodes: stages.prepared.nodes,
              ...breakpointsOf(pageStyleContext),
            },
          ])
        )
      : blockContext;

  // Tokens LAYERED over the defaults, never replacing them: a site supplying
  // one brand colour must not thereby lose `content.width` and `space.4`, and
  // losing them is silent because an unresolved custom property invalidates the
  // declaration rather than reporting anything. `resolveSiteTokens` is the one
  // answer to "what tokens does this site have" — asked here and by anything
  // that edits them, so the two cannot drift.
  //
  // Resolved even when the host names no tokens of its own, which is what makes
  // the default set reach a page at all. Until this existed nothing called
  // `compileSiteSheet`, so `defaultSiteTokens()` was a default nobody applied
  // and every `{ $token }` compiled to a `var()` with nothing behind it.
  // Derived ONCE, and from the RECONCILED context rather than from the caller's
  // `styleContext`: a consumer rendering a stored artifact supplies no context
  // of its own, and taking the raw prop would leave the ordinary production path
  // with no sheet. Two answers to "what are this site's breakpoints" is also how
  // the shared sheet and the page sheet come to disagree about which at-rules a
  // tier is emitted under, invisibly, since each sheet is consistent on its own.
  const siteBreakpoints =
    siteStyles === false ? undefined : statedBreakpoints(shared.breakpoints);
  // The input both compilers below are given, assembled ONCE. Breakpoints are
  // the only member either of them disagrees about, so stating the rest twice
  // is how the two paths would come to answer differently about a prefix or a
  // fetch predicate while each stayed self-consistent.
  const siteSheetInput = {
    ...siteInput,
    // Left to the linked stylesheet where the page links one.
    ...(fontsStylesheet === undefined ? {} : { fontsLinked: true }),
    // The RESOLVED values, the same objects the page context above was
    // given. Spreading `siteInput` alone would leave each consumer
    // computing its own answer, which is the defect this closes.
    ...(shared.blockBases == null ? {} : { blockBases: shared.blockBases }),
    ...(shared.tokenPrefix == null ? {} : { tokenPrefix: shared.tokenPrefix }),
    tokens: resolveSiteTokens(siteInput?.tokens),
    // The SAME predicate the page sheet is compiled with, taken from the
    // one place it is derived rather than derived again here. The class
    // and block-default tiers are emitted verbatim into every page, so
    // without this a stored class could name a host the node styles
    // beside it are refused for — and this sheet is emitted first, where
    // a later omission cannot retract it. A caller who put a predicate on
    // `siteStyles` keeps it, matching how `effectiveCompile` treats one
    // on the style context.
    ...(mayFetchUrl === undefined || siteInput?.mayFetchUrl !== undefined
      ? {}
      : { mayFetchUrl }),
    // The RESOLVED preview option, from the same reconciliation the page
    // context above was given. A shared tier compiled for the published
    // page beneath node styles compiled for a preview surface puts two
    // answers to one breakpoint in one document.
    // Carried into the SITE sheet as well as the page compile. A named
    // class and a block-type default are emitted here, so an editor that
    // asked only the page compile for forceable states gets a selected
    // block whose hover appearance comes from a class showing nothing.
    // ALWAYS written, rather than only when it is true. `siteInput` is
    // spread above and can carry a preview flag of its own, so a
    // conditional override is silently one-directional: a route turning
    // the option OFF resolves correctly here and then loses to the value
    // already in the spread, leaving the page sheet on published
    // selectors while the class and block-default tiers use preview ones.
    // Route-wins precedence has to be able to win downwards too.
    previewStates: shared.previewStates === true,
    ...(shared.previewContainer == null
      ? {}
      : { previewContainer: shared.previewContainer }),
  };

  // A sheet by DEFAULT. Without one a block cannot reference a token at all —
  // a default reading `color.surface` would resolve on a route and resolve to
  // nothing here — which is why `core/card` shipped with no background.
  //
  // THREE outcomes, not two, because `siteBreakpoints` is undefined for two
  // unrelated reasons and they want opposite answers. `siteStyles === false` is
  // a caller declining the sheet, and a token tier emitted anyway would override
  // the declining host's own custom properties. Breakpoints merely not stated is
  // a caller who said nothing, and there the token tier is the half that must
  // still arrive: a stored artifact carries `var(--site-*)` references whose
  // declarations live nowhere else, and a custom property nothing declares makes
  // its whole declaration invalid at computed-value time — so the property falls
  // to its initial value, which for `border-color` is `currentColor` rather than
  // nothing. Only the block-default and named-class tiers are withheld there,
  // being the two the site's breakpoints decide the at-rules for.
  //
  // Paired with the page CSS rather than emitted beside every render: the token
  // tier exists to resolve `var(--site-*)` in that CSS, so with no page sheet
  // nothing references it, and declaring the custom properties anyway would push
  // `--site-*` onto a host that asked this renderer for markup alone. It is also
  // what stops a stylesheet withheld as untrustworthy from acquiring a companion
  // sheet that the withholding was meant to suppress.
  //
  // Kept by what it is compiled from (`keptSiteSheet`), so drawing the page
  // again for a selection, a hover or an insert does not compile it again.
  const siteSheet =
    siteStyles === false
      ? undefined
      : siteBreakpoints === undefined
        ? css === ""
          ? undefined
          : keptSiteSheet(
              {
                siteInput,
                styleContext,
                fetchPolicyId,
                parts: undefined,
                fontsLinked: fontsStylesheet !== undefined,
              },
              () => compileSiteTokenSheet(siteSheetInput)
            )
        : keptPageSiteSheet(
            {
              siteInput,
              styleContext,
              fetchPolicyId,
              fontsLinked: fontsStylesheet !== undefined,
            },
            { ...siteSheetInput, breakpoints: siteBreakpoints },
            // The parts of the types this page draws, over the composed tree
            // the page sheet reads, so the classes in the shared sheet route a
            // wrapped image's corners to its picture as the page sheet does.
            blockPartsFor(doc, resolver, pageStyleContext?.blockParts)
          );

  const fontsHref =
    fontsStylesheet !== undefined && siteSheet?.fonts?.contentHash
      ? fontsStylesheet(siteSheet.fonts.contentHash)
      : undefined;

  return (
    <div className={rootClassName}>
      {fontsHref !== undefined ? (
        // The font faces' own stylesheet, named by its bytes, before the site
        // sheet whose families it declares. Hoisted into the head and kept to
        // one per page by React, whichever part draws it.
        <link rel="stylesheet" href={fontsHref} precedence="default" />
      ) : null}
      {siteSheet?.css ? (
        // FIRST, because order is the cascade: the site sheet carries font
        // faces, tokens and block-type defaults, and the page's own sheet is
        // appended after so a node's value beats a class and a class beats a
        // block default. Emitted with its content hash, which is what lets a
        // host recognise the same bytes across pages and serve them once.
        <style
          data-nx-site-sheet={siteSheet.contentHash}
          dangerouslySetInnerHTML={{
            __html: styleTextForInjection(siteSheet.css),
          }}
        />
      ) : null}
      {css ? (
        // Injected as raw text rather than as a child, because React escapes a
        // text child and a stylesheet cannot survive that: `&` and `>` are
        // ordinary in selectors and would arrive as entities. What that costs
        // is neutralised in `styleTextForInjection`.
        <style
          dangerouslySetInnerHTML={{ __html: styleTextForInjection(css) }}
        />
      ) : null}
      <BlockList
        nodes={bound.nodes}
        context={drawnContext}
        blocks={resolver}
        classes={withScrollingMarked(classes, bound, shared, resolver)}
        fallback={blockFallback}
        {...(blockPolicy === undefined ? {} : { hostPolicy: blockPolicy })}
        {...(nodeAttribute === undefined ? {} : { nodeAttribute })}
        {...(keepAsyncOutputs === true ? { keepAsyncOutputs } : {})}
        {...(boundaryBindings === undefined
          ? {}
          : { bindings: boundaryBindings })}
        conditions={boundaryConditions}
      />
    </div>
  );
}

/**
 * The context the page's blocks draw with: the page's own, plus, where the page
 * sizes images, the scope its rules are anchored under and the fetch policy
 * its stylesheet was compiled with, so the first block's background copies
 * are written at the page's own anchor and under its own policy
 * (`image-sources`).
 */
function blockContextOf(
  pageContext: PageContext,
  scope: string | undefined,
  mayFetchUrl: ((url: string) => boolean) | undefined
): PageContext {
  if (pageContext.imageCopies === undefined) return pageContext;
  if (!scope && mayFetchUrl === undefined) return pageContext;
  return {
    ...pageContext,
    ...(scope ? { pageScope: scope } : {}),
    ...(mayFetchUrl === undefined ? {} : { pageMayFetchUrl: mayFetchUrl }),
  };
}

/**
 * Each host context's view with the icon its blocks' styles give them, kept
 * while those icons are the same: an editor keeps its async blocks' outputs
 * per context, so a new view on every draw would draw every image again.
 */
const STYLE_ICON_VIEWS = new WeakMap<
  PageContext,
  { readonly key: string; readonly view: PageContext }
>();

/**
 * The context with the icon each block's styles give it, where any style of
 * the site's carries one; the context itself where none does, so a site
 * without style icons draws exactly as before. Added as `withOutline` adds
 * the outline (`contextWith`), so a host's own class instance keeps its
 * methods.
 */
function withStyleIcon(
  context: PageContext,
  library: readonly NamedClass[] | null | undefined
): PageContext {
  const styleIcon = styleIconsOf(library);
  if (styleIcon === undefined) return context;
  const key = styleIconsKey(library);
  const kept = STYLE_ICON_VIEWS.get(context);
  if (kept !== undefined && kept.key === key) return kept.view;
  const view = contextWith(context, "styleIcon", styleIcon);
  STYLE_ICON_VIEWS.set(context, { key, view });
  return view;
}

/** The props a renderer reads its document by. */
type ReadingProps = Pick<
  PageRendererProps,
  | "document"
  | "blocks"
  | "definitions"
  | "limits"
  | "styleContext"
  | "bindings"
  | "prepared"
  | "itemHiddenAs"
  | "entryJudged"
> & {
  /** The site's styles the page is drawn with, for a copy's block style. */
  readonly namedClasses?: readonly NamedClass[] | undefined;
};

/**
 * What a renderer reads its document into: its binding pass and the read
 * stages. One derivation for the render and for the outline of a page drawn
 * in parts (`outlinePartOf`), so the outline lists the very tree each part
 * draws.
 */
function rendererReading(
  props: ReadingProps,
  pageContext: PageContext,
  resolver: BlockResolver
): { bindingRun: BindingRun | undefined; stages: DocumentReadStages | null } {
  const { bindings, itemHiddenAs, entryJudged } = props;
  const bindingRun =
    bindings === undefined
      ? undefined
      : pageBindingRun(
          bindings,
          pageContext.locale,
          resolver,
          pageContext.namedQueries
        );
  const stages = readStagesFor(
    props.document,
    {
      resolver,
      limits: props.limits,
      styleContext: props.styleContext,
      ...(props.namedClasses === undefined
        ? {}
        : { namedClasses: props.namedClasses }),
      definitions: props.definitions,
      ...(bindingRun === undefined ? {} : { bindings: bindingRun }),
      // An editor drawing a list item's hidden block keeps such blocks for
      // the list to judge; a published page's route decides them itself.
      ...(itemHiddenAs === undefined ? {} : { itemsDecided: true }),
      // An editor showing the page as a visitor reading an entry judges
      // every block for it, the route's way, drawing its own node in place of
      // one hidden.
      ...(entryJudged === undefined ? {} : { entryJudged }),
    },
    props.prepared
  );
  return { bindingRun, stages };
}

/**
 * One part of a page as a renderer given these props draws it, for the
 * outline of a page drawn in parts: its tree after the read pipeline, with
 * the blocks drawn as placeholders gone. An unreadable document draws no
 * headings.
 *
 * @internal Shared by this package's route.
 */
export function outlinePartOf(
  props: ReadingProps & Pick<PageRendererProps, "context" | "siteStyles">,
  area: OutlineArea
): OutlinePart {
  const document = props.document;
  if (
    typeof document !== "object" ||
    document === null ||
    Array.isArray(document) ||
    document.formatVersion !== DOCUMENT_FORMAT_VERSION
  ) {
    return { area, nodes: [] };
  }
  const { stages } = rendererReading(
    props,
    props.context ?? createStandaloneContext(),
    props.blocks ?? registeredBlocks()
  );
  // The breakpoints its styles are compiled under, as this renderer derives
  // them, so the outline reads each block's visibility as the page draws it.
  const compiled = pageCompileContext(
    props.styleContext,
    props.siteStyles === false ? undefined : props.siteStyles
  );
  return {
    area,
    nodes: stages?.prepared.nodes ?? [],
    ...breakpointsOf(compiled),
  };
}

/** A compile context's breakpoints as an outline part takes them. */
function breakpointsOf(
  context: StyleCompileContext | undefined
): Pick<OutlinePart, "breakpoints"> {
  return context?.breakpoints === undefined
    ? {}
    : { breakpoints: context.breakpoints };
}

/** What a site sheet was compiled from, beyond what every draw shares. */
interface SiteSheetKey {
  /** The site's own input, as the host handed it. */
  readonly siteInput: SiteSheetInput | undefined;
  /** The route's compile context, as the host handed it. */
  readonly styleContext: StyleCompileContext | undefined;
  /**
   * The fetch policy the sheet is judged by. A predicate derived from the
   * host's patterns is a new function per draw, so it is kept by the label
   * that names those patterns; a caller's own predicate rides on one of the
   * two inputs above, kept by their identity.
   */
  readonly fetchPolicyId: string | undefined;
  /** The parts of the types drawn, as text, or none for the token tier. */
  readonly parts: string | undefined;
  /** Whether the font faces are linked, and so left out of the sheet. */
  readonly fontsLinked: boolean;
}

interface KeptSiteSheet extends SiteSheetKey {
  readonly sheet: SiteSheetArtifact;
}

/**
 * The site sheets compiled, kept by what each was compiled from, so a page
 * drawn again from the same inputs is not compiled again. The editor draws its
 * page, and the header and footer around it, again for a selection, a hover or
 * an insert, and none of those changes the site's styles; compiling the sheet
 * on each of them was the costliest part of a header's draw.
 *
 * Kept under the site's input (or the route's compile context, where the host
 * gives no site input) and weakly, so a sheet goes when what it was compiled
 * from does. The compile context is compared field by field: a surface
 * drawing a page and its regions rebuilds each part's scoped context with
 * the same values whenever its other inputs are handed again. The inputs are read as values: a host hands a new object for a
 * new style, as the page builder does, rather than changing one in place. A
 * sheet is CSS text, the same for every request with the same inputs, so
 * keeping it shares nothing between visitors.
 */
const KEPT_SITE_SHEETS = new WeakMap<object, KeptSiteSheet[]>();

/** How many sheets one input keeps: a page and its regions, each scoped. */
const KEPT_PER_INPUT = 4;

/** The sheet compiled from `key`, compiling it only the first time. */
function keptSiteSheet(
  key: SiteSheetKey,
  compile: () => SiteSheetArtifact
): SiteSheetArtifact {
  const owner = key.siteInput ?? key.styleContext;
  // A caller's own predicate with no stated id may answer differently next
  // time, and nothing here can tell: such a sheet is never reused, as a
  // stored one under that label is never trusted (`effectiveCompile`).
  if (owner === undefined || key.fetchPolicyId === UNIDENTIFIED_FETCH_POLICY)
    return compile();
  const kept = KEPT_SITE_SHEETS.get(owner) ?? [];
  const found = kept.find(
    entry =>
      entry.siteInput === key.siteInput &&
      sameFields(entry.styleContext, key.styleContext) &&
      entry.fetchPolicyId === key.fetchPolicyId &&
      entry.parts === key.parts &&
      entry.fontsLinked === key.fontsLinked
  );
  if (found !== undefined) return found.sheet;
  const sheet = compile();
  // Newest first, the oldest dropped past the bound.
  KEPT_SITE_SHEETS.set(
    owner,
    [{ ...key, sheet }, ...kept].slice(0, KEPT_PER_INPUT)
  );
  return sheet;
}

/** Whether two compile contexts hold the same values under the same keys. */
function sameFields(
  before: StyleCompileContext | undefined,
  after: StyleCompileContext | undefined
): boolean {
  if (before === after) return true;
  if (before === undefined || after === undefined) return false;
  const keys = Object.keys(before) as (keyof StyleCompileContext)[];
  return (
    keys.length === Object.keys(after).length &&
    keys.every(key => Object.hasOwn(after, key) && before[key] === after[key])
  );
}

/**
 * The full site sheet for `input` and the parts of the types drawn, kept by
 * the parts' text. Parts that cannot be written as text (a cycle, a bigint)
 * are compiled afresh rather than kept.
 */
function keptPageSiteSheet(
  key: Omit<SiteSheetKey, "parts">,
  input: SiteSheetInput,
  parts: Parameters<typeof compileSiteSheet>[1]
): SiteSheetArtifact {
  let text: string;
  try {
    text = JSON.stringify(parts);
  } catch {
    return compileSiteSheet(input, parts);
  }
  return keptSiteSheet({ ...key, parts: text }, () =>
    compileSiteSheet(input, parts)
  );
}
