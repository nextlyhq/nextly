/**
 * The setup steps this reader is offered, and how far through them they are,
 * decided on the server from the site's state.
 *
 * A step is DETECTED, never self-reported, and offered only to someone who
 * could finish it: a step a reader cannot complete is an offer that lands on a
 * surface that refuses them. In order: the admin account, email, image
 * storage, sample content, a style and inviting the team, then creating a
 * collection, adding a first entry and filling in the Singles (one step for
 * all of them).
 *
 * "Not known" is an answer of its own, and it is the answer's as a whole: a
 * registry that cannot be listed, a count that ran out of time, a check that
 * failed. The card then says it could not check setup and offers Retry, so no
 * step is ever drawn as waiting on a guess.
 *
 * @module domains/widgets/setup
 */

import { callerMayPerform } from "../../auth/access/route-gate-adapters";
import { authorizationGroups } from "../../auth/entity-read-access";
import type { SampleContentState } from "../../database/seeders/sample-content";
import { getService } from "../../di";
import type { ReadCaller } from "../../services/dashboard/readable-resources";
import { isSuperAdminOrRefuse } from "../../services/lib/permissions";
import { isBuilderEnabled } from "../../shared/builder-access";
import {
  lastCheckedStorage,
  mediaUploadRoute,
  storageInUse,
  storagePlace,
  type StorageInUse,
  type StoragePlace,
} from "../../storage/setup-check";
import { getMediaStorage } from "../../storage/storage";
import { providerTestAccepted } from "../email/delivery-record";

import type { ConditionProbe } from "./condition-probe";
import {
  CONTENT_CHECK_BUDGET_MS,
  queryableSlugs,
  updateVerdict,
} from "./reader-content";
import {
  isSkippableKind,
  talliedSetup,
  type EmailSetupStep,
  type SetupAnswer,
  type SetupSingle,
  type SetupStep,
  type SkippableSetupStepKind,
  type StorageSetupStep,
} from "./setup-steps";

/** At most this many Singles' stored documents are read at once by the fallback. */
const FALLBACK_CONCURRENCY = 8;

/**
 * What a step's rule answers when its own check could not be made: no step,
 * and the whole answer not known. Not a step marked "waiting": that check is
 * also what decides whether the step is offered at all.
 */
const NOT_KNOWN = Symbol("not known");
type NotKnown = typeof NOT_KNOWN;

/** A step's rule: the step, `undefined` when it is not offered, or not known. */
type StepAnswer = SetupStep | undefined | NotKnown;

/**
 * "Start with sample content": done once anyone loaded or declined it, which
 * is recorded for the whole site. Open while nobody has answered and the site
 * holds no entry (`dashboard-layout` R-18), so an established site is not
 * offered it.
 *
 * A load the site started and nobody has seen through keeps the step open
 * with that load, whatever the site holds since: a load creates entries as it
 * runs, and its outcome stays until somebody acts on it (R-19), so neither an
 * unfinished nor a failed run may drop the step and let setup finish over it.
 *
 * When the site's answer cannot be read, the step is open with nothing to
 * offer where the site holds no entry, so "Add your first entry" is shown and
 * no load; elsewhere setup is not known as a whole, as for every other check:
 * dropping the step instead could let the remaining steps finish setup and
 * retire the card for good over an outage.
 *
 * Whether the project provides the route, and whether it would let this
 * reader load, only the route can say: the admin asks it, and drops the step
 * when it refuses.
 */
async function sampleStep(probe: ConditionProbe): Promise<StepAnswer> {
  const state: SampleContentState | undefined = await probe
    .sampleContent()
    .catch(() => undefined);
  if (state?.answer !== undefined) {
    return { kind: "sample", status: "done", answer: state.answer };
  }
  if (state?.run !== undefined) {
    return { kind: "sample", status: "open", run: state.run };
  }
  return sampleOffer(probe, state !== undefined);
}

/**
 * The offer, while nobody has answered and no load stands: open on a site
 * with no entry, with nothing to offer where the site's answer could not be
 * read (`readable`), and not offered once there is an entry, unless the
 * answer could not be read, which makes setup not known.
 */
async function sampleOffer(
  probe: ConditionProbe,
  readable: boolean
): Promise<StepAnswer> {
  const content = await probe.hasContent();
  if (content === "unknown") return NOT_KNOWN;
  if (content) return readable ? undefined : NOT_KNOWN;
  return readable
    ? { kind: "sample", status: "open" }
    : { kind: "sample", status: "open", unreadable: true };
}

