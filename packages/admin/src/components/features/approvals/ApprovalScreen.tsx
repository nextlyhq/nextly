"use client";

/**
 * The approval page's screen (@experimental): a page of its own, apart from
 * the admin's frame, since it is opened from a link on a phone or in a
 * browser to answer one request. A bar with the site's mark, its name and who
 * is signed in, and one card: the request (the site it would run on, who
 * asks and what, its detail, who it is for, whether it can be undone, and
 * its full list one tap away), then either the two answers or how it stands.
 *
 * "Don't allow" comes before "Approve" in the reading order, and neither is
 * focused when the page opens. No answer is offered until the request's
 * words are on screen. While an answer is sent both are disabled, and once
 * it is answered focus moves to the box that says how the request stands.
 */
import { Avatar, AvatarFallback, Button, Skeleton } from "@nextlyhq/ui";
import type { JSX, ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";

import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Folder,
  Hourglass,
  Key,
  Loader2,
  Undo,
  User,
  XCircle,
} from "@admin/components/icons";
import { ThemeAwareLogo } from "@admin/components/shared/ThemeAwareLogo";
import { ROUTES } from "@admin/constants/routes";
import { UI } from "@admin/constants/ui";
import { cn } from "@admin/lib/utils";
import type { ApprovalPageView } from "@admin/services/approvalsApi";

import {
  askedFromLine,
  boxOf,
  environmentMark,
  HAND_OVER_WORDS,
  headingOf,
  isDimmed,
  requestListOf,
  tapNotUsed,
  type ApprovalResult,
  type ApprovalTimes,
  type RanRow,
} from "./approval-words";
import type { ApprovalChoice, ApprovalPageState } from "./useApprovalRequest";

/** A person's initials, for their avatar: "Sara Malik" → "SM". */
function initialsOf(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(word => word.charAt(0).toUpperCase())
    .join("");
}

/** The page's own bar: the site's mark, its name, and who is signed in. */
function ApprovalBar({
  site,
  signedInAs,
}: {
  site: string;
  signedInAs: string | null;
}): JSX.Element {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border bg-background px-5">
      {/* The way back to the admin, since this page draws none of its
          navigation. */}
      <a
        href={ROUTES.DASHBOARD}
        className="rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <ThemeAwareLogo
          boxed
          alt="Go to the admin"
          className="size-[26px] rounded-[5px]"
        />
      </a>
      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
        {site}
      </span>
      {signedInAs === null ? null : (
        <Avatar
          size="sm"
          className="text-foreground"
          role="img"
          aria-label={`Signed in as ${signedInAs}`}
        >
          <AvatarFallback
            className="bg-transparent text-xs font-semibold"
            aria-hidden="true"
          >
            {initialsOf(signedInAs)}
          </AvatarFallback>
        </Avatar>
      )}
    </header>
  );
}

/** The page's frame: its bar, and one card centred under it. */
export function ApprovalFrame({
  site,
  signedInAs,
  children,
}: {
  site: string;
  signedInAs: string | null;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="admin-page-container flex min-h-full flex-col">
      <ApprovalBar site={site} signedInAs={signedInAs} />
      <main className="flex flex-1 items-start justify-center px-4 pt-5 pb-8 sm:pt-10 sm:pb-12">
        <div className="grid w-full max-w-[460px] content-start gap-4 rounded-xl border border-border bg-card p-5 text-card-foreground sm:p-6">
          {children}
        </div>
      </main>
    </div>
  );
}

const HEADING =
  "text-xl leading-[27px] font-semibold tracking-[-0.02em] text-balance text-foreground focus:outline-none";
const META = "text-[12.5px] leading-[18px] text-muted-foreground";

/** The edge, surface and icon colour of each kind of result box. */
const TONES: Readonly<
  Record<ApprovalResult["tone"], { box: string; icon: string }>
