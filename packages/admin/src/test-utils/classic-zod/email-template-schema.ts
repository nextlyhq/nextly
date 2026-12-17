/**
 * The email template form's schema as it was written with zod's chained API,
 * before the move to `zod/mini`, kept unchanged so the equivalence test can run
 * it beside `EmailTemplateForm/schema`'s replacement on the same inputs
 * (`test-utils/same-outcome`). Test-only: no admin route imports this.
 *
 * @module test-utils/classic-zod/email-template-schema
 */
import { z } from "zod";

import type {
  EmailTemplateVariablePresentation,
  WrittenDocument,
} from "@admin/services/emailTemplateApi";

const templateVariableSchema = z.object({
  name: z
    .string()
    .min(1, "Variable name is required")
    .max(100)
    .regex(
      /^[a-zA-Z][a-zA-Z0-9_.]*$/,
      "Must start with a letter (letters, numbers, underscores, dots allowed)"
    ),
  description: z.string().max(255).optional().or(z.literal("")),
  required: z.boolean(),
  presentation: z.custom<EmailTemplateVariablePresentation>().optional(),
});

/**
 * One copied address, as the server takes it: `ops@example.com` or
 * `Ops <ops@example.com>`, one mailbox, no line breaks. The server stays the
 * authority (it checks again); this keeps a sendable address from being
 * refused before it gets there.
 */
const COPY_ADDRESS =
  /^(?:[^<>,]*<\s*[^\s@<>,]+@[^\s@<>,]+\s*>|[^\s@<>,]+@[^\s@<>,]+)$/;
/** Whether `value` holds a C0 control character (line breaks included) or DEL. */
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
const copyAddress = z
  .string()
  .refine(
    value => !hasControlCharacter(value) && COPY_ADDRESS.test(value.trim()),
    "Enter an address, or a name and an address in angle brackets"
  );

const templateAttachmentSchema = z.object({
  mediaId: z.string().min(1),
  filename: z.string().optional(),
  displayName: z.string(),
  mimeType: z.string().optional(),
});

/**
 * A LAYOUT row has no subject, and the built-in default layout is seeded with
 * an empty one. Requiring a subject of every row therefore makes the shipped
 * default layout permanently unsaveable — and silently, because the layout
 * editor has no subject field to attach the message to.
 *
 * A factory rather than one schema with a conditional: the caller already knows
 * which kind it is editing, and a `superRefine` that reads a `kind` field the
 * form does not carry would be inventing one to interrogate.
 */
export function chainedTemplateSchemaFor(isLayoutRow: boolean) {
  return templateSchema
    .extend({
      subject: isLayoutRow
        ? z.string().max(500)
        : z.string().min(1, "Email subject is required").max(500),
    })
    .superRefine((values, ctx) => {
      // A coded email needs its HTML; a written one's is written from its
      // blocks, so it has none of its own.
      if (values.format === "code" && values.htmlContent.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["htmlContent"],
          message: "HTML content is required",
        });
      }
    });
}

const templateSchema = z.object({
  name: z.string().min(1, "Template name is required").max(255),
  slug: z
    .string()
    .min(1, "Slug is required")
    .max(255)
    .regex(
      /^[a-z0-9]+(?:[-][a-z0-9]+)*$/,
      "Must be a valid slug (lowercase letters, numbers, and hyphens)"
    ),
  subject: z.string().min(1, "Email subject is required").max(500),
  preheader: z.string().max(255).optional().or(z.literal("")),
  format: z.enum(["code", "written"]),
  // Checked by the server with the rules every save applies.
  blocks: z.custom<WrittenDocument>().nullable(),
  // Required for a coded email only: see chainedTemplateSchemaFor.
  htmlContent: z.string(),
  plainTextContent: z.string().optional().or(z.literal("")),
  useLayout: z.boolean(),
  isActive: z.boolean(),
  providerId: z.string().optional().or(z.literal("")),
  layoutId: z.string().optional().or(z.literal("")),
  fromOverride: z.string().max(320).optional().or(z.literal("")),
  replyTo: z.string().max(320).optional().or(z.literal("")),
  variables: z.array(templateVariableSchema),
  attachments: z.array(templateAttachmentSchema),
  // No length cap here: the description is the owner's on an owner's email,
  // where it's locked, and the server keeps the rule for it.
  description: z.string().optional().or(z.literal("")),
  cc: z.array(copyAddress),
  bcc: z.array(copyAddress),
});
