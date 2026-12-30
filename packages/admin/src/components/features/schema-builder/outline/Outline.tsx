"use client";

/**
 * The Builder's outline: every field of the entity, at every depth, as one
 * indented tree, beside the settings panel.
 *
 * It draws what `outline-model` decides (which rows exist, which are
 * read-only, which show) and owns only what a person does to the view: what
 * is folded (remembered for this entity in this browser), what is being
 * looked for, which row has focus, and which row's menu is open. What a field
 * is and what changes it belong to the page, through `callbacks`.
 *
 * It is a tree to assistive technology, with the tree's keys (`tree-keys`).
 * A field moves by key, by its menu (Move up, Move down, Move to…) and by
 * drag, each judged by the one move rule and announced in its live region,
 * with focus kept on the field.
 */
import type { FocusEvent, JSX, ReactNode, RefObject } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { ALWAYS_AT_WIDTHS } from "@admin/components/features/entries/EntryForm/FieldRow";
import { useInTopBar } from "@admin/components/layout/header/TopBarPlaces";
import { Button } from "@admin/components/ui";
import { usePersistedStringSet } from "@admin/hooks/usePersistedState";
import type { BuilderFieldError } from "@admin/lib/builder/field-validators";
import {
  drawnAbove,
  endAddTarget,
  focusHolding,
  mayFocus,
} from "@admin/lib/builder/outline/focus-view";
import {
  containerPaths,
  flattenOutline,
  visibleRows,
  type OutlineNode,
  type VisibleRow,
} from "@admin/lib/builder/outline/outline-model";
import { cn } from "@admin/lib/utils";

import type { BuilderKind } from "../builder-config";
import { EmptyState } from "../builder-field-list/EmptyState";
import type { BuilderField } from "../types";

import { LevelEnd } from "./AddPlace";
import { FocusCrumbs } from "./FocusCrumbs";
import { MoveToDialog } from "./MoveToDialog";
import type { OutlineActions, OutlineCallbacks } from "./outline-types";
import { OutlineToolbar } from "./OutlineToolbar";
import { OutlineTree } from "./OutlineTree";
import { SystemFieldsContainer } from "./SystemFieldsContainer";
import { useFieldTypeLabel } from "./useFieldTypeLabel";
import {
  useOutlineActions,
  type OutlineActionState,
} from "./useOutlineActions";
import { useOutlineDrag } from "./useOutlineDrag";
import { useOutlineFocus, type OutlineFocus } from "./useOutlineFocus";
import { rowIdOf, useTreeKeyDown } from "./useTreeKeyDown";

export type { OutlineCallbacks } from "./outline-types";

type Props = {
  kind: BuilderKind;
  nodes: readonly OutlineNode[];
  /** The entity's built-in fields, shown above the outline. */
  systemFields: readonly BuilderField[];
  errors: ReadonlyMap<string, BuilderFieldError>;
  /** Where this entity's fold state is remembered, in this browser. */
  foldKey: string;
  selectedId: string | null;
  /** A read-only entity: nothing is added. */
  readOnly: boolean;
  callbacks: OutlineCallbacks;
  /** The entry form as editors see it, drawn while the preview is on. */
  renderPreview: () => ReactNode;
};

/** The tab stop: the focused row while drawn, else the selected row, else the first. */
function tabStopOf(
  rows: readonly VisibleRow[],
  focusedId: string | null,
  selectedId: string | null
): string | null {
  const drawn = (id: string | null) =>
    id !== null && rows.some(row => row.node.id === id) ? id : null;
  return drawn(focusedId) ?? drawn(selectedId) ?? rows[0]?.node.id ?? null;
}

/** The paths of a row's containers, outermost first. */
function ancestorPaths(nodes: readonly OutlineNode[], id: string): string[] {
  const byId = new Map(flattenOutline(nodes).map(node => [node.id, node]));
  const paths: string[] = [];
  let at = byId.get(id);
  while (at?.parentId) {
    at = byId.get(at.parentId);
    if (at) paths.unshift(at.path);
  }
  return paths;
}

/**
 * Focus back on a field a move asked for, once its row is drawn: unfolding
 * the containers it went into when they are folded, so the field it moved is
 * never left out of sight; dropped when nothing hides it but a find.
 */
