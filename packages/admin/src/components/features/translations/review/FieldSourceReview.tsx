"use client";

/**
 * The review of an out-of-date field, where the field is translated: closed
 * until it is asked for, then what changed in the source, the translation as
 * it stands, and what can be done about it.
 *
 * It shows the stored translation, so once the translator has changed the
 * field there is nothing to keep: the save says what the text is now.
 *
 * @module components/features/translations/review/FieldSourceReview
 */

import { useEffect, useId, useRef, useState, type JSX } from "react";
import { get, useFormContext, useFormState, useWatch } from "react-hook-form";

import { ChevronDown, ChevronRight } from "@admin/components/icons";
import { Button } from "@admin/components/ui";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import type { TranslatedDocument } from "@admin/lib/navigation/translation-address";
import type { SourceChange } from "@admin/services/sourceReviewApi";

import { fieldText } from "./field-text";
import {
  OutOfDateReview,
  type OutOfDateReviewProps,
  type ReviewLanguage,
} from "./OutOfDateReview";
import { useSourceReview, type SourceReview } from "./useSourceReview";

export interface FieldSourceReviewProps {
  document: TranslatedDocument;
  /** The field, by its name in the form and by its label, and its kind. */
  field: { name: string; label: string; field?: { type: string } };
  /**
   * The path the text's record is kept by, where it isn't the field's name: a
   * text inside a container is reviewed by it (`slides#<row id>.caption`).
   */
  recordPath?: string;
  /** The language being written. */
  target: ReviewLanguage;
  /** Any of the site's languages, or one no longer among them by its code. */
  languageOf: (code: string) => ReviewLanguage;
  /**
   * Where the translation came from, as the page has it recorded. The review's
   * own read names the record of the text it shows, a held draft's among them,
   * and is said in its place where it names one.
   */
  origin: string | undefined;
  /** Whether a suggestion is held for the field; absent where it isn't known. */
  suggested?: boolean;
  /** Whether the reader may only look at this field. */
  readOnly: boolean;
  /** The page is storing the language: nothing else is. */
  isSaving: boolean;
  /** Takes the keyboard to the field's control. */
  focusField: () => void;
  /** Reads the document again. */
  reload: () => Promise<unknown>;
  /**
   * The translation was kept. Told once the document has been read again, to
   * a page that then moves on from the field, as the queue does after a save.
   */
  onKept?: () => void | Promise<unknown>;
}

/** Why there are no two versions to set side by side; undefined where there are. */
function nothingToCompare(change: SourceChange): string | undefined {
  if (change.sourceLocale === undefined) {
    return "This was written in its own language, so it has no source to compare with.";
  }
  if (!change.available && change.reason === "source-language-removed") {
    return `This was translated from a language the site no longer has (${change.sourceLocale}).`;
  }
  return undefined;
}

/**
 * Where the translation shown came from: the read's, of the text it shows;
 * the page's only where an older server names none. `null` is a text with no
 * record.
 */
function originShown(
  change: SourceChange,
  onPage: string | undefined
): string | undefined {
  if (change.origin === undefined) return onPage;
  return change.origin ?? undefined;
}

/** What the review says while there is nothing to compare yet. */
function ReviewState({ review }: { review: SourceReview }): JSX.Element {
  if (review.error !== null) {
    return (
      <div role="alert" className="flex flex-col items-start gap-2">
        <p className="text-sm text-destructive">
          {apiErrorMessage(review.error, "What changed couldn't be loaded.")}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={review.retry}
        >
          Try again
        </Button>
      </div>
    );
  }
  return (
    <p role="status" className="text-sm text-muted-foreground">
      Loading what changed…
    </p>
  );
}

/**
 * Whether the translation shown has moved since the read landed: the read
 * fingerprints the translation as it stood when it landed, so where the
 * form's stored value moves under an open review (another editor's save
 * reaching the page), keeping waits for a read that names what is shown now.
 * A person's own typing moves the value, not the stored one.
 */
