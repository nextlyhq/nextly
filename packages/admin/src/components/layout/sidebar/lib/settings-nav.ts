/**
 * The Settings panel's navigation, declared as data.
 *
 * Order is the order of this list, so changing it is a data edit rather than
 * moving JSX. Each destination states its own visibility gate once, and a
 * group's heading is DERIVED from whether any of its destinations survive that
 * gate — a group that computes its own heading condition alongside its items is
 * a second answer to the same question, and the two drift the moment an item is
 * added, showing destinations under no heading to whoever holds only the new
 * permission.
 */
import { Workflow } from "lucide-react";
import type { ElementType } from "react";

import { WORKFLOW_SETTINGS_READ } from "@admin/components/features/settings/workflows/workflow-permissions";
import {
  Activity,
  Bot,
  Key,
  Languages,
  ListTodo,
  Mail,
  Package,
  Send,
  Server,
  Settings,
  ShieldAlert,
  Users,
  Webhook,
} from "@admin/components/icons";
import { iconByName } from "@admin/components/icons/icon-by-name";
import { EMAIL_HUB_PERMISSIONS } from "@admin/constants/email-hub";
import { API_KEYS_LIST_PERMISSIONS } from "@admin/constants/navigation";
import { ROUTES } from "@admin/constants/routes";
import { READ_SETTINGS } from "@admin/lib/permissions/system-policy";
import type {
  HostedSettings,
  HostedSettingsGroup,
  HostedSettingsPage,
} from "@admin/lib/plugins/hosted-settings";

/**
 * What a destination needs before it is shown.
 *
 * Kept as data rather than a predicate so the whole table stays comparable and
 * assertable without a renderer. `anyOf` is for a destination several grants
 * reach, any one of which shows it. `capability` covers the two access answers
 * the panel receives already resolved, because they are computed from more
 * than a single permission name.
 */
export type SettingsNavGate =
  | { kind: "permission"; permission: string }
  | { kind: "anyOf"; permissions: readonly string[] }
  | { kind: "capability"; capability: "apiKeys" | "webhooks" }
  /**
   * Shown to every signed-in reader: core's AI access page, which anyone who
   * may use the admin may read, and a page a plugin hosts in Settings that
   * names no `requiredPermission`. Neither's route is guarded either.
   */
  | { kind: "signedIn" }
  /**
   * Shown to the site's owners (super admins) alone, whatever else a reader
   * holds: for a page whose route refuses everyone else, as the routes behind
   * the plugin emails page do. The route says the same with `superAdminOnly`.
   */
  | { kind: "superAdmin" };

export interface SettingsNavItem {
  id: string;
  label: string;
  /** Core's icons, or the one a plugin names for a page it hosts. */
  icon: ElementType<{ className?: string }>;
  href: string;
  gate: SettingsNavGate;
  /**
   * The grant the destination's own ROUTE demands, when that is narrower than
   * the gate above.
   *
   * `gate` answers "may this reader see the link"; this answers "may they open
   * it". They are usually the same fact and this is then omitted. Where they
   * differ, a landing decision that consults only `gate` sends someone to a
   * page the route guard refuses, which reads to them as the panel being
   * broken. Any-of when a list, matching `PermissionGuard`.
   */
  routePermission?: string | readonly string[];
  /**
   * Match the route exactly instead of by prefix, for a destination whose path
   * is a prefix of its siblings'.
   */
  exact?: boolean;
  /** Set on a page a plugin hosts in Settings, placed among core's own. */
  hosted?: true;
}

export interface SettingsNavGroup {
  id: string;
  label: string;
  items: readonly SettingsNavItem[];
  /**
   * A plugin contribution slot rendered after this group's own destinations,
   * for plugins that asked to appear beside a particular section.
   */
  pluginPlacement?: "users";
  /**
   * Set where the group's other addresses are plugins' pages, though core has
   * a page in it: an address under it that nothing answers is then said to
   * need a plugin, as in a group core does not have.
   */
  otherPagesArePlugins?: true;
  /**
   * A line drawn in the group's place, with no heading, destination or link:
   * why the whole group, plugins' pages in it included, is not there.
   */
  absent?: string;
}

/** The id of the AI group, which `@nextlyhq/plugin-ai` hosts its pages in too. */
const AI_GROUP_ID = "ai";

/** What stands in the AI group's place while AI is turned off. */
export const AI_TURNED_OFF_LINE =
  "AI is turned off where this site is deployed.";

/**
 * The site itself first, then the people who use it, then the machinery that
 * developers connect to it.
 *
 * Site holds what an owner configures about the installation: its general
 * settings and the email it sends. People holds accounts and what they may do.
 * AI holds how far AI agents reach into the site, ahead of the pages the AI
 * plugins add. It is drawn by {@link settingsNavFor}, by whether AI is on.
 * Developers holds the integration surfaces (API keys, webhooks) and the job
 * queue an operator watches. Plugins' own settings follow all three.
 */
