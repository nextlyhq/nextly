/**
 * The notice a release's owner is given when it stops.
 *
 * Written by the one transition into `blocked`
 * (`ReleasesRepository.blockReleases`), in its transaction, so whichever path
 * stops a release (the drain, or a hard problem found before the moment) its
 * owner is told, and none can stop one without telling them. Once per
 * occurrence: the occurrence is the revision the release moved to `blocked`
 * at, so one stop seen twice gives one notice and a release stopped again
 * after it was rescheduled gives another.
 *
 * Registered by the releases feature's registration (`register-releases`).
 *
 * @module domains/releases/release-stopped-notice
 */
import { z } from "zod";

import { defineNoticeKind } from "../notices/notice-kinds";

import {
  mayReadReleaseNotices,
  releaseNoticeLinks,
  releasesNoLongerNeedingAttention,
} from "./release-notice-links";

/** What the notice keeps of its release, so it reads after a deletion. */
const stoppedData = z.object({
  title: z.string(),
  /** The instant the release was scheduled for, as an ISO string. */
  scheduledAt: z.string().nullable(),
  /**
   * The zone it was scheduled in, named, or `null` where none was given: what
   * its email writes the instant in. Absent from a notice stored before it was
   * kept, which is read as no zone.
   */
  timezone: z.string().nullable().optional(),
});

export type ReleaseStoppedNoticeData = z.infer<typeof stoppedData>;

export const RELEASE_STOPPED_NOTICE =
  defineNoticeKind<ReleaseStoppedNoticeData>({
    key: "releases.stopped",
    // A site problem: an alert, open until the release is sorted, and
    // critical, so the Inbox button is marked while it is open.
    intent: "operational",
    critical: true,
    // In the app and by email, at once: a critical alert does not wait.
    channels: { inApp: true, email: true, emailTiming: "immediate" },
    label: "Release stopped",
    subjectType: "release",
    data: stoppedData,
    // The cause is not recorded, and a release is also stopped when it shares
    // documents with a due release that has a problem, so the text names both
    // causes rather than telling every owner to look for a fault of their own.
    render: (data, { subjectGone }) => ({
      title: `“${data.title}” stopped`,
      body: subjectGone
        ? "The release has since been deleted."
        : "It stopped because one of its documents has a problem, or because it shares documents with a release that has one. Open it to see what needs attention, then schedule it again.",
    }),
    // The releases that still exist, each with its page in the admin, and
    // only for a person who may still read releases: as every release notice.
    link: releaseNoticeLinks,
    visible: mayReadReleaseNotices,
    // Fixed once the release has left Needs attention for this reason.
    resolve: ids => releasesNoLongerNeedingAttention(ids, "stopped"),
  });
