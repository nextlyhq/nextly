/**
 * Server-side validation for a blocks field value.
 *
 * The document format has one validator, and it lives in the engine. This
 * module adapts it to the field system rather than restating any of its rules:
 * it hands the stored value to `validate()` and translates what comes back
 * into the issue shape the write path already reports.
 *
 * Two rules do belong here, because they are properties of the FIELD rather
 * than of the document: which document kinds this field accepts, and which of
 * the registered block types it permits. A document that is perfectly valid on
 * its own can still be wrong for the field it was written to.
 *
 * Block-type EXISTENCE is deliberately not checked here. That needs the boot
 * registry, which nothing populates until plugins contribute their blocks, and
 * checking against an empty registry would reject every document.
 *
 * @module collections/fields/validators/blocks-validator
 */

import type {
  BlockDocument,
  BlockNode,
  BlockRegistryReader,
  BreakpointSet,
  DocumentLimits,
  PropSchema,
} from "@nextlyhq/blocks-engine";
import {
  COMPONENT_INSTANCE_TYPE,
  countCharacters,
  DOCUMENT_VERDICT_CODES,
  ITEM_SCHEMA_MAX_DEPTH,
  slotAdmits,
  validateDocument,
  walkNodes,
} from "@nextlyhq/blocks-engine";

import { siteBreakpoints } from "../site-style";

import { DEFAULT_ACCEPTED_KINDS, type DocumentKind } from "./blocks-options";

/**
 * The issue shape core's validation envelope carries. Declared structurally
 * rather than imported: it is the published `{ path, code, message }` contract,
 * and depending on core's internal error module would tie this plugin to a
 * type it does not own.
 */
interface Issue {
  path: string;
  code: string;
  message: string;
}

/** The field options this validator reads, in their loosest usable form. */
export interface BlocksValidationOptions {
  /** Registered block names allowed; a trailing `*` matches a namespace. */
  allow?: string[];
  /** Document kinds accepted; defaults to page-only. */
  kinds?: DocumentKind[];
}

/**
 * Breakpoints are site-level data owned by the page-builder plugin, and the
 * engine never reads storage, so core validates against whatever set it is
 * handed. The plugin factory passes the config-supplied set in per call; a
 * caller with no set falls back to `siteBreakpoints()` with nothing, which is
 * the built-in screen sizes the canvas draws a site stating none at. An
 * unknown breakpoint reference is a warning rather than an error, so an
 * unwired caller stays permissive rather than wrong.
 *
 * Fallen back to through `site-style` rather than a set declared here,
 * because the editor canvas compiles its stylesheet against the same one
 * answer. Two declarations diverge the day one gains a breakpoint, leaving
 * the canvas drawing a layout this validator rejects — each side internally
 * consistent, so neither looks wrong.
 */

/** What a field accepts when it says nothing, from the one statement of it. */
const DEFAULT_KINDS: readonly DocumentKind[] = DEFAULT_ACCEPTED_KINDS;

/**
 * How many document issues one field reports. A document may hold thousands of
 * nodes, and a writer cannot act on thousands of messages; the count of what
 * was withheld is reported instead so the total is never misrepresented.
 */
const MAX_REPORTED_ISSUES = 20;

/**
 * Validate one blocks field value. Returns issues addressed to `path`, the
 * field's own location, because the admin renders a blocks field as a single
 * control — the position inside the document travels in the message.
 */
