"use client";

/**
 * Which entry a template is previewed with, and everything the strip and the
 * canvas read of it.
 *
 * A template draws every entry of the collection it names, so the editor
 * previews it with one real entry: the one the author chose, else the one
 * they last previewed it with in this session, else the most recently
 * updated entry they may read. The list is the template preview route's,
 * read as the author; the entry is read whole, as the author and as the
 * public read it, for the canvas and for anything that marks what a visitor
 * would see.
 *
 * Asked again whenever the window regains focus (`useRefreshOnFocus`, with
 * the canvas's read of the entry), so an entry made in another tab (the
 * strip's New opens one there) is listed without a reload, and the previewed
 * entry's own changes are drawn, its title and its canvas alike.
 *
 * @module use-template-preview
 */
import type { PreviewedEntry } from "@nextlyhq/builder/shell";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  PreviewBlocksField,
  PreviewRichTextField,
  PreviewCollectionLabels,
  PreviewEntryItem,
  PreviewEntryResponse,
  PreviewEntryStatus,
} from "../../../templates/template-preview-contract";
import type { TemplateUse } from "../../../templates/templates-panel-contract";
import {
  listPreviewEntries,
  readPreviewEntry,
} from "../../template-preview-client";
import type { CanvasEntryRead } from "../canvas/canvas-entry";

import {
  rememberedEntry,
  rememberEntry,
  templatePreviewStore,
} from "./template-preview-memory";

/** The list's state: on its way, read, or refused. */
export interface PreviewList {
  readonly state: "loading" | "ready" | "refused";
  /** Newest first, at most the route's twenty. */
  readonly items: readonly PreviewEntryItem[];
  readonly mayCreate: boolean;
}

/** What the chip shows of the entry being previewed. */
export interface PreviewChip {
  readonly id: string;
  readonly title: string;
  readonly status: PreviewEntryStatus;
  /**
   * Whether the entry could not be read: listed, then gone or refused when
   * read whole. The canvas then draws its fallbacks, and the chip says so
   * rather than claiming an entry the canvas does not show.
   */
  readonly unavailable: boolean;
  /**
   * Whether the entry is still being read, by its own read or the canvas's:
   * the chip names the entry chosen, and says it is not drawn yet.
   */
  readonly loading: boolean;
}

/** A template's preview, as the strip, the picker and the canvas read it. */
export interface TemplatePreview {
  /** The template's collection, or `undefined` where it names none yet. */
  readonly collection: string | undefined;
  /**
   * Whether the entry is fixed: an own design previews the one entry it
   * serves, so there is nothing to choose and no keys step through a list.
   */
  readonly fixed: boolean;
  /** How the collection is named, for "No posts to preview" and "New post". */
  readonly labels: PreviewCollectionLabels;
  /**
   * The collection's top-level blocks fields, which an Entry content block
   * may draw; `undefined` until the list says, or where it was refused.
   */
  readonly blocksFields: readonly PreviewBlocksField[] | undefined;
  /**
   * The collection's rich-text fields stored on the entry, which Entry
   * content's note offers to connect a Rich text block to where it has no
   * blocks field; `undefined` until the list says, or where it was refused.
   */
  readonly richTextFields: readonly PreviewRichTextField[] | undefined;
  readonly language: string | undefined;
  readonly list: PreviewList;
  /** The entry being previewed, as the chip shows it; none while there is none. */
  readonly chip: PreviewChip | undefined;
  /**
   * The entry the editor reads, as the builder's seam carries it: named
   * only once this refresh's read of it has answered.
   */
  readonly previewed: PreviewedEntry;
  /**
   * The entry as its latest read has it, an earlier refresh's while this
   * one's is on its way: what the canvas's own reads are asked of, so a
   * refresh does not take the entry's blocks out of the page they read.
   */
  readonly latest: PreviewedEntry;
  /**
   * Whose reads the preview holds: the collection, language and person they
   * were asked for, as one value. A refresh reads again within one scope; a
   * change of any of the three is a switch, whatever entry id it names.
   */
  readonly scope: string;
  /** Preview `entry`, a row of the list or of a search. */
  readonly choose: (entry: PreviewEntryItem) => void;
  /**
   * Preview the next entry (`1`) or the previous one (`-1`) in the list's
   * order, wrapping at its ends; the entry switched to, or nothing where
   * there is no other.
   */
  readonly step: (by: 1 | -1) => PreviewEntryItem | undefined;
  /** Ask for the list and the entry again. */
  readonly refresh: () => void;
  /**
   * What an edit of a collection's template reaches, as the Pages panel
   * counts it: the entries that follow it, every entry, and those a design
   * of their own serves instead. `undefined` while it is not known, where it
   * could not be read, and for an own design, which reaches its one entry.
   */
  readonly reach?: TemplateUse | undefined;
}

