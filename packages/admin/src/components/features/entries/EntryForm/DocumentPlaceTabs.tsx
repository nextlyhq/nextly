"use client";

/**
 * The edit page's tabs, as both editors draw them over the field column.
 *
 * With no tab contributed the column is drawn as it is. With one, a strip
 * heads the column, its first tab the page's own content (the title, the
 * languages and the fields), and a plugin's tab is shown in the column's
 * place while the document bar and the side panel stay: Save, and what the
 * panel says about the document, hold whichever tab is open.
 *
 * A plugin's tab is handed the document's form `control` and the lock a
 * side panel section is told (`DocumentTabProps`), on a saved entry, a new
 * one and a Single alike, so what it writes through the form is kept across
 * tabs and stored by the bar's Save and Publish. While a past version is on
 * screen the tabs show too, each told the past-version arm instead: a
 * read-only view of the version's values, and its own count of the fields
 * it takes over that the version changed against the comparison the reader
 * chose ("Compared with" above the version). The open tab is kept in the
 * address (`document-tab-address`).
 *
 * The column's own content is hidden while a plugin's tab is open, and a
 * hidden field stops listening to the form, so what the tab wrote would show
 * stale when the content came back, though Save would store it. What changes
 * while a plugin's tab is open is therefore set again, to the value it has,
 * as the content is shown (`useContentFieldsCatchUp`).
 *
 * The strip and a plugin's panel take the column's own top space and inset,
 * so they line up with the title the content opens with.
 *
 * @module components/entries/EntryForm/DocumentPlaceTabs
 */
import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import type { FieldValues, UseFormReturn } from "react-hook-form";

import {
  useDocumentHistory,
  type ViewedVersion,
} from "@admin/components/features/versions/document-history-context";
import { useComparedWithAddress } from "@admin/components/features/versions/history-address";
import {
  changesCountText,
  type VersionChanges,
} from "@admin/components/features/versions/version-changes";
import {
  PREVIOUS_BASELINE,
  useOfferedBaselines,
} from "@admin/components/features/versions/version-pairing";
import type { ComparisonFrom } from "@admin/components/features/versions/version-search-params";
import {
  useViewedChanges,
  useViewedComparison,
} from "@admin/components/features/versions/viewed-version-host";
import {
  PlaceTabs,
  type PlaceTabBadge,
  type PlaceTabProps,
} from "@admin/components/shared/target-slot";
import { usePlaceContributions } from "@admin/components/shared/target-slot/usePlaceContributions";
import { useT } from "@admin/lib/i18n/I18nProvider";
import type { DocumentTabProps } from "@admin/lib/plugins/component-registry";
import {
  fieldsTakenByTabs,
  tabsFittingDocument,
} from "@admin/lib/plugins/place-entries";

import type { DocumentLockGates } from "./document-lock-affordances";
import type { DocumentPlace } from "./document-place";
import { useDocumentTabAddress } from "./document-tab-address";
import { DOCUMENT_COLUMN_INSET } from "./DocumentEditorLayout";

/** The parts of the document's form the tabs use. */
export type DocumentTabsForm = Pick<
  UseFormReturn<FieldValues>,
  "control" | "subscribe" | "getValues" | "setValue"
>;

/**
 * Brings the content's hidden fields up to date as it is shown again.
 *
 * Driven by the tab the strip actually shows (`onShownTabChange`), not the
 * one the address names: a tab that stops being delivered while open gives
 * the content back with the address unchanged. Only while a plugin's tab is
 * shown is a change recorded: by its field's name, or as the whole form when
 * the form is replaced (a save's answer, read back in, names no field). As
 * the content comes back, each recorded value is set to itself, which tells
 * the fields listening for it and changes nothing else: no field is marked
 * changed, touched or checked. The strip reports after the content's own
 * effects, which have subscribed again by then.
 */