export const SETTINGS_NAV: readonly SettingsNavGroup[] = [
  {
    id: "site",
    label: "Site",
    items: [
      {
        id: "general",
        label: "General",
        icon: Settings,
        href: ROUTES.SETTINGS,
        gate: { kind: "permission", permission: READ_SETTINGS },
        exact: true,
      },
      {
        id: "email",
        label: "Email",
        icon: Mail,
        href: ROUTES.EMAIL,
        // Any grant that shows one of the hub's tabs, which is also what the
        // hub's landing route admits: it moves a reader who may not see
        // Messages on to a tab they may see.
        gate: { kind: "anyOf", permissions: EMAIL_HUB_PERMISSIONS },
      },
      {
        id: "plugin-emails",
        label: "Plugin emails",
        icon: Send,
        href: ROUTES.SETTINGS_PLUGIN_EMAILS,
        // The emails go to owners alone, so owners alone choose: its route
        // and the server's both refuse anyone else.
        gate: { kind: "superAdmin" },
      },
      {
        id: "environments",
        label: "Environments",
        icon: Server,
        href: ROUTES.SETTINGS_ENVIRONMENTS,
        // What its route asks to read it, so the link and the page agree;
        // what a reader may change is decided on the page.
        gate: { kind: "permission", permission: READ_SETTINGS },
      },
      {
        id: "workflows",
        label: "Workflows",
        icon: Workflow,
        href: ROUTES.SETTINGS_WORKFLOWS,
        // Read by whoever may read settings or change them, as the server's
        // workflow settings routes are, so the link and the page agree.
        gate: { kind: "anyOf", permissions: WORKFLOW_SETTINGS_READ },
      },
      {
        id: "languages",
        label: "Languages",
        icon: Languages,
        href: ROUTES.SETTINGS_LANGUAGES,
        // What the languages route asks to read them, so the link and the
        // page agree. A one-language site has it too: it is where a second
        // language is added.
        gate: { kind: "permission", permission: READ_SETTINGS },
      },
      {
        id: "activity-log",
        label: "Activity log",
        icon: Activity,
        href: ROUTES.SETTINGS_ACTIVITY_LOG,
        // The permission the page's route and its read ask, so the link and
        // the page agree, and a holder of it alone still reaches Settings.
        gate: { kind: "permission", permission: "read-activity-log" },
      },
    ],
  },
  {
    id: "people",
    label: "People",
    pluginPlacement: "users",
    items: [
      {
        id: "users",
        label: "Users",
        icon: Users,
        href: ROUTES.USERS,
        // Highlighted on the user fields screens too: they are reached from
        // the Users page and their trail runs Settings › Users › Fields.
        gate: { kind: "permission", permission: "read-users" },
      },
      {
        id: "roles",
        label: "Roles",
        icon: ShieldAlert,
        href: ROUTES.SECURITY_ROLES,
        gate: { kind: "permission", permission: "read-roles" },
      },
    ],
  },
  {
    id: AI_GROUP_ID,
    label: "AI",
    otherPagesArePlugins: true,
    items: [
      {
        id: "ai-access",
        label: "Access",
        icon: Bot,
        href: ROUTES.SETTINGS_AI_ACCESS,
        // Anyone who may use the admin reads the level, as its route answers;
        // who may change it is decided on the page.
        gate: { kind: "signedIn" },
      },
    ],
  },
  {
    id: "developers",
    label: "Developers",
    items: [
      {
        id: "api-keys",
        label: "API Keys",
        icon: Key,
        href: ROUTES.SETTINGS_API_KEYS,
        gate: { kind: "capability", capability: "apiKeys" },
        // Taken from the route's own constant rather than copied, so the two
        // cannot drift in either direction.
        routePermission: API_KEYS_LIST_PERMISSIONS,
      },
      {
        id: "webhooks",
        label: "Webhooks",
        icon: Webhook,
        href: ROUTES.SETTINGS_WEBHOOKS,
        gate: { kind: "capability", capability: "webhooks" },
      },
      {
        id: "background-jobs",
        label: "Background Jobs",
        // A list with items done and to do, which is what a job queue is.
        // Not `Activity`, which the Activity log wears.
        icon: ListTodo,
        href: ROUTES.SETTINGS_BACKGROUND_JOBS,
        // The same permission the queue trigger takes. `lastError` carries
        // whatever a handler threw, which is internal detail rather than
        // content, and there is no seeded read-only slug to gate on — inventing
        // one here would change what preset roles grant as a side effect of
        // adding a screen.
        gate: { kind: "permission", permission: "manage-background-jobs" },
      },
    ],
  },
];

