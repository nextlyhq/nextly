"use client";

/**
 * A translation page's side of its document's history: whether it is offered,
 * which version is on screen, and what a restore may put back.
 *
 * The editor's own restore, kept to what the page writes. The page's form holds
 * the whole document, because a field's condition may read any other, and saves
 * only the language's own text: a shared value put into it would look restored
 * and be left out of the save. So a shared field is listed with the rest and
 * can't be chosen; it leads to the document's editor, where it is restored.
 *
 * @module components/features/translations/history/useTranslationHistory
 */

import type { FieldConfig } from "nextly/config";
import { useMemo } from "react";
import type { FieldValues, Path, UseFormReturn } from "react-hook-form";

import { viewFieldRefusal } from "@admin/components/features/entries/EntryForm/document-view-field-refusal";
import {
  OPEN_GATE,
  type FieldGate,
  unconditionalFieldGate,
} from "@admin/components/features/entries/fields/field-admin-gates";
import type { EditorRestoreSurface } from "@admin/components/features/versions/document-history-context";
import type { EditorRestore } from "@admin/components/features/versions/editor-restore";
import { useHistoryOffered } from "@admin/components/features/versions/history-offered";
import { namedLayoutOf } from "@admin/components/features/versions/snapshot-to-form-values";
import { useEditorRestoreSurface } from "@admin/components/features/versions/useEditorRestoreSurface";
import {
  useViewedVersion,
  type ViewedVersionHost,
} from "@admin/components/features/versions/viewed-version-host";
import type { TakeoverType } from "@admin/lib/builder/takeoverLayout";
import type { TranslationUnit } from "@admin/services/translationUnits";
import type { VersionScope } from "@admin/services/versionApi";

/** One list for a page with no takeover field, so its identity never changes. */
const NO_TAKEOVERS: TakeoverType[] = [];

/** One list for a page the server lists no texts of. */
const NO_UNITS: readonly Pick<TranslationUnit, "address" | "canEdit">[] = [];

/** A field the page writes, and the unnamed groups around it, outermost first. */
export interface RestoredRow {
  name: string;
  within?: readonly object[];
}

export interface TranslationHistoryInput<T extends FieldValues> {
  /** The document, as its history is addressed. */
  scope: VersionScope;
  /** The language the page writes. */
  target: { code: string; label: string };
  form: UseFormReturn<T>;
  /** The form's restore (`useFormRestore`), which the page's save is given too. */
  restore: EditorRestore;
  /** Every field the form holds; the same list for as long as it is the same schema. */
  fields: FieldConfig[];
  /**
   * The type's fields as declared, with the unnamed rows and groups the form's
   * flat list leaves out. The document-restore gates read them: a container's
   * `admin.readOnly`, `admin.disabled` or `admin.hidden` holds its fields,
   * and the flat list cannot say so. Where it is not given, the fields as
   * the form holds them are read instead.
   */
  layout?: FieldConfig[];
  /**
   * The fields the page writes, each with the unnamed groups around it; the
   * same list for as long as they are the same.
   */
  rows: readonly RestoredRow[];
  /**
   * What the server says of the language's texts; a field it says this person
   * may not change is not put back, as the page draws it read-only.
   */
  units?: readonly Pick<TranslationUnit, "address" | "canEdit">[];
  /**
   * Whether nothing may be put into the page now: it is read-only to this
   * person, or a save is on its way, which a restored value would miss.
   */
  readOnly: boolean;
  /** Whether the type keeps versions; undefined where it does not say. */
  historyEnabled: boolean | undefined;
  /** The takeover field types, from the same source the editor uses. */
  takeoverTypes?: TakeoverType[];
}

export interface TranslationHistory {
  scope: VersionScope;
  /** Whether the document offers its history to this person. */
  offered: boolean;
  /** The version on screen, and what the page provides around its content. */
  host: ViewedVersionHost;
  /**
   * The fields a version on screen is drawn with: the editor's own layout, led
   * by the document's title and slug. The editor draws those two in its header,
   * so its layout leaves them out; this page's header draws neither.
   */
  versionFields: FieldConfig[];
  /**
   * Whether the person may change a field in the document's editor: the
   * form's own decision, not kept to what this page writes. A shared field the
   * page can't restore is offered the editor's restore where this allows it.
   */
  /**
   * Whether the document's editor would take the field's restore, as far as
   * this page can tell: the gates that hold whatever the values are. Its
   * conditions are the editor's to read, at the hand-off.
   */
  canEditInDocument: (name: string) => boolean;
}

