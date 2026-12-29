/**
 * Resolving the config a boot runs with: plugins and their config
 * transformers, preview and email retention defaults, and the checks on
 * what plugins contribute.
 */

import { assertOpensIn } from "../../collections/config/opens-in";
import {
  aiLockSnapshot,
  aiPluginsForStart,
  aiQuietNotice,
  aiQuietPlugins,
  type AILockSources,
  type AIQuiet,
} from "../../domains/ai/ai-switch";
import { SYSTEM_PERMISSIONS } from "../../domains/auth/services/permission-seed-service";
import { emailRetentionAfterTransform } from "../../domains/email/retention-config";
import { resolvePreviewRoute } from "../../domains/preview/route-config";
import { assertConfiguredPublicAddresses } from "../../domains/public-addresses/distinct-public-addresses";
import {
  clearFieldTypes,
  registerFieldType,
  withoutDisabledBehavior,
} from "../../domains/schema/field-types/field-type-registry";
import { NextlyError } from "../../errors/nextly-error";
import { maskingServiceLogger } from "../../observability/mask-emails";
import {
  collectAITasks,
  type RegisteredAITask,
} from "../../plugins/ai-tasks/registry";
import { getCoreVersion } from "../../plugins/core-version";
import { warnUndescribedPlugins } from "../../plugins/describe-check";
import {
  reportUserMenuItemProblems,
  reportUserMenuOverflow,
} from "../../plugins/header-item";
import { warnHyphenatedActions } from "../../plugins/permissions/action-hyphen-check";
import {
  collectCustomPermissions,
  collectUnresolvedPermissionTargets,
} from "../../plugins/permissions/collect-permissions";
import { withWithheldConfig } from "../../plugins/plugin-config-view";
import {
  bootPluginConsent,
  type PluginGrants,
  privateHostsNotices,
  setupTransformerInput,
  unmatchedConsentWarnings,
} from "../../plugins/plugin-consent";
import type { PluginDefinition } from "../../plugins/plugin-context";
import { reportPluginLandingWarnings } from "../../plugins/plugin-landing";
import { reportPluginPanelWarnings } from "../../plugins/plugin-panel";
import {
  collectProxyHandlers,
  type CollectedProxyHandler,
} from "../../plugins/proxy/proxy-registry";
import {
  resolveDeclaredPlugins,
  resolveTransformedPlugins,
} from "../../plugins/resolve";
import { collectRoles } from "../../plugins/roles/collect-roles";
import {
  collectPluginRoutes,
  type CollectedRoute,
} from "../../plugins/routes/collect-routes";
import {
  applyPluginSchemaContributionsDeferred,
  type LeftAloneExtend,
} from "../../plugins/schema/apply-contributions";
import {
  collectUnresolvedRelationTargets,
  validateCrossPluginRelations,
} from "../../plugins/schema/validate-relations";
import { extendTargetUnknownError } from "../../plugins/schema-error";
import { breachedPasswordsWarnings } from "../../plugins/security/breached-passwords";
import { assertSettingsPermissionsOwned } from "../../plugins/settings-permission";
import { assertFieldTypeSettings } from "../../plugins/validate-field-type-settings";
import { assertNoticeAudiencesExist } from "../../plugins/validate-notice-kinds";
import { consoleLogger } from "../../services/shared";
import type { Logger } from "../../services/shared";
import { assertNoLegacyFieldGroupKey } from "../../shared/legacy-field-group-key";
import { assertPluginFieldDeclarations } from "../../shared/lib/assert-plugin-field-declarations";
import { configurationProblems } from "../../shared/lib/config-problems";

import {
  codedPluginStartError,
  pluginStartMessage,
} from "./plugin-start-error";
import type { NextlyServiceConfig } from "./service-config";

// ============================================================
// Registration Phases
// ============================================================

/** The plugin extends deferred to Builder entities by the contribution fold. */
export type DeferredExtends = ReturnType<
  typeof applyPluginSchemaContributionsDeferred
>["deferredExtends"];

