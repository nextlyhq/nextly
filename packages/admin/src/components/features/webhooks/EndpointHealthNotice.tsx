"use client";

/**
 * The notice at the top of an endpoint's page while something about its
 * deliveries needs a person: it is failing and will be disabled, the site
 * disabled it, or it was enabled again and the events it missed can be
 * resent once. Nothing is drawn for an endpoint that is simply on or off.
 *
 * Each notice is a polite status region with its own heading, so it is read
 * without interrupting. What an act did is said through one visually hidden
 * polite region that stays mounted whatever the notice shows, so an outcome
 * is heard even when the notice that drew the button has gone.
 *
 * @module components/features/webhooks/EndpointHealthNotice
 */

import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  type AlertProps,
} from "@nextlyhq/ui";
import type React from "react";
import { useEffect, useId, useRef } from "react";

import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Power,
  Send,
} from "@admin/components/icons";
import { Link } from "@admin/components/ui/link";
import type { EndpointHealthActions } from "@admin/hooks/useEndpointHealthActions";
import { offerQuestion } from "@admin/hooks/useEndpointHealthActions";
import { formatDateTime } from "@admin/lib/dates/format";
import type { WebhookEndpointSummary } from "@admin/types/webhooks";

import { endpointHealth, missedEventsLabel, resendOffer } from "./status";

export interface EndpointHealthNoticeProps {
  webhook: WebhookEndpointSummary;
  actions: EndpointHealthActions;
  /** The endpoint's delivery log. */
  deliveriesHref: string;
  /**
   * The newest delivery that failed for good, as its log row reads, for a
   * failing endpoint; `null` when there is none or it hasn't loaded.
   */
  lastFailure: string | null;
}

export const EndpointHealthNotice: React.FC<EndpointHealthNoticeProps> = ({
  webhook,
  actions,
  deliveriesHref,
  lastFailure,
}) => {
  const regionRef = useRef<HTMLDivElement>(null);
  const resendRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const arrived = useRef(false);
  const { focus, focusDone } = actions;

  // On arriving at a page whose endpoint needs the person, the notice's
  // heading takes focus, ahead of the form's own first field: the notice is
  // the reason to be here, and on a phone the field would scroll it out of
  // view. Once only, and never over a focus an act asked for.
  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    if (focus === null) titleRef.current?.focus();
  });

  // Moves focus where the last act left the reader: to the offer after
  // Enable, to what the resend queued, or to this region when the notice
  // they were in has gone. Waits until the target is drawn.
  useEffect(() => {
    if (focus === null) return;
    const target =
      focus === "offer"
        ? resendRef.current
        : focus === "result"
          ? titleRef.current
          : regionRef.current;
    if (target === null) return;
    target.focus();
    focusDone();
  });

  return (
    <div
      ref={regionRef}
      tabIndex={-1}
      className="outline-none"
      data-testid="endpoint-health"
    >
      <NoticeBody
        webhook={webhook}
        actions={actions}
        deliveriesHref={deliveriesHref}
        lastFailure={lastFailure}
        resendRef={resendRef}
        titleRef={titleRef}
      />
      <div className="sr-only" role="status" aria-live="polite">
        {actions.announcement}
      </div>
    </div>
  );
};

interface NoticeBodyProps extends EndpointHealthNoticeProps {
  resendRef: React.RefObject<HTMLButtonElement | null>;
  /** The drawn notice's heading, which can take focus. */
  titleRef: React.RefObject<HTMLHeadingElement | null>;
}

