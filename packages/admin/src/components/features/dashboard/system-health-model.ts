/**
 * What the System health card draws, read from its `load` answer: one status
 * line, then its facts (Nextly, Environment, Database, Connection,
 * Migrations, Storage, Email, Webhooks where the site's config changed their
 * default, Search off production, Background jobs, Scheduled work), each with
 * its value, a status
 * chip where it has one, and what to do about a problem; and, for Details, the
 * runtime and the plugins.
 *
 * Kept apart from the component so the reading is tested without rendering:
 * what each fact says in each state, and the rule the status line counts by.
 *
 * ## The counting rule
 *
 * **Problems:** a pending or failed migration, a failed schema change, a
 * failed storage write, an unencrypted connection to a database on another
 * machine in production, scheduled work that isn't running (a scheduled
 * release missed), and a held site. **Warnings:** a connection whose encryption could not be
 * read, background jobs that failed in the last 24 hours, scheduled work that
 * is late, no email provider in production, where the site sends its
 * password resets and invitations, and off production a site whose pages
 * don't ask search engines to stay away (its Proxy isn't installed). An
 * available update, a slow database, queued jobs and a fact that could not be
 * read or is still being checked are shown and never counted, and so is a
 * safety default the site's config changed ("changed in config").
 *
 * Every fact is read from the answer defensively: the answer reaches the
 * browser as plain JSON, and a fact this admin cannot read says "Couldn't
 * check", never that all is well.
 */

import { adminHref } from "@admin/constants/routes";
import { formatRelativeTime } from "@admin/lib/dashboard";

// Where setting up a runner is explained, kept with the scheduled-work
// actions that link to it too, so they need not import this model for it.
import { SCHEDULED_WORK_DOCS } from "../background-jobs/scheduled-work-docs";
import type { EnvironmentMark } from "../environments/environment-mark-model";
import { markName } from "../environments/environment-mark-words";
import {
  heldHealthDetail,
  isHeldEnvironment,
  parseHeldReason,
  type HeldReason,
} from "../environments/held-words";

import { isRecord, isText } from "./answer-guards";

/** A status chip's tone: the status token its dot is drawn in. */
export type HealthTone = "success" | "warning" | "destructive" | "info";

/** Where a fact's action leads: inside the admin, or the documentation. */
export interface HealthAction {
  label: string;
  href: string;
  /** Opens outside the admin, in a new tab: the documentation. */
  external?: true;
  /** Drawn with an arrow that says it opens outside the admin. */
  icon?: "external";
}

/** Which fact a row is. */
export type HealthFactId =
  | "version"
  | "environment"
  | "database"
  | "connection"
  | "migrations"
  | "storage"
  | "email"
  | "webhooks"
  | "search"
  | "jobs"
  | "scheduledWork";

/** One fact of the card. */
export interface HealthFact {
  id: HealthFactId;
  label: string;
  value: string;
  /** The value could not be read: drawn quietly, and never counted. */
  unread?: true;
  /** The Environment fact's value, drawn as the environment's tag. */
  environment?: EnvironmentMark;
  /** A status chip after the value: a word with a dot in its status's colour. */
  chip?: { label: string; tone: HealthTone };
  /** A quiet note after the value, such as "Couldn't check for updates". */
  note?: string;
  /** A second line: why a write failed, and through which adapter. */
  detail?: string;
  actions: HealthAction[];
  /** How many problems and warnings the fact counts toward the status line. */
  problems: number;
  warnings: number;
}

/** The status line: what it says, and its dot's tone. */
export interface HealthSummary {
  problems: number;
  warnings: number;
  text: string;
  tone: "success" | "warning" | "destructive";
}

/** Where a failed or pending migration is explained. */
export const MIGRATIONS_DOCS =
  "https://nextlyhq.com/docs/guides/production-migrations";

/** Where encrypting the database connection is explained. */
export const ENCRYPTION_DOCS =
  "https://nextlyhq.com/docs/database/encrypted-connections";

/** Where adding the site's Proxy is explained. */
export const PROXY_DOCS =
  "https://nextlyhq.com/docs/plugins/proxy#wire-the-proxy-once";

/**
 * What a page of the site was found to tell search engines, read by the card
 * from the site itself (`use-search-check`): `noindex` (they are asked to
 * stay away), `indexable` (they aren't), still `checking`, or `unread` where
 * the page could not be asked.
 */
