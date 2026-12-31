/**
 * Plugins' Inbox kinds: the startup check on what each plugin declares in
 * `contributes.notices`.
 *
 * A plugin's kind is declared with the same `defineNoticeKind` core's are,
 * and checked here with the rules only a plugin's kind is held to: a key in
 * the plugin's own namespace and never in core's, no kind declared twice, an
 * audience always (so no item of a plugin's ever reaches someone without its
 * permission), never critical, no email nobody can turn off, none of the
 * powers core's alerts have over what every person sees (a check before
 * reads, a repeat rewritten in place, items critical by their snapshot), and
 * at most {@link PLUGIN_NOTICE_KINDS_MAX} per plugin. A declaration cast past the types is caught here too, an intent
 * such as `promotional` first among them. Each refusal stops the start and
 * names the plugin and the kind, rather than surfacing as a record call that
 * fails long after the mistake was made.
 *
 * The kinds that pass are what the registry makes known
 * (`publishPluginNoticeKinds`), so there is one door for a plugin's kind: its
 * contribution.
 *
 * @module plugins/validate-notice-kinds
 */
import { configuredEntityPermissions } from "../domains/auth/services/entity-permission-spelling";
import {
  type AnyPluginNoticeKind,
  CORE_NOTICE_NAMESPACES,
  noticeKindProblem,
  noticeNamespaceOf,
  type PluginNoticeKind,
} from "../domains/notices/notice-kinds";
import type { Workflow } from "../domains/workflows/types";
import { permissionSlug } from "../schemas/_zod/rbac";

import type { PluginDefinition } from "./plugin-context";
import { isInPluginNamespace, pluginAdminSlug } from "./plugin-slug";
import { resolutionError } from "./resolution-error";

/** The most kinds one plugin may declare. */
export const PLUGIN_NOTICE_KINDS_MAX = 10;

/**
 * Every enabled plugin's kinds, each with its plugin, once every one has
 * passed the checks above; the first that fails refuses the start. Plugins
 * turned off are skipped, as the other contribution checks skip them: their
 * kinds can never be recorded, and nothing they declare should stop a site
 * that isn't running them.
 */
export function collectPluginNoticeKinds(
  plugins: readonly PluginDefinition[]
): PluginNoticeKind[] {
  const collected: PluginNoticeKind[] = [];
  const declaredBy = new Map<string, string>();
  for (const plugin of plugins) {
    if (plugin.enabled === false) continue;
    const declared: unknown = plugin.contributes?.notices;
    if (declared === undefined) continue;
    if (!Array.isArray(declared)) {
      throw resolutionError(
        "plugin-notice-kinds-invalid",
        `Plugin "${plugin.name}" declares contributes.notices as something other than a list of kinds.`,
        { plugin: plugin.name }
      );
    }
    declared.forEach((kind: AnyPluginNoticeKind, at) => {
      // A value that isn't a declaration at all, such as one an import cycle
      // left undefined, is named by its place in the list.
      const entry: unknown = kind;
      if (typeof entry !== "object" || entry === null) {
        throw resolutionError(
          "plugin-notice-kind-invalid",
          `Plugin "${plugin.name}" lists something other than a kind at contributes.notices[${at}].`,
          { plugin: plugin.name, index: at }
        );
      }
      // Counted as they are read, so the refusal names the first kind over.
      if (at >= PLUGIN_NOTICE_KINDS_MAX) {
        throw refused(
          plugin.name,
          kind,
          "plugin-notice-kinds-too-many",
          `is one more than the ${PLUGIN_NOTICE_KINDS_MAX} kinds a plugin may declare`,
          { max: PLUGIN_NOTICE_KINDS_MAX }
        );
      }
      assertPluginKind(plugin.name, kind);
      const other = declaredBy.get(kind.key);
      if (other !== undefined) {
        throw refused(
          plugin.name,
          kind,
          "plugin-notice-kind-duplicate",
          other === plugin.name
            ? "is declared twice"
            : `is already declared by the plugin "${other}"`,
          { declaredBy: other }
        );
      }
      declaredBy.set(kind.key, plugin.name);
      collected.push({ plugin: plugin.name, kind });
    });
  }
  return collected;
}

