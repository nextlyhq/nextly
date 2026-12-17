"use client";

/**
 * The bar of a collection template's editor, pinned above the canvas:
 * "Editing the Post template · changes show on 40 posts · Previewing", then
 * a chip naming the entry the template is drawn with and its status, which
 * opens a picker of the entries the author may preview. Drawn as the bar
 * over a header edited in place is, since an edit here reaches every post
 * that follows the template.
 *
 * - The count is the Pages panel's "Used by N entries", read with it: the
 *   collection's entries, less those a design of their own serves, counted
 *   exactly. Hovering or focusing it says who it leaves out. Until it is
 *   known, or where it could not be read, the bar leaves it out.
 * - An entry's own design reaches its one entry, so it keeps a plain
 *   "Previewing" row instead, naming that entry with nothing to choose.
 *
 * Above the canvas rather than in the top bar, so the entry's full title is
 * readable at every width the editor opens at; the top bar keeps the
 * template's own title and status.
 *
 * - The picker searches on the server as the author types, lists the
 *   entries newest first with each one's status and when it was updated,
 *   checks the one being previewed, and offers **New** where the author may
 *   create one: the create screen opens in a new tab, and the list is asked
 *   again when this window regains focus, so the new entry can be picked.
 * - Shift+Alt+Down and Shift+Alt+Up preview the next and the previous entry
 *   in the list's order, wrapping, from the canvas or the panels but never
 *   while typing; each switch is said in a quiet toast.
 * - With no entry to preview, the chip says so, and a notice under the bar
 *   says bound text shows its fallback meanwhile. The words are the same
 *   whether the collection is empty or the author may read none of it.
 *
 * @module template-preview-strip
 */
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import { keyHint } from "@nextlyhq/builder";
import {
  PREVIEWED_ENTRY_KEYS,
  PreviewedEntryProvider,
  RepeatedTextHint,
  useComposedEntryContent,
  type EntryContentLimits,
  type PreviewedCollection,
  type PreviewedEntry,
  BuilderPopoverContent,
} from "@nextlyhq/builder/shell";
import {
  formatWidgetTime,
  humanizeFieldName,
  useCurrentUserId,
  useDocumentIdentity,
  useDocumentLocale,
  usePluginRoute,
  useWidgetClock,
  type DocumentIdentity,
} from "@nextlyhq/plugin-sdk/admin";
import {
  Button,
  Command,
  CommandInput,
  CommandItem,
  CommandList,
  Popover,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  toast,
  useShortcuts,
} from "@nextlyhq/ui";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Eye,
  Info,
  LayoutTemplate,
  Plus,
  RotateCw,
} from "lucide-react";
import {
  type ComponentProps,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type ReactNode,
  type RefObject,
} from "react";
import {
  useWatch,
  type Control,
  type FieldValues,
  type Path,
} from "react-hook-form";

import { PAGE_BUILDER_PLUGIN_NAME } from "../../../library-contract";
import {
  TEMPLATE_ENTRY_ID_FIELD,
  TEMPLATE_TARGET_FIELDS,
  type PreviewCollectionLabels,
  type PreviewEntryItem,
} from "../../../templates/template-preview-contract";
import {
  TEMPLATES_PANEL_ROUTE_PATH,
  type TemplatesPanelResponse,
  type TemplateUse,
} from "../../../templates/templates-panel-contract";
import { inSentence } from "../../entry-designs-client";
import { StatusPill } from "../../status-pill";
import { listPreviewEntries } from "../../template-preview-client";
import {
  CanvasEntryProvider,
  type CanvasEntryRead,
} from "../canvas/canvas-entry";
import { entryCreatePath, entryEditPath } from "../mount/builder-address";
import { repeatedTextHintStoreFor } from "../mount/editor-preference-stores";

import {
  followingCanvas,
  useRefreshOnFocus,
  useTemplatePreview,
  type TemplatePreview,
} from "./use-template-preview";

/** How long the picker waits after a keystroke before it searches. */
const SEARCH_DELAY_MS = 200;

