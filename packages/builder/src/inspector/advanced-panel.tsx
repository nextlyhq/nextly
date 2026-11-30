/**
 * The block's HTML surface: its anchor (`id`), its own CSS classes, and the
 * attributes an author may add.
 *
 * ## Why these two sit together, and away from Content and Style
 *
 * Neither is a block PROPERTY — those are the block's own schema and live on
 * the Content tab — and neither is a style. They are the escape hatch: the way
 * an author reaches the rendered element itself, for an anchor to link to, a
 * `data-` attribute an analytics script reads, or an `aria-` attribute the
 * block's own markup does not offer.
 *
 * ## ONE writer for both fields
 *
 * They are written by a single function, because they decide each other. A
 * `cssId` beats an `id` in the attribute bag, so setting one changes whether
 * the other lands — and two commit paths, one per field, disagreed about that:
 * committing rows dropped the shadowed `id` and committing the id did not, so
 * clearing the id later brought a stale one back to life.
 *
 * ## Removal is `unset`, never `undefined`
 *
 * `applyOp` refuses `undefined` as a patch value and says why: the key
 * disappears when the op is stored, so a replayed edit would silently do
 * nothing. Clearing a field is `unset`, which survives being written down.
 *
 * @module advanced-panel
 */
import { checkCssClassNames, findNode } from "@nextlyhq/blocks-engine";
import { registeredBlocks } from "@nextlyhq/blocks-react";
import type { BlockResolver } from "@nextlyhq/blocks-react";
import { Button, Input, Label } from "@nextlyhq/ui";
import { Plus } from "lucide-react";
import * as React from "react";

import type { EditorState } from "../editor-state";
import { useDraftFieldEdit } from "../field-edit";

import { BUILT_IN_WRITES } from "./code-hints";
import { CssHint } from "./css-hint";
import {
  domIdsTaken,
  renderedIdIn,
  htmlUpdate,
  type HtmlFields,
  isBlankRow,
  problemMessage,
  rebasedRows,
  requestedId,
  rowsOf,
  rowProblems,
  sameDraft,
  wantedFields,
  type AttributeRow,
  type Draft,
  type RowProblem,
} from "./custom-attributes";
import { designReadOnlyReason, lockViewOf } from "./inspector";
import { SettingSlot } from "./settings-filter";

/** What Anchor (ID) is for, in its tooltip. */
const ANCHOR_HINT = "Lets a link jump here: #your-id";

/** How CSS classes are written, in its tooltip. */
const CLASSES_HINT = "Separate names with spaces.";

/**
 * What a refused write says, wherever it is refused.
 *
 * Names no single cause, because `apply` reports none: it answers `null` for
 * ANY refused op — a value past the document's byte limit, but equally an
 * update to a node a concurrent edit or an undo has removed, or a document
 * carrying duplicate node ids. Telling an author their page is full when their
 * block has gone sends them to fix the wrong thing.
 */
const REFUSED =
  "That change could not be saved. A very long value can push the page past its size limit; otherwise the block may have changed since you opened this tab.";

export interface AdvancedPanelProps {
  readonly nodeId: string;
  /**
   * The element's `id`, or `undefined` when the node carries no such field.
   *
   * The two are different states and the rule reads them differently: a stored
   * `""` is PRESENT, shadows any `id` in the bag below, and renders no id of
   * its own. The panel has to be able to say which one it is looking at, or the
   * empty-but-present one can never be removed.
   */
  readonly cssId: string | undefined;
  readonly attributes: Readonly<Record<string, string>> | undefined;
  readonly editor: EditorState;
  /**
   * Whether this is the tab currently on screen.
   *
   * The panel stays MOUNTED behind the other tabs — see the commit effect below
   * — so it no longer learns that the author looked away by being destroyed.
   * This is how it is told.
   */
  readonly active: boolean;
  /**
   * The definitions the CANVAS is rendering against.
   *
   * Which ids are taken depends on which nodes render, and that turns on the
   * block set. `Canvas` forwards a `render.blocks` resolver to `PageRenderer`,
   * so a host that supplies one and a panel that reached for the global
   * registry would be answering about two different pages: a node the canvas
   * renders would look like a placeholder here and free its id, and a node it
   * does not would reserve one.
   *
   * Optional, and defaulted to the same registry `PageRenderer` defaults to, so
   * the ordinary host states nothing and the two still agree.
   */
  readonly blocks?: BlockResolver;
}

