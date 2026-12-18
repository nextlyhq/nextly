/**
 * The identity of the SHARED style inputs a page was compiled against.
 *
 * A stored page stylesheet is a cache of a compile, and a cache is sound only
 * when it is keyed on every input that compile used. `fetchPolicyId` keys one of
 * them. Four more are site-level, shared by every page, and can move underneath
 * a stored artifact with nothing noticing:
 *
 * - **breakpoints**, whose ids and bounds decide the at-rules every tier is
 *   emitted under;
 * - **the token prefix**, which renders into every `var(--<prefix><name>)` the
 *   sheet references;
 * - **the named-class library**, whose slugs become the selectors themselves and
 *   whose styles ARE the rules a page carries for them;
 * - **the block-type defaults**, which the compiler emits into this same page
 *   sheet — and emits AFTER the site sheet, so a stale base rule here overrides
 *   an updated one there rather than merely disagreeing with it.
 *
 * When one moves, the newly compiled site sheet and the stored page sheet stop
 * agreeing, and CSS fails silently in exactly the wrong direction: an unresolved
 * custom property invalidates its declaration rather than reporting, and a
 * selector nothing declares simply never matches. The page renders, unstyled in
 * part, with no error anywhere.
 *
 * ## Why this is a digest and `fetchPolicyLabel` is not
 *
 * That function returns the canonical serialization ITSELF, which is legible and
 * needs no hash. It can afford to because a remote-pattern list is short. This
 * one cannot: a class library is bounded at `MAX_NAMED_CLASSES` entries whose
 * slugs alone reach `MAX_NAMED_CLASS_NAME_LENGTH`, and each carries its whole
 * style envelope — so the serialization runs to hundreds of kilobytes at the
 * ceiling, and it would be stored on EVERY page artifact rather than once.
 *
 * So the stamp is a digest over that serialization. The canonicalisation is
 * unchanged and keeps every rule the label established, because that is where
 * correctness lives — hashing is a lossy projection over the string and does not
 * excuse a weaker string.
 *
 * ## Why the digest is not cryptographic
 *
 * The question this answers is "did the shared inputs move", not "is this stamp
 * authentic". Nothing is gained by forging a collision: the worst a collision
 * does is skip a recompile that would have produced the same sheet, and an
 * attacker who can write the site's class library has already changed the CSS
 * directly. Against that threat model a cryptographic hash buys nothing and
 * costs a great deal — `node:crypto` is not among this package's three allowed
 * runtime imports, and `crypto.subtle` is asynchronous while every caller here
 * is not.
 *
 * The digest is the engine's own `hashId` rather than one written here. It
 * already content-addresses a compiled site sheet, so this is the question it
 * was built for, and it states its own non-cryptographic bound. A second hash
 * beside it would be a second answer to how this repository fingerprints
 * compiled CSS.
 *
 * @module shared-style-inputs
 */
import {
  namedClassesRead,
  MAX_NAMED_CLASS_NAME_LENGTH,
  MAX_SCANNED_KEYS,
  MAX_VALUE_LENGTH,
  breakpointContexts,
  hashId,
  isPlainRecord,
  orderedNamedClasses,
  safeTokenPrefix,
  STYLE_STATES,
} from "@nextlyhq/blocks-engine";
import type { StyleCompileContext } from "@nextlyhq/blocks-engine";

/**
 * The inputs this module reads, which is less than a compile context holds.
 *
 * Narrowed so a caller can stamp without constructing one, and so the fields
 * that DO decide a stamp are visible in one place rather than inferred from a
 * much larger interface.
 */
export type SharedStyleInputs = Pick<
  StyleCompileContext,
  | "breakpoints"
  | "namedClasses"
  | "tokenPrefix"
  | "blockBases"
  // The parts tier, for exactly the reason `blockBases` is here: a block
  // adding or changing a part changes the CSS `compilePageCss` emits, and a
  // stamp that cannot see it hands back the artifact compiled before the
  // change. The new rules then never appear until some unrelated input moves.
  | "blockParts"
  // The typographic baseline is part of the IDENTITY, not merely of the
  // compile. A host replacing it changes what every heading and paragraph
  // renders as, and a stored sheet compiled against the old one is wrong in a
  // way nothing downstream can detect — so it has to move the stamp, exactly as
  // a changed `blockBases` does. `ENCODING` moved to `v3` for the neighbouring
  // reason: a sheet stored before this field existed was compiled without the
  // baseline at all, and is refused rather than served.
  | "elementBases"
  // The heading and caption rows, written apart from the element baseline on
  // the elements that wear no text style. A row moving changes every heading
  // on the page, so it has to move the stamp as the baseline does.
  | "elementRows"
  | "previewContainer"
  // A preview sheet's selectors DIFFER from a published sheet's — each
  // interaction state gains a forceable form — so the two cannot share a
  // stored artifact. Present here for the same reason `previewContainer` is:
  // an artifact compiled one way and served the other is wrong in a way
  // nothing downstream can detect.
  //
  // No `ENCODING` bump goes with it. The field is optional and absent means
  // exactly what it meant before, so every artifact already stored stays valid
  // for the contexts that produced it; only a caller that turns it ON computes
  // a different identity, which is the point.
  | "previewStates"
  // The space a container type puts between its children. A block changing
  // its `childGap` changes the rules `compilePageCss` writes for every page
  // holding one, so it has to move the stamp as `blockBases` does.
  | "childGaps"
  // Custom CSS: which checker judged it, and the site's own. A sheet compiled
  // under one checker draws what that checker accepted, and the site's CSS is
  // drawn into every page's sheet, so either moving changes the sheet.
  | "customCss"
