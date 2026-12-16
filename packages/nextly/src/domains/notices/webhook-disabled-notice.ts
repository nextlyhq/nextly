/**
 * The alert a webhook endpoint the site is giving up on raises: one per
 * endpoint, for everyone who may manage webhooks (the endpoint's creator
 * among them while they still may), at warning level, never critical.
 *
 * It has two states, one item throughout, named by the run of failures it is
 * about (when its first failure was):
 *
 * - **failing**: the run has lasted twelve hours with no delivery arriving,
 *   so the endpoint will be disabled on a date unless one does. In the app
 *   only. Worked out when read, by the same mark the endpoint's own page
 *   shows, so it appears at hour twelve whether or not a delivery was tried.
 * - **disabled**: the site disabled it after a day of failing. Recorded once
 *   the switch-off has committed, and never for one rolled back; the
 *   switch-off's transaction fixes the endpoint's open "delivery failed"
 *   alerts, which this one stands for. Its one email is the switch-off's
 *   own, which always goes, so this alert sends none.
 *
 * Neither can be marked Done while it is open. It clears itself when its
 * problem does: the endpoint is enabled (in the enabling transaction), a
 * delivery arrives (the run ends), or the endpoint is deleted. Each of those
 * is also found when anyone's alerts are read, so an alert never outlives
 * its problem because a path forgot to say so.
 *
 * A failure added to the run, or an event missed while it is off, only
 * moves the counts the alert shows: it is rewritten in place, keeping its
 * read state. Going from failing to disabled reports it anew. Counting the
 * missed events reads the outbox, so a read of the Inbox counts them only
 * when it writes the alert: when what is wrong changed, or five minutes on.
 *
 * The alert names the address's host only, never its path or query, which
 * often carry the receiver's secret; the endpoint's page shows the whole
 * address to people who may manage webhooks.
 *
 * Registered by the webhooks registration (`register-webhooks`).
 *
 * @module domains/notices/webhook-disabled-notice
 */
import { z } from "zod";

import { container } from "../../di/container";
import type { Logger } from "../../services/shared";
import { errorForLog } from "../media/remove-stored-files";
import {
  WEBHOOK_DELIVERY_FAILED_NOTICE,
  webhookHost,
} from "../webhooks/delivery-failed-notice";
import { failingMark, SWITCH_OFF_AFTER_MS } from "../webhooks/delivery-policy";
import type {
  WebhookEndpointService,
  WebhookEndpointState,
} from "../webhooks/services/webhook-endpoint-service";

import { defineNoticeKind, type OperationalNoticeKind } from "./notice-kinds";
import type { NoticesCloser, NoticesService } from "./notices-service";

/** What the alert keeps of an endpoint marked failing. */
const failingData = z.object({
  state: z.literal("failing"),
  name: z.string(),
  /** The host the endpoint sends to, without its path or query. */
  host: z.string(),
  /** When the run's first failure was, as an ISO time. */
  since: z.string(),
  /** How many of its deliveries in a row have failed for good so far. */
  failures: z.number().int(),
});

/** What the alert keeps of an endpoint the site disabled. */
const disabledData = z.object({
  state: z.literal("disabled"),
  name: z.string(),
  host: z.string(),
  since: z.string(),
  failures: z.number().int(),
  /** When the site disabled it, as an ISO time. */
  at: z.string(),
  /** The last delivery's error, in the switch-off's fixed words. */
  reason: z.string(),
  /** Events it missed since, which can be resent once it is enabled. */
  missed: z.number().int(),
});

const webhookDisabledData = z.discriminatedUnion("state", [
  failingData,
  disabledData,
]);

export type WebhookDisabledNoticeData = z.infer<typeof webhookDisabledData>;

/** An instant as the alert writes it, in UTC: "28 Nov, 18:30 UTC". */
function written(iso: string): string {
  const text = new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(iso));
  return `${text} UTC`;
}