function useRefocusAfterMove(
  state: OutlineActionState,
  rows: readonly VisibleRow[],
  nodes: readonly OutlineNode[],
  folded: ReadonlySet<string>,
  setFolded: (update: (prev: Set<string>) => Set<string>) => void,
  focus: OutlineFocus
): void {
  useEffect(() => {
    const drawn = (id: string) => rows.some(row => row.node.id === id);
    const id = state.takeRefocus(drawn);
    if (id === null) return;
    if (drawn(id)) {
      state.focusRow(id, true);
      return;
    }
    // A move took the field out of the focused container: Focus follows it to
    // the container holding it now, or ends at the top level, so the field
    // stays in view and keeps focus. The asked-for refocus waits for that.
    const { focused } = focus.view;
    if (
      focused &&
      !flattenOutline(focused.children).some(node => node.id === id) &&
      flattenOutline(nodes).some(node => node.id === id)
    ) {
      focus.show(focusHolding(nodes, id));
      return;
    }
    const closed = ancestorPaths(nodes, id).filter(path => folded.has(path));
    if (closed.length === 0) {
      state.takeRefocus(() => true);
      return;
    }
    setFolded(prev => {
      const next = new Set(prev);
      for (const path of closed) next.delete(path);
      return next;
    });
  });
}

/**
 * Keyboard focus on the row a change of Focus asked for, once it is drawn. Where none of them is
 * drawn, it goes to the nearest drawn row above them (their containers folded away, say), else,
 * while a container is focused, to `fallback`, the breadcrumb's Exit focus (an empty container),
 * rather than staying on a row the change took away.
 */
function useReturnAfterFocus(
  focus: OutlineFocus,
  rows: readonly VisibleRow[],
  state: OutlineActionState,
  fallback: RefObject<HTMLButtonElement | null>
): void {
  useEffect(() => {
    const drawn = (target: string) => rows.some(row => row.node.id === target);
    const { asked, id, candidates } = focus.takeReturn(drawn);
    if (id !== null) {
      state.focusRow(id, true);
      return;
    }
    if (!asked) return;
    const above = drawnAbove(focus.view.nodes, candidates, drawn);
    if (above !== null) state.focusRow(above, true);
    else if (focus.view.focused) fallback.current?.focus();
  });
}

/** Folding one container, remembered with the rest of the entity's. */
function useFolding(foldKey: string) {
  const [folded, setFolded] = usePersistedStringSet(foldKey);
  const toggle = useCallback(
    (path: string) =>
      setFolded(prev => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      }),
    [setFolded]
  );
  return { folded, setFolded, toggle };
}

/**
 * What the outline keeps while it is drawn: what is folded and looked for,
 * whether the preview is on, the rows that shows, and the actions, keys and
 * focus over those rows.
 */
function useOutlineView(
  nodes: readonly OutlineNode[],
  callbacks: OutlineCallbacks,
  foldKey: string
) {
  const typeLabel = useFieldTypeLabel();
  const { folded, setFolded, toggle } = useFolding(foldKey);
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState(false);
  const state = useOutlineActions(nodes, callbacks);
  const focus = useOutlineFocus(nodes);
  const { view: shown } = focus;
  const rows = useMemo(
    () => visibleRows(shown.nodes, folded, query, typeLabel, shown.rootLevel),
    [shown, folded, query, typeLabel]
  );
  // Focus is one more action on a row: once a container is shown on its own,
  // the first of its fields drawn takes keyboard focus, since its own row is
  // not drawn; with Find on, that is the first that matches. It depends on
  // `show` alone, which is stable, so the rows' actions stay the same object.
  const { show } = focus;
  const actions = useMemo<OutlineActions>(
    () => ({
      ...state.actions,
      focusContainer: id =>
        show(
          id,
          flattenOutline(
            flattenOutline(nodes).find(node => node.id === id)?.children ?? []
          ).map(node => node.id)
        ),
      // The focus view's own rule, so a row offers Focus only where it works.
      canFocusContainer: id => mayFocus(nodes, id),
    }),
    [state.actions, show, nodes]
  );
  useRefocusAfterMove(state, rows, nodes, folded, setFolded, focus);
  // The breadcrumb's Exit focus, where keyboard focus goes when a focused
  // container draws no row to take it.
  const exitRef = useRef<HTMLButtonElement | null>(null);
  useReturnAfterFocus(focus, rows, state, exitRef);
  const onKeyDown = useTreeKeyDown({
    rows,
    actions,
    focusRow: state.focusRow,
    toggle,
  });
  // The tab stop follows focus, so Tab back into the tree lands on the row
  // last focused, however it was reached.
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const id = rowIdOf(event.target);
    if (id !== null) state.setFocusedId(id);
  };
  return {
    typeLabel,
    setFolded,
    toggle,
    query,
    setQuery,
    preview,
    setPreview,
    exitRef,
    state,
    actions,
    focus,
    rows,
    finding: query.trim() !== "",
    onKeyDown,
    onFocus,
  };
}

