/**
 * The forms plugin as a form provider: the page builder's Form block lists
 * its forms, draws one from its description, and hands each native form post
 * to it here.
 *
 * Every rule about the plugin's forms stays here and in the code it calls:
 * which forms exist and are open, how answers are checked, stored and
 * emailed, the spam checks and the one-response rules. `accept` calls the
 * same `submitForm` the plugin's JSON address calls, with the visitor's
 * request, so a post through the page builder is judged exactly as one sent
 * to `/api/forms/<slug>/submit`.
 *
 * Neither package imports the other: the contract's types come from
 * `@nextlyhq/plugin-sdk/blocks`, and the provider is registered through the
 * page builder's `forms` service, from the plugin's `init`.
 *
 * @module form-provider/provider
 */
import { entryIdTag } from "@nextlyhq/plugin-sdk";
import type {
  FormAcceptResult,
  FormAccess,
  FormAfterSending,
  FormDescription,
  FormFieldDescription,
  FormListing,
  FormPost,
  FormProvider,
  FormUnavailable,
} from "@nextlyhq/plugin-sdk/blocks";
import { formAvailability, trustedClientIp, type PluginContext } from "nextly";

import {
  cutPrefillValue,
  hiddenPrefillOf,
  storedHiddenValue,
} from "../config/hidden-prefill";
import { publicBotCheck } from "../handlers/bot-check";
import { publicOneResponse } from "../handlers/one-response";
import { submitForm } from "../handlers/submit-form";
import { fileStoreProblem } from "../handlers/visitor-file-store";
import {
  discardUploads,
  keepSentFiles,
  uploadsEnabled,
  type SentFiles,
} from "../handlers/visitor-upload";
import { signedInSubmitter } from "../notices/submission-inbox";
import type {
  AnyFormField,
  FormSettings,
  ResolvedFormBuilderConfig,
} from "../types";
import { fieldsHiddenByCondition } from "../utils/condition-visibility";
import { formAvailabilityNow } from "../utils/form-closing";
import {
  DEFAULT_FORM_SETTINGS,
  normalizeFormSettings,
} from "../utils/form-settings";
import { transformFormData } from "../utils/generate-schema";
import { postedPicks } from "../utils/other-choice";
import { visitorWordsCacheTags } from "../utils/saved-visitor-words";
import { tooLargeMessage } from "../utils/upload-rules";
import {
  visitorWordsFor,
  type SiteVisitorWords,
  type VisitorWords,
} from "../utils/visitor-words";

import { BOT_CHECK_SCRIPT_PATH } from "./bot-check-script";
import { answerTypesOf, describeField } from "./describe-fields";
import { postedAnswer, postedShapeOf } from "./posted-answer";

/** The provider's id, stored in every Form block that picks one of its forms. */
export const FORMS_PROVIDER_ID = "forms";

/** What authors read: "Fields … come from Forms." */
const FORMS_PROVIDER_LABEL = "Forms";

/** Where Nextly's handler is mounted in a scaffolded project. */
const API_MOUNT = "/admin/api";

/** The plugin's own name, under which its routes are served. */
const PLUGIN_NAME = "@nextlyhq/plugin-form-builder";

/** A form row, as the forms collection stores one. */
interface FormRow {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly slug?: unknown;
  readonly status?: unknown;
  readonly closedMessage?: unknown;
  readonly fields?: unknown;
  readonly settings?: unknown;
}

/** What the provider needs of the plugin it belongs to. */
export interface FormsProviderParts {
  readonly config: ResolvedFormBuilderConfig;
  /** The plugin's context from `init`, once the plugin has started. */
  readonly context: () => PluginContext;
  /** The words authors saved in the admin, per language; none where absent. */
  readonly savedWords?: () => Promise<SiteVisitorWords>;
}

/** The forms and submissions collections, under the names this site installed them. */
function slugsOf(parts: FormsProviderParts): {
  forms: string;
  submissions: string;
} {
  const { config } = parts;
  const self = parts.context().self;
  const forms = config.formOverrides.slug;
  const submissions = config.formSubmissionOverrides.slug;
  return {
    forms: self.collections[forms] ?? forms,
    submissions: self.collections[submissions] ?? submissions,
  };
}

/** The plugin's config with its collections under this site's names. */
function installedConfig(parts: FormsProviderParts): ResolvedFormBuilderConfig {
  const slugs = slugsOf(parts);
  return {
    ...parts.config,
    formOverrides: { ...parts.config.formOverrides, slug: slugs.forms },
    formSubmissionOverrides: {
      ...parts.config.formSubmissionOverrides,
      slug: slugs.submissions,
    },
  };
}

