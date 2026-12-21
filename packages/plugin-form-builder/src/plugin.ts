/**
 * Form Builder Plugin
 *
 * Visual form builder with drag-and-drop UI, submission management,
 * email notifications, and spam protection.
 *
 * @module plugin
 * @since 0.1.0
 */

import { createHash } from "node:crypto";
import { createRequire } from "node:module";

import {
  type AuthUser,
  definePlugin,
  getCachedNextly,
  NextlyError,
  type PluginDefinition,
  type PluginEmailService,
} from "@nextlyhq/plugin-sdk";
import type { CollectionConfig } from "nextly";
// Author against the SDK — the stable, experimental plugin boundary.

import { formsArchive } from "./archive";
import { FORM_FILES_SLUG, formFilesCollection } from "./collections/files";
import { formsCollection } from "./collections/forms";
import {
  submissionResendsCollection,
  submissionSendsCollection,
} from "./collections/sends";
import {
  submissionExtensionFields,
  submissionsCollection,
} from "./collections/submissions";
import {
  FORM_UPLOADS_SLUG,
  formUploadsCollection,
} from "./collections/uploads";
import { newSubmissionsWidget } from "./dashboard/widget";
import { asFormDocument, asSubmissionDocument } from "./document-shapes";
import { submissionAnswers } from "./emails/answers";
import { formsEmailTemplates } from "./emails/starter-messages";
import {
  addressedFormPages,
  FORM_EDITOR_VIEW,
  FORM_PAGES_CELL,
} from "./form-pages";
import { botCheckScriptRoute } from "./form-provider/bot-check-script";
import { registerFormProvider } from "./form-provider/register";
import {
  botCheckDefaults,
  botCheckHosts,
  botCheckOptions,
  botTokensOf,
  judgeBotCheck,
  warnSavedFormCheck,
  warnUncheckedSiteDefault,
} from "./handlers/bot-check";
import { refuseBlankConsentText } from "./handlers/consent-text-check";
import {
  type RecordedSend,
  recordSend,
  registerForgettingSends,
} from "./handlers/forget-sends";
import {
  registerFormClosing,
  respondedRefusal,
} from "./handlers/form-closing-hold";
import {
  type AttachmentResolver,
  asMediaAttachments,
  type NotificationFilesDeps,
  privateFileAttachments,
} from "./handlers/notification-files";
import {
  browserTokenOf,
  responseKeyAfterUpdate,
  responseKeyOf,
  touchesResponseKey,
} from "./handlers/one-response";
import { refuseOneResponseFieldProblem } from "./handlers/one-response-field-check";
import {
  oneResponseOptions,
  REBUILD_KEYS_JOB,
  REBUILD_ON_SAVE_MS,
  rebuildInSave,
  type RebuildDeps,
  rebuildAfterSave,
  rebuildKeysJob,
  rebuildResponseKeys,
  stampOneResponseVersion,
} from "./handlers/one-response-rebuild";
import {
  sameSubmittedPayload,
  submissionMarks,
  type SubmissionOriginMarks,
  prepareSubmission,
} from "./handlers/prepare-submission";
import { registerResend, type ResendDeps } from "./handlers/resend";
import {
  RETENTION_SCHEDULE,
  type RetentionDeps,
  retentionJob,
  runRetention,
} from "./handlers/retention";
import { registerSendHistory } from "./handlers/send-history";
import { notificationSendDetails } from "./handlers/send-record";
import { checkSpam, type SpamCheckResult } from "./handlers/spam-detection";
import {
  markUploadClaims,
  registerUploadClaims,
} from "./handlers/upload-claims";
import {
  registerUploadCleanup,
  type UploadCleanupDeps,
} from "./handlers/upload-cleanup";
import {
  moveDepsOf,
  moveVisitorFilesJob,
  moveWhereKept,
  type MoveDeps,
} from "./handlers/visitor-file-move";
import {
  fileStoreProblem,
  fileStoreWarning,
} from "./handlers/visitor-file-store";
import { uploadsEnabled } from "./handlers/visitor-upload";
import { inboxPeopleRoute } from "./notices/inbox-people-route";
import {
  newSubmissionsKind,
  registerSubmissionInbox,
  withRenamedInboxKind,
} from "./notices/submission-inbox";
import { formPlacementsRoutes } from "./routes/form-placements";
import { formUploadRoute } from "./routes/form-upload";
import { publicFormRoutes } from "./routes/public-forms";
import { submissionFilesRoutes } from "./routes/submission-files";
import { submissionSendsRoutes } from "./routes/submission-sends";
import { submissionsExportRoute } from "./routes/submissions-export";
import { visitorWordsRoutes } from "./routes/visitor-words";
import type {
  AnyFormField,
  BeforeEmailFilterContext,
  FormNotification,
  FormBuilderPluginOptions,
  FormEmailNotification,
  ResolvedFormBuilderConfig,
} from "./types";
import {
  askedAfterEdit,
  askedSnapshotOf,
  readAskedSnapshot,
} from "./utils/asked-fields";
import {
  CONSENT_EDIT_REFUSED,
  editedConsents,
  isConsentAnswer,
  storedConsentNames,
} from "./utils/consent";
import {
  formTemplateReferences,
  type TemplateReference,
} from "./utils/email-template-references";
import { parseFieldRef } from "./utils/field-references";
import { normalizeFormSettings } from "./utils/form-settings";
import {
  attachFieldsOf,
  attachmentsFrom,
  fieldsMarkedToAttach,
  conditionsMet,
  conditionsOf,
  teamAddressesOf,
} from "./utils/notification-model";
import { normalizeRedirectRelationships } from "./utils/redirect-target";
import { visitorWordsSingle } from "./utils/saved-visitor-words";
import {
  SCHEMA_ONLY_CONTEXT,
  SCHEMA_ONLY_READ,
} from "./utils/schema-only-read";
import { submissionTitleOf } from "./utils/submission-title";
import { siteVisitorWords } from "./utils/visitor-words";
import {
  EDIT_FORM_WORDS,
  EDIT_FORM_WORDS_PERMISSION,
  VISITOR_WORDS_PAGE,
  VISITOR_WORDS_PAGE_HREF,
} from "./visitor-words-contract";

export type NextlyPlugin = PluginDefinition;

// Read the version from package.json so it can never drift from the published
// package. Node/config-side only (this module is not part of the admin bundle).
const { version: PLUGIN_VERSION } = createRequire(import.meta.url)(
  "../package.json"
) as { version: string };

/** The runtime instance passed to plugin hooks (type extracted from `init`'s parameter). */
type NextlyInstance = Parameters<NonNullable<NextlyPlugin["init"]>>[0];

/** Internal augmentation: we stash the resolved config on the nextly instance for later retrieval. */
type NextlyWithFormBuilderConfig = NextlyInstance & {
  __formBuilderConfig?: ResolvedFormBuilderConfig;
};

// ---------------------------------------------------------------------------
// Configuration resolver
// ---------------------------------------------------------------------------

/**
 * Merge user options with sensible defaults.
 */