export type SearchCheck = "checking" | "noindex" | "indexable" | "unread";

/** The Environment fact's note when whether the site is held could not be read. */
export const HELD_UNREAD = "Couldn't check whether the site is held";

/** What a fact says when its answer could not be read. */
export const COULD_NOT_CHECK = "Couldn't check";

const whole = (value: unknown): number =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;

const plural = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

/** A fact with nothing to count and no action, the shape most lines take. */
function fact(
  id: HealthFactId,
  label: string,
  value: string,
  rest: Partial<Omit<HealthFact, "id" | "label" | "value">> = {}
): HealthFact {
  return { id, label, value, actions: [], problems: 0, warnings: 0, ...rest };
}

/** A fact whose answer could not be read: quiet, and never counted. */
const unread = (id: HealthFactId, label: string): HealthFact =>
  fact(id, label, COULD_NOT_CHECK, { unread: true });

/** An admin link, when the path is one the admin draws. */
function adminAction(label: string, path: string): HealthAction[] {
  const href = adminHref(path);
  return href === undefined ? [] : [{ label, href }];
}

const OK_CHIP = { label: "OK", tone: "success" } as const;

/**
 * The Nextly line: the running version, and whether it is the newest in its
 * channel. Never "Latest" without a check that succeeded.
 */
function versionFact(data: Record<string, unknown>): HealthFact {
  if (!isText(data.version)) return unread("version", "Nextly");
  const latest = isRecord(data.latest) ? data.latest : {};
  if (latest.status === "latest") {
    return fact("version", "Nextly", data.version, {
      chip: { label: "Latest", tone: "success" },
    });
  }
  if (latest.status === "update" && isText(latest.version)) {
    return fact("version", "Nextly", data.version, {
      chip: { label: `${latest.version} available`, tone: "info" },
    });
  }
  return fact("version", "Nextly", data.version, {
    note: "Couldn't check for updates",
  });
}

/** Whether the server runs in production, when the answer says. */
function production(data: Record<string, unknown>): boolean {
  return isRecord(data.environment) && data.environment.production === true;
}

/**
 * The site's environment as the mark names it, where the answer says it: its
 * name ("No environment" where `NEXTLY_ENV` held a value that isn't one), the
 * site's own label, and whether it is held. Undefined where the server could
 * not read the environment.
 */
function environmentMarkOf(
  environment: Record<string, unknown>,
  reason: HeldReason | null
): EnvironmentMark | undefined {
  if (!isHeldEnvironment(environment.site)) return undefined;
  return {
    environment:
      reason?.kind === "unknown-environment-value" ? null : environment.site,
    label: isText(environment.label) ? environment.label : null,
    held: reason !== null,
  };
}

/**
 * The Environment fact's words, which the report a copy takes says too: the
 * mark's name and the site's label beside it; where the server could not
 * read the environment, the label, else production or development.
 */
function environmentWords(
  environment: Record<string, unknown>,
  mark: EnvironmentMark | undefined
): string {
  if (mark !== undefined) {
    return mark.label === null
      ? markName(mark)
      : `${markName(mark)} · ${mark.label}`;
  }
  if (isText(environment.label)) return environment.label;
  return environment.production === true ? "Production" : "Development";
}

/**
 * The environment: named in words as the mark names it (Local, Staging, Live)
 * with the site's own label beside it, drawn as the environment's tag. Where
 * the server could not read the environment, the site's label, else
 * production or development from the run mode. While the site is held, a
 * problem: a red "Held" chip and why, in the held banner's own words.
 */
function environmentFact(data: Record<string, unknown>): HealthFact {
  const environment = data.environment;
  if (!isRecord(environment) || typeof environment.production !== "boolean") {
    return unread("environment", "Environment");
  }
  const reason =
    isRecord(data.held) && data.held.held === true
      ? parseHeldReason(data.held.reason)
      : null;
  const mark = environmentMarkOf(environment, reason);
  const named = environmentWords(environment, mark);
  const shown = mark === undefined ? {} : { environment: mark };
  // Held mode that could not be read is said so, never read as not held.
  if (data.held === null) {
    return fact("environment", "Environment", named, {
      ...shown,
      note: HELD_UNREAD,
    });
  }
  if (reason === null) return fact("environment", "Environment", named, shown);
  return fact("environment", "Environment", named, {
    ...shown,
    chip: { label: "Held", tone: "destructive" },
    detail: heldHealthDetail(reason),
    problems: 1,
  });
}