/** Text, or `undefined` where there is none. */
function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/**
 * The site's default language, which a page in it names no language for:
 * one chosen in Settings included, `"en"` on a site with no languages, and
 * English where it can't be read, as the words fall back to it anyway.
 */
async function defaultLanguageOf(
  parts: FormsProviderParts
): Promise<string | undefined> {
  try {
    return await parts.context().publicAddresses.defaultLanguage();
  } catch {
    return undefined;
  }
}

/**
 * The words its author did not write, in the language a form is read in: a
 * page in the site's default language names none, so that is asked. The
 * words authors saved come first; a reader that fails costs only them.
 */
async function visitorWordsIn(
  parts: FormsProviderParts,
  locale: string | undefined
): Promise<VisitorWords> {
  return visitorWordsFor(
    locale ?? (await defaultLanguageOf(parts)),
    parts.config.words,
    parts.savedWords === undefined
      ? {}
      : await parts.savedWords().catch((): SiteVisitorWords => ({}))
  );
}

/**
 * A setting's words as the form's author wrote them, if any: read from the
 * stored settings, which the normalized ones fill with English defaults.
 * The Form Builder saves those defaults with every form, so a stored value
 * that is the English default is read as none written, and the page's own
 * words stand in.
 */
function ownSetting(
  settings: unknown,
  key: "submitButtonText" | "successMessage" | "confirmationMessage"
): string | undefined {
  if (typeof settings !== "object" || settings === null) return undefined;
  const stored = textOf((settings as Record<string, unknown>)[key]);
  const english =
    key === "submitButtonText"
      ? DEFAULT_FORM_SETTINGS.submitButtonText
      : DEFAULT_FORM_SETTINGS.successMessage;
  return stored === english ? undefined : stored;
}

/**
 * A message the plugin stores as HTML, as the plain words the Form block
 * draws: its tags removed and its spacing collapsed.
 */
function plainWords(html: string | undefined): string | undefined {
  if (html === undefined) return undefined;
  const plain = html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return plain === "" ? undefined : plain;
}

/** One form by its id, read as `access` says, or `undefined`. */
async function formById(
  parts: FormsProviderParts,
  ref: string,
  access: FormAccess,
  locale?: string
): Promise<FormRow | undefined> {
  if (ref === "") return undefined;
  const result = await parts.context().services.collections.listEntries(
    slugsOf(parts).forms,
    {
      where: { id: { equals: ref } },
      pagination: { limit: 1 },
    },
    // The language rides with whom it is read as: the services take it there.
    locale === undefined ? access : { ...access, locale }
  );
  const row = result.data?.[0] as FormRow | undefined;
  // Compared again exactly: a database may compare text loosely.
  return row !== undefined && String(row.id) === ref ? row : undefined;
}

/** Whether `row` takes answers now, as the JSON address judges it. */
async function availabilityOf(parts: FormsProviderParts, row: FormRow) {
  const settings = normalizeFormSettings(row.settings);
  const formId = typeof row.id === "string" ? row.id : undefined;
  const taken =
    settings.submissionLimit === undefined || formId === undefined
      ? undefined
      : await parts
          .context()
          .services.ownCollections.count(slugsOf(parts).submissions, {
            where: {
              form: { equals: formId },
              status: { not_equals: "spam" },
            },
          });
  return formAvailabilityNow(row, settings, {
    now: new Date(),
    taken,
  });
}

/** What the form shows once a send is accepted, by its own setting. */
function afterSendingOf(
  settings: FormSettings,
  stored: unknown,
  sent: string
): FormAfterSending {
  if (settings.confirmationType === "redirect") {
    const href = textOf(settings.redirectUrl);
    if (href !== undefined) return { kind: "page", href };
  }
  // A picked page is resolved when a send is accepted, in the visitor's
  // language; until then it is named by no address.
  if (settings.confirmationType === "relationship") {
    return { kind: "page", href: "" };
  }
  // The author's own message, under either spelling it was stored with;
  // otherwise the plugin's in the page's language, rather than the English
  // default the normalized settings carry.
  const own =
    ownSetting(stored, "successMessage") ??
    ownSetting(stored, "confirmationMessage");
  return { kind: "message", message: plainWords(own) ?? sent };
}

/**
 * The upload route's address told the page's language (`?locale=`, as the
 * submit route is), so it refuses a file in it; as it is for a page in the
 * site's default language, which names none.
 */