/** What the preview is made for: the template, its collection and its reader. */
export interface TemplatePreviewArgs {
  /** The template's collection, as its form holds it now. */
  readonly collection: string | undefined;
  /** The template's own id, which the memory is kept under. */
  readonly templateId: string | undefined;
  readonly userId: string | null;
  readonly locale: string | undefined;
  /**
   * The one entry an entry's own design serves, by id: previewed always,
   * with nothing to choose. Absent for a collection's template.
   */
  readonly entry?: string | undefined;
}

/**
 * The words a collection is named by before the route has named it, or
 * where it refused: its slug, spaced. The same for a collection the author
 * may not read as for one that is empty, since neither answer names it.
 */
function labelsFromSlug(slug: string): PreviewCollectionLabels {
  const words = slug.replace(/[-_]+/g, " ").trim();
  return { singular: words, plural: words };
}

/**
 * An entry's answer, or its failure, for the id it was read for, and the
 * refresh round it answers (`round`): a read from an earlier round is the
 * entry as it was, kept while this round's read is on its way.
 */
type EntryRead = (
  | { readonly id: string; readonly answer: PreviewEntryResponse }
  | { readonly id: string; readonly failed: true }
) & { readonly round: number };

/** Where the next or previous entry of `items` is, from `id`, wrapping. */
export function steppedEntry(
  items: readonly PreviewEntryItem[],
  id: string | undefined,
  by: 1 | -1
): PreviewEntryItem | undefined {
  if (items.length === 0) return undefined;
  const at = items.findIndex(item => item.id === id);
  // From outside the list (an entry found by search), the first step goes
  // to its start or its end.
  const next =
    at === -1
      ? by === 1
        ? 0
        : items.length - 1
      : (at + by + items.length) % items.length;
  const item = items[next];
  return item === undefined || item.id === id ? undefined : item;
}

/**
 * Whose reads these are, as one value: the collection, the language and the
 * person they are asked for. Every read here is kept under it, so another
 * collection's, language's or person's answer never stands in for this one.
 */
function readScopeOf(args: TemplatePreviewArgs): string {
  return JSON.stringify([
    args.collection ?? null,
    args.locale ?? null,
    args.userId,
  ]);
}

/** What the list's answer says of the collection besides its entries. */
interface ListFacts {
  readonly labels?: PreviewCollectionLabels;
  readonly blocksFields?: readonly PreviewBlocksField[];
  readonly richTextFields?: readonly PreviewRichTextField[];
}

