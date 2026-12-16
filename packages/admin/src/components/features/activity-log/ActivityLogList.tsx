"use client";

import { Avatar, AvatarFallback, Badge, Button } from "@nextlyhq/ui";
import {
  Bot,
  CircleHelp,
  CircleUser,
  Cpu,
  Rocket,
  Workflow,
} from "lucide-react";
import type { JSX, ReactNode } from "react";

import { Calendar, ChevronRight, Key, Puzzle } from "@admin/components/icons";
import { Link } from "@admin/components/ui/link";
import { getInitials } from "@admin/lib/utils";

import type { FactTone } from "./activity-facts";
import {
  dayGroupsOf,
  detailsLabel,
  type AvatarKind,
  type ActorView,
  type MetaPart,
  type RowView,
} from "./activity-row-model";
import type { SentenceTarget, TargetRef } from "./activity-sentences";

/** Each result tone's text colour, from the theme's tokens. */
export const TONE_CLASS: Readonly<Record<FactTone, string>> = {
  success: "text-success-text",
  warning: "text-warning-text",
  danger: "text-danger-text",
  muted: "text-muted-foreground",
};

/** The icon each actor without a face leads with. */
const AVATAR_ICONS: Readonly<
  Record<Exclude<AvatarKind, "person">, typeof Bot>
> = {
  agent: Bot,
  "api-key": Key,
  automation: Workflow,
  release: Calendar,
  plugin: Puzzle,
  deployment: Rocket,
  system: Cpu,
  anonymous: CircleUser,
  unrecorded: CircleHelp,
};

/**
 * A row's avatar: a person's initials in a circle, an agent on the primary
 * colour, anything else outlined. Decorative: the sentence names the actor.
 */
export function ActorAvatar({ actor }: { actor: ActorView }): JSX.Element {
  if (actor.avatar === "person") {
    return (
      <Avatar size="sm" aria-hidden className="size-7">
        <AvatarFallback className="bg-accent text-[11px] font-semibold text-foreground">
          {getInitials(actor.lead)}
        </AvatarFallback>
      </Avatar>
    );
  }
  const Icon = AVATAR_ICONS[actor.avatar];
  return (
    <span
      aria-hidden
      className={`grid size-7 place-items-center rounded-[7px] ${
        actor.avatar === "agent"
          ? "bg-primary text-primary-foreground"
          : "border border-border text-muted-foreground"
      }`}
    >
      <Icon className="size-[15px]" />
    </span>
  );
}

/** A row's Type, as an outlined tag. */
export function TypeTag({ label }: { label: string }): JSX.Element {
  return (
    <Badge
      variant="outline"
      className="h-[18px] whitespace-nowrap rounded px-[7px] py-0 text-[11px] font-medium text-muted-foreground"
    >
      {label}
    </Badge>
  );
}

export interface TargetLinkProps {
  target: SentenceTarget;
  hrefOf: (ref: TargetRef) => string | undefined;
}

/**
 * What a sentence names: a link while it exists and the reader may open it,
 * quoted where it is a title, and quiet and plain once it is gone.
 */
export function TargetText({ target, hrefOf }: TargetLinkProps): JSX.Element {
  const text = target.quoted ? `“${target.text}”` : target.text;
  if (target.gone) return <span className="text-muted-foreground">{text}</span>;
  const href = target.ref ? hrefOf(target.ref) : undefined;
  if (!href) return <span>{text}</span>;
  return (
    <Link
      href={href}
      className="underline underline-offset-2 hover:text-foreground"
      onClick={event => event.stopPropagation()}
    >
      {text}
    </Link>
  );
}

/** A row's sentence: who in bold, then what happened. */
function RowSentence({
  row,
  hrefOf,
}: {
  row: RowView;
  hrefOf: (ref: TargetRef) => string | undefined;
}): JSX.Element {
  const { sentence } = row;
  return (
    <>
      <b className="font-semibold">{row.actor.lead}</b>{" "}
      {sentence.kind === "label" ? (
        <span className="text-muted-foreground">· {sentence.label}</span>
      ) : (
        <>
          {sentence.verb}
          {sentence.target && (
            <>
              {" "}
              <TargetText target={sentence.target} hrefOf={hrefOf} />
            </>
          )}
          {sentence.tail}
        </>
      )}
    </>
  );
}

/** One part of the quiet line. */
function Meta({ part }: { part: MetaPart }): JSX.Element {
  return (
    <span
      className={`${part.tone ? TONE_CLASS[part.tone] : ""} ${
        part.mono ? "font-mono text-[11.5px]" : ""
      }`}
    >
      {part.text}
    </span>
  );
}

