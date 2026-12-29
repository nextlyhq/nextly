"use client";

/**
 * A document's history, for a document view that draws it in its own layout.
 *
 * The entry form opens History from its bar, as a panel beside the fields. A
 * document view (the page builder) takes the window and has a bar of its own,
 * so the admin hands it the same history to place: whether it is offered,
 * open or closed (the address's `?history=1`, so Back closes it), an element
 * to draw the list in (its right panel), the version chosen in it, and that
 * version's actions: compare it with the current one, restore it as the
 * draft, and go back to the current draft.
 *
 * Nothing here is a second history. The list is the form's own panel drawn
 * inline (`VersionHistorySheet`), which also hands the chosen version to the
 * document (`DocumentHistoryContext`), so the form's body shows its fields
 * read-only wherever the view shows the form. The comparison is the
 * comparison page's own, in a wide dialog over the view; the restore is the
 * server's (`versionApi.restore`), which keeps the draft it replaces as
 * "Before restore" and publishes nothing.
 *
 * @module components/features/versions/document-view-history
 */

import type { JSX, ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { toast } from "@admin/components/ui";
import { formatDateTime } from "@admin/lib/dates/format";
import type { VersionScope } from "@admin/services/versionApi";

import { announce } from "./announce";
import {
  useDocumentHistory,
  type ViewedVersion,
} from "./document-history-context";
import { useHistoryAddress } from "./history-address";
import { useHistoryOffered, type HistoryOfferFacts } from "./history-offered";
import { LazyVersionHistorySheet } from "./LazyVersionHistorySheet";
import {
  RestoreAsDraftDialog,
  type RestoreAsDraftChoice,
} from "./RestoreAsDraftDialog";
import { restoredNotice } from "./restored-notice";
import { versionOnScreen } from "./version-actions";
import { versionAuthorLabel } from "./version-author";
import {
  VersionCompareDialog,
  type VersionComparePair,
} from "./VersionCompareDialog";

/** A past version on screen in a document view, as the view draws it. */
export interface DocumentViewPastVersion {
  readonly versionNo: number;
  /**
   * The version's stored values, by field name, once read: `undefined` while
   * it is read, or when the read failed (`failed`).
   */
  readonly values: Readonly<Record<string, unknown>> | undefined;
  readonly loading: boolean;
  readonly failed: boolean;
  /** When it was saved, as the author reads it; empty until known. */
  readonly savedAt: string;
  /** Who saved it, as history names them; empty until known. */
  readonly savedBy: string;
  /** Its name, where it has one. */
  readonly name: string | null;
}

/** A document's history as a document view places it. */
export interface DocumentViewHistory {
  /** Whether the document offers its history at all: saved, versioned, readable. */
  readonly offered: boolean;
  /** Whether the list is open. */
  readonly open: boolean;
  /** Open or close the list: opening adds a browser history entry, so Back closes it. */
  readonly setOpen: (open: boolean) => void;
  /** A ref for the element the list is drawn in; none mounted, none is drawn. */
  readonly panel: (element: HTMLElement | null) => void;
  /** The version chosen in the list, or null while the current draft shows. */
  readonly version: DocumentViewPastVersion | null;
  /** Compare the chosen version with the newest saved one, in a wide view. */
  readonly compare: (() => void) | undefined;
  /**
   * Restore the chosen version as the draft, after one question; absent
   * where the person may not, or the document keeps no drafts.
   */
  readonly restore: (() => void) | undefined;
  /** Whether a restore is running, which holds every other action meanwhile. */
  readonly restoring: boolean;
  /** Back to the current draft, as it was left. */
  readonly backToCurrent: () => void;
}

const DocumentViewHistoryContext = createContext<DocumentViewHistory | null>(
  null
);

/**
 * The document's history, for a document view to place, or null outside a
 * document view the admin hands one to.
 */
export function useDocumentViewHistory(): DocumentViewHistory | null {
  return useContext(DocumentViewHistoryContext);
}

/**
 * Where the history list is drawn: an element of the view's own layout, such
 * as its right panel. Draws an empty box while History is closed.
 */
export function DocumentHistoryPanel({
  className,
}: {
  className?: string;
}): JSX.Element | null {
  const history = useDocumentViewHistory();
  if (history === null || !history.open) return null;
  return (
    <div
      ref={history.panel}
      className={className}
      data-testid="document-history-panel"
    />
  );
}

/** What a restore came to: done, or refused with the reason to show. */
export type RestoreAsDraftOutcome =
  /** `left` names the fields the restore left as the draft has them. */
  { ok: true; left?: readonly string[] } | { ok: false; message: string };

export interface DocumentViewHistoryProviderProps {
  /** The document whose history it is, or null before its first save. */
  scope: VersionScope | null;
  /** The collection's or Single's slug, whose permission reads history. */
  slug: string;
  /** What decides whether history is offered (`useHistoryOffered`). */
  facts: HistoryOfferFacts;
  localized: boolean;
  /** Whether the document has Draft/Published, which the list pins. */
  lifecycle: boolean;
  retention?: number | false;
  /** The language being edited, which the list opens on. */
  editingLocale: string | null;
  /**
   * Whether a restore may be offered: the person may update the document,
   * it keeps drafts, and its writes are not refused.
   */
  mayRestore: boolean;
  /** Whether naming a version may be offered: a write to its history. */
  mayName: boolean;
  /** The document's writes are refused: its versions are not marked seen. */
  writesRefused: boolean;
  /** Whether writes are held at this instant (a lock, a save in flight). */
  writesHeld: boolean;
  /** Whether the editor holds work not yet saved, asked as a restore starts. */
  unsaved: () => boolean;
  /** Runs the restore: see `useViewVersionRestore`. */
  restoreAsDraft: (args: {
    versionNo: number;
    locale: string | null;
    choice: RestoreAsDraftChoice | null;
  }) => Promise<RestoreAsDraftOutcome>;
  children: ReactNode;
}

/**
 * The comparison the view's Compare opens, in place: its two versions named
 * by what they are to the reader, the one on screen by when it was saved.
 */
function useComparison(
  viewing: ViewedVersion | null,
  version: DocumentViewPastVersion | null
): {
  comparing: VersionComparePair | null;
  onCompare: (pair: { from: number; to: number }) => void;
  close: () => void;
} {
  const [comparing, setComparing] = useState<VersionComparePair | null>(null);
  const shownName =
    version === null ? "" : `the version saved ${version.savedAt}`;
  const viewed = viewing?.versionNo;
  const viewedLocale = viewing?.locale ?? null;
  const onCompare = useCallback(
    (pair: { from: number; to: number }) => {
      // The one on screen against the one before it, or against the newest.
      const againstBefore = pair.to === viewed;
      setComparing({
        ...pair,
        fromLabel: againstBefore ? "The version before it" : capital(shownName),
        toLabel: againstBefore ? shownName : "the latest saved version",
        locale: viewedLocale,
      });
    },
    [viewed, shownName, viewedLocale]
  );
  const close = useCallback(() => setComparing(null), []);
  return { comparing, onCompare, close };
}

/** The version a restore was asked for, kept from the moment it was asked. */
interface RestoreTarget {
  versionNo: number;
  locale: string | null;
  savedAt: string;
  /** The version's fields hidden from the person. */
  withheld: readonly string[];
  /** Whether the editor held unsaved work when it was asked. */
  unsaved: boolean;
}

/** What the restore's question needs, and its answer. */
interface RestoreQuestion {
  /** The question is open, for this version. */
  asking: RestoreTarget | null;
  restoring: boolean;
  ask: () => void;
  dismiss: () => void;
  confirm: (choice: RestoreAsDraftChoice | null) => void;
}

/**
 * A promise for the next commit: what a state change asked for has been
 * drawn by then, and what the editor reads at its render is up to date.
 */
function useNextCommit(): () => Promise<void> {
  const [count, setCount] = useState(0);
  const waiting = useRef<(() => void)[]>([]);
  useEffect(() => {
    for (const resolve of waiting.current.splice(0)) resolve();
  }, [count]);
  return useCallback(
    () =>
      new Promise<void>(resolve => {
        waiting.current.push(resolve);
        setCount(value => value + 1);
      }),
    []
  );
}

/**
 * Restore as draft: asked first, then run, and said: a refusal with its
 * reason; a restore with what was kept, and History steps aside with it,
 * since the restored draft is what the view now shows.
 *
 * The version on screen is left before anything is written: the editor holds
 * every write while a past version is shown, the save of unsaved work among
 * them, so the restore keeps its target and returns to the current draft
 * first.
 */
function useRestoreQuestion(
  viewing: ViewedVersion | null,
  version: DocumentViewPastVersion | null,
  unsaved: () => boolean,
  restoreAsDraft: DocumentViewHistoryProviderProps["restoreAsDraft"],
  close: () => void,
  backToCurrent: () => void,
  /**
   * Whether a restore may run now, asked again as the author confirms: the
   * question can be open when writes become held (a colleague's claim), and
   * an open question must not restore past a refusal that came after it.
   */
  allowed: boolean,
  fields: HistoryOfferFacts["fields"]
): RestoreQuestion {
  const [asking, setAsking] = useState<RestoreTarget | null>(null);
  const [restoring, setRestoring] = useState(false);
  const nextCommit = useNextCommit();
  const ask = useCallback(() => {
    if (viewing === null || version === null) return;
    setAsking({
      versionNo: viewing.versionNo,
      locale: viewing.locale,
      savedAt: version.savedAt,
      withheld: viewing.withheld,
      unsaved: unsaved(),
    });
  }, [viewing, version, unsaved]);
  const allowedNow = useRef(allowed);
  allowedNow.current = allowed;
  const dismiss = useCallback(() => setAsking(null), []);
  const run = useCallback(
    async (choice: RestoreAsDraftChoice | null) => {
      if (asking === null) return;
      if (!allowedNow.current) {
        setAsking(null);
        const refused =
          "This document can't be changed right now, so nothing was restored.";
        toast.error(refused);
        announce(refused);
        return;
      }
      setRestoring(true);
      backToCurrent();
      await nextCommit();
      const outcome = await restoreAsDraft({
        versionNo: asking.versionNo,
        locale: asking.locale,
        choice,
      }).catch(refusalOf);
      setRestoring(false);
      setAsking(null);
      const message = outcome.ok
        ? restoredNotice(
            asking.savedAt,
            outcome.left ?? [],
            fields,
            asking.withheld
          )
        : outcome.message;
      if (outcome.ok) {
        close();
        toast.success(message);
      } else {
        toast.error(message);
      }
      // Said aloud too: a toast alone may never reach a screen reader.
      announce(message);
    },
    [asking, backToCurrent, nextCommit, restoreAsDraft, close, fields]
  );
  const confirm = useCallback(
    (choice: RestoreAsDraftChoice | null) => void run(choice),
    [run]
  );
  return { asking, restoring, ask, dismiss, confirm };
}

/** A restore that threw, as the refusal it is. */
function refusalOf(error: unknown): RestoreAsDraftOutcome {
  return {
    ok: false,
    message: error instanceof Error ? error.message : "The restore failed.",
  };
}

/**
 * Whether the list is offered and open, and the element it is drawn in.
 */
function useListPlace(
  slug: string,
  facts: HistoryOfferFacts,
  scope: VersionScope | null
) {
  const offered = useHistoryOffered(slug, facts) && scope !== null;
  const { open, setOpen } = useHistoryAddress(offered);
  // The element the view draws the list in, once it is mounted.
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setOpen(false), [setOpen]);
  return { offered, open, setOpen, close, container, setContainer };
}

