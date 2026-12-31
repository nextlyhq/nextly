"use client";

/**
 * The Page Builder as a document view: the screen the admin draws at
 * `/admin/collections/<slug>/<id>/builder` (or a Single's own address) for one
 * blocks field of the document.
 *
 * The admin holds everything around it — the document, its form, its lock, the
 * recovery offer, the leave guard and saving — so this binds the editor to the
 * field through the form's own `control` and draws nothing else.
 *
 * Someone who may read the document but not change it opens it here too
 * (`opensForReaders`), and gets the same editor marked "View only", with no
 * tool that edits and every edit refused (`readOnlyBecause`). A colleague's
 * claim is read-only only for now, so it draws the read-only page in the
 * editor's place until the lock is back. "Open as
 * form" goes through the view's `exit`, back to the document's edit form,
 * which keeps the same form mounted. The exit arrow does too, except on a
 * document that opens in the builder, where it goes back to where it was
 * opened from: a collection's list, or the Content screen for a Single.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/PageBuilderView
 */
import { sameStoredValue } from "@nextlyhq/blocks-engine";
import {
  navigateTo,
  useDocumentIdentity,
  useDocumentOpensIn,
  type DocumentViewProps,
} from "@nextlyhq/plugin-sdk/admin";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useController } from "react-hook-form";

import { BUILDER_VIEW_PATH } from "../../builder-view";
import { acceptedKinds, blocksOptionsOf } from "../../fields/blocks-options";
import { PageLayoutPicker } from "../page-layout";
import { PageBuilderCard } from "../PageBuilderCard";
import { useRestingPageRender } from "../use-resting-page-render";

import { BlocksEditor } from "./BlocksEditor";
import type { EditorReadOnly } from "./editor-read-only";
import { openAtFromSearch } from "./mount/builder-address";
import { rememberBuilderReturn } from "./mount/builder-return";
import { BuilderStartup } from "./mount/builder-startup";
import {
  EditorKeeperContext,
  useEditorKeeper,
  type EditorKeeper,
} from "./mount/kept-editor";
import { rowGuardedWrite } from "./mount/row-commit";
import { documentFrom, PLUGIN_SOURCE } from "./mount/stored-document";

type BoundProps = Pick<
  DocumentViewProps,
  "control" | "exit" | "fieldLocation" | "fieldPathIn"
> & {
  field: NonNullable<DocumentViewProps["field"]>;
  /** Where the exit arrow goes instead of the form; see `useBackToList`. */
  back?: { label: string; go: () => void } | undefined;
  /** The field's path in the document form, which is what binds to it. */
  name: string;
  /** The field's address, which names a repeater's row by its saved id. */
  address: string;
  /** Where the editor's history waits while the read-only page is drawn. */
  keeper?: EditorKeeper;
  /** Why the page may only be looked at, for as long as the view is open. */
  readOnly?: EditorReadOnly | undefined;
};

/** A read-only editor's hand-over to the form: nothing, as nothing changed. */
const NO_COMMIT = (): void => {};

/**
 * How many times a view-only editor's field has been given a different page
 * since it opened: another author's save, read into the form. The editor
 * reads its page once, as it mounts, so it is keyed by this to open again on
 * the page now stored. A page read again that is the same, stored value for
 * value, counts nothing, so a re-read draws nothing again. Always 0 for an
 * editor that edits, whose own commits change the field.
 */
function useReadVersion(
  value: unknown,
  readOnly: EditorReadOnly | undefined
): number {
  const [seen, setSeen] = useState({ value, version: 0 });
  const differs = readOnly !== undefined && seen.value !== value;
  const changed = differs && !sameStoredValue(seen.value, value);
  useEffect(() => {
    // Kept as the value now held either way, so it is compared once.
    if (differs) {
      setSeen(last => ({
        value,
        version: changed ? last.version + 1 : last.version,
      }));
    }
  }, [differs, changed, value]);
  return seen.version;
}

