import type { ZodObject, ZodRawShape, ZodTypeAny } from "zod";

import type { PresetRoleSlug } from "../auth/role-presets";
import type { CollectionConfig } from "../collections/config/define-collection";
import type {
  FieldStoragePrimitive,
  FieldSurface,
  FieldTypeCategory,
  PluginFieldTypeSetting,
} from "../collections/fields/catalog";
import type { AuthorableFieldConfig } from "../collections/fields/types/plugin-field";
import type { JsonValue as JobJsonValue } from "../direct-api/types/jobs";
import type { GeneratedTypes } from "../direct-api/types/shared";
import type { PluginAuditFilterDeclaration } from "../domains/audit/plugin-audit-filters";
import type { PluginAuditKindDeclaration } from "../domains/audit/plugin-audit-kinds";
import type { PluginConnectionSource } from "../domains/connected/plugin-sources";
import type { AnyRunKind } from "../domains/data/runs/run-kinds";
import type { SuperAdminEmailDeclaration } from "../domains/email/plugin-super-admin-email";
import type { RegisteredEmailProvider } from "../domains/email/provider-definition";
import type { EmailSampleRecords } from "../domains/email/sample-records";
import type { WrittenDocument } from "../domains/email/written/document";
import type { AnyJobDefinition } from "../domains/jobs/job-registry";
import type { LimitRule } from "../domains/limits/limit-rules";
import type { AnyPluginNoticeKind } from "../domains/notices/notice-kinds";
import type { SchemaHook } from "../domains/schema/extension/draft";
import type { TableDefinition } from "../domains/schema/extension/dsl";
import type { PluginMigration } from "../domains/schema/migrate/plugin/plugin-migration";
import type { DashboardContribution } from "../domains/widgets/declaration/dashboard";
import type { AnyWidget } from "../domains/widgets/declaration/define-widget";
import type { FieldGroupConfig } from "../field-groups/config/types";
import type { EmailTemplateVariable } from "../schemas/email-templates/types";
import type { SingleConfig } from "../singles/config/types";

import type {
  PluginAdminContributions,
  ComponentPath,
} from "./admin-contributions";
import type { AITaskDeclaration } from "./ai-tasks/types";
import type { PluginArchiveDeclaration } from "./archive/types";
import type { PluginAuthContributions } from "./auth-contributions";
import type { ContentTypeScope } from "./content-type-scope";
import type { EntityTransform } from "./entity-transforms";
import type { PluginContext } from "./plugin-context";
import type { PluginOperationDefinition } from "./plugin-operations";
import type { PrincipalKindContribution } from "./principals/types";
import type { PluginProxyHandler } from "./proxy/proxy-types";
import type { PluginRoute } from "./routes/route-types";

/**
 * @public A plugin-declared custom permission. CRUD permissions are
 * auto-seeded per collection/single slug separately — declare only NON-CRUD
 * custom permissions here (e.g. `{ action: 'export', resource: 'submissions' }`).
 */
export interface PluginPermission {
  action: string;
  resource: string;
  label?: string;
  description?: string;
  /**
   * A heading to file this permission under, within the plugin's own section
   * of the admin's permission matrix. Defaults to `"General"`.
   *
   * The section itself is not yours to choose — it is the package that
   * declared the permission, which the host knows and cannot be wrong about.
   * This is the level below that: a plugin with two permissions needs no
   * groups, and one with forty needs them badly, and only the plugin knows
   * which of its own verbs belong together.
   */
  group?: string;
  /**
   * Mark a permission that hands out access, destroys data irreversibly, or
   * reaches outside the site. The admin warns before granting it.
   *
   * A boolean, not a message: the warning's wording belongs to the host, so
   * that it reads the same everywhere and stays recognisable. A permission
   * that explains its own danger in its own voice is one people stop reading.
   */
  danger?: boolean;
  /**
   * The preset roles (`admin`, `editor`, `author`, `viewer`) this permission
   * is for. Each one named takes it as its own meaning allows: an Editor or an
   * Author takes a plugin's permission it is named for, though an Author never
   * takes `manage` and a Viewer takes only a `read`. On a collection's
   * resource, a named role takes it only if the site opens that collection to
   * the role too, so closing the collection closes the permission. Re-applied at every
   * seeding, so a site that adds the plugin later, or upgrades, gets the same
   * grants. `[]` keeps it from every preset, so only a role granted it by name
   * holds it: for a permission that opens private data. Left out, only Admin
   * takes a plugin's permission, and Viewer its `read`.
   *
   * @experimental
   */
  presets?: readonly PresetRoleSlug[];
  /**
   * The roles that receive this permission when it first appears on a site:
   * each role that then holds any of these. For a permission that narrows a
   * power an existing one carried, so a site that upgrades keeps every
   * ability it had until an administrator takes it away.
   *
   * Applied once, by the boot that creates the permission, in one transaction
   * with it; a later boot finds it there and grants nothing, so a role an
   * administrator has since taken it from keeps that choice. A fresh install
   * creates it before any role holds the others, so there only `presets`
   * decide. Super Admin receives every new permission anyway.
   *
   * @experimental
   */
  grantOnCreationToHoldersOf?: readonly PermissionHolding[];
  /**
   * A preset role that holds this permission keeps it when `presets` stops
   * naming it: the seeding that brings the preset roles back in line with
   * their rules preserves what a role holds of it, so the change that drops
   * it from a preset takes nothing a role had away. A role that never held
   * it gets none, a new install's presets included — keeping is not
   * granting — and taking it away by hand sticks, since the next seeding
   * preserves only what is still held. Where the permission sits on a
   * collection and `presets` name the role, the collection's opening
   * decides beside them: a closure takes a held grant back, from a plugin's
   * permission alone — the app's own declaration keeps the presets it
   * names, and no closure is asked of it. A declaration with no `presets`
   * asks neither: the flag alone keeps what is held. Only the preset roles
   * are revisited; a custom role's grants were never the seeding's to
   * change.
   *
   * @experimental
   */
  keepWhenPresetsDropIt?: boolean;
}

/**
 * @experimental One permission whose holders {@link
 * PluginPermission.grantOnCreationToHoldersOf} names: one spelled out, or an
 * action on every collection and Single that has a field of a type
 * (`{ action: "update", fieldType: "blocks" }`), for a field type that can sit
 * on an entity the plugin cannot name, such as one made in the Schema Builder.
 */
export type PermissionHolding =
  | { readonly action: string; readonly resource: string }
  | { readonly action: string; readonly fieldType: string };

/**
 * @experimental A plugin-declared role bundle — a named set of permissions
 * an admin can grant as a unit, and **never auto-assigned** to users (D36 —
 * define, don't grant). Reference permissions by their `${action}-${resource}`
 * slug; a plugin names its own collections and Singles by the slugs it
 * declares them under, and a host's rename is followed.
 *
 * Without `basedOn`, the role is made once (idempotent by slug), tagged
 * `isSystem: false`, and left to the administrators to change. With
 * `basedOn`, it is a built-in role kept in step with that preset: see
 * {@link PluginRole.basedOn}.
 */
