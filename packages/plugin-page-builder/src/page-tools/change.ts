/**
 * What a page would be, from a whole page or from changes of single blocks: a new block's ID and
 * version filled in, and everything a coding tool doesn't change kept as the page has it.
 *
 * Three things are kept, and refused where one is given another way: custom CSS, a page's own code,
 * and the lock a person puts on a block. And nothing goes unsaid: a block missing from a whole page
 * is refused until its removal is asked for, since who sends the page may have read only a part of
 * it, and so are a block sent without its props and a text sent back as a read cut it. Any other part
 * of a block that is left out stays; a block that becomes another type starts anew.
 *
 * A change is made to the page as it is stored, and who asks for it read the page as it is shown,
 * which a read hook of the site's may make another (`./shown`): what comes back as it was shown
 * changes nothing, and what isn't shown is neither changed nor taken away.
 *
 * Nothing is read or saved here. What the page would be is judged by `./judge`, and by the save.
 *
 * @module page-tools/change
 */
import {
  applyOp,
  DEFAULT_SLOT,
  findNode,
  isPlainRecord,
  newId,
  OpError,
  planInsertPattern,
  sameStoredValue,
  type BlockDocument,
  type BlockNode,
  type BlockRegistryReader,
  type BuilderOp,
  type DocumentLimits,
  type OpPosition,
} from "@nextlyhq/blocks-engine";

import type {
  ChangeAsked,
  ChangeInput,
  PageProblem,
  PlaceInput,
} from "./change-shapes";
import { cutTexts, partsLeftOut } from "./page-parts";
import {
  byId,
  holdsHidden,
  isOfTheSite,
  placeAmong,
  sidesOf,
  withoutAdded,
  type Sides,
} from "./shown";

/** What a change is made with. */
export interface ChangingWith {
  readonly blocks: BlockRegistryReader;
  readonly limits: DocumentLimits;
  /** The patterns a change inserts, by ID, as the person may read them. */
  readonly patterns: ReadonlyMap<string, BlockDocument>;
  /** The page as a read shows it to who asks. */
  readonly shown: BlockDocument;
}

/** The same, with the page as it is stored and as it is shown, and the texts of it as a read cuts them. */
interface Changing extends ChangingWith {
  readonly sides: Sides;
  readonly cuts: ReadonlySet<string>;
}

/** A page as a change leaves it. */
export interface ChangedPage {
  readonly document: BlockDocument;
  /** What of the change couldn't be made. */
  readonly problems: PageProblem[];
  /** The new blocks, without those inside them. */
  readonly added: { readonly id: string; readonly type: string }[];
}