function resolveConfig(
  options: FormBuilderPluginOptions
): ResolvedFormBuilderConfig {
  const formOverrides = options.formOverrides || {};
  const submissionOverrides = options.formSubmissionOverrides || {};

  return {
    formOverrides: {
      ...formOverrides,
      slug: formOverrides.slug || "forms",
      labels: {
        singular: formOverrides.labels?.singular || "Form",
        plural: formOverrides.labels?.plural || "Forms",
      },
    },

    formSubmissionOverrides: {
      ...submissionOverrides,
      slug: submissionOverrides.slug || "form-submissions",
      labels: {
        singular: submissionOverrides.labels?.singular || "Submission",
        plural: submissionOverrides.labels?.plural || "Submissions",
      },
    },

    fields: {
      text: options.fields?.text ?? true,
      email: options.fields?.email ?? true,
      number: options.fields?.number ?? true,
      phone: options.fields?.phone ?? true,
      url: options.fields?.url ?? true,
      textarea: options.fields?.textarea ?? true,
      select: options.fields?.select ?? true,
      checkbox: options.fields?.checkbox ?? true,
      radio: options.fields?.radio ?? true,
      file: options.fields?.file ?? true,
      date: options.fields?.date ?? true,
      time: options.fields?.time ?? true,
      hidden: options.fields?.hidden ?? true,
      consent: options.fields?.consent ?? true,
    },

    redirectRelationships: normalizeRedirectRelationships(
      options.redirectRelationships
    ),
    // Filled at `init` from each collection's own declaration. Empty until then,
    // and a slug that stays absent reads as unknown rather than as not
    // localized — see `ResolvedFormBuilderConfig`.
    redirectTargetLocalization: {},
    beforeEmail: options.beforeEmail,

    notifications: {
      defaultFrom: options.notifications?.defaultFrom,
      defaultToEmail: options.notifications?.defaultToEmail,
      enabled: options.notifications?.enabled ?? true,
    },

    oneResponse: oneResponseOptions(options.oneResponse),

    spamProtection: {
      honeypot: options.spamProtection?.honeypot ?? true,
      ...botCheckOptions(options.spamProtection),
      rateLimit: {
        maxSubmissions: options.spamProtection?.rateLimit?.maxSubmissions ?? 10,
        windowMs: options.spamProtection?.rateLimit?.windowMs ?? 60_000,
      },
    },

    words: siteVisitorWords(options.words),

    uploads: {
      maxFileSize: options.uploads?.maxFileSize ?? 10_485_760, // 10 MB
      allowedMimeTypes: options.uploads?.allowedMimeTypes ?? [
        "image/*",
        "application/pdf",
        "text/*",
      ],
      uploadCollection: options.uploads?.uploadCollection ?? "media",
    },

    features: {
      builder: options.features?.builder ?? true,
      conditionalLogic: options.features?.conditionalLogic ?? true,
      fileUploads: options.features?.fileUploads ?? true,
    },
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface FormBuilderPluginResult {
  /** Plugin definition — pass to `defineConfig({ plugins: [...] })`. */
  plugin: NextlyPlugin;
  /** Forms & Submissions collections (also auto-added by the plugin). */
  collections: CollectionConfig[];
  /** Resolved configuration with all defaults applied. */
  config: ResolvedFormBuilderConfig;
}

/** Every built-in preset role, by slug. */
const PRESET_ROLES = ["admin", "editor", "author", "viewer"] as const;

/**
 * `collection`, open to every preset role, each by its own rule (an Author
 * does not delete, a Viewer reads), as before collections started closed to
 * them: a new site's editors manage its forms. A host's own `grants`, passed
 * through the collection's overrides, keeps its word.
 */
function openToPresetRoles(collection: CollectionConfig): CollectionConfig {
  return {
    ...collection,
    grants: collection.grants ?? { presets: PRESET_ROLES },
  };
}

/**
 * Create a Form Builder plugin instance.
 *
 * @example Basic usage
 * ```ts
 * import { defineConfig } from "nextly/config";
 * import { formBuilder } from "@nextlyhq/plugin-form-builder";
 *
 * const fb = formBuilder();
 *
 * export default defineConfig({
 *   plugins: [fb.plugin],
 * });
 * ```
 *
 * @example With options
 * ```ts
 * const fb = formBuilder({
 *   notifications: { defaultFrom: "noreply@example.com" },
 *   spamProtection: { honeypot: true },
 *   formOverrides: {
 *     slug: "contact-forms",
 *     labels: { singular: "Contact Form", plural: "Contact Forms" },
 *   },
 * });
 * ```
 */
export function formBuilder(
  options: FormBuilderPluginOptions = {}
): FormBuilderPluginResult {
  const resolvedConfig = resolveConfig(options);

  const formsCol = openToPresetRoles(formsCollection(resolvedConfig));
  const submissionsCol = openToPresetRoles(
    submissionsCollection(resolvedConfig)
  );
  const submissionFields = submissionExtensionFields(
    resolvedConfig,
    submissionsCol
  );
  const sendsCol = openToPresetRoles(submissionSendsCollection());
  const uploadsCol = openToPresetRoles(formUploadsCollection());
  const resendsCol = openToPresetRoles(submissionResendsCollection());

  // The submissions slug the admin links a card's rows to: the declared one
  // until `init` reads the slug the site installed it under.
  let installedSubmissionsSlug = resolvedConfig.formSubmissionOverrides.slug;
  // Visitors' files, private: opened only by a person who may read the
  // submissions, as installed, they were sent with.
  const filesCol = openToPresetRoles(
    formFilesCollection(resolvedConfig, () => installedSubmissionsSlug)
  );
  const newSubmissions = newSubmissionsWidget(
    {
      forms: resolvedConfig.formOverrides.slug,
      submissions: resolvedConfig.formSubmissionOverrides.slug,
    },
    () => installedSubmissionsSlug
  );

  // The bot-check providers the plugin verifies tokens with: declared only
  // for a provider whose secret is set, so a site using neither gives the
  // plugin no network access.
  const outbound = botCheckHosts(resolvedConfig.spamProtection);

  // What the one-response sweep reads and writes with, once `init` has the
  // live context; until then a pass defers its work to the next.
  let rebuildDeps: RebuildDeps | undefined;
  // What the nightly retention pass deletes with, set the same way.
  let retentionDeps: RetentionDeps | undefined;
  // What moves visitors' files sent before they were private, and the
  // context it checks the site can keep them in, set the same way.
  let moveDeps: MoveDeps | undefined;
  let moveContext: Parameters<typeof moveWhereKept>[0] | undefined;

  const plugin = definePlugin({
    name: "@nextlyhq/plugin-form-builder",
    version: PLUGIN_VERSION,
    nextly: ">=0.0.2-alpha.21",
    ...(outbound.length > 0 ? { capabilities: { net: { outbound } } } : {}),
    // Said whether or not notifications are on, so the dashboard's "Set up
    // email" step tells the site's owner why: with them off, a submission's
    // Resend still sends one.
    sendsEmail: { reason: "your forms send email" },
    // Identity metadata for the admin plugins page, mirroring package.json.
    author: "Nextly",
    homepage: "https://nextlyhq.com",
    repository: "https://github.com/nextlyhq/nextly",
    license: "MIT",
    category: "forms",
    tags: ["forms", "submissions", "email-notifications"],

    // Declarative schema: the merged pipeline folds these into the
    // app schema — no manual `setup()` append needed. Just register the plugin.
    contributes: {
      collections: [
        formsCol,
        submissionsCol,
        sendsCol,
        uploadsCol,
        filesCol,
        resendsCol,
      ],
      // The words forms show visitors that no form's author wrote, as authors
      // saved them per language on the Visitor words screen.
      singles: [visitorWordsSingle()],
      archive: formsArchive(resolvedConfig), // Its data in archives (`archive`).
      // Gives earlier submissions their one-response keys after a form
      // changes how it tells people apart.
      jobs: [
        rebuildKeysJob(async deadline => {
          if (rebuildDeps) await rebuildResponseKeys(rebuildDeps, deadline);
        }),
        // Deletes submissions past their form's keeping, and old spam.
        retentionJob(async (deadline, cursor) => {
          if (retentionDeps) {
            await runRetention(retentionDeps, deadline, cursor);
          }
        }),
        // Moves visitors' files sent before they were private out of the
        // media library (`handlers/visitor-file-move`).
        moveVisitorFilesJob(async (deadline, from) => {
          if (moveContext) {
            await moveWhereKept(moveContext, moveDeps, deadline, from);
          }
        }),
      ],
      // Runs the retention pass each night.
      schedules: [RETENTION_SCHEDULE],
      // New form submissions, the one plugin widget core's default dashboard
      // names. Contributed, never suggested: where it goes is core's default's
      // to say, and a site's own default may leave it out.
      dashboard: { widgets: [newSubmissions] },
      // Each page of the form editor (Preview, Settings, Notifications,
      // Submissions) at an address of its own under the form's. Every one
      // draws the form editor itself, so the admin hands the editor the page
      // and keeps it mounted from tab to tab; Builder is the edit address.
      admin: {
        views: {
          [resolvedConfig.formOverrides.slug]: {
            // The form editor needs the width: the Forms panel starts folded
            // on it, and the bar's toggle brings it back. Declared rather
            // than asked for by the editor as it mounts, so the admin's first
            // frame is drawn folded too and nothing moves when the editor
            // arrives. The admin remembers the reader's choice.
            foldedPanel: true,
            documentViews: addressedFormPages().map(page => ({
              ...page,
              component: FORM_EDITOR_VIEW,
            })),
          },
        },
        // The Forms list's "Pages" column: how many pages each form is on,
        // read from the page builder where it is installed; empty without it.
        contributions: [
          {
            id: "nextlyhq-plugin-form-builder.form-pages",
            kind: "column",
            place: "collection.list",
            collections: [resolvedConfig.formOverrides.slug],
            label: "Pages",
            component: FORM_PAGES_CELL,
          },
        ],
        // The Visitor words screen, below the plugin's collections in its
        // panel, for whoever may change the words visitors see. Gated on the
        // plugin's own permission, whose name no host renames. Not the
        // Languages icon, which the rail's Translations entry already wears.
        menu: [
          {
            label: "Visitor words",
            to: VISITOR_WORDS_PAGE_HREF,
            icon: "MessageSquare",
            requiredPermission: EDIT_FORM_WORDS_PERMISSION,
          },
        ],
        pages: [
          {
            ...VISITOR_WORDS_PAGE,
            requiredPermission: EDIT_FORM_WORDS_PERMISSION,
          },
        ],
      },
      // The team's and the visitor's starter emails, so a new notification has
      // a message to send from the start; a site edits them in Settings › Email.
      emailTemplates: formsEmailTemplates(),
      // A visitor submits a form without an account, so the Public role, the
      // role visitors are judged by, may create submissions. Granted once;
      // an owner who takes it away closes public submissions for good.
      publicGrants: [
        {
          collection: resolvedConfig.formSubmissionOverrides.slug,
          action: "create",
        },
      ],
      // New submissions in the Inbox of the people a form names; see
      // `notices/submission-inbox`.
      notices: [newSubmissionsKind(resolvedConfig)],
      // Custom permission — gates submission export beyond CRUD. The
      // canonical example third-party plugin authors copy.
      permissions: [
        {
          action: "export",
          resource: "submissions",
          label: "Export Submissions",
          description: "Export form submissions as CSV/JSON",
          // No `group`: the admin already files this under the plugin that
          // declared it, so naming the plugin again would nest it inside
          // itself. `group` is for a plugin with enough permissions to sort
          // its own into headings, which one is not.
          //
          // `danger` because the point of the permission is to take
          // submissions — names, emails, whatever a form asked for — out of
          // the site in a file.
          danger: true,
        },
        {
          // The words every form shows visitors that no form's author wrote
          // ("Submit", "Choose…", the reasons an answer is refused), per
          // language. Site-wide, so its own permission rather than a form's.
          ...EDIT_FORM_WORDS,
          label: "Change the words visitors see on forms",
          description:
            "Change, per language, the words forms show visitors that no form's author wrote: the send button, a dropdown's empty choice, the required marks, the messages after sending and the reasons an answer is refused.",
        },
      ],
      // HTTP routes. The submissions export, gated by the custom
      // `export-submissions` permission, is the canonical contributes.routes
      // example for third-party authors (`routes/submissions-export`).
      routes: [
        // The public form endpoints, at the addresses core used to serve
        // before this plugin took them over. Root-mounted, so no caller's URL
        // changes; see `routes/public-forms`.
        ...publicFormRoutes(resolvedConfig),
        // A visitor's file, uploaded before the form is submitted; see
        // `routes/form-upload`.
        formUploadRoute(resolvedConfig),
        // The files a submission holds, and whether the site can keep them;
        // see `routes/submission-files`.
        ...submissionFilesRoutes(resolvedConfig),
        // Where forms are placed, from the page builder when it is installed.
        ...formPlacementsRoutes(resolvedConfig),
        // What a submissions list shows, as CSV or JSON; see
        // `routes/submissions-export`.
        submissionsExportRoute(resolvedConfig),
        // The Visitor words screen's reads and saves, the saved words' only
        // writer; see `routes/visitor-words`.
        ...visitorWordsRoutes({
          config: resolvedConfig,
          nextly: getCachedNextly,
        }),
        // The script that draws a form's bot check on a page builder page;
        // see `form-provider/bot-check-script`.
        botCheckScriptRoute(),
        // The people a form's "Tell in the Inbox" choice offers; see
        // `notices/inbox-people-route`.
        inboxPeopleRoute(resolvedConfig),
        {
          // The builder UI reads the host's resolved field enable/disable map
          // from here, so the plugin option actually gates the type picker.
          // Options resolve server-side only; this is the one channel the
          // admin client has to them.
          method: "GET",
          path: "/builder-config",
          // Derived from the forms slug like the menu entry: with an
          // overridden slug, users hold read-<slug>, not read-forms.
          requiredPermission: `read-${resolvedConfig.formOverrides.slug}`,
          handler: (_req, ctx) =>
            Promise.resolve(
              Response.json({
                fields: resolvedConfig.fields,
                // Notification defaults the builder surfaces: defaultToEmail
                // seeds a new form's first rule, defaultFrom renders as the
                // inherited sender placeholder.
                notifications: {
                  defaultFrom: resolvedConfig.notifications.defaultFrom,
                  defaultToEmail: resolvedConfig.notifications.defaultToEmail,
                },
                // Spam defaults the Settings tab surfaces, so per-form
                // override selects can show what "inherit" resolves to.
                spamProtection: {
                  honeypot: resolvedConfig.spamProtection.honeypot,
                  recaptchaEnabled:
                    resolvedConfig.spamProtection.recaptcha?.enabled ?? false,
                  ...botCheckDefaults(resolvedConfig.spamProtection),
                },
                // Runtime-resolved collection slugs (through ctx.self, so a
                // framework .rename() is honored too) — admin components
                // never hardcode "forms"/"form-submissions".
                // Names only. A pattern may be a function, which does not
                // survive JSON and which the browser has no use for — the
                // admin picks a document, the server builds the URL.
                redirectCollections: Object.keys(
                  resolvedConfig.redirectRelationships
                ),
                slugs: {
                  forms:
                    ctx.self.collections[resolvedConfig.formOverrides.slug] ??
                    resolvedConfig.formOverrides.slug,
                  submissions:
                    ctx.self.collections[
                      resolvedConfig.formSubmissionOverrides.slug
                    ] ?? resolvedConfig.formSubmissionOverrides.slug,
                },
              })
            ),
        },
        {
          // The fields a host added to submissions, which a submission's
          // page shows in its details. Gated on reading submissions rather
          // than forms: a person who may read submissions sees their values
          // in the submission itself, and may lack any right to forms. Asked
          // of the collection as installed, so a renamed one gates on its
          // own read permission.
          method: "GET",
          path: "/submission-fields",
          requiredPermission: ({ collection }) =>
            collection(resolvedConfig.formSubmissionOverrides.slug, "read"),
          handler: () =>
            Promise.resolve(Response.json({ fields: submissionFields })),
        },
        // A submission's emails: what became of each, a notification's
        // recent sends, and Resend.
        ...submissionSendsRoutes({
          submissionsDeclared: resolvedConfig.formSubmissionOverrides.slug,
          deps: ctx => resendDeps(ctx, resolvedConfig),
        }),
      ],
    },

    // Forms is a first-class destination, not a plugin detail: standalone
    // placement gives it its own main-rail icon after Media, and its
    // sub-sidebar lists the plugin's collections (Forms, Submissions) —
    // no separate menu contribution, so "Forms" exists exactly once.
    // Hosts preferring the Plugins section override placement in config.
    // (The old admin.settings.component that rendered a second full builder
    // at /admin/plugins/<slug> is gone; the collection Edit-view override
    // is the single FormBuilderView mount.)
    admin: {
      placement: "standalone",
      after: "media",
      order: 50,
      appearance: { icon: "FileText", label: "Forms", tint: "green" },
      description: "Create and manage forms with submission tracking",
    },

    // -- Init ----------------------------------------------------------------
    // Registers an afterCreate hook on submissions to send email notifications.
    async init(nextly: NextlyInstance) {
      // Resolve our OWN submissions slug through ctx.self, so the hook
      // follows a framework `.rename()` as well as our formSubmissionOverrides
      // option. The declared slug is the key; ctx.self maps it to the resolved
      // (possibly renamed) slug. Identity when not renamed.
      const declaredSubmissionsSlug =
        resolvedConfig.formSubmissionOverrides.slug;
      const submissionSlug =
        nextly.self.collections[declaredSubmissionsSlug] ??
        declaredSubmissionsSlug;
      installedSubmissionsSlug = submissionSlug;

      // The plugin's digest key, made and read now, at start: a submission's
      // one-response key is taken inside its write's transaction, where a
      // first use is refused.
      await nextly.security.digests.prepare();

      // The forms, offered to the page builder's Form block: drawn on a page
      // and sent there as a plain HTML form, with every rule of this plugin.
      // Through its cross-plugin service, so neither package imports the
      // other; without the page builder there is nowhere to offer them.
      registerFormProvider(nextly, resolvedConfig);

      // Hook/event subscriptions are idempotent across HMR — the platform
      // clears a plugin's prior subscriptions before re-init (B2), so the old
      // globalThis dedup guard is no longer needed.
      nextly.logger.info("Form Builder plugin initialized", {
        formsCollection: resolvedConfig.formOverrides.slug,
        submissionsCollection: submissionSlug,
        enabledFields: Object.entries(resolvedConfig.fields)
          .filter(([, on]) => on)
          .map(([name]) => name),
      });

      // Whether each redirect target collection is localized. The save rule
      // and the submission path both need it and neither can reach the
      // registry themselves: a collection hook is handed `req.nextly`, which
      // is the Direct API and carries no metadata accessor. Resolved once here
      // and written onto the config both of them already close over.
      //
      // A collection the site's code declares (or a plugin contributes) is
      // answered from `ctx.config`, which carries its declaration: the
      // registry row's `localized` is written from that same declaration
      // (`collection.localized === true`), so reading the row back cost every
      // start a round trip to learn what the configuration already says. Only
      // a collection made in the Schema Builder, whose registry row is its one
      // declaration, is asked of the registry.
      //
      // Emptied first. `init` runs again on HMR and re-registration against the
      // SAME config object, so a lookup that succeeded on the previous boot and
      // fails on this one would leave its old answer standing while the catch
      // below believes it left the slug absent. A stale `false` then reads a
      // localized target as unreachable and drops its redirect; a stale `true`
      // lets a plain draft target through.
      for (const slug of Object.keys(
        resolvedConfig.redirectTargetLocalization
      )) {
        delete resolvedConfig.redirectTargetLocalization[slug];
      }

      const declaredCollections: readonly unknown[] =
        nextly.config?.collections ?? [];

      // AWAITED, not fired and forgotten: a write reaching the save rule before
      // this resolves would find the map empty and read every target as
      // undecided, which is the refusal silently not happening. Per collection
      // rather than in one call: a slug that cannot be read must stay ABSENT
      // from the map, and a single failing lookup would otherwise take its
      // readable siblings with it.
      await Promise.all(
        Object.keys(resolvedConfig.redirectRelationships).map(
          async declared => {
            const slug = nextly.self.collections[declared] ?? declared;
            const declaration = declaredCollections.find(
              (entry): entry is { slug: string; localized?: unknown } =>
                typeof entry === "object" &&
                entry !== null &&
                (entry as { slug?: unknown }).slug === slug
            );
            if (declaration !== undefined) {
              resolvedConfig.redirectTargetLocalization[declared] =
                declaration.localized === true;
              return;
            }
            try {
              // `getCollection` reads registered metadata and does not consult
              // the context — its parameter is declared for a future ACL hook
              // and is unused today — so an empty context is the honest
              // argument rather than a fabricated user.
              const collection =
                await nextly.services.collections.getCollection(slug, {});
              const localized = (collection as { localized?: unknown })
                ?.localized;
              if (typeof localized === "boolean") {
                resolvedConfig.redirectTargetLocalization[declared] = localized;
              }
            } catch {
              // Left absent on purpose: unknown, not "not localized".
              nextly.logger.debug?.(
                "Redirect target localization could not be read",
                { collection: slug }
              );
            }
          }
        )
      );

      (nextly as NextlyWithFormBuilderConfig).__formBuilderConfig =
        resolvedConfig;

      // D63: run the user's beforeEmail config as a filter on the form-builder seam.
      if (resolvedConfig.beforeEmail) {
        nextly.filters.add(
          "form-builder.beforeEmail",
          (emails: FormEmailNotification[], ctx: BeforeEmailFilterContext) =>
            resolvedConfig.beforeEmail!({
              emails,
              // Boundary: loose runtime documents → the user's typed contract.
              form: asFormDocument(ctx.form),
              submission: asSubmissionDocument(ctx.submission),
            })
        );
      }

      // Every submission is brought to the form's own shape here, whatever
      // created it. Registered directly on the registry, like the two below, so
      // it runs for every API surface that writes one: the plugin's HTTP
      // handler, `nextly.forms.submit()`, and an admin creating a row by hand.
      //
      // The Direct API did none of this. A submission arriving that way was
      // stored with whatever keys the caller sent, values that never met the
      // form's schema, and markup intact, while the same submission over HTTP
      // was transformed, validated and sanitized. Putting the rule at the write
      // seam rather than in the second caller is what stops a third one
      // inheriting the gap.
      // The forms slug, resolved the way the submissions one above is. A host
      // that renames a contributed collection takes the declared slug out of
      // the registry, so reading the parent form by `formOverrides.slug` finds
      // nothing, and this hook would then refuse every submission on a renamed
      // install. Resolved once here and used by both readers.
      const declaredFormsSlug = resolvedConfig.formOverrides.slug;
      const formsSlug =
        nextly.self.collections[declaredFormsSlug] ?? declaredFormsSlug;

      // What sends each email: the admin shows a template's senders, and
      // names them before it is deleted. A form's notification rules name
      // templates by slug, so every form is read; with notifications off, no
      // form sends anything. Rules live in a JSON field, which can't be
      // queried by template, so the forms are paged through.
      //
      // Read as the plugin's own bookkeeping (`ownCollections`, no read
      // hooks, no caller): a host's list-query filter or stored read hook
      // may narrow what the forms UI shows a given reader, and references
      // collected through that narrowed read would silently miss forms the
      // rules still send — while the answer claimed to be complete.
      nextly.filters.add(
        "email.templateReferences",
        async (references: TemplateReference[]) => {
          if (!resolvedConfig.notifications.enabled) return references;
          const forms: Array<Record<string, unknown>> = [];
          const pageSize = 200;
          for (let page = 1; ; page += 1) {
            // A stable order across pages: without one, the database owes no
            // ordering, and a row edited between two page reads can be
            // skipped or repeated — a referencing form the delete guard then
            // never names, while the answer claims completeness.
            const result = await nextly.services.ownCollections.listEntries(
              formsSlug,
              {
                pagination: { limit: pageSize, page },
                sort: { field: "id", direction: "asc" },
              }
            );
            forms.push(...(result.data as Array<Record<string, unknown>>));
            if (result.data.length < pageSize) break;
          }
          return [...references, ...formTemplateReferences(forms)];
        }
      );

      // `beforeChange` rather than `beforeCreate`: it is the last
      // COLLECTION-level mutating phase before the insert. Core runs stored
      // `beforeCreate` hooks after the code-registered ones, so a host hook
      // could put undeclared keys or markup back into a payload a
      // `beforeCreate` check had just passed.
      //
      // Field-level `beforeChange` hooks run after this one and are handed the
      // whole record, so a host that registers one on this collection can still
      // reshape `data` afterwards. No collection phase follows them to register
      // on, and core's own sanitizer sits earlier still, on `beforeCreate`.
      // This is the latest point a plugin can check from, which is not the same
      // as a point nothing can follow.
      nextly.hooks.on(
        "beforeChange",
        submissionSlug,
        async (context: unknown) =>
          prepareSubmissionForWrite(context, formsSlug, nextly)
      );

      // Stamp admin edits of submitted data: changing what the visitor
      // submitted must leave a visible trace. Registered directly on the
      // registry (like the notification hook) so it runs for every API
      // surface that updates a submission.
      // Reads the patch as it arrived. Core runs this phase before
      // `beforeChange`, so the payload the write seam adds to a status-only
      // patch is not here yet and cannot be mistaken for an admin's edit.
      nextly.hooks.on("beforeUpdate", submissionSlug, (context: unknown) => {
        const ctx = context as {
          data?: Record<string, unknown>;
          user?: { id?: string };
        };
        // A visitor's file moved into private storage changes no answer a
        // person sees: it is not an edit, and keeps who last edited it.
        if (
          ctx.data &&
          ctx.data.data !== undefined &&
          submissionMarks(ctx.data)?.fileMove !== true
        ) {
          ctx.data.editedAt = new Date();
          ctx.data.editedBy = ctx.user?.id ?? null;
        }
        return ctx.data;
      });

      // A bot check in use with no secret accepts submissions unchecked. Said
      // at start for the site default, from the options alone and so with no
      // read; a check a form names itself is said when that form is saved
      // (the hook below) and when a submission is accepted unchecked
      // (`judgeSubmission`), which is when it costs anything.
      const warnLog = (message: string, context: Record<string, unknown>) =>
        nextly.logger.warn?.(message, context);
      warnUncheckedSiteDefault(resolvedConfig.spamProtection, warnLog);

      // A form saved to compare one response per email has an Email field
      // it can compare, and each consent has a text to agree to, however it
      // is saved. And a form saved naming a bot check without its keys is
      // said in the log, to the person who just chose it.
      nextly.hooks.on("beforeChange", formsSlug, (context: unknown) => {
        refuseOneResponseFieldProblem(context);
        refuseBlankConsentText(context);
        warnSavedFormCheck(context, resolvedConfig.spamProtection, warnLog);
        return (context as { data?: unknown }).data;
      });

      // One response per person after a form changes how it tells people
      // apart: the save moves the form's version on, and once it commits the
      // earlier submissions are given keys for it (`one-response-rebuild`).
      rebuildDeps = {
        collections: nextly.services.collections,
        digests: () => nextly.security.digests,
        formsSlug,
        submissionsSlug: submissionSlug,
      };
      // The uploads collection as this install has it, and what its files
      // are freed with once the deletion releasing them commits.
      const uploadsSlug =
        nextly.self.collections[FORM_UPLOADS_SLUG] ?? FORM_UPLOADS_SLUG;
      const filesSlug =
        nextly.self.collections[FORM_FILES_SLUG] ?? FORM_FILES_SLUG;
      const uploadCleanup: UploadCleanupDeps = {
        own: nextly.services.ownCollections,
        collections: nextly.services.collections,
        media: nextly.services.media,
        files: nextly.files,
        filesSlug,
        uploadsSlug,
      };
      // Where visitors' files cannot be kept (this server's own disk on a
      // serverless host, or a storage that cannot keep them private), the
      // site still starts, and says so now with the fix: every upload is
      // refused until then (`handlers/visitor-file-store`).
      if (uploadsEnabled(resolvedConfig)) {
        const problem = fileStoreProblem(nextly);
        if (problem !== undefined)
          nextly.logger.warn(fileStoreWarning(problem));
      }
      moveContext = nextly;
      moveDeps = moveDepsOf(nextly, resolvedConfig);
      retentionDeps = {
        collections: nextly.services.collections,
        jobs: nextly.services.jobs,
        formsSlug,
        submissionsSlug: submissionSlug,
        uploads: uploadCleanup,
        ...(moveDeps ? { movedOriginals: moveDeps } : {}),
      };
      nextly.hooks.on("beforeChange", formsSlug, async (context: unknown) => {
        await stampOneResponseVersion(context, async formId =>
          keysFitInSave(
            nextly,
            submissionSlug,
            formId,
            resolvedConfig.oneResponse.keysInSave
          )
        );
        return (context as { data?: unknown }).data;
      });
      // A form small enough is given its keys inside the save's own
      // transaction; a larger one by the sweep, started once the save commits.
      nextly.hooks.onInTransaction(formsSlug, write =>
        rebuildInSave(
          {
            own: nextly.services.ownCollections,
            collections: nextly.services.collections,
            digests: () => nextly.security.digests,
            submissionsSlug: submissionSlug,
          },
          write
        )
      );
      nextly.hooks.on("afterUpdate", formsSlug, (context: unknown) =>
        rebuildAfterSave(
          context,
          () =>
            nextly.services.jobs.runSweepNow(REBUILD_KEYS_JOB, {
              maxDurationMs: REBUILD_ON_SAVE_MS,
            }),
          (message, context) => nextly.logger.warn?.(message, context)
        )
      );

      // Each form's closing time and limit, held inside the transaction that
      // stores a submission, whatever stores it.
      registerFormClosing(nextly, {
        forms: formsSlug,
        submissions: submissionSlug,
      });

      // Each notification queued inside the transaction that stores its
      // submission, after the closing hold has let the submission in, its
      // visitors' files attached as private files.
      const notificationFiles = {
        own: nextly.services.ownCollections,
        filesSlug,
      };
      nextly.hooks.onInTransaction(submissionSlug, write =>
        queueSubmissionNotifications(write, resolvedConfig, nextly, {
          formsSlug,
          attachments: privateFileAttachments(
            notificationFiles,
            write.transaction
          ),
        })
      );

      // What each submission sent, forgotten on every path that deletes it,
      // a form's deletion among them, in the deleting transaction.
      registerForgettingSends(nextly, {
        forms: formsSlug,
        submissions: submissionSlug,
      });
      // And what became of each, kept with its send as each change happens.
      registerSendHistory(nextly);
      // Resend's requests, each queued in the transaction that stores it.
      registerResend(
        nextly,
        resendDeps(nextly, resolvedConfig, notificationFiles)
      );

      // The uploads a submission names, claimed in the transaction storing
      // it, and released in the one deleting it (or its form). After the
      // closing hold, so the form's row is locked before an upload's.
      registerUploadClaims(nextly, {
        forms: formsSlug,
        submissions: submissionSlug,
        uploads: uploadsSlug,
      });
      // And their files deleted once that deletion has committed.
      registerUploadCleanup(nextly, uploadCleanup, {
        forms: formsSlug,
        submissions: submissionSlug,
      });
      // Each new submission told in the Inbox of the people its form names,
      // once it has committed.
      registerSubmissionInbox(nextly, resolvedConfig, {
        forms: formsSlug,
        submissions: submissionSlug,
      });

      // Inject a real submissionCount into form reads (spam excluded — the
      // number answers "how many people submitted", not "how many bots").
      nextly.hooks.on("afterRead", formsSlug, (context: unknown) =>
        injectSubmissionCount(context, submissionSlug, nextly)
      );
    },
  });

  return {
    // Its `.rename()` also re-addresses the Inbox kind to the renamed
    // submissions collection; see `notices/submission-inbox`.
    plugin: withRenamedInboxKind(plugin, resolvedConfig),
    collections: [
      formsCol,
      submissionsCol,
      sendsCol,
      uploadsCol,
      filesCol,
      resendsCol,
    ],
    config: resolvedConfig,
  };
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

/**
 * Retrieve the resolved Form Builder config from a Nextly plugin context.
 */
export function getFormBuilderConfig(
  nextly: unknown
): ResolvedFormBuilderConfig | undefined {
  if (!nextly || typeof nextly !== "object") return undefined;
  return (nextly as Partial<NextlyWithFormBuilderConfig>).__formBuilderConfig;
}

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
}): { emails: FormEmailNotification[]; skipped: SkippedNotification[] } {
  const { notifications, submittedData, formName, submissionId, defaultFrom } =
    input;
  // Built once: every notification of a submission lists the same answers.
  const answers = submissionAnswers(input.fields ?? [], submittedData);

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
        submittedData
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

/**
 * Send email notifications after a form submission is created.
 */
/**
 * Bring an incoming submission to the shape its form declares.
 *
 * Runs on `beforeCreate` for the submissions collection, so it sees every write
 * rather than every caller. The cost is one read of the parent form per
 * submission: the HTTP handler has already loaded it and cannot hand it over,
 * because a hook receives the row and not the request. Submissions are written
 * one visitor at a time and the read is by primary key, which is the cheaper
 * side of the trade against a rule two callers have to remember.
 *
 * Refuses rather than storing when it cannot judge. A form it cannot read, or
 * one whose `fields` is not a list, leaves nothing to transform against, and
 * transforming against an empty list would project the submission down to `{}`
 * and store a row that says the visitor sent nothing. Silently emptying someone's
 * submission is worse than declining it.
 *
 * A row that names no form is passed through untouched. `form` is `required` on
 * the collection, so it is already refused a step later, and rejecting it here
 * would answer a question this hook was not asked.
 */
/**
 * The parent form's id, however the row spells the relationship.
 *
 * A relationship arrives as an id string from a write and as a populated object
 * from a read, and both hooks on this collection have to cope with either.
 * Stated once so they cannot come to disagree about what counts as a reference.
 */
function parentFormId(submission: Record<string, unknown>): string | null {
  const raw = submission.form;
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const maybeId = (raw as { id?: unknown }).id;
    if (typeof maybeId === "string") return maybeId;
  }
  return null;
}

/**
 * The submitted payload, as an object, or a refusal.
 *
 * `data` arrives as an object from every caller in this repository. A string is
 * read as the JSON a dialect stores rather than assumed to be one field's
 * value, and anything else is refused: that column is `required`, so an omitted
 * payload is meant to be refused, and substituting `{}` satisfied the check on
 * the way past. A form whose fields are all optional then accepted the empty
 * object and the row was stored.
 */
function submittedPayload(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Falls through to the refusal below.
    }
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  throw NextlyError.validation({
    errors: [
      {
        path: "data",
        code: "INVALID",
        message: "Submission data must be an object.",
      },
    ],
  });
}

