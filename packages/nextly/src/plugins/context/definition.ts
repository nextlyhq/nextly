/**
 * `PluginDefinition`: what a plugin declares, and the capabilities it
 * asks for.
 */

import type { CollectionConfig } from "../../collections/config/define-collection";
import type { NextlyServiceConfig } from "../../di/register";
import type { AnyWidget } from "../../domains/widgets/declaration/define-widget";
import type { PluginContributions } from "../contributions";
import type { PluginCategory } from "../plugin-categories";

import type { PluginAdminConfig } from "./admin";
import type { PluginContext } from "./surface";

// ============================================================
// Plugin Definition Interface
// ============================================================

/**
 * Plugin definition interface.
 *
 * Defines the structure of a Nextly plugin. Plugins can:
 * - Initialize with access to PluginContext
 * - Transform configuration before services are registered
 *
 * @example
 * ```typescript
 * import { definePlugin } from 'nextly';
 *
 * export const auditLogPlugin = definePlugin({
 *   name: 'audit-log',
 *   version: '1.0.0',
 *
 *   async init(nextly) {
 *     // Log all create/update/delete operations
 *     const logOperation = async (context) => {
 *       nextly.logger.info('Audit', {
 *         collection: context.collection,
 *         operation: context.operation,
 *         user: context.user?.id,
 *         timestamp: new Date().toISOString(),
 *       });
 *     };
 *
 *     nextly.hooks.on('afterCreate', '*', logOperation);
 *     nextly.hooks.on('afterUpdate', '*', logOperation);
 *     nextly.hooks.on('afterDelete', '*', logOperation);
 *   }
 * });
 * ```
 *
 * `W` is the plugin's dashboard widgets, which `definePlugin` infers from `contributes.dashboard`
 * so a site's config, and the admin component map generated from it, can see each one's id,
 * component path and props. It defaults to any widget, which is today's type: a plugin written
 * as a plain object, or in JavaScript, means exactly what it meant.
 */
export interface PluginDefinition<W extends AnyWidget = AnyWidget> {
  /**
   * Unique plugin name.
   * Used for identification and error messages. `app`, in any letter case, is
   * reserved: the site's own permissions are stored under that owner, and a
   * plugin's under its name, so a plugin named `app` is refused at startup.
   */
  name: string;

  /**
   * Plugin semver version.
   * Required so that other plugins' `dependsOn` ranges can be checked.
   */
  version: string;

  /**
   * @public Author shown in the admin plugins list (a person or an
   * organization). Convention: mirror the package.json `author` value.
   */
  author?: string;

  /**
   * @public Homepage URL, linked from the admin plugin detail page.
   * Convention: mirror the package.json `homepage` value.
   */
  homepage?: string;

  /**
   * @public Source repository URL, linked from the admin plugin detail page.
   * Convention: mirror the package.json `repository` URL.
   */
  repository?: string;

  /**
   * @public Documentation URL, when the docs live somewhere other than the
   * homepage. Omit if `homepage` already points at the docs.
   */
  docsUrl?: string;

  /**
   * @public SPDX license identifier (e.g. `"MIT"`), shown on the admin plugin
   * detail page. Convention: mirror the package.json `license` value.
   */
  license?: string;

  /**
   * @public Category the admin plugins list groups and filters by.
   * A controlled vocabulary rather than free text so filtering stays useful.
   */
  category?: PluginCategory;

  /**
   * @public Free-form descriptive tags, shown on the admin plugin detail
   * page. Unlike `category` these are not used for filtering.
   */
  tags?: string[];

  /**
   * @public Core-compatibility range, boot-checked. May span majors,
   * e.g. `'^1 || ^2'`. Prereleases (alpha/beta) count as in-range.
   */
  nextly: string;

  /**
   * @experimental Required plugin dependencies → version range.
   * Plugins are topologically sorted so dependencies initialize first.
   */
  dependsOn?: Record<string, string>;

  /**
   * @experimental Enhance-if-present dependencies → version range.
   * Absent optional deps are fine; present-but-incompatible fails fast.
   */
  optionalDependsOn?: Record<string, string>;

  /**
   * @experimental Default `true`. `false` skips behavior (init/hooks/events/
   * routes/admin) but STILL applies declarative schema. Behavior-skip is
   * wired.
   */
  enabled?: boolean;