function useMovedSinceRead(review: SourceReview, stored: unknown): boolean {
  const readAt = useRef<{ at: unknown; landedAt: number } | undefined>(
    undefined
  );
  const [moved, setMoved] = useState(false);
  useEffect(() => {
    if (review.change === undefined) return;
    if (readAt.current?.landedAt !== review.landedAt) {
      // A read landed: it names the stored value as it stands now.
      readAt.current = { at: stored, landedAt: review.landedAt };
      setMoved(false);
      return;
    }
    if (readAt.current.at !== stored) {
      // What is shown moved since the read: re-read, so keeping names it.
      readAt.current = { ...readAt.current, at: stored };
      setMoved(true);
      review.retry();
    }
  }, [review, stored]);
  return moved;
}

/** The versions side by side, with what can be done about them. */
function Comparison({
  change,
  review,
  shown,
}: {
  change: SourceChange & { sourceLocale: string };
  review: SourceReview;
  shown: FieldSourceReviewProps;
}): JSX.Element {
  const { name, label } = shown.field;
  // Read as a document only where the field is rich text.
  const type = shown.field.field?.type;
  const { control, getFieldState } = useFormContext();
  const formState = useFormState({ control, name, exact: true });
  const value: unknown = useWatch({ control, name });
  const changed = getFieldState(name, formState).isDirty;
  // Stored, whatever is being typed over it: read through the field's path,
  // as the form keeps a container's values nested.
  const stored: unknown = get(formState.defaultValues, name);
  const moved = useMovedSinceRead(review, stored);
  return (
    <>
      <OutOfDateReview
        fieldLabel={label}
        source={sourceSides(change, type, shown)}
        translation={{
          language: shown.target,
          text: fieldText(changed ? stored : value, type),
          origin: originShown(change, shown.origin),
        }}
        onKeepCurrent={review.keep}
        onEdit={shown.focusField}
        readOnly={shown.readOnly || changed}
        busy={review.isKeeping || shown.isSaving || moved}
        {...(shown.suggested === undefined
          ? {}
          : { suggested: shown.suggested })}
      />
      <ChangedNote show={changed && !shown.readOnly} />
    </>
  );
}

/** The source as it was and as it is now, in its language's words. */
function sourceSides(
  change: SourceChange & { sourceLocale: string },
  type: string | undefined,
  shown: FieldSourceReviewProps
): OutOfDateReviewProps["source"] {
  return {
    language: shown.languageOf(change.sourceLocale),
    before: change.available ? fieldText(change.before, type) : null,
    after: fieldText(change.after, type),
  };
}

/** What saving does, said to a person whose translation the panel holds back. */
function ChangedNote({ show }: { show: boolean }): JSX.Element | null {
  if (!show) return null;
  return (
    <p className="mt-3 text-xs text-muted-foreground">
      You&apos;ve changed this translation. Saving it marks it up to date.
    </p>
  );
}

export function FieldSourceReview(props: FieldSourceReviewProps): JSX.Element {
  const { document, field, target, focusField, reload } = props;
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const review = useSourceReview({
    document,
    locale: target.code,
    field: props.recordPath ?? field.name,
    fieldLabel: field.label,
    open,
    onKept: async () => {
      // The review goes with the mark: the keyboard is left on the field.
      focusField();
      try {
        await reload();
      } finally {
        // The translation was kept whatever the read did, so that is told.
        await props.onKept?.();
      }
    },
  });
  const { change } = review;
  const unsaid = change === undefined ? undefined : nothingToCompare(change);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="mt-2" data-slot="translation-review">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="-ml-2"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`What changed: ${field.label}`}
        onClick={() => setOpen(!open)}
      >
        <Chevron className="h-4 w-4" aria-hidden />
        What changed
      </Button>
      <div
        id={panelId}
        hidden={!open}
        className="mt-2 rounded-md border border-border bg-muted/30 p-4"
      >
        {!open ? null : change === undefined ? (
          <ReviewState review={review} />
        ) : unsaid !== undefined || change.sourceLocale === undefined ? (
          <p className="text-sm text-muted-foreground">{unsaid}</p>
        ) : (
          <Comparison
            change={{ ...change, sourceLocale: change.sourceLocale }}
            review={review}
            shown={props}
          />
        )}
      </div>
    </div>
  );
}
