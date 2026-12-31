/**
 * "Restore…": the fields a version would put back into the editor.
 *
 * Every field the version holds differently is listed and chosen, and the
 * person may unchoose any. A field they may not read or change, or one no
 * longer in the content type, is shown unchosen and disabled with its reason,
 * so they can see what the version holds that will not come back. A field
 * with an unsaved edit says the restore replaces it. On a translated document
 * the dialog names the language the restore changes, and each shared field
 * says it changes every language. On a page that writes one language, a shared
 * field leads to the document's editor, in a new tab, where it is restored.
 * Opened for one field asked for by name, the dialog says so to a screen
 * reader.
 *
 * The version is named as the history list names it: by its name when it has
 * one and otherwise by its day and time, its number secondary.
 *
 * Each field is named as the editor lays it out, with the value it puts back,
 * so the person checks what they choose without leaving the dialog. Under the
 * list, three lines say what the restore changes and what it leaves alone.
 *
 * Nothing is stored here: confirming hands the chosen fields to the editor as
 * unsaved edits, and the person's own save or publish is the only write.
 *
 * @module components/features/versions/RestoreFieldsDialog
 */

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Checkbox,
} from "@nextlyhq/ui";
import { ExternalLink, Eye, Globe, History, TriangleAlert } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type Context,
  type JSX,
} from "react";

import { Link } from "@admin/components/ui/link";
import { cn } from "@admin/lib/utils";

import { versionName } from "./history-story-text";
import type { RestoreRow } from "./restore-plan";
import { restoreValueText } from "./restore-value-text";

/**
 * Where a shared field is restored instead, for a page whose restore writes one
 * language only (the translation page): the document's editor, its address
 * naming the version and the field. Undefined for a field the person may not
 * change there, which is offered no way to it.
 */
export type RestoreInDocument = (
  field: string,
  versionNo: number
) => string | undefined;

/** Provided by the translation page around its history; absent elsewhere. */
export const RestoreInDocumentContext: Context<RestoreInDocument | null> =
  createContext<RestoreInDocument | null>(null);

/** Why a shared field is not restored on a page that writes one language. */
export const RESTORED_IN_DOCUMENT =
  "Shared field: it changes every language, so it is restored in the document.";

/**
 * Where a row is restored instead, in the document: a shared field this page
 * can't change, which the document's editor can. A hidden or removed one has
 * nothing to restore there either.
 */
export function restoredInDocumentAt(
  row: RestoreRow,
  inDocument: ((field: string) => string | undefined) | undefined
): string | undefined {
  return row.shared && row.disabled === "read-only"
    ? inDocument?.(row.name)
    : undefined;
}

/**
 * The way to a shared field's restore in the document, in a new tab, so the
 * page's unsaved work stays where it is. The restore list and a version's
 * field card both draw it, in the same words.
 */
export function RestoreInDocumentLink({
  href,
  className,
}: {
  href: string;
  className?: string;
}): JSX.Element {
  return (
    <Link
      href={href}
      target="_blank"
      rel="noreferrer"
      // Named whole, so the new tab is said the same way wherever it is read.
      aria-label="Restore in the document (opens in a new tab)"
      className={cn(
        "inline-flex items-center gap-1.5 text-xs font-medium text-foreground underline underline-offset-[3px]",
        className
      )}
    >
      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      Restore in the document
    </Link>
  );
}

export interface RestoreFieldsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  versionNo: number;
  /**
   * The version's record, which names it: its name, else when it was saved.
   * Absent until it has arrived, when its number names it.
   */
  version?: { label?: string | null; createdAt?: string | null } | null;
  rows: RestoreRow[];
  /** The language a translated document's restore changes, by name. */
  language?: string;
  /**
   * The one field asked for by name ("Restore this field" on the comparison
   * page): it alone is chosen when the dialog opens, and the rest stay listed
   * so the person can add them.
   */
  only?: string;
  /**
   * Whether the document has the Draft/Published lifecycle: with it, a saved
   * restore reaches readers only once published; without it, a save is live.
   */
  lifecycle?: boolean;
  onConfirm: (names: string[]) => void;
}