/** The editor, bound to the field the view opened for. */
function BoundEditor({
  control,
  exit,
  back,
  field: declaration,
  name,
  address,
  fieldLocation,
  fieldPathIn,
  keeper,
  readOnly,
}: BoundProps) {
  const { field } = useController({ name, control });
  const readVersion = useReadVersion(field.value, readOnly);
  // Inside a repeater's row, every hand-over to the form first asks where the
  // row is at that moment, by its id, and writes only if it is still where
  // the editor is bound: a row that moved or went in between would otherwise
  // take another row's layout. Outside a row the write is the field's own.
  const { onChange } = field;
  const commit = useMemo(
    () =>
      rowGuardedWrite(
        onChange,
        name,
        fieldPathIn === undefined ? undefined : () => fieldPathIn()
      ),
    [onChange, name, fieldPathIn]
  );
  // The section the address names, read once as the editor opens: the editor
  // acts on it once, and a later change to the address is the author's own
  // navigation rather than a request to jump again.
  const [openAt] = useState(() =>
    typeof window === "undefined"
      ? undefined
      : openAtFromSearch(window.location.search)
  );
  return (
    // Where the editor's page history waits while the read-only page is
    // drawn in its place, read by the editor as it mounts and unmounts.
    <EditorKeeperContext.Provider value={keeper}>
      {/* First, so the reads the editor asks as it mounts find it sent. */}
      <BuilderStartup />
      <BlocksEditor
        // No key from the value: the editor seeds its own history from the value
        // it opened with, and keying it by whether that value exists remounted it
        // on its own first commit into an empty field, losing its history. A
        // value replaced from outside — a restore — arrives with a fresh mount
        // of the whole view, which the admin gives it. A view-only editor
        // commits nothing, so every new page in the field is someone else's
        // save read in: it opens again on it (`useReadVersion`).
        key={readVersion}
        initialValue={field.value}
        // What an empty document has to be for this field, read from its own
        // declaration: a component store seeded as a page is refused on save.
        kinds={acceptedKinds(declaration)}
        // What the field accepts, so the editor offers nothing its save
        // refuses.
        allow={blocksOptionsOf(declaration).allow}
        // Never a write into the form from a page that may only be looked
        // at, whatever the editor hands over as it closes.
        onCommit={readOnly === undefined ? commit : NO_COMMIT}
        onClose={exit}
        readOnly={readOnly}
        back={back}
        name={name}
        control={control}
        openAt={openAt}
        address={address}
        location={fieldLocation}
        pathIn={fieldPathIn}
      />
    </EditorKeeperContext.Provider>
  );
}

/**
 * The page, drawn and not editable, while a colleague holds the document. The
 * admin says who above it and offers to ask for access; the editor would only
 * offer edits nobody may make.
 */
function ReadOnlyPage({ control, field: declaration, name }: BoundProps) {
  const { field } = useController({ name, control });
  const kinds = acceptedKinds(declaration);
  const document = useMemo(
    () => documentFrom(field.value, kinds),
    [field.value, kinds]
  );
  const page = useRestingPageRender(PLUGIN_SOURCE, document);
  return (
    <div className="nx-pb-view-fallback">
      <PageBuilderCard
        document={document}
        siteStyles={page.siteStyles}
        styleState={page.styleState}
        components={page.components}
        render={page.render}
        canEdit={false}
        href={undefined}
        onNavigate={() => {}}
        after={<PageLayoutPicker control={control} disabled />}
      />
    </div>
  );
}

/**
 * What the view draws: the read-only page while a colleague's claim lasts
 * (`"page"`), the editor that edits (`"edits"`), or the editor view-only, by
 * why the page may only be looked at.
 */
type Surface = "page" | "edits" | EditorReadOnly;

function surfaceOf(
  readOnly: boolean,
  readOnlyBecause: EditorReadOnly | undefined
): Surface {
  if (readOnlyBecause !== undefined) return readOnlyBecause;
  return readOnly ? "page" : "edits";
}

/**
 * Which surface to draw, or `null` for the one commit between two.
 *
 * Leaving the editor hands its unsaved work to the form as it unmounts, and
 * that lands AFTER anything drawn in the same commit has read the field. The
 * read-only page, or a view-only editor, drawn beside it would show the page
 * from before the author's edits, and the read-only page's subscription to
 * the field starts too late to hear otherwise, while an editor reads its page
 * once, as it mounts. So the editor goes first, its work lands, and what
 * replaces it reads the field afterwards.
 */
function useSettledSurface(surface: Surface): Surface | null {
  const [settled, setSettled] = useState(surface);
  useEffect(() => {
    setSettled(surface);
  }, [surface]);
  return settled === surface ? surface : null;
}

