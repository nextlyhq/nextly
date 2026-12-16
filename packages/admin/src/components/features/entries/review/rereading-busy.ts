/**
 * How a workflow step (or Publish) is drawn while the review state is read again
 * (`isReviewRereading`): said unavailable and busy, still focusable (never `disabled`, which
 * would drop the focus of a person about to press it), its words faded and the waiting cursor
 * on it, and nothing added or taken away, so neither the control nor its row moves as the read
 * lands. The words fade rather than the control: a control the editor's top bar lays over
 * another on a phone keeps its own background, so nothing beneath shows through it. One
 * drawing for the header, the Review section and "Ready to publish?".
 *
 * @module components/features/entries/review/rereading-busy
 */

/** The look of a control waiting on the re-read: the waiting cursor. */
export const REREADING_LOOK = "cursor-wait";

/** The look of its words meanwhile: faded, as a disabled control's are. */
export const REREADING_WORDS = "opacity-50";

/** The classes of a control's words: faded while it waits, none otherwise. */
export function rereadingWords(busy: boolean): string | undefined {
  return busy ? REREADING_WORDS : undefined;
}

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
