/**
 * Email Service
 *
 * Central orchestration layer for email sending. Resolves providers
 * (DB default > code-first config), resolves templates (DB > code-first
 * overrides), handles variable interpolation, layout composition,
 * and delegates to the appropriate provider adapter (SMTP, Resend,
 * SendLayer).
 *
 * @module services/email/email-service
 * @since 1.0.0
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { RequestActor } from "../../../auth/request-actor";
import { toDbError } from "../../../database/errors";
import { getDialectTables } from "../../../database/index";
import { getStaticRelations } from "../../../database/static-relations";
import { NextlyError } from "../../../errors";
import {
  getFilterRegistry,
  FilterSeams,
  type EmailPayloadFilterValue,
  type EmailFilterContext,
  type EmailAfterSendValue,
} from "../../../filters";
import { env } from "../../../lib/env";
import { getBaseUrl } from "../../../lib/get-base-url";
import { maskingServiceLogger } from "../../../observability/mask-emails";
import {
  linkedTransaction,
  type LinkedTransaction,
} from "../../../plugins/database/plugin-transaction-link";
import {
  isStaffPersonId,
  principalRefOf,
  staffPerson,
  staffPersonOf,
} from "../../../plugins/principals/ref";
import { getPrincipalKind } from "../../../plugins/principals/registry";
import type { PrincipalRef } from "../../../plugins/principals/types";
import type { TxOption } from "../../../plugins/security/one-time-secrets";
import type { EmailTemplateRecord } from "../../../schemas/email-templates/types";
import type { Logger } from "../../../services/shared";
import { BaseService } from "../../../shared/base-service";
import { assertNoOpenTransaction } from "../../../shared/lib/open-transaction";
import { runReadsInTransaction } from "../../../shared/lib/read-transaction-scope";
import { requireFilterValue } from "../../../shared/lib/require-filter-value";
import {
  afterCommit,
  runAdapterTransaction,
} from "../../../shared/lib/run-adapter-transaction";
import { rowLockServer } from "../../audit/audit-log-writer";
import {
  type PrincipalDigestDb,
  principalDigestTablesOf,
  readPrincipalDigests,
} from "../../audit/principal-digest";
import {
  ruleNamedBy,
  type EmailRule,
  type EmailRuleSource,
} from "../../environments/catch-all/email-rule";
import type { HeldGate } from "../../environments/held/gate";
import { pluginSettingsSecrets } from "../../plugins/settings-service";
import { warnQuietly } from "../../retention/safe-log";
import {
  deliveryFailureOf,
  isRecognisedMessageId,
  mailboxOf,
  refusedMailboxes,
  messageIdWithoutRecipients,
  type DeliveryTemplateVersion,
  type EmailDeliveryInput,
  type ProviderSource,
  type EmailDeliveryRecipientKind,
} from "../delivery-record";
import { EmailErrorCode } from "../errors";
import {
  type EmailFailure,
  noAnswerFailure,
  withEmailFailure,
} from "../failure";
import { describeProviderFailure } from "../provider-definition";
import { cancelQueuedEmailAsPerson } from "../queued-cancel";
import {
  recordQueuedEmailActivity,
  type QueuedEmailOperation,
} from "../queued-email-activity";
import { warnAboutLateQueuedEmail } from "../queued-email-warning";
import { retryQueuedEmailAsPerson } from "../queued-retry";
import {
  emailQueueTableFor,
  heldKeyMeets,
  type HeldPageDb,
  holdQueuedEmail,
  type QueuedEmail,
  type QueuedEmailInput,
  type QueuedEmailState,
  type QueuedMessage,
  queuedEmailState,
  type StoredQueuedEmail,
  storeQueuedEmail,
} from "../queued-send";
import {
  comparableMailbox,
  type FinalRecipient,
  recipientDigesterOf,
} from "../queued-send-changes";
import { type QueuedEmailStatus, readQueuedEmails } from "../queued-send-read";
import { secretsOfTemplate, withoutSecrets } from "../secret-values";
import {
  assertIdempotencyKey,
  CORE_KEY_SCOPE,
  sendKeyOf,
  type HeldClaim,
} from "../send-claims";
import {
  CALL_DEADLINE_MS,
  LEASE_LIMIT_MS,
  LEASE_RENEWAL_MS,
} from "../send-timing";
import {
  renderTemplateFrom,
  renderTemplateReplyTo,
  withTemplateCopies,
} from "../template-envelope";
import { templateCaused } from "../template-failure";
import {
  CODE_TEMPLATE_KEYS,
  sendSource,
  storedVersionDigest,
  versionOf,
} from "../template-ownership";
import type {
  EmailConfig,
  EmailProviderAdapter,
  EmailSendAttachmentInput,
  ResolvedAttachment,
} from "../types";
import { storedFormat } from "../written/fields";

import { getAttachmentLimits } from "./attachment-limits";
import type {
  AttachmentMediaRecord,
  ResolveAttachmentsDeps,
} from "./attachment-resolver";
import {
  assertAttachableFiles,
  resolveAttachments,
} from "./attachment-resolver";
import type { EmailDeliveryService } from "./email-delivery-service";
import { getEmailProviderRegistry } from "./email-provider-registry";
import type { EmailProviderService } from "./email-provider-service";
import type { EmailTemplateService } from "./email-template-service";
import {
  createLogProvider,
  LOG_PROVIDER_TYPE,
  logProviderConfigFor,
} from "./providers/log-provider";
import {
  type CallOutcome,
  pendingEnvelope,
  sendResultOf,
  slotsOf,
} from "./recipient-outcomes";
import {
  assertSendable,
  assertSendableReplyTo,
  declaredMaxTo,
  filteredToList,
  firstAddress,
  recipientsOf,
  messagesFor,
  toAddressList,
  toCatchAll,
  type SendEnvelope,
  type SendMessage,
} from "./recipients";
import { DEFAULT_APP_NAME } from "./render-template";
import {
  answeredFailure,
  type EmailSendOutcome,
  inProgressFailure,
  notAcceptedFailure,
  refusalOf,
  refusedRecipients,
  refusedRecordError,
  type RefusedRecipient,
  thrownFailure,
} from "./send-failures";
import {
  checkedExclusions,
  type Excluded,
  finalRecipients,
  leaveOutExcluded,
  repeatedOutcomes,
  unknownOutcomes,
} from "./send-recipient-report";
import {
  mergeTemplateAttachments,
  templateDefaultAttachments,
} from "./template-attachment-merge";
import { htmlToText, validateTemplateVariables } from "./template-engine";

/**
 * Dependencies needed to resolve attachments from the media library.
 * Injected into `EmailService` so the service doesn't need to know
 * which concrete `MediaService` / storage adapter is in use.
 */
export interface EmailAttachmentSource {
  findMedia: (mediaId: string) => Promise<AttachmentMediaRecord | null>;
  readBytes: (storagePath: string) => Promise<Buffer>;
  /** @experimental A collection's ready private file, for `{ file }` attachments. */
  readFile?: ResolveAttachmentsDeps["readFile"];
}

// ============================================================
// Email Service
// ============================================================

/**
 * The plain-text alternative a send ships: the caller's own text, else one
 * derived from the HTML.
 */
function plainTextOf(options: { plainText?: string; html: string }): string {
  return options.plainText?.trim()
    ? options.plainText
    : htmlToText(options.html);
}

/**
 * Every address a message actually went to, with the line it was on.
 *
 * The delivery log answers questions about a PERSON, and a person copied on a
 * message received it exactly as the primary recipient did — so recording only
 * `to` would answer "no record" for someone holding the message in their
 * inbox. The adapter is handed `cc` and `bcc`, so these are addresses that were
 * really dispatched to rather than ones that were merely requested.
 *
 * Read from the FILTERED payload, because `email.beforeSend` may add or remove
 * recipients and the log has to describe what was sent, not what was asked for.
 *
 * Duplicates are collapsed: the same address on two lines is one mailbox, and
 * two rows would double every count taken from this table.
 */
function deliveryRecipients(payload: {
  to: readonly string[];
  cc?: string[];
  bcc?: string[];
}): Array<{ to: string; recipientKind: EmailDeliveryRecipientKind }> {
  // Recorded as the MAILBOX, not the string the caller wrote. A provider
  // dispatches `Display Name <user@example.com>` to `user@example.com`, and so
  // does the person asking support whether a message arrived -- a hash of the
  // display form answers "no record" for a message that was sent. Nodemailer
  // reports refusals as bare mailboxes too, so the same normalisation is what
  // lets a refused recipient be matched at all.
  const seen = new Set<string>();
  const recipients: Array<{
    to: string;
    recipientKind: EmailDeliveryRecipientKind;
  }> = [];

  const add = (address: string, recipientKind: EmailDeliveryRecipientKind) => {
    const mailbox = mailboxOf(address);
    const key = mailbox.toLowerCase();
    if (key === "" || seen.has(key)) return;
    seen.add(key);
    recipients.push({ to: mailbox, recipientKind });
  };

  for (const address of payload.to) add(address, "to");
  for (const address of payload.cc ?? []) add(address, "cc");
  for (const address of payload.bcc ?? []) add(address, "bcc");

  return recipients;
}

/** What a send, or one message of it, reports to the caller. */
type SendOutcome = EmailSendOutcome;

/**
 * A template's fields as the editor holds them, saved or not: what a test of
 * the on-screen version sends instead of the stored ones. An absent field is
 * the stored one. A written email's format and blocks are among them, and
 * its HTML is written from the blocks on screen when it renders.
 */
export type TemplateTestDraft = Partial<
  Pick<
    EmailTemplateRecord,
    | "subject"
    | "preheader"
    | "htmlContent"
    | "plainTextContent"
    | "useLayout"
    | "layoutId"
    | "fromOverride"
    | "replyTo"
    | "providerId"
    | "attachments"
    | "format"
    | "blocks"
  >
>;

/** Who would deliver a send: the provider, named as the admin names it. */
export interface TestDelivery {
  /** The provider's own name, or its kind's label for one set in code. */
  provider: string;
  /** The provider kind, such as `smtp` or `log`. */
  type: string;
  /** False for the log provider, which writes the email to the server log and delivers nothing. */
  delivers: boolean;
  /**
   * @experimental The email rule of the site's environment the send follows,
   * where it sends otherwise than as addressed: the log on a local site, the
   * catch-all address on a staging site. Absent where it sends as addressed,
   * as a production site does.
   */
  rule?: EmailRule;
}

/**
 * The envelope that goes out under `rule`: to its catch-all address alone,
 * naming who it was meant for, under a rule that has one; else as addressed.
 */
function envelopeUnder(
  rule: EmailRule | undefined,
  envelope: SendEnvelope
): SendEnvelope {
  return rule?.route === "catch-all"
    ? toCatchAll(envelope, {
        address: rule.address,
        environment: rule.environment,
      })
    : envelope;
}

/**
 * The mailboxes a message sent in place of `addressed` names in its body
 * (`envelopeUnder`), or none for one that went as addressed.
 */
function namedRecipientsOf(
  sent: SendEnvelope,
  addressed: SendEnvelope
): string[] {
  return sent === addressed
    ? []
    : recipientsOf(addressed).map(({ address }) => mailboxOf(address));
}

/** Who delivers a send through `provider`, under `rule`. */
function testDeliveryOf(
  provider: { providerName: string; providerType: string },
  rule: EmailRule | undefined
): TestDelivery {
  return {
    provider: provider.providerName,
    type: provider.providerType,
    delivers: provider.providerType !== LOG_PROVIDER_TYPE,
    ...ruleNamedBy(rule),
  };
}

/** A provider kind as the admin names it, or the kind itself when unknown. */
function providerLabel(type: string): string {
  const registry = getEmailProviderRegistry();
  return registry.has(type) ? registry.get(type).label : type;
}

/** The stored template with the draft's fields over it. */
function withDraft(
  stored: EmailTemplateRecord,
  draft: TemplateTestDraft
): EmailTemplateRecord {
  const fields = Object.fromEntries(
    Object.entries(draft).filter(([, value]) => value !== undefined)
  );
  return { ...stored, ...fields };
}

/** A template send's own provider, addresses, attachments and identity. */
interface TemplateSendOptions {
  providerId?: string;
  from?: string;
  replyTo?: string;
  cc?: string[];
  bcc?: string[];
  attachments?: EmailSendAttachmentInput[];
  /**
   * @experimental The plugin-defined person `to` is, by kind and id, so
   * the delivery record names them and their deletion report erases it.
   */
  person?: PrincipalRef;
  /** @experimental Send this message once for the key (see `send`). */
  idempotencyKey?: string;
  /** @experimental Leave these recipients out (see `send`). */
  excludeRecipients?: readonly string[];
}

/** What one message's dispatch needs beyond the message itself. */
interface DispatchContext {
  adapter: EmailProviderAdapter;
  providerType: string;
  resolvedProviderId?: string;
  providerId?: string;
  templateSlug?: string;
  /** The template version sent, `none`, or undefined when not known. */
  templateVersion?: DeliveryTemplateVersion;
  /** The send's secrets, blanked out of a provider's failure wherever it is written. */
  secrets: readonly string[];
  /**
   * The recipients a message sent to a catch-all address names in its body,
   * where they are no longer among its own: a provider's id is checked
   * against them as against its recipients.
   */
  namedRecipients: readonly string[];
  /** The queued email this send is an attempt of. */
  queuedId?: string;
  person: PrincipalRef | null;
  resolvedAttachments?: ResolvedAttachment[];
  /** The claim a keyed send holds, and the key its calls are derived from. */
  keyed?: KeyedSend;
  /** Runs, or queues, the `email.afterSend` actions for this message. */
  afterSend: (value: EmailAfterSendValue) => Promise<void>;
  /**
   * Writes, or keeps for the claim's commit, this message's delivery
   * records. Never throws.
   */
  record: (rows: EmailDeliveryInput[]) => Promise<void>;
}

/** A keyed send's claim, while it sends. */
interface KeyedSend {
  claim: HeldClaim;
  /** Push the claim's lease on, before each provider call. */
  renew(): Promise<void>;
}

