/**
 * Every schema operation an existing install meets when it upgrades from the
 * baseline's release (`baseline/meta.json`) to this checkout, each with the
 * reason it is safe. `upgrade-plan.integration.test.ts` fails when the upgrade
 * plans an operation that is not here, or no longer plans one that is.
 *
 * An entry is added in the change that makes the upgrade plan it, by someone
 * who has judged what it does to a site's data, and removed when the baseline
 * is next recorded from a release that already ships it. The operations are
 * written as `operationsBetween` in `catalog.ts` writes them, and the gate's
 * failure prints each new one ready to paste. Where the dialects spell an
 * operation differently, each spelling is an entry of its own.
 */
import { JOB_STUCK_MARK_OPERATIONS } from "./allowlist-jobs";
import type { AllowedOperation } from "./catalog";

/**
 * The form builder's record fields stop being translated (#5104): a
 * submission's spam reason, notes, IP address, user agent, page, editor and
 * title, and the text fields of its sends, resend requests and uploads. Each
 * gets its column on the entity's own table back, filled with the default
 * language's value before any setting it carries is applied; any other
 * language's value is copied to the localization archive; then its column in
 * the translations table is dropped, under the consent in `UPGRADE_CONSENT`.
 * `upgrade-plan.integration.test.ts` checks every seeded value is still kept.
 */
const FORM_RECORD_SHARED =
  "A form builder record field stops being translated: its default-language value moves to the entity's own table and other languages go to the localization archive before its translations column is dropped, with consent. No value is lost.";

/** Why the suggestions table is created. */
const SUGGESTIONS_TABLE =
  "The table suggested translations are kept in (`nextly_translation_suggestions`) is created empty: no release before it kept any.";

/** Why a submission's form column becomes nullable. */
const FORM_ID_NULLABLE =
  "A submission's form column becomes nullable (#5104), so an installation holding a submission without one can upgrade; the form builder refuses a submission without its form when it is written. Dropping NOT NULL keeps every value.";

/**
 * The columns the upgrade removes, each once its values are kept elsewhere:
 * the form builder's record fields (a submission's spam reason, notes, IP
 * address, user agent, page, editor and title; the text fields of its sends,
 * resend requests and uploads) stop being translated, so each field's
 * default-language value moves back to its entity's own table, any other
 * language's value goes to the localization archive, and its column in the
 * translations table is dropped. The gate passes exactly these as
 * `--accept-data-loss`, so a deletion beyond them is refused, and
 * `upgrade-plan.integration.test.ts` checks every value is still kept after.
 * The same on every dialect.
 */
export const UPGRADE_CONSENT: readonly string[] = [
  "dc_form_submissions_locales.spam_reason",
  "dc_form_submissions_locales.notes",
  "dc_form_submissions_locales.ip_address",
  "dc_form_submissions_locales.user_agent",
  "dc_form_submissions_locales.page",
  "dc_form_submissions_locales.edited_by",
  "dc_form_submissions_locales.title",
  "dc_form_submission_sends_locales.send_key",
  "dc_form_submission_sends_locales.notification_name",
  "dc_form_submission_sends_locales.state",
  "dc_form_submission_sends_locales.retired_by",
  "dc_form_submission_sends_locales.requested_by",
  "dc_form_submission_sends_locales.resend",
  "dc_form_uploads_locales.field",
  "dc_form_submission_resends_locales.notification",
  "dc_form_submission_resends_locales.requested_by",
  // The retired header & footer sets' storage (#2869's contract step): the
  // sets' tables, the pages' set columns and the settings' set columns are
  // dropped; a site draws its header and footer from its own choices and the
  // site's defaults from here on (see the changeset's upgrade note).
  "dc_layouts",
  "dc_layouts_locales",
  "dc_pages.layout",
  "dc_pages.no_header_footer",
  "single_page_builder_settings.default_layout",
  "single_page_builder_settings.default_layout_changed_by",
  "single_page_builder_settings.seeded_layout",
];

/** Why the retired header & footer sets' storage goes. */
const SET_STORAGE_DROPPED =
  "The header & footer sets' storage is dropped (the contract step of the sets' retirement, #2869): the sets' tables, a page's set columns and the settings' set columns go, and each site draws its header and footer from its own choices and the site's defaults from here on. Nothing an install keeps lives in them: the carry-over of the releases before moved every set into the pages' own choices and the site's defaults, and the changeset says a site coming from earlier must start once on alpha.91 or alpha.92 first.";

/** Why the table keeping the source text of translations is created. */
const TRANSLATION_SOURCES_KEPT =
  "The source text each translation is made from is kept from the first translation saved after the upgrade. The table is new, so nothing an installation held lives in it.";

/** Why the trash's table is created. */
const TRASH_CREATED =
  "Deleted entries are kept in the trash for 30 days from the first delete after the upgrade. The table is new, so nothing an installation held lives in it, and until it exists deletes stay permanent as before.";

/**
 * Why the attribution columns are added: on the activity and audit logs, the
 * agent that acted for the actor, the door, the credential, the agent session,
 * an approval, a grant, an undo and a deployment; on content events, the
 * agent's name beside the person.
 */
const ATTRIBUTION_COLUMN_ADDED =
  "The activity log, the audit log and content events gain nullable columns saying which agent acted for the actor, through which door, and who approved. Each is new and NULL on every row an installation already holds, so nothing it held changes.";

/**
 * Why the users' avatar index is created: media's Unused view and its count
 * ask, for every item, whether it is someone's avatar. A hash index on
 * PostgreSQL, where `users.image` is unbounded text.
 */
const AVATAR_INDEX_ADDED =
  "An index on users.image backs media's check of whether an item is someone's avatar. Building an index changes no row.";

/** Why the activity log's two agent indexes are created. */
const ATTRIBUTION_INDEX_ADDED =
  "Two indexes on the activity log back reading one agent's or one agent session's rows, newest first. Building an index changes no row.";

/**
 * Why the Activity log read's eight indexes are created: each leads with a
 * column one of its filters reads, then the time it pages by.
 */
const ACTIVITY_LOG_READ_INDEX_ADDED =
  "Eight indexes on the activity and security logs back the Activity log read's filters (who acted and how, one entry, an action, a door, an agent and an agent session), newest first. Building an index changes no row; on PostgreSQL and SQLite writes to the table wait while it builds.";

/** Why the table of command-line sign-ins and agent passes is created. */
const CLI_CREDENTIALS_KEPT =
  "The sign-ins and passes the command line and agents hold are stored from the first one made after the upgrade. The table is new, so nothing an installation held lives in it.";