/** The list, read for this collection and person, again on each `round`. */
function usePreviewList(
  args: TemplatePreviewArgs,
  round: number
): PreviewList & ListFacts {
  const { collection, locale, userId } = args;
  const [answer, setAnswer] = useState<{
    readonly key: string;
    readonly list: PreviewList & ListFacts;
  } | null>(null);
  const key = readScopeOf(args);
  useEffect(() => {
    // Asked of whoever the session names; the answer is kept under that
    // person, so another's never stands in for theirs.
    if (collection === undefined) return;
    let current = true;
    listPreviewEntries({
      collection,
      ...(locale === undefined ? {} : { locale }),
    }).then(
      found => {
        if (!current) return;
        setAnswer({
          key,
          list: {
            state: "ready",
            items: found.items,
            mayCreate: found.meta.mayCreate,
            labels: found.meta.labels,
            blocksFields: found.meta.blocksFields,
            richTextFields: found.meta.richTextFields,
          },
        });
      },
      () => {
        // Refused or failed, it lists nothing: the same words as an empty
        // collection, so the strip says nothing of why.
        if (current) {
          setAnswer({
            key,
            list: { state: "refused", items: [], mayCreate: false },
          });
        }
      }
    );
    return () => {
      current = false;
    };
  }, [collection, locale, userId, key, round]);
  // Another collection's, language's or person's list is never shown.
  if (answer === null || answer.key !== key) {
    return { state: "loading", items: [], mayCreate: false };
  }
  return answer.list;
}

/** The entry `id`, read whole, again on each `round`. */
function useEntryRead(
  args: TemplatePreviewArgs,
  id: string | undefined,
  round: number
): EntryRead | undefined {
  const { collection, locale, userId } = args;
  const [read, setRead] = useState<
    (EntryRead & { readonly key: string }) | undefined
  >(undefined);
  const key = readScopeOf(args);
  useEffect(() => {
    if (collection === undefined || id === undefined) return;
    let current = true;
    readPreviewEntry({
      collection,
      id,
      ...(locale === undefined ? {} : { locale }),
    }).then(
      answer => {
        if (current) setRead({ key, id, answer, round });
      },
      () => {
        if (current) setRead({ key, id, failed: true, round });
      }
    );
    return () => {
      current = false;
    };
  }, [collection, id, locale, userId, key, round]);
  // The last answer for this collection, language and person; its id says
  // which entry it is, so a read still on its way is never taken for the
  // entry the strip names.
  return read === undefined || read.key !== key ? undefined : read;
}

/**
 * The preview of the template being edited: its list, the entry it is
 * previewed with, and the ways to choose another.
 */
export function useTemplatePreview(args: TemplatePreviewArgs): TemplatePreview {
  const { collection, locale } = args;
  const { round, refresh } = useFocusRefresh();
  const [chosenRow, setChosen] = useState<PreviewEntryItem | undefined>(
    undefined
  );
  const list = usePreviewList(args, round);
  // An own design remembers nothing: it previews its one entry.
  const fixed = args.entry;
  const memory = usePreviewMemory(memoryArgsOf(args));
  const mostRecent = list.items[0]?.id;
  const selected = fixed ?? chosenRow?.id ?? memory.remembered ?? mostRecent;
  const read = useEntryRead(args, selected, round);
  const dropChosen = useCallback(() => setChosen(undefined), []);
  useSettledRead(read, {
    selected,
    mostRecent: fixed ?? mostRecent,
    chosen: chosenRow?.id,
    memory,
    dropChosen,
  });
  // The entry as its latest read has it, and as the seam names it: only
  // once this refresh's read has answered.
  const latest = useMemo(
    () => previewedFrom(collection, list, selected, read),
    [collection, list, selected, read]
  );
  const previewed = roundPreviewed(
    latest,
    read !== undefined && read.round !== round
  );
  const labels = list.labels ?? labelsFromSlug(collection ?? "entries");
  const chip =
    chipFrom(
      chosenRow === undefined ? list.items : [chosenRow, ...list.items],
      selected,
      read,
      round
    ) ?? fixedChip(fixed, labels, read);
  const { choose, step } = useChoosing(fixed, list.items, selected, setChosen);
  return {
    collection,
    fixed: fixed !== undefined,
    // A template always names its collection; "entries" only stands in
    // until its form has the value.
    labels,
    blocksFields: list.blocksFields,
    richTextFields: list.richTextFields,
    language: locale,
    list,
    chip,
    previewed,
    latest,
    scope: readScopeOf(args),
    choose,
    step,
    refresh,
  };
}

/** What the seam says while this refresh's read of the entry is on its way. */
const ROUND_LOADING: PreviewedEntry = { kind: "none", reason: "loading" };

