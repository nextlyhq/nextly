/**
 * A colour the rich-text toolbar applies: the browser's own colour input,
 * named for what it colours, drawn as the toolbar's icon over a swatch of the
 * colour in use.
 *
 * The input is the one control here. It used to sit inside a button, hidden
 * from assistive technology, with the button opening it: one control nested
 * in another, which a screen reader cannot reach as two and an audit reports.
 * Laid over the icon and the swatch, which are drawing only, the input takes
 * the pointer and the keyboard itself, and its name is its tooltip's text.
 *
 * @module components/entries/fields/special/RichTextToolbar/ColourSwatch
 */
import { Tooltip, TooltipContent, TooltipTrigger } from "@nextlyhq/ui";
import type { JSX, ReactNode } from "react";

import { cn } from "@admin/lib/utils";

export interface ColourSwatchProps {
  /** What it colours, said as its name and its tooltip. */
  label: string;
  /** The toolbar's icon for it, drawn under the input. */
  icon: ReactNode;
  /** The colour in use, as the swatch shows it and the input holds it. */
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** Extra classes for the swatch, as a border a light colour needs. */
  swatchClassName?: string;
}

export function ColourSwatch({
  label,
  icon,
  value,
  onChange,
  disabled = false,
  swatchClassName,
}: ColourSwatchProps): JSX.Element {
  return (
    <span
      className={cn(
        "relative inline-flex h-8 w-8 items-center justify-center rounded-md hover:bg-accent focus-within:ring-2 focus-within:ring-ring",
        disabled && "pointer-events-none opacity-50"
      )}
    >
      <span aria-hidden="true" className="pointer-events-none">
        {icon}
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute bottom-1 left-1.5 right-1.5 h-1 rounded-sm",
          swatchClassName
        )}
        style={{ backgroundColor: value }}
      />
      <Tooltip>
        <TooltipTrigger asChild>
          <input
            type="color"
            aria-label={label}
            value={value}
            disabled={disabled}
            onChange={event => onChange(event.target.value)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
    </span>
  );
}
