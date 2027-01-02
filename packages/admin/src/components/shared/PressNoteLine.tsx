import type { JSX } from "react";

import type { PressNote } from "@admin/hooks/usePersonsPress";

/**
 * What the page says of a press that wasn't taken (`usePersonsPress`), under
 * the button it was made on. The live region is there from the start, so a
 * screen reader announces the first note too, and takes no room while empty.
 */
export function PressNoteLine({
  note,
}: {
  note: PressNote | null;
}): JSX.Element {
  return (
    <p
      aria-live="polite"
      className={
        note === null ? "sr-only" : "text-sm leading-5 text-foreground"
      }
    >
      {note === null ? null : <span key={note.key}>{note.text}</span>}
    </p>
  );
}
