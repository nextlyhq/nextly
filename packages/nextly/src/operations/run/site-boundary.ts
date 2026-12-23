/**
 * The handle an operation's own code reaches the site's data with, held as a
 * boundary rather than handed over as a default.
 *
 * Whatever the door made, the run path gives the operation this view of it:
 * - for a person's run and for every plan, only what `OPEN` names is
 *   reachable: the Direct API's content calls and the namespaces listed;
 *   every other property (its own services among them, which check no one)
 *   is refused;
 * - while planning, only reads;
 * - a namespace answers only its own keys, a namespace within it held the
 *   same way: anything it inherits (`valueOf`, `constructor`, ...) is
 *   refused, since one of those hands back the namespace itself;
 * - a call's options are data: one holding a function outside a hook's
 *   `context` is refused;
 * - for a person's run, a call that carries any key the Direct API reads for
 *   its caller (`CALLER_OPTION_KEYS`: `user`, `actor`, `trusted`,
 *   `overrideAccess`, ...), or `frameworkFilter`, is refused: the handle
 *   names the caller itself, and the person's `where` is checked as theirs;
 * - no handle is a thenable: `then` reads as undefined, so awaiting one gives
 *   the handle itself;
 * - a write of the entry or Single the plan read is handed the version the
 *   plan read, and may not ask to overwrite whatever is stored, so the
 *   owning service refuses it inside its own transaction when the target
 *   changed since; a write of it that can't be handed that version is
 *   refused;
 * - once the owning service refused a write of the target as stale, the
 *   handle writes nothing more, and the run ends stopped even where the
 *   operation's code caught that refusal (`closeHandle`);
 * - once the run ends, the handle answers no call, and the run's outcome
 *   waits for every call it started to settle (`closeHandle`).
 *
 * A refused call rejects, and a refused property throws, `FORBIDDEN`, which
 * ends the run as a failure.
 *
 * @module operations/run/site-boundary
 * @experimental
 */
import { CALLER_OPTION_KEYS } from "../../direct-api/namespaces/helpers";
import { NextlyError } from "../../errors/nextly-error";
import type {
  OperationAccess,
  OperationPlanVersion,
  OperationSite,
} from "../definition";

/** The Direct API's own calls an operation may make, reads and writes apart. */
const TOP_READS: ReadonlySet<string> = new Set([
  "find",
  "findByID",
  "count",
  "group",
  "timeseries",
  // A read only with `createIfMissing: false`: otherwise it creates a missing
  // Single (`refusalOf`).
  "findSingle",
]);

const TOP_WRITES: ReadonlySet<string> = new Set([
  // Reads every Single, creating any that has no document yet: a write.
  "findSingles",
  "create",
  "createFromSource",
  "update",
  "duplicate",
  "delete",
  "bulkDelete",
  "publish",
  "unpublish",
  "updateSingle",
]);

/**
 * The namespaces an operation may reach: the site's content and what hangs
 * off it. People, roles, permissions, keys and the Direct API's own services
 * are not here: an operation that needs one is added by name, with why.
 */
const NAMESPACES: ReadonlySet<string> = new Set([
  "media",
  "versions",
  "contentEvents",
  "translations",
  "releases",
  "workflows",
]);

/**
 * Namespaces open to named calls only, each call to the core operations named
 * for it and to no other operation: the site's settings and Activity log, read
 * and changed as the caller, and of email only the one-address test send and
 * the templates' list, never a send to any address an operation names. Each
 * guards what its own operation declares (the settings change's raise for a
 * sign-in setting, the export's place on this machine alone), so another
 * operation, a plugin's or core's, reaching the same call would go round it.
 * A call off its namespace's list, or made by an operation not named for it,
 * is refused as one off `NAMESPACES` is, while planning and running alike.
 */
const NAMED_CALLS_ONLY: ReadonlyMap<
  string,
  ReadonlyMap<string, readonly string[]>