/** "Create your admin account": done for whoever reads the card, who made one to sign in. */
function accountStep(): StepAnswer {
  return { kind: "account", status: "done" };
}

/** At most this many characters of one plugin's reason reach the hint. */
const MAX_REASON_LENGTH = 80;

/** A reason as the hint says it: trimmed, and cut short with "…" past the limit. */
function shortReason(reason: string): string {
  const trimmed = reason.trim();
  return trimmed.length <= MAX_REASON_LENGTH
    ? trimmed
    : `${trimmed.slice(0, MAX_REASON_LENGTH - 1).trimEnd()}…`;
}

/**
 * The reason each installed plugin that says it sends email gives, in the
 * plugins' order, as the booted instance registered them: the plugin's own
 * words, so core names no plugin. A plugin turned off says nothing, each
 * reason is said once, and one that is not text (a plugin written in
 * JavaScript is not held to its types) is passed over, never thrown on.
 */
function emailReasons(): string[] {
  const reasons: string[] = [];
  for (const plugin of getService("config").plugins ?? []) {
    if (plugin.enabled === false) continue;
    const reason: unknown = plugin.sendsEmail?.reason;
    if (typeof reason !== "string" || reason.trim() === "") continue;
    const said = shortReason(reason);
    if (!reasons.includes(said)) reasons.push(said);
  }
  return reasons;
}

/**
 * Whether this reader can finish the site's own setup: a person who holds
 * super-admin, as the setup card, Settings › Email, the storage check and every
 * skip are theirs alone. An API key never is. The one decision: the email and
 * storage steps are offered by it, and the setup route (`PUT
 * /api/dashboard/setup`) is guarded by it, so what the card offers and what the
 * route allows cannot drift apart. A role read that fails rejects: the steps'
 * deadline wrapper takes that as not known, so the card says it could not
 * check setup, and the route refuses.
 */
export async function isSetupReader(caller: ReadCaller): Promise<boolean> {
  if (caller.authenticatedScope?.actorType === "apiKey") return false;
  return isSuperAdminOrRefuse(caller.user.id);
}

/**
 * "Set up email": done once the default provider is on and a test send from it was
 * accepted, read from the email domain's own record of the send. Its hint
 * carries why installed plugins need it. Offered only to a reader who can
 * finish the site's setup (`siteSetup`).
 */
async function emailStep(
  siteSetup: Promise<boolean>,
  signal: AbortSignal
): Promise<StepAnswer> {
  if (!(await siteSetup)) return undefined;
  signal.throwIfAborted();
  const accepted = await providerTestAccepted(getService("adapter"), signal);
  signal.throwIfAborted();
  const neededBy = emailReasons();
  const step: EmailSetupStep = {
    kind: "email",
    status: accepted ? "done" : "open",
  };
  return neededBy.length === 0 ? step : { ...step, neededBy };
}

/** The storages' names as the card says them, by type; a plugin's storage gives its own. */
const STORAGE_NAMES: Readonly<Record<string, string>> = {
  local: "the project folder",
  "vercel-blob": "Vercel Blob",
  s3: "S3",
  uploadthing: "UploadThing",
};

/** What decides "Check image storage": the storage in use, the host, and the last success. */
export interface StorageFacts extends StorageInUse {
  /** Whether the site runs on Vercel, read from Vercel's own variable. */
  onVercel: boolean;
  /** Where the storage in use points, as a check records it. */
  place?: string;
  /** The storage the last successful check went through, if any did. */
  checked: StoragePlace | undefined;
}

/**
 * "Check image storage", decided from the storage in use and the host: offered
 * where the storage needs keys (any storage but the project's folder), or where
 * the site runs on Vercel and keeps images in the project's folder, which every
 * deploy loses. Done once a check through the storage in use, pointing where it
 * points now, succeeded; never
 * for the project's folder on Vercel, which no check can fix.
 */
export function storageStepOf(
  facts: StorageFacts
): StorageSetupStep | undefined {
  const storage = STORAGE_NAMES[facts.type] ?? facts.name ?? facts.type;
  if (facts.type === "local") {
    if (!facts.onVercel) return undefined;
    return { kind: "storage", status: "open", storage, lostOnDeploy: true };
  }
  return {
    kind: "storage",
    status:
      facts.checked?.storage === facts.type &&
      facts.checked.place === facts.place
        ? "done"
        : "open",
    storage,
  };
}

/**
 * Whether the site runs on Vercel, from the host's own signal: Vercel sets
 * `VERCEL=1` on every build and function it runs, as the proxy posture reads
 * it (`auth/handlers/proxy-posture`).
 */