export interface PluginRole {
  /**
   * Unique role slug (e.g. `'content-reviewer'`). `'super-admin'` and
   * `'public'` are reserved for the built-in roles, and a role `basedOn` a
   * preset may not take a preset's slug either.
   */
  slug: string;
  /** Human-readable name (e.g. `'Content Reviewer'`). */
  name: string;
  description?: string;
  /**
   * Permission slugs this role bundles, e.g. `['read-posts', 'approve-posts']`.
   * With `basedOn`, the ones it holds beyond the preset's, after `without`.
   */
  permissionSlugs: string[];
  /** Authority level (higher = more senior); default 0. */
  level?: number;
  /**
   * The built-in preset this role is a narrower version of. The role then
   * holds what the preset holds on the site, less {@link PluginRole.without},
   * plus `permissionSlugs`, and is brought back to that at every development
   * start and every `nextly migrate`, as the presets are: it reaches a
   * collection the preset reaches, one added later included. It is a
   * built-in role, so administrators change it by copying it.
   *
   * A role of the site's own already under the slug or the name is never
   * touched: this role is not made, and each start says so. A role kept so
   * whose plugin is removed becomes an ordinary role, holding what it held.
   *
   * @experimental
   */
  basedOn?: PresetRoleSlug;
  /**
   * What a role {@link PluginRole.basedOn} a preset does not take from it:
   * every action on `resource`, or only `actions`.
   *
   * @experimental
   */
  without?: readonly PluginRoleExclusion[];
}

/**
 * @experimental Permissions a role based on a preset leaves out: every action
 * on `resource` (a collection, Single or permission resource), or only
 * `actions`.
 */
export interface PluginRoleExclusion {
  readonly resource: string;
  readonly actions?: readonly string[];
}

/**
 * @experimental A plugin's schedule: the job it runs once per window of a cron
 * expression. Each jobs pass (the jobs route, `/admin/api/jobs/run` in a
 * scaffolded app) enqueues the job for the
 * latest window that has opened, once, whatever runs the pass and however
 * often; a schedule's first job is for the first window that opens after the
 * installation first sees it, and windows missed while nothing called the
 * jobs route are not run later. Minute schedules need the route called every
 * minute.
 */
export interface PluginSchedule {
  /** Unique within the plugin, e.g. `'regenerate-sitemap'`. */
  slug: string;
  /**
   * Five-field cron (minute, hour, day of month, month, day of week) or an
   * alias such as `@daily`, read in `tz`.
   */
  cron: string;
  /** The slug of a job this plugin declares in `contributes.jobs`. */
  job: string;
  /** An IANA time zone, e.g. `'Europe/Berlin'`; UTC when absent. */
  tz?: string;
  /**
   * Given to the job with each run, beside `window`: the ISO time the window
   * opened, which this cannot replace.
   */
  input?: { [key: string]: JobJsonValue };
}

/**
 * @experimental The earlier scheduled-task declaration.
 *
 * @deprecated Declare a {@link PluginSchedule} instead. One in this shape is
 * mapped to it, with a deprecation notice: `name` is the slug, a cron string
 * is the cron, an interval in milliseconds of whole minutes dividing an hour
 * or whole hours dividing a day is the cron that fires on it, and `handler`
 * runs as a job of its own, given the plugin's context. One that cannot be
 * mapped (another interval, a cron that does not parse, no handler) is not
 * run, and a notice says why; it never stops the installation starting.
 */
export interface ScheduledTask {
  /** Unique, namespaced task name, e.g. `'seo.regenerate-sitemap'`. */
  name: string;
  /** Cron expression or interval in milliseconds. */
  schedule: string | number;
  /** Task handler, run once per window with the plugin's context. */
  handler?: (ctx: PluginContext) => Promise<void> | void;
  description?: string;
}

/**
 * @experimental A plugin's admin strings, `contributes.translations`: interface
 * language, then key, then the text.
 */
export type PluginTranslations = Readonly<
  Record<string, Readonly<Record<string, string>>>
>;

/**
 * @experimental A webhook event type a plugin declares: `contributes.webhookEvents`.
 */
export interface PluginWebhookEventType {
  /** The type's id, in the plugin's namespace, e.g. `"acme-shop.order.paid"`. */
  type: string;
  /** What the admin's webhook form calls it; the id when absent. */
  label?: string;
  /** One line on when the event fires. */
  description?: string;
}

/**
 * @experimental A plugin-contributed email provider.
 *
 * The value produced by `defineEmailProvider(...)`, not the definition literal.
 * That indirection is what keeps a plugin's own config type usable: a
 * definition typed to its own shape is NOT assignable to one typed to
 * `Record<string, unknown>`, because `createAdapter` accepts the narrower type
 * and function parameters are checked contravariantly. Authors would have had
 * to widen every adapter to `Record<string, unknown>` and re-narrow inside,
 * which is exactly the guard the definition contract exists to remove.
 *
 * `defineEmailProvider` erases the type at the boundary instead, so the author
 * keeps full checking on the shape they wrote and core receives something it
 * can store beside every other provider.
 *
 * @example
 * ```ts
 * import { defineEmailProvider } from "@nextlyhq/plugin-sdk";
 *
 * interface PostmarkConfig { serverToken: string }
 *
 * contributes: {
 *   emailProviders: [
 *     defineEmailProvider<PostmarkConfig>({
 *       type: "postmark",
 *       label: "Postmark",
 *       configFields: [
 *         { name: "serverToken", label: "Server Token", kind: "password", required: true, secret: true },
 *       ],
 *       parseConfig: (input) => postmarkSchema.parse(input),
 *       // `config` is PostmarkConfig here, not a widened record.
 *       createAdapter: (config) => createPostmarkAdapter(config),
 *     }),
 *   ],
 * }
 * ```
 */
export type PluginEmailProvider = RegisteredEmailProvider;

/**
 * @experimental A plugin-contributed email template. The plugin owns it: on
 * each boot the stored template follows the plugin's current version until
 * the site overrides it, and an override keeps the site's version while the
 * plugin's later changes wait for the site's review. Resolvable by slug via
 * `sendWithTemplate` and the direct API.
 */
