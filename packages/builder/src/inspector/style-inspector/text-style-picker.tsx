"use client";

/**
 * "Text style", at the top of the Style tab's Text section: the site's text
 * styles, each previewed in its own look, and None. Picking one gives the
 * block its whole look (font, size per device, line height, weight, letter
 * spacing and case) by writing or replacing the one text-style entry in the
 * block's class list (`text-style-choice`), so a heading can look like
 * "Display" and a paragraph like "Eyebrow".
 *
 * A page edit, as applying a shared style is: an author who may not change
 * the site's design may still choose one, and a block whose design is held
 * may not. Not drawn while a shared style is the target, since a shared
 * style wears no text style.
 *
 * Its menu ends with "Create text style from this block", for an author who
 * may change the site's design: a new text style holding the block's text
 * look, which the block then wears in place of its own copies, opened in
 * Design › Text. While a block wears one, "Edit" beside the picker opens
 * that text style there.
 *
 * @module text-style-picker
 */
import {
  blockLabelFrom,
  breakpointContexts,
  findNode,
  getBlock,
  newId,
  type BlockNode,
  type BreakpointSet,
  type NamedClass,
  type NodeStyles,
  TEXT_STYLE_PROPERTIES,
} from "@nextlyhq/blocks-engine";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nextlyhq/ui";
import { ChevronDown } from "lucide-react";
import * as React from "react";

import {
  EDITOR_WORDS,
  TEXT_STYLE_FROM_BLOCK_WORDS,
} from "../../glossary/editor-words";
import { useDrawnIn } from "../../panels/design/shared-style-save-dialog";
import {
  planTextStyle,
  planWearMadeTextStyle,
  textStyleOptions,
  wornTextStyle,
  type TextStyleOption,
} from "../../panels/design/text-style-choice";
import {
  blockTextLook,
  fluidSizesKept,
  textStyleFromBlockPlan,
} from "../../panels/design/text-style-plans";
import { TEXT_STYLES_FOLD } from "../../panels/design/text-styles-section";
import type { EditorState } from "../../store/editor-state";
import {
  useStyleGuide,
  type StyleGuideItem,
} from "../../style-guide/style-guide-state";
import type { EditClasses } from "../../styles/block-style-actions";
import { FieldRow } from "../field-row";
import { lockViewOf } from "../inspector";
import { sectionEntries, type SettingEntry } from "../settings-index";

import { SectionHeld } from "./section-held";
import {
  StyleTargetContext,
  type StyleFieldSurroundings,
} from "./style-field-surroundings";

/**
 * The site's class library, lent to the picker by the Style tab: the text
 * styles are read from it. `undefined` while it is unread, or for a host
 * that lends none, and then no picker is drawn.
 */
export const TextStyleLibrary: React.Context<
  readonly NamedClass[] | undefined
> = React.createContext<readonly NamedClass[] | undefined>(undefined);

/**
 * The site's design writes, lent to the picker by the Style tab, for making a
 * text style from a block: the whole-list class write and the author's right
 * to change the site's design. `undefined` for a host that lends none, and
 * then no text style is made here.
 */
export const TextStyleWrites: React.Context<
  | {
      readonly mayChange: boolean;
      readonly editClasses?: EditClasses | undefined;
    }
  | undefined
> = React.createContext<
  | {
      readonly mayChange: boolean;
      readonly editClasses?: EditClasses | undefined;
    }
  | undefined
>(undefined);

/** The sample every text style is previewed with, as Site text's rows are. */
const SAMPLE = "The quick survey";

/** The value the menu gives None, which no class id can be. */
const NONE = "";

/** The picker's label. */
const LABEL = "Text style";

/** Where text styles are made, said while the site has none. */
const NONE_YET = `No text styles yet. Make one in ${EDITOR_WORDS.design} › ${EDITOR_WORDS.type} › ${EDITOR_WORDS.textStyles}.`;