/** Why the table of the command line's waiting sign-ins is created. */
const CLI_SIGN_IN_REQUESTS_KEPT =
  "The command line's sign-ins waiting to be approved are stored from the first one started after the upgrade, for ten minutes each. The table is new, so nothing an installation held lives in it.";

/**
 * Why a form's settings group gains its column in the forms' translations
 * table: a group keeps one structure in every language and its text per
 * language, so on a translated collection the text inside a group is kept per
 * language beside the structure on the entity's own table.
 */
const GROUP_TEXT_PER_LANGUAGE =
  "A translated collection's group keeps its text per language: the forms' settings group gains a nullable column in the translations table beside the value the entity's own table keeps. Adding a nullable column changes no row, and the gate's value check finds every value the install held still kept.";

/**
 * Why the Inbox's columns are added to the notices table: which tab a notice
 * is in and whether it marks the Inbox button, when an alert was fixed, when a
 * person filed a notice away, what similar notices are grouped by, and when a
 * notice was last written. `nextly migrate` then fills the new columns of the
 * rows an installation already holds, once.
 */
const INBOX_COLUMN_ADDED =
  "The notices table gains the Inbox's columns: its tab, whether it is critical, when it was fixed, when it was filed away, its group and when it was last written. Each is nullable or has a default, so no row an installation holds is lost or rewritten by the column; migrate then fills the new columns of existing notices once.";

/** Why the notices table's two Inbox indexes are created. */
const INBOX_INDEX_ADDED =
  "Two indexes on the notices table back reading one person's open alerts and one tab of their Inbox, newest first. Building an index changes no row; the table's existing indexes stay.";

/** Why the version history's imported-run column is safe. */
const IMPORT_RUN =
  "A version a restore or import records for an entry names the run that recorded it. The column is new and nullable with no default, so every existing version reads as recorded by no run and keeps every value it had.";

/**
 * Why the jobs table gains a person's marks: a running job's cancel mark and
 * the list of who retried or cancelled it.
 */
const JOB_PERSON_MARKS_ADDED =
  "The jobs table gains three nullable columns: when a person cancelled a running job, who retried or cancelled a job and when, and the dedupe key a failed job released, which a retry gives back. Each is new and NULL on every job an installation already holds, so nothing it held changes.";

/**
 * Why the form builder's private files table is created, and its uploads
 * gain a file column (#5553): a visitor's file is kept as a private file of
 * the plugin's own collection rather than a media library item.
 */
const FORM_FILES_KEPT =
  "Visitors' files are kept as private files of the form builder's own collection from the first upload after the upgrade. The table is new, so nothing an installation held lives in it.";

/** Why an upload record gains the private file it names. */
const FORM_UPLOAD_FILE_ADDED =
  "An upload record gains a nullable column naming its private file. It is new and NULL on every upload an installation already holds, which keep naming their media item, so nothing it held changes.";

/** Why an upload record's media column becomes nullable. */
const FORM_UPLOAD_MEDIA_NULLABLE =
  "An upload record names either its media item (an upload from before files were private) or its private file, so its media column becomes nullable. Dropping NOT NULL keeps every value.";

/** Why an upload record's file and submission are unique together. */
const FORM_UPLOAD_FILE_INDEX_ADDED =
  "A unique index on an upload's file and submission keeps a submission holding a file once, as the media pair's index already does. Every upload an installation holds has no file, and a unique index allows any number of empty values, so building it refuses no row and changes none.";

/** Why the Page Builder's record of where forms are placed is created (#5571). */
const FORM_USAGE_KEPT =
  "The Page Builder records which pages, templates and layouts each form is placed on, so a form can show where it is used; the record fills as documents are next saved. The table is new, so nothing an installation held lives in it.";

/** Why the Single holding the words visitors see on forms is created (#5595). */
const FORM_VISITOR_WORDS_KEPT =
  "The words visitors see on forms (their buttons and messages), edited per language, are kept in a hidden Single from the first edit after the upgrade; until then forms show today's words. The table is new, so nothing an installation held lives in it.";

/** Why each person's choices of how notices reach them get a table (#5619). */
const NOTICE_SETTINGS_KEPT =
  "Each person can choose how each kind of notice reaches them, in the app and by email, and a row is kept only where they changed a kind's default. The table is new, so nothing an installation held lives in it, and everyone follows each kind's default until they change it.";

/** Why long data work gets a table of runs (#5598). */
const DATA_RUNS_KEPT =
  "Long data work (a backup, an import, a restore) is recorded as a run that shows its progress and can be cancelled and picked up again, one row per run. The table is new, so nothing an installation held lives in it, and it stays empty until the first run starts.";

/** Why what a data run's writes hold back until it ends gets a table. */
/**
 * Why the templates table gains `alternate_of` and the template picks table
 * is created: a collection may have named alternate templates beside its
 * default, and an entry may pick one.
 */
const TEMPLATE_ALTERNATES =
  "A Page Builder template names the collection it is an alternate of in a new nullable column; every existing template names its collection as before and stays its default, so the column is empty on every existing row and nothing is rewritten. Indexed, so a collection's alternates are one query.";
const TEMPLATE_PICKS_KEPT =
  "Which alternate template each entry picked is kept in a new table, one row per entry that picked one. The table is new, so nothing an installation held lives in it: every existing entry has no row and is drawn with its collection's default, as before.";

const HELD_WRITES_KEPT =
  "While a data run writes entries it sends no webhook, in-process event or cache expiry per entry: each write leaves a row here instead, and when the run ends one event and one cache expiry are sent and its rows removed. The table is new, so nothing an installation held lives in it, and it stays empty until a run writes.";

/** Why the runs held for a person's approval get a table. */
const APPROVAL_REQUESTS_KEPT =
  "A run held for a person's approval on the approval page is recorded as a request, one row per request, with what it would run until it ends and what it ended with. The table is new, so nothing an installation held lives in it, and it stays empty until a run is held.";

/** Why the cache tags a revalidate profile marks stale get a table. */
const CACHE_TAG_STALE_MARKS_KEPT =
  'A cache tag marked stale by a revalidate profile such as "max" is recorded here, one row per tag, so every instance serves its cached entries stale while they refresh. The table is new, so nothing an installation held lives in it, and it stays empty until a site calls revalidateTag with such a profile.';

/**
 * Why the webhooks table gains its failure-run and switch-off columns: how
 * many deliveries in a row failed for good and since when, and when and why
 * the site disabled the endpoint, and when a person enabled it again.
 */
const WEBHOOK_SWITCH_OFF_COLUMN_ADDED =
  "The webhooks table gains nullable columns keeping an endpoint's run of failed deliveries and the record of the site disabling it. Each is new and NULL on every row an installation holds, which reads as no failures and never disabled, so nothing it held changes.";