export function validateBlocksValue(
  value: unknown,
  path: string,
  label: string,
  options: BlocksValidationOptions,
  /** The site's block registry, whose nesting rules and locks are judged. */
  blocks: BlockRegistryReader,
  breakpoints: BreakpointSet = siteBreakpoints(),
  /**
   * The document's stored forms, whose values a `"contentOnly"` slot lets it
   * keep. Absent for a create and for a value judged on its own.
   */
  stored?: readonly BlockDocument[],
  /**
   * The limits the site's pages are drawn under: its depth, node and byte
   * caps. A save held to the engine's defaults instead stores a page deeper
   * than a site that set tighter caps draws, and refuses one a site that set
   * looser caps draws whole. Absent for a value judged with no site set up,
   * which is held to the engine's defaults.
   */
  limits?: DocumentLimits
): Issue[] {
  // An absent document is an empty field. Required-ness is the shared rules'
  // to enforce, exactly as for every other type.
  if (value === null || value === undefined) return [];

  if (typeof value !== "object" || Array.isArray(value)) {
    return [
      {
        path,
        code: "INVALID_TYPE",
        message: `${label} must be a page document.`,
      },
    ];
  }

  const doc = value as BlockDocument;
  const issues: Issue[] = [];
  // Two of the engine's verdicts are about the whole document rather than its
  // STRUCTURE: it is too large, or it holds a value JSON cannot write. Neither
  // makes the tree unsafe to walk, so neither should block the richer walks
  // below — blocking on them costs the author the more useful answer.
  // Asked of the engine rather than restated here. This set names the engine's
  // own whole-document verdicts, and a copy of it in this package is a second
  // statement that goes stale silently: the engine gained a third and a fourth
  // verdict, a two-name copy classified them as structural, and the precise
  // per-key report below was dropped in favour of the summary it exists to
  // replace.
  const NON_STRUCTURAL = DOCUMENT_VERDICT_CODES;

  // The engine owns every structural rule: ids, depth, node and byte caps,
  // slot legality, the kind enum, binding and style shapes.
  // The survey the engine judged this document with, rather than a verdict
  // reconstructed from issue codes. Whether a second pass is affordable is a
  // question about the MEASUREMENT, and a code answers a different one — what is
  // wrong with the document — so the two disagree exactly where it matters: a
  // document JSON rewrites is fully measured and safe to walk, one holding an
  // accessor is neither, and both are errors.
  const { issues: allDocumentIssues, survey } = validateDocument(doc, {
    breakpoints,
    mode: "forgiving",
    // Where a block declares the containers it may sit inside, this is the path
    // that has to enforce it: the editor refuses such a placement while
    // dragging, and a document written by an import, a script, or an older
    // client never passes through the editor at all.
    //
    // Read through to the site's registry on each call, so a block contributed
    // after this module loaded is still judged by its own declaration.
    //
    // This is NOT the block-type existence check the module docblock declines,
    // and the difference is the direction of the failure. Existence would
    // REJECT every document when the registry is empty. A nesting source that
    // holds nothing answers "declares no restriction" for every type, so an
    // unpopulated registry leaves this silent rather than hostile — the rule
    // reaches exactly the blocks something has contributed, and no document is
    // refused for a declaration nobody made.
    nesting: blocks.nestingSource(),
    // A block that locks one of its slots fixes which children that slot
    // holds, and this is the path that holds every writer to it: the editor,
    // the API, an import and an agent all reach a save through here, and none
    // of them brings the document's previous version for a rule about edits to
    // be judged against. The engine checks the slot against the same
    // definitions an insert expands its starting children from, so what a save
    // requires is what an insert creates. An unpopulated registry declares no
    // locks, so it refuses nothing, for the reason given for nesting above.
    definitions: blocks.blockSource(),
    ...(stored === undefined ? {} : { stored }),
    ...(limits === undefined ? {} : { limits }),
  });
  // Errors only, which means the breakpoint set threaded in here decides
  // nothing about a document — and that is the correct behaviour today, not an
  // oversight.
  //
  // An unknown breakpoint is a warning under forgiving validation. Promoting it
  // was tried and is WRONG while the set reaching this call is the config tier
  // alone: `plugin.ts` builds the field from `siteBreakpoints(configStyle)` at
  // config time, where there is no database to read, so a page styled at a
  // breakpoint an admin STORED would be refused on save while the published
  // renderer compiles it happily — and a reference to a config breakpoint the
  // stored set removed would still be accepted. Rejecting valid pages is worse
  // than judging none.
  //
  // What it needs is the MERGED set, which is the same thing the canvas needs
  // and for the same reason: nothing here can reach stored site style yet. The
  // parameter stays for the one property it genuinely decides — a set whose
  // ids collide across axes — and becomes load-bearing for documents when a
  // client path to the stored tier exists.
  const documentIssues = allDocumentIssues.filter(
    issue => issue.severity === "error"
  );

  const structuralIssues = documentIssues.filter(
    issue => !NON_STRUCTURAL.has(issue.code)
  );

  // The engine's whole-document verdict is a SUMMARY of what the walk below
  // reports precisely, so it is held back until that walk has run: if the walk
  // names the offending keys, the summary says the same thing less usefully and
  // is dropped; if the walk reaches nothing, the summary is the only answer
  // there is and must survive.
  //
  // One question, one answer — and the more precise answer is the one an author
  // can act on.
  // Safe to walk is not the same as affordable to walk. `unserializableIssues`
  // serializes the whole document, which is precisely the allocation the
  // engine's bounded counter refused to make: it stops counting at the cap, so
  // a document reported as too large may be arbitrarily bigger than the cap and
  // materializing a full JSON copy of it here would undo that bound.
  //
  // Nothing is lost by skipping it. "Too large" is already the complete and
  // actionable answer, and naming a key inside a document that has to shrink
  // anyway does not change the repair.
  //
  // `document-unwritable` is the opposite case and still runs: the counter
  // stopped on a value it could not write while still under the cap, and the
  // engine can only say THAT the document is unwritable, never which key.
  //
  // Asked of the survey, not inferred. An UNREADABLE document is the sharp
  // case: the walk declines to invoke an accessor so that document-supplied
  // code never runs inside a precondition, and `unserializableIssues` calls
  // `JSON.stringify`, which invokes it. Walking on would execute exactly the
  // code the refusal existed to avoid and materialize whatever it returns.
  //
  // `complete` covers the byte cap and the structural caps too, and covers a
  // fourth case a code list could not name at all: a byte count taken from a
  // value the writer will not emit.
  const unmeasured = !survey.complete;

  const precise: Issue[] = [];
  if (structuralIssues.length === 0 && !unmeasured) {
    precise.push(...disallowedBlockIssues(doc, path, label, options));
    precise.push(...unserializableIssues(doc, path, label));
    // Each short text against the limit its block declares on the prop:
    // the one check the editor, the API, an import and a duplicate all
    // reach, so a limit holds however the text arrives.
    precise.push(...textLimitIssues(doc, path, label, blocks, stored));
  }
  // The precise walk names the offending KEYS, so the engine's document-level
  // summary of the same defect is redundant once it has run. Both verdicts are
  // superseded, because that walk reports every value the writer mishandles
  // rather than only the ones it refuses: `bigint` is the unwritable case,
  // while `function` and `symbol` are the lossy one, and all three come back as
  // `UNSERIALIZABLE_VALUE` naming the key.
  //
  // Leaving either in place gives one defect two verdicts — a generic one and
  // an actionable one — and spends the issue allowance twice on the same
  // repair.
  const SUPERSEDED_BY_PRECISE_KEYS: ReadonlySet<string> = new Set([
    "document-unwritable",
    "document-lossy",
  ]);
  const namesOffendingKeys = precise.some(
    issue => issue.code === "UNSERIALIZABLE_VALUE"
  );

  for (const issue of documentIssues) {
    if (SUPERSEDED_BY_PRECISE_KEYS.has(issue.code) && namesOffendingKeys) {
      continue;
    }
    issues.push({
      path,
      // The engine's codes are the documented repair vocabulary. Translating
      // them into a second dialect here would give one defect two names.
      code: issue.code,
      message: `${label}${issue.path}: ${issue.message}`,
    });
  }

  issues.push(...kindIssues(doc, path, label, options));
  // The allow-list walk reads node types, which is only safe once the engine
  // has confirmed the tree is well formed. A malformed node would otherwise
  // throw here and turn a rejected document into a server error.
  //
  // "Well formed" is about STRUCTURE, though, and the engine also reports two
  // whole-document verdicts that say nothing about it: the document is too
  // large, or it holds a value JSON cannot write. Neither makes the tree unsafe
  // to walk, and blocking on them costs the author the more useful answer —
  // the engine says a document is unwritable, while this walk says WHICH key.
  //
  // Without this, the two checks answered the same question and the coarser one
  // won purely by running first.
  issues.push(...precise);

  if (issues.length <= MAX_REPORTED_ISSUES) return issues;
  const withheld = issues.length - MAX_REPORTED_ISSUES;
  return [
    ...issues.slice(0, MAX_REPORTED_ISSUES),
    {
      path,
      code: "TOO_MANY_ISSUES",
      message: `${label} has ${withheld} further problem${withheld === 1 ? "" : "s"} not listed here.`,
    },
  ];
}

