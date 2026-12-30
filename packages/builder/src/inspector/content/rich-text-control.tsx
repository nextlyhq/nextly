"use client";

/**
 * The rich text control: the field that edits a passage in place, and the
 * session it keeps while it is open.
 *
 * @module rich-text-control
 */

import {
  isOneParagraphProp,
  isRichTextValue,
  richTextToPlainText,
  takesLineBreaks,
  toOneParagraph,
  type BlockDocument,
  type RichTextNode,
  type RichTextValue,
} from "@nextlyhq/blocks-engine";
import { Button } from "@nextlyhq/ui";
import * as React from "react";

import { droppedNote } from "../../canvas/format-actions";
import type { FormatInlineStyles } from "../../canvas/format-bar-state";
import { richTextChanged } from "../../canvas/inline-rich-text";
import {
  useCustomWordColours,
  useWordColourForms,
} from "../../canvas/word-colours";
import { TypingCancel } from "../../store/live-draft";
import { joinTyping } from "../../store/typing-run";
import { composingKey } from "../commit-on-enter";
import { FieldRow } from "../field-row";
import { HeldHere } from "../held-by-lock";
import { propLabel } from "../inspector";

import type { ContentControlProps, ContentServices } from "./content-services";
import {
  PropRefusalContext,
  refusalWords,
  type PropRefusal,
} from "./prop-refusal";
import { FULL_EDITOR_WORDS, RichTextFullEditor } from "./rich-text-full-editor";

/** The live attachment of the shared editor to this field, while focused. */
interface RichTextSession {
  focus(at?: number): void;
  read(): unknown;
  detach(): void;
  /** Keep this attachment against anything else asking for the editor. */
  hold(): void;
}

/** Said where the host has no editor for the panel: where it is edited. */
function canvasOnlyNote(oneParagraph: boolean): string {
  return oneParagraph
    ? "Text is edited on the canvas here."
    : "Rich text is edited on the canvas here.";
}

/**
 * A passage as one string, to tell one stored passage from another; empty
 * for one that cannot be written out (a cycle), which no stored one is.
 */