/**
 * Whether an update has to be brought back to the form's shape.
 *
 * Two kinds of update do, and one does not.
 *
 * A patch that replaces `data` is replacing what the visitor sent, so it is
 * checked exactly as the create was. Exempting every update meant a caller who
 * may edit a submission could put undeclared keys, values the form's schema
 * rejects and markup into the row a moment after the create had refused to
 * accept them.
 *
 * A patch that touches `form` moves the row under a different schema, and the
 * payload it already holds is what has to satisfy that one. Such a patch
 * carries no `data` of its own, so a rule keyed on `data` alone let a caller
 * move a submission onto any form and leave behind a payload the form it now
 * belongs to rejects.
 *
 * A patch that takes the row out of spam is the third. An evidence row was
 * stored WITHOUT being validated, deliberately, so that a false positive stays
 * reviewable. The admin's "Not spam" action sends only a status, and letting it
 * through unchecked turned a payload the form rejects into an ordinary counted
 * submission. Leaving spam is the moment that payload has to satisfy the form,
 * and a row that cannot has to be corrected in the same update.
 *
 * An update that does none of these leaves nothing to check: an admin changing
 * a status between two non-spam values sends only that, and preparing an absent
 * payload would store an empty submission over a real one. The last two are
 * left alone for the same reason when the stored row did not reach this hook,
 * since there is then no payload to judge.
 */
