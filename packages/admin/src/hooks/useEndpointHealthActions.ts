"use client";

/**
 * The way back for an endpoint that is failing or that the site disabled:
 * Enable, Send test, and the answer to the resend offer that follows Enable.
 *
 * Its own hook, as deleting and the secret's actions are: each act has a
 * pending state, refuses a second press while it runs, says its outcome in a
 * toast and, through `announcement`, in the page's own polite status region,
 * and says where focus goes next, so the notice that draws them only renders.
 *
 * @module hooks/useEndpointHealthActions
 */

import { useCallback, useState } from "react";

import {
  formatStatusCode,
  testNotSentWords,
} from "@admin/components/features/webhooks/deliveryStatus";
import {
  endpointHealth,
  missedEventsLabel,
  resendOffer,
} from "@admin/components/features/webhooks/status";
import { toast } from "@admin/components/ui";
import { useDeliveries } from "@admin/hooks/queries/useDeliveries";
import {
  useDeclineMissedEvents,
  useResendMissedEvents,
  useTestEndpoint,
  useUpdateWebhook,
} from "@admin/hooks/queries/useWebhooks";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";
import { formatDateTime } from "@admin/lib/dates/format";
import type { WebhookEndpointSummary } from "@admin/types/webhooks";

/**
 * Endpoints enabled on another screen whose resend offer has not been shown
 * yet. The Webhooks list enables one and opens its page; the page takes the
 * mark once, to move focus to the offer and say it, as Enable on the page
 * itself does. Held in memory only: a reload shows the offer, unannounced.
 */
const offersJustOpened = new Set<string>();

/** Mark `id` as just enabled with a resend offer, for its page to say once. */
export function markOfferJustOpened(id: string): void {
  offersJustOpened.add(id);
}

/** Whether `id` was just enabled elsewhere; reading it clears the mark. */
function takeOfferJustOpened(id: string): boolean {
  return offersJustOpened.delete(id);
}

/** Where focus should go after an act, read once by the notice. */
export type EndpointHealthFocus = "offer" | "result" | "notice" | null;

/** Which answer to the offer is being sent, if any. */
export type OfferAnswer = "resend" | "decline";

export interface EndpointHealthActions {
  enable: () => void;
  /**
   * Says what an Enable made elsewhere on the page (the form's switch) opened,
   * and moves focus to it, as the notice's own Enable does.
   */
  enabled: (result: WebhookEndpointSummary) => void;
  isEnabling: boolean;
  sendTest: () => void;
  isTesting: boolean;
  resend: () => void;
  decline: () => void;
  /** The answer in flight; both buttons refuse while it is set. */
  answering: OfferAnswer | null;
  /** How many deliveries the resend queued, once it has. */
  resent: number | null;
  /** The last outcome, for the page's polite status region. */
  announcement: string;
  focus: EndpointHealthFocus;
  /** The notice calls this once it has moved focus. */
  focusDone: () => void;
}

/** "Enabled. Resend the 14 missed events?", the offer's own words. */
export function offerQuestion(missedEvents: number): string {
  if (missedEvents === 0) {
    return "Enabled. No events were missed while it was disabled.";
  }
  return missedEvents === 1
    ? "Enabled. Resend the 1 missed event?"
    : `Enabled. Resend the ${missedEvents} missed events?`;
}

/** What the acts share: the polite announcement and where focus goes next. */
interface Announcer {
  announcement: string;
  say: (message: string) => void;
  focus: EndpointHealthFocus;
  setFocus: (focus: EndpointHealthFocus) => void;
}

function useAnnouncer(): Announcer {
  const [announcement, setAnnouncement] = useState("");
  const [focus, setFocus] = useState<EndpointHealthFocus>(null);
  const say = useCallback((message: string) => {
    // The same words twice in a row are told apart by a trailing no-break
    // space, since a region whose text does not change is not read again.
    setAnnouncement(previous =>
      previous === message ? `${message}\u00a0` : message
    );
  }, []);
  return { announcement, say, focus, setFocus };
}

/** A failed act, said in a toast and in the polite region alike. */
function sayFailure(
  say: (message: string) => void,
  title: string,
  err: Error
): void {
  const message = apiErrorMessage(err);
  toast.error(title, { description: message });
  say(`${title}. ${message}`);
}

/**
 * An offer opened by Enable on the list is said once here, on arrival, and
 * takes focus. The mark is read in a state initializer, so on the first
 * render only, and said once a read of the endpoint carries the offer: a
 * page visited before draws its older read (still disabled) first, from the
 * cache, and the fresh one after.
 */
function useArrivalFromList(
  id: string,
  webhook: WebhookEndpointSummary | null,
  { say, setFocus }: Announcer
): void {
  const [arrivedFromEnable] = useState(() => takeOfferJustOpened(id));
  const [said, setSaid] = useState(false);
  if (!arrivedFromEnable || said || webhook === null) return;
  const offer = resendOffer(webhook);
  if (offer === null) return;
  setSaid(true);
  say(offerQuestion(offer.missedEvents));
  setFocus("offer");
}

/** Enable, and what it opened. */
function useEnable(
  webhook: WebhookEndpointSummary | null,
  { say, setFocus }: Announcer
): Pick<EndpointHealthActions, "enable" | "enabled" | "isEnabling"> {
  const update = useUpdateWebhook();
  const enabled = useCallback(
    (result: WebhookEndpointSummary) => {
      const offer = resendOffer(result);
      say(
        offer === null ? "Endpoint enabled." : offerQuestion(offer.missedEvents)
      );
      setFocus(offer === null ? "notice" : "offer");
    },
    [say, setFocus]
  );
  const enable = useCallback(() => {
    if (webhook === null || update.isPending) return;
    const name = webhook.name;
    update.mutate(
      { id: webhook.id, input: { enabled: true } },
      {
        onSuccess: result => {
          toast.success("Endpoint enabled", {
            description: `"${name}" receives new events again.`,
          });
          enabled(result);
        },
        onError: err => sayFailure(say, "Could not enable the endpoint", err),
      }
    );
  }, [enabled, say, update, webhook]);
  return { enable, enabled, isEnabling: update.isPending };
}