/** The toast a switch raises, by one id, so a run of switches shows one. */
const SWITCH_TOAST_ID = "template-preview-switch";

/** A template's preview, for the strip the editor draws into the shell. */
const TemplatePreviewState = createContext<TemplatePreview | undefined>(
  undefined
);

/**
 * The preview of the template being edited, or `undefined` for any other
 * document: the editor draws the strip only where there is one.
 */
export function useTemplatePreviewState(): TemplatePreview | undefined {
  return useContext(TemplatePreviewState);
}

/**
 * The entry as its own read has it, before the canvas's read of it answers:
 * what the canvas's reads are asked of. `undefined` for any other document.
 */
const EntryAsRead = createContext<PreviewedEntry | undefined>(undefined);

/**
 * `document` as the canvas's reads are asked of it: a template's with the
 * entry it is previewed with composed into its Entry content block, as soon
 * as that entry's own read has answered; any other document as it is.
 *
 * Composed from the entry's own read, never from the entry the seam names:
 * the seam names it only once the canvas's read of this very document has
 * answered, so composing from the seam would change that read's ask each
 * time it answered, and ask again, and never settle.
 */
export function useDrawnTemplate(
  document: BlockDocument,
  /**
   * The limits the canvas draws under, which bound the entry's walk, and
   * the definitions of the components the page places, whose expansion the
   * entry leaves room for.
   */
  limits?: EntryContentLimits
): BlockDocument {
  return useComposedEntryContent(document, useContext(EntryAsRead), limits);
}

/**
 * The collection the template draws, as its form holds it now: a
 * collection's template names it as `collection`, an entry's own design
 * (whose `collection` is empty) as `entryCollection`.
 */
export function useTemplateCollection<TFieldValues extends FieldValues>(
  control: Control<TFieldValues>
): string | undefined {
  const values: unknown[] = useWatch({
    control,
    name: [...TEMPLATE_TARGET_FIELDS] as Path<TFieldValues>[],
  });
  const found = values.find(
    value => typeof value === "string" && value.trim() !== ""
  );
  return typeof found === "string" ? found.trim() : undefined;
}

/**
 * The one entry an entry's own design serves, by its stored id, as the form
 * holds it; `undefined` for a collection's template, which names none.
 */