/**
 * What a dispatch knows once the provider has answered: its verdict, and the
 * response once it has been built. Shared with the catch, so a throw in the
 * bookkeeping after the answer reports what the provider said.
 */
interface DispatchState {
  verdict?: boolean;
  dispatched?: SendOutcome;
}

/** The message as the adapter is handed it. */
function adapterMessage(
  message: SendMessage,
  context: DispatchContext
): Parameters<EmailProviderAdapter["send"]>[0] {
  const attachments = context.resolvedAttachments;
  return {
    // Only to an adapter that declares it takes one, so every other adapter
    // is handed exactly what it was before keys existed.
    ...(context.keyed && context.adapter.acceptsIdempotencyKey === true
      ? { idempotencyKey: context.keyed.claim.providerKey(message) }
      : {}),
    to: message.to[0],
    // Only for a message to several people, so a one-recipient message
    // reaches every adapter exactly as it did before `toList` existed.
    ...(message.to.length > 1 ? { toList: [...message.to] } : {}),
    from: message.from,
    subject: message.subject,
    html: message.html,
    text: message.text,
    replyTo: message.replyTo,
    cc: message.cc,
    bcc: message.bcc,
    attachments,
  };
}

/**
 * The calls a keyed send has had accepted, by provider key: those an earlier
 * attempt recorded and those of this one, kept on the claim for an instance of
 * the earlier version that reads progress only that way. A call that took
 * some of its recipients and refused others counts too: that version cannot
 * record part of a call, and resending the call would send to the accepted
 * recipients twice, so it does not retry the refused ones instead.
 */
function acceptedCallsOf(
  claim: HeldClaim,
  calls: readonly CallOutcome[]
): string[] {
  return [
    ...claim.acceptedCalls,
    ...calls
      .filter(call => call.accepted)
      .map(call => claim.providerKey(call.message)),
  ];
}

/** Resolve once `at` (epoch milliseconds) has passed. */
function untilTime(at: number): Promise<void> {
  return new Promise(resolve => {
    // Never what keeps a process alive: nothing else is waiting on it.
    setTimeout(resolve, Math.max(0, at - Date.now())).unref?.();
  });
}

/**
 * Run after-send actions in turn. Every message has been handed over by
 * now, so nothing an action or its reporting does can change what was sent.
 * Contained per value: a failure here would otherwise replace the send's
 * result with an exception and skip the remaining actions.
 */
async function runActions(
  values: readonly EmailAfterSendValue[],
  run: (value: EmailAfterSendValue) => Promise<void>
): Promise<void> {
  for (const value of values) {
    try {
      await run(value);
    } catch {
      // The registry already isolates a failing action; reaching here means
      // its own reporting failed too, and there is nowhere left to report it.
    }
  }
}

/** Whether `promise` settles, either way, within `ms`. */
function settlesWithin(
  promise: Promise<unknown>,
  ms: number
): Promise<boolean> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), ms);
    const settled = () => {
      clearTimeout(timer);
      resolve(true);
    };
    promise.then(settled, settled);
  });
}

/**
 * The caller's result: the outcome, the message id when one is safe, and what
 * went wrong when anything did.
 */
function outcomeOf(
  success: boolean,
  messageId: string | null,
  problems: { failure?: EmailFailure; refused?: RefusedRecipient[] } = {}
): SendOutcome {
  return {
    success,
    ...(messageId !== null ? { messageId } : {}),
    ...(problems.failure ? { failure: problems.failure } : {}),
    ...(problems.refused?.length ? { refused: problems.refused } : {}),
  };
}

/**
 * `to` as one string for a one-recipient message, as the after-send actions
 * have always received it, and as a list otherwise, beside every recipient of
 * the message, copies included, in the same form the filter was given them.
 */
function afterSendAddressing(
  message: SendMessage
): Pick<EmailAfterSendValue, "to" | "recipients"> {
  return {
    to: message.to.length === 1 ? message.to[0] : [...message.to],
    recipients: recipientsOf(message),
  };
}

/**
 * The version of a stored template a send records: the version as saved,
 * never what it rendered to, and for a test of the editor's unsaved fields a
 * draft with no digest. Undefined, recorded as not recorded, when the record
 * cannot be read for it: the version is a note on the delivery, and reading
 * it must never fail the send.
 */
function sentVersion(
  template: EmailTemplateRecord,
  draft: TemplateTestDraft | undefined
): DeliveryTemplateVersion | undefined {
  try {
    return {
      owner: ownerName(template.owner),
      overridden: template.overridden === true,
      digest:
        draft !== undefined
          ? null
          : storedVersionDigest(
              versionOf(template),
              storedFormat(template).blocks
            ),
      ...(draft !== undefined ? { draft: true as const } : {}),
    };
  } catch {
    return undefined;
  }
}

/** The provider a send goes through, as `withProviderReport` hands it. */
export interface SentProvider {
  type: string;
  /** The stored provider's id; null for the site's configured one. */
  id: string | null;
  origin: ProviderSource;
}

/** A template's owner as the delivery log names it. */
function ownerName(owner: EmailTemplateRecord["owner"]): string {
  return owner.kind === "plugin" ? `plugin:${owner.name}` : owner.kind;
}

/** The fields every delivery record of a message shares. */
function rowBase(
  recipient: ReturnType<typeof deliveryRecipients>[number],
  context: DispatchContext
) {
  return {
    ...recipient,
    person: recipient.recipientKind === "to" ? context.person : null,
    providerId: context.resolvedProviderId ?? null,
    providerType: context.providerType,
    templateSlug: context.templateSlug ?? null,
    keyDigest: context.keyed?.claim.keyDigest ?? null,
    queuedId: context.queuedId ?? null,
    // A stored provider row carried it, or the site's configured one.
    providerOrigin: context.resolvedProviderId
      ? ("stored" as const)
      : ("code" as const),
    templateVersion: context.templateVersion,
  };
}

/** One recipient's delivery record for a message the provider answered. */
function acceptedRow(
  recipient: ReturnType<typeof deliveryRecipients>[number],
  facts: {
    refused: ReadonlySet<string>;
    result: Awaited<ReturnType<EmailProviderAdapter["send"]>>;
    safeMessageId: string | null;
    context: DispatchContext;
  }
) {
  const wasRefused = facts.refused.has(recipient.to.trim().toLowerCase());
  const delivered = facts.result.success && !wasRefused;
  return {
    ...rowBase(recipient, facts.context),
    status: delivered ? ("sent" as const) : ("failed" as const),
    messageId: facts.safeMessageId,
    // A refusal says, on the record, whether a retry can help it.
    error: delivered
      ? null
      : wasRefused
        ? refusedRecordError(refusalOf(facts.result, recipient.to))
        : "Send returned unsuccessful",
    // The provider's answer, structured, never its text.
    failure: delivered
      ? null
      : deliveryFailureOf(
          wasRefused
            ? refusalOf(facts.result, recipient.to)
            : notAcceptedFailure()
        ),
  };
}

/** What a queued email is checked for before it is stored. */
interface QueueChecks {
  to: string | string[];
  person: unknown;
  idempotencyKey: string | undefined;
}

/**
 * The open transaction a queued email is stored in: a plugin's, linked to
 * its adapter transaction, or one of core's own. Runs the store on it, and
 * holds the first attempt until it has committed.
 */
interface QueueTransaction {
  run: LinkedTransaction["run"];
  afterCommit(effect: () => unknown): unknown;
}

export class EmailService extends BaseService {
  /** Who sends through this instance: a keyed send is scoped to them. */
  private keyScope: string = CORE_KEY_SCOPE;

  /**
   * The copies a template send adds in place of the template's own, when
   * set (`withTemplateCopies`).
   */
  private frozenCopies?: { cc: string[]; bcc: string[] };
  /**
   * The collections this view may attach private files from, set on a view
   * made by `scopedTo` with them; any, when unset.
   */
  private attachableFiles?: ReadonlySet<string>;
  /** Set on a view made by `withProviderReport`. */
  private providerReport?: (provider: SentProvider) => void;
  /** Set on a view made by `withRecipientReport`. */
  private recipientReport?: (recipients: FinalRecipient[]) => void;
  /** Set on a view made by `withQueuedAttempt`. */
  private queuedAttempt?: string;
  /** Set on the view a template send sends through. */
  private sendingVersion?: DeliveryTemplateVersion;
  /**
   * The secrets a send of a template that carries one holds, set on the view
   * it sends through: blanked out of a provider's failure before it is
   * stored or logged.
   */
  private sendingSecrets: readonly string[] = [];

  constructor(
    adapter: DrizzleAdapter,
    logger: Logger,
    private readonly providerService: EmailProviderService,
    private readonly templateService: EmailTemplateService,
    private readonly emailConfig?: EmailConfig,
    private readonly attachmentSource?: EmailAttachmentSource,
    /**
     * Where sends are recorded.
     *
     * Optional so an install that predates the delivery table -- or a test
     * that does not care -- still sends. A missing recorder means no record,
     * never a failed send: the log exists to observe delivery, and it must not
     * become a thing that can prevent it.
     */
    private readonly deliveries?: EmailDeliveryService,
    /**
     * Run a queued email's job now: its first attempt, once the email is
     * stored. Optional so a service built without the job queue -- a test's
     * -- still queues; the email then waits for the jobs trigger.
     */
    private readonly runQueuedJob?: (jobId: string) => Promise<unknown>,
    /**
     * Whether the site is held, asked in front of every send: a held site
     * keeps each email unsent, as a held queued email. Optional so a test
     * that does not care builds a service that is not held; the site's own
     * service always has it.
     */
    private readonly heldGate?: HeldGate,
    /**
     * Where the site's email goes by its environment, asked in front of every
     * send: the log, the one catch-all address, or as addressed. Optional so
     * a test that does not care builds a service that sends as addressed; the
     * site's own service always has it.
     */
    private readonly emailRule?: EmailRuleSource
  ) {
    // Masked here whatever logger an app supplied: what this service logs,
    // a provider error quoting a recipient included, never carries a full
    // email address outside development and test.
    super(adapter, maskingServiceLogger(logger));
  }

  /**
   * Resolve caller-provided attachments into bytes-ready form.
   * Returns `undefined` when no attachments supplied. Throws
   * `NextlyError` (validation for caller-fixable failures, internal for
   * storage I/O) on any failure — the caller (or `send()`) lets that
   * propagate.
   */
  private async resolveAttachmentsOrNone(
    inputs: EmailSendAttachmentInput[] | undefined
  ): Promise<ResolvedAttachment[] | undefined> {
    if (!inputs || inputs.length === 0) return undefined;
    if (!this.attachmentSource) {
      throw NextlyError.internal({
        logContext: {
          emailAttachmentCode: EmailErrorCode.ATTACHMENT_STORAGE_READ_FAILED,
          reason: "no-attachment-source",
        },
      });
    }
    const deps: ResolveAttachmentsDeps = {
      limits: getAttachmentLimits(),
      findMedia: this.attachmentSource.findMedia,
      readBytes: this.attachmentSource.readBytes,
      ...(this.attachmentSource.readFile !== undefined
        ? { readFile: this.attachmentSource.readFile }
        : {}),
      ...(this.attachableFiles !== undefined
        ? { fileCollections: this.attachableFiles }
        : {}),
    };
    return resolveAttachments(inputs, deps);
  }

  // ============================================================
  // Public Methods
  // ============================================================

  /**
   * @experimental This service as `scope` sends through it: the same service,
   * with every idempotency key scoped to that caller. The surface a send came
   * through chooses the scope, never the caller.
   *
   * Given `fileCollections`, its sends attach private files only from those
   * collections: a plugin's view attaches its own collections' files and no
   * other's. Checked when a send or a queued email is given its attachments,
   * before anything is read or queued.
   */
  scopedTo(scope: string, fileCollections?: Iterable<string>): EmailService {
    const view = Object.create(this) as EmailService;
    view.keyScope = scope;
    if (fileCollections !== undefined) {
      view.attachableFiles = new Set(fileCollections);
    }
    return view;
  }

  /**
   * @internal This service, handing `report` the provider each send it makes
   * goes through, as it resolves it: a queued email notes it on its row
   * whether or not the delivery log keeps a record of the send.
   */
  withProviderReport(report: (provider: SentProvider) => void): EmailService {
    const view = Object.create(this) as EmailService;
    view.providerReport = report;
    return view;
  }

  /**
   * @internal This service, handing `report` every final recipient of each
   * send it makes, with what became of it: what a queued email's attempt
   * tells the plugin that queued it (`queued-send-changes`).
   */
  withRecipientReport(
    report: (recipients: FinalRecipient[]) => void
  ): EmailService {
    const view = Object.create(this) as EmailService;
    view.recipientReport = report;
    return view;
  }

  /**
   * The envelope that goes out once the recipients `exclusions` names are
   * left out of what the filters returned, and how many `to` each message
   * takes: copies sent alone go one message each, whatever the provider
   * takes.
   */
  private async withoutExclusions(
    filtered: SendEnvelope,
    exclusions: ReadonlySet<string> | undefined,
    maxToPerMessage: number | undefined
  ): Promise<{
    envelope: SendEnvelope;
    excluded?: Excluded;
    perMessage: number | undefined;
  }> {
    const digester = recipientDigesterOf(this.keyScope);
    if (!exclusions || !digester) {
      return { envelope: filtered, perMessage: maxToPerMessage };
    }
    const excluded = await leaveOutExcluded(filtered, exclusions, digester);
    return {
      envelope: excluded.envelope,
      excluded,
      perMessage: excluded.alone ? 1 : maxToPerMessage,
    };
  }

  /**
   * A send answered from its key's claim, a repeat or one still in
   * progress, with its final recipients reported as that answer leaves them.
   */
  private reportedAnswer(
    envelope: SendEnvelope,
    answer: SendOutcome,
    excluded: Excluded | undefined
  ): SendOutcome {
    this.reportRecipients(
      envelope,
      answer.repeat
        ? repeatedOutcomes(envelope, answer)
        : unknownOutcomes(envelope),
      excluded
    );
    return answer;
  }

