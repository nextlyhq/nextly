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
 * While a past version is on screen its comparison bar, drawn above the
 * column from inside the content, stays on screen whichever tab is open, so
 * the reader can choose another comparison from a plugin's tab too: the
 * content is kept rendered then, and hidden by its own wrapper
 * (`DocumentColumnContent`) rather than behind the hidden boundary, which
 * would hide the bar with it.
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
import type { FieldConfig } from "nextly/config";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import {
  FormProvider,
  useForm,
  type FieldValues,
  type UseFormReturn,
} from "react-hook-form";

import {
  EntryLocaleProvider,
  useEntryLocale,
} from "@admin/components/features/entries/EntryLocaleContext";
import { useDocumentHistory } from "@admin/components/features/versions/document-history-context";
import {
  changesCountText,
  type VersionChanges,
} from "@admin/components/features/versions/version-changes";
import {
  snapshotLocaleContext,
  type ViewedVersionChanges,
} from "@admin/components/features/versions/viewed-version-host";
import {
  PlaceTabs,
  type PlaceTabBadge,
  type PlaceTabEntry,
  type PlaceTabProps,
} from "@admin/components/shared/target-slot";
import { usePlaceContentShown } from "@admin/components/shared/target-slot/PlaceTabs";
import { usePlaceContributions } from "@admin/components/shared/target-slot/usePlaceContributions";
import { useLocalization } from "@admin/hooks/useLocalization";
import { useT } from "@admin/lib/i18n/I18nProvider";
import type { DocumentTabProps } from "@admin/lib/plugins/component-registry";
import {
  fieldsTakenByTabs,
  tabsFittingDocument,
} from "@admin/lib/plugins/place-entries";

import type { DocumentLockGates } from "./document-lock-affordances";
import type { DocumentPlace } from "./document-place";
import { useDocumentTabAddress } from "./document-tab-address";
import { DocumentFormSource } from "./document-values";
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
 * The document a past version's tabs read: a form of its own over the
 * version's values, its content held, so the document hooks a tab calls
 * (`useDocumentValues`, `useDocumentField`) answer with the version and
 * write nothing, never with the live form the editor's own content edits.
 * It is told the document's own field declarations and whether the document
 * is translated, as the live form's source is, so a tab finding the fields
 * of a type (`useDocumentFieldsOfType`) finds the version's.
 * The panel is also wrapped in the version's own locale, as the content
 * view is, so a tab's preview describes the version's language rather than
 * the live editor's, and in a FormProvider over that form, so a tab asking
 * React Hook Form's context (`useFormContext`) is answered by the version's
 * form rather than the live editor's one it still sits inside. Made whatever
 * the editor shows, as hooks must be; drawn only around a past version's tab
 * panels.
 */
function usePastVersionFrame(
  values: Readonly<Record<string, unknown>> | undefined,
  versionLocale: string | null,
  documentFields: readonly FieldConfig[],
  localized: boolean
): (panel: ReactNode) => ReactNode {
  const form = useForm<Record<string, unknown>>({
    values: { ...(values ?? {}) },
  });
  const outerLocale = useEntryLocale();
  const { getLocale, defaultLocale } = useLocalization();
  return useCallback(
    panel => (
      <EntryLocaleProvider
        value={
          versionLocale === null
            ? outerLocale
            : snapshotLocaleContext(
                outerLocale,
                versionLocale,
                defaultLocale,
                getLocale
              )
        }
      >
        <DocumentFormSource
          form={form}
          contentHeld
          fields={documentFields}
          localized={localized}
        >
          <FormProvider {...form}>{panel}</FormProvider>
        </DocumentFormSource>
      </EntryLocaleProvider>
    ),
    [
      form,
      versionLocale,
      outerLocale,
      defaultLocale,
      getLocale,
      documentFields,
      localized,
    ]
  );
}

/**
 * The column's own content, hidden while a plugin's tab is shown. Always the
 * same wrapper, laid out as if it were not there (`display: contents`), so
 * the content keeps its place in the tree, and its fields what was typed,
 * whether or not a version is on screen. While the live document shows the
 * hidden boundary hides the content as well; while a version does, this is
 * all that hides it, so the comparison bar the version draws above the
 * column through a portal stays on screen.
 */
function DocumentColumnContent({
  children,
}: {
  children: ReactNode;
}): ReactNode {
  const shown = usePlaceContentShown();
  return <div style={{ display: shown ? "contents" : "none" }}>{children}</div>;
}