/**
 * The fields chosen when the dialog opens: every one that may be restored, or
 * only the one asked for by name. A field asked for that cannot be chosen
 * (the editor already holds its value, or the person may not change it)
 * leaves nothing chosen, rather than every other field: the person asked for
 * one field, and a restore of others is not what they asked for.
 */
function initiallyChosen(rows: RestoreRow[], only?: string): Set<string> {
  return initiallyChosenOrKept(
    rows,
    name => only === undefined || name === only
  );
}

/** The field's name as the form places it: "Search result › Meta title". */
function placedLabel(row: RestoreRow): string {
  return [...(row.place ?? []), row.label].join(" › ");
}

/**
 * What the restore changes, from the fields chosen: the language's own
 * fields, the shared ones, which change every language, or both.
 */
function scopeLine(
  language: string,
  translatedChosen: number,
  sharedChosen: number
): string {
  if (translatedChosen === 0 && sharedChosen === 0) {
    return "No field is chosen, so nothing changes.";
  }
  if (sharedChosen === 0) {
    return `Changes ${language} only. Other languages and shared fields stay as they are.`;
  }
  const fields = sharedChosen === 1 ? "field" : "fields";
  const verb = sharedChosen === 1 ? "changes" : "change";
  if (translatedChosen === 0) {
    return `Changes ${sharedChosen} shared ${fields}, which ${verb} every language. ${language}'s own fields stay as they are.`;
  }
  return `Changes ${language} and ${sharedChosen} shared ${fields}, which ${verb} every language.`;
}

/** The fields that may be restored and that `keep` keeps chosen. */
function initiallyChosenOrKept(
  rows: RestoreRow[],
  keep: (name: string) => boolean
): Set<string> {
  return new Set(
    rows.filter(row => row.chosen && keep(row.name)).map(row => row.name)
  );
}

/**
 * What the dialog says it does with the fields chosen. Only a translation page
 * sends a field to the document.
 */
function chooseLine(onTranslationPage: boolean, language?: string): string {
  if (onTranslationPage) {
    return "Choose the fields to put back into the translation page.";
  }
  return language
    ? `Choose the fields to put back into the ${language} editor.`
    : "Choose the fields to put back into the editor.";
}

/**
 * Opened for one field by name, a screen reader is told which, once the
 * dialog has taken focus: said after a moment into a region already there, as
 * a message put in with the region itself is not read.
 */
function useOnlyChosenAnnouncement(
  open: boolean,
  rows: RestoreRow[],
  only: string | undefined
): string {
  const asked = rows.find(row => row.name === only && row.chosen);
  const askedLabel = open && asked ? placedLabel(asked) : undefined;
  const [announced, setAnnounced] = useState("");
  useEffect(() => {
    if (askedLabel === undefined) {
      setAnnounced("");
      return;
    }
    const timer = window.setTimeout(
      () => setAnnounced(`${askedLabel}. Only this field is chosen.`),
      150
    );
    return () => window.clearTimeout(timer);
  }, [askedLabel]);
  return announced;
}

/**
 * What a row says under its name: why it can't come back, or where it is
 * restored instead, in place of the value it puts back.
 */
function rowDetail(
  row: RestoreRow,
  inDocument: string | undefined
): string | undefined {
  if (inDocument !== undefined) return RESTORED_IN_DOCUMENT;
  if (row.disabled !== undefined) return row.reason;
  return restoreValueText(row.value, Object.hasOwn(row, "value"));
}

/** Beside a field's name: that it is shared, and that it replaces an unsaved edit. */
function RowBadges({ row }: { row: RestoreRow }): JSX.Element {
  return (
    <>
      {row.shared ? (
        <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
          <Globe className="h-3 w-3" aria-hidden="true" />
          Shared · every language
        </span>
      ) : null}
      {row.replacesUnsaved && row.disabled === undefined ? (
        <span className="inline-flex items-center gap-1 rounded-full border border-warning-border bg-warning-surface px-2 py-0.5 text-xs text-warning-text">
          <TriangleAlert className="h-3 w-3" aria-hidden="true" />
          Replaces your unsaved edit
        </span>
      ) : null}
    </>
  );
}