  /** Hand the final recipients to the view's report, when it has one. */
  private reportRecipients(
    envelope: SendEnvelope,
    outcomes: Parameters<typeof finalRecipients>[1],
    excluded: Parameters<typeof finalRecipients>[2]
  ): void {
    this.recipientReport?.(finalRecipients(envelope, outcomes, excluded));
  }

  /**
   * @internal This service, recording each delivery it makes as an attempt
   * of the queued email `queuedId`, so the attempts read as its timeline.
   */
  withQueuedAttempt(queuedId: string): EmailService {
    const view = Object.create(this) as EmailService;
    view.queuedAttempt = queuedId;
    return view;
  }

  /** This service, recording `version` as the template version it sends. */
  private sendingTemplate(
    version: DeliveryTemplateVersion | undefined,
    secrets: readonly string[]
  ): EmailService {
    const view = Object.create(this) as EmailService;
    view.sendingVersion = version;
    view.sendingSecrets = secrets;
    return view;
  }

  /**
   * @internal This service, sending a template with `copies` in place of the
   * copies the template has now: a queued template email is sent with the
   * copies it was queued with, which are the ones its erasure can find.
   */
  withTemplateCopies(copies: { cc: string[]; bcc: string[] }): EmailService {
    const view = Object.create(this) as EmailService;
    view.frozenCopies = copies;
    return view;
  }

  /**
   * Send an email using a named template.
   *
   * Resolution order for templates:
   * 1. The site's override of the template, when it has one
   * 2. The site's code version, from `defineConfig({ email: { templates } })`
   * 3. The owner's version, as stored
   * 4. Error if none exists
   *
   * @param templateSlug - Template slug (e.g., "password-reset", "welcome")
   * @param to - Recipient email address, or several: every one receives the
   *   email (see `send`)
   * @param variables - Key-value pairs for `{{variable}}` placeholder replacement
   * @param options - Optional provider/address overrides. Per-send `from` and
   *   `replyTo` take precedence over the template's own overrides: the caller
   *   knows the concrete send context (e.g. a form rule's sender), while the
   *   template override is a static default.
   * @returns Send result with success status and optional message ID
   */
  async sendWithTemplate(
    templateSlug: string,
    to: string | string[],
    variables: Record<string, unknown>,
    options?: TemplateSendOptions
  ): Promise<EmailSendOutcome> {
    // A held site keeps the template send as it would queue it, so it is
    // rendered from the template as saved when a person sends it on.
    const rest = options ?? {};
    const kept = await this.keptIfHeld(
      { kind: "template", slug: templateSlug, to, variables, options: rest },
      { to, person: rest.person, idempotencyKey: rest.idempotencyKey }
    );
    if (kept) return kept;
    return this.sendTemplate(templateSlug, to, variables, options, {
      templateCopies: true,
    });
  }

  /**
   * Send a template's test to one person: the one who asked for it.
   *
   * Rendered and delivered as a real send of the template is, with the
   * template's own copies left out: a test carries sample data, so it is not
   * the email anyone the template copies (a team inbox, a manager) expects.
   *
   * With a draft, the test is of what is on screen: the stored template with
   * the editor's unsaved fields over it, rendered and delivered through the
   * same path. A draft always tests the stored template, active or not and
   * whatever code version the site has, since that is what the editor shows.
   *
   * @param templateSlug - Template slug
   * @param to - The address the test goes to, and the only one
   * @param variables - The sample data it renders with
   * @param draft - The editor's fields, saved or not
   */
  async sendTemplateTest(
    templateSlug: string,
    to: string,
    variables: Record<string, unknown>,
    draft?: TemplateTestDraft
  ): Promise<EmailSendOutcome & { delivery?: TestDelivery }> {
    // The provider the send itself resolved, not one looked up beside it: a
    // default changed in between would otherwise be named for a message
    // another provider delivered.
    let delivery: TestDelivery | undefined;
    const outcome = await this.sendTemplate(
      templateSlug,
      to,
      variables,
      undefined,
      {
        templateCopies: false,
        draft,
        observe: {
          provider: resolved => {
            delivery = resolved;
          },
        },
      }
    );
    return delivery ? { ...outcome, delivery } : outcome;
  }

  /**
   * Who would deliver a send through this provider, or the default one: the
   * provider by name, and whether it delivers at all. The log provider, which
   * a site with no provider falls back to, writes the email to the server log
   * and reaches nobody; so it is on a site whose environment's rule writes
   * every email there, and the answer names that rule.
   *
   * @throws NextlyError when `providerId` names a provider that can't be
   *   used, on a site whose rule sends through one
   */
  async testDelivery(providerId?: string | null): Promise<TestDelivery> {
    // By the site's email rule, as the send will be: a local site's test is
    // written to the log whatever provider it names.
    const rule = await this.ruleNow();
    return testDeliveryOf(
      await this.providerForRule(rule, providerId ?? undefined),
      rule
    );
  }

  /**
   * @experimental The email rule of the site's environment, as every send
   * follows it now, for the email screens to say; null for a service built
   * without one, which sends as addressed.
   */
  async emailRuleInEffect(): Promise<EmailRule | null> {
    return (await this.ruleNow()) ?? null;
  }

  /**
   * The email rule a send follows now, asked of the site's source; undefined
   * for a service built without one, which sends as addressed.
   */
  private ruleNow(): Promise<EmailRule | undefined> {
    return this.emailRule === undefined
      ? Promise.resolve(undefined)
      : this.emailRule.now();
  }

  private async sendTemplate(
    templateSlug: string,
    to: string | string[],
    variables: Record<string, unknown>,
    options: TemplateSendOptions | undefined,
    {
      templateCopies,
      draft,
      observe,
    }: {
      templateCopies: boolean;
      draft?: TemplateTestDraft;
      observe?: { provider?: (delivery: TestDelivery) => void };
    }
  ): Promise<EmailSendOutcome> {
    // A test send is told which provider took it; any other calls `send` as
    // every send does.
    const deliver = (
      message: Parameters<EmailService["send"]>[0],
      version: DeliveryTemplateVersion | undefined
    ) => {
      const sender = this.sendingTemplate(version, secrets);
      return observe ? sender.send(message, observe) : sender.send(message);
    };

    // Whitespace-only overrides must not shadow the template/provider
    // defaults or reach a provider as malformed headers.
    const fromOverride = options?.from?.trim() || undefined;
    const replyToOverride = options?.replyTo?.trim() || undefined;

    // The stored template, and whether the site's code version comes first:
    // it does unless the site has overridden the template.
    const codeFn = this.codeTemplateFor(templateSlug);
    let dbTemplate: EmailTemplateRecord | null = null;
    let preferCode = true;
    try {
      ({ template: dbTemplate, preferCode } =
        await this.templateService.resolveForSend(templateSlug));
    } catch (error) {
      this.logger.warn(
        "Failed to look up email template from DB — will try code-first fallback",
        {
          slug: templateSlug,
          error: error instanceof Error ? error.message : String(error),
        }
      );
    }

    // A test of the editor's draft sends the stored template it was edited
    // from, with the unsaved fields over it.
    if (dbTemplate && draft) dbTemplate = withDraft(dbTemplate, draft);
    // A template that carries a link or code: its variables are the secret's
    // values, kept out of a provider's failure wherever it is written. Read
    // from the stored template, which its owner marks, whichever version
    // sends.
    const secrets = secretsOfTemplate(dbTemplate, variables);

    if (
      dbTemplate &&
      (draft !== undefined ||
        sendSource({ stored: dbTemplate, preferCode, hasCode: !!codeFn }) ===
          "stored")
    ) {
      // Surface missing required variables without blocking the send — the
      // authoring UI validates at edit time, and existing sends must not
      // start failing on data that previously rendered (blank).
      const validation = validateTemplateVariables(
        dbTemplate.variables,
        variables
      );
      if (!validation.valid) {
        this.logger.warn(
          "Email template sent with missing required variables — they render blank",
          { slug: templateSlug, missing: validation.missing }
        );
      }

      // One composition, shared with every preview surface: the layout, and
      // the engine each renders with, are resolved by the template service. A
      // template that cannot be rendered throws here, before any provider is
      // asked, and the send fails; retrying cannot fix a template.
      //
      // Either failure is the template's, which "Fix template" mends.
      let rendered: Awaited<ReturnType<EmailTemplateService["renderStored"]>>;
      let envelope: ReturnType<EmailService["templateEnvelope"]>;
      try {
        rendered = await this.templateService.renderStored(
          dbTemplate,
          variables,
          { appName: this.getAppName() }
        );
        envelope = this.templateEnvelope(dbTemplate, templateSlug, variables, {
          to,
          from: fromOverride,
          replyTo: replyToOverride,
          cc: options?.cc,
          bcc: options?.bcc,
          templateCopies,
        });
      } catch (error) {
        // A render or an envelope the template got wrong is refused as the
        // caller's (4xx); a database that failed reading the layout or the
        // brand is not the template's, and "Fix template" cannot mend it.
        if (NextlyError.is(error) && error.statusCode < 500) {
          throw templateCaused(error);
        }
        throw error;
      }
      const { subject, html, text: plainText } = rendered;

      // Merge template-default attachments with per-send attachments.
      // Dedupe by the file each names — per-send entries win on conflict.
      const mergedAttachments = mergeTemplateAttachments(
        dbTemplate.attachments,
        options?.attachments
      );

      return deliver(
        {
          to,
          subject,
          html,
          plainText,
          ...envelope,
          providerId: options?.providerId ?? dbTemplate.providerId ?? undefined,
          // Which template this was, for the delivery log. Without it every
          // password reset, verification and welcome message -- the entire
          // reason the log exists -- records no template at all.
          templateSlug,
          person: options?.person,
          attachments:
            mergedAttachments.length > 0 ? mergedAttachments : undefined,
          idempotencyKey: options?.idempotencyKey,
          excludeRecipients: options?.excludeRecipients,
        },
        sentVersion(dbTemplate, draft)
      );
    }

    // The site's code version.
    if (codeFn) {
      // Template data may now hold any value; the code version's contract is
      // strings, so only a string reaches it.
      const text = (value: unknown) =>
        typeof value === "string" ? value : undefined;
      // A code version that throws is the template's failure, as a stored
      // template that cannot render is.
      let result: ReturnType<typeof codeFn>;
      try {
        result = codeFn({
          user: {
            name: text(variables.userName) ?? null,
            // A code-first template renders for one user; with several `to`
            // addresses it is given the first, and `send` delivers to all.
            email: firstAddress(to),
          },
          token: text(variables.token),
          url: text(variables.resetLink) ?? text(variables.verifyLink),
        });
      } catch (error) {
        throw templateCaused(error);
      }

      // The code supplies the content; how it is delivered (provider, From,
      // Reply-To, attachments) stays the stored template's settings, which
      // are the site's whichever version it sends.
      const settings = dbTemplate;

      // Merge the code's attachments, then the stored template's, then the
      // per-send ones (same rules as DB templates — a later entry wins by
      // mediaId, combined list validated by the resolver).
      const mergedAttachments = mergeTemplateAttachments(
        mergeTemplateAttachments(
          result.attachments,
          templateDefaultAttachments(settings?.attachments)
        ),
        options?.attachments
      );

      // Forward cc/bcc/from/replyTo here too — the DB-template path already
      // does, and omitting them on this branch silently dropped them for
      // code-first templates. A From or Reply-To that cannot be sent is the
      // template's failure.
      let envelope: ReturnType<EmailService["templateEnvelope"]>;
      try {
        envelope = this.templateEnvelope(settings, templateSlug, variables, {
          to,
          from: fromOverride,
          replyTo: replyToOverride,
          cc: options?.cc,
          bcc: options?.bcc,
          templateCopies,
        });
      } catch (error) {
        throw templateCaused(error);
      }

      return deliver(
        {
          to,
          subject: result.subject,
          html: result.html,
          providerId: options?.providerId ?? settings?.providerId ?? undefined,
          templateSlug,
          person: options?.person,
          ...envelope,
          attachments:
            mergedAttachments.length > 0 ? mergedAttachments : undefined,
          idempotencyKey: options?.idempotencyKey,
          excludeRecipients: options?.excludeRecipients,
        },
        // The site's code version: it has no saved version to digest.
        { owner: "code", overridden: false, digest: null }
      );
    }

    // 3. Neither exists — keep the public sentence free of identifiers per
    // spec §13.8; the slug goes to logContext for operators.
    throw new NextlyError({
      code: "BUSINESS_RULE_VIOLATION",
      publicMessage:
        "Email template not found. Create it in the admin UI or provide a code-first override.",
      logContext: { slug: templateSlug },
    });
  }