export interface PluginEmailTemplate {
  slug: string;
  name: string;
  /** Subject line; supports `{{variable}}` interpolation. */
  subject: string;
  /**
   * HTML body; supports `{{variable}}` interpolation. Give this or `blocks`,
   * never both.
   */
  htmlContent?: string;
  /**
   * @experimental The template written in blocks instead of HTML, as the
   * admin's written editor stores it (`{ version: 1, blocks }`). Its HTML and
   * plain text are written from the blocks, so give neither with it. Both or
   * neither of `htmlContent` and `blocks`, blocks that don't pass the
   * written rules, or `engine: "legacy"` with blocks (a written template is
   * always Liquid) are refused at startup.
   */
  blocks?: WrittenDocument;
  plainTextContent?: string;
  /**
   * The variables the template uses, as core's own are declared; a plugin
   * may leave the description out. `type`, `label`, `example` and `fields`
   * are `@experimental` and shape only the editor's test data.
   */
  variables?: Array<
    Omit<EmailTemplateVariable, "description"> & { description?: string }
  >;
  /** Wrap with the shared layout; default true. */
  useLayout?: boolean;
  /**
   * @experimental When the template is sent, in a sentence the admin shows
   * beside it (for example "Sent when a customer asks to reset their
   * password").
   */
  description?: string;
  /**
   * @experimental What sends the template, each in a sentence the admin shows
   * as one of its senders (for example "A customer asks to reset their
   * password"). Shown with the settings that send it, such as a form's
   * notification rules. Left out, an email the plugin owns reads "Not known:
   * may be sent from code".
   */
  sentBy?: string[];
  /**
   * @experimental Mark a template that carries a secret: a sign-in, reset or
   * verification link or code. Such a template takes no `cc` or `bcc`, and
   * any stored on it are not sent, so nobody who can edit templates can copy
   * themselves on it. Leave it unset only on a template whose every copy is
   * harmless to share; it cannot be changed from the admin.
   */
  carriesSecret?: boolean;
  /**
   * @experimental The slug of the template this one is sent in place of, such
   * as a shorter version of the same email. A site that switches that one off
   * has switched this one off too: it is sent only while both are on.
   *
   * It names another template of the same plugin, and one that names none
   * itself; anything else is refused at startup and this template is not
   * registered. Today it decides only whether the template is sent. Its
   * wording, sender, reply-to and layout are its own.
   */
  sentInPlaceOf?: string;
  /**
   * @experimental Real records the template's test data can be filled from in
   * the admin, such as "A real order": what they are, what they read (`"users"`
   * or `{ collection }`), and a `list` and `load` that answer them. Nextly
   * calls the loader only for a person allowed to read what `reads` names, and
   * stores nothing it answers; `load` answers a record's values by variable
   * name, or null for a record that is gone. Only the variables declared
   * here in `variables` are handed on, whatever a site that overrides the
   * template declares; what each holds, nested values included, is the
   * loader's responsibility.
   */
  sampleRecords?: EmailSampleRecords;
  /**
   * @experimental The Reply-To the template starts with, which may use the
   * send's variables (for example `{{customerEmail}}`). After the first boot
   * it is the site's setting, as the provider and From are.
   */
  replyTo?: string;
  /**
   * @experimental The engine the template was written for.
   *
   * - `"liquid"`: rendered as Liquid (loops, conditions, filters), escaped.
   * - `"legacy"`: rendered exactly as the `{{variable}}` engine before Liquid
   *   did: `{{name}}` and `{{a.b}}` are filled, and every other brace,
   *   `{% … %}` included, is sent as written. For a template published before
   *   Liquid whose text means something else to Liquid.
   *
   * Left out, a template is rendered as Liquid, unless Liquid can't read it,
   * in which case it is rendered as `"legacy"` is. Any other value, and
   * `"liquid"` on text Liquid can't read, is refused at startup and the
   * template is not registered.
   */
  engine?: "liquid" | "legacy";
}

/**
 * @experimental A plugin-contributed custom field type (C7/D16, M9a minimal
 * seam). The type persists as an existing `storage` primitive and renders via
 * the given admin `component`. Values are checked against that primitive's
 * built-in rules, then the type's own `validate`, then the field's standard
 * `validate` option. (Typed builders + Visual-Builder UI are full-M9.)
 */
// Re-exported from the field catalog (its canonical home, beside the built-in
// surface types) so plugin authors keep importing it from the plugin surface.
export type { FieldSurface };

// Declared in the field catalog, beside the surface and category types, so the
// admin reads the same shape the plugin writes; re-exported here so plugin
// authors import it from the plugin surface.
export type { PluginFieldTypeSetting };

export interface PluginFieldType {
  /** Field type id used as `field.type` (e.g. `"rating"`). Must not collide with a built-in. */
  type: string;
  /** The existing storage primitive this type persists as. */
  storage: FieldStoragePrimitive;
  /** Admin field-editor component path, resolved via the component registry. */
  component: ComponentPath;
  /**
   * Human label shown in field-type pickers. Defaults to a title-cased `type`
   * (e.g. `"rating"` → `"Rating"`).
   */
  label?: string;
  /** One-line hint shown under the label in pickers. */
  description?: string;
  /**
   * Lucide icon name shown on the picker card, resolved by the admin's icon
   * set. Falls back to a generic icon when the name does not resolve.
   */
  icon?: string;
  /** Picker grouping. Defaults to `"Advanced"`. */
  category?: FieldTypeCategory;
  /**
   * @experimental The type's own settings, shown in the Schema Builder's
   * settings panel for every field of the type and stored in the field's
   * `pluginOptions`. A malformed list refuses boot, naming the plugin, the
   * type and the setting: a select with no options, a key used twice, or the
   * reserved keys `type` and `name`.
   */
  settings?: readonly PluginFieldTypeSetting[];
  /**
   * Which admin surfaces may offer this type in their field pickers. Omitted
   * means the entry/single editing surface only — a type never auto-appears
   * on a surface its author did not opt into. Instances of a type that later
   * stops being offered still render (read-only degradation), they are never
   * dropped.
   */
  surfaces?: readonly FieldSurface[];
  /**
   * Layout hint for the entry/single form. `"takeover"`: when a visible field of
   * this type is present, the form body shows only that field plus the field that
   * controls its `admin.condition` (e.g. an editor-mode switch), hiding the rest.
   * Generic — any plugin field type may opt in.
   */
  layout?: "takeover";
  /**
   * Server-side validation for values stored in this field type.
   *
   * Without this a custom type is only ever checked as its `storage`
   * primitive — for `json` that means "is it JSON" and nothing more — so a
   * type could state no rule about what it accepts. Declared here rather than
   * per field because a type's rules are properties of the type: every
   * instance gets them, instead of each schema author remembering to repeat a
   * `validate` function.
   *
   * Runs after the built-in rules for the storage primitive and BEFORE the
   * field's own `validate`, so a schema author's rule composes on top of this
   * one rather than replacing it. An absent or empty value never reaches here
   * — that is what `required` is for — unless the type sets `validateEmpty`;
   * and neither does one the storage primitive already refused, so a
   * validator never has to re-check that it was handed the shape its type
   * stores.
   *
   * Return `true` to accept. Return a string for a single problem, or an array
   * when one value can be wrong in several places at once (a structured
   * document, a list of rows); each issue may carry its own `path` so the
   * writer is told where. Anything else is treated as a refusal, as is
   * throwing, so a validator that forgets to return fails loudly rather than
   * silently accepting everything.
   *
   * Runs on the entry, single, and component write paths. A type offered on
   * the `users`, `forms`, or `blocks` surface does NOT run it yet: those
   * surfaces validate through their own paths, which do not consult this
   * registry.
   */
  validate?: (
    value: unknown,
    args: PluginFieldValidateArgs
  ) => PluginFieldValidationResult | Promise<PluginFieldValidationResult>;
  /**
   * @experimental Run `validate` for an EMPTY value too: a write that sets the
   * field to `null` or an empty string, which otherwise never reaches it.
   *
   * For a type whose stored content a write must not be able to drop without
   * being asked, such as a page whose blocks an author locked. Judged where
   * every other rule is, on the data the write's `before*` hooks have left, so
   * a hook emptying the field is judged as the caller emptying it would be.
   * The validator then receives the empty value and decides what it means;
   * required-ness is still reported as before.
   */
  validateEmpty?: boolean;
  /**
   * Checks on the field's own DECLARATION, run when a schema is registered
   * rather than when a value is written.
   *
   * `validate` answers "is this value allowed in this field". This answers "is
   * this field declared coherently at all" — a policy option that is not the
   * shape the type reads, or one whose settings contradict each other so no
   * value could ever satisfy them. Those are defects in the schema, and a
   * schema defect that surfaces per write is reported to the wrong person: the
   * writer cannot fix it, and it fails every write until whoever declared the
   * field notices.
   *
   * Runs on every path a declaration reaches storage by: boot, `db:sync` and
   * its watcher, a Schema Builder write, `nextly build`, `migrate:create`, and
   * an HMR reload. Each sits after the field-type registry is populated,
   * because the config bundle is evaluated before `contributes.fieldTypes` is
   * registered — so the `define*` calls, where a code-first config is otherwise
   * validated, reject a custom type as unknown before any option check of it
   * could run.
   *
   * Checks the declaration as WRITTEN. On the Builder path that means the
   * submitted payload rather than the parsed copy, because the manifest schema
   * drops keys it does not declare while the write persists the original — so
   * the options a type reads are present in what is stored and absent from what
   * was parsed.
   *
   * Runs for fields on collections, singles and components, including nested
   * ones. A type offered only on the `users`, `forms`, or `blocks` surface does
   * NOT get its declarations checked: those surfaces have their own config
   * validators, which do not consult this registry.
   *
   * Synchronous on purpose: a declaration is checked against itself, and a
   * config-time rule that needed I/O would make startup depend on something
   * that can be down.
   *
   * Return `true` to accept, a string for one problem, or an array to point at
   * individual options — a path is appended to the field's own, so `"allow"`
   * reports against `fields[2].allow`. A `code` is not carried: these are
   * reported through error-code unions that are closed and public, so the
   * canonical member is used and the message carries the detail. Throwing is
   * treated as a refusal.
   *
   * Options are read from the field itself and from its `pluginOptions`
   * container, merged into one flat view with the container winning, so where
   * an option was stored is not something this has to know. Directly on the
   * field is legal only while the name differs from every key the field schema
   * declares (`options`, `fields`, `admin`, `label`, and the rest of the
   * built-in field surface): the manifest applies that shape to every field
   * regardless of type, so a colliding name is judged against the core meaning
   * and refused before this runs. The container is where such a name can mean
   * something else, because core never looks inside it — except for `type` and
   * `name`, which the instance restates as its own identity and so cannot carry
   * an option; a manifest write using either inside the container is refused.
   *
   * Paths here are RELATIVE, where `validate`'s are absolute. The difference is
   * deliberate: a value validator may address a position deep inside a stored
   * document and is told where the field sits so it can build that, while this
   * one only ever names an option it already knows by name and has no way to
   * learn its own index.
   */
  validateOptions?: (field: PluginFieldInstance) => PluginFieldValidationResult;