/**
 * The entry the seam names, from the entry as its latest read has it. While
 * a refresh's read is on its way (`stale`), the latest is the entry as it
 * was, which the canvas's reads go on being asked of, and the seam names no
 * entry: it names one only once this refresh's read has answered, so the
 * strip never sets the canvas's fresh answer beside the entry's older one.
 */
function roundPreviewed(
  latest: PreviewedEntry,
  stale: boolean
): PreviewedEntry {
  return stale && latest.kind === "entry" ? ROUND_LOADING : latest;
}

/**
 * What the seam says while the canvas's read of the entry is on its way: one
 * value, so a render while it waits hands the seam's readers nothing new.
 */
const CANVAS_LOADING: PreviewedEntry = { kind: "none", reason: "loading" };

/**
 * An entry the strip has named, and whose reads named it (`scope`): what the
 * page settles on.
 */
interface ShownEntry {
  readonly entry: Extract<PreviewedEntry, { readonly kind: "entry" }>;
  readonly scope: string;
}

/**
 * The entry the editor's page goes on drawing, and judging conditions with,
 * from the preview as the strip says it (`followingCanvas`) and the entry it
 * last named (`shown`).
 *
 * The entry named, once named. While a REFRESH of that same entry is read
 * again (the strip names no entry yet, still names that one in its chip,
 * and reads for the same collection, language and person), the entry as it
 * was last named, so the page keeps its blocks and the conditions it was
 * judged by until the strip names the refreshed one: they then change with
 * the canvas's bound values, never before them, whatever the entry's own
 * read has answered meanwhile. Anything else as the strip says it: a SWITCH
 * to another entry, or to another collection, language or person, draws
 * none of it until both its reads have answered, and an entry whose read
 * failed draws none at all.
 */
function settledEntry(
  preview: TemplatePreview | undefined,
  shown: ShownEntry | undefined
): PreviewedEntry | undefined {
  if (preview === undefined) return undefined;
  const { previewed } = preview;
  const reading = previewed.kind === "none" && previewed.reason === "loading";
  return reading && shown !== undefined && rereads(preview, shown)
    ? shown.entry
    : previewed;
}

/**
 * Whether the preview reads again the entry it last named (`shown`): within
 * the same scope, the chip still names it, readable.
 */
function rereads(preview: TemplatePreview, shown: ShownEntry): boolean {
  const { chip } = preview;
  return (
    preview.scope === shown.scope &&
    chip !== undefined &&
    !chip.unavailable &&
    chip.id === shown.entry.id
  );
}

/**
 * {@link settledEntry} for the preview as it changes: the entry it last
 * named, and whose reads named it, are kept from render to render, so a
 * refresh of that entry is told apart from a switch to another, and is
 * drawn as named until the strip names it again.
 */
export function useSettledEntry(
  preview: TemplatePreview | undefined
): PreviewedEntry | undefined {
  const named: ShownEntry | undefined =
    preview?.previewed.kind === "entry"
      ? { entry: preview.previewed, scope: preview.scope }
      : undefined;
  const [shown, setShown] = useState(named);
  // Kept as soon as the strip names an entry, in this very render: a new
  // entry, or the same one named for another scope.
  if (
    named !== undefined &&
    (named.entry !== shown?.entry || named.scope !== shown.scope)
  ) {
    setShown(named);
  }
  return settledEntry(preview, named ?? shown);
}

/**
 * The preview as the strip and the seam say it: an entry is named as the
 * one previewed only once both its own read and the canvas's read of it
 * have answered, so neither claims an entry the canvas is not drawing. A
 * canvas read that failed marks the entry unavailable, as a failed entry
 * read does, and Try again then asks both again (`retryCanvas`). A canvas
 * with nothing bound needs no read, and counts as answered.
 */
