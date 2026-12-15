/**
 * Which version a version is compared against.
 *
 * One implementation, because three surfaces ask it — the history panel, the
 * comparison page's rail, and the page itself — and they had begun to disagree.
 * The panel answered it within one locale; the page answered it by position in
 * the flat list, which pairs a version with whatever happens to sit below it.
 * On a localized document that is a version in another language, and the server
 * rejects the pair outright.
 *
 * Two rules the flat answer cannot express, both of them content rather than
 * presentation:
 *
 * A comparison must stay within ONE LOCALE. A localized document interleaves
 * its languages in one numbered history, so consecutive numbers routinely
 * belong to different languages and are not a before-and-after of anything.
 *
 * The predecessor is the next-older row IN THAT SET, never `versionNo - 1`.
 * Retention prunes old versions and leaves gaps in the numbering, so arithmetic
 * on the number names a version that may no longer exist.
 *
 * @module components/features/versions/version-pairing
 */

import type { UseQueryResult } from "@tanstack/react-query";

import { useBaselineDiff } from "@admin/hooks/queries/useVersions";
import { validationIssues } from "@admin/lib/api/parseApiError";
import type { VersionDiff, VersionScope } from "@admin/services/versionApi";

/** The least a row must carry to be paired. */
export interface PairableVersion {
  versionNo: number | null;
  locale?: string | null;
}

/**
 * What sits before a version in its own locale.
 *
 * `unknown` is the entry that matters and the one a boolean cannot hold. A row
 * at the bottom of a loaded page has no predecessor IN HAND, which is not the
 * same as having none — and collapsing the two tells a reader that a version
 * with ten older siblings is the first ever recorded, then makes selecting it
 * do nothing. The two answers point a reader in opposite directions, so they
 * are kept apart here rather than repaired in each consumer.
 */
export type Predecessor =
  | { kind: "version"; versionNo: number }
  | { kind: "first" }
  | { kind: "unknown" };

/** A row's locale, with an absent one and a null one meaning the same thing. */
function localeOf(version: PairableVersion): string | null {
  return version.locale ?? null;
}

/**
 * The versions sharing one version's locale, newest first.
 *
 * Autosave rows carry a null `versionNo` and cannot be compared, so they are
 * not in the set — a pair must name two versions the server can fetch.
 */
export function sameLocaleVersions<T extends PairableVersion>(
  versions: readonly T[],
  versionNo: number
): T[] {
  const anchor = versions.find(v => v.versionNo === versionNo);
  if (anchor === undefined) return [];
  return versionsInLocale(versions, localeOf(anchor));
}

/** The comparable versions of one locale, in list order: newest first. */
function versionsInLocale<T extends PairableVersion>(
  versions: readonly T[],
  locale: string | null
): T[] {
  return versions.filter(v => v.versionNo !== null && localeOf(v) === locale);
}

/**
 * The newest version in `versionNo`'s own locale, which it is compared with to
 * see everything since it, or null when it is that version itself or none in
 * its locale is loaded. The list loads newest first, so the first loaded row
 * in the locale is its newest: no pager question arises, unlike a predecessor.
 *
 * The locale is the version's own row's; `locale`, the one the version's own
 * read gives, answers for a version linked to beyond the loaded rows, whose
 * newest sibling is loaded all the same.
 */
export function newestInLocale(
  versions: readonly PairableVersion[],
  versionNo: number,
  locale?: string | null
): number | null {
  const anchor = versions.find(v => v.versionNo === versionNo);
  const inLocale = anchor === undefined ? locale : localeOf(anchor);
  if (inLocale === undefined) return null;
  const newest = versionsInLocale(versions, inLocale)[0]?.versionNo ?? null;
  return newest === versionNo ? null : newest;
}

/**
 * What `versionNo` is compared against.
 *
 * `hasMore` is whether the history has pages still unloaded. It is what
 * separates "there is nothing older" from "nothing older has been fetched", and
 * a caller that cannot say should pass `true` — claiming a version is the first
 * on record is the answer that misleads.
 */