/** `n` of a thing, singular for one. */
function counted(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`;
}

/**
 * When a failing endpoint will be disabled, in words, read now by the
 * delivery policy's own mark: "on" a day after its run began, or "at its
 * next failure" once that day has passed.
 */
function disabledWhen(since: string): string {
  const start = new Date(since);
  const now = new Date();
  // A run read before its twelfth hour has no mark yet; the day is the rule.
  const at =
    failingMark({ since: start }, now)?.switchOffAt ??
    new Date(start.getTime() + SWITCH_OFF_AFTER_MS);
  return at.getTime() <= now.getTime()
    ? "at its next failure"
    : `on ${written(at.toISOString())}`;
}

/** The alert's text, from its snapshot. */
export function webhookDisabledWords(data: WebhookDisabledNoticeData): {
  title: string;
  body: string;
} {
  if (data.state === "failing") {
    return {
      title: `Webhook failing: ${data.name}`,
      body: `Will be disabled ${disabledWhen(data.since)} unless a delivery succeeds. ${counted(data.failures, "delivery has", "deliveries in a row have")} failed for good since ${written(data.since)}.`,
    };
  }
  return {
    title: `Webhook disabled: ${data.name}`,
    body: `${data.host} · failing since ${written(data.since)} · last error ${data.reason} · ${counted(data.missed, "missed event", "missed events")}, which you can resend once it's enabled.`,
  };
}

/** An endpoint's page in the admin, as a path. */
function endpointPath(webhookId: string): string {
  return `/admin/settings/webhooks/edit/${encodeURIComponent(webhookId)}`;
}

/** The endpoint service, when the install has one. */
function endpoints(): WebhookEndpointService | undefined {
  return container.has("webhookEndpointService")
    ? container.get<WebhookEndpointService>("webhookEndpointService")
    : undefined;
}

/** The notices service, when the install has one. */
function notices(): NoticesService | undefined {
  return container.has("noticesService")
    ? container.get<NoticesService>("noticesService")
    : undefined;
}

/** An endpoint the site has disabled and nobody has enabled since. */
function stillDisabled(endpoint: WebhookEndpointState): boolean {
  return (
    endpoint.switchedOff !== null &&
    endpoint.switchedOff.until === null &&
    !endpoint.enabled
  );
}

/**
 * What the alert says of an endpoint as it is read now, with the run it is
 * named by, or `null` while it has no problem the alert is about. Read from
 * the endpoint's own marks, so the alert and the endpoint's page never
 * disagree about whether it is failing or disabled. `missed` is the events
 * a disabled one missed, which only a full read of it counts.
 */
function webhookProblem(
  endpoint: WebhookEndpointState,
  missed: number
): { occurrence: string; data: WebhookDisabledNoticeData } | null {
  const host = webhookHost(endpoint.urlPrefix);
  if (stillDisabled(endpoint) && endpoint.switchedOff !== null) {
    const off = endpoint.switchedOff;
    const since = (off.failingSince ?? off.at).toISOString();
    return {
      occurrence: since,
      data: {
        state: "disabled",
        name: endpoint.name,
        host,
        since,
        failures: off.failures ?? 0,
        at: off.at.toISOString(),
        reason: off.reason,
        missed,
      },
    };
  }
  if (endpoint.failing !== null) {
    const since = endpoint.failing.since.toISOString();
    return {
      occurrence: since,
      data: {
        state: "failing",
        name: endpoint.name,
        host,
        since,
        failures: endpoint.failing.count,
      },
    };
  }
  return null;
}

/**
 * Each endpoint still there, with its page: one read of their states, which
 * never counts missed events, since a list of alerts only needs to know
 * which still exist.
 */
async function endpointLinks(
  ids: readonly string[]
): Promise<Map<string, string>> {
  const service = endpoints();
  if (service === undefined) return new Map();
  const states = await service.endpointStates(ids);
  return new Map(states.map(state => [state.id, endpointPath(state.id)]));
}

/**
 * Of these endpoints, those whose problem is over: deleted, gone, or
 * neither failing nor disabled now. One read of their states, run on every
 * read of the Inbox, so it never counts missed events: whether a problem is
 * over does not depend on them. Without the endpoint service, none: an
 * alert is never closed on a guess.
 */
async function endpointsFixed(ids: readonly string[]): Promise<Set<string>> {
  const service = endpoints();
  if (service === undefined) return new Set();
  const standing = new Set(
    (await service.endpointStates(ids))
      .filter(state => webhookProblem(state, 0) !== null)
      .map(state => state.id)
  );
  return new Set(ids.filter(id => !standing.has(id)));
}

/**
 * Record an endpoint's alert for its run, and close any it had for an
 * earlier run that no read saw end: one alert per endpoint.
 */
