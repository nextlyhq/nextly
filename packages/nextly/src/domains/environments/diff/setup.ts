/**
 * How two sites differ in setup.
 *
 * Each site describes itself in a fixed set of facts: its Nextly and schema
 * versions, its environment, its plugins and their versions, its roles, how
 * it sends email and webhooks, and where it keeps its media, as a
 * fingerprint rather than the location. The description's shape holds no
 * field a secret or a connection string could ride in, and reading a site's
 * answer drops anything beyond it, so no output can carry one.
 *
 * Two sites whose media fingerprints are equal keep their media in the same
 * storage and folder: deleting a file on one deletes it for the other, which
 * the comparison warns of.
 *
 * @module domains/environments/diff/setup
 * @experimental
 */
import { z } from "zod";

import type { ChangeableDefault, WebhookDefault } from "../defaults";
import { SITE_ENVIRONMENTS } from "../environments";

/**
 * The defaults a site's config may change, each by its own name: the type
 * holds this to every `ChangeableDefault`, no more and no fewer, and as an
 * enum it is described in the commands document's JSON Schema.
 */
const CHANGEABLE_DEFAULTS = {
  email: "email",
  webhooks: "webhooks",
} as const satisfies { readonly [K in ChangeableDefault]: K };

/** The webhook defaults, as `WebhookDefault` names them. */
const WEBHOOK_DEFAULTS = [
  "off",
  "one-by-one",
  "normal",
] as const satisfies readonly WebhookDefault[];

/**
 * A site's setup as it describes itself. Parsing strips every key it does
 * not name, at every depth, so a site's answer is narrowed to these facts
 * before anything compares or prints it.
 *
 * A fact the person asking may not be told on that site (the plugins, the
 * email provider, the storage kind, the roles) is null: not readable, which
 * is never the same as none.
 *
 * @experimental
 */
export const siteSetupSummarySchema = z.object({
  /** The site's Nextly version. */
  nextly: z.string(),
  /** The newest migration the site applied, or null for none. */
  schemaVersion: z.string().nullable(),
  environment: z.enum(SITE_ENVIRONMENTS),
  /** The plugins and their versions, or null where the person may not be told them. */
  plugins: z
    .array(z.object({ name: z.string(), version: z.string().nullable() }))
    .nullable(),
  /** The roles' slugs, or null where the person may not read roles there. */
  roles: z.array(z.string()).nullable(),
  email: z.object({
    /**
     * The email provider's kind (its label, `kind` null for none set up), or
     * null where the person may not be told it.
     */
    provider: z.object({ kind: z.string().nullable() }).nullable(),
    /** Whether a catch-all address is set: never the address. */
    catchAllSet: z.boolean(),
  }),
  /** Which webhooks the site sends now. */
  webhooks: z.enum(WEBHOOK_DEFAULTS),
  storage: z.object({
    /**
     * The storage's kind (`local`, `s3`, ..., `unknown` where storage can't
     * say), or null where the person may not be told it.
     */
    kind: z.string().nullable(),
    /** The stamp's storage fingerprint, or null where the site has none yet. */
    fingerprint: z.string().nullable(),
  }),
  /** The safety defaults the site's config changed. */
  changedDefaults: z.array(z.enum(CHANGEABLE_DEFAULTS)),
});

/** @experimental */
export type SiteSetupSummary = z.output<typeof siteSetupSummarySchema>;

/** One fact, both sides' values as shown, and whether they differ. @experimental */
export const setupRowSchema = z.object({
  fact: z.string(),
  from: z.string(),
  to: z.string(),
  /** Whether the person may be told the fact on both sites, so it could be compared. */
  compared: z.boolean(),
  /** Whether it was compared and differs. */
  differs: z.boolean(),
});

const describedSiteSchema = z.object({
  site: z.string(),
  setup: siteSetupSummarySchema,
});

/** @experimental */
export const setupDiffSchema = z.object({
  from: describedSiteSchema,
  to: describedSiteSchema,
  rows: z.array(setupRowSchema),
  /** The roles' slugs only one side has; none where either side's roles could not be read. */
  roles: z.object({
    onlyFrom: z.array(z.string()),
    onlyTo: z.array(z.string()),
  }),
  /**
   * Whether both keep their media in the same storage and folder; null where
   * either has no fingerprint to tell by.
   */
  sharedStorage: z.boolean().nullable(),
  warnings: z.array(z.string()),
  /** Whether every fact was compared and none differs. */
  same: z.boolean(),
});

