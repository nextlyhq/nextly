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
 * - for a person's run, a call that carries any key the Direct API reads for
 *   its caller (`CALLER_OPTION_KEYS`: `user`, `actor`, `trusted`,
 *   `overrideAccess`, ...) is refused: the handle names the caller itself;
 * - no handle is a thenable: `then` reads as undefined, so awaiting one gives
 *   the handle itself;
 * - a write of the entry or Single the plan read is handed the version the
 *   plan read, and may not ask to overwrite whatever is stored, so the
 *   owning service refuses it inside its own transaction when the target
 *   changed since.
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

/** A namespace's calls a plan may make: reads, by the names the Direct API gives them. */
const NAMESPACE_READS: ReadonlySet<string> = new Set([
  "find",
  "findByID",
  "findOne",
  "count",
  "list",
  "get",
]);

/** What the boundary holds the handle to. */
interface Bounds {
  readonly phase: "plan" | "run";
  readonly access: Exclude<OperationAccess, { kind: "project" }>;
  readonly version?: OperationPlanVersion;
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

/** Whether `args` names the plan's own target, for the write `name`. */
function writesTarget(bounds: Bounds, name: string, args: unknown): boolean {
  const version = bounds.version;
  if (version === undefined || !isRecord(args)) return false;
  if ("single" in version) {
    return name === "updateSingle" && args.slug === version.single;
  }
  return (
    ["update", "publish", "unpublish", "delete"].includes(name) &&
    args.collection === version.collection &&
    String(args.id) === version.id
  );
}

/** Why a plan's call `name` with `args` is refused, or undefined: a plan only reads, and creates nothing. */
function planRefusal(
  name: string,
  args: unknown,
  read: boolean
): string | undefined {
  if (!read) return "a plan only reads";
  if (
    name === "findSingle" &&
    !(isRecord(args) && args.createIfMissing === false)
  ) {
    return "a plan's read of a Single creates nothing: it asks with createIfMissing: false";
  }
  return undefined;
}

/**
 * Why a call's options are refused under `bounds`, or undefined: a person's
 * call names no caller, and a write of the plan's target doesn't overwrite.
 */
function optionsRefusal(
  bounds: Bounds,
  name: string,
  args: Record<string, unknown>
): string | undefined {
  if (
    bounds.access.kind === "person" &&
    CALLER_OPTION_KEYS.some(key => Object.hasOwn(args, key))
  ) {
    return "a person's run names no caller and asks for no trust: the handle does";
  }
  const data = args.data;
  if (
    writesTarget(bounds, name, args) &&
    isRecord(data) &&
    Object.hasOwn(data, "_overwrite")
  ) {
    return "a write of the plan's own target may not overwrite whatever is stored";
  }
  return undefined;
}

/** Why the call `name` with `args` is refused under `bounds`, or undefined. */
function refusalOf(
  bounds: Bounds,
  name: string,
  args: unknown,
  read: boolean
): string | undefined {
  const planWhy =
    bounds.phase === "plan" ? planRefusal(name, args, read) : undefined;
  if (planWhy !== undefined) return planWhy;
  return isRecord(args) ? optionsRefusal(bounds, name, args) : undefined;
}

/**
 * `args` with the plan's version handed to a write of the plan's own target
 * that names none, and as given otherwise. A delete takes no version, so it
 * is left as it is.
 */
function versioned(bounds: Bounds, name: string, args: unknown): unknown {
  if (
    bounds.phase !== "run" ||
    bounds.version === undefined ||
    name === "delete" ||
    !writesTarget(bounds, name, args) ||
    !isRecord(args)
  ) {
    return args;
  }
  const data = isRecord(args.data) ? args.data : {};
  if (data._rev !== undefined) return args;
  return { ...args, data: { ...data, _rev: bounds.version.rev } };
}

/** `fn`, a call of `on` named `name`, held to `bounds`. */
function boundedCall(
  on: object,
  fn: (...a: unknown[]) => unknown,
  bounds: Bounds,
  name: string,
  call: string,
  read: boolean
): (...args: unknown[]) => unknown {
  return (...given: unknown[]) => {
    // What the service is handed, and what the check reads: the arguments'
    // own keys alone, so a key a caller hid on a prototype never reaches a
    // reader that would have found it (`"userId" in args`).
    const args = given.map(ownArgument);
    const why = refusalOf(bounds, name, args[0], read);
    if (why !== undefined) return Promise.reject(refused(why, call));
    return fn.apply(on, [versioned(bounds, name, args[0]), ...args.slice(1)]);
  };
}

/**
 * `value`, an object of options, as a fresh plain object of its own
 * enumerable string keys, the objects of options within it copied the same
 * way (`ownArgument`).
 */
function ownCopy(value: object): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const entry: unknown = (value as Record<string, unknown>)[key];
    // Defined rather than assigned, so a key such as `__proto__` stays a key.
    Object.defineProperty(copy, key, {
      value: ownArgument(entry),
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
 * keys; anything else (a list, a date, bytes, text) is kept as it is.
 */
function ownArgument(value: unknown): unknown {
  if (
    !isRecord(value) ||
    Array.isArray(value) ||
    ArrayBuffer.isView(value) ||
    value instanceof Date
  ) {
    return value;
  }
  return ownCopy(value);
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

/** A namespace of the Direct API, held to `bounds`. */
function boundedNamespace(
  namespace: object,
  bounds: Bounds,
  path: string
): object {
  return viewOf(key => {
    const call = `${path}.${key}`;
    // Only the namespace's own keys: what it inherits (`valueOf`,
    // `constructor`, `__proto__`) could hand back the namespace unbounded.
    if (!Object.hasOwn(namespace, key)) {
      throw refused("not one of the namespace's own calls", call);
    }
    const value: unknown = Reflect.get(namespace, key, namespace);
    if (isRecord(value) && typeof value !== "function") {
      return boundedNamespace(value, bounds, call);
    }
    if (typeof value !== "function") {
      if (listed(bounds)) throw refused("not on the list", call);
      return value;
    }
    const read = NAMESPACE_READS.has(key);
    return boundedCall(
      namespace,
      value as (...a: unknown[]) => unknown,
      bounds,
      key,
      call,
      read
    );
  }, path);
}

/** The Direct API, held to `bounds`. */
function boundedNextly(nextly: object, bounds: Bounds): object {
  const namespaces = new Map<string, object>();
  return viewOf(key => {
    const value: unknown = Reflect.get(nextly, key, nextly);
    const read = TOP_READS.has(key);
    const open = read || TOP_WRITES.has(key) || NAMESPACES.has(key);
    if (listed(bounds) && !open) throw refused("not on the list", key);
    if (typeof value === "function") {
      return boundedCall(
        nextly,
        value as (...a: unknown[]) => unknown,
        bounds,
        key,
        key,
        read
      );
    }
    if (!isRecord(value)) return value;
    const done = namespaces.get(key);
    if (done !== undefined) return done;
    const view = boundedNamespace(value, bounds, key);
    namespaces.set(key, view);
    return view;
  }, "nextly");
}

/** `site` as the operation's code may use it, held to `bounds`. */
export function boundedSite(
  site: OperationSite,
  bounds: Bounds
): OperationSite {
  return Object.freeze({
    nextly: boundedNextly(site.nextly, bounds) as OperationSite["nextly"],
  });
}