export function useOwnDesignEntry<TFieldValues extends FieldValues>(
  control: Control<TFieldValues>
): string | undefined {
  const value: unknown = useWatch({
    control,
    name: TEMPLATE_ENTRY_ID_FIELD as Path<TFieldValues>,
  });
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

/**
 * Around a template's editor: reads which entry the template is previewed
 * with, and hands it to the canvas (as the entry it is drawn as), to the
 * builder (as the previewed entry) and to the strip.
 */
export function TemplatePreviewScope<TFieldValues extends FieldValues>({
  control,
  children,
}: {
  readonly control: Control<TFieldValues>;
  readonly children: ReactNode;
}): JSX.Element {
  const collection = useTemplateCollection(control);
  // An entry's own design serves one entry, which it always previews.
  const entry = useOwnDesignEntry(control);
  const identity = useDocumentIdentity();
  const userId = useCurrentUserId();
  // The language the editor edits, as the editor's own reads take it.
  const locale = useDocumentLocale()?.code ?? undefined;
  const templateId = templateIdOf(identity);
  const read = useTemplatePreview({
    collection,
    templateId,
    userId,
    locale,
    entry,
  });
  const reach = useTemplateReach(templateId, entry);
  // The canvas's own read of the entry, heard here and asked again with a
  // retry, so the strip and the seam name an entry only once both the entry
  // and the canvas's read of it have answered.
  const [canvasRead, setCanvasRead] = useState<CanvasEntryRead | undefined>(
    undefined
  );
  const [retry, setRetry] = useState(0);
  const preview = useFollowedPreview(read, canvasRead, setRetry, reach);
  // The entry the strip names, read by the canvas from the moment it is
  // chosen, so the two never name different entries; none where its own
  // read failed, so bound text draws its fallback as the strip says. Taken
  // from the entry's read alone: the canvas's read follows from it.
  const chip = read.chip;
  const previewedId =
    chip === undefined || chip.unavailable ? undefined : chip.id;
  const canvasIdentity = useMemo(
    (): DocumentIdentity | null =>
      collection === undefined
        ? null
        : {
            kind: "collection",
            slug: collection,
            ...(previewedId === undefined ? {} : { documentId: previewedId }),
          },
    [collection, previewedId]
  );
  // The collection as the builder reads it, for an Entry content block's
  // mark, inspector and canvas notes.
  const previewedCollection = usePreviewedCollectionOf(collection, preview);
  return (
    <TemplatePreviewState.Provider value={preview}>
      <EntryAsRead.Provider value={read.latest}>
        <CanvasEntryProvider
          identity={canvasIdentity}
          retry={retry}
          onRead={setCanvasRead}
        >
          <PreviewedEntryProvider
            value={preview.previewed}
            collection={previewedCollection}
          >
            {children}
          </PreviewedEntryProvider>
        </CanvasEntryProvider>
      </EntryAsRead.Provider>
    </TemplatePreviewState.Provider>
  );
}

/**
 * The preview as the strip says it, following the canvas's read
 * (`followingCanvas`), and asked again whole whenever the window regains
 * focus: the list, the entry and the canvas's read of it together, so the
 * chip never names a new title over the canvas's kept, older one.
 */
function useFollowedPreview(
  read: TemplatePreview,
  canvasRead: CanvasEntryRead | undefined,
  setRetry: (next: (count: number) => number) => void,
  reach: TemplateReachRead
): TemplatePreview {
  const { use, refetch } = reach;
  const preview = useMemo(() => {
    const followed = followingCanvas(read, canvasRead, () =>
      setRetry(count => count + 1)
    );
    return {
      ...followed,
      reach: use,
      // The count is asked again with the list, so a post made in another
      // tab is counted on return as it is listed.
      refresh: () => {
        followed.refresh();
        refetch();
      },
    };
  }, [read, canvasRead, setRetry, use, refetch]);
  useRefreshOnFocus(preview.refresh);
  return preview;
}

/** How far an edit of the template reaches, and how to ask again. */
interface TemplateReachRead {
  readonly use: TemplateUse | undefined;
  readonly refetch: () => void;
}

/** The template's own id, from the document the editor edits. */
function templateIdOf(identity: DocumentIdentity | null): string | undefined {
  return identity?.kind === "collection" ? identity.documentId : undefined;
}

/**
 * How far an edit of the template reaches, from the Pages panel's own read
 * of the templates (one request between the two, by the admin's cache): its
 * use, found by the template's id. Nothing is asked for an own design
 * (`ownEntry`), which reaches its one entry, nor without an id.
 */
function useTemplateReach(
  id: string | undefined,
  ownEntry: string | undefined
): TemplateReachRead {
  const templateId = ownEntry === undefined ? id : undefined;
  const read = usePluginRoute<TemplatesPanelResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: TEMPLATES_PANEL_ROUTE_PATH,
    staleTime: 0,
    enabled: templateId !== undefined,
  });
  // A failed read keeps its last answer beside the error: that count may be
  // out of date, so none is said rather than an old one.
  const use =
    templateId === undefined || read.error !== null
      ? undefined
      : read.data?.items.find(item => item.id === templateId)?.use;
  const { refetch } = read;
  return useMemo(
    () => ({
      use,
      refetch: () => {
        if (templateId !== undefined) refetch();
      },
    }),
    [use, refetch, templateId]
  );
}

/**
 * The template's collection as the builder reads it: its names, its
 * top-level blocks fields, and where one of its entries is edited; nothing
 * while the template names no collection.
 */