/** What the picker says while a state other than Normal is edited. */
const STATE_HELD = "A text style is the same in every state.";

/**
 * "Text style" as "Find a setting" finds it: by its name and the site's
 * text styles' names, in the Text section it leads, set where the block
 * wears one. Drawn above the section's rows rather than as one, so without
 * this entry a search for it hid the Text section it is in. Listed where the
 * picker is drawn: for a block, never a shared style, once the library is
 * read, and only where the Text section is (`text`, as the Style tab's
 * entries hold it).
 */
export function textStyleEntries(
  node: BlockNode | undefined,
  library: readonly NamedClass[] | undefined,
  text: { readonly key: string; readonly label: string } | undefined,
  shared: boolean
): SettingEntry[] {
  if (node === undefined || library === undefined || text === undefined)
    return [];
  if (shared) return [];
  return sectionEntries("style", text, [
    {
      id: TEXT_STYLE_SETTING,
      label: LABEL,
      // The names alone: a name's preview needs the site's tokens, and a
      // search reads words.
      options: textStyleOptions(library, undefined, "light").map(
        option => option.name
      ),
      set: wornTextStyle(library, node.classes ?? []) !== undefined,
    },
  ]);
}

/** The id the Text style entry is listed by. */
const TEXT_STYLE_SETTING = "textStyle";

/** The picker, or a note where the site has no text styles yet. */
export function TextStylePicker({
  surroundings,
}: {
  surroundings: StyleFieldSurroundings;
}): React.JSX.Element | null {
  const library = React.useContext(TextStyleLibrary);
  const target = React.useContext(StyleTargetContext);
  // The section's hold (a locked block, or one inside held content), which
  // the write is refused by as well.
  const sectionHeld = React.useContext(SectionHeld);
  const labelId = React.useId();
  const [refusal, setRefusal] = React.useState<{
    nodeId: string;
    reason: string;
  } | null>(null);
  const writes = React.useContext(TextStyleWrites);
  const guide = useStyleGuide();
  const { editor, nodeId, state, tokens, prefersDark } = surroundings;
  // The editor as it is when a made text style comes back, not as it was
  // when the menu item was chosen.
  const latest = React.useRef(editor);
  latest.current = editor;
  const waitDrawn = useDrawnIn(library);
  // The library as it last arrived, so a wait that ends on its timer is told
  // apart from one that saw the style drawn.
  const drawnFrom = React.useRef(library);
  drawnFrom.current = library;
  const drawnIn = React.useCallback(
    async (id: string): Promise<readonly NamedClass[] | undefined> => {
      await waitDrawn(id);
      const now = drawnFrom.current;
      return now?.some(entry => entry.id === id) === true ? now : undefined;
    },
    [waitDrawn]
  );
  // One text style made at a time: a second press while the first is
  // stored would make a second.
  const making = React.useRef(false);
  if (library === undefined || target.kind !== "block") return null;
  const options = textStyleOptions(
    library,
    tokens,
    prefersDark ? "dark" : "light"
  );
  const editClasses =
    writes?.mayChange === true ? writes.editClasses : undefined;
  if (options.length === 0 && editClasses === undefined) {
    return (
      <p className="nx-inspector__note" data-control="text-style">
        {NONE_YET}
      </p>
    );
  }
  const worn = wornTextStyle(
    library,
    findNode(editor.document.nodes, nodeId)?.classes ?? []
  );
  const inState = state !== "base";
  const held = inState || sectionHeld;
  const say = (reason: string | undefined): void =>
    setRefusal(reason === undefined ? null : { nodeId, reason });
  const choose = (id: string): void => {
    if (!held) say(applyPick(editor, nodeId, library, id));
  };
  const create = createOffer(editClasses, {
    editor: () => latest.current,
    nodeId,
    library,
    worn,
    sizes: sizesOf(surroundings.breakpoints),
    drawnIn,
    making,
    say,
    open: id => guide.openItem(textStyleItem(id)),
  });
  const said = refusal?.nodeId === nodeId ? refusal.reason : undefined;
  return (
    <fieldset className="nx-text-style-picker" data-control="text-style">
      <FieldRow label={LABEL} labelId={labelId}>
        <span className="nx-text-style-picker__control">
          <PickerMenu
            worn={worn}
            held={held}
            options={options}
            onChoose={choose}
            onCreate={create}
          />
          {worn === undefined ? null : (
            <EditTag
              name={nameOf(worn)}
              onOpen={() => guide.openItem(textStyleItem(worn.id))}
            />
          )}
        </span>
      </FieldRow>
      {inState ? <p className="nx-inspector__note">{STATE_HELD}</p> : null}
      {said === undefined ? null : (
        <p className="nx-inspector__note" role="alert">
          {said}
        </p>
      )}
    </fieldset>
  );
}