export function PageBuilderView({
  control,
  exit,
  field,
  fieldPath,
  fieldAddress,
  fieldLocation,
  fieldPathIn,
  readOnly,
  readOnlyBecause,
}: DocumentViewProps): React.JSX.Element | null {
  // The admin names the field for a view offered on a field type, and asks the
  // author first where the document has several; without one there is nothing
  // to bind to. The field it names is always a named one — an unnamed group
  // only arranges the form, and the admin reads through it to the fields
  // inside — but the declaration type allows a nameless field, so the name is
  // settled here once rather than assumed below.
  //
  // Bound by the field's path in the form (`hero.body` inside a named group),
  // which the declaration's own name does not carry: bound by `body`, the
  // editor would read and write a top-level field of that name, or none. An
  // admin that passes no path names a top-level field, whose path is its name.
  const name = field === undefined ? undefined : (fieldPath ?? field.name);
  // The field's address, which the view's own address carries: inside a
  // repeater's row it names the row by its saved id, so it stays the same
  // when the rows are reordered and the form path does not.
  const address = fieldAddress ?? name;
  const leave = useLeaveToField(exit, address);
  const back = useBackToList();
  const wanted = surfaceOf(readOnly, readOnlyBecause);
  // The editor's history, kept while the lock is lost and the read-only page
  // is drawn in its place, for the editor that opens again once it is back.
  const keeper = useEditorKeeper(wanted === "page", address);
  const surface = useSettledSurface(wanted);
  if (
    field === undefined ||
    name === undefined ||
    address === undefined ||
    surface === null
  ) {
    return null;
  }
  // Keyed by the field's address, because the editor reads its document
  // once, when it mounts. Moving to another field's address keeps this view
  // mounted, and an editor that stayed would go on showing the first field's
  // page — and its history — while writing into the second. A new key
  // unmounts it first, so its unsaved work lands in the field it came from,
  // and the next editor starts from the field now named. The address rather
  // than the form path: a row that moves keeps its address, and its editor.
  // And by whether it edits: an editor whose person may no longer change the
  // page hands its work to the form and opens view-only, settled as above.
  return surface === "page" ? (
    <ReadOnlyPage
      key={address}
      control={control}
      exit={leave}
      field={field}
      name={name}
      address={address}
    />
  ) : (
    <BoundEditor
      key={`${address}:${surface}`}
      control={control}
      exit={leave}
      back={back}
      field={field}
      name={name}
      address={address}
      fieldLocation={fieldLocation}
      fieldPathIn={fieldPathIn}
      {...editorMode(surface, keeper)}
    />
  );
}

/**
 * How the editor is opened: editing, with its history kept while a
 * colleague's claim draws the read-only page in its place; else view-only
 * for as long as the view is open, with no history kept for later.
 */
function editorMode(
  surface: Exclude<Surface, "page">,
  keeper: EditorKeeper
): Pick<BoundProps, "keeper" | "readOnly"> {
  return surface === "edits" ? { keeper } : { readOnly: surface };
}

/**
 * Leaving for the entry form, remembering the field the editor was on by its
 * address, so the form returns the author to it — in a repeater, to the same
 * row wherever it now stands — with its way back in focused.
 */
function useLeaveToField(
  exit: () => void,
  address: string | undefined
): () => void {
  const identity = useDocumentIdentity();
  return useCallback(() => {
    if (address !== undefined) rememberBuilderReturn(identity, address);
    exit();
  }, [identity, address, exit]);
}

/**
 * The exit arrow's way out on a document that opens in the builder: where it
 * was opened from, as the admin names it, so an entry goes back to its list
 * ("Back to Pages") and a Single to the Content screen ("Back to content"). A
 * click on such a document lands here, so the form would be a screen the
 * author never opened; the place the click started is. Moving there leaves
 * the document, so the admin asks first about unsaved work, as any leave
 * does. Elsewhere, nothing: the arrow is "Exit editor" and goes back to the
 * form.
 */
function useBackToList(): { label: string; go: () => void } | undefined {
  const opens = useDocumentOpensIn();
  const list = opens?.opensIn === BUILDER_VIEW_PATH ? opens.list : undefined;
  return useMemo(
    () =>
      list === undefined
        ? undefined
        : {
            label: `Back to ${list.label}`,
            go: () => navigateTo(list.address),
          },
    [list]
  );
}
