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
 * takes a second line instead of being cut. The set mark always follows the
 * label's words in the document, so the label is read as its name first;
 * the look may draw it before them, as a Style row does for a value set
 * here (`field-rows.css`).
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
  extends Omit<React.ComponentPropsWithRef<"div">, "children"> {
  /**
   * Beside its control (short settings) or above it (wide values). Where
   * none is named, beside, or above in a cell of {@link SideBySideRow} or
   * {@link SideBySideCells}.
   */
  readonly type?: FieldRowType | undefined;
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
  /**
   * Attributes of the label element itself, for a label that does more than
   * name its control: a Style row's label drags its number, or moves focus
   * to a group's tab stop, and names nothing while its field is read-only.
   * Given these, the label is drawn as a `<label>` even without `htmlFor`,
   * so it keeps the label's look and the cursor its attributes set.
   */
  readonly labelProps?: FieldRowLabelProps | undefined;
  /**
   * What reads under the row after its end slot: a way to the place a value
   * comes from, a shared style's line, a refusal. After the end slot in the
   * document's order, so the keyboard reaches the row's reset, on the
   * control's line, before anything drawn under it.
   */
  readonly after?: React.ReactNode;
  /** The control, and anything under it that describes the same value. */
  readonly children?: React.ReactNode;
}

/** The label element's own attributes, data attributes included. */
export type FieldRowLabelProps = Omit<
  React.LabelHTMLAttributes<HTMLLabelElement>,
  "children" | "htmlFor" | "id"
> & { readonly [data: `data-${string}`]: string | undefined };

/**
 * The type a row takes where it names none: beside, except in a cell of
 * related values side by side, which is labelled above.
 */
const UnnamedRowType = React.createContext<FieldRowType>("beside");

/**
 * One setting's row: its label, its control, its help line and its end
 * slot, in one of the panel's row types.
 */
export function FieldRow({
  type,
  label,
  htmlFor,
  labelId,
  mark,
  hint,
  hintId,
  end,
  labelProps,
  after,
  className,
  children,
  ...rest
}: FieldRowProps): React.JSX.Element {
  const unnamed = React.useContext(UnnamedRowType);
  const row = (
    <div
      {...rest}
      className={
        className === undefined
          ? "nx-inspector__field"
          : `nx-inspector__field ${className}`
      }
      data-row={type ?? unnamed}
      // A cell of values side by side: its end slot on its label's line.
      data-cell={unnamed === "above" ? "" : undefined}
    >
      <RowLabel
        label={label}
        htmlFor={htmlFor}
        labelId={labelId}
        mark={mark}
        labelProps={labelProps}
      />
      {children}
      <HelpLine hint={hint} hintId={hintId} />
      <EndSlot end={end} />
      {after}
    </div>
  );
  // A row drawn inside a cell's control is no cell itself.
  return unnamed === "beside" ? (
    row
  ) : (
    <UnnamedRowType.Provider value="beside">{row}</UnnamedRowType.Provider>
  );
}

/**
 * A row's label: a `<label>` where it names a control or carries attributes
 * of its own, else the row's name in plain text, a group of controls being
 * labelled by its id. The set mark follows its words.
 */
function RowLabel({
  label,
  htmlFor,
  labelId,
  mark,
  labelProps,
}: Pick<
  FieldRowProps,
  "label" | "htmlFor" | "labelId" | "mark" | "labelProps"
>): React.JSX.Element {
  if (htmlFor === undefined && labelProps === undefined) {
    return (
      <p className="nx-inspector__field-name" id={labelId}>
        {label}
        {mark}
      </p>
    );
  }
  return (
    <Label {...labelProps} htmlFor={htmlFor} id={labelId}>
      {label}
      {mark}
    </Label>
  );
}

/** A row's help line, under its control; nothing without words. */
function HelpLine({
  hint,
  hintId,
}: Pick<FieldRowProps, "hint" | "hintId">): React.JSX.Element | null {
  if (hint === undefined || hint === null || hint === "") return null;
  return (
    <p className="nx-inspector__note" id={hintId}>
      {hint}
    </p>
  );
}

/** A row's end slot, holding its reset; nothing while it holds nothing. */
function EndSlot({
  end,
}: Pick<FieldRowProps, "end">): React.JSX.Element | null {
  if (end === undefined || end === null) return null;
  return <span className="nx-inspector__field-end">{end}</span>;
}

/**
 * Rows inside are cells of related values side by side, each labelled above
 * its control where it names no type: for a pair whose cells are laid out
 * side by side by the rows around them rather than by {@link SideBySideRow}
 * (a minimum and a maximum, each a setting of its own).
 */
export function SideBySideCells({
  children,
}: {
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <UnnamedRowType.Provider value="above">{children}</UnnamedRowType.Provider>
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
      <SideBySideCells>{children}</SideBySideCells>
    </div>
  );
}