export function predecessorOf(
  versions: readonly PairableVersion[],
  versionNo: number,
  hasMore: boolean
): Predecessor {
  const sameLocale = sameLocaleVersions(versions, versionNo);
  const index = sameLocale.findIndex(v => v.versionNo === versionNo);
  // The row itself is not loaded, so nothing about what precedes it is known.
  if (index === -1) return { kind: "unknown" };

  const previous = sameLocale[index + 1];
  if (previous?.versionNo != null) {
    return { kind: "version", versionNo: previous.versionNo };
  }
  // Nothing older IN THIS LOCALE has loaded. Whether that is the end of the
  // history or the end of the page is a question only the pager can answer, and
  // interleaved locales put a predecessor beyond the page long before the
  // selected row is the last one loaded overall.
  return hasMore ? { kind: "unknown" } : { kind: "first" };
}

/**
 * A pair to compare, or the reason there is none.
 *
 * The reasons are kept apart because a reader acts differently on each: a
 * document with no history at all, one whose history holds a single version,
 * one where only THIS language holds a single version and another language has
 * its own, and one whose older versions simply have not been fetched.
 * Collapsing them into a null pair made the pane tell someone with no versions
 * that they had exactly one.
 */
export type PairResolution =
  | { kind: "pair"; from: number; to: number }
  | { kind: "no-history" }
  | { kind: "only-version" }
  /**
   * This language holds one version; the document holds more, in others.
   * Distinct from `only-version` because the remedy is: there is somewhere
   * else to look, and saying "there is only one version" would contradict a
   * rail listing several.
   */
  | { kind: "only-in-locale" }
  | { kind: "not-loaded" }
  /**
   * A baseline only the server can resolve (what is published, the current
   * draft, the version this person last looked at), against `to`, or against
   * the server's default target when the address names none.
   */
  | {
      kind: "baseline";
      baseline: ServerBaseline;
      to?: number;
      /**
       * What to compare instead where the server says the baseline has
       * nothing to compare with: set only on a page's own opening pair,
       * never on one the address names, whose refusal is the answer.
       */
      fallback?: PairResolution;
    };

/**
 * A baseline the server resolves by name, spelled as it names it.
 *
 * Any name rather than a list kept here: the server's registry is the one
 * list, and other features add to it (workflows' `since-submitted` and
 * `since-approved`). The server answers a name it does not know with a
 * refusal naming the ones it does.
 */
export type ServerBaseline = string;

/**
 * A baseline's name in words: "since-approved" reads "Since approved". Read
 * from the name itself, so a baseline another feature registers reads as
 * core's do, with no list of names in the admin.
 */
