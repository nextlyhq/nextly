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
  findNode,
  getBlock,
  newId,
  type NamedClass,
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

import type { EditorState } from "../../editor-state";
import { EDITOR_WORDS, TEXT_STYLE_FROM_BLOCK_WORDS } from "../../editor-words";
import {
  planTextStyle,
  planWearMadeTextStyle,
  textStyleOptions,
  wornTextStyle,
  type TextStyleOption,
} from "../../panels/design/text-style-choice";
import {
  blockTextLook,
  textStyleFromBlockPlan,
} from "../../panels/design/text-style-plans";
import { useStyleGuide } from "../../style-guide/style-guide-state";
import type { EditClasses } from "../../styles/block-style-actions";
import { lockViewOf } from "../inspector";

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
    say,
    open: id => guide.openItem({ kind: "text-style", id }),
  });
  const said = refusal?.nodeId === nodeId ? refusal.reason : undefined;
  return (
    <fieldset
      className="nx-text-style-picker"
      data-control="text-style"
      disabled={held}
    >
      <div className="nx-inspector__field">
        <span className="nx-inspector__field-name" id={labelId}>
          {LABEL}
        </span>
        <span className="nx-text-style-picker__control">
          <PickerMenu
            worn={worn}
            options={options}
            onChoose={choose}
            onCreate={create}
          />
          {worn === undefined ? null : (
            <EditTag
              name={nameOf(worn)}
              onOpen={() => guide.openItem({ kind: "text-style", id: worn.id })}
            />
          )}
        </span>
      </div>
      {inState ? <p className="nx-inspector__note">{STATE_HELD}</p> : null}
      {said === undefined ? null : (
        <p className="nx-inspector__note" role="alert">
          {said}
        </p>
      )}
    </fieldset>
  );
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
    readonly say: (reason: string | undefined) => void;
    readonly open: (id: string) => void;
  }
): (() => void) | undefined {
  if (editClasses === undefined) return undefined;
  return () => {
    void makeFromBlock({ ...args, editClasses }).then(answer => {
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
  options,
  onChoose,
  onCreate,
}: {
  worn: NamedClass | undefined;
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
 * the site's class write first, as one step of the site's design, then the
 * page edit that wears it, as one page step. Answers the style made, or why
 * not.
 */
async function makeFromBlock({
  editor,
  nodeId,
  library,
  worn,
  editClasses,
}: {
  /** The editor as it is now. */
  editor: () => EditorState;
  nodeId: string;
  library: readonly NamedClass[];
  worn: NamedClass | undefined;
  editClasses: EditClasses;
}): Promise<{ readonly id: string } | { readonly reason: string }> {
  const node = findNode(editor().document.nodes, nodeId);
  if (node === undefined)
    return { reason: "This block is no longer on the page." };
  const look = blockTextLook(node.styles, worn?.styles);
  const title = blockLabelFrom(node.type, getBlock(node.type));
  const id = newId();
  let classes: readonly NamedClass[] = library;
  const refused = await editClasses(existing => {
    const plan = textStyleFromBlockPlan(existing, title, look, () => id);
    if (!plan.ok) return { reason: plan.reason };
    classes = plan.classes;
    return { classes: plan.classes };
  });
  if (refused !== undefined) return { reason: refused };
  const now = editor();
  const plan = planWearMadeTextStyle(
    now.document,
    nodeId,
    classes,
    id,
    lockViewOf(now)
  );
  if (!plan.ok) return { reason: plan.reason };
  if (plan.ops.length > 0 && now.applyAll(plan.ops) === null) {
    return { reason: TEXT_STYLE_FROM_BLOCK_WORDS.notMade };
  }
  return { id };
}
