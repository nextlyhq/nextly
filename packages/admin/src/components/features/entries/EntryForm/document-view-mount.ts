/**
 * The plugin view a document's address names, mounted for the form.
 *
 * One function for the entry page and the Single page, so the two cannot come
 * to differ about which view an address draws or where leaving it goes.
 *
 * @module components/features/entries/EntryForm/document-view-mount
 */
import { navigateTo, withCurrentQuery } from "@admin/lib/navigation";
import {
  DOCUMENT_VIEW_ADDRESS_PARAMS,
  routedDocumentView,
  type DocumentKind,
} from "@admin/lib/plugins/document-view-registry";

import type { DocumentViewMount, ViewFieldInDetails } from "./DocumentViewBody";

/**
 * The view at `view` on this document, or `undefined` on its plain edit
 * address. Read through the lookup the resolver used to let the address
 * through, so a view it found is the view drawn. Leaving it returns to
 * `editPath`, the document's own form — where the same page, and so the same
 * form, answers — in the same language: the view's own keys, which field it
 * edits and where it opened, are the only part of the address the form does
 * not read.
 */
export function documentViewMount(
  kind: DocumentKind,
  slug: string | undefined,
  view: string | undefined,
  editPath: string | undefined
): DocumentViewMount | undefined {
  const routed = routedDocumentView(kind, slug, view);
  if (routed === undefined || editPath === undefined) return undefined;
  return {
    component: routed.component,
    onExit: () =>
      navigateTo(withCurrentQuery(editPath, DOCUMENT_VIEW_ADDRESS_PARAMS)),
    ...("fieldType" in routed ? { fieldType: routed.fieldType } : {}),
  };
}

/**
 * The live document's fields as the form's body draws them: all of them on
 * the edit screen, and in a document view's Details all but the view's own,
 * which is drawn too where the view asks for it.
 */
export function liveFieldsIn<F extends object>(
  fields: readonly F[],
  inDetails: ViewFieldInDetails | undefined
): F[] {
  const leftOut = inDetails?.drawn === true ? undefined : inDetails?.omitted;
  return withoutViewField(fields, leftOut);
}

/**
 * The fields a document view's copy of the form body draws: all of them but
 * the view's own (`omitted`, a top-level name), which the view draws itself.
 * A list that is not there (no past version on screen) stays not there.
 */
export function withoutViewField<F extends object>(
  fields: readonly F[],
  omitted: string | undefined
): F[];
export function withoutViewField<F extends object>(
  fields: readonly F[] | null,
  omitted: string | undefined
): F[] | null;
export function withoutViewField<F extends object>(
  fields: readonly F[] | null,
  omitted: string | undefined
): F[] | null {
  if (fields === null) return null;
  return omitted === undefined
    ? [...fields]
    : fields.filter(field => !("name" in field && field.name === omitted));
}
