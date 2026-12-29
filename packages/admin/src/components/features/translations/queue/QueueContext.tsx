"use client";

/**
 * The column beside a queue item: what helps a translator write the text, as
 * the queue is designed. Its places are the glossary's terms, the
 * language's style, the field's note and the texts translated before.
 *
 * Only the field's note exists today. Each other place is kept here, by name,
 * and draws nothing until what fills it is built, so it takes no space and
 * moves nothing when it arrives. The column itself is drawn only where one of
 * its places has something to show: an empty column would take the width the
 * text being written needs.
 *
 * "Suggest all missing", with its estimate, is the bar's place of the same
 * kind, kept here beside the others.
 *
 * @module components/features/translations/queue/QueueContext
 */

import { useId, type JSX } from "react";

import type { TranslationLanguage } from "@admin/components/features/translations/page/TranslationFieldRow";

/** The glossary's terms for the text: none until glossaries exist. */
export function GlossaryPlace(): JSX.Element | null {
  return null;
}

/** The style the language is written in: none until styles exist. */
export function StylePlace(_props: {
  language: TranslationLanguage;
}): JSX.Element | null {
  return null;
}

/** Texts like this one translated before: none until that memory exists. */
export function TranslatedBeforePlace(): JSX.Element | null {
  return null;
}

/** The bar's "Suggest all missing", with its estimate: none until suggestions exist. */
export function SuggestAllPlace(): JSX.Element | null {
  return null;
}

/** A place's heading, in the column's small capitals. */
function PlaceHeading({
  id,
  children,
}: {
  id: string;
  children: string;
}): JSX.Element {
  return (
    <h3
      id={id}
      className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
    >
      {children}
    </h3>
  );
}

/** The note the field's schema gives it, or nothing where it gives none. */
function FieldNote({ note }: { note: string | undefined }): JSX.Element | null {
  const headingId = useId();
  if (note === undefined) return null;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <PlaceHeading id={headingId}>Field note</PlaceHeading>
      <p className="text-sm">{note}</p>
    </section>
  );
}

interface QueueContextProps {
  /** The field's note, from its schema; undefined where it has none. */
  note: string | undefined;
  /** The language being written, which the style is kept for. */
  language: TranslationLanguage;
}

/** The column beside the item, or nothing where none of its places has anything. */
export function QueueContext({
  note,
  language,
}: QueueContextProps): JSX.Element | null {
  // Only the note can be shown today; a place built later says here whether
  // it has something too.
  if (note === undefined) return null;
  return (
    <aside
      aria-label="About this field"
      className="flex flex-col gap-4 @3xl/item:w-64 @3xl/item:shrink-0 @3xl/item:border-l @3xl/item:border-border @3xl/item:pl-4"
    >
      <GlossaryPlace />
      <StylePlace language={language} />
      <FieldNote note={note} />
      <TranslatedBeforePlace />
    </aside>
  );
}
