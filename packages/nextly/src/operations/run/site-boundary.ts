/**
 * The handle an operation's own code reaches the site's data with, held as a
 * boundary rather than handed over as a default.
 *
 * Whatever the door made, the run path gives the operation this view of it:
 * - while planning, it only reads: any other call is refused;
 * - for a person's run, a call that asks for trust (`overrideAccess: true`),
 *   names another person, or names a plugin's person is refused, so a handle
 *   checked as the person can't be turned into another one call by call;
 * - its own settings can't be changed;
 * - a write of the entry the plan read, made without a version, is handed the
 *   version the plan read, so the owning service refuses it inside its own
 *   transaction when the entry changed since.
 *
 * A refused call rejects with `FORBIDDEN`, which ends the run as a failure.
 *
 * @module operations/run/site-boundary
 * @experimental
 */
import { NextlyError } from "../../errors/nextly-error";
import type {
  OperationAccess,
  OperationPlanVersion,
  OperationSite,
} from "../definition";

/**
 * The calls a plan may make: reads, by the Direct API's names for them, at
 * the top level and in its namespaces. Any call not named here is refused
 * while planning, so a new write is refused until someone names it a read.
 */
const READS: ReadonlySet<string> = new Set([
  "find",
  "findByID",
  "findOne",
  "findSingles",
  "count",
  "group",
  "timeseries",
  "publicSiteSettings",
  "me",
  "list",
  "get",
]);

/** The writes that take an entry's version, as `data._rev`. */
const VERSIONED_WRITES: ReadonlySet<string> = new Set([
  "update",
  "publish",
  "unpublish",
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

/** Why `call` with `args` is refused under `bounds`, or undefined. */
function refusalOf(
  bounds: Bounds,
  name: string,
  call: string,
  args: unknown
): string | undefined {
  if (bounds.phase === "plan" && !READS.has(name)) {
    return "a plan only reads";
  }
  if (bounds.access.kind !== "person" || !isRecord(args)) return undefined;
  if (args.overrideAccess === true) return "a person's run asks for no trust";
  if (args.principal !== undefined)
    return "a person's run names no other person";
  if (
    args.user !== undefined &&
    !(isRecord(args.user) && args.user.id === bounds.access.person.id)
  ) {
    return "a person's run names no other person";
  }
  return undefined;
}

/**
 * `args` with the plan's version handed to a write of the plan's own entry
 * that names none, and as given otherwise.
 */
function versioned(bounds: Bounds, name: string, args: unknown): unknown {
  const version = bounds.version;
  if (
    bounds.phase !== "run" ||
    version === undefined ||
    !VERSIONED_WRITES.has(name) ||
    !isRecord(args) ||
    args.collection !== version.collection ||
    String(args.id) !== version.id
  ) {
    return args;
  }
  const data = isRecord(args.data) ? args.data : {};
  if (data._rev !== undefined || data._overwrite === true) return args;
  return { ...args, data: { ...data, _rev: version.rev } };
}

/** `target`, and every object reached through it, held to `bounds`. */
function bounded<T extends object>(
  target: T,
  bounds: Bounds,
  path: string,
  seen: WeakMap<object, object>
): T {
  const done = seen.get(target);
  if (done !== undefined) return done as T;
  // A blank object stands in for `target`, so a frozen namespace's own
  // properties don't bind what the view may answer; every read goes to
  // `target` itself.
  const on: object = target;
  const view = new Proxy(Object.create(null) as T, {
    get(_blank, key) {
      const value: unknown = Reflect.get(on, key, on);
      if (typeof key !== "string") return value;
      const call = path === "" ? key : `${path}.${key}`;
      if (typeof value === "function") {
        return (...args: unknown[]) => {
          const why = refusalOf(bounds, key, call, args[0]);
          if (why !== undefined) return Promise.reject(refused(why, call));
          const given = [versioned(bounds, key, args[0]), ...args.slice(1)];
          return (value as (...a: unknown[]) => unknown).apply(on, given);
        };
      }
      return isRecord(value) ? bounded(value, bounds, call, seen) : value;
    },
    set(_blank, key) {
      throw refused("its settings can't be changed", String(key));
    },
    defineProperty(_blank, key) {
      throw refused("its settings can't be changed", String(key));
    },
    deleteProperty(_blank, key) {
      throw refused("its settings can't be changed", String(key));
    },
  });
  seen.set(target, view);
  return view;
}

/** `site` as the operation's code may use it, held to `bounds`. */
export function boundedSite(
  site: OperationSite,
  bounds: Bounds
): OperationSite {
  return Object.freeze({
    nextly: bounded(site.nextly, bounds, "", new WeakMap()),
  });
}