export function followingCanvas(
  preview: TemplatePreview,
  canvas: CanvasEntryRead | undefined,
  retryCanvas: () => void
): TemplatePreview {
  const refresh = () => {
    preview.refresh();
    retryCanvas();
  };
  const { chip } = preview;
  if (chip === undefined || chip.unavailable) return { ...preview, refresh };
  const state = canvas?.entryId === chip.id ? canvas.state : "pending";
  if (state === "failed") {
    return {
      ...preview,
      chip: { ...chip, unavailable: true },
      previewed: { kind: "none", reason: "unavailable" },
      refresh,
    };
  }
  if (state === "pending") {
    return {
      ...preview,
      chip: { ...chip, loading: true },
      ...(preview.previewed.kind === "entry"
        ? { previewed: CANVAS_LOADING }
        : {}),
      refresh,
    };
  }
  return { ...preview, refresh };
}

/** What the memory is kept for: nothing for an own design, which previews its one entry. */
function memoryArgsOf(args: TemplatePreviewArgs): TemplatePreviewArgs {
  return args.entry === undefined ? args : { ...args, templateId: undefined };
}

/**
 * Choosing an entry and stepping through the list, both of which an own
 * design's one entry (`fixed`) refuses: it has nothing else to preview.
 */
function useChoosing(
  fixed: string | undefined,
  items: readonly PreviewEntryItem[],
  selected: string | undefined,
  setChosen: (entry: PreviewEntryItem) => void
): Pick<TemplatePreview, "choose" | "step"> {
  const choose = useCallback(
    (entry: PreviewEntryItem) => {
      if (fixed === undefined) setChosen(entry);
    },
    [fixed, setChosen]
  );
  const step = useCallback(
    (by: 1 | -1) => {
      if (fixed !== undefined) return undefined;
      const next = steppedEntry(items, selected, by);
      if (next !== undefined) setChosen(next);
      return next;
    },
    [fixed, items, selected, setChosen]
  );
  return { choose, step };
}

/**
 * A count bumped to read the list and the entry again, and a way to bump it.
 * The window regaining focus does not bump it here: the editor asks the
 * preview's whole refresh then (`useRefreshOnFocus`), so the canvas's read
 * is asked again with them, never left on what it kept.
 */
function useFocusRefresh(): { round: number; refresh: () => void } {
  const [round, setRound] = useState(0);
  const refresh = useCallback(() => setRound(value => value + 1), []);
  return { round, refresh };
}

/**
 * Call `refresh` whenever the window regains focus: an entry made or changed
 * in another tab (the strip's New opens one there) is listed and drawn
 * without a reload. The latest `refresh` is called, so a caller may hand a
 * new one on every render.
 */
export function useRefreshOnFocus(refresh: () => void): void {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    const onFocus = () => latest.current();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
}

/** The entry remembered for the template this session, and how to change it. */
interface PreviewMemory {
  readonly remembered: string | undefined;
  /** Keep `entry` as the template's, or forget its entry with `null`. */
  readonly keep: (entry: string | null) => void;
}

/**
 * The entry remembered for the template, read once as the editor opens it,
 * kept per person and template for the session.
 */
function usePreviewMemory(args: TemplatePreviewArgs): PreviewMemory {
  const { templateId, userId } = args;
  const store = useMemo(() => templatePreviewStore(userId), [userId]);
  // Whose memory, of which template: none until both are known. On a cold
  // load the person is known only once the admin has asked who they are, so
  // the memory is read again then, never kept from the read made before.
  const whose =
    userId === null || templateId === undefined
      ? null
      : JSON.stringify([userId, templateId]);
  const read = (): string | undefined =>
    whose === null || templateId === undefined
      ? undefined
      : rememberedEntry(store, templateId);
  const [held, setHeld] = useState(() => ({ whose, remembered: read() }));
  // Read again, in this render, whenever the person or the template changes.
  const current = held.whose === whose ? held : { whose, remembered: read() };
  if (current !== held) setHeld(current);
  const keep = useCallback(
    (entry: string | null) => {
      // Nothing is kept for a person not known yet: a choice made then would
      // be written over theirs once they are.
      if (whose === null || templateId === undefined) return;
      setHeld({ whose, remembered: entry ?? undefined });
      rememberEntry(store, templateId, entry);
    },
    [store, templateId, whose]
  );
  return { remembered: current.remembered, keep };
}