function usePreviewedCollectionOf(
  collection: string | undefined,
  preview: TemplatePreview
): PreviewedCollection | undefined {
  const { labels, blocksFields, richTextFields } = preview;
  return useMemo(
    (): PreviewedCollection | undefined =>
      collection === undefined
        ? undefined
        : {
            slug: collection,
            singular: inSentence(labels.singular),
            plural: labels.plural,
            blocksFields,
            // What Entry content's note offers to connect a Rich text block
            // to, where the collection has no blocks field.
            ...(richTextFields === undefined ? {} : { richTextFields }),
            // Its label where the collection has the field, else its name
            // in the admin's words, for one the collection no longer has.
            fieldLabel: name =>
              blocksFields?.find(each => each.name === name)?.label ??
              humanizeFieldName(name),
            entryHref: id => entryEditPath(collection, id),
          },
    [collection, labels.singular, labels.plural, blocksFields, richTextFields]
  );
}

/**
 * The word the repeated-text hint names an entry by ("post"), on a
 * collection's template only: an own design's text shows on its one entry,
 * and any other document repeats on nothing, so neither has the hint.
 */
export function repeatedTextEntryOf(
  preview: TemplatePreview | undefined
): string | undefined {
  if (preview === undefined || preview.fixed) return undefined;
  return inSentence(preview.labels.singular);
}

/**
 * The value open for typing on the canvas that the repeated-text hint hears:
 * plain text, as a heading's, or a line the rich-text editor edits, as a
 * Text block's; none while a header or footer is edited in place, whose text
 * is the site's, not the template's.
 */
export function typedValueOf<T>(
  inline: { readonly editing: T | null; readonly editingRich: T | null },
  target: string
): T | null {
  if (target !== "page") return null;
  return inline.editing ?? inline.editingRich;
}

/**
 * The one-time hint on plain text typed into a collection template, for the
 * canvas's overlay: drawn on a collection's template only, and remembered
 * for the author signed in.
 */
export function TemplateTextHint(
  props: Omit<ComponentProps<typeof RepeatedTextHint>, "entry" | "seen">
): JSX.Element | null {
  const entry = repeatedTextEntryOf(useTemplatePreviewState());
  const userId = useCurrentUserId();
  const seen = useMemo(() => repeatedTextHintStoreFor(userId), [userId]);
  if (entry === undefined) return null;
  return <RepeatedTextHint {...props} entry={entry} seen={seen} />;
}

/** "No posts to preview", the same for an empty and an unreadable collection. */
function nothingToPreview(labels: PreviewCollectionLabels): string {
  return `No ${inSentence(labels.plural)} to preview`;
}

/** Open the create screen for the template's collection in a new tab. */
function openNewEntry(collection: string): void {
  // A new tab, so the template stays open; `noopener`, so the new tab holds
  // no handle on this one.
  window.open(entryCreatePath(collection), "_blank", "noopener");
}

/** Whether the strip has nothing to preview, as opposed to not knowing yet. */
function hasNothing(previewed: PreviewedEntry): boolean {
  return previewed.kind === "none" && previewed.reason === "empty";
}

/** The keys that step through the entries, while a list can be stepped. */
function SwitchKeys({ preview }: { readonly preview: TemplatePreview }): null {
  useSwitchKeys(preview);
  return null;
}

/**
 * The keys that step through the entries, registered while the strip is
 * drawn: never while typing in a field or in the page's text, and listed in
 * the editor's shortcuts help.
 */
function useSwitchKeys(preview: TemplatePreview): void {
  const singular = inSentence(preview.labels.singular);
  const switchBy = (by: 1 | -1) => {
    const next = preview.step(by);
    if (next === undefined) return;
    // The admin's own toast, its quiet kind, announced in its live region.
    toast(
      <span>
        Previewing <b className="nx-pb-preview-toast__title">{next.title}</b>
      </span>,
      {
        id: SWITCH_TOAST_ID,
        icon: <Eye aria-hidden="true" className="nx-pb-setting__icon" />,
      }
    );
  };
  useShortcuts(
    [
      {
        keys: PREVIEWED_ENTRY_KEYS.next,
        description: `Preview the next ${singular}`,
        whenTyping: false,
        run: () => switchBy(1),
      },
      {
        keys: PREVIEWED_ENTRY_KEYS.previous,
        description: `Preview the previous ${singular}`,
        whenTyping: false,
        run: () => switchBy(-1),
      },
    ],
    { name: "Collection template preview" }
  );
}