/** The version on screen as the view draws it, and the way back from it. */
function useViewedPastVersion() {
  const { viewing, setViewing, restore } = useDocumentHistory();
  const version = useMemo(() => pastVersionOf(viewing), [viewing]);
  const backToCurrent = useCallback(
    () => (restore?.returnToCurrent ?? (() => setViewing(null)))(),
    [restore, setViewing]
  );
  return {
    viewing,
    version,
    backToCurrent,
    compare: restore?.compareCurrent,
    onScreen: viewing !== null && versionOnScreen(viewing),
  };
}

export function DocumentViewHistoryProvider({
  scope,
  slug,
  facts,
  mayRestore,
  writesHeld,
  unsaved,
  restoreAsDraft,
  children,
  ...list
}: DocumentViewHistoryProviderProps): JSX.Element {
  const place = useListPlace(slug, facts, scope);
  const shown = useViewedPastVersion();
  const comparison = useComparison(shown.viewing, shown.version);
  const question = useRestoreQuestion(
    shown.viewing,
    shown.version,
    unsaved,
    restoreAsDraft,
    place.close,
    shown.backToCurrent,
    mayRestore && !writesHeld,
    facts.fields
  );
  // Offered once the version is on screen: a restore is a choice made after
  // seeing what is chosen. Held, like every write, while writes are.
  const restore =
    mayRestore && shown.onScreen && !writesHeld && !question.restoring
      ? question.ask
      : undefined;
  const value = useMemo<DocumentViewHistory>(
    () => ({
      offered: place.offered,
      open: place.open,
      setOpen: place.setOpen,
      panel: place.setContainer,
      version: shown.version,
      compare: shown.compare,
      restore,
      restoring: question.restoring,
      backToCurrent: shown.backToCurrent,
    }),
    [
      place.offered,
      place.open,
      place.setOpen,
      place.setContainer,
      shown.version,
      shown.compare,
      restore,
      question.restoring,
      shown.backToCurrent,
    ]
  );
  return (
    <DocumentViewHistoryContext.Provider value={value}>
      {children}
      {place.offered && scope !== null ? (
        <HistoryList
          scope={scope}
          place={place}
          list={list}
          comparison={comparison}
        />
      ) : null}
      <RestoreQuestionDialog question={question} />
    </DocumentViewHistoryContext.Provider>
  );
}