export function AdvancedPanel({
  nodeId,
  cssId,
  attributes,
  editor,
  active,
  blocks,
}: AdvancedPanelProps): React.JSX.Element {
  const [draft, setDraft] = React.useState<Draft>(() => ({
    id: cssId ?? "",
    rows: rowsOf(attributes),
  }));
  /*
   * What the author has FINISHED typing, and the only thing verdicts are read
   * from. Judging every keystroke tells someone two characters into `data-x`
   * that `da` is not allowed, and `useDeferredValue` does not prevent that —
   * it schedules a background render immediately and catches up whenever
   * React has capacity, so intermediate values are judged and shown exactly as
   * they would be without it. Settling on blur is the behaviour the panel
   * actually wanted, and it says what it does.
   */
  const [settled, setSettled] = React.useState<Draft>({
    id: cssId ?? "",
    rows: rowsOf(attributes),
  });

  /*
   * What this panel last WROTE, so it can tell its own echo from a real change.
   *
   * The stored values must win when they change underneath the panel — an undo,
   * or an edit from somewhere else — or the fields go on showing what the
   * document no longer holds. But a write of our own comes back through the
   * same props, and resetting on that throws away whatever the author has typed
   * since: a row renamed to a refused name lost its text AND the explanation
   * beside it, in the same moment the valid attribute it replaced was deleted.
   */
  const lastWritten = React.useRef<HtmlFields | null>(null);
  /*
   * The draft as last SYNCHRONIZED with the document — what the fields held
   * when they were filled from it, or when a write of ours landed.
   *
   * A commit asks this before it asks anything else, because "the normalized
   * draft differs from what is stored" is not the same question as "the author
   * changed something", and answering the first one for the second wrote an
   * edit nobody made: a stored `" hero "` trims and a stored `DATA-X`
   * lowercases, so opening Advanced and switching tabs rewrote the document,
   * added an undo entry, and moved the anchor a link pointed at.
   */
  const loaded = React.useRef<Draft>(draft);
  const [refusal, setRefusal] = React.useState<string | undefined>(undefined);
  /*
   * A keystroke in the anchor or an attribute begins the field's edit, as in
   * every other field of the block: the page counts the draft as unsaved
   * work, Save pressed with focus still here writes it first (by the field's
   * own blur, below), and Escape puts back what was loaded.
   */
  const edit = useDraftFieldEdit();
  const typed = (): void => edit.begin(() => setDraft(loaded.current));
  React.useEffect(() => {
    const written = lastWritten.current;
    // Asked through the same function that decides whether a write is needed,
    // so "unchanged" means one thing here and there rather than two.
    if (
      written !== null &&
      htmlUpdate(written, { cssId, attributes }) === undefined
    ) {
      /*
       * CONSUMED, not merely matched. Left in place, the marker goes on
       * describing a state the document may return to — undo then redo lands
       * back on it, this branch returns again, and the panel keeps showing the
       * undone value while a later blur writes from that stale draft and erases
       * the redone edit. One echo, one write.
       */
      lastWritten.current = null;
      return;
    }
    const stored = { id: cssId ?? "", rows: rowsOf(attributes) };
    setDraft(stored);
    setSettled(stored);
    loaded.current = stored;
  }, [cssId, attributes]);

  const taken = React.useMemo(
    () =>
      domIdsTaken(editor.document.nodes, nodeId, blocks ?? registeredBlocks()),
    [editor.document, nodeId, blocks]
  );

  /*
   * Read at write time rather than closed over. The panel commits from an
   * unmount cleanup — see below — which runs after the render that removed it,
   * so a closure captured earlier would write a draft the author has since
   * changed.
   */
  const latest = React.useRef<Draft>(draft);
  latest.current = draft;
  const write = React.useRef<(next: Draft) => void>(() => {});

  /*
   * The ONE place an op leaves this panel.
   *
   * Both things that write — the field commit below and the empty-id removal
   * beside the CSS id — have to record the same three facts afterwards, and a
   * second `editor.apply` that recorded none of them is what let a removal
   * arrive at the effect above looking like an edit from somewhere else. The
   * effect then replaced the draft with the stored rows, discarding a refused
   * name and the explanation beside it. The module's own header names this
   * shape: two commit paths for one pair of fields, disagreeing about what they
   * had just written.
   *
   * Answers whether the op landed, so a caller can stop.
   */
  const store = React.useRef<
    (wanted: HtmlFields, update: { patch: object; unset: string[] }) => boolean
  >(() => false);
  store.current = (wanted, update): boolean => {
    /*
     * Asked of the live document, as every write path in the inspector asks:
     * the fields are read-only while the design is locked, but a lock set in
     * Layers after this panel drew must stop the next write too.
     */
    const locked = designReadOnlyReason(
      editor.document,
      nodeId,
      lockViewOf(editor)
    );
    if (locked !== undefined) {
      setRefusal(locked);
      return false;
    }
    const applied = editor.apply({
      kind: "update",
      id: nodeId,
      patch: update.patch,
      ...(update.unset.length > 0 ? { unset: update.unset } : {}),
    } as Parameters<EditorState["apply"]>[0]);
    /*
     * REFUSED ops leave the document alone, and `apply` says so by answering
     * `null`. Marking the attempt as written before knowing would tell the
     * effect above that the props it sees are this panel's own echo, so it
     * would stop re-reading the document and the field would go on showing a
     * value nothing stored.
     */
    if (applied === null) {
      setRefusal(REFUSED);
      return false;
    }
    setRefusal(undefined);
    lastWritten.current = wanted;
    return true;
  };

  write.current = (next: Draft): void => {
    /*
     * NOTHING is written unless the author edited something. Every other test
     * this could have used compares a NORMALIZED draft against the document,
     * and normalization is exactly what an untouched panel does to a value it
     * did not choose — so a panel that had only been looked at wrote a change,
     * added an undo entry, and moved the anchor a link pointed at.
     *
     * The refusal goes with it: a message about a save that failed is about a
     * pending change, and there is no longer one to fail.
     */
    if (sameDraft(next, loaded.current)) {
      setRefusal(undefined);
      return;
    }
    const stored = { cssId, attributes };
    // Read BEFORE `loaded` moves below, or it compares the draft against the
    // value this very write is about to record and always agrees.
    const asked = requestedId(next, loaded.current);
    const wanted = wantedFields(next, loaded.current, stored, taken);
    const update = htmlUpdate(wanted, stored);
    // Edited, but to something the document already holds — a value typed back
    // to what it was, or a row whose refusal leaves the stored bag as it was.
    // Nothing to save, so nothing left to report about saving.
    if (update === undefined) {
      setRefusal(undefined);
      return;
    }
    if (!store.current(wanted, update)) return;
    /*
     * REBASED onto what landed — the id as well as the rows, because the id is
     * normalized on the way out and the rows are not.
     *
     * Recording the raw draft here left the two disagreeing: the document held
     * `hero` while the draft still held `" hero "`, so the next commit saw an id
     * unchanged from what was loaded, declined to trim it a second time, and
     * patched the spaces back — breaking every fragment link to the block. The
     * rows were already rebased for the same reason; the id was the site this
     * rule had not reached.
     */
    // The DRAFT is text, so an absent field and an empty one are both the empty
    // box; the difference lives in `wanted` and is settled before this.
    const landed = wanted.cssId ?? "";
    loaded.current = { id: landed, rows: rebasedRows(next.rows, wanted) };
    /*
     * The FIELD only follows when the author's own id is the one that landed.
     *
     * A refused id — one another block already holds — is kept out of the write
     * while staying in the field with its reason beside it, so `wanted.cssId`
     * is the value the node already had rather than anything the author typed.
     * Rebasing the field onto that replaced the text they were fixing, and took
     * the collision message with it, because an unrelated attribute saved.
     */
    setDraft(current => ({
      // Unless the author has typed since, in which case theirs is newer than
      // anything this write knows about.
      id: current.id === next.id && landed === asked ? landed : current.id,
      rows: rebasedRows(current.rows, wanted),
    }));
  };

  const settle = (next: Draft): void => {
    setSettled(next);
    write.current(next);
  };

  /*
   * Read at commit time rather than closed over, for the same reason `latest`
   * is: both effects below run after a render the author has already moved on
   * from.
   */
  const settleLatest = React.useRef<() => void>(() => {});
  settleLatest.current = (): void => {
    settle(latest.current);
  };

  /*
   * Committed when the author LOOKS AWAY, and again if the panel goes away.
   *
   * The inspector's tabs activate on `mousedown`, so an author who types an
   * attribute and clicks Style leaves before the browser delivers the blur.
   * This tab's content is force-mounted for that reason — destroying it took
   * the draft with it, and took the explanation beside a refused row with it
   * too: renaming `data-x` to `onclick` and clicking Style correctly declined
   * to store the name, then discarded the row that said so, so returning to
   * Advanced showed `data-x` again and the author never learned why.
   *
   * Settled rather than merely written, because the verdicts an author needs to
   * come back to are read from the settled draft.
   */
  const shown = React.useRef(active);
  React.useEffect(() => {
    if (shown.current === active) return;
    shown.current = active;
    if (active) return;
    settleLatest.current();
  }, [active]);

  /*
   * Selecting another block DESTROYS this panel, through the key on it, and
   * so does closing the inspector. Neither passes through the effect above,
   * so a panel still on screen commits its draft here as well. One that was
   * not has already settled it on leaving the screen, and nothing can be
   * typed in it since: written again from the props it was last drawn with,
   * it would put back what an undo made since then took away.
   */
  React.useEffect(
    () => () => {
      if (shown.current) write.current(latest.current);
    },
    []
  );

  const change = (index: number, part: Partial<AttributeRow>): void => {
    typed();
    setDraft(current => ({
      ...current,
      rows: current.rows.map((row, at) =>
        at === index ? { ...row, ...part } : row
      ),
    }));
  };

  const remove = (index: number): void => {
    const next: Draft = {
      ...draft,
      rows: draft.rows.filter((_row, at) => at !== index),
    };
    setDraft(next);
    // Immediately: removal is a decision rather than a value being typed, and
    // there is nothing to coalesce.
    settle(next);
  };

  const idProblem = idProblemOf(settled.id, cssId ?? "", taken);
  /*
   * Analysed ONCE for the settled set, not once per row. Every verdict depends
   * on the whole set — who keeps a contested key, which keys refused rows are
   * holding — so asking row by row recomputed all of it for each row, and an
   * imported bag of a few hundred attributes stopped rendering.
   */
  const problems = React.useMemo(() => rowProblems(settled.rows), [settled]);
  /*
   * Whether removing the empty id would reveal one. The bag's `id` is dead
   * while the modelled field is present, so saying so is the difference
   * between "this does nothing visible" and "this changes the anchor".
   *
   * Asked of the RENDERER's reading rather than of this editor's. The two are
   * not the same rule: `attributeKey` trims a name on its way to being stored,
   * so an imported `" id "` normalizes to `id` under it while the renderer,
   * which matches the stored name, emits no id at all — and the note would then
   * promise to reveal something that was never there.
   */
  const emptyIdShadows = renderedIdIn(attributes) !== undefined;

  /*
   * Written directly rather than through the draft, because the draft cannot
   * hold the distinction: its id is text, and the box is already empty.
   */
  const removeEmptyId = (): void => {
    const update = htmlUpdate(
      { cssId: undefined, attributes },
      { cssId, attributes }
    );
    if (update === undefined) return;
    const wanted = { cssId: undefined, attributes };
    /*
     * Through the SAME writer as every other op this panel sends, so the echo
     * is recorded and the effect above does not mistake this panel's own write
     * for an edit from elsewhere. Written separately once, it discarded a
     * refused row and its reason every time an empty id was removed.
     *
     * `loaded` moves with it: the field is gone, so the draft is in step with
     * the document at an empty box, and the next commit has nothing to do
     * rather than proposing this removal a second time.
     */
    if (!store.current(wanted, update)) return;
    loaded.current = { id: "", rows: rebasedRows(latest.current.rows, wanted) };
  };

  return (
    <div className="nx-inspector__fields">
      {refusal === undefined ? null : (
        <p className="nx-attributes__problem" role="alert">
          {refusal}
        </p>
      )}
      <SettingSlot ids={["anchor"]}>
        <div className="nx-inspector__field">
          <Label htmlFor="nx-block-css-id">Anchor (ID)</Label>
          {/* What it writes, the root element's `id`, under what it is for:
              its hint lives in its tooltip, which a tap opens too. */}
          <CssHint
            writes={BUILT_IN_WRITES.anchor}
            summary={ANCHOR_HINT}
            opensOnTap
          >
            <Input
              id="nx-block-css-id"
              value={draft.id}
              placeholder="none"
              // Only while there is a problem to point at: an absent key
              // leaves the description its open tooltip gives it.
              {...(idProblem === undefined
                ? {}
                : { "aria-describedby": "nx-css-id-problem" })}
              aria-invalid={idProblem === undefined ? undefined : true}
              onChange={event => {
                typed();
                setDraft(current => ({ ...current, id: event.target.value }));
              }}
              onBlur={() => settle(latest.current)}
              onKeyDown={event => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                settle(latest.current);
              }}
            />
          </CssHint>
          {idProblem === undefined ? null : (
            <p
              className="nx-attributes__problem"
              id="nx-css-id-problem"
              role="alert"
            >
              {idProblem}
            </p>
          )}
          {/*
          The EMPTY-BUT-PRESENT id, which the box above cannot express.

          A field holding `""` shadows any `id` in the bag below and renders
          none of its own, so the element ends up with no id — and no amount of
          typing in an already-empty box says "remove it", because the draft
          matches what was loaded and a commit correctly finds nothing to do.
          This is the gesture that was missing.

          Shown only in that state. Cleaning it up on open would be a write
          nobody asked for, and folding it into an unrelated save would change
          the id the page renders as a side effect of editing an attribute:
          removing the modelled field UNSHADOWS the bag's `id`, so it has to be
          the author's decision and has to say what it does.
        */}
          {cssId !== "" ? null : (
            <p className="nx-inspector__note" role="status">
              This block has an empty id set, so it renders no id at all
              {emptyIdShadows
                ? " and the id in the attributes below is ignored"
                : ""}
              .{" "}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => removeEmptyId()}
              >
                Remove the empty id
              </Button>
            </p>
          )}
        </div>
      </SettingSlot>

      <SettingSlot ids={["cssClasses"]}>
        <CssClassesField
          nodeId={nodeId}
          stored={storedClassesOf(editor, nodeId)}
          editor={editor}
          active={active}
        />
      </SettingSlot>

      <SettingSlot ids={["attributes"]}>
        <fieldset className="nx-attributes">
          <legend className="nx-attributes__legend">Attributes</legend>
          {draft.rows.length === 0 ? (
            <p className="nx-inspector__note">No attributes on this block.</p>
          ) : (
            <>
              {/*
              Column headings, shown ONCE. Repeating "Name" and "Value" against
              every row is noise to look at, and worse to listen to: each
              repetition is another control announced with a word that already
              means the block's own name field above the tabs.

              `aria-hidden` because they label nothing — every input carries its
              own accessible name, which is unique per row and still contains
              the word written here.
            */}
              <div className="nx-attributes__head" aria-hidden="true">
                <span>Name</span>
                <span>Value</span>
              </div>
              <ul className="nx-attributes__rows">
                {draft.rows.map((row, index) => (
                  <AttributeRowFields
                    // Keyed by POSITION, not by name: a name is what the author is
                    // editing, so keying on it would remount the input on every
                    // keystroke and lose the caret.
                    key={`${nodeId}:${String(index)}`}
                    row={row}
                    index={index}
                    problem={problemOf(settled, problems, index, draft)}
                    onChange={change}
                    onCommit={() => settle(latest.current)}
                    onRemove={() => remove(index)}
                  />
                ))}
              </ul>
            </>
          )}
          {/* A button that looks like one, with an edge: a ghost button here
            read as indented text. */}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="nx-attributes__add"
            onClick={() =>
              setDraft(current => ({
                ...current,
                rows: [...current.rows, { name: "", value: "" }],
              }))
            }
          >
            <Plus aria-hidden="true" size={14} />
            Add attribute
          </Button>
        </fieldset>
      </SettingSlot>
    </div>
  );
}

