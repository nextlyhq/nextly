"use client";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/ui";
import { useId, type JSX } from "react";

/**
 * Radix Select forbids an empty value, so "no filter" is this word. Every
 * other value is a read's own value, none of which is it.
 */
export const ANY = "__any";

/** One choice of a filter. */
export interface FilterOption {
  value: string;
  label: string;
  /** Shown but not chosen again: a list from an address the select can't offer. */
  disabled?: boolean;
}

/** A labelled group of choices, or the ungrouped ones when it has no label. */
export interface FilterGroup {
  label?: string;
  options: FilterOption[];
}

export interface FilterSelectProps {
  /** The control's name: "Type", "Source", "Who". */
  label: string;
  value: string;
  groups: FilterGroup[];
  onValueChange: (value: string) => void;
  /** Draw the name above the control, as the phone's sheet does. */
  showLabel?: boolean;
}

/**
 * One filter: a select from the admin's own kit, named for assistive
 * technology, and marked with a thicker border while it narrows the list, so
 * a chosen filter is not told by colour alone.
 */
export function FilterSelect({
  label,
  value,
  groups,
  onValueChange,
  showLabel = false,
}: FilterSelectProps): JSX.Element {
  const id = useId();
  const chosen = value !== ANY;
  const trigger = (
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger
        size="sm"
        id={id}
        aria-label={showLabel ? undefined : label}
        data-chosen={chosen ? "true" : undefined}
        className={`min-w-0 bg-card text-[13px] ${
          chosen
            ? "border-primary shadow-[inset_0_0_0_1px_var(--nx-primary)]"
            : "border-control-border"
        }`}
      >
        {/* One line, cut short, so a long choice never grows the control. */}
        <span className="min-w-0 truncate">
          <SelectValue />
        </span>
      </SelectTrigger>
      <SelectContent>
        {groups.map((group, index) =>
          group.label ? (
            <SelectGroup key={group.label}>
              <SelectLabel>{group.label}</SelectLabel>
              {group.options.map(option => (
                <SelectItem
                  key={option.value}
                  value={option.value}
                  disabled={option.disabled}
                >
                  {option.label}
                </SelectItem>
              ))}
            </SelectGroup>
          ) : (
            group.options.map(option => (
              <SelectItem
                key={`${index}-${option.value}`}
                value={option.value}
                disabled={option.disabled}
              >
                {option.label}
              </SelectItem>
            ))
          )
        )}
      </SelectContent>
    </Select>
  );
  if (!showLabel) return trigger;
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      {trigger}
    </div>
  );
}
