/**
 * Template Attachment Merge
 *
 * Merges template-default attachments with per-send attachments at the
 * point where `EmailService.sendWithTemplate()` hands off to the
 * resolver. Pure function — no I/O — so it's trivially testable.
 *
 * Merge rules:
 *   1. Start with template defaults in their original order.
 *   2. When a per-send attachment names the same file as a default (the
 *      same media id, or the same collection and private file id), the
 *      per-send entry wins (useful for overriding the default's
 *      `filename`).
 *   3. Any per-send attachments not present in the defaults are
 *      appended in call order.
 *
 * A template's defaults, declared in code or stored with the template, are
 * media library files only: a private file is attached by the send that
 * means to, never by a template anyone editing it could point at one. A
 * default naming one is refused here, where every template send passes.
 *
 * The combined list is then validated against the same count/size
 * caps as a per-send call — no bypass of limits via templates.
 *
 * @module domains/email/services/template-attachment-merge
 */

import { NextlyError } from "../../../errors";
import { EmailErrorCode } from "../errors";
import {
  isFileAttachment,
  type EmailAttachmentInput,
  type EmailSendAttachmentInput,
} from "../types";

/** One attachment's file, the same for two entries naming the same one. */
function fileKey(attachment: EmailSendAttachmentInput): string {
  return isFileAttachment(attachment)
    ? `file:${attachment.file.collection}/${attachment.file.id}`
    : `media:${attachment.mediaId}`;
}

/**
 * A template's defaults, refused when one names a private file rather than
 * a media library file.
 */
export function templateDefaultAttachments(
  defaults: readonly EmailSendAttachmentInput[] | null | undefined
): EmailAttachmentInput[] {
  const list = defaults ?? [];
  const media: EmailAttachmentInput[] = [];
  for (const attachment of list) {
    if (isFileAttachment(attachment)) {
      throw NextlyError.validation({
        errors: [
          {
            path: "attachments",
            code: EmailErrorCode.ATTACHMENT_NOT_ALLOWED,
            message: "A template's attachments are media library files.",
          },
        ],
        logContext: { reason: "template-default-names-private-file" },
      });
    }
    media.push(attachment);
  }
  return media;
}

export function mergeTemplateAttachments(
  templateDefaults: readonly EmailSendAttachmentInput[] | null | undefined,
  callAttachments: readonly EmailSendAttachmentInput[] | null | undefined
): EmailSendAttachmentInput[] {
  const defaults = templateDefaultAttachments(templateDefaults);
  const calls = callAttachments ?? [];
  if (defaults.length === 0 && calls.length === 0) return [];

  const callByFile = new Map(calls.map(a => [fileKey(a), a]));
  const merged: EmailSendAttachmentInput[] = [];
  const seen = new Set<string>();

  for (const d of defaults) {
    const key = fileKey(d);
    merged.push(callByFile.get(key) ?? d);
    seen.add(key);
  }
  for (const c of calls) {
    if (!seen.has(fileKey(c))) {
      merged.push(c);
    }
  }
  return merged;
}