  /**
   * @experimental That this plugin sends email, and why, in a few words a
   * site's owner reads in the setup card's email step ("your forms need it").
   * Its package declaration says the same (`sendsEmail`), and the declaration
   * check compares the two.
   */
  sendsEmail?: { reason: string };

  /**
   * @experimental What this plugin may do beyond its own tables and routes.
   *
   * A reviewable contract rather than a sandbox: Nextly runs plugins as
   * trusted code, and this makes their reach legible before installation. The
   * runtime surfaces read it — `ctx.fetch` exists only for a plugin that
   * declared the hosts it calls.
   */
  capabilities?: PluginCapabilities;

  /** @experimental Capability names this plugin implements, e.g. "auth-provider". */
  provides?: string[];

  /**
   * @experimental Capability → the semver range a providing plugin must
   * satisfy, matched against THAT PLUGIN's version.
   *
   * Checked at boot; it does not order initialisation. A plugin that needs
   * another to have run its `init` first says so with `dependsOn`.
   */
  requires?: Record<string, string>;

  /**
   * @experimental The version of this plugin's own schema, as a positive
   * integer.
   *
   * Validated as a positive integer at resolve time, and recorded — it is NOT
   * yet compared against what a database has applied, because no plugin
   * migration state exists to compare it with. A plugin can therefore boot at
   * a newer code version than its tables, which is exactly the case this field
   * will stop once that state does exist. Described here as what it does
   * rather than what it is for, because a contract nothing enforces reads to a
   * plugin author as a guarantee.
   */
  schemaVersion?: number;

  /**
   * @public Declarative contributions — introspectable without running
   * the plugin. Consumed incrementally by later phases. See {@link PluginContributions}.
   */
  contributes?: PluginContributions<W>;

  /**
   * Collections provided by this plugin.
   *
   * @deprecated Prefer `contributes.collections` (wired by the schema pipeline in
   * P2). Still read by the admin sidebar (routeHandler) — kept for backward
   * compatibility and merged today via the plugin's own `setup` transformer.
   */
  collections?: CollectionConfig[];

  /**
   * Admin configuration for sidebar placement and plugin metadata.
   *
   * Controls where the plugin's items appear in the sidebar (placement/order)
   * and its appearance + settings-page blurb. This is **complementary** to
   * `contributes.admin`: `admin` = placement & appearance; `contributes.admin`
   * = the declarative menu/pages/settings/views surface. Both are retained.
   */
  admin?: PluginAdminConfig;

  /**
   * @public Escape-hatch config transformer; all `setup`s run before any
   * `init`. Don't mutate the config — spread and return a new object.
   *
   * @param config - Current configuration
   * @returns Modified configuration
   */
  setup?: (config: NextlyServiceConfig) => NextlyServiceConfig;

  /**
   * @public Plugin initialization function.
   *
   * Called after all services are registered.
   * Receives PluginContext for service access and hook registration.
   *
   * @param context - PluginContext with services, db, logger, events, config, hooks
   */
  init?: (context: PluginContext) => Promise<void> | void;

  /**
   * @experimental Runs once per boot, after EVERY plugin's `init` and after
   * routes are registered.
   *
   * `init` cannot see the finished system: plugins initialise in dependency
   * order, so anything a plugin does there observes only the part of the boot
   * that has already happened. A plugin that wants to read the assembled
   * picture — every route, every contributed service — does it here.
   *
   * A throw fails boot, exactly as one from `init` does: a plugin that cannot
   * finish starting has not started.
   */
  onReady?: (context: PluginContext) => Promise<void> | void;

  /**
   * @experimental Runs when the plugin is INSTALLED, after its migrations.
   *
   * Never called during an ordinary boot, so it is the right place for
   * one-time setup — seeding a row, registering with an external service —
   * that would otherwise run on every start. Must be idempotent regardless: an
   * install can be retried after a failure part-way through.
   */
  onInstall?: (context: PluginContext) => Promise<void> | void;

  /**
   * @experimental Runs when the plugin is UNINSTALLED, before its down
   * migrations, so its tables are still readable.
   *
   * `keepData` tells it which kind of uninstall this is: with data kept, the
   * tables survive and an external deregistration may still be wanted; without
   * it, this is the last moment anything can read them.
   */
  onUninstall?: (
    context: PluginContext,
    opts: { keepData: boolean }
  ) => Promise<void> | void;