function passageKey(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/** What the field's editor is attached with, for a one-paragraph value. */
type ParagraphMode = Parameters<
  Awaited<
    ReturnType<NonNullable<ContentServices["loadRichTextEditor"]>>
  >["attach"]
>[2];

/**
 * A one-paragraph value's attachment: held to one paragraph by the engine's
 * restriction, a paste that lost formatting said, and every change written as
 * it is typed, in this attachment's one run of typing.
 */
function typedLive(
  oneParagraph: boolean,
  run: object,
  onDropped: (dropped: boolean) => void,
  write: (value: unknown) => unknown
): ParagraphMode | undefined {
  if (!oneParagraph) return undefined;
  return {
    paragraph: {
      restrict: toOneParagraph,
      onDropped: () => onDropped(true),
      onChange: next => {
        joinTyping(run, () => write(next));
      },
    },
  };
}

/**
 * Attach the shared editor, with the one-paragraph mode where there is one and
 * how the words' own colours are held where the site has some.
 */
function attachField(
  editor: Awaited<
    ReturnType<NonNullable<ContentServices["loadRichTextEditor"]>>
  >,
  element: HTMLElement,
  value: unknown,
  mode: ParagraphMode | undefined,
  styles: FormatInlineStyles | undefined
) {
  const options = styles === undefined ? mode : { ...mode, styles };
  return options === undefined
    ? editor.attach(element, value)
    : editor.attach(element, value, options);
}

/**
 * The passage the field writes when it is left: what the editor read,
 * restricted to one paragraph for a value that is one.
 */
function passageToWrite(
  read: unknown,
  oneParagraph: boolean,
  run: object | null
): unknown {
  if (!oneParagraph || run === null) return read;
  return toOneParagraph(read).value;
}

/**
 * Whether the passage left in the editor differs from the one stored. A
 * one-paragraph value is compared as the restriction reads both: a heading
 * saved as plain words, as every heading was before it took formatting, is
 * the same words as the paragraph the editor reads back, and leaving it
 * untouched writes nothing (writing would turn the string into a paragraph
 * and mark the page changed with no edit made).
 */
function passageChanged(
  stored: unknown,
  left: unknown,
  oneParagraph: boolean
): boolean {
  if (!oneParagraph) return richTextChanged(stored, left);
  // The stored words go through the restriction a second time, as rich text,
  // as the editor's did: a string is read as its paragraph without a budget,
  // so a very long one, left untouched, would otherwise differ from what the
  // editor gives back by the lines the budget cuts, and be written short.
  return richTextChanged(
    toOneParagraph(toOneParagraph(stored).value).value,
    toOneParagraph(left).value
  );
}

/** The nodes of `text` as runs of one paragraph: each `\n` a line break. */
function runsOf(text: string): RichTextNode[] {
  return toOneParagraph(text).value.root.children[0]?.children ?? [];
}

/** A paragraph holding `children`, shaped as the engine's restriction makes one. */
function paragraphOf(children: RichTextNode[]): RichTextNode {
  return {
    ...(toOneParagraph("").value.root.children[0] ?? { type: "paragraph" }),
    children,
  };
}

/**
 * Inline elements whose end takes no typed text: a key typed at the end of a
 * link goes after it, not into it (Lexical's `canInsertTextAfter` is false
 * for a link), so the walk below stops beside one rather than entering it.
 */
const ENDS_OUTSIDE = new Set(["link", "autolink"]);

/**
 * The root's blocks with `runs` added where the attached editor's caret goes
 * when it is focused with no offset: Lexical's `selectEnd`, which descends
 * through each last child to the deepest last element (the end of a nested
 * list's last item, a table's last cell) and selects its end. A root whose
 * last block holds no children (a decorator) gets a paragraph after it.
 */
function endingWith(
  blocks: readonly RichTextNode[],
  runs: RichTextNode[]
): RichTextNode[] {
  const last = blocks.at(-1);
  if (last === undefined || !Array.isArray(last.children)) {
    return [...blocks, paragraphOf(runs)];
  }
  return [
    ...blocks.slice(0, -1),
    { ...last, children: atEnd(last.children, runs) },
  ];
}

/**
 * `children` with `runs` at their deepest end, as {@link endingWith} says.
 * The spine of last children is walked with a loop and rebuilt from the
 * bottom up, since a stored passage may nest without bound.
 */
function atEnd(
  children: readonly RichTextNode[],
  runs: RichTextNode[]
): RichTextNode[] {
  const spine: { siblings: readonly RichTextNode[]; last: RichTextNode }[] = [];
  let level = children;
  for (;;) {
    const last = level.at(-1);
    if (
      last === undefined ||
      !Array.isArray(last.children) ||
      ENDS_OUTSIDE.has(last.type)
    ) {
      break;
    }
    spine.push({ siblings: level, last });
    level = last.children;
  }
  let rebuilt: RichTextNode[] = [...level, ...runs];
  for (const { siblings, last } of spine.reverse()) {
    rebuilt = [...siblings.slice(0, -1), { ...last, children: rebuilt }];
  }
  return rebuilt;
}

/**
 * The passage with the keys typed while its editor loaded put where they
 * would have gone had it been attached: after the stored words, where the
 * attached editor's caret goes. A new line is a line break in a value held to
 * one paragraph, as the editor makes one there, and a new paragraph in a
 * whole passage. Built fresh: the stored passage is not changed.
 */
export function withTyped(
  passage: unknown,
  typed: string,
  oneParagraph: boolean
): unknown {
  if (typed === "") return passage;
  const base =
    isRichTextValue(passage) && passage.root.children.length > 0
      ? passage
      : toOneParagraph("").value;
  if (oneParagraph) {
    const next = {
      root: {
        ...base.root,
        children: endingWith(base.root.children, runsOf(typed)),
      },
    };
    return toOneParagraph(next).value;
  }
  const [first = "", ...rest] = typed.split("\n");
  return {
    root: {
      ...base.root,
      children: [
        ...endingWith(base.root.children, runsOf(first)),
        ...rest.map(line => paragraphOf(runsOf(line))),
      ],
    },
  };
}

/**
 * What a key pressed in the field before its editor attaches does to the
 * keys kept for it, or `undefined` for a key it does not take: one with
 * Ctrl, Meta or Alt (AltGr types a character, and is taken), one an input
 * method is composing, and every key that types nothing (Tab, arrows,
 * Escape), which go on as they did.
 */
function earlyKey(
  typed: string,
  key: {
    key: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    isComposing: boolean;
    altGraph: boolean;
  }
): string | undefined {
  if (key.isComposing || key.key === "Process" || key.key === "Dead") {
    return undefined;
  }
  if ((key.ctrlKey || key.metaKey || key.altKey) && !key.altGraph) {
    return undefined;
  }
  // By code point, so a character outside the basic plane goes whole.
  if (key.key === "Backspace") return [...typed].slice(0, -1).join("");
  if (key.key === "Enter") return `${typed}\n`;
  return [...key.key].length === 1 ? typed + key.key : undefined;
}

/**
 * Write the passage the field is left with, joined to the attachment's run
 * of typing for a value that is one paragraph.
 */
function writeLeft(
  next: unknown,
  oneParagraph: boolean,
  run: object | null,
  write: (value: unknown) => BlockDocument | null | void
): BlockDocument | null | void {
  if (!oneParagraph || run === null) return write(next);
  return joinTyping(run, () => write(next));
}

/**
 * The Content tab's rich-text prop: its name, and the passage under it.
 *
 * A whole passage (a Rich text's) also says where it is best edited, on the
 * canvas with the format bar, and offers "Open the full editor" for longer
 * work, where the host has an editor to open.
 */
export function RichTextControl({
  id,
  prop,
  disabled,
  onCommit,
  services,
}: ContentControlProps): React.JSX.Element {
  const oneParagraph = isOneParagraphProp(prop.schema);
  // Words that take their line breaks on Shift+Enter (a heading's), where
  // Enter alone ends the edit, as it does in the heading's line on the
  // canvas.
  const enterEnds = oneParagraph && takesLineBreaks(prop.schema);
  const label = propLabel(prop.name, prop.schema);
  const write = (value: unknown) => onCommit(prop.name, value);
  // Held by a lock or the person's role around it: a held fieldset does not
  // stop typing in a `contenteditable`, so the passage is told itself.
  const heldHere = React.useContext(HeldHere);
  const held = disabled || heldHere;
  // Why a write of this prop was refused, where the panel can say.
  const why = React.useContext(PropRefusalContext);
  const refusalOf =
    why === undefined ? undefined : (value: unknown) => why(prop.name, value);
  return (
    <FieldRow
      type="above"
      label={label}
      labelId={`${id}-label`}
      data-content-control={prop.schema.type}
    >
      <RichTextField
        id={id}
        labelledBy={`${id}-label`}
        value={prop.value}
        disabled={held}
        onCommit={write}
        refusalOf={refusalOf}
        services={services}
        oneParagraph={oneParagraph}
        enterEnds={enterEnds}
      />
      {oneParagraph || services?.loadRichTextEditor === undefined ? null : (
        <FullEditorEntry
          label={label}
          value={prop.value}
          disabled={held}
          onCommit={write}
          refusalOf={refusalOf}
          services={services}
        />
      )}
    </FieldRow>
  );
}

/**
 * The panel's line on where a Rich text is edited, and the button that opens
 * the full editor; closing it puts the focus back on the button, beside the
 * block still selected.
 */
function FullEditorEntry({
  label,
  value,
  disabled,
  onCommit,
  refusalOf,
  services,
}: {
  label: string;
  value: unknown;
  disabled: boolean;
  onCommit: (value: unknown) => BlockDocument | null | void;
  refusalOf: ((value: unknown) => PropRefusal) | undefined;
  services: ContentServices;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const button = React.useRef<HTMLButtonElement>(null);
  return (
    <>
      <p className="nx-inspector__note">{FULL_EDITOR_WORDS.line}</p>
      <Button
        ref={button}
        type="button"
        size="sm"
        variant="outline"
        className="nx-inspector__full-editor"
        disabled={disabled}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {FULL_EDITOR_WORDS.open}
      </Button>
      {open ? (
        <RichTextFullEditor
          label={label}
          value={value}
          onCommit={onCommit}
          refusalOf={refusalOf}
          services={services}
          onClose={() => setOpen(false)}
          returnFocus={() => button.current}
        />
      ) : null}
    </>
  );
}

/**
 * A passage's words for the field while no editor is attached: one line per
 * block, and one per item of a list, as the editor will lay them out, so the
 * field is as tall before it is focused as after.
 */
export function passagePreview(passage: RichTextValue): string {
  const lines: string[] = [];
  for (const block of passage.root.children) {
    const items =
      block.type === "list" && Array.isArray(block.children)
        ? block.children
        : [block];
    for (const item of items) {
      lines.push(
        richTextToPlainText({
          root: { ...passage.root, children: [item] },
        }).trim()
      );
    }
  }
  return lines.join("\n");
}

/**
 * A rich-text passage, edited in the inspector with the admin's one rich-text
 * editor. Shared by every surface that edits one: the Content tab's prop and a
 * placement's exposed field, each with its own label and write path.
 *
 * The editor is attached when the field is focused, loaded with the stored
 * passage, and what it reads is committed once when the field is left, so an
 * edit is one entry in the history. There is one editor for the whole admin:
 * while it is held on the canvas the field says so and writes nothing.
 *
 * Read-only is passed to the element itself: a disabled fieldset does not
 * stop typing in a `contenteditable`.
 */
export function RichTextField({
  id,
  labelledBy,
  value,
  disabled,
  onCommit,
  refusalOf,
  services,
  oneParagraph = false,
  enterEnds = false,
}: {
  id: string;
  /** The id of the element naming the field. */
  labelledBy: string;
  /**
   * The value is one paragraph of words with bold, italic, links and line
   * breaks (a Text's): edited held to that, and written as it is typed, the
   * typing joined into one step of the history, so the canvas shows the words
   * as they go in.
   */
  oneParagraph?: boolean;
  /**
   * Enter ends the edit, and Shift+Enter is the line break (a heading's
   * words), rather than Enter breaking the line as it does in a Text.
   */
  enterEnds?: boolean;
  /** The passage stored, or `undefined` for none. */
  value: unknown;
  disabled: boolean;
  /**
   * Write the passage the editor reads; `null` when the write was refused,
   * which keeps the passage open with the author's words.
   */
  onCommit: (value: unknown) => BlockDocument | null | void;
  /**
   * Why a write was refused, asked once it is, so the field says the real
   * reason; without it the field does not guess one.
   */
  refusalOf?: ((value: unknown) => PropRefusal) | undefined;
  services: ContentServices | undefined;
}): React.JSX.Element {
  const field = React.useRef<HTMLDivElement | null>(null);
  // The field as state too: what is drawn in it follows the theme it sits in.
  const [drawnField, setDrawnField] = React.useState<HTMLElement | null>(null);
  const holdField = React.useCallback((element: HTMLDivElement | null) => {
    field.current = element;
    setDrawnField(element);
  }, []);
  const session = React.useRef<RichTextSession | null>(null);
  // Whether the field still has focus, so an editor that finishes loading
  // after the author has moved on is not attached to a field nobody is in.
  const focused = React.useRef(false);
  const [loading, setLoading] = React.useState(false);
  const [refused, setRefused] = React.useState<
    "held" | "unsupported" | "unsaved" | null
  >(null);
  // Why the last write was refused, while a refused passage is held open.
  const [reason, setReason] = React.useState<PropRefusal | undefined>(
    undefined
  );
  // What the page holds now, which the passage left is compared with.
  const storedNow = React.useRef(value);
  storedNow.current = value;
  // Takes back what this attachment's typing wrote, on Escape.
  const cancelTyping = React.useContext(TypingCancel);
  const load = services?.loadRichTextEditor;
  const editable = !disabled && load !== undefined;
  // A one-paragraph value is read through its restriction, so an older
  // string opens as its words and line breaks.
  const passage = oneParagraph ? toOneParagraph(value).value : value;
  // The latest render's passage, for a write made after this render (the
  // field going before its editor arrived).
  const passageNow = React.useRef(passage);
  passageNow.current = passage;
  // The run of typing this attachment's writes join, one per attachment.
  const typing = React.useRef<object | null>(null);
  const [dropped, setDropped] = React.useState(false);
  // How words given one of the site's colours are held and drawn here.
  const colours = useWordColourForms(drawnField);
  const custom = useCustomWordColours();
  // The keys typed while the editor loads, each new line a `\n`: kept here,
  // since the field takes no typing itself, and handed to the editor with
  // the stored passage once it attaches.
  const typed = React.useRef("");
  // Whether an editor is being loaded for this field now, which the keys
  // are kept for.
  const awaiting = React.useRef(false);

  // Loaded as soon as the field is drawn, so focusing it attaches at once
  // rather than after a fetch the author would type through.
  React.useEffect(() => {
    if (editable) load().catch(() => undefined);
  }, [editable, load]);

  // The host's hold on this passage while it is open; see `OpenPassages`.
  const release = React.useRef<(() => void) | null>(null);

  const attach = async (): Promise<void> => {
    const element = field.current;
    if (!editable || element === null || session.current !== null) return;
    setLoading(true);
    // Keys are kept for the editor only while it is on its way: once it has
    // attached, or refused, the field takes none (see `takeEarlyKey`).
    awaiting.current = true;
    let editor: Awaited<ReturnType<typeof load>>;
    try {
      editor = await load();
    } catch {
      // The editor could not be loaded: the field stays as it is, read-only,
      // and the keys typed while it loaded are written without it.
      awaiting.current = false;
      writeTyped();
      return;
    } finally {
      awaiting.current = false;
      setLoading(false);
    }
    if (!focused.current || session.current !== null) return;
    typing.current = {};
    // The keys typed while it loaded go in with the stored passage, where
    // the caret goes once it is focused below: at the end.
    const early = typed.current;
    typed.current = "";
    const attachment = attachField(
      editor,
      element,
      // The passage the page holds NOW: an undo or a reset while the editor
      // loaded is what the kept keys are added to, not the one at focus.
      withTyped(passageNow.current, early, oneParagraph),
      typedLive(oneParagraph, typing.current, setDropped, next =>
        latestWrite.current(next)
      ),
      colours.forms
    );
    if (attachment.status === "refused") {
      // Not editable here: the typed keys go with the edit, and the field
      // shows what the page holds, beside the note saying why.
      element.textContent = previewNow.current;
      setRefused(attachment.reason);
      return;
    }
    setRefused(null);
    session.current = attachment.session;
    // Finished through the latest render's `finish`, whose write path is the
    // current one.
    release.current =
      services?.openPassages?.hold(() => latestFinish.current()) ?? null;
    attachment.session.focus();
    // A one-paragraph value is written as it is typed, so the keys typed
    // while the editor loaded are written now, in the attachment's run.
    const run = typing.current;
    if (early !== "" && oneParagraph && run !== null) {
      const next = passageToWrite(attachment.session.read(), true, run);
      joinTyping(run, () => latestWrite.current(next));
    }
  };

  /**
   * Write the keys typed while the editor loaded, without it: the author
   * left, or the field went, before it arrived, or it could not be loaded.
   * Where the page refuses the write (a size cap, a lock), the keys are kept
   * and shown, with the reason, as a refused passage's words are: focusing
   * the field again hands them to the editor with the passage, to shorten or
   * let go with Escape. A field that has gone has no one to keep them for.
   */
  const writeTyped = (): void => {
    const early = typed.current;
    if (early === "") return;
    // Cleared before the write: a written passage is drawn as the stored
    // one, and the keys shown after it again would show twice.
    typed.current = "";
    const next = withTyped(passageNow.current, early, oneParagraph);
    if (latestWrite.current(next) !== null) return;
    typed.current = early;
    if (field.current !== null) {
      field.current.textContent = previewNow.current + early;
    }
    setRefused("unsaved");
    setReason(refusalOf?.(next));
  };

  /**
   * A key pressed in the field while its editor loads: kept for the editor
   * when it is one the field takes, and shown, so the author sees it land.
   * Taken only from the field itself, and kept from the builder's shortcuts.
   */
  const takeEarlyKey = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    // Only while an editor is on its way to this field: one that refused it
    // (held on the canvas) is protecting words a direct write would replace.
    if (!awaiting.current || session.current !== null || !focused.current) {
      return;
    }
    if (event.target !== event.currentTarget) return;
    const next = earlyKey(typed.current, {
      key: event.key,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
      isComposing: event.nativeEvent.isComposing,
      altGraph: event.getModifierState("AltGraph"),
    });
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    typed.current = next;
    event.currentTarget.textContent = previewNow.current + next;
  };

  const finish = (): BlockDocument | null | void => {
    focused.current = false;
    const live = session.current;
    if (live === null) {
      release.current?.();
      release.current = null;
      // Left before the editor arrived: the keys typed for it are written.
      writeTyped();
      return null;
    }
    // Read and written BEFORE letting go: the words exist in the editor alone.
    // A one-paragraph value is written restricted, joining its typing run.
    const next = passageToWrite(live.read(), oneParagraph, typing.current);
    // Nothing left to write: a Text's words were written as they were typed,
    // or the passage was not changed. Written again, the edit changes nothing,
    // which the page refuses, and that refusal is not one: the words are on
    // the page. The canvas's own passages are let go the same way.
    if (!passageChanged(storedNow.current, next, oneParagraph)) {
      letGo(live);
      return undefined;
    }
    const written = writeLeft(next, oneParagraph, typing.current, onCommit);
    if (written === null) {
      // Refused (a size cap, a lock that arrived): the passage stays open with
      // the author's words, held against anything else taking the editor,
      // until they shorten it or press Escape, as on the canvas. Said with
      // the reason the panel gives, not a guess.
      live.hold();
      setRefused("unsaved");
      setReason(refusalOf?.(next));
      return null;
    }
    letGo(live);
    return written;
  };

  /** End the attachment and the host's hold on it. */
  const letGo = (live: RichTextSession): void => {
    release.current?.();
    release.current = null;
    session.current = null;
    typing.current = null;
    live.detach();
    // Detaching puts back what the element held when the editor attached:
    // the words from before this edit. The page's words are shown instead,
    // and a write that has yet to reach `preview` shows when it does.
    if (field.current !== null) field.current.textContent = previewNow.current;
    setRefused(null);
    setReason(undefined);
    setDropped(false);
  };

  /**
   * Escape on a refused passage: the words are let go, and so is what its
   * typing wrote, so the page and the canvas go back to the words from
   * before the edit. Where the typing can no longer be taken back (a save or
   * another edit came after it), the box shows what the page holds.
   */
  const discard = (live: RichTextSession): void => {
    const run = typing.current;
    letGo(live);
    if (run !== null) cancelTyping?.(run);
  };

  // A write as the author types, through the latest render's write path.
  const latestWrite = React.useRef(onCommit);
  latestWrite.current = onCommit;

  // While no editor is attached, the field shows the passage's words, set on
  // the element rather than rendered as children: the editor takes the
  // element's contents over once attached, and React must not own them.
  const preview = isRichTextValue(passage) ? passagePreview(passage) : "";
  const previewNow = React.useRef(preview);
  previewNow.current = preview;
  // A stored passage that changes under words the document refused (a Reset,
  // an undo) is what the page now holds: the refused draft is let go and the
  // field shows the stored one, rather than the draft and its notice sitting
  // over a value that has moved on. Keyed on the whole passage, so a change
  // its plain text would not show is still seen.
  const storedKey = passageKey(value);
  const refusedNow = React.useRef(refused);
  refusedNow.current = refused;
  const latestLetGo = React.useRef(letGo);
  latestLetGo.current = letGo;
  React.useEffect(() => {
    const live = session.current;
    if (live !== null && refusedNow.current === "unsaved") {
      latestLetGo.current(live);
    }
    if (session.current === null && field.current !== null) {
      // With the keys typed for an editor still loading, still shown.
      field.current.textContent = preview + typed.current;
    }
  }, [storedKey, preview]);

  // A passage left open when the block changes or the panel goes is finished,
  // so nothing typed is lost and the shared editor is never left held. Read
  // through a ref so the cleanup commits with this render's write path.
  const latestFinish = React.useRef(finish);
  latestFinish.current = finish;
  React.useEffect(
    () => () => {
      latestFinish.current();
      // A passage the document refused stays open while its field is on
      // screen, where the author can shorten it or press Escape. Once the
      // field is gone it has no one to finish it, so it is let go rather
      // than left holding the shared editor and the unsaved state.
      const refused = session.current;
      if (refused !== null) {
        release.current?.();
        release.current = null;
        session.current = null;
        refused.detach();
      }
    },
    []
  );

  return (
    <>
      {/*
       * The site's colours as the admin's theme reads them, set one element
       * up and inherited: the editor saves the field's own style attribute
       * when it attaches and puts it back when it lets go, so values set on
       * the field would be the ones from before a theme change while it was
       * being edited.
       */}
      <div
        className="nx-inspector__rich-text-colours"
        style={{ ...colours.properties, display: "contents" }}
      >
        <div
          id={id}
          ref={holdField}
          className="nx-inspector__rich-text"
          role="textbox"
          aria-multiline="true"
          aria-labelledby={labelledBy}
          aria-readonly={!editable}
          aria-busy={loading}
          // Not editable until the shared editor attaches and makes it so:
          // keys typed into the bare element would be replaced by the stored
          // passage the moment the editor took the element over. Keys typed
          // before then are kept by the field instead (`takeEarlyKey`), and
          // handed to the editor with the passage.
          tabIndex={0}
          onFocus={() => {
            focused.current = true;
            void attach();
          }}
          onBlur={finish}
          // Heard in the capture phase, before the editor's own key handling
          // on the field, which would type Enter as a line break; Shift+Enter
          // is still the break. Not while an input method is composing, Safari's
          // confirming Enter included.
          onKeyDownCapture={event => {
            if (!enterEnds || event.key !== "Enter") return;
            if (event.shiftKey || composingKey(event.nativeEvent)) return;
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.blur();
          }}
          onKeyDown={event => {
            takeEarlyKey(event);
            // Escape discards a change the document refused, deliberately.
            if (event.key !== "Escape" || refused !== "unsaved") return;
            const live = session.current;
            if (live === null) return;
            event.preventDefault();
            discard(live);
          }}
        />
      </div>
      {refused === null ? null : (
        <p className="nx-inspector__note" role="status">
          {refused === "held"
            ? "This passage is being edited on the canvas. Finish there first."
            : refused === "unsaved"
              ? refusalWords(reason, "Escape")
              : "This passage can't be edited here."}
        </p>
      )}
      {dropped ? (
        <p className="nx-inspector__note" role="status">
          {droppedNote(custom)}
        </p>
      ) : null}
      {load === undefined ? (
        <p className="nx-inspector__note">{canvasOnlyNote(oneParagraph)}</p>
      ) : null}
    </>
  );
}