  /**
   * Send a raw email (no template).
   *
   * Provider resolution order:
   * 1. Specific provider by ID (if `providerId` is provided)
   * 2. DB default provider
   * 3. Code-first provider from `defineConfig({ email: { providerConfig } })`
   * 4. Error if no provider configured
   *
   * @param options - Email sending options
   * @returns Send result with success status and optional message ID
   */
  async send(
    options: {
      /**
       * The recipient, or several. Every `to` address receives the email: in one
       * message through a provider that takes several, else one message each,
       * with `cc` and `bcc` on the first. Refused before any provider is
       * contacted when empty, malformed, longer than the provider takes, or more
       * than one alongside `person`.
       */
      to: string | string[];
      subject: string;
      html: string;
      plainText?: string;
      /** Override the resolved provider From (e.g. a per-template From). */
      from?: string;
      /** Reply-To header. Omitted when not set. */
      replyTo?: string;
      providerId?: string;
      cc?: string[];
      bcc?: string[];
      attachments?: EmailSendAttachmentInput[];
      /**
       * Which template produced this message, for the delivery log.
       *
       * The SLUG, never the rendered subject: a slug says which kind of message
       * this was and cannot carry a name, while a rendered subject is the field
       * most likely to interpolate one.
       */
      templateSlug?: string;
      /**
       * @experimental The plugin-defined person `to` is, by kind and id, so the
       * delivery record names them and their deletion report erases it. Names
       * the `to` rows only: a copied address is someone else.
       */
      person?: PrincipalRef;
      /**
       * @experimental Send this message once for the key, on every provider.
       *
       * Claimed before any provider is contacted. A repeat of a send that
       * succeeded returns its result, marked `repeat`, without sending; a repeat
       * while it is still sending reports it in progress; a repeat after it
       * failed sends again. The same key with a different message is refused.
       * Keys are scoped to their caller, so two plugins never share one.
       */
      idempotencyKey?: string;
      /**
       * @experimental Leave out the recipients these digests name: the
       * caller's own keyed digests of their mailboxes (`recipientDigest`),
       * compared with the recipients `email.beforeSend` filters returned, so
       * one a filter adds is left out too. When no `to` is left, each copy
       * that is gets a message of its own, addressed to it alone; when no
       * recipient is left, nothing is sent. Offered to plugins, and refused
       * with `person`.
       */
      excludeRecipients?: readonly string[];
    },
    /**
     * Told which provider the send resolved, once it has: the one that
     * delivers this message, for a caller that reports it.
     */
    observe?: { provider?: (delivery: TestDelivery) => void }
  ): Promise<EmailSendOutcome> {
    // Before anything is resolved or sent: a held site keeps the email
    // unsent. The template slug goes with it, so the send that follows
    // records which template the message came from, as this one would have.
    const kept = await this.keptIfHeld(
      { kind: "message", send: options },
      {
        to: options.to,
        person: options.person,
        idempotencyKey: options.idempotencyKey,
      }
    );
    if (kept) return kept;
    if (options.idempotencyKey !== undefined) {
      assertIdempotencyKey(options.idempotencyKey);
    }
    // A precondition, before anything is resolved or sent: a person that
    // cannot be read would leave the record unable to be erased with them.
    const person = await this.personToRecord(options.person);
    const exclusions = checkedExclusions(options.excludeRecipients, {
      namesPerson: person !== null,
      digester: recipientDigesterOf(this.keyScope),
    });

    // The caller's recipients are a precondition too. They are checked again
    // once filters have run, against the envelope that is actually sent.
    const requestedTo = toAddressList(options.to);
    assertSendable(requestedTo, { namesPerson: person !== null });

    // Resolve attachments BEFORE the provider try/catch so that
    // NextlyError (validation for caller-fixable failures, internal for
    // storage I/O — see attachment-resolver) propagates to the caller
    // instead of being swallowed into a generic `{ success: false }`
    // response.
    const resolvedAttachments = await this.resolveAttachmentsOrNone(
      options.attachments
    );

    // Where the site's email goes by its environment, asked once for this
    // send before any provider is resolved: on a site whose rule writes to
    // the log, no provider is sent through, whichever is set up or named.
    const rule = await this.ruleNow();
    const resolved = await this.providerForRule(rule, options.providerId);
    const {
      adapter,
      from: resolvedFrom,
      providerType,
      resolvedProviderId,
    } = resolved;
    observe?.provider?.(testDeliveryOf(resolved, rule));

    // A per-template From override wins over the provider's default From.
    const from = options.from?.trim() ? options.from : resolvedFrom;

    const registry = getFilterRegistry();

    // D63 seam: let plugins transform the assembled email payload before dispatch.
    // Outside try/catch intentionally — the filter registry isolates per-handler
    // throws and never propagates, so a buggy plugin can't break sending.
    // Always ship a plain-text alternative (multipart/alternative) — use the
    // caller-supplied text, else derive one from the HTML. HTML-only mail
    // hurts deliverability and breaks text-only clients.
    const plainText = plainTextOf(options);

    //
    // `to` stays one string for a one-recipient send, which is every send a
    // handler has seen so far, and is a list for several. `recipients` lists
    // every address, copies included, and is derived from `to`, `cc` and
    // `bcc` again after each handler, so no handler in a chain reads a list
    // that disagrees with the fields an earlier one changed. `replyTo` is part
    // of the envelope too, so a filter sees and can change everything sent.
    const givenTo = {
      to: requestedTo.length === 1 ? requestedTo[0] : [...requestedTo],
    };
    const initial = {
      // A copy, so a handler that edits the list in place does not edit the
      // precondition's view of what the caller asked for.
      to: Array.isArray(givenTo.to) ? [...givenTo.to] : givenTo.to,
      from,
      ...(options.replyTo !== undefined ? { replyTo: options.replyTo } : {}),
      subject: options.subject,
      html: options.html,
      text: plainText,
      cc: options.cc,
      bcc: options.bcc,
    };
    let previous: EmailPayloadFilterValue = {
      ...initial,
      recipients: recipientsOf(initial),
    };
    const filtered = await registry.applyFilters<
      EmailPayloadFilterValue,
      EmailFilterContext
    >(
      FilterSeams.EmailBeforeSend,
      previous,
      { providerId: options.providerId },
      {
        afterEach: value => {
          // A handler that leaves `to` or `replyTo` out of what it returns
          // keeps the value it was handed, which may be an earlier handler's
          // change rather than the caller's. Carried forward here, after each
          // handler, so a later handler built on fewer fields cannot undo it.
          const merged = {
            ...value,
            to: "to" in value ? value.to : previous.to,
            ...("replyTo" in value || !("replyTo" in previous)
              ? {}
              : { replyTo: previous.replyTo }),
          };
          previous = { ...merged, recipients: recipientsOf(merged) };
          return previous;
        },
      }
    );

    // Every rule again, on what the filters returned: a handler can add a
    // recipient, remove one, or replace the address a person was named for.
    const maxToPerMessage = declaredMaxTo(adapter);
    const to = toAddressList(filteredToList(givenTo, filtered));
    assertSendable(to, {
      maxToPerMessage,
      namesPerson: person !== null,
      personAddress: person !== null ? requestedTo[0] : undefined,
    });

    const filteredEnvelope: SendEnvelope = {
      to,
      from: filtered.from,
      // A handler written before `replyTo` was in the payload may build a new
      // object without it; leaving the key out is not a change.
      replyTo: "replyTo" in filtered ? filtered.replyTo : options.replyTo,
      subject: filtered.subject,
      html: filtered.html,
      text: filtered.text,
      cc: filtered.cc,
      bcc: filtered.bcc,
    };

    // The Reply-To that goes out, whoever set it, is a header like the
    // recipients, and is held to the same rule before any provider is called.
    assertSendableReplyTo(filteredEnvelope.replyTo);

    // The recipients the caller excluded, left out of what the filters
    // returned (`send-recipient-report`). Nobody left: nothing is sent.
    const {
      envelope: addressed,
      excluded,
      perMessage,
    } = await this.withoutExclusions(
      filteredEnvelope,
      exclusions,
      maxToPerMessage
    );
    if (addressed.to.length === 0) {
      this.reportRecipients(addressed, [], excluded);
      return { success: true };
    }

    // Under a rule that sends every email to one catch-all address, the
    // message that goes out is to that address alone and names who it was
    // meant for, filters' recipients included. Everything after this claims,
    // sends, records and reports that message, as it went out.
    const envelope = envelopeUnder(rule, addressed);

    // Claimed on the envelope that goes out, so a filter's change is part of
    // the message the key names. A repeat is answered here, sending nothing.
    const claimed = await this.claimForSend(options.idempotencyKey, {
      ...envelope,
      attachments: resolvedAttachments,
      person,
    });
    if (claimed && "answer" in claimed) {
      return this.reportedAnswer(envelope, claimed.answer, excluded);
    }

    // A keyed retry sends only to the recipients an earlier attempt with the
    // key had not reached. With none, this is the envelope itself.
    const previouslyAccepted = this.acceptedBefore(
      claimed?.keyed.claim,
      envelope
    );
    const messages = messagesFor(
      pendingEnvelope(envelope, previouslyAccepted),
      perMessage
    );

    const runAfterSend = (value: EmailAfterSendValue) =>
      registry.runActions<EmailAfterSendValue, EmailFilterContext>(
        FilterSeams.EmailAfterSend,
        value,
        { providerId: options.providerId }
      );
    // A split send hands every message to the provider before any after-send
    // action runs. Actions are awaited, and one that never settles would
    // otherwise keep every later recipient from being sent to. A single
    // message runs its actions where it always has.
    //
    // A keyed send's actions also wait, until its records and outcome are
    // committed: an action that stalls must not keep a delivered message
    // uncommitted, to be sent again once its claim lapses.
    const deferred: EmailAfterSendValue[] = [];
    const afterSend =
      messages.length === 1 && !claimed
        ? runAfterSend
        : (value: EmailAfterSendValue) => {
            deferred.push(value);
            return Promise.resolve();
          };

    // A keyed send's records are kept, to commit with its claim's outcome;
    // any other send's are written as each message is answered, as before.
    const records: EmailDeliveryInput[] | undefined = claimed ? [] : undefined;
    // Reported only now that it is sent: a repeat answered from its claim
    // dispatched nothing, and its provider is the one that sent it before.
    this.providerReport?.({
      type: providerType,
      id: resolvedProviderId ?? null,
      origin: resolvedProviderId ? "stored" : "code",
    });
    const calls = await this.dispatchAll(messages, {
      adapter,
      providerType,
      resolvedProviderId,
      providerId: options.providerId,
      templateSlug: options.templateSlug,
      // A send with no template had none; one naming a template outside a
      // template send leaves its version unrecorded.
      templateVersion:
        this.sendingVersion ??
        (options.templateSlug === undefined ? "none" : undefined),
      queuedId: this.queuedAttempt,
      secrets: this.sendingSecrets,
      namedRecipients: namedRecipientsOf(envelope, addressed),
      person,
      resolvedAttachments,
      keyed: claimed?.keyed,
      afterSend,
      record: rows => this.recordOrKeep(rows, records),
    });
    // One message is today's send, and its result is returned as it is; a
    // split send's messages are combined into one result.
    const { outcome, accepted, recipients } = sendResultOf(
      envelope,
      previouslyAccepted,
      calls
    );
    // As this attempt left them: a call still unsettled reads unknown.
    this.reportRecipients(envelope, recipients, excluded);
    const late = calls.some(call => call.late);
    let committed = true;
    if (late) {
      // A call is still unsettled: its claim stays held, renewed, until the
      // call answers or the lease limit passes, and is settled then.
      void this.finishLateCalls({
        keyed: claimed?.keyed,
        envelope,
        previouslyAccepted,
        calls,
        records,
        actions: { deferred, run: runAfterSend },
      });
    } else if (claimed) {
      committed =
        (await this.deliveries?.settleSend(
          claimed.keyed.claim,
          outcome,
          accepted,
          records,
          acceptedCallsOf(claimed.keyed.claim, calls)
        )) ?? true;
    }

    // A keyed send's actions run once its outcome is committed: not at all
    // when the commit failed, since the send that takes its claim over runs
    // them, and from the late finisher when a call is still unsettled.
    // Taken, not iterated in place: a late call adds its actions afterwards.
    if (committed && !(claimed && late)) {
      await runActions(deferred.splice(0), runAfterSend);
    }

    return outcome;
  }

  /**
   * The recipients an earlier attempt with the key had accepted, by place: as
   * the claim records them, or, for a claim that recorded accepted calls,
   * every recipient of each call it records.
   */
  private acceptedBefore(
    claim: HeldClaim | undefined,
    envelope: SendEnvelope
  ): ReadonlySet<string> {
    // Calls are read only from a claim the earlier version wrote, which has no
    // recipients: a claim that records both is read by its recipients, which
    // keep a refused copy apart from the call that carried it.
    if (
      !claim ||
      claim.acceptedRecipients.size > 0 ||
      claim.acceptedCalls.size === 0
    ) {
      return claim?.acceptedRecipients ?? new Set<string>();
    }
    // The calls are matched in both shapes a send can take, whole and one
    // message per `to`, whatever the provider now: the earlier attempt may
    // have gone through a provider that groups recipients differently.
    const candidates = [
      envelope,
      ...(envelope.to.length > 1 ? messagesFor(envelope, 1) : []),
    ];
    const calls = candidates.filter(message =>
      claim.acceptedCalls.has(claim.providerKey(message))
    );
    return new Set([...claim.acceptedRecipients, ...slotsOf(envelope, calls)]);
  }

  /**
   * Hand each message to the provider in turn, and say what each call
   * answered.
   *
   * In turn rather than at once: a provider that takes one `to` per message
   * is usually one that rate-limits, and the delivery records of each message
   * are written before the next is sent.
   */
  private async dispatchAll(
    messages: readonly SendMessage[],
    context: DispatchContext
  ): Promise<CallOutcome[]> {
    const calls: CallOutcome[] = [];
    for (const message of messages) {
      calls.push(await this.dispatchMessage(message, context));
    }
    return calls;
  }

  /**
   * Finish a send whose calls were still unsettled at their deadline: renew
   * its claim's lease while they are, record what each answers within the
   * lease limit (or that it never answered), and settle the claim with the
   * send's outcome then. Never throws: the caller has its result.
   */
  private async finishLateCalls(late: {
    keyed?: KeyedSend;
    envelope: SendEnvelope;
    previouslyAccepted: ReadonlySet<string>;
    calls: readonly CallOutcome[];
    records?: EmailDeliveryInput[];
    actions: {
      deferred: EmailAfterSendValue[];
      run: (value: EmailAfterSendValue) => Promise<void>;
    };
  }): Promise<void> {
    let committed = true;
    const renewal = setInterval(() => {
      void late.keyed?.renew();
    }, LEASE_RENEWAL_MS);
    // A renewal timer must not keep a process alive that has nothing else.
    renewal.unref?.();
    try {
      const calls = await Promise.all(
        late.calls.map(call =>
          call.late ? call.late() : Promise.resolve(call)
        )
      );
      if (late.keyed) {
        const { outcome, accepted } = sendResultOf(
          late.envelope,
          late.previouslyAccepted,
          calls
        );
        committed =
          (await this.deliveries?.settleSend(
            late.keyed.claim,
            outcome,
            accepted,
            late.records,
            acceptedCallsOf(late.keyed.claim, calls)
          )) ?? true;
      }
    } catch (error) {
      committed = false;
      warnQuietly(this.logger, "A late email send could not be finished", {
        error,
      });
    } finally {
      clearInterval(renewal);
    }
    // The actions still waiting, after the commit, and only once it holds.
    if (committed) {
      await runActions(late.actions.deferred.splice(0), late.actions.run);
    }
  }

