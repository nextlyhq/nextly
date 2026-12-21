/**
 * What a plan reports before it is applied: its digest, its warnings, the
 * lines it changes, and each page it skips and why.
 */

import { createHash } from "node:crypto";

import type { DryRunBody, ImportReportEntry, ImportTarget } from "../contract";
import { count, type ParsedSource } from "../records";
import { pageKey, type ReadVersion } from "../versions";

import type { Tally } from "./decisions";
import type { Skipped } from "./matching";
import { STORED } from "./model";
import type { PlannedPage, PlannedRedirect } from "./model";

/**
 * The digest an apply is held to: every change, each version it goes into
 * and how, and the revision each was read at.
 */
export function planDigest(
  locale: string | undefined,
  pages: readonly PlannedPage[],
  redirects: readonly PlannedRedirect[]
): string {
  const hash = createHash("sha256");
  hash.update(JSON.stringify({ locale: locale ?? null }));
  for (const page of pages) {
    hash.update(
      JSON.stringify([
        page.key,
        page.write,
        page.rev ?? null,
        page.seo,
        page.writes,
      ])
    );
  }
  for (const redirect of redirects) hash.update(JSON.stringify(redirect));
  return hash.digest("hex");
}

/** A list of names, the first few spelled out. */
function someOf(names: readonly string[]): string {
  const shown = names.slice(0, 5).join(", ");
  return names.length > 5 ? `${shown} and ${names.length - 5} more` : shown;
}

/** `one` or `many`, by `n`. */
const either = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** What the person should know about what the import passes over. */
export function warningsOf(skipped: Skipped, tally: Tally): string[] {
  const lines: [number, (n: number) => string][] = [
    [
      skipped.unmatched.length,
      n =>
        `${count(n, "page")} in the file ${either(n, "isn't", "aren't")} on this site, so ${either(n, "it is", "they are")} skipped: ${someOf(skipped.unmatched)}.`,
    ],
    [
      skipped.ambiguous.length,
      n =>
        `${count(n, "page")} in the file match more than one page here, so ${either(n, "it is", "they are")} skipped: ${someOf(skipped.ambiguous)}.`,
    ],
    [
      skipped.repeated.length,
      n =>
        `${count(n, "page")} appear in the file more than once; the first is used: ${someOf(skipped.repeated)}.`,
    ],
    [
      tally.unfilled,
      n =>
        `${count(n, "value")} use a variable Nextly can't fill in, so ${either(n, "it is", "they are")} left out. Separators and the site name are filled in from SEO settings.`,
    ],
    [
      tally.missingImages,
      n =>
        `${count(n, "share image")} ${either(n, "isn't", "aren't")} in the media library, so ${either(n, "it is", "they are")} left out. Upload ${either(n, "it", "them")} first to bring ${either(n, "it", "them")} across.`,
    ],
    [
      tally.elsewhere,
      n =>
        `${count(n, "official address", "official addresses")} (canonical) ${either(n, "is", "are")} on another site, so ${either(n, "its page is", "those pages are")} marked as first appearing there, and search engines are sent to ${either(n, "it", "them")}.`,
    ],
    [
      tally.unusableCanonicals,
      n =>
        `${count(n, "official address", "official addresses")} (canonical) ${either(n, "isn't an address", "aren't addresses")} a page can name, so ${either(n, "it is", "they are")} left out.`,
    ],
    [
      skipped.redirectsWithoutAddress,
      n =>
        `${count(n, "redirect")} in the file ${either(n, "has", "have")} no address to start from, so ${either(n, "it is", "they are")} left out. Add ${either(n, "it", "them")} in Redirects.`,
    ],
  ];
  return lines.filter(([n]) => n > 0).map(([n, say]) => say(n));
}

/** How many pages `versions` are of, each counted once whatever its versions. */
export function pagesIn(versions: readonly PlannedPage[]): number {
  return new Set(versions.map(pageKey)).size;
}

/** Each place the import fills, from where, and on how many pages. */
export function linesOf(
  changing: readonly PlannedPage[],
  from: ParsedSource["from"]
): DryRunBody["lines"] {
  return (Object.keys(STORED) as (keyof typeof STORED)[])
    .map(target => ({
      target: target as ImportTarget,
      from: from[target] ?? [],
      pages: pagesIn(changing.filter(page => page.places.includes(target))),
    }))
    .filter(line => line.pages > 0 || line.from.length > 0);
}

/** Why a record or a version is passed over, in the report's words. */
export const SKIPPED = {
  unmatched: "Not on this site.",
  ambiguous: "Matches more than one page here.",
  repeated: "Named more than once; the first is used.",
  refused: "You may not change this page's SEO.",
  withDraft:
    "Its draft gets these values, and takes them live when it's published: writing this version now would publish the draft.",
  untilDraftDone:
    "A draft waits beside it, and writing this version now would publish the draft. Import again once the draft is published or discarded.",
  draftInLanguage:
    "A draft in a language other than the default can't take imported values yet. Import again once the draft is published or discarded.",
  empty: "The source holds no value for this page.",
  // What the plugin knows now: it can't know what the page showed before.
  neverServed:
    "The page's code sets its own value now, so importing this one would change what the page shows. Include it if the page showed it before and should again.",
} as const;

