/**
 * Carries the looks of one stored line of content over to the line that stands in its place: the
 * texts, links and images of a paragraph, a heading or an item.
 *
 * The two are aligned word by word. A word that stayed keeps its stored text's look, new words take
 * the look of those they replace or stand between, and a link goes on with the settings of the one
 * it continues.
 *
 * @module domains/rich-text/carry-line
 */

import type { RichTextNode } from "@nextlyhq/blocks-engine";
import { isFollowedLink } from "@nextlyhq/blocks-engine/format";

import { isUrlSafe } from "../../shared/lib/rich-text-address";
import { TEXT_FORMAT } from "../../shared/lib/rich-text-markdown-inline";

import { alignWithin, readPairs } from "./align-within";
import { carryImage, type Carrying, childrenOf } from "./carrying";
import { blockLooks, LETTER_CASE, textLooks } from "./looks";
import { imageKey } from "./place-images";
import { partsOf } from "./words";

/** The formats Markdown can't put on a space. */
const DELIMITED =
  TEXT_FORMAT.BOLD | TEXT_FORMAT.ITALIC | TEXT_FORMAT.STRIKETHROUGH;
/** The formats Markdown says: all that are more than how letters show. */
const SAID = ~LETTER_CASE;

// ============================================================
// The units of a line
// ============================================================

/** One character of a line, or one node in it that is not text. */
interface Unit {
  readonly text: string;
  /** What it is to a reader of the Markdown beside its text: equal for equal units. */
  readonly key: string;
  /** The text or other node it is part of. */
  readonly leaf: RichTextNode;
  readonly format: number;
  /** The link around it, whether or not the Markdown says it. */
  readonly link: RichTextNode | undefined;
  readonly isText: boolean;
}

const TEXTS: ReadonlySet<string> = new Set(["text", "tab", "code-highlight"]);

const isLink = ({ type }: RichTextNode): boolean =>
  type === "link" || type === "autolink";

const isSaid = (link: RichTextNode): boolean =>
  isFollowedLink(link) && isUrlSafe(link.url);

/** Names one link apart from others: where it goes, and its title. */
const linkKey = (link: RichTextNode | undefined): string =>
  link && isSaid(link) ? JSON.stringify([link.url, link.title || ""]) : "";

const unitsOf = (
  nodes: readonly RichTextNode[],
  carrying: Carrying,
  link?: RichTextNode
): Unit[] => nodes.flatMap(node => unitsIn(node, carrying, link));

function unitsIn(
  node: RichTextNode,
  carrying: Carrying,
  link: RichTextNode | undefined
): Unit[] {
  const single = (key: string): Unit[] => [
    {
      text: "",
      key: `${key}|${linkKey(link)}`,
      leaf: node,
      format: 0,
      link,
      isText: false,
    },
  ];
  if (carrying.kept.has(node)) {
    return single(`kept ${carrying.names.get(node) ?? "new"}`);
  }
  if (TEXTS.has(node.type) && typeof node.text === "string") {
    return charactersOf(node, node.text, link);
  }
  if (isLink(node)) {
    // The outer one of two that the Markdown says.
    const around = link && isSaid(link) ? link : node;
    return unitsOf(childrenOf(node), carrying, around);
  }
  if (node.type === "linebreak") return single("break");
  return single(`${node.type} ${imageKey(node)}`);
}

function charactersOf(
  leaf: RichTextNode,
  words: string,
  link: RichTextNode | undefined
): Unit[] {
  const format = Number(leaf.format ?? 0);
  const around = linkKey(link);
  const isCode = (format & TEXT_FORMAT.CODE) !== 0;
  const ofLetters = `|${format & SAID}|${around}`;
  const ofSpaces = `|${format & SAID & ~DELIMITED}|${around}`;
  return Array.from(words, text => ({
    text,
    key: !isCode && text.trim() === "" ? ofSpaces : ofLetters,
    leaf,
    format,
    link,
    isText: true,
  }));
}

/** What is aligned: a word, a sign, a space, or one node that is not text. */
interface Part {
  readonly key: string;
  readonly units: readonly Unit[];
}

/** Puts the characters that say the same beside their text together, and divides them into words. */
function partsIn(units: readonly Unit[]): Part[] {
  const parts: Part[] = [];
  for (let from = 0; from < units.length; ) {
    const { key, isText } = units[from];
    let end = from + 1;
    if (!isText) {
      parts.push({ key, units: units.slice(from, end) });
      from = end;
      continue;
    }
    while (units[end]?.isText && units[end]?.key === key) end += 1;
    for (const part of wordsAmong(units.slice(from, end))) {
      parts.push({ key: `${key}|${part.key}`, units: part.units });
    }
    from = end;
  }
  return parts;
}