  /**
   * Claim a keyed send's key: the claim to send under, or the answer for a
   * send that must not go out, a repeat or one still in progress. Nothing for
   * a send without a key.
   *
   * @throws {NextlyError} `CONFLICT` when the key was used for a different
   *   message, and `INTERNAL_ERROR` when no delivery log can hold the claim.
   */
  private async claimForSend(
    key: string | undefined,
    message: Parameters<typeof sendKeyOf>[2]
  ): Promise<{ keyed: KeyedSend } | { answer: SendOutcome } | undefined> {
    if (key === undefined) return undefined;
    if (!this.deliveries) {
      throw NextlyError.internal({
        logContext: { reason: "a keyed send needs the delivery log" },
      });
    }
    const sendKey = sendKeyOf(this.keyScope, key, message);
    const decided = await this.deliveries.claimSend(sendKey);
    switch (decided.kind) {
      case "claimed": {
        const { claim } = decided;
        const deliveries = this.deliveries;
        return {
          keyed: { claim, renew: () => deliveries.renewSend(claim) },
        };
      }
      case "repeat":
        return { answer: { ...decided.result, repeat: true } };
      case "in-progress":
        return { answer: { success: false, failure: inProgressFailure() } };
      case "different-message":
        throw new NextlyError({
          code: "CONFLICT",
          publicMessage:
            "This idempotency key was already used for a different message.",
          logContext: { reason: "idempotency-key-reused" },
        });
    }
  }

  /**
   * Hand one message to the provider, and record what it answered.
   *
   * Never throws for a provider failure: the outcome is returned, recorded
   * per recipient, and handed to `afterSend` for the `email.afterSend`
   * actions, once for each message.
   */
  private async dispatchMessage(
    message: SendMessage,
    context: DispatchContext
  ): Promise<CallOutcome> {
    // A keyed send of several messages renews its claim before each one, so a
    // later send with the key does not take over a send still in progress.
    await context.keyed?.renew();
    const startedAt = Date.now();
    const controller = new AbortController();
    // Started once, and answered within the deadline or carried on past it:
    // never started again, which would send the message twice.
    const sending = Promise.resolve().then(() =>
      context.adapter.send({
        ...adapterMessage(message, context),
        signal: controller.signal,
      })
    );
    if (await settlesWithin(sending, CALL_DEADLINE_MS)) {
      const answered = await this.recordAnswer(
        message,
        context,
        sending,
        startedAt
      );
      // An unknown answer, such as a connection lost after the request went
      // out, may still be delivered by the provider: a keyed call's claim is
      // held to the lease limit, as a late call's is, so a retry with the key
      // is told the send is in progress rather than sending it again.
      if (context.keyed && answered.outcome.failure?.unknown) {
        const heldUntil = startedAt + LEASE_LIMIT_MS;
        return {
          ...answered,
          late: async () => {
            await untilTime(heldUntil);
            return answered;
          },
        };
      }
      return answered;
    }
    // No answer yet: the caller is told so now, the adapter is told to stop,
    // and the call is finished later with whatever it answers, by its own
    // lease limit, counted from when it started.
    controller.abort();
    const limitAt = startedAt + LEASE_LIMIT_MS;
    return {
      message,
      outcome: { success: false, failure: noAnswerFailure() },
      accepted: false,
      late: async () => {
        if (await settlesWithin(sending, Math.max(0, limitAt - Date.now()))) {
          const answered = await this.recordAnswer(
            message,
            context,
            sending,
            startedAt
          );
          // An answer that is itself unknown, as the cancellation gives a
          // keyless adapter that honours it, may still be processing at the
          // provider: its claim is held to the lease limit all the same.
          // Only a keyed call has a claim to hold.
          if (context.keyed && answered.outcome.failure?.unknown) {
            await untilTime(limitAt);
          }
          return answered;
        }
        // Never answered: recorded as without an answer, and its claim let go.
        const outcome = await this.recordFailed(
          message,
          withEmailFailure(
            new Error("no answer by the lease limit"),
            noAnswerFailure()
          ),
          context,
          startedAt
        );
        return { message, outcome, accepted: false };
      },
    };
  }

  /** Record what a provider call answered, or how it failed. */
  private async recordAnswer(
    message: SendMessage,
    context: DispatchContext,
    sending: Promise<Awaited<ReturnType<EmailProviderAdapter["send"]>>>,
    startedAt: number
  ): Promise<CallOutcome> {
    // Two fields rather than one, because they answer different questions
    // and only one of them can be answered immediately. `verdict` is the fact
    // that the provider took the message; `dispatched` is the response, which
    // needs values derived after the answer -- the refused set, the recipient
    // list, a message id that has been checked for leaked credentials.
    //
    // Deriving any of those can throw, and while the fact lived in the
    // response it could not be recorded until they had all succeeded. A
    // failure in between then reached the catch as though the provider had
    // refused: a full set of `failed` rows, an after-send action told the send
    // failed, and an auth flow withholding a token for a message that was
    // delivered.
    const state: DispatchState = {};

    try {
      const result = await sending;

      // The provider has answered, and WHAT it answered. Both are recorded
      // here: a later throw must not be able to turn a refusal into a success
      // any more than it can turn an acceptance into a failure. Storing only
      // "it answered" and defaulting to success would have an auth flow
      // withhold its undelivered-token fallback for a message the provider
      // said it did not send.
      state.verdict = result.success === true;

      const outcome = await this.recordAccepted(
        message,
        result,
        context,
        state,
        startedAt
      );
      return { message, outcome, accepted: state.verdict };
    } catch (error) {
      // The message was already accepted, so this is not a provider failure
      // however it reached here. Reporting one would contradict the rows and
      // the action that have already gone out, and would tell an auth flow to
      // withhold a token for a mail that was sent.
      if (state.verdict !== undefined) {
        const outcome = this.acceptedDespite(error, context, {
          verdict: state.verdict,
          dispatched: state.dispatched,
        });
        return { message, outcome, accepted: state.verdict };
      }
      const outcome = await this.recordFailed(
        message,
        error,
        context,
        startedAt
      );
      return { message, outcome, accepted: false };
    }
  }

  /**
   * Everything after a provider has answered: the delivery records, the
   * after-send actions, the log line and the caller's result.
   *
   * Throws only when that bookkeeping does, after `state.dispatched` holds the
   * response, so `dispatchMessage`'s catch can still report what the provider
   * said rather than a failure.
   */
  private async recordAccepted(
    message: SendMessage,
    result: Awaited<ReturnType<EmailProviderAdapter["send"]>>,
    context: DispatchContext,
    state: DispatchState,
    startedAt: number
  ): Promise<SendOutcome> {
    // Recorded inline rather than through the after-send action seam, and
    // BEFORE it. That seam exists for PLUGIN side-effects -- ordered,
    // isolated, and registered by whoever installs one -- and core's own
    // durable record of what it sent must not depend on a registry a plugin
    // also writes into. Isolation is not enough on its own: `runActions`
    // awaits each handler in turn, so a handler that blocks on network I/O
    // long enough for the request to be torn down loses the record of a
    // message the provider has already accepted. Writing first means the row
    // exists whatever a plugin does afterwards.
    // Per recipient, not per message. SMTP answers `RCPT TO` one address at
    // a time, so a server can accept the message for some recipients and
    // refuse it for others while the send as a whole succeeds -- and a row
    // saying `sent` for a refused address is a wrong answer to the one
    // question this table exists to answer.
    const refused = refusedMailboxes(result.rejected);
    const recipients = deliveryRecipients(message);
    // A provider is handed the `to` addresses and may build its identifier out of
    // it. The error string is redacted for exactly that reason, and an id
    // like `delivery-user@example.com` carries a recipient into every place
    // this value goes: the delivery row, the response both send routes
    // spread it into, the after-send actions, and the log. An
    // `email.beforeSend` filter can add a BCC the caller never wrote, so the
    // address is not always one the reader already knows.
    //
    // Computed once and used for all four, so the value the caller reads,
    // the value an action receives, the value in the log and the value in
    // the delivery row cannot diverge. Four sanitisations could.
    //
    // Compared against the ACTUAL mailboxes rather than redacted by shape:
    // a Message-ID legitimately contains an `@`, so address-shaped redaction
    // would destroy every RFC-form id while catching nothing else.
    // Two ways an id can carry something it should not: out of the envelope,
    // and out of the body. The adapter is handed both.
    // Kept only if it is SHAPED like an identifier, and then only if it
    // carries nothing this message was built from that is KNOWN here. The
    // shape rule stands in for the question that has no exact answer --
    // whether the id came out of the body -- while the addresses and the
    // attachment filenames are values in scope, so those are compared
    // exactly rather than guessed at.
    const safeMessageId = isRecognisedMessageId(result.messageId)
      ? messageIdWithoutRecipients(
          result.messageId,
          [
            ...recipients.map(recipient => recipient.to),
            ...context.namedRecipients,
          ],
          (context.resolvedAttachments ?? []).map(
            attachment => attachment.filename
          )
        )
      : null;

    /**
     * Whether the message reached the address the caller addressed it to.
     *
     * SMTP answers `RCPT TO` per address, so a server can accept a message
     * for a CC -- including one an `email.beforeSend` filter added, which
     * the caller never asked for -- while refusing the primary recipient,
     * and the message-level result still says it succeeded. `AuthService`
     * assigns this value to `delivered` and withholds a password-reset
     * token from the response on the strength of it, so reporting that send
     * as successful leaves someone who received nothing with no way to
     * continue.
     *
     * The delivery rows are already per-recipient and say `failed` for that
     * address. This makes the value every OTHER sink reads agree with them.
     */
    const deliveredToCaller =
      result.success &&
      !recipients.some(
        recipient =>
          recipient.recipientKind === "to" &&
          refused.has(recipient.to.trim().toLowerCase())
      );

    // Constructed, never the adapter's object. `send`'s declared return type
    // has only these two fields, but returning `result` hands back whatever
    // the provider put on it -- and both send routes spread that straight
    // into an HTTP response. `rejected` carries addresses, including BCC
    // recipients an `email.beforeSend` filter added, and a contributed
    // provider can put anything else there while holding decrypted
    // configuration. What this method promises is what it returns.
    const outcome = outcomeOf(deliveredToCaller, safeMessageId, {
      failure: deliveredToCaller
        ? undefined
        : answeredFailure(result, recipients, refused),
      refused: refusedRecipients(message, refused, result),
    });

    // The provider has answered. Everything below this line is bookkeeping
    // about a message that was already handed over, and the catch beneath
    // the whole block reports a PROVIDER failure -- so an installed logger
    // that throws, or a recorder that does, would otherwise write a second
    // set of failed rows, run the after-send actions again with
    // `success: false`, and tell the caller a delivered message failed.
    state.dispatched = outcome;

    await context.record(
      recipients.map(recipient =>
        acceptedRow(recipient, {
          refused,
          result,
          safeMessageId,
          context,
        })
      )
    );

    // D63 action seam: ordered, isolated side-effects after a send attempt.
    await context.afterSend({
      ...afterSendAddressing(message),
      subject: message.subject,
      success: deliveredToCaller,
      messageId: safeMessageId ?? undefined,
    });

    this.logAccepted(message, context, {
      deliveredToCaller,
      providerAccepted: result.success,
      safeMessageId,
      durationMs: Date.now() - startedAt,
    });

    return outcome;
  }

  /**
   * The log line for a message the provider answered.
   */
  private logAccepted(
    message: SendMessage,
    context: DispatchContext,
    facts: {
      deliveredToCaller: boolean;
      providerAccepted: boolean;
      safeMessageId: string | null;
      durationMs: number;
    }
  ): void {
    if (facts.deliveredToCaller) {
      // Stable, greppable send record for terminal / log-aggregator use.
      // Do not log recipient PII (addresses/subject). Counts keep the record
      // useful for a log aggregator without persisting personal data.
      this.logger.info("email.sent", {
        event: "email.sent",
        provider: context.providerType,
        messageId: facts.safeMessageId,
        durationMs: facts.durationMs,
        toCount: message.to.length,
        ccCount: message.cc?.length ?? 0,
        bccCount: message.bcc?.length ?? 0,
        attachmentCount: context.resolvedAttachments?.length ?? 0,
      });
      return;
    }
    this.logger.warn("email.failed", {
      event: "email.failed",
      provider: context.providerType,
      durationMs: facts.durationMs,
      // A refused primary recipient and a provider-level failure are
      // different operational problems: one is an address the server would
      // not take, the other is the send itself.
      reason: facts.providerAccepted
        ? "primary recipient refused"
        : "provider returned unsuccessful",
    });
  }

  /**
   * The result of a message the provider answered, when the bookkeeping after
   * that answer threw.
   */
  private acceptedDespite(
    error: unknown,
    context: Pick<DispatchContext, "providerType" | "secrets">,
    state: { verdict: boolean; dispatched?: SendOutcome }
  ): SendOutcome {
    // The diagnostic is isolated because the thing it is describing may be
    // the logger itself: a transport that threw once will throw again, and
    // letting it do so here would reject an accepted send for the second
    // time in the same catch -- putting back exactly the outcome this
    // branch exists to prevent.
    try {
      this.logger.error("email.after_send_failed", {
        event: "email.after_send_failed",
        provider: context.providerType,
        ...failureWithout(error, context.secrets),
      });
    } catch {
      // Nowhere left to report it: the reporter is what failed. The send
      // stands, which is the fact that matters to the caller.
    }
    // Absent when the throw landed between the provider's answer and the
    // point the response was built. The provider's own verdict stands --
    // reporting a failure because an identifier could not be assembled is
    // the outcome this branch exists to prevent, and reporting a success
    // the provider never claimed is the outcome the verdict prevents.
    //
    // No identifier travels with it: the one the provider returned has not
    // been through the check that keeps a credential or a recipient out of
    // it, and an unchecked id is the thing that check exists to stop.
    return (
      state.dispatched ??
      (state.verdict
        ? { success: true }
        : { success: false, failure: notAcceptedFailure() })
    );
  }