> = {
  done: { box: "border-success-border", icon: "text-success-text" },
  refused: { box: "border-border", icon: "text-muted-foreground" },
  withdrawn: { box: "border-border", icon: "text-muted-foreground" },
  expired: {
    box: "border-warning-border bg-warning-surface",
    icon: "text-warning-text",
  },
  warning: {
    box: "border-warning-border bg-warning-surface",
    icon: "text-warning-text",
  },
  running: { box: "border-border", icon: "text-info-text" },
};

/** Each kind of result box's icon. */
function ResultIcon({ tone }: { tone: ApprovalResult["tone"] }): JSX.Element {
  const className = cn("size-5", TONES[tone].icon);
  if (tone === "done")
    return <CheckCircle2 className={className} aria-hidden />;
  if (tone === "refused") return <XCircle className={className} aria-hidden />;
  if (tone === "withdrawn") return <Undo className={className} aria-hidden />;
  if (tone === "expired")
    return <Hourglass className={className} aria-hidden />;
  if (tone === "running") {
    // It turns slowly, and stays still for people who turn motion off.
    return (
      <Loader2
        className={cn(
          className,
          "motion-safe:animate-spin motion-safe:[animation-duration:2s]"
        )}
        aria-hidden
      />
    );
  }
  return <AlertTriangle className={className} aria-hidden />;
}

/**
 * How the request stands, as a status the screen reader announces. It takes
 * focus once a decision is answered, so it is reachable without a tab stop.
 */
function ResultBox({
  result,
  extra,
  focusOn,
}: {
  result: ApprovalResult;
  /** A line added under the box's own, where a tap didn't count. */
  extra: string | null;
  /** Changes each time focus should move to the box. */
  focusOn: number;
}): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Not as the page opens: only once an answer came back, whether the box
    // was already there or the answer brought it.
    if (focusOn > 0) box.current?.focus();
  }, [focusOn]);
  return (
    <div
      ref={box}
      role="status"
      tabIndex={-1}
      data-tone={result.tone}
      className={cn(
        "grid grid-cols-[20px_minmax(0,1fr)] gap-x-2.5 gap-y-1 rounded-lg border p-3.5 text-sm leading-5 focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        TONES[result.tone].box
      )}
    >
      <ResultIcon tone={result.tone} />
      <b className="font-semibold text-foreground">{result.title}</b>
      {[...result.lines, ...(extra === null ? [] : [extra])].map(line => (
        <p
          key={line}
          className="col-start-2 text-[13px] leading-[19px] text-muted-foreground"
        >
          {line}
        </p>
      ))}
    </div>
  );
}

/** The site the request would run on, with its environment's mark. */
function EnvironmentLine({ view }: { view: ApprovalPageView }): JSX.Element {
  const live = view.environment === "production";
  let host = "";
  try {
    host = new URL(view.link).host;
  } catch {
    // A link that isn't a full address names no host; the mark stands alone.
  }
  return (
    <div
      className={cn(
        "inline-flex items-center gap-2 text-xs font-semibold tracking-[.04em]",
        live ? "text-danger-text" : "text-muted-foreground"
      )}
    >
      <span className="size-2 rounded-full bg-current" aria-hidden="true" />
      {environmentMark(view.environment)}
      {host === "" ? null : (
        <span className="font-mono font-medium tracking-normal text-foreground">
          {host}
        </span>
      )}
    </div>
  );
}

/** One fact under the heading, with its icon. */
function Fact({
  icon,
  children,
  warn = false,
  quiet = false,
}: {
  icon: ReactNode;
  children: ReactNode;
  warn?: boolean;
  /**
   * A request that ended: the fact in the muted text colour, its warning
   * included, as nothing is left to warn about. A colour, not opacity, so
   * the text keeps its contrast in both schemes.
   */
  quiet?: boolean;
}): JSX.Element {
  const alarm = warn && !quiet;
  return (
    <li
      className={cn(
        "flex items-start gap-2",
        alarm
          ? "font-medium text-danger-text"
          : quiet
            ? "text-muted-foreground"
            : "text-foreground"
      )}
    >
      <span
        className={cn(
          "mt-0.5 shrink-0 [&>svg]:size-4",
          alarm ? "text-danger-text" : "text-muted-foreground"
        )}
        aria-hidden="true"
      >
        {icon}
      </span>
      <span>{children}</span>
    </li>
  );
}

