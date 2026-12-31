/**
 * `PluginDefinition`: what a plugin declares, and the capabilities it
 * asks for.
 */

import type { CollectionConfig } from "../../collections/config/define-collection";
import type { NextlyServiceConfig } from "../../di/register";
import type { AnyWidget } from "../../domains/widgets/declaration/define-widget";
import type { PluginAuthContributions } from "../auth-contributions";
import type { PluginContributions } from "../contributions";
import type { PluginCategory } from "../plugin-categories";
import type { ConsentKey } from "../plugin-consent";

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
   * @experimental Parts of the plugin that come only where the app lists it.
   *
   * Each key is one of the capabilities the app lists plugins for, `rawSql`
   * (`db.rawSqlPlugins`), `login` (`auth.loginPlugins`) or `aiAppPasses`
   * (`auth.aiAppPassPlugins`), and its part holds what the plugin does with
   * that capability. Core merges the part into the plugin where the app lists
   * it. Where it doesn't, the part is left out and the plugin starts as if it
   * had never declared it, so one package serves a site that wants the
   * capability and one that doesn't, and `nextly.config.ts` decides.
   * `nextly plugins info` names each part and the line that turns it on.
   *
   * A part may hold its own tables and their migrations, routes, jobs,
   * schedules, run kinds, services, limits, connections, audit kinds and auth hooks
   * ({@link PluginAllowedPart}); everything else belongs in the plugin itself,
   * and a part that brings it is refused. See {@link PluginAllowedPart} for
   * why nothing the site's own migrations carry can stand in one.
   *
   * @example
   * ```ts
   * definePlugin({
   *   name: "@acme/ai-door",
   *   version: "1.0.0",
   *   nextly: ">=1.0.0",
   *   contributes: { routes: [status] },
   *   whenAllowed: {
   *     aiAppPasses: {
   *       capabilities: { auth: { aiAppPasses: true } },
   *       contributes: { routes: [authorize, token] },
   *       init: ctx => ctx.auth.aiAppPasses?.registerAudience("/mcp"),
   *     },
   *   },
   * });
   * ```
   */
  whenAllowed?: PluginAllowedParts;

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

/** @experimental A plugin's optional parts, by the capability each is for: `PluginDefinition.whenAllowed`. */
export type PluginAllowedParts = { [K in ConsentKey]?: PluginAllowedPart };

/**
 * @experimental One optional part of a plugin (`PluginDefinition.whenAllowed`),
 * merged into the plugin where the app lists it for the part's capability.
 *
 * Its `contributes` are added after the plugin's own. A name the plugin itself
 * already uses, for a limit, a service or an auth hook, is refused rather than
 * replaced.
 */
export interface PluginAllowedPart {
  /**
   * The version of the part's own tables, as `PluginDefinition.schemaVersion`.
   * The site needs `nextly migrate` once after the line is added: a production
   * start waits for it, naming the command.
   */
  schemaVersion?: number;
  /** The capability the part is named for, and no other. */
  capabilities?: PluginCapabilities;
  /** What the part brings. */
  contributes?: PluginAllowedPartContributions;
  /**
   * Runs once at each start, right after the plugin's own `init`. A throw
   * fails the start, as one from the plugin's own `init` does.
   */
  init?: (context: PluginContext) => Promise<void> | void;
}

/**
 * @experimental What a part may contribute (`PluginAllowedPart.contributes`).
 *
 * Nothing here enters the site's own migrations or its roles, which can't
 * follow a line in `nextly.config.ts` that comes and goes: a collection, a
 * Single, a field group, a permission, a role, or a field or column on other
 * content belongs in the plugin itself. The part's own tables stand apart from
 * the site's migrations, so taking the line out leaves them and their rows in
 * place, and putting it back finds them.
 */
export interface PluginAllowedPartContributions {
  /**
   * The part's own tables and the modules that make them. Only one place in a
   * plugin may bring tables, the plugin itself or one part: modules run in the
   * order of their names, which two lists could not keep.
   */
  schema?: Pick<
    NonNullable<PluginContributions["schema"]>,
    "prefix" | "tables" | "migrations"
  >;
  routes?: PluginContributions["routes"];
  jobs?: PluginContributions["jobs"];
  schedules?: PluginContributions["schedules"];
  /**
   * The part's own run kinds. While the line is out, a run of one waits as it
   * is, and goes on once the line is back.
   */
  runKinds?: PluginContributions["runKinds"];
  services?: PluginContributions["services"];
  limits?: PluginContributions["limits"];
  /** Listed while the part is on; a site without the part has no such list. */
  connections?: PluginContributions["connections"];
  audit?: PluginContributions["audit"];
  auth?: Pick<PluginAuthContributions, "hooks" | "challenges">;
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
   *
   * `aiAppPasses: true` gives the plugin `ctx.auth.aiAppPasses`, to open a
   * door for AI apps: core issues and checks passes that act for the person
   * who consents to each one. The app must list the plugin in
   * `auth.aiAppPassPlugins` too, or the boot refuses, naming the line to add.
   * Without it, `ctx.auth.aiAppPasses` is undefined. `@experimental`.
   */
  auth?: { login?: boolean; aiAppPasses?: boolean };
}