const DIALECT_NAME: Readonly<Record<string, string>> = {
  postgresql: "PostgreSQL",
  mysql: "MySQL",
  sqlite: "SQLite",
};

/** The database: its kind and version, and how long one query took. */
function databaseFact(database: Record<string, unknown>): HealthFact {
  const kind =
    typeof database.dialect === "string" &&
    Object.hasOwn(DIALECT_NAME, database.dialect)
      ? DIALECT_NAME[database.dialect]
      : undefined;
  if (kind === undefined) return unread("database", "Database");
  const named = isText(database.serverVersion)
    ? `${kind} ${database.serverVersion}`
    : kind;
  const time =
    typeof database.roundTripMs === "number" &&
    Number.isFinite(database.roundTripMs)
      ? ` · ${Math.max(0, Math.round(database.roundTripMs))} ms`
      : "";
  return fact("database", "Database", `${named}${time}`);
}

/**
 * The connection: encrypted, not encrypted, or not checked. Not drawn at all
 * for a connection with nothing to encrypt (SQLite, a file). Not encrypted is
 * a problem only where it is exposed (production, another machine); not
 * checked is always a warning, and is never read as encrypted.
 */
function connectionFact(
  database: Record<string, unknown>
): HealthFact | undefined {
  const exposed = database.exposed === true;
  const howToFix: HealthAction[] = exposed
    ? [{ label: "How to fix", href: ENCRYPTION_DOCS, external: true }]
    : [];
  switch (database.encryption) {
    case "not-applicable":
      return undefined;
    case "encrypted":
      return fact("connection", "Connection", "Encrypted", { chip: OK_CHIP });
    case "unencrypted":
      return exposed
        ? fact("connection", "Connection", "Not encrypted", {
            chip: { label: "Risk", tone: "destructive" },
            actions: howToFix,
            problems: 1,
          })
        : fact("connection", "Connection", "Not encrypted");
    default:
      return fact("connection", "Connection", COULD_NOT_CHECK, {
        chip: { label: "Warning", tone: "warning" },
        actions: howToFix,
        warnings: 1,
      });
  }
}

/** The schema-change result, as the answer gave it. */
interface SchemaChanges {
  /** How many collections' last schema change failed, listed or not. */
  failed: number;
  /** One link per listed collection, then one for the rest. */
  links: HealthAction[];
}

/**
 * The schema-change result, when the answer holds one: its failed list and
 * how many more. Absent or malformed, it is undefined: no result was read,
 * which is not zero failures.
 */
function schemaChanges(schema: unknown): SchemaChanges | undefined {
  if (!isRecord(schema) || !Array.isArray(schema.failed)) return undefined;
  const { more } = schema;
  if (typeof more !== "number" || !Number.isInteger(more) || more < 0) {
    return undefined;
  }
  const links = schema.failed.flatMap((entry: unknown) =>
    isRecord(entry) && isText(entry.slug)
      ? adminAction(
          `Fix ${isText(entry.label) ? entry.label : entry.slug}`,
          `builder/collections/${encodeURIComponent(entry.slug)}`
        )
      : []
  );
  return {
    failed: schema.failed.length + more,
    links:
      more > 0
        ? [...links, ...adminAction(`${more} more`, "builder/collections")]
        : links,
  };
}

/** What a pending migrations line says: how many, when the answer counted them. */
function pendingValue(pending: unknown): string {
  const count = whole(pending);
  return count > 0 ? `${count} pending` : "Pending";
}

const RESOLVE: HealthAction = {
  label: "How to resolve",
  href: MIGRATIONS_DOCS,
  external: true,
};

/**
 * The migrations line: failed when a migration file did not apply, or a
 * collection's schema change did not (each a problem of its own); pending
 * while migrations are still applying (a problem); up to date only when the
 * answer says "ok" AND holds a schema-change result; and not checked
 * otherwise.
 */