/**
 * Why the collection and Single registries gain the review workflow a Schema Builder entity names:
 * the slug its definition file records, which start-up judges.
 */
const BUILDER_WORKFLOW_COLUMN_ADDED =
  "The collection and Single registries gain a nullable column for the review workflow a collection or Single made in the Schema Builder names. It is new and NULL on every row an installation holds, which reads as no workflow, so no collection or Single gets one on upgrade and nothing it held changes.";

/** Why a review state's workflow column is added. */
const REVIEW_STATE_WORKFLOW_ADDED =
  "A part's review state gains a nullable column for the slug of the workflow it was written under. It is new and NULL on every row an installation holds, which reads as the workflow its collection or Single has now, so the upgrade withdraws no approval and nothing a state held changes.";

/** Why a media record's fingerprint column is added. */
const MEDIA_FINGERPRINT_ADDED =
  "A media record gains the SHA-256 of its stored file. The column is new and nullable, so every existing record keeps every value it had and reads as having no fingerprint until the background job fills it.";

/** Why the index on a media record's fingerprint is created. */
const MEDIA_FINGERPRINT_INDEXED =
  "Finds the records of one stored file by its fingerprint. Not unique, since two records may share one file, so it refuses no existing row; an index changes no stored value.";

/** Why an invite gains the person who sent it. */
const INVITE_SENDER_ADDED =
  "An invite gains the id of the person who sent it, so they can be told when it is accepted. The column is new and nullable, so every invite an installation holds keeps every value it had and reads as sent by nobody, which tells nobody when it is accepted.";

/** Why a media record gains its admin thumbnails and main color. */
const MEDIA_ADMIN_THUMBNAILS_ADDED =
  "A media record gains the URLs of its two admin-only thumbnails and the picture's main color, made at upload and on Replace. Each column is new and nullable, so every record an installation holds keeps every value it had and reads as having none, and the library keeps loading its 480 px thumbnail for it.";

/** Why the webhooks table gains each address's prefix. */
const WEBHOOK_URL_PREFIX_ADDED =
  "The webhooks table gains a nullable column for the start of each endpoint's address (scheme, host and at most its path's first word), which screens, alerts and logs name it by now that the address itself is stored sealed. It is new, and the same `nextly migrate` fills it and seals each stored address with NEXTLY_SECRET, which opens back to the address it held, so no address is lost.";

/** Why an API key gains the mark that it is an agent's key. */
const API_KEY_AGENT_MARK_ADDED =
  "The API keys table gains each key's mark that an admin made it for an agent, a flag that is not null and defaults to off. Adding it gives every key an installation holds the value off and changes no value it had, so every existing key keeps working exactly as before until an admin marks it.";

/** Why the webhooks table gains each endpoint's staging switch. */
const WEBHOOK_STAGING_SWITCH_ADDED =
  "The webhooks table gains each endpoint's “Send from this staging site” switch, a flag that is not null and defaults to off. Adding it gives every endpoint an installation holds the value off and changes no value it had; a production site sends as it did, and a staging site sends a webhook only once a person switches it on there.";

/**
 * Why a page gains its own header and footer (#5853): a component named for
 * each part, and a switch for none, each chosen apart from the other.
 */
const PAGE_PARTS_ADDED =
  "A page gains its own header and footer: for each, a nullable column naming a component and a nullable switch for none. Each is new and NULL on every page an installation holds, which reads as following the site's header and footer as before, so nothing it held changes.";

/** Why the Page Builder settings gain the site's own default header and footer (#5853). */
const SITE_PARTS_ADDED =
  "The Page Builder settings gain the site's default header and footer: for each, a nullable column naming a component and a nullable switch for none. Each is new and NULL on the settings an installation holds, which reads as not chosen yet, so pages keep drawing what the default set draws and nothing it held changes.";

/** Why the header and footer columns are indexed (#5853). */
const PAGE_PARTS_INDEXED =
  "Finds the pages, or the settings, that name a header or footer component, as every relationship column is indexed. Not unique, so it refuses no row; an index changes no stored value.";

/**
 * Why a required field of a collection with Draft/Published becomes nullable
 * (#5919): a draft may be saved with it empty, and publishing still refuses it.
 */
const DRAFT_REQUIRED_NULLABLE =
  "In a collection with Draft/Published, a draft may be saved with a required field empty (#5919), so that field's column becomes nullable; publishing still refuses the entry until it is filled. Stored rows are not touched, and dropping NOT NULL keeps every value.";

/**
 * Why a slug column on MySQL moves to `utf8mb4_0900_bin` (#5914): an address
 * compares exactly, as PostgreSQL and SQLite compare text, so two addresses
 * that differ only by case, accent marks or a trailing space are two
 * addresses. The collation is the server's exact NO PAD one; the gate's
 * MySQL 8 answers `utf8mb4_0900_bin`.
 */
const SLUG_EXACT_COLLATION =
  "A slug column on MySQL moves from the table's default collation to utf8mb4_0900_bin, in the same character set, so addresses compare exactly. A collation says only how values compare: no stored value is converted or changed, and a binary NO PAD collation makes no two stored addresses equal that were not before, trailing spaces included.";

/** Why a slug column of a collection with Draft/Published moves to `utf8mb4_0900_bin` and becomes nullable. */
const SLUG_EXACT_COLLATION_AND_DRAFT_REQUIRED_NULLABLE =
  "The slug of a collection with Draft/Published moves to utf8mb4_0900_bin so addresses compare exactly (#5914), and becomes nullable so a draft may be saved without one (#5919). Neither converts or changes a stored value: the character set stays utf8mb4, and dropping NOT NULL keeps every value.";

/**
 * Why the site style gains the design changes waiting for "Publish design
 * changes", added by the waiting design changes work.
 */
const DESIGN_CHANGES_KEPT =
  'The site style gains a nullable column holding the design changes waiting for "Publish design changes". It is new and NULL on the site style an installation holds, which reads as no changes waiting, so the published design and every value it held stay as they were.';

/**
 * Why the table of the entries and Singles each person opened last is created
 * (#6199): the content panel and the command palette list them back.
 */
const RECENT_ITEMS_TABLE =
  "The table the entries and Singles each person opened last are kept in (`nextly_recent_items`) is created empty: no release before it kept any, so the content panel and the command palette list nothing until a person opens something after the upgrade.";