> = new Map([
  [
    "settings",
    new Map([
      ["get", ["settings.get", "settings.set"]],
      ["update", ["settings.set"]],
    ]),
  ],
  [
    "activity",
    new Map([
      ["list", ["activity.list"]],
      ["export", ["activity.export"]],
    ]),
  ],
  ["email", new Map([["sendTest", ["email.test"]]])],
  ["emailTemplates", new Map([["find", ["email.templates.list"]]])],
]);

/** Whether the operation `bounds` runs for may make the named call `call` of `namespace`. */
function namedCallOpen(
  bounds: Bounds,
  namespace: string,
  call: string
): boolean {
  const operations = NAMED_CALLS_ONLY.get(namespace)?.get(call);
  return (
    operations !== undefined &&
    bounds.operation.core &&
    operations.includes(bounds.operation.id)
  );
}

/** A namespace's calls a plan may make: reads, by the names the Direct API gives them. */
const NAMESPACE_READS: ReadonlySet<string> = new Set([
  "find",
  "findByID",
  "findOne",
  "count",
  "list",
  "get",
]);

/**
 * A namespace's other reads, by the whole call's name: what it answers is
 * read, and nothing is written, as a plan's reads of what a write would act
 * on (a document's review state before a workflow step) need to be.
 */
const NAMED_READS: ReadonlySet<string> = new Set([
  "media.findByIDs",
  // Addresses of an image's resized copies: nothing is resized or stored.
  "media.copyOf",
  "media.copiesOf",
  "versions.compare",
  "translations.sourceChange",
  "translations.units",
  "workflows.reviewState",
  "workflows.waiting",
  "workflows.settings.read",
  "releases.calendar",
  "releases.capabilities",
  "releases.blockingReasons",
  "releases.blockersOf",
  "releases.readiness",
  "releases.readinessOf",
  "releases.memberCounts",
  "releases.listMembers",
  "releases.membersOf",
]);

/**
 * The options a person's call may not carry, whatever their value: each key
 * the Direct API reads for its caller (`CALLER_OPTION_KEYS`), and
 * `frameworkFilter`, the framework's word that a `where` is its own, which
 * exempts it from the filterable-field check. A person's `where` is the
 * person's, so a filter on a field their rules withhold would answer, row by
 * row or as a count, what it holds. The job-content client and a plugin's
 * run-as refuse it the same way.
 */
const PERSON_REFUSED_OPTIONS: readonly string[] = [
  ...CALLER_OPTION_KEYS,
  "frameworkFilter",
];

/** What the boundary holds the handle to. */
interface Bounds {
  readonly phase: "plan" | "run";
  /** The operation whose code holds the handle: its ID, and whether it is core's own. */
  readonly operation: { readonly id: string; readonly core: boolean };
  readonly access: Exclude<OperationAccess, { kind: "project" }>;
  readonly version?: OperationPlanVersion;
  /** The plan's target as this handle last knew it (`TargetVersion`); made by `boundedSite`. */
  readonly target?: TargetVersion;
}

/**
 * The version a write of the plan's target is held to: the one the plan
 * read, then each one a save of the target through this handle confirmed
 * (its `item._rev`), never one from a fresh read, which could take in
 * someone else's save. `null` once a save of the target confirmed none: a
 * further write of it then has no version to be held to, and is refused.
 */
interface TargetVersion {
  rev: string | null;
}

/** What one handle keeps of the calls made through it. */
interface Ledger {
  /** False once the phase it was made for ended: it answers no call. */
  open: boolean;
  /** The owning service's first refusal of a write of the plan's target as stale. */
  stale: NextlyError | undefined;
  /** The calls started through it that have not settled. */
  readonly inFlight: Set<Promise<unknown>>;
}

/** What `boundedCall` checks and records a call against. */
interface Held {
  readonly bounds: Bounds;
  readonly ledger: Ledger;
}