function migrationsFact(data: Record<string, unknown>): HealthFact {
  const migrations = isRecord(data.migrations) ? data.migrations : {};
  const schema = schemaChanges(data.schemaChanges);
  const failedFiles = migrations.status === "failed";
  const failedSchema = (schema?.failed ?? 0) > 0;
  if (failedFiles || failedSchema) {
    return fact("migrations", "Migrations", "Failed", {
      chip: { label: "Failed", tone: "destructive" },
      actions: [...(failedFiles ? [RESOLVE] : []), ...(schema?.links ?? [])],
      problems: Number(failedFiles) + Number(failedSchema),
    });
  }
  if (migrations.status === "pending") {
    return fact("migrations", "Migrations", pendingValue(migrations.pending), {
      chip: { label: "Pending", tone: "destructive" },
      actions: [RESOLVE],
      problems: 1,
    });
  }
  if (migrations.status !== "ok" || schema === undefined) {
    return unread("migrations", "Migrations");
  }
  return fact("migrations", "Migrations", "Up to date");
}

const STORAGE_NAME: Readonly<Record<string, string>> = {
  local: "Local disk",
  s3: "S3",
  "vercel-blob": "Vercel Blob",
};

/** A storage adapter's type as people name it, or the type itself. */
function storageName(type: unknown): string | undefined {
  if (!isText(type)) return undefined;
  return Object.hasOwn(STORAGE_NAME, type) ? STORAGE_NAME[type] : type;
}

/**
 * The storage line: its adapter and working, or when, where and why its last
 * write failed (a problem); not checked for anything else.
 */
function storageFact(data: Record<string, unknown>, now: number): HealthFact {
  const storage = isRecord(data.storage) ? data.storage : {};
  if (storage.status === "ok") {
    return fact("storage", "Storage", storageName(storage.type) ?? "Working", {
      chip: OK_CHIP,
    });
  }
  if (storage.status !== "failed") return unread("storage", "Storage");
  const when = isText(storage.failedAt)
    ? ` ${formatRelativeTime(storage.failedAt, now)}`
    : "";
  const detail = [storage.reason, storage.adapter].filter(isText).join(" · ");
  return fact("storage", "Storage", `Last write failed${when}`, {
    chip: { label: "Failed", tone: "destructive" },
    ...(detail === "" ? {} : { detail }),
    actions: adminAction("Open media", "media"),
    problems: 1,
  });
}

/** The defaults a safety default's change is said on. */
type ChangeableDefault = "email" | "webhooks";

/**
 * The environment whose defaults the site's config changed, where it changed
 * `kind`'s: off production only, since production's can't change. Read
 * defensively; an answer without it changes nothing.
 */
function changedIn(
  data: Record<string, unknown>,
  kind: ChangeableDefault
): "local" | "staging" | undefined {
  const changed = data.changedDefaults;
  if (!isRecord(changed) || !Array.isArray(changed.changed)) return undefined;
  const { environment } = changed;
  return (environment === "local" || environment === "staging") &&
    changed.changed.includes(kind)
    ? environment
    : undefined;
}

/** What a changed default replaced, in its environment's words. */
const REPLACED_DEFAULT: Readonly<
  Record<ChangeableDefault, Readonly<Record<"local" | "staging", string>>>
> = {
  email: {
    staging:
      "A staging site sends all email, staff email included, to the test inbox unless its config says otherwise.",
    local:
      "A local site writes email to the log unless its config says otherwise.",
  },
  webhooks: {
    staging:
      "A staging site sends a webhook only where it is switched on unless its config says otherwise.",
    local: "A local site sends no webhooks unless its config says otherwise.",
  },
};

/** The chip of a default the site's config changed: said, never counted. */
const CHANGED_CHIP = { label: "Changed", tone: "info" } as const;

/**
 * The Webhooks line, drawn only where the site's config changed their
 * default: sent normally, changed in config, and the default it replaced.
 */
function webhooksFact(data: Record<string, unknown>): HealthFact | undefined {
  const environment = changedIn(data, "webhooks");
  if (environment === undefined) return undefined;
  return fact("webhooks", "Webhooks", "Sent normally (changed in config)", {
    chip: CHANGED_CHIP,
    detail: REPLACED_DEFAULT.webhooks[environment],
  });
}

/**
 * The chip and the replaced default of an email default the site's config
 * changed; undefined where it changed none.
 */
function changedEmailDefault(
  data: Record<string, unknown>
): Pick<HealthFact, "chip" | "detail"> | undefined {
  const changed = changedIn(data, "email");
  return changed === undefined
    ? undefined
    : { chip: CHANGED_CHIP, detail: REPLACED_DEFAULT.email[changed] };
}