function addressIn(address: string, locale: string | undefined): string {
  return locale === undefined
    ? address
    : `${address}?locale=${encodeURIComponent(locale)}`;
}

/**
 * Where a file field's files go as they are picked: the form's own upload
 * route, which keeps each as a private file a submission then claims. None
 * where the site takes no files, or cannot keep them private: the field is
 * then a plain file input, posted with the form, which says why it refuses.
 */
function uploadAddressOf(
  parts: FormsProviderParts,
  row: FormRow
): string | undefined {
  const slug = textOf(row.slug);
  if (slug === undefined || !uploadsEnabled(parts.config)) return undefined;
  if (fileStoreProblem(parts.context()) !== undefined) return undefined;
  // The upload route is mounted at the API's root, beside the other form
  // endpoints, not under the plugin's own prefix.
  return `${API_MOUNT}/forms/${encodeURIComponent(slug)}/upload`;
}

/**
 * A conditional field's description with the kind of answer it and each
 * field its condition reads give (`answerTypesOf`), for the plugin's script,
 * which reads them from the page as the server reads a post of them, and
 * the field's name: a control's own can go (a file input posts nothing, and
 * is named nothing, while the uploads' part lists its files).
 */
function withAnswerTypes(
  described: FormFieldDescription,
  field: AnyFormField,
  stored: readonly AnyFormField[],
  describedOf: (field: AnyFormField) => FormFieldDescription | undefined
): FormFieldDescription {
  const types = answerTypesOf(field, stored, describedOf);
  if (types === undefined) return described;
  return {
    ...described,
    provider: {
      ...described.provider,
      "forms-answer-types": JSON.stringify(types),
      "forms-name": field.name,
    },
  };
}

/**
 * The described fields, with the hidden answers the plugin's own script
 * fills (the bot check's token, and the browser's for one response per
 * browser) and the address each file field's files upload to as they are
 * picked. `script` says whether the form needs that script at all.
 */
function describedFields(
  parts: FormsProviderParts,
  row: FormRow,
  words: VisitorWords,
  locale: string | undefined
): { fields: FormFieldDescription[]; script: boolean } {
  const stored = Array.isArray(row.fields)
    ? (row.fields as AnyFormField[])
    : [];
  const upload = uploadAddressOf(parts, row);
  const describedOf = (field: AnyFormField) =>
    describeField(field, parts.config.uploads, words);
  const fields = stored.flatMap(field => {
    const own = describedOf(field);
    if (own === undefined) return [];
    const described = withAnswerTypes(own, field, stored, describedOf);
    // Read by the script alone, which fills the field from the page.
    const prefill = hiddenPrefillOf(field);
    if (prefill !== undefined) {
      return [
        {
          ...described,
          provider: {
            ...described.provider,
            "forms-prefill": prefill.source,
            ...(prefill.source === "query"
              ? { "forms-prefill-param": prefill.param }
              : {}),
          },
        },
      ];
    }
    // Read by the script alone: without it the file is posted with the form.
    // The field's limits too, so a file larger than it takes, or one too
    // many, is refused before it is sent.
    return described.kind === "file" && upload !== undefined
      ? [
          {
            ...described,
            provider: {
              ...described.provider,
              "forms-upload": addressIn(upload, locale),
              ...(described.maxSize === undefined
                ? {}
                : {
                    "forms-max-size": String(described.maxSize),
                    // The server's own words for a larger file, so the
                    // script refuses one before sending it in the same.
                    "forms-size-message": tooLargeMessage(
                      described.maxSize,
                      words
                    ),
                  }),
              ...(described.maxFiles === undefined
                ? {}
                : { "forms-max-files": String(described.maxFiles) }),
            },
          },
        ]
      : [described];
  });
  const uploads = fields.some(
    field => field.provider?.["forms-upload"] !== undefined
  );
  // Hidden fields it fills from the page need it too.
  const prefills = fields.some(
    field => field.provider?.["forms-prefill"] !== undefined
  );
  // Choices the script orders or holds to a number of picks need it too.
  const choices = fields.some(
    field =>
      field.shuffle === true ||
      field.provider?.["forms-picks-message"] !== undefined
  );
  // Conditional fields it shows, hides and requires as the visitor answers.
  const conditions = fields.some(
    field => field.provider?.["forms-condition"] !== undefined
  );
  const oneResponse = publicOneResponse(normalizeFormSettings(row.settings));
  if (oneResponse !== undefined) {
    fields.push({
      name: oneResponse.field,
      label: "Browser token",
      kind: "hidden",
      provider: { "forms-browser-token": "" },
    });
  }
  const check = publicBotCheck(row.settings, parts.config.spamProtection);
  if (check === undefined || check === null) {
    return {
      fields,
      script:
        oneResponse !== undefined ||
        uploads ||
        choices ||
        prefills ||
        conditions,
    };
  }
  // The answer the bot check's widget fills in, posted with the form. The
  // plugin's own script draws the widget; the block never reads these.
  fields.push({
    name: check.field,
    label: "Bot check",
    kind: "hidden",
    // The script draws the widget and its notice in the empty element the
    // page leaves after this field, never beside it: a node added anywhere
    // else in the form, before the page hydrates, makes hydration fail.
    scriptRoom: true,
    provider: {
      "forms-bot-check": String(check.provider),
      "forms-site-key": String(check.siteKey),
      // What the script tells the visitor when the check can't finish, in
      // the page's language: nothing is held without a word.
      "forms-bot-check-failed": words.botCheckFailed,
      "forms-bot-check-retry": words.botCheckRetry,
    },
  });
  return { fields, script: true };
}