  /**
   * Record a message the provider refused or never answered.
   */
  private async recordFailed(
    message: SendMessage,
    error: unknown,
    context: DispatchContext,
    startedAt: number
  ): Promise<SendOutcome> {
    const recipients = deliveryRecipients(message);
    const failure = thrownFailure(
      error,
      recipients.map(recipient => recipient.to)
    );
    // Recorded before the action seam, for the reason given in the success
    // path: a plugin handler that blocks must not be able to cost us the
    // record of an attempt. A throw here is the case where the record
    // matters most, since it is the only durable trace of the failure.
    //
    // Contained, like the log line below: a recorder or a logger that throws
    // here would otherwise turn this message's failure into an exception, and
    // on a split send stop every later message from being sent.
    await context.record(
      recipients.map(recipient => ({
        ...rowBase(recipient, context),
        status: "failed" as const,
        // The NORMALISED message, never the cause. `cause` is the provider's
        // original error, and a contributed provider throws it with
        // decrypted configuration in scope -- `Invalid key ${config.apiKey}`
        // is an easy thing to write. Storing it would put a credential in a
        // database column, which is the same disclosure the provider wrapper
        // closes for responses, arriving by a longer route and persisting.
        //
        // Redaction cannot substitute for this: it removes address-shaped
        // text, and an API key is not address-shaped.
        //
        // The cause is not lost -- the log line below records it, which is
        // where a provider's own diagnostic belongs.
        error: failureWithout(error, context.secrets).message,
        // The provider's answer, structured: its kind and status, which say
        // what to do about it without any of its text.
        failure: deliveryFailureOf(failure),
      }))
    );

    // D63 action seam: ordered, isolated side-effects after a send attempt.
    await context.afterSend({
      ...afterSendAddressing(message),
      subject: message.subject,
      success: false,
      messageId: undefined,
    });

    try {
      this.logger.error("email.failed", {
        event: "email.failed",
        provider: context.providerType,
        durationMs: Date.now() - startedAt,
        retryable: failure.retryable,
        ...(failure.status !== undefined ? { status: failure.status } : {}),
        // The cause too, not just the message. A provider's own diagnostic --
        // an SMTP status line, an API error code -- is moved onto `cause` when
        // its failure is normalised, so a log reading only `message` records
        // the generic sentence and loses the one fact worth having.
        ...failureWithout(error, context.secrets),
      });
    } catch {
      // Nowhere left to report it: the reporter is what failed. The failure
      // is still returned, which is what the caller acts on.
    }
    return { success: false, failure };
  }

  /**
   * Record delivery rows, or keep them in `kept` for a keyed send's commit,
   * never letting the recorder's own failure escape.
   */
  private async recordOrKeep(
    rows: EmailDeliveryInput[],
    kept: EmailDeliveryInput[] | undefined
  ): Promise<void> {
    if (kept) {
      kept.push(...rows);
      return;
    }
    try {
      await this.deliveries?.recordAll(rows);
    } catch {
      // The recorder already promises not to throw; one that breaks that
      // promise costs the record of this attempt, never the send.
    }
  }

  /**
   * @experimental Queue an email: stored, sent right after, and retried
   * through the job queue until it is sent or fails for good.
   *
   * Takes every option `send` takes. With `tx`, the handle a plugin's
   * `ctx.db.transaction` passes its callback, the email is stored in that
   * transaction and exists only if it commits; its first attempt is made once
   * it has, before `ctx.db.transaction` resolves. Without `tx` the email is
   * stored and attempted before this returns; a call made while the flow has
   * a transaction open is then refused, since the email would commit on its
   * own.
   *
   * A failure the provider marks temporary is retried with backoff, up to a
   * limit; any other failure fails the email without another attempt. Every
   * attempt sends with `idempotencyKey`, or with one derived from the queued
   * email when none is given, so a retry after a lost response is not
   * delivered twice where the provider takes a key. The message is held
   * sealed under the install's secret, never in the job queue. A retry needs
   * the jobs trigger (`/api/jobs/run`) to run.
   *
   * @returns The queued email's id, and where it stands
   */
  async queue(
    options: Omit<Parameters<EmailService["send"]>[0], "templateSlug"> &
      TxOption
  ): Promise<QueuedEmail> {
    const { tx, ...send } = options;
    return this.enqueue(
      { kind: "message", send },
      { to: send.to, person: send.person, idempotencyKey: send.idempotencyKey },
      tx,
      "email.queue"
    );
  }

  /**
   * @experimental Queue an email made from a template, as `queue` queues a
   * message (see it for `tx`, retries and keys). The template is rendered at
   * each attempt, from the template as saved then, with `variables` as given.
   *
   * @returns The queued email's id, and where it stands
   */
  async queueWithTemplate(
    templateSlug: string,
    to: string | string[],
    variables: Record<string, unknown>,
    options?: NonNullable<Parameters<EmailService["sendWithTemplate"]>[3]> &
      TxOption
  ): Promise<QueuedEmail> {
    const { tx, ...rest } = options ?? {};
    return this.enqueue(
      { kind: "template", slug: templateSlug, to, variables, options: rest },
      { to, person: rest.person, idempotencyKey: rest.idempotencyKey },
      tx,
      "email.queueWithTemplate"
    );
  }

  /**
   * Queue an email inside one of core's own transactions, `tx`, as `queue`
   * queues one inside a plugin's: stored there, so it exists only if `tx`
   * commits, and attempted once the outermost transaction has committed,
   * then retried through the job queue as every queued email is. For core's
   * own notices that must go with the change they report, and never without
   * it. Takes a message, never a template: such a notice's words are core's
   * own, which no template edit changes.
   *
   * @internal
   */
  async queueInCoreTransaction(
    tx: TransactionContext,
    options: Omit<Parameters<EmailService["send"]>[0], "templateSlug">
  ): Promise<QueuedEmail> {
    const checks = {
      to: options.to,
      person: options.person,
      idempotencyKey: options.idempotencyKey,
    };
    const message: QueuedMessage = { kind: "message", send: options };
    this.assertAttachable(message);
    // Only an answer already decided is read inside the transaction, as for
    // a plugin's: deciding reads the database on the pool.
    const held = this.heldGate?.known()?.held === true;
    return this.storeWithin(
      {
        run: work => work(tx),
        afterCommit: effect => afterCommit(this.adapter, effect),
      },
      message,
      checks,
      (sealed, person) => this.queuedInput(sealed, person, held)
    );
  }

  /**
   * @experimental Where the queued emails among `ids` stand, those this
   * caller queued only (a plugin's own, through its `ctx.services.email`);
   * any other id is left out. At most 500 ids.
   */
  async readQueued(ids: readonly string[]): Promise<QueuedEmailStatus[]> {
    return readQueuedEmails(this.adapter, this.keyScope, ids);
  }

  /**
   * @experimental This caller's keyed digest of `address`'s mailbox, the
   * same across restarts and rotations of the install's secret: what each
   * recipient of a queued email's change carries, and what
   * `excludeRecipients` takes. Offered to plugins; the first one is taken
   * outside any transaction, as `ctx.security.digests` asks.
   *
   * @throws {NextlyError} `VALIDATION_ERROR` for a caller with no digest key.
   */
  async recipientDigest(address: string): Promise<string> {
    const digester = recipientDigesterOf(this.keyScope);
    if (!digester) {
      throw NextlyError.validation({
        errors: [
          {
            path: "address",
            code: "INVALID",
            message: "Recipient digests are offered to plugins.",
          },
        ],
      });
    }
    return digester(comparableMailbox(address));
  }

  /**
   * @experimental Cancel the queued email `id` as a person: one waiting, or
   * failed with its message held, is cancelled and its message cleared; one
   * whose attempt is with the provider is asked to stop, which takes effect
   * if that attempt fails. The plugin that queued it is told, with who
   * (`userId`, or null for the site's own code). Whoever calls this has been
   * judged already: the Direct API asks `manage-email-deliveries` first.
   *
   * @throws {NextlyError} `NOT_FOUND` for no such email, and `CONFLICT` for
   *   one already sent or cancelled.
   */
  async cancelQueued(
    id: string,
    by: { userId: string | null; actor?: RequestActor | null }
  ): Promise<{ id: string; state: string }> {
    const result = await cancelQueuedEmailAsPerson(this.adapter, id, by.userId);
    // One in flight keeps its state: its message is cleared, as a request
    // that takes effect if that attempt fails.
    const inFlight = result.state === "sending";
    await this.recordQueuedActivity(
      inFlight ? "cancel-request" : "cancel",
      id,
      inFlight ? ["message"] : ["state", "message"],
      by.actor
    );
    return result;
  }

  /**
   * @experimental Retry the queued email `id` now, as a person: one waiting
   * or retrying is attempted now, and one failed with its message still held
   * waits again with a new job due now (`queued-retry`). Whoever calls this
   * has been judged already: the Direct API and the REST route ask
   * `manage-email-deliveries` first.
   *
   * @throws {NextlyError} `NOT_FOUND` for no such email; `CONFLICT` for one
   *   being sent now, already sent or cancelled, held, or whose message was
   *   cleared.
   */
  async retryQueued(
    id: string,
    by: { actor?: RequestActor | null }
  ): Promise<{ id: string; state: string }> {
    const retried = await retryQueuedEmailAsPerson(this.adapter, id, {
      userId: by.actor?.type === "user" ? (by.actor.id ?? null) : null,
    });
    // The fields the retry itself says it changed.
    await this.recordQueuedActivity(
      "retry",
      id,
      retried.changedFields,
      by.actor
    );
    return { id: retried.id, state: retried.state };
  }