/** Characters that say the same beside their text, divided into words, signs and spaces. */
function wordsAmong(run: readonly Unit[]): Part[] {
  let at = 0;
  return partsOf(run.map(unit => unit.text).join("")).map(key => {
    const start = at;
    for (let length = 0; length < key.length; at += 1) {
      length += run[at]?.text.length ?? key.length;
    }
    return { key, units: run.slice(start, at) };
  });
}

// ============================================================
// Where each new unit comes from
// ============================================================

/** The stored unit a new one is the same as, or takes its look from. */
type Source =
  | { readonly kind: "same"; readonly unit: Unit }
  | { readonly kind: "look"; readonly leaf: RichTextNode }
  | undefined;

type Sources = Map<Unit, Source>;

const sameAs = (unit: Unit | undefined, sources: Sources): Unit | undefined => {
  const source = unit && sources.get(unit);
  return source?.kind === "same" ? source.unit : undefined;
};

/** A line read from Markdown, with the looks of the stored one. */
export function carryLine(
  before: readonly RichTextNode[],
  after: readonly RichTextNode[],
  carrying: Carrying
): RichTextNode[] {
  const oldParts = partsIn(unitsOf(before, carrying));
  const newParts = partsIn(unitsOf(after, carrying));
  const { same, runs } = readPairs(
    alignWithin(
      oldParts.map(({ key }) => key),
      newParts.map(({ key }) => key),
      carrying.work
    )
  );
  const sources: Sources = new Map();
  for (const { from, to } of same) {
    const old = oldParts[from]?.units ?? [];
    newParts[to]?.units.forEach((unit, i) => {
      const found = old[i];
      if (found) sources.set(unit, { kind: "same", unit: found });
    });
  }
  const unitsAt = (parts: readonly Part[], places: readonly number[]): Unit[] =>
    places.flatMap(place => parts[place]?.units ?? []);
  for (const run of runs) {
    const [first] = run.after;
    if (first === undefined) continue;
    const next = first + run.after.length;
    const beside = [
      newParts[first - 1]?.units.at(-1),
      newParts[next]?.units[0],
    ].map(unit => sameAs(unit, sources)?.leaf);
    const gone = unitsAt(oldParts, run.before);
    carryRun(gone, unitsAt(newParts, run.after), beside, sources, carrying);
  }
  const oldUnits = oldParts.flatMap(({ units }) => units);
  const newUnits = newParts.flatMap(({ units }) => units);
  const links = carryLinks(oldUnits, newUnits, sources, carrying);
  return assemble(newUnits, sources, links);
}

/**
 * New words where others stood. As when typing over a selection, they take the
 * look the old ones had, if those had one look; words put between two others
 * take the look both have. Any other look of the old words is lost.
 */
function carryRun(
  gone: readonly Unit[],
  come: readonly Unit[],
  beside: readonly (RichTextNode | undefined)[],
  sources: Sources,
  carrying: Carrying
): void {
  const left = carryImages(gone, come, sources, carrying);
  const leaves = [
    ...new Set(left.flatMap(({ isText, leaf }) => (isText ? [leaf] : []))),
  ];
  const texts = come.filter(({ isText }) => isText);
  const leaf = oneLookOf(leaves.length > 0 ? leaves : beside);
  // An image or a line break has no use for a text's look.
  if (leaf && texts.length > 0) {
    for (const unit of texts) sources.set(unit, { kind: "look", leaf });
    return;
  }
  for (const lost of leaves) carrying.losses.add(lost, textLooks(lost));
}

/** One of some texts that all have the same look, or nothing. */
function oneLookOf(
  leaves: readonly (RichTextNode | undefined)[]
): RichTextNode | undefined {
  const looks = new Set(leaves.map(lookOf));
  return looks.size === 1 && !looks.has("") ? leaves[0] : undefined;
}