function updateNeedsChecking(
  submission: Record<string, unknown>,
  stored: Record<string, unknown> | undefined
): boolean {
  if (submission.data !== undefined) return true;
  // Everything below judges the STORED payload, so there has to be one.
  if (stored?.data === undefined) return false;
  if (submission.form !== undefined) return true;
  return (
    stored.status === "spam" &&
    submission.status !== undefined &&
    submission.status !== "spam"
  );
}

/**
 * Whether a form has few enough non-spam submissions for a change of its
 * one-response setting to give them keys inside the save.
 */
async function keysFitInSave(
  nextly: NextlyInstance,
  submissionsSlug: string,
  formId: string,
  limit: number
): Promise<boolean> {
  const count = await nextly.services.collections.count(
    submissionsSlug,
    { where: { form: { equals: formId }, status: { not_equals: "spam" } } },
    // Elevated: every submission counts, whoever is saving the form.
    { as: "system" }
  );
  return count <= limit;
}

/**
 * On a form that keeps no addresses, compare a keyed submission's address
 * with the earlier submissions' before it is dropped: the hold compares
 * stored addresses, and this one will have none. An earlier submission with
 * the address but without a key for the current version (one stored before
 * the form stopped keeping addresses, while its keys are made) would
 * otherwise let the network respond again. Read outside the form's lock,
 * which is enough: the earlier submissions it guards against are not being
 * written, and new ones race on their keys, which the unique index decides.
 */
