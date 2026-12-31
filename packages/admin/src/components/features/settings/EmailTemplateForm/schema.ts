import { generateSlug } from "@admin/lib/fields";
import {
  optionalOrEmpty,
  type OptionalOrEmpty,
  z,
} from "@admin/lib/forms/form-zod";
import type {
  CreateEmailTemplatePayload,
  EmailTemplateRecord,
  EmailTemplateVariablePresentation,
  TemplateFormat,
  TemplateTestDraft,
  UpdateEmailTemplatePayload,
  WrittenDocument,
} from "@admin/services/emailTemplateApi";

import { ownsContent } from "./workbench-model";

// ============================================================
// Form id (external submit hooks may still reference it).
// ============================================================

export const EMAIL_TEMPLATE_FORM_ID = "email-template-form";

// ============================================================
// Form Values Type
// ============================================================

export interface TemplateFormVariable {
  name: string;
  description: string;
  required: boolean;
  /**
   * The declaration's type, label, example and fields, carried through a
   * save unchanged: the form edits what a variable says, not how the editor
   * shows it.
   */
  presentation?: EmailTemplateVariablePresentation;
}

export interface TemplateFormAttachment {
  mediaId: string;
  filename?: string;
  displayName: string;
  mimeType?: string;
}

export interface TemplateFormValues {
  name: string;
  slug: string;
  subject: string;
  preheader: string;
  /** Written in blocks, or coded in HTML. */
  format: TemplateFormat;
  /** A written email's blocks; null for a coded one. */
  blocks: WrittenDocument | null;
  /** A coded email's HTML; a written one's is written from its blocks. */
  htmlContent: string;
  plainTextContent: string;
  useLayout: boolean;
  isActive: boolean;
  providerId: string; // empty string = "Use Default"
  layoutId: string; // empty string = "Default layout"
  fromOverride: string;
  replyTo: string;
  variables: TemplateFormVariable[];
  attachments: TemplateFormAttachment[];
  /** When the template is sent, in a sentence. */
  description: string;
  /** Fixed addresses every send copies; none on a template carrying a secret. */
  cc: string[];
  bcc: string[];
}

// ============================================================
// Zod Schema
// ============================================================

/** An optional text the form may also hold as "". */
type OptionalText = OptionalOrEmpty<z.ZodMiniString<string>>;

/** A fresh {@link OptionalText} schema, bounded where `maxLength` is given. */
function optionalText(maxLength?: number): OptionalText {
  return optionalOrEmpty(
    maxLength === undefined
      ? z.string()
      : z.string().check(z.maxLength(maxLength))
  );
}