function refused(why: string, call: string): NextlyError {
  return NextlyError.forbidden({
    logContext: { reason: "operation-handle-boundary", call, why },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Whether only what `OPEN` names is reachable: a person's run, and every plan. */
function listed(bounds: Bounds): boolean {
  return bounds.phase === "plan" || bounds.access.kind === "person";
}

/** Whether `ref`, a document as a call names it, is the plan's own target: its entry by id, or its Single. */
function isTarget(bounds: Bounds, ref: unknown, call?: string): boolean {
  const version = bounds.version;
  if (version === undefined || !isRecord(ref)) return false;
  if ("single" in version) {
    // A call that writes a Single in place selects it by one option of its
    // own: judged by that one alone, whatever the other says.
    const by = call === undefined ? undefined : SINGLE_SELECTORS.get(call);
    return by === undefined
      ? ref.single === version.single || ref.slug === version.single
      : ref[by] === version.single;
  }
  return ref.collection === version.collection && namedId(ref) === version.id;
}

/**
 * Whether a call with `args` names the plan's own target: in its options
 * themselves, or as the document (`document`) or one of the documents
 * (`documents[].document`, `assignments[].document`) it acts on, as the
 * workflow calls name them.
 */
function namesTarget(
  bounds: Bounds,
  call: string,
  args: Record<string, unknown>
): boolean {
  if (isTarget(bounds, args, call) || isTarget(bounds, args.document)) {
    return true;
  }
  return [args.documents, args.assignments].some(
    list =>
      Array.isArray(list) &&
      list.some(item => isRecord(item) && isTarget(bounds, item.document))
  );
}

/**
 * Where a write of the plan's own target carries its version, or undefined
 * for a call that doesn't write that target: `data` for an update or a
 * publish of the entry and a Single's update; the call itself for a restore
 * (`versions.restore` takes `_rev` and `_overwrite` beside its other
 * options); `none` for a delete of the entry, which takes no version.
 */
function targetVersionIn(
  bounds: Bounds,
  call: string,
  args: Record<string, unknown>
): VersionCarrier | undefined {
  // Only a call naming the target in its options themselves writes it in
  // place, where the version can be handed.
  if (!isTarget(bounds, args, call)) return undefined;
  const carriers =
    bounds.version !== undefined && "single" in bounds.version
      ? SINGLE_CARRIERS
      : ENTRY_CARRIERS;
  return carriers.get(call);
}

/** Where a write carries the version of what it writes (`targetVersionIn`). */
type VersionCarrier = "data" | "call" | "none";

/**
 * For a Single: its update, and a restore of it, which takes the version
 * beside its options. A map, so a call named like something every object
 * inherits (`constructor`) answers nothing.
 */
const SINGLE_CARRIERS: ReadonlyMap<string, VersionCarrier> = new Map([
  ["updateSingle", "data"],
  ["versions.restore", "call"],
]);

/**
 * The option each call writing a Single in place selects it by: an update
 * by `slug`, a restore by `single`.
 */
const SINGLE_SELECTORS: ReadonlyMap<string, "slug" | "single"> = new Map([
  ["updateSingle", "slug"],
  ["versions.restore", "single"],
]);

/** For an entry: its saves, a restore of it, and a delete, which takes no version. */
const ENTRY_CARRIERS: ReadonlyMap<string, VersionCarrier> = new Map([
  ["update", "data"],
  ["publish", "data"],
  ["unpublish", "data"],
  ["versions.restore", "call"],
  ["delete", "none"],
]);

/** The calls that can write entries of a collection the way they choose them. */
const COLLECTION_WRITES: ReadonlySet<string> = new Set([
  "update",
  "publish",
  "unpublish",
  "delete",
  "bulkDelete",
  "versions.restore",
]);

/** The entry a call names by a non-empty `id`, or undefined. */
function namedId(args: Record<string, unknown>): string | undefined {
  const id = args.id;
  if (typeof id !== "string" && typeof id !== "number") return undefined;
  const text = String(id);
  return text === "" ? undefined : text;
}

/** The options that pick entries other than by one `id`. */
const OTHER_SELECTORS = ["where", "ids"] as const;

/**
 * Why a write of the plan's collection is refused, or undefined: judged by
 * the selector the call would actually use, it must name the plan's own
 * entry by a non-empty `id`, and pick nothing any other way (no `where`, no
 * list of ids, no bulk call), so the target can't be written past its
 * version by another selector, and no other entry of the collection is
 * written by the run.
 */
function pickedOtherwise(
  bounds: Bounds,
  call: string,
  args: Record<string, unknown>
): string | undefined {
  const version = bounds.version;
  if (version === undefined || !("collection" in version)) return undefined;
  if (!COLLECTION_WRITES.has(call) || args.collection !== version.collection) {
    return undefined;
  }
  const pickedByOther = OTHER_SELECTORS.some(key => Object.hasOwn(args, key));
  return call !== "bulkDelete" && !pickedByOther && namedId(args) === version.id
    ? undefined
    : "a write of the plan's collection names the plan's own entry by id, and nothing else";
}

/**
 * Why a write of the plan's own target is refused, or undefined: it may
 * neither overwrite whatever is stored nor name another version than the
 * plan read.
 */
function unversioned(
  bounds: Bounds,
  call: string,
  args: Record<string, unknown>
): string | undefined {
  const where = targetVersionIn(bounds, call, args);
  if (where === undefined || where === "none") return undefined;
  const carrier = where === "call" ? args : args.data;
  if (!isRecord(carrier)) return undefined;
  return carrierRefusal(carrier) ?? versionRefusal(bounds, carrier);
}

/**
 * Why the object a target's write carries its version in is refused, or
 * undefined: it is one object of data, and asks no overwrite. Data the copy
 * keeps as it is (a list, a date, bytes) would reach the service with an
 * `_overwrite` it inherits, unseen here.
 */
function carrierRefusal(carrier: Record<string, unknown>): string | undefined {
  if (isUncopiedObject(carrier)) {
    return "a write of the plan's own target carries its version in one object of data";
  }
  return Object.hasOwn(carrier, "_overwrite")
    ? "a write of the plan's own target may not overwrite whatever is stored"
    : undefined;
}

/** Why the version a target's write names is refused, or undefined: none, or the one it is held to now. */
function versionRefusal(
  bounds: Bounds,
  carrier: Record<string, unknown>
): string | undefined {
  const current = currentRev(bounds);
  if (current === null) {
    return "the plan's target was saved already and reported no version: it is not written again";
  }
  return carrier._rev === undefined || carrier._rev === current
    ? undefined
    : "a write of the plan's own target names the version the plan read, or none";
}

/**
 * The writes that name an entry only as the source they read, writing
 * another: a duplicate reads the entry its `id` names and creates a copy.
 */
const SOURCE_READS: ReadonlySet<string> = new Set(["duplicate"]);

/**
 * Why a write naming the plan's own target is refused, or undefined: one
 * that has nowhere to carry the plan's version (a translation accepted into
 * it, a workflow step of it, ...) could write it past that version unseen.
 */
function uncarried(
  bounds: Bounds,
  call: string,
  args: Record<string, unknown>,
  read: boolean
): string | undefined {
  return !read &&
    !SOURCE_READS.has(call) &&
    namesTarget(bounds, call, args) &&
    targetVersionIn(bounds, call, args) === undefined
    ? "a write of the plan's own target that can't be held to the version the plan read"
    : undefined;
}

/** Why a write of the plan's target, or of its collection, is refused, or undefined. */
function targetRefusal(
  bounds: Bounds,
  call: string,
  args: Record<string, unknown>,
  read: boolean
): string | undefined {
  // A read writes no target: nothing of it to hold to a version.
  if (read) return undefined;
  return (
    pickedOtherwise(bounds, call, args) ??
    uncarried(bounds, call, args, read) ??
    unversioned(bounds, call, args)
  );
}

/** The calls that answer what they would do, and change nothing, when asked `describe: true`. */
const DESCRIBING_WRITES: ReadonlySet<string> = new Set([
  "publish",
  "unpublish",
]);

/**
 * Whether the call (at `call`) with `args` is a read: one the Direct API
 * names as a read (`read`), or a publish or an unpublish asked only to
 * describe what it would do (`describe: true`), which changes nothing.
 */
function readsOnly(read: boolean, call: string, args: unknown): boolean {
  return (
    read ||
    (DESCRIBING_WRITES.has(call) && isRecord(args) && args.describe === true)
  );
}

/** Why a plan's call `name` with `args` is refused, or undefined: a plan only reads, and creates nothing. */
function planRefusal(
  name: string,
  args: unknown,
  read: boolean
): string | undefined {
  if (!read) return "a plan only reads";
  if (createsOnRead(name, args)) {
    return "a plan's read of a Single creates nothing: it asks with createIfMissing: false";
  }
  return undefined;
}

/**
 * Why a call's options are refused under `bounds`, or undefined: a person's
 * call names no caller, and a write of the plan's target is held to it.
 */
function optionsRefusal(
  bounds: Bounds,
  call: string,
  args: Record<string, unknown>,
  read: boolean
): string | undefined {
  if (
    bounds.access.kind === "person" &&
    PERSON_REFUSED_OPTIONS.some(key => Object.hasOwn(args, key))
  ) {
    return "a person's run names no caller and asks for no trust: the handle does";
  }
  return targetRefusal(bounds, call, args, read);
}

/** Why the call (`name`, at `call`) with `args` is refused under `bounds`, or undefined. */
function refusalOf(
  bounds: Bounds,
  name: string,
  call: string,
  args: unknown,
  read: boolean
): string | undefined {
  const planWhy =
    bounds.phase === "plan" ? planRefusal(name, args, read) : undefined;
  if (planWhy !== undefined) return planWhy;
  return isRecord(args) ? optionsRefusal(bounds, call, args, read) : undefined;
}

/**
 * `args` with the plan's version handed to a write of the plan's own target
 * that names none, where that write carries one (`targetVersionIn`), and as
 * given otherwise.
 */
function versioned(bounds: Bounds, call: string, args: unknown): unknown {
  const rev = currentRev(bounds);
  if (bounds.phase !== "run" || rev == null || !isRecord(args)) {
    return args;
  }
  const where = targetVersionIn(bounds, call, args);
  if (where === "call") {
    return args._rev === undefined ? { ...args, _rev: rev } : args;
  }
  if (where !== "data") return args;
  const data = isRecord(args.data) ? args.data : {};
  if (data._rev !== undefined) return args;
  return { ...args, data: { ...data, _rev: rev } };
}

/** The version a write of the plan's target is held to now (`TargetVersion`), or undefined for a plan with none. */
function currentRev(bounds: Bounds): string | null | undefined {
  if (bounds.version === undefined) return undefined;
  return bounds.target === undefined ? bounds.version.rev : bounds.target.rev;
}

/** The version a save's answer confirms (`item._rev`), or null where it names none. */
function confirmedRev(answer: unknown): string | null {
  const item = isRecord(answer) ? answer.item : undefined;
  return isRecord(item) && typeof item._rev === "string" ? item._rev : null;
}

/**
 * `result`, a write of the plan's target, its refusal as stale by the owning
 * service (the target changed since the plan) kept on `ledger`: told apart
 * there, where the write is known to be the target's, from a stale write of
 * any other entry, which the run path reports as the failure it is.
 */
function markedTargetWrite(
  result: unknown,
  ledger: Ledger,
  target: TargetVersion | undefined
): unknown {
  if (!(result instanceof Promise)) return result;
  return result.then(
    (answer: unknown) => {
      // A save of the target moves its version on: the next write of it is
      // held to the version this one confirmed.
      if (target !== undefined) target.rev = confirmedRev(answer);
      return answer;
    },
    (error: unknown) => {
      if (NextlyError.is(error) && error.code === "STALE_VERSION") {
        ledger.stale ??= error;
      }
      throw error;
    }
  );
}

/** `result`, kept on `ledger` until it settles. */
function tracked(result: unknown, ledger: Ledger): unknown {
  if (!(result instanceof Promise)) return result;
  const settles: Promise<unknown> = result.then(
    () => ledger.inFlight.delete(settles),
    () => ledger.inFlight.delete(settles)
  );
  ledger.inFlight.add(settles);
  return result;
}

/**
 * Whether `value`, an argument as copied (`ownArgument`), holds a function
 * outside a hook's context: a call's options are data, and a function
 * carrying them (`Object.assign(() => {}, { overrideAccess: true })`) would
 * pass every check made of records with its own keys unread.
 */
function holdsFunction(
  value: unknown,
  top: boolean,
  seen: Set<object>
): boolean {
  if (typeof value === "function") return true;
  if (
    !isRecord(value) ||
    ArrayBuffer.isView(value) ||
    value instanceof Date ||
    seen.has(value)
  ) {
    return false;
  }
  seen.add(value);
  return Object.entries(value).some(
    ([key, entry]) =>
      !(top && OPAQUE_OPTIONS.has(key)) && holdsFunction(entry, false, seen)
  );
}

/** Why a call with `args` is refused for their shape, or undefined. */
function shapeRefusal(args: readonly unknown[]): string | undefined {
  if (args.some(isUncopiedObject)) {
    return "a call's options are one object of options: never a list, a date or bytes";
  }
  return args.some(arg => holdsFunction(arg, true, new Set()))
    ? "a call's options are data: a function is never one"
    : undefined;
}

/**
 * Whether a call's argument is an object `ownArgument` keeps as it is (a
 * list, a date, bytes): one of those as the call's options would reach the
 * service with whatever it inherits unchecked (`frameworkFilter` from its
 * prototype), since only an object of options is copied to its own keys.
 * Within the options, such values are data, and stay as given.
 */
function isUncopiedObject(arg: unknown): boolean {
  return (
    isRecord(arg) &&
    (Array.isArray(arg) || ArrayBuffer.isView(arg) || arg instanceof Date)
  );
}

/** Why the handle `ledger` keeps takes no call now, or undefined. */
function ledgerRefusal(ledger: Ledger, writes: boolean): string | undefined {
  return ledger.stale !== undefined && writes
    ? "the plan's target changed under this run: it writes nothing more"
    : undefined;
}

/** Why an ended handle refuses a call, or undefined while it is open. */
const ENDED = "the run has ended: its handle answers no call";

/**
 * Whether a call named `name` with `args`, read by its name, would create
 * what it reads: `findSingle` makes a Single with no stored document unless
 * asked `createIfMissing: false`.
 */
function createsOnRead(name: string, args: unknown): boolean {
  return (
    name === "findSingle" && !(isRecord(args) && args.createIfMissing === false)
  );
}

/**
 * A call's arguments as the service is handed them, and as the check reads
 * them: their own keys alone (`ownArgument`), so a key a caller hid on a
 * prototype never reaches a reader that would have found it (`"userId" in
 * args`); or why the call is refused (`callRefusal`). The copy and the
 * checks share one boundary: an option that throws when read, at any depth,
 * ends the call as its rejection.
 */
function checkedArguments(
  held: Held,
  name: string,
  call: string,
  given: readonly unknown[],
  read: boolean
): { args: unknown[]; read: boolean } | { error: Error } {
  try {
    const args = given.map(value => ownArgument(value));
    const reads = readsOnly(read, call, args[0]);
    const why = callRefusal(held, name, call, args, reads);
    return why === undefined
      ? { args, read: reads }
      : { error: refused(why, call) };
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error
          : refused("an option of the call could not be read", call),
    };
  }
}

/** Why `held` refuses the call `name` (at `call`) with `args`, or undefined. */
function callRefusal(
  held: Held,
  name: string,
  call: string,
  args: unknown[],
  read: boolean
): string | undefined {
  return (
    ledgerRefusal(held.ledger, !read || createsOnRead(name, args[0])) ??
    shapeRefusal(args) ??
    refusalOf(held.bounds, name, call, args[0], read)
  );
}

/**
 * What the handle hands back for a call it made: the target's write marked
 * first, and that one promise kept and handed back, so closing the handle
 * observes the rejection that reports the conflict, even where the code
 * never awaits it.
 */
function keptResult(
  held: Held,
  call: string,
  first: unknown,
  result: unknown
): unknown {
  const target =
    isRecord(first) && targetVersionIn(held.bounds, call, first) !== undefined;
  return tracked(
    target
      ? markedTargetWrite(result, held.ledger, held.bounds.target)
      : result,
    held.ledger
  );
}

/** `fn`, a call of `on` named `name`, held to `held`. */
function boundedCall(
  on: object,
  fn: (...a: unknown[]) => unknown,
  held: Held,
  name: string,
  call: string,
  read: boolean
): (...args: unknown[]) => unknown {
  return (...given: unknown[]) => {
    // An ended handle refuses before anything of the call is read.
    if (!held.ledger.open) return Promise.reject(refused(ENDED, call));
    const checked = checkedArguments(held, name, call, given, read);
    if ("error" in checked) return Promise.reject(checked.error);
    const { args } = checked;
    // A read is handed on as asked, and kept only until it settles: it is no
    // write of the target, to stamp or to confirm a version by.
    if (checked.read) return tracked(fn.apply(on, args), held.ledger);
    const result: unknown = fn.apply(on, [
      versioned(held.bounds, call, args[0]),
      ...args.slice(1),
    ]);
    return keptResult(held, call, args[0], result);
  };
}

/**
 * The options a call's hooks are handed as they are: what the boundary
 * judges no key of and the Direct API reads no caller from, which may hold
 * anything a hook wants (a circular record, a class's instance).
 */
const OPAQUE_OPTIONS: ReadonlySet<string> = new Set(["context"]);

/**
 * `value`, an object of options, as a fresh plain object of its own
 * enumerable string keys, the objects of options within it copied the same
 * way (`ownArgument`); `copies` holds what was copied already, so a value
 * met again (a circular one) is the same copy, not copied again.
 */
function ownCopy(
  value: object,
  copies: WeakMap<object, unknown>,
  top: boolean
): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  copies.set(value, copy);
  for (const key of Object.keys(value)) {
    const entry: unknown = (value as Record<string, unknown>)[key];
    // Defined rather than assigned, so a key such as `__proto__` stays a key.
    Object.defineProperty(copy, key, {
      value:
        top && OPAQUE_OPTIONS.has(key) ? entry : ownArgument(entry, copies),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

/**
 * One argument of a call, or one value within it, as the service is handed
 * it: an object of options, whatever its prototype, becomes a copy of its own
 * keys; anything else (a list, a date, bytes, text) is kept as it is. A
 * call's own options (`copies` not yet begun) keep `OPAQUE_OPTIONS` as given.
 */
function ownArgument(
  value: unknown,
  copies?: WeakMap<object, unknown>
): unknown {
  if (
    !isRecord(value) ||
    Array.isArray(value) ||
    ArrayBuffer.isView(value) ||
    value instanceof Date
  ) {
    return value;
  }
  if (copies?.has(value)) return copies.get(value);
  return ownCopy(value, copies ?? new WeakMap(), copies === undefined);
}

/** A view of `target` whose properties are answered by `answer`, and can't be changed. */
function viewOf<T extends object>(
  answer: (key: string) => unknown,
  call: string
): T {
  const fixed = (key: string | symbol): never => {
    throw refused("its settings can't be changed", `${call}.${String(key)}`);
  };
  // A blank object stands in for the target, so a frozen namespace's own
  // properties don't bind what the view may answer.
  return new Proxy(Object.create(null) as T, {
    get(_blank, key) {
      // Symbols are how the language itself looks a value over (printing,
      // iteration): nothing the operation can call. `then` reads as nothing,
      // so a handle is never taken for a promise when it is awaited.
      if (typeof key !== "string" || key === "then") return undefined;
      return answer(key);
    },
    set: (_blank, key) => fixed(key),
    defineProperty: (_blank, key) => fixed(key),
    deleteProperty: (_blank, key) => fixed(key),
  });
}

/** A namespace of the Direct API, held to `held`. */
function boundedNamespace(namespace: object, held: Held, path: string): object {
  const { bounds } = held;
  // A namespace open to named calls only answers, at its top level, only the
  // calls named for the operation holding the handle.
  const namedOnly = NAMED_CALLS_ONLY.has(path);
  return viewOf(key => {
    const call = `${path}.${key}`;
    if (namedOnly && listed(bounds) && !namedCallOpen(bounds, path, key)) {
      throw refused("not on the list", call);
    }
    // Only the namespace's own keys: what it inherits (`valueOf`,
    // `constructor`, `__proto__`) could hand back the namespace unbounded.
    if (!Object.hasOwn(namespace, key)) {
      throw refused("not one of the namespace's own calls", call);
    }
    const value: unknown = Reflect.get(namespace, key, namespace);
    if (isRecord(value) && typeof value !== "function") {
      return boundedNamespace(value, held, call);
    }
    if (typeof value !== "function") {
      if (listed(bounds)) throw refused("not on the list", call);
      return value;
    }
    const read = NAMESPACE_READS.has(key) || NAMED_READS.has(call);
    return boundedCall(
      namespace,
      value as (...a: unknown[]) => unknown,
      held,
      key,
      call,
      read
    );
  }, path);
}

/** The Direct API, held to `held`. */
function boundedNextly(nextly: object, held: Held): object {
  const namespaces = new Map<string, object>();
  return viewOf(key => {
    // The list first: a property off it is never read, so a getter of one
    // does no work before the refusal.
    const read = TOP_READS.has(key);
    const open =
      read ||
      TOP_WRITES.has(key) ||
      NAMESPACES.has(key) ||
      NAMED_CALLS_ONLY.has(key);
    if (listed(held.bounds) && !open) throw refused("not on the list", key);
    const value: unknown = Reflect.get(nextly, key, nextly);
    if (typeof value === "function") {
      return boundedCall(
        nextly,
        value as (...a: unknown[]) => unknown,
        held,
        key,
        key,
        read
      );
    }
    if (!isRecord(value)) return value;
    const done = namespaces.get(key);
    if (done !== undefined) return done;
    const view = boundedNamespace(value, held, key);
    namespaces.set(key, view);
    return view;
  }, "nextly");
}

/**
 * A handle to `site` as one phase of an operation's code may use it, held to
 * `bounds`, and how to close it when that phase ends (`closeHandle`).
 */
export interface BoundedHandle {
  readonly site: OperationSite;
  /**
   * Ends the phase: the handle answers no call from now on, and this settles
   * once every call it started has settled, with the owning service's
   * refusal of a write of the plan's target as stale, if there was one.
   */
  readonly close: () => Promise<NextlyError | undefined>;
}

/** `site` as the operation's code may use it, held to `bounds`. */
export function boundedSite(
  site: OperationSite,
  bounds: Bounds
): BoundedHandle {
  const ledger: Ledger = { open: true, stale: undefined, inFlight: new Set() };
  return {
    site: Object.freeze({
      nextly: boundedNextly(site.nextly, {
        bounds:
          bounds.version === undefined
            ? bounds
            : { ...bounds, target: { rev: bounds.version.rev } },
        ledger,
      }) as OperationSite["nextly"],
    }),
    close: () => closeHandle(ledger),
  };
}

/** Closes the handle `ledger` keeps (`BoundedHandle.close`). */
async function closeHandle(ledger: Ledger): Promise<NextlyError | undefined> {
  ledger.open = false;
  // No call starts once closed, so the set only shrinks; asked again until
  // empty all the same.
  while (ledger.inFlight.size > 0) {
    await Promise.allSettled([...ledger.inFlight]);
  }
  return ledger.stale;
}
