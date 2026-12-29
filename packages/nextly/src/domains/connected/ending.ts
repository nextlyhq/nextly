/**
 * Ending connections: one, or all of a person's or of the site's.
 *
 * "Revoke all" is two steps. The first answers what it would end, counted by
 * kind, with a version made of exactly those connections; the second ends
 * them only while that version is still the one, so nothing that appeared
 * meanwhile ends without having been counted.
 *
 * @module domains/connected/ending
 */
import { createHash } from "node:crypto";

import type { ConnectionsEndingPublicData } from "../../errors/public-data";

import { endedBy, stood, type SourceTimes } from "./asked";
import type { AskedSource, StandingRow } from "./source";

/** What "revoke all" would end, as the person is asked about it. */
export type Ending = ConnectionsEndingPublicData;
type Count = Ending["ends"][number];

/** Connections of one source that were asked to end and did not, and why. */
export interface NotEnded {
  source: string;
  /**
   * `failed`: the source could not say what it holds, so nothing of it was
   * tried. `not-known`: it did not answer in time, or wrongly, so some may
   * have ended. `still-stands`: it answered, and some stand still.
   */
  why: "failed" | "not-known" | "still-stands";
}

/** One source's connections an ending names. */
interface Planned {
  source: AskedSource;
  rows: StandingRow[];
}

/**
 * How many connections a source ends in one call: few enough to end within
 * its time limit where each is a transaction of its own.
 */
const BATCH = 50;

/** `rows` counted by kind, in the order the source names its kinds. */
function countsOf(source: AskedSource, rows: readonly StandingRow[]): Count[] {
  return Object.keys(source.kinds).flatMap(kind => {
    const count = rows.filter(row => row.kind === kind).length;
    return count === 0 ? [] : [{ source: source.name, kind, count }];
  });
}

/** One value for exactly these connections, which names none of them. */
function versionOf(of: Ending["of"], plan: readonly Planned[]): string {
  const lines = plan
    .flatMap(({ source, rows }) => rows.map(row => `${source.name} ${row.id}`))
    .sort();
  return createHash("sha256")
    .update([of, ...lines].join("\n"))
    .digest("hex");
}

/**
 * What "revoke all" would end now for `caller`: everybody's connections or
 * their own, what it would leave and why, and which sources could not say.
 */
export async function whatWouldEnd(
  sources: readonly AskedSource[],
  { of, caller }: { of: Ending["of"]; caller: string },
  times?: SourceTimes
): Promise<{ ending: Ending; plan: Planned[] }> {
  const person = of === "everybody" ? null : caller;
  const answers = await Promise.all(
    sources.map(async source => ({
      source,
      answer: await stood(source, { person }, times),
    }))
  );
  const plan: Planned[] = [];
  const leaves: Ending["leaves"] = [];
  const overLimit: Ending["overLimit"] = [];
  const failed: string[] = [];
  for (const { source, answer } of answers) {
    if (answer === null) {
      failed.push(source.name);
      continue;
    }
    const { rows, total } = answer;
    if (source.mayEnd) {
      plan.push({ source, rows });
    } else {
      const why = "not-allowed" as const;
      leaves.push(...countsOf(source, rows).map(count => ({ ...count, why })));
    }
    if (total > rows.length) {
      overLimit.push({ source: source.name, count: total - rows.length });
    }
  }
  const people = new Set(plan.flatMap(({ rows }) => rows.map(r => r.person)));
  return {
    plan,
    ending: {
      of,
      version: versionOf(of, plan),
      ends: plan.flatMap(({ source, rows }) => countsOf(source, rows)),
      people: people.size,
      you: people.has(caller),
      leaves,
      overLimit,
      failed,
    },
  };
}

/** One source's part of an ending: what this call ended, and what it did not. */
async function endPlanned(
  { source, rows }: Planned,
  by: { userId: string },
  times?: SourceTimes
): Promise<{ ended: Count[]; notEnded: NotEnded[] }> {
  // A person's connections side by side, so one record can name them.
  const ids = [...rows]
    .sort((a, b) => (a.person < b.person ? -1 : a.person > b.person ? 1 : 0))
    .map(row => row.id);
  const ended = new Set<string>();
  let why: NotEnded["why"] | null = null;
  for (let at = 0; at < ids.length && why === null; at += BATCH) {
    // One that ended with a sign-in of an earlier batch is not asked again.
    const batch = ids.slice(at, at + BATCH).filter(id => !ended.has(id));
    if (batch.length === 0) continue;
    const answer = await endedBy(source, { ids: batch, by }, times);
    if (answer === null) why = "not-known";
    else answer.forEach(id => ended.add(id));
  }
  const endedHere = rows.filter(row => ended.has(row.id));
  if (endedHere.length > 0) await source.record?.(endedHere);
  const left = ids.filter(id => !ended.has(id));
  if (why === null && left.length > 0) {
    // Ended by someone else at the same moment, or standing still.
    const still = await stood(source, { person: null, ids: left }, times);
    if (still === null) why = "not-known";
    else if (still.rows.length > 0) why = "still-stands";
  }
  return {
    ended: countsOf(source, endedHere),
    notEnded: why === null ? [] : [{ source: source.name, why }],
  };
}

/** End what `plan` names, each source's part whatever another's does. */
export async function endAll(
  plan: readonly Planned[],
  by: { userId: string },
  times?: SourceTimes
): Promise<{ ended: Count[]; notEnded: NotEnded[] }> {
  const parts = await Promise.all(
    plan.map(planned => endPlanned(planned, by, times))
  );
  return {
    ended: parts.flatMap(part => part.ended),
    notEnded: parts.flatMap(part => part.notEnded),
  };
}

/**
 * End one connection, one of `person`'s or, with null, anybody's. `unknown`
 * whether it never was, is another person's or has ended, so the answer tells
 * none of them apart.
 */
export async function endOne(
  source: AskedSource,
  { id, person }: { id: string; person: string | null },
  by: { userId: string },
  times?: SourceTimes
): Promise<"ended" | "unknown" | "failed"> {
  const found = await stood(source, { person, ids: [id] }, times);
  if (found === null) return "failed";
  if (found.rows.length === 0) return "unknown";
  const ended = await endedBy(source, { ids: [id], by }, times);
  if (ended === null) return "failed";
  if (ended.includes(id)) {
    await source.record?.(found.rows);
    return "ended";
  }
  const still = await stood(source, { person, ids: [id] }, times);
  return still?.rows.length === 0 ? "unknown" : "failed";
}