function runsOnVercel(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean {
  return env.VERCEL === "1";
}

/**
 * "Check image storage", read from the media storage, the host and the site's
 * record. Offered only to a reader who can finish the site's setup (`siteSetup`).
 */
async function storageStep(
  siteSetup: Promise<boolean>,
  signal: AbortSignal
): Promise<StepAnswer> {
  if (!(await siteSetup)) return undefined;
  signal.throwIfAborted();
  // The storage and folder the check writes through, so the place read here
  // is the one a success there recorded.
  const { adapter, folder } = mediaUploadRoute(getMediaStorage());
  const inUse = storageInUse(adapter);
  const onVercel = runsOnVercel();
  if (inUse.type === "local" && !onVercel) return undefined;
  signal.throwIfAborted();
  const checked = await lastCheckedStorage(getService("metaService"));
  const { place } = storagePlace(adapter, folder);
  return storageStepOf({
    ...inUse,
    ...(place === undefined ? {} : { place }),
    onVercel,
    checked,
  });
}

/** "Pick a style": later until style presets exist, and so not counted. */
function styleStep(): StepAnswer {
  return { kind: "style", status: "open", later: true };
}

/**
 * "Create a collection": done once the reader can read one, and offered while
 * there is none only where the schema builder is on, to a reader who could
 * create one and read it afterwards.
 */
async function collectionStep(
  probe: ConditionProbe,
  signal: AbortSignal
): Promise<StepAnswer> {
  const read = await probe.collectionsRead();
  if (!read.reachable) return NOT_KNOWN;
  if (read.slugs.length > 0) return { kind: "collection", status: "done" };
  signal.throwIfAborted();
  // 🔴 The step's action is the builder. Where it is off (production, unless
  // the host turns it on) creating a collection is refused whoever asks, so
  // the step is not offered: collections come from code there.
  if (!isBuilderEnabled()) return undefined;
  if (!(await probe.mayCreateCollection())) return undefined;
  return { kind: "collection", status: "open" };
}

/**
 * "Add your first entry": done once any collection the reader may read holds
 * an entry. Only collection entries count: a saved Single is the Singles
 * step's. Open, it names the first collection the reader may create in, so
 * the step opens a new entry there rather than the collections index; a
 * reader who may create in none is not offered it.
 */
async function entryStep(
  probe: ConditionProbe,
  signal: AbortSignal
): Promise<StepAnswer> {
  const content = await probe.hasContent();
  if (content === "unknown") return NOT_KNOWN;
  if (content) return { kind: "entry", status: "done" };
  signal.throwIfAborted();
  const collection = await probe.firstCreatableCollection();
  if (collection === undefined) return undefined;
  return { kind: "entry", status: "open", collection };
}

/**
 * Of `singles`, the ones this reader may update, in the order given.
 *
 * Decided per Single as its editor's save is ({@link updateVerdict}), in the
 * default language that save is judged in, in {@link authorizationGroups} order so a
 * cold per-user cache is filled once. A decision that threw has told us
 * nothing, so its Single is "unknown", and the step that would offer it is not
 * known as a whole. No group starts after `signal` fires.
 */
async function updatableSingles(
  probe: ConditionProbe,
  singles: readonly string[],
  signal: AbortSignal
): Promise<Map<string, boolean | "unknown">> {
  // The decision the Single's own editor saves under, in the language that
  // save is judged in (`updateVerdict`), so a rule that answers by language
  // offers the step exactly where the save is allowed.
  const mayUpdate = updateVerdict(probe.caller);
  const decided = new Map<string, boolean | "unknown">();
  for (const group of authorizationGroups(singles)) {
    signal.throwIfAborted();
    const settled = await Promise.allSettled(group.map(mayUpdate));
    group.forEach((slug, index) => {
      const outcome = settled[index];
      decided.set(
        slug,
        outcome?.status === "fulfilled" ? outcome.value : "unknown"
      );
    });
  }
  return decided;
}

/** A stored Single's two instants, as its table holds them. */
interface StoredInstants {
  created_at?: unknown;
  updated_at?: unknown;
}

/**
 * Whether a stored document was written after it was created: the record a
 * Single's save leaves when the activity trail predates it
 * (`dashboard-layout` R-17).
 *
 * Strictly later. A Single's document is created with both instants equal, so
 * equality means it was never saved since; and a save in the same second as
 * the creation is the trail's to report, which is why the trail is asked first.
 *
 * A known limit, kept deliberately: on MySQL and SQLite, which store whole
 * seconds, a Single first saved in the second it was created has equal
 * instants, so only the trail knows of that save. Once retention prunes the
 * trail row the Single reads as not filled in again. It errs toward reopening
 * a skippable step, never toward ticking one nobody finished.
 */
export function writtenSinceCreated(row: StoredInstants): boolean {
  return (
    row.created_at instanceof Date &&
    row.updated_at instanceof Date &&
    row.updated_at.getTime() > row.created_at.getTime()
  );
}

/**
 * Whether one Single's stored document was written after it was created. Its
 * second read is not started once `signal` has fired.
 */
async function singleChangedSinceCreated(
  slug: string,
  signal: AbortSignal
): Promise<boolean> {
  const registry = getService("singleRegistryService");
  const single = await registry.getSingleBySlug(slug);
  if (!single) return false;
  signal.throwIfAborted();
  const row = await getService("adapter").selectOne<StoredInstants>(
    single.tableName,
    { columns: ["created_at", "updated_at"] }
  );
  return row ? writtenSinceCreated(row) : false;
}

/**
 * Each of `slugs` answered by `answer`, at most `limit` at once, inside
 * `budgetMs`: a slug not answered by then, or whose answer failed, is
 * "unknown". Once `signal` fires no further slug is started, and the answers
 * end there.
 */
export function answeredWithin<T>(
  slugs: readonly string[],
  answer: (slug: string) => Promise<T>,
  limit: number = FALLBACK_CONCURRENCY,
  budgetMs: number = CONTENT_CHECK_BUDGET_MS,
  signal?: AbortSignal
): Promise<Map<string, T | "unknown">> {
  const answers = new Map<string, T | "unknown">();
  if (slugs.length === 0) return Promise.resolve(answers);
  return new Promise(resolve => {
    let next = 0;
    let inFlight = 0;
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      for (const slug of slugs) {
        if (!answers.has(slug)) answers.set(slug, "unknown");
      }
      resolve(answers);
    };
    const timer = setTimeout(end, budgetMs);
    // A check that answered in a millisecond must not hold the process open for the rest of its budget.
    timer.unref?.();
    signal?.addEventListener("abort", end, { once: true });
    const launch = (): void => {
      while (!ended && inFlight < limit && next < slugs.length) {
        const slug = slugs[next];
        next += 1;
        if (slug === undefined) continue;
        inFlight += 1;
        Promise.resolve()
          .then(() => answer(slug))
          .then(
            value => answers.set(slug, value),
            () => answers.set(slug, "unknown")
          )
          .finally(() => {
            inFlight -= 1;
            launch();
          });
      }
      if (inFlight === 0 && next >= slugs.length) end();
    };
    launch();
  });
}

