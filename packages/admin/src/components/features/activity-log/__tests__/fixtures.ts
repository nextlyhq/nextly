/**
 * Activity log items as the read answers them, one per kind of actor, and
 * the filter choices an owner is offered. Shared by the page's tests.
 *
 * @module components/features/activity-log/__tests__/fixtures
 */
import type {
  ActivityLogFilterChoices,
  ActivityLogItem,
} from "../activity-log-types";

let next = 0;

const DAY_MS = 24 * 60 * 60 * 1000;

/** An item with every required field, `overrides` on top. */
export function item(
  overrides: Partial<ActivityLogItem> = {}
): ActivityLogItem {
  next += 1;
  return {
    id: `activity:row-${next}`,
    record: "activity",
    at: "2026-12-07T11:20:51.000Z",
    type: { id: "content", label: "Content" },
    kind: { id: "collection", label: "Entries" },
    what: { action: "update", event: "saved" },
    actor: {
      kind: "person",
      variant: "named",
      source: "people",
      words: "Sara Malik",
      person: { id: "u-sara", name: "Sara Malik" },
    },
    target: {
      kind: "entry",
      slug: "posts",
      id: "post-1",
      label: "Spring menu launch",
      exists: true,
    },
    ...overrides,
  };
}

/** A person saved an entry. */
export const personSave = (o: Partial<ActivityLogItem> = {}) =>
  item({ changedFields: ["title", "heroImage"], ...o });

/** An agent, from the command line, published an entry, approved on phone. */
export const agentPublish = (o: Partial<ActivityLogItem> = {}) =>
  item({
    what: { action: "update", event: "published" },
    actor: {
      kind: "agent",
      source: "agents",
      variant: "named",
      words: "Docs Agent, for Sara Malik, approved on phone",
      person: { id: "u-sara", name: "Sara Malik" },
      agent: {
        name: "Docs Agent",
        door: "command",
        session: "sess-1",
        approvedVia: "phone",
        decision: "approved",
      },
    },
    target: {
      kind: "entry",
      slug: "posts",
      id: "post-2",
      label: "Gift cards are back",
      exists: true,
    },
    changedFields: ["Status"],
    ...o,
  });

/** An agent through an AI app read a collection. */
export const agentRead = (o: Partial<ActivityLogItem> = {}) =>
  item({
    type: { id: "agents", label: "Agents and AI access" },
    kind: { id: "agent-read", label: "Agent reads" },
    what: { action: "read" },
    actor: {
      kind: "agent",
      source: "agents",
      variant: "named",
      words: "Menu Assistant, for Ada Lovelace",
      person: { id: "u-ada", name: "Ada Lovelace" },
      agent: {
        name: "Menu Assistant",
        door: "chat-app",
        session: "sess-2",
        approvedVia: null,
        decision: null,
      },
    },
    target: { kind: "collection", slug: "menu-items" },
    ...o,
  });

/** An agent using an agent's API key. */
export const agentByKey = (o: Partial<ActivityLogItem> = {}) =>
  item({
    actor: {
      kind: "agent",
      source: "agents",
      variant: "named",
      words: "Menu sync, for Ada Lovelace",
      // Through a key: the person is the key's maker.
      person: { id: "u-ada", name: "Ada Lovelace" },
      agent: {
        name: "Menu sync",
        door: "rest-key",
        session: null,
        approvedVia: null,
        decision: null,
      },
    },
    ...o,
  });

/** An agent on the person's own machine. */
export const agentLocal = (o: Partial<ActivityLogItem> = {}) =>
  item({
    actor: {
      kind: "agent",
      source: "agents",
      variant: "named",
      words: "Cursor, for Omar Haddad",
      person: { id: "u-omar", name: "Omar Haddad" },
      agent: {
        name: "Cursor",
        door: "local",
        session: "sess-3",
        approvedVia: null,
        decision: null,
      },
    },
    ...o,
  });

/** An API key updated an entry. */
export const keyUpdate = (o: Partial<ActivityLogItem> = {}) =>
  item({
    actor: {
      kind: "api-key",
      variant: "named",
      source: "keys",
      words: "API key Till sync",
      key: { id: "k-till", name: "Till sync", madeBy: null },
    },
    ...o,
  });

