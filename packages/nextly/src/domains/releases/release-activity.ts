/**
 * Where a person's change to a release is filed in the activity log.
 *
 * Through the settings seam (`recordSettingsActivity`) rather than a trail of
 * its own: a release is not a collection document, and the activity log's
 * `collection` column is a free string meant for exactly this. The seam owns
 * the rules every such entry follows: who is recorded, that an update which
 * changed nothing records nothing, and field NAMES rather than values.
 *
 * Every change a person makes to a release (made, renamed, given a new
 * description, scheduled, rescheduled, published now, cancelled, deleted, and
 * a document added to it, taken out of it or set to the other action) is
 * recorded in the change's own transaction, beside the release event the
 * change records there (`recordReleaseChangeIn` and `writeReleaseRowIn`, in
 * the repository that writes the change), so the release's own history and
 * the log cannot come to disagree about what happened. The row commits with
 * the change or not at all.
 *
 * @module domains/releases/release-activity
 */
import { RELEASES_RESOURCE } from "./releases-resource";

/**
 * The activity-log `collection` release entries are filed under: the release
 * permissions' own resource, so the feed asks `read-content-releases` of a
 * reader before showing one.
 */
export const RELEASE_ACTIVITY_COLLECTION = RELEASES_RESOURCE;