/**
 * Whether every value in the document survives being stored.
 *
 * `BlockNode.props` is `Record<string, unknown>`, so a server-side or Direct
 * API caller can put anything there. The column is JSON, and the write path
 * stringifies the document on the way in: a bigint throws, while a function,
 * a symbol, or a cycle is dropped or throws instead. Catching it here turns
 * what would be a raw serializer error, or a document silently missing values
 * the caller supplied, into an ordinary rejection naming the key.
 */
function unserializableIssues(
  doc: BlockDocument,
  path: string,
  label: string
): Issue[] {
  const offending = new Set<string>();
  try {
    JSON.stringify(doc, (key, value: unknown) => {
      const type = typeof value;
      if (type === "bigint" || type === "function" || type === "symbol") {
        offending.add(`${key || "(root)"} (${type})`);
        // Replaced so the walk continues and reports every offending key
        // rather than stopping at the first bigint.
        return undefined;
      }
      return value;
    });
  } catch {
    // A cycle is the remaining way stringify fails, and it has no single key
    // to name.
    return [
      {
        path,
        code: "UNSERIALIZABLE_VALUE",
        message: `${label} contains a circular reference and cannot be stored.`,
      },
    ];
  }
  if (offending.size === 0) return [];
  return [
    {
      path,
      code: "UNSERIALIZABLE_VALUE",
      message: `${label} contains values that cannot be stored as JSON: ${[...offending].join(", ")}.`,
    },
  ];
}

