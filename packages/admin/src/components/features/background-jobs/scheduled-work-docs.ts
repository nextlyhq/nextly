/**
 * Where setting up a runner, and the two levels of scheduled work, are
 * explained: the setup guide every scheduled-work warning offers, and the
 * System health card's "How to fix" for scheduled work.
 *
 * A module of its own that imports nothing. The warnings are drawn by the
 * entry and single editors, Releases, the scheduling dialogs, Background jobs
 * and a notification's fix; read from the System health card's model, the
 * address brought that model, and the held-site sentences it imports, into
 * each of those screens' own code.
 *
 * @module components/features/background-jobs/scheduled-work-docs
 */

/** Where setting up a runner, and the two levels, are explained. */
export const SCHEDULED_WORK_DOCS =
  "https://nextlyhq.com/docs/jobs#when-scheduled-work-stops";
