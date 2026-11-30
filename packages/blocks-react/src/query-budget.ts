/**
 * The read budget for one page render: how many reads it may perform, what
 * each read was for, and which blocks drew without their data once it ran
 * out. Its types are `context.ts`'s, which also exports what is here.
 *
 * @module query-budget
 */
import type {
  PageReadReport,
  QueryBudget,
  ReadClaim,
  ReadKind,
  UnreadBlock,
} from "./context";

/**
 * Reads one page render may perform when the route was given no number.
 *
 * Generous for a page and small against a database: a document would have to
 * nest loops to approach it, which is the shape the budget exists to bound. A
 * page that exceeds it renders what it could reach rather than failing, so the
 * cost of the default being low is visible content, while the cost of having no
 * default at all is an unbounded read amplification reachable by URL.
 *
 * @experimental
 */
export const DEFAULT_MAX_QUERIES = 500;

/**
 * A budget for ONE page render: `max` reads, then none.
 *
 * Here rather than beside the route, so every surface that draws a page
 * bounds its reads the same way: the published route and the editor's
 * canvas alike.
 *
 * Created per render rather than per route: the counter is spent, so a single
 * budget shared across requests would exhaust on the first few pages and serve
 * every later request truncated — a fault that grows with uptime and disappears
 * on restart, which is the hardest kind to attribute.
 */
export function createQueryBudget(
  max: number = DEFAULT_MAX_QUERIES,
  options: QueryBudgetOptions = {}
): QueryBudget & { remaining(): number; report(): PageReadReport } {
  // `NaN` is what `Number(process.env.MAX_QUERIES)` produces for an unset or
  // malformed variable, and every comparison against it is false — so
  // `remaining <= 0` never fires and the budget silently becomes unlimited.
  // That is the failure this exists to prevent, reached by a configuration
  // mistake rather than by a document.
  // A count of reads is a whole number, not below zero, so `take`,
  // `remaining` and `report` agree on what a fractional or negative cap
  // allows: 2.7 allows 2, and -1 none. Unlimited stays unlimited.
  const cap = Number.isNaN(max)
    ? DEFAULT_MAX_QUERIES
    : max === Infinity
      ? Infinity
      : Math.max(0, Math.floor(max));
  let remaining = cap;
  // What was counted, for the editor's meter and the overrun warning. The
  // count is the sum of the kinds, every granted claim adding to one, so the
  // total and its breakdown cannot disagree.
  let refused = 0;
  const byKind: Partial<Record<ReadKind, number>> = {};
  const unread = new Map<string, UnreadBlock>();
  return {
    remaining: () => Math.max(0, remaining),
    take: (claim: ReadClaim = {}) => {
      const kind = claim.kind ?? "page";
      if (remaining <= 0) {
        refused += 1;
        noteUnread(unread, claim.nodeId, kind);
        for (const nodeId of claim.nodeIds ?? []) {
          noteUnread(unread, nodeId, kind);
        }
        options.onRefused?.(claim);
        return false;
      }
      remaining -= 1;
      byKind[kind] = (byKind[kind] ?? 0) + 1;
      return true;
    },
    report: () => ({
      cap,
      used: sumOf(byKind),
      refused,
      byKind: { ...byKind },
      unread: [...unread.values()],
    }),
  };
}

/** A refused block, kept once per block and kind, in the order it asked. */
function noteUnread(
  unread: Map<string, UnreadBlock>,
  nodeId: string | undefined,
  what: ReadKind
): void {
  if (nodeId === undefined) return;
  const key = `${nodeId}\u0000${what}`;
  if (!unread.has(key)) unread.set(key, { nodeId, what });
}

/** Options for {@link createQueryBudget}. */
export interface QueryBudgetOptions {
  /**
   * Told of each claim refused, as it is refused: what a route logs the
   * overrun from.
   */
  readonly onRefused?: (claim: ReadClaim) => void;
}

/** The reads counted, by kind, added up. */
function sumOf(byKind: Partial<Record<ReadKind, number>>): number {
  return Object.values(byKind).reduce((total, count) => total + count, 0);
}
