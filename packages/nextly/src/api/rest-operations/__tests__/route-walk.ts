/**
 * A walk of the REST router's answers under the resources the declared operations table owns:
 * requests built from the words those routes use and two stand-ins for a value in the path,
 * each sent to a router function, and every answer it gives kept.
 *
 * The router is a function from a method and a path to an answer, so what it answers can be
 * read only by asking. The walk asks every method of every path of up to four segments (the
 * resource and three more) built from that vocabulary, which covers every route near the root
 * and every spelling of a value there as a route word. Deeper, it asks the neighbourhood of each
 * declared route: the route itself, it with any one segment changed to any word, shortened by
 * one segment and lengthened by one. A route answered outside the table deeper than four
 * segments and nowhere near a declared one is the shape it cannot see.
 */
import type { ParsedRoute } from "../../../route-handler/routes/parsed-route";
import { REST_OPERATION_RESOURCES } from "../table";

/** The resources the table owns: every route under them is the table's. */
export const TABLE_RESOURCES = [...REST_OPERATION_RESOURCES];

/** The methods the router answers. */
export const WALK_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/**
 * Every literal path segment the routes under the table's resources test for, and two
 * stand-ins for a value: a word no route spells, and a number (version numbers are read as
 * numbers).
 */
export const WALK_SEGMENTS = [
  "abilities",
  "accept",
  "address-check",
  "apply",
  "autosave",
  "bulk-delete",
  "bulk-update",
  "capabilities",
  "count",
  "delete-impact",
  "diff",
  "dismiss",
  "duplicate",
  "entries",
  "events",
  "identities",
  "keep-current",
  "permissions",
  "preferences",
  "preview",
  "publish",
  "publish-all",
  "recent",
  "restore",
  "schema",
  "seen",
  "shared-changes",
  "source-change",
  "suggestions",
  "take-live",
  "translation-units",
  "type-change-targets",
  "unpublish",
  "unpublish-all",
  "versions",
  "working-draft",
  "w0rd",
  "7",
] as const;

/** One request the walk sent, and the router's answer. */
export interface WalkedAnswer {
  readonly method: string;
  readonly path: readonly string[];
  readonly answer: {
    readonly service: string;
    readonly operation: string;
    readonly method: string;
    readonly routeParams: Readonly<Record<string, string>>;
  };
}

/** A router as the walk asks it: a method and a path's segments, to an answer or nothing. */
export type WalkedRouter = (
  segments: readonly string[],
  method: string
) => ParsedRoute | null | undefined;

/** The answer as kept: its four parts, with the route params in key order. */
function kept(
  route: ParsedRoute | null | undefined
): WalkedAnswer["answer"] | null {
  if (!route?.service || !route.method) return null;
  const params = route.routeParams ?? {};
  return {
    service: route.service,
    operation: route.operation ?? "",
    method: route.method,
    routeParams: Object.fromEntries(
      Object.keys(params)
        .sort()
        .map(key => [key, params[key] ?? ""])
    ),
  };
}

/** The two stand-ins for a value in the path. */
const STAND_INS: readonly string[] = ["w0rd", "7"];

/** Every path of `length` segments after `resource`, from the walk's vocabulary. */
function* pathsOf(
  resource: string,
  length: number
): Generator<readonly string[]> {
  if (length === 0) {
    yield [resource];
    return;
  }
  for (const prefix of pathsOf(resource, length - 1)) {
    for (const segment of WALK_SEGMENTS) yield [...prefix, segment];
  }
}

/** The first step's depth: every path of up to this many segments after the resource. */
const FULL_DEPTH = 3;

/** `pattern` with each `:value` segment as each stand-in in turn. */
function* instances(pattern: readonly string[]): Generator<readonly string[]> {
  const index = pattern.findIndex(segment => segment.startsWith(":"));
  if (index === -1) {
    yield pattern;
    return;
  }
  for (const standIn of STAND_INS) {
    yield* instances([
      ...pattern.slice(0, index),
      standIn,
      ...pattern.slice(index + 1),
    ]);
  }
}

/**
 * The paths near `pattern`, a declared route's segments: the pattern with each value as either
 * stand-in, each of those with any one segment replaced by any word of the vocabulary, without
 * its last segment, and with one more segment of any word. A route the router answers outside
 * the table sits next to one it declares (a sibling word, a trailing segment), which is where
 * this looks; anything nearer the root the first step reads whole.
 */
function* neighbourhood(
  pattern: readonly string[]
): Generator<readonly string[]> {
  for (const path of instances(pattern)) {
    yield path;
    yield path.slice(0, -1);
    for (const segment of WALK_SEGMENTS) yield [...path, segment];
    for (let index = 1; index < path.length; index += 1) {
      for (const segment of WALK_SEGMENTS) {
        yield [...path.slice(0, index), segment, ...path.slice(index + 1)];
      }
    }
  }
}

/**
 * Every answer `router` gives under the table's resources, in a stable order: method, then path.
 * The first step asks every method of every path of up to {@link FULL_DEPTH} segments after the
 * resource, built from the vocabulary; the second, the neighbourhood of each of `patterns`.
 */
export function walkAnswers(
  router: WalkedRouter,
  patterns: readonly (readonly string[])[]
): WalkedAnswer[] {
  const answers = new Map<string, WalkedAnswer>();
  const asked = new Set<string>();
  const ask = (path: readonly string[], remember: boolean): void => {
    for (const method of WALK_METHODS) {
      const key = `${method} /${path.join("/")}`;
      if (answers.has(key) || asked.has(key)) continue;
      if (remember) asked.add(key);
      const answer = kept(router(path, method));
      if (answer !== null) answers.set(key, { method, path, answer });
    }
  };
  for (const resource of TABLE_RESOURCES) {
    for (let length = 0; length <= FULL_DEPTH; length += 1) {
      // Each path once by construction: nothing to remember.
      for (const path of pathsOf(resource, length)) ask(path, false);
    }
  }
  for (const pattern of patterns) {
    for (const path of neighbourhood(pattern)) {
      if (path.length > 0) ask(path, true);
    }
  }
  return [...answers.values()].sort((a, b) =>
    `${a.method} /${a.path.join("/")}`.localeCompare(
      `${b.method} /${b.path.join("/")}`
    )
  );
}