/** The block's own class text as stored, or `undefined` where it has none. */
function storedClassesOf(
  editor: EditorState,
  nodeId: string
): string | undefined {
  const value: unknown = findNode(editor.document.nodes, nodeId)?.cssClasses;
  return typeof value === "string" ? value : undefined;
}

/**
 * The names of `text` to judge now: every name once the author has finished
 * the field, and while they type only the names a space has closed, so a name
 * half typed (`nx` on its way to `nxt-card`) is not refused yet.
 */
function finishedText(text: string, finished: boolean): string {
  return finished ? text : text.replace(/[^\t\n\f\r ]+$/, "");
}

/**
 * "CSS classes": the block's own class names, separated by spaces, added to
 * its root element beside the classes Nextly generates. Judged by the same
 * rule the save and the renderers use, name by name: the valid names are
 * written, and each refused one is listed under the field with the reason,
 * the author's text kept so it can be fixed.
 *
 * Written when the author finishes (Enter, leaving the field, the tab or the
 * block), as the anchor and attributes are, so an undo is one step per edit.
 */
function CssClassesField({
  nodeId,
  stored,
  editor,
  active,
}: {
  nodeId: string;
  stored: string | undefined;
  editor: EditorState;
  active: boolean;
}): React.JSX.Element {
  const id = React.useId();
  const [draft, setDraft] = React.useState(stored ?? "");
  // Whether the field holds what was last finished, so every name is judged.
  const [finished, setFinished] = React.useState(true);
  const [refusal, setRefusal] = React.useState<string | undefined>(undefined);
  // The text the field was filled with or last saved at: leaving a field
  // nobody changed writes nothing, even where the stored text would tidy.
  const loaded = React.useRef(stored ?? "");
  // A keystroke begins the field's edit, as the panel's other fields do: Save
  // pressed from here writes it first, and Escape puts back what was loaded.
  const edit = useDraftFieldEdit();
  // What this field last wrote, so its own echo is told from an undo.
  const lastWritten = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (
      lastWritten.current !== null &&
      lastWritten.current === (stored ?? "")
    ) {
      lastWritten.current = null;
      return;
    }
    lastWritten.current = null;
    setDraft(stored ?? "");
    setFinished(true);
    loaded.current = stored ?? "";
  }, [stored]);

  const latest = React.useRef(draft);
  latest.current = draft;
  const commit = React.useRef<() => void>(() => {});
  commit.current = (): void => {
    const text = latest.current;
    setFinished(true);
    // Back to what was saved: nothing is pending, so no save failed either.
    if (text === loaded.current) {
      setRefusal(undefined);
      return;
    }
    const next = checkCssClassNames(text).valid.join(" ");
    if (next === (stored ?? "")) {
      loaded.current = text;
      setRefusal(undefined);
      return;
    }
    // Asked of the live document, as every write in the panel asks.
    const locked = designReadOnlyReason(
      editor.document,
      nodeId,
      lockViewOf(editor)
    );
    if (locked !== undefined) {
      setRefusal(locked);
      return;
    }
    const applied = editor.apply(
      next === ""
        ? { kind: "update", id: nodeId, patch: {}, unset: ["cssClasses"] }
        : { kind: "update", id: nodeId, patch: { cssClasses: next } }
    );
    // A refused save leaves `loaded` where it was, so finishing the field
    // again tries again once whatever refused it has cleared.
    if (applied === null) {
      setRefusal(REFUSED);
      return;
    }
    loaded.current = text;
    setRefusal(undefined);
    lastWritten.current = next;
  };

  // Written when the author looks away (the tabs move on `mousedown`, before
  // the blur), and when the field goes away while on screen.
  const shown = React.useRef(active);
  React.useEffect(() => {
    if (shown.current === active) return;
    shown.current = active;
    if (!active) commit.current();
  }, [active]);
  React.useEffect(
    () => () => {
      if (shown.current) commit.current();
    },
    []
  );

  const refused = checkCssClassNames(finishedText(draft, finished)).refused;
  const refusedId = `${id}-refused`;
  return (
    <div className="nx-inspector__field">
      <Label htmlFor={id}>CSS classes</Label>
      {/* What it writes, names on the root element's `class`, under how to
          write them: its hint lives in its tooltip, which a tap opens too. */}
      <CssHint
        writes={BUILT_IN_WRITES.cssClasses}
        summary={CLASSES_HINT}
        opensOnTap
      >
        <Input
          id={id}
          value={draft}
          placeholder="none"
          spellCheck={false}
          autoComplete="off"
          // Only while names were refused: an absent key leaves the
          // description its open tooltip gives it.
          {...(refused.length === 0 ? {} : { "aria-describedby": refusedId })}
          aria-invalid={refused.length === 0 ? undefined : true}
          onChange={event => {
            edit.begin(() => {
              setDraft(loaded.current);
              setFinished(true);
            });
            setDraft(event.target.value);
            setFinished(false);
          }}
          onBlur={() => commit.current()}
          onKeyDown={event => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            commit.current();
          }}
        />
      </CssHint>
      {refused.length === 0 ? null : (
        <ul
          className="nx-css-classes__refused"
          id={refusedId}
          aria-label="Names not added"
        >
          {refused.map((each, at) => (
            <li
              key={`${String(at)}:${each.name}`}
              className="nx-attributes__problem"
            >
              {each.reason}
            </li>
          ))}
        </ul>
      )}
      {refusal === undefined ? null : (
        <p className="nx-attributes__problem" role="alert">
          {refusal}
        </p>
      )}
    </div>
  );
}

