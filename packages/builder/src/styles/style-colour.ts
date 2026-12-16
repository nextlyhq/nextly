/**
 * The colour view of a stored style value, and the choices a control may offer
 * over it.
 *
 * Pure, for the reason `style-numeric.ts` is: which tokens a leaf may hold,
 * what a value resolves to, and whether a pair has enough contrast are all
 * derivation, and a jsdom test of the rendered field cannot separate a correct
 * answer from a plausible wrong one — both draw a swatch with a colour in it.
 *
 * ## A colour is a PROJECTION over the string, never a model of it
 *
 * A `color` leaf carries no rules of its own, but the value it holds is far
 * wider than a hex: `checkColorValue` accepts the CSS named colours, the system
 * colours, `transparent`, `currentcolor`, the CSS-wide keywords, and sixteen
 * functions including `oklch()`, `color-mix()`, `light-dark()` and `var()` — as
 * well as a `{ $token }` reference, which is a record and nonetheless a scalar.
 *
 * A picker that MODELLED the value as RGBA could represent one of those and
 * would write the rest away the moment it opened. So the text field remains the
 * control and the swatch, the picker and the readout are affordances layered on
 * it, each answering `undefined` rather than guessing.
 *
 * ## Three questions, three domains, and they genuinely differ
 *
 * Conflating them would be the tempting simplification and the wrong one:
 *
 * - what may be STORED is `checkColorValue`'s question, and the write path
 *   already asks it;
 * - what a contrast figure may be computed from is `parseColor`'s, which reads
 *   hex and `rgb()`/`rgba()` ONLY and says why: a figure from a colour it
 *   misread "is worse than no figure, because it is a number somebody will act
 *   on";
 * - what the PICKER can open on is narrower still, because it is seeded from a
 *   hex.
 *
 * Nothing here restates any of them. The engine is asked in every case.
 *
 * ## What a swatch may be painted with, and why it is narrower than CSS
 *
 * A swatch is painted only with a colour this module resolved ITSELF — a token
 * looked up in the site's table, or a literal `parseColor` reads. That is
 * narrower than what a browser can paint, and the exclusion is principled
 * rather than incidental: every value it leaves out means "resolve this
 * somewhere else", and the inspector is not that somewhere.
 *
 * `var(--site-color-primary)` painted into the panel resolves against the
 * PANEL's custom properties rather than the canvas's, so it lands on a
 * different colour or on none. `currentcolor` takes the panel's own text
 * colour. `inherit` takes the swatch's parent. Each would show an author a
 * colour their page does not have, which is the one failure a colour control
 * must not have. Telling those apart from `oklch()` and the named colours —
 * which a browser would paint correctly — needs a grammar this package has no
 * business owning, so the honest line is drawn at what can be resolved here.
 *
 * The cost is a named colour showing no swatch. The value is still displayed,
 * still typeable and never rewritten, which is the cheap direction to be wrong
 * in.
 *
 * @module style-colour
 */

import {
  checkContrast,
  emitTokenBlocks,
  inStoredOrder,
  isPlainRecord,
  isStyleLeaf,
  isTokenRef,
  leafAcceptsValue,
  locateNode,
  parseColor,
  resolveSiteTokens,
  STYLE_CATALOG,
  styleUnionVariant,
  tokenCustomProperty,
  tokenDisplayLabel,
  trimCssWhitespace,
  tokenIdentity,
  type BlockNode,
  type ContrastResult,
  type Rgb,
  type NodeStyles,
  type SiteToken,
  type SiteTokenSet,
  type TokenKind,
  type TokenMode,
  type StyleLeaf,
  type StyleValue,
  type UnionShape,
} from "@nextlyhq/blocks-engine";
import { parseColour, toHex } from "@nextlyhq/ui/color";

import { colourOrder } from "../panels/design/colour-groups";
import {
  lengthFamilyOf,
  variableGroupOf,
} from "../panels/design/tokens-studio";
import { listedOrder } from "../panels/design/tokens-studio-order";

import { CSS_NUMBER } from "./style-numeric";

/**
 * One site variable a control may offer, in the forms it is needed in.
 *
 * Every kind, not only colours: a font size, a spacing step and a shadow are
 * offered through this same record, so "which variables does the site have
 * here" is answered once for every field. The swatch fields are filled for a
 * colour and left `undefined` for the rest.
 *
 * The split between {@link identity} and {@link name} is the whole point of the
 * type and is not a convenience. A stored `{ $token }` holds the IDENTITY:
 * `emitTokenBlocks` writes each token's custom property from
 * `tokenCustomProperty(tokenIdentity(token), prefix)`, while the compiler turns
 * a reference into `var(...)` from the stored string verbatim, with no lookup
 * against the table. So the two agree only when the stored string is the
 * identity — and after a rename an identity and a name differ.
 *
 * Storing the name instead would compile to a custom property nothing declares.
 * That invalidates the declaration rather than reporting, so the page keeps
 * rendering with the style missing and nothing says what happened: exactly the
 * failure `SiteToken.id` was added to prevent, reintroduced by the control that
 * writes the reference.
 */
export interface SiteVariable {
  /** What a reference STORES, and what a rename never changes. */
  readonly identity: string;
  /** What the author reads and edits. Free to change. */
  readonly name: string;
  /**
   * What the token is CALLED where an author picks it: the label they gave
   * it, else words made from its name ("Brand" for `color.brand`), as the
   * Variables tab shows it.
   */
  readonly label: string;
  /** Its light and dark values as swatches paint them. See {@link colourPairOf}. */
  readonly pair: ColourPairValues;
  /** What the token holds, so a leaf can be asked whether it admits one. */
  readonly kind: TokenKind;
  /** The literal this token holds in the mode asked for, as the site recorded it. */
  readonly value: string;
  /**
   * The colour a preset swatch may be PAINTED with, or `undefined` when this
   * package cannot resolve one.
   *
   * Carried rather than left to the call site, because a token's value is a
   * string like any other and may be `var(--brand)`, `currentcolor` or a
   * CSS-wide keyword. Painted raw into a preset button those resolve against
   * the INSPECTOR rather than the canvas — the exact failure
   * {@link colourHexOf} exists to prevent for the main swatch, arrived at by a
   * second route. Resolving here means both swatches answer the same way.
   */
  readonly swatch: string | undefined;
  /**
   * Its light and dark values as the site wrote them, for matching a typed
   * colour in either mode, whatever a swatch can paint. Absent where a
   * variable was made without them.
   */
  readonly written?: { readonly light: string; readonly dark?: string };
  /** What a spacing value says it is for; its name says where it doesn't. */
  readonly purpose?: SiteToken["purpose"];
}

/** A colour variable's two values, resolved for painting, or `undefined` each. */
export interface ColourPairValues {
  readonly light: string | undefined;
  readonly dark: string | undefined;
}

/**
 * A colour variable's light and dark values as a swatch may paint them.
 *
 * A token with no dark value shows its light one for dark, because that is
 * what the page does: no dark declaration is written for it. Resolved with an
 * empty table, for the reason {@link siteVariableOf} gives.
 */