/** One field of the list, chosen or not, with what it puts back. */
function RestoreFieldItem({
  row,
  chosen,
  onToggle,
  inDocument,
}: {
  row: RestoreRow;
  chosen: boolean;
  onToggle: (on: boolean) => void;
  /** The way to the document's restore of it, never a dead end. */
  inDocument: string | undefined;
}): JSX.Element {
  const id = `restore-field-${row.name}`;
  const disabled = row.disabled !== undefined;
  const detail = rowDetail(row, inDocument);
  return (
    <li
      className={
        disabled
          ? "flex items-start gap-3 bg-muted/40 px-3 py-2.5"
          : "flex items-start gap-3 px-3 py-2.5"
      }
    >
      <Checkbox
        id={id}
        checked={chosen}
        disabled={disabled}
        onCheckedChange={value => onToggle(value === true)}
        aria-describedby={detail ? `${id}-detail` : undefined}
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <label
            htmlFor={id}
            className={
              disabled
                ? "text-sm text-muted-foreground"
                : "text-sm font-medium text-foreground"
            }
          >
            {placedLabel(row)}
          </label>
          <RowBadges row={row} />
        </div>
        {detail ? (
          <p
            id={`${id}-detail`}
            // The reason is read whole: it says where to go instead.
            className={
              inDocument !== undefined
                ? "text-xs text-muted-foreground"
                : "truncate text-xs text-muted-foreground"
            }
          >
            {detail}
          </p>
        ) : null}
        {inDocument !== undefined ? (
          // In a new tab: this list stays open behind it.
          <RestoreInDocumentLink href={inDocument} className="mt-1" />
        ) : null}
      </div>
    </li>
  );
}

/**
 * The fields chosen, and choosing one or not. Each opening starts from the
 * version's own list, not the last choice; the list read again while open
 * keeps the person's choices, a field it adds comes in chosen as any field
 * does, and one it no longer offers goes.
 */
function useChosenFields(
  open: boolean,
  rows: RestoreRow[],
  only: string | undefined
): [ReadonlySet<string>, (name: string, on: boolean) => void] {
  const [chosen, setChosen] = useState(() => initiallyChosen(rows, only));
  // The fields the list held when last read, so a refresh tells a field it
  // adds from one the person has already chosen or unchosen.
  const listed = useRef<ReadonlySet<string>>(
    new Set(rows.map(row => row.name))
  );
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setChosen(initiallyChosen(rows, only));
    } else if (open) {
      const seen = listed.current;
      setChosen(previous =>
        initiallyChosenOrKept(
          rows,
          name => !seen.has(name) || previous.has(name)
        )
      );
    }
    listed.current = new Set(rows.map(row => row.name));
    wasOpen.current = open;
  }, [open, rows, only]);
  const toggle = (name: string, on: boolean) =>
    setChosen(previous => {
      const next = new Set(previous);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  return [chosen, toggle];
}

/**
 * Closed by Escape, Cancel or a restore, focus goes back to the control that
 * opened the dialog, where the person left off, as long as it is still on the
 * page. That control is read in a layout effect, before the dialog moves focus
 * into itself: the dialog is opened from state, so it has no trigger of its
 * own to hand focus back to.
 */
function useReturnFocus(open: boolean): (event: Event) => void {
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open && document.activeElement instanceof HTMLElement) {
      opener.current = document.activeElement;
    }
  }, [open]);
  return event => {
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected) {
      event.preventDefault();
      back.focus();
    }
  };
}

/**
 * The version a restore comes from, as the dialog names it: as the history
 * list does, by its name or else its time, with its number said after it;
 * by its number alone until its record has arrived.
 */
function restoreSource(
  versionNo: number,
  version: RestoreFieldsDialogProps["version"]
): { name: string; number: string | null; context: string } {
  const name = versionName({
    versionNo,
    label: version?.label,
    createdAt: version?.createdAt,
  });
  if (!version?.label && !version?.createdAt) {
    return { name, number: null, context: `From ${name}` };
  }
  return {
    name,
    number: `Version ${versionNo}`,
    context: `From ${name}, version ${versionNo}`,
  };
}

