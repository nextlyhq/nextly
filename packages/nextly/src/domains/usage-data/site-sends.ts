/**
 * What a running site sends after a request: its milestones as they pass,
 * and at most one daily summary a day.
 *
 * Run only after a response has been sent (`after-response`), never at start
 * and never in a request's own path. Each run decides, in this order:
 *
 * 1. Nothing at all for a test run (a test runner, or `CI` set): its database
 *    is not a site anyone uses, so not even a milestone is recorded.
 * 2. Nothing before the site has its first administrator: its switch is the
 *    first administrator's to choose, so nothing is decided before it.
 * 3. Whether the site shares now: its switch on, no server variable locking
 *    it, and the site not held (the held gate's own answer). Only then is
 *    anything sent.
 * 4. Milestones that passed are recorded either way, `sent` when the site
 *    shares and `not-sent` when not, so one that passed while the site was off
 *    is never sent later. A held site records nothing in a database that is
 *    not its own to hold (a preview on production's database): that site's
 *    milestones are the stamped site's to record.
 * 5. The daily summary, while the site shares, claimed in the database first.
 *
 * Several servers on one database send each milestone once and one summary a
 * day: every record and claim is a compare-and-set in `nextly_meta`, and only
 * the server whose write landed sends. The answer to "How did you hear about
 * Nextly?" reaches this run in memory and leaves only in its event.
 *
 * @module domains/usage-data/site-sends
 * @experimental
 */

import {
  AGENT_NAMES,
  countRange,
  detectAgent,
  openSiteUsage,
  pluginsOn,
  siteTestRun,
  usageDebug,
  type HEARD_FROM,
  type SiteUsageOptions,
  type SiteUsageSession,
} from "@nextlyhq/telemetry";

import type { SiteEnvironment } from "../environments/environments";
import type { HeldMode } from "../environments/held/gate";
import type { MetaService } from "../meta/services/meta-service";

import { USAGE_META_KEYS } from "./keys";
import {
  keepMilestoneBaseline,
  milestonesAlreadyPassed,
  milestonesSettled,
  readMilestones,
  recordMilestone,
  settleWaitingMilestone,
  type MilestoneMark,
  type MilestoneRecord,
  type SiteMilestone,
  type WaitingMilestone,
} from "./milestones";
import type { SiteCounts } from "./site-facts";
import {
  claimSummary,
  readLastSummary,
  summaryDay,
  summaryOwed,
} from "./summary";
import { readUsageSwitch } from "./switch";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The answer to "How did you hear about Nextly?" a first administrator's
 * event carries: one of the screen's answers, `skipped` when the person
 * skipped it, or `not_asked` where nothing asked it.
 *
 * @experimental
 */
export type HeardFrom = (typeof HEARD_FROM)[number];

/** What a request asks of the run that follows its response. @experimental */
export interface SiteUsageAsk {
  /** Whether the request could have changed the site (any method but GET and HEAD). */
  mutating: boolean;
  /** The first administrator this request made, with the screen's answer. */
  firstAdmin?: { heardFrom: HeardFrom };
}

/** What a run found, for the server's own note of what is left to do. @experimental */
export interface SiteUsageProgress {
  /** Whether the site shares usage data now. */
  sharing: boolean;
  /** Whether today's summary needs nothing more from this server. */
  summaryDone: boolean;
  /** Whether every milestone is settled. */
  milestonesSettled: boolean;
}

/** What a run reads and sends through. @experimental */
export interface SiteUsageDeps {
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent" | "compareAndSet">;
  /** The server's environment. */
  env: Env;
  now: () => Date;
  nextlyVersion: string;
  database: "sqlite" | "postgresql" | "mysql";
  hasAdministrator: () => Promise<boolean>;
  /** The held gate's answer for the running site. */
  held: () => Promise<HeldMode>;
  /** The environment service's answer for the running site. */
  environment: () => Promise<SiteEnvironment>;
  counts: () => Promise<SiteCounts>;
  /** The configured plugins' package names. */
  plugins: () => readonly string[];
  /** For tests: where and how the session sends. */
  session?: Pick<
    SiteUsageOptions,
    "endpoint" | "fetch" | "timeoutMs" | "debugWrite"
  >;
}

/** A stored site ID, or null for none or one that is not the site's random ID. */
async function siteIdOf(meta: SiteUsageDeps["meta"]): Promise<string | null> {
  const entry = await meta.getEntry<unknown>(USAGE_META_KEYS.siteId);
  return entry.present &&
    typeof entry.value === "string" &&
    /^[0-9a-f]{32}$/.test(entry.value)
    ? entry.value
    : null;
}