>;

/**
 * A value the stamp may read fields from without dereferencing a non-object.
 *
 * Deliberately wider than the engine's `isPlainRecord`, used below, which
 * answers a different question. This one asks whether a stored entry has fields
 * to read at all — the same latitude `orderedNamedClassPositions` takes when it
 * reads `orderIndex` off whatever the library happens to hold. That one asks
 * whether a value is a STRUCTURE the compiler descends into, and a class
 * instance has fields while being nothing the compiler reads.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * The generation of the input-to-CSS mapping this stamp identifies.
 *
 * A stamp answers "would this compile to the same stylesheet". Two things decide
 * that answer, and BOTH belong here:
 *
 * - what this module serializes, and how. A change makes old stamps describe a
 *   different question, so comparing them reuses artifacts nobody re-judged.
 * - what the COMPILER emits from that serialization. A stamp keys on inputs, so
 *   it cannot see the compiler treating the same inputs differently — a value
 *   the compiler starts refusing, a rule it stops writing, a selector it spells
 *   another way. The inputs are unchanged, the stamp matches, and the stored
 *   sheet is served for a compile that would no longer produce it.
 *
 * The second is the one with no other guard: nothing else in an artifact records
 * which compiler wrote it. So bump this whenever a release changes what the
 * compiler emits for inputs it already accepted, not only when this file
 * changes. It costs one recompile per artifact, which is the safe direction —
 * the unbumped alternative is a stale stylesheet served indefinitely, silently.
 *
 * `v5`: a part may take properties from a wrapping root, and the compiler
 * writes those declarations on the part, off the wrapper. A sheet stored
 * before wrote a wrapped image's corners and proportion on its root, which the
 * renderer now gives the image's look as well, so it is refused, not served.
 *
 * `v6`: one spacing model. A sheet stored for a site on the classic model
 * carries the old heading and paragraph margins and no container gap, and a
 * read with no compile context judges a stored sheet by this encoding alone,
 * so only a new one keeps that sheet from being served on such a read.
 *
 * `v7`: a contained block is padded in, not narrowed. Every inline padding is
 * written as at least the containment inset. A sheet stored before wrote an
 * author's side padding as the bare value, which outweighs the containment and
 * lets the content run past the content width, so it is refused, not served.
 *
 * `v8`: a flex item, and a block taken out of the flow, carry flags
 * the containment inset reads. A sheet stored before has neither, so a
 * contained item in a row is inset from the whole row: refused, not served.
 *
 * `v9`: a flex item that fills its row, and the children of a
 * `display: contents` wrapper, carry flags of their own. A sheet stored
 * before has neither: refused, not served.
 *
 * `v10`: a container may hold its content to a width of its own. The site
 * sheet's content-width rule reads `--nx-content-width` before the site's
 * width, and its reset sets that property to the site's width on every
 * element, so a width of one container stays its own. A sheet stored before
 * reads the site's width alone: refused, not served.
 *
 * `v11`: a site with dark values states its `color-scheme` in each token
 * block, light on the root and the light marker, dark in both dark blocks, so
 * the browser draws checkboxes, radios and scrollbars in the scheme the colours
 * are in. A sheet stored before states none, and a dark page draws them light:
 * refused, not served.
 *
 * `v12`: the links inside a container take its text colour. For each rule
 * giving a container a text colour, while the site's Links row sets none, the
 * compiler writes a zero-specificity rule making the links inside inherit it.
 * A sheet stored before has none, and its links keep the browser's colour in
 * a dark section: refused, not served.
 *
 * `v13`: a disclosure icon stored as "browser" draws the plus in the title
 * row, as the Accordion's default now does, where it restored the browser's
 * own marker. A sheet stored before (a shared style holding it) keeps the
 * marker: refused, not served.
 *
 * `v14`: an Accordion question draws its blocks in a body after its title,
 * which holds no box of its own until the question is arranged, and a part
 * that takes its block's `display` is where the child gap spaces the blocks.
 * A sheet stored before has neither the body's default nor that spacing, so
 * a question's blocks would lose the space between them: refused, not
 * served.
 *
 * `v15`: a linked Box, Card or Column's own Default Position is written as
 * Relative, so its stretched link fills it. A sheet stored before writes
 * `position: static`, and the link's click area reaches past the card:
 * refused, not served.
 *
 * `v16`: a gap set on a container whose blocks are in block flow is the
 * space above each block after the first (`style/flow-gap` in the engine),
 * where it reached none of them. A sheet stored before keeps the type's
 * default gap there, and the published page disagrees with the editor:
 * refused, not served.
 *
 * `v17`: the baseline of the elements text is drawn as (headings, paragraphs,
 * quotes, lists, figures, links, captions) weighs one element,
 * `:where(.nx-pb-page) h1`, where it weighed one class. A sheet stored before
 * writes it at `0-1-0`, so a block's own class rule loses to it on order:
 * refused, not served.
 *
 * `v18`: a heading or caption wearing a text style no longer takes its
 * level's Site text row: the rows are written apart from the baseline, on
 * the elements that wear no text style. A sheet stored before lays the row
 * under the text style, so a silent part of it (a case, a font) leaks
 * through: refused, not served.
 */