/** The chosen fields, in the list's order, so the editor applies them as they are shown. */
function chosenNames(
  rows: RestoreRow[],
  chosen: ReadonlySet<string>
): string[] {
  return rows.filter(row => chosen.has(row.name)).map(row => row.name);
}

/** How many of the chosen fields are shared, which a language's page restores for every language at once. */
function sharedChosenCount(
  rows: RestoreRow[],
  chosen: ReadonlySet<string>
): number {
  return rows.filter(row => row.shared && chosen.has(row.name)).length;
}

/** The way to the document's restore of a field, on a page that offers one: it restores the field into that page's version. Absent where no page offers it. */
function documentFieldRestore(
  restoreInDocument: RestoreInDocument | null,
  versionNo: number
): ((field: string) => string | undefined) | undefined {
  return restoreInDocument === null
    ? undefined
    : (field: string) => restoreInDocument(field, versionNo);
}

/** What the dialog says readers will see: nothing changes until it is saved, or — with a lifecycle — until it is published. */
function visibilityLine(lifecycle: boolean): string {
  return lifecycle
    ? "Readers see nothing change until you publish."
    : "Readers see nothing change until you save.";
}

export function RestoreFieldsDialog({
  open,
  onOpenChange,
  versionNo,
  version,
  rows,
  language,
  only,
  lifecycle = true,
  onConfirm,
}: RestoreFieldsDialogProps): JSX.Element {
  const restoreInDocument = useContext(RestoreInDocumentContext);
  const [chosen, toggle] = useChosenFields(open, rows, only);
  const returnFocus = useReturnFocus(open);
  const announced = useOnlyChosenAnnouncement(open, rows, only);

  // The way to the document's restore of a field, on a page that offers one.
  const toDocument = documentFieldRestore(restoreInDocument, versionNo);

  const names = chosenNames(rows, chosen);
  const count = names.length;
  const sharedChosen = sharedChosenCount(rows, chosen);
  const source = restoreSource(versionNo, version);
  const confirmText =
    count === 1 ? "Restore 1 field" : `Restore ${count} fields`;
  const confirmContextId = useId();

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        className="sm:max-w-xl"
        onCloseAutoFocus={returnFocus}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Restore from {source.name}?</AlertDialogTitle>
          {source.number ? (
            <p className="text-xs text-muted-foreground">{source.number}</p>
          ) : null}
          <AlertDialogDescription>
            {chooseLine(restoreInDocument !== null, language)} They arrive as
            unsaved changes, so you can check them before saving.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <p role="status" aria-live="polite" className="sr-only">
          {announced}
        </p>
        {rows.length === 0 ? (
          // A version the editor already matches field for field: said, so
          // an empty list and "Restore 0 fields" are not left to explain it.
          <p className="rounded-md border border-border px-3 py-2.5 text-sm text-muted-foreground">
            The editor already holds every value this version would put back.
          </p>
        ) : null}
        <ul
          hidden={rows.length === 0}
          aria-label="Changed fields"
          className="max-h-80 divide-y divide-border overflow-y-auto rounded-md border border-border"
        >
          {rows.map(row => (
            <RestoreFieldItem
              key={row.name}
              row={row}
              chosen={chosen.has(row.name)}
              onToggle={on => toggle(row.name, on)}
              inDocument={restoredInDocumentAt(row, toDocument)}
            />
          ))}
        </ul>
        <ul className="space-y-1.5 text-sm text-muted-foreground">
          {language ? (
            <li className="flex items-start gap-2">
              <Globe className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {scopeLine(language, count - sharedChosen, sharedChosen)}
            </li>
          ) : null}
          <li className="flex items-start gap-2">
            <Eye className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {visibilityLine(lifecycle)}
          </li>
          <li className="flex items-start gap-2">
            <History className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            Your other unsaved edits stay, and every version stays in History.
          </li>
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={count === 0}
            // Its context, which version it restores from, is said after its
            // name, so the name stays the words it shows.
            aria-describedby={confirmContextId}
            onClick={() => onConfirm(names)}
          >
            {confirmText}
          </AlertDialogAction>
          <span id={confirmContextId} hidden>
            {source.context}
          </span>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