  /**
   * What `nextly build` emits for a field of this type.
   *
   * Without it a custom type is generated as its storage primitive's default —
   * `string` for the TypeScript types, an unconstrained value for the Zod
   * schemas — because the generators know the built-in types and nothing else.
   * That is the difference between a type an app can consume and one it has to
   * cast at every use, and it is the reason a structured type is worth
   * contributing rather than storing as opaque JSON.
   *
   * Both callbacks receive the field as DECLARED, so a type whose options
   * narrow what it stores can narrow what it generates: a field restricted to
   * two kinds can emit a union of those two rather than the whole set.
   *
   * The strings are written verbatim into the generated file, which is source
   * the app compiles. A malformed expression breaks that app's build rather
   * than anything here, so a type is expected to emit something it has checked;
   * the generators do not parse it. Keep the output deterministic — the file is
   * committed, and a value that varies between runs shows up as a spurious
   * diff.
   */
  codegen?: PluginFieldCodegen;

  /**
   * What a field of this type holds when nothing has been written to it.
   *
   * Two paths need it and must agree: backfilling a NOT NULL column added to a
   * table that already has rows, and seeding a required field on a record
   * created without one — a single auto-created on first read. Core derives
   * both from the storage primitive (`{}` for `json`, `0` for `number`), which
   * is right for a type that stores a bag and wrong for one that stores a
   * structured document: `{}` satisfies the column and then fails every read
   * that expects the structure.
   *
   * Returns the VALUE, never SQL and never a pre-serialized string. A
   * `boolean`-backed type returning `"false"` would seed a truthy string into
   * a boolean column, so the type states what it holds and each caller renders
   * it: the DDL path quotes and escapes it for the dialect being generated,
   * the runtime path serializes it only when the column stores JSON. Returning
   * nothing keeps the primitive's default.
   *
   * The field is passed as declared, so the value can honour the options on it
   * — a document field restricted to one kind can seed a document of that kind
   * rather than a generic one.
   */
  emptyValue?: (field: PluginFieldInstance) => unknown;
}

/** A type-only import a generated file needs for one field type's expressions. */
export interface PluginFieldCodegenImport {
  /** Names to import, e.g. `["BlockDocument"]`. */
  names: readonly string[];
  /**
   * Module to import them from.
   *
   * Name a package the app already depends on. The generated file sits in the
   * app, not in the plugin, so it resolves against the app's dependency tree —
   * an import of a plugin's own transitive dependency may not resolve there.
   */
  from: string;
}

/** How a plugin field type is rendered by the code generators. */
export interface PluginFieldCodegen {
  /**
   * The TypeScript type of a stored value, e.g. `"BlockDocument"` or
   * `'"draft" | "live"'`. Omitted falls back to the storage primitive's type.
   */
  tsType?: (field: PluginFieldInstance) => string;
  /**
   * Type-only imports `tsType` relies on.
   *
   * Declared per expression rather than once for both, because the two are
   * emitted into different files. A name listed here appears only in the
   * TypeScript output, so an app compiled with `noUnusedLocals` does not fail on
   * an import the other file never uses.
   */
  tsImports?: readonly PluginFieldCodegenImport[];
  /**
   * A Zod expression validating a stored value, e.g.
   * `"z.object({ kind: z.enum([\"page\"]) })"`. Omitted falls back to the
   * storage primitive's schema.
   */
  zodSchema?: (field: PluginFieldInstance) => string;
  /** Type-only imports `zodSchema` relies on, e.g. for `z.custom<Rating>()`. */
  zodImports?: readonly PluginFieldCodegenImport[];
}

/** What a plugin field type's `validate` is given. */
export interface PluginFieldValidateArgs {
  /**
   * The write payload, for rules that span fields — the whole object on
   * create, and on update the patch rather than the merged stored entry, so a
   * field the writer did not send is absent here even when it has a stored
   * value. Always the top-level payload: a field nested in a repeater row or
   * group still sees the write, not the row.
   */
  data: Record<string, unknown>;
  /**
   * Request context; carries `user` when the write is authenticated. The
   * parent write's request, forwarded unchanged, including to a field nested
   * inside a component instance — which is validated by its own pass, in its
   * own service, so the context has to be carried there rather than being in
   * scope already.
   *
   * Empty for a write with no request behind it: an internal write, a seed,
   * or an unauthenticated one.
   */
  req: Record<string, unknown>;
  /**
   * The field instance, so a validator can read the options its own type
   * declares (a `rating`'s `max`, a `blocks`' `allow`).
   *
   * A detached copy: records, arrays, dates, sets and maps are all rebuilt, so
   * editing them changes nothing the next write sees. The exceptions are what
   * cannot be copied without becoming something else — a function, and an
   * instance of a class core has no constructor for — which stay shared. Treat
   * the whole thing as read-only.
   */
  field: PluginFieldInstance;
  /**
   * Where this field sits in the write (`"stars"`, `"rows[2].stars"`).
   * Returned issue paths are used as given, so prefix with this to point
   * inside a value; a validator has no other way to know its own location.
   */
  path: string;
  /** `create` requires absent values; `update` treats them as untouched. */
  mode: "create" | "update";
  /**
   * @experimental The entry write this value belongs to, and a read of stored
   * values on that write's own connection.
   *
   * A value can be well formed and still wrong for the rows around it — a
   * document that places another document placing it back. Judging that needs
   * to know which entry is being written and to read its neighbours as THIS
   * write sees them: inside a batch's transaction, a read on another
   * connection cannot see the rows the batch wrote before this one, and on a
   * single-connection database it would queue behind the transaction it is
   * part of.
   *
   * Absent where no entry write is behind the validation, and then
   * `notAnEntryWrite` says so.
   */
  write?: PluginFieldWrite;
  /**
   * @experimental Set where core validates a value no entry write makes: a
   * default value being judged, a stored value judged again after a schema
   * change, or a caller of `validateFieldValues`. Nobody changes a document,
   * so a check on who writes has nothing to ask.
   *
   * A validation with neither `write` nor this is one core did not mean to
   * make without a write, and a validator judging who writes should refuse it.
   */
  notAnEntryWrite?: true;
  /**
   * @experimental Set where the write drops this field with what holds it: a
   * repeater row it leaves out, a group it clears, or a row or group it
   * writes without this field. The value is then the empty value, and this
   * says what the newest stored form held there, read on the write's own
   * connection. Only a type that sets `validateEmpty` is told.
   *
   * Where a container shared by every language holds this field kept per
   * language, removing its row takes the field's value in each language, so
   * the stored containers are read once for each site language and the type
   * may be told of one path once for each, with that language's value.
   *
   * `readable: false` where the stored container could not be read (a
   * language store not ready): the type refuses what it can't judge.
   */
  dropped?: PluginDroppedValue;
}