/** The one notice the endpoint's state calls for, or nothing. */
function NoticeBody({
  webhook,
  actions,
  deliveriesHref,
  lastFailure,
  resendRef,
  titleRef,
}: NoticeBodyProps): React.JSX.Element | null {
  if (actions.resent !== null) {
    return (
      <Notice
        titleRef={titleRef}
        variant="success"
        icon={<CheckCircle2 className="h-4 w-4" />}
        title={`${missedEventsLabel(actions.resent)} queued`}
      >
        <p>
          They go out as new deliveries on the next pass and show in the
          delivery log.
        </p>
        <NoticeActions>
          <DeliveriesLink href={deliveriesHref} />
        </NoticeActions>
      </Notice>
    );
  }

  const offer = resendOffer(webhook);
  if (offer !== null && offer.missedEvents === 0) {
    // Nothing was missed, so there is nothing to resend; the one button ends
    // the offer, as declining does, so the server stops holding its window.
    return (
      <Notice
        titleRef={titleRef}
        variant="info"
        icon={<CheckCircle2 className="h-4 w-4" />}
        title={offerQuestion(0)}
      >
        <NoticeActions>
          <PendingButton
            ref={resendRef}
            size="sm"
            variant="outline"
            pending={actions.answering === "decline"}
            blocked={actions.answering !== null}
            pendingLabel="Closing…"
            onClick={actions.decline}
          >
            Done
          </PendingButton>
        </NoticeActions>
      </Notice>
    );
  }
  if (offer !== null) {
    const pending = actions.answering;
    return (
      <Notice
        titleRef={titleRef}
        variant="info"
        icon={<CheckCircle2 className="h-4 w-4" />}
        title={offerQuestion(offer.missedEvents)}
      >
        <p>
          Only events from while it was disabled, {formatDateTime(offer.from)}{" "}
          to {formatDateTime(offer.until)}, are resent, once, as new deliveries.
          Events delivered since you enabled it aren&rsquo;t resent.
        </p>
        <NoticeActions>
          <PendingButton
            ref={resendRef}
            size="sm"
            pending={pending === "resend"}
            blocked={pending !== null}
            pendingLabel="Resending…"
            onClick={actions.resend}
          >
            Resend missed events ({offer.missedEvents})
          </PendingButton>
          <PendingButton
            size="sm"
            variant="outline"
            pending={pending === "decline"}
            blocked={pending !== null}
            pendingLabel="Declining…"
            onClick={actions.decline}
          >
            Don&rsquo;t resend
          </PendingButton>
        </NoticeActions>
        <p className="text-muted-foreground">
          This is offered once. After you resend or decline, it isn&rsquo;t
          offered again.
        </p>
      </Notice>
    );
  }

  const health = endpointHealth(webhook);
  if (health.kind === "disabled-after-failing") {
    return (
      <Notice
        titleRef={titleRef}
        variant="warning"
        icon={<Power className="h-4 w-4" />}
        title="Disabled after failing"
      >
        <p>
          Nextly disabled this endpoint on {formatDateTime(health.at)}.{" "}
          {health.run === null
            ? "Every delivery to it had failed for more than a day."
            : `Every delivery since ${formatDateTime(health.run.since)} had failed, ${health.run.count} in a row, for more than a day.`}
        </p>
        <Details
          rows={[
            ["Last error", health.reason],
            [
              "Missed events",
              `${health.missedEvents} since it was disabled. Events are kept for the site's event retention, 30 days by default.`,
            ],
          ]}
        />
        <NoticeActions>
          <PendingButton
            size="sm"
            pending={actions.isEnabling}
            blocked={actions.isEnabling}
            pendingLabel="Enabling…"
            onClick={actions.enable}
          >
            Enable
          </PendingButton>
          <TestButton actions={actions} />
          <DeliveriesLink href={deliveriesHref} />
        </NoticeActions>
        <p>
          Missed events aren&rsquo;t resent unless you choose to. Once
          it&rsquo;s enabled, you can resend the{" "}
          {missedEventsLabel(health.missedEvents)}.
        </p>
      </Notice>
    );
  }

  if (health.kind === "failing") {
    const switchOffAt = formatDateTime(health.switchOffAt);
    return (
      <Notice
        titleRef={titleRef}
        variant="warning"
        icon={<AlertTriangle className="h-4 w-4" />}
        title={`Failing: will be disabled on ${switchOffAt}`}
      >
        <p>
          Every delivery since {formatDateTime(health.since)} has failed,{" "}
          {health.count} in a row. If none succeeds by {switchOffAt}, Nextly
          disables this endpoint and emails its creator and the people who
          manage webhooks.
        </p>
        <Details
          rows={[
            ...(lastFailure !== null
              ? ([["Last error", lastFailure]] as const)
              : []),
            ["Failing since", formatDateTime(health.since)],
          ]}
        />
        <NoticeActions>
          <TestButton actions={actions} />
          <DeliveriesLink href={deliveriesHref} />
        </NoticeActions>
        <p>
          One delivery that succeeds clears this. Test sends don&rsquo;t count
          either way.
        </p>
      </Notice>
    );
  }

  return null;
}

/** A notice: a polite status region named by its own heading. */
function Notice({
  variant,
  icon,
  title,
  titleRef,
  children,
}: {
  variant: NonNullable<AlertProps["variant"]>;
  icon: React.ReactNode;
  title: string;
  titleRef: React.RefObject<HTMLHeadingElement | null>;
  children: React.ReactNode;
}): React.JSX.Element {
  const titleId = useId();
  return (
    <Alert
      variant={variant}
      role="status"
      aria-labelledby={titleId}
      className="mb-6"
    >
      {icon}
      <div className="min-w-0 flex-1">
        <AlertTitle
          id={titleId}
          ref={titleRef}
          tabIndex={-1}
          className="outline-none"
        >
          {title}
        </AlertTitle>
        <AlertDescription className="grid gap-2 [overflow-wrap:anywhere]">
          {children}
        </AlertDescription>
      </div>
    </Alert>
  );
}

/** The notice's facts, as term and value; one column on a phone. */
function Details({
  rows,
}: {
  rows: ReadonlyArray<readonly [string, string]>;
}): React.JSX.Element {
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
      {rows.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="font-medium">{term}</dt>
          <dd className="mb-1 min-w-0 sm:mb-0">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function NoticeActions({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

/** Send test, with its pending state. */
function TestButton({
  actions,
}: {
  actions: EndpointHealthActions;
}): React.JSX.Element {
  return (
    <PendingButton
      size="sm"
      variant="outline"
      pending={actions.isTesting}
      blocked={actions.isTesting}
      pendingLabel="Sending…"
      onClick={actions.sendTest}
    >
      <Send className="h-4 w-4" />
      Send test
    </PendingButton>
  );
}

function DeliveriesLink({ href }: { href: string }): React.JSX.Element {
  return (
    <Link
      href={href}
      className="inline-flex min-h-6 items-center gap-1 text-sm text-foreground underline underline-offset-4 hover:decoration-2"
    >
      View deliveries
      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
    </Link>
  );
}

/**
 * A button that shows `pendingLabel` while its act runs and refuses a press
 * while `blocked`. It stays focusable rather than `disabled`, so a keyboard
 * reader's focus is not dropped mid-act; `aria-disabled` says it is held.
 */
const PendingButton = ({
  ref,
  pending,
  blocked,
  pendingLabel,
  onClick,
  children,
  size,
  variant,
}: {
  ref?: React.Ref<HTMLButtonElement>;
  pending: boolean;
  blocked: boolean;
  pendingLabel: string;
  onClick: () => void;
  children: React.ReactNode;
  size: "sm";
  variant?: "outline";
}): React.JSX.Element => (
  <Button
    ref={ref}
    type="button"
    size={size}
    variant={variant}
    aria-disabled={blocked || undefined}
    onClick={() => {
      if (blocked) return;
      onClick();
    }}
  >
    {pending ? pendingLabel : children}
  </Button>
);
