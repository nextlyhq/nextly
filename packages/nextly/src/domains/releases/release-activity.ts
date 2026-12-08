/**
 * What a person's change to a release records in the activity log.
 *
 * Through the settings seam (`recordSettingsActivity`) rather than a trail of
 * its own: a release is not a collection document, and the activity log's
 * `collection` column is a free string meant for exactly this. The seam owns
 * the rules every such entry follows: who is recorded, that an update which
 * changed nothing records nothing, and field NAMES rather than values.
 *
 * Two ways in:
 * - A release made, scheduled, rescheduled, published now or cancelled, and
 *   a document added to it, taken out of it or set to the other action, is
 *   recorded in the change's own transaction, from the release event the
 *   change records there ({@link recordReleaseChangeIn}): one row per event,
 *   so the release's own history and the log cannot come to disagree about
 *   what happened. The row commits with the change or not at all.
 * - A rename or a deletion is recorded after the write commits
 *   ({@link recordReleaseActivity}), and the caller never lets a failure here
 *   fail the write: the release has already been renamed or deleted, and
 *   reporting that as a failure would invite a retry of something that
 *   happened.
 *
 * @module domains/releases/release-activity
 */
import type { RequestActor } from "../../auth/request-actor";
import {
  recordSettingsActivity,
  recordSettingsActivityIn,
  type SettingsActivityTransaction,
} from "../audit/record-settings-activity";

import type {
  ReleaseContentEventKind,
  ReleaseEventActor,
  ReleaseEventInput,
} from "./release-events";
import { RELEASES_TABLE } from "./release-tables";
import type { ReleasesTxApi } from "./releases-repository";
import { RELEASES_RESOURCE } from "./releases-resource";

/**
 * The activity-log `collection` release entries are filed under: the release
 * permissions' own resource, so the feed asks `read-content-releases` of a
 * reader before showing one.
 */
export const RELEASE_ACTIVITY_COLLECTION = RELEASES_RESOURCE;

/** One rename or deletion, as the release service knows it. */
export interface ReleaseActivityEntry {
  /** `update` for a rename or a new description, `delete` for a deletion. */
  action: "update" | "delete";
  /** The release as it reads after a rename, or as it read before a delete. */
  release: { id: string; title: string; state: string };
  /** For an update: which of the two fields changed. Names, never values. */
  changedFields?: ReadonlyArray<"title" | "description">;
  /** Who did it, or `null` for a caller the trail records nothing of. */
  actor: RequestActor | null;
}

/**
 * Record one rename or deletion. Rejects when the write to the log fails,
 * for the caller to report; see the module docblock.
 */
export async function recordReleaseActivity(
  entry: ReleaseActivityEntry
): Promise<void> {
  await recordSettingsActivity({
    action: entry.action,
    collection: RELEASE_ACTIVITY_COLLECTION,
    entityId: entry.release.id,
    entityTitle: entry.release.title,
    changedFields: entry.changedFields,
    // The state is not a secret and says which release this was: a deleted
    // draft and a deleted cancelled launch read differently later.
    metadata: { state: entry.release.state },
    actor: entry.actor,
  });
}

/**
 * What each release event a person's change records says in the activity
 * log: the row's action and the `operation` it names, or nothing for an
 * event recorded another way. A rename, a new description and a deletion are
 * recorded after their commit (`recordReleaseActivity`); a run started,
 * published or stopped by the drain is the release's run row
 * (`release-run-rows`).
 */
const CHANGE_ROWS: Readonly<
  Partial<
    Record<
      ReleaseContentEventKind,
      { action: "create" } | { action: "update"; operation: string }
    >
  >
> = {
  created: { action: "create" },
  scheduled: { action: "update", operation: "scheduled" },
  rescheduled: { action: "update", operation: "rescheduled" },
  publishNow: { action: "update", operation: "publish-now" },
  cancelled: { action: "update", operation: "cancelled" },
  documentAdded: { action: "update", operation: "member-added" },
  documentRemoved: { action: "update", operation: "member-removed" },
  documentActionChanged: {
    action: "update",
    operation: "member-action-changed",
  },
};

/** Who a release event's row names: a person, a key, or no one. */
function requestActorOf(actor: ReleaseEventActor): RequestActor | null {
  switch (actor.kind) {
    case "person":
      return { type: "user", id: actor.userId };
    case "apiKey":
      return { type: "apiKey", id: actor.keyId };
    case "system":
      return null;
  }
}

/** The transaction a release's change runs in, as its row needs it. */
export type ReleaseChangeTransaction = SettingsActivityTransaction &
  Pick<ReleasesTxApi, "select">;

/**
 * Record, in `tx`, the activity row of the release event `event` about
 * release `releaseId`, written in the same transaction just before. The row
 * names the release by its id and its title as the transaction now reads it,
 * the state it is in, and for a change to one of its documents that
 * document, as the event names it: its collection or Single, its id, its
 * language and the action it is set to, never anything it holds.
 *
 * Nothing for an event the system recorded (the drain, or trusted code that
 * names no one), or one recorded another way ({@link CHANGE_ROWS}). A row the
 * log refuses fails the change, unless the log is behind the code
 * (`recordSettingsActivityIn`).
 */
export async function recordReleaseChangeIn(
  tx: ReleaseChangeTransaction,
  releaseId: string,
  event: ReleaseEventInput
): Promise<void> {
  const row = CHANGE_ROWS[event.kind];
  const actor = requestActorOf(event.actor);
  if (row === undefined || actor === null) return;
  const [release] = await tx.select<{ title: string; state: string }>(
    RELEASES_TABLE,
    {
      columns: ["title", "state"],
      where: { and: [{ column: "id", op: "=", value: releaseId }] },
    }
  );
  if (release === undefined) return;
  await recordSettingsActivityIn(tx, {
    action: row.action,
    collection: RELEASE_ACTIVITY_COLLECTION,
    entityId: releaseId,
    entityTitle: release.title,
    metadata: {
      state: release.state,
      ...("operation" in row ? { operation: row.operation } : {}),
      ...memberOf(event),
    },
    actor,
  });
}

/** What a member's row keeps of the document an event names: who it is, never what it holds. */
const MEMBER_KEYS = [
  "scopeKind",
  "scopeSlug",
  "entryId",
  "locale",
  "action",
  "from",
] as const;

/**
 * The document a membership event names (`documentEventPayload`), by the
 * keys {@link MEMBER_KEYS} lists and no other, so a key the event's payload
 * gains later reaches no row unreviewed; nothing for an event about none.
 */
function memberOf(event: ReleaseEventInput): {
  member?: Record<string, unknown>;
} {
  const payload = event.payload;
  if (
    payload === undefined ||
    payload === null ||
    typeof payload.entryId !== "string"
  ) {
    return {};
  }
  const member: Record<string, unknown> = {};
  for (const key of MEMBER_KEYS) {
    if (key in payload) member[key] = payload[key];
  }
  return { member };
}