/** @experimental What a dropped field held; see `PluginFieldValidateArgs.dropped`. */
export type PluginDroppedValue =
  | { readonly readable: true; readonly stored: unknown }
  | { readonly readable: false };

/**
 * @experimental The entry write a field value is validated for: which entry,
 * and a read that joins the write's own connection, narrowed to the values of
 * the validator's own type.
 */
export interface PluginFieldWrite {
  /** What is being written: a collection entry, or a single. */
  readonly kind: "collection" | "single";
  /** The collection's or single's slug, as it is registered. */
  readonly slug: string;
  /**
   * The id the entry is, or will be, stored under: the stored id on an update,
   * and on a create the caller's own id where the collection accepts one
   * (`db.allowIdOnCreate`).
   *
   * Absent on any other create, because the id is minted by the write itself,
   * and for a single, which has no entry id.
   */
  readonly id?: string;
  /**
   * The language this write is judged in, for a document whose content is
   * stored per language. Absent for a document that is not, and where the
   * write is in the app's default language. A validator reading what this
   * document already stores passes it on as {@link PluginStoredValueTarget}'s
   * `locale`, so it compares the value with the same language's stored value.
   */
  readonly locale?: string;
  /**
   * Whether the write runs inside a transaction — a batch, an import, or a
   * caller's own. `readStored` sees what it has written; a read on any other
   * connection does not, and can wait on the connection the transaction holds.
   */
  readonly inTransaction: boolean;
  /**
   * Read one stored value of THIS validator's own field type.
   *
   * On the connection the validation runs on: the write's transaction when it
   * has one, so rows the same transaction wrote are seen. As the system: no
   * read hooks and no access rules shape it, because a value a hook hides from
   * a reader is still stored, and still what that reader's page is built from.
   *
   * Scoped to fields of the validator's own type, and refused otherwise: a
   * type may read the values of its own kind wherever they are stored, and
   * nothing else. A top-level field of a collection or a single is
   * readable, and so is one inside named groups, named by its path
   * (`hero.body`). A field in a repeater's rows, in a field-group instance or
   * in a group kept per language is not.
   */
  readStored(target: PluginStoredValueTarget): Promise<PluginStoredValue>;
  /**
   * @experimental Read one stored field of several entries of one collection,
   * by the rules of {@link readStored}: what it answers for each id, keyed by
   * id, read in one query for the rows and one for their working drafts
   * rather than a pair per entry. An id that names no stored entry is absent
   * from the map. A refusal refuses the whole read, since the field, and
   * whether it may be read, is the same for every entry.
   */
  readStoredOf(
    target: PluginStoredValuesTarget
  ): Promise<ReadonlyMap<string, PluginStoredValue>>;
  /**
   * @experimental Who is making the write, and what they may do: the caller
   * the write itself is judged as, for a value only some callers may change
   * (code that runs on a published page, say). Absent where the write path
   * does not say, which a validator that needs it treats as a refusal.
   */
  readonly caller?: PluginFieldWriteCaller;
  /**
   * @experimental True where the value sits in a field-group instance, which
   * is validated on its own, a level below the entry: {@link readStored}
   * answers nothing stored for the instance's own fields, and removing the
   * instance runs no validator of it. A validator that must see every change
   * to its stored value, a removal included, refuses a value here.
   */
  readonly inFieldGroup?: boolean;
  /**
   * @experimental The stored entry this create copies, where core read it as
   * the caller in the same call before creating (a duplicate, or a create
   * made through `createEntryFromSource`). Absent on every other write.
   *
   * Core sets it only after that read succeeds, and nothing a request sends
   * can set it. A validator may treat a value the source already holds, in
   * one of `forms` and in one of `fields`, as no change: the copy puts on a
   * new entry what someone allowed already wrote on one the caller can read.
   * Read the source with {@link readStoredOf}, naming only those forms.
   */
  readonly copiedFrom?: {
    /** The source entry's collection slug. */
    readonly collection: string;
    /** The source entry's id. */
    readonly id: string;
    /**
     * The stored form of the source the caller's read showed: `draft` where
     * that read showed the caller the source's pending draft, else
     * `published`. Never both: field rules were judged against the shown
     * form's data only, so the other form vouches for nothing.
     */
    readonly forms: readonly ("published" | "draft")[];
    /**
     * The source's field paths the caller's read returned: each top-level
     * field, and each field inside a named group, dotted (`hero.content`).
     * A field that read withheld, at any depth, is one the caller may not
     * see, and vouches for nothing.
     */
    readonly fields: readonly string[];
    /**
     * The source field the copied value came from, where the create named
     * one (a selection saved from a page's blocks field). Absent: each
     * copied field came from the source's field at the same path.
     */
    readonly field?: string;
  };
}

/**
 * @experimental The caller an entry write is made as, as a field type's
 * validator is told it. Derived from the same reader the write's own access
 * is judged by, never rebuilt from the user alone.
 */
export interface PluginFieldWriteCaller {
  /**
   * - `user`: a staff user, signed in or acting through the Direct API
   *   without `overrideAccess`;
   * - `apiKey`: a request authenticated with an API key, judged on the key's
   *   own scope;
   * - `principal`: a plugin-defined signed-in person;
   * - `visitor`: no one signed in;
   * - `system`: trusted server code (`overrideAccess`), which every check
   *   lets through, as the write's own access does.
   */
  readonly kind: "user" | "apiKey" | "principal" | "visitor" | "system";
  /**
   * Whether the caller may perform `action` on `resource`, as a plugin
   * route's `ctx.caller.can` and a route's `requiredPermission` answer it:
   * a key on its own scope, a user on their roles and permissions. Always
   * yes for `system`, and no for a visitor or a person.
   */
  can(action: string, resource: string): Promise<boolean>;
}

/**
 * @experimental Which stored value {@link PluginFieldWrite.readStored} reads:
 * one field of a collection's entry, or of a single.
 */
export type PluginStoredValueTarget =
  | PluginStoredEntryTarget
  | PluginStoredSingleTarget;

/** @experimental What a stored read names in either kind of document. */
interface PluginStoredFieldTarget {
  /**
   * A field of the validator's own type: its name at top level, or its path
   * through named groups (`hero.body`).
   */
  readonly field: string;
  /**
   * `published` reads the live row. `draft` reads what an editor's preview
   * reads: the pending working draft where one is shown, else the live row.
   */
  readonly form: "published" | "draft";
  /**
   * The language to read, for a field stored per language. Absent: the
   * language the write is judged in (`PluginFieldWrite.locale`), which is the
   * app's default language for a write in it. A language that stores no value for the field reads as
   * absent, never as another language's value. A field not stored per
   * language has one value, which every language reads.
   */
  readonly locale?: string;
}