export function colourPairOf(token: SiteToken): ColourPairValues {
  return {
    light: colourHexOf(token.values.light, undefined),
    dark: colourHexOf(token.values.dark ?? token.values.light, undefined),
  };
}

/**
 * Which mode's value a token resolves to on the canvas right now.
 *
 * The site sheet writes every dark value under
 * `@media (prefers-color-scheme:dark)`, so a viewer whose device prefers dark
 * sees the dark value with nothing else having to happen. A control resolving
 * `values.light` regardless would then paint a swatch and report a ratio for a
 * colour the canvas is not showing — the one failure this module exists to
 * prevent, reached through the mode rather than through the notation.
 *
 * The sheet also honours a `data-nx-theme` marker, which the editor does not
 * set on its canvas, so the device preference is the whole answer here.
 */
export function activeTokenMode(prefersDark: boolean): TokenMode {
  return prefersDark ? "dark" : "light";
}

/**
 * The variables a control may offer at this leaf: a colour field's colours, a
 * font size's type sizes and lengths, a shadow's shadows.
 *
 * The first two halves of the filter are the ENGINE's answer rather than this
 * module's.
 * Which kinds a leaf admits is `leaf.tokenKinds`, taken from the catalog, so a
 * leaf that admits no token offers no picker without a rule being written here;
 * and a token's own `kind` is what the site recorded. A control that offered a
 * token the write path then refused would be the visible half of a drift, and
 * the invisible half is a token wrongly withheld.
 *
 * `undefined` tokens means the question was never asked — the host supplied no
 * table — and answers empty, which is the same shape a site with no colour
 * tokens produces. The two are deliberately not distinguished HERE: what
 * differs is what the panel should SAY about an empty list, and that is the
 * panel's to decide from the same `undefined` it already has.
 *
 * The light-mode value is what a swatch carries, because `values.light` is the
 * one a token is guaranteed to have and the one a document with no mode
 * resolves. A dark-only preview would be a second question and is not this
 * control's.
 */
export function variablesFor(
  leaf: StyleLeaf,
  tokens: SiteTokenSet | undefined,
  mode: TokenMode = "light"
): readonly SiteVariable[] {
  return offeredTokens(tokens, mode).filter(
    token =>
      leaf.tokenKinds.includes(token.kind) &&
      // Each field the values made for it: a font size the type sizes, a
      // line height the line heights, margin, padding, gap and offsets the
      // spacing, a width the content widths, a corner the corner sizes. A
      // type size and its line height share a name, and a spacing step and
      // a radius often do ("Md"), so a list of every length named one
      // variable twice; any other length (a height, a letter spacing)
      // offers none.
      madeFor(token, leaf) &&
      // A variable whose value the field would refuse, such as a negative
      // length for a padding or 1.5 for an opacity, is not offered: picked,
      // it would be stored and then dropped by the browser with no refusal.
      valueFits(token, leaf)
  );
}

/**
 * Every variable the canvas declares, of every kind, in the mode it shows:
 * what a value that reads one is named by where no field's list offers it,
 * such as a Button's padding, which reads the button's own variables.
 */
export function siteVariables(
  tokens: SiteTokenSet | undefined,
  mode: TokenMode = "light"
): readonly SiteVariable[] {
  return offeredTokens(tokens, mode);
}

/**
 * The variables a picker lists, without the colours the site hides (its
 * unused built-in colours, while it hides them), keeping the one the field
 * holds, so a field never stops naming its own value.
 */
export function shownVariables(
  offered: readonly SiteVariable[],
  hidden: ReadonlySet<string>,
  held: string | null
): readonly SiteVariable[] {
  if (hidden.size === 0) return offered;
  return offered.filter(
    variable =>
      variable.kind !== "color" ||
      variable.identity === held ||
      !hidden.has(variable.identity)
  );
}

/**
 * Whether the leaf accepts this variable's value, in the mode asked for, by
 * the engine's own rule for the leaf, the one a typed value goes through.
 *
 * Kept wherever this cannot judge: a value through a function (`calc()`,
 * `clamp()`, `var()`) resolves only on the page, and a value whose kind is not
 * the leaf's own (a length offered on a line height's number form, which the
 * field writes as its length form) is the other form's to judge.
 */
function valueFits(token: SiteVariable, leaf: StyleLeaf): boolean {
  const folded = FOLDED_ARMS.get(leaf);
  const text = trimCssWhitespace(token.value);
  // A number variable holds its number as text; a number form takes a number.
  const asNumber = CSS_NUMBER.test(text) ? Number(text) : text;
  // A folded field's forms: the variable is judged by the form the ENGINE
  // picks for its value, the one the compiler will judge it by, so a font
  // weight holding "bold" is judged by the keyword form and one holding 700
  // by the number form's 1 to 1000.
  const arm =
    folded === undefined
      ? judgedAt(token.kind, leaf.kind)
        ? leaf
        : undefined
      : armForValue(folded, token.kind, asNumber);
  if (arm === undefined) return true;
  // A length or a number through a function resolves only on the page.
  if (arm.kind !== "cssValue" && throughFunction(token.value)) return true;
  return leafAcceptsValue(arm, arm.kind === "number" ? asNumber : text);
}

/**
 * The form of a folded field that judges a value: the engine's own choice of
 * the union's arm for it, when the field's union is known, else the form a
 * variable of its kind is written in.
 */
function armForValue(
  folded: { readonly arms: readonly StyleLeaf[]; readonly union?: UnionShape },
  kind: TokenKind,
  value: unknown
): StyleLeaf | undefined {
  if (folded.union !== undefined) {
    const index = styleUnionVariant(folded.union, value);
    const chosen = index === undefined ? undefined : folded.union.of[index];
    if (chosen !== undefined && isStyleLeaf(chosen)) return chosen;
  }
  return folded.arms.find(each => judgedAt(kind, each.kind));
}

/**
 * Whether a value goes through a function (`clamp()`, `calc()`, `min()`,
 * `var()`), whose result this cannot judge before the page draws it.
 */
function throughFunction(value: string): boolean {
  return value.includes("(");
}

/** Whether a variable of this kind is written in the form this leaf judges. */
function judgedAt(kind: TokenKind, leafKind: StyleLeaf["kind"]): boolean {
  switch (leafKind) {
    case "dimension":
      return kind === "dimension";
    case "number":
      return kind === "number" || kind === "fontWeight";
    case "color":
      return kind === "color";
    case "cssValue":
      return true;
    default:
      return false;
  }
}

/**
 * The forms behind a leaf drawn as one field over a union, by the leaf
 * {@link foldedLeaf} made for them.
 */
const FOLDED_ARMS = new WeakMap<
  StyleLeaf,
  { readonly arms: readonly StyleLeaf[]; readonly union?: UnionShape }
>();

/**
 * One leaf for a field drawn over a union's forms (a line height's number or
 * length, a font weight's keyword or number): it takes every token kind any
 * form takes, and each variable offered there is judged by the form its kind
 * is written in, not by whichever form the field happens to show.
 */