/**
 * What the import does to each version it read, and each record it passed
 * over: what it sets, what is the same as automatic, what a person already
 * typed and keeps, what goes live with a draft, and why one is skipped.
 */
export function reportOf(
  planned: readonly PlannedPage[],
  skipped: Skipped,
  left: { refused: readonly PlannedPage[]; waiting: readonly PlannedPage[] }
): ImportReportEntry[] {
  const refused = new Set(left.refused);
  const waiting = new Set(left.waiting);
  const leftAs = (page: PlannedPage) =>
    page.leftOut === "withDraft"
      ? { withDraft: [...page.places] }
      : { waiting: [...page.places] };
  const entry = (
    page: PlannedPage,
    outcome: ImportReportEntry["outcome"],
    reason?: string
  ): ImportReportEntry => ({
    type: page.type,
    id: page.id,
    label: page.label,
    ...(page.locale === undefined ? {} : { locale: page.locale }),
    ...(page.language === undefined ? {} : { language: page.language }),
    version: page.form,
    outcome,
    set: outcome === "set" ? [...page.places] : [],
    same: [...page.same],
    kept: [...page.kept],
    neverServed: [...page.neverServed],
    ...(waiting.has(page) ? leftAs(page) : {}),
    values: { ...page.values },
    ...(reason === undefined ? {} : { reason }),
  });
  // A page's versions side by side, in the order its first one was read.
  const first = new Map<string, number>();
  for (const [at, page] of planned.entries()) {
    if (!first.has(pageKey(page))) first.set(pageKey(page), at);
  }
  const byPage = [...planned].sort(
    (a, b) => (first.get(pageKey(a)) ?? 0) - (first.get(pageKey(b)) ?? 0)
  );
  const pages = byPage.map(page => {
    if (refused.has(page)) return entry(page, "skipped", SKIPPED.refused);
    if (waiting.has(page) && page.leftOut !== undefined) {
      return entry(page, "skipped", SKIPPED[page.leftOut]);
    }
    if (page.places.length > 0) return entry(page, "set");
    if (page.kept.length > 0) return entry(page, "kept");
    if (page.same.length > 0) return entry(page, "same");
    if (page.neverServed.length > 0) {
      return entry(page, "skipped", SKIPPED.neverServed);
    }
    return entry(page, "skipped", SKIPPED.empty);
  });
  const passed = (labels: readonly string[], reason: string) =>
    labels.map(
      (label): ImportReportEntry => ({
        label,
        outcome: "skipped",
        set: [],
        same: [],
        kept: [],
        neverServed: [],
        values: {},
        reason,
      })
    );
  return [
    ...pages,
    ...passed(skipped.unmatched, SKIPPED.unmatched),
    ...passed(skipped.ambiguous, SKIPPED.ambiguous),
    ...passed(skipped.repeated, SKIPPED.repeated),
  ];
}

/** Whether a stored value fills its place. */
function filledValue(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  return typeof value !== "string" || value.trim() !== "";
}

/**
 * A version's `seo` fields that hold a value its reader was not shown: its
 * group as the site stores it, beside the reader's own read, so where a
 * field rule hides a value, the place is known to be filled without the
 * value itself being read into the dry run.
 */
export function unreadableOf(version: ReadVersion): Set<string> {
  return new Set(
    Object.keys(version.stored).filter(
      name => filledValue(version.stored[name]) && !(name in version.seo)
    )
  );
}

/** What the person should know about versions the import leaves out. */
export function leftOutWarnings(
  notYours: readonly PlannedPage[],
  waiting: readonly PlannedPage[]
): string[] {
  const warnings: string[] = [];
  if (notYours.length > 0) {
    const n = pagesIn(notYours);
    warnings.push(
      `${count(n, "page")} would change, but you may not change ${either(n, "its", "their")} SEO, so ${either(n, "it is", "they are")} left out: ${someOf([...new Set(notYours.map(page => page.label))])}.`
    );
  }
  const labels = (pages: readonly PlannedPage[]) =>
    someOf([...new Set(pages.map(page => page.label))]);
  const withDraft = waiting.filter(page => page.leftOut === "withDraft");
  if (withDraft.length > 0) {
    const n = pagesIn(withDraft);
    warnings.push(
      `${count(n, "page")} ${either(n, "has a draft", "have drafts")} waiting beside what is published. The ${either(n, "draft gets", "drafts get")} the values, which go live when ${either(n, "it is", "they are")} published: ${labels(withDraft)}.`
    );
  }
  const later = waiting.filter(page => page.leftOut !== "withDraft");
  if (later.length > 0) {
    const n = pagesIn(later);
    warnings.push(
      `${count(n, "page")} ${either(n, "has a draft", "have drafts")} waiting in a language other than the default, so ${either(n, "its", "their")} values there are left as they are: ${labels(later)}. Import again once the ${either(n, "draft is", "drafts are")} published or discarded.`
    );
  }
  return warnings;
}