/** The boot's config after plugin `setup` transformers and the fold. */
interface ResolvedBootConfig {
  transformedConfig: NextlyServiceConfig;
  transformedPlugins: PluginDefinition[];
  deferredExtends: DeferredExtends;
  /** What `resolveBootPlugins` granted the plugins of `transformedConfig`. */
  pluginGrants: PluginGrants;
  /** Configured types a plugin scope left as they were; warned of at boot. */
  leftAlone: LeftAloneExtend[];
  /** The AI lock's sources, copied before any plugin's `setup` ran. */
  aiLock: AILockSources;
  /** The plugins the lock keeps quiet, as `resolveBootPlugins` judged them. */
  aiQuiet: AIQuiet;
}

/**
 * Resolve, transform and re-resolve the plugin list, fold the plugins'
 * declarative schema contributions into the config, and re-derive the
 * settings a transformer may have changed.
 */
export async function resolveBootConfig(
  config: NextlyServiceConfig
): Promise<ResolvedBootConfig> {
  assertNoLegacyFieldGroupKey(config, "registerServices");

  // ----------------------------------------
  // Layers 0a/0b: resolve, transform and re-resolve the plugin list
  // ----------------------------------------
  const {
    config: transformedSetupConfig,
    grants: pluginGrants,
    aiLock,
    aiQuiet,
  } = await resolveBootPlugins(config);
  const transformedPlugins = transformedSetupConfig.plugins ?? [];

  // ----------------------------------------
  // Layer 0c: Fold declarative plugin schema contributions
  // ----------------------------------------
  // Merge `contributes.{collections,singles,components}` into the config so the
  // downstream registry/sync/migration machinery treats them like ordinary
  // code-first entities. Runs over ALL resolved plugins (incl. disabled ones,
  // whose schema still applies) and fails fast on plugin-involved slug
  // collisions. The CLI applies the SAME fold (config-loader.ts) so both paths
  // agree. `extend`/relation targets that aren't code/plugin entities are
  // DEFERRED here (candidate Builder-made collections) and finalized after the
  // DB is reachable below — this is how extending/relating to a Builder
  // collection works.
  //
  // Published before the fold, because the fold already decides where translatable values are
  // stored: a transform of another plugin's entity is refused when it changes that. The schema
  // registry registers no table before this either, and the choice is made here once: a reload
  // refuses to change it. A site restarted over the database it laid out would otherwise register
  // its tables as if the setting were off, naming translatable columns its main tables lack.
  const {
    config: contributedConfig,
    deferredExtends,
    leftAlone,
  } = applyPluginSchemaContributionsDeferred(
    transformedSetupConfig,
    transformedPlugins
  );

  return {
    transformedConfig: withResolvedPreview(
      withEffectiveEmailRetention(contributedConfig)
    ),
    transformedPlugins,
    deferredExtends,
    pluginGrants,
    leftAlone,
    aiLock,
    aiQuiet,
  };
}

/**
 * The config with its flattened `emailRetention` re-resolved from the
 * TRANSFORMED nested block, because a `setup` transformer may have replaced
 * it. The flattened `emailRetention` was computed by `sanitizeConfig` BEFORE
 * any transformer ran, so a plugin returning
 * `email: { ...config.email, retention: false }` left the two representations
 * disagreeing — and every reader takes the flattened one, so the plugin's
 * keep-forever decision was silently overruled by the original 90-day default.
 *
 * UNCONDITIONAL when a nested block exists, and that is the whole point. An
 * earlier version only recomputed when the flattened field was ABSENT, which
 * is exactly backwards: on the ordinary `defineConfig()` path sanitization
 * always populates it, so the guard was false precisely in the case the
 * recomputation exists for. A derived value has to be recomputed wherever its
 * SOURCE can change, not wherever it happens to be missing.
 *
 * The cost is that an `emailRetention` passed directly to `registerServices`
 * alongside an `email` block is superseded by that block. The nested form is
 * the one a transformer can speak for, and a caller supplying both has stated
 * the same setting twice.
 */
function withEffectiveEmailRetention(
  config: NextlyServiceConfig
): NextlyServiceConfig {
  if (config.email === undefined) return config;
  return {
    ...config,
    emailRetention: emailRetentionAfterTransform(
      config.email,
      config.emailRetention
    ),
  };
}

/**
 * The config with its preview mount resolved HERE, on the transformed config,
 * for the reason `withEffectiveEmailRetention` gives and for one more: this is
 * the object the container serves, so it is the only value a link is ever
 * built from. A `setup` transformer may add or replace `preview`, and a check
 * that ran before them would vouch for a mount the plugin then changed — the
 * same shape as the `emailRetention` divergence.
 *
 * It normalises as well as validates, so the mount the container carries is
 * the mount the link uses, rather than two readings of one string that a
 * trailing slash can separate. An invalid one stops the boot, where whoever
 * can fix the configuration is still the person reading the message — rather
 * than at an editor's click, where they are not.
 */