/** @experimental A field of one entry of a collection. */
export interface PluginStoredEntryTarget extends PluginStoredFieldTarget {
  /** The collection's slug. */
  readonly collection: string;
  /** The entry's id. */
  readonly id: string;
}

/**
 * @experimental One field of several entries of a collection, read by
 * {@link PluginFieldWrite.readStoredOf}.
 */
export interface PluginStoredValuesTarget extends PluginStoredFieldTarget {
  /** The collection's slug. */
  readonly collection: string;
  /** The entries' ids. */
  readonly ids: readonly string[];
}

/** @experimental A field of a single, which has one document and no id. */
export interface PluginStoredSingleTarget extends PluginStoredFieldTarget {
  /** The single's slug. */
  readonly single: string;
}

/**
 * @experimental One stored value, or the fact that there is no such entry.
 *
 * A discriminated result because the value is `unknown`: a union with
 * `unknown` collapses to `unknown`, so a sentinel beside it would compare
 * equal to anything.
 */
export type PluginStoredValue =
  | { readonly kind: "value"; readonly value: unknown }
  | { readonly kind: "absent" };

/**
 * A field as the validation pass sees it.
 *
 * Deliberately loose: one pass runs over both code-first field configs and
 * stored runtime definitions, whose option shapes differ, so a validator reads
 * its own options rather than being handed a narrowed type that would be a
 * lie for one of the two.
 */
export interface PluginFieldInstance {
  name?: string;
  type: string;
  label?: unknown;
  required?: boolean;
  readonly [option: string]: unknown;
}

/** One problem with a stored value. */
export interface PluginFieldIssue {
  /**
   * Where the problem is, used exactly as given. Defaults to the field's own
   * path; supply one to point inside a structured value, building it from
   * `args.path` so it stays right for a nested instance
   * (`` `${args.path}.nodes[2].props.level` ``).
   */
  path?: string;
  /** Stable machine code for clients to branch on. Defaults to `"CUSTOM"`. */
  code?: string;
  /** A complete sentence. A trailing period is added when missing. */
  message: string;
}

export type PluginFieldValidationResult = true | string | PluginFieldIssue[];

/**
 * @public A permission identifier — the `${action}-${resource}` slug
 * (e.g. `'export-submissions'`).
 *
 * When generated types exist (run `nextly generate:types`), this narrows to the
 * union of seeded permission slugs (CRUD per collection/single + custom plugin/
 * app permissions, D36/D47). Without generated types — or when no permissions
 * are present — it falls back to `string` (same convention as `CollectionSlug`).
 */
export type PermissionSlug = GeneratedTypes extends { permissions: infer P }
  ? keyof P & string
  : string;

/**
 * Declarative, introspectable plugin contributions. The host can read these
 * WITHOUT running the plugin.
 *
 * @public Each key is *consumed* by a phase: collections/singles/components/
 * extend → P2 (merge pipeline); permissions → P3; events → P1; routes → P4;
 * admin → P5 (menu/pages/settings/views; widgets reserved for M8).
 *
 * `W` is the plugin's dashboard widgets, which `definePlugin` infers so their ids, component
 * paths and props survive to the site's config. It defaults to any widget, today's type, for a
 * plugin written without `definePlugin` or in plain JavaScript.
 */
