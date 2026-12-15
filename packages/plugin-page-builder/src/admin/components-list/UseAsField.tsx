"use client";

/**
 * A component's "Use as" control: Anywhere, Header or Footer, each a choice
 * in its menu.
 *
 * The admin's own select offers only a field's declared options, and draws an
 * empty value as a placeholder, so "Anywhere" (stored empty) could be seen
 * but never chosen again once a component was set to Header. Here Anywhere is
 * the menu's first choice, and choosing it stores the empty value a
 * component always had for it. The stored values never change: `header`,
 * `footer`, and empty for Anywhere (a never-set component reads the same).
 *
 * The admin draws the field's label, description and error around it, as it
 * does around every plugin field editor; the label also names the menu.
 *
 * @module admin/components-list/UseAsField
 */
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/ui";
import type { JSX } from "react";
import {
  useController,
  type Control,
  type FieldValues,
  type Path,
} from "react-hook-form";

import { layoutAreaOptions } from "../../collections/areas";

/** What an empty "Use as" is called, and chosen by. */
const ANYWHERE_LABEL = "Anywhere";

/**
 * Anywhere's value in the menu, which the stored empty value is drawn as and
 * written back from. Not a value the field stores: the menu cannot hold an
 * empty one, and no area is named this.
 */
const ANYWHERE_CHOICE = "anywhere";

/**
 * What {@link UseAsField} receives, as a plugin field editor. Exported so an
 * app's generated component map, which holds the registered control, can
 * name its props.
 *
 * @experimental New public surface: its shape may change before it is marked
 * stable.
 */
export interface UseAsFieldProps<
  TFieldValues extends FieldValues = FieldValues,
> {
  /** Field path this control reads and writes: the stored "Use as". */
  name: Path<TFieldValues>;
  /** React Hook Form control the entry form owns. */
  control: Control<TFieldValues>;
  /** The field's declaration, as the admin passes it to a plugin field editor. */
  field?: { label?: unknown };
  /** The document is being read, not edited. */
  readOnly?: boolean;
  /** The field is unavailable: no permission, or a form mid-submit. */
  disabled?: boolean;
}

/** The menu's choice for a stored value: an area's own, else Anywhere. */
function choiceOf(stored: unknown): string {
  return layoutAreaOptions().some(option => option.value === stored)
    ? (stored as string)
    : ANYWHERE_CHOICE;
}

export function UseAsField<TFieldValues extends FieldValues = FieldValues>({
  name,
  control,
  field: declaration,
  readOnly = false,
  disabled = false,
}: UseAsFieldProps<TFieldValues>): JSX.Element {
  const { field, fieldState } = useController({ name, control });
  const label =
    typeof declaration?.label === "string" ? declaration.label : "Use as";
  return (
    <Select
      value={choiceOf(field.value)}
      onValueChange={choice =>
        field.onChange(choice === ANYWHERE_CHOICE ? "" : choice)
      }
      disabled={readOnly || disabled}
    >
      <SelectTrigger
        ref={field.ref}
        aria-label={label}
        aria-invalid={fieldState.invalid || undefined}
        onBlur={field.onBlur}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ANYWHERE_CHOICE}>{ANYWHERE_LABEL}</SelectItem>
        {layoutAreaOptions().map(option => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