/** @experimental */
export type SetupRow = z.output<typeof setupRowSchema>;
/** @experimental */
export type SetupDiff = z.output<typeof setupDiffSchema>;

const sorted = (items: readonly string[]): string[] =>
  [...items].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** What a row shows for a fact the person may not be told on that site. */
const NOT_READABLE = "not readable";

/**
 * One fact's row; a side given as null is one the person may not be told
 * there, which is shown as such and leaves the fact uncompared.
 */
function row(fact: string, from: string | null, to: string | null): SetupRow {
  const compared = from !== null && to !== null;
  return {
    fact,
    from: from ?? NOT_READABLE,
    to: to ?? NOT_READABLE,
    compared,
    differs: compared && from !== to,
  };
}

/** A list as a row shows it: sorted, or `none`. */
function listed(items: readonly string[]): string {
  return items.length === 0 ? "none" : sorted(items).join(", ");
}

/**
 * One row per plugin either side has, by name, a side without it `not
 * installed`; one uncompared row where either side's plugins can't be told.
 */
function pluginRows(
  from: SiteSetupSummary["plugins"],
  to: SiteSetupSummary["plugins"]
): SetupRow[] {
  if (from === null || to === null) {
    return [
      row(
        "Plugins",
        from === null ? null : listed(from.map(plugin => plugin.name)),
        to === null ? null : listed(to.map(plugin => plugin.name))
      ),
    ];
  }
  const versions = (plugins: NonNullable<SiteSetupSummary["plugins"]>) =>
    new Map(plugins.map(plugin => [plugin.name, plugin.version ?? "unknown"]));
  const fromVersions = versions(from);
  const toVersions = versions(to);
  const names = sorted([
    ...new Set([...fromVersions.keys(), ...toVersions.keys()]),
  ]);
  return names.map(name =>
    row(
      `Plugin ${name}`,
      fromVersions.get(name) ?? "not installed",
      toVersions.get(name) ?? "not installed"
    )
  );
}

/**
 * `to`'s setup next to `from`'s: a row per fact, the roles only one side
 * has, and a warning where both keep their media in one place.
 *
 * @experimental
 */
export function compareSetup(
  from: { readonly site: string; readonly setup: SiteSetupSummary },
  to: { readonly site: string; readonly setup: SiteSetupSummary }
): SetupDiff {
  const a = from.setup;
  const b = to.setup;
  const rows: SetupRow[] = [
    row("Nextly", a.nextly, b.nextly),
    row("Schema version", a.schemaVersion ?? "none", b.schemaVersion ?? "none"),
    row("Environment", a.environment, b.environment),
    ...pluginRows(a.plugins, b.plugins),
    row(
      "Roles",
      a.roles === null ? null : listed(a.roles),
      b.roles === null ? null : listed(b.roles)
    ),
    row(
      "Email provider",
      a.email.provider === null ? null : (a.email.provider.kind ?? "none"),
      b.email.provider === null ? null : (b.email.provider.kind ?? "none")
    ),
    row(
      "Catch-all address",
      a.email.catchAllSet ? "set" : "not set",
      b.email.catchAllSet ? "set" : "not set"
    ),
    row("Webhooks", a.webhooks, b.webhooks),
    row("Storage", a.storage.kind, b.storage.kind),
    row(
      "Changed defaults",
      listed(a.changedDefaults),
      listed(b.changedDefaults)
    ),
  ];
  const fromRoles = new Set(a.roles ?? []);
  const toRoles = new Set(b.roles ?? []);
  const bothRead = a.roles !== null && b.roles !== null;
  const sharedStorage =
    a.storage.fingerprint === null || b.storage.fingerprint === null
      ? null
      : a.storage.fingerprint === b.storage.fingerprint;
  const warnings =
    sharedStorage === true
      ? [
          `${from.site} and ${to.site} keep their media in the same storage and folder: deleting a file on one deletes it for both.`,
        ]
      : [];
  return {
    from,
    to,
    rows,
    roles: bothRead
      ? {
          onlyFrom: sorted([...fromRoles].filter(role => !toRoles.has(role))),
          onlyTo: sorted([...toRoles].filter(role => !fromRoles.has(role))),
        }
      : { onlyFrom: [], onlyTo: [] },
    sharedStorage,
    warnings,
    same: rows.every(each => each.compared && !each.differs),
  };
}