/** What the request would do, a row each. */
function PlanRows({ lines }: { lines: readonly string[] }): JSX.Element {
  return (
    <>
      {lines.map((line, index) => (
        <div
          key={`${line}-${index}`}
          className="border-t border-border px-3 py-[7px] text-foreground first:border-t-0"
        >
          {line}
        </div>
      ))}
    </>
  );
}

/** Each operation of a run that stopped part-way, marked by whether it ran. */
function RanRows({ rows }: { rows: readonly RanRow[] }): JSX.Element {
  return (
    <>
      {rows.map((row, index) => (
        <div
          key={`${row.label}-${index}`}
          className="flex justify-between gap-3 border-t border-border px-3 py-[7px] first:border-t-0"
        >
          <span className="text-foreground">{row.label}</span>
          <span className="whitespace-nowrap text-muted-foreground">
            {`${row.mark} `}
            <span aria-hidden="true">{row.ran ? "✓" : "–"}</span>
          </span>
        </div>
      ))}
    </>
  );
}

/** The list toggle's words for a run's marks. */
const RAN_WORDS = {
  show: "Show which ran",
  hide: "Hide which ran",
  region: "Which ran",
};

/** The list toggle's words for a plan of `count` lines. */
function planWords(count: number): typeof RAN_WORDS {
  return {
    show: `Show all ${count}`,
    hide: "Hide the list",
    region: `All ${count}`,
  };
}

/** The list behind the request, one tap away: what it would do, or which ran. */
function RequestList({ view }: { view: ApprovalPageView }): JSX.Element | null {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const list = requestListOf(view);
  if (list === null) return null;
  const words = list.kind === "ran" ? RAN_WORDS : planWords(list.lines.length);
  return (
    <>
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 h-8 gap-1.5 px-2 text-[13px]"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(previous => !previous)}
        >
          <ChevronDown
            className={cn(
              "size-3.5 transition-transform motion-reduce:transition-none",
              open && "rotate-180"
            )}
            aria-hidden
          />
          {open ? words.hide : words.show}
        </Button>
      </div>
      {open ? (
        <div
          id={listId}
          role="region"
          aria-label={words.region}
          tabIndex={0}
          className="max-h-[220px] overflow-auto rounded-lg border border-border text-[12.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {list.kind === "ran" ? (
            <RanRows rows={list.rows} />
          ) : (
            <PlanRows lines={list.lines} />
          )}
        </div>
      ) : null}
    </>
  );
}

/** The request's own words: where, who asks and what, and its facts. */
function RequestWords({
  view,
  times,
}: {
  view: ApprovalPageView;
  times: ApprovalTimes;
}): JSX.Element {
  const dim = isDimmed(view);
  return (
    <>
      <EnvironmentLine view={view} />
      {/* An ended request is quietened in the muted text colour, never faded
          with opacity: opacity took the red warning below AA contrast. */}
      <h1 tabIndex={-1} className={cn(HEADING, dim && "text-muted-foreground")}>
        {headingOf(view)}
      </h1>
      <ul className="m-0 grid list-none gap-1.5 p-0 text-sm leading-5">
        {view.summary.detail === null ? null : (
          <Fact icon={<Folder />} quiet={dim}>
            {view.summary.detail}
          </Fact>
        )}
        <Fact icon={<User />} quiet={dim}>
          For {view.for} · requested {times.requested}
        </Fact>
        {view.summary.cannotBeUndone ? (
          <Fact icon={<AlertTriangle />} warn quiet={dim}>
            This can’t be undone
          </Fact>
        ) : null}
      </ul>
      <RequestList view={view} />
    </>
  );
}

