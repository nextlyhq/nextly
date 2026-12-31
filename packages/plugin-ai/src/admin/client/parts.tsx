"use client";

/**
 * Small parts both AI settings pages draw: a section with its heading, a
 * warning line, a disclosure button, a key line's parts and a refusal.
 *
 * @module admin/client/parts
 */
import { Button } from "@nextlyhq/plugin-sdk/admin";
import type { JSX, ReactNode } from "react";

import type { KeyLinePart } from "./words";

/** A section of a page: its heading (`h2`, focusable for moves after a change) and its body. */
export function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <section aria-labelledby={id} className="grid gap-3">
      <h2
        id={id}
        tabIndex={-1}
        className="text-base font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {title}
      </h2>
      {children}
    </section>
  );
}

/** The card a section's rows sit in. */
export function Panel({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="rounded-lg border border-border bg-card text-card-foreground">
      {children}
    </div>
  );
}

/** A triangle with a mark, beside a warning; the words carry the meaning. */
function WarningMark(): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="mt-0.5 h-4 w-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9v4M12 17h.01" />
    </svg>
  );
}

/** One warning line, in the warning tone with its mark. */
export function WarningLine({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  return (
    <p className="flex gap-2 text-sm text-warning-text">
      <WarningMark />
      <span>{children}</span>
    </p>
  );
}

/** A refusal said where it happened, read out as it appears. */
export function Refusal({
  id,
  children,
}: {
  id?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <p id={id} role="alert" className="flex gap-2 text-sm text-danger-text">
      <WarningMark />
      <span>{children}</span>
    </p>
  );
}

/** A button that shows and hides a region, saying which it does. */
export function Disclosure({
  open,
  controls,
  onToggle,
  children,
}: {
  open: boolean;
  controls: string;
  onToggle: () => void;
  children: ReactNode;
}): JSX.Element {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className="justify-start gap-2 px-2"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={
          open
            ? "h-4 w-4 rotate-90 transition-transform"
            : "h-4 w-4 transition-transform"
        }
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <path d="m9 18 6-6-6-6" />
      </svg>
      {children}
    </Button>
  );
}

/** A key line's parts: words, a variable as code, the last four characters. */
export function KeyLineParts({
  parts,
}: {
  parts: readonly KeyLinePart[];
}): JSX.Element {
  return (
    <>
      {parts.map((part, index) =>
        "code" in part ? (
          <code key={index} className="font-mono text-xs">
            {part.code}
          </code>
        ) : "lastFour" in part ? (
          <span key={index} className="font-mono">
            <span aria-hidden="true">••••</span>
            <span className="sr-only">ending in </span>
            {part.lastFour}
          </span>
        ) : (
          <span key={index}>{part.text}</span>
        )
      )}
    </>
  );
}

/** Text said politely to assistive technology, without being shown. */
export function Announcer({ message }: { message: string }): JSX.Element {
  return (
    <p role="status" aria-live="polite" className="sr-only">
      {message}
    </p>
  );
}
