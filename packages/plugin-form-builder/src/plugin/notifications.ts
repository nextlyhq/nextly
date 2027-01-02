/**
 * Submission notification emails: building each email from a form's
 * notifications and the submitted values, its recipients and attachments,
 * queueing them in the submission's transaction with a record of each send,
 * and the dependencies resending uses.
 */

import { createHash } from "node:crypto";

import { NextlyError, type PluginEmailService } from "@nextlyhq/plugin-sdk";

import { submissionAnswers } from "../emails/answers";
import { type RecordedSend, recordSend } from "../handlers/forget-sends";
import {
  type AttachmentResolver,
  asMediaAttachments,
  filesSentWith,
  type NotificationFilesDeps,
  privateFileAttachments,
  type SentFiles,
} from "../handlers/notification-files";
import type { ResendDeps } from "../handlers/resend";
import { notificationSendDetails } from "../handlers/send-record";
import { answeredBySite } from "../handlers/upload-claims";
import type {
  AnyFormField,
  BeforeEmailFilterContext,
  FormNotification,
  FormEmailNotification,
  ResolvedFormBuilderConfig,
} from "../types";
import { parseFieldRef } from "../utils/field-references";
import {
  attachFieldsOf,
  attachmentsFrom,
  fieldsMarkedToAttach,
  conditionsMet,
  conditionsOf,
  teamAddressesOf,
} from "../utils/notification-model";

import type { NextlyInstance } from "./instance";
import { parentFormId } from "./submission-write";

/**
 * Resolve a `{{fieldName}}` template reference against submitted values.
 * Plain strings (e.g. email addresses) are returned as-is.
 */
function resolveFieldRef(ref: string, data: Record<string, unknown>): string {
  // The pattern is shared with the admin, which decides whether a value is a
  // reference at all. Written twice, a value the editor accepted and this did
  // not would be delivered with its braces intact.
  const name = parseFieldRef(ref);
  if (name === null) return ref;
  const value = data[name];
  return typeof value === "string" ? value : "";
}

// ---------------------------------------------------------------------------
// Attachment collection for file fields
// ---------------------------------------------------------------------------

/**
 * Scan form fields for file-upload fields marked `attachToEmail` and
 * collect the corresponding mediaIds from the submitted data. Returns
 * an array of `{ mediaId }` objects ready to pass as `attachments` to
 * `emailService.sendWithTemplate()`.
 *
 * Skips empty/missing values silently (optional file fields). Handles
 * both single-value and `multiple: true` file fields.
 *
 * @internal Exported for testing — not part of the public plugin API.
 */
export function collectAttachmentInputs(
  fields: Array<Record<string, unknown>>,
  submittedData: Record<string, unknown>
): Array<{ mediaId: string }> {
  return attachmentsFrom(fieldsMarkedToAttach(fields), submittedData);
}

// ---------------------------------------------------------------------------
// Submission notification handler
// ---------------------------------------------------------------------------

/**
 * Normalize a JSON column value from a raw DB row into an object. Hook
 * contexts carry the row as stored, so the value may be an already-parsed
 * object (jsonb dialects) or a serialized string (text-storage dialects).
 *
 * @internal Exported for testing — not part of the public plugin API.
 */
