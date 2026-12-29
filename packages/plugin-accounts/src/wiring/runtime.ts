import {
  UnrecoverableJobError,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";

import { readAccountPrincipals } from "../core/adapter";
import type { AccountsCore, OneTimeSecrets } from "../core/ports";
import type {
  AccountPrincipals,
  AccountsEvents,
  FlowDeps,
} from "../flows/deps";
import type { PasswordPacer } from "../flows/pacer";
import {
  carriesSecrets,
  fieldsFromSecrets,
  sentWithoutOnceExpired,
  type SecretKind,
  withoutSecrets,
} from "../flows/secret-fields";
import { sweepUnverifiedAccounts } from "../flows/sweep-unverified";
import { ACCOUNT_PRINCIPAL } from "../http/principal";
import type { AccountsSettings } from "../settings";
import { sweepKnownBrowsers } from "../storage/known-browsers";
import { sweepPendingChanges } from "../storage/pending-changes";
import {
  emailSentBy,
  recordEmailSent,
  sweepSentEmails,
} from "../storage/sent-emails";
import { sweepSessions } from "../storage/sessions";

import {
  emailVariables,
  templateSlug,
  templateSlugWithoutCode,
} from "./emails";
import {
  SEND_EMAIL_JOB,
  type QueuedAccountsEmail,
  type SendAttempt,
} from "./jobs";

/**
 * The plugin's events on core's bus: the plain emit every listener in this
 * process hears, and the durable record core hands each `onDurable`
 * subscriber until that subscriber has it.
 */
export function accountsEvents(
  ctx: Pick<PluginContext, "events">
): AccountsEvents {
  return {
    emit: (name, payload) => ctx.events.emit(name, payload),
    emitDurable: (name, payload, options) =>
      ctx.events.emitDurable(name, payload, options),
  };
}

/**
 * A flow's deps from the plugin's context: its database, core's helpers,
 * the site's settings, mail queued as a job, events on core's bus, and the
 * plugin's own pacer, which times core's checks across requests.
 */
export function flowDepsFor(
  ctx: PluginContext,
  settings: AccountsSettings,
  core: AccountsCore,
  pacer: PasswordPacer,
  db: PluginContext["db"] = ctx.db
): FlowDeps {
  return {
    db,
    dialect: ctx.dialect,
    core,
    settings,
    mail: {
      // The job holds the email without its secrets, each queued by the ref
      // core derives it again by at send time: the jobs table never holds a
      // live link or code, queued, sent or failed.
      queue: async email => {
        await ctx.services.jobs.queue({
          task: SEND_EMAIL_JOB,
          input: { email: withoutSecrets(email) },
        });
      },
    },
    events: accountsEvents(ctx),
    principals: accountPrincipals(ctx),
    ...(ctx.audit === undefined ? {} : { audit: ctx.audit }),
    pacer,
    logger: { warn: (message, context) => ctx.logger.warn(message, context) },
    now: () => new Date(),
  };
}

/** What sending a queued email needs of the plugin's context. */
export type EmailContext = Pick<PluginContext, "db" | "dialect"> & {
  services: {
    email: Pick<PluginContext["services"]["email"], "sendWithTemplate">;
  };
};

/**
 * What a send needs to put a queued email's secrets back: core's secrets,
 * which derive each again from its ref, the site's pages their links land
 * on, and where to say an email whose secret is gone was not sent.
 */
export interface SecretsAtSend {
  secrets: Pick<OneTimeSecrets, "reveal">;
  settings: Pick<AccountsSettings, "origin" | "pages">;
  logger: FlowDeps["logger"];
}

/**
 * Core's record of the plugin's people, as the flows report to it: an
 * account by its id, under the plugin's own kind.
 */
export function accountPrincipals(ctx: PluginContext): AccountPrincipals {
  return {
    reportDeleted: async (accountId, tx) => {
      await readAccountPrincipals(ctx).reportDeleted(
        { kind: ACCOUNT_PRINCIPAL, id: accountId },
        { tx }
      );
    },
  };
}

/**
 * Sends a queued email through core's email service, with its kind's
 * template, once per job: a retry of a job whose email went sends nothing,
 * and a send that went is recorded straight after. Throws when it did not
 * go, so the runner tries again. A crash between the send and its record,
 * or a provider that took the email and answered a failure, can still send
 * it twice; only a key core's email service passes on could close that.
 *
 * Its secrets are derived again from their refs for this attempt alone,
 * and never leave it: an error that names one is thrown with it blanked
 * out, as the runner keeps the error on the job's row.
 *
 * Each secret is judged on its own, by core, at this attempt:
 *
 * - Every one works: the email is sent whole.
 * - The link works and only the code beside it has expired, as when the job
 *   queue ran too late for it: the email is sent with its link alone, by a
 *   template that says nothing of a code.
 * - The link has expired: nothing is sent, and the job fails at once, with a
 *   code saying so, since no retry brings the link back and someone is
 *   waiting for an email that will not come.
 * - Any secret was spent or replaced: nothing is sent, and the job ends. A
 *   newer email carries what works now, or nothing is left to do, so there
 *   is nothing for an operator to mend; the log says which and why.
 */
export async function sendQueuedEmail(
  ctx: EmailContext,
  email: QueuedAccountsEmail,
  attempt: SendAttempt,
  atSend: SecretsAtSend
): Promise<void> {
  if (await emailSentBy(ctx.db, attempt.jobId)) return;
  const revealed = await revealSecrets(email, attempt, atSend);
  if (revealed === null) return;
  let sent: { success: boolean };
  try {
    // Names the account the email is to, so core erases the delivery
    // record with the account when it is reported deleted; an invitation
    // to an address with no account names nobody.
    sent = await ctx.services.email.sendWithTemplate(
      revealed.slug,
      email.to,
      emailVariables({ ...email, ...revealed.fields }),
      email.accountId === null
        ? undefined
        : { person: { kind: ACCOUNT_PRINCIPAL, id: email.accountId } }
    );
  } catch (error) {
    throw new Error(
      blankedOut(
        error instanceof Error ? error.message : String(error),
        revealed.secrets
      )
    );
  }
  if (!sent.success) throw new Error(`The ${email.kind} email did not send.`);
  await recordEmailSent(ctx.db, ctx.dialect, attempt.jobId, attempt.now);
  if (revealed.leftOut.length > 0) {
    atSend.logger.warn(
      "[accounts] an email was sent without its code, which expired before the job queue ran",
      {
        kind: email.kind,
        accountId: email.accountId,
        leftOut: revealed.leftOut,
      }
    );
  }
}

/**
 * The code a job fails with when its email's link expired before it could
 * be sent: kept on the job's row and in the failed-job alert.
 */
export const EMAIL_LINK_EXPIRED = "ACCOUNTS_EMAIL_LINK_EXPIRED";

/** What a send puts back in a queued email, and the template it goes by. */
interface RevealedEmail {
  slug: string;
  fields: Record<string, string>;
  /** The secrets themselves, to blank out of an error. */
  secrets: string[];
  /** The fields left out, their secrets expired. */
  leftOut: string[];
}

/** A secret core would not hand back, and why. */
interface UnusableSecret {
  field: string;
  reason: "invalid" | "expired" | "spent";
}

/**
 * A queued email's secret fields, rebuilt from their refs; null, logged,
 * when one was spent or replaced, so the email is not to be sent. Every
 * secret is asked for before any of this is decided, so an expired one
 * never hides that another was replaced. An email that carries no secret
 * has none, and a row queued before secrets were queued by ref still holds
 * its own.
 *
 * @throws UnrecoverableJobError when the link the email is for has expired
 */
async function revealSecrets(
  email: QueuedAccountsEmail,
  attempt: SendAttempt,
  atSend: SecretsAtSend
): Promise<RevealedEmail | null> {
  const { kind } = email;
  const whole = templateSlug(kind);
  if (!carriesSecrets(kind) || email.refs === undefined)
    return { slug: whole, fields: {}, secrets: [], leftOut: [] };

  const secrets: Record<string, string> = {};
  const unusable: UnusableSecret[] = [];
  for (const [field, ref] of Object.entries(email.refs)) {
    const revealed = await atSend.secrets.reveal({ ref });
    if (revealed.ok) secrets[field] = revealed.secret;
    else unusable.push({ field, reason: revealed.reason });
  }
  const leftOut = unusable.map(({ field }) => field);
  const stops = unusable.filter(
    ({ field, reason }) =>
      reason !== "expired" || !sentWithoutOnceExpired(kind, field)
  );
  if (stops.length > 0) {
    notSent(email, kind, attempt, stops, atSend.logger);
    return null;
  }

  return {
    slug: leftOut.length === 0 ? whole : templateSlugWithoutCode(kind),
    fields: fieldsFromSecrets(atSend.settings, kind, secrets, leftOut),
    secrets: Object.values(secrets),
    leftOut,
  };
}

/**
 * Logs why an email was not sent, naming no secret, and fails its job when
 * the reason is that its link expired first. Any secret known to be spent or
 * replaced ends the job quietly, however late: what mattered has been done
 * since, or a newer email's job says how that one went.
 *
 * It only chooses how the job ends: the email is not sent either way.
 *
 * @throws UnrecoverableJobError when the link has expired
 */
function notSent(
  email: QueuedAccountsEmail,
  kind: SecretKind,
  attempt: SendAttempt,
  stops: readonly UnusableSecret[],
  logger: FlowDeps["logger"]
): void {
  const about = { kind, accountId: email.accountId, unusable: stops };
  const superseded = stops.some(
    ({ field, reason }) =>
      reason === "spent" ||
      (reason === "invalid" &&
        !mayBeRemoved(email.refsExpireAt?.[field], attempt.now))
  );
  if (superseded) {
    logger.warn(
      "[accounts] a queued email was not sent: its secret can no longer be used",
      about
    );
    return;
  }
  logger.warn(
    "[accounts] a queued email was not sent: its link expired before the job queue ran",
    about
  );
  throw new UnrecoverableJobError(EMAIL_LINK_EXPIRED);
}

/** How long past its expiry core keeps a secret, and says `expired` of it, before removing it. */
const EXPIRED_KEPT_MS = 24 * 60 * 60 * 1000;

/**
 * Whether core may have removed a secret that expired at `expiresAt`, so its
 * `invalid` no longer means the secret was replaced. Until then core says
 * `expired` of an expired one. False for a job queued with no time.
 */
function mayBeRemoved(expiresAt: string | undefined, now: Date): boolean {
  return (
    expiresAt !== undefined &&
    now.getTime() > Date.parse(expiresAt) + EXPIRED_KEPT_MS
  );
}

/** The text with every secret in it blanked out. */
function blankedOut(text: string, secrets: readonly string[]): string {
  return secrets.reduce(
    (blanked, secret) => blanked.split(secret).join("[secret]"),
    text
  );
}

/** How long a send is remembered: a week, long past any retry of its job. */
const SENT_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** One pass of every sweep the plugin's tables need. */
export async function sweepAll(
  deps: Pick<FlowDeps, "db" | "settings" | "now" | "events" | "principals">,
  now: Date
): Promise<void> {
  await sweepSessions(deps.db, now);
  await sweepKnownBrowsers(deps.db, now, deps.settings.knownBrowsers.days);
  await sweepPendingChanges(deps.db, now);
  await sweepSentEmails(deps.db, new Date(now.getTime() - SENT_KEPT_MS));
  await sweepUnverifiedAccounts({ ...deps, now: () => now });
}