/** A job ran, for the person who set it up. */
export const automationRun = (o: Partial<ActivityLogItem> = {}) =>
  item({
    type: { id: "data", label: "Data and system" },
    kind: { id: "background-jobs", label: "Background jobs" },
    what: { action: "run" },
    actor: {
      kind: "automation",
      source: "automations",
      variant: "named",
      words: "Nightly menu import, for Ada Lovelace",
      person: { id: "u-ada", name: "Ada Lovelace" },
    },
    target: { kind: "settings", slug: "background-jobs" },
    facts: {
      run: "job",
      outcome: "finished",
      startedAt: "2026-12-07T06:00:00.000Z",
      durationMs: 41_000,
      counts: { read: 212, created: 3, updated: 18 },
      attempts: 1,
    },
    ...o,
  });

/** A scheduled release published. */
export const releaseRun = (o: Partial<ActivityLogItem> = {}) =>
  item({
    kind: { id: "content-releases", label: "Releases" },
    what: { action: "run" },
    actor: {
      kind: "release",
      variant: "named",
      source: "automations",
      words: "Release Spring launch",
    },
    target: { kind: "settings", slug: "content-releases" },
    facts: { run: "scheduled-run", outcome: "finished", durationMs: 3000 },
    ...o,
  });

/** A plugin's start-up writes. */
export const pluginStart = (o: Partial<ActivityLogItem> = {}) =>
  item({
    type: { id: "data", label: "Data and system" },
    kind: { id: "system-runs", label: "System runs" },
    what: { action: "run" },
    actor: {
      kind: "plugin",
      variant: "named",
      source: "system",
      words: "Plugin SEO",
    },
    target: { kind: "settings", slug: "system-runs" },
    facts: { run: "plugin-start", outcome: "finished", durationMs: 200 },
    ...o,
  });

/** A deployment upgraded the database. */
export const deployUpgrade = (o: Partial<ActivityLogItem> = {}) =>
  item({
    type: { id: "data", label: "Data and system" },
    kind: { id: "system-runs", label: "System runs" },
    what: { action: "run" },
    actor: {
      kind: "deployment",
      variant: "named",
      source: "system",
      words: "Deployment (Vercel build, commit 3f2a1c9)",
      deployment: { host: "Vercel build", commit: "3f2a1c9d8e7f" },
    },
    target: { kind: "settings", slug: "system-runs" },
    facts: {
      run: "database-upgrade",
      outcome: "failed",
      durationMs: 1800,
      files: 2,
      failedReason: "MIGRATION_FAILED",
    },
    ...o,
  });

/** The System noticed a retention change. */
export const systemRetention = (o: Partial<ActivityLogItem> = {}) =>
  item({
    id: "security:sys-1",
    record: "security",
    type: { id: "data", label: "Data and system" },
    kind: { id: "audit-retention-changed", label: "Log retention changed" },
    what: { action: "audit-retention-changed" },
    actor: {
      kind: "system",
      variant: "named",
      source: "system",
      words: "System",
    },
    target: null,
    facts: { activityBefore: 90, activityAfter: 120, authAfter: "forever" },
    ...o,
  });

/** A sign-in, as an owner reads it: with its IP address and browser. */
export const signIn = (o: Partial<ActivityLogItem> = {}) =>
  item({
    id: "security:sign-1",
    record: "security",
    type: { id: "security", label: "Sign-ins and security" },
    kind: { id: "login-succeeded", label: "Signed in" },
    what: { action: "login-succeeded" },
    actor: {
      kind: "person",
      variant: "named",
      source: "people",
      words: "Sara Malik",
      person: { id: "u-sara", name: "Sara Malik" },
    },
    target: { kind: "user", id: "u-sara", label: "Sara Malik", exists: true },
    facts: { strategy: "password" },
    ipAddress: "81.2.69.160",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15",
    ...o,
  });

/** A person on a role's own row, as a security row names them. */
const SARA = {
  kind: "person" as const,
  variant: "named" as const,
  source: "people" as const,
  words: "Sara Malik",
  person: { id: "u-sara", name: "Sara Malik" },
};

/** A person renamed a role: its name's before and after kept. */
export const roleRenamed = (o: Partial<ActivityLogItem> = {}) =>
  item({
    id: "security:role-1",
    record: "security",
    type: { id: "people", label: "People and access" },
    kind: { id: "role-updated", label: "Role changed" },
    what: { action: "role-updated" },
    actor: SARA,
    target: null,
    facts: {
      role: "editors",
      changed: ["name"],
      values: { name: { before: "Editors", after: "Content editors" } },
    },
    ...o,
  });