export function parseJsonColumn(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Trim an address list and drop blanks; undefined when nothing remains. */
function normalizeAddressList(
  addresses: readonly string[] | undefined
): string[] | undefined {
  if (!Array.isArray(addresses)) return undefined;
  const cleaned = addresses
    .map(address => (typeof address === "string" ? address.trim() : ""))
    .filter(Boolean);
  return cleaned.length > 0 ? cleaned : undefined;
}

/** Why a notification rule produced no email for a given submission. */
export interface SkippedNotification {
  notificationId: string;
  reason: "empty-recipient" | "condition-unmet" | "no-template";
}

/**
 * Resolve a form's notification rules against one submission into outgoing
 * email descriptors, honoring everything a rule can configure: the send
 * condition gates the rule, the recipient/reply-to resolve `{{fieldName}}`
 * references, and the sender falls back from the rule's own address to the
 * plugin's `notifications.defaultFrom` (undefined lets the template/provider
 * default apply downstream).
 *
 * @internal Exported for testing — not part of the public plugin API.
 */
export function buildNotificationEmails(input: {
  notifications: readonly FormNotification[];
  submittedData: Record<string, unknown>;
  formName: unknown;
  submissionId: unknown;
  defaultFrom?: string;
  /**
   * The form's fields, which turn the answers into `_submission.answers`, the
   * list the starter messages loop over. Absent, the list is empty and
   * templates that name answers by field (`{{ full_name }}`) still read them
   * as before.
   */
  fields?: readonly AnyFormField[];
  /**
   * The files that go with the submission, by file field (`filesSentWith`).
   * Absent, no email names any.
   */
  files?: SentFiles;
}): { emails: FormEmailNotification[]; skipped: SkippedNotification[] } {
  const { notifications, submittedData, formName, submissionId, defaultFrom } =
    input;
  const files = input.files ?? {};
  // Built once: every notification of a submission lists the same answers.
  const answers = submissionAnswers(input.fields ?? [], submittedData, files);

  const seen = new Set<string>();
  const emails: FormEmailNotification[] = [];
  const skipped: SkippedNotification[] = [];

  for (const notification of notifications) {
    if (!notification.enabled) continue;

    if (!notification.templateSlug) {
      skipped.push({ notificationId: notification.id, reason: "no-template" });
      continue;
    }

    // Deduplicate (UI can append duplicates on repeated saves). For id-less
    // rules (API-authored), only an exact structural duplicate counts — a
    // to+template key would silently drop distinct rules that share a
    // recipient and template but differ elsewhere (e.g. their condition).
    const key = notification.id || JSON.stringify(notification);
    if (seen.has(key)) continue;
    seen.add(key);

    // Unmet send conditions skip the rule for this submission — an expected
    // state, never an error. Read through the notification model, so a rule
    // saved with one condition and one saved with several both count.
    if (!conditionsMet(conditionsOf(notification), submittedData)) {
      skipped.push({
        notificationId: notification.id,
        reason: "condition-unmet",
      });
      continue;
    }

    const to = recipientsFor(notification, submittedData);

    if (to === undefined) {
      skipped.push({
        notificationId: notification.id,
        reason: "empty-recipient",
      });
      continue;
    }

    const cc = normalizeAddressList(notification.cc);
    const bcc = normalizeAddressList(notification.bcc);

    // Sender resolution: the rule's own address wins, then the plugin's
    // configured default; undefined defers to the template/provider chain.
    const from =
      notification.senderEmail?.trim() || defaultFrom?.trim() || undefined;

    // Reply-To resolves {{fieldName}} like recipients do; a reference to a
    // field the visitor left empty degrades to "no Reply-To header" rather
    // than an invalid address.
    const replyTo = notification.replyTo
      ? resolveFieldRef(notification.replyTo, submittedData).trim() || undefined
      : undefined;

    emails.push({
      to,
      templateSlug: notification.templateSlug,
      // `_submission` holds the answers by label and the id. A field name must
      // start with a letter, so no submitted field can share this name, and
      // every field still reaches templates under its own name as before.
      variables: {
        ...submittedData,
        formName,
        submissionId,
        _submission: { id: submissionId, answers },
      },
      providerId: notification.providerId,
      from,
      replyTo,
      cc,
      bcc,
      notificationId: notification.id,
      attachments: attachmentsFrom(
        attachFieldsOf(notification, input.fields ?? []),
        files
      ),
    });
  }

  return { emails, skipped };
}

/**
 * Who a notification goes to for these answers: the visitor's address from
 * the field it names, or the team's addresses, one as a string as before and
 * several as a list. Every address is trimmed on the way out, so
 * whitespace-only values count as empty and stray spaces never reach the
 * provider as headers. Undefined when nobody is left to send to.
 */
function recipientsFor(
  notification: FormNotification,
  data: Record<string, unknown>
): string | string[] | undefined {
  if (notification.recipientType === "field") {
    return resolveFieldRef(notification.to, data).trim() || undefined;
  }
  const addresses = teamAddressesOf(notification);
  if (addresses.length === 0) return undefined;
  return addresses.length === 1 ? addresses[0] : addresses;
}

/** The write an in-transaction handler on the submissions is handed. */
type SubmissionWrite = Parameters<
  Parameters<NextlyInstance["hooks"]["onInTransaction"]>[1]
>[0];

/**
 * The parent form, read on the submission's own transaction, so a form the
 * same transaction wrote is seen and no second connection is taken. Read
 * with no lock: the closing hold takes the one the form needs. Null for a
 * form that is not there, which sends nothing.
 */
async function formInTransaction(
  nextly: NextlyInstance,
  write: SubmissionWrite,
  formsSlug: string,
  formId: string
): Promise<Record<string, unknown> | null> {
  try {
    return await nextly.services.ownCollections.findEntryByIdInTransaction(
      write.transaction,
      formsSlug,
      formId,
      { lock: "none" }
    );
  } catch (err) {
    if (!NextlyError.isNotFound(err)) throw err;
    nextly.logger.error?.("Form Builder: form not found", { formId });
    return null;
  }
}

/**
 * Queue a new submission's notifications in the transaction that stores it.
 *
 * Each active notification whose conditions the answers meet is queued
 * through the email service's queued send with the write's transaction, and
 * recorded with the submission in it too, so the submission, its queued
 * emails and their records commit together or not at all: a stop between
 * the insert and the commit leaves none of them, and one after it leaves the
 * emails queued for the jobs trigger to send. Nothing is sent here: each
 * email's first attempt starts once the outermost transaction commits.
 *
 * The `form-builder.beforeEmail` filter runs here, inside the transaction,
 * so a handler that throws refuses the submission, and a transaction retried
 * after a version conflict runs it again.
 */
export async function queueSubmissionNotifications(
  write: SubmissionWrite,
  config: ResolvedFormBuilderConfig,
  nextly: NextlyInstance,
  read: { formsSlug: string; files: NotificationFilesDeps }
): Promise<void> {
  const { formsSlug } = read;
  const target = submissionToNotify(write, config);
  if (!target) return;
  const { submission, formId } = target;

  const form = await formInTransaction(nextly, write, formsSlug, formId);
  if (!form) return;

  const notifications = Array.isArray(form.notifications)
    ? (form.notifications as FormNotification[])
    : [];
  const emailService = nextly.services.email;
  if (notifications.length === 0 || !emailService) return;

  // Read either way: as an object, or serialized as a dialect that stores
  // JSON columns as text keeps it. Without parsing a serialized one,
  // {{field}} recipients, reply-to references, and send conditions all
  // silently see an empty submission.
  const submittedData = parseJsonColumn(submission.data);
  const fields = Array.isArray(form.fields)
    ? (form.fields as AnyFormField[])
    : [];

  // The files that go with it: its uploads were claimed for it earlier in
  // this transaction.
  const files = await filesSentWith(read.files, write.transaction, {
    submissionId: String(write.id),
    formId,
    fields,
    answers: submittedData,
    storedBySite: answeredBySite(write.context),
  });

  // -- Build phase: resolve each enabled notification into an outgoing
  // descriptor (the value the D63 seam transforms).
  const { emails, skipped } = buildNotificationEmails({
    notifications,
    submittedData,
    formName: form.name,
    submissionId: write.id,
    defaultFrom: config.notifications.defaultFrom,
    fields,
    files,
  });
  logSkippedNotifications(skipped, form.slug, nextly.logger);
  if (emails.length === 0) return;

  // -- Seam: thread the outgoing notifications through the D63 filter so user
  // config (and any other registered handler) can modify/filter them.
  const finalEmails = await nextly.filters.apply<
    FormEmailNotification[],
    BeforeEmailFilterContext
  >("form-builder.beforeEmail", emails, { form, submission });

  // -- Queue phase: store the (possibly transformed) outgoing notifications
  // in the submission's transaction. An email cannot be taken back, so none
  // is attempted until that transaction (or the caller's, when the
  // submission is saved inside one) commits, and a rollback leaves nothing
  // queued.
  const submissionId = write.id;
  await queueNotificationEmails({
    emails: finalEmails,
    emailService,
    logger: nextly.logger,
    formSlug: form.slug,
    submissionId,
    // Those of the file fields marked for email attachment, for an email a
    // filter added that names no files of its own.
    fileAttachments: attachmentsFrom(fieldsMarkedToAttach(fields), files),
    attachments: privateFileAttachments(read.files, write.transaction),
    tx: write.db,
    // Kept so marking the submission Spam, or deleting it, can call off or
    // forget what it sent, and so its page can say what became of it.
    record: async (sent, email) =>
      recordSend(nextly, write.transaction, submissionId, {
        ...sent,
        ...(await notificationSendDetails(nextly, {
          formId,
          notifications,
          email,
        })),
      }),
  });
}

/**
 * The new submission a write asks notifications for, and its form's id, or
 * undefined when it asks for none: not a create, notifications switched off
 * for the whole plugin, spam, or a row naming no form.
 */
function submissionToNotify(
  write: SubmissionWrite,
  config: ResolvedFormBuilderConfig
): { submission: Record<string, unknown>; formId: string } | undefined {
  // The plugin-level kill switch: `notifications.enabled: false` turns off
  // all form emails regardless of per-rule state.
  if (write.operation !== "create" || !config.notifications.enabled) {
    return undefined;
  }
  // The submission as the write leaves it, in the shape a read returns.
  const submission = write.data as Record<string, unknown> | undefined;
  // Spam is stored for review, but nobody gets emailed about it — otherwise
  // every bot hit would trigger the form's notification rules. Marking it
  // Not spam later queues nothing either.
  if (!submission || submission.status === "spam") return undefined;
  const formId = parentFormId(submission);
  return formId ? { submission, formId } : undefined;
}

/**
 * Log why each skipped notification was not queued: an empty recipient as a
 * warning, and unmet conditions or a missing template, which are expected
 * states rather than faults, at debug level only.
 */
function logSkippedNotifications(
  skipped: readonly SkippedNotification[],
  formSlug: unknown,
  logger: Pick<NextlyInstance["logger"], "warn" | "debug">
): void {
  for (const skip of skipped) {
    if (skip.reason === "empty-recipient") {
      logger.warn?.("Form Builder: empty recipient, skipping notification", {
        notificationId: skip.notificationId,
        formSlug,
      });
    } else {
      logger.debug?.("Form Builder: notification skipped", {
        notificationId: skip.notificationId,
        formSlug,
        reason: skip.reason,
      });
    }
  }
}

/**
 * What Resend builds and queues with, from a context: the notification's
 * email as `buildNotificationEmails` makes it, whether or not it is active
 * or its conditions hold (a person chose to send it); the send filters; and
 * the queue, as a submission's own notifications are queued.
 */
export function resendDeps(
  ctx: Pick<NextlyInstance, "self" | "filters" | "services" | "logger">,
  config: ResolvedFormBuilderConfig,
  files?: NotificationFilesDeps
): ResendDeps {
  const declaredForms = config.formOverrides.slug;
  const declaredSubmissions = config.formSubmissionOverrides.slug;
  return {
    formsSlug: ctx.self.collections[declaredForms] ?? declaredForms,
    submissionsSlug:
      ctx.self.collections[declaredSubmissions] ?? declaredSubmissions,
    files: (transaction, form, submission) =>
      files === undefined
        ? Promise.resolve({})
        : filesSentWith(files, transaction, {
            submissionId: idText(submission.id),
            formId: idText(form.id),
            fields: form.fields,
            answers: parseJsonColumn(submission.data),
          }),
    build: (form, submission, notification, sentFiles) =>
      buildNotificationEmails({
        notifications: [
          {
            ...notification,
            enabled: true,
            condition: undefined,
            conditions: undefined,
          },
        ],
        submittedData: parseJsonColumn(submission.data),
        formName: form.name,
        submissionId: idText(submission.id),
        defaultFrom: config.notifications.defaultFrom,
        fields: Array.isArray(form.fields)
          ? (form.fields as AnyFormField[])
          : [],
        files: sentFiles,
      }).emails[0],
    filter: (emails, form, submission) =>
      ctx.filters.apply<FormEmailNotification[], BeforeEmailFilterContext>(
        "form-builder.beforeEmail",
        emails,
        { form, submission }
      ),
    queue: input =>
      queueNotificationEmails({
        emails: input.emails,
        emailService: ctx.services.email,
        logger: ctx.logger,
        formSlug: undefined,
        submissionId: input.key,
        fileAttachments: [],
        ...(files !== undefined
          ? { attachments: privateFileAttachments(files, input.transaction) }
          : {}),
        tx: input.tx,
        excludeRecipients: input.excludeRecipients,
        record: input.record,
      }),
  };
}

/** A submission's id as text: a string or a number by dialect. */
function idText(id: unknown): string {
  if (typeof id === "number") return `${id}`;
  return typeof id === "string" ? id : "";
}

/**
 * The key a notification is queued under: its submission, its place among
 * the submission's emails, and a short digest of its notification's id. The
 * place keeps apart two emails of one notification (a `beforeEmail` hook
 * may add a copy of one), and the digest keeps the key short whatever the
 * id's length. The same submission's emails, built again, get the same keys.
 */
function notificationKey(
  submissionId: string,
  index: number,
  notificationId: string | undefined
): string {
  const digest = createHash("sha256")
    .update(notificationId ?? "")
    .digest("hex")
    .slice(0, 16);
  return `form-notification:${submissionId}:${index}:${digest}`;
}

/**
 * Queue each notification, and log where it stands.
 *
 * Queued through the email service's queued send rather than sent once: the
 * queue makes the first attempt at once (with `tx`, once that transaction
 * commits), and a failure a retry can help is tried again through the job
 * queue, with backoff, until it is sent or fails for good, never dropped.
 * Each carries an idempotency key from its submission and notification
 * (`notificationKey`), so a provider that takes keys delivers it once even if
 * this runs again. No log line names a recipient: an address in a log
 * outlives the submission it came from, and the notification's id and the
 * queued email's id are enough to find it.
 *
 * A refusal of the email itself (an invalid address) is logged and the
 * others are still queued. With `tx`, any other failure, and a failure to
 * record a queued one, is thrown as well as logged: the transaction then
 * rolls back with the submission, rather than keeping a submission whose
 * notification was silently never queued.
 */
export async function queueNotificationEmails(input: {
  emails: FormEmailNotification[];
  emailService: Pick<PluginEmailService, "queueWithTemplate">;
  logger: Pick<NextlyInstance["logger"], "info" | "error">;
  /** The form's slug as stored, for the log lines only. */
  formSlug: unknown;
  /** The submission the notifications are for, which keys each one. */
  submissionId: string;
  fileAttachments: Array<{ mediaId: string; filename?: string }>;
  /**
   * Turns the files each email names into what the queue takes: private
   * files told apart from media items. Each is a media item when absent.
   */
  attachments?: AttachmentResolver;
  /** The transaction to queue in, which then decides what is kept. */
  tx?: QueueTransaction;
  /**
   * Recipients each email leaves out, by digest: those Resend found already
   * reached. Judged on each email as send filters leave it.
   */
  excludeRecipients?: readonly string[];
  /** Records each queued notification for the submission, when given. */
  record?: (sent: RecordedSend, email: FormEmailNotification) => Promise<void>;
}): Promise<void> {
  const { emails, emailService, logger, formSlug, fileAttachments } = input;
  for (const [index, email] of emails.entries()) {
    const identity = {
      formSlug,
      templateSlug: email.templateSlug,
      notificationId: email.notificationId,
    };
    // The notification's own files, or for an email a filter added, the
    // files of the fields marked to attach, as every email had before.
    const files = await (input.attachments ?? asMediaAttachments)(
      email.attachments ?? fileAttachments
    );
    const sendKey = notificationKey(
      input.submissionId,
      index,
      email.notificationId
    );
    let queuedId: string | undefined;
    try {
      const queued = await emailService.queueWithTemplate(
        email.templateSlug,
        email.to,
        email.variables,
        {
          providerId: email.providerId,
          from: email.from,
          replyTo: email.replyTo,
          cc: email.cc,
          bcc: email.bcc,
          attachments: files.length > 0 ? files : undefined,
          idempotencyKey: sendKey,
          ...(input.tx !== undefined ? { tx: input.tx } : {}),
          ...(input.excludeRecipients
            ? { excludeRecipients: input.excludeRecipients }
            : {}),
        }
      );
      queuedId = queued.id;
      // Waiting for its first attempt when queued in a transaction; else
      // that attempt has been made: sent, waiting for a retry, or failed for
      // good (a refusal no retry can change).
      if (queued.state === "failed") {
        logger.error?.("Form Builder: notification failed", {
          ...identity,
          queuedId: queued.id,
          retryable: false,
        });
      } else {
        logger.info?.("Form Builder: notification queued", {
          ...identity,
          queuedId: queued.id,
          state: queued.state,
          attachmentCount: files.length,
        });
      }
    } catch (err) {
      // Thrown rather than returned: nothing was queued. A refusal of the
      // email itself (an invalid address) would be refused again, so it is
      // not retryable; anything else may pass on another submission.
      const refused = NextlyError.isCode(err, "VALIDATION_ERROR");
      logger.error?.("Form Builder: notification failed", {
        ...identity,
        retryable: !refused,
        error: err instanceof Error ? err.message : String(err),
      });
      if (!refused && input.tx !== undefined) throw err;
    }
    if (queuedId !== undefined) {
      await recordQueued(input, identity, { queuedId, sendKey }, email);
    }
  }
}

/** The transaction handle the queued send takes as `tx`. */
type QueueTransaction = NonNullable<
  NonNullable<Parameters<PluginEmailService["queueWithTemplate"]>[3]>["tx"]
>;

/**
 * Record a queued notification for its submission. A failure is logged; in
 * a transaction it is thrown too, so the submission and its queued email
 * roll back with the record. Outside one, the notification is queued either
 * way, and only its forgetting on deletion would miss it.
 */
async function recordQueued(
  input: {
    record?: (
      sent: RecordedSend,
      email: FormEmailNotification
    ) => Promise<void>;
    logger: Pick<NextlyInstance["logger"], "error">;
    tx?: QueueTransaction;
  },
  identity: Record<string, unknown>,
  sent: RecordedSend,
  email: FormEmailNotification
): Promise<void> {
  if (!input.record) return;
  try {
    await input.record(sent, email);
  } catch (err) {
    input.logger.error?.("Form Builder: notification not recorded", {
      ...identity,
      queuedId: sent.queuedId,
      error: err instanceof Error ? err.message : String(err),
    });
    if (input.tx !== undefined) throw err;
  }
}