const ENCODING = "v18";

/**
 * Whether a stored stamp was written under the current {@link ENCODING}.
 *
 * Answerable from the stamp alone, so a read with no compile context, which
 * cannot rebuild a stamp to compare against, can still refuse a sheet the
 * compiler before this encoding wrote. Absent and unidentified stamps carry no
 * encoding and answer `true`: they are judged where a context exists, as
 * before.
 */
export function stampedUnderCurrentEncoding(
  stamp: string | undefined
): boolean {
  if (stamp === undefined || stamp === UNIDENTIFIED_SHARED_INPUTS) return true;
  return stamp.startsWith(`${ENCODING}:`);
}

/**
 * The identity of shared inputs that decline to identify themselves.
 *
 * Deliberately not valid digest output: every stamp this module produces is
 * the encoding above followed by `:` and a base-36 digest, and this contains
 * neither separator nor digest, so no stored stamp can equal it. That makes "compiled when the inputs were unknowable" mean
 * recompile every time.
 *
 * The asymmetry that forces a sentinel rather than absence is the one
 * `UNIDENTIFIED_FETCH_POLICY` already documents: absence is ALSO the honest
 * stamp for a compile with no shared inputs at all, so the two would compare
 * equal while meaning opposite things — and the artifact that loses is the one
 * compiled under real inputs, which would be reused under none.
 *
 * Storage-safe on purpose: it is written onto a recompiled artifact and into a
 * JSON column, so it carries no control characters.
 */
export const UNIDENTIFIED_SHARED_INPUTS = "unidentified-shared-inputs";

/**
 * How deep a stored value is read before the reading stops.
 *
 * Generous by design and still finite. The compiler reads a style envelope four
 * levels down — state, breakpoint, declaration, then the declaration's own value
 * — so nothing it can emit lives anywhere near this, and two values differing
 * only below it compile identically. What the bound buys is that a settings
 * record nesting itself thousands deep costs a truncated reading rather than a
 * stack overflow, which would take down every page on the site.
 */
const MAX_ENVELOPE_DEPTH = 32;

/**
 * A total, structural reading of one stored value.
 *
 * `JSON.stringify` is what this replaces, and it was the wrong instrument in
 * both directions. It THROWS on a value the compiler reads perfectly well: a
 * cycle under an unrecognised state is skipped by `compilePageCss` — which
 * iterates the states it knows and never descends into one it does not — so the
 * page compiles while a stamp taken with `JSON.stringify` fails the render
 * outright. And catching that throw is no answer either: one constant for every
 * unreadable envelope makes two libraries that emit DIFFERENT css stamp alike,
 * which reuses a stale sheet forever — a silent wrong page, where the throw was
 * at least loud.
 *
 * So the reading is total instead. A cycle is recorded as a cycle and the walk
 * continues, which keeps every difference outside it: two envelopes differing
 * only in a colour beside a self-referential value still stamp apart, and the
 * colour is exactly what the compiler emits from them.
 *
 * `ancestors` holds the path currently being walked, not everything seen, and
 * entries are removed on the way back out. A set of everything seen would mark
 * the second reference to one shared object as a cycle, and a library that
 * reuses one style object across two classes is ordinary rather than corrupt.
 *
 * Own enumerable keys, sorted — the same reading `boundedKeys` performs in the
 * compiler, so a record's key order in storage moves neither the CSS nor this.
 *
 * The split across four functions follows what the reading has to DO rather than
 * being a tidying. This one decides which KIND a value is, and only a structure
 * can recur, close a cycle or reach the depth bound; {@link leafText} writes the
 * values that cannot; {@link sequenceText} and {@link recordText} each read one
 * kind of structure, and each carries the width bound for its own shape.
 */