export function Outline({
  kind,
  nodes,
  systemFields,
  errors,
  foldKey,
  selectedId,
  readOnly,
  callbacks,
  renderPreview,
}: Props): JSX.Element {
  const view = useOutlineView(nodes, callbacks, foldKey);
  const { state, rows, finding, setFolded } = view;
  // Adding at the end adds where the outline is showing: into the focused
  // container, or nowhere when that container takes no fields here.
  const endAdd = endAddTarget(view.focus.view);
  const movesId = useId();

  const tree = (
    <OutlineTree
      rows={rows}
      addable={!readOnly && !finding}
      finding={finding}
      typeLabel={view.typeLabel}
      errors={errors}
      selectedId={selectedId}
      tabStopId={tabStopOf(rows, state.focusedId, selectedId)}
      menuFor={state.menuFor}
      actions={view.actions}
      registerRow={state.registerRow}
      onToggle={view.toggle}
      onAddAt={callbacks.addAt}
      onKeyDown={view.onKeyDown}
      onFocus={view.onFocus}
      movesDescribedBy={movesId}
    />
  );

  const roomBeside = useContext(PreviewBesideContext);
  const place = previewPlace(view.preview, roomBeside);
  const list = (
    <div className="min-w-0 flex-1 space-y-4 p-4">
      {/* A built-in field's chip opens its settings as a row does. */}
      <SystemFieldsContainer
        systemFields={systemFields}
        onSelect={callbacks.select}
        selectedId={selectedId}
      />
      <OutlineToolbar
        query={view.query}
        onQueryChange={view.setQuery}
        onFoldAll={() => setFolded(() => new Set(containerPaths(nodes)))}
        onUnfoldAll={() => setFolded(() => new Set())}
        preview={view.preview}
        onPreviewChange={view.setPreview}
      />
      {view.focus.view.focused && (
        <FocusCrumbs
          crumbs={view.focus.view.crumbs}
          focusedError={errors.get(view.focus.view.focused.id)?.message}
          exitRef={view.exitRef}
          // Back with the selection kept: focus goes to the selected field if
          // that level draws it, else to the container that was focused.
          onGo={id =>
            view.focus.show(id, [
              selectedId,
              view.focus.view.focused?.id ?? null,
            ])
          }
          onExit={() =>
            view.focus.show(null, [
              selectedId,
              view.focus.view.focused?.id ?? null,
            ])
          }
        />
      )}
      <OutlineBody
        kind={kind}
        preview={place === "in-place"}
        renderPreview={renderPreview}
        onLeavePreview={() => view.setPreview(false)}
        empty={nodes.length === 0}
        noMatch={finding && rows.length === 0 ? view.query.trim() : null}
        readOnly={readOnly || endAdd === null}
        onAddAtEnd={() => endAdd && callbacks.addAt(endAdd)}
        tree={tree}
      />
      <OutlineMoves
        state={state}
        actions={view.actions}
        fields={callbacks.fields}
        keysId={movesId}
      />
      {/* Mounted from the start, so a screen reader is already watching it
          when a move is announced. */}
      <div aria-live="polite" className="sr-only">
        {state.announcement}
      </div>
    </div>
  );
  // One root whether or not the preview sits beside the list, so switching
  // it on, or a resize that moves it, never rebuilds the list (its focus, its
  // search, its rows). The column sits from under the toolbar to the window's
  // bottom edge, as the docked drawer does, and scrolls on its own.
  return (
    <div className="flex items-start">
      {list}
      {place === "beside" ? (
        <PreviewColumn renderPreview={renderPreview} />
      ) : null}
    </div>
  );
}

/**
 * Where the form preview is drawn: nowhere while it is off; beside the list
 * when the window has room for both; otherwise in the list's place.
 */