async function refuseEarlierAddress(
  settings: { oneResponse?: string; storeIpAndBrowser?: boolean },
  ctx: { collection?: string; data?: Record<string, unknown> },
  formId: string,
  nextly: NextlyInstance
): Promise<void> {
  const row = ctx.data;
  if (settings.storeIpAndBrowser !== false || settings.oneResponse !== "ip") {
    return;
  }
  if (typeof row?.ipAddress !== "string" || !row.responseKey) return;
  const earlier = await nextly.services.collections.count(
    ctx.collection ?? "form-submissions",
    {
      where: {
        form: { equals: formId },
        ipAddress: { equals: row.ipAddress },
        status: { not_equals: "spam" },
      },
    },
    // Elevated: the earlier submission counts whoever may read it.
    { as: "system" }
  );
  if (earlier > 0) throw respondedRefusal(formId);
}

/**
 * A form that keeps no IP address or browser (Settings › Privacy) stores
 * neither with a new submission. Cleared after the one-response key is made,
 * so one per network still compares the address, by its keyed digest only.
 */
function withholdAddress(
  settings: { storeIpAndBrowser?: boolean },
  row: Record<string, unknown>
): void {
  if (settings.storeIpAndBrowser !== false) return;
  row.ipAddress = null;
  row.userAgent = null;
}