function structuralText(
  value: unknown,
  ancestors: Set<object>,
  depth: number,
  reading: Reading
): string {
  if (typeof value !== "object" || value === null) return leafText(value);
  if (ancestors.has(value)) return "<cycle>";
  if (depth >= MAX_ENVELOPE_DEPTH) return "<deeper>";
  ancestors.add(value);
  try {
    if (Array.isArray(value))
      return sequenceText(value, ancestors, depth, reading);
    // Only a PLAIN record is a structure. The compiler descends with
    // `isPlainRecord` and treats anything else — a Map, a Date, a class
    // instance — as a value it cannot write, reporting it and emitting nothing.
    // Two of them therefore produce identical css, and reading their fields here
    // would invalidate artifacts over a difference no stylesheet can show.
    if (!isPlainRecord(value)) return "<opaque>";
    return recordText(value, ancestors, depth, reading);
  } finally {
    ancestors.delete(value);
  }
}

/** A sequence, read in stored order, which is the only order it has. */
function sequenceText(
  items: readonly unknown[],
  ancestors: Set<object>,
  depth: number,
  reading: Reading
): string {
  // Bounded exactly as a record is, and for the same reason: an array is a
  // stored value like any other and nothing validated its length.
  if (items.length > MAX_SCANNED_KEYS) return overWide(reading);
  const parts: string[] = [];
  for (let index = 0; index < items.length; index += 1) {
    parts.push(memberText(() => items[index], ancestors, depth, reading));
  }
  return `[${parts.join(",")}]`;
}

/** A record, read by its own enumerable keys in sorted order. */
function recordText(
  record: Record<string, unknown>,
  ancestors: Set<object>,
  depth: number,
  reading: Reading
): string {
  // Counted before anything materialises the key list, because `Object.keys` on
  // a record with a million entries has already paid the cost this bound exists
  // to refuse.
  if (ownKeyCount(record, MAX_SCANNED_KEYS + 1) > MAX_SCANNED_KEYS)
    return overWide(reading);
  return `{${Object.keys(record)
    .sort()
    .map(
      key =>
        `${JSON.stringify(key)}:${memberText(() => record[key], ancestors, depth, reading)}`
    )
    .join(",")}}`;
}

/**
 * One value the walk does not descend into, written so no two kinds collide.
 *
 * Markers are unquoted while every string is quoted, which is what keeps them
 * disjoint: a stored value of `"<cycle>"` reads as `"<cycle>"` and a real cycle
 * reads as `<cycle>`, so neither can be mistaken for the other.
 */
function leafText(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      // Bounded where the compiler bounds it. A style value past
      // `MAX_VALUE_LENGTH` is refused before parsing and emits no declaration,
      // so two of them produce identical CSS — carrying both in full invalidated
      // a byte-identical sheet over a suffix nothing reads, and put an
      // arbitrarily large allocation into every cache check.
      //
      // One character past the limit, which is what separates a value AT it —
      // emitted, and preserved here in full — from one over it. Written as a
      // slice rather than a branch because `slice` returns the string unchanged
      // when it is shorter, so the ordinary case pays nothing.
      //
      // Applied to every string rather than to declaration values alone: the
      // walk carries no notion of where it is, which is what keeps it from
      // becoming a second reading of the envelope.
      //
      // That is sound only because no string the compiler emits can exceed the
      // longest one this keeps. It is a claim about the COMPILER rather than
      // about the positions a string is reachable from, and the engine states it
      // as data: `EMITTABLE_STRING_BOUNDS` lists every bound on a string it can
      // write, and `shared-style-inputs.test.ts` asserts each is at or under
      // `MAX_VALUE_LENGTH`.
      //
      // Read from that list rather than named here, so a bound added to the
      // compiler is covered without this file or its test being edited. A list
      // restated at the consumer is a copy of the producer's set with nothing
      // keeping the two in step.
      //
      // The label's other fields are carried whole and are subject to none of
      // this: an unbounded string there costs allocation, not correctness,
      // because it is never truncated and so can never make two inputs agree.
      return JSON.stringify(value.slice(0, MAX_VALUE_LENGTH + 1));
    case "number":
    case "boolean":
      // `String`, not `JSON.stringify`, which writes `null` for NaN and for both
      // infinities and would therefore stamp three distinct stored numbers, and
      // a stored `null`, identically.
      return String(value);
    case "bigint":
      // Suffixed, so `1n` and `1` stay apart. `JSON.stringify` throws on this
      // one rather than losing it, which is the failure this walk exists to end.
      return `${String(value)}n`;
    case "undefined":
      // Kept apart from `null`, because the compiler keeps them apart: a
      // breakpoint whose value is `undefined` is a node saying nothing about it,
      // while a stored `null` is a malformed value it reports.
      return "undefined";
    default:
      // A symbol or a function. Neither survives storage nor reaches CSS, so
      // they need to be distinguishable from a value that does, and no more.
      return `<${typeof value}>`;
  }
}