/**
 * The badge for the changed fields of one tab's own scope, counted against
 * the fields the comparison covers readably, or none where the version
 * changed none of them.
 */
function scopedBadge(
  fields: readonly string[],
  changes: VersionChanges,
  readableFields: readonly string[]
): PlaceTabBadge | null {
  const owned = new Set(fields);
  let changed = 0;
  let total = 0;
  for (const name of readableFields) {
    if (owned.has(name)) {
      total += 1;
      if (changes.byField.has(name)) changed += 1;
    }
  }
  return changed === 0
    ? null
    : {
        count: changed,
        label: changesCountText({
          changed,
          total,
          incomplete: changes.incomplete,
        }),
        tone: "neutral",
      };
}

/**
 * The content tab's badge: the changed fields that no fitting tab takes
 * over, counted against the same readable membership.
 */
function contentBadge(
  fieldNames: readonly string[],
  taken: ReadonlySet<string>,
  changes: VersionChanges,
  readableFields: readonly string[]
): PlaceTabBadge | null {
  let changed = 0;
  let total = 0;
  for (const name of readableFields) {
    if (!taken.has(name)) {
      total += 1;
      if (changes.byField.has(name)) changed += 1;
    }
  }
  return changed === 0
    ? null
    : {
        count: changed,
        label: changesCountText({
          changed,
          total,
          incomplete: changes.incomplete,
        }),
        tone: "neutral",
      };
}

/**
 * Each delivered tab's count of the fields it takes over that the version on
 * screen changed against the comparison the reader chose, and the content's.
 *
 * The comparison is the host's one reading, handed down (`versionChanges`) —
 * the same answer the version's own frame draws, not a second read behind
 * its own key. While nothing has been counted — no comparison in hand, or it
 * is still being read (or failed, or refused) — every badge is suppressed,
 * so a tab's own live-data badge never stands in for an answer the page does
 * not have.
 */
function usePastVersionTabCounts(
  versionChanges: ViewedVersionChanges | undefined,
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

  // Counted only from an answer the page stands behind: a failed refetch
  // keeps the earlier answer in hand while the page says it could not read
  // the changes, and a count beside that would contradict it.
  if (
    versionChanges === undefined ||
    versionChanges.changes === null ||
    versionChanges.state.kind !== "ready"
  ) {
    return {
      counts: Object.fromEntries(tabs.map(tab => [tab.id, null])),
      contentCount: null,
    };
  }

  // The fields the fitting tabs take over, which the content does not draw:
  // a change in one belongs to its tab, not to the content.
  const taken = fieldsTakenByTabs(tabs, fieldNames);
  const changes = versionChanges.changes;
  const readableFields = changes.readable;
  return {
    counts: Object.fromEntries(
      tabs.map(tab => [
        tab.id,
        // A tab that names no fields takes over nothing the page could
        // count: no badge, rather than one invented for it.
        tab.fields === undefined
          ? null
          : scopedBadge(tab.fields, changes, readableFields),
      ])
    ),
    contentCount: contentBadge(fieldNames, taken, changes, readableFields),
  };
}

/**
 * Where the read of the version on screen stands, and the language it was
 * captured in. Still being read, its values are empty until it lands, which
 * says nothing about what it held; failed, they are empty too, and a tab
 * must not show them as what the version held.
 */
function useVersionRead(): {
  loading: boolean;
  failed: boolean;
  locale: string | null;
} {
  const { viewing } = useDocumentHistory();
  return {
    loading:
      viewing !== null &&
      viewing.snapshot === undefined &&
      viewing.error === null,
    failed: viewing !== null && viewing.error !== null,
    locale: viewing?.locale ?? null,
  };
}

/**
 * What each tab is handed besides what every place's tab is, checked
 * against what a document's tab is promised: the live arm while the live
 * document shows, the past-version arm while a version does, whose values
 * the editor hands over as they land. One object while nothing in it
 * changes, so a tab is not drawn again on every render of the editor around
 * it.
 */