/**
 * The email line: the provider by its label, or none set up, which is a
 * warning in production; in development, where mail is written to the
 * server's log, it is only said. Where the site's config changed the email
 * default, a provider's line says email is sent normally, changed in config,
 * and the default it replaced; with no provider, the change and the default
 * it replaced are said beside "Not set up", since nothing is sent yet.
 */
function emailFact(data: Record<string, unknown>): HealthFact {
  const email = data.email;
  if (!isRecord(email) || !("provider" in email))
    return unread("email", "Email");
  if (isText(email.provider)) {
    const changed = changedEmailDefault(data);
    return changed === undefined
      ? fact("email", "Email", email.provider, { chip: OK_CHIP })
      : fact(
          "email",
          "Email",
          `${email.provider} · sent normally (changed in config)`,
          changed
        );
  }
  if (email.provider !== null) return unread("email", "Email");
  return production(data)
    ? fact("email", "Email", "Not set up", {
        chip: { label: "Warning", tone: "warning" },
        actions: adminAction("Set up", "settings/email/sending"),
        warnings: 1,
      })
    : fact("email", "Email", "Not set up", {
        note: "Written to the server log",
        ...changedEmailDefault(data),
      });
}

/**
 * Whether the answer says search engines are asked to stay away from this
 * site (off production), so the card asks a page of it whether they are; or
 * `null` where what they are told could not be read. The one rule both the
 * Search fact and the page check go by.
 */
export function searchKeptOut(data: unknown): boolean | null {
  const search = isRecord(data) ? data.search : undefined;
  if (search === null) return null;
  return (
    isRecord(search) &&
    (search.indexing === "noindex" || search.indexing === "noindex-no-sitemap")
  );
}

const ADD_PROXY: HealthAction = {
  label: "Add the Proxy",
  href: PROXY_DOCS,
  external: true,
  icon: "external",
};

/**
 * The Search line, drawn off production only: hidden from search engines
 * where a page of the site asks them to stay away, else a warning that pages
 * can be indexed because the site's Proxy isn't installed, with how to add
 * it. Still checking is only said; a page that could not be asked, or a
 * search answer that could not be read, is couldn't check, never all well.
 */
function searchFact(
  data: Record<string, unknown>,
  check: SearchCheck | undefined
): HealthFact | undefined {
  const keptOut = searchKeptOut(data);
  if (keptOut === null) return unread("search", "Search");
  if (!keptOut) return undefined;
  switch (check) {
    case "noindex":
      return fact("search", "Search", "Hidden from search engines", {
        chip: OK_CHIP,
      });
    case "indexable": {
      const search = isRecord(data.search) ? data.search : {};
      const site =
        isHeldEnvironment(search.environment) &&
        search.environment !== "production"
          ? `this ${search.environment} site`
          : "this site";
      return fact("search", "Search", "Pages can be indexed", {
        chip: { label: "Warning", tone: "warning" },
        detail: `The site's Proxy isn't installed, so pages of ${site} don't tell search engines to stay away.`,
        actions: [ADD_PROXY],
        warnings: 1,
      });
    }
    case "unread":
      return unread("search", "Search");
    default:
      return fact("search", "Search", "Checking…");
  }
}

/**
 * The background jobs line: how many wait, and how many failed in the last
 * 24 hours, which is a warning. Queued jobs are only said.
 */
function jobsFact(data: Record<string, unknown>): HealthFact {
  const jobs = data.jobs;
  if (
    !isRecord(jobs) ||
    typeof jobs.queued !== "number" ||
    typeof jobs.failed !== "number"
  ) {
    return unread("jobs", "Background jobs");
  }
  const failed = whole(jobs.failed);
  const value = `${whole(jobs.queued)} queued · ${failed} failed (24 h)`;
  return failed > 0
    ? fact("jobs", "Background jobs", value, {
        chip: { label: "Failed", tone: "warning" },
        warnings: 1,
      })
    : fact("jobs", "Background jobs", value);
}

const SET_UP_RUNNER: HealthAction = {
  label: "How to fix",
  href: SCHEDULED_WORK_DOCS,
  external: true,
};

/**
 * The scheduled work line: when the last jobs pass started, or never, and the
 * server's verdict on it. Late is a warning; not running, a scheduled release
 * missed, is a problem and says how many. The verdict is the server's alone:
 * nothing here works out "late" from the time.
 */