/**
 * Whether one whole reading met a record too wide to be read.
 *
 * Carried rather than returned, because the answer is not about the value being
 * read — it is about whether the INPUTS as a whole can still be identified, and
 * that is decided by the outermost caller.
 */
interface Reading {
  overWide: boolean;
}

/**
 * How many own keys a record has, counted no further than it needs to be.
 *
 * The same bounded enumeration `boundedKeys` performs in the compiler, without
 * building the array: the only question here is whether the record is wider
 * than the compiler will read, and the answer is known at key 257.
 */
function ownKeyCount(record: Record<string, unknown>, stopAt: number): number {
  let count = 0;
  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue;
    count += 1;
    if (count >= stopAt) break;
  }
  return count;
}

/**
 * A record wider than the compiler reads, which makes the whole reading refuse.
 *
 * TRUNCATING here would be unsound in the silent direction: the compiler reaches
 * a state or a breakpoint by NAME, so a key sorted past any cut is still emitted,
 * and two libraries differing only there would stamp alike. Refusing to identify
 * the inputs at all costs a recompile per render on a settings row this wide,
 * which nothing legitimate produces — an envelope holds four states, a state map
 * holds one entry per breakpoint, and a declaration record holds one per CSS
 * property this engine knows.
 */
function overWide(reading: Reading): string {
  reading.overWide = true;
  return "<over-wide>";
}

/**
 * One member of a structure, read behind a guard.
 *
 * A property whose getter throws is one the compiler cannot read either. The
 * failure is confined to that member rather than failing the whole envelope, so
 * everything beside it still reaches the stamp.
 */
function memberText(
  read: () => unknown,
  ancestors: Set<object>,
  depth: number,
  reading: Reading
): string {
  try {
    return structuralText(read(), ancestors, depth + 1, reading);
  } catch {
    return "<unreadable>";
  }
}

/** The same reading, started fresh. */
function structural(value: unknown, reading: Reading): string {
  return structuralText(value, new Set<object>(), 0, reading);
}

/**
 * One class's styles, reduced to a digest of their whole structural reading.
 *
 * DIGESTED rather than carried, because the label holds one entry per class and
 * a library runs to `MAX_NAMED_CLASSES`: carrying the envelopes would build a
 * string the size of the site's whole class configuration on every render, and
 * then hash that.
 *
 * Digested rather than TRUNCATED, which is what this did first and was strictly
 * worse. Truncating the serialized text bounds the label but not the work — the
 * whole string is materialised before anything can slice it — so it paid the
 * allocation anyway and gave up sensitivity for it: two envelopes differing only
 * past the cut, at the same length, stamped alike while the compiler emitted
 * different CSS. Hashing bounds the label the same way and every character
 * reaches the digest.
 */
function styleEnvelope(styles: unknown, reading: Reading): string {
  return hashId(structural(emittableStates(styles), reading));
}

/**
 * One envelope reduced to the states the compiler can emit from.
 *
 * `compilePageCss` iterates `STYLE_STATES` and never reaches a key outside it —
 * an unrecognised one costs a warning naming the key and nothing else. So two
 * envelopes differing only under `styles.junk` compile to the same CSS, and
 * reading the whole object rejected every stored artifact over a difference no
 * stylesheet can show.
 *
 * The list is IMPORTED rather than restated, which is what makes this a
 * projection rather than a second reading of the envelope: if the engine learns
 * a state, this follows without being edited. That is the same argument the
 * class ordering and the breakpoints already make, and it is the reason this
 * file would otherwise have refused to walk the envelope at all.
 *
 * It reaches ONE level. A property the catalog does not recognise is emitted by
 * nothing either, and is not excluded here — knowing which properties those are
 * needs the catalog and, for a value, the compile this identity exists to avoid.
 * The residue is over-invalidation, which costs a recompile and cannot show a
 * stale page.
 */
function emittableStates(styles: unknown): unknown {
  if (!isPlainRecord(styles)) return styles;
  try {
    const emitted: Record<string, unknown> = {};
    for (const state of STYLE_STATES) {
      const value = styles[state];
      if (value !== undefined) emitted[state] = value;
    }
    return emitted;
  } catch {
    // A state whose getter throws. The whole envelope goes to the walk instead,
    // which confines the failure to the member rather than losing the rest.
    return styles;
  }
}

/**
 * One class, reduced to what reaches the stylesheet — which is all of it.
 *
 * Every field decides output: `slug` becomes the selector, `orderIndex` decides
 * which class wins where two apply, `styles` are the declarations themselves,
 * and `id` is what a document references and what the emitted class map keys.
 * This is why the serialization is large and therefore why `styles` is digested.
 *
 * The other three are carried whole rather than digested, so the label stays
 * legible enough to answer WHICH class moved — which is the question it exists
 * to answer — and they are safe to carry raw because the reading above is total.
 */