export function foldedLeaf(
  arms: readonly StyleLeaf[],
  union?: UnionShape
): StyleLeaf {
  const [first] = arms;
  if (first === undefined) throw new Error("a folded field has no forms");
  const tokenKinds = [...new Set(arms.flatMap(arm => arm.tokenKinds))];
  const leaf: StyleLeaf = { ...first, tokenKinds };
  // With the union they came from, when known, so a variable is judged by
  // the arm the engine picks for its value.
  FOLDED_ARMS.set(leaf, union === undefined ? { arms } : { arms, union });
  return leaf;
}

/**
 * What a size field is for, and so which saved lengths it offers: spacing on
 * margins, paddings, gaps and position offsets; content widths on widths;
 * corner sizes on corners; type sizes on a font size and line heights on a
 * line height.
 */
type FieldOffer =
  | "font-size"
  | "line-height"
  | "spacing"
  | "content"
  | "radius";

/**
 * The leaves a caller marked as spacing fields whatever they write: a
 * Spacer's height, whose space is the spacing scale's though it writes a
 * height. Kept beside the leaf, as {@link foldedLeaf} keeps its forms.
 */
const SPACING_FIELDS = new WeakSet<StyleLeaf>();

/**
 * The same leaf, read as a spacing field: offered the spacing values. For
 * a Spacer's height, which stands for space between blocks.
 */
export function spacingFieldLeaf(leaf: StyleLeaf): StyleLeaf {
  const marked: StyleLeaf = { ...leaf };
  SPACING_FIELDS.add(marked);
  return marked;
}

/**
 * The saved lengths a field offers, by the property it writes, so every side
 * of a margin or a padding and every corner of a radius is answered by one
 * rule. `undefined` for any other length (a height, a letter spacing, a
 * border width), which offers none until saved values of its kind exist.
 */
function fieldOfferOf(leaf: StyleLeaf): FieldOffer | undefined {
  if (SPACING_FIELDS.has(leaf)) return "spacing";
  const css = leaf.cssProperty;
  if (css === "font-size" || css === "line-height") return css;
  // A block's own spacing written as a custom property ("--…-padding")
  // is a padding too.
  if (/(^|-)(margin|padding)(-|$)/.test(css)) return "spacing";
  if (/(^|-)gap$/.test(css)) return "spacing";
  if (/^(top|right|bottom|left|inset)(-|$)/.test(css)) return "spacing";
  if (/^(min-|max-)?width$/.test(css)) return "content";
  if (/radius$/.test(css)) return "radius";
  return undefined;
}

/**
 * What a saved length is made for, in the same terms: a content width, or
 * the family Design reads from its code name (a type size, a line height, a
 * spacing step, a radius), so a field and Design call one variable the same
 * thing.
 */
function variableOfferOf(token: SiteVariable): FieldOffer | undefined {
  if (isContentWidth(token)) return "content";
  return lengthFamilyOf(token);
}

/**
 * Whether a variable is a content width: the built-in one Design lists under
 * Content width, and a site's own named for it ("content.wide"), which
 * Design lists under its other values.
 */
export function isContentWidth(token: {
  name: string;
  kind: TokenKind;
}): boolean {
  return (
    variableGroupOf(token) === "content" ||
    (token.kind === "dimension" && token.name.startsWith("content."))
  );
}

/** Whether a variable is made for what this leaf's field is for. */
function madeFor(token: SiteVariable, leaf: StyleLeaf): boolean {
  // A line height field offers the line heights alone, numbers or lengths;
  // and a line height that is a plain number is made for line height alone:
  // offered on an opacity field, H1's line height says nothing true there.
  if (fieldOfferOf(leaf) === "line-height") {
    return lengthFamilyOf(token) === "line-height";
  }
  if (lengthFamilyOf(token) === "line-height" && token.kind === "number") {
    return false;
  }
  // Only lengths are offered by what the field is for: a colour, a shadow
  // or a weight goes by its kind alone.
  if (token.kind !== "dimension") return true;
  const offer = fieldOfferOf(leaf);
  return offer !== undefined && variableOfferOf(token) === offer;
}

/**
 * Every token the canvas will resolve, in the mode it is showing.
 *
 * THE one projection, and everything else here reads it. Which tokens exist,
 * which of them the canvas actually declares, and what each resolves to are one
 * question asked once — so the list a picker offers, the table a stored
 * reference is looked up in, and the colours a contrast figure is measured from
 * cannot disagree. Each of those was a separate search before, and each was
 * wrong in a different way.
 *
 * `resolveSiteTokens` FIRST, because that is what the renderer does:
 * `PageRenderer` compiles with `resolveSiteTokens(siteInput?.tokens)`, which
 * layers the engine's own defaults under the site's overrides. A site that
 * defines nothing still emits `color.text`, `color.primary` and the rest, so a
 * picker reading the raw override set offered none of them and could not
 * resolve a document that referenced one.
 *
 * `undefined` still means the question was never asked and answers empty — NOT
 * the defaults. A host that has not said what the site holds has not said that
 * it holds the defaults either.
 */
function offeredTokens(
  tokens: SiteTokenSet | undefined,
  mode: TokenMode
): readonly SiteVariable[] {
  if (tokens === undefined) return [];
  const byMode = cache.get(tokens) ?? new Map<TokenMode, SiteVariable[]>();
  const hit = byMode.get(mode);
  if (hit !== undefined) return hit;
  const resolved = resolveSiteTokens(tokens);
  const built = inListedOrder(
    emittableTokens(resolved, mode).map(token => siteVariableOf(token, mode)),
    listedOrder(resolved, mode),
    colourOrder(resolved)
  );
  byMode.set(mode, built);
  cache.set(tokens, byMode);
  return built;
}

/**
 * The variables with each of Design's lists in the order Design lists it
 * (`listedOrder`): colours in the site's colour order, every other kind in
 * the site's stored order. Each list is ordered within the places its
 * variables already hold, so a field offering several kinds of length lists
 * them interleaved as stored, as it always did, while each family keeps its
 * own order.
 */
function inListedOrder(
  variables: readonly SiteVariable[],
  order: readonly string[],
  /** The colours' own order, which every colour is ranked by. */
  colours: readonly string[]
): SiteVariable[] {
  const listOf = (variable: SiteVariable): string => variableGroupOf(variable);
  const lists = new Map<string, SiteVariable[]>();
  for (const variable of variables) {
    const key = listOf(variable);
    const list = lists.get(key);
    if (list === undefined) lists.set(key, [variable]);
    else list.push(variable);
  }
  for (const [key, list] of lists) {
    lists.set(
      key,
      inStoredOrder(
        list,
        variable => variable.identity,
        key === "colours" ? colours : order
      )
    );
  }
  const taken = new Map<string, number>();
  return variables.map(variable => {
    const key = listOf(variable);
    const at = taken.get(key) ?? 0;
    taken.set(key, at + 1);
    return lists.get(key)?.[at] ?? variable;
  });
}

/**
 * Built projections, by the set they came from.
 *
 * Held because building one emits every token individually to ask the engine
 * whether it accepts it, and a control rebuilds on every render of every colour
 * field. Keyed on the set's identity, which is safe for the same reason the
 * engine's own `memoizeTokenLookup` is: these are immutable props, so a set
 * that is the same object is the same data.
 */
const cache = new WeakMap<SiteTokenSet, Map<TokenMode, SiteVariable[]>>();

