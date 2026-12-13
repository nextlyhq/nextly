"use client";

/**
 * The translation queue: every missing and out-of-date translatable field for
 * one language, and the field being worked on beside the list.
 *
 * The screen is two halves and one run. The list says what is left; the item
 * is where words are written; "Save and next" moves between them, and the
 * URL — language, work, document, field — follows, so any moment of the run
 * can be linked, reloaded, or come back to.
 *
 * Selecting another item is not a navigation, so the queue asks about unsaved
 * words itself, naming the language; leaving the page is a navigation, and the
 * item's own guard asks instead. Same question, two doors, one wording.
 *
 * @module components/features/translations/queue/TranslationQueue
 */

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, type JSX } from "react";

import type { TranslationLanguage } from "@admin/components/features/translations/page/TranslationFieldRow";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Skeleton,
} from "@admin/components/ui";
import { useBrandingStatus } from "@admin/context/providers/BrandingProvider";
import { singleDocumentKeys } from "@admin/hooks/queries/useSingles";
import { useLocalization } from "@admin/hooks/useLocalization";
import { setSearchParam, setSearchParams } from "@admin/lib/navigation";
import { entryKeys } from "@admin/services/entryApi";

import {
  flattenQueueItems,
  itemKeyOf,
  nextArrivedItem,
  nextItemAfter,
  type QueueDocumentFields,
  type QueueItemKey,
} from "./queue-items";
import type { queueDocumentFrom, queueWorkFrom } from "./queue-params";
import {
  QUEUE_PARAMS,
  QUEUE_WORK_LABELS,
  queueDocumentParam,
  queueTargetFrom,
} from "./queue-params";
import { QueueItem } from "./QueueItem";
import { QueueList } from "./QueueList";
import { queuePagesAsked, useTranslationQueue } from "./useTranslationQueue";

/**
 * Which of three situations this screen is actually in.
 *
 * `useLocalization` reports `enabled: false` for all three — the workspace
 * metadata still in flight, the workspace request having failed, and a real
 * single-language install — and only the last is a fact about the app.
 * Drawing the last conclusion from the first tells a translator opening a
 * shared link cold that their languages are gone.
 */
type MetadataVerdict = "pending" | "unavailable" | "single-language" | "ready";

export function metadataVerdict({
  pending,
  unavailable,
  enabled,
}: {
  pending: boolean;
  unavailable: boolean;
  enabled: boolean;
}): MetadataVerdict {
  if (pending) return "pending";
  if (unavailable) return "unavailable";
  if (!enabled) return "single-language";
  return "ready";
}