/** The listing's state of a form: draft, published, or closed now. */
/**
 * The listing's state of a form: draft, published, or closed by its status
 * or its closing time. Read from the row alone, so the picker makes one
 * read however many forms it lists: a form full by its submission limit is
 * listed as published, and its page, which counts, shows it closed.
 */
function stateOf(row: FormRow): FormListing["state"] {
  if (row.status === "draft") return "draft";
  if (row.status === "closed") return "closed";
  const availability = formAvailabilityNow(
    row,
    { closesAt: normalizeFormSettings(row.settings).closesAt },
    { now: new Date() }
  );
  return availability.kind === "closed" ? "closed" : "published";
}

/** How many forms one read of the listing takes. */
const LIST_PAGE = 200;

/** Every form `access` may read, page after page: the picker lists them all. */
async function everyForm(
  parts: FormsProviderParts,
  access: FormAccess
): Promise<FormRow[]> {
  const rows: FormRow[] = [];
  for (let page = 1; ; page += 1) {
    const result = await parts
      .context()
      .services.collections.listEntries(
        slugsOf(parts).forms,
        { pagination: { limit: LIST_PAGE, page } },
        access
      );
    const read = (result.data ?? []) as FormRow[];
    rows.push(...read);
    const more = (result.pagination as { hasMore?: unknown } | undefined)
      ?.hasMore;
    if (more !== true || read.length === 0) return rows;
  }
}

/**
 * The stored form's hidden fields: the value each sends where the post gives
 * none, read from the stored form; those whose value is fixed, which a post
 * never changes; and those filled from the page (`hiddenPrefillOf`), which
 * take what the page sent for them.
 */
interface StoredHidden {
  readonly values: ReadonlyMap<string, string>;
  readonly fixed: ReadonlySet<string>;
  readonly filled: ReadonlySet<string>;
}

/** {@link StoredHidden} for `row`. */
function storedHiddenOf(row: FormRow | undefined): StoredHidden {
  const stored = Array.isArray(row?.fields) ? row.fields : [];
  const values = new Map<string, string>();
  const fixed = new Set<string>();
  const filled = new Set<string>();
  for (const field of stored as Record<string, unknown>[]) {
    if (field?.type !== "hidden" || typeof field.name !== "string") continue;
    (hiddenPrefillOf(field) === undefined ? fixed : filled).add(field.name);
    const value = storedHiddenValue(field);
    if (value !== undefined) values.set(field.name, value);
  }
  return { values, fixed, filled };
}

/**
 * What a post sent for a field, empty ones left out. A field offering Other
 * sends its tick and its box apart; they are one answer, what was typed,
 * before anything checks it.
 */
function postedValues(
  field: FormFieldDescription,
  answers: FormPost["answers"]
): readonly string[] {
  return postedPicks(
    answers.get(field.name) ?? [],
    field.other === undefined
      ? undefined
      : answers.get(field.other.textName)?.at(-1),
    field.other?.value
  );
}