/** Why the CSS id will not be written, or `undefined`. */
function idProblemOf(
  id: string,
  stored: string,
  taken: ReadonlySet<string>
): string | undefined {
  const trimmed = id.trim();
  if (trimmed === "" || trimmed === stored) return undefined;
  return taken.has(trimmed)
    ? "Another block on this page already uses that id. Two elements with one id give a link, a label and a style rule two possible targets."
    : undefined;
}

/**
 * The verdict for one row, read from the settled draft but keyed to the live one.
 *
 * A row the author is still typing has no verdict yet, so a settled list that
 * no longer matches the live one at this position simply says nothing.
 */
function problemOf(
  settled: Draft,
  problems: readonly (RowProblem | undefined)[],
  index: number,
  live: Draft
): string | undefined {
  const behind = settled.rows[index];
  const now = live.rows[index];
  if (behind === undefined || now === undefined) return undefined;
  if (behind.name !== now.name) return undefined;
  /*
   * Every row problem is about the NAME, which is why the reason below is wired
   * to that input alone. A colliding id used to be the exception — a good name
   * with a value another block held — and it no longer reaches a row at all:
   * an id belongs in the field above, and that field carries its own collision
   * message on the one input whose value it is about.
   */
  const problem = problems[index];
  return problem === undefined ? undefined : problemMessage(problem);
}

