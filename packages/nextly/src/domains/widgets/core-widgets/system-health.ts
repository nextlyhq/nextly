/**
 * Core's System health card, declared with `defineWidget` as a plugin
 * declares its own, for super-admins only: the Nextly version and whether it
 * is the newest in its channel, the environment, the database and whether its
 * connection is encrypted, migrations, storage, email, background jobs and
 * whether scheduled work is running; with the runtime and plugins for its
 * Details. One module per widget;
 * `core-widgets/index.ts` lists them in their order.
 *
 * ## Only a super-admin is told it exists
 *
 * Its id is in `SUPER_ADMIN_WIDGET_IDS`, which the dashboard's one audience
 * decision reads: nobody else is offered it, may place it or is handed its
 * card. Its read also asks again, as the caller its services were bound for,
 * before it reads anything, so no path that skipped the audience reaches it.
 *
 * ## It is never hidden for being empty
 *
 * Its lines are always drawn, "up to date" and "working" included: a card
 * that left the dashboard while all was well would read the same as one
 * nobody could load.
 *
 * ## Its read is handed in
 *
 * The read is given to this module by the System health source when it is
 * registered (`provideSystemHealth`), rather than imported: the widget list is
 * read by the admin's tests and by every reader of core's ids, none of which
 * should reach the ledger and storage modules it reads through.
 *
 * @module domains/widgets/core-widgets/system-health
 */

import { NextlyError } from "../../../errors/nextly-error";
import type {
  ChangeableDefault,
  SearchDefault,
} from "../../environments/defaults";
import type { SiteEnvironment } from "../../environments/environments";
import type { HeldReasonView } from "../../environments/held/reason";
import type {
  DatabaseHealth,
  EmailHealth,
  JobsHealth,
  LatestVersion,
  PluginHealth,
  RuntimeHealth,
  ScheduledWorkHealth,
} from "../../health/health-types";
import {
  defineWidget,
  type WidgetReadServices,
} from "../declaration/define-widget";
import { processHeld } from "../process-held";
import type { WidgetScope } from "../widget-scope";

import { CORE_WIDGET_ID } from "./ids";

/** Whether migrations are applied: all of them, some still applying, or some that did not finish. */
export type SystemHealthMigrationStatus = "ok" | "pending" | "failed";

/** What System health answers: plain JSON, which is what reaches the browser. */
export interface SystemHealthData {
  /** The running Nextly version, such as "0.0.2-alpha.66". */
  version: string;
  /** The running version against its release channel's newest. */
  latest: LatestVersion;
  /**
   * Whether the server runs in production, the site's own name for the
   * deployment (`admin.environment.label`) when it gives one, and the site's
   * environment (`site`), from the environment service, absent where it could
   * not be read.
   */
  environment: { production: boolean; label?: string; site?: SiteEnvironment };
  /**
   * Whether the site is held, and why (`environments/held`): a danger item
   * while it is. Null when it could not be read, never read as not held.
   *
   * @experimental
   */
  held: { held: false } | { held: true; reason: HeldReasonView } | null;
  /**
   * What search engines are told on this site, by its environment: the
   * environment and its search default, from the environment service. Null
   * when it could not be read. Whether the site's Proxy sends it is read by
   * the admin from the site's own home page, since only an answer the Proxy
   * gives shows it.
   *
   * @experimental
   */
  search: { environment: SiteEnvironment; indexing: SearchDefault } | null;
  /**
   * The safety defaults the site's config changed (`admin.environment.defaults`),
   * for the environment it changed them in: each shows on the card as sent
   * normally, "changed in config". Absent where the config changed none or
   * it could not be read, which shows no change rather than a wrong one.
   *
   * @experimental
   */
  changedDefaults?: {
    environment: SiteEnvironment;
    changed: ChangeableDefault[];
  };
  /** The database, its round trip, and whether its connection is encrypted. */
  database: DatabaseHealth;
  migrations: {
    status: SystemHealthMigrationStatus;
    /** Migrations whose last attempt failed or never finished. */
    failed: number;
    /**
     * Migrations still being applied: by this process at boot, or by another
     * (a CLI, a second instance) that recorded an attempt within the stale
     * threshold; 0 when unknown.
     */
    pending: number;
  };
  /** Collections whose last schema change failed, the first few by label. */
  schemaChanges: {
    failed: { slug: string; label: string }[];
    /** How many more failed beyond those listed. */
    more: number;
  };
  storage: {
    status: "ok" | "failed";
    /** The storage adapter's type: "local", "s3", "vercel-blob"; absent when unread. */
    type?: string;
    /** When the last write failed, as an ISO 8601 instant. */
    failedAt?: string;
    /** The adapter's type: "local", "s3". */
    adapter?: string;
    /** One short, non-sensitive sentence saying what went wrong. */
    reason?: string;
  };
  /** The provider email is sent through; `null` when it could not be read. */
  email: EmailHealth | null;
  /** Background jobs by state; `null` when they could not be counted. */
  jobs: JobsHealth | null;
  /**
   * Whether scheduled work is running: late, not running or fine, when the
   * last pass started and how many releases were missed; `null` when it could
   * not be read.
   */
  scheduledWork: ScheduledWorkHealth | null;
  /** Node, Next.js and React, for Details. */
  runtime: RuntimeHealth;
  /** Each plugin by name and version, for Details. */
  plugins: PluginHealth[];
}