/**
 * Core's panel on this site: with its AI group while AI is on; with one line
 * in the group's place while AI is turned off; and with neither while the
 * server has not said, so nothing drawn is taken back.
 */
export function settingsNavFor(
  aiTurnedOff: boolean | undefined
): readonly SettingsNavGroup[] {
  if (aiTurnedOff === false) return SETTINGS_NAV;
  return SETTINGS_NAV.flatMap(group => {
    if (group.id !== AI_GROUP_ID) return [group];
    return aiTurnedOff === true
      ? [{ ...group, items: [], absent: AI_TURNED_OFF_LINE }]
      : [];
  });
}

/**
 * Whether the panel lists a destination every signed-in reader may open, so
 * Settings is shown to a reader whose grants reach nothing else in it.
 */
export function settingsOpenToEveryone(
  nav: readonly SettingsNavGroup[]
): boolean {
  return nav.some(group =>
    group.items.some(item => item.gate.kind === "signedIn")
  );
}

export interface SettingsNavAccess {
  hasPermission: (permission: string) => boolean;
  canAccessApiKeys: boolean;
  canAccessWebhooks: boolean;
  /** Whether the reader is one of the site's owners (a super admin). */
  isSuperAdmin: boolean;
}

/** Whether one destination is shown to the current reader. */
export function isSettingsNavItemVisible(
  item: SettingsNavItem,
  access: SettingsNavAccess
): boolean {
  switch (item.gate.kind) {
    case "permission":
      return access.hasPermission(item.gate.permission);
    case "anyOf":
      return item.gate.permissions.some(access.hasPermission);
    case "capability":
      return item.gate.capability === "apiKeys"
        ? access.canAccessApiKeys
        : access.canAccessWebhooks;
    case "signedIn":
      return true;
    case "superAdmin":
      return access.isSuperAdmin;
  }
}

/**
 * Whether a destination is highlighted as the place the reader is.
 *
 * By prefix unless the destination asks for an exact match, so the pages
 * reached from a destination keep it highlighted: an editor under its list,
 * and the user fields screens under Users, whose trail runs through it.
 */
export function isSettingsNavItemActive(
  item: SettingsNavItem,
  isActive: (href: string, exact?: boolean) => boolean
): boolean {
  return isActive(item.href, item.exact);
}

/**
 * The panel as this reader sees it: destinations they may reach, and only the
 * groups that still contain one.
 *
 * A group carrying a plugin slot is kept even when its own destinations are all
 * hidden, because the slot's contents are gated by the plugin rather than by
 * this table and dropping the group would hide them on a permission they do not
 * depend on. A group standing as a line (`absent`) is kept for the line.
 */
export function visibleSettingsNav(
  access: SettingsNavAccess,
  nav: readonly SettingsNavGroup[] = SETTINGS_NAV
): SettingsNavGroup[] {
  return nav
    .map(group => ({
      ...group,
      items: group.items.filter(item => isSettingsNavItemVisible(item, access)),
    }))
    .filter(
      group =>
        group.items.length > 0 ||
        group.pluginPlacement !== undefined ||
        group.absent !== undefined
    );
}

/**
 * Any grant that reaches the API-keys screen.
 *
 * The grants that OPEN it, not every grant naming the resource. `create-` and
 * `delete-api-keys` let a holder act through the API but not list keys, so
 * counting them here offered a rail entry whose only destination turned them
 * away.
 */
const API_KEY_SLUGS = API_KEYS_LIST_PERMISSIONS;

/** Any grant that reaches the webhooks screen, for the same reason. */
const WEBHOOK_SLUGS = [
  "read-webhooks",
  "update-webhooks",
  "create-webhooks",
] as const;

/**
 * Every grant that reaches SOMETHING in the Settings panel.
 *
 * Read off the table rather than listed beside it, and consumed by three
 * separate decisions that were each maintained by hand: whether the rail entry
 * appears, whether `/admin/settings` opens at all, and which destination a
 * viewer without `read-settings` lands on. Background Jobs was added to the
 * panel and to none of the three, so the destination passed its own gate while
 * the rail was suppressed — and once the rail was fixed, the link led to a page
 * that bounced. A destination added here now satisfies all three by
 * construction.
 *
 * People is excluded deliberately. Those destinations answer to
 * `canViewUsers` and `canViewRoles`, which the rail consults separately, and
 * folding them in would widen every consumer of the settings capability to
 * anybody who may read users.
 */
export function settingsPanelSlugs(): string[] {
  const slugs = new Set<string>();
  for (const group of SETTINGS_NAV) {
    if (group.id === "people") continue;
    for (const item of group.items) {
      for (const slug of gateSlugs(item.gate)) slugs.add(slug);
    }
  }
  return [...slugs];
}