function previewPlace(
  on: boolean,
  roomBeside: boolean
): "off" | "beside" | "in-place" {
  if (!on) return "off";
  return roomBeside ? "beside" : "in-place";
}

/**
 * The preview as a column beside the list, as wide as the board draws it. It
 * sits from under the toolbar to the window's bottom edge, as the docked
 * drawer does, scrolls on its own, and keeps the form's fields at their widths
 * rather than stacking them in its narrow width.
 */
function PreviewColumn({
  renderPreview,
}: {
  renderPreview: () => ReactNode;
}): JSX.Element {
  // Where the toolbar sits decides where a sticky column starts.
  const toolbarInShellBar = useInTopBar();
  return (
    <section
      aria-label="What editors see"
      {...ALWAYS_AT_WIDTHS}
      className={cn(
        "shrink-0 overflow-y-auto border-l border-border p-4",
        toolbarInShellBar
          ? "sticky top-0 h-[var(--editor-scrollport,calc(100vh-var(--admin-bar-height)))]"
          : "sticky top-16 h-[calc(100vh-4rem)]"
      )}
      style={{ width: PREVIEW_COLUMN_PX }}
    >
      {renderPreview()}
    </section>
  );
}

/**
 * Whether the window has room to show the form preview as a column beside the
 * list (`PREVIEW_COLUMN_PX` wide), as the Builder's layout measures it; without
 * it, the preview takes the list's place, with a way back. Read by the outline
 * wherever it is drawn, so the layout need not hand it through every level.
 */
export const PreviewBesideContext = createContext(false);

/** The preview column's width beside the list, as the board draws it. */
export const PREVIEW_COLUMN_PX = 360;

/**
 * What moving a field adds to the outline: why the place a drag is over is
 * refused, while it is; the keys a row's description names; and Move to….
 */
function OutlineMoves({
  state,
  actions,
  fields,
  keysId,
}: {
  state: OutlineActionState;
  actions: OutlineActions;
  fields: OutlineCallbacks["fields"];
  keysId: string;
}): JSX.Element {
  const refusedHere = useOutlineDrag(actions);
  return (
    <>
      {refusedHere && <p className="text-sm text-destructive">{refusedHere}</p>}
      {/* The keys that open a row's actions are named once, by every row's
          own description (`OutlineTree`), so not here. */}
      <p id={keysId} hidden>
        Alt+Up and Alt+Down move the field; Alt+Left moves it out of its
        container, Alt+Right into the container above it; its actions offer Move
        to….
      </p>
      {state.moveToFor !== null && (
        <MoveToDialog
          fieldId={state.moveToFor}
          fields={fields}
          actions={actions}
          onClose={state.closeMoveTo}
        />
      )}
    </>
  );
}

/**
 * What the outline's place holds: the form preview while it is on; the empty
 * state when there is no field; otherwise the tree, and the add at its end.
 */
function OutlineBody({
  kind,
  preview,
  renderPreview,
  onLeavePreview,
  empty,
  noMatch,
  readOnly,
  onAddAtEnd,
  tree,
}: {
  kind: BuilderKind;
  preview: boolean;
  renderPreview: () => ReactNode;
  /** Leaves the preview for the list it took the place of. */
  onLeavePreview: () => void;
  empty: boolean;
  /** What was looked for, when nothing matches it. */
  noMatch: string | null;
  readOnly: boolean;
  onAddAtEnd: () => void;
  tree: ReactNode;
}): JSX.Element {
  if (preview) {
    // In the list's place, on a window without room for both: a way back to
    // the fields leads it, as well as the toolbar's preview switch.
    return (
      <section aria-label="What editors see" className="space-y-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onLeavePreview}
        >
          Back to the fields
        </Button>
        {renderPreview()}
      </section>
    );
  }
  if (empty) {
    return <EmptyState kind={kind} onAdd={onAddAtEnd} readOnly={readOnly} />;
  }
  return (
    <>
      {noMatch !== null && (
        <p className="text-sm text-muted-foreground">
          No field matches “{noMatch}”.
        </p>
      )}
      {tree}
      {/* The top level ends as every level does: "Add field here", and the
          hint that "/" in a row adds one too. */}
      {!readOnly && <LevelEnd level={1} onAdd={onAddAtEnd} />}
    </>
  );
}