/** Send test, which never changes the endpoint's state. */
function useSendTest(
  webhook: WebhookEndpointSummary | null,
  { say }: Announcer
): Pick<EndpointHealthActions, "sendTest" | "isTesting"> {
  const test = useTestEndpoint();
  const sendTest = useCallback(() => {
    if (webhook === null || test.isPending) return;
    // A test is never a delivery the endpoint's state counts, so a disabled
    // one stays disabled; say so rather than let it look fixed.
    const note = webhook.enabled ? "" : " A test doesn’t enable the endpoint.";
    test.mutate(webhook.id, {
      onSuccess: result => {
        // Kept back by the site's environment: why, and no failure.
        const notSent = testNotSentWords(result, webhook);
        if (notSent !== undefined) {
          toast.info(notSent.title, { description: notSent.description });
          say(`${notSent.title}. ${notSent.description}`);
          return;
        }
        const delivered = result.delivered;
        const title = delivered
          ? "Test event delivered"
          : "Test event not delivered";
        const description = delivered
          ? `Responded ${result.statusCode} in ${result.latencyMs}ms.${note}`
          : (result.error ?? "The endpoint did not accept the event.");
        (delivered ? toast.success : toast.error)(title, { description });
        say(`${title}. ${description}`);
      },
      onError: err => sayFailure(say, "Could not send test event", err),
    });
  }, [say, test, webhook]);
  return { sendTest, isTesting: test.isPending };
}

/** Resend or Don't resend: one answer at a time, each sent once. */
function useOfferAnswer(
  webhook: WebhookEndpointSummary | null,
  { say, setFocus }: Announcer
): Pick<EndpointHealthActions, "resend" | "decline" | "answering" | "resent"> {
  const resendMutation = useResendMissedEvents();
  const declineMutation = useDeclineMissedEvents();
  const [answering, setAnswering] = useState<OfferAnswer | null>(null);
  const [resent, setResent] = useState<number | null>(null);
  const offer = webhook === null ? null : resendOffer(webhook);

  const resend = useCallback(() => {
    if (webhook === null || offer === null || answering !== null) return;
    setAnswering("resend");
    resendMutation.mutate(webhook.id, {
      onSuccess: result => {
        setResent(result.resent);
        toast.success(`Resending ${missedEventsLabel(result.resent)}`, {
          description: `Only events from ${formatWindow(offer)}.`,
        });
        say(`${missedEventsLabel(result.resent)} queued.`);
        setFocus("result");
      },
      onError: err =>
        sayFailure(say, "Could not resend the missed events", err),
      onSettled: () => setAnswering(null),
    });
  }, [answering, offer, resendMutation, say, setFocus, webhook]);

  const decline = useCallback(() => {
    if (webhook === null || offer === null || answering !== null) return;
    setAnswering("decline");
    declineMutation.mutate(webhook.id, {
      onSuccess: () => {
        setFocus("notice");
        // With nothing missed, closing the notice is the whole answer.
        if (offer.missedEvents === 0) {
          say("Closed. Nothing was missed.");
          return;
        }
        const description =
          "The endpoint stays enabled. This offer isn’t made again.";
        toast.success("Missed events won’t be resent", { description });
        say(`Missed events won’t be resent. ${description}`);
      },
      onError: err => sayFailure(say, "Could not decline the resend", err),
      onSettled: () => setAnswering(null),
    });
  }, [answering, declineMutation, offer, say, setFocus, webhook]);

  return { resend, decline, answering, resent };
}

/**
 * `id` is the page's endpoint, known before it loads; `webhook` is `null`
 * while it loads, and every act refuses until it has arrived, since each
 * names it in what it says.
 */
export function useEndpointHealthActions(
  id: string,
  webhook: WebhookEndpointSummary | null
): EndpointHealthActions {
  const announcer = useAnnouncer();
  useArrivalFromList(id, webhook, announcer);
  const { setFocus } = announcer;
  const focusDone = useCallback(() => setFocus(null), [setFocus]);
  return {
    ...useEnable(webhook, announcer),
    ...useSendTest(webhook, announcer),
    ...useOfferAnswer(webhook, announcer),
    announcement: announcer.announcement,
    focus: announcer.focus,
    focusDone,
  };
}

/** The window the missed events come from, for the resend's toast. */
function formatWindow(offer: { from: string; until: string }): string {
  return `${formatDateTime(offer.from)} to ${formatDateTime(offer.until)}`;
}

/**
 * A failing endpoint's newest delivery that failed for good, as its log row
 * reads it ("500 · exhausted after 6 attempts"), for the failing notice; read
 * only while the endpoint is failing, and `null` otherwise or until it loads.
 */
export function useFailingLastError(
  id: string,
  webhook: WebhookEndpointSummary | null
): string | null {
  const failing =
    webhook !== null && endpointHealth(webhook).kind === "failing";
  const newest = useDeliveries(
    id,
    { status: "failed", limit: 1 },
    { enabled: failing }
  );
  const row = failing ? newest.data?.items[0] : undefined;
  if (row === undefined) return null;
  const parts = [
    row.lastStatusCode === null ? "" : formatStatusCode(row.lastStatusCode),
    row.lastError ?? "",
  ].filter(part => part !== "");
  return parts.length > 0 ? parts.join(" · ") : null;
}
