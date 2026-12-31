"use client";

/**
 * The review of one out-of-date field: what its source was and is, read once
 * it is asked for, and keeping the translation as it is.
 *
 * @module components/features/translations/review/useSourceReview
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

import { toast } from "@admin/components/ui";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import {
  fetchSourceChange,
  keepTranslation,
  type SourceChange,
  type TranslatedFieldRef,
} from "@admin/services/sourceReviewApi";

export interface SourceReviewInput extends TranslatedFieldRef {
  /** The field's label, for what is said of it. */
  fieldLabel: string;
  /** Whether the review is open: nothing is read before. */
  open: boolean;
  /** The translation was kept: the page reads the document again. */
  onKept: () => Promise<unknown>;
}

export interface SourceReview {
  change: SourceChange | undefined;
  error: Error | null;
  /** When the read in `change` landed; it moves on every read again. */
  landedAt: number;
  retry: () => void;
  /** Absent where the server named nothing to keep against. */
  keep: (() => void) | undefined;
  isKeeping: boolean;
}

/** What to keep against, where the read named both. */
function shownIn(change: SourceChange | undefined) {
  const { valueFingerprint, sourceFingerprint } = change ?? {};
  return valueFingerprint === undefined || sourceFingerprint === undefined
    ? undefined
    : { valueFingerprint, sourceFingerprint };
}

export function useSourceReview({
  document,
  locale,
  field,
  fieldLabel,
  open,
  onKept,
}: SourceReviewInput): SourceReview {
  const queryClient = useQueryClient();
  const id = document.kind === "collection" ? document.id : "";
  const queryKey = useMemo(
    () => [
      "translation-source-change",
      document.kind,
      document.slug,
      id,
      locale,
      field,
    ],
    [document.kind, document.slug, id, locale, field]
  );
  const read = useQuery({
    queryKey,
    queryFn: () => fetchSourceChange({ document, locale, field }),
    enabled: open,
    // Read again each time it is opened: a source changes while a page is open.
    staleTime: 0,
    gcTime: 0,
  });
  // Closed, what was read is let go: the query stays mounted, so opening again
  // would show it, and offer to keep against it, until the new read lands.
  useEffect(() => {
    if (!open) {
      void queryClient.resetQueries({ queryKey, exact: true });
    }
  }, [open, queryClient, queryKey]);
  // A failed read again says so, rather than showing what was read before.
  const change = read.isError ? undefined : read.data;
  const shown = shownIn(change);
  const keeping = useMutation({
    mutationFn: async (kept: NonNullable<typeof shown>) => {
      await keepTranslation({ document, locale, field }, kept);
    },
    onSuccess: async () => {
      toast.success(`${fieldLabel} kept as it is.`);
      await onKept();
    },
    onError: async error => {
      toast.error(apiErrorMessage(error, `${fieldLabel} couldn't be kept.`));
      // What it was refused over has moved: shown as it is now. Keeping waits
      // for that read, so nothing is offered against what was refused.
      await read.refetch();
    },
  });
  return {
    change,
    error: read.error,
    landedAt: read.dataUpdatedAt,
    retry: () => void read.refetch(),
    keep: shown === undefined ? undefined : () => keeping.mutate(shown),
    isKeeping: keeping.isPending,
  };
}
