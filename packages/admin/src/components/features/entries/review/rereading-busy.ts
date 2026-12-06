/**
 * How a workflow step (or Publish) is drawn while the review state is read again
 * (`isReviewRereading`): said unavailable and busy, still focusable (never `disabled`, which
 * would drop the focus of a person about to press it), faded as a disabled control is and with
 * the waiting cursor, and nothing added or taken away, so neither the control nor its row moves
 * as the read lands. One drawing for the header, the Review section and "Ready to publish?".
 *
 * @module components/features/entries/review/rereading-busy
 */

/** The look of a control waiting on the re-read. */
export const REREADING_LOOK = "cursor-wait opacity-50";

/** The attributes of a control waiting on the re-read; none otherwise. */
export function rereadingAttributes(busy: boolean): {
  "aria-disabled"?: true;
  "aria-busy"?: true;
} {
  return busy ? { "aria-disabled": true, "aria-busy": true } : {};
}

/** The attributes and look together, for a control that draws no classes of its own. */
export function rereadingProps(
  busy: boolean
): ReturnType<typeof rereadingAttributes> & { className?: string } {
  return busy
    ? { ...rereadingAttributes(true), className: REREADING_LOOK }
    : {};
}