export interface PluginContributions<W extends AnyWidget = AnyWidget> {
  /**
   * @experimental Tables and indexes of the plugin's own.
   *
   * For storage a collection is the wrong shape for — a join table, a cache, a
   * log no user sees. A collection brings REST routes, admin screens,
   * validation and access control with it; this brings none of those, and is
   * reached through `ctx.db` alone.
   *
   * `prefix` defaults to the plugin's admin slug, so the common case needs no
   * decision. Every table is created as `<prefix>__<name>`.
   */
  schema?: {
    /** Lower-case identifier, 2–31 characters. Defaults to the admin slug. */
    prefix?: string;
    /** Declared tables. Sugar for a hook calling `addTable` for each. */
    tables?: TableDefinition[];
    /** Hooks, run after every plugin this one depends on. */
    extend?: SchemaHook[];
    /**
     * Generated migration modules that carry this plugin's tables to
     * production.
     *
     * Modules rather than loose `.sql` files, because a module import is
     * always in a Next.js server bundle and files inside `node_modules` are
     * not. A plugin declaring tables without these has no path to production
     * and `migrate` refuses it.
     */
    migrations?: PluginMigration[];
  };
  /** @public New plugin-owned collections. Merged by the schema pipeline. */
  collections?: CollectionConfig[];
  /** @public New plugin-owned singles. */
  singles?: SingleConfig[];
  /** @public Plugin-owned field groups. */
  fieldGroups?: FieldGroupConfig[];
  /**
   * @public Add fields to existing entities by slug.
   *
   * Authored fields, not canonical ones: `collections`, `singles` and
   * `fieldGroups` each arrive through a `define*` call that has already
   * narrowed them, while these are written inline with nothing to narrow them,
   * so a plugin's own contributed type has to be nameable here.
   *
   * `target` names entities by slug, or, as a {@link ContentTypeScope}
   * (`@experimental`), every content type the site defines except the ones
   * listed, including Schema Builder types made later. A scope never reaches
   * Nextly's system types, nor a plugin's own types apart from a collection
   * marked `siteContent`, and leaves alone a type that already has a field of
   * the same name rather than refusing to boot. `typesExtendedBy` says which
   * types a field was added to.
   */
  extend?: Array<{
    target: string | string[] | ContentTypeScope;
    fields: AuthorableFieldConfig[];
  }>;
  /**
   * @experimental Change entities this plugin does not own.
   *
   * The counterpart to `extend`, which can only ADD fields. A transform
   * receives the whole entity definition and returns a new one, so a plugin
   * can change an access rule, a hook list or a field's options on another
   * plugin's collection — the thing a Payload plugin does by receiving the
   * config and returning a new one.
   *
   * `setup(config)` cannot do this: it runs BEFORE plugin schema
   * contributions are merged, so another plugin's collections are not in the
   * config it is handed. Transforms run after the merge, which is the first
   * moment those entities exist to be changed.
   *
   * Runs in topological plugin order, the same order schema hooks run in: a
   * plugin transforming a dependency's collection sees it as the dependency
   * left it. Targets code-first entities (the app's and every plugin's); a
   * Schema Builder entity is stored data a transform cannot change — use
   * `extend` to add fields to one. A DISABLED plugin's transforms still run,
   * so disabling it never changes a table, but contribute no behaviour: every
   * hook, access rule, validator or function default they set is put back to
   * what the entity had.
   */
  transforms?: EntityTransform[];
  /** @public Custom permissions; CRUD is auto-seeded separately. */
  permissions?: PluginPermission[];
  /** @experimental Role bundles — named sets of permissions, seeded on boot. */
  roles?: PluginRole[];
  /**
   * @experimental Permissions the Public role, the role every visitor is
   * judged by, is granted on this plugin's own collections.
   *
   * Each is granted once, at the first boot that sees it, and recorded, so an
   * owner who takes it away keeps it away. `collection` is the slug as this
   * plugin declares it in `collections`; a host's rename is followed. A grant
   * on a collection this plugin does not contribute is refused and logged.
   *
   * @example `[{ collection: "form-submissions", action: "create" }]`, so a
   * visitor may submit a form.
   */
  publicGrants?: Array<{ collection: string; action: "read" | "create" }>;
  /**
   * @experimental Background job types this plugin can run.
   *
   * Each entry is a `defineJob(...)` result. Registered with the runtime job
   * registry at boot, which is what makes the handler reachable: a definition
   * that never reaches the registry is queueable and unrunnable, and silently
   * so — the enqueue succeeds and every drain defers the row forever.
   */
  jobs?: AnyJobDefinition[];
  /**
   * @experimental Kinds of long-running work this plugin declares, each a
   * `defineRunKind(...)` result: work done in bounded steps on the site's
   * jobs runner, which keeps its place between passes, can pause or put off
   * its next pass, can run every step as the person who started it, and can
   * narrow who may steer it. Started and steered through
   * `ctx.services.runs`, which sees only this plugin's own kinds.
   *
   * Each kind's name begins with the plugin's slug and a dot
   * (`acme-billing.export` for `@acme/billing`), as its events' names do.
   * A start that meets a kind outside that namespace, or one whose name is
   * taken, by core or another plugin, refuses to boot, naming the plugin.
   */
  runKinds?: AnyRunKind[];
  /**
   * @experimental AI tasks this plugin declares, each a `defineAITask(...)`
   * result. Known by the plugin's name and the task's, so two plugins may
   * each declare `alt-text`. Each start reads them from the plugins that
   * start, so a plugin turned off or removed takes its tasks with it. A task
   * is a declaration: the AI package's run pipeline calls the model, and a
   * task never receives a provider, a key or a network client.
   */
  aiTasks?: AITaskDeclaration[];
  /**
   * @experimental Operations this plugin adds to the one operation list, each
   * a `defineOperation(...)` result: they join core's in the list the
   * `nextly <noun> <verb>` commands and agent tools are built from, and run
   * through the same checks as core's operations, as the person the run acts
   * as. The list is read from the plugins that start
   * (`pluginOperationSources`), so a plugin turned off or removed takes them
   * with it.
   *
   * Commands go under a noun of the plugin's own, or under the noun of a
   * collection or Single it defines beside the commands Nextly makes for it.
   * Listing the operations is refused, naming the plugin, for a command of one
   * word, a noun core keeps or another plugin uses, a verb Nextly makes for the
   * plugin's own collection, a permission the plugin does not declare, and an
   * operation that needs no permission unless it only reads the plugin's own
   * data and says why.
   */
  operations?: PluginOperationDefinition[];
  /**
   * @experimental Custom services registered into DI. Each entry is a
   * factory `(ctx) => instance`; the service is exposed lazily (instantiated on
   * first access) at `ctx.services.plugins.<thisPluginName>.<key>` and
   * `nextly.plugins.<thisPluginName>.<key>`. Other plugins consume it via
   * their own `ctx.services.plugins.<name>.<key>`.
   */
  services?: Record<string, (ctx: PluginContext) => unknown>;
  /**
   * @experimental Static data this plugin publishes for OTHER plugins, keyed by
   * the consuming plugin's name. Core stores it and never reads inside it.
   *
   * The counterpart to `services`, and the reason it exists: a service is a
   * factory, so its contents are knowable only once a plugin's `init` has run.
   * Everything else here is plain data, which is what lets `nextly generate:types`
   * build generated artifacts by reading the config alone — it loads no plugin
   * runtime and opens no database. A capability offered only through `services`
   * is therefore invisible to generation, and cannot appear in an import map, a
   * manifest, or generated types.
   *
   * Declaring the data here and registering FROM it at boot keeps one source for
   * both, so tooling and runtime cannot disagree about what a plugin provides.
   *
   * Keyed by consumer name rather than by capability so core stays out of it:
   * a page builder reads `declarations["@nextlyhq/plugin-page-builder"]` and
   * decides what its own shape means, exactly as it already does for the
   * service it hands back.
   *
   * @example
   * ```ts
   * contributes: {
   *   declarations: {
   *     "@nextlyhq/plugin-page-builder": { blocks: [pricingTable] },
   *   },
   * }
   * ```
   */
  declarations?: Record<string, unknown>;
  /**
   * @experimental The plugin's schedules: each runs one of its jobs once per
   * window of a cron expression ({@link PluginSchedule}). A schedule that
   * cannot run (an invalid cron or time zone, a job the plugin does not
   * declare) stops the installation from starting, naming the plugin. An
   * entry in the earlier {@link ScheduledTask} shape is mapped to this one
   * with a deprecation notice, or, when it cannot be, not run, with a notice.
   */
  schedules?: Array<PluginSchedule | ScheduledTask>;
  /** @experimental Custom email providers, registered into the provider registry. */
  emailProviders?: PluginEmailProvider[];
  /** @experimental Email templates, seeded idempotently into the DB on boot. */
  emailTemplates?: PluginEmailTemplate[];
  /** @experimental Custom field types — registry seam mapping to a storage primitive + admin component. */
  fieldTypes?: PluginFieldType[];
  /**
   * @experimental Custom event names this plugin may emit. No first-party
   * plugin declares custom events yet.
   *
   * `durable: true` makes an event one the plugin records with the work that
   * emits it, for core to deliver to each durable subscriber until it
   * succeeds. Only an event declared so may be emitted durably.
   */
  events?: Array<{ name: string; durable?: boolean }>;
  /**
   * @public The plugin's own Inbox kinds, each declared with
   * `defineNoticeKind` from `@nextlyhq/plugin-sdk`: what it is for (`activity`,
   * listed in For you, or `operational`, an alert listed in Alerts), the
   * permission a person must hold to receive it, its default channels, its
   * words, and for an alert, how it is fixed. The plugin records and fixes
   * them through `ctx.notices`.
   *
   * Startup refuses, naming the plugin and the kind: an intent other than
   * those two, a key outside the plugin's admin slug and a dot or in one of
   * core's namespaces, a key declared twice, an audience that isn't one of
   * the site's permissions, a kind that sets `critical`, and more than 10
   * kinds.
   */
  notices?: AnyPluginNoticeKind[];
  /**
   * @experimental The emails this plugin may send the site's owners (its super
   * admins), each declared with `defineSuperAdminEmail` from
   * `@nextlyhq/plugin-sdk`: its event, what happened (`label`), why owners must
   * know (`why`), and how many may go in 24 hours (`perDay`, 1 to 3). Declaring
   * one is what creates `ctx.notify`; owners see each in Settings, where they
   * can turn it off.
   *
   * Startup refuses, naming the plugin and the place in the list: an event
   * that isn't lowercase letters, digits and hyphens (1 to 48), one declared
   * twice, a label or reason missing or on more than one line, a `perDay`
   * outside 1 to 3, and more than 5 events.
   */
  superAdminEmails?: SuperAdminEmailDeclaration[];
  /**
   * @experimental The kinds of connection this plugin keeps on people's
   * behalf, such as apps they approved: listed and revoked with the site's own
   * at `/api/ai-access/connected`. Each answers which connections stand and
   * ends the ones it is told to; who may see and end them is Nextly's to
   * decide, before the plugin is asked.
   *
   * Startup refuses, naming the plugin and the place in the list: a name that
   * isn't lowercase letters, digits and hyphens (1 to 48) or is declared
   * twice, a title or a kind's words missing or on more than one line, no kind
   * or more than 10, and a missing function.
   */
  connections?: PluginConnectionSource[];
  /**
   * @experimental The admin's strings this plugin's components show, by
   * interface language and then by key: `{ en: { "acme-shop.cart.title": "Cart" } }`.
   *
   * Each key begins with the plugin's admin slug and a dot. Startup refuses
   * a key outside that namespace, a malformed key or language, a value that is
   * not text, and a key another plugin already declares. The admin's own keys
   * begin with `nextly.`, which no plugin's may, so a plugin slugged `nextly`
   * can declare none. English is the fallback for a key a language lacks.
   */
  translations?: PluginTranslations;
  /**
   * @experimental Webhook event types this plugin declares, which an
   * endpoint may subscribe to beside core's. Distinct from `events`, which are
   * the plugin's own in-process bus events and never leave the server.
   *
   * Each `type` begins with the plugin's admin slug and a dot, and is written
   * as lower-case segments separated by dots, such as `"acme-shop.order.paid"`
   * for `@acme/shop`.
   * Checked at startup, which refuses a type outside that namespace, one of
   * core's, one declared twice, or one that is malformed.
   */
  webhookEvents?: PluginWebhookEventType[];
  /**
   * @public HTTP routes, namespaced under `/plugins/<name>` beneath wherever the
   * app mounts the Nextly handler (`/admin/api` in a scaffolded project).
   */
  routes?: PluginRoute[];
  /**
   * @experimental Handlers the site's Proxy asks about every request it
   * matches, before the page is served (`createNextlyProxy` from
   * `nextly/runtime`, called from the app's `proxy.ts`). A handler may answer
   * the request, as a redirect does, set headers on whatever is served, or
   * pass headers on to the page's render. Checked at startup: each needs a
   * name, unique within the plugin, and a `handle` function.
   */
  proxy?: PluginProxyHandler[];
  /**
   * @public Admin UI contributions: menu, pages + settings and per-collection
   * view overrides. Dashboard widgets are declared under `dashboard`, not
   * here. `PluginAdminContributions` documents each.
   */
  admin?: PluginAdminContributions;
  /**
   * @experimental The plugin's dashboard: widgets declared with
   * `defineWidget()`, which core checks at startup with every other
   * declaration, keeps on the server with their data code, and publishes to
   * the admin as data. The add panel offers its widgets, none is placed on a
   * dashboard on its own, and `alternatives` offers one in a built-in's
   * place, which the site config decides. The one way a plugin adds a widget:
   * startup refuses a plugin that still carries `admin.widgets` or
   * `widgetSources`, the older keys, naming this one.
   */
  dashboard?: DashboardContribution<W>;
  /**
   * @experimental Auth extensibility: auth-flow hooks, challenge
   * definitions, and auth-page UI. Strategies are app-opt-in (defineConfig
   * `auth.strategies`), not here.
   */
  auth?: PluginAuthContributions;