function useContentFieldsCatchUp(
  form: DocumentTabsForm
): (shownTab: string | null) => void {
  const { subscribe, getValues, setValue } = form;
  const pluginTabShown = useRef(false);
  const changed = useRef<Set<string> | "all">(new Set());

  useEffect(
    () =>
      subscribe({
        formState: { values: true },
        callback: ({ name }) => {
          if (!pluginTabShown.current || changed.current === "all") return;
          if (name === undefined) changed.current = "all";
          else changed.current.add(name);
        },
      }),
    [subscribe]
  );

  return useCallback(
    (shownTab: string | null) => {
      const contentBack = shownTab === null && pluginTabShown.current;
      pluginTabShown.current = shownTab !== null;
      if (!contentBack) return;
      const names =
        changed.current === "all"
          ? Object.keys(getValues())
          : Array.from(changed.current);
      changed.current = new Set();
      for (const name of names) setValue(name, getValues(name));
    },
    [getValues, setValue]
  );
}

/**
 * The arm of {@link DocumentTabProps} a tab holds while the live document is
 * on screen, which writes through the form.
 */
type LiveDocumentTab = Extract<DocumentTabProps, { control: unknown }>;

/**
 * The arm it holds while a past version is on screen, which reads that
 * version's values instead of the live form.
 */
type PastVersionDocumentTab = Extract<
  DocumentTabProps,
  { pastVersion: unknown }
>;

/**
 * Stands in for the version on screen while the live document shows, so the
 * comparison reads below may be called whatever the editor is showing. It is
 * asked for nothing: it names no baseline and no pair, so every query the
 * reads would make is switched off, and a count is never built from it.
 */
const NO_VERSION: ViewedVersion = {
  versionNo: 0,
  snapshot: undefined,
  locale: null,
  withheld: [],
  isLoading: false,
  error: null,
  scope: { kind: "collection", slug: "", entryId: "" },
  comparedWith: { kind: "unknown" },
  about: null,
};

/**
 * The badge for the changed fields of one tab's own scope, or none where the
 * version changed none of them.
 */
function scopedBadge(
  fields: readonly string[],
  changes: VersionChanges
): PlaceTabBadge | null {
  const owned = new Set(fields);
  let changed = 0;
  for (const name of changes.byField.keys()) {
    if (owned.has(name)) changed += 1;
  }
  return changed === 0
    ? null
    : {
        count: changed,
        label: changesCountText({
          changed,
          total: fields.length,
          incomplete: changes.incomplete,
        }),
        tone: "neutral",
      };
}

/**
 * The content tab's badge: the changed fields that no fitting tab takes
 * over. Its total is the page's fields less the taken ones; a changed field
 * outside them that the page's fields do not name either — one the version
 * held that the content type no longer has — is the content's to count, for
 * the page draws it or nothing does.
 */
function contentBadge(
  fieldNames: readonly string[],
  taken: ReadonlySet<string>,
  changes: VersionChanges
): PlaceTabBadge | null {
  let changed = 0;
  for (const name of changes.byField.keys()) {
    if (!taken.has(name)) changed += 1;
  }
  return changed === 0
    ? null
    : {
        count: changed,
        label: changesCountText({
          changed,
          total: fieldNames.length - taken.size,
          incomplete: changes.incomplete,
        }),
        tone: "neutral",
      };
}

/**
 * Each delivered tab's count of the fields it takes over that the version on
 * screen changed against the comparison the reader chose, and the content's.
 *
 * The same reads the version's own frame makes, by the same query keys, so
 * this is no second fetch of the comparison. While nothing has been counted
 * — no version on screen, or the comparison still being read (or failed, or
 * refused) — every badge is suppressed, so a tab's own live-data badge never
 * stands in for an answer the page does not have.
 */