/**
 * The tokens the canvas will actually declare a custom property for.
 *
 * `emitTokenBlocks` drops a token for more reasons than are obvious from
 * outside, and a partial copy of that list is worse than none: it reads as
 * complete, agrees with the engine on the cases someone thought of, and offers
 * a token the canvas silently drops for any case they did not — which stores a
 * reference to a property nothing declares and loses the style with no symptom.
 */
function emittableTokens(
  set: SiteTokenSet,
  mode: TokenMode
): readonly SiteToken[] {
  const seen = new Set<string>();
  const emittable: SiteToken[] = [];
  for (const token of set.tokens) {
    // The REFUSAL decides who takes the property, because it is the emitter's
    // own rule for the same question: the engine skips a refused token before
    // it reaches the collision check, and writes an accepted one even when its
    // kind is wrong. Asking the kind here instead would drop a token the engine
    // wrote, hand its property to the token the engine REFUSED as a collision,
    // and offer that one — painted with its own colour, resolving to the
    // other's. Measured: `color.primary-dark` holding `16px` and
    // `color-primary.dark` holding `#123456` compose one property, the engine
    // writes `16px`, and the picker offered `#123456`.
    if (!written(token)) continue;
    // Which of two ACCEPTED tokens actually gets the property is the one thing
    // the emitter cannot be asked, because both are individually fine and only
    // their order decides. `tokenCustomProperty` composes the key, so the
    // normalisation is still the engine's; only first-one-wins is repeated.
    //
    // The prefix is omitted deliberately: it is the same string in front of
    // every property, so it can neither create a collision nor prevent one, and
    // the site's real prefix is resolved by a function the engine keeps private.
    const property = tokenCustomProperty(tokenIdentity(token), "");
    if (seen.has(property)) continue;
    seen.add(property);
    // Asked only once the property is claimed. A kind mismatch is mode-local
    // and does NOT stop the engine writing the declaration, so it withholds the
    // token from this picker without releasing the property to anything else.
    if (!kindMatches(token, mode)) continue;
    emittable.push(token);
  }
  return emittable;
}

/**
 * Whether the emitter writes anything at all for this token.
 *
 * The REFUSALS, and the reason they are a separate question from the kind
 * check: an unusable name or id, a missing or non-string light value, a value
 * that is not safe CSS, a value that would make the page fetch a file. Each is
 * scanned across BOTH mode values and skips the whole token, so a dark `url(…)`
 * leaves the light value with no custom property either.
 *
 * ASKED, by emitting the token and seeing whether anything came out, rather
 * than by restating that list here where it would drift from the engine's. The
 * OUTPUT is read rather than the issue list, because a future refusal that
 * forgot to report would otherwise arrive as an accepted token declaring
 * nothing.
 *
 * The set's prefix is deliberately not passed. It cannot decide any of these
 * rules, and supplying an unusable one would add an issue about the SET to
 * every token in it — turning one bad prefix into an empty picker.
 */
function written(token: SiteToken): boolean {
  return emitTokenBlocks({ tokens: [token] }, ":root").css !== "";
}

/**
 * Whether the value this mode resolves is the kind the token claims.
 *
 * The other verdict the emitter reaches, and the one with the narrower scope.
 * A mismatch is reported and the value written ANYWAY — deliberately, because
 * refusing it would cost the author the token on a judgement the engine is not
 * certain enough to act on — so it costs only the mode whose value is wrong,
 * and never the token's claim on its custom property.
 *
 * It still withholds the token here, because the browser drops the declaration
 * where the token is USED rather than where it is defined: a colour token
 * holding `16px` is written, resolves, and does nothing, so a picker offering
 * it hands over a reference with no symptom to follow.
 *
 * Asked by emitting the active value alone and reading the silence. Every other
 * objection belongs to {@link written}, which runs first — and the emptiness
 * check is kept even so, cheap and over a value already in hand, so that a
 * caller reaching here in the other order gets a wrong answer rather than a
 * confident misattribution.
 */
function kindMatches(token: SiteToken, mode: TokenMode): boolean {
  const active = token.values[mode] ?? token.values.light;
  const alone = emitTokenBlocks(
    { tokens: [{ ...token, values: { light: active } }] },
    ":root"
  );
  return alone.css !== "" && alone.issues.length === 0;
}

/**
 * What to CALL a token in a list where two of them may share a name.
 *
 * A rename FREEZES the old name as the identity and moves only the label, so
 * nothing stops a second token taking the name the first one left — and both go
 * on emitting, because they compose their properties from identities that still
 * differ. Two choices then arrive with one label, and if their colours match or
 * neither resolves to a swatch there is nothing at all to tell them apart. The
 * author picks one and the document stores an identity they could not have
 * predicted.
 *
 * Qualified only where the collision is REAL, so the ordinary list stays
 * readable: a name unique among the tokens offered beside it is shown as the
 * author wrote it, and the identity appears only when it is the sole thing that
 * distinguishes two entries.
 *
 * Judged against the list the reader is actually looking at rather than the
 * whole site, because that is where the ambiguity exists. A token qualified for
 * a collision the reader cannot see would be explaining a distinction that is
 * not on screen.
 */
export function variableLabel(
  token: SiteVariable,
  among: readonly SiteVariable[]
): string {
  const shared = among.some(
    other => other.label === token.label && other.identity !== token.identity
  );
  return shared ? `${token.label} (${token.identity})` : token.label;
}

/** A colour variable that answers what was typed into a colour box. */
export interface TypedColourMatch {
  readonly variable: SiteVariable;
  /** Whether the text is one of this variable's names, whole. */
  readonly whole: boolean;
  /**
   * Whether the text is this variable's whole name, and no other variable's:
   * the one case a box connects without a choice being made.
   */
  readonly exact: boolean;
}

/**
 * Text as a typed name is compared: lower case, without its spaces and
 * hyphens, so "Yellow-500", "yellow500" and "yellow 500" are one name.
 */
function squashedName(text: string): string {
  return text.toLowerCase().replace(/[\s-]+/g, "");
}

/** How well a variable's names answer the typed text; lower is better. */
const NAME_RANKS = {
  whole: 0,
  start: 1,
  within: 2,
  firstWord: 3,
} as const;

/**
 * How well one variable answers typed text by name, or `undefined` when it
 * does not: its whole name, the start of one, somewhere in one, or only the
 * typed text's first word starting it ("yellow" of "yellow 5" for "Yellow
 * 300"). Asked of every name the box answers to: the label the list shows,
 * that label qualified where two share it, the code name, and the identity a
 * reference stores, the names a variable's typed name is matched against
 * everywhere else (`tokenForTypedName`).
 */
function nameRank(
  variable: SiteVariable,
  offered: readonly SiteVariable[],
  typed: string,
  firstWord: string
): number | undefined {
  const names = [
    variable.label,
    variableLabel(variable, offered),
    variable.name,
    variable.identity,
  ].map(squashedName);
  if (names.includes(typed)) return NAME_RANKS.whole;
  if (names.some(name => name.startsWith(typed))) return NAME_RANKS.start;
  if (typed.length >= 2 && names.some(name => name.includes(typed))) {
    return NAME_RANKS.within;
  }
  if (firstWord.length >= 2 && names.some(name => name.startsWith(firstWord))) {
    return NAME_RANKS.firstWord;
  }
  return undefined;
}