/** The install ID kept, as a milestone carries it, or nothing. */
async function installIdOf(
  meta: SiteUsageDeps["meta"]
): Promise<{ install_id?: string }> {
  const entry = await meta.getEntry<unknown>(USAGE_META_KEYS.installId);
  return entry.present && typeof entry.value === "string"
    ? { install_id: entry.value }
    : {};
}

/** An agent's name as the catalog lists it, or undefined. */
function agentNamed(name: string | undefined) {
  return AGENT_NAMES.find(agent => agent === name);
}

/** The run's state, carried between its steps. */
interface Run {
  deps: SiteUsageDeps;
  ask: SiteUsageAsk;
  session: SiteUsageSession;
  /** Whether what passes is sent. */
  sends: boolean;
  /** Whether today's summary is owed. */
  owed: boolean;
  /**
   * Debug mode: every event is printed as it would be sent, and nothing is
   * recorded, settled or claimed, so a later run that sends finds all of it
   * still to send.
   */
  dry: boolean;
  at: string;
  milestone: { install_id?: string };
  counts: () => Promise<SiteCounts>;
}

/** The mark a milestone passing now is recorded with. */
function markOf(run: Run): MilestoneMark {
  return { at: run.at, outcome: run.sends ? "sent" : "not-sent" };
}

/**
 * Record `name`, which the record read showed open, as passing now: true when
 * this run recorded it, so it alone sends it. A dry run records nothing and
 * answers true, so the event is printed as it would be sent.
 */
function recordPassing(run: Run, name: SiteMilestone): Promise<boolean> {
  if (run.dry) return Promise.resolve(true);
  return recordMilestone(run.deps.meta, name, markOf(run));
}

/** Record `name` as passing now, and send it where this run recorded it. */
async function passMilestone(
  run: Run,
  name: Exclude<SiteMilestone, "admin_first_opened">
): Promise<void> {
  const recorded = await recordPassing(run, name);
  if (recorded && run.sends) run.session.capture(name, run.milestone);
}

/**
 * The first administrator this request made, with the screen's answer. In a
 * dry run it is left `waiting`, as a first administrator made headless is:
 * no later request carries the answer again, so without the mark a run with
 * debug mode off would never send it. It is sent then as `not_asked`, since
 * the answer is never stored.
 */
async function answeredFirstAdmin(
  run: Run,
  heardFrom: HeardFrom
): Promise<void> {
  const by = detectAgent(run.deps.env);
  const recorded = run.dry
    ? await recordMilestone(run.deps.meta, "admin_first_opened", {
        at: run.at,
        outcome: "waiting",
        runBy: by.run_by,
        ...(by.agent ? { agent: by.agent } : {}),
      })
    : await recordPassing(run, "admin_first_opened");
  if (!recorded || !run.sends) return;
  run.session.capture("admin_first_opened", {
    heard_from: heardFrom,
    run_by: by.run_by,
    ...(by.agent ? { agent: by.agent } : {}),
    ...run.milestone,
  });
}

/**
 * The first administrator made headless, `mark` as the record read it,
 * waiting for the site to send it: settled by this run, or, in a dry run,
 * left waiting.
 */
async function waitingFirstAdmin(
  run: Run,
  mark: WaitingMilestone
): Promise<void> {
  const waiting = run.dry
    ? mark
    : await settleWaitingMilestone(
        run.deps.meta,
        "admin_first_opened",
        run.sends ? "sent" : "not-sent"
      );
  if (waiting === null || !run.sends) return;
  const agent = agentNamed(waiting.agent);
  run.session.capture("admin_first_opened", {
    heard_from: "not_asked",
    run_by: waiting.runBy,
    ...(agent ? { agent } : {}),
    ...run.milestone,
  });
}

/** The first administrator's milestone: made by this request, or waiting. */
async function firstAdminMilestone(
  run: Run,
  record: MilestoneRecord
): Promise<void> {
  const mark = record.admin_first_opened;
  const answer = run.ask.firstAdmin;
  if (answer && mark === undefined) {
    await answeredFirstAdmin(run, answer.heardFrom);
  } else if (mark?.outcome === "waiting") {
    await waitingFirstAdmin(run, mark);
  }
}

/**
 * The first collection and the first published document, read from what the
 * site holds: a site that has any has passed the milestone. Asked after a
 * request that could have changed the site, or with the summary's counts.
 */
async function contentMilestones(
  run: Run,
  record: MilestoneRecord
): Promise<void> {
  const collection = record.first_collection_created === undefined;
  const published = record.first_page_published === undefined;
  if (!collection && !published) return;
  const counts = await run.counts();
  if (collection && counts.collections > 0) {
    await passMilestone(run, "first_collection_created");
  }
  if (published && counts.publishedDocuments > 0) {
    await passMilestone(run, "first_page_published");
  }
}