/**
 * Each offered Single, filled in when the trail recorded a save of it or its
 * stored document was written since it was made (`fallback`); not known as a
 * whole when any Single the trail has no save of was not answered.
 */
function singlesAsAnswered(
  offered: readonly string[],
  saved: ReadonlySet<string>,
  fallback: ReadonlyMap<string, boolean | "unknown">
): SetupSingle[] | NotKnown {
  const singles: SetupSingle[] = [];
  for (const slug of offered) {
    const filledIn = saved.has(slug) || fallback.get(slug);
    if (filledIn === undefined || filledIn === "unknown") return NOT_KNOWN;
    singles.push({ slug, filledIn });
  }
  return singles;
}

/**
 * "Fill in your Singles": ONE step for every Single the reader may edit, in
 * the registry's order, done when every one of them has been saved.
 *
 * A Single counts as saved when the activity trail recorded a save of it,
 * asked for every Single in one query; one saved only before the trail
 * recorded saves still counts when its stored document was written after it
 * was created. A Single whose permission or save could not be decided makes
 * the step, and so the answer, not known.
 */
async function singlesStep(
  probe: ConditionProbe,
  signal: AbortSignal
): Promise<StepAnswer> {
  const read = await probe.singlesRead();
  if (!read.reachable) return NOT_KNOWN;
  const updatable = await updatableSingles(probe, read.slugs, signal);
  if ([...updatable.values()].includes("unknown")) return NOT_KNOWN;
  const offered = read.slugs.filter(slug => updatable.get(slug) === true);
  if (offered.length === 0) return undefined;

  signal.throwIfAborted();
  let saved: ReadonlySet<string>;
  try {
    // Counted from when each Single was registered, so a Single deleted and
    // made again is not ticked by its predecessor's saves.
    saved =
      await getService("activityLogService").singlesWithRecordedSaves(offered);
  } catch {
    return NOT_KNOWN;
  }
  // The fallback reads a Single's own table, so only those whose table is known
  // to match their stored shape; any other is not known.
  const queryable = new Set(queryableSlugs("single", offered));
  const fallback = await answeredWithin(
    offered.filter(slug => !saved.has(slug) && queryable.has(slug)),
    slug => singleChangedSinceCreated(slug, signal),
    FALLBACK_CONCURRENCY,
    CONTENT_CHECK_BUDGET_MS,
    signal
  );
  const singles = singlesAsAnswered(offered, saved, fallback);
  if (singles === NOT_KNOWN) return NOT_KNOWN;
  return {
    kind: "singles",
    status: singles.every(single => single.filledIn) ? "done" : "open",
    singles,
  };
}