/**
 * The colour variables a colour box suggests for what is typed in it, best
 * first: those holding the colour the text is (a hex code, `rgb()`, `hsl()`,
 * or white, black or transparent), in light or dark, then those whose name it
 * matches, ignoring case, spaces and hyphens.
 *
 * The one answer to "which variable does this text mean", for the list under
 * a typed box and for the picker's search alike. The colour is read by
 * {@link typedColourValue}: a hex, `rgb()` or `hsl()`, or one of the words
 * white, black and transparent. Any other colour word is a name: "red"
 * matches a variable by its name only, never one holding #ff0000 under
 * another name.
 *
 * A whole name is `exact` only where no other variable shares it, for the
 * reason `tokenForTypedName` gives: connecting one of two would store an
 * identity the author could not have predicted.
 */
export function colourVariablesMatching(
  text: string,
  offered: readonly SiteVariable[]
): readonly TypedColourMatch[] {
  const typed = squashedName(text);
  if (typed === "") return [];
  const hex = typedColourValue(text)?.hex;
  const firstWord = squashedName(text.trim().split(/[\s-]+/)[0] ?? "");
  const ranked = offered.flatMap(variable => {
    // The colour it holds ranks above any name, so "#f5c518" leads with
    // the variable that is that colour.
    const rank = holdsColour(variable, hex)
      ? -1
      : nameRank(variable, offered, typed, firstWord);
    return rank === undefined ? [] : [{ variable, rank }];
  });
  ranked.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.variable.label.localeCompare(b.variable.label) ||
      a.variable.identity.localeCompare(b.variable.identity)
  );
  const wholeNames = ranked.filter(entry => entry.rank === NAME_RANKS.whole);
  return ranked.map(({ variable, rank }) => ({
    variable,
    whole: rank === NAME_RANKS.whole,
    exact: rank === NAME_RANKS.whole && wholeNames.length === 1,
  }));
}

/**
 * The colour words a search reads as values. Only these three: any other
 * word is a name the list matches, since a site's "Red" need not be #ff0000
 * and guessing the nearest colour to a word would offer one nobody asked for.
 */
const COLOUR_WORDS: Readonly<Record<string, { hex: string; name: string }>> = {
  white: { hex: "#ffffff", name: "White" },
  black: { hex: "#000000", name: "Black" },
  transparent: { hex: "#00000000", name: "Transparent" },
};

/** A colour as typed text is read: its hex, and the word it was, if one. */
interface TypedColourValue {
  /** Lower-case hex, as variables' pairs are compared. */
  readonly hex: string;
  /** The colour word typed, as a name: "White"; `undefined` for any other. */
  readonly word: string | undefined;
}

/**
 * The colour typed text is: one of {@link COLOUR_WORDS}, else a hex or an
 * `rgb()` as the engine reads one ({@link colourHexOf}), else an `hsl()` as
 * the picker's own fields read it (`parseColour`); `undefined` for any other
 * text. One reading for the typed box's suggestions and the picker's search.
 */