/**
 * The bar, as the editor hands it to the shell's canvas strip slot: a
 * collection template's amber bar, or an own design's plain Previewing row.
 */
export function TemplatePreviewStrip({
  preview,
  visitor,
}: {
  readonly preview: TemplatePreview;
  /**
   * The row saying the canvas shows the page as a visitor reading the entry
   * gets it, under the Previewing row; absent while "Preview as visitor" is
   * off.
   */
  readonly visitor?: ReactNode;
}): JSX.Element {
  return (
    <div data-template-preview="">
      {/* An own design's one entry is not chosen, so no keys step through. */}
      {preview.fixed ? null : <SwitchKeys preview={preview} />}
      {preview.fixed ? (
        <div className="nx-preview-strip">
          {/* Never dropped: it keeps the template's status and the entry's apart. */}
          <span>Previewing</span>
          <FixedEntry preview={preview} />
        </div>
      ) : (
        <TemplateBar preview={preview} />
      )}
      {visitor}
      <PreviewNotice preview={preview} />
    </div>
  );
}

/** The dot between the bar's phrases, a pause to a screen reader. */
function Dot(): JSX.Element {
  return (
    <>
      {" "}
      <span className="nx-template-bar__dot" aria-hidden="true">
        ·
      </span>{" "}
    </>
  );
}

/**
 * The amber bar over a collection template's canvas: what is edited, how
 * many entries it reaches, and the entry it is previewed with.
 */
function TemplateBar({
  preview,
}: {
  readonly preview: TemplatePreview;
}): JSX.Element {
  const { labels, reach } = preview;
  return (
    <div
      className="nx-region-bar nx-template-bar"
      data-template-bar=""
      role="region"
      aria-label={`Editing the ${labels.singular} template`}
    >
      <LayoutTemplate
        aria-hidden="true"
        size={14}
        className="nx-template-bar__icon"
      />
      <p className="nx-region-bar__words nx-template-bar__words">
        Editing the <b>{labels.singular} template</b>
        {reach === undefined ? null : (
          <>
            <Dot />
            changes show on <ReachCount reach={reach} labels={labels} />
          </>
        )}
        <Dot />
      </p>
      {/* Never cut: it keeps the template's status and the entry's apart. */}
      <span className="nx-template-bar__previewing">Previewing</span>
      <EntryPicker preview={preview} />
    </div>
  );
}

/** "40 posts", "1 post": a count with the collection's own name. */
function countWords(count: number, labels: PreviewCollectionLabels): string {
  return `${String(count)} ${inSentence(count === 1 ? labels.singular : labels.plural)}`;
}

/**
 * The bar's count, exact. Where some entries have a design of their own, or
 * picked another of the collection's templates, a hover or focus says so:
 * "38 of 42 posts. 2 have their own design. 2 use another template."
 */
function ReachCount({
  reach,
  labels,
}: {
  readonly reach: TemplateUse;
  readonly labels: PreviewCollectionLabels;
}): JSX.Element {
  const shown = countWords(reach.entries, labels);
  const picked = reach.picked ?? 0;
  if (reach.own === 0 && picked === 0) return <span>{shown}</span>;
  const own = [
    reach.own === 0
      ? null
      : `${String(reach.own)} ${reach.own === 1 ? "has its" : "have their"} own design.`,
    picked === 0
      ? null
      : `${String(picked)} ${picked === 1 ? "uses" : "use"} another template.`,
  ]
    .filter(part => part !== null)
    .join(" ");
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Focusable, so the keyboard reaches what a hover says. */}
        <span className="nx-template-bar__count" tabIndex={0}>
          {shown}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {`${String(reach.entries)} of ${countWords(reach.total, labels)}. ${own}`}
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * The strip's second row, where the canvas draws no entry: there is none to
 * preview (with New where the author may create one), or the one named could
 * not be read (with Try again). Nothing while an entry is previewed.
 */