const templateVariableSchema = z.object({
  name: z
    .string()
    .check(
      z.minLength(1, "Variable name is required"),
      z.maxLength(100),
      z.regex(
        /^[a-zA-Z][a-zA-Z0-9_.]*$/,
        "Must start with a letter (letters, numbers, underscores, dots allowed)"
      )
    ),
  description: optionalText(255),
  required: z.boolean(),
  presentation: z.optional(z.custom<EmailTemplateVariablePresentation>()),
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
  .check(
    z.refine(
      value => !hasControlCharacter(value) && COPY_ADDRESS.test(value.trim()),
      "Enter an address, or a name and an address in angle brackets"
    )
  );

const templateAttachmentSchema = z.object({
  mediaId: z.string().check(z.minLength(1)),
  filename: z.optional(z.string()),
  displayName: z.string(),
  mimeType: z.optional(z.string()),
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
export function templateSchemaFor(isLayoutRow: boolean): z.ZodMiniObject<{
  name: z.ZodMiniString<string>;
  slug: z.ZodMiniString<string>;
  preheader: OptionalText;
  format: z.ZodMiniEnum<{ code: "code"; written: "written" }>;
  blocks: z.ZodMiniNullable<z.ZodMiniCustom<WrittenDocument, WrittenDocument>>;
  htmlContent: z.ZodMiniString<string>;
  plainTextContent: OptionalText;
  useLayout: z.ZodMiniBoolean<boolean>;
  isActive: z.ZodMiniBoolean<boolean>;
  providerId: OptionalText;
  layoutId: OptionalText;
  fromOverride: OptionalText;
  replyTo: OptionalText;
  variables: z.ZodMiniArray<
    z.ZodMiniObject<
      {
        name: z.ZodMiniString<string>;
        description: OptionalText;
        required: z.ZodMiniBoolean<boolean>;
        presentation: z.ZodMiniOptional<
          z.ZodMiniCustom<
            EmailTemplateVariablePresentation,
            EmailTemplateVariablePresentation
          >
        >;
      },
      z.core.$strip
    >
  >;
  attachments: z.ZodMiniArray<
    z.ZodMiniObject<
      {
        mediaId: z.ZodMiniString<string>;
        filename: z.ZodMiniOptional<z.ZodMiniString<string>>;
        displayName: z.ZodMiniString<string>;
        mimeType: z.ZodMiniOptional<z.ZodMiniString<string>>;
      },
      z.core.$strip
    >
  >;
  description: OptionalText;
  cc: z.ZodMiniArray<z.ZodMiniString<string>>;
  bcc: z.ZodMiniArray<z.ZodMiniString<string>>;
  subject: z.ZodMiniString<string>;
}> {
  return z
    .extend(templateSchema, {
      subject: isLayoutRow
        ? z.string().check(z.maxLength(500))
        : z
            .string()
            .check(
              z.minLength(1, "Email subject is required"),
              z.maxLength(500)
            ),
    })
    .check(
      z.superRefine((values, ctx) => {
        // A coded email needs its HTML; a written one's is written from its
        // blocks, so it has none of its own.
        if (values.format === "code" && values.htmlContent.length === 0) {
          ctx.addIssue({
            code: "custom",
            path: ["htmlContent"],
            message: "HTML content is required",
          });
        }
      })
    );
}

/**
 * The template form's fields. Written with `zod/mini`, as every admin schema
 * is, so no route ships zod's chained API.
 */
const templateSchema = z.object({
  name: z
    .string()
    .check(z.minLength(1, "Template name is required"), z.maxLength(255)),
  slug: z
    .string()
    .check(
      z.minLength(1, "Slug is required"),
      z.maxLength(255),
      z.regex(
        /^[a-z0-9]+(?:[-][a-z0-9]+)*$/,
        "Must be a valid slug (lowercase letters, numbers, and hyphens)"
      )
    ),
  subject: z
    .string()
    .check(z.minLength(1, "Email subject is required"), z.maxLength(500)),
  preheader: optionalText(255),
  format: z.enum(["code", "written"]),
  // Checked by the server with the rules every save applies.
  blocks: z.nullable(z.custom<WrittenDocument>()),
  // Required for a coded email only: see templateSchemaFor.
  htmlContent: z.string(),
  plainTextContent: optionalText(),
  useLayout: z.boolean(),
  isActive: z.boolean(),
  providerId: optionalText(),
  layoutId: optionalText(),
  fromOverride: optionalText(320),
  replyTo: optionalText(320),
  variables: z.array(templateVariableSchema),
  attachments: z.array(templateAttachmentSchema),
  // No length cap here: the description is the owner's on an owner's email,
  // where it's locked, and the server keeps the rule for it.
  description: optionalText(),
  cc: z.array(copyAddress),
  bcc: z.array(copyAddress),
});

export const DEFAULT_VALUES: TemplateFormValues = {
  name: "",
  slug: "",
  subject: "",
  preheader: "",
  format: "code",
  blocks: null,
  htmlContent: "",
  plainTextContent: "",
  useLayout: true,
  isActive: true,
  providerId: "",
  layoutId: "",
  fromOverride: "",
  replyTo: "",
  variables: [],
  attachments: [],
  description: "",
  cc: [],
  bcc: [],
};

/** A new written email's first blocks: a heading to start from and an empty text block. */
const WRITTEN_START: WrittenDocument = {
  version: 1,
  blocks: [
    { type: "heading", text: [{ type: "text", text: "Hello" }] },
    { type: "text", text: [] },
  ],
};

/**
 * A new email's first values: its name and the slug made from it, and, for
 * one written in blocks, the blocks it starts with. A coded one starts as the
 * editor always has.
 */
export function newEmailValues(
  name: string,
  format: TemplateFormat
): TemplateFormValues {
  return {
    ...DEFAULT_VALUES,
    name,
    slug: generateSlug(name),
    ...(format === "written"
      ? { format: "written", blocks: structuredClone(WRITTEN_START) }
      : {}),
  };
}

// Sentinels for "Use Default" (Radix Select rejects empty values).
export const USE_DEFAULT_PROVIDER = "__default__";
export const USE_DEFAULT_LAYOUT = "__default_layout__";

// ============================================================
// Payload transforms
// ============================================================

/** An optional text field as the API takes it: empty is none. */
const orNull = (value: string): string | null => value || null;

/** An optional list as the API takes it: empty is none. */
/** A declaration's presentation, as the form carries it, when it has any. */
function presentationOf(variable: EmailTemplateVariablePresentation): {
  presentation?: EmailTemplateVariablePresentation;
} {
  const presentation: EmailTemplateVariablePresentation = {};
  if (variable.type !== undefined) presentation.type = variable.type;
  if (variable.label !== undefined) presentation.label = variable.label;
  if (variable.example !== undefined) presentation.example = variable.example;
  if (variable.fields !== undefined) presentation.fields = variable.fields;
  return Object.keys(presentation).length > 0 ? { presentation } : {};
}

function listOrNull<T>(list: T[]): T[] | null {
  return list.length > 0 ? list : null;
}

/**
 * A written email's format and blocks, in place of HTML of its own (the
 * server writes it from the blocks); nothing for a coded one, which is sent
 * exactly as before blocks were.
 */
function formatFields(
  values: TemplateFormValues
): Pick<CreateEmailTemplatePayload, "format" | "blocks"> {
  return values.format === "written"
    ? { format: "written", blocks: values.blocks }
    : {};
}

/** Everything a save or a create sends, but the slug. */
function payloadFields(
  values: TemplateFormValues
): Omit<CreateEmailTemplatePayload, "slug"> {
  return {
    name: values.name,
    subject: values.subject,
    preheader: orNull(values.preheader),
    htmlContent: values.format === "written" ? "" : values.htmlContent,
    ...formatFields(values),
    plainTextContent: orNull(values.plainTextContent),
    useLayout: values.useLayout,
    isActive: values.isActive,
    providerId: orNull(values.providerId),
    layoutId: orNull(values.layoutId),
    fromOverride: orNull(values.fromOverride),
    replyTo: orNull(values.replyTo),
    variables: listOrNull(
      values.variables.map(({ presentation, ...variable }) => ({
        ...variable,
        ...presentation,
      }))
    ),
    attachments: listOrNull(
      values.attachments.map(a => ({
        mediaId: a.mediaId,
        ...(a.filename ? { filename: a.filename } : {}),
      }))
    ),
    description: orNull(values.description),
    cc: listOrNull(values.cc),
    bcc: listOrNull(values.bcc),
  };
}

/**
 * The form's values as a test send's draft: what is on screen, unsaved edits
 * included. Converted as a save converts them, so a test sends what a save
 * would store.
 */
export function testDraftOf(values: TemplateFormValues): TemplateTestDraft {
  const fields = payloadFields(values);
  return {
    subject: fields.subject,
    preheader: fields.preheader,
    htmlContent: fields.htmlContent,
    plainTextContent: fields.plainTextContent,
    useLayout: fields.useLayout,
    layoutId: fields.layoutId,
    fromOverride: fields.fromOverride,
    replyTo: fields.replyTo,
    providerId: fields.providerId,
    attachments: fields.attachments,
    ...formatFields(values),
  };
}

export function formValuesToCreatePayload(
  values: TemplateFormValues
): CreateEmailTemplatePayload {
  return { slug: values.slug, ...payloadFields(values) };
}

/** The fields an owner sets on its email: locked until the site overrides it. */
const OWNER_FIELDS = [
  "subject",
  "preheader",
  "htmlContent",
  "format",
  "blocks",
  "plainTextContent",
  "description",
  "variables",
] as const;

/**
 * The update a save sends. Given the saved record, it leaves out what the
 * site can't change right now, rather than sending it back as it was read:
 *
 * - on an owner's email, the owner's fields. The owner can update them while
 *   the form is open (the boot reconciles in the background), and the server
 *   reads a stale copy sent back as an edit, which overrides the email with
 *   the owner's previous text;
 * - on an email that carries a secret, the copies. Ones stored before it was
 *   marked stay stored but aren't sent, and the server refuses any it's sent,
 *   so sending them back would refuse every save.
 */
export function formValuesToUpdatePayload(
  values: TemplateFormValues,
  record?: EmailTemplateRecord
): UpdateEmailTemplatePayload {
  const payload: UpdateEmailTemplatePayload = payloadFields(values);
  if (values.format === "written") {
    // Written from the blocks by the server, which takes no HTML or plain
    // text for a written email but the ones it wrote: left out, they are
    // written again from the blocks sent.
    delete payload.htmlContent;
    delete payload.plainTextContent;
  }
  if (record && !ownsContent(record)) {
    for (const field of OWNER_FIELDS) delete payload[field];
  }
  if (record?.carriesSecret) {
    delete payload.cc;
    delete payload.bcc;
  }
  return payload;
}

export function templateToFormValues(
  template: EmailTemplateRecord
): TemplateFormValues {
  return {
    name: template.name,
    slug: template.slug,
    subject: template.subject,
    preheader: template.preheader ?? "",
    format: template.format === "written" ? "written" : "code",
    blocks: template.format === "written" ? (template.blocks ?? null) : null,
    htmlContent: template.htmlContent,
    plainTextContent: template.plainTextContent ?? "",
    useLayout: template.useLayout,
    isActive: template.isActive,
    providerId: template.providerId ?? "",
    layoutId: template.layoutId ?? "",
    fromOverride: template.fromOverride ?? "",
    replyTo: template.replyTo ?? "",
    variables: (template.variables ?? []).map(v => ({
      name: v.name,
      description: v.description,
      required: v.required ?? false,
      ...presentationOf(v),
    })),
    attachments: (template.attachments ?? []).map(a => ({
      mediaId: a.mediaId,
      filename: a.filename,
      displayName: a.filename ?? a.mediaId,
    })),
    description: template.description ?? "",
    cc: template.cc ?? [],
    bcc: template.bcc ?? [],
  };
}