/**
 * The site's screen sizes on the viewport, widest first, as a block's own
 * value reaches down them, and its container sizes.
 */
function sizesOf(breakpoints: BreakpointSet | undefined): {
  readonly order: readonly string[];
  readonly containers: readonly string[];
} {
  const contexts = breakpointContexts(breakpoints);
  const on = (axis: string) =>
    contexts
      .filter(context => context.axis === axis)
      .map(context => context.id);
  return { order: on("viewport"), containers: on("container") };
}

/**
 * A text style as Design is asked to open it: on the Text tab, its section
 * unfolded to show its row, whose editor then opens.
 */
function textStyleItem(id: string): StyleGuideItem {
  return { kind: "text-style", id, fold: TEXT_STYLES_FOLD };
}

/** A text style's name as the picker shows it. */
function nameOf(style: NamedClass): string {
  return style.label ?? style.slug;
}

/**
 * A pick written to the page: the text style chosen, or None for `""`. The
 * refusal in words, or nothing once applied.
 */
function applyPick(
  editor: EditorState,
  nodeId: string,
  library: readonly NamedClass[],
  id: string
): string | undefined {
  const plan = planTextStyle(
    editor.document,
    nodeId,
    library,
    id === NONE ? null : id,
    lockViewOf(editor)
  );
  if (!plan.ok) return plan.reason;
  if (plan.ops.length === 0) return undefined;
  return editor.applyAll(plan.ops) === null
    ? "This change could not be applied to the page."
    : undefined;
}

/**
 * "Create text style from this block", where the site's design may be
 * changed here: makes the style, then says why not or opens it.
 */
function createOffer(
  editClasses: EditClasses | undefined,
  args: {
    readonly editor: () => EditorState;
    readonly nodeId: string;
    readonly library: readonly NamedClass[];
    readonly worn: NamedClass | undefined;
    readonly sizes: ReturnType<typeof sizesOf>;
    readonly drawnIn: (
      id: string
    ) => Promise<readonly NamedClass[] | undefined>;
    readonly making: React.MutableRefObject<boolean>;
    readonly say: (reason: string | undefined) => void;
    readonly open: (id: string) => void;
  }
): (() => void) | undefined {
  if (editClasses === undefined) return undefined;
  return () => {
    if (args.making.current) return;
    args.making.current = true;
    void makeFromBlock({ ...args, editClasses }).then(answer => {
      args.making.current = false;
      if ("reason" in answer) {
        args.say(answer.reason);
        return;
      }
      args.say(undefined);
      args.open(answer.id);
    });
  };
}

/**
 * The picker's button, named with what the block wears, and its menu: None,
 * the site's text styles, and "Create text style from this block" last.
 */