/**
 * A class id or slug, read no further than the compiler reads it.
 *
 * The engine bounds both, twice and deliberately: `isUsableNamedClass` tests
 * LENGTH before pattern, so a slug of megabytes is rejected without being
 * scanned, and `orderedNamedClassPositions` compares only the first
 * `MAX_NAMED_CLASS_NAME_LENGTH + 1` characters for the same reason. Reading the
 * raw string here would copy it into this label and then again into the outer
 * one, on every render, for a class the compiler discards by length before it
 * looks at anything else.
 *
 * One character past the limit, which is the same slice the engine takes: it is
 * what separates a name at the limit from one over it, and a name over it takes
 * its whole class out of the stylesheet — so nothing beyond that character can
 * reach CSS, and two oversized names sharing a prefix compile identically.
 */
function boundedName(value: unknown, reading: Reading): string {
  if (typeof value !== "string") return structural(value, reading);
  return structural(value.slice(0, MAX_NAMED_CLASS_NAME_LENGTH + 1), reading);
}

function classParts(entry: unknown, reading: Reading): unknown {
  // A malformed entry is reduced rather than dereferenced. This library is one
  // site-settings record read on every page render, and it arrives whether or
  // not anything validated it — `compilePageCss` treats a corrupt entry as
  // untrusted and skips it with a warning rather than failing the render, and a
  // stamp that threw on the same row would take down every page on the site
  // instead of costing one class its styling.
  //
  // Reduced to its own reading rather than to a hole, so a corrupt entry still
  // occupies its position AND stays distinguishable from a differently corrupt
  // one: dropping it would let a library gain a bad row and stamp identically.
  if (!isRecord(entry)) return structural(entry, reading);
  return [
    boundedName(entry.id, reading),
    boundedName(entry.slug, reading),
    structural(entry.orderIndex, reading),
    styleEnvelope(entry.styles, reading),
    // The block type a look is bound to decides its cascade tier and which
    // nodes take its class, so it is part of the identity. Spread, so a
    // class with no binding stamps exactly as before.
    ...(entry.blockType === undefined
      ? []
      : [["look", boundedName(entry.blockType, reading)]]),
    // A block's own look edits its type's base instead of being a class, so
    // the mark moves the stamp. Spread, so every other class stamps as before.
    ...(entry.isDefault === undefined
      ? []
      : [["own-look", structural(entry.isDefault, reading)]]),
    // The ★ mark writes the look again for its type's blocks that wear no
    // look, so moving it moves the stamp: a page saved before the move is
    // compiled again rather than served with the old default. Spread, so
    // every class without it stamps as before.
    ...(entry.starred === undefined
      ? []
      : [["starred", structural(entry.starred, reading)]]),
    // A text style's role decides its tier and the name it is written under,
    // so a class becoming one moves the stamp and a stored sheet written for
    // the shared style is compiled again. Spread, so a class with no role
    // stamps exactly as before.
    ...(entry.role === undefined
      ? []
      : [["role", structural(entry.role, reading)]]),
  ] as unknown;
}

/**
 * The canonical serialization the stamp is taken over.
 *
 * Exported because a digest that changed with no way to say why is the standing
 * failure mode of a cache key: when an artifact recompiles unexpectedly, this is
 * what answers which input moved. It is not written to storage — the stamp is.
 *
 * Members are written out in a fixed order rather than serialized from an
 * object, so two equal inputs cannot serialize differently because they were
 * built in a different order. An absent field and an empty one stay apart, which
 * matters for `tokenPrefix`: unset means the engine's own default, and `""`
 * means a site that deliberately declared no prefix, and those compile to
 * different custom-property names.
 *
 * Every member that came from storage is reduced by the walk above BEFORE this
 * composes them, which is what makes the composition safe to do with
 * `JSON.stringify` — and therefore what keeps the label parseable. Reducing
 * first rather than composing first is the whole difference: a class whose `id`
 * is a circular value is one `compilePageCss` skips with a warning, and a label
 * that handed that value to `JSON.stringify` would throw and take the page down
 * before the forgiving compiler ever ran.
 */
export function sharedStyleInputsLabel(inputs: SharedStyleInputs): string {
  return labelFor(inputs, { overWide: false });
}