function useDocumentTabProps(
  viewingPastVersion: boolean,
  form: DocumentTabsForm,
  documentLock: DocumentLockGates,
  versionValues: Readonly<Record<string, unknown>> | undefined,
  versionRead: { loading: boolean; failed: boolean }
): Readonly<Record<string, unknown>> {
  const { control } = form;
  const { readOnly, actionsDisabled } = documentLock;
  const { loading, failed } = versionRead;
  return useMemo(
    () =>
      viewingPastVersion
        ? ({
            pastVersion: { values: versionValues ?? {}, loading, failed },
            documentLock: { readOnly: true, actionsDisabled: true },
          } satisfies Omit<PastVersionDocumentTab, keyof PlaceTabProps>)
        : ({
            control,
            documentLock: { readOnly, actionsDisabled },
          } satisfies Omit<LiveDocumentTab, keyof PlaceTabProps>),
    [
      viewingPastVersion,
      control,
      readOnly,
      actionsDisabled,
      versionValues,
      loading,
      failed,
    ]
  );
}

/**
 * What the strip is told while a past version is on screen: each tab's
 * count and the content's, decided by the page, and the frame the panels
 * are drawn in, which reads the version, never the live form above them.
 * While the live document shows, nothing of the kind, and no tab withheld.
 */
function pastVersionPlaceProps(
  viewingPastVersion: boolean,
  versionCounts: ReturnType<typeof usePastVersionTabCounts>,
  pastVersionFrame: (panel: ReactNode) => ReactNode
) {
  return viewingPastVersion
    ? {
        counts: versionCounts.counts,
        contentCount: versionCounts.contentCount,
        panelFrame: pastVersionFrame,
      }
    : { withheld: false };
}

/**
 * Tabs of another place to draw after the edit page's own, in the same strip:
 * what a document view hands the form's body it shows in place of its own
 * surface, so the tabs of the view's own place sit beside the form's.
 */
export const DocumentPlaceExtraTabs = createContext<
  readonly PlaceTabEntry[] | undefined
>(undefined);

/**
 * A document view's own place's tabs, beside the form's, as `PlaceTabs`
 * takes them: they edit the live document, so none is drawn over a past
 * version.
 */
function useExtraTabs(viewingPastVersion: boolean): {
  extraTabs?: readonly PlaceTabEntry[];
} {
  const extraTabs = useContext(DocumentPlaceExtraTabs);
  return extraTabs === undefined || viewingPastVersion ? {} : { extraTabs };
}

export function DocumentPlaceTabs({
  place,
  form,
  documentLock,
  fieldNames,
  documentFields,
  localized,
  viewingPastVersion,
  versionValues,
  versionChanges,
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
   * The document's own field declarations, as its live form's source is
   * told them: a past version's tabs find its fields of a type among these.
   */
  documentFields: readonly FieldConfig[];
  /** Whether the document is translated, as its live form's source says. */
  localized: boolean;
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
  /**
   * The comparison of the version on screen, as the editor's host resolved
   * it, with the fields it covers readably; undefined while the live
   * document shows, or the comparison has not landed. A tab's count reads
   * this one answer, the version's own bar's.
   */
  versionChanges?: ViewedVersionChanges;
  /** The field column's own content. */
  children: ReactNode;
}): ReactNode {
  const t = useT();
  const { openTab, openTabChange } = useDocumentTabAddress();
  const shownTabChange = useContentFieldsCatchUp(form);
  const extra = useExtraTabs(viewingPastVersion);
  // The counts read the comparison the host resolved — the version's own
  // bar reads it too.
  const versionCounts = usePastVersionTabCounts(
    versionChanges,
    place,
    fieldNames
  );
  const versionRead = useVersionRead();
  const pastVersionFrame = usePastVersionFrame(
    versionValues,
    versionRead.locale,
    documentFields,
    localized
  );
  const tabProps = useDocumentTabProps(
    viewingPastVersion,
    form,
    documentLock,
    versionValues,
    versionRead
  );
  return (
    <PlaceTabs
      {...place}
      tabProps={tabProps}
      openTab={openTab}
      onOpenTabChange={openTabChange}
      onShownTabChange={shownTabChange}
      fieldNames={fieldNames}
      // A past version's comparison bar is drawn from inside the content;
      // kept rendered, the content hides itself (`DocumentColumnContent`).
      contentStaysRendered={viewingPastVersion}
      {...extra}
      {...pastVersionPlaceProps(
        viewingPastVersion,
        versionCounts,
        pastVersionFrame
      )}
      contentLabel={t("nextly.places.document.content")}
      className={`pt-6 @4xl/content:pt-8 ${DOCUMENT_COLUMN_INSET}`}
    >
      <DocumentColumnContent>{children}</DocumentColumnContent>
    </PlaceTabs>
  );
}