/** Whether the document is the kind of thing this field holds. */
function kindIssues(
  doc: BlockDocument,
  path: string,
  label: string,
  options: BlocksValidationOptions
): Issue[] {
  const kinds = options.kinds ?? DEFAULT_KINDS;
  if (typeof doc.kind !== "string" || kinds.includes(doc.kind)) return [];
  return [
    {
      path,
      code: "DISALLOWED_DOCUMENT_KIND",
      message: `${label} does not accept a ${doc.kind} document. Accepted: ${kinds.join(", ")}.`,
    },
  ];
}

/** Which block types the field permits, independent of which ones exist. */
function disallowedBlockIssues(
  doc: BlockDocument,
  path: string,
  label: string,
  options: BlocksValidationOptions
): Issue[] {
  const allow = options.allow;
  // Omitting `allow` permits every registered block; declaring an empty list
  // permits none. Treating the two the same would silently ignore the
  // stricter of the two configurations.
  if (!allow) return [];
  if (!Array.isArray(doc.nodes)) return [];

  const disallowed = new Set<string>();
  walkNodes(doc.nodes, node => {
    // The engine's one reading of an allow-list, which a slot's allow-list
    // and the blocks route's listing match by too: an exact name, or "ns/*"
    // bound to the namespace separator ("core/*" never admits "coreevil/x").
    if (typeof node.type === "string" && !slotAdmits(allow, node.type)) {
      disallowed.add(node.type);
    }
  });
  if (disallowed.size === 0) return [];

  const accepted = allow.length > 0 ? allow.join(", ") : "none";
  return [
    {
      path,
      code: "DISALLOWED_BLOCK_TYPE",
      message: disallowedMessage(label, disallowed, accepted),
    },
  ];
}

/**
 * The refusal of `disallowed` in a field accepting `accepted`, in words.
 *
 * A placed component is named as one, and the message says how to accept
 * them: `core/*` stays exact and does not admit a placed component, whose
 * type is the engine's own (`nextly/component-instance`), so a field meant to
 * hold components lists it, as a block editor's list of allowed blocks names
 * reusable blocks by their own type.
 */