function labelFor(inputs: SharedStyleInputs, reading: Reading): string {
  // Bounded exactly as the compiler bounds it. `compilePageCss` reads only the
  // first `MAX_NAMED_CLASSES` entries, so entries past that cap reach no
  // stylesheet and must not move a stamp — and an oversized settings row must
  // not restore, here, the unbounded allocation the compiler's cap exists to
  // prevent.
  const library = Array.isArray(inputs.namedClasses) ? inputs.namedClasses : [];
  return JSON.stringify([
    ENCODING,
    // The ENGINE'S normalised answer, not the stored axes. `breakpointContexts`
    // drops a definition whose bound is missing or unusable, keeps the first of
    // a duplicated id, sorts each axis and caps it, and gives every survivor the
    // at-rule text itself — so what this reads is the set of queries the sheet
    // is actually emitted under. Stamping the raw axes instead invalidates every
    // artifact on the site when someone adds a breakpoint the compiler discards,
    // for CSS that does not change by a byte, and lets a corrupt oversized axis
    // restore the unbounded per-render scan the compiler's cap exists to
    // prevent. Read rather than restated, for the reason the class ordering is:
    // a second copy of those rules drifts from the one that decides the output.
    //
    // That the scan is bounded is the ENGINE'S property, not one arranged here:
    // `breakpointContexts` slices the stored axis before it sorts, so this call
    // costs what compilation costs. Reading it and calling that bounded would
    // otherwise be a claim about a function this file does not own.
    // Emitted UNDER THE PREVIEW OPTION, so a preview compile and a published one
    // can never carry the same identity.
    //
    // Folded into this element rather than appended as another, which is what
    // keeps a published stamp byte-identical: the option is absent there, the
    // contexts are what they always were, and nothing about this array's shape
    // moved. Appending a slot would have invalidated every artifact on the site
    // to record a field that is unset on all of them.
    //
    // Without it, `resolvePageStyles` — which is exported, and returns a
    // storable `PageStyles` — hands back preview CSS stamped as published. Reuse
    // then serves `@container` rules to a live page that has no such container,
    // and every responsive rule stops matching.
    breakpointContexts(inputs.breakpoints, {
      ...(inputs.previewContainer === undefined
        ? {}
        : { previewContainer: inputs.previewContainer }),
    }),
    // The prefix tokens are actually WRITTEN under, not the one that was stored.
    // `safeTokenPrefix` maps unset, malformed and reserved prefixes alike to the
    // engine's default, so all of them emit identical `var(--site-*)` references
    // — and stamping the raw setting recompiles every page on the site when one
    // rejected spelling is replaced by another. A non-string is passed as absent
    // because it resolves to that same default.
    safeTokenPrefix(
      typeof inputs.tokenPrefix === "string" ? inputs.tokenPrefix : undefined
    ).prefix,
    // Ordered by the ENGINE'S own comparator rather than as stored, because the
    // compiler sorts the library before emitting it — so two storage orders of
    // the same classes produce identical CSS and must produce identical stamps.
    // Imported rather than restated: a comparator copied here would drift from
    // the one that decides the output, and the drift would be silent in both
    // directions.
    // The slice the compiler reads, looks under their own cap included.
    orderedNamedClasses(namedClassesRead(library)).map(entry =>
      classParts(entry, reading)
    ),
    // The block-type defaults, which the renderer resolves beside the other
    // three and the compiler emits into this very sheet. Keyed by type, so the
    // reading of the record is stable only if the keys are — hence the sort,
    // which is the one place order is imposed rather than preserved: a record
    // has no meaningful order and two equal sets must not stamp apart.
    //
    // Each base goes through the SAME reduction a class envelope does. They are
    // style envelopes of the same shape, arriving from the same untrusted place
    // — a block package's declaration or a stored site record — and carrying one
    // of them raw would put a value the reduction exists to survive back into
    // the label.
    blockBaseParts(inputs.blockBases, reading),
    // The element tier, through the SAME reduction, for the reason the block
    // tier is here: two contexts differing only in their `h1` default compile
    // to different stylesheets, and a stamp that cannot see the difference
    // hands the first one's sheet to the second.
    blockBaseParts(inputs.elementBases, reading),
    // The rows apart from the baseline, through the same reduction. A fixed
    // slot, which moves every stamp; `v18` moves them anyway.
    blockBaseParts(inputs.elementRows, reading),
    // The parts tier. SPREAD rather than held in a fixed slot, the same care
    // `previewStates` and `previewContainer` take: while no block declares a
    // part this array's shape is exactly what it was, so every artifact already
    // stored keeps its stamp. A fixed slot would have invalidated every page on
    // the site to record a field unset on all of them — and the moment a block
    // does declare one, the element appears and the stamp moves, which is the
    // whole point.
    ...(blockPartsPresent(inputs.blockParts)
      ? [blockPartsParts(inputs.blockParts, reading)]
      : []),
    // Each container type's child gap, sorted by type for the reason the block
    // tier is. A fixed slot, which moves every stamp, and that is intended:
    // `v4` is the compiler that writes these gaps at all.
    childGapParts(inputs.childGaps, reading),
    // A preview sheet gives every interaction state a forceable form, so its
    // selectors are not the published ones and the two must not share a stored
    // artifact. Without this, `resolvePageStyles` — exported, and returning a
    // storable `PageStyles` — hands back preview CSS stamped as published, and
    // a live page is served rules carrying a class nothing on it will ever set.
    //
    // SPREAD rather than appended as a slot, which is the same care
    // `previewContainer` takes one element up: absent, this array's shape is
    // exactly what it was, so every artifact already stored keeps its stamp.
    // A fixed slot would have invalidated every page on the site to record a
    // field that is unset on all of them.
    ...(inputs.previewStates === true ? ["preview-states"] : []),
    // Custom CSS, SPREAD for the reason `previewStates` is: with no checker the
    // compile draws none, and every artifact stored for such a page keeps its
    // stamp. With one, the stamp moves, so a sheet stored before a host passed
    // its checker is compiled once more with the custom CSS it now draws, and
    // again whenever the checker or the site's CSS changes. The page's and the
    // blocks' CSS are in the document, which the sheet is compiled from, so
    // they need no place here. The site's is kept as a digest: it is drawn on
    // every page and may be long.
    ...(inputs.customCss === undefined
      ? []
      : [
          [
            "custom-css",
            String(inputs.customCss.id),
            hashId(
              typeof inputs.customCss.site === "string"
                ? inputs.customCss.site
                : ""
            ),
          ],
        ]),
  ]);
}