export const ALLOWED_OPERATIONS: readonly AllowedOperation[] = [
  ...JOB_STUCK_MARK_OPERATIONS,
  {
    operation: "add column api_keys.for_agent: boolean not null default false",
    dialects: ["postgresql"],
    reason: API_KEY_AGENT_MARK_ADDED,
  },
  {
    operation: "add column api_keys.for_agent: tinyint(1) not null default 0",
    dialects: ["mysql"],
    reason: API_KEY_AGENT_MARK_ADDED,
  },
  {
    operation: "add column api_keys.for_agent: integer not null default false",
    dialects: ["sqlite"],
    reason: API_KEY_AGENT_MARK_ADDED,
  },
  {
    operation: "create table nextly_trash",
    reason: TRASH_CREATED,
  },
  {
    operation:
      "add column nextly_webhooks.send_from_staging: boolean not null default false",
    dialects: ["postgresql"],
    reason: WEBHOOK_STAGING_SWITCH_ADDED,
  },
  {
    operation:
      "add column nextly_webhooks.send_from_staging: tinyint(1) not null default 0",
    dialects: ["mysql"],
    reason: WEBHOOK_STAGING_SWITCH_ADDED,
  },
  {
    operation:
      "add column nextly_webhooks.send_from_staging: integer not null default false",
    dialects: ["sqlite"],
    reason: WEBHOOK_STAGING_SWITCH_ADDED,
  },
  {
    operation:
      "add column nextly_webhooks.url_prefix: character varying(300) null",
    dialects: ["postgresql"],
    reason: WEBHOOK_URL_PREFIX_ADDED,
  },
  {
    operation:
      "add column nextly_webhooks.url_prefix: varchar(300) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: WEBHOOK_URL_PREFIX_ADDED,
  },
  {
    operation: "add column nextly_webhooks.url_prefix: text null",
    dialects: ["sqlite"],
    reason: WEBHOOK_URL_PREFIX_ADDED,
  },
  ...["dynamic_collections", "dynamic_singles"].flatMap(table => [
    {
      operation: `add column ${table}.workflow: text null`,
      dialects: ["postgresql", "sqlite"] as const,
      reason: BUILDER_WORKFLOW_COLUMN_ADDED,
    },
    {
      operation: `add column ${table}.workflow: varchar(100) null collate utf8mb4_0900_ai_ci`,
      dialects: ["mysql"] as const,
      reason: BUILDER_WORKFLOW_COLUMN_ADDED,
    },
  ]),
  {
    operation: "add column nextly_review_states.workflow: text null",
    dialects: ["postgresql", "sqlite"],
    reason: REVIEW_STATE_WORKFLOW_ADDED,
  },
  {
    operation:
      "add column nextly_review_states.workflow: varchar(100) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: REVIEW_STATE_WORKFLOW_ADDED,
  },
  {
    operation: "add column media.thumbnail_96_url: text null",
    dialects: ["postgresql", "sqlite"],
    reason: MEDIA_ADMIN_THUMBNAILS_ADDED,
  },
  {
    operation:
      "add column media.thumbnail_96_url: text null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: MEDIA_ADMIN_THUMBNAILS_ADDED,
  },
  {
    operation: "add column media.thumbnail_320_url: text null",
    dialects: ["postgresql", "sqlite"],
    reason: MEDIA_ADMIN_THUMBNAILS_ADDED,
  },
  {
    operation:
      "add column media.thumbnail_320_url: text null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: MEDIA_ADMIN_THUMBNAILS_ADDED,
  },
  {
    operation: "add column media.main_color: text null",
    dialects: ["postgresql", "sqlite"],
    reason: MEDIA_ADMIN_THUMBNAILS_ADDED,
  },
  {
    operation:
      "add column media.main_color: varchar(7) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: MEDIA_ADMIN_THUMBNAILS_ADDED,
  },
  {
    operation: "add column user_invite_tokens.invited_by: text null",
    dialects: ["postgresql", "sqlite"],
    reason: INVITE_SENDER_ADDED,
  },
  {
    operation:
      "add column user_invite_tokens.invited_by: varchar(191) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: INVITE_SENDER_ADDED,
  },
  {
    operation: "add column media.sha256: text null",
    dialects: ["sqlite"],
    reason: MEDIA_FINGERPRINT_ADDED,
  },
  {
    operation: "add column media.sha256: character varying(64) null",
    dialects: ["postgresql"],
    reason: MEDIA_FINGERPRINT_ADDED,
  },
  {
    operation:
      "add column media.sha256: varchar(64) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: MEDIA_FINGERPRINT_ADDED,
  },
  {
    operation: "create index media.media_sha256_idx: (sha256)",
    dialects: ["sqlite"],
    reason: MEDIA_FINGERPRINT_INDEXED,
  },
  {
    operation: "create index media.media_sha256_idx: USING btree (sha256)",
    dialects: ["postgresql"],
    reason: MEDIA_FINGERPRINT_INDEXED,
  },
  {
    operation: "create index media.media_sha256_idx: btree (sha256)",
    dialects: ["mysql"],
    reason: MEDIA_FINGERPRINT_INDEXED,
  },
  {
    operation:
      "add column nextly_jobs.cancel_requested_at: timestamp with time zone null",
    dialects: ["postgresql"],
    reason: JOB_PERSON_MARKS_ADDED,
  },
  {
    operation: "add column nextly_jobs.cancel_requested_at: datetime(3) null",
    dialects: ["mysql"],
    reason: JOB_PERSON_MARKS_ADDED,
  },
  {
    operation: "add column nextly_jobs.cancel_requested_at: integer null",
    dialects: ["sqlite"],
    reason: JOB_PERSON_MARKS_ADDED,
  },
  {
    operation: "add column nextly_jobs.person_actions: text null",
    dialects: ["postgresql", "sqlite"],
    reason: JOB_PERSON_MARKS_ADDED,
  },
  {
    operation: "add column nextly_jobs.released_dedupe_key: text null",
    dialects: ["postgresql", "sqlite"],
    reason: JOB_PERSON_MARKS_ADDED,
  },
  {
    operation:
      "add column nextly_jobs.released_dedupe_key: varchar(191) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: JOB_PERSON_MARKS_ADDED,
  },
  {
    operation:
      "add column nextly_jobs.person_actions: text null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: JOB_PERSON_MARKS_ADDED,
  },
  {
    operation: "add column nextly_webhooks.failure_count: integer null",
    dialects: ["postgresql", "sqlite"],
    reason: WEBHOOK_SWITCH_OFF_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_webhooks.failure_count: int null",
    dialects: ["mysql"],
    reason: WEBHOOK_SWITCH_OFF_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_webhooks.switched_off_reason: text null",
    dialects: ["postgresql", "sqlite"],
    reason: WEBHOOK_SWITCH_OFF_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_webhooks.switched_off_reason: text null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: WEBHOOK_SWITCH_OFF_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_webhooks.failing_since: timestamp without time zone null",
    dialects: ["postgresql"],
    reason: WEBHOOK_SWITCH_OFF_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_webhooks.failing_since: datetime null",
    dialects: ["mysql"],
    reason: WEBHOOK_SWITCH_OFF_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_webhooks.failing_since: integer null",
    dialects: ["sqlite"],
    reason: WEBHOOK_SWITCH_OFF_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_webhooks.switched_off_at: timestamp without time zone null",
    dialects: ["postgresql"],
    reason: WEBHOOK_SWITCH_OFF_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_webhooks.switched_off_at: datetime null",
    dialects: ["mysql"],
    reason: WEBHOOK_SWITCH_OFF_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_webhooks.switched_off_at: integer null",
    dialects: ["sqlite"],
    reason: WEBHOOK_SWITCH_OFF_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_webhooks.switched_off_until: timestamp without time zone null",
    dialects: ["postgresql"],
    reason: WEBHOOK_SWITCH_OFF_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_webhooks.switched_off_until: datetime null",
    dialects: ["mysql"],
    reason: WEBHOOK_SWITCH_OFF_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_webhooks.switched_off_until: integer null",
    dialects: ["sqlite"],
    reason: WEBHOOK_SWITCH_OFF_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_versions.import_run_id: text null",
    dialects: ["sqlite"],
    reason: IMPORT_RUN,
  },
  {
    operation: "add column nextly_versions.import_run_id: text null",
    dialects: ["postgresql"],
    reason: IMPORT_RUN,
  },
  {
    operation:
      "add column nextly_versions.import_run_id: varchar(191) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: IMPORT_RUN,
  },
  {
    operation: "add column dc_forms_locales.settings: jsonb null",
    dialects: ["postgresql"],
    reason: GROUP_TEXT_PER_LANGUAGE,
  },
  {
    operation: "add column dc_forms_locales.settings: json null",
    dialects: ["mysql"],
    reason: GROUP_TEXT_PER_LANGUAGE,
  },
  {
    operation: "add column dc_forms_locales.settings: text null",
    dialects: ["sqlite"],
    reason: GROUP_TEXT_PER_LANGUAGE,
  },
  {
    operation: "create table nextly_cli_credentials",
    reason: CLI_CREDENTIALS_KEPT,
  },
  {
    operation: "create table nextly_cli_sign_in_requests",
    reason: CLI_SIGN_IN_REQUESTS_KEPT,
  },
  {
    operation: "create table nextly_translation_sources",
    reason: TRANSLATION_SOURCES_KEPT,
  },
  {
    operation:
      "add column dc_form_submission_resends.notification: text not null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_submission_resends.requested_by: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submission_sends.notification_name: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_submission_sends.requested_by: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_submission_sends.resend: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_submission_sends.retired_by: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_submission_sends.send_key: text not null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_submission_sends.state: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_submissions.edited_by: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_submissions.ip_address: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_submissions.notes: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_submissions.page: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_submissions.spam_reason: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_submissions.title: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_submissions.user_agent: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "add column dc_form_uploads.field: text not null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "change column dc_form_submissions.form: text not null -> text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_ID_NULLABLE,
  },
  {
    operation: "drop column dc_form_submission_resends_locales.notification",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submission_resends_locales.requested_by",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submission_sends_locales.notification_name",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submission_sends_locales.requested_by",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submission_sends_locales.resend",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submission_sends_locales.retired_by",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submission_sends_locales.send_key",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submission_sends_locales.state",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submissions_locales.edited_by",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submissions_locales.ip_address",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submissions_locales.notes",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submissions_locales.page",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submissions_locales.spam_reason",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submissions_locales.title",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_submissions_locales.user_agent",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation: "drop column dc_form_uploads_locales.field",
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submission_resends.notification: varchar(255) not null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submission_resends.requested_by: varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submission_sends.notification_name: varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submission_sends.requested_by: varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submission_sends.resend: varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submission_sends.retired_by: varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submission_sends.send_key: varchar(255) not null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submission_sends.state: varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submissions.edited_by: varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submissions.ip_address: varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submissions.notes: text null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submissions.page: text null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submissions.spam_reason: varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submissions.title: varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_submissions.user_agent: varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "add column dc_form_uploads.field: varchar(255) not null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_RECORD_SHARED,
  },
  {
    operation:
      "change column dc_form_submissions.form: varchar(36) not null collate utf8mb4_0900_ai_ci -> varchar(36) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_ID_NULLABLE,
  },
  {
    operation: "create table nextly_translation_suggestions",
    reason: SUGGESTIONS_TABLE,
  },
  {
    operation: "add column activity_log.agent_name: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column activity_log.agent_session_id: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column activity_log.approval_request_id: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column activity_log.approved_by_user_id: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column activity_log.approved_via: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column activity_log.credential_id: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column activity_log.deployment_commit: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column activity_log.deployment_host: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column activity_log.door: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column activity_log.grant_id: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column activity_log.undoes_session_id: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.agent_name: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.agent_session_id: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.approval_request_id: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.approved_by_user_id: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.approved_via: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.credential_id: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.deployment_commit: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.deployment_host: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.door: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.grant_id: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.undoes_session_id: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_content_events.actor_agent_name: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_agent_name: (agent_name, created_at)",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_agent_session: (agent_session_id, created_at)",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_INDEX_ADDED,
  },
  {
    operation: "create index users.users_image_idx: (image)",
    dialects: ["sqlite"],
    reason: AVATAR_INDEX_ADDED,
  },
  {
    operation:
      "add column activity_log.agent_name: character varying(191) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.agent_session_id: character varying(64) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.approval_request_id: character varying(64) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.approved_by_user_id: character varying(64) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.approved_via: character varying(16) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.credential_id: character varying(64) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.deployment_commit: character varying(40) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.deployment_host: character varying(191) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column activity_log.door: character varying(16) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column activity_log.grant_id: character varying(64) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.undoes_session_id: character varying(64) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.agent_name: character varying(191) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.agent_session_id: character varying(64) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.approval_request_id: character varying(64) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.approved_by_user_id: character varying(64) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.approved_via: character varying(16) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.credential_id: character varying(64) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.deployment_commit: character varying(40) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.deployment_host: character varying(191) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.door: character varying(16) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.grant_id: character varying(64) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.undoes_session_id: character varying(64) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_content_events.actor_agent_name: character varying(191) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_agent_name: USING btree (agent_name, created_at)",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_agent_session: USING btree (agent_session_id, created_at)",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_INDEX_ADDED,
  },
  {
    operation: "create index users.users_image_idx: USING hash (image)",
    dialects: ["postgresql"],
    reason: AVATAR_INDEX_ADDED,
  },
  {
    operation:
      "add column activity_log.agent_name: varchar(191) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.agent_session_id: varchar(64) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.approval_request_id: varchar(64) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.approved_by_user_id: varchar(64) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.approved_via: varchar(16) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.credential_id: varchar(64) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.deployment_commit: varchar(40) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.deployment_host: varchar(191) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.door: varchar(16) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.grant_id: varchar(64) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.undoes_session_id: varchar(64) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.agent_name: varchar(191) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.agent_session_id: varchar(64) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.approval_request_id: varchar(64) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.approved_by_user_id: varchar(64) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.approved_via: varchar(16) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.credential_id: varchar(64) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.deployment_commit: varchar(40) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.deployment_host: varchar(191) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.door: varchar(16) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.grant_id: varchar(64) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.undoes_session_id: varchar(64) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_content_events.actor_agent_name: varchar(191) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_agent_name: btree (agent_name, created_at)",
    dialects: ["mysql"],
    reason: ATTRIBUTION_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_agent_session: btree (agent_session_id, created_at)",
    dialects: ["mysql"],
    reason: ATTRIBUTION_INDEX_ADDED,
  },
  {
    operation: "create index users.users_image_idx: btree (image)",
    dialects: ["mysql"],
    reason: AVATAR_INDEX_ADDED,
  },
  {
    operation: "add column activity_log.approval_decision: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation: "add column audit_log.approval_decision: text null",
    dialects: ["sqlite"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.approval_decision: character varying(16) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.approval_decision: character varying(16) null",
    dialects: ["postgresql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column activity_log.approval_decision: varchar(16) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column audit_log.approval_decision: varchar(16) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: ATTRIBUTION_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_notices.critical: boolean not null default false",
    dialects: ["postgresql"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_notices.done_at: timestamp with time zone null",
    dialects: ["postgresql"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_notices.group_key: text null",
    dialects: ["postgresql", "sqlite"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_notices.intent: text not null default 'activity'::text",
    dialects: ["postgresql"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_notices.resolved_at: timestamp with time zone null",
    dialects: ["postgresql"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_notices.updated_at: timestamp with time zone null",
    dialects: ["postgresql"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation:
      "create index nextly_notices.nextly_notices_open_idx: USING btree (user_id, intent, resolved_at)",
    dialects: ["postgresql"],
    reason: INBOX_INDEX_ADDED,
  },
  {
    operation:
      "create index nextly_notices.nextly_notices_tab_idx: USING btree (user_id, intent, done_at, updated_at, id)",
    dialects: ["postgresql"],
    reason: INBOX_INDEX_ADDED,
  },
  {
    operation:
      "add column nextly_notices.critical: tinyint(1) not null default 0",
    dialects: ["mysql"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_notices.done_at: datetime(3) null",
    dialects: ["mysql"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_notices.group_key: varchar(191) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_notices.intent: varchar(16) not null default activity collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_notices.resolved_at: datetime(3) null",
    dialects: ["mysql"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_notices.updated_at: datetime(3) null",
    dialects: ["mysql"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation:
      "create index nextly_notices.nextly_notices_open_idx: btree (user_id, intent, resolved_at)",
    dialects: ["mysql"],
    reason: INBOX_INDEX_ADDED,
  },
  {
    operation:
      "create index nextly_notices.nextly_notices_tab_idx: btree (user_id, intent, done_at, updated_at, id)",
    dialects: ["mysql"],
    reason: INBOX_INDEX_ADDED,
  },
  {
    operation:
      "add column nextly_notices.critical: integer not null default false",
    dialects: ["sqlite"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_notices.done_at: integer null",
    dialects: ["sqlite"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation:
      "add column nextly_notices.intent: text not null default 'activity'",
    dialects: ["sqlite"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_notices.resolved_at: integer null",
    dialects: ["sqlite"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation: "add column nextly_notices.updated_at: integer null",
    dialects: ["sqlite"],
    reason: INBOX_COLUMN_ADDED,
  },
  {
    operation:
      "create index nextly_notices.nextly_notices_open_idx: (user_id, intent, resolved_at)",
    dialects: ["sqlite"],
    reason: INBOX_INDEX_ADDED,
  },
  {
    operation:
      "create index nextly_notices.nextly_notices_tab_idx: (user_id, intent, done_at, updated_at, id)",
    dialects: ["sqlite"],
    reason: INBOX_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_action: USING btree (action, created_at)",
    dialects: ["postgresql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_actor_type: USING btree (actor_type, created_at)",
    dialects: ["postgresql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_door: USING btree (door, created_at)",
    dialects: ["postgresql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_entry: USING btree (entry_id, created_at)",
    dialects: ["postgresql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index audit_log.idx_audit_log_actor_kind: USING btree (actor_kind, created_at)",
    dialects: ["postgresql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index audit_log.idx_audit_log_agent_name: USING btree (agent_name, created_at)",
    dialects: ["postgresql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index audit_log.idx_audit_log_agent_session: USING btree (agent_session_id, created_at)",
    dialects: ["postgresql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index audit_log.idx_audit_log_door: USING btree (door, created_at)",
    dialects: ["postgresql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_action: btree (action, created_at)",
    dialects: ["mysql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_actor_type: btree (actor_type, created_at)",
    dialects: ["mysql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_door: btree (door, created_at)",
    dialects: ["mysql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_entry: btree (entry_id, created_at)",
    dialects: ["mysql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index audit_log.idx_audit_log_actor_kind: btree (actor_kind, created_at)",
    dialects: ["mysql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index audit_log.idx_audit_log_agent_name: btree (agent_name, created_at)",
    dialects: ["mysql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index audit_log.idx_audit_log_agent_session: btree (agent_session_id, created_at)",
    dialects: ["mysql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index audit_log.idx_audit_log_door: btree (door, created_at)",
    dialects: ["mysql"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_action: (action, created_at)",
    dialects: ["sqlite"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_actor_type: (actor_type, created_at)",
    dialects: ["sqlite"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_door: (door, created_at)",
    dialects: ["sqlite"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index activity_log.idx_activity_log_entry: (entry_id, created_at)",
    dialects: ["sqlite"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index audit_log.idx_audit_log_actor_kind: (actor_kind, created_at)",
    dialects: ["sqlite"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index audit_log.idx_audit_log_agent_name: (agent_name, created_at)",
    dialects: ["sqlite"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation:
      "create index audit_log.idx_audit_log_agent_session: (agent_session_id, created_at)",
    dialects: ["sqlite"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation: "create index audit_log.idx_audit_log_door: (door, created_at)",
    dialects: ["sqlite"],
    reason: ACTIVITY_LOG_READ_INDEX_ADDED,
  },
  {
    operation: "create table dc_form_files",
    reason: FORM_FILES_KEPT,
  },
  {
    operation: "add column dc_form_uploads.file: text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_UPLOAD_FILE_ADDED,
  },
  {
    operation:
      "add column dc_form_uploads.file: varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_UPLOAD_FILE_ADDED,
  },
  {
    operation:
      "change column dc_form_uploads.media: text not null -> text null",
    dialects: ["postgresql", "sqlite"],
    reason: FORM_UPLOAD_MEDIA_NULLABLE,
  },
  {
    operation:
      "change column dc_form_uploads.media: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: FORM_UPLOAD_MEDIA_NULLABLE,
  },
  {
    operation:
      "create index dc_form_uploads.uq_dc_form_uploads_file_submission_1x5jrlp: unique USING btree (file, submission)",
    dialects: ["postgresql"],
    reason: FORM_UPLOAD_FILE_INDEX_ADDED,
  },
  {
    operation:
      "create index dc_form_uploads.uq_dc_form_uploads_file_submission_1x5jrlp: unique btree (file, submission)",
    dialects: ["mysql"],
    reason: FORM_UPLOAD_FILE_INDEX_ADDED,
  },
  {
    operation:
      "create index dc_form_uploads.uq_dc_form_uploads_file_submission_1x5jrlp: unique (file, submission)",
    dialects: ["sqlite"],
    reason: FORM_UPLOAD_FILE_INDEX_ADDED,
  },
  {
    operation: "create table page_builder__form_usage",
    reason: FORM_USAGE_KEPT,
  },
  {
    operation: "create table single_form_visitor_words",
    reason: FORM_VISITOR_WORDS_KEPT,
  },
  {
    operation: "create table nextly_notice_settings",
    reason: NOTICE_SETTINGS_KEPT,
  },
  {
    operation: "create table nextly_data_runs",
    reason: DATA_RUNS_KEPT,
  },
  {
    operation: "create table nextly_held_writes",
    reason: HELD_WRITES_KEPT,
  },
  {
    operation: "create table nextly_approval_requests",
    reason: APPROVAL_REQUESTS_KEPT,
  },
  {
    operation: "add column dc_templates.alternate_of: text null",
    dialects: ["postgresql", "sqlite"],
    reason: TEMPLATE_ALTERNATES,
  },
  {
    operation:
      "create index dc_templates.idx_dc_templates_alternate_of: USING btree (alternate_of)",
    dialects: ["postgresql"],
    reason: TEMPLATE_ALTERNATES,
  },
  {
    operation:
      "create index dc_templates.idx_dc_templates_alternate_of: (alternate_of)",
    dialects: ["sqlite"],
    reason: TEMPLATE_ALTERNATES,
  },
  {
    operation: "create table dc_template_picks",
    reason: TEMPLATE_PICKS_KEPT,
  },
  {
    operation:
      "add column dc_templates.alternate_of: varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: TEMPLATE_ALTERNATES,
  },
  {
    operation:
      "create index dc_templates.idx_dc_templates_alternate_of: btree (alternate_of)",
    dialects: ["mysql"],
    reason: TEMPLATE_ALTERNATES,
  },
  {
    operation: "add column dc_pages.header: text null",
    dialects: ["postgresql", "sqlite"],
    reason: PAGE_PARTS_ADDED,
  },
  {
    operation: "add column dc_pages.footer: text null",
    dialects: ["postgresql", "sqlite"],
    reason: PAGE_PARTS_ADDED,
  },
  {
    operation: "add column dc_pages.no_header: boolean null",
    dialects: ["postgresql"],
    reason: PAGE_PARTS_ADDED,
  },
  {
    operation: "add column dc_pages.no_header: integer null",
    dialects: ["sqlite"],
    reason: PAGE_PARTS_ADDED,
  },
  {
    operation: "add column dc_pages.no_footer: boolean null",
    dialects: ["postgresql"],
    reason: PAGE_PARTS_ADDED,
  },
  {
    operation: "add column dc_pages.no_footer: integer null",
    dialects: ["sqlite"],
    reason: PAGE_PARTS_ADDED,
  },
  {
    operation:
      "add column single_page_builder_settings.default_header: text null",
    dialects: ["postgresql", "sqlite"],
    reason: SITE_PARTS_ADDED,
  },
  {
    operation:
      "add column single_page_builder_settings.default_footer: text null",
    dialects: ["postgresql", "sqlite"],
    reason: SITE_PARTS_ADDED,
  },
  {
    operation:
      "add column single_page_builder_settings.no_default_header: boolean null",
    dialects: ["postgresql"],
    reason: SITE_PARTS_ADDED,
  },
  {
    operation:
      "add column single_page_builder_settings.no_default_header: integer null",
    dialects: ["sqlite"],
    reason: SITE_PARTS_ADDED,
  },
  {
    operation:
      "add column single_page_builder_settings.no_default_footer: boolean null",
    dialects: ["postgresql"],
    reason: SITE_PARTS_ADDED,
  },
  {
    operation:
      "add column single_page_builder_settings.no_default_footer: integer null",
    dialects: ["sqlite"],
    reason: SITE_PARTS_ADDED,
  },
  {
    operation:
      "create index dc_pages.idx_dc_pages_header: USING btree (header)",
    dialects: ["postgresql"],
    reason: PAGE_PARTS_INDEXED,
  },
  {
    operation: "create index dc_pages.idx_dc_pages_header: (header)",
    dialects: ["sqlite"],
    reason: PAGE_PARTS_INDEXED,
  },
  {
    operation:
      "create index dc_pages.idx_dc_pages_footer: USING btree (footer)",
    dialects: ["postgresql"],
    reason: PAGE_PARTS_INDEXED,
  },
  {
    operation: "create index dc_pages.idx_dc_pages_footer: (footer)",
    dialects: ["sqlite"],
    reason: PAGE_PARTS_INDEXED,
  },
  {
    operation:
      "create index single_page_builder_settings.idx_single_page_builder_settings_default_header: USING btree (default_header)",
    dialects: ["postgresql"],
    reason: PAGE_PARTS_INDEXED,
  },
  {
    operation:
      "create index single_page_builder_settings.idx_single_page_builder_settings_default_header: (default_header)",
    dialects: ["sqlite"],
    reason: PAGE_PARTS_INDEXED,
  },
  {
    operation:
      "create index single_page_builder_settings.idx_single_page_builder_settings_default_footer: USING btree (default_footer)",
    dialects: ["postgresql"],
    reason: PAGE_PARTS_INDEXED,
  },
  {
    operation:
      "create index single_page_builder_settings.idx_single_page_builder_settings_default_footer: (default_footer)",
    dialects: ["sqlite"],
    reason: PAGE_PARTS_INDEXED,
  },
  {
    operation: "change column dc_authors.slug: text not null -> text null",
    dialects: ["postgresql", "sqlite"],
    reason: DRAFT_REQUIRED_NULLABLE,
  },
  {
    operation: "change column dc_authors.title: text not null -> text null",
    dialects: ["postgresql", "sqlite"],
    reason: DRAFT_REQUIRED_NULLABLE,
  },
  {
    operation: "change column dc_components.slug: text not null -> text null",
    dialects: ["postgresql", "sqlite"],
    reason: DRAFT_REQUIRED_NULLABLE,
  },
  {
    operation:
      "change column dc_patterns.granularity: text not null -> text null",
    dialects: ["postgresql", "sqlite"],
    reason: DRAFT_REQUIRED_NULLABLE,
  },
  {
    operation: "change column dc_patterns.slug: text not null -> text null",
    dialects: ["postgresql", "sqlite"],
    reason: DRAFT_REQUIRED_NULLABLE,
  },
  {
    operation: "change column dc_templates.slug: text not null -> text null",
    dialects: ["postgresql", "sqlite"],
    reason: DRAFT_REQUIRED_NULLABLE,
  },
  {
    operation:
      "add column dc_pages.footer: varchar(36) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: PAGE_PARTS_ADDED,
  },
  {
    operation:
      "add column dc_pages.header: varchar(36) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: PAGE_PARTS_ADDED,
  },
  {
    operation: "add column dc_pages.no_footer: tinyint(1) null",
    dialects: ["mysql"],
    reason: PAGE_PARTS_ADDED,
  },
  {
    operation: "add column dc_pages.no_header: tinyint(1) null",
    dialects: ["mysql"],
    reason: PAGE_PARTS_ADDED,
  },
  {
    operation:
      "add column single_page_builder_settings.default_footer: varchar(36) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: SITE_PARTS_ADDED,
  },
  {
    operation:
      "add column single_page_builder_settings.default_header: varchar(36) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: SITE_PARTS_ADDED,
  },
  {
    operation:
      "add column single_page_builder_settings.no_default_footer: tinyint(1) null",
    dialects: ["mysql"],
    reason: SITE_PARTS_ADDED,
  },
  {
    operation:
      "add column single_page_builder_settings.no_default_header: tinyint(1) null",
    dialects: ["mysql"],
    reason: SITE_PARTS_ADDED,
  },
  {
    operation:
      "change column dc_authors.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION_AND_DRAFT_REQUIRED_NULLABLE,
  },
  {
    operation:
      "change column dc_authors.title: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: DRAFT_REQUIRED_NULLABLE,
  },
  {
    operation:
      "change column dc_components.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION_AND_DRAFT_REQUIRED_NULLABLE,
  },
  {
    operation:
      "change column dc_form_submission_resends.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column dc_form_submission_sends.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column dc_form_submissions.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column dc_form_uploads.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column dc_forms.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column dc_nx_pb_address_claims.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column dc_nx_pb_class_usage.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column dc_nx_pb_component_retired.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column dc_nx_pb_component_usage.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column dc_nx_pb_usage_backfill.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column dc_patterns.granularity: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) null collate utf8mb4_0900_ai_ci",
    dialects: ["mysql"],
    reason: DRAFT_REQUIRED_NULLABLE,
  },
  {
    operation:
      "change column dc_patterns.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION_AND_DRAFT_REQUIRED_NULLABLE,
  },
  {
    operation:
      "change column dc_templates.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION_AND_DRAFT_REQUIRED_NULLABLE,
  },
  {
    operation:
      "change column single_announcement.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column single_homepage.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column single_landing_page.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column single_page_builder_settings.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column single_page_builder_site_code.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column single_site_settings.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation:
      "change column single_site_style.slug: varchar(255) not null collate utf8mb4_0900_ai_ci -> varchar(255) not null collate utf8mb4_0900_bin",
    dialects: ["mysql"],
    reason: SLUG_EXACT_COLLATION,
  },
  {
    operation: "create index dc_pages.idx_dc_pages_footer: btree (footer)",
    dialects: ["mysql"],
    reason: PAGE_PARTS_INDEXED,
  },
  {
    operation: "create index dc_pages.idx_dc_pages_header: btree (header)",
    dialects: ["mysql"],
    reason: PAGE_PARTS_INDEXED,
  },
  {
    operation:
      "create index single_page_builder_settings.idx_single_page_builder_settings_default_footer: btree (default_footer)",
    dialects: ["mysql"],
    reason: PAGE_PARTS_INDEXED,
  },
  {
    operation:
      "create index single_page_builder_settings.idx_single_page_builder_settings_default_header: btree (default_header)",
    dialects: ["mysql"],
    reason: PAGE_PARTS_INDEXED,
  },
  {
    operation: "add column single_site_style.design_changes: text null",
    dialects: ["sqlite"],
    reason: DESIGN_CHANGES_KEPT,
  },
  {
    operation: "add column single_site_style.design_changes: jsonb null",
    dialects: ["postgresql"],
    reason: DESIGN_CHANGES_KEPT,
  },
  {
    operation: "add column single_site_style.design_changes: json null",
    dialects: ["mysql"],
    reason: DESIGN_CHANGES_KEPT,
  },
  {
    operation: "drop table dc_layouts",
    reason: SET_STORAGE_DROPPED,
  },
  {
    operation: "drop table dc_layouts_locales",
    reason: SET_STORAGE_DROPPED,
  },
  {
    operation: "drop column dc_pages.layout",
    reason: SET_STORAGE_DROPPED,
  },
  {
    operation: "drop column dc_pages.no_header_footer",
    reason: SET_STORAGE_DROPPED,
  },
  {
    operation: "drop index dc_pages.idx_dc_pages_layout",
    reason: SET_STORAGE_DROPPED,
  },
  {
    operation: "drop column single_page_builder_settings.default_layout",
    reason: SET_STORAGE_DROPPED,
  },
  {
    operation:
      "drop column single_page_builder_settings.default_layout_changed_by",
    reason: SET_STORAGE_DROPPED,
  },
  {
    operation: "drop column single_page_builder_settings.seeded_layout",
    reason: SET_STORAGE_DROPPED,
  },
  {
    operation:
      "drop index single_page_builder_settings.idx_single_page_builder_settings_default_layout",
    reason: SET_STORAGE_DROPPED,
  },
  {
    operation:
      "drop index single_page_builder_settings.idx_single_page_builder_settings_seeded_layout",
    reason: SET_STORAGE_DROPPED,
  },
  {
    operation: "create table nextly_cache_tag_stale_marks",
    reason: CACHE_TAG_STALE_MARKS_KEPT,
  },
  {
    operation: "create table nextly_recent_items",
    reason: RECENT_ITEMS_TABLE,
  },
];
