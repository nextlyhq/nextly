"use client";

/**
 * The Saved sections admin form's size control: the sizes the save dialog
 * offers, by the same names and lines, as radio buttons with each line
 * readable before the choice, the way the dialog draws them.
 *
 * The stored values never change and are never shown as names. A row
 * already holding a size no longer offered (a page) is shown it as its
 * current choice, "A whole page", so it opens as it is and saves unchanged;
 * once another size is chosen it is offered no more (`sizesShownFor`).
 *
 * @module admin/saved-section-size-field
 */
import { Label, RadioGroup, RadioGroupItem } from "@nextlyhq/ui";
import { useId, type JSX } from "react";
import {
  useController,
  type Control,
  type FieldValues,
  type Path,
} from "react-hook-form";

import { SAVED_SECTION_SIZES, sizesShownFor } from "../saved-section-sizes";

export interface SavedSectionSizeFieldProps<
  TFieldValues extends FieldValues = FieldValues,
> {
  /** Field path this control reads and writes: the stored size. */
  name: Path<TFieldValues>;
  /** React Hook Form control the entry form owns. */
  control: Control<TFieldValues>;
  /** The document is being read, not edited. */
  readOnly?: boolean;
  /** The field is unavailable: no permission, or a form mid-submit. */
  disabled?: boolean;
}

export function SavedSectionSizeField<TFieldValues extends FieldValues>({
  name,
  control,
  readOnly = false,
  disabled = false,
}: SavedSectionSizeFieldProps<TFieldValues>): JSX.Element {
  const size = useController({ control, name });
  const id = useId();
  const current: unknown = size.field.value;
  return (
    <RadioGroup
      value={typeof current === "string" ? current : ""}
      name={size.field.name}
      disabled={readOnly || disabled}
      onValueChange={value => size.field.onChange(value)}
      className="grid gap-2"
    >
      {sizesShownFor(current).map(value => {
        const itemId = `${id}-${value}`;
        return (
          <div
            key={value}
            className="grid grid-cols-[auto_1fr] items-start gap-2"
          >
            <RadioGroupItem
              value={value}
              id={itemId}
              aria-describedby={`${itemId}-hint`}
              className="mt-1"
            />
            <div className="grid gap-0.5">
              <Label htmlFor={itemId}>{SAVED_SECTION_SIZES[value].label}</Label>
              <p
                id={`${itemId}-hint`}
                className="m-0 text-xs text-muted-foreground"
              >
                {SAVED_SECTION_SIZES[value].hint}
              </p>
            </div>
          </div>
        );
      })}
    </RadioGroup>
  );
}