function withResolvedPreview(config: NextlyServiceConfig): NextlyServiceConfig {
  if (config.preview === undefined) return config;
  return {
    ...config,
    preview: {
      ...config.preview,
      route: resolvePreviewRoute(config.preview),
    },
  };
}

/** What the pre-connection validation leaves for the boot to settle later. */
interface ValidatedBootContributions {
  unresolvedRelations: ReturnType<typeof collectUnresolvedRelationTargets>;
  unresolvedPermissions: ReturnType<typeof collectUnresolvedPermissionTargets>;
  pluginBootContributions: PluginBootContributions;
}

/**
 * Validate everything the plugins contribute that can be judged before the
 * adapter connects, and register their field types.
 */
export function validateBootContributions(
  transformedConfig: NextlyServiceConfig,
  transformedPlugins: PluginDefinition[],
  /** The configuration as the app declares it, before the plugins' setups. */
  declaredConfig: NextlyServiceConfig
): ValidatedBootContributions {
  // Collect every relationTo (code + plugin) that doesn't resolve to a merged
  // collection (or core target); require dependsOn for cross-plugin
  // relations. Builder-target relations stay in `unresolvedRelations` and are
  // finalized once Builder slugs are loaded from the DB (below).
  const unresolvedRelations =
    collectUnresolvedRelationTargets(transformedConfig);
  validateCrossPluginRelations(transformedPlugins);

  // Fail fast on invalid plugin-declared custom permissions. Validation
  // only here; the list is re-derived + seeded in runPostInitTasks.
  //
  // A plugin's settings permission is checked against the same list now,
  // before the adapter connects, so a misspelt or foreign one stops the boot
  // before first-run setup writes any schema. Only the Schema Builder's
  // entities are unknown here; `reconcileBuilderTargets` asks again once
  // they are loaded, for a lifecycle permission on one of them.
  assertSettingsPermissionsOwned(
    transformedPlugins,
    collectCustomPermissions(transformedConfig, transformedPlugins),
    []
  );
  // And each plugin Inbox kind's audience: a permission the site doesn't
  // have would boot, and the kind would reach nobody but super admins. Asked
  // of the config's entities only: a Schema Builder collection can be deleted
  // while the site runs, so no plugin's kind may be addressed by one.
  assertNoticeAudiencesExist(transformedPlugins, {
    collections: transformedConfig.collections,
    singles: transformedConfig.singles,
    core: SYSTEM_PERMISSIONS,
    collected: collectCustomPermissions(transformedConfig, transformedPlugins),
  });

  // The half of that check the config cannot answer. A CRUD action on a
  // resource the config does not define may name a Schema Builder collection,
  // whose permissions the seeder owns — or a resource the plugin owns
  // outright, which is ordinary and legal. Only the database tells them apart,
  // so the verdict waits for Builder slugs, the same way relation targets do.
  const unresolvedPermissions = collectUnresolvedPermissionTargets(
    transformedConfig,
    transformedPlugins
  );

  // Fail fast on a collection, or a Single, that opens in a view it does not
  // have: every link to it would lead nowhere. Asked of the merged
  // configuration against every plugin's views, disabled ones included.
  assertOpensIn(
    transformedConfig.collections,
    transformedPlugins,
    transformedConfig.singles
  );

  // Fail fast on role-bundle collisions. Validation only here; roles are
  // re-derived + seeded (resolving permission slugs→ids) in runPostInitTasks.
  collectRoles(transformedConfig, transformedPlugins);

  // Fail fast on contributed routes: a path or method that cannot be served,
  // an option that cannot mean what it says, or a collision. The fold is
  // pure, so it runs here, before the adapter connects — boot migrations, extension-table
  // creation and code-first syncs all run before `initializePlugins`, and a
  // configuration the boot is going to refuse must not change the database
  // first. The results are handed to `initializePlugins` rather than folded
  // again there.
  const pluginBootContributions: PluginBootContributions = {
    routes: collectPluginRoutes(transformedPlugins),
    // A proxy handler with no name or no `handle` fails the boot here too.
    proxy: collectProxyHandlers(transformedPlugins),
    // Fail fast on an AI task no run could complete (no name, a name taken
    // twice in one plugin, no input or output shape, no known role), for the
    // same reason. What this checks is what the start records, once the
    // plugins that start are known (`recordStartedAITasks`).
    aiTasks: collectAITasks(transformedPlugins),
  };

  registerPluginFieldTypes(transformedPlugins);

  // The app's own entities, judged by the rules that judge each one, as every command's load
  // judges them (`configurationProblems`), in the form the plugins' setups left them. Here, now
  // that the field types are registered and before any check below throws on one problem, so
  // the start names them all. An entity declared through `define*` stops the start before the
  // adapter connects. One written as a plain object was never judged at the start before: a
  // site serving one is told of each problem, with where and what to do, and starts as it did;
  // every command refuses it. So is a site whose problem keeps something from being made and
  // nothing from running (`startsAnyway`), which has always started: an upgrade must not stop it.
  // A plugin's contributions keep the checks of their own type below.
  const problems = configurationProblems(declaredConfig, transformedConfig);
  // Refused for an entity declared through `define*`, and for any rule across entities, which
  // `defineConfig` refused at import before. The refusal names the others too.
  if (
    problems.some(
      problem =>
        (problem.declaredByDefine && problem.startsAnyway !== true) ||
        problem.crossEntity === true
    )
  ) {
    const errors = problems.map(({ path, code, message }) => ({
      path,
      code,
      message,
    }));
    throw NextlyError.validation({
      errors,
      // Each problem in the line a failed start logs ("Nextly failed to
      // start." and this): no request receives this refusal, so its data is
      // printed nowhere, and the generic public message alone told a site
      // that would not start nothing about why.
      logMessage: [
        `The configuration has ${errors.length === 1 ? "a problem" : `${errors.length} problems`}:`,
        ...errors.map(
          problem => `  ${problem.path}: ${problem.message} (${problem.code})`
        ),
      ].join("\n"),
      logContext: { reason: "config-invalid" },
    });
  }
  for (const problem of problems) {
    (transformedConfig.logger ?? consoleLogger).warn(
      `[Nextly] Configuration problem at ${problem.path}: ${problem.message} Every nextly command refuses this configuration until it is fixed.`
    );
  }

  // Fail fast on a public address that breaks the template rule, or two
  // Singles at one address. Asked of the merged configuration, since a
  // plugin's types reach it without passing through `defineCollection` or
  // `defineSingle`, and a plugin must not take a page the site declares.
  // After the app's entities are judged, so a `define*` entity's address is
  // refused with its other problems rather than alone.
  assertConfiguredPublicAddresses(transformedConfig);

  // Now that the registry is populated, each plugin field type gets to check the
  // declarations that use it. A plugin's own contributions are raw configs — its
  // type is not registered when its module is evaluated, so they cannot go
  // through `defineCollection` — and nothing else on this path validates them.
  //
  // Only the type's own rules run, never the general config validators: those
  // would newly refuse pre-existing declarations that boot fine today, whereas a
  // rule that can fire here has to have been written against a field type in
  // this same process.

  assertPluginFieldDeclarations(transformedConfig);

  return {
    unresolvedRelations,
    unresolvedPermissions,
    pluginBootContributions,
  };
}