export function baselineLabel(name: ServerBaseline): string {
  const words = name.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The pair to compare when the address names none: the newest version and what
 * precedes it, within one locale.
 */
export function defaultPair(
  versions: readonly PairableVersion[],
  hasMore: boolean
): PairResolution {
  const newest = versions.find(v => v.versionNo !== null);
  if (newest?.versionNo == null) return { kind: "no-history" };
  return pairEndingAt(versions, newest.versionNo, hasMore);
}

/**
 * `versionNo` and what precedes it, within its own locale: the change that
 * version made.
 */
export function pairEndingAt(
  versions: readonly PairableVersion[],
  versionNo: number,
  hasMore: boolean
): PairResolution {
  const previous = predecessorOf(versions, versionNo, hasMore);
  if (previous.kind === "version") {
    return { kind: "pair", from: previous.versionNo, to: versionNo };
  }
  if (previous.kind !== "first") {
    // `unknown`: the predecessor is beyond the loaded pages, and Load more
    // would find it.
    return { kind: "not-loaded" };
  }
  // `first` is a LOCALE-SCOPED answer — `predecessorOf` looks only within one
  // language — so it means nothing older exists in THIS one. Whether the
  // document holds one version is a question about the whole history, and it
  // is asked here rather than inferred from an answer that cannot carry it.
  const comparable = versions.filter(v => v.versionNo !== null).length;
  return comparable <= 1
    ? { kind: "only-version" }
    : { kind: "only-in-locale" };
}

/**
 * The baseline that is a version's own change: the version before it, in its
 * own language. What a past version is compared with until the reader
 * chooses another, and the one choice that needs no answer from the server.
 */
export const PREVIOUS_BASELINE = "previous";

/**
 * The baselines a version can be compared with besides the one before it, in
 * the order a picker offers them: core's own, then those Workflows registers.
 * The server has no read that lists its registry, so these are the names it
 * registers today; each is offered only where the server answers for it (see
 * `useOfferedBaselines`), so one that is not registered, as Workflows' are not
 * where Workflows is off, is never offered.
 */
export const CANDIDATE_BASELINES: readonly ServerBaseline[] = [
  "published",
  "draft",
  "last-viewed",
  "since-submitted",
  "since-approved",
];

/** How a picker names core's baselines; another reads by its name. */
const CHOICE_LABEL: Readonly<Record<string, string>> = {
  [PREVIOUS_BASELINE]: "The version before it",
  published: "Currently published",
  draft: "Current draft",
  "last-viewed": "The version you last looked at",
};

/** A baseline as a picker names it: "Current draft", "Since approved". */
function baselineChoiceLabel(name: ServerBaseline): string {
  return CHOICE_LABEL[name] ?? baselineLabel(name);
}

/** How a sentence names core's baselines; another reads by its name. */
const CHOICE_PHRASE: Readonly<Record<string, string>> = {
  [PREVIOUS_BASELINE]: "the version before it",
  published: "what is published",
  draft: "the current draft",
  "last-viewed": "the version you last looked at",
};

/**
 * What a version is compared with, as a sentence names it: "No changes from
 * the current draft." A version by number reads "version 3".
 */
export function comparedWithPhrase(choice: ServerBaseline | number): string {
  if (typeof choice === "number") return `version ${choice}`;
  return CHOICE_PHRASE[choice] ?? baselineLabel(choice).toLowerCase();
}

/** One choice in a "Compared with" picker. */
export interface ComparisonOption {
  /** A baseline's name, or a version's number as text. */
  value: string;
  label: string;
}

/**
 * The baselines a "Compared with" picker offers, in its order: the version
 * before it first (`previousLabel`, which says whether it is the default),
 * then each baseline the server answered for, in `CANDIDATE_BASELINES` order
 * with any other it answered for after them. A baseline the reader already
 * chose is kept, named as itself, even where the server has nothing for it,
 * so the picker says what the bar compares with rather than another choice.
 */
export function baselineOptions(input: {
  offered: readonly ServerBaseline[];
  chosen?: ServerBaseline | number | undefined;
  previousLabel: string;
}): ComparisonOption[] {
  const offered = new Set(input.offered);
  const names = [
    ...CANDIDATE_BASELINES.filter(name => offered.has(name)),
    ...input.offered.filter(
      name => !CANDIDATE_BASELINES.includes(name) && name !== PREVIOUS_BASELINE
    ),
  ];
  const chosen = input.chosen;
  if (
    typeof chosen === "string" &&
    chosen !== PREVIOUS_BASELINE &&
    !names.includes(chosen)
  ) {
    names.push(chosen);
  }
  return [
    { value: PREVIOUS_BASELINE, label: input.previousLabel },
    ...names.map(name => ({ value: name, label: baselineChoiceLabel(name) })),
  ];
}

/**
 * Why the server refused a baseline, in its words: nothing to compare with
 * (no current draft, nothing published, no earlier visit), or a name it does
 * not know, which it answers with the ones it does. Undefined for any other
 * failure, which is a comparison that did not load.
 */
export function baselineRefusalOf(error: unknown): string | undefined {
  return validationIssues(error).find(issue => issue.path === "baseline")
    ?.message;
}

/** What the server answered for each candidate baseline of one version. */
export interface OfferedBaselines {
  /** The baselines with something to compare `to` with, in picker order. */
  offered: ServerBaseline[];
  /** Each candidate's answer, by name: the comparison itself, once read. */
  answers: Readonly<Record<string, UseQueryResult<VersionDiff, Error>>>;
}

/**
 * Which baselines version `to` can be compared with, asked of the server.
 *
 * There is no read that says which baselines a document has (a draft, what
 * is live, the version this reader last looked at, a Workflows review), so
 * each candidate is asked for the comparison itself: an answer is a
 * baseline offered, and already the comparison a choice of it shows; a
 * refusal (nothing to compare with, or a name the server does not register)
 * is a baseline not offered. A baseline that resolves to `to` itself is
 * refused by the server too, so the published version is not offered
 * "Currently published". The answers are cached by the comparison's own key,
 * and "the version you last looked at" is asked once per visit.
 *
 * A fixed set of reads rather than one per name in a loop, so the hooks run
 * in the same order on every render.
 */
export function useOfferedBaselines(
  scope: VersionScope,
  to: number | null,
  enabled = true,
  /** The visit the caller names; see `useBaselineDiff`. */
  visit?: number
): OfferedBaselines {
  const ask = (baseline: ServerBaseline) => ({
    scope,
    baseline: enabled && to !== null ? baseline : null,
    ...(to !== null ? { to } : {}),
    ...(visit !== undefined ? { visit } : {}),
  });
  const published = useBaselineDiff(ask("published"));
  const draft = useBaselineDiff(ask("draft"));
  const lastViewed = useBaselineDiff(ask("last-viewed"));
  const sinceSubmitted = useBaselineDiff(ask("since-submitted"));
  const sinceApproved = useBaselineDiff(ask("since-approved"));
  const answers: Record<string, UseQueryResult<VersionDiff, Error>> = {
    published,
    draft,
    "last-viewed": lastViewed,
    "since-submitted": sinceSubmitted,
    "since-approved": sinceApproved,
  };
  return {
    offered: CANDIDATE_BASELINES.filter(name => {
      const data = answers[name]?.data;
      // An answer kept on screen from another version's is not this one's.
      return data !== undefined && data.to === to && data.from !== to;
    }),
    answers,
  };
}

/**
 * The pair a comparison page opens on when the address names none: the
 * current draft against what is live, where the language has both, otherwise
 * the newest version against the one before it, or the reason there is no
 * pair.
 *
 * Which version is live is the server's to say (a withdrawn language has
 * none, and a document without Draft and Published has no draft), so where
 * the language holds two versions to compare, the server is asked for what
 * is published against the newest: the current draft is the newest version
 * whenever there is one. Where it answers that there is nothing published to
 * compare with, or that the newest IS what is published, the page compares
 * the newest with the one before it instead (`fallback`). Asked with the
 * newest named, so the server pairs in that version's own language, the one
 * the page lists.
 */
export function openingPair(
  versions: readonly PairableVersion[],
  hasMore: boolean,
  /**
   * The language the address names. Its history lists the shared versions
   * too, and the newest of those is not this language's change: the pair is
   * found among this language's own versions.
   */
  locale?: string
): PairResolution {
  const inLanguage =
    locale === undefined
      ? versions
      : versions.filter(v => (v.locale ?? null) === locale);
  // Nothing of this language loaded yet while more pages remain is not an
  // empty history: its versions may sit beyond the shared ones read so far.
  if (hasMore && !inLanguage.some(v => v.versionNo !== null)) {
    return { kind: "not-loaded" };
  }
  const latest = defaultPair(inLanguage, hasMore);
  // One version of this language among others listed: there is somewhere
  // else to look, so it is not "the only version".
  if (
    latest.kind === "only-version" &&
    versions.filter(v => v.versionNo !== null).length > 1
  ) {
    return { kind: "only-in-locale" };
  }
  if (latest.kind !== "pair") return latest;
  return {
    kind: "baseline",
    baseline: "published",
    to: latest.to,
    fallback: latest,
  };
}