/**
 * A request's address as the server judged it, never one the caller posted:
 * the collection grants public create, and a posted address would choose the
 * network one response per person compares. A create no request produced
 * (an import) keeps the address it was given.
 */
function stampRequestAddress(
  ctx: { operation?: string; req?: { http?: { ip: string | null } } },
  row: Record<string, unknown>
): void {
  if (ctx.operation === "create" && ctx.req?.http) {
    row.ipAddress = ctx.req.http.ip ?? null;
  }
}

/**
 * The plugin's own write of a one-response key it made (`setKey`): the
 * key is written and nothing else is done to the patch. Whether `row` was one.
 */
function pluginKeyWrite(
  operation: string | undefined,
  row: Record<string, unknown>,
  stored: Record<string, unknown> | undefined
): boolean {
  const key = submissionMarks(row)?.setKey;
  if (operation !== "update" || key === undefined) return false;
  // Spam holds no key, whatever was decided before it was marked.
  row.responseKey = stored?.status === "spam" ? null : key;
  return true;
}

export async function prepareSubmissionForWrite(
  context: unknown,
  formsSlug: string,
  nextly: NextlyInstance
): Promise<Record<string, unknown> | undefined> {
  const ctx = context as {
    data?: Record<string, unknown>;
    operation?: string;
    originalData?: Record<string, unknown>;
    collection?: string;
    user?: { id?: string };
    req?: { http?: { ip: string | null; method: string } };
    context?: Record<string, unknown>;
  };
  const submission = ctx.data;
  if (!submission || typeof submission !== "object") return ctx.data;
  // Whether a request produced this write, for the transaction that claims
  // the uploads its file answers name (`upload-claims`).
  markUploadClaims(ctx);
  if (pluginKeyWrite(ctx.operation, submission, ctx.originalData)) {
    return submission;
  }
  // A visitor's file moved into private storage: the stored answers, one
  // id replaced, written as they are (`handlers/visitor-file-move`).
  if (
    ctx.operation === "update" &&
    submissionMarks(submission)?.fileMove === true
  ) {
    return submission;
  }
  // A submission's one-response key is the plugin's to write, never a
  // caller's: one posting a key could take a value's place before its owner.
  delete submission.responseKey;
  // What it was asked is the plugin's to record, from the form, never a
  // caller's to set.
  delete submission.asked;
  delete submission.title;
  const stored = ctx.originalData;

  // A patch need not repeat the relationship, so the stored row is what says
  // which form this payload has to match.
  // A submission belongs to the form it was sent to: one created without it,
  // or a patch emptying it, is refused here, since the column itself stays
  // nullable (see the `form` field). Checked on the payload before the
  // stored row's form is used, so a patch naming no form cannot fall back to
  // it. A patch that leaves `form` out on a row an earlier release stored
  // without one is let through, so that row can still be handled.
  // An empty id names no form either.
  if (
    !parentFormId(submission) &&
    (ctx.operation === "create" || "form" in submission)
  ) {
    throw NextlyError.validation({
      errors: [
        {
          path: "form",
          code: "REQUIRED",
          message: "A submission needs the form it was sent to.",
        },
      ],
    });
  }
  const formId =
    parentFormId(submission) ?? (stored ? parentFormId(stored) : null);
  if (!formId) return ctx.data;

  if (ctx.operation !== "create" && !updateNeedsChecking(submission, stored)) {
    // A status change still moves the key: spam gives it back.
    await rekeyAfterUpdate(ctx, formsSlug, formId, nextly);
    return ctx.data;
  }

  const incoming = submittedPayload(
    submission.data !== undefined ? submission.data : stored?.data
  );

  // Read off the row itself, so it describes this write and no other.
  const marks = submissionMarks(submission);

  const form = await formToCheckAgainst(marks, formsSlug, formId, nextly);
  // And which of the form's fields hold files.
  markUploadClaims(ctx, form);
  // What the visitor sent, as stored, which an update's consents are held to.
  const storedAnswers =
    ctx.operation === "create" || stored?.data === undefined
      ? undefined
      : submittedPayload(stored.data);
  const fields = consentsKept(
    form.fields as AnyFormField[],
    storedAnswers,
    incoming
  );

  // Spam is judged HERE, at the seam every door passes through, rather than in
  // the route: the submissions collection grants public create, so the generic
  // collection create is a second public door and the Direct API a third. A
  // rule that lives in one of them guards one of them.
  //
  // Only when a request produced this write. `ctx.req.http` is absent for a
  // seed, an import or a job, and a rule aimed at a visitor must not judge a
  // server that is importing ten thousand rows as one.
  const spam =
    ctx.operation === "create" && ctx.req?.http
      ? await judgeSubmission(incoming, form, ctx.req.http, nextly, marks)
      : undefined;

  if (spam?.reason === "rate_limit") {
    // Refused, not stored: a limiter that wrote a row per refusal would turn
    // volume into a database it fills for the attacker. The plugin's own route
    // answers its visitor with a success anyway, so a bot learns nothing from
    // it; the other doors are machine-facing and get the honest 429.
    throw NextlyError.rateLimited();
  }

  // Content spam keeps its evidence. The handler stores a honeypot or reCAPTCHA
  // hit flagged rather than dropping it, so a false positive stays recoverable,
  // and requiring it to be valid would throw away the thing being reviewed. It
  // is still transformed and sanitized.
  // Leniency is a fact about the CALL, not about the row. Reading it off
  // `status` made it caller-controlled: the collection grants public create and
  // nothing restricts that field, so anyone could post `status: "spam"` and
  // switch validation off for their own row.
  const prepared = prepareSubmission({
    data: incoming,
    fields,
    // A new submission's consents are checked against the text shown; an
    // update's are held to what is stored (`consentsKept`).
    fresh: ctx.operation === "create",
    validate: marks?.keepAsEvidence !== true && spam === undefined,
  });

  if (prepared.validationErrors) {
    throw NextlyError.validation({
      errors: Object.entries(prepared.validationErrors).map(
        ([path, message]) => ({ path, code: "INVALID", message })
      ),
    });
  }

  ctx.data = {
    ...submission,
    data: { ...prepared.data, ...storedConsents(form, storedAnswers) },
    ...startingStatus(ctx, marks),
  };
  if (spam) {
    // Flagged, never dropped: a false positive stays reviewable in the Spam
    // view and recoverable through "Not spam". Written here rather than trusted
    // from the payload, because the collection grants public create and nothing
    // restricts these fields, so a caller could otherwise mark its own row.
    ctx.data.status = "spam";
    ctx.data.spamReason = spam.reason ?? null;
  }
  if (ctx.operation !== "create" && submission.data === undefined) {
    // Judged on what is stored, consents carried over: a consent read again
    // with the form's current text is not an edit.
    stampDerivedEdit(
      ctx.data,
      ctx.user,
      incoming,
      ctx.data.data as Record<string, unknown>
    );
  }
  recordAsked(ctx, form.fields as AnyFormField[], formId);
  stampRequestAddress(ctx, ctx.data);
  if (ctx.operation === "create") {
    // Made from what is stored, after the spam verdict: spam takes no key.
    // The browser token is the one answer the row does not keep, so it comes
    // from the handler that read it, or the payload at every other door.
    const settings = normalizeFormSettings(form.settings);
    const browserToken = marks?.browserToken ?? browserTokenOf(incoming);
    ctx.data.responseKey = await responseKeyOf(
      () => nextly.security.digests,
      settings,
      { ...ctx.data, browserToken }
    );
    warnTokenless(settings, browserToken, ctx, formId, nextly);
    await refuseEarlierAddress(settings, ctx, formId, nextly);
    withholdAddress(settings, ctx.data);
  } else {
    await rekeyAfterUpdate(ctx, formsSlug, formId, nextly, form);
  }
  return ctx.data;
}

/**
 * Keep with the submission what it was asked (`asked-fields`): the form's
 * fields as the visitor saw them on create, or as staff edited an answer to
 * on update. A submission moved to another form is read with that form's
 * fields from then on; one stored before submissions kept this keeps none.
 */
function recordAsked(
  ctx: {
    operation?: string;
    data?: Record<string, unknown>;
    originalData?: Record<string, unknown>;
  },
  fields: AnyFormField[],
  formId: string
): void {
  const row = ctx.data;
  if (!row) return;
  const data = submittedPayload(row.data);
  const stored = ctx.originalData;
  const movedFrom = stored ? parentFormId(stored) : null;
  if (
    ctx.operation === "create" ||
    (movedFrom !== null && movedFrom !== formId)
  ) {
    row.asked = askedSnapshotOf(fields, data);
    titleFrom(row, fields, data);
    return;
  }
  const after = askedAfterEdit(
    readAskedSnapshot(stored?.asked),
    fields,
    stored?.data === undefined ? {} : submittedPayload(stored.data),
    data
  );
  if (after !== undefined) row.asked = after;
  titleFrom(row, fields, data);
}

