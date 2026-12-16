"use client";

/**
 * A note about the document, drawn above the editor's form: a framed card
 * with a coloured edge, a mark (an icon, or a person's avatar), a heading,
 * the words that explain it, and the actions that answer it. One drawing for
 * every note of this kind, such as a stage the workflow no longer has or a
 * request for changes, so they read as one family.
 *
 * It is a region named by its heading (`<section aria-labelledby>`), as the
 * WAI-ARIA landmark pattern names a region: a screen reader can list it and
 * jump to it. It is not a live region: it describes how the document stands
 * when it is opened, not an event to interrupt with. Its tone never rests on
 * colour alone: the mark and the heading say what it is, and the edge only
 * repeats it.
 *
 * @module components/features/entries/EntryForm/DocumentNote
 */

import { useId, type JSX, type ReactNode } from "react";

import { cn } from "@admin/lib/utils";

/** How serious the note is: a problem to act on, or a caution. */
export type DocumentNoteTone = "danger" | "warning";

/**
 * Each tone's edge and its mark's colour. The edge takes the status's solid
 * token, which stands out from the card in light and dark; the mark takes its
 * text token, which reads at AA on the card in both.
 */
const TONES: Record<DocumentNoteTone, { edge: string; mark: string }> = {
  danger: { edge: "border-l-danger-solid", mark: "text-danger-text" },
  warning: { edge: "border-l-warning-solid", mark: "text-warning-text" },
};

export interface DocumentNoteProps {
  tone: DocumentNoteTone;
  /** What leads the note: an icon (hidden from assistive technology) or an avatar. */
  mark: ReactNode;
  /** The note's heading, which also names its region. */
  heading: ReactNode;
  /** The words under the heading. */
  children?: ReactNode;
  /** The note's actions, in a row under its words. */
  actions?: ReactNode;
  /** Where the note sits in the editor's column, as the lines above it do. */
  className?: string;
  /** For a test or a style to find the note by. */
  "data-testid"?: string;
}

export function DocumentNote({
  tone,
  mark,
  heading,
  children,
  actions,
  className,
  "data-testid": testId,
}: DocumentNoteProps): JSX.Element {
  const headingId = useId();
  const look = TONES[tone];
  return (
    <section
      aria-labelledby={headingId}
      data-document-note={tone}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={cn(
        "mt-3 flex items-start gap-3 rounded-md border border-border border-l-[3px] bg-card px-4 py-3.5",
        look.edge,
        className
      )}
    >
      <span className={cn("mt-0.5 flex shrink-0", look.mark)}>{mark}</span>
      <div className="grid min-w-0 flex-1 gap-1">
        {/* An h2: the document's title is the page's one h1. */}
        <h2
          id={headingId}
          // A stage's label comes from code or Settings: a long word wraps.
          className="text-sm font-semibold text-foreground break-words"
        >
          {heading}
        </h2>
        {children === undefined ? null : (
          <div className="text-[13px] leading-5 text-muted-foreground break-words">
            {children}
          </div>
        )}
        {actions === undefined ? null : (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {actions}
          </div>
        )}
      </div>
    </section>
  );
}