/**
 * What one System health read is handed besides its caller: the card's
 * signal, and, from a dashboard batch, the batch's instant and the work its
 * core cards share, so a fact Needs attention reads too is read once.
 */
export interface SystemHealthReadOptions {
  signal: AbortSignal;
  now?: Date;
  scope?: WidgetScope;
}

/** The System health read for the caller a card's read services were bound for. */
type SystemHealthRead = (
  services: WidgetReadServices,
  opts: SystemHealthReadOptions
) => Promise<SystemHealthData>;

/**
 * The read the System health source provided, held for the process
 * (`processHeld`): Next.js and Turbopack can evaluate this module in more than
 * one server graph, and the source registered at boot and the card answered
 * on a request can each hold a different copy.
 */
const provided = processHeld(
  "nextly.dashboard.systemHealth",
  (): { read?: SystemHealthRead } => ({}),
  (held): held is { read?: SystemHealthRead } =>
    typeof held === "object" && held !== null
);

/** Hands the card its read; the System health source does, when it is registered. */
export function provideSystemHealth(read: SystemHealthRead): void {
  provided.read = read;
}

/**
 * The install's health, read as the caller `services` were bound for: the
 * card's own read, which refuses anyone but a super-admin before it reads
 * anything. The diagnostics report reads it too, so the card, its Details and
 * the report never disagree.
 */
export async function readSystemHealth(
  services: WidgetReadServices,
  opts: SystemHealthReadOptions
): Promise<SystemHealthData> {
  const read = provided.read;
  if (read === undefined) {
    // Booted without the System health source: a fault of the install,
    // never a card claiming all is well.
    throw NextlyError.internal({
      logContext: { reason: "system-health-not-provided" },
    });
  }
  return read(services, opts);
}

/** The runtime and plugins every preview shows. */
const PREVIEW_DETAILS = {
  runtime: { node: "24.11.0", next: "16.0.1", react: "19.2.0" },
  plugins: [{ name: "@nextlyhq/plugin-seo", version: "0.0.2-alpha.66" }],
} satisfies Pick<SystemHealthData, "runtime" | "plugins">;

/** A healthy install, for the preview board. */
const HEALTHY: SystemHealthData = {
  version: "0.0.2-alpha.66",
  latest: { status: "latest", version: "0.0.2-alpha.66" },
  environment: { production: true },
  held: { held: false },
  search: { environment: "production", indexing: "normal" },
  database: {
    dialect: "postgresql",
    serverVersion: "17.2",
    roundTripMs: 4,
    encryption: "encrypted",
    exposed: true,
  },
  migrations: { status: "ok", failed: 0, pending: 0 },
  schemaChanges: { failed: [], more: 0 },
  storage: { status: "ok", type: "s3" },
  email: { provider: "Resend" },
  jobs: { queued: 2, running: 0, failed: 0 },
  scheduledWork: {
    level: "none",
    lastPassStartedAt: "2026-10-30T07:58:00.000Z",
    missedReleases: 0,
  },
  ...PREVIEW_DETAILS,
};

/** An install with a problem on every line, for the preview board. */
const WITH_PROBLEMS: SystemHealthData = {
  version: "0.0.2-alpha.66",
  latest: { status: "unknown" },
  environment: { production: true },
  held: { held: false },
  search: { environment: "production", indexing: "normal" },
  database: {
    dialect: "postgresql",
    serverVersion: "17.2",
    roundTripMs: 4,
    encryption: "unencrypted",
    exposed: true,
  },
  migrations: { status: "failed", failed: 1, pending: 0 },
  schemaChanges: { failed: [{ slug: "posts", label: "Posts" }], more: 0 },
  storage: {
    status: "failed",
    type: "s3",
    failedAt: "2026-10-30T08:00:00.000Z",
    adapter: "s3",
    reason: "The storage service could not be reached.",
  },
  email: { provider: null },
  jobs: { queued: 2, running: 0, failed: 3 },
  scheduledWork: {
    level: "not-running",
    lastPassStartedAt: null,
    missedReleases: 1,
  },
  ...PREVIEW_DETAILS,
};

export const systemHealthWidget = defineWidget({
  id: CORE_WIDGET_ID.systemHealth,
  // Drawn beside its name in the add panel.
  icon: "Shield",
  title: "System health",
  description:
    "Versions, database, migrations, storage, email, jobs and scheduled work. For super-admins.",
  // Half the width by default: a fact's name, its value and a chip or a
  // "How to fix" fit on one line. A third at the least, two thirds at the
  // most. Heights fit the content; `h` is kept for stored layouts.
  size: {
    default: { w: 6, h: 4 },
    min: { w: 4, h: 2 },
    max: { w: 8, h: 4 },
  },
  load: ({ services, signal, now, scope }) =>
    readSystemHealth(services, { signal, now, scope }),
  view: { component: "core#SystemHealth" },
  // Never empty: its lines are the answer whatever they say.
  isEmpty: () => false,
  preview: [
    { name: "Healthy", data: HEALTHY },
    { name: "With problems", data: WITH_PROBLEMS },
  ],
});