function PreviewNotice({
  preview,
}: {
  readonly preview: TemplatePreview;
}): JSX.Element | null {
  const { collection, labels, list, chip } = preview;
  const unreadable = chip?.unavailable === true ? chip : undefined;
  if (unreadable === undefined && !hasNothing(preview.previewed)) return null;
  const create =
    unreadable === undefined && list.mayCreate && collection !== undefined
      ? () => openNewEntry(collection)
      : undefined;
  return (
    <div className="nx-preview-notice" role="status">
      <Info aria-hidden="true" size={14} />
      <p>
        {unreadable === undefined
          ? `${nothingToPreview(labels)}. Connected text shows its fallback until there is one.`
          : `${unreadable.title} couldn’t be read. Connected text shows its fallback meanwhile.`}
      </p>
      {unreadable === undefined ? null : (
        <button
          type="button"
          className="nx-preview-notice__action"
          onClick={preview.refresh}
        >
          <RotateCw aria-hidden="true" size={12} />
          Try again
        </button>
      )}
      {create === undefined ? null : (
        <button
          type="button"
          className="nx-preview-notice__action"
          onClick={create}
        >
          <Plus aria-hidden="true" size={12} />
          New {inSentence(labels.singular)}
        </button>
      )}
    </div>
  );
}

/**
 * What the chip says, shown and to a screen reader: the entry previewed and
 * its status, else that the list is on its way, else that there is nothing.
 */
function chipWords(preview: TemplatePreview): {
  readonly name: string;
  readonly shown: string;
} {
  const { chip, labels, previewed } = preview;
  if (chip !== undefined) {
    return {
      name: chip.unavailable
        ? `Previewing ${chip.title}, couldn’t be read`
        : chip.loading
          ? `Previewing ${chip.title}, loading`
          : `Previewing ${chip.title}, ${chip.status}`,
      shown: chip.title,
    };
  }
  if (previewed.kind === "none" && previewed.reason === "loading") {
    return {
      name: `Previewing: loading ${inSentence(labels.plural)}`,
      shown: "Loading…",
    };
  }
  const nothing = nothingToPreview(labels);
  return { name: nothing, shown: nothing };
}

/**
 * An own design's one entry, named as the chip names an entry but not a
 * control: there is nothing to choose, so no chevron and no menu.
 */
function FixedEntry({
  preview,
}: {
  readonly preview: TemplatePreview;
}): JSX.Element {
  const words = chipWords(preview);
  return (
    // Plain words rather than a labelled control: read as they stand, with
    // the full title on hover where the strip cuts it.
    <span className="nx-preview-strip__chip" data-fixed="" title={words.shown}>
      <span className="nx-preview-strip__title">{words.shown}</span>
      <ChipMark preview={preview} />
    </span>
  );
}

/** What follows the chip's title: its status, or that it is loading or unreadable. */
function ChipMark({
  preview,
}: {
  readonly preview: TemplatePreview;
}): JSX.Element | null {
  const { chip } = preview;
  if (chip === undefined) return null;
  if (chip.unavailable) {
    return (
      <span className="nx-preview-strip__unavailable">
        <AlertTriangle aria-hidden="true" size={12} />
        Couldn’t be read
      </span>
    );
  }
  // Not drawn yet: no status is claimed for it.
  if (chip.loading) {
    return <span className="nx-preview-strip__none">Loading…</span>;
  }
  return <StatusPill state={chip.status} size="sm" />;
}

/**
 * The chip and the picker it opens. The chip's title is cut only past the
 * strip's width, with the full title in a tooltip and in its accessible name.
 */