function disallowedMessage(
  label: string,
  disallowed: ReadonlySet<string>,
  accepted: string
): string {
  const blocks = [...disallowed]
    .filter(type => type !== COMPONENT_INSTANCE_TYPE)
    .sort();
  if (!disallowed.has(COMPONENT_INSTANCE_TYPE)) {
    return `${label} does not accept ${blocks.join(", ")}. Accepted: ${accepted}.`;
  }
  const named =
    blocks.length === 0
      ? "placed components"
      : `${blocks.join(", ")} or placed components`;
  const them = blocks.length === 0 ? "them" : "placed components";
  return `${label} does not accept ${named}. Accepted: ${accepted}. To accept ${them}, add "${COMPONENT_INSTANCE_TYPE}" to the field's blocks.allow.`;
}

/**
 * The code a text over its block's declared limit is refused with. A page
 * may already hold one, stored before the limit was declared, so the field
 * reads the stored forms on finding one and keeps a text left as it was.
 */
export const TEXT_TOO_LONG = "TEXT_TOO_LONG";

/** One text a block declares a limit on, where it sits in the node's props. */
interface LimitedText {
  /** Where it sits, positions left out: a moved item is the same text. */
  readonly at: string;
  /** Where it sits, in the author's words: "Fields 3, Label". */
  readonly words: string;
  readonly text: string;
  readonly max: number;
}

/**
 * The limit a prop declares on its text, or `undefined` for none: a whole
 * number of at least one, as the editor's field reads it.
 */
function declaredLimit(schema: PropSchema | undefined): number | undefined {
  const max = schema?.maxLength;
  return typeof max === "number" && Number.isInteger(max) && max >= 1
    ? max
    : undefined;
}

/** What an author calls a prop: its label, or its name. */
function wordsFor(name: string, schema: PropSchema): string {
  return typeof schema.label === "string" && schema.label !== ""
    ? schema.label
    : name;
}

/** A record's own fields, or none for a value that is not a plain record. */
function recordOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Every text in `values` a declaration in `schemas` puts a limit on: a
 * `text` or `textarea` prop, each text of a list of texts, and the same
 * inside a list of records, as deep as the editor draws item schemas. A
 * value that is not text (a binding, a number) is not a text to count.
 */
function limitedTexts(
  values: Readonly<Record<string, unknown>>,
  schemas: Readonly<Record<string, PropSchema | undefined>>,
  at = "",
  words = "",
  depth = 0
): LimitedText[] {
  const found: LimitedText[] = [];
  for (const [name, schema] of Object.entries(schemas)) {
    if (schema === undefined) continue;
    const value = values[name];
    const here = `${at}${name}`;
    const said = `${words}${wordsFor(name, schema)}`;
    const max = declaredLimit(schema);
    if (schema.type === "text" || schema.type === "textarea") {
      if (max !== undefined && typeof value === "string") {
        found.push({ at: here, words: said, text: value, max });
      }
      continue;
    }
    if (schema.type !== "array" || !Array.isArray(value)) continue;
    // A list as deep as the editor draws lists, and no deeper: one this many
    // lists down is not drawn, so its texts are the document's alone.
    if (depth >= ITEM_SCHEMA_MAX_DEPTH) continue;
    value.forEach((item: unknown, index) => {
      const place = `${said} ${String(index + 1)}`;
      if (typeof item === "string") {
        if (max !== undefined) {
          found.push({ at: `${here}[]`, words: place, text: item, max });
        }
        return;
      }
      const record = recordOf(item);
      const itemSchemas = recordOf(schema.item) as Readonly<
        Record<string, PropSchema | undefined>
      >;
      found.push(
        ...limitedTexts(
          record,
          itemSchemas,
          `${here}[].`,
          `${place}, `,
          depth + 1
        )
      );
    });
  }
  return found;
}

/** Whether `text` holds more than `max` characters, as people see them. */
function overLimit(text: string, max: number): boolean {
  // A text of no more UTF-16 units than the limit holds no more
  // characters, so only a longer one is counted.
  return text.length > max && countCharacters(text) > max;
}

/** Where an over-long text sits and what it says: the key a write may keep it by. */
function keptKey(nodeId: string, text: LimitedText): string {
  return `${nodeId}\u0000${text.at}\u0000${text.text}`;
}

/**
 * How many times each stored node already held each text over its limit, at
 * the same place: what a write may keep, and no more. Counted per stored
 * form and the most of any form taken, so a text both the draft and the
 * published form hold is one text, and a copy of it pasted into another of
 * the block's fields is not kept.
 */
