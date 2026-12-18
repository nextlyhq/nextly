/**
 * A fresh site's starter header and footer, made once and chosen as the site's
 * default header and footer.
 *
 * A fresh site gets a published "Starter header" and "Starter footer"
 * (`starter-seed`), so its first page already looks like a website. They are
 * written straight into the site's own default for each part, through the
 * settings' one marked write. A site that draws its header and footer in
 * code, or keeps its components in a collection of its own, gets nothing.
 *
 * ## Once, for good
 *
 * The starter is made only where none was ever made: the starter's record
 * (`starter-record`) says it was, and a site that has chosen its own header or
 * footer (a component, or None) is left as it is. A site that deleted its
 * starter on purpose never gets it back. The order is the starter's two
 * components, then the record, then the settings. The record's row is the
 * claim between two processes seeding at once: the run whose insert lands made
 * the site's one starter, and the other removes its components and stops. A
 * failure at any step removes what the run made and rethrows, so the sweep
 * tries again with nothing half-made left behind.
 *
 * A run that stopped after its claim, before the settings were written, is
 * told from one still finishing by the claim's age: past a few minutes, its
 * starter becomes the site's default while the site still has none.
 *
 * ## Idempotent
 *
 * It runs on every start and as a recurring sweep, so a run on a site that has
 * its starter reads one row and writes nothing. Within one process, runs are
 * joined rather than raced: a run that starts while another is in flight waits
 * for that one's answer.
 *
 * @module default-layout/ensure-default
 */
import { defineJob, type JobDefinition } from "@nextlyhq/plugin-sdk";

import type { StarterComponents, StarterRecord } from "./starter-record";
import {
  createStarterComponents,
  removeStarterComponents,
  type StarterParts,
} from "./starter-seed";
import {
  readLayoutSettings,
  sitePartFields,
  writeLayoutSettings,
  type DefaultLayoutDirectApi,
  type DefaultLayoutSlugs,
  type LayoutSettings,
} from "./store";

/**
 * The job that runs the seed, kept as a sweep. Its name is the one the sweep
 * had while it also kept the header & footer sets, so a run a site has queued
 * under it still finds its task.
 */
const DEFAULT_LAYOUT_JOB = "page-builder:default-layout";

/** What the seed needs: the Direct API, the resolved slugs and a log. */
export interface EnsureDefaultDeps {
  readonly nextly: DefaultLayoutDirectApi;
  readonly slugs: DefaultLayoutSlugs;
  /** The RESOLVED pages collection the starter header's links list. */
  readonly pagesSlug: string;
  /** Where the seed says what it did. Called only when it changed something. */
  readonly warn: (message: string, meta?: Record<string, unknown>) => void;
  /**
   * What a fresh site's seed makes its starter header and footer with.
   * Absent where the site draws its header and footer in code, or keeps its
   * components in a collection of its own: such a site is seeded nothing.
   */
  readonly starter?: StarterParts;
  /** The clock a starter claim's age is judged by; the system's when absent. */
  readonly now?: () => Date;
}

/**
 * What one run did. `kept`: nothing to do. `adopted`: a run that stopped
 * after its claim left the starter, now the site's default. `seeded`: the
 * starter was made and chosen as the site's default.
 */
export type EnsureOutcome = "kept" | "adopted" | "seeded";

/** The run in flight in this process, which a concurrent caller joins. */
let inFlight: Promise<EnsureOutcome> | null = null;

/** Seed the starter where it is due, by the rule in the module docblock. */
export function ensureDefaultLayout(
  deps: EnsureDefaultDeps
): Promise<EnsureOutcome> {
  if (inFlight !== null) return inFlight;
  const run = ensureOnce(deps).finally(() => {
    inFlight = null;
  });
  inFlight = run;
  return run;
}

/**
 * How long a starter may stay claimed with the site's defaults still unchosen
 * before the claim counts as a run that stopped part-way. Far past any seed's
 * few writes, so a run still finishing is never taken over.
 */
const CLAIM_GRACE_MS = 5 * 60_000;

/** One run of the check and, where due, the seed. */
async function ensureOnce(deps: EnsureDefaultDeps): Promise<EnsureOutcome> {
  const starter = deps.starter;
  if (starter === undefined) return "kept";
  const claim = await starter.record.readClaim();
  if (claim !== null) {
    if (claim.record === "made") return "kept";
    const now = (deps.now ?? (() => new Date()))().getTime();
    const stopped =
      claim.claimedAt !== null &&
      now - claim.claimedAt.getTime() > CLAIM_GRACE_MS;
    return stopped ? adoptStarter(deps, claim.record) : "kept";
  }
  const settings = await readLayoutSettings(deps.nextly, deps.slugs);
  // A site that chose its own header or footer is never seeded over.
  if (partsChosen(settings)) return "kept";
  return seed(deps, starter, settings);
}

