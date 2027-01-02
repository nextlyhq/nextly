/**
 * Form Builder Plugin
 *
 * Visual form builder with drag-and-drop UI, submission management,
 * email notifications, and spam protection.
 *
 * @module plugin
 * @since 0.1.0
 */

// The plugin definition (`formBuilder`) and its configuration stay here. What
// it runs lives in `./plugin/`, one module per area; this file re-exports what
// it always exported, so every import of it keeps working.

import { createRequire } from "node:module";

import { definePlugin, getCachedNextly } from "@nextlyhq/plugin-sdk";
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
  warnSavedFormCheck,
  warnUncheckedSiteDefault,
} from "./handlers/bot-check";
import { refuseBlankConsentText } from "./handlers/consent-text-check";
import { registerForgettingSends } from "./handlers/forget-sends";
import { registerFormClosing } from "./handlers/form-closing-hold";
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
import { submissionMarks } from "./handlers/prepare-submission";
import { registerResend } from "./handlers/resend";
import {
  RETENTION_SCHEDULE,
  type RetentionDeps,
  retentionJob,
  runRetention,
} from "./handlers/retention";
import { registerSendHistory } from "./handlers/send-history";
import {
  registerFormUploadsRelease,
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
import { injectSubmissionCount } from "./plugin/form-reads";
import type {
  NextlyPlugin,
  NextlyInstance,
  NextlyWithFormBuilderConfig,
} from "./plugin/instance";
import {
  resendDeps,
  queueSubmissionNotifications,
} from "./plugin/notifications";
import {
  prepareSubmissionForWrite,
  keysFitInSave,
} from "./plugin/submission-write";
import { formPlacementsRoutes } from "./routes/form-placements";
import { formUploadRoute } from "./routes/form-upload";
import { publicFormRoutes } from "./routes/public-forms";
import { submissionFilesRoutes } from "./routes/submission-files";
import { submissionSendsRoutes } from "./routes/submission-sends";
import { submissionsExportRoute } from "./routes/submissions-export";
import { visitorWordsRoutes } from "./routes/visitor-words";
import type {
  BeforeEmailFilterContext,
  FormBuilderPluginOptions,
  FormEmailNotification,
  ResolvedFormBuilderConfig,
} from "./types";
import {
  formTemplateReferences,
  type TemplateReference,
} from "./utils/email-template-references";
import { normalizeRedirectRelationships } from "./utils/redirect-target";
import { visitorWordsSingle } from "./utils/saved-visitor-words";
import { siteVisitorWords } from "./utils/visitor-words";
import {
  EDIT_FORM_WORDS,
  EDIT_FORM_WORDS_PERMISSION,
  VISITOR_WORDS_PAGE,
  VISITOR_WORDS_PAGE_HREF,
} from "./visitor-words-contract";

export { getFormBuilderConfig } from "./plugin/instance";

export type { NextlyPlugin } from "./plugin/instance";

export { injectSubmissionCount, fetchParentForm } from "./plugin/form-reads";

export { prepareSubmissionForWrite } from "./plugin/submission-write";

export {
  collectAttachmentInputs,
  parseJsonColumn,
  buildNotificationEmails,
  queueNotificationEmails,
} from "./plugin/notifications";

// Kept so the module's exported names stay the same, though nothing imports it.
// fallow-ignore-next-line unused-type
export type { SkippedNotification } from "./plugin/notifications";

// Read the version from package.json so it can never drift from the published
// package. Node/config-side only (this module is not part of the admin bundle).
const { version: PLUGIN_VERSION } = createRequire(import.meta.url)(
  "../package.json"
) as { version: string };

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

      // The uploads a submission names, claimed in the transaction storing
      // it, and released in the one deleting it. After the closing hold, so
      // the form's row is locked before an upload's.
      registerUploadClaims(nextly, {
        forms: formsSlug,
        submissions: submissionSlug,
        uploads: uploadsSlug,
      });

      // Each notification queued inside the transaction that stores its
      // submission, after the closing hold has let the submission in and its
      // uploads are claimed for it: those files, and no others, go with it.
      const notificationFiles = {
        own: nextly.services.ownCollections,
        filesSlug,
        uploadsSlug,
      };
      nextly.hooks.onInTransaction(submissionSlug, write =>
        queueSubmissionNotifications(write, resolvedConfig, nextly, {
          formsSlug,
          files: notificationFiles,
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

      // A deleted form's uploads that no submission claimed, released after its
      // submissions are deleted with it.
      registerFormUploadsRelease(nextly, {
        forms: formsSlug,
        submissions: submissionSlug,
        uploads: uploadsSlug,
      });
      // The files of released uploads, deleted once that has committed.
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
