"use client";

/**
 * What would hold the document's publishing back right now: each field the
 * rules Publish judges the form by would refuse, such as a required field a
 * draft was saved without. For a view that covers the form, so it can say so
 * before Publish is pressed, and lead to the field.
 *
 * The rules are the form's own, not a second list of them: the entry form
 * records the very schema its Publish validates with against the form's
 * control (`recordPublishRules`), and this judges the form's current values
 * by it. A field Publish would refuse is therefore always listed here; a form
 * that recorded no rules (a Single's, today) answers null, "not known",
 * rather than claiming nothing holds.
 *
 * What only the server can judge (an address another page already has) is
 * not known until Publish asks it, and is said then, where it is now.
 *
 * @module components/features/entries/EntryForm/publish-holds
 */
import { useDeferredValue, useMemo } from "react";
import {
  createFormControl,
  useFormContext,
  useWatch,
  type FieldValues,
} from "react-hook-form";

import { formatFieldPath } from "@admin/lib/errors/error-mapping";
import { fieldLabel } from "@admin/lib/field-label";

import { useOptionalEntryFormContext } from "./EntryFormContext";
import { useFieldReveal } from "./field-reveal";

/** The rules Publish judges a form by: anything that can say what fails. */
interface PublishRules {
  safeParse: (values: unknown) => {
    success: boolean;
    error?: {
      issues: readonly { path: readonly PropertyKey[]; message: string }[];
    };
  };
}

/**
 * The rules each form's Publish judges by, keyed by the form's control: held
 * with the form and gone with it.
 */
const PUBLISH_RULES = new WeakMap<object, PublishRules>();

/**
 * A form of no document, watched in place of one where there is none, so the
 * hook calls the same hooks either way; it records no rules, so it judges
 * nothing.
 */
const NO_FORM = createFormControl<FieldValues>().control;

/**
 * Records the rules a form's Publish validates with, for
 * `useDocumentPublishHolds` to judge its values by. Called by the editor that
 * owns the form, with the same schema its resolver uses for a publish. Only
 * where the collection publishes: elsewhere the same rules hold its Save, and
 * nothing is said about publishing.
 */
export function recordPublishRules(
  control: object,
  rules: PublishRules,
  collection: { status?: boolean | undefined }
): void {
  if (collection.status === true) PUBLISH_RULES.set(control, rules);
  // A collection that stopped publishing (its schema read again) keeps no
  // rules from before, so nothing is said to hold publishing any more.
  else PUBLISH_RULES.delete(control);
}

/** One field publishing would refuse now. */
export interface DocumentPublishHold {
  /** The field's form path, such as `excerpt` or `seo.title`. */
  path: string;
  /** What the field is called, as its form shows it. */
  label: string;
  /** Why publishing would refuse it, in the form's own words. */
  message: string;
  /**
   * Shows the field, where the surface around it can (the form's own body in
   * a view's Details), and answers whether it could.
   */
  show: () => boolean;
}

/**
 * The fields publishing would refuse now, in the form's order, or null where
 * it is not known: outside a document's form, or a form that recorded no
 * publish rules. Judged a moment after each change rather than inside it.
 */
export function useDocumentPublishHolds():
  | readonly DocumentPublishHold[]
  | null {
  // Null outside a form, whatever the type says: a view is drawn in places
  // with no form around it.
  const form = useFormContext() as ReturnType<typeof useFormContext> | null;
  const control = form?.control ?? NO_FORM;
  const rules = PUBLISH_RULES.get(control);
  const values: unknown = useWatch({ control });
  const judged = useDeferredValue(values);
  const fields = useOptionalEntryFormContext()?.fields;
  const reveal = useFieldReveal();
  const refused = useMemo(
    () => (rules === undefined ? null : refusedFields(rules, judged)),
    [rules, judged]
  );
  return useMemo(
    () =>
      refused?.map(({ path, message }) => ({
        path,
        label: labelAt(path, fields),
        message,
        show: () => {
          const open = reveal?.(path) ?? null;
          open?.();
          return open !== null;
        },
      })) ?? null,
    [refused, fields, reveal]
  );
}

/** Each field the rules refuse, once, with the first reason given for it. */
function refusedFields(
  rules: PublishRules,
  values: unknown
): { path: string; message: string }[] {
  const result = rules.safeParse(values);
  if (result.success) return [];
  const seen = new Set<string>();
  const out: { path: string; message: string }[] = [];
  for (const issue of result.error?.issues ?? []) {
    const path = issue.path.map(String).join(".");
    if (path === "" || seen.has(path)) continue;
    seen.add(path);
    out.push({ path, message: issue.message });
  }
  return out;
}

/** A declared field, as far as naming one by its path needs. */
interface NamedField {
  name?: string;
  label?: string;
  fields?: readonly NamedField[];
}

/**
 * A field's name as its form shows it: each step of its path by its declared
 * label, through groups and rows ("SEO → Search headline", "Links → Item 2 →
 * Address"), and a step no declaration names by its key, as a refused save
 * names it.
 */
function labelAt(
  path: string,
  fields: readonly NamedField[] | undefined
): string {
  let level = fields;
  return path
    .split(".")
    .map(step => {
      // A row's position names no field, and keeps the level it is in.
      if (/^\d+$/.test(step)) return formatFieldPath(step);
      const field = level?.find(candidate => candidate.name === step);
      level = field?.fields;
      return field === undefined ? formatFieldPath(step) : fieldLabel(field);
    })
    .join(" → ");
}