function usePastVersionTabCounts(
  viewing: ViewedVersion | null,
  chosen: ComparisonFrom,
  place: DocumentPlace,
  fieldNames: readonly string[]
): {
  counts: Readonly<Record<string, PlaceTabBadge | null>>;
  contentCount: PlaceTabBadge | null;
} {
  const delivered = usePlaceContributions(place.place, "tab", {
    context: place.context,
    ...(place.entry === undefined ? {} : { entry: place.entry }),
  });
  // The tabs the strip draws, judged by the same rule it draws them by, so a
  // count is named for a tab that is on screen.
  const tabs = tabsFittingDocument(delivered, fieldNames);
  // The version whose fields are counted, standing in while none shows.
  const shown = viewing ?? NO_VERSION;
  // One reading of the choice, as the version's own frame makes it: the
  // version shown named as its own baseline says nothing, and reads as the
  // default. With no version on screen the default stands too, and the
  // stand-in asks for nothing.
  const compare =
    viewing === null || chosen === viewing.versionNo
      ? PREVIOUS_BASELINE
      : chosen;
  const offered = useOfferedBaselines(
    shown.scope,
    shown.versionNo,
    viewing !== null
  );
  const comparison = useViewedComparison(shown, compare, offered);
  const { changes } = useViewedChanges(shown, comparison);

  if (viewing === null || changes === null) {
    return {
      counts: Object.fromEntries(tabs.map(tab => [tab.id, null])),
      contentCount: null,
    };
  }

  return {
    counts: Object.fromEntries(
      tabs.map(tab => [
        tab.id,
        // A tab that names no fields takes over nothing the page could
        // count: no badge, rather than one invented for it.
        tab.fields === undefined ? null : scopedBadge(tab.fields, changes),
      ])
    ),
    contentCount: contentBadge(
      fieldNames,
      fieldsTakenByTabs(tabs, fieldNames),
      changes
    ),
  };
}

export function DocumentPlaceTabs({
  place,
  form,
  documentLock,
  fieldNames,
  viewingPastVersion,
  versionValues,
  children,
}: {
  /** The edit page's place, whose tabs this draws. */
  place: DocumentPlace;
  /** The document's form, whose `control` a plugin's tab writes through. */
  form: DocumentTabsForm;
  /** What holds the document, as a side panel section is told it. */
  documentLock: DocumentLockGates;
  /**
   * The document's top-level field names, which decide where a tab that
   * edits fields of the document is drawn.
   */
  fieldNames: readonly string[];
  /**
   * Whether a past version is on screen: then the tabs show, each told the
   * version's values rather than the live form, and each carrying its own
   * count of the fields it takes over that the version changed.
   */
  viewingPastVersion: boolean;
  /**
   * The version's values, while a past version is on screen; undefined
   * while the live document shows, or while the read has not landed. A
   * tab's past-version arm reads these rather than the live form.
   */
  versionValues?: Readonly<Record<string, unknown>>;
  /** The field column's own content. */
  children: ReactNode;
}): ReactNode {
  const t = useT();
  const { openTab, openTabChange } = useDocumentTabAddress();
  const { control } = form;
  const { readOnly, actionsDisabled } = documentLock;
  const shownTabChange = useContentFieldsCatchUp(form);
  // The version the history publishes, and the baseline its reader chose:
  // the counts are the page's own reading of the same comparison.
  const { viewing } = useDocumentHistory();
  const { compare: chosen } = useComparedWithAddress();
  const versionCounts = usePastVersionTabCounts(
    viewing,
    chosen,
    place,
    fieldNames
  );
  // One object while nothing in it changes, so a tab is not drawn again on
  // every render of the editor around it. Checked against what a document's
  // tab is promised, besides what every place's tab is handed: the live arm
  // while the live document shows, the past-version arm while a version
  // does, whose values the editor hands over as they land.
  const tabProps = useMemo(
    () =>
      viewingPastVersion
        ? ({
            pastVersion: { values: versionValues ?? {} },
            documentLock: { readOnly: true, actionsDisabled: true },
          } satisfies Omit<PastVersionDocumentTab, keyof PlaceTabProps>)
        : ({
            control,
            documentLock: { readOnly, actionsDisabled },
          } satisfies Omit<LiveDocumentTab, keyof PlaceTabProps>),
    [viewingPastVersion, control, readOnly, actionsDisabled, versionValues]
  );
  return (
    <PlaceTabs
      {...place}
      tabProps={tabProps}
      openTab={openTab}
      onOpenTabChange={openTabChange}
      onShownTabChange={shownTabChange}
      fieldNames={fieldNames}
      {...(viewingPastVersion
        ? {
            counts: versionCounts.counts,
            contentCount: versionCounts.contentCount,
          }
        : { withheld: viewingPastVersion })}
      contentLabel={t("nextly.places.document.content")}
      className={`pt-6 @4xl/content:pt-8 ${DOCUMENT_COLUMN_INSET}`}
    >
      {children}
    </PlaceTabs>
  );
}
