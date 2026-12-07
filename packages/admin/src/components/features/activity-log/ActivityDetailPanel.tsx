"use client";

import {
  Button,
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Skeleton,
} from "@nextlyhq/ui";
import { useRef, type JSX, type ReactNode } from "react";

import { FileText, History, Lock, X } from "@admin/components/icons";
import { Link } from "@admin/components/ui/link";
import { humanizeFieldName } from "@admin/lib/field-label";

import { browserWords, factLines } from "./activity-facts";
import { fullWhen, type SiteClock } from "./activity-log-time";
import type {
  ActivityLogActorKind,
  ActivityLogItem,
} from "./activity-log-types";
import type { RowView } from "./activity-row-model";
import {
  roleWords,
  targetSlugOf,
  type SentenceTarget,
  type TargetRef,
} from "./activity-sentences";
import {
  ActorAvatar,
  TONE_CLASS,
  TargetText,
  TypeTag,
} from "./ActivityLogList";
import { useDocumentWayIn } from "./use-document-history";
import { whoLines, type DetailLine } from "./WhoLines";

/** Each kind of actor, as the panel's sub line names it. */
const ACTOR_KIND_LABELS: Readonly<Record<ActivityLogActorKind, string>> = {
  person: "Person",
  agent: "Agent",
  "api-key": "API key",
  automation: "Automation",
  plugin: "Plugin",
  release: "Release",
  deployment: "Deployment",
  system: "System",
};

/** A stored action's word, for a content row that names no event. */
const ACTION_EVENTS: Readonly<Record<string, string>> = {
  create: "created",
  update: "saved",
  delete: "deleted",
};

/** The term a target is listed under, by its kind. */
const TARGET_TERMS: Readonly<Record<string, string>> = {
  entry: "Entry",
  single: "Single",
  collection: "Collection",
  settings: "Settings",
  user: "Person",
  key: "API key",
};

/** What the panel needs beyond the row. */
export interface DetailContext {
  clock: SiteClock;
  zone: string;
  hrefOf: (ref: TargetRef) => string | undefined;
  collection: (slug: string) => string;
  /** A role's name by its id, where the reader may list roles. */
  role?: (id: string) => string | undefined;
  /** An action's label, from the read's choices. */
  actionLabel: (id: string) => string | undefined;
  /** A Source's label, from the read's choices; undefined while it isn't offered. */
  sourceLabel: (id: string) => string | undefined;
  /** Whether agents' sessions can be filtered on: not while AI is off. */
  sessionsOffered: boolean;
  /** The session the list is narrowed to. */
  session: string | undefined;
  onWho: (who: string) => void;
  onSession: (session: string) => void;
}

