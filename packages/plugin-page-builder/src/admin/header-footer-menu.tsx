"use client";

/**
 * A menu with pictures, as a page's Header and Footer rows draw it: each row
 * a small picture of the part, its name in bold and a muted note saying what
 * it holds or why it is not offered, and the popover it opens from a
 * full-width trigger showing the current choice.
 *
 * Presentational: what is offered and what each says is the caller's
 * (`page-part-rows.tsx`). A select-only combobox in the ARIA sense: a button
 * that opens a list of options, moved through with the arrow keys.
 *
 * @module admin/header-footer-menu
 */
import { BuilderPopoverContent } from "@nextlyhq/builder/shell";
import { Button, CommandItem, Popover, PopoverTrigger } from "@nextlyhq/ui";
import { Check, ChevronDown } from "lucide-react";
import { useState, type JSX, type ReactNode, type RefObject } from "react";

import type { PickerOption } from "./layout-choice-view";

/** An option's picture, name and note, as the trigger and each row show it. */
function OptionFace({
  option,
  picture,
}: {
  option: PickerOption;
  picture: ReactNode;
}): JSX.Element {
  return (
    <>
      <span className="nx-pb-hf-picture" aria-hidden="true">
        {picture}
      </span>
      <span className="flex min-w-0 flex-1 flex-col text-left">
        {/* Named by slot, so a reader past the picture finds the words. */}
        <span data-slot="hf-name" className="truncate font-medium">
          {option.label}
        </span>
        {option.note === undefined ? null : (
          <span
            data-slot="hf-note"
            className="text-xs font-normal text-muted-foreground"
          >
            {option.note}
          </span>
        )}
      </span>
    </>
  );
}

/** An option's whole reason, as its tooltip and accessible description. */
function optionDescription(option: PickerOption): {
  title?: string;
  "aria-description"?: string;
} {
  return option.description === undefined
    ? {}
    : { title: option.description, "aria-description": option.description };
}

/** One option's row: its face, and a check on the current choice. */
export function OptionRow({
  option,
  current,
  picture,
  onSelect,
}: {
  option: PickerOption;
  current: boolean;
  picture: ReactNode;
  onSelect: () => void;
}): JSX.Element {
  return (
    <CommandItem
      value={option.value}
      disabled={option.disabled === true}
      {...optionDescription(option)}
      onSelect={onSelect}
      className="items-center gap-2.5 px-2 py-1.5"
    >
      <OptionFace option={option} picture={picture} />
      {current ? (
        <>
          <Check aria-hidden="true" className="size-4 shrink-0" />
          <span className="sr-only">(current)</span>
        </>
      ) : null}
    </CommandItem>
  );
}

/**
 * A menu with pictures as it opens from its field: a full-width trigger
 * showing the current choice, and the list under it, as wide as the trigger,
 * taking the focus as it opens. Shared by the page's Header and Footer rows,
 * so both read and move the same.
 */
export function PictureMenuPopover({
  open,
  onOpenChange,
  listRoot,
  trigger,
  face,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The list's root, which takes the focus as the menu opens. */
  listRoot: RefObject<HTMLDivElement | null>;
  trigger: {
    readonly id: string;
    readonly disabled: boolean;
    /** The list's id, named while it is open. */
    readonly controls?: string;
    readonly describedBy?: string;
    readonly invalid?: boolean;
  };
  /** What the trigger shows: the current choice. */
  face: ReactNode;
  children: ReactNode;
}): JSX.Element {
  // The list element the open menu shows, which the trigger names as what
  // it controls: its id is the list part's own, read once it has mounted.
  const [listbox, setListbox] = useState<string | undefined>(undefined);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          id={trigger.id}
          type="button"
          variant="outline"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? (listbox ?? trigger.controls) : undefined}
          aria-describedby={trigger.describedBy}
          aria-invalid={trigger.invalid === true ? true : undefined}
          disabled={trigger.disabled}
          className="h-auto min-h-9 w-full justify-between gap-2 px-2 py-1.5 font-normal"
        >
          <span className="flex min-w-0 flex-1 items-center gap-2.5">
            {face}
          </span>
          <ChevronDown
            aria-hidden="true"
            className="size-4 shrink-0 opacity-50"
          />
        </Button>
      </PopoverTrigger>
      <BuilderPopoverContent
        align="start"
        // As wide as the trigger, and never narrower than a name and its
        // note read comfortably. Its own token scope for the builder tokens
        // its rows and tiles read: in the editor the shell's overlay host
        // gives one too, but the same menu opens in the content editor's
        // form, where nothing does.
        className="nx-builder-tokens w-[var(--radix-popover-trigger-width)] min-w-64 p-0"
        onOpenAutoFocus={event => {
          // Into the list, so the arrow keys move through it at once: the
          // search field when there is one, else the list's own root.
          event.preventDefault();
          const root = listRoot.current;
          const input = root?.querySelector<HTMLInputElement>("[cmdk-input]");
          (input ?? root)?.focus();
          const found = root?.querySelector('[role="listbox"]')?.id;
          setListbox(found === undefined || found === "" ? undefined : found);
        }}
      >
        {children}
      </BuilderPopoverContent>
    </Popover>
  );
}
