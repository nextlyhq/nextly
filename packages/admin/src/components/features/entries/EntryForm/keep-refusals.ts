/**
 * What a Save that keeps changes from the last visit says when it stores
 * nothing, and whether those changes stay on offer.
 *
 * A Save keeps them only while the recovery point is still what was offered
 * (see `useKeepOfferedChanges`). When it is not, the point is never closed or
 * put off on the author's behalf: the offer is drawn again from what the
 * server holds now, and the author decides with it in front of them. Closing
 * it there hid the newest copy of their work for the rest of the session.
 *
 * @module components/features/entries/EntryForm/keep-refusals
 */
import type { RestoreOutcome } from "@admin/hooks/useAutosaveRecovery";

import type { DocumentActionOutcome } from "./useDocumentActionBindings";

/** A Save run again, as the refusal's Retry runs it. */
type RetrySave = () => Promise<DocumentActionOutcome>;

/** Why a Save could not keep the changes on offer, and its Retry if any. */
export interface KeepRefusal {
  message: string;
  retry?: RetrySave;
  /**
   * The changes are on offer again, drawn from what the server holds now:
   * the offer itself says why nothing was saved (see `reofferedNotice`), so
   * the save state reports no failure over it.
   */
  reoffered?: true;
}

/** What a refusal that leaves nothing on offer says, in the save chip. */
const NOTHING_ON_OFFER: Record<"gone" | "unchecked", string> = {
  gone: "Nothing was saved: your earlier changes are no longer waiting here. They were saved, discarded or replaced in another tab or window.",
  unchecked:
    "Couldn't check your earlier changes, so nothing was saved. Try again.",
};

/**
 * The refusal a restore that wrote nothing leaves: `changed`, on offer again;
 * `gone`, nothing left to offer; `unchecked`, the offer kept as it was, with
 * `retry` to try it again.
 */
export function keepRefusalOf(
  outcome: Exclude<RestoreOutcome, "restored">,
  retry: RetrySave
): KeepRefusal {
  if (outcome === "changed") {
    // The offer drawn again says why, from the answer it is drawn from;
    // this is what the Save's own outcome says, to a caller of `run`.
    return {
      message:
        "Nothing was saved: your earlier changes changed after they were offered, and are offered again.",
      reoffered: true,
    };
  }
  if (outcome === "unchecked") {
    return { message: NOTHING_ON_OFFER.unchecked, retry };
  }
  return { message: NOTHING_ON_OFFER.gone };
}

/**
 * The offer's first line once a Save found the point changed: why nothing was
 * saved. Drawn again from an older version (the page was saved since), its
 * warning follows and says what keeping them replaces; otherwise the point
 * itself was rewritten since, with newer work, and this is that copy.
 */
export function reofferedNotice(olderVersion: boolean): string {
  return olderVersion
    ? "Nothing was saved: this page was saved again after these changes were made."
    : "Nothing was saved: these changes were updated after they were offered. This is the newest copy.";
}