/**
 * One part of the quiet line: words, or a tag or a link that stands apart on
 * its own (`boxed`) and so takes no dot beside it.
 */
interface LinePart {
  key: string;
  node: ReactNode;
  boxed?: boolean;
  /** Classes for the part's own wrapper: the phone-only time hides at width. */
  className?: string;
}

/**
 * The quiet line's parts, a dot between two parts of words: a tag or a link
 * is set apart by its own box or underline, as the prototype draws them.
 */
function MetaLine({ parts }: { parts: LinePart[] }): JSX.Element {
  return (
    <>
      {parts.map((part, index) => {
        const before = parts[index - 1];
        const dot = before !== undefined && !before.boxed && !part.boxed;
        return (
          <span
            key={part.key}
            className={`inline-flex items-center gap-2 ${part.className ?? ""}`}
          >
            {dot && (
              <span aria-hidden className="text-muted-foreground">
                ·
              </span>
            )}
            {part.node}
          </span>
        );
      })}
    </>
  );
}

export interface ActivityLogListProps {
  rows: RowView[];
  hrefOf: (ref: TargetRef) => string | undefined;
  /** The session the list is narrowed to, whose rows need no "This session". */
  session: string | undefined;
  /** Whether agents' sessions can be filtered on: not while AI is off. */
  sessionsOffered: boolean;
  onOpen: (row: RowView) => void;
  onSession: (session: string) => void;
  footer: ReactNode;
}

/**
 * The rows, newest first, in a card, grouped by the day they fall on in the
 * site's zone. Each day is a section with its own heading and list, so a
 * screen reader can move between days. A row is a sentence, the line under
 * it and a details button; the whole row opens the details on a click, as a
 * convenience for the mouse, and the button is the control.
 */
export function ActivityLogList({
  rows,
  hrefOf,
  session,
  sessionsOffered,
  onOpen,
  onSession,
  footer,
}: ActivityLogListProps): JSX.Element {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      {dayGroupsOf(rows).map((group, index) => (
        <section key={group.day} aria-labelledby={`activity-day-${group.day}`}>
          <h2
            id={`activity-day-${group.day}`}
            className={`bg-foreground/[0.025] px-3.5 py-2 text-xs font-semibold text-muted-foreground lg:px-5 ${
              index > 0 ? "border-t border-border" : ""
            }`}
          >
            {group.heading}
          </h2>
          <ul>
            {group.rows.map(row => {
              const parts: LinePart[] = row.meta.map(part => ({
                key: part.key,
                node: <Meta part={part} />,
              }));
              parts.push({
                key: "type",
                node: <TypeTag label={row.item.type.label} />,
                boxed: true,
              });
              if (sessionsOffered && row.session && row.session !== session) {
                const id = row.session;
                parts.push({
                  key: "session",
                  boxed: true,
                  node: (
                    <Button
                      variant="link"
                      size="sm"
                      className="h-auto whitespace-nowrap p-0 text-xs font-normal text-muted-foreground hover:text-foreground"
                      onClick={event => {
                        event.stopPropagation();
                        onSession(id);
                      }}
                    >
                      This session
                    </Button>
                  ),
                });
              }
              parts.push({
                key: "time",
                className: "lg:hidden",
                node: <time dateTime={row.item.at}>{row.time}</time>,
              });
              return (
                <li
                  key={row.item.id}
                  className="grid cursor-pointer grid-cols-[28px_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-0.5 border-t border-border py-3 pl-3.5 pr-2 hover:bg-foreground/[0.02] lg:grid-cols-[44px_28px_minmax(0,1fr)_auto] lg:gap-x-3 lg:pl-5 lg:pr-3"
                  onClick={() => onOpen(row)}
                >
                  <time
                    dateTime={row.item.at}
                    className="hidden pt-1 text-[12.5px] tabular-nums text-muted-foreground lg:block"
                  >
                    {row.time}
                  </time>
                  <ActorAvatar actor={row.actor} />
                  <div className="grid min-w-0 gap-[3px]">
                    <p className="pt-[3px] text-[13.5px] leading-5 [overflow-wrap:anywhere]">
                      <RowSentence row={row} hrefOf={hrefOf} />
                    </p>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs leading-[18px] text-muted-foreground">
                      <MetaLine parts={parts} />
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    data-details-for={row.item.id}
                    aria-label={detailsLabel(row)}
                    className="size-8 text-muted-foreground"
                    onClick={event => {
                      event.stopPropagation();
                      onOpen(row);
                    }}
                  >
                    <ChevronRight className="size-4" aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {footer}
    </div>
  );
}