function PickerMenu({
  worn,
  held,
  options,
  onChoose,
  onCreate,
}: {
  worn: NamedClass | undefined;
  /** Whether the block's text style can't be changed here. */
  held: boolean;
  options: readonly TextStyleOption[];
  onChoose: (id: string) => void;
  onCreate: (() => void) | undefined;
}): React.JSX.Element {
  const shown = worn === undefined ? "None" : nameOf(worn);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="nx-fonts__choice nx-text-style-picker__button"
          disabled={held}
          aria-label={`${LABEL}, ${shown}`}
          title={shown}
        >
          <span className="nx-fonts__choice-value">{shown}</span>
          <ChevronDown aria-hidden="true" size={14} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={8}
        className="nx-vars__menu nx-text-style-picker__menu"
      >
        <DropdownMenuRadioGroup
          value={worn?.id ?? NONE}
          onValueChange={onChoose}
        >
          <DropdownMenuRadioItem value={NONE} data-text-style={NONE}>
            <span className="nx-vars__name">None</span>
          </DropdownMenuRadioItem>
          {options.map(option => (
            <TextStyleItem key={option.id} option={option} />
          ))}
        </DropdownMenuRadioGroup>
        {onCreate === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem data-text-style-create="" onSelect={onCreate}>
              {TEXT_STYLE_FROM_BLOCK_WORDS.create}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Edit, beside the picker: opens the worn text style in Design › Text. */
function EditTag({
  name,
  onOpen,
}: {
  name: string;
  onOpen: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="nx-text-style-picker__edit"
      data-text-style-edit=""
      aria-label={TEXT_STYLE_FROM_BLOCK_WORDS.open(name)}
      title={TEXT_STYLE_FROM_BLOCK_WORDS.open(name)}
      onClick={onOpen}
    >
      {TEXT_STYLE_FROM_BLOCK_WORDS.edit}
    </button>
  );
}

/** One text style in the list: its name, its sample in its look, its pair. */
function TextStyleItem({
  option,
}: {
  option: TextStyleOption;
}): React.JSX.Element {
  return (
    <DropdownMenuRadioItem
      value={option.id}
      data-text-style={option.id}
      className="nx-text-style-picker__item"
      // Named by the style and its pair; the sample is decoration.
      aria-label={
        option.pair === "" ? option.name : `${option.name}, ${option.pair}`
      }
    >
      <span
        className="nx-vars__name nx-text-style-picker__name"
        title={option.name}
      >
        {option.name}
      </span>
      <span
        className="nx-site-text__preview"
        aria-hidden="true"
        style={option.preview}
      >
        {SAMPLE}
      </span>
      {option.pair === "" ? null : (
        <span className="nx-text-style-picker__pair" aria-hidden="true">
          {option.pair}
        </span>
      )}
    </DropdownMenuRadioItem>
  );
}

/**
 * Makes a text style from a block's text look and dresses the block in it:
 * the site's class write first, as one step of the site's design, then,
 * once the canvas draws the new style, the page edit that wears it, as one
 * page step. The page edit is tried before anything is written, so a block
 * that can't wear another style never leaves one behind. Answers the style
 * made, or why not.
 */
async function makeFromBlock({
  editor,
  nodeId,
  library,
  worn,
  sizes,
  editClasses,
  drawnIn,
}: {
  /** The editor as it is now. */
  editor: () => EditorState;
  nodeId: string;
  library: readonly NamedClass[];
  worn: NamedClass | undefined;
  /** The site's screen sizes, widest first, and its container sizes. */
  sizes: ReturnType<typeof sizesOf>;
  editClasses: EditClasses;
  /**
   * The library the canvas draws with once it holds a style, or `undefined`
   * where it still doesn't after a wait.
   */
  drawnIn: (id: string) => Promise<readonly NamedClass[] | undefined>;
}): Promise<{ readonly id: string } | { readonly reason: string }> {
  const before = editor();
  const node = findNode(before.document.nodes, nodeId);
  if (node === undefined) {
    return { reason: "This block is no longer on the page." };
  }
  const start = planFromBlock(before, node, library, worn, sizes);
  if ("reason" in start) return start;
  const { id, look, make } = start;
  let label = "";
  const refused = await editClasses(existing => {
    const plan = make(existing);
    if (!plan.ok) return { reason: plan.reason };
    label = plan.classes.find(entry => entry.id === id)?.label ?? "";
    return { classes: plan.classes };
  });
  if (refused !== undefined) return { reason: refused };
  // Worn only once drawn, so the block never shows without its look; a
  // style not drawn by the end of the wait leaves the block as it was. The
  // block's own values are weighed against the library drawn now, and an
  // edit the author made to its text meanwhile is not undone by the style.
  const drawn = await drawnIn(id);
  const now = editor();
  const dressed =
    drawn !== undefined &&
    !changedMeanwhile(
      node,
      findNode(now.document.nodes, nodeId),
      drawn,
      worn
    ) &&
    wearMade(now, nodeId, drawn, id, look, sizes);
  return dressed
    ? { id }
    : { reason: TEXT_STYLE_FROM_BLOCK_WORDS.notWorn(label) };
}

/**
 * A text style made from a block, planned before anything is written: its
 * id, the look it holds, the class write that makes it, and the page edit
 * asked first against the library as it would be, so a block that can't
 * wear another style is refused before the site's design changes.
 */
function planFromBlock(
  before: EditorState,
  node: BlockNode,
  library: readonly NamedClass[],
  worn: NamedClass | undefined,
  sizes: ReturnType<typeof sizesOf>
):
  | {
      readonly id: string;
      readonly look: NodeStyles;
      readonly make: (
        existing: readonly NamedClass[]
      ) => ReturnType<typeof textStyleFromBlockPlan>;
    }
  | { readonly reason: string } {
  const look = blockTextLook(node.styles, worn?.styles, sizes.order);
  const title = blockLabelFrom(node.type, getBlock(node.type));
  const fluid = fluidSizesKept(worn, look);
  const id = newId();
  const make = (existing: readonly NamedClass[]) =>
    textStyleFromBlockPlan(existing, title, look, () => id, fluid);
  const tried = make(library);
  if (!tried.ok) return { reason: tried.reason };
  const first = planWearMadeTextStyle(
    before.document,
    node.id,
    tried.classes,
    id,
    look,
    sizes,
    lockViewOf(before)
  );
  return first.ok ? { id, look, make } : { reason: first.reason };
}

/**
 * Whether the author changed the block's text while the style was saved: a
 * text value it held taken off, or another text style picked (None
 * included). Wearing the made style would undo that.
 */
function changedMeanwhile(
  before: BlockNode,
  now: BlockNode | undefined,
  drawn: readonly NamedClass[],
  worn: NamedClass | undefined
): boolean {
  if (now === undefined) return true;
  if (ownLookTakenOff(before.styles, now.styles)) return true;
  return wornTextStyle(drawn, now.classes ?? [])?.id !== worn?.id;
}

/**
 * Whether a text look value the block held when the style was made is gone
 * from it now, at the device it was set at: wearing the made style would
 * put it back.
 */
function ownLookTakenOff(
  before: NodeStyles | undefined,
  now: NodeStyles | undefined
): boolean {
  return Object.entries(before?.base ?? {}).some(([device, values]) =>
    Object.keys(values ?? {}).some(
      property =>
        TEXT_STYLE_PROPERTIES.has(property) &&
        !(property in (now?.base?.[device] ?? {}))
    )
  );
}

/**
 * The block dressed in the style made from it, as the page stands now:
 * whether the page took the edit.
 */
function wearMade(
  now: EditorState,
  nodeId: string,
  library: readonly NamedClass[],
  id: string,
  look: NodeStyles,
  sizes: ReturnType<typeof sizesOf>
): boolean {
  const plan = planWearMadeTextStyle(
    now.document,
    nodeId,
    library,
    id,
    look,
    sizes,
    lockViewOf(now)
  );
  if (!plan.ok) return false;
  return plan.ops.length === 0 || now.applyAll(plan.ops) !== null;
}