/** True if any block declares any part, so the tier can affect the sheet. */
function blockPartsPresent(
  blockParts: SharedStyleInputs["blockParts"]
): boolean {
  // A type present with an EMPTY record emits nothing, so it must not move a
  // stamp — the same reasoning that keeps a discarded breakpoint out of the
  // identity above.
  return Object.values(blockParts ?? {}).some(
    parts => Object.keys(parts ?? {}).length > 0
  );
}

/**
 * Each block's parts, keyed by type and then by part name, reduced as classes
 * are.
 *
 * Both levels sorted for the reason the block tier's single level is: a record
 * has no meaningful order, and two equal sets must not stamp apart. The part's
 * envelope goes through the SAME reduction, because it is a style envelope of
 * the same shape arriving from the same untrusted place.
 */
function blockPartsParts(
  blockParts: SharedStyleInputs["blockParts"],
  reading: Reading
): unknown[] {
  const byType = blockParts ?? {};
  return Object.keys(byType)
    .sort()
    .map(type => {
      const parts = byType[type] ?? {};
      return [
        structural(type, reading),
        Object.keys(parts)
          .sort()
          .map(name => partEntry(name, parts[name], reading)),
      ];
    });
}

/**
 * One part as the stamp reads it: its name, its defaults, and what it takes
 * from a wrapping root, which decides the element its routed declarations land
 * on. The route is read only when declared, so a part declaring none stamps as
 * it did before routing existed.
 */
function partEntry(
  name: string,
  part: SharedStyleInputs["blockParts"] extends
    | Readonly<Record<string, Readonly<Record<string, infer P>>>>
    | undefined
    ? P | undefined
    : never,
  reading: Reading
): unknown[] {
  const takes: unknown = part?.takesFromRoot;
  return [
    structural(name, reading),
    styleEnvelope(part?.baseStyles, reading),
    ...(takes === undefined ? [] : [structural(takes, reading)]),
  ];
}

/** Each container type's child gap, in a fixed key order, read structurally. */
function childGapParts(
  childGaps: SharedStyleInputs["childGaps"],
  reading: Reading
): unknown[] {
  const gaps = childGaps ?? {};
  return Object.keys(gaps)
    .sort()
    .map(type => [structural(type, reading), structural(gaps[type], reading)]);
}

/** Each block type's defaults, in a fixed key order, reduced as classes are. */
function blockBaseParts(
  blockBases: SharedStyleInputs["blockBases"],
  reading: Reading
): unknown[] {
  const bases = blockBases ?? {};
  return Object.keys(bases)
    .sort()
    .map(type => [
      structural(type, reading),
      styleEnvelope(bases[type], reading),
    ]);
}

/**
 * The stamp to write onto an artifact and to compare a stored one against.
 *
 * `undefined` when the caller stated no shared inputs at all — which is a real
 * answer meaning "this compile used none", not a refusal. A caller that HAS
 * inputs but cannot name them passes {@link UNIDENTIFIED_SHARED_INPUTS} instead,
 * and every stored artifact then reads as compiled under other inputs.
 */
export function sharedStyleInputsId(
  inputs: SharedStyleInputs | undefined
): string | undefined {
  if (inputs === undefined) return undefined;
  const reading: Reading = { overWide: false };
  const label = labelFor(inputs, reading);
  // A settings row too wide to read is not identified rather than partially
  // identified, which is the sentinel's existing meaning: the caller HAS shared
  // inputs and cannot name them, so every stored artifact reads as compiled
  // against others and is recompiled. Partial identification would be the silent
  // failure instead — two libraries differing only in what went unread would
  // stamp alike.
  return reading.overWide
    ? UNIDENTIFIED_SHARED_INPUTS
    : `${ENCODING}:${hashId(label)}`;
}