/** The fields the editor draws in its header and not in its layout. */
const HEADER_FIELDS: ReadonlySet<string> = new Set(["title", "slug"]);

/** Whether the editor's header draws the field, so no layout does. */
function isHeaderField(field: FieldConfig): boolean {
  const { name, admin } = field as {
    name?: string;
    admin?: { hidden?: boolean };
  };
  return HEADER_FIELDS.has(name ?? "") && admin?.hidden !== true;
}

/**
 * The rows a restore may put back: those the server does not say are shut to
 * this person. A row's text is addressed by its path's fields alone.
 */
function restorableRows(
  rows: readonly RestoredRow[],
  units: readonly Pick<TranslationUnit, "address" | "canEdit">[]
): Set<string> {
  const shut = new Set(
    units
      .filter(unit => !unit.canEdit)
      .map(({ address }) =>
        address.map(step => ("field" in step ? step.field : "")).join(".")
      )
  );
  return new Set(rows.map(row => row.name).filter(name => !shut.has(name)));
}

/** `editor`, taking values back into the named fields alone. */
export function restoreInto(
  editor: EditorRestoreSurface,
  names: ReadonlySet<string>
): EditorRestoreSurface {
  return {
    ...editor,
    canEdit: name => names.has(name) && editor.canEdit(name),
  };
}

/**
 * `editor`, refusing a field the unnamed groups around it close, as the page
 * draws it: a read-only group, or one whose condition is not met now. The page
 * hands the form the fields without those groups, so the editor's own check
 * reads the field's gate alone.
 */
function withinGroups(
  editor: EditorRestoreSurface,
  rows: readonly RestoredRow[],
  valueAt: (path: string) => unknown
): EditorRestoreSurface {
  const around = new Map(rows.map(row => [row.name, row.within ?? []]));
  return {
    ...editor,
    canEdit: name =>
      editor.canEdit(name) &&
      viewFieldRefusal(
        { declaration: {}, within: around.get(name) ?? [] },
        valueAt
      ) === null,
  };
}

export function useTranslationHistory<T extends FieldValues>({
  scope,
  target,
  form,
  restore,
  fields,
  layout,
  rows,
  units = NO_UNITS,
  readOnly,
  historyEnabled,
  takeoverTypes = NO_TAKEOVERS,
}: TranslationHistoryInput<T>): TranslationHistory {
  const surface = useEditorRestoreSurface({
    restore,
    form,
    fields,
    readOnly: () => readOnly,
    localized: true,
    language: target.label,
    locale: target.code,
  });
  const editor = useMemo(
    () =>
      withinGroups(
        restoreInto(surface, restorableRows(rows, units)),
        rows,
        path => form.getValues(path as Path<T>)
      ),
    [surface, rows, units, form]
  );
  const host = useViewedVersion(fields, takeoverTypes, undefined, editor);
  const offered = useHistoryOffered(scope.slug, {
    mode: "edit",
    documentId: scope.kind === "single" ? scope.documentId : scope.entryId,
    fields,
    enabled: historyEnabled,
  });
  const { historicalFields } = host;
  const versionFields = useMemo(
    () =>
      historicalFields === null
        ? []
        : [...fields.filter(isHeaderField), ...historicalFields],
    [fields, historicalFields]
  );
  // Whether the document's editor would take the field's restore: its gates
  // that hold whatever the values are, read here; its conditions read there,
  // where the hand-off lands and the editor re-checks everything against its
  // own values. This page's form holds another language's, so a gate whose
  // answer depends on values is not this page's to answer — judged here, it
  // hid the way where the restore would have worked, and offered it where it
  // would have been refused. The fold is the form's own implementation, with
  // the condition left out. The unnamed rows and groups are read from the
  // declared layout: the form's flat list does not carry them, and a
  // container's gate holds its fields.
  const heldInDocument = useMemo(() => {
    const { named, around } = namedLayoutOf(layout ?? fields);
    return (name: string) => {
      const field = named.get(name);
      if (!field) return true;
      const gate = [...(around.get(name) ?? []), field].reduce<FieldGate>(
        (inherited, step) => unconditionalFieldGate(step, inherited),
        OPEN_GATE
      );
      return !gate.shown || gate.readOnly || gate.disabled;
    };
  }, [fields, layout]);
  return {
    scope,
    offered,
    host,
    versionFields,
    canEditInDocument: name => !readOnly && !heldInDocument(name),
  };
}