/**
 * "Invite a teammate": done once the install has a second account, which an
 * invitation creates as it is sent, so a pending invitation counts. Offered
 * only to someone who may both create and read users, which is also why an
 * install-wide count is no disclosure here.
 */
async function inviteStep(
  probe: ConditionProbe,
  signal: AbortSignal
): Promise<StepAnswer> {
  const { caller } = probe;
  const [mayCreate, mayRead] = await Promise.all([
    callerMayPerform(caller.authenticatedScope, "create", "users", caller.user),
    callerMayPerform(caller.authenticatedScope, "read", "users", caller.user),
  ]);
  if (!mayCreate || !mayRead) return undefined;
  signal.throwIfAborted();
  // Two rows say "more than one account"; reading more would say nothing more.
  const accounts = await getService("adapter").select<{ id: string }>("users", {
    columns: ["id"],
    limit: 2,
  });
  return { kind: "invite", status: accounts.length > 1 ? "done" : "open" };
}

/**
 * Every step this reader is offered, in order, with what each says, before any
 * of the reader's skips; or not known.
 *
 * The rules are asked together, so the slowest bounds the answer rather
 * than their sum, and the whole answer is held to one deadline: a rule that has
 * not answered by `budgetMs`, or whose check threw, makes the whole answer not
 * known. The deadline also stops the work: the rules are handed its signal, and
 * none starts another read once it has fired. A read already running finishes,
 * and its answer is ignored.
 */
export async function setupSteps(
  probe: ConditionProbe,
  budgetMs: number = CONTENT_CHECK_BUDGET_MS
): Promise<SetupAnswer> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<NotKnown>(resolve => {
    timer = setTimeout(() => {
      stop.abort();
      resolve(NOT_KNOWN);
    }, budgetMs);
    // An answer reached in a millisecond must not hold the process open for the rest of the budget.
    timer.unref?.();
  });
  const bounded = (work: Promise<StepAnswer>): Promise<StepAnswer> =>
    Promise.race([work.catch((): NotKnown => NOT_KNOWN), deadline]);
  // Asked once for the two steps that are the site's own setup.
  const siteSetup = isSetupReader(probe.caller);
  try {
    // In the card's order: the six first steps, then the content steps.
    const answers = await Promise.all([
      Promise.resolve(accountStep()),
      bounded(emailStep(siteSetup, stop.signal)),
      bounded(storageStep(siteSetup, stop.signal)),
      bounded(sampleStep(probe)),
      Promise.resolve(styleStep()),
      bounded(inviteStep(probe, stop.signal)),
      bounded(collectionStep(probe, stop.signal)),
      bounded(entryStep(probe, stop.signal)),
      bounded(singlesStep(probe, stop.signal)),
    ]);
    if (answers.includes(NOT_KNOWN)) return { known: false };
    return talliedSetup(
      answers.filter(
        (offered): offered is SetupStep =>
          offered !== undefined && offered !== NOT_KNOWN
      )
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The answer with this reader's skips applied: an open step of a skippable
 * kind that they skipped reads as skipped, which leaves the total of "N of M
 * done". A step already done stays done, and an answer not known stays not
 * known. A sample load the site started stays open, whoever skipped it: its
 * outcome waits on someone, and a skip would hide it.
 */
export function withSkips(
  answer: SetupAnswer,
  skipped: ReadonlySet<SkippableSetupStepKind>
): SetupAnswer {
  if (!answer.known || skipped.size === 0) return answer;
  return talliedSetup(
    answer.steps.map(step =>
      step.status === "open" &&
      isSkippableKind(step.kind) &&
      skipped.has(step.kind) &&
      !(step.kind === "sample" && step.run !== undefined)
        ? { ...step, status: "skipped" as const }
        : step
    )
  );
}