  /**
   * The activity entry for a person's retry or cancel, after the action has
   * committed: a failure to record it is logged, never turned into a failure
   * of an action that already happened.
   */
  private async recordQueuedActivity(
    operation: QueuedEmailOperation,
    queuedId: string,
    changedFields: readonly string[],
    actor: RequestActor | null | undefined
  ): Promise<void> {
    try {
      await recordQueuedEmailActivity({
        operation,
        queuedId,
        changedFields,
        actor,
      });
    } catch (error) {
      this.logger.error("Failed to record a queued email's activity", {
        operation,
        queuedId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * What a send would refuse before anything is resolved, refused when the
   * email is queued rather than at its first attempt: the key, the person,
   * and the recipients as the caller gave them. A staff person is read in
   * `tx` when the email is queued in a transaction, so a user that
   * transaction wrote is seen, as the queued email will be.
   *
   * @returns The person as the send records them, when it names one
   */
  private async assertQueueable(
    checks: QueueChecks,
    tx?: TransactionContext
  ): Promise<PrincipalRef | null> {
    if (checks.idempotencyKey !== undefined) {
      assertIdempotencyKey(checks.idempotencyKey);
    }
    const recorded = await this.personToRecord(checks.person, tx);
    assertSendable(toAddressList(checks.to), {
      namesPerson: recorded !== null,
    });
    return recorded;
  }

  /** Store a queued email, and start its first attempt once it is durable. */
  /**
   * A message as it is queued: a template's copies taken now, so each
   * attempt renders the template as saved when the email was queued.
   */
  private async sealed(message: QueuedMessage): Promise<QueuedMessage> {
    return message.kind === "template"
      ? {
          ...message,
          templateCopies: await this.queuedTemplateCopies(message.slug),
        }
      : message;
  }

  private async enqueue(
    message: QueuedMessage,
    checks: QueueChecks,
    tx: TxOption["tx"],
    operation: string
  ): Promise<QueuedEmail> {
    // Refused before anything is read: a lookup on the pool from inside an
    // open transaction can wait on that transaction's own connection.
    if (tx === undefined) assertNoOpenTransaction(this.adapter, operation);
    // A held site stores it held. Inside a transaction only an answer
    // already decided is read, since deciding reads the database on the
    // pool; one not yet decided is asked once the transaction commits,
    // before the email's first attempt (`afterQueued`).
    const held =
      tx === undefined
        ? await this.isHeld()
        : this.heldGate?.known()?.held === true;
    return this.store(message, checks, tx, operation, held);
  }

  /**
   * After a transaction stored a waiting email: its first attempt, unless the
   * site turns out to be held, asked now that the transaction has committed,
   * where the email is held before any attempt. The email is this site's
   * own, so it is held whatever database the site runs on.
   */
  private async afterQueued(id: string, jobId: string): Promise<void> {
    if (await this.isHeld()) {
      await holdQueuedEmail(this.adapter, id, new Date());
      return;
    }
    await this.firstAttempt(jobId);
  }

  /**
   * Whether the site is held: the gate's answer, decided on the first ask.
   * A service built without a gate is not held.
   */
  private async isHeld(): Promise<boolean> {
    return (await this.heldGate?.now())?.held === true;
  }

  /**
   * Keep an email the site was asked to send, where it is held: stored as a
   * held queued email, unsent, with the checks a queued email gets, and the
   * caller told it was taken, and held. Undefined where the site is not held,
   * or for an attempt at a queued email, which its own gate asked.
   */
  private async keptIfHeld(
    message: QueuedMessage,
    checks: QueueChecks
  ): Promise<EmailSendOutcome | undefined> {
    if (this.queuedAttempt !== undefined || !(await this.isHeld())) {
      return undefined;
    }
    assertNoOpenTransaction(this.adapter, "email.send");
    if (checks.idempotencyKey !== undefined) {
      assertIdempotencyKey(checks.idempotencyKey);
      return this.keepHeldKeyed(message, checks, checks.idempotencyKey);
    }
    await this.store(message, checks, undefined, "email.send", true);
    return { success: true, held: true };
  }

  /**
   * Keep a keyed send a held site was asked for, as its claim would when the
   * site is not held: the key's message is kept once. The same message again
   * is a repeat, answered as one and not stored; another message under the
   * key is refused. The check and the store are one step: both run in one
   * transaction under the digest key's lock, taken exclusive, so two sends
   * with one key at once cannot both find it new.
   */
  private async keepHeldKeyed(
    message: QueuedMessage,
    checks: QueueChecks,
    key: string
  ): Promise<EmailSendOutcome> {
    this.assertAttachable(message);
    // As it is stored: a template's copies taken, so a retry of the same send
    // compares equal to the one kept.
    const sealed = await this.sealed(message);
    const person = await this.assertQueueable(checks);
    const secrets = pluginSettingsSecrets(env);
    return runAdapterTransaction<EmailSendOutcome, TransactionContext>(
      run => this.adapter.transaction(ctx => run(ctx)),
      async tx => {
        await readPrincipalDigests(
          tx.getDrizzle<PrincipalDigestDb>(),
          rowLockServer(this.adapter, this.dialect),
          principalDigestTablesOf(getDialectTables(this.dialect)),
          "exclusive",
          secrets
        );
        const met = await heldKeyMeets(
          tx.getDrizzle<HeldPageDb>(),
          emailQueueTableFor(this.dialect),
          { scope: this.keyScope, dialect: this.dialect },
          key,
          sealed,
          secrets
        );
        if (met === "repeat") {
          return { success: true, held: true, repeat: true };
        }
        if (met === "different-message") {
          throw new NextlyError({
            code: "CONFLICT",
            publicMessage:
              "This idempotency key was already used for a different message.",
            logContext: { reason: "idempotency-key-reused" },
          });
        }
        await storeQueuedEmail(tx, this.queuedInput(sealed, person, true));
        return { success: true, held: true };
      }
    );
  }

  /**
   * Refuse a private file this view may not attach before the email is
   * queued: the attempt that sends it runs in the queue's own view, which no
   * longer knows whose send it was.
   */
  private assertAttachable(message: QueuedMessage): void {
    assertAttachableFiles(
      message.kind === "template"
        ? message.options.attachments
        : message.send.attachments,
      this.attachableFiles
    );
  }

  /** What storing `sealed` for `person` writes, held or not. */
  private queuedInput(
    sealed: QueuedMessage,
    person: PrincipalRef | null,
    held: boolean
  ): QueuedEmailInput {
    return {
      scope: this.keyScope,
      message: sealed,
      person,
      secrets: pluginSettingsSecrets(env),
      lockServer: rowLockServer(this.adapter, this.dialect),
      dialect: this.dialect,
      now: new Date(),
      held,
    };
  }

  /**
   * Store a queued email, held or not, and start its first attempt once it
   * is durable: a held one has no attempt to start.
   */
  private async store(
    message: QueuedMessage,
    checks: QueueChecks,
    tx: TxOption["tx"],
    operation: string,
    held: boolean
  ): Promise<QueuedEmail> {
    this.assertAttachable(message);
    const input = (sealed: QueuedMessage, person: PrincipalRef | null) =>
      this.queuedInput(sealed, person, held);
    if (tx !== undefined) {
      return this.storeWithin(
        linkedTransaction(tx, operation),
        message,
        checks,
        input
      );
    }
    const sealed = await this.sealed(message);
    const person = await this.assertQueueable(checks);
    const stored = await runAdapterTransaction<
      StoredQueuedEmail,
      TransactionContext
    >(
      run => this.adapter.transaction(ctx => run(ctx)),
      ctx => storeQueuedEmail(ctx, input(sealed, person))
    );
    // Stored cancelled: its person was deleted first, and nothing is sent.
    // Stored held: nothing is sent while the site is held.
    if (stored.state !== "waiting") return stored;
    await this.firstAttempt(stored.jobId);
    return {
      id: stored.id,
      state: await this.stateAfterFirstAttempt(stored.id),
    };
  }

  /**
   * Store a queued email inside an open transaction, `within`, and start its
   * first attempt once that transaction has committed: never for one that
   * rolls back, which leaves no email.
   */
  private async storeWithin(
    within: QueueTransaction,
    message: QueuedMessage,
    checks: QueueChecks,
    input: (
      sealed: QueuedMessage,
      person: PrincipalRef | null
    ) => QueuedEmailInput
  ): Promise<QueuedEmail> {
    const stored = await within.run(async adapterTx => {
      // The template is read on the transaction's own connection: read
      // through the pool, it would wait for a connection that this
      // transaction only gives back once it commits, and on a pool of one
      // it would never get one. A copy is taken, so no lock is held.
      const sealed = await runReadsInTransaction(
        adapterTx,
        () => this.sealed(message),
        "none"
      );
      const person = await this.assertQueueable(checks, adapterTx);
      return storeQueuedEmail(adapterTx, input(sealed, person));
    });
    if (stored.state === "waiting") {
      // Undecided as it was stored: asked before its first attempt.
      const undecided = this.heldGate?.known() === undefined;
      await within.afterCommit(() =>
        undecided
          ? this.afterQueued(stored.id, stored.jobId)
          : this.firstAttempt(stored.jobId)
      );
    }
    return { id: stored.id, state: stored.state };
  }

  /**
   * Where a stored email stands after its first attempt, or `waiting` when
   * that cannot be read. Never throws: the email is stored and may already be
   * sent, and a caller told the queue failed would queue it again, under a
   * new id and so a new key.
   */
  private async stateAfterFirstAttempt(id: string): Promise<QueuedEmailState> {
    try {
      return (await queuedEmailState(this.adapter, id)) ?? "waiting";
    } catch (error) {
      warnQuietly(
        this.logger,
        "A queued email's state could not be read after its first attempt.",
        { error: error instanceof Error ? error.message : String(error) }
      );
      return "waiting";
    }
  }

  /**
   * A stored email's first attempt, through its job, then the warning when
   * queued email is overdue. Never throws: the email is stored, and an
   * attempt that could not start is made by the next jobs trigger.
   */
  private async firstAttempt(jobId: string): Promise<void> {
    try {
      await this.runQueuedJob?.(jobId);
    } catch (error) {
      // Contained: the email is stored, and a logger that throws must not
      // turn that into a failed queue the caller would repeat.
      warnQuietly(
        this.logger,
        "A queued email's first attempt did not start; the jobs trigger will make it.",
        { error: error instanceof Error ? error.message : String(error) }
      );
    }
    await warnAboutLateQueuedEmail(this.adapter, this.logger);
  }

  // ============================================================
  // Convenience Methods for Auth Flows
  // ============================================================

  /**
   * Send a password reset email.
   *
   * Uses the `password-reset` template slug. Constructs the reset link
   * from the base URL + the configured reset password path.
   *
   * Path resolution (highest priority first):
   * 1. `options.path` (per-request override)
   * 2. `emailConfig.resetPasswordPath` (global config)
   * 3. `'/admin/reset-password'` (default)
   *
   * Returns the send result rather than `void`. `send()` converts a provider
   * throw into `{ success: false }` instead of propagating it, so a caller that
   * only awaits this cannot tell a failed delivery from a completed one — and
   * for an auth flow that difference decides what the user is told. Callers
   * that genuinely do not care may still ignore the value.
   */
  async sendPasswordResetEmail(
    to: string,
    user: { name: string | null; email: string },
    token: string,
    options?: {
      path?: string;
      /**
       * The staff user the email goes to, by id, so its delivery records name
       * them. Named explicitly, never read off `user`: a caller's user object
       * may carry an id of its own that is no staff user's.
       */
      staffUserId?: string;
    }
  ): Promise<EmailSendOutcome> {
    const baseUrl = this.getBaseUrl();
    const path =
      options?.path ??
      this.emailConfig?.resetPasswordPath ??
      "/admin/reset-password";
    const resetLink = `${baseUrl}${path}?token=${encodeURIComponent(token)}`;

    return this.sendWithTemplate(
      "password-reset",
      to,
      {
        resetLink,
        expiresIn: "1 hour",
        appName: this.getAppName(),
        userName: user.name ?? user.email,
        userEmail: user.email,
        token,
        year: new Date().getFullYear().toString(),
      },
      staffRecipient(options?.staffUserId)
    );
  }

  /**
   * Send an email verification email.
   *
   * Uses the `email-verification` template slug. Constructs the verify link
   * from the base URL + the configured verify email path.
   *
   * Path resolution (highest priority first):
   * 1. `options.path` (per-request override)
   * 2. `emailConfig.verifyEmailPath` (global config)
   * 3. `'/admin/verify-email'` (default)
   *
   * Returns the send result rather than `void`. `send()` converts a provider
   * throw into `{ success: false }` instead of propagating it, so a caller that
   * only awaits this cannot tell a failed delivery from a completed one — and
   * for an auth flow that difference decides what the user is told. Callers
   * that genuinely do not care may still ignore the value.
   */
  async sendEmailVerificationEmail(
    to: string,
    user: { name: string | null; email: string },
    token: string,
    options?: {
      path?: string;
      /**
       * The staff user the email goes to, by id, so its delivery records name
       * them. Named explicitly, never read off `user`: a caller's user object
       * may carry an id of its own that is no staff user's.
       */
      staffUserId?: string;
    }
  ): Promise<EmailSendOutcome> {
    const baseUrl = this.getBaseUrl();
    const path =
      options?.path ??
      this.emailConfig?.verifyEmailPath ??
      "/admin/verify-email";
    const verifyLink = `${baseUrl}${path}?token=${encodeURIComponent(token)}`;

    return this.sendWithTemplate(
      "email-verification",
      to,
      {
        verifyLink,
        expiresIn: "24 hours",
        appName: this.getAppName(),
        userName: user.name ?? user.email,
        userEmail: user.email,
        token,
        year: new Date().getFullYear().toString(),
      },
      staffRecipient(options?.staffUserId)
    );
  }

  /**
   * Send a welcome email.
   *
   * Uses the `welcome` template slug. When `verifyLink` is provided the
   * template includes a "Verify Email" button so the user can confirm
   * their address before logging in.
   *
   * Returns the send result rather than `void`. `send()` converts a provider
   * throw into `{ success: false }` instead of propagating it, so a caller that
   * only awaits this cannot tell a failed delivery from a completed one — and
   * for an auth flow that difference decides what the user is told. Callers
   * that genuinely do not care may still ignore the value.
   */
  async sendWelcomeEmail(
    to: string,
    user: { name: string | null; email: string },
    options?: {
      verifyLink?: string;
      /**
       * The staff user the email goes to, by id, so its delivery records name
       * them. Named explicitly, never read off `user`: a caller's user object
       * may carry an id of its own that is no staff user's.
       */
      staffUserId?: string;
    }
  ): Promise<EmailSendOutcome> {
    return this.sendWithTemplate(
      "welcome",
      to,
      {
        userName: user.name ?? user.email,
        appName: this.getAppName(),
        userEmail: user.email,
        verifyLink: options?.verifyLink ?? "",
        expiresIn: "24 hours",
        year: new Date().getFullYear().toString(),
      },
      staffRecipient(options?.staffUserId)
    );
  }

  /**
   * Whether this instance can actually send mail.
   *
   * Asking is otherwise only possible by trying: `resolveProvider` throws when
   * nothing is configured, so a caller that merely wants to know had to catch
   * the failure — and a caught failure is one nobody sees. Creating a user
   * whose only way in arrives by email needs to know before the user exists,
   * not after.
   */
  async isConfigured(): Promise<boolean> {
    try {
      await this.resolveProvider();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Whether a specific template could be sent right now.
   *
   * A template may name its own provider, and `sendWithTemplate` prefers it
   * over the default — so "is anything configured" is the wrong question for a
   * caller about to send one particular template. An install whose only
   * provider is the one that template names would answer no to `isConfigured`
   * and still send perfectly well.
   *
   * Resolves the provider by the same precedence as the send itself, so the
   * answer matches what would happen. A template that cannot be looked up, or
   * is inactive, falls through to the default — again as the send does.
   */
  async canSendTemplate(templateSlug: string): Promise<boolean> {
    let providerId: string | undefined;

    try {
      const { template } =
        await this.templateService.resolveForSend(templateSlug);
      // The stored template's provider, whichever version sends: the code
      // supplies only content (see sendWithTemplate), and sends whenever the
      // stored template doesn't (inactive, or not overridden).
      const hasCode = !!this.codeTemplateFor(templateSlug);
      if (template && (template.isActive || hasCode)) {
        providerId = template.providerId ?? undefined;
      }
    } catch {
      // The template lookup failing is not an answer about the provider: the
      // send would fall back to the default here, so ask about that instead.
    }

    try {
      await this.resolveProvider(providerId);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * How a template's send is addressed. The send's own From and Reply-To win
   * over the template's, which are rendered from the send's data; the
   * template's copies follow the send's own. A template that carries a
   * secret copies nobody, even with copies stored on it past the save-time
   * check: those are left out, and the leaving out is logged.
   *
   * @throws NextlyError, not retryable, when the template's From or Reply-To
   *   cannot be used (see `template-envelope.ts`)
   */
  private templateEnvelope(
    template: EmailTemplateRecord | null,
    slug: string,
    variables: Record<string, unknown>,
    given: {
      to: string | string[];
      from?: string;
      replyTo?: string;
      cc?: string[];
      bcc?: string[];
      /** False for a test, which reaches only the person who asked for it. */
      templateCopies: boolean;
    }
  ): { from?: string; replyTo?: string; cc?: string[]; bcc?: string[] } {
    const from =
      given.from ??
      (template?.fromOverride != null
        ? renderTemplateFrom(template.fromOverride, variables, slug)
        : undefined);
    const replyTo =
      given.replyTo ??
      (template?.replyTo != null
        ? renderTemplateReplyTo(template.replyTo, variables, slug)
        : undefined);
    return {
      from,
      replyTo,
      ...withTemplateCopies(
        { to: given.to, cc: given.cc, bcc: given.bcc },
        given.templateCopies
          ? this.templateCopies(template, slug, this.frozenCopies)
          : { cc: null, bcc: null }
      ),
    };
  }

  /**
   * The copies a template adds to every send: its stored `cc` and `bcc`, or
   * `frozen` in their place when given, and none either way on a template
   * that carries a secret now. Checked on the template as it is at the send,
   * so copies frozen when an email was queued are left out once its owner
   * marks it as carrying a secret.
   */
  private templateCopies(
    template: EmailTemplateRecord | null,
    slug: string,
    frozen?: { cc: string[]; bcc: string[] }
  ): { cc: string[] | null; bcc: string[] | null } {
    const copies = frozen ?? {
      cc: template?.cc ?? null,
      bcc: template?.bcc ?? null,
    };
    if (template?.carriesSecret && (copies.cc?.length || copies.bcc?.length)) {
      this.logger.warn(
        "Left out an email template's copies: the template carries a secret",
        { slug }
      );
      return { cc: null, bcc: null };
    }
    return copies;
  }

  /**
   * The copies a queued template email will be sent with, as the template
   * has them now, so erasing a copied address finds the email. None when the
   * template cannot be read, as a send falls back to the site's code version
   * then too.
   */
  private async queuedTemplateCopies(
    slug: string
  ): Promise<{ cc: string[]; bcc: string[] }> {
    let template: EmailTemplateRecord | null = null;
    try {
      ({ template } = await this.templateService.resolveForSend(slug));
    } catch {
      return { cc: [], bcc: [] };
    }
    const copies = this.templateCopies(template, slug);
    return { cc: copies.cc ?? [], bcc: copies.bcc ?? [] };
  }

  /** The site's code version of a template, from `email.templates`, if it sets one. */
  private codeTemplateFor(slug: string) {
    const key = CODE_TEMPLATE_KEYS[slug];
    return key ? this.emailConfig?.templates?.[key] : undefined;
  }

  // ============================================================
  // Private: Provider Resolution
  // ============================================================

  /**
   * Resolve the provider adapter and "from" address.
   *
   * Priority:
   * 1. Specific DB provider (by ID)
   * 2. DB default provider
   * 3. Code-first config from `defineConfig({ email })`
   * 4. Error
   */
  /**
   * The provider a send will actually use, falling back to the log transport.
   *
   * Deliberately separate from `resolveProvider`. Auth calls `isConfigured()`
   * to decide whether to return a password-reset token in the response, and
   * `isConfigured` answers by asking `resolveProvider` whether anything is
   * configured. Putting the fallback in that method would make the answer
   * permanently yes and silently change the auth branch, so the fallback lives
   * only on the path that sends.
   */
  private async resolveProviderForSend(providerId?: string): Promise<{
    adapter: EmailProviderAdapter;
    from: string;
    providerType: string;
    providerName: string;
    resolvedProviderId?: string;
  }> {
    try {
      return await this.resolveProvider(providerId);
    } catch (error) {
      // A specific provider was asked for and could not be resolved: that is a
      // real failure, not an unconfigured install, so it must not be swallowed
      // into a log write that reports success.
      if (providerId !== undefined) throw error;

      const definition = getEmailProviderRegistry().get(LOG_PROVIDER_TYPE);

      return {
        adapter: definition.createAdapterFrom({}),
        // Nothing configured a sender, so the address only has to be valid and
        // obviously local. A caller-supplied `from` still wins downstream.
        from: this.emailConfig?.from ?? "nextly@localhost",
        providerType: LOG_PROVIDER_TYPE,
        providerName: definition.label,
      };
    }
  }

  /**
   * The provider a send goes through under `rule`: the log on a site whose
   * rule writes every email there, whatever provider is set up or named,
   * with the From that provider would send from where one resolves, so the
   * log shows the message as it would go out; else the provider the send
   * resolves, as `resolveProviderForSend` does.
   */
  private async providerForRule(
    rule: EmailRule | undefined,
    providerId?: string
  ): ReturnType<EmailService["resolveProviderForSend"]> {
    if (rule?.route !== "log") return this.resolveProviderForSend(providerId);
    let from = this.emailConfig?.from ?? "nextly@localhost";
    try {
      ({ from } = await this.resolveProvider(providerId));
    } catch {
      // None is set up, or the one named can't be used here: nothing is sent
      // through it, so the site's own From stands in.
    }
    return {
      adapter: createLogProvider({
        ...logProviderConfigFor(process.env.NODE_ENV),
        site: rule.environment,
      }),
      from,
      providerType: LOG_PROVIDER_TYPE,
      providerName: providerLabel(LOG_PROVIDER_TYPE),
    };
  }

  private async resolveProvider(providerId?: string): Promise<{
    adapter: EmailProviderAdapter;
    from: string;
    providerType: string;
    /** The stored provider's name, or the kind's label for one set in code. */
    providerName: string;
    /**
     * The stored provider this resolved to, when a stored one was used.
     *
     * The caller's `providerId` is not the same fact: a send that names no
     * provider still uses the database DEFAULT, and recording `null` for those
     * would leave most of a provider's history unattached to it — which is the
     * majority of sends, not an edge case.
     */
    resolvedProviderId?: string;
  }> {
    // 1. Specific provider by ID
    if (providerId) {
      const provider =
        await this.providerService.getProviderDecrypted(providerId);
      return {
        adapter: this.createAdapterFromRecord(provider),
        from: this.formatFromAddress(
          provider.fromName ?? null,
          provider.fromEmail
        ),
        providerType: provider.type,
        providerName: provider.name,
        resolvedProviderId: provider.id,
      };
    }

    // 2. DB default provider.
    //
    // The catch covers the LOOKUP only. Adapter construction now validates the
    // stored configuration, and a validation failure is not a reason to fall
    // through: a default whose configuration no longer parses would otherwise
    // send silently through the code-first account instead, or report "no
    // provider configured" when one is plainly selected. Falling back is right
    // for a database that is not ready yet; it is wrong for a default that is
    // there and broken.
    let defaultProvider: Awaited<
      ReturnType<EmailProviderService["getDefaultProviderDecrypted"]>
    > = null;
    try {
      defaultProvider =
        await this.providerService.getDefaultProviderDecrypted();
    } catch (error) {
      this.logger.warn(
        "Failed to look up default email provider from DB — trying code-first config",
        {
          error: error instanceof Error ? error.message : String(error),
        }
      );
    }

    if (defaultProvider && defaultProvider.isActive) {
      // Outside the try: a throw here means the selected default is unusable,
      // and the caller needs to hear that rather than have another account
      // substituted for it.
      return {
        adapter: this.createAdapterFromRecord(defaultProvider),
        from: this.formatFromAddress(
          defaultProvider.fromName ?? null,
          defaultProvider.fromEmail
        ),
        providerType: defaultProvider.type,
        providerName: defaultProvider.name,
        resolvedProviderId: defaultProvider.id,
      };
    }

    // 3. Code-first config
    if (this.emailConfig?.providerConfig) {
      return {
        adapter: this.createAdapterFromConfig(this.emailConfig.providerConfig),
        from: this.emailConfig.from,
        providerType: this.emailConfig.providerConfig.provider,
        providerName: providerLabel(this.emailConfig.providerConfig.provider),
      };
    }

    // 4. No provider — operator-actionable public message; no identifiers
    // involved here, so logContext stays empty.
    throw new NextlyError({
      code: "BUSINESS_RULE_VIOLATION",
      publicMessage:
        "No email provider configured. Add a provider in Email > Sending, or configure one in defineConfig({ email: { providerConfig } }).",
    });
  }

  /**
   * How email goes out when no database provider is chosen, for the admin's
   * Sending tab: the default From address and the provider set in the site's
   * code, if any, by type and label only (never its configuration), and
   * whether the server runs in development, where the Log provider is meant.
   */
  sendingSettings(): {
    from: string | null;
    codeProvider: { type: string; label: string } | null;
    development: boolean;
  } {
    const providerConfig = this.emailConfig?.providerConfig;
    let codeProvider: { type: string; label: string } | null = null;
    if (providerConfig) {
      const type = providerConfig.provider;
      const registry = getEmailProviderRegistry();
      codeProvider = {
        type,
        label: registry.has(type) ? registry.get(type).label : type,
      };
    }
    return {
      from: this.emailConfig?.from ?? null,
      codeProvider,
      development: process.env.NODE_ENV === "development",
    };
  }

  // ============================================================
  // Private: Adapter Factories
  // ============================================================

  /**
   * Create a provider adapter from a DB provider record (decrypted).
   */
  private createAdapterFromRecord(record: {
    type: string;
    configuration: Record<string, unknown>;
  }): EmailProviderAdapter {
    const config = record.configuration;

    // Built-ins + plugin-contributed provider types (C2/D65). Unknown type →
    // BUSINESS_RULE_VIOLATION (raised by the registry).
    return getEmailProviderRegistry().create(record.type, config);
  }

  /**
   * Create a provider adapter from code-first config (`defineConfig()`).
   */
  private createAdapterFromConfig(
    providerConfig: NonNullable<EmailConfig["providerConfig"]>
  ): EmailProviderAdapter {
    // Resolved through the registry, exactly as a database-stored provider is.
    // A hardcoded switch here meant a plugin could register a provider that was
    // dispatchable from the admin and unusable from defineConfig -- the same
    // provider working or not depending on where it was configured.
    //
    // `provider` names the type; the rest of the object is its configuration,
    // which the registered provider validates before building anything.
    // `custom` is the union's discriminant, present only on the plugin branch
    // and never part of a provider's own configuration, so it is dropped before
    // parseConfig sees it. Narrowed rather than destructured off the union,
    // since the built-in shapes do not carry the key at all.
    const { provider, ...rest } = providerConfig;
    const configuration =
      "custom" in providerConfig
        ? Object.fromEntries(
            Object.entries(rest).filter(([key]) => key !== "custom")
          )
        : rest;

    return getEmailProviderRegistry().create(provider, configuration);
  }

  // ============================================================
  // Private: Helpers
  // ============================================================

  /**
   * The address this service's links will name, or the refusal that says
   * which setting to add. Public so a flow that must not reveal anything by
   * failing late (a password reset answers the same whether or not an
   * account exists) can ask first, before it looks anyone up.
   */
  linkOrigin(): string {
    return this.getBaseUrl();
  }

  /**
   * Get the base URL for email links. Delegates to the shared `getBaseUrl`
   * helper so email templates and absolutized media URLs resolve through
   * the same priority chain (emailConfig.baseUrl > NEXT_PUBLIC_APP_URL > the
   * request's known address), and refuses rather than guess a host.
   */
  private getBaseUrl(): string {
    return getBaseUrl(this.emailConfig?.baseUrl);
  }

  /**
   * Get the application name for email templates.
   */
  private getAppName(): string {
    return this.emailConfig?.appName ?? DEFAULT_APP_NAME;
  }

  /**
   * The person a send names, by kind and id, or null for none: a staff user
   * (`{ kind: "staff", id }`) or a plugin-defined person. Refused when it is
   * given and cannot name a person, since a record kept under it could never
   * be matched by the deletion that erases the person's records; and refused
   * when it names a staff user who does not exist, for the same reason.
   */
  private async personToRecord(
    value: unknown,
    tx?: TransactionContext
  ): Promise<PrincipalRef | null> {
    if (value === undefined || value === null) return null;
    const staff = staffPersonOf(value);
    if (!staff) return pluginPersonToRecord(value);
    // In `tx` when there is one: on PostgreSQL and MySQL the pool is another
    // connection, which cannot see a user that transaction has written.
    const db = tx
      ? tx.drizzleWithRelations<typeof this.db>(
          getStaticRelations(this.dialect)
        )
      : this.db;
    let user: { id: string } | undefined;
    try {
      user = await db.query.users.findFirst({
        where: { id: requireFilterValue(staff.id, "person.id") },
        columns: { id: true },
      });
    } catch (error) {
      // The canonical error, as every other database failure of a send is.
      throw NextlyError.fromDatabaseError(toDbError(this.dialect, error));
    }
    if (!user) {
      throw NextlyError.validation({
        errors: [
          {
            path: "person",
            code: "NOT_FOUND",
            message: "`person` names a staff user who does not exist.",
          },
        ],
        logContext: { operation: "email.send" },
      });
    }
    // The id as stored, not as the caller spelled it: on MySQL's usual
    // case-insensitive collation the two can differ, and the record, the
    // deleted-people digest and the deletion must all name one spelling.
    return staffPerson(String(user.id));
  }

  /**
   * Format a "from" address: `"Name <email>"` or just `"email"`.
   */
  private formatFromAddress(name: string | null, email: string): string {
    if (name) return `${name} <${email}>`;
    return email;
  }
}

/**
 * The send options that name the staff user a core email goes to, so its
 * delivery records name them and their deletion erases those records; none
 * for a caller that named no staff user.
 */
function staffRecipient(
  staffUserId: string | undefined
): { person: PrincipalRef } | undefined {
  // An id longer than a record can hold is sent naming nobody, as every core
  // email was before staff users were named, rather than refused.
  return isStaffPersonId(staffUserId)
    ? { person: staffPerson(staffUserId) }
    : undefined;
}

/**
 * The plugin-defined person a send names, by kind and id. Refused when it
 * cannot name one: recorded as it is, it could never be matched by the report
 * that erases the person's records.
 */
function pluginPersonToRecord(value: unknown): PrincipalRef {
  const ref = principalRefOf(value);
  // Of a kind a running plugin registers, too: a misspelled kind is one no
  // deletion report can name, so a record kept under it would outlive the
  // person it names.
  if (ref && getPrincipalKind(ref.kind)) return ref;
  throw NextlyError.validation({
    errors: [
      {
        path: "person",
        code: "INVALID",
        message:
          '`person` must name a staff user (`{ kind: "staff", id }`) or a plugin-defined person by the full name of a registered kind, with an id a delivery record can hold for a staff user, and of 1 to 128 characters for a plugin-defined person.',
      },
    ],
    logContext: { operation: "email.send" },
  });
}

/**
 * A provider's failure as it is stored and logged, with the send's secrets
 * blanked out of its message and its cause: a provider whose error quotes
 * the message it was handed must not put a live link on the delivery record
 * or in the log.
 */
function failureWithout(
  error: unknown,
  secrets: readonly string[]
): ReturnType<typeof describeProviderFailure> {
  const described = describeProviderFailure(error);
  if (secrets.length === 0) return described;
  return described.cause === undefined
    ? { message: withoutSecrets(described.message, secrets) }
    : {
        message: withoutSecrets(described.message, secrets),
        cause: withoutSecrets(described.cause, secrets),
      };
}