/**
 * Register plugin custom field types BEFORE schema sync, so the DDL
 * classifier (classifyFieldKind) maps each custom type to its storage
 * primitive. Declarative + schema-affecting, so registered for ALL plugins
 * (incl. disabled ones, whose schema still applies). Clear-and-rebuild per
 * boot; fail-fast on collision.
 */
function registerPluginFieldTypes(plugins: PluginDefinition[]): void {
  // A type's declared settings are checked before any type is registered, so
  // a malformed list refuses boot naming the plugin, not a panel control later.
  assertFieldTypeSettings(plugins);
  clearFieldTypes();
  for (const fieldTypePlugin of plugins) {
    for (const fieldType of fieldTypePlugin.contributes?.fieldTypes ?? []) {
      registerFieldType(withoutDisabledBehavior(fieldType, fieldTypePlugin));
    }
  }
}

/**
 * Name the boot's plugins, and warn about any without a description, and in
 * development about a landing a plugin or the site names wrongly or leaves
 * out, and about what a plugin's panel declares that the admin is not sent.
 */
export function logRegisteredPlugins(
  transformedConfig: NextlyServiceConfig,
  logger: Logger
): void {
  // A permission a route can never ask for right is told whoever declares it, the app included.
  warnHyphenatedActions(
    collectCustomPermissions(
      transformedConfig,
      transformedConfig.plugins ?? []
    ),
    transformedConfig,
    logger
  );
  if (!transformedConfig.plugins || transformedConfig.plugins.length === 0) {
    return;
  }
  const pluginNames = transformedConfig.plugins.map(p => p.name).join(", ");
  logger.info?.(`Registered plugins: ${pluginNames}`);

  // Beside the line that names them, because that line is the symptom: a
  // plugin with no description is one the admin can only ever show by its
  // package specifier. Warned rather than thrown — the omission is the
  // plugin author's and breaks nothing, and an operator cannot fix a
  // third-party package from their own config.
  warnUndescribedPlugins(transformedConfig.plugins, logger);
  // Beside it for the same reason: a malformed person's-menu item is left
  // out of the menu without a word otherwise.
  reportUserMenuItemProblems(transformedConfig.plugins, logger);
  // And which well-formed ones the admin moves to Help, past the menu's two.
  reportUserMenuOverflow(
    transformedConfig.plugins,
    transformedConfig.admin?.pluginOverrides,
    logger
  );

  // Once per start, here rather than in the admin metadata, which is built on
  // every request. Reported in development only and never thrown: the value
  // is already ignored everywhere, and a rail item that opens a menu item
  // still works.
  reportPluginLandingWarnings(
    transformedConfig.plugins,
    transformedConfig.admin?.pluginOverrides,
    process.env.NODE_ENV,
    logger
  );
  // And what a plugin's panel declares that the admin is not sent or can
  // never draw: a menu item for a page it does not register, a group, count
  // or badge naming nothing it declares or owns. Reported as the landing is,
  // for the same reasons, through the host's own logger.
  reportPluginPanelWarnings(
    transformedConfig.plugins,
    process.env.NODE_ENV,
    logger
  );
}