/** "Don't allow" and "Approve", or "Don't allow" alone while an approval can't be taken. */
function Answers({
  canApprove,
  busy,
  onDecide,
}: {
  canApprove: boolean;
  busy: ApprovalChoice | null;
  onDecide: (choice: ApprovalChoice) => void;
}): JSX.Element {
  const spinner = (
    <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden />
  );
  return (
    <div className="grid grid-cols-2 gap-2.5">
      <Button
        type="button"
        variant="outline"
        className="h-11 justify-center px-3"
        disabled={busy !== null}
        onClick={() => onDecide("refuse")}
      >
        {busy === "refuse" ? spinner : null}
        Don’t allow
      </Button>
      {canApprove ? (
        <Button
          type="button"
          className="h-11 justify-center px-3"
          disabled={busy !== null}
          onClick={() => onDecide("approve")}
        >
          {busy === "approve" ? spinner : null}
          Approve
        </Button>
      ) : null}
    </div>
  );
}

/** A card with a heading, a line, and one way on. */
function PlainCard({
  title,
  line,
  action,
}: {
  title: string;
  line: string;
  action: ReactNode;
}): JSX.Element {
  return (
    <>
      <h1 tabIndex={-1} className={HEADING}>
        {title}
      </h1>
      <p className="text-sm leading-5 text-muted-foreground">{line}</p>
      <div>{action}</div>
    </>
  );
}

/** The way back to the admin, as a small button. */
function ToTheAdmin(): JSX.Element {
  return (
    <Button
      asChild
      variant="outline"
      size="sm"
      className="h-8 px-3 text-[13px]"
    >
      <a href={ROUTES.DASHBOARD}>Go to the admin</a>
    </Button>
  );
}

/** The request's outline while it is read: shapes, one line, no answers. */
function LoadingCard(): JSX.Element {
  return (
    <div className="grid gap-4" aria-busy="true">
      <Skeleton still className="h-3 w-36" />
      <div className="grid gap-2">
        <Skeleton still className="h-5 w-full" />
        <Skeleton still className="h-5 w-3/4" />
      </div>
      <div className="grid gap-2">
        <Skeleton still className="h-4 w-2/3" />
        <Skeleton still className="h-4 w-1/2" />
      </div>
      <p role="status" className={META}>
        Loading the request…
      </p>
    </div>
  );
}

/** The card for a request the page can't show: its reason, and one way on. */
function UnshownCard({
  state,
  onRetry,
}: {
  state: Exclude<ApprovalPageState, { kind: "own" | "loading" }>;
  onRetry: () => void;
}): JSX.Element {
  if (state.kind === "load-failed") {
    return (
      <PlainCard
        title="Couldn’t load this request"
        line="Check your connection, then try again. Nothing has been decided."
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 px-3 text-[13px]"
            onClick={onRetry}
          >
            Try again
          </Button>
        }
      />
    );
  }
  return state.kind === "not-found" ? (
    <PlainCard
      title="This request can’t be found"
      line="Check that the link is complete. Nothing has been decided."
      action={<ToTheAdmin />}
    />
  ) : (
    <PlainCard
      title="This request isn’t for you"
      line={`Only the person it was made for can answer it. You’re signed in as ${state.signedInAs}.`}
      action={<ToTheAdmin />}
    />
  );
}

/**
 * The key an approved request made, shown once with a copy button and a
 * plain warning that it won't be shown again. It lives in the page's state
 * only: leaving or reloading the page drops it for good.
 */
function KeyHandOver({ secret }: { secret: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  const titleId = useId();
  const copy = (): void => {
    void navigator.clipboard.writeText(secret).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), UI.COPY_FEEDBACK_TIMEOUT_MS);
    });
  };
  return (
    <section
      aria-labelledby={titleId}
      className="grid gap-2 rounded-lg border border-warning-border bg-warning-surface p-3.5"
    >
      <h2
        id={titleId}
        className="flex items-center gap-2 text-sm font-semibold text-foreground"
      >
        <Key className="size-4 text-warning-text" aria-hidden />
        {HAND_OVER_WORDS.title}
      </h2>
      <p className="text-[13px] leading-[19px] font-medium text-warning-text">
        {HAND_OVER_WORDS.warning}
      </p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-2 font-mono text-[12.5px] break-all text-foreground">
          {secret}
        </code>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          className="shrink-0"
          onClick={copy}
          aria-label={copied ? HAND_OVER_WORDS.copied : HAND_OVER_WORDS.copy}
        >
          {copied ? (
            <Check className="size-4 text-success-text" aria-hidden />
          ) : (
            <Copy className="size-4" aria-hidden />
          )}
        </Button>
      </div>
      <p className="text-[13px] leading-[19px] text-muted-foreground">
        {HAND_OVER_WORDS.next}
      </p>
    </section>
  );
}

