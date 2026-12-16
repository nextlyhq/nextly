"use client";

/**
 * Says, above the document itself, that this is going to change on its own.
 *
 * The document is editable and looks entirely ordinary, which is exactly the
 * problem: nothing else on the screen distinguishes a post from a post that
 * goes live on Friday whether anyone touches it again or not.
 *
 * ## Why it states the CONSEQUENCE rather than naming the release
 *
 * Sanity locks the documents in a scheduled release, so "are my edits
 * included?" is unanswerable there by construction — there is nothing to edit.
 * Nextly leaves them editable, deliberately, which means the question is live
 * every time somebody opens one and the document is the only place it can be
 * answered. A banner that named the release without answering it would be
 * strictly worse than the lock: the same information, none of the safety.
 *
 * The answer is YES, and it is a property of the engine rather than a choice
 * made here: a release member POINTS AT its document rather than carrying a
 * copy, and materialisation promotes whatever the working draft holds at the
 * instant. So an edit saved now ships.
 *
 * ## Why several releases are listed rather than summarised
 *
 * A document belonging to more than one release is the ordinary case — "publish
 * on the 1st, take down on the 20th" — so the rows are ordered by instant, the
 * order the changes will actually happen in. Reading the last row gives the
 * final state, which is what the engine's own ordering concludes; restating
 * that conclusion here would be a second implementation of it.
 *
 * @module components/features/releases/ScheduledReleaseBanner
 */

import type { JSX } from "react";

import { CalendarClock } from "@admin/components/icons";
import { Badge } from "@admin/components/ui";
import { Link } from "@admin/components/ui/link";
import { buildRoute, ROUTES } from "@admin/constants/routes";
import { useReleasesContaining } from "@admin/hooks/queries/useReleases";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import type { Release, ReleaseDocumentRef } from "@admin/types/releases";

import {
  DocumentReleaseControls,
  releaseWhen,
  useDocumentReleaseActions,
  winnerSentence,
} from "./DocumentReleaseLines";
import { ScheduledWorkDocumentStrip } from "./ScheduledWorkWarnings";
import { useMinuteClock } from "./useMinuteClock";

/** What a membership will do, said as the consequence rather than the verb. */
const ACTION_SENTENCE: Record<string, string> = {
  publish: "goes live",
  unpublish: "comes down",
};

/** The release's own page, linked by its name. */
function ReleaseLink({ release }: { release: Release }) {
  return (
    <Link
      href={buildRoute(ROUTES.RELEASES_DETAIL, { id: release.id })}
      className="underline"
    >
      {release.title}
    </Link>
  );
}

function ReleaseLine({
  release,
  now,
  actions,
}: {
  release: Release;
  now: number;
  actions: ReturnType<typeof useDocumentReleaseActions>["actions"];
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-foreground">
      <span className="min-w-0">
        <ReleaseSentence release={release} now={now} />
      </span>
      <DocumentReleaseControls release={release} actions={actions} />
    </li>
  );
}

function ReleaseSentence({ release, now }: { release: Release; now: number }) {
  // A release that STOPPED still holds this document, and reads completely
  // differently: nothing is coming, and somebody has to act. Reported here
  // rather than by dropping the row, because a row disappearing is exactly what
  // an editor reads as "resolved".
  if (release.state === "blocked") {
    return (
      <>
        <ReleaseLink release={release} /> was going to change this document and
        has <strong className="font-medium">stopped</strong>. It will not run
        until somebody fixes it.
      </>
    );
  }
  return <ScheduledSentence release={release} now={now} />;
}

function ScheduledSentence({
  release,
  now,
}: {
  release: Release;
  now: number;
}) {
  // On the reader's clock, with the zone it was scheduled in beside it.
  const at = releaseWhen(release, now);
  // An action the admin does not recognise is NAMED as unknown rather than
  // guessed at. Defaulting to "goes live" would state the opposite of the truth
  // for an unpublish the engine gained after this shipped.
  const consequence = release.memberAction
    ? ACTION_SENTENCE[release.memberAction]
    : undefined;

  return (
    <>
      {consequence ? (
        <>
          This document <strong className="font-medium">{consequence}</strong>
        </>
      ) : (
        <>This document changes</>
      )}
      {at ? ` ${at}` : " when this release takes effect"}
      {/* A single-document release is this document's own schedule, so it is
          said as one rather than as a release it was put into. */}
      {release.kind === "single" ? (
        <>
          {" "}
          on its own, as <ReleaseLink release={release} />
        </>
      ) : (
        <>
          , with <ReleaseLink release={release} />
        </>
      )}
      .
    </>
  );
}

/**
 * The promise about saved edits, matched to what will actually happen.
 *
 * Stated once for the whole banner, so it has to be true of every row. Saying
 * "the release publishes this document" above a row reading "comes down" is not
 * merely imprecise — it is the opposite lifecycle effect, and an editor reading
 * it would believe their work is about to go live when it is about to be
 * withdrawn.
 *
 * `onDefaultLocale` qualifies it further. A release member is whole-document
 * and materialisation performs the locale-less write, so a draft translation
 * saved on a non-default locale need not become public with the release. The
 * banner says what it knows rather than repeating a promise that does not hold
 * on that screen.
 */