/** One kind's own checks, for `collectPluginNoticeKinds`. */
function assertPluginKind(plugin: string, kind: AnyPluginNoticeKind): void {
  // A kind's key starts with a letter, so a plugin whose slug starts with a
  // digit has no key it may use: said plainly, rather than as a key of the
  // wrong shape or outside its namespace, either of which reads as fixable.
  const slug = pluginAdminSlug(plugin);
  if (!/^[a-z]/.test(slug)) {
    throw refused(
      plugin,
      kind,
      "plugin-notice-kinds-slug-unusable",
      `can't be declared: a kind's key starts with the plugin's admin slug, "${slug}", and a key must start with a letter`
    );
  }
  // Before the rules every kind is held to, which would answer an email that
  // always goes with "say why" and a check on an alert with nothing at all.
  assertNoCoreOnlyPower(plugin, kind);
  // Before them too: the rules would refuse "at once" for any kind that is
  // not critical, where a plugin's author needs the plugin's own reason.
  assertPluginEmailTiming(plugin, kind);
  // The rules every kind is held to, core's included: the key's shape, an
  // intent that exists, a label, and `resolve` on alerts alone.
  const problem = noticeKindProblem(kind);
  if (problem !== null) {
    throw refused(plugin, kind, "plugin-notice-kind-invalid", problem.detail);
  }
  // Present at all, true or false: a plugin's kind has no critical to set,
  // and a `false` today is a `true` one edit away.
  const critical: unknown = kind.critical;
  if (critical !== undefined) {
    throw refused(
      plugin,
      kind,
      "plugin-notice-kind-critical",
      "sets critical, which only core's kinds may: a critical alert can't be turned off"
    );
  }
  // Core's namespace first: a plugin named after one of core's areas is in
  // its own namespace with such a key, and its kind would read as core's.
  if (CORE_NOTICE_NAMESPACES.includes(noticeNamespaceOf(kind.key))) {
    throw refused(
      plugin,
      kind,
      "plugin-notice-kind-core-namespace",
      `is in "${noticeNamespaceOf(kind.key)}", a namespace core keeps for its own kinds`
    );
  }
  if (!isInPluginNamespace(plugin, kind.key)) {
    const prefix = `${pluginAdminSlug(plugin)}.`;
    throw refused(
      plugin,
      kind,
      "plugin-notice-kind-outside-namespace",
      `must start with "${prefix}"`,
      { expectedPrefix: prefix }
    );
  }
  assertReachesPeople(plugin, kind);
}

/**
 * The powers core keeps for its own kinds, for `assertPluginKind`, each read
 * as a value so a declaration cast past the types is refused too: an email
 * nobody can turn off, which reaches people as a critical alert does; and a
 * check run before every person's alerts are read, a repeat rewritten in
 * place, or items critical by their snapshot, each of which acts on what
 * every person sees rather than on one item the plugin records.
 */
function assertNoCoreOnlyPower(
  plugin: string,
  kind: AnyPluginNoticeKind
): void {
  const email: unknown = kind.channels?.email;
  const emailAlwaysReason: unknown = kind.channels?.emailAlwaysReason;
  if (email === "always" || emailAlwaysReason !== undefined) {
    throw refused(
      plugin,
      kind,
      "plugin-notice-kind-email-always",
      "sends an email nobody can turn off, which only core's kinds may: a person can always turn a plugin's email off"
    );
  }
  const powers: {
    check?: unknown;
    quietRepeat?: unknown;
    criticalWhen?: unknown;
  } = kind;
  const field = (["check", "quietRepeat", "criticalWhen"] as const).find(
    each => powers[each] !== undefined
  );
  if (field !== undefined) {
    throw refused(
      plugin,
      kind,
      "plugin-notice-kind-core-only",
      `declares ${field}, which only core's alerts may: it acts on what every person sees, not on one item the plugin records`,
      { field }
    );
  }
}

/**
 * Refuse an email timing other than "if unread after 1 hour" on a plugin's
 * kind.
 */
function assertPluginEmailTiming(
  plugin: string,
  kind: AnyPluginNoticeKind
): void {
  // Core sends a plugin's item an hour after it if it is still unread, as it
  // waits for the reader of its own "if unread" kinds. It sends nothing at
  // once: that is for critical alerts and emails nobody can turn off, which a
  // plugin's kind never is. Hourly and daily summaries stay a choice for
  // core's own kinds, so a plugin cannot make core batch a person's email.
  const timing: unknown = kind.channels?.emailTiming;
  if (timing !== undefined && timing !== "ifUnread") {
    throw refused(
      plugin,
      kind,
      "plugin-notice-kind-email-timing",
      `sets its email timing to ${JSON.stringify(timing)}, where a plugin's kind is emailed only if unread after an hour ("ifUnread")`
    );
  }
}