function storedOverLimit(
  stored: readonly BlockDocument[],
  blocks: BlockRegistryReader
): Map<string, number> {
  const held = new Map<string, number>();
  for (const form of stored) {
    if (!Array.isArray(form.nodes)) continue;
    const inForm = new Map<string, number>();
    walkNodes(form.nodes, node => {
      for (const each of nodeTexts(node, blocks)) {
        if (!overLimit(each.text, each.max)) continue;
        const key = keptKey(node.id, each);
        inForm.set(key, (inForm.get(key) ?? 0) + 1);
      }
    });
    for (const [key, count] of inForm) {
      held.set(key, Math.max(held.get(key) ?? 0, count));
    }
  }
  return held;
}

/** A node's limited texts, by its block's declaration; none for an unknown block. */
function nodeTexts(
  node: BlockNode,
  blocks: BlockRegistryReader
): LimitedText[] {
  if (typeof node.type !== "string") return [];
  const definition = blocks.get(node.type);
  if (definition === undefined) return [];
  // A definition declaring no props has no text to limit.
  return limitedTexts(
    recordOf(node.props),
    recordOf(definition.props) as Readonly<
      Record<string, PropSchema | undefined>
    >
  );
}

/**
 * Each text over the limit its block declares on the prop, refused naming
 * the block and the field. Never cut: the author shortens it. A text the
 * same block already stored, word for word at the same place, is kept, so
 * a page saved before a limit was declared still saves until that text is
 * changed; a duplicated block is a new block, and is held to the limit.
 */
function textLimitIssues(
  doc: BlockDocument,
  path: string,
  label: string,
  blocks: BlockRegistryReader,
  stored: readonly BlockDocument[] | undefined
): Issue[] {
  const over = overLimitTexts(doc, blocks);
  if (over.length === 0) return [];
  const held =
    stored === undefined || stored.length === 0
      ? new Map<string, number>()
      : storedOverLimit(stored, blocks);
  return over
    .filter(({ node, text }) => !keptFrom(held, keptKey(node.id, text)))
    .map(({ node, text }) => ({
      path,
      code: TEXT_TOO_LONG,
      message: `${label}: ${overLimitWords(node, text, blocks)}`,
    }));
}

/** What is wrong with a text over its limit, naming its block and field as an author does. */
function overLimitWords(
  node: BlockNode,
  text: LimitedText,
  blocks: BlockRegistryReader
): string {
  return `the ${blockWords(node, blocks)} block's ${text.words} must be ${text.max.toLocaleString("en-US")} characters or less.`;
}

/**
 * The blocks of `doc` with a text over its limit, each by its ID and with the end of the message a
 * save refuses that text with: for a reader that has to say which block it is, and not only what an
 * author calls it.
 */
export function blocksOverTextLimit(
  doc: BlockDocument,
  blocks: BlockRegistryReader
): { readonly id: string; readonly says: string }[] {
  return overLimitTexts(doc, blocks).map(({ node, text }) => ({
    id: node.id,
    says: overLimitWords(node, text, blocks),
  }));
}

/** Each text in `doc` over the limit its block declares, with its block. */
function overLimitTexts(
  doc: BlockDocument,
  blocks: BlockRegistryReader
): { node: BlockNode; text: LimitedText }[] {
  if (!Array.isArray(doc.nodes)) return [];
  const over: { node: BlockNode; text: LimitedText }[] = [];
  walkNodes(doc.nodes, node => {
    for (const text of nodeTexts(node, blocks)) {
      if (overLimit(text.text, text.max)) over.push({ node, text });
    }
  });
  return over;
}

/**
 * Whether the stored page held one more of `key` than the write has kept
 * so far, taking it if so: kept while the stored page held as many.
 */
function keptFrom(held: Map<string, number>, key: string): boolean {
  const left = held.get(key) ?? 0;
  if (left === 0) return false;
  held.set(key, left - 1);
  return true;
}

/** What an author calls a node's block: its label, or its type. */
function blockWords(node: BlockNode, blocks: BlockRegistryReader): string {
  return blocks.get(node.type)?.editor?.label ?? node.type;
}
