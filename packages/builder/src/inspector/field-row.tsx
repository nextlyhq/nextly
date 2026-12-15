"use client";

/**
 * The block panel's rows. Every setting is drawn in one of three row types:
 *
 * - **Beside** (`type="beside"`, the default): the label in the panel's one
 *   label column, the control beside it. For short settings: a choice, a
 *   switch, a number, a word.
 * - **Above** (`type="above"`): the label on a line of its own and the
 *   control the row's width under it. For wide values: long text, links,
 *   media, lists, code and conditions.
 * - **Side by side** ({@link SideBySideRow}): related values next to each
 *   other, each labelled above its own control (width and height, minimum
 *   and maximum, the four position offsets).
 *
 * All three share one label style, one help line under the control, one
 * place for the set mark (after the label's words) and one slot at the row's
 * end, for its reset or its "Connect to a field" button. The slot is kept
 * whether or not the row fills it, so every control in a group ends at one
 * edge. A row keeps its type at every width the panel takes: a label never
 * moves above its control because the panel is narrow, and a long label
 * takes a second line instead of being cut.
 *
 * The layout is the stylesheet's (`inspector-fields.css`, keyed on
 * `data-row`); these parts only say which type a row is and put its pieces
 * in the order the layout reads them.
 *
 * @module field-row
 */

import { Label } from "@nextlyhq/ui";
import * as React from "react";

/** Where a row's label sits: beside its control, or above it. */
export type FieldRowType = "beside" | "above";

interface FieldRowProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "children"> {
  /** Beside its control (short settings) or above it (wide values). */
  readonly type?: FieldRowType;
  /** The label's words. */
  readonly label: React.ReactNode;
  /**
   * The control the label names. Without one, the label is the row's name,
   * which a group of controls (a row of choices, a media picker) is
   * labelled by through `labelId`.
   */
  readonly htmlFor?: string | undefined;
  /** The label's own id, for a control or group named by it. */
  readonly labelId?: string | undefined;
  /** The set mark, drawn after the label's words. */
  readonly mark?: React.ReactNode;
  /** The help line, under the control; nothing is drawn without it. */
  readonly hint?: React.ReactNode;
  /** The help line's id, for the control's `aria-describedby`. */
  readonly hintId?: string | undefined;
  /** What sits in the row's end slot: its reset, or nothing. */
  readonly end?: React.ReactNode;
  /** The control, and anything under it that describes the same value. */
  readonly children?: React.ReactNode;
}

/**
 * One setting's row: its label, its control, its help line and its end
 * slot, in one of the panel's row types.
 */
export function FieldRow({
  type = "beside",
  label,
  htmlFor,
  labelId,
  mark,
  hint,
  hintId,
  end,
  className,
  children,
  ...rest
}: FieldRowProps): React.JSX.Element {
  return (
    <div
      {...rest}
      className={
        className === undefined
          ? "nx-inspector__field"
          : `nx-inspector__field ${className}`
      }
      data-row={type}
    >
      {htmlFor === undefined ? (
        <p className="nx-inspector__field-name" id={labelId}>
          {label}
          {mark}
        </p>
      ) : (
        <Label htmlFor={htmlFor} id={labelId}>
          {label}
          {mark}
        </Label>
      )}
      {children}
      {hint === undefined || hint === null || hint === "" ? null : (
        <p className="nx-inspector__note" id={hintId}>
          {hint}
        </p>
      )}
      {end === undefined || end === null ? null : (
        <span className="nx-inspector__field-end">{end}</span>
      )}
    </div>
  );
}

/**
 * Related values side by side, each a row labelled above its control: two
 * to a line, or four where the panel has the room for four whole fields
 * (`wide`), wrapping two by two where it hasn't.
 */
export function SideBySideRow({
  className,
  children,
  ...rest
}: React.HTMLAttributes<HTMLDivElement>): React.JSX.Element {
  return (
    <div
      {...rest}
      className={
        className === undefined ? "nx-field-pair" : `nx-field-pair ${className}`
      }
      data-row="pair"
    >
      {children}
    </div>
  );
}