/** Pairs images of one address whose words changed; answers what is left. */
function carryImages(
  gone: readonly Unit[],
  come: readonly Unit[],
  sources: Sources,
  carrying: Carrying
): Unit[] {
  const isImage = ({ leaf }: Unit): boolean =>
    leaf.type === "image" && !carrying.kept.has(leaf);
  // By their address, the last first, so that the first is taken off the end.
  const byAddress = new Map<unknown, Unit[]>();
  for (const unit of gone.filter(isImage).reverse()) {
    const same = byAddress.get(unit.leaf.src);
    if (same) same.push(unit);
    else byAddress.set(unit.leaf.src, [unit]);
  }
  const taken = new Set<Unit>();
  for (const unit of come.filter(isImage)) {
    const old = byAddress.get(unit.leaf.src)?.pop();
    if (!old) continue;
    taken.add(old);
    const leaf = carryImage(old.leaf, unit.leaf, carrying);
    sources.set(unit, { kind: "same", unit: { ...old, leaf } });
  }
  const left = gone.filter(unit => !taken.has(unit));
  for (const { leaf } of left.filter(isImage)) {
    carrying.losses.add(leaf, blockLooks(leaf));
  }
  return left;
}

// ============================================================
// The look of a text
// ============================================================

/** The fields of a text that are its look and not said in Markdown. */
const NOT_LOOK: ReadonlySet<string> = new Set([
  "type",
  "version",
  "text",
  "format",
  "detail",
  "mode",
  "highlightType",
]);

function lookFields(leaf: RichTextNode): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(leaf).filter(([field]) => !NOT_LOOK.has(field))
  );
}

/** A text's look, as a string to compare; `""` when it has none. */
function lookOf(leaf: RichTextNode | undefined): string {
  if (!leaf || textLooks(leaf).length === 0) return "";
  const letterCase = Number(leaf.format ?? 0) & LETTER_CASE;
  return JSON.stringify([letterCase, lookFields(leaf)]);
}

/** A text as it is read, with the look of a stored one. */
const withLook = (leaf: RichTextNode, stored: RichTextNode): RichTextNode => ({
  ...leaf,
  ...lookFields(stored),
  format: Number(leaf.format ?? 0) | (Number(stored.format ?? 0) & LETTER_CASE),
});

// ============================================================
// Links
// ============================================================

type Links = ReadonlyMap<RichTextNode, RichTextNode>;

/**
 * For each new link, the stored one it continues: the one around the same
 * words, else one with the same address or the same words. A stored link that
 * the Markdown shows as plain words continues itself, if all its words do.
 */
function carryLinks(
  oldUnits: readonly Unit[],
  newUnits: readonly Unit[],
  sources: Sources,
  { losses }: Carrying
): Links {
  const { links, left } = linksAroundWords(oldUnits, newUnits, sources);
  const continued = new Set(links.values());
  const alike = new LinksAlike([...left.keys()].filter(isSaid));
  for (const link of new Set(newUnits.flatMap(unit => unit.link ?? []))) {
    if (links.has(link)) continue;
    const old = alike.firstFor(link, continued);
    if (!old) continue;
    continued.add(old);
    links.set(link, old);
  }
  // Links that only went away took their settings with them.
  if (newUnits.some(unit => !sameAs(unit, sources))) {
    for (const link of left.keys()) {
      if (!continued.has(link)) losses.add(link, blockLooks(link));
    }
  }
  return links;
}

/** The links found by the words in them, and how much of each stored one is not in the new line. */
function linksAroundWords(
  oldUnits: readonly Unit[],
  newUnits: readonly Unit[],
  sources: Sources
): {
  links: Map<RichTextNode, RichTextNode>;
  left: ReadonlyMap<RichTextNode, number>;
} {
  const links = new Map<RichTextNode, RichTextNode>();
  const left = new Map<RichTextNode, number>();
  for (const { link } of oldUnits) {
    if (link) left.set(link, (left.get(link) ?? 0) + 1);
  }
  for (const unit of newUnits) {
    const old = sameAs(unit, sources)?.link;
    if (!old) continue;
    left.set(old, (left.get(old) ?? 0) - 1);
    if (unit.link && !links.has(unit.link)) links.set(unit.link, old);
  }
  for (const [old, missing] of left) {
    if (!isSaid(old) && missing === 0) links.set(old, old);
  }
  return { links, left };
}

const labelOf = (link: RichTextNode): string =>
  childrenOf(link)
    .map(({ text }) => text ?? "")
    .join("");

/** Stored links, to be found by their address or their words, each in their order. */
class LinksAlike {
  readonly #places = new Map<RichTextNode, number>();
  readonly #byAddress = new Map<unknown, RichTextNode[]>();
  readonly #byWords = new Map<unknown, RichTextNode[]>();

  constructor(links: readonly RichTextNode[]) {
    links.forEach((link, place) => this.#places.set(link, place));
    // The last first, so that the first is taken off the end.
    for (const link of [...links].reverse()) {
      this.#add(this.#byAddress, link.url, link);
      this.#add(this.#byWords, labelOf(link), link);
    }
  }

  #add(
    into: Map<unknown, RichTextNode[]>,
    key: unknown,
    link: RichTextNode
  ): void {
    const same = into.get(key);
    if (same) same.push(link);
    else into.set(key, [link]);
  }