/**
 * The key to show beside the request, or null: only beside a request that ran, since the key is
 * answered once, with the decision.
 */
function shownKeyOf(
  state: Extract<ApprovalPageState, { kind: "own" }>
): string | null {
  return state.handOver !== null && state.view.state === "ran"
    ? state.handOver.key
    : null;
}

/** The person's own request: its words, how it stands, and the answers while it waits. */
function OwnRequest({
  state,
  busy,
  answered,
  times,
  site,
  onDecide,
}: {
  state: Extract<ApprovalPageState, { kind: "own" }>;
  busy: ApprovalChoice | null;
  answered: number;
  times: ApprovalTimes;
  site: string;
  onDecide: (choice: ApprovalChoice) => void;
}): JSX.Element {
  const { view } = state;
  const secret = shownKeyOf(state);
  const result = boxOf(view, state.blocked, times, site, secret !== null);
  const extra =
    state.tapped === null ? null : tapNotUsed(state.tapped, view, times);
  return (
    <>
      <RequestWords view={view} times={times} />
      {result === null ? null : (
        <ResultBox result={result} extra={extra} focusOn={answered} />
      )}
      {secret === null ? null : <KeyHandOver secret={secret} />}
      {view.state === "approved" && !view.running && state.blocked === null ? (
        // Approved, but its run was never taken up. Approving again resumes
        // it: the decision route runs an approval the same person left behind.
        <>
          {state.sendFailed ? (
            <p role="alert" className="text-sm leading-5 text-danger-text">
              It may not have started. Check your connection, then try again.
            </p>
          ) : null}
          <Button
            type="button"
            className="h-11 justify-center px-3"
            disabled={busy !== null}
            onClick={() => onDecide("approve")}
          >
            {busy === "approve" ? (
              <Loader2
                className="size-4 motion-safe:animate-spin"
                aria-hidden
              />
            ) : null}
            Start it now
          </Button>
        </>
      ) : null}
      {view.state === "waiting" ? (
        <>
          {state.sendFailed ? (
            <p role="alert" className="text-sm leading-5 text-danger-text">
              Your answer may not have been sent. Check your connection, then
              try again.
            </p>
          ) : null}
          <p className={META}>{askedFromLine(view, times)}</p>
          <Answers
            canApprove={state.blocked === null}
            busy={busy}
            onDecide={onDecide}
          />
        </>
      ) : null}
    </>
  );
}

/**
 * The card for where the page stands.
 *
 * @experimental
 */
export function ApprovalCard({
  state,
  busy,
  answered,
  times,
  site,
  onDecide,
  onRetry,
}: {
  state: ApprovalPageState;
  busy: ApprovalChoice | null;
  answered: number;
  /** The request's times in the site's clock; null until it is read. */
  times: ApprovalTimes | null;
  /** The site's name, for "ask an owner of …". */
  site: string;
  onDecide: (choice: ApprovalChoice) => void;
  onRetry: () => void;
}): JSX.Element {
  if (state.kind === "loading") return <LoadingCard />;
  if (state.kind !== "own") {
    return <UnshownCard state={state} onRetry={onRetry} />;
  }
  if (times === null) return <LoadingCard />;
  return (
    <OwnRequest
      state={state}
      busy={busy}
      answered={answered}
      times={times}
      site={site}
      onDecide={onDecide}
    />
  );
}