async function recordProblem(
  inbox: NoticesService,
  webhookId: string,
  occurrence: string,
  data: WebhookDisabledNoticeData
): Promise<void> {
  await inbox.recordForAudience({
    kind: WEBHOOK_DISABLED_NOTICE,
    subjectId: webhookId,
    occurrence,
    data,
    // The site's own finding, not anyone's act.
    actor: null,
  });
  await inbox.resolve({
    kind: WEBHOOK_DISABLED_NOTICE,
    subjectId: webhookId,
    exceptOccurrence: occurrence,
  });
}

/**
 * What each install's last check recorded, and when: a check that finds the
 * same problems as one recorded in the last five minutes writes nothing,
 * and counts no missed events. Kept per notices service, so a new install
 * starts afresh.
 */
const lastRecorded = new WeakMap<object, { report: string; at: number }>();

/**
 * Each install's check in flight: reads arriving while one runs wait on it
 * rather than start their own, so many people's Inboxes polled at once ask
 * the database once.
 */
const checking = new WeakMap<object, Promise<void>>();

/** How long an unchanged report is not recorded again. */
const UNCHANGED_FOR_MS = 5 * 60_000;

/**
 * Record the alert, as it stands now, for every endpoint failing or
 * disabled: what a read of anyone's alerts asks first. One read of the
 * endpoints that can have a problem, filtered in the database, so a hundred
 * healthy endpoints cost what none do. Reads arriving while a check runs
 * share it. One that fails is logged by each read waiting on it, then
 * forgotten, so the next read checks again.
 */
async function checkEndpoints(): Promise<void> {
  const service = endpoints();
  const inbox = notices();
  if (service === undefined || inbox === undefined) return;
  const running = checking.get(inbox);
  if (running !== undefined) return running;
  const check = recordProblems(service, inbox).finally(() => {
    checking.delete(inbox);
  });
  checking.set(inbox, check);
  return check;
}

/**
 * The check itself. The problems are read from the endpoints' states, with
 * no missed events, so the report compared is about what is wrong and
 * since when: a missed count that moves never forces a write. It is
 * written only when that changed, or five minutes on, so a person given
 * the permission since receives it; only then is a disabled endpoint read
 * in full, counting its missed events by their one definition.
 */
async function recordProblems(
  service: WebhookEndpointService,
  inbox: NoticesService
): Promise<void> {
  const problems = (await service.troubledEndpoints()).flatMap(endpoint => {
    const problem = webhookProblem(endpoint, 0);
    return problem === null ? [] : [{ id: endpoint.id, ...problem }];
  });
  const report = JSON.stringify(problems);
  const last = lastRecorded.get(inbox);
  if (
    last !== undefined &&
    last.report === report &&
    Date.now() - last.at < UNCHANGED_FOR_MS
  ) {
    return;
  }
  for (const problem of problems) {
    const current =
      problem.data.state === "disabled"
        ? await withMissedEvents(service, problem.id)
        : problem;
    if (current === null) continue;
    await recordProblem(inbox, problem.id, current.occurrence, current.data);
  }
  lastRecorded.set(inbox, { report, at: Date.now() });
}

/**
 * A disabled endpoint's problem read in full, with the events it missed
 * counted; `null` once it is gone or its problem is over.
 */
async function withMissedEvents(
  service: WebhookEndpointService,
  webhookId: string
): Promise<{ occurrence: string; data: WebhookDisabledNoticeData } | null> {
  const endpoint = await service.getEndpoint(webhookId);
  return endpoint === null
    ? null
    : webhookProblem(endpoint, endpoint.switchedOff?.missedEvents ?? 0);
}

export const WEBHOOK_DISABLED_NOTICE: OperationalNoticeKind<WebhookDisabledNoticeData> =
  defineNoticeKind<WebhookDisabledNoticeData>({
    key: "webhooks.disabled",
    // A site problem: an alert, open until fixed. A warning, never critical:
    // one receiver stops getting events, and nothing on the site is down.
    intent: "operational",
    critical: false,
    label: "Webhook disabled",
    subjectType: "webhook",
    data: webhookDisabledData,
    render: data => webhookDisabledWords(data),
    link: endpointLinks,
    // Every super admin, and everyone who may manage webhooks: the
    // endpoint's creator is among them while they still may.
    audience: { action: "update", resource: "webhooks" },
    resolve: endpointsFixed,
    // Failing is found only by reading: nothing happens at hour twelve.
    check: checkEndpoints,
    // A count that moved is the same problem; failing to disabled is not.
    quietRepeat: (standing, next) => standing.state === next.state,
    // Its one email is the switch-off's, sent to everyone who may manage
    // webhooks whatever they chose, since the events it misses can expire.
    // The reason names no time: how long events are kept is the site's own
    // setting (or for good), which this declaration, made before any config
    // is read, cannot know; the email itself says how long.
    channels: {
      inApp: true,
      email: "always",
      emailAlwaysReason:
        "Always sent: a disabled webhook's missed events can expire before they're resent.",
      emailTiming: "immediate",
    },
  });

