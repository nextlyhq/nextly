/**
 * Matching a request against routes declared as data: the one matcher every declared route
 * table uses, the operations table and the router's smaller tables alike.
 *
 * A route matches a path of exactly its length, segment by segment: a literal segment must be
 * equal, and a `:name` segment takes any non-empty value into the route params. A route marked
 * `trailing` also matches a longer path, its further segments ignored, but only where no route
 * of the path's own length matches it. Where several routes of the request's method match, the
 * most specific wins: one of the path's own length over one matching it through trailing
 * segments, then, at the first position where one has a literal and the other a value, the
 * literal. So `GET /collections/schema/:name` wins over `GET /collections/:name/entries` for
 * `/collections/schema/entries`, whatever order the rows are written in.
 *
 * @module api/rest-operations/match
 * @experimental
 */

/** A route the matcher reads: its method and its path's segments. */
export interface MatchableRoute {
  readonly verb: string;
  readonly path: readonly string[];
  /** Whether a longer path matches too, its further segments ignored. */
  readonly trailing?: boolean;
}

/** A matched route and the values its `:name` segments took. */
export interface RouteMatch<R extends MatchableRoute> {
  readonly route: R;
  readonly named: Record<string, string>;
}

/** Whether `segment` stands for a value rather than a literal word. */
export function isValueSegment(segment: string): boolean {
  return segment.startsWith(":");
}

/** The `:name` parts of `route`'s path read from `params`, or null when it does not match. */
function namedParts(
  route: MatchableRoute,
  params: readonly string[]
): Record<string, string> | null {
  const { path } = route;
  if (
    route.trailing === true
      ? params.length < path.length
      : params.length !== path.length
  ) {
    return null;
  }
  const named: Record<string, string> = {};
  for (const [index, part] of path.entries()) {
    const value = params[index];
    if (value === undefined) return null;
    if (isValueSegment(part)) {
      if (value === "") return null;
      named[part.slice(1)] = value;
    } else if (part !== value) {
      return null;
    }
  }
  return named;
}

/**
 * Whether `a` is more specific than `b`, two routes matching a path of `length` segments: one of
 * the path's own length is, over one matching it through trailing segments; between two of the
 * same kind, at the first position where one has a literal and the other a value, the one with
 * the literal is; and between two of the same shape, neither.
 */
function moreSpecific(
  a: MatchableRoute,
  b: MatchableRoute,
  length: number
): boolean {
  const aExact = a.path.length === length;
  if (aExact !== (b.path.length === length)) return aExact;
  for (const [index, part] of a.path.entries()) {
    const other = b.path[index];
    if (other === undefined) break;
    const aValue = isValueSegment(part);
    if (aValue !== isValueSegment(other)) return !aValue;
  }
  return a.path.length > b.path.length;
}

/**
 * The route of `table` that `verb` and `params` name, with its values, or null. Of several that
 * match, the most specific; of two with the same shape, the first.
 */
export function matchRoute<R extends MatchableRoute>(
  table: readonly R[],
  params: readonly string[],
  verb: string
): RouteMatch<R> | null {
  let best: RouteMatch<R> | null = null;
  for (const route of table) {
    if (route.verb !== verb) continue;
    const named = namedParts(route, params);
    if (named === null) continue;
    if (best === null || moreSpecific(route, best.route, params.length)) {
      best = { route, named };
    }
  }
  return best;
}

/**
 * The pairs of routes in `table` that no request could tell apart: the same method and the same
 * shape, a literal where the other has the same literal and a value where it has a value. The
 * second of such a pair can never answer, so a table must have none.
 */
export function indistinguishableRoutes<R extends MatchableRoute>(
  table: readonly R[]
): (readonly [R, R])[] {
  const shapeOf = (route: R) =>
    `${route.verb} ${route.path.map(part => (isValueSegment(part) ? ":" : part)).join("/")}${route.trailing === true ? "/…" : ""}`;
  const seen = new Map<string, R>();
  const pairs: (readonly [R, R])[] = [];
  for (const route of table) {
    const shape = shapeOf(route);
    const first = seen.get(shape);
    if (first === undefined) seen.set(shape, route);
    else pairs.push([first, route]);
  }
  return pairs;
}