/** The list, drawn into the view's element, and the comparison it opens. */
function HistoryList({
  scope,
  place,
  list,
  comparison,
}: {
  scope: VersionScope;
  place: ReturnType<typeof useListPlace>;
  list: Pick<
    DocumentViewHistoryProviderProps,
    | "localized"
    | "lifecycle"
    | "retention"
    | "editingLocale"
    | "mayName"
    | "writesRefused"
  >;
  comparison: ReturnType<typeof useComparison>;
}): JSX.Element {
  return (
    <>
      <LazyVersionHistorySheet
        open={place.open}
        onOpenChange={place.setOpen}
        scope={scope}
        placement="inline"
        container={place.container}
        // This view restores the whole version as the draft through its own
        // action, so the form's field-by-field restore is not offered here.
        canRestore={false}
        canRename={list.mayName}
        writesRefused={list.writesRefused}
        entityLocalized={list.localized}
        lifecycle={list.lifecycle}
        editingLocale={list.editingLocale}
        {...(list.retention === undefined ? {} : { retention: list.retention })}
        onCompare={comparison.onCompare}
      />
      <VersionCompareDialog
        scope={scope}
        pair={comparison.comparing}
        onClose={comparison.close}
      />
    </>
  );
}

/** Restore as draft's one question, for the version it was asked for. */
function RestoreQuestionDialog({
  question,
}: {
  question: RestoreQuestion;
}): JSX.Element | null {
  const target = question.asking;
  if (target === null) return null;
  return (
    <RestoreAsDraftDialog
      open
      onOpenChange={next => {
        if (!next) question.dismiss();
      }}
      savedAt={target.savedAt}
      unsaved={target.unsaved}
      busy={question.restoring}
      onConfirm={question.confirm}
    />
  );
}

/** A sentence's first letter in capitals. */
function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The version the document shows, as a view draws it. */
function pastVersionOf(
  viewing: ViewedVersion | null
): DocumentViewPastVersion | null {
  if (viewing === null) return null;
  const about = viewing.about;
  const read = versionOnScreen(viewing);
  return {
    versionNo: viewing.versionNo,
    // Values only once the version is on screen: a read in flight or failed
    // holds none to draw.
    values: read ? valuesOf(viewing.snapshot) : undefined,
    loading: !read && viewing.error === null,
    failed: viewing.error !== null,
    savedAt: about ? formatDateTime(about.createdAt) : "",
    savedBy: about ? versionAuthorLabel(about) : "",
    name: about?.label ?? null,
  };
}

/** A version's stored values, by field name; none for a snapshot that holds none. */
function valuesOf(snapshot: unknown): Record<string, unknown> {
  return typeof snapshot === "object" && snapshot !== null
    ? (snapshot as Record<string, unknown>)
    : {};
}