// ============================================================
// Orchestration Helpers
// ============================================================

/**
 * The contributed routes of the boot's plugin list, folded and validated
 * once, before the adapter connects, and registered by `initializePlugins`
 * once every plugin has a context. Its AI tasks are checked at the same point
 * and recorded once the plugins that started are known.
 */
export interface PluginBootContributions {
  routes: CollectedRoute[];
  proxy: CollectedProxyHandler[];
  /** Every enabled plugin's AI tasks, checked, as copies of their declarations. */
  aiTasks: RegisteredAITask[];
}

/**
 * The plugin list a boot uses: the configured plugins resolved, their `setup`
 * transformers run in resolved order, and the transformed list resolved again
 * in full. Fail-fast; nothing has connected to the database yet.
 *
 * Returns the transformed config and, beside it, the grants the resolved
 * list holds (`decidePluginGrants`). Every plugin context the boot builds
 * reads those grants, never a manifest.
 *
 * Exported for the boot's tests, which judge the consent rules on exactly the
 * config the boot hands its plugins without opening a database.
 */
export async function resolveBootPlugins(config: NextlyServiceConfig): Promise<{
  config: NextlyServiceConfig & { plugins: PluginDefinition[] };
  grants: PluginGrants;
  /**
   * The AI lock's sources as they stood before any plugin's `setup` ran, so
   * the lock the boot records after every `init` is the one the plugin list
   * was judged by.
   */
  aiLock: AILockSources;
  /**
   * The plugins the final list keeps quiet for the lock, judged once here
   * and recorded beside the lock, so the AI status names them as they were.
   */
  aiQuiet: AIQuiet;
}> {
  // ----------------------------------------
  // Layer 0a: Resolve Plugins (validate + order)
  // ----------------------------------------
  // Validate core/dependency compatibility and topologically sort by declared
  // dependencies, failing fast with a clear error. The resolved order drives
  // BOTH setup here and init later in the boot. Runs over all plugins
  // (including disabled ones) so the schema stays deterministic.
  //
  // AI turned off (`NEXTLY_AI=off`, or the config's `ai: "off"`) turns each
  // plugin providing or needing AI off here, before anything else, so its
  // `init` never runs and it registers nothing, while what it declares keeps
  // the schema. One providing AI with a `setup` is refused whatever the lock
  // says; one needing AI keeps its `setup`, as a turned-off plugin does.
  const aiLock = aiLockSnapshot(config);
  const declaredPlugins = aiPluginsForStart(config.plugins ?? [], aiLock);
  // Who was kept quiet before any `setup` ran, so none can turn one back on.
  const quietBeforeSetup = aiQuietPlugins(config.plugins ?? [], aiLock);

  // The consent is read once, here, from the config as the app passed it,
  // and held as a frozen copy: the re-resolution below runs against the SAME
  // grants, and a `setup` transformer, which is plugin code, neither receives
  // them nor can reach a list it could add its own name to.
  // Its private hosts come from `security.pluginPrivateHosts` when the
  // consent passed in carries none, and this one copy goes back into the
  // config below, so the plugin contexts read what the start line says.
  const pluginConsent = bootPluginConsent(config);
  // Resolved from copies and recorded before any transformer runs: the
  // transformers receive further copies, so nothing they edit in place
  // reaches the record the transformed list is judged against, or the app's
  // own definitions.
  const { plugins: resolvedPlugins, preSetup } = resolveDeclaredPlugins(
    declaredPlugins,
    { coreVersion: getCoreVersion(), consent: pluginConsent }
  );
  const resolvedConfig = setupTransformerInput(config, resolvedPlugins);

  // ----------------------------------------
  // Layer 0b: Process Plugin Config Transformers (resolved order)
  // ----------------------------------------
  // The app's own live handles and consent go back in after the
  // transformers, which were handed neither (`setupTransformerInput`).
  const setupConfig = withWithheldConfig(
    config,
    await applyPluginConfigTransformers(resolvedConfig)
  );
  // A breached-password configuration the check cannot honour says so here,
  // once, rather than leaving every plugin's check to answer "unchecked" in
  // silence. Read from the transformed config, which is the one the plugin
  // contexts receive: a `setup` transformer may have set it.
  for (const warning of breachedPasswordsWarnings(
    setupConfig.security?.breachedPasswords
  )) {
    // Masked as every line the services write is (`resolvedLogger`).
    maskingServiceLogger(config.logger ?? consoleLogger).warn(warning);
  }

  // RE-RESOLVED in full, not merely re-checked. A `setup` transformer may
  // add, rename or replace entries in `plugins`, and the rest of the boot
  // consumes the transformed config rather than the list
  // `resolvePlugins` first checked. Running the WHOLE resolver again —
  // versions, dependencies, cycles, every manifest assertion and the
  // topological sort — makes the transformed list as checked as the declared
  // one was: a transformer-added plugin with an incompatible core version or
  // a missing dependency fails the boot here, a transformer-introduced
  // secret-path typo is refused before anything stores the credential it
  // names, and the order the rest of registration initializes in is the
  // sorted one rather than whatever order the transformer left the array in.
  // The published hook-point map is rewritten by the same call, and the
  // boot's schema folding receives this list, so a transformer-added plugin's
  // collections and singles fold exactly like a declared plugin's.
  //
  // A `setup` transformer can add a plugin, so the list it returns is judged
  // against the lock as it stood before any `setup` ran, and BEFORE it is
  // resolved: one it added that provides or needs AI is turned off as a
  // declared one is, and one kept quiet before stays so by name, so the hook
  // points and grants resolution publishes never count it.
  const transformed = resolveTransformedPlugins(
    {
      ...setupConfig,
      plugins: aiPluginsForStart(
        setupConfig.plugins ?? [],
        aiLock,
        quietBeforeSetup
      ),
    },
    {
      coreVersion: getCoreVersion(),
      consent: pluginConsent,
      declared: preSetup,
    }
  );
  // Said once per start, from the final list: AI is turned off, and which
  // plugins stay quiet for it.
  const aiNotice = aiQuietNotice(
    transformed.config.plugins,
    aiLock,
    quietBeforeSetup
  );
  if (aiNotice !== undefined) {
    maskingServiceLogger(config.logger ?? consoleLogger).info(aiNotice);
  }
  // The unmatched-consent warnings are judged against the FINAL list — the
  // configuration that actually runs and receives the grants. Judged on the
  // pre-transform list, a `setup` transformer removing a listed plugin
  // emitted no stale-grant warning (the name still matched there), and one
  // adding an ordinary plugin under a listed name emitted a false one (the
  // name matched nothing yet).
  for (const warning of unmatchedConsentWarnings(
    transformed.config.plugins,
    pluginConsent
  )) {
    // Masked as every line the services write is (`resolvedLogger`).
    maskingServiceLogger(config.logger ?? consoleLogger).warn(warning);
  }
  // Said once per start, from the snapshot the plugin contexts read: which
  // private hosts the owner opened, and which names in that listing open
  // nothing. Judged against the final list, as the warnings above are.
  const privateHosts = privateHostsNotices(
    transformed.config.plugins,
    pluginConsent
  );
  for (const warning of privateHosts.warnings) {
    maskingServiceLogger(config.logger ?? consoleLogger).warn(warning);
  }
  if (privateHosts.line !== undefined) {
    maskingServiceLogger(config.logger ?? consoleLogger).info(
      privateHosts.line
    );
  }
  // Who the final list keeps quiet, judged as the AI notice above judges
  // it, so the record the boot keeps names the same plugins the notice names.
  const aiQuiet = aiQuietPlugins(
    transformed.config.plugins,
    aiLock,
    quietBeforeSetup
  );
  // The boot's own consent, in place of the one it was handed: every plugin
  // context reads `config.pluginConsent`, and it must be this snapshot.
  return {
    ...transformed,
    config: { ...transformed.config, pluginConsent },
    aiLock,
    aiQuiet,
  };
}

