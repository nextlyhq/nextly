/**
 * A walk of the REST router's answers under the resources the declared operations table owns:
 * every request built from the words those routes use, and two stand-ins for a value in the
 * path, each sent to a router function, and every answer it gives kept.
 *
 * The router is a function from a method and a path to an answer, so what it answers can be
 * read only by asking. The walk asks every method of every path of up to four segments built
 * from that vocabulary, then extends each answered path by up to two more segments, which
 * reaches the deepest routes (an entry's version's restore, a suggestion's accept) through
 * the routes above them. A route whose every shorter prefix answers nothing, and whose path
 * is deeper than four, is the one shape the walk cannot reach; none of these resources has
 * one.
 */
import type { ParsedRoute } from "../../../route-handler/routes/parsed-route";

/** The resources the table owns: every route under them is the table's. */
export const TABLE_RESOURCES = [
  "collections",
  "singles",
  "me",
  "api-keys",
] as const;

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
function kept(route: ParsedRoute | null | undefined): WalkedAnswer["answer"] | null {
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
const STAND_INS: ReadonlySet<string> = new Set(["w0rd", "7"]);

/**
 * Whether the walk extends `path`: when each segment its answers bind as a value is a stand-in.
 * A path whose value is spelled like a route word answers as the stand-in's path does, or is
 * one of the precedence cases the first step already asked; extending every such spelling
 * would multiply the walk by the vocabulary's size at each value.
 */
function representative(
  path: readonly string[],
  answers: readonly WalkedAnswer["answer"][]
): boolean {
  const bound = new Set(answers.flatMap(answer => Object.values(answer.routeParams)));
  return path.slice(1).every(segment => !bound.has(segment) || STAND_INS.has(segment));
}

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

/**
 * Every answer `router` gives under the table's resources, in a stable order: method, then
 * path. Each request is asked once.
 */
export function walkAnswers(router: WalkedRouter): WalkedAnswer[] {
  const answers = new Map<string, WalkedAnswer>();
  const asked = new Set<string>();
  const ask = (method: string, path: readonly string[]): WalkedAnswer["answer"] | null => {
    const key = `${method} /${path.join("/")}`;
    if (asked.has(key)) return answers.get(key)?.answer ?? null;
    asked.add(key);
    const answer = kept(router(path, method));
    if (answer === null) return null;
    answers.set(key, { method, path, answer });
    return answer;
  };
  /** Asks every method of `path`; whether the walk extends it. */
  const askAll = (path: readonly string[]): boolean => {
    const got = WALK_METHODS.map(method => ask(method, path)).filter(
      (answer): answer is WalkedAnswer["answer"] => answer !== null
    );
    return got.length > 0 && representative(path, got);
  };
  const toExtend: (readonly string[])[] = [];
  for (const resource of TABLE_RESOURCES) {
    for (let length = 0; length <= 3; length += 1) {
      for (const path of pathsOf(resource, length)) {
        if (askAll(path)) toExtend.push(path);
      }
    }
  }
  // Each answered path, extended by up to two segments; what answers is extended in turn.
  const extended = new Set<string>();
  for (let index = 0; index < toExtend.length; index += 1) {
    const base = toExtend[index];
    if (base === undefined || extended.has(base.join("/"))) continue;
    extended.add(base.join("/"));
    for (const first of WALK_SEGMENTS) {
      const one = [...base, first];
      if (askAll(one)) toExtend.push(one);
      for (const second of WALK_SEGMENTS) {
        const two = [...one, second];
        if (askAll(two)) toExtend.push(two);
      }
    }
  }
  return [...answers.values()].sort((a, b) =>
    `${a.method} /${a.path.join("/")}`.localeCompare(`${b.method} /${b.path.join("/")}`)
  );
}