function AttributeRowFields({
  row,
  index,
  problem,
  onChange,
  onCommit,
  onRemove,
}: {
  row: AttributeRow;
  index: number;
  problem: string | undefined;
  onChange: (index: number, part: Partial<AttributeRow>) => void;
  onCommit: () => void;
  onRemove: () => void;
}): React.JSX.Element {
  /*
   * Enter COMMITS here; it must not reach the form above. The builder mounts
   * inside the entry's `<form>`, and a single-line input with nothing
   * stopping the key implicitly submits it — so typing an attribute and
   * pressing Enter would save the whole entry.
   */
  const onEnter = (event: React.KeyboardEvent): void => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    onCommit();
  };
  const nameId = `nx-attr-name-${String(index)}`;
  const valueId = `nx-attr-value-${String(index)}`;
  const problemId = `nx-attr-problem-${String(index)}`;
  /*
   * The visible headings are short because they sit over the columns, and short
   * words REPEAT: "Name" is also the block's own name field above the tabs. So
   * the accessible name is made unique per row while still CONTAINING the
   * visible word, which is what lets someone say "name" to a voice control and
   * have it match what they can see.
   */
  const position = String(index + 1);
  return (
    <li className="nx-attributes__row">
      <div className="nx-attributes__pair">
        <Input
          id={nameId}
          value={row.name}
          placeholder="data-example"
          aria-label={`Name of attribute ${position}`}
          // Named so a screen reader reaches the reason with the field, rather
          // than leaving it as text that happens to sit nearby — and only when
          // the NAME is the thing that is wrong.
          aria-describedby={problem === undefined ? undefined : problemId}
          aria-invalid={problem === undefined ? undefined : true}
          onChange={event => onChange(index, { name: event.target.value })}
          onBlur={onCommit}
          onKeyDown={onEnter}
        />
        <Input
          id={valueId}
          value={row.value}
          aria-label={`Value of attribute ${position}`}
          onChange={event => onChange(index, { value: event.target.value })}
          onBlur={onCommit}
          onKeyDown={onEnter}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          // Named per row, because six identical "Remove" buttons give a screen
          // reader six identical announcements and no way to tell them apart.
          aria-label={
            isBlankRow(row) ? "Remove empty attribute" : `Remove ${row.name}`
          }
          onClick={onRemove}
        >
          Remove
        </Button>
      </div>
      {problem === undefined ? null : (
        <p className="nx-attributes__problem" id={problemId} role="alert">
          {problem}
        </p>
      )}
    </li>
  );
}