/** One change that can't be made, and why. */
class NotMade extends Error {
  constructor(
    readonly block: string | null,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

const noSuchBlock = (id: string): NotMade =>
  new NotMade(
    id,
    "UNKNOWN_BLOCK",
    `The page has no block "${id}". Read the page again for the blocks it has now.`
  );

/** The block `id` as who asks knows it, or why they can't change one of that ID. */
function blockKnown(
  document: BlockDocument,
  id: string,
  { sides }: Changing
): BlockNode {
  const node = sides.hidden.has(id) ? undefined : findNode(document.nodes, id);
  if (node !== undefined) return node;
  throw isOfTheSite(id, sides)
    ? new NotMade(
        id,
        "BLOCK_OF_THE_SITE",
        "The site adds this block when the page is read, and it isn't stored, so it can't be changed here."
      )
    : noSuchBlock(id);
}

const problemOf = (
  block: string | null,
  path: string,
  code: string,
  message: string
): PageProblem => ({ block, path, code, message, severity: "error" });

// ============================================================
// What stays as the page has it
// ============================================================

/** What a coding tool never changes of a block, by the name it is stored under, with why. */
const KEPT_OF_A_BLOCK = {
  customCss: {
    code: "CUSTOM_CSS_IS_A_PERSONS",
    message:
      "Custom CSS isn't changed here: leave customCss out, and what the block has stays. A person changes it in the editor.",
  },
  locked: {
    code: "LOCK_IS_A_PERSONS",
    message:
      "A block's lock isn't changed here: leave locked out, and it stays as it is. A person locks and unlocks blocks in the editor.",
  },
} as const;

/** Whether a person locked `block` or wrote it CSS, which are for this block as it is. */
const isKept = ({ locked, customCss }: BlockNode): boolean =>
  locked === true || (typeof customCss === "string" && customCss !== "");

const TYPE_KEPT =
  "A person locked this block or wrote it custom CSS, so it stays the type it is. Add a new block beside it, or have a person change it in the editor.";

/** The same of what a page states as a whole. */
const KEPT_OF_THE_PAGE = {
  customCss: KEPT_OF_A_BLOCK.customCss,
  code: {
    code: "PAGE_CODE_IS_A_PERSONS",
    message:
      "The page's own code isn't changed here: leave code out, and what the page has stays. A person changes it in the editor.",
  },
} as const;

/**
 * `given` with each of `kept` as `stored` has it, whatever was given for it; `refuse` is told of
 * each that was given another way.
 */
function withKept<T extends Record<string, unknown>>(
  given: T,
  stored: Readonly<Record<string, unknown>>,
  kept: Readonly<Record<string, { code: string; message: string }>>,
  refuse: (name: string, code: string, message: string) => void
): T {
  const made: Record<string, unknown> = { ...given };
  for (const [name, { code, message }] of Object.entries(kept)) {
    const said = given[name];
    // An unlocked block and one with no CSS store neither, however that is said.
    const isNone = said === false || said === "" || said === null;
    const meant = isNone ? undefined : said;
    if (said !== undefined && !sameStoredValue(meant, stored[name])) {
      refuse(name, code, message);
    }
    if (stored[name] === undefined) delete made[name];
    else made[name] = stored[name];
  }
  return made as T;
}

type Named = Readonly<Record<string, unknown>>;

/**
 * `given` with each of its values of these `names` that is as `shown` had it as `stored` has it: a
 * read hook may show a value otherwise, add one or leave one out.
 */
function asStored(
  given: Named,
  shown: Named,
  stored: Named,
  names: Iterable<string>
): Record<string, unknown> {
  const made: Record<string, unknown> = { ...given };
  for (const name of names) {
    if (sameStoredValue(shown[name], stored[name])) continue;
    if (!sameStoredValue(given[name], shown[name])) continue;
    if (stored[name] === undefined) delete made[name];
    else made[name] = stored[name];
  }
  return made;
}

const namesOf = (...of: readonly Named[]): Set<string> =>
  new Set(of.flatMap(Object.keys));

/** What of a block isn't put back as it is stored part by part: its props are one by one. */
const NOT_PARTS: ReadonlySet<string> = new Set([
  "id",
  "type",
  "props",
  "slots",
]);

/** The block `given`, one of the page, with all that is as it was `shown` as it is `stored`. */
function blockAsStored(
  given: Named,
  shown: BlockNode | undefined,
  stored: BlockNode | undefined
): Named {
  if (shown === undefined || stored === undefined) return given;
  const [was, is]: Named[] = [{ ...shown }, { ...stored }];
  const parts = [...namesOf(was, is)].filter(name => !NOT_PARTS.has(name));
  const props = given.props ?? {};
  // What is left out stays, and null takes a part away, but for what only a person changes.
  const kept = parts.filter(
    name => given[name] === undefined && is[name] !== undefined
  );
  const said = Object.entries(given).filter(
    ([name, part]) =>
      part !== undefined &&
      (part !== null || NOT_PARTS.has(name) || name in KEPT_OF_A_BLOCK)
  );
  return {
    ...Object.fromEntries(kept.map(name => [name, is[name]])),
    ...asStored(
      Object.fromEntries(said),
      was,
      is,
      parts.filter(name => given[name] !== undefined && given[name] !== null)
    ),
    props: isPlainRecord(props)
      ? asStored(
          props,
          shown.props,
          stored.props,
          namesOf(shown.props, stored.props)
        )
      : props,
  };
}

/** Where in `given` one of `cuts` stands, the texts of the page as a read cuts them, or undefined. */
function cutIn(
  given: unknown,
  cuts: ReadonlySet<string>,
  at: string
): string | undefined {
  if (cuts.size === 0) return undefined;
  if (typeof given === "string") return cuts.has(given) ? at : undefined;
  if (Array.isArray(given)) {
    for (const [index, each] of given.entries()) {
      const found = cutIn(each, cuts, `${at}[${index}]`);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isPlainRecord(given)) return undefined;
  for (const [key, each] of Object.entries(given)) {
    const found = cutIn(each, cuts, `${at}.${key}`);
    if (found !== undefined) return found;
  }
  return undefined;
}

const isNone = (value: unknown): value is null | undefined =>
  value === undefined || value === null;

const PROPS_OF_ANOTHER =
  "The page has a block with this ID and of another type. One that becomes another type starts anew, with nothing of what it had: give its props, or {} for none.";

/**
 * Why `props`, given for a block that a read shows as `shown`, may not be what they were meant to be:
 * none are given, or the empty ones a read shows where they are too large for it.
 */
function propsUnsaid(
  props: unknown,
  shown: BlockNode
): readonly [code: string, message: string] | undefined {
  const isEmpty = isPlainRecord(props) && Object.keys(props).length === 0;
  if ((isNone(props) || isEmpty) && partsLeftOut(shown).includes("props")) {
    return [
      "CUT_PART",
      "The block has props, which a read left out for their size, and saving the block without them would lose them. Give them, or change the block with changes, where what isn't named stays.",
    ];
  }
  return isNone(props)
    ? [
        "PROPS_LEFT_OUT",
        "The block has props, and saving it without them would lose them. Give them all, or {} to empty them, or change the block with changes, where what isn't named stays.",
      ]
    : undefined;
}

const CUT_TEXT =
  "This is only the start of what stands here, as a read cut it, and saving it would lose the rest. Leave it out of a change of this block, or give the whole of it.";

// ============================================================
// Blocks as they are given
// ============================================================

/**
 * A block as it was given, with those inside it, made whole: its ID and version where they were
 * left out, and what only a person changes as `stored` has it. What isn't a block is kept as it is,
 * for the judgement to name.
 */
function wholeBlock(
  given: unknown,
  stored: ReadonlyMap<string, BlockNode>,
  { blocks, limits, cuts, sides }: Changing,
  problems: PageProblem[]
): unknown {
  const made = (sent: unknown, depth: number): unknown => {
    // Deeper than a page may be, which the judgement says: no deeper walk helps it.
    if (!isPlainRecord(sent) || depth > limits.maxDepth + 1) return sent;
    const id = sent.id === undefined ? newId() : sent.id;
    const { type, slots } = sent;
    const known = typeof id === "string" ? stored.get(id) : undefined;
    // The props of another type are no older form of these.
    const before = known?.type === type ? known : undefined;
    const block = typeof id === "string" ? id : null;
    const tell = (name: string, code: string, message: string) =>
      problems.push(
        problemOf(
          block,
          `blocks[${block ?? JSON.stringify(id)}].${name}`,
          code,
          message
        )
      );
    if (known !== undefined && before === undefined && isKept(known)) {
      tell("type", "TYPE_OF_A_KEPT_BLOCK", TYPE_KEPT);
    }
    const shown =
      before === undefined ? undefined : sides.shownBlocks.get(before.id);
    const unsaid = shown && propsUnsaid(sent.props, shown);
    if (unsaid !== undefined) tell("props", ...unsaid);
    else if (known !== undefined && before === undefined && isNone(sent.props))
      tell("props", "PROPS_LEFT_OUT", PROPS_OF_ANOTHER);
    const cut = cutIn(sent.props, cuts, "props");
    if (cut !== undefined) tell(cut, "CUT_TEXT", CUT_TEXT);
    const value = blockAsStored(sent, shown, before);
    const whole: Record<string, unknown> = {
      ...withKept(value, { ...known }, KEPT_OF_A_BLOCK, tell),
      id,
      version:
        value.version ??
        before?.version ??
        (typeof type === "string" ? blocks.get(type)?.version : undefined) ??
        1,
      props: value.props ?? {},
    };
    if (isPlainRecord(slots)) {
      whole.slots = Object.fromEntries(
        Object.entries(slots).map(([slot, inside]) => [
          slot,
          Array.isArray(inside)
            ? withoutAdded(inside, sides, limits.maxDepth).map(each =>
                made(each, depth + 1)
              )
            : inside,
        ])
      );
    }
    return whole;
  };
  return made(given, 1);
}

// ============================================================
// A whole page
// ============================================================

/**
 * The blocks that `after` has no more though nobody asked for their removal, each once and without
 * those inside it: who sends a whole page may have read a part of it.
 */
function goneUnsaid(
  before: BlockDocument,
  after: ReadonlyMap<string, BlockNode>,
  removed: ReadonlySet<string>
): PageProblem[] {
  const problems: PageProblem[] = [];
  const look = (nodes: readonly BlockNode[]): void => {
    for (const node of nodes) {
      if (removed.has(node.id)) continue;
      if (after.has(node.id)) {
        for (const inside of Object.values(node.slots ?? {})) look(inside);
        continue;
      }
      problems.push(
        problemOf(
          node.id,
          "page.nodes",
          "BLOCK_LEFT_OUT",
          `The page has the block "${node.id}" (${node.type}), which isn't in what was given. Put it back, or name it in removeBlocks to remove it with all that is in it.`
        )
      );
    }
  };
  look(before.nodes);
  return problems;
}

/**
 * Why a page can't be given whole, or undefined where it can: what was read of it leaves out blocks,
 * or has them in other places, and saving that would do the same to what is stored.
 */
function notWhole({ hidden, isRearranged }: Sides): PageProblem | undefined {
  if (hidden.size === 0 && !isRearranged) return undefined;
  const [code, what] =
    hidden.size > 0
      ? ["BLOCKS_NOT_SHOWN", "has blocks that this site doesn't show"]
      : [
          "BLOCKS_SHOWN_ELSEWHERE",
          "keeps its blocks in other places than this site shows them in",
        ];
  return problemOf(
    null,
    "page.nodes",
    code,
    `The page ${what} when it is read, so it can't be given as a whole. Make your change with changes instead, which leaves them as they are.`
  );
}

/** The page's settings with the parts that are `sent`: null takes one away, and the others stay. */
function changedSettings(
  before: BlockDocument["settings"],
  sent: Named | undefined,
  shown: BlockDocument["settings"],
  problems: PageProblem[]
): BlockDocument["settings"] {
  if (sent === undefined) return before;
  const given = asStored(sent, { ...shown }, { ...before }, Object.keys(sent));
  const made = withKept(
    { ...before, ...given },
    { ...before },
    KEPT_OF_THE_PAGE,
    (name, code, message) =>
      problems.push(problemOf(null, `settings.${name}`, code, message))
  );
  return Object.fromEntries(
    Object.entries(made).filter(([, value]) => value !== null)
  );
}

function wholePage(
  before: BlockDocument,
  page: NonNullable<ChangeAsked["page"]>,
  removeBlocks: readonly string[],
  using: Changing
): ChangedPage {
  const { shown, sides, limits } = using;
  const cannot = notWhole(sides);
  if (cannot !== undefined) {
    return { document: before, problems: [cannot], added: [] };
  }
  const problems: PageProblem[] = [];
  const stored = sides.storedBlocks;
  const nodes = withoutAdded(page.nodes, sides, limits.maxDepth).map(node =>
    wholeBlock(node, stored, using, problems)
  ) as BlockNode[];
  const { settings: _settings, ...envelope } = before;
  const settings = changedSettings(
    before.settings,
    page.settings,
    shown.settings,
    problems
  );
  const document: BlockDocument = {
    ...envelope,
    nodes,
    ...(settings === undefined || Object.keys(settings).length === 0
      ? {}
      : { settings }),
  };
  const after = byId(nodes);
  problems.push(...goneUnsaid(before, after, new Set(removeBlocks)));
  const added: ChangedPage["added"] = [];
  const look = (inside: readonly BlockNode[]): void => {
    for (const node of inside) {
      if (!isPlainRecord(node)) continue;
      if (typeof node.id === "string" && !stored.has(node.id)) {
        added.push({ id: node.id, type: String(node.type) });
        continue;
      }
      for (const each of Object.values(node.slots ?? {})) {
        if (Array.isArray(each)) look(each);
      }
    }
  };
  look(nodes);
  return { document, problems, added };
}

// ============================================================
// Changes of single blocks
// ============================================================

/** The slot a block takes others in where none is named: its only one, or the usual one. */
function usualSlot(parent: BlockNode, blocks: BlockRegistryReader): string {
  const slots = Object.keys(blocks.get(parent.type)?.slots ?? {});
  return slots.length === 1 ? (slots[0] ?? DEFAULT_SLOT) : DEFAULT_SLOT;
}

const NO_INDEX =
  "The page keeps its blocks in other places than this site shows them in when it is read, so no index can be told by what is shown. Leave index out for the end.";

/**
 * The place `at` names on `document`: the end of what is there, less `moved`, unless it says where,
 * which is counted by the blocks that are shown.
 */
function placeOf(
  document: BlockDocument,
  at: PlaceInput | undefined,
  using: Changing,
  moved?: string
): OpPosition {
  const { shown, sides, blocks } = using;
  if (at?.index !== undefined && sides.isRearranged) {
    throw new NotMade(null, "BLOCKS_SHOWN_ELSEWHERE", NO_INDEX);
  }
  const indexIn = (
    nodes: readonly BlockNode[],
    listed: readonly BlockNode[] | undefined
  ) => {
    const others = nodes.filter(({ id }) => id !== moved);
    return at?.index === undefined
      ? others.length
      : placeAmong(
          others,
          (listed ?? []).filter(({ id }) => id !== moved),
          at.index,
          sides
        );
  };
  if (at?.in === undefined) {
    if (at?.slot !== undefined) {
      throw new NotMade(
        null,
        "SLOT_OF_NO_BLOCK",
        "A slot is another block's: say which block with in."
      );
    }
    return { index: indexIn(document.nodes, shown.nodes) };
  }
  const parent = blockKnown(document, at.in, using);
  const slot = at.slot ?? usualSlot(parent, blocks);
  return {
    parentId: at.in,
    slot,
    index: indexIn(
      parent.slots?.[slot] ?? [],
      sides.shownBlocks.get(at.in)?.slots?.[slot]
    ),
  };
}

type UpdateChange = Extract<ChangeInput, { kind: "update" }>;

/** The edit an update asks for, or undefined where the block says all of it already. */
function updateOp(
  node: BlockNode,
  change: UpdateChange,
  { cuts, sides: { shownBlocks, storedBlocks } }: Changing
): BuilderOp | undefined {
  const { removeProps = [], unset = [] } = change;
  const cut = cutIn(change.props, cuts, "props");
  if (cut !== undefined) throw new NotMade(node.id, "CUT_TEXT", CUT_TEXT);
  /** What of `given` isn't as `shown` had it, which changes nothing. */
  const changed = (given: Named = {}, shown: Named, stored: Named) =>
    asStored(given, shown, stored, Object.keys(given));
  // Both from before the first change, which this one may take back.
  const stored = storedBlocks.get(node.id) ?? node;
  const shown = shownBlocks.get(node.id) ?? stored;
  const props = changed(change.props, shown.props, stored.props);
  const set = changed(change.set, { ...shown }, { ...stored });
  const next: Record<string, unknown> = { ...node.props, ...props };
  for (const name of removeProps) delete next[name];
  const parts = Object.entries(set).filter(
    ([name, value]) =>
      value !== undefined &&
      !sameStoredValue(value, node[name as keyof BlockNode])
  );
  const taken = unset.filter(name => node[name] !== undefined);
  const patch = {
    ...(sameStoredValue(next, node.props) ? {} : { props: next }),
    ...Object.fromEntries(parts),
  };
  if (Object.keys(patch).length === 0 && taken.length === 0) return undefined;
  return {
    kind: "update",
    id: node.id,
    patch,
    ...(taken.length === 0 ? {} : { unset: taken }),
  };
}

/** The edits one change is, on the page as the changes before it left it. */
function opsOf(
  document: BlockDocument,
  change: ChangeInput,
  using: Changing,
  problems: PageProblem[]
): readonly BuilderOp[] {
  const { blocks } = using;
  switch (change.kind) {
    case "insert":
      return [
        {
          kind: "insert",
          // A new block has nothing of a stored one to keep.
          node: wholeBlock(
            change.block,
            new Map(),
            using,
            problems
          ) as BlockNode,
          at: placeOf(document, change.at, using),
        },
      ];
    case "insertPattern": {
      const pattern = using.patterns.get(change.pattern);
      if (pattern === undefined) {
        throw new NotMade(
          null,
          "UNKNOWN_PATTERN",
          `There is no published pattern "${change.pattern}" that you may read.`
        );
      }
      const plan = planInsertPattern(
        document,
        { id: change.pattern, document: pattern },
        placeOf(document, change.at, using),
        blocks.nestingSource()
      );
      if (plan.problem !== undefined) {
        throw new NotMade(
          change.at?.in ?? null,
          "PATTERN_NOT_PLACED",
          `The pattern can't be placed there (${plan.problem}).`
        );
      }
      return plan.pageOps;
    }
    case "update": {
      const op = updateOp(
        blockKnown(document, change.id, using),
        change,
        using
      );
      return op === undefined ? [] : [op];
    }
    case "move": {
      blockKnown(document, change.id, using);
      return [
        {
          kind: "move",
          id: change.id,
          to: placeOf(document, change.to, using, change.id),
        },
      ];
    }
    case "remove":
      if (holdsHidden(blockKnown(document, change.id, using), using.sides)) {
        throw new NotMade(
          change.id,
          "HOLDS_BLOCKS_NOT_SHOWN",
          "This block holds others that this site doesn't show when the page is read, and removing it would remove them too. A person removes it in the editor."
        );
      }
      return [{ kind: "remove", id: change.id }];
  }
}

function changedBlocks(
  before: BlockDocument,
  changes: readonly ChangeInput[],
  using: Changing
): ChangedPage {
  const problems: PageProblem[] = [];
  const inserted: string[] = [];
  let document = before;
  for (const [index, change] of changes.entries()) {
    const path = `changes[${index}]`;
    try {
      const ops = opsOf(document, change, using, problems);
      // All of one change or none of it: the page moves on once each of its edits is made.
      let next = document;
      for (const op of ops) {
        next = applyOp(next, op, using.limits).document;
      }
      document = next;
      for (const op of ops) if (op.kind === "insert") inserted.push(op.node.id);
    } catch (error) {
      if (error instanceof NotMade) {
        problems.push(problemOf(error.block, path, error.code, error.message));
      } else if (error instanceof OpError) {
        const block = "id" in change ? change.id : (atOf(change)?.in ?? null);
        problems.push(problemOf(block, path, "CHANGE_NOT_MADE", error.message));
      } else {
        throw error;
      }
    }
  }
  const after = byId(document.nodes);
  return {
    document,
    problems,
    added: inserted.flatMap(id => {
      const node = after.get(id);
      return node === undefined ? [] : [{ id, type: node.type }];
    }),
  };
}

const atOf = (change: ChangeInput): PlaceInput | undefined =>
  "at" in change ? change.at : undefined;

/** The page `before` as `asked` would leave it. */
export function changedPage(
  before: BlockDocument,
  asked: ChangeAsked,
  using: ChangingWith
): ChangedPage {
  const changing = {
    ...using,
    sides: sidesOf(before, using.shown),
    cuts: cutTexts(using.shown.nodes),
  };
  return asked.page === undefined
    ? changedBlocks(before, asked.changes ?? [], changing)
    : wholePage(before, asked.page, asked.removeBlocks ?? [], changing);
}

/** The IDs of the patterns `asked` inserts, each once. */
export const patternsAsked = ({ changes }: ChangeAsked): string[] => [
  ...new Set(
    (changes ?? []).flatMap(change =>
      change.kind === "insertPattern" ? [change.pattern] : []
    )
  ),
];
