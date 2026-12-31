/**
 * The pieces the AI apps page and its dialogs share: a settings row, a notice,
 * text with code in it, a line to copy, and the link to Access.
 *
 * @module admin/status/parts
 */
import { Button } from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useId, useState, type JSX, type ReactNode } from "react";

import { ACCESS_PAGE } from "../contract";

import * as words from "./words";

export const QUIET = "text-xs leading-relaxed text-muted-foreground";

const LINK =
  "font-medium text-foreground underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** A link inside a sentence. */
export function TextLink({
  href,
  inNewTab = false,
  children,
}: {
  href: string;
  /** For one that would take the reader away from steps half done. */
  inNewTab?: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <a
      href={href}
      className={LINK}
      {...(inNewTab ? { target: "_blank", rel: "noopener" } : {})}
    >
      {children}
      {inNewTab ? (
        // The space stands outside: a name is read without the spaces a part
        // begins with.
        <>
          {" "}
          <span className="sr-only">{words.NEW_TAB}</span>
        </>
      ) : null}
    </a>
  );
}

/** "Access", where the level is set and what is connected is listed. */
export const AccessLink = (): JSX.Element => (
  <TextLink href={ACCESS_PAGE}>{words.ACCESS}</TextLink>
);

/** A row of a section: what it is about beside what it holds, one over the other on a phone. */
export function Row({
  title,
  about,
  children,
}: {
  title: string;
  about: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-[2fr_3fr] md:gap-8">
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        <p className={`mt-0.5 ${QUIET}`}>{about}</p>
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Something to know before going on; the words carry it, not the colour. */
export function Notice({ text }: { text: string }): JSX.Element {
  return (
    <p
      role="note"
      className="rounded-md border border-warning-border bg-warning-surface px-3 py-2 text-xs leading-relaxed [overflow-wrap:anywhere] text-foreground"
    >
      <Says text={text} />
    </p>
  );
}

/** What stands between two marks: `**to press**` or `` `as code` ``. */
const MARKED = /(\*\*[^*]+\*\*|`[^`]+`)/;

/** A sentence of ours, with what to press in bold and names as code. */
export function Says({ text }: { text: string }): JSX.Element {
  return (
    <>
      {text.split(MARKED).map((part, index) =>
        part.startsWith("**") ? (
          <strong key={index} className="font-semibold">
            {part.slice(2, -2)}
          </strong>
        ) : part.startsWith("`") ? (
          <code
            key={index}
            className="font-mono text-xs [overflow-wrap:anywhere]"
          >
            {part.slice(1, -1)}
          </code>
        ) : (
          part
        )
      )}
    </>
  );
}

/** How long a copy button says that it copied. */
export const COPIED_FOR_MS = 2_000;

/**
 * Text to copy whole: shown in full, selectable, and scrolling inside its own
 * box, so the page around it never does.
 */
export function CopyLine({
  label,
  value,
}: {
  label: string;
  value: string;
}): JSX.Element {
  const labelId = useId();
  const [outcome, setOutcome] = useState<"copied" | "refused" | null>(null);
  useEffect(() => {
    if (outcome !== "copied") return;
    const soon = setTimeout(() => setOutcome(null), COPIED_FOR_MS);
    return () => clearTimeout(soon);
  }, [outcome]);
  const copy = async (): Promise<void> => {
    // Said anew each time, also straight after the last.
    setOutcome(null);
    try {
      await navigator.clipboard.writeText(value);
      setOutcome("copied");
    } catch {
      // Refused, or a page served without https has no clipboard.
      setOutcome("refused");
    }
  };
  return (
    <div className="grid min-w-0 gap-1">
      <span id={labelId} className={QUIET}>
        {label}
      </span>
      <div className="flex min-w-0 items-start gap-3 rounded-md border border-border bg-muted p-2 pl-3">
        <pre
          // Reached with the Tab key, so the arrow keys can scroll it.
          tabIndex={0}
          role="textbox"
          aria-readonly="true"
          aria-multiline={value.includes("\n")}
          aria-labelledby={labelId}
          className="m-0 min-w-0 flex-1 overflow-x-auto py-1.5 font-mono text-xs text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {value}
        </pre>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={() => void copy()}
        >
          <span>
            {outcome === "copied" ? words.COPIED : words.COPY}
            <span className="sr-only">: {label}</span>
          </span>
        </Button>
      </div>
      <p role="status" className={outcome === "refused" ? QUIET : "sr-only"}>
        {outcome === "refused"
          ? words.NOT_COPIED
          : outcome === "copied"
            ? words.COPIED
            : ""}
      </p>
    </div>
  );
}