/** A person gave a role one permission and took another. */
export const rolePermissions = (o: Partial<ActivityLogItem> = {}) =>
  item({
    id: "security:role-2",
    record: "security",
    type: { id: "people", label: "People and access" },
    kind: {
      id: "role-permissions-changed",
      label: "Role's permissions changed",
    },
    what: { action: "role-permissions-changed" },
    actor: SARA,
    target: null,
    facts: {
      role: "editors",
      added: ["read-media"],
      removed: ["delete-posts"],
    },
    ...o,
  });

/** A person switched a webhook off. */
export const webhookSwitchedOff = (o: Partial<ActivityLogItem> = {}) =>
  item({
    type: { id: "settings", label: "Settings" },
    kind: { id: "webhooks", label: "Webhooks" },
    what: { action: "update" },
    target: { kind: "settings", slug: "webhooks", label: "Order sync" },
    facts: {
      operation: "switched-off",
      values: { enabled: { before: true, after: false } },
    },
    changedFields: ["enabled"],
    ...o,
  });

/** A person renamed the site, and changed its address in the same save. */
export const siteRenamed = (o: Partial<ActivityLogItem> = {}) =>
  item({
    type: { id: "settings", label: "Settings" },
    kind: { id: "settings", label: "Settings" },
    what: { action: "update" },
    target: { kind: "settings", slug: "settings", label: "Site settings" },
    facts: {
      area: "general",
      values: { applicationName: { before: "Acme", after: "Acme Studio" } },
    },
    changedFields: ["applicationName", "siteUrl"],
    ...o,
  });

/** A failed sign-in by nobody identified. */
export const anonymousFailure = (o: Partial<ActivityLogItem> = {}) =>
  item({
    id: "security:fail-1",
    record: "security",
    type: { id: "security", label: "Sign-ins and security" },
    kind: { id: "login-failed", label: "Failed sign-in" },
    what: { action: "login-failed" },
    actor: {
      kind: "person",
      variant: "anonymous",
      source: "people",
      words: "Someone (not signed in)",
    },
    target: { kind: "user", id: "u-omar", label: "Omar Haddad", exists: true },
    ...o,
  });

/** A row that recorded no actor: of kind `system`, as the read sends it. */
export const unrecorded = (o: Partial<ActivityLogItem> = {}) =>
  item({
    actor: {
      kind: "system",
      variant: "unrecorded",
      source: "system",
      words: "Unknown (not recorded)",
    },
    ...o,
  });

/** The choices an owner is offered, AI on, no plugin. */
export function choices(
  overrides: Partial<ActivityLogFilterChoices> = {}
): ActivityLogFilterChoices {
  return {
    types: [
      { id: "content", label: "Content" },
      { id: "settings", label: "Settings" },
      { id: "people", label: "People and access" },
      { id: "security", label: "Sign-ins and security" },
      { id: "agents", label: "Agents and AI access" },
      { id: "data", label: "Data and system" },
    ],
    sources: [
      { id: "people", label: "People" },
      { id: "agents", label: "Agents" },
      { id: "keys", label: "Keys" },
      { id: "automations", label: "Automations" },
      { id: "system", label: "System" },
    ],
    actions: [
      { id: "created", label: "Created" },
      { id: "saved", label: "Saved" },
      { id: "published", label: "Published" },
      { id: "read", label: "Read" },
      { id: "login-succeeded", label: "Signed in" },
    ],
    doors: ["local", "command", "chat-app", "rest-key", "deploy"],
    agents: ["Menu Assistant", "Docs Agent"],
    who: {
      people: [
        { id: "u-ada", label: "Ada Lovelace" },
        { id: "u-sara", label: "Sara Malik" },
      ],
      keys: [{ id: "k-till", label: "Till sync" }],
    },
    targets: {
      collections: ["posts"],
      singles: ["opening-hours"],
      settings: [{ id: "email-providers", label: "Email providers" }],
      people: [{ id: "u-sara", label: "Sara Malik" }],
      roles: [{ id: "r-editor", label: "Editor" }],
      keys: [{ id: "k-till", label: "Till sync" }],
    },
    plugins: [],
    retention: {
      activityMaxAgeMs: 90 * DAY_MS,
      securityMaxAgeMs: 180 * DAY_MS,
      agentReadsMaxAgeMs: 90 * DAY_MS,
    },
    timezone: "UTC",
    incomplete: false,
    ...overrides,
  };
}