/** A post's answers as the plugin's JSON address takes a submission's `data`. */
function submittedData(
  fields: readonly FormFieldDescription[],
  answers: FormPost["answers"],
  hidden: StoredHidden
): Record<string, unknown> {
  const data: Record<string, unknown> = Object.fromEntries(hidden.values);
  for (const field of fields) {
    // A fixed hidden field sends the stored form's value, never the post's.
    if (hidden.fixed.has(field.name)) continue;
    const values = postedValues(field, answers);
    if (values.length === 0) continue;
    if (hidden.filled.has(field.name)) {
      // Filled from the page: kept to the most a filled value holds.
      data[field.name] = cutPrefillValue(values[values.length - 1] ?? "");
      continue;
    }
    // A ticked box, every value sent, or the last one, by the field.
    data[field.name] = postedAnswer(postedShapeOf(field), values);
  }
  return data;
}

/** What a native post is submitted with, once its form is read as open. */
interface PostToSubmit {
  readonly ref: string;
  readonly row: FormRow;
  readonly slug: string;
  readonly described: FormDescription;
  readonly post: FormPost;
}

/**
 * A post's files, kept for its form's file fields. A form with a bot check
 * sent without its token is kept as spam, and a spam submission keeps no
 * visitor's files: none is stored for it. A file too large for its field is
 * refused in the post's language, as the page said it.
 */
async function keepPostFiles(
  parts: FormsProviderParts,
  { ref, row, described, post }: PostToSubmit
): Promise<SentFiles> {
  const check = publicBotCheck(row.settings, parts.config.spamProtection);
  const tokenless =
    check !== undefined &&
    !(post.answers.get(check.field) ?? []).some(value => value !== "");
  const files = tokenless ? undefined : post.files;
  return keepSentFiles({
    ctx: parts.context(),
    config: parts.config,
    formId: ref,
    fields: fieldsShown(row, described, post),
    files,
    request: post.request,
    // Read only for a post with files, the one a file may be refused for.
    ...(files === undefined || files.size === 0
      ? {}
      : { words: await visitorWordsIn(parts, post.locale) }),
  });
}

/**
 * The form's stored fields the visitor was shown, judged by the post's own
 * answers as a submission's are (`prepare-submission`): a file field a
 * condition hides takes no file, as its answer would be ignored. A file
 * field sent files counts as answered, for a condition that reads it.
 */
function fieldsShown(
  row: FormRow,
  described: FormDescription,
  post: FormPost
): AnyFormField[] {
  const stored = Array.isArray(row.fields)
    ? (row.fields as AnyFormField[])
    : [];
  const answers = submittedData(
    described.fields,
    post.answers,
    storedHiddenOf(row)
  );
  for (const [name, files] of post.files ?? []) {
    if (files.length > 0) answers[name] = files.map(file => file.name);
  }
  const hidden = fieldsHiddenByCondition(
    stored,
    transformFormData(answers, stored)
  );
  return stored.filter(field => !hidden.has(field.name));
}

/**
 * Submit a native post through the same `submitForm` the JSON address
 * calls, its kept files named in their fields' answers. The files no stored
 * submission claimed are taken back now, not left for the nightly pass.
 */
async function submitPost(
  parts: FormsProviderParts,
  toSubmit: PostToSubmit
): Promise<FormAcceptResult> {
  const { row, slug, described, post } = toSubmit;
  const files = await keepPostFiles(parts, toSubmit);
  if (files.kind !== "kept") return files;
  const { request } = post;
  const context = parts.context();
  const result = await submitForm(
    {
      formSlug: slug,
      data: {
        ...submittedData(described.fields, post.answers, storedHiddenOf(row)),
        ...files.answers,
      },
      request,
      metadata: {
        ipAddress: trustedClientIp(request) ?? undefined,
        userAgent: request.headers.get("user-agent") ?? undefined,
        page: request.headers.get("referer") ?? undefined,
      },
      access: { as: "public" },
      // As the public route does: the session, read on the server once the
      // submission has passed its checks, keeps a signed-in sender out of the
      // Inbox item about their own submission.
      submitter: () => signedInSubmitter(context, request),
      ...(post.locale === undefined ? {} : { locale: post.locale }),
    },
    { pluginContext: context, pluginConfig: installedConfig(parts) }
  );
  // Every file the submission did not claim goes: all of them when it was
  // refused, or turned away by the submission limit while answered as sent;
  // none when it was stored, as a submission or as spam.
  await discardUploads(context, files.fileIds).catch(() => undefined);
  return acceptResultOf(result);
}

