"use client";

/**
 * One field in a list of fields, as the agreed board draws it: a 40 px box
 * holding a 28 px type box with the type's short mark, the label, and under
 * it the plain type name and the field's name in the database and API, then
 * its badges as pills. A selected row is a tinted box with a 1 px border.
 *
 * Made for any list of fields, so a field can look the same wherever it is
 * listed: each surface hands in its own badges, what sits before the row's
 * text (a drag handle) and after it (a "Focus" button, the "⋯" menu), and,
 * where its list has semantics of its own (the Builder's tree), the element
 * the row's text sits in.
 *
 * @module components/field-ui/field-list-row/FieldListRow
 */
import type { CSSProperties, JSX, ReactNode, Ref } from "react";

import { cn } from "@admin/lib/utils";

import { fieldTypeMark } from "./type-marks";

/** One badge at the end of a row. */
export interface FieldListRowBadge {
  /** Unique among the row's badges. */
  key: string;
  /** What the badge shows. */
  text: string;
  /**
   * What a screen reader says in place of `text`, where the text alone says
   * too little ("half width" for "50%").
   */
  spoken?: string;
  /** Shown on hover: the detail behind a short badge, such as an error. */
  title?: string;
  tone?: "neutral" | "danger";
}

/** The row's text and badges: what any surface shows of a field. */
export interface FieldListRowContentProps {
  /** The field's stored type, which picks its mark. */
  type: string;
  /** The field's label, or what stands for it when it has none. */
  label: string;
  /** The plain name of the field's type. */
  typeName: string;
  /** The field's name in the database and API, where it has one. */
  name?: string;
  /** A note beside the name, such as why a container shows fewer fields. */
  note?: string | null;
  badges: readonly FieldListRowBadge[];
  /** Draws the label as a match of a find. */
  match?: boolean;
}

export interface FieldListRowProps extends FieldListRowContentProps {
  /** How deep in the list the row sits, from 1; indents it. */
  level?: number;
  selected?: boolean;
  /** Before the row's text, outside it: a drag handle. */
  leading?: ReactNode;
  /** After the row's text, outside it: a "Focus" button, the "⋯" menu. */
  trailing?: ReactNode;
  /**
   * The element the row's text sits in, given the text to place in it. A list
   * with semantics of its own draws its item here (the Builder's tree draws a
   * tree item); by default a plain element.
   */
  renderItem?: (content: ReactNode, itemClassName: string) => ReactNode;
  /** The outer box: what a drag moves. */
  frameRef?: Ref<HTMLDivElement>;
  frameStyle?: CSSProperties;
  frameClassName?: string;
  "data-testid"?: string;
}

/** How far one level of a list indents, in pixels, as the board draws it. */
export const FIELD_LIST_INDENT = 28;

/** The classes of the element the row's text sits in. */
// At least the board's 40 px, growing only when a row's badges need a second
// line, so its label keeps its room however many badges it carries.
const ITEM_CLASS =
  "flex min-h-10 min-w-0 flex-1 items-center gap-2.5 rounded-md px-1.5 outline-none";

/**
 * A field's type box: its type's short mark in a small square, as the board
 * draws it on a row and at the head of the field's settings. Decorative: the
 * plain type name is always written beside it.
 */
export function FieldTypeMark({ type }: { type: string }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      data-testid="field-type-mark"
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-[10px] font-semibold tracking-[.02em] text-foreground"
    >
      {fieldTypeMark(type)}
    </span>
  );
}

/**
 * One badge as a pill: a row draws its badges with it, and anything that
 * shows a row's badge apart from the row (a breadcrumb's crumb) draws it the
 * same way.
 */
export function FieldListBadge({
  badge,
}: {
  badge: FieldListRowBadge;
}): JSX.Element {
  return (
    <span
      title={badge.title}
      className={cn(
        "whitespace-nowrap rounded-full border bg-background px-1.5 py-px text-[11px] font-medium leading-4",
        badge.tone === "danger"
          ? "border-destructive text-destructive"
          : "border-border text-foreground"
      )}
    >
      {badge.spoken === undefined ? (
        badge.text
      ) : (
        <>
          <span aria-hidden="true">{badge.text}</span>
          <span className="sr-only">{badge.spoken}</span>
        </>
      )}
    </span>
  );
}

/**
 * The row's text: the type box, the label over the type's name and the
 * field's name, any note, then the badges at the end.
 */
function FieldListRowContent({
  type,
  label,
  typeName,
  name,
  note,
  badges,
  match,
}: FieldListRowContentProps): JSX.Element {
  return (
    <>
      <FieldTypeMark type={type} />
      <span className="flex min-w-24 flex-1 flex-col">
        <span
          className={cn(
            "truncate text-sm font-medium",
            match && "underline decoration-2 underline-offset-4"
          )}
        >
          {label}
        </span>
        {/* Cut to one line, with the whole line on hover, so a long note's
            ending is never lost. */}
        <span
          className="truncate text-xs text-muted-foreground"
          title={[typeName, name, note].filter(Boolean).join(" · ")}
        >
          <span>{typeName}</span>
          {name && (
            <>
              <span aria-hidden="true"> · </span>
              <code className="font-mono">{name}</code>
            </>
          )}
          {note && <span> · {note}</span>}
        </span>
      </span>
      <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 py-1">
        {badges.map(badge => (
          <FieldListBadge key={badge.key} badge={badge} />
        ))}
      </span>
    </>
  );
}

/**
 * A row of a list of fields: the outer box, tinted with a border when
 * selected, indented by its level with a guide line beside nested rows, and
 * the row's text between what comes before and after it.
 */
export function FieldListRow({
  level = 1,
  selected = false,
  leading,
  trailing,
  renderItem,
  frameRef,
  frameStyle,
  frameClassName,
  "data-testid": testId,
  ...content
}: FieldListRowProps): JSX.Element {
  const body = <FieldListRowContent {...content} />;
  // Nested rows carry a 1 px line down their parent's indent, in the
  // border's own color, as the board draws it.
  const guide: CSSProperties =
    level > 1
      ? {
          backgroundImage:
            "linear-gradient(var(--nx-border), var(--nx-border))",
          backgroundRepeat: "no-repeat",
          backgroundSize: "1px 100%",
          backgroundPosition: `${16 + (level - 2) * FIELD_LIST_INDENT}px 0`,
        }
      : {};
  return (
    <div
      role="none"
      ref={frameRef}
      data-testid={testId}
      data-selected={selected ? "true" : undefined}
      style={{
        paddingLeft: 6 + (level - 1) * FIELD_LIST_INDENT,
        ...(selected ? {} : guide),
        ...frameStyle,
      }}
      className={cn(
        "group mx-2 my-0.5 flex items-center gap-1 rounded-lg py-0.5 pr-1.5",
        // Selected is the tinted box and its outline together, so it is told
        // by an outline as well as by its color. The outline is drawn inset,
        // over the row's tinted fill, in the info family's solid ink: the
        // pale border it replaces was too faint against the page to see.
        selected && "bg-info-surface ring-1 ring-inset ring-info-solid",
        frameClassName
      )}
    >
      {leading}
      {renderItem ? (
        renderItem(body, ITEM_CLASS)
      ) : (
        <div className={ITEM_CLASS}>{body}</div>
      )}
      {trailing}
    </div>
  );
}