// eslint-disable-next-line @typescript-eslint/require-await
async function applyPluginConfigTransformers(
  config: NextlyServiceConfig
): Promise<NextlyServiceConfig> {
  const plugins = config.plugins ?? [];
  if (plugins.length === 0) return config;

  let transformed = config;
  for (const plugin of plugins) {
    if (!plugin.setup) continue;
    try {
      transformed = plugin.setup(transformed);
    } catch (error) {
      // The plugin's own error stays the cause, as a failed `init`'s does
      // (`plugin-start-error`).
      const coded = codedPluginStartError(
        plugin.name,
        "setup transformer",
        error
      );
      if (coded) throw coded;
      throw new Error(
        pluginStartMessage(plugin.name, "setup transformer", error),
        { cause: error }
      );
    }
  }
  return transformed;
}

/** Strict plugin-target resolution — config flag OR env (CI/prod). */
/**
 * Whether a plugin may keep a permission that collides with an entity's own.
 *
 * Off by default: a collision is an authoring error, and honouring it takes a permission away
 * from the roles the presets grant it. The escape hatch is for an application already running
 * such a plugin, which would otherwise be unable to boot at all while it waits for a fix.
 */
export function allowsPluginPermissionOverride(
  config: NextlyServiceConfig
): boolean {
  return (
    (config as { allowPluginPermissionOverride?: boolean })
      .allowPluginPermissionOverride === true ||
    process.env.NEXTLY_ALLOW_PLUGIN_PERMISSION_OVERRIDE === "1"
  );
}