/** Whether the site has chosen either part: a component, or None. */
function partsChosen(settings: LayoutSettings): boolean {
  const { parts } = settings;
  return (
    parts.defaultHeader != null ||
    parts.noDefaultHeader === true ||
    parts.defaultFooter != null ||
    parts.noDefaultFooter === true
  );
}

/**
 * Make the starter, claim it as the site's one, and choose it as the site's
 * default header and footer.
 */
async function seed(
  deps: EnsureDefaultDeps,
  starter: StarterParts,
  settings: LayoutSettings
): Promise<EnsureOutcome> {
  const made = await createStarterComponents({ ...deps, starter });
  const undo = () =>
    removeStarterComponents({ ...deps, starter }, [
      made.header.id,
      made.footer.id,
    ]);
  let claimed: boolean;
  try {
    claimed = await starter.record.claim(made);
  } catch (error) {
    await undo();
    throw error;
  }
  // Another process made the site's starter first: its starter is the one
  // to keep, and this run removes what it made.
  if (!claimed) {
    await undo();
    return "kept";
  }
  try {
    // The site's defaults were read before this starter was made. While the
    // starter was being made and claimed, an administrator may have chosen
    // their own header or footer — the start seed is deliberately not
    // awaited, and their save has no revision this run read. Their choice is
    // theirs: read what the settings hold now, and where a choice stands,
    // keep it — this run releases its claim, removes the starter it made,
    // and answers as if the site had been seeded already. The read runs
    // inside this cleanup, so a failed read leaves the site the way the
    // seed's other failures do: claim released, starter removed, the next
    // start trying again.
    const current = await readLayoutSettings(deps.nextly, deps.slugs);
    if (partsChosen(current)) {
      await starter.record.release(made).catch((release: unknown) => {
        deps.warn(
          "[page-builder] the starter's record from a seed overtaken by a choice could not be removed",
          {
            error: release instanceof Error ? release.message : String(release),
          }
        );
      });
      await undo();
      return "kept";
    }
    await chooseStarter(deps, current, made);
  } catch (error) {
    await starter.record.release(made).catch((release: unknown) => {
      deps.warn(
        "[page-builder] the starter's record from a seed that did not finish could not be removed",
        {
          error: release instanceof Error ? release.message : String(release),
        }
      );
    });
    await undo();
    throw error;
  }
  deps.warn(
    "[page-builder] the site had no header or footer, so a starter header and footer were made and chosen as its defaults",
    { starterHeader: made.header.id, starterFooter: made.footer.id }
  );
  return "seeded";
}

/**
 * Choose a stopped run's starter as the site's default, while the site still
 * has chosen neither part.
 */
async function adoptStarter(
  deps: EnsureDefaultDeps,
  record: StarterRecord
): Promise<EnsureOutcome> {
  const settings = await readLayoutSettings(deps.nextly, deps.slugs);
  if (partsChosen(settings)) return "kept";
  await chooseStarter(deps, settings, record);
  deps.warn(
    "[page-builder] a seed stopped after making the starter header and footer, so they were chosen as the site's defaults",
    { starterHeader: record.header.id, starterFooter: record.footer.id }
  );
  return "adopted";
}

/**
 * Write the starter's two components as the site's default header and
 * footer, in one marked write made from `settings`, so a choice saved since
 * refuses this write rather than being overwritten.
 */
async function chooseStarter(
  deps: EnsureDefaultDeps,
  settings: LayoutSettings,
  made: StarterComponents
): Promise<void> {
  await writeLayoutSettings(deps.nextly, deps.slugs, settings, {
    ...sitePartFields("header", { kind: "component", id: made.header.id }),
    ...sitePartFields("footer", { kind: "component", id: made.footer.id }),
  });
}

/**
 * The seed as a job, kept queued as a sweep so the jobs runner runs it on
 * every pass without a timer of its own: it reads one row once the starter
 * was made. The deps are resolved per run, through the plugin's installed
 * context: the Direct API is not resolvable when the job is defined.
 */
export function defaultLayoutJob(
  deps: () => Promise<EnsureDefaultDeps>
): JobDefinition {
  return defineJob({
    slug: DEFAULT_LAYOUT_JOB,
    sweep: true,
    handler: async () => {
      await ensureDefaultLayout(await deps());
    },
  });
}
