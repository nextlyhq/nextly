/**
 * Which provider forms a stored document places, for "Used on N pages".
 *
 * A Form block that draws a provider's form stores `props.form = { provider,
 * ref }`: the provider plugin's id and its own reference for the form. This
 * index records each such pair a document places, as `provider:ref` (a
 * provider's id has no colon), beside the class, component and variable
 * indexes, maintained by the same save hook, rebuild walk and backfill. A
 * form provider asks it which pages place one of its forms through the
 * `forms` service (`placementsOf`), so it can list them before its form is
 * deleted or unpublished.
 *
 * The walk is the style compiler's (`selectNodes`), under the bounds the
 * page is drawn with: a document the walk could not read whole records one
 * `unreadable` row rather than a partial list, so its absence from an answer
 * is never mistaken for "does not place the form". A Form block inside a
 * component is recorded against the component's own document; who places
 * that component is the component index's to answer.
 *
 * @module form-usage
 */
import { isPlainRecord, selectNodes } from "@nextlyhq/blocks-engine";
import type { DocumentLimits } from "@nextlyhq/blocks-engine";

import { SIMPLE_FORM_PROVIDER } from "./forms/simple-provider";
import { MAX_FORM_REF_LENGTH } from "./schema/tables";
import { readStoredJson } from "./stored-json";
import type { UsageDerivation, UsageIndex, UsageSubject } from "./usage-index";

/** The Form block's type, as a document stores it. */
const FORM_BLOCK = "core/form";

/** What a form usage row records: a provider form, or that a document could not be read. */
export type FormUsageKind = "reference" | "unreadable";

/** One stored form usage row. */
export type FormUsageRow = UsageSubject & {
  kind: FormUsageKind;
  /** `provider:ref`, or empty on an `unreadable` row. */
  formRef: string;
};

/**
 * The reference the index files `provider`'s form `ref` under. The one place
 * the pair becomes a key, so the derivation and every question agree on it.
 */
export function formRefOf(provider: string, ref: string): string {
  return `${provider}:${ref}`;
}

/** The `{ provider, ref }` a Form block names, or `undefined`. */
function formPropOf(node: unknown): Record<string, unknown> | undefined {
  if (!isPlainRecord(node) || node.type !== FORM_BLOCK) return undefined;
  const props = node.props;
  return isPlainRecord(props) && isPlainRecord(props.form)
    ? props.form
    : undefined;
}

/** A non-empty text value, or `undefined`. */
function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The provider form a Form block places, or `undefined` for one it does not. */
function placedForm(node: unknown): string | undefined {
  const form = formPropOf(node);
  const provider = textOf(form?.provider);
  const ref = textOf(form?.ref);
  // The page builder's own fields are no provider's form.
  if (provider === undefined || ref === undefined) return undefined;
  if (provider === SIMPLE_FORM_PROVIDER) return undefined;
  const key = formRefOf(provider, ref);
  // Longer than the column: no form a provider hands out.
  return key.length <= MAX_FORM_REF_LENGTH ? key : undefined;
}

/**
 * The provider forms a stored document places, each once, and whether the
 * whole document was read. Total: a value that is not a document places
 * nothing, and is read as complete.
 */
export function formUsageOf(
  stored: unknown,
  limits: DocumentLimits
): UsageDerivation {
  const document = readStoredJson(stored);
  if (!isPlainRecord(document) || !Array.isArray(document.nodes)) {
    return { ids: [], complete: true };
  }
  const selection = selectNodes(document, limits);
  const ids = new Set<string>();
  for (const entry of selection.nodes) {
    const form = placedForm(entry.node);
    if (form !== undefined) ids.add(form);
  }
  return { ids: [...ids], complete: selection.stopped === undefined };
}

/** The form index, as the shared machinery sees it; told apart from a marker by `kind`, as the component index is. */
export const formUsageIndex: UsageIndex<FormUsageRow> = {
  readOwn: item => {
    // The closed set, for the reason the component index checks it: a kind
    // outside it belongs to a family no question names.
    const kind = item.kind;
    if (kind !== "reference" && kind !== "unreadable") return null;
    const formRef = item.formRef;
    if (typeof formRef !== "string") return null;
    return { kind, formRef };
  },
  // The kind is part of the key, so a stored row contradicting itself is a
  // row no derivation claims, and the next save removes it.
  reconcileKeyOf: row => `${row.kind}:${row.formRef}`,
  whereReferencing: referenceId => ({
    kind: { equals: "reference" },
    formRef: { equals: referenceId },
  }),
  whereReferencingAny: referenceIds => ({
    kind: { equals: "reference" },
    formRef: { in: [...referenceIds] },
  }),
  referenceOf: own => own.formRef,
  whereUndetermined: () => ({
    kind: { equals: "unreadable" },
    formRef: { equals: "" },
  }),
  rowFor: (subject, referenceId) => ({
    ...subject,
    kind: "reference",
    formRef: referenceId,
  }),
  markerFor: subject => ({ ...subject, kind: "unreadable", formRef: "" }),
  isMarker: row => row.kind === "unreadable",
  derive: (document, limits) => formUsageOf(document, limits),
};