  /** The first that is like `link` and not continued yet. */
  firstFor(
    link: RichTextNode,
    continued: ReadonlySet<RichTextNode>
  ): RichTextNode | undefined {
    const firstOf = (
      same: RichTextNode[] | undefined
    ): RichTextNode | undefined => {
      let last = same?.at(-1);
      while (last && continued.has(last)) {
        same?.pop();
        last = same?.at(-1);
      }
      return last;
    };
    const one = firstOf(this.#byAddress.get(link.url));
    const other = firstOf(this.#byWords.get(labelOf(link)));
    if (!one || !other) return one ?? other;
    const placeOf = (found: RichTextNode): number =>
      this.#places.get(found) ?? 0;
    return placeOf(other) < placeOf(one) ? other : one;
  }
}

/** A link as it reads now, with what the stored one has besides. */
function carryLink(
  link: RichTextNode,
  old: RichTextNode | undefined
): RichTextNode {
  if (!old || old === link) return { ...link };
  if (linkKey(old) === linkKey(link)) return { ...old };
  const { url, title, type } = link;
  return { ...old, type, url, title };
}

// ============================================================
// Putting units together again
// ============================================================

/** What a text is beside its words, as a string to compare. */
function signatureOf(leaf: RichTextNode): string {
  // A field that is left out is the same as one with what it starts from.
  const { format, style, mode, detail, text: _, version: __, ...rest } = leaf;
  return JSON.stringify([
    format || 0,
    style || "",
    mode ?? "normal",
    detail ?? 0,
    rest,
  ]);
}

/** Puts units together again: characters into texts, content into links. */
function assemble(
  units: readonly Unit[],
  sources: Sources,
  links: Links
): RichTextNode[] {
  const line = new Line(links);
  for (const unit of units) {
    const source = sources.get(unit);
    const same = sameAs(unit, sources);
    line.goInto(unit.link ?? (same?.link && links.get(same.link)));
    // The same character is in the same formats, a space's own ones included.
    const leaf = same?.leaf ?? unit.leaf;
    if (!unit.isText) line.add(leaf);
    else if (source?.kind === "look") {
      line.addText(unit.text, line.oneLike(leaf, source.leaf));
    } else line.addText(unit.text, leaf);
  }
  return line.nodes;
}

class Line {
  readonly nodes: RichTextNode[] = [];
  readonly #signatures = new Map<RichTextNode, string>();
  readonly #looked = new Map<string, RichTextNode>();
  readonly #withLook = new Map<RichTextNode, Map<RichTextNode, RichTextNode>>();
  #link: RichTextNode | undefined;
  #into = this.nodes;
  /** The signature of the text that stands last, where one does. */
  #last: string | undefined;

  constructor(readonly links: Links) {}

  /** Goes on in `link`, or beside every link. */
  goInto(link: RichTextNode | undefined): void {
    if (link === this.#link) return;
    this.#link = link;
    this.#into = this.nodes;
    this.#last = undefined;
    if (!link) return;
    this.#into = [];
    const carried = carryLink(link, this.links.get(link));
    this.nodes.push({ ...carried, children: this.#into });
  }

  add(node: RichTextNode): void {
    this.#into.push(node);
    this.#last = undefined;
  }

  addText(words: string, leaf: RichTextNode): void {
    const signature = this.#signatureOf(leaf);
    const text = this.#into.at(-1);
    if (text && signature === this.#last) text.text = (text.text ?? "") + words;
    else this.#into.push({ ...leaf, text: words });
    this.#last = signature;
  }

  /** The text that is read with the look of a stored one: one node for all that come out alike. */
  oneLike(leaf: RichTextNode, stored: RichTextNode): RichTextNode {
    const known =
      this.#withLook.get(leaf) ?? new Map<RichTextNode, RichTextNode>();
    this.#withLook.set(leaf, known);
    const found = known.get(stored);
    if (found) return found;
    const made = withLook(leaf, stored);
    const signature = this.#signatureOf(made);
    const one = this.#looked.get(signature) ?? made;
    this.#looked.set(signature, one);
    known.set(stored, one);
    return one;
  }

  #signatureOf(leaf: RichTextNode): string {
    const signature = this.#signatures.get(leaf) ?? signatureOf(leaf);
    this.#signatures.set(leaf, signature);
    return signature;
  }
}
