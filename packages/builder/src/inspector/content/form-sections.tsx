"use client";

/**
 * The Form block's Content sections the builder draws itself: Fields
 * (`form-fields-control`) and After sending (`form-after-sending`). Each
 * replaces the generated rows of the section the block places those props
 * in, so the block's declaration still says where they are edited, and an
 * editor without these draws the generated rows instead.
 *
 * And, first of all, where the form comes from (`form-source-control`):
 * the Form section's "Form: <pick a form>". While a form is picked, its
 * fields, its button and where its answers go are the provider's, so the
 * Fields section and the block's own Form rows are not drawn; "or use a
 * simple form" brings them back as they were.
 *
 * @module form-sections
 */
import * as React from "react";

import type { BlockInspection, EditableProp } from "../inspector";
import type { PanelSection } from "../panel-section";

import type { ContentServices } from "./content-services";
import { AfterSendingControl } from "./form-after-sending";
import { fieldTextLimits, FormFieldsControl } from "./form-fields-control";
import { FORM_BLOCK, pickedFormOf } from "./form-picked";
import { FormSourceControl, type FormSources } from "./form-source-control";

/** The sections the block places these props in, by their names. */
const FIELDS_SECTION = "Fields";
const AFTER_SENDING_SECTION = "After sending";
/** Where the block's unsectioned props sit: the block's own name. */
const FORM_SECTION = "Form";

/** The props "Go to a page" is: the block's shared link setting. */
const PAGE_PROPS: ReadonlySet<string> = new Set([
  "href",
  "entryCollection",
  "entryId",
]);

/**
 * The field types the block's declaration offers, with their words: the
 * `type` of each item of its `fields`, so the panel offers exactly what the
 * block draws.
 */
function fieldTypesOf(
  prop: EditableProp | undefined
): { readonly value: string; readonly words: string }[] {
  const item = prop?.schema.item as
    | { type?: { options?: unknown; optionLabels?: unknown } }
    | undefined;
  const options = Array.isArray(item?.type?.options) ? item.type.options : [];
  const words = (item?.type?.optionLabels ?? {}) as Record<string, unknown>;
  return options
    .filter((option): option is string => typeof option === "string")
    .map(option => ({
      value: option,
      words: wordsOf(words[option], option),
    }));
}

/** A choice's declared words, or the choice itself. */
function wordsOf(declared: unknown, option: string): string {
  return typeof declared === "string" ? declared : option;
}

/** What drawing the sections needs from the Content tab. */
export interface FormSectionsContext {
  readonly inspection: BlockInspection;
  /**
   * The block's props as stored, its picked form among them: a prop the
   * block draws no row for is not in the inspection.
   */
  readonly stored: Readonly<Record<string, unknown>>;
  readonly services: ContentServices | undefined;
  /** Whether a prop may be written here: a lock or a content-only area say. */
  readonly writable: (name: string) => boolean;
  readonly onCommit: (name: string, value: unknown) => void;
  /** The generated rows for `rows`, as the tab draws any section's. */
  readonly rowsOf: (rows: readonly EditableProp[]) => React.JSX.Element;
  /**
   * In a component's own view, a setting's switch to expose it as a field
   * of the component, as the generated rows draw one for each setting.
   */
  readonly exposeOf?: ((prop: EditableProp) => React.ReactNode) | undefined;
}

/**
 * The Form section's start, drawn before the block's own rows there: where
 * the form comes from. None for any other block.
 */
export function formSourceSections(
  context: Pick<
    FormSectionsContext,
    "inspection" | "stored" | "writable" | "onCommit"
  > & { readonly sources: FormSources }
): PanelSection[] {
  const { inspection } = context;
  if (inspection.blockName !== FORM_BLOCK) return [];
  return [
    {
      key: FORM_SECTION,
      label: FORM_SECTION,
      holdsValue: pickedFormOf(context.stored.form) !== undefined,
      body: (
        <FormSourceControl
          nodeId={inspection.nodeId}
          stored={context.stored.form}
          sources={context.sources}
          disabled={!context.writable("form")}
          onCommit={form => context.onCommit("form", form)}
        />
      ),
    },
  ];
}

/**
 * The bodies of the Form's sections the builder draws, by section name, or
 * none for any other block. A section answered `null` is not drawn.
 */
export function formSectionBodies(
  context: FormSectionsContext
): ReadonlyMap<string, React.JSX.Element | null> | undefined {
  const { inspection, writable, onCommit } = context;
  if (inspection.blockName !== FORM_BLOCK) return undefined;
  const values = context.stored;
  // A picked form's fields, button and destination are its provider's.
  const picked = pickedFormOf(values.form) !== undefined;
  const pageRows = inspection.props.filter(prop => PAGE_PROPS.has(prop.name));
  const messageRows = inspection.props.filter(prop => prop.name === "message");
  const fieldsProp = inspection.props.find(prop => prop.name === "fields");
  const afterSendingProp = inspection.props.find(
    prop => prop.name === "afterSending"
  );
  return new Map<string, React.JSX.Element | null>([
    ...(picked ? ([[FORM_SECTION, null]] as const) : []),
    [
      FIELDS_SECTION,
      picked ? null : (
        <FormFieldsControl
          key="fields"
          id={`${inspection.nodeId}-form-fields`}
          value={values.fields}
          types={fieldTypesOf(fieldsProp)}
          limits={fieldTextLimits(fieldsProp?.schema)}
          disabled={!writable("fields")}
          onCommit={next => onCommit("fields", next)}
        />
      ),
    ],
    [
      AFTER_SENDING_SECTION,
      <React.Fragment key="after-sending">
        <AfterSendingControl
          id={`${inspection.nodeId}-after-sending`}
          props={values}
          disabled={name => !writable(name)}
          services={context.services}
          onCommit={onCommit}
          message={context.rowsOf(messageRows)}
          page={context.rowsOf(pageRows)}
        />
        {afterSendingProp === undefined
          ? null
          : context.exposeOf?.(afterSendingProp)}
      </React.Fragment>,
    ],
  ]);
}
