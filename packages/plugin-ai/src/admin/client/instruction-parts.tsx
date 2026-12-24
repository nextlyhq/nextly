"use client";

/**
 * Small parts the Instructions page draws: a section with its label-style
 * heading and card, a settings row, the character counter, a text box that
 * counts as it is typed, chips, and the icons they carry.
 *
 * @module admin/client/instruction-parts
 */
import { Card, Textarea } from "@nextlyhq/plugin-sdk/admin";
import {
  useEffect,
  useRef,
  useState,
  type JSX,
  type ReactNode,
  type Ref,
} from "react";

import { counterWords, overBy } from "./instructions-model";
import { Announcer } from "./parts";

/** An icon's frame: 24-unit paths drawn in the text's colour, hidden from assistive technology. */
function Icon({
  className = "h-4 w-4",
  children,
}: {
  className?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

/** A cross, on a chip's remove button. */
function CrossIcon(): JSX.Element {
  return (
    <Icon className="h-3.5 w-3.5">
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </Icon>
  );
}

/** A plus, on Add instruction. */
export function PlusIcon(): JSX.Element {
  return (
    <Icon>
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </Icon>
  );
}

/** A padlock, on what is always left out. */
function LockIcon(): JSX.Element {
  return (
    <Icon className="h-3 w-3 text-muted-foreground">
      <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </Icon>
  );
}

/** A clock turning back, on History. */
export function HistoryIcon(): JSX.Element {
  return (
    <Icon>
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l4 2" />
    </Icon>
  );
}

/**
 * A part of the page: its heading, drawn as the settings' section labels
 * are (small capitals above the card) but kept a real `h2`, focusable for a
 * move after a change; an optional line under it; then its body.
 */
export function PageSection({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <section aria-labelledby={id} className="grid gap-2">
      <div className="grid gap-1">
        <h2
          id={id}
          tabIndex={-1}
          className="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {title}
        </h2>
        {description === undefined ? null : (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {children}
    </section>
  );
}

/** A card of settings rows, spaced by the theme's row rhythm. */
export function RowsCard({ children }: { children: ReactNode }): JSX.Element {
  return (
    <Card className="overflow-hidden">
      <div className="nx-form-section-rows divide-y divide-foreground/10 px-4 sm:px-6">
        {children}
      </div>
    </Card>
  );
}

/**
 * One settings row: the name and what it does on the left (above, on a
 * narrow screen), the controls on the right. The name labels one control
 * (`labelFor`) or, for a group of them, names the group by `labelId`.
 */
export function SettingRow({
  label,
  labelId,
  labelFor,
  description,
  children,
}: {
  label: string;
  labelId: string;
  labelFor?: string;
  description: string;
  children: ReactNode;
}): JSX.Element {
  const name =
    labelFor === undefined ? (
      <span id={labelId} className="text-sm font-semibold text-foreground">
        {label}
      </span>
    ) : (
      <label
        id={labelId}
        htmlFor={labelFor}
        className="text-sm font-semibold text-foreground"
      >
        {label}
      </label>
    );
  return (
    <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-[2fr_3fr] md:gap-8">
      <div className="flex flex-col">
        {name}
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
          {description}
        </p>
      </div>
      <div className="grid w-full min-w-0 gap-3">{children}</div>
    </div>
  );
}

/**
 * The count of a text as the limit counts it, `163 / 2,000`, saying by how
 * much to shorten it once over. Tied to its text box by `id`, not read out
 * on every key: crossing the limit is announced once, by {@link CountedText}.
 */
function CharacterCounter({
  id,
  text,
}: {
  id: string;
  text: string;
}): JSX.Element {
  const over = overBy(text) > 0;
  return (
    <span
      id={id}
      className={
        over
          ? "text-xs font-medium tabular-nums text-danger-text"
          : "text-xs tabular-nums text-muted-foreground"
      }
    >
      {counterWords(text)}
    </span>
  );
}

/**
 * What to announce as a text crosses the limit, once each way: over it, and
 * back within it. Nothing while it stays on one side.
 */
function useLimitCrossing(text: string, name: string): string {
  const over = overBy(text) > 0;
  const was = useRef(over);
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (was.current === over) return;
    was.current = over;
    setSaid(
      over
        ? `${name} is over 2,000 characters.`
        : `${name} is within 2,000 characters.`
    );
  }, [over, name]);
  return said;
}

/**
 * A text box that counts as it is typed: marked invalid past the limit,
 * described by its counter and by a refusal where there is one, and the
 * crossing announced. `beside` sits at the counter's line's end.
 */
export function CountedText({
  id,
  name,
  value,
  onChange,
  placeholder,
  refusalId,
  beside,
  textRef,
  rows = 5,
}: {
  id: string;
  /** What the text is, for the announcement: "Brand voice", "The instruction". */
  name: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** The id of a refusal said beside the box, if one is shown. */
  refusalId?: string;
  beside?: ReactNode;
  textRef?: Ref<HTMLTextAreaElement>;
  rows?: number;
}): JSX.Element {
  const counterId = `${id}-count`;
  const said = useLimitCrossing(value, name);
  const over = overBy(value) > 0;
  return (
    <div className="grid gap-1.5">
      <Textarea
        id={id}
        ref={textRef}
        rows={rows}
        value={value}
        placeholder={placeholder}
        aria-invalid={over || refusalId !== undefined || undefined}
        aria-describedby={[counterId, refusalId].filter(Boolean).join(" ")}
        onChange={event => onChange(event.target.value)}
        className="min-h-28 resize-y"
      />
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <CharacterCounter id={counterId} text={value} />
        {beside}
      </div>
      <Announcer message={said} />
    </div>
  );
}

/** A list of chips, named for assistive technology. */
export function ChipList({
  label,
  labelledBy,
  children,
}: {
  label?: string;
  labelledBy?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <ul
      aria-label={label}
      aria-labelledby={labelledBy}
      className="m-0 flex list-none flex-wrap gap-1.5 p-0"
    >
      {children}
    </ul>
  );
}

/** One chip: its words, and a button that takes it away, named by `removeLabel`. */
export function Chip({
  children,
  removeLabel,
  onRemove,
}: {
  children: ReactNode;
  removeLabel: string;
  onRemove: () => void;
}): JSX.Element {
  return (
    <li className="inline-flex h-7 max-w-full items-center gap-0.5 rounded-md border border-border bg-background pl-2.5 pr-0.5 text-sm text-foreground">
      <span className="truncate">{children}</span>
      <button
        type="button"
        aria-label={removeLabel}
        onClick={onRemove}
        className="grid h-6 w-6 shrink-0 place-items-center rounded text-muted-foreground outline-none hover:bg-primary/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <CrossIcon />
      </button>
    </li>
  );
}

/** A chip that can't be taken away, with a padlock: what is always left out. */
export function FixedChip({ children }: { children: string }): JSX.Element {
  return (
    <li className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-sm text-foreground">
      <LockIcon />
      <span>{children}</span>
      <span className="sr-only">, always left out</span>
    </li>
  );
}

/** The native select the page's pickers use, in the admin's control size and tokens. */
export const SELECT_CLASS =
  "h-[var(--nx-control-height)] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground disabled:opacity-60";
