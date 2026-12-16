/**
 * What the usage data notice says for each site notice version.
 *
 * The server answers only a version number: the admin cannot read the usage
 * catalog (nothing from the telemetry package reaches an admin chunk), so the
 * words live here, one entry for each version the catalog records. A version
 * with no words draws no notice, and `__tests__/notice-words.test.ts` fails
 * when the catalog records a version that has none.
 *
 * @module components/features/usage-data/notice-words
 */

/** A notice version's title and its one paragraph. */
export interface UsageNoticeWords {
  readonly title: string;
  readonly body: string;
}

export const USAGE_NOTICE_WORDS: Readonly<
  Record<number, UsageNoticeWords | undefined>
> = {
  // The release that starts sending a site's usage data.
  1: {
    title: "This site now shares anonymous usage data",
    body: "From this release, the site sends Nextly a small daily summary (its version, database type, plugins and rough counts of collections and published documents) and three one-time milestones. Never your content, users or emails.",
  },
};