export function isStrictPluginTargets(config: NextlyServiceConfig): boolean {
  return (
    config.strictPluginTargets === true ||
    process.env.NEXTLY_STRICT_PLUGIN_TARGETS === "1"
  );
}

/**
 * Handle plugin `extend` targets that resolve to NEITHER a code/plugin entity
 * NOR a Builder entity (a typo, or a removed/renamed Builder target). Graceful
 * by default — warn + skip that one contribution so the rest of the app still
 * boots (P8); strict mode (config flag or `NEXTLY_STRICT_PLUGIN_TARGETS=1`)
 * restores the fail-fast throw for CI/production (D7/D12).
 */
export function handleUnresolvedExtends(
  unresolved: { target: string; owner: string }[],
  config: NextlyServiceConfig,
  logger: Logger
): void {
  const strict = isStrictPluginTargets(config);
  for (const u of unresolved) {
    if (strict) throw extendTargetUnknownError(u.target, u.owner);
    logger.warn?.(
      `[plugins] "${u.owner}" extends unknown entity "${u.target}" — skipping. ` +
        `It is neither a code/plugin entity nor a Builder collection/single/component. ` +
        `Fix the slug or remove the extend (set NEXTLY_STRICT_PLUGIN_TARGETS=1 to fail fast).`
    );
  }
}