  /**
   * @experimental The shape of this plugin's configuration, as a zod object.
   *
   * Declaring it is what creates `ctx.settings`: a plugin with no declared
   * schema has nowhere to store settings, rather than an untyped bag. Keys
   * listed in `capabilities.secrets` are encrypted at rest and never returned
   * to the browser.
   */
  settings?: ZodObject<ZodRawShape>;

  /**
   * @experimental The permission an operator needs to change this plugin's
   * settings, in place of core's `update-settings`: a payment provider's keys,
   * say, kept to the roles that handle payments.
   *
   * It must be one of this plugin's own `permissions`, so a misspelt name
   * fails the boot rather than leaving the settings changeable by the
   * super-admin alone. Holding it also lets an operator read the settings,
   * without which the page the grant is for would not load.
   */
  settingsPermission?: PermissionSlug;

  /**
   * @experimental The audit events this plugin writes, and the metadata keys
   * each may carry.
   *
   * Declaring them is what allows them: `ctx.audit.write` drops a kind or a
   * key that is not here. The trail retains rows and some of them name nobody,
   * so what can enter it has to be bounded rather than left to each plugin.
   *
   * Every kind must begin with the plugin's own admin slug, so one plugin
   * cannot write rows that read as another's.
   */
  audit?: PluginAuditDeclaration;

  /**
   * @experimental Named seams this plugin publishes for others to extend.
   *
   * Declaring a point is what makes it discoverable and collision-checked. A
   * seam that exists only as a string in one plugin's code cannot be found by
   * the plugin that wants to extend it, and two plugins can pick the same name
   * without either noticing.
   *
   * `kind` decides how it runs. A `filter` transforms a value and is
   * error-isolated. An `action` is an ordered side effect. A `decision` is a
   * VETO, and is the only one that fails closed — see `ctx.filters.decide`.
   */
  hookPoints?: PluginHookPointDeclaration[];

  /**
   * @experimental Kinds of signed-in person this plugin defines: a shop's
   * customers, a site's members, anyone who signs in without being staff.
   *
   * Each is named `<plugin>:<name>`, where `<plugin>` is this plugin's admin
   * slug. Core calls a kind's resolver only where an entry point asks for
   * that kind: a route declaring `principal`, `ctx.principals.fromRequest`
   * or `nextly.principals.fromRequest`. No staff path ever does, so such a
   * person never reaches the admin, holds no role and no permission, and is
   * never taken for a staff user. The app refuses to start on a kind whose
   * name, attributes or resolver cannot be used, or whose full name another
   * plugin's kind already holds.
   */
  principals?: PrincipalKindContribution[];

  /**
   * @experimental Named limit rules this plugin's `ctx.limits` reserves on:
   * rolling windows, or a growing wait after attempts in a row.
   *
   * A rule is named here and used by name, so two calls can never count one
   * key under different numbers. The app refuses to start on a rule outside
   * the documented bounds, naming the plugin and the rule. Keys are the
   * plugin's own: no other plugin can name, read or spend them.
   */
  limits?: Record<string, LimitRule>;

  /**
   * @experimental How this plugin's own data goes into an archive (an export,
   * a backup) and comes back out of one (an import, a restore): its tables'
   * rows a page at a time and back with an ID map, each column's label, what
   * it rebuilds rather than archives, and the references its field types
   * hold. Its collections and Singles go into archives like any other
   * content without it. A plugin that keeps tables of its own and declares
   * none of this is listed as "not included" wherever an archive says what
   * it holds. See {@link PluginArchiveDeclaration}.
   */
  archive?: PluginArchiveDeclaration;
}

/**
 * @experimental `contributes.audit`: the kinds a plugin writes, and the
 * filters it adds to the Activity log.
 */
export interface PluginAuditDeclaration {
  /**
   * Each kind with the metadata keys it may carry and, together, the Type its
   * rows are filed under and a label in plain words. A kind declared without
   * them is filed under "Data and system" by its raw name; once any kind gives
   * them, every kind must, or the app refuses to start.
   */
  kinds: PluginAuditKindDeclaration[];
  /**
   * @experimental Filters this plugin adds to the Activity log's agent
   * filter, each matching one of the columns that record who stood behind a
   * row (the agent's name, the credential, the door, the agent session). The
   * log's read takes each as `<plugin>.<name>`. A filter on any other column
   * is refused when the app starts.
   */
  filters?: PluginAuditFilterDeclaration[];
}

/** @experimental One entry of `contributes.hookPoints`. */
export interface PluginHookPointDeclaration {
  /** Must start with the plugin's own admin slug, and be unique across all plugins. */
  name: string;
  kind: "filter" | "action" | "decision";
  /**
   * In development, payloads are checked against this and a mismatch warns
   * once. For a `decision`, the payload is the context being decided.
   */
  payload?: ZodTypeAny;
  description?: string;
}