/** The submission's title: who sent it, from its answers as asked. */
function titleFrom(
  row: Record<string, unknown>,
  fields: AnyFormField[],
  data: Record<string, unknown>
): void {
  const asked = readAskedSnapshot(row.asked);
  row.title = submissionTitleOf(asked?.fields ?? fields, data) ?? null;
}

/**
 * The fields an update of a submission is checked against, refusing one that
 * would change a consent. A consent keeps what the visitor agreed to and the
 * text they were shown, so no edit, by staff or through the API, may change
 * it. Refused rather than quietly kept, so the editor learns their change did
 * not happen. A consent with no stored consent (the field was added after this
 * submission, or was another kind of field when it was made) is left out of
 * the checks: nobody but the visitor can give one, and they were not asked.
 */
function consentsKept(
  fields: AnyFormField[],
  stored: Record<string, unknown> | undefined,
  incoming: Record<string, unknown>
): AnyFormField[] {
  if (stored === undefined) return fields;
  const edited = editedConsents(fields, stored, incoming);
  if (edited.length > 0) {
    throw NextlyError.validation({
      errors: edited.map(path => ({
        path,
        code: "INVALID",
        message: CONSENT_EDIT_REFUSED,
      })),
    });
  }
  return fields.filter(
    // Checked only where the field and the stored answer agree on being a
    // consent: a consent stored under a field that is now something else, or
    // an earlier answer under a field now a consent, is carried over as it is.
    field => (field.type === "consent") === isConsentAnswer(stored[field.name])
  );
}

/**
 * The stored consent answers an update carries over as they were. Checking an
 * update re-reads a consent with the form's current text, and drops one whose
 * field the form no longer has; this puts back what the visitor agreed to.
 */
function storedConsents(
  form: { fields?: unknown },
  stored: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (stored === undefined) return {};
  const kept: Record<string, unknown> = {};
  for (const name of storedConsentNames(
    form.fields as AnyFormField[],
    stored
  )) {
    if (stored[name] !== undefined) kept[name] = stored[name];
  }
  return kept;
}

/**
 * Say so when a visitor's submission reaches a form taking one response per
 * browser without the browser's token: it is accepted, as a browser that
 * cleared its data is, and nothing stops that visitor sending another. Left
 * silent, a site whose form script does not send the token would never learn
 * the setting has no effect.
 */
function warnTokenless(
  settings: { oneResponse?: string },
  browserToken: string | undefined,
  ctx: { req?: { http?: unknown }; data?: Record<string, unknown> },
  formId: string,
  nextly: NextlyInstance
): void {
  if (settings.oneResponse !== "browser" || browserToken !== undefined) return;
  if (!ctx.req?.http || ctx.data?.status === "spam") return;
  nextly.logger.warn?.(
    "A submission to a form taking one response per browser came without the browser's token, so it is accepted without a check. The form's script sends it as the `nextly-browser-token` answer.",
    { formId }
  );
}

/**
 * Move an updated submission's one-response key with what the update changes
 * (`responseKeyAfterUpdate`): spam gives it back, a restored or edited
 * submission takes the key of what it now holds. An update that touches none
 * of status, answers or address leaves it as stored.
 */
async function rekeyAfterUpdate(
  ctx: {
    data?: Record<string, unknown>;
    originalData?: Record<string, unknown>;
    collection?: string;
    user?: { id?: string };
  },
  formsSlug: string,
  formId: string,
  nextly: NextlyInstance,
  form?: Record<string, unknown>
): Promise<void> {
  const row = ctx.data;
  if (!row || !touchesResponseKey(row)) return;
  const parent =
    form ?? (await formToCheckAgainst(undefined, formsSlug, formId, nextly));
  const stored = ctx.originalData;
  const movedFrom = stored ? parentFormId(stored) : null;
  row.responseKey = await responseKeyAfterUpdate({
    moved: movedFrom !== null && movedFrom !== formId,
    digests: () => nextly.security.digests,
    settings: normalizeFormSettings(parent.settings),
    patch: row,
    stored,
    heldElsewhere: async key =>
      (await nextly.services.collections.count(
        ctx.collection ?? "form-submissions",
        {
          where: {
            form: { equals: formId },
            responseKey: { equals: key },
            ...(stored?.id ? { id: { not_equals: stored.id } } : {}),
          },
        },
        // Elevated: the value is held whoever may read the holder.
        { as: "system" }
      )) > 0,
  });
  await refuseTakenAddress(ctx, formId, nextly, parent);
}

/**
 * Refuse an edit that moves a submission onto an email address another
 * submission of the form already holds, saying which one only to a person who
 * may read it. The holder is found as the system, since the address is taken
 * whoever may see it; whether to name it is the editor's own read, judged by
 * the access gate. Anyone else is told only that the address is used, so the
 * refusal never shows a submission they could not open. The unique index
 * still refuses a holder that commits after this look, without the name.
 */
async function refuseTakenAddress(
  ctx: {
    data?: Record<string, unknown>;
    originalData?: Record<string, unknown>;
    collection?: string;
    user?: { id?: string };
  },
  formId: string,
  nextly: NextlyInstance,
  form: Record<string, unknown>
): Promise<void> {
  const key = ctx.data?.responseKey;
  const stored = ctx.originalData;
  if (typeof key !== "string" || key === stored?.responseKey) return;
  if (normalizeFormSettings(form.settings).oneResponse !== "email") return;
  const collection = ctx.collection ?? "form-submissions";
  const { data: holders } = await nextly.services.collections.listEntries(
    collection,
    {
      where: {
        form: { equals: formId },
        responseKey: { equals: key },
        ...(stored?.id ? { id: { not_equals: stored.id } } : {}),
      },
      pagination: { limit: 1 },
    },
    { as: "system" }
  );
  const id = (holders?.[0] as { id?: unknown } | undefined)?.id;
  if (typeof id !== "string" && typeof id !== "number") return;
  const holderId = String(id);
  const named = await mayRead(nextly, collection, holderId, ctx.user);
  throw NextlyError.duplicate({
    message: named
      ? `This email address is already used by submission ${holderId} of this form.`
      : "This email address is already used by another submission of this form.",
    logContext: { formId, holderId },
  });
}

/** Whether a hook's user is a signed-in person the access gate can judge. */
function isAuthUser(user: unknown): user is AuthUser {
  if (!user || typeof user !== "object") return false;
  const { id, email } = user as Record<string, unknown>;
  return typeof id === "string" && typeof email === "string";
}

/** Whether `user` may read the submission `id`, asked of the access gate. */
async function mayRead(
  nextly: NextlyInstance,
  collection: string,
  id: string,
  user: unknown
): Promise<boolean> {
  if (!isAuthUser(user)) return false;
  try {
    const count = await nextly.services.collections.count(
      collection,
      { where: { id: { equals: id } } },
      { as: "user", user }
    );
    return count > 0;
  } catch {
    // Refused by the gate: this person may not read it.
    return false;
  }
}

/**
 * The status a submission a request created starts with: `new`, whatever the
 * request named, before the spam verdict may make it `spam`. The collection
 * grants public create and nothing restricts `status`, so a visitor posting
 * `read` or `archived` would otherwise file their submission where nobody
 * looks for one that was never opened.
 *
 * A create no request produced (an import, a seed, a job) keeps the status it
 * names, and so does this plugin's own handler storing content spam as
 * evidence (`keepAsEvidence`), which chose that status itself. An update is
 * left as it is.
 */
function startingStatus(
  ctx: { operation?: string; req?: { http?: unknown } },
  marks: SubmissionOriginMarks | undefined
): { status?: "new" } {
  const requestCreate = ctx.operation === "create" && ctx.req?.http;
  return requestCreate && marks?.keepAsEvidence !== true
    ? { status: "new" }
    : {};
}

/**
 * The fields a submission has to satisfy.
 *
 * The handler that already read this form hands it over rather than have the
 * write read it a second time. That read is not free: `findEntryById` runs the
 * forms collection's `afterRead` hooks, and this plugin registers one that
 * COUNTs the form's submissions, so a write was paying for a count of every
 * write before it. Only ever the form this row names, because the id has to
 * match.
 */
async function formToCheckAgainst(
  marks: SubmissionOriginMarks | undefined,
  formsSlug: string,
  formId: string,
  nextly: NextlyInstance
): Promise<Record<string, unknown>> {
  const handedOver = marks?.form?.id === formId ? marks.form : null;
  const form = handedOver ?? (await fetchParentForm(formsSlug, formId, nextly));
  if (!form || !Array.isArray(form.fields)) {
    throw NextlyError.validation({
      errors: [
        {
          path: "form",
          code: "INVALID",
          message:
            "The form this submission belongs to could not be read, so the submission could not be checked against it.",
        },
      ],
    });
  }
  return form;
}