function typedColourValue(text: string): TypedColourValue | undefined {
  const trimmed = text.trim();
  const word = trimmed.toLowerCase();
  // Its own words only: "constructor" or "__proto__" is a name.
  const named = Object.hasOwn(COLOUR_WORDS, word)
    ? COLOUR_WORDS[word]
    : undefined;
  if (named !== undefined) return { hex: named.hex, word: named.name };
  const engine = colourHexOf(trimmed, undefined);
  if (engine !== undefined)
    return { hex: engine.toLowerCase(), word: undefined };
  // `hsl()` only: the picker's reader also takes hex without its "#", and
  // "acc" or "bad" typed as a name is no colour.
  const read = /^hsla?\(/i.test(trimmed) ? parseColour(trimmed) : null;
  return read === null
    ? undefined
    : { hex: toHex(read, read.alpha).toLowerCase(), word: undefined };
}

/**
 * Whether a variable holds this colour, in light or dark: as its swatches
 * read it, or, for a value they cannot read (`hsl()`, a colour word), as a
 * search reads it, in either mode as the site wrote it.
 */
function holdsColour(variable: SiteVariable, hex: string | undefined): boolean {
  if (hex === undefined) return false;
  return (
    [variable.pair.light, variable.pair.dark].some(
      value => value?.toLowerCase() === hex
    ) ||
    [variable.value, variable.written?.light, variable.written?.dark].some(
      value => value !== undefined && typedColourValue(value)?.hex === hex
    )
  );
}

/** What a picker offers for a search that is a colour. */
export interface SearchedColour {
  /**
   * What "Use …" writes, and says: the colour in capital hex ("#FFFFFF"),
   * or `transparent` for that word.
   */
  readonly value: string;
  /**
   * The name "Save as color" gives the variable it makes: the colour word
   * ("White"), or the capital hex.
   */
  readonly name: string;
  /** The saved colours that are exactly this colour, in light or dark. */
  readonly saved: readonly SiteVariable[];
}

/**
 * The colour a picker's search text is, written as the picker would store
 * it, with the saved colours holding exactly that colour; `undefined` for
 * text that is no colour, whose matches are by name alone.
 */
export function searchedColour(
  text: string,
  offered: readonly SiteVariable[]
): SearchedColour | undefined {
  const read = typedColourValue(text);
  if (read === undefined) return undefined;
  const hex = read.hex.toUpperCase();
  const transparent = read.word === COLOUR_WORDS.transparent?.name;
  return {
    value: transparent ? "transparent" : hex,
    name: read.word ?? hex,
    saved: offered.filter(variable => holdsColour(variable, read.hex)),
  };
}

/**
 * The colour properties a picker offers "None (transparent)" on: a
 * background, a border, an outline and a shadow, where no colour at all is
 * a common need. Never on text, where a transparent colour hides the words.
 */
const NONE_OFFERED: ReadonlySet<string> = new Set([
  "background-color",
  "border-color",
  "outline-color",
  "box-shadow",
]);

/** Whether a colour field's picker offers "None (transparent)". */
export function offersNoColour(leaf: StyleLeaf): boolean {
  return leaf.kind === "color" && NONE_OFFERED.has(leaf.cssProperty);
}

/**
 * One site token in the forms a control needs it in.
 *
 * Shared by every reader rather than written at each, so the identity rule is
 * applied once: a second copy is one edit from storing the NAME, which compiles
 * to a custom property nothing declares and loses the style with no symptom.
 */
function siteVariableOf(token: SiteToken, mode: TokenMode): SiteVariable {
  // `light` is required and `dark` is not, so a token defined only for light
  // resolves to it in either mode — which is what the canvas does too: no dark
  // declaration is emitted for it, so the light one goes on applying.
  const value = token.values[mode] ?? token.values.light;
  return {
    identity: tokenIdentity(token),
    name: token.name,
    label: tokenDisplayLabel(token),
    pair: colourPairOf(token),
    kind: token.kind,
    value,
    // Resolved with an EMPTY table, which is what stops this recursing: a token
    // whose value is itself a reference would otherwise re-enter the lookup that
    // is building this record. Unresolvable then means unpainted, which is the
    // honest answer for a value this package cannot follow.
    swatch: colourHexOf(value, undefined),
    written: token.values,
    purpose: token.purpose,
  };
}

/**
 * The token a stored reference names, or `undefined` when the site defines
 * none by that identity.
 *
 * Looked up by identity because that is what the reference holds. A site that
 * renamed the token still answers, and answers with its CURRENT name — which is
 * what makes a renamed token readable in the panel rather than showing the
 * label it carried when the reference was written.
 *
 * `undefined` for a reference to a token this site does not define. That is a
 * warning rather than an error in the engine's own issue table, so the value
 * goes on compiling and the control must go on showing it.
 */
export function variableFor(
  identity: string,
  tokens: SiteTokenSet | undefined,
  mode: TokenMode = "light"
): SiteVariable | undefined {
  // The OFFERED projection, not the raw set. Searching the raw set resolved a
  // reference the canvas never declares — an imported document naming a token
  // the emitter rejects painted its value anyway — and, for two identities that
  // collide, showed the loser while the page resolves the winner's declaration.
  return offeredTokens(tokens, mode).find(token => token.identity === identity);
}

/**
 * The channels a stored colour resolves to, or `undefined` when nothing here
 * can read it.
 *
 * The one place a value becomes channels, so the swatch, the picker seed and
 * the contrast readout cannot disagree about what a value IS — they differ only
 * in what they do with the answer. A token is resolved through the table first,
 * so a reference is as readable as the literal it points at; everything else is
 * handed to the engine.
 *
 * A non-string that is not a token reference — an object at a scalar position
 * from an import or the API — is refused here rather than coerced, for the
 * reason `measurementOf` refuses one: a control that offered to edit it would
 * be offering to replace it with something else entirely.
 */
function colourChannelsOf(
  value: StyleValue | undefined,
  tokens: SiteTokenSet | undefined,
  mode: TokenMode
): Rgb | undefined {
  const literal = resolvedColourOf(value, tokens, mode);
  return literal === undefined ? undefined : parseColor(literal);
}

/**
 * The literal CSS colour a stored value denotes, as far as this package can
 * resolve it.
 *
 * A token reference becomes the colour the site's table holds for it. A string
 * is already a literal and is returned as written — including the spellings
 * `parseColor` cannot read, because whether a value can be MEASURED is a
 * different question from what it says, and the two have different callers.
 *
 * Not exported: every caller wants one of the two narrower answers below, and a
 * third caller taking the raw literal would be a fourth domain to keep straight.
 */
function resolvedColourOf(
  value: StyleValue | undefined,
  tokens: SiteTokenSet | undefined,
  mode: TokenMode
): string | undefined {
  if (typeof value === "string") return value;
  // The ENGINE's own test for a reference, which is also what
  // {@link colourShowable} routes on — so what counts as a token here and what
  // the panel sends to a colour control cannot drift apart.
  if (isTokenRef(value)) {
    return variableFor(value.$token, tokens, mode)?.value;
  }
  return undefined;
}

/**
 * The hex a stored colour denotes, or `undefined` when nothing here can read it.
 *
 * ONE function for the swatch, the picker seed and the contrast readout, rather
 * than one named for each. They are three uses of a single question — what hex
 * is this value — and giving each its own function would be three expressions
 * that agree today and drift apart silently, because each looks correct on its
 * own. A use that genuinely diverges gets its own function THEN, when there is
 * a difference to express.
 *
 * Composed as hex from the channels rather than passed through as written, and
 * that is what makes the module note's rule hold by construction rather than by
 * a check that could be forgotten: `var()`, `currentcolor` and the CSS-wide
 * keywords all fail to become channels, so none of them can reach a `style`
 * attribute through here and resolve against the panel instead of the canvas.
 */
export function colourHexOf(
  value: StyleValue | undefined,
  tokens: SiteTokenSet | undefined,
  mode: TokenMode = "light"
): string | undefined {
  const channels = colourChannelsOf(value, tokens, mode);
  return channels === undefined ? undefined : hexOf(channels);
}

/**
 * The engine's channels as the hex notation the picker reads and writes.
 *
 * THE ONE PLACE THE TWO SCALES MEET, and the reason it is a function rather
 * than an expression at each call site. `@nextlyhq/blocks-engine`'s `Rgb` is
 * 0-255 and `@nextlyhq/ui`'s is [0, 1] — two types with the same name, both in
 * scope in this file. `toHex` CLAMPS to [0, 1], so handing it the engine's
 * shape does not fail: every channel above 1 becomes 255 and the answer is
 * `#ffffff`, silently, for every colour but black. A scale factor written twice
 * is one edit away from that.
 *
 * Alpha crosses as it is, since both packages already carry it as [0, 1], and
 * `toHex` omits the pair at 1 so an opaque colour comes back in the six-digit
 * form an author typed.
 */
function hexOf(rgb: Rgb): string {
  return toHex({ r: rgb.r / 255, g: rgb.g / 255, b: rgb.b / 255 }, rgb.a);
}

/**
 * Whether a colour control can show this stored value at all.
 *
 * A colour surface has two shapes — a literal string it puts in a text field,
 * and a `{ $token }` reference it names — plus the unset case. Anything else is
 * a value no colour control can represent: an object at a scalar position from
 * an import or the API, or a number. Those keep the panel's own read-only
 * surface, which shows the value and offers to clear it, rather than being
 * projected to an empty field that reads as unset while the value goes on
 * compiling.
 *
 * Asked HERE rather than in the panel so that the routing question and the
 * resolution below cannot disagree about what a colour value is.
 */
export function colourShowable(value: StyleValue | undefined): boolean {
  return value === undefined || typeof value === "string" || isTokenRef(value);
}

/**
 * Which side of a contrast pair a leaf sits on, or `undefined` when it sits on
 * neither.
 *
 * Read from the leaf's own `cssProperty` rather than from a list of catalog
 * keys, which is what makes it cover `linkColor` and `linkColorHover` — both of
 * which write `color`, at ` a` and ` a:hover` — without naming them, and what
 * keeps a sixth colour property working with no edit here.
 *
 * `border-color` is deliberately neither. A border is not text and has no
 * background of its own in this pairing, so reporting it against the block's
 * background would answer a question nobody asked with a threshold that does
 * not apply to it.
 */
export function contrastRoleOf(
  leaf: StyleLeaf
): "foreground" | "background" | undefined {
  if (leaf.kind !== "color") return undefined;
  if (leaf.cssProperty === "color") return "foreground";
  if (leaf.cssProperty === "background-color") return "background";
  return undefined;
}

/**
 * The catalog property holding the other half of this leaf's contrast pair, or
 * `undefined` when it has none.
 *
 * FOUND in the catalog rather than named here. Writing `"backgroundColor"` as a
 * string would be this package asserting a catalog key it does not own — the
 * proxy `derived-checks.md` warns about — and it would go on compiling after a
 * rename while quietly pairing against nothing. Searching for the leaf that
 * emits the partner CSS property asks the structural question instead.
 *
 * Only a leaf with no `descendant` is eligible. `linkColor` emits `color` at
 * ` a`, so a search that ignored the selector could pair the block's background
 * against a link's colour, or return `linkColor` as the partner OF the
 * background — reporting a ratio for two things that are not drawn on top of
 * each other.
 */
export function contrastPartnerOf(leaf: StyleLeaf): string | undefined {
  const role = contrastRoleOf(leaf);
  if (role === undefined) return undefined;
  const wanted = role === "foreground" ? "background-color" : "color";
  const entries = STYLE_CATALOG as unknown as readonly {
    property: string;
    shape: StyleLeaf;
  }[];
  const found = entries.find(candidate =>
    emitsContrastPartner(candidate.shape, wanted)
  );
  return found?.property;
}

/**
 * Whether a leaf is the one a contrast pair should read its partner from.
 *
 * Exported so the descendant rule can be OBSERVED. Inside
 * {@link contrastPartnerOf} it is invisible: `color` precedes `linkColor` in
 * `STYLE_CATALOG`, so the search returns the right property by array order
 * whether or not the selector is considered, and removing the rule changes no
 * result. A guard nothing can see is one a later edit removes as redundant.
 *
 * The rule itself is worth keeping despite that. Three catalog entries emit
 * `color` and two of them attach to ` a` and ` a:hover`, so the correct answer
 * depends on catalog ORDER unless the selector is read — and order is not
 * something this package should be relying on.
 *
 * A leaf with a descendant styles something INSIDE the block. A block's
 * background and a link's colour are not drawn on top of one another in any
 * way this pairing models, so a ratio between them describes nothing.
 */
export function emitsContrastPartner(
  leaf: StyleLeaf,
  cssProperty: string
): boolean {
  return (
    leaf.kind === "color" &&
    leaf.cssProperty === cssProperty &&
    leaf.descendant === undefined
  );
}

/**
 * How a foreground fares against a background, or `undefined` when either
 * cannot be read.
 *
 * The verdict is the ENGINE's — `checkContrast` — and is never recomputed here.
 * A contrast ratio is a property of two colours rather than of this panel, and a
 * second implementation would drift from the one the compiler and the validator
 * already answer with, silently, because both spellings look correct. What this
 * adds is only the resolution step in front of it, so a pair written as tokens
 * is judged rather than declined: both sides go through
 * {@link colourChannelsOf} first, which is the same resolution the swatch used.
 *
 * `undefined` propagates rather than being softened, and the caller is expected
 * to render NOTHING for it. That is the engine's own reasoning applied one
 * level up: a ratio computed from a colour that was misread, or defaulted, is a
 * number an author will act on. There is no honest approximation of a contrast
 * against `var(--brand)`, whose value is not known until the page renders.
 *
 * Measured against the LIGHT mode value of any token involved, because that is
 * the mode a document with no mode resolves. A site whose dark values differ
 * has a second answer this does not give.
 */
export function contrastOf(
  foreground: StyleValue | undefined,
  background: StyleValue | undefined,
  tokens: SiteTokenSet | undefined,
  mode: TokenMode = "light"
): ContrastResult | undefined {
  // Through the same function the swatch is painted from, so a pair the panel
  // drew two swatches for is a pair this can measure — and a value that shows
  // no swatch shows no figure. Asking `parseColor` separately here would be a
  // second answer to what a value resolves to, and the two would disagree first
  // on tokens, where one of them consults the table and the other does not.
  const fg = colourHexOf(foreground, tokens, mode);
  const back = colourChannelsOf(background, tokens, mode);
  if (fg === undefined || back === undefined) return undefined;
  // A TRANSLUCENT background has no contrast this can compute, because what
  // shows through it is not known here. `checkContrast` composites the
  // background over WHITE, which is a reasonable default for a page and wrong
  // for a block sitting on another block, on a site background, or on a dark
  // canvas — and it fails in the direction that matters: white text on
  // `rgba(0,0,0,.5)` reports as PASSING after white compositing while
  // rendering nearly invisible over a dark backdrop. Withheld rather than
  // reported, for the same reason the engine withholds a figure for a colour it
  // cannot read.
  //
  // A translucent FOREGROUND is fine and is not refused: it composites over the
  // background, which is a colour this does know.
  if (back.a < 1) return undefined;
  return checkContrast(fg, hexOf(back));
}

/**
 * Catalog properties whose value changes what colour actually reaches the eye.
 *
 * A contrast figure is about two colours drawn on top of each other. Each of
 * these puts something else between them or over them: a background image or
 * gradient covers the background colour, `opacity` and `filter` change both,
 * and `mixBlendMode` makes the result depend on what is underneath the node
 * entirely. A ratio computed from the two colour properties alone is then a
 * number about a rendering that does not happen — black text on `#ffffff` with
 * an opaque black gradient over it reports 21:1 and renders black on black.
 *
 * A list rather than a catalog-derived set, and the honest reason is that the
 * catalog does not record this: nothing marks a property as pixel-altering, so
 * there is no structural question to ask. It is therefore a floor rather than a
 * proof — a property added later that also obscures will not appear here until
 * someone adds it — and it errs toward WITHHOLDING, which is the safe direction
 * for a figure an author acts on.
 */
const OBSCURING_PROPERTIES: readonly string[] = [
  "background",
  "backgroundGradient",
  "opacity",
  "filter",
  "mixBlendMode",
  // An INSET shadow is painted over the background and can replace the colour
  // behind the text entirely — black text on `#ffffff` under an opaque black
  // inset shadow reports 21:1 and renders black on black. Counted whether or
  // not the value says `inset`, because telling the two apart means reading
  // the grammar of a shadow, and a `cssValue` leaf is validated for SYNTAX
  // only: the catalog does not decide what a shadow means, so neither can
  // this. An outer shadow therefore withholds a verdict it need not, which is
  // the direction everything else in this list errs in.
  "boxShadow",
];

/**
 * The obscuring properties whose effect reaches every DESCENDANT.
 *
 * A subset, because most of the list above is local: an ancestor's background
 * or gradient is painted BEHIND this node and stops mattering the moment this
 * node paints an opaque one of its own, and a shadow is drawn within the box
 * that declares it. These three are different — `opacity` and `filter`
 * composite the whole rendered subtree, and `mixBlendMode` makes it depend on
 * whatever lies beneath the ancestor — so both of the colours a control is
 * comparing arrive at the eye altered, and the ratio between the two stored
 * values describes a rendering that does not happen.
 *
 * Split from the list rather than reusing it whole, because applying the local
 * entries to ancestors would withhold a verdict for a background nothing can
 * see, on almost every page: a section with a background colour is the ordinary
 * case, and every control inside it would go quiet.
 */
const SUBTREE_OBSCURING_PROPERTIES: readonly string[] = [
  "opacity",
  "filter",
  "mixBlendMode",
];

/**
 * The property standing between this pair, or `undefined` when none is set.
 *
 * Takes a READER rather than the stored values, so the caller keeps ownership
 * of which node, state and breakpoint is being asked about — the same address
 * the control is reading its own value at — and this stays a pure question
 * about a set of property names.
 */
export function contrastObscuredBy(
  valueAt: (property: string) => StyleValue | undefined
): string | undefined {
  return OBSCURING_PROPERTIES.find(property => valueAt(property) !== undefined);
}

/**
 * The property standing between a pair anywhere on this node, or `undefined`.
 *
 * Every state and every breakpoint, not the one address being edited. A base
 * `backgroundGradient` goes on covering the background while a hover rule sets
 * only the two colours, so an address-scoped look sees no gradient and reports
 * a ratio for pixels the gradient hides — the guard failing OPEN, which is the
 * one direction it must not fail in.
 *
 * This OVER-withholds, and that is the deliberate trade: a gradient set only at
 * a narrow breakpoint suppresses the verdict at every width. Answering exactly
 * needs `styleOrigin`, which has already settled tier order, both breakpoint
 * axes, states and specificity — and needs a trace of compiled declarations
 * that nothing supplies to this panel. Between a verdict that is sometimes
 * absent and a verdict that is sometimes wrong, this takes the first.
 *
 * A named class carrying one of these is still not seen, for the same reason,
 * and that limit is not closed here. Nor is a stored breakpoint the site no
 * longer defines: its values never compile, so counting them withholds a
 * verdict that would have been correct. Both err the same way as the rest of
 * this function, which is why neither is treated as urgent.
 */
export function contrastObscuredIn(
  styles: NodeStyles | undefined
): string | undefined {
  return obscuringAnywhereIn(styles, OBSCURING_PROPERTIES);
}

/**
 * What on one node stands over a pair, split by how far it reaches: `local`
 * (a background image or gradient, a shadow) is painted behind the node's
 * content and stops mattering under a child that paints an opaque
 * background of its own; `subtree` (opacity, a filter, a blend) alters
 * everything inside. Any state or width, as {@link contrastObscuredIn} reads.
 */
export function contrastObscuringIn(styles: NodeStyles | undefined): {
  readonly local?: string;
  readonly subtree?: string;
} {
  const subtree = obscuringAnywhereIn(styles, SUBTREE_OBSCURING_PROPERTIES);
  const local = obscuringAnywhereIn(
    styles,
    OBSCURING_PROPERTIES.filter(
      property => !SUBTREE_OBSCURING_PROPERTIES.includes(property)
    )
  );
  return {
    ...(local === undefined ? {} : { local }),
    ...(subtree === undefined ? {} : { subtree }),
  };
}

/**
 * Any of `properties` set at any address on one node, or `undefined`.
 *
 * The sweep both callers need, written once: the node's own verdict asks it
 * over the whole list, and the ancestor walk asks it over the propagating
 * subset. Two copies differing only in which list they close over is the shape
 * that drifts, and the drift would be silent in the failing-open direction.
 */
function obscuringAnywhereIn(
  styles: unknown,
  properties: readonly string[]
): string | undefined {
  // Every tier is tested for being a record before it is enumerated, rather
  // than only for being defined. Styles arrive from storage — a migration, a
  // DTCG import, a hand-edited row — and `documentFrom` admits anything whose
  // `nodes` is an array, so a node holding `styles: { base: null }` reaches
  // here intact. `Object.values(null)` throws, and a throw during render takes
  // the whole Style tab down, which is the failure `documentFrom` exists to
  // prevent: an editor that crashes on open leaves the author no way to repair
  // the value that crashed it.
  //
  // `isPlainRecord` is the ENGINE's own guard, the one its style validator and
  // token emitter apply to the same stored shapes. A local `!== null` would
  // agree with it today and diverge the moment either side learns about arrays
  // or exotic objects — and it already refuses both, which a null check does
  // not.
  if (!isPlainRecord(styles)) return undefined;
  for (const breakpoints of Object.values(styles)) {
    if (!isPlainRecord(breakpoints)) continue;
    for (const values of Object.values(breakpoints)) {
      if (!isPlainRecord(values)) continue;
      const found = properties.find(
        property =>
          Object.hasOwn(values, property) && values[property] !== undefined
      );
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/**
 * An ANCESTOR putting something over this node's pair, or `undefined`.
 *
 * The node's own styles are not the whole rendering. `opacity`, `filter` and
 * `mixBlendMode` on any ancestor composite this node along with everything else
 * inside it, so black text on white beneath a parent at `opacity: 0.1` still
 * measures 21:1 here and reaches the eye at a small fraction of it. That is the
 * guard failing OPEN — reporting a figure that is wrong rather than withholding
 * one — which is the single direction the rest of this file refuses to fail in.
 *
 * Walks by repeated {@link locateNode} rather than by a second traversal of the
 * tree. Children live in named slots rather than one list, so a hand-written
 * walk would be a second implementation of the engine's own descent, and the
 * copy that drifts here goes quiet about an ancestor instead of reporting.
 */
export function contrastObscuredAbove(
  nodes: readonly BlockNode[],
  nodeId: string
): string | undefined {
  // The ids already visited. A document holding a cycle would otherwise spin
  // here forever, and this costs a set membership over values in hand — the
  // guard is cheap precisely because it never has to look anything up.
  const seen = new Set<string>([nodeId]);
  let current = nodeId;
  for (;;) {
    const parent = locateNode(nodes as BlockNode[], current)?.parent;
    if (parent === undefined || seen.has(parent.id)) return undefined;
    seen.add(parent.id);
    const found = obscuringAnywhereIn(
      parent.styles,
      SUBTREE_OBSCURING_PROPERTIES
    );
    if (found !== undefined) return found;
    current = parent.id;
  }
}

/**
 * The contrast at one leaf against its partner, in the order the two are drawn.
 *
 * A control knows its own value and its partner's; which of them is the
 * FOREGROUND is a fact about the leaf. Kept here with {@link contrastRoleOf}
 * rather than at the call site, because the order is not cosmetic:
 * `checkContrast` composites the background over white and then the foreground
 * over that, so passing a translucent pair the wrong way round produces a
 * different number rather than the same one.
 */
export function contrastAtLeaf(
  leaf: StyleLeaf,
  own: StyleValue | undefined,
  partner: StyleValue | undefined,
  tokens: SiteTokenSet | undefined,
  mode: TokenMode = "light"
): ContrastResult | undefined {
  const role = contrastRoleOf(leaf);
  if (role === undefined) return undefined;
  return role === "background"
    ? contrastOf(partner, own, tokens, mode)
    : contrastOf(own, partner, tokens, mode);
}

/**
 * How a ratio reads to an author, at the precision the figure supports.
 *
 * One decimal place, which is what every accessibility tool reports and what
 * the thresholds themselves are written to: 4.5 and 3 and 7. More digits would
 * imply a precision the input does not have, since the ratio moves with the
 * eighth of a percent that rounding a channel introduces.
 *
 * Rounded rather than truncated, so a figure is never reported below what it
 * is — but the LEVEL beside it is the engine's, computed from the unrounded
 * ratio, so a value at 4.49 reads as "4.5" and still reports as failing body
 * text. That pair looks contradictory and is the honest reading: the threshold
 * is on the ratio, not on its display.
 */
export function contrastRatioText(result: ContrastResult): string {
  return `${result.ratio.toFixed(1)}:1`;
}