function DetailList({ lines }: { lines: DetailLine[] }): JSX.Element {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-0.5 text-[13.5px] leading-[19px] sm:grid-cols-[minmax(0,128px)_minmax(0,1fr)] sm:gap-y-[7px]">
      {lines.map(line => (
        <div key={line.term} className="contents">
          <dt className="text-muted-foreground">{line.term}</dt>
          <dd className="mb-2 [overflow-wrap:anywhere] sm:mb-0">
            {line.value}
            {line.note && (
              <span className="block text-[12.5px] text-muted-foreground">
                {line.note}
              </span>
            )}
            {line.action}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Section({
  title,
  tag,
  children,
}: {
  title: string;
  tag?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <section aria-label={title} className="grid gap-2">
      <h3 className="flex items-center gap-2 text-[11.5px] font-semibold uppercase tracking-[0.07em] text-muted-foreground">
        {title}
        {tag && (
          <span className="rounded border border-dashed border-border px-1.5 text-[10.5px] font-medium normal-case tracking-normal">
            {tag}
          </span>
        )}
      </h3>
      {children}
    </section>
  );
}

/** The action's label: the event, else the stored action, in the read's words. */
function actionOf(item: ActivityLogItem, context: DetailContext): string {
  const id =
    item.what.event ??
    (Object.hasOwn(ACTION_EVENTS, item.what.action)
      ? ACTION_EVENTS[item.what.action]
      : item.what.action);
  return context.actionLabel(id) ?? item.kind.label;
}

/** What a target's line notes beneath it: gone, closed to owners, or where it lives. */
function targetNote(
  item: ActivityLogItem,
  named: SentenceTarget,
  collection: string | undefined
): string | undefined {
  const target = item.target;
  if (target?.kind === "entry" && target.exists === false) {
    return "This entry was deleted, so it has no History to open.";
  }
  if (item.closedToOwners && collection) {
    return `${collection} is closed to owners, so only its name is shown.`;
  }
  if (target?.kind === "entry" && collection && named.quoted) {
    return `In ${collection}`;
  }
  return undefined;
}

/** The target's line: what the row is about, linked while it exists. */
function targetLines(row: RowView, context: DetailContext): DetailLine[] {
  const target = row.item.target;
  const named =
    row.sentence.kind === "phrase" ? row.sentence.target : undefined;
  if (!target || !named) return [];
  const slug = targetSlugOf(target);
  const collection = slug ? context.collection(slug) : undefined;
  const note = targetNote(row.item, named, collection);
  return [
    {
      term: TARGET_TERMS[target.kind] ?? "Target",
      value: <TargetText target={named} hrefOf={context.hrefOf} />,
      ...(note ? { note } : {}),
    },
  ];
}

/** The row's declared facts, each in its words and tone. */
function factDetailLines(
  item: ActivityLogItem,
  context: DetailContext
): DetailLine[] {
  // A role is named as the sentence names it, by name where the reader may
  // list roles, rather than by the slug the row keeps.
  const role = roleWords(item.facts, context);
  return factLines(item.facts, iso =>
    fullWhen(new Date(iso), context.clock)
  ).map(fact => ({
    term: fact.label,
    value: (
      <span
        className={`${fact.tone ? TONE_CLASS[fact.tone] : ""} ${
          fact.code ? "font-mono text-xs" : ""
        }`}
      >
        {fact.key === "role" && role ? role : fact.value}
      </span>
    ),
  }));
}

/** The "What happened" lines. */
function whatLines(row: RowView, context: DetailContext): DetailLine[] {
  const { item } = row;
  return [
    { term: "Action", value: actionOf(item, context) },
    ...targetLines(row, context),
    ...factDetailLines(item, context),
    {
      term: "When",
      value: fullWhen(new Date(item.at), context.clock),
      note: context.zone,
    },
    {
      term: "Reference",
      value: <code className="font-mono text-xs">{item.id}</code>,
    },
  ];
}

/**
 * The fields a change touched, by name, made readable as every admin
 * surface names a field by its key: never what they held. Its props are
 * an object so the before and after of an approved short list of settings can
 * join the names without changing its callers.
 */
interface ChangedFieldsProps {
  fields: readonly string[];
  /** Whether the entry's own History holds the before and after. */
  historyHolds: boolean;
}

function ChangedFields({
  fields,
  historyHolds,
}: ChangedFieldsProps): JSX.Element {
  return (
    <Section title="Changed fields">
      <ul className="flex flex-wrap gap-1.5" aria-label="Changed fields">
        {fields.map(field => (
          <li
            key={field}
            className="inline-flex min-h-6 items-center rounded-[5px] border border-border bg-card px-2 text-[12.5px]"
          >
            {humanizeFieldName(field)}
          </li>
        ))}
      </ul>
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <Lock className="mt-0.5 size-3 shrink-0" aria-hidden />
        <span>
          Only the fields’ names are kept here, never what they held.
          {historyHolds
            ? " The before and after are in the entry’s History."
            : ""}
        </span>
      </p>
    </Section>
  );
}

/** What the panel shows: a row, a read in progress, or a row it can't show. */
export type DetailState =
  | { kind: "row"; row: RowView }
  | { kind: "loading" }
  | { kind: "missing" };

export interface ActivityDetailPanelProps {
  state: DetailState | null;
  context: DetailContext;
  onClose: () => void;
  /** Where focus goes once the panel closes: the row's details button. */
  returnFocus: () => void;
}

/** The panel's body for a row. */
function RowDetails({
  row,
  context,
}: {
  row: RowView;
  context: DetailContext;
}): JSX.Element {
  const { item } = row;
  const named =
    row.sentence.kind === "phrase" ? row.sentence.target : undefined;
  // A gone document has no way in; a live one opens with its History only
  // where the History rule offers it to this reader.
  const wayIn = useDocumentWayIn(
    named?.gone ? undefined : named?.ref,
    context.hrefOf
  );
  const ownerOnly =
    item.ipAddress !== undefined || item.userAgent !== undefined;
  const fields = item.changedFields ?? [];
  return (
    <>
      <Section title="Who">
        <DetailList lines={whoLines(row, context)} />
      </Section>
      <Section title="What happened">
        <DetailList lines={whatLines(row, context)} />
        {wayIn && (
          <div>
            <Button asChild variant="outline" size="sm">
              <Link href={wayIn.href} className="gap-1.5">
                {wayIn.history ? (
                  <History className="size-4" aria-hidden />
                ) : (
                  <FileText className="size-4" aria-hidden />
                )}
                {wayIn.history
                  ? "Open its History"
                  : named?.ref?.kind === "single"
                    ? "Open the Single"
                    : "Open the entry"}
              </Link>
            </Button>
          </div>
        )}
      </Section>
      {fields.length > 0 && (
        <ChangedFields fields={fields} historyHolds={wayIn?.history === true} />
      )}
      {ownerOnly && (
        <Section title="Sign-in details" tag="owners only">
          <DetailList lines={signInLines(item)} />
        </Section>
      )}
    </>
  );
}

/** What an owner reads where the row recorded nothing. */
const NOT_RECORDED = (
  <span className="text-muted-foreground">Not recorded</span>
);

/**
 * An owner's sign-in details: the IP address and the browser, each said to
 * be not recorded where the row holds none, so an owner can tell a blank
 * from a value withheld.
 */
function signInLines(item: ActivityLogItem): DetailLine[] {
  const browser = item.userAgent ? browserWords(item.userAgent) : undefined;
  return [
    {
      term: "IP address",
      value: item.ipAddress ? (
        <code className="font-mono text-xs">{item.ipAddress}</code>
      ) : (
        NOT_RECORDED
      ),
    },
    {
      term: "Browser",
      value: browser ?? item.userAgent ?? NOT_RECORDED,
      ...(browser && item.userAgent ? { note: item.userAgent } : {}),
    },
  ];
}

/**
 * A row's details: who acted, in full, and whoever stood behind them; what
 * happened and to what, with a way into an entry's History; the names of
 * the fields it changed; and, for an owner, the sign-in's IP address and
 * browser. No value, content, file, prompt or secret is ever drawn: the read
 * sends none, and this draws only the facts it can name.
 *
 * A modal panel: focus starts on its title, stays inside, and goes back to
 * the row's details button when it closes. Full width on a phone.
 */
export function ActivityDetailPanel({
  state,
  context,
  onClose,
  returnFocus,
}: ActivityDetailPanelProps): JSX.Element {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const row = state?.kind === "row" ? state.row : undefined;
  const item = row?.item;
  const source = item ? context.sourceLabel(item.actor.source) : undefined;
  return (
    <Sheet open={state !== null} onOpenChange={open => !open && onClose()}>
      <SheetContent
        side="right"
        className="flex w-full max-w-none flex-col gap-0 overflow-hidden p-0 sm:w-[480px] sm:max-w-[480px]"
        onOpenAutoFocus={event => {
          event.preventDefault();
          titleRef.current?.focus();
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <SheetHeader className="relative shrink-0 space-y-1.5 border-b border-border px-5 py-4 pr-14 text-left">
          <SheetClose asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Close details"
              className="absolute right-3 top-3"
            >
              <X className="size-4" aria-hidden />
            </Button>
          </SheetClose>
          <SheetTitle
            ref={titleRef}
            tabIndex={-1}
            className="text-[15.5px] leading-[22px] [overflow-wrap:anywhere] focus:outline-none"
          >
            {row
              ? row.plain
              : state?.kind === "missing"
                ? "Row not available"
                : "Loading the row"}
          </SheetTitle>
          {row && item ? (
            <SheetDescription asChild>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted-foreground">
                <ActorAvatar actor={row.actor} />
                <TypeTag label={item.type.label} />
                <span>
                  {ACTOR_KIND_LABELS[item.actor.kind]}
                  {source ? ` · Source: ${source}` : ""}
                </span>
              </div>
            </SheetDescription>
          ) : (
            <SheetDescription className="sr-only">
              One row of the Activity log
            </SheetDescription>
          )}
        </SheetHeader>
        <div className="grid flex-1 content-start gap-[22px] overflow-y-auto px-5 pb-7 pt-[18px]">
          {state?.kind === "loading" && (
            <div
              role="status"
              className="space-y-3"
              aria-busy="true"
              aria-label="Loading the row"
            >
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          )}
          {state?.kind === "missing" && (
            <p className="text-sm text-muted-foreground">
              This row isn’t available. It may be older than the log keeps, or
              not one you can see.
            </p>
          )}
          {row && <RowDetails row={row} context={context} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