function scheduledWorkFact(
  data: Record<string, unknown>,
  now: number
): HealthFact {
  const work = data.scheduledWork;
  if (
    !isRecord(work) ||
    (work.lastPassStartedAt !== null && !isText(work.lastPassStartedAt))
  ) {
    return unread("scheduledWork", "Scheduled work");
  }
  const value = isText(work.lastPassStartedAt)
    ? `Last ran ${formatRelativeTime(work.lastPassStartedAt, now)}`
    : "Never ran";
  switch (work.level) {
    case "none":
      return isText(work.lastPassStartedAt)
        ? fact("scheduledWork", "Scheduled work", value, { chip: OK_CHIP })
        : fact("scheduledWork", "Scheduled work", value);
    case "late":
      return fact("scheduledWork", "Scheduled work", value, {
        chip: { label: "Late", tone: "warning" },
        actions: [SET_UP_RUNNER],
        warnings: 1,
      });
    case "not-running": {
      const missed = whole(work.missedReleases);
      return fact("scheduledWork", "Scheduled work", value, {
        chip: { label: "Not running", tone: "destructive" },
        ...(missed > 0
          ? {
              detail: `${plural(missed, "scheduled release", "scheduled releases")} missed`,
            }
          : {}),
        actions: [SET_UP_RUNNER],
        problems: 1,
      });
    }
    default:
      return unread("scheduledWork", "Scheduled work");
  }
}

/**
 * The card's facts, in their order, from whatever the answer holds, and what
 * a page of the site was found to tell search engines, where the card asked
 * one (`searchKeptOut`).
 */
export function systemHealthFacts(
  data: unknown,
  now: number = Date.now(),
  search?: SearchCheck
): HealthFact[] {
  const answer = isRecord(data) ? data : {};
  const database = isRecord(answer.database) ? answer.database : {};
  const connection = connectionFact(database);
  const searched = searchFact(answer, search);
  const webhooks = webhooksFact(answer);
  return [
    versionFact(answer),
    environmentFact(answer),
    databaseFact(database),
    ...(connection === undefined ? [] : [connection]),
    migrationsFact(answer),
    storageFact(answer, now),
    emailFact(answer),
    ...(webhooks === undefined ? [] : [webhooks]),
    ...(searched === undefined ? [] : [searched]),
    jobsFact(answer),
    scheduledWorkFact(answer, now),
  ];
}

/**
 * The status line, counted from the facts: "Everything is working" with
 * neither problems nor warnings, else how many problems need attention, how
 * many things to check, or both.
 */
export function healthSummary(facts: readonly HealthFact[]): HealthSummary {
  const problems = facts.reduce((sum, item) => sum + item.problems, 0);
  const warnings = facts.reduce((sum, item) => sum + item.warnings, 0);
  const parts = [
    ...(problems > 0
      ? [plural(problems, "problem needs", "problems need") + " attention"]
      : []),
    ...(warnings > 0
      ? [plural(warnings, "thing", "things") + " to check"]
      : []),
  ];
  if (parts.length === 0) {
    return {
      problems,
      warnings,
      text: "Everything is working",
      tone: "success",
    };
  }
  return {
    problems,
    warnings,
    text: parts.join(" · "),
    tone: problems > 0 ? "destructive" : "warning",
  };
}

/** One name and value of Details' runtime or plugins. */
export interface HealthDetail {
  name: string;
  value: string;
}

/** Details' runtime: Node, Next.js and React, each as the answer gave it. */
export function runtimeDetails(data: unknown): HealthDetail[] {
  const runtime = isRecord(data) && isRecord(data.runtime) ? data.runtime : {};
  const named: [string, unknown][] = [
    ["Node", runtime.node],
    ["Next.js", runtime.next],
    ["React", runtime.react],
  ];
  return named.map(([name, value]) => ({
    name,
    value: isText(value) ? value : COULD_NOT_CHECK,
  }));
}

/** Details' plugins, by name (without the `@nextlyhq/` scope) and version. */
export function pluginDetails(data: unknown): HealthDetail[] {
  const plugins =
    isRecord(data) && Array.isArray(data.plugins) ? data.plugins : [];
  return plugins.flatMap((plugin: unknown) =>
    isRecord(plugin) && isText(plugin.name) && isText(plugin.version)
      ? [
          {
            name: plugin.name.replace(/^@nextlyhq\//, ""),
            value: plugin.version,
          },
        ]
      : []
  );
}