/** What to show when the languages cannot be listed, and why. */
function MetadataNotice({
  verdict,
}: {
  verdict: MetadataVerdict;
}): JSX.Element {
  if (verdict === "pending") {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  }
  if (verdict === "unavailable") {
    return (
      <Alert>
        <AlertTitle>Couldn&rsquo;t load this app&rsquo;s languages</AlertTitle>
        <AlertDescription>
          The workspace settings didn&rsquo;t load, so there is nothing to list
          a language&rsquo;s work against yet. Reloading usually resolves it.
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert>
      <AlertTitle>No languages configured</AlertTitle>
      <AlertDescription>
        Add a second language to this app&rsquo;s localization config, and the
        work outstanding in it will be listed here.
      </AlertDescription>
    </Alert>
  );
}

/** A labelled row of mutually exclusive toggles, as the worklist offered them. */
function ChoiceRow({
  legend,
  options,
  selected,
  onSelect,
}: {
  legend: string;
  options: readonly { value: string; label: string }[];
  selected: string | undefined;
  onSelect: (value: string) => void;
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {legend}
      </span>
      {options.map(option => (
        <Button
          key={option.value}
          type="button"
          variant={option.value === selected ? "default" : "outline"}
          size="sm"
          aria-pressed={option.value === selected}
          onClick={() => onSelect(option.value)}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}

/**
 * The most pages one Save and next asks for while looking for the next field.
 * Past it the selection clears and the list offers Load more, rather than the
 * run reading on unseen.
 */
const PAGES_PER_ADVANCE = 10;

/** No key removed yet: one set for every render, so the list's memo holds. */
const NONE_REMOVED: ReadonlySet<string> = new Set();

/** A move the queue is holding until the unsaved-changes ask is answered. */
interface HeldMove {
  /** Where the held move goes; undefined when it is the run's end. */
  next: QueueItemKey | undefined;
}

interface TranslationQueueProps {
  /** The URL's language, as sent. */
  localeParam: string | undefined;
  /** The URL's work, resolved against what the server accepts. */
  work: ReturnType<typeof queueWorkFrom>;
  /** The URL's selected document, where it names one that can be read. */
  documentParam: ReturnType<typeof queueDocumentFrom>;
  /** The URL's selected field, where it names one. */
  fieldParam: string | undefined;
}

export function TranslationQueue({
  localeParam,
  work,
  documentParam,
  fieldParam,
}: TranslationQueueProps): JSX.Element {
  const { enabled, locales, defaultLocale, getLocale } = useLocalization();
  const { isPending: brandingPending, isUnavailable: brandingUnavailable } =
    useBrandingStatus();
  const queryClient = useQueryClient();
  const [itemDirty, setItemDirty] = useState(false);
  const [held, setHeld] = useState<HeldMove | undefined>(undefined);
  // Keys served earlier in this run, per language, dropped from the list
  // locally until the server's answer agrees — a save must never offer its
  // own item again. A key names a field and not a language, and a field saved
  // in one language is still work in the others, so each language keeps its
  // own. The work filter is not part of it: a saved field leaves Missing and
  // Out of date alike. Each key holds the count of queue pages asked for when
  // its save took, which says which answers were asked after it.
  const [removedByLanguage, setRemovedByLanguage] = useState<
    ReadonlyMap<string, ReadonlyMap<string, number>>
  >(new Map());

  // The language is resolved BEFORE the query, so the source language is
  // never asked for.
  const targets = locales.filter(l => l.code !== defaultLocale);
  const active = queueTargetFrom(
    localeParam,
    targets.map(t => t.code)
  );

  const removeKey = (key: string) => {
    if (active === undefined) return;
    const savedAt = queuePagesAsked();
    setRemovedByLanguage(previous =>
      new Map(previous).set(
        active,
        new Map(previous.get(active)).set(key, savedAt)
      )
    );
  };

  const query = useTranslationQueue({ locale: active, work });

  // The keys still held off the list. A page asked for after a key's save
  // that lists it again is the server saying the field is still work — a
  // translation cleared is missing again — so the key is let go. A page asked
  // for before the save cannot say so: it is the answer the save changed, and
  // the item stays off the list until a later answer agrees.
  const removedKeys = useMemo(() => {
    const removed =
      active === undefined ? undefined : removedByLanguage.get(active);
    if (removed === undefined || removed.size === 0) return NONE_REMOVED;
    const listedAgain = new Set<string>();
    for (const page of query.data?.pages ?? []) {
      const listed = flattenQueueItems(page.items);
      for (const item of listed) {
        const key = itemKeyOf(item);
        const savedAt = removed.get(key);
        if (savedAt !== undefined && page.asked > savedAt) {
          listedAgain.add(key);
        }
      }
    }
    const held = [...removed.keys()].filter(key => !listedAgain.has(key));
    return held.length === 0 ? NONE_REMOVED : new Set(held);
  }, [active, removedByLanguage, query.data]);

  // The URL named a language this queue cannot answer for: put it back in
  // step, replacing the entry nobody can act on, as the worklist did. Only
  // when the URL NAMED one: arriving with no `?locale=` must not be rewritten.
  useEffect(() => {
    if (
      localeParam !== undefined &&
      active !== undefined &&
      localeParam !== active
    ) {
      setSearchParam(QUEUE_PARAMS.locale, active, { replace: true });
    }
  }, [localeParam, active]);

  const pages = useMemo(
    () =>
      (query.data?.pages ?? []).map(page => ({
        documents: page.items as QueueDocumentFields[],
        meta: page.meta,
      })),
    [query.data]
  );
  const items = useMemo(
    () =>
      flattenQueueItems(pages.flatMap(p => p.documents)).filter(
        item => !removedKeys.has(itemKeyOf(item))
      ),
    [pages, removedKeys]
  );

  // Whether the URL names `item` as the selection.
  const addressNames = useCallback(
    (item: QueueItemKey) =>
      documentParam !== undefined &&
      fieldParam !== undefined &&
      item.field === fieldParam &&
      queueDocumentParam(item.document) === queueDocumentParam(documentParam),
    [documentParam, fieldParam]
  );

  // The item the URL names, matched against the list — the list is the run's
  // order, and a selection not on it (saved since, or hand-edited into the
  // URL) is not offered from it.
  const matched = useMemo(
    () => items.find(addressNames),
    [items, addressNames]
  );

  // The item last matched, and in which language. A refresh can take the
  // selected item off the list while the translator is writing it — another
  // person saved it, or the work shown changed — and the words typed would go
  // with it. Remembered during render, so no frame draws the item gone.
  const [lastMatched, setLastMatched] = useState<
    { item: QueueItemKey; language: string } | undefined
  >(undefined);
  if (
    matched !== undefined &&
    active !== undefined &&
    (lastMatched === undefined ||
      lastMatched.item !== matched ||
      lastMatched.language !== active)
  ) {
    setLastMatched({ item: matched, language: active });
  }

  // The selection: the item on the list, or, while it holds unsaved words and
  // the URL still names it, the item last matched. It stays until it is saved,
  // skipped or discarded; Save and next and Skip then go on at the list's
  // first item, since an item off the list has no place in its order.
  const selected =
    matched ??
    (itemDirty &&
    lastMatched !== undefined &&
    lastMatched.language === active &&
    addressNames(lastMatched.item)
      ? lastMatched.item
      : undefined);

  const clearSelection = () => {
    setSearchParams({
      [QUEUE_PARAMS.document]: null,
      [QUEUE_PARAMS.field]: null,
    });
  };

  const moveTo = (item: QueueItemKey) => {
    setSearchParams({
      [QUEUE_PARAMS.document]: queueDocumentParam(item.document),
      [QUEUE_PARAMS.field]: item.field,
    });
  };

  const invalidateAfterSave = (item: QueueItemKey) => {
    void queryClient.invalidateQueries({ queryKey: ["translations", "queue"] });
    if (item.document.kind === "collection") {
      void queryClient.invalidateQueries({
        queryKey: entryKeys.detail(item.document.slug, item.document.id),
      });
    } else {
      void queryClient.invalidateQueries({
        queryKey: singleDocumentKeys.detail(item.document.slug),
      });
    }
    // The lists' language chips read what this save changed.
    void queryClient.invalidateQueries({ queryKey: entryKeys.lists() });
  };

  /** The save took: drop the item, refresh what reads it, move on. */
  const advanceAfterSave = (served: QueueItemKey) => {
    const key = itemKeyOf(served);
    removeKey(key);
    const next = nextItemAfter(items, served, key);
    if (next === undefined && query.hasNextPage) {
      // The loaded items are done and the server holds more: the next page
      // is asked for, and the run goes on at its first field. A page may
      // arrive with no field and still name a next one — the server drops
      // documents it may not show after choosing them — so the pages are
      // followed until one brings a field, the cursor ends, or a read fails,
      // and never more than a bounded number in one go. The queue is
      // refreshed once they are in, so the refresh cannot cancel them.
      const loaded = query.data?.pages.length ?? 0;
      // The run's earlier saves, each with the count of pages asked for when
      // it took, as this render held them. The save just made is not among
      // them: its own key is set aside by name.
      const savedBefore =
        active === undefined ? undefined : removedByLanguage.get(active);
      const onward = async (): Promise<QueueItemKey | undefined> => {
        for (let read = 0; read < PAGES_PER_ADVANCE; read += 1) {
          const result = await query.fetchNextPage();
          const arrived = nextArrivedItem(
            result.data?.pages.slice(loaded) ?? [],
            key,
            savedBefore
          );
          if (arrived !== undefined) return arrived;
          if (result.isError || !result.hasNextPage) return undefined;
        }
        return undefined;
      };
      void onward().then(arrived => {
        invalidateAfterSave(served);
        if (arrived === undefined) clearSelection();
        else moveTo(arrived);
      });
      return;
    }
    invalidateAfterSave(served);
    if (next === undefined) {
      // The loaded work is done. The selection clears, and the refetched
      // list — which no longer holds the saved field — says "nothing left"
      // once it agrees.
      clearSelection();
      return;
    }
    moveTo(next);
  };

  const select = useCallback(
    (item: QueueItemKey) => {
      if (itemDirty) {
        // The queue asks itself: a selection is not a navigation, and the
        // item's guard never sees it. The move is held, and made or dropped
        // by the answer.
        setHeld({ next: item });
        return;
      }
      moveTo(item);
    },
    [itemDirty]
  );

  const skip = useCallback(
    (served: QueueItemKey) => {
      const next = nextItemAfter(items, served, undefined);
      if (itemDirty) {
        setHeld({ next });
        return;
      }
      // Skip without saving: on to the next item, or out of the run at the
      // list's end.
      if (next === undefined) {
        clearSelection();
        return;
      }
      moveTo(next);
    },
    [itemDirty, items]
  );

  const verdict = metadataVerdict({
    pending: brandingPending,
    unavailable: brandingUnavailable,
    enabled,
  });
  if (verdict !== "ready") return <MetadataNotice verdict={verdict} />;

  const language: TranslationLanguage | undefined =
    active === undefined
      ? undefined
      : (() => {
          const meta = getLocale(active);
          return {
            code: active,
            label: meta?.label ?? active,
            rtl: meta?.rtl === true,
          };
        })();

  return (
    <div className="flex flex-col gap-4">
      <ChoiceRow
        legend="Language"
        options={targets.map(l => ({ value: l.code, label: l.label }))}
        selected={active}
        onSelect={code => setSearchParam(QUEUE_PARAMS.locale, code)}
      />
      <ChoiceRow
        legend="Showing"
        options={QUEUE_WORK_LABELS.map(t => ({
          value: t.value,
          label: t.label,
        }))}
        selected={work}
        onSelect={next => setSearchParam(QUEUE_PARAMS.state, next)}
      />

      <div className="@container/queue">
        <div className="flex flex-col gap-6 @4xl/queue:flex-row">
          <div className="min-w-0 @4xl/queue:w-80 @4xl/queue:shrink-0">
            <div className="rounded-md border border-border p-2">
              <QueueList
                pages={pages}
                selected={selected}
                removedKeys={removedKeys}
                isLoading={query.isLoading}
                isError={query.isError}
                errorMessage={query.error?.message}
                isFetchingNextPage={query.isFetchingNextPage}
                hasNextPage={query.hasNextPage}
                onLoadMore={() => void query.fetchNextPage()}
                onSelect={select}
              />
            </div>
            {query.data !== undefined && (
              <p className="mt-2 text-xs text-muted-foreground">
                <Badge variant="default">{items.length}</Badge> fields on{" "}
                {pages.flatMap(p => p.documents).length} documents
                {query.data.pages[0]?.meta.total !== undefined &&
                query.data.pages[0].meta.total > items.length
                  ? `, of about ${query.data.pages[0].meta.total} left`
                  : ""}
              </p>
            )}
          </div>
          <div className="min-w-0 flex-1">
            {selected !== undefined && language !== undefined ? (
              <QueueItem
                item={selected}
                target={language}
                defaultLocale={defaultLocale}
                onSaved={() => advanceAfterSave(selected)}
                onSkipped={() => skip(selected)}
                onDirtyChange={setItemDirty}
              />
            ) : (
              items.length > 0 && (
                <p className="rounded-md border border-border p-6 text-sm text-muted-foreground">
                  Choose a field on the left to work on it here.
                </p>
              )
            )}
          </div>
        </div>
      </div>

      {/* The queue's own ask, for a move the item's guard never sees. The
          wording is the guard's, naming the language, so one question reads
          the same at either door. */}
      <AlertDialog
        open={held !== undefined}
        onOpenChange={open => {
          if (!open) setHeld(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave with unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              {`You have unsaved changes${
                language === undefined ? "" : ` in ${language.label}`
              } that will be lost if you move to another field.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const move = held;
                setHeld(undefined);
                // The answer was given; the next item's form starts clean of
                // this one's words.
                setItemDirty(false);
                if (move?.next !== undefined) moveTo(move.next);
                else clearSelection();
              }}
            >
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