/** `submitForm`'s outcome, as the receiver shows it. */
function acceptResultOf(
  result: Awaited<ReturnType<typeof submitForm>>
): FormAcceptResult {
  switch (result.outcome) {
    case "accepted":
      return result.redirect === undefined
        ? { kind: "sent" }
        : {
            kind: "sent",
            afterSending: { kind: "page", href: result.redirect },
          };
    case "invalid":
      return {
        kind: "invalid",
        issues: Object.entries(result.validationErrors ?? {}).map(
          ([field, message]) => ({ field, message })
        ),
      };
    // A second answer to a one-response form: this form takes no more
    // answers from this visitor.
    case "closed":
    case "duplicate":
      return { kind: "closed" };
    default:
      return { kind: "failed" };
  }
}

/** The forms plugin's provider, over its own config and its started context. */
export function formsProvider(parts: FormsProviderParts): FormProvider {
  const describe = async (
    ref: string,
    options: { readonly access: FormAccess; readonly locale?: string }
  ): Promise<FormDescription | FormUnavailable> => {
    const row = await formById(parts, ref, options.access, options.locale);
    const words = await visitorWordsIn(parts, options.locale);
    // A draft reaches the public as no form at all, as at the JSON address.
    const byStatus = formAvailability(row);
    if (row === undefined) return { unavailable: "missing" };
    if (options.access.as === "public") {
      if (byStatus.kind === "absent") return { unavailable: "missing" };
      const availability = await availabilityOf(parts, row);
      if (availability.kind === "closed") {
        // The author's own message where they wrote one; otherwise the
        // plugin's words for a closed form, in the page's language, rather
        // than the generic English sentence the availability carries.
        return {
          unavailable: "closed",
          message: plainWords(textOf(row.closedMessage)) ?? words.closed,
        };
      }
    }
    const settings = normalizeFormSettings(row.settings);
    const { fields, script } = describedFields(
      parts,
      row,
      words,
      options.locale
    );
    return {
      ref,
      title: textOf(row.name) ?? textOf(row.slug) ?? ref,
      fields,
      // Read from the stored settings, not the normalized ones, which fill
      // in an English default: words the author did not write follow the
      // page's language.
      submitText: ownSetting(row.settings, "submitButtonText") ?? words.submit,
      afterSending: afterSendingOf(settings, row.settings, words.sent),
      encoding: fields.some(field => field.kind === "file")
        ? "multipart"
        : "urlencoded",
      ...(script
        ? {
            script: {
              module: `${API_MOUNT}/plugins/${PLUGIN_NAME}${BOT_CHECK_SCRIPT_PATH}`,
              reason:
                "Draws the form's bot check and its browser token, uploads its files as they are picked, orders and counts its choices, fills hidden fields from the page, and shows, hides and requires its conditional fields as they are answered.",
            },
          }
        : {}),
      words: {
        choose: words.choose,
        required: words.required,
        requiredNote: words.requiredNote,
        sent: words.sent,
        invalid: words.invalid,
        closed: words.closed,
        error: words.error,
        refused: words.refused,
      },
    };
  };

  return {
    id: FORMS_PROVIDER_ID,
    label: FORMS_PROVIDER_LABEL,
    async list(access) {
      const rows = await everyForm(parts, access);
      const forms = slugsOf(parts).forms;
      return rows.map(row => {
        const id = String(row.id);
        return {
          ref: id,
          title: textOf(row.name) ?? textOf(row.slug) ?? id,
          state: stateOf(row),
          editHref: `/admin/collections/${encodeURIComponent(forms)}/${encodeURIComponent(id)}`,
        };
      });
    },
    describe,
    // The form's own entry tag, which every write to its row expires: an
    // edit, a publish or unpublish, a close and a delete. A page keeps the
    // form's description under it, so each of those refreshes the pages
    // drawing the form at once. A blank reference names no row, and no tag.
    // The saved visitor words' tag too, so a save of them refreshes them.
    cacheTags(ref) {
      return ref.trim() === ""
        ? []
        : [entryIdTag(slugsOf(parts).forms, ref), ...visitorWordsCacheTags()];
    },
    async accept(ref, post): Promise<FormAcceptResult> {
      const described = await describe(ref, {
        access: { as: "public" },
        ...(post.locale === undefined ? {} : { locale: post.locale }),
      });
      if ("unavailable" in described) {
        return described.unavailable === "closed"
          ? { kind: "closed" }
          : { kind: "failed" };
      }
      const row = await formById(parts, ref, { as: "public" }, post.locale);
      const slug = textOf(row?.slug);
      if (row === undefined || slug === undefined) return { kind: "failed" };
      return await submitPost(parts, { ref, row, slug, described, post });
    },
  };
}