/**
 * What a settled read leaves behind: the entry read is remembered for the
 * template; a chosen or remembered entry that can no longer be read
 * (deleted, or no longer the author's to read) gives way to the most
 * recent, which failing itself is said as unavailable rather than looped on.
 */
function useSettledRead(
  read: EntryRead | undefined,
  at: {
    readonly selected: string | undefined;
    readonly mostRecent: string | undefined;
    readonly chosen: string | undefined;
    readonly memory: PreviewMemory;
    readonly dropChosen: () => void;
  }
): void {
  const { selected, mostRecent, chosen, memory, dropChosen } = at;
  const failedId = read !== undefined && "failed" in read ? read.id : undefined;
  const answeredId =
    read !== undefined && "answer" in read ? read.answer.id : undefined;
  const { remembered, keep } = memory;
  useEffect(() => {
    if (failedId === undefined || failedId === mostRecent) return;
    if (failedId === chosen) dropChosen();
    if (failedId === remembered) keep(null);
  }, [failedId, mostRecent, chosen, remembered, keep, dropChosen]);
  useEffect(() => {
    if (answeredId !== undefined && answeredId === selected) {
      keep(answeredId);
    }
  }, [answeredId, selected, keep]);
}

/** The seam's answer, from the list, the selection and the entry's read. */
function previewedFrom(
  collection: string | undefined,
  list: PreviewList,
  selected: string | undefined,
  read: EntryRead | undefined
): PreviewedEntry {
  if (collection === undefined) return { kind: "none", reason: "empty" };
  if (selected === undefined) {
    return list.state === "loading"
      ? { kind: "none", reason: "loading" }
      : { kind: "none", reason: "empty" };
  }
  if (read !== undefined && "answer" in read && read.answer.id === selected) {
    const { answer } = read;
    // Only the selected entry's own answer: the strip names the selected
    // entry, so nothing reads another one as the entry being previewed.
    return {
      kind: "entry",
      collection,
      id: answer.id,
      title: answer.title,
      editorValues: answer.editorValues,
      publicValues: answer.publicValues,
      fields: answer.fields,
    };
  }
  if (read !== undefined && read.id === selected) {
    return { kind: "none", reason: "unavailable" };
  }
  return { kind: "none", reason: "loading" };
}

/**
 * The chip for an own design's one entry before its read answers, which no
 * list row stands in for: named for the collection's entry ("the post"),
 * read, or marked unavailable where its read failed.
 */
function fixedChip(
  entry: string | undefined,
  labels: PreviewCollectionLabels,
  read: EntryRead | undefined
): PreviewChip | undefined {
  if (entry === undefined) return undefined;
  const failed = read !== undefined && "failed" in read && read.id === entry;
  return {
    id: entry,
    title: `the ${labels.singular.toLowerCase()}`,
    status: "published",
    unavailable: failed,
    loading: !failed,
  };
}

/**
 * What the chip shows: the selected entry, from its read, else from the row
 * it was chosen from or the list's.
 */
function chipFrom(
  rows: readonly PreviewEntryItem[],
  selected: string | undefined,
  read: EntryRead | undefined,
  round: number
): PreviewChip | undefined {
  if (selected === undefined) return undefined;
  if (read !== undefined && "answer" in read && read.answer.id === selected) {
    const { id, title, status } = read.answer;
    // Named as last read, and said to be read again while a refresh's read
    // of it is on its way.
    return {
      id,
      title,
      status,
      unavailable: false,
      loading: read.round !== round,
    };
  }
  const row = rows.find(item => item.id === selected);
  // Named from its row while it is read; marked when that read failed.
  const failed = read !== undefined && "failed" in read && read.id === selected;
  return row === undefined
    ? undefined
    : {
        id: row.id,
        title: row.title,
        status: row.status,
        unavailable: failed,
        loading: !failed,
      };
}