/**
 * The part of a rate-limit key that names the form.
 *
 * The ID, never the slug. A door that hands the seam the form it already read
 * carries `{ id, fields }`, and a door that makes the seam fetch it carries the
 * whole row: keyed on whatever each happens to have, one form gets one window
 * per door and a caller alternating between two doors spends two budgets.
 *
 * Only a string identifies a form. A row whose id is unusable is limited as its
 * own bucket rather than silently joining a neighbour's.
 */
function rateLimitKeyFor(form: Record<string, unknown>): string {
  const { id } = form;
  return typeof id === "string" && id.length > 0 ? id : "unidentified-form";
}

/** How a log line names `form`: its slug, else its id, else not at all. */
function formNamed(form: Record<string, unknown>): { form?: string } {
  const name = typeof form.slug === "string" ? form.slug : form.id;
  return typeof name === "string" ? { form: name } : {};
}

/**
 * Whether this submission looks like a bot's, and why.
 *
 * `undefined` means nothing was detected, which is not the same as "no rule
 * ran": a form that disables the honeypot and a deployment that configures no
 * rate limit both answer that way, and both mean the submission is stored as an
 * ordinary one.
 *
 * The address comes from the core, resolved under the deployment's proxy-trust
 * settings, so it is the closest untrusted hop rather than whatever the sender
 * put in `x-forwarded-for`. `null` means no address could be trusted, and the
 * rate limit does not run: keying it on a placeholder would put every
 * unidentifiable client in one window, where the first bot to fill it locks out
 * every visitor behind an untrusted proxy. The honeypot still applies, because
 * it reads the payload rather than the caller.
 */
async function judgeSubmission(
  payload: Record<string, unknown>,
  form: Record<string, unknown>,
  http: { ip: string | null; method: string },
  nextly: NextlyInstance,
  marks: SubmissionOriginMarks | undefined
): Promise<SpamCheckResult | undefined> {
  const config = getFormBuilderConfig(nextly);
  if (!config) return undefined;

  // The trap is set among the keys the form does NOT declare. Several honeypot
  // names are ones a real form might use -- `website`, `url_field` -- so
  // probing the whole payload would flag every submission to a form that
  // declares one, and flag it as bot traffic.
  const declared = new Set(
    (Array.isArray(form.fields) ? form.fields : [])
      .map(field => (field as { name?: unknown }).name)
      .filter((name): name is string => typeof name === "string")
  );
  const undeclared = Object.fromEntries(
    Object.entries(payload).filter(([key]) => !declared.has(key))
  );

  const settings = (form.settings ?? {}) as { honeypotEnabled?: boolean };
  const verdict = await checkSpam({
    data: undeclared,
    ipAddress: http.ip ?? undefined,
    formSlug: rateLimitKeyFor(form),
    config: {
      honeypot: settings.honeypotEnabled ?? config.spamProtection.honeypot,
      // Counted once: not again when the handler counted it already.
      rateLimit:
        marks?.rateCounted === true
          ? undefined
          : config.spamProtection.rateLimit,
    },
  });
  if (verdict.isSpam) return verdict;
  // A submission the handler already flagged is not checked again: it is
  // spam whatever its token says, and a token is spent once verified.
  if (marks?.keepAsEvidence === true) return undefined;
  return judgeBotCheck({
    settings: normalizeFormSettings(form.settings),
    spam: config.spamProtection,
    // Named in the warning when its check is missing a key: by its slug, or
    // its id where the form in hand carries no slug.
    ...formNamed(form),
    // Handed over by the plugin's own handler, which keeps only the form's
    // fields in the row; read off the payload at every other door.
    tokens: marks?.botTokens ?? botTokensOf(payload),
    ip: http.ip ?? undefined,
    fetch: nextly.fetch,
    warn: (message, context) => nextly.logger.warn?.(message, context),
  });
}

/**
 * Record a payload change this hook derived, since nothing else will.
 *
 * A patch that did not carry a payload but changed one is still an edit of what
 * the visitor sent: moving a submission to another form re-projects its answers
 * onto that form's fields and can drop one it does not declare. The stamp on
 * `beforeUpdate` has already run by then and only marks a patch that arrived
 * with `data`, so without this the stored answers change with nothing in the
 * row saying who changed them.
 */
function stampDerivedEdit(
  row: Record<string, unknown>,
  user: { id?: string } | undefined,
  before: Record<string, unknown>,
  after: Record<string, unknown>
): void {
  if (sameSubmittedPayload(before, after)) return;
  row.editedAt = new Date();
  row.editedBy = user?.id ?? null;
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
async function queueSubmissionNotifications(
  write: SubmissionWrite,
  config: ResolvedFormBuilderConfig,
  nextly: NextlyInstance,
  read: { formsSlug: string; attachments: AttachmentResolver }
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

  // -- Build phase: resolve each enabled notification into an outgoing
  // descriptor (the value the D63 seam transforms).
  const { emails, skipped } = buildNotificationEmails({
    notifications,
    submittedData,
    formName: form.name,
    submissionId: write.id,
    defaultFrom: config.notifications.defaultFrom,
    fields,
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
    // The mediaIds of file fields marked for email attachment, for an email
    // a filter added that names no files of its own.
    fileAttachments: attachmentsFrom(
      fieldsMarkedToAttach(fields),
      submittedData
    ),
    attachments: read.attachments,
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
function resendDeps(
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
    build: (form, submission, notification) =>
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

/**
 * Fetch the parent form document for a submission.
 */
/**
 * Put a real `submissionCount` on every form a read returned.
 *
 * Spam is excluded, because the number answers "how many people submitted", not
 * "how many bots". `afterRead` fires for single reads and for list reads, so
 * both shapes are handled; the counts run concurrently, and form lists are
 * paginated, so this is a bounded fan-out of small indexed queries rather than
 * a serial walk.
 *
 * A read that asked for the schema alone is left alone. A submission write
 * reads its parent form only to check the payload against that form's fields,
 * and counting there is presentation work nobody on that path reads. It also
 * grows with the form's history, so every submission was paying for a count of
 * every submission before it.
 *
 * The flag decides how much work to do and nothing else. Forged, the worst it
 * can produce is a form read whose `submissionCount` is absent, and it cannot
 * come from a request body in any case: the hook context is set by the
 * server-side caller of the service.
 */
export async function injectSubmissionCount(
  context: unknown,
  submissionSlug: string,
  nextly: NextlyInstance
): Promise<void> {
  const hook = context as {
    data?: unknown;
    context?: Record<string, unknown>;
  };
  if (hook.context?.[SCHEMA_ONLY_READ] === true) return;

  const records = Array.isArray(hook.data)
    ? hook.data
    : hook.data
      ? [hook.data]
      : [];
  await Promise.all(
    records.map(async record => {
      const form = record as Record<string, unknown>;
      if (typeof form.id !== "string") return;
      try {
        // Count as system: whoever may read the form may see its submission
        // volume without holding submission read rights.
        form.submissionCount = await nextly.services.collections.count(
          submissionSlug,
          {
            where: {
              form: { equals: form.id },
              status: { not_equals: "spam" },
            },
          },
          { as: "system" }
        );
      } catch {
        // A failed count must never break reading the form itself.
        form.submissionCount = 0;
      }
    })
  );
}

export async function fetchParentForm(
  formsSlug: string,
  formId: string,
  nextly: NextlyInstance
): Promise<Record<string, unknown> | null> {
  try {
    // D35/D56: read the parent form through the secure managed service as
    // system — the afterCreate hook runs without an ambient user. Replaces the
    // legacy `getCollectionsHandler()` + `overrideAccess` runtime path.
    //
    // The slug arrives RESOLVED. Passing `formOverrides.slug` read the declared
    // name, which a host that renames the collection has taken out of the
    // registry, so the lookup found nothing on exactly the installs the rename
    // API supports.
    //
    // NOT on the caller's transaction, and it cannot be here. The plugin facade
    // rebuilds its context from `user` and `overrideAccess` alone, and
    // `CollectionService.findEntryById` forwards only those two to the entry
    // service, so an executor has nowhere to go on this path: passing one
    // looked like transaction awareness and was discarded before the query.
    //
    // The cost is written down rather than hidden. A submission created inside
    // a transaction alongside a form created in that same transaction cannot
    // see it and is refused, and on a pool whose only connection the
    // transaction holds, this read waits for it. Both fail safely. The pattern
    // for fixing it exists in collection-hook-service and
    // collection-access-service, which forward a context's executor for exactly
    // this reason; bringing it here means changing the entry service and the
    // plugin facade with it.
    const form = await nextly.services.collections.findEntryById(
      formsSlug,
      formId,
      { as: "system", context: { ...SCHEMA_ONLY_CONTEXT } }
    );
    return form;
  } catch (err) {
    // A form that is not there is an answer, and the caller decides what a
    // submission naming no form means. Anything else is the read itself
    // failing, and it is rethrown: swallowing a pool timeout or a throwing
    // `afterRead` hook turned a server fault into "this form could not be
    // read", so the writer was told their submission was invalid, with a status
    // that says not to retry.
    if (!NextlyError.isNotFound(err)) throw err;
    nextly.logger.error?.("Form Builder: form not found", {
      formId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