  /**
   * @experimental Runs after a completed `nextly migrate` (and
   * `nextly migrate:fresh`): every migrate that leaves nothing pending, after
   * its schema, access and other post-schema steps. Never at a boot, never in
   * a dry run, and not when `--step` leaves migrations pending.
   *
   * The place for work a deploy owes once the schema is in step and that no
   * request should wait for, such as filling an index for content that
   * existed before it. `run.applied` counts the migrations this run applied,
   * 0 when it found nothing to apply: the hook runs either way.
   *
   * It runs after migrate's lock is released, so two migrates (or a migrate
   * and a running app) can run it at the same time: it must be idempotent and
   * safe when run twice at once. A throw makes the command exit non-zero once
   * every plugin's hook has run; the schema it applied stays applied, and
   * running `nextly migrate` again runs the hook again.
   */
  onMigrate?: (
    context: PluginContext,
    run: { applied: number }
  ) => Promise<void> | void;

  /**
   * @public Teardown on shutdown / HMR / test teardown.
   * Invocation is wired.
   */
  destroy?: (context: PluginContext) => Promise<void> | void;

  /**
   * @experimental Framework-owned entity remap. Rename this plugin's
   * contributed entity slugs at registration — declared slug → new slug — to
   * avoid collisions or match house naming. Returns a NEW definition; the
   * plugin keeps working because it references its own entities via `ctx.self`.
   *
   * @example
   * ```ts
   * defineConfig({ plugins: [formBuilder().plugin.rename({ forms: "contact-forms" })] })
   * ```
   */
  rename?: (map: Record<string, string>) => PluginDefinition<W>;

  /**
   * @internal Accumulated declared-slug → new-slug map from `rename()`.
   * Consumed by the schema fold (renames merged slugs + the plugin's own
   * `relationTo`) and by `resolvePluginSelf` (builds `ctx.self`). Not for
   * plugin authors to set directly.
   */
  renameMap?: Record<string, string>;
}

/**
 * @experimental What a plugin declares it may do beyond its own tables and
 * routes: `PluginDefinition.capabilities`.
 */
export interface PluginCapabilities {
  /**
   * Hosts `ctx.fetch` may reach: an exact hostname or one leading `*.`
   * wildcard. Absent means `ctx.fetch` is not available at all.
   *
   * `timeoutSeconds` is how long one request may take, redirects included: a
   * whole number from 1 to 300, 30 when left out. The host's own function
   * limit still applies, so a long model call belongs in a background job.
   */
  net?: { outbound: string[]; timeoutSeconds?: number };
  /**
   * Declares that the plugin runs raw SQL. Default false. Without it,
   * `ctx.db.raw` has no `execute` or `run`; with it, `ctx.db.raw` is the live
   * Drizzle instance. The app must also list the plugin in
   * `db.rawSqlPlugins`, or the boot refuses, naming the line to add. A
   * reviewed grant, not an enforced boundary.
   */
  db?: { rawSql?: boolean };
  /**
   * Settings key paths stored encrypted and redacted on read, dot-separated
   * for nested values (`providers.google.clientSecret`).
   */
  secrets?: string[];
  /**
   * `login: true` lets the plugin finish logins with
   * `ctx.auth.completeLogin`, which signs in whichever account it names.
   * Its strategy names must begin with `<plugin-slug>:`.
   *
   * Declaring it is not enough: the app must also list the plugin in
   * `auth.loginPlugins`, or the boot refuses, naming the line to add. A
   * `determineUser` auth hook counts as this capability too, since it decides
   * who is signed in.
   */
  auth?: { login?: boolean };
  /**
   * `publicDocuments: true` gives the plugin `ctx.publicDocuments`, to fetch
   * one public document (a JSON file a service publishes about itself) from
   * an address the plugin is handed rather than one its manifest names:
   * a GET over https to port 443, `Accept` as its only header, no redirect
   * followed, the name's every address judged public and the request pinned
   * to one of them, within a size and a time limit it may only lower.
   *
   * The app must also list the plugin in `security.publicDocumentPlugins`,
   * or the boot refuses, naming the line to add: the address is chosen by
   * whoever hands it to the plugin, so the site's own review decides which
   * plugins may make the site fetch it. Without both, `ctx.publicDocuments`
   * is undefined. `@experimental`.
   */
  publicDocuments?: boolean;
}
