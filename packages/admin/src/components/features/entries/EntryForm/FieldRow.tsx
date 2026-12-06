import type { FieldConfig } from "nextly/config";
import { Children } from "react";
import type React from "react";

// fallow-ignore-next-line circular-dependency
import { FieldRenderer } from "@admin/components/features/entries/fields/FieldRenderer";
import {
  fieldWeight,
  computeGridColumns,
} from "@admin/lib/forms/pack-fields-into-rows";

export { fieldWeight };

export interface FieldRowProps {
  /** Fields packed onto this row by `packFieldsIntoRows()`. */
  fields: FieldConfig[];
  /** Whether all fields should be disabled */
  disabled?: boolean;
  /** Whether all fields should be read-only */
  readOnly?: boolean;
  /** Base path for nested fields (e.g. from group parent) */
  basePath?: string;
  /** Form mode; write-only fields (password) adjust their affordances */
  mode?: "create" | "edit";
}

/**
 * Renders one row of width-packed fields. Uses CSS grid with proportional
 * tracks (e.g. two 50% fields → `grid-template-columns: 50fr 50fr`, three
 * 33% fields → `33fr 33fr 33fr`, mixed 50%+30% → `50fr 30fr`). Gap-aware
 * via `gap-6`; tracks shrink to accommodate the gap, so widths and gap
 * compose without overflow.
 *
 * The descendant selector `[&>*]:!w-full` forces each grid item's child
 * (FieldWrapper) to span its track. FieldWrapper's `w-1/2` etc. classes
 * are correct for the legacy single-column path but would otherwise
 * shrink the field to half its track inside this grid.
 *
 * The sibling `[&>*]:min-w-0` zeroes each item's automatic minimum: a bare
 * `Nfr` track is `minmax(auto, Nfr)`, and that `auto` honors an item's
 * min-content — which a Code field can make as wide as its longest
 * unwrapped line (CodeMirror draws its document with `white-space: pre`),
 * growing the track past the form panel and painting the code outside the
 * field's border. With the minimum zeroed, the track keeps its proportional
 * width and the long line scrolls inside CodeMirror's own scroller.
 *
 * A row whose fields all draw nothing, hidden (`admin.hidden`) or with a
 * condition that does not hold, is left empty, and `empty:hidden` takes it
 * out of the layout: the form's `space-y-6` would otherwise give it a gap of
 * its own, so a run of such rows at the top of a form opened a blank band
 * above its first field.
 */
export function FieldRow({
  fields,
  disabled,
  readOnly,
  basePath,
  mode,
}: FieldRowProps): React.ReactElement {
  return (
    <FieldRowGrid weights={fields.map(fieldWeight)}>
      {fields.map((field, i) => (
        <FieldRenderer
          key={getFieldKey(field, i)}
          field={field}
          basePath={basePath}
          disabled={disabled}
          readOnly={readOnly}
          mode={mode}
        />
      ))}
    </FieldRowGrid>
  );
}

/**
 * One row of a form's fields, laid out once for every place a form is drawn:
 * the entry editor, a group, a component and each repeating row.
 *
 * Each field is drawn in a column of its own, as wide as the field's share of
 * the row. The column overrides the field's own width setting to fill it, so
 * a 50% field is half the row it sits in at any depth, never half of its half;
 * and a column whose field draws nothing (hidden, or its condition unmet)
 * still holds its place, so the fields after it keep their widths. A row with
 * nothing drawn in it takes no room.
 *
 * While the form itself (`ENTRY_FORM_CONTAINER`, the entry form's root) is
 * narrower than 640 px, every field is full width, one under another; nested
 * rows follow the form's width, not their own. A form drawn inside an element
 * marked `ALWAYS_AT_WIDTHS` keeps its fields at their widths however narrow it
 * is: the Schema Builder's preview column, which shows editors' widths side
 * by side in its 360 px.
 */
export function FieldRowGrid({
  weights,
  children,
}: {
  /** Each field's share of the row, in order (`fieldWeight`), one per child. */
  weights: number[];
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      data-slot="field-row-columns"
      className="grid grid-cols-1 items-start gap-6 [&:not(:has(>[data-slot=field-row-column]:not(:empty)))]:hidden @min-[640px]/entry-form:[grid-template-columns:var(--field-row-columns)] [[data-form-widths=always]_&]:[grid-template-columns:var(--field-row-columns)]"
      style={
        {
          "--field-row-columns": computeGridColumns(weights),
        } as React.CSSProperties
      }
    >
      {Children.map(children, child => (
        <div
          data-slot="field-row-column"
          // An empty column holds its place while fields sit side by side,
          // and takes no room, nor a gap, once they stack.
          className="min-w-0 empty:hidden @min-[640px]/entry-form:empty:block [[data-form-widths=always]_&]:empty:block [&>*]:!w-full"
        >
          {child}
        </div>
      ))}
    </div>
  );
}

/**
 * The attribute that keeps a form drawn inside it at its fields' widths
 * whatever its own width: `{...ALWAYS_AT_WIDTHS}` on the element.
 */
export const ALWAYS_AT_WIDTHS = { "data-form-widths": "always" } as const;

/**
 * The class that makes an element the entry form's container: the space the
 * form is drawn in, whose width decides whether its rows stack.
 */
export const ENTRY_FORM_CONTAINER = "@container/entry-form";

function getFieldKey(field: FieldConfig, index: number): string {
  if ("name" in field && field.name) return field.name;
  return `${field.type}-${index}`;
}