/** Claim and send today's summary. */
async function dailySummary(run: Run, environment: SiteEnvironment) {
  const counts = await run.counts();
  const properties = {
    database: run.deps.database,
    collections: countRange(counts.collections),
    singles: countRange(counts.singles),
    published_documents: countRange(counts.publishedDocuments),
    ...pluginsOn(run.deps.plugins()),
  };
  const now = new Date(run.at);
  // What the summary says is kept with its claim, the environment beside it,
  // for `nextly telemetry status` to show what was last sent.
  const claimed =
    run.dry ||
    (await claimSummary(run.deps.meta, now, { ...properties, environment }));
  if (claimed) run.session.capture("daily_summary", properties);
}

/**
 * Whether this run may record milestones: the record started, a milestone
 * still open, and the database the site's own to record in (a held site on
 * a database not its own records nothing there).
 */
function milestonesOpen(
  record: MilestoneRecord | null,
  held: HeldMode
): record is MilestoneRecord {
  const mayRecord = !held.held || held.holdsWaiting;
  return record !== null && mayRecord && !milestonesSettled(record);
}

/**
 * Whether the content milestones are asked: after a request that could have
 * changed the site, with the summary's counts, and on every run while the
 * site is not sending, so a milestone passed while off (a publish a
 * scheduled job made, with no request that changed anything) is recorded as
 * such before the site could be sending again.
 */
function contentDue(run: Run): boolean {
  const { ask } = run;
  return ask.mutating || ask.firstAdmin !== undefined || run.owed || !run.sends;
}

/**
 * Record the milestones that passed, sending those this run recorded while
 * the site sends; the record as it stands after.
 */
async function recordMilestones(
  run: Run,
  held: HeldMode
): Promise<MilestoneRecord | null> {
  const record = await readMilestones(run.deps.meta);
  if (!milestonesOpen(record, held)) return record;
  await firstAdminMilestone(run, record);
  if (contentDue(run)) {
    await contentMilestones(
      run,
      (await readMilestones(run.deps.meta)) ?? record
    );
  }
  return readMilestones(run.deps.meta);
}

/**
 * Send what the site owes after one request, as above. Answers null where
 * nothing could be decided (a test run, no site ID, no administrator yet).
 *
 * @experimental
 */
export async function sendSiteUsage(
  deps: SiteUsageDeps,
  ask: SiteUsageAsk
): Promise<SiteUsageProgress | null> {
  if (siteTestRun(deps.env) !== null) return null;
  const siteId = await siteIdOf(deps.meta);
  if (siteId === null || !(await deps.hasAdministrator())) return null;
  const now = deps.now();

  let counted: Promise<SiteCounts> | undefined;
  const counts = () => (counted ??= deps.counts());
  // Debug mode changes no stored usage state (`Run.dry`).
  const dry = usageDebug(deps.env);
  // Started by the first start of this release; begun here only where that
  // start could not write it, and then as an existing site's.
  if (!dry) {
    await keepMilestoneBaseline(
      deps.meta,
      () => milestonesAlreadyPassed(deps.hasAdministrator, counts),
      now
    );
  }

  const [held, environment, switchState] = await Promise.all([
    deps.held(),
    deps.environment(),
    readUsageSwitch(deps.meta, deps.env),
  ]);
  const sharing =
    !held.held && switchState.enabled && switchState.lockedBy === null;
  const session = openSiteUsage({
    nextlyVersion: deps.nextlyVersion,
    siteId,
    environment,
    switchOn: sharing,
    env: deps.env,
    ...deps.session,
  });
  const sends = sharing && session.decision.on;
  const owed =
    sends &&
    summaryOwed(
      (await readLastSummary(deps.meta)).summary?.day ?? null,
      summaryDay(now)
    );
  const run: Run = {
    deps,
    ask,
    session,
    sends,
    owed,
    dry,
    at: now.toISOString(),
    milestone: await installIdOf(deps.meta),
    counts,
  };

  // Every event recorded or claimed is sent, even where later work fails:
  // its record refuses it to every later run, so it is now or never.
  let record: MilestoneRecord | null = null;
  try {
    record = await recordMilestones(run, held);
    if (owed) await dailySummary(run, environment);
  } finally {
    await session.flush();
  }

  return {
    sharing: run.sends,
    // Sent or claimed by another server, today's summary is done; not
    // sharing, it is not, so a later request sees the switch turned on.
    summaryDone: run.sends,
    milestonesSettled: milestonesSettled(record),
  };
}
