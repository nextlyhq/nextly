"use client";

/**
 * How a document view restores its own field from a recovery point: as an
 * edit of its own, which the author can undo, rather than by being drawn
 * afresh over the restored values, which starts its history again.
 *
 * The view registers a handler; the body's Restore asks it first. A view that
 * registers none, or declines, is restored the old way.
 *
 * And which of the document's fields hold a value restored from a version,
 * unsaved: each is marked with the version it came from until it is saved,
 * its restore is undone, or it is edited (`useRestoredFieldMark`).
 *
 * @module components/features/entries/EntryForm/DocumentRestoreContext
 */
import { RotateCcw } from "lucide-react";
import type { JSX, ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { useFormContext } from "react-hook-form";

import { useDocumentHistory } from "@admin/components/features/versions/document-history-context";

/**
 * Applies the field's recovered value as one edit the author can undo.
 * Returns false to decline, and the document is then restored the old way.
 */
export type DocumentRestoreHandler = (value: unknown) => boolean;

/** Where the view's handler is kept, for the body's Restore to ask. */
export interface DocumentRestoreRegistry {
  current: DocumentRestoreHandler | null;
}

const DocumentRestoreContext = createContext<DocumentRestoreRegistry | null>(
  null
);

export function DocumentRestoreProvider({
  registry,
  children,
}: {
  registry: DocumentRestoreRegistry;
  children: ReactNode;
}): JSX.Element {
  return (
    <DocumentRestoreContext.Provider value={registry}>
      {children}
    </DocumentRestoreContext.Provider>
  );
}

/**
 * Registers how this document view restores its own field from a recovery
 * point (@experimental).
 *
 * While registered, Restore resets every OTHER field to the recovery point
 * and calls `restore` with this field's recovered value, unparsed, instead of
 * drawing the view afresh: the view applies it as an edit of its own, so the
 * author can undo it. Return false to decline (a value the view can't apply
 * as an edit), and the document is restored the old way. One handler per
 * view; a later registration replaces an earlier one. Does nothing outside a
 * document view.
 *
 * @param restore - applies the field's recovered value, or declines
 */
export function useDocumentRestore(restore: DocumentRestoreHandler): void {
  const registry = useContext(DocumentRestoreContext);
  // The latest handler, read when Restore runs, so a view re-rendering with a
  // new closure neither re-registers nor runs a stale one.
  const latest = useRef(restore);
  useLayoutEffect(() => {
    latest.current = restore;
  });
  useLayoutEffect(() => {
    if (registry === null) return;
    const handler: DocumentRestoreHandler = value => latest.current(value);
    registry.current = handler;
    return () => {
      if (registry.current === handler) registry.current = null;
    };
  }, [registry]);
}

/**
 * The version a field's value was restored from, as its mark names it ("“Launch
 * copy”", or its time), while the field holds that value unsaved; null
 * otherwise, and while a past version is on screen instead of the document.
 *
 * Read again whenever a restore, its Undo, a save or a reset changes what is
 * restored, and whenever the field's value changes, so editing the field
 * takes its mark away.
 *
 * The document's title is never marked, wherever it is drawn (the title
 * block, or a Single's own title drawn as a field): the restore's notice
 * counts it among the fields put back.
 *
 * Only a field drawn in the form the restore put values into is marked: not
 * one in another form under the same history, such as translation mode's
 * read-only source pane.
 *
 * @param name - the field's name in the document, top level
 */
/** The field that holds a document's title, which is never marked. */
const DOCUMENT_TITLE = "title";

export function useRestoredFieldMark(name: string | undefined): string | null {
  const { editor, viewing } = useDocumentHistory();
  // Outside a form, nothing is restored into it.
  const form = useFormContext() as ReturnType<typeof useFormContext> | null;
  const own =
    form !== null && editor?.restore.ownsForm?.(form.control) !== false;
  const restore =
    viewing === null && own && name !== DOCUMENT_TITLE
      ? editor?.restore
      : undefined;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!restore || name === undefined) return () => undefined;
      const offRestore = restore.subscribe?.(listener);
      const offForm = form?.subscribe({
        name,
        formState: { values: true },
        callback: listener,
      });
      return () => {
        offRestore?.();
        offForm?.();
      };
    },
    [restore, form, name]
  );
  const read = (): string | null =>
    (name !== undefined && restore?.markOf?.(name)) || null;
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * The mark beside a restored field's label: "Restored from <version> · not
 * saved". Drawn beside the label, never inside it, so the field's accessible
 * name stays its own.
 */
export function RestoredFieldMark({ source }: { source: string }): JSX.Element {
  return (
    <span className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-sm border border-foreground bg-background px-2 py-px text-xs font-medium text-foreground">
      <RotateCcw className="size-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0">Restored from {source} · not saved</span>
    </span>
  );
}

/**
 * A field that draws its own heading, a field group, marked when it holds a
 * value restored from a version: the mark sits right above its heading,
 * which is a button whose name it must not join.
 */
export function RestoredHeadingMark({
  name,
  children,
}: {
  name: string;
  children: ReactNode;
}): JSX.Element {
  const source = useRestoredFieldMark(name);
  // One element whether marked or not, the children always in the same
  // place: the keystroke that clears the mark must not remount the group
  // and its editors, which would drop focus and what is typed next.
  return (
    <div className={source === null ? undefined : "grid gap-2"}>
      {source === null ? null : <RestoredFieldMark source={source} />}
      {children}
    </div>
  );
}