/** An endpoint the site has just disabled, as its switch-off tells it. */
export interface WebhookSwitchOff {
  webhookId: string;
  name: string;
  /** The address's scheme, host and start of path; never the address. */
  urlPrefix: string;
  at: Date;
  reason: string;
  failures: number;
  failingSince: Date;
}

/** Whether a writer can fix alerts in place: a select and a counted update. */
function canClose(tx: object): tx is NoticesCloser {
  const writer: { select?: unknown; updateCount?: unknown } = tx;
  return (
    typeof writer.select === "function" &&
    typeof writer.updateCount === "function"
  );
}

/** What runs once the current transaction commits: the adapter's. */
interface AfterCommit {
  afterCommit(
    effect: () => unknown,
    onDeferredFailure?: (error: unknown) => void
  ): Promise<void>;
}

/**
 * What the endpoint's transactions tell the alert. Each call is made inside
 * the transaction, so what it writes stands or falls with it.
 */
export interface WebhookDisabledAlerts {
  /**
   * Whether the notices table is known to exist, probed now if not: asked
   * before a transaction that will fix the alert opens, since inside it the
   * pool is never asked.
   */
  ready(): Promise<void>;
  /**
   * The site disabled the endpoint, in `tx`: its open "delivery failed"
   * alerts are fixed in it, and the "Webhook disabled" alert is recorded
   * for everyone once it commits, never for a switch-off rolled back. The
   * people it reaches are read on the pool, which a transaction must not
   * wait on, so the alert is recorded just after the commit; one lost there
   * (the process stopping between the two) is recorded by the next read of
   * anyone's alerts.
   */
  switchedOff(tx: object, switchOff: WebhookSwitchOff): Promise<void>;
  /**
   * The endpoint was enabled or disabled by a person, or deleted, in `tx`:
   * its alert, failing or disabled, is fixed in it.
   */
  fixed(tx: object, webhookId: string): Promise<void>;
}

/** The installed logger, when there is one. */
function installedLogger(): Pick<Logger, "warn"> | undefined {
  return container.has("logger")
    ? container.get<Pick<Logger, "warn">>("logger")
    : undefined;
}

/**
 * The alerts as the installed notices service records and fixes them,
 * warning through `logger`, or the installed one when none is given.
 */
export function webhookDisabledAlerts(
  given?: Pick<Logger, "warn">
): WebhookDisabledAlerts {
  const logger = given ?? installedLogger();
  return {
    async ready() {
      await notices()?.ready();
    },
    async switchedOff(tx, switchOff) {
      const inbox = notices();
      if (inbox === undefined) return;
      if (canClose(tx)) {
        // In the switch-off's transaction: the disabled alert stands for
        // these from the moment the switch-off does.
        await inbox.resolve(
          {
            kind: WEBHOOK_DELIVERY_FAILED_NOTICE,
            subjectId: switchOff.webhookId,
          },
          tx
        );
      }
      if (!container.has("adapter")) return;
      const since = switchOff.failingSince.toISOString();
      const record = () =>
        recordProblem(inbox, switchOff.webhookId, since, {
          state: "disabled",
          name: switchOff.name,
          host: webhookHost(switchOff.urlPrefix),
          since,
          failures: switchOff.failures,
          at: switchOff.at.toISOString(),
          reason: switchOff.reason,
          // Nothing is missed yet at the moment it is disabled.
          missed: 0,
        });
      await container
        .get<AfterCommit>("adapter")
        .afterCommit(record, error =>
          logger?.warn(
            "A disabled webhook's alert could not be recorded; the next read of the Inbox records it",
            { webhookId: switchOff.webhookId, error: errorForLog(error) }
          )
        );
    },
    async fixed(tx, webhookId) {
      const inbox = notices();
      if (inbox === undefined || !canClose(tx)) return;
      await inbox.resolve(
        { kind: WEBHOOK_DISABLED_NOTICE, subjectId: webhookId },
        tx
      );
    },
  };
}