function savedEditsSentence(
  releases: Release[],
  onDefaultLocale: boolean
): string {
  // Only the releases still going to happen decide this sentence. A stopped one
  // makes no promise about saved edits either way, and letting it vote would
  // have a blocked publish claim that changes are included when nothing is
  // going to ship them.
  const pending = releases.filter(r => r.state === "scheduled");
  if (pending.length === 0) {
    return "Nothing is scheduled to happen to this document until somebody fixes the release above.";
  }
  const publishes = pending.some(r => r.memberAction === "publish");
  const withdraws = pending.some(r => r.memberAction === "unpublish");

  if (!onDefaultLocale) {
    return publishes
      ? "You are editing a translation. The release publishes this document as a whole, so changes to this translation are not what it ships."
      : "You are editing a translation. The release acts on this document as a whole.";
  }
  if (publishes && withdraws) {
    return "Changes you save now are included in whichever of these publishes it — the release ships this document as it stands at that moment.";
  }
  if (publishes) {
    return "Changes you save now are included — the release publishes this document as it stands at that moment.";
  }
  if (withdraws) {
    return "This document is being taken down rather than published, so saving changes now will not put them live.";
  }
  // No row said which way it goes, so neither does this.
  return "What this release does to this document is not something the admin can name here.";
}

export interface ScheduledReleaseBannerProps {
  document: ReleaseDocumentRef | undefined;
  /**
   * Whether the editor is on the document's default locale.
   *
   * The promise about saved edits does not hold on a translation view, and a
   * banner that repeats it there tells a translator their work ships when it
   * may not.
   */
  onDefaultLocale: boolean;
}

/**
 * The document's scheduled banner, with the warning that scheduled work is
 * not running in its own strip above it while it is late or not running.
 * The banner itself stays as it is: the strip is a second fact about the
 * document, not a change to the first.
 */
export function ScheduledReleaseBanner(
  props: ScheduledReleaseBannerProps
): JSX.Element {
  // The list endpoint is gated, so a reader who may not read releases must
  // not issue a request whose only outcome is a 403 under every document they
  // open. Asked of the admin's one releases capability: creating or
  // publishing a release implies reading them, as the server decides it.
  const canRead = useCurrentUserPermissions().capabilities.canViewReleases;
  const { data } = useReleasesContaining(props.document, canRead);
  return (
    <>
      {/* Only a release still to run is held up: a stopped one says so
          itself, below. A reader who may not read releases is told by the
          strip's own read, which names the document. */}
      <ScheduledWorkDocumentStrip
        document={props.document}
        scheduledHere={(data?.items ?? []).some(
          release => release.state === "scheduled"
        )}
      />
      <ScheduledReleaseLines {...props} canRead={canRead} />
    </>
  );
}

function ScheduledReleaseLines({
  document,
  onDefaultLocale,
  canRead,
}: ScheduledReleaseBannerProps & { canRead: boolean }): JSX.Element | null {
  const { data, isError } = useReleasesContaining(document, canRead);
  // Moved on only while there is a release to show a time for: with none the
  // banner draws nothing, and must not draw the screen again every minute.
  const now = useMinuteClock((data?.items.length ?? 0) > 0);
  const { actions, dialogs } = useDocumentReleaseActions();

  // A LOOKUP THAT FAILED IS NOT AN EMPTY SCHEDULE, and collapsing the two hides
  // a pending automatic change at exactly the moment the admin cannot confirm
  // there isn't one. React Query captures the error rather than throwing it to
  // the page's boundary, so nothing else on this screen would say so either.
  if (isError) {
    return (
      <div
        role="status"
        className="flex flex-wrap items-center gap-3 border-b border-border bg-muted px-6 py-3"
      >
        <CalendarClock
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
        <p className="text-sm text-muted-foreground">
          Whether this document is in a scheduled release could not be checked.
          If it is, saving changes here may affect what goes live.
        </p>
      </div>
    );
  }

  const releases = data?.items ?? [];
  // Nothing scheduled is the overwhelmingly common case, and it deserves no
  // chrome at all: a bar saying "not in any release" on every document would
  // be noise on the screens where this matters least.
  if (releases.length === 0) return null;

  return (
    // `status`, not `alert`: this is a standing fact about the document rather
    // than something going wrong, and it is present on every visit — an
    // assertive live region would interrupt a screen-reader user each time.
    <div
      role="status"
      className="flex flex-wrap items-start gap-3 border-b border-border bg-primary/5 px-6 py-3"
    >
      <CalendarClock
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-center gap-2">
          {/* The badge names the WORST state present: a stopped release is the
              one that needs somebody, and burying it behind a count of
              scheduled ones is how it gets missed. */}
          {releases.some(release => release.state === "blocked") ? (
            <Badge variant="destructive">Stopped</Badge>
          ) : (
            <Badge variant="warning">
              {releases.length === 1
                ? "Scheduled"
                : `${releases.length} scheduled`}
            </Badge>
          )}
        </div>
        <ul className="flex flex-col gap-1">
          {releases.map(release => (
            <ReleaseLine
              key={release.id}
              release={release}
              now={now}
              actions={actions}
            />
          ))}
        </ul>
        {/* Derived from the rows' own order, not sorted again here. */}
        {winnerSentence(releases, now) ? (
          <p className="mt-1.5 text-sm text-foreground">
            {winnerSentence(releases, now)}
          </p>
        ) : null}
        {/* The sentence the whole banner exists for. Stated once, below the
            rows, and derived from them so it cannot contradict one. */}
        <p className="mt-1.5 text-sm text-muted-foreground">
          {savedEditsSentence(releases, onDefaultLocale)}
        </p>
      </div>
      {dialogs}
    </div>
  );
}