function EntryPicker({
  preview,
}: {
  readonly preview: TemplatePreview;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const { chip } = preview;
  const tip = useTitleTip();
  const words = chipWords(preview);
  return (
    <Popover
      open={open}
      onOpenChange={next => {
        tip.hide();
        setOpen(next);
      }}
    >
      <Tooltip
        open={tip.shown && !open}
        onOpenChange={next => {
          if (!next) tip.hide();
        }}
      >
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="nx-preview-strip__chip"
              aria-haspopup="listbox"
              aria-label={words.name}
              {...tip.triggerHandlers}
            >
              {chip === undefined ? (
                <span className="nx-preview-strip__none">{words.shown}</span>
              ) : (
                <>
                  <span ref={tip.title} className="nx-preview-strip__title">
                    {chip.title}
                  </span>
                  <ChipMark preview={preview} />
                </>
              )}
              <ChevronDown
                aria-hidden="true"
                size={12}
                className="nx-preview-strip__chevron"
              />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        {chip === undefined ? null : (
          <TooltipContent>{chip.title}</TooltipContent>
        )}
      </Tooltip>
      <BuilderPopoverContent
        align="start"
        className="nx-preview-picker nx-pb-preview-picker"
        // Focus returned to the chip as the picker closes is not the author
        // arriving on it, so it opens no tooltip.
        onCloseAutoFocus={tip.focusReturning}
      >
        {open ? (
          <PickerBody preview={preview} onDone={() => setOpen(false)} />
        ) : null}
      </BuilderPopoverContent>
    </Popover>
  );
}

/**
 * The chip's full-title tooltip, offered only while the title is cut (one
 * repeating the chip's own words says nothing): on hover, and on a focus the
 * keyboard brings, never on a focus a click brings or the focus handed back
 * as the picker closes.
 */
function useTitleTip(): {
  readonly title: RefObject<HTMLSpanElement | null>;
  readonly shown: boolean;
  readonly hide: () => void;
  readonly focusReturning: () => void;
  readonly triggerHandlers: {
    readonly onPointerEnter: () => void;
    readonly onPointerLeave: () => void;
    readonly onPointerDown: () => void;
    readonly onFocus: () => void;
    readonly onBlur: () => void;
  };
} {
  const title = useRef<HTMLSpanElement | null>(null);
  const [shown, setShown] = useState(false);
  // Whether the next focus comes from a pointer, or is handed back.
  const byPointer = useRef(false);
  const handedBack = useRef(false);
  const cut = () => {
    const element = title.current;
    return element !== null && element.scrollWidth > element.clientWidth;
  };
  const hide = () => setShown(false);
  return {
    title,
    shown,
    hide,
    focusReturning: () => {
      handedBack.current = true;
    },
    triggerHandlers: {
      onPointerEnter: () => setShown(cut()),
      onPointerLeave: hide,
      onPointerDown: () => {
        byPointer.current = true;
      },
      onFocus: () => {
        const quiet = byPointer.current || handedBack.current;
        byPointer.current = false;
        handedBack.current = false;
        if (!quiet && cut()) setShown(true);
      },
      onBlur: hide,
    },
  };
}

/**
 * The rows a search finds, asked of the server once typing pauses; the list
 * already read while there is no search. Asked again whenever that list is,
 * so a focus that refreshed it refreshes a search too.
 */
function useSearchedRows(
  preview: TemplatePreview,
  search: string
): { readonly rows: readonly PreviewEntryItem[]; readonly searching: boolean } {
  const query = search.trim();
  const [found, setFound] = useState<{
    readonly query: string;
    readonly rows: readonly PreviewEntryItem[];
  } | null>(null);
  const { collection, language } = preview;
  const listed = preview.list.items;
  useEffect(() => {
    if (query === "" || collection === undefined) return;
    let current = true;
    const wait = setTimeout(() => {
      listPreviewEntries({
        collection,
        search: query,
        ...(language === undefined ? {} : { locale: language }),
      }).then(
        answer => {
          if (current) setFound({ query, rows: answer.items });
        },
        () => {
          if (current) setFound({ query, rows: [] });
        }
      );
    }, SEARCH_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(wait);
    };
  }, [query, collection, language, listed]);
  if (query === "") return { rows: listed, searching: false };
  return found?.query === query
    ? { rows: found.rows, searching: false }
    : { rows: found?.rows ?? [], searching: true };
}

/** The picker's search, its rows and its foot. */
function PickerBody({
  preview,
  onDone,
}: {
  readonly preview: TemplatePreview;
  readonly onDone: () => void;
}): JSX.Element {
  const [search, setSearch] = useState("");
  const { rows, searching } = useSearchedRows(preview, search);
  const now = useWidgetClock();
  const { labels, collection } = preview;
  const current = preview.chip?.id;
  const plural = inSentence(labels.plural);
  return (
    // The server searches, so the list is shown as it answers.
    <Command
      shouldFilter={false}
      label={`Choose a ${inSentence(labels.singular)} to preview`}
    >
      <CommandInput
        value={search}
        onValueChange={setSearch}
        placeholder={`Search ${plural}`}
        className="nx-pb-preview-picker__search"
      />
      <CommandList
        className="nx-preview-picker__list"
        aria-label={labels.plural}
      >
        {rows.length === 0 ? (
          <div className="nx-preview-picker__empty">
            {emptyWords(preview, search, searching)}
          </div>
        ) : (
          rows.map(row => (
            <PickerRow
              key={row.id}
              row={row}
              current={row.id === current}
              now={now}
              onChoose={() => {
                preview.choose(row);
                onDone();
              }}
            />
          ))
        )}
      </CommandList>
      <PickerFooter
        labels={labels}
        create={
          preview.list.mayCreate && collection !== undefined
            ? () => openNewEntry(collection)
            : undefined
        }
      />
    </Command>
  );
}

/** What the picker says with no row to show: loading, nothing, or no match. */
function emptyWords(
  preview: TemplatePreview,
  search: string,
  searching: boolean
): string {
  const plural = inSentence(preview.labels.plural);
  if (search.trim() !== "") {
    return searching ? "Searching…" : `No ${plural} match`;
  }
  return preview.list.state === "loading"
    ? `Loading ${plural}…`
    : nothingToPreview(preview.labels);
}

/** One entry in the picker: the check, the title, the status, the time. */
function PickerRow({
  row,
  current,
  now,
  onChoose,
}: {
  readonly row: PreviewEntryItem;
  readonly current: boolean;
  readonly now: number;
  readonly onChoose: () => void;
}): JSX.Element {
  return (
    <CommandItem
      value={row.id}
      onSelect={onChoose}
      className="nx-preview-picker__row"
      {...(current ? { "data-current": "" } : {})}
    >
      <span aria-hidden="true">
        {current ? <Check className="nx-pb-setting__icon" /> : null}
      </span>
      <span className="nx-preview-picker__row-title" title={row.title}>
        {row.title}
        {/* The check said in words, since a check alone is not read out. */}
        {current ? <span className="nx-sr-only">, previewing</span> : null}
      </span>
      <StatusPill state={row.status} size="sm" />
      {/* Relative while recent, then the date, as the admin's lists word it. */}
      <span className="nx-preview-picker__when">
        {row.updatedAt === null ? "" : formatWidgetTime(row.updatedAt, now)}
      </span>
    </CommandItem>
  );
}

/** The picker's foot: the switching keys, and New where the author may create. */
function PickerFooter({
  labels,
  create,
}: {
  readonly labels: PreviewCollectionLabels;
  readonly create: (() => void) | undefined;
}): JSX.Element {
  // As this keyboard spells them: ⌥⇧↓ on a Mac, Alt+Shift+↓ elsewhere.
  const next = keyHint(PREVIEWED_ENTRY_KEYS.next);
  const previous = keyHint(PREVIEWED_ENTRY_KEYS.previous);
  return (
    <div className="nx-preview-picker__footer">
      {next === null || previous === null ? null : (
        <>
          <span className="nx-preview-picker__keys">
            <kbd>{previous}</kbd>
            <kbd>{next}</kbd>
          </span>
          <span>to switch</span>
        </>
      )}
      {create === undefined ? null : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="nx-preview-picker__new"
          onClick={create}
        >
          <Plus aria-hidden="true" className="nx-pb-setting__icon" />
          New {inSentence(labels.singular)}
        </Button>
      )}
    </div>
  );
}
