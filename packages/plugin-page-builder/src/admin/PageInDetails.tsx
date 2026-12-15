"use client";

/**
 * The blocks field inside its own editor's Details: one line saying what the
 * page holds, with "Edit on page", which goes back to it.
 *
 * Details shows the page's fields while the page itself stays open behind
 * them, so the field's card would draw a second, smaller copy of the page
 * beside the one being edited, with a way "in" to where the author already
 * is. The line keeps the field in its place among the others, and the page's
 * header and footer choice under it, as the card does on the form.
 *
 * The sections counted are the blocks the canvas holds now, at the top level,
 * as Layers lists them: not the ones last saved, and not only the ones the
 * form's preview draws, since there is no preview here to count against.
 *
 * @module @nextlyhq/plugin-page-builder/admin/PageInDetails
 */
import { EDITOR_WORDS } from "@nextlyhq/builder/shell";
import { useDocumentDetails } from "@nextlyhq/plugin-sdk/admin";
import { Button } from "@nextlyhq/ui";
import type { JSX } from "react";
import type { Control, FieldValues } from "react-hook-form";

import { PageLayoutPicker } from "./page-layout";
import { documentNodes } from "./page-summary";

/** How many sections the page has, in words. */
function sectionsCount(count: number): string {
  if (count === 0) return "no sections yet";
  return count === 1 ? "1 section" : `${count} sections`;
}

export function PageInDetails<TFieldValues extends FieldValues>({
  value,
  control,
  readOnly,
  disabled,
}: {
  /** The page's blocks as the canvas holds them. */
  value: unknown;
  control: Control<TFieldValues>;
  /** The document is being read, so nothing here says "Edit". */
  readOnly: boolean;
  /** The form takes no change at this moment, such as while it saves. */
  disabled: boolean;
}): JSX.Element {
  const details = useDocumentDetails();
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div
        data-slot="page-in-details"
        className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3"
      >
        <p className="min-w-0 text-sm text-foreground">
          {EDITOR_WORDS.pageContent} ·{" "}
          {sectionsCount(documentNodes(value).length)}
        </p>
        {details === null || readOnly ? null : (
          <Button type="button" size="sm" onClick={() => details.show(false)}>
            {EDITOR_WORDS.editOnPage}
          </Button>
        )}
      </div>
      <PageLayoutPicker control={control} disabled={readOnly || disabled} />
    </div>
  );
}