/**
 * How a plugin's kind reaches people, for `assertPluginKind`: an email timing
 * core keeps for a plugin's item, and an audience always.
 */
function assertReachesPeople(plugin: string, kind: AnyPluginNoticeKind): void {
  // A site switch over its email would be shown in each person's settings
  // and kept by nothing: core sends a plugin's item, and has no such switch.
  const siteEmail: unknown = kind.siteEmail;
  if (siteEmail !== undefined) {
    throw refused(
      plugin,
      kind,
      "plugin-notice-kind-site-email",
      "declares a site email switch, which only core's kinds report: a plugin's item is sent by core, by the person's own Email setting"
    );
  }
  const audience: unknown = kind.audience;
  if (!isAudience(audience)) {
    throw refused(
      plugin,
      kind,
      "plugin-notice-kind-without-audience",
      "names no audience: a plugin's kind says which permission a person must hold to receive it"
    );
  }
}

/** An audience as a declaration must spell it: an action and a resource. */
function isAudience(
  value: unknown
): value is { action: string; resource: string } {
  if (typeof value !== "object" || value === null) return false;
  const { action, resource } = value as Record<string, unknown>;
  return (
    typeof action === "string" &&
    action !== "" &&
    typeof resource === "string" &&
    resource !== ""
  );
}

/** The refusal for one kind, naming its plugin and its key. */
function refused(
  plugin: string,
  kind: AnyPluginNoticeKind,
  reason: string,
  why: string,
  extra: Record<string, unknown> = {}
): Error {
  const key: unknown = kind.key;
  return resolutionError(
    reason,
    `Plugin "${plugin}" declares the Inbox kind "${String(key)}", which ${why}.`,
    { plugin, kind: key, ...extra }
  );
}

/** The permissions a site has at start, as far as an audience may name one. */
interface SitePermissions {
  /** The config's entities, a plugin's included, each with its workflow. */
  collections?: ReadonlyArray<{ slug: string; workflow?: Workflow }>;
  singles?: ReadonlyArray<{ slug: string; workflow?: Workflow }>;
  /** Core's own (`SYSTEM_PERMISSIONS`). */
  core: ReadonlyArray<{ action: string; resource: string }>;
  /** Those the app and the plugins declare, as the collector keeps them. */
  collected: ReadonlyArray<{ action: string; resource: string }>;
}

/**
 * One permission as a key the audience is compared by: its action and its
 * resource, each whole. Not the joined slug, which two splits can share
 * (`read` on `content-releases` and `read-content` on `releases`), while the
 * access check asks the action and the resource apart.
 */
function permissionKey(action: string, resource: string): string {
  return JSON.stringify([action, resource]);
}

/**
 * Refuse a plugin's kind whose audience is a permission the site doesn't
 * have: one core creates for a collection or Single of the config (a plugin's
 * included), one of core's own, or one the app or a plugin declares
 * (as the permission collector keeps them). A Schema Builder
 * collection isn't accepted: it can be deleted while the site runs, and its
 * kind would then reach nobody.
 *
 * Without this, a misspelt permission boots, and the kind's items reach
 * nobody but super admins, which looks exactly like a site where nobody else
 * was meant to have them.
 */
export function assertNoticeAudiencesExist(
  plugins: readonly PluginDefinition[],
  site: SitePermissions
): void {
  const known = new Set<string>([
    ...site.core.map(each => permissionKey(each.action, each.resource)),
    ...site.collected.map(each => permissionKey(each.action, each.resource)),
    // The entities' own, as the seeder creates them: built-in, and those an
    // attached workflow adds.
    ...(site.collections ?? []).flatMap(entity =>
      configuredEntityPermissions("collection", entity).map(each =>
        permissionKey(each.action, each.resource)
      )
    ),
    ...(site.singles ?? []).flatMap(entity =>
      configuredEntityPermissions("single", entity).map(each =>
        permissionKey(each.action, each.resource)
      )
    ),
  ]);
  for (const plugin of plugins) {
    if (plugin.enabled === false) continue;
    for (const kind of plugin.contributes?.notices ?? []) {
      const audience = kind.audience;
      if (audience === undefined) continue;
      const permission = permissionSlug(audience.action, audience.resource);
      if (known.has(permissionKey(audience.action, audience.resource))) {
        continue;
      }
      throw refused(
        plugin.name,
        kind,
        "plugin-notice-kind-audience-unknown",
        `names the audience "${permission}", a permission this site doesn't have`,
        { permission }
      );
    }
  }
}