/** Every grant that satisfies one gate, any one of them sufficing. */
function gateSlugs(gate: SettingsNavGate): readonly string[] {
  switch (gate.kind) {
    case "permission":
      return [gate.permission];
    case "anyOf":
      return gate.permissions;
    case "capability":
      return gate.capability === "apiKeys" ? API_KEY_SLUGS : WEBHOOK_SLUGS;
    // A page open to every reader asks no grant: `settingsOpenToEveryone`.
    case "signedIn":
      return [];
    // No grant reaches an owners-only page: an owner holds every grant, so it
    // adds nothing to what reaches the panel.
    case "superAdmin":
      return [];
  }
}

/**
 * The panel with the groups and pages plugins host in Settings
 * (`hostedSettings`) placed in it.
 *
 * A page joins the group of its id: after core's own destinations where core
 * has the group, so core keeps its order and a plugin cannot push a core page
 * down. A group core does not have is placed after the group its `after`
 * names, core's or another hosted one, or, naming none the panel has, after
 * core's last group; several placed after one group keep the order they were
 * first declared in. A core group standing as a line (`absent`) takes no page. A hosted group's heading and place come from the plugin
 * that declared it first, so a second plugin joining it changes neither.
 *
 * Each page's item is gated on the permission its route asks
 * (`requiredPermission`), so the panel offers it exactly to the readers its
 * page opens for.
 */
export function settingsNavWithHosted(
  hosted: Pick<HostedSettings, "groups" | "pages">,
  nav: readonly SettingsNavGroup[] = SETTINGS_NAV
): SettingsNavGroup[] {
  const coreIds = new Set(nav.map(group => group.id));
  const fresh = hosted.groups.filter(group => !coreIds.has(group.id));
  // Each new group under the group it follows. One following a group the
  // panel does not have is never reached from it, and is placed after core's
  // groups below with those that follow none.
  const placedAfter = new Map<string, HostedSettingsGroup[]>();
  for (const group of fresh) {
    if (group.after === undefined) continue;
    placedAfter.set(group.after, [
      ...(placedAfter.get(group.after) ?? []),
      group,
    ]);
  }

  const itemsOf = (id: string): SettingsNavItem[] =>
    hosted.pages.filter(page => page.group === id).map(hostedNavItem);
  const ordered: SettingsNavGroup[] = [];
  const placed = new Set<string>();
  const place = (group: SettingsNavGroup): void => {
    if (placed.has(group.id)) return;
    placed.add(group.id);
    ordered.push(
      group.absent === undefined
        ? { ...group, items: [...group.items, ...itemsOf(group.id)] }
        : group
    );
    for (const next of placedAfter.get(group.id) ?? []) {
      place({ id: next.id, label: next.label, items: [] });
    }
  };
  for (const group of nav) place(group);
  // After core's groups: first each group following none the panel has, in
  // the order first declared, each with the groups that follow it, so a group
  // naming one declared later (by its own plugin or another) still follows
  // it; then groups following one another in a ring, which reach no group
  // above, in the order declared, rather than not at all.
  const known = new Set([...coreIds, ...fresh.map(group => group.id)]);
  const followsNone = (group: HostedSettingsGroup): boolean =>
    group.after === undefined ||
    group.after === group.id ||
    !known.has(group.after);
  for (const group of [
    ...fresh.filter(followsNone),
    ...fresh.filter(group => !followsNone(group)),
  ]) {
    place({ id: group.id, label: group.label, items: [] });
  }
  return ordered;
}

/**
 * Whether the reader may open any page plugins host in Settings, of those the
 * panel lists: a page in a group standing as a line (`absent`) is not one. The
 * rail's Settings entry is those pages' only way in, so it is shown for them
 * as it is for core's destinations.
 */
export function canOpenHostedSettings(
  nav: readonly SettingsNavGroup[],
  access: SettingsNavAccess
): boolean {
  return nav.some(group =>
    group.items.some(
      item => item.hosted === true && isSettingsNavItemVisible(item, access)
    )
  );
}

/** A hosted page as the panel lists it. */
function hostedNavItem(page: HostedSettingsPage): SettingsNavItem {
  return {
    id: `hosted:${page.href}`,
    label: page.label,
    icon:
      (page.icon === undefined ? undefined : iconByName(page.icon)) ?? Package,
    href: page.href,
    gate: hostedGate(page.requiredPermission),
    hosted: true,
  };
}

/** The gate a hosted page's `requiredPermission` asks, as its route does. */
function hostedGate(required: string | string[] | undefined): SettingsNavGate {
  if (required === undefined) return { kind: "signedIn" };
  return typeof required === "string"
    ? { kind: "permission", permission: required }
    : { kind: "anyOf", permissions: required };
}
