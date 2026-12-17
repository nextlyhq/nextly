/**
 * A takeover, as the document's history records it.
 *
 * Taking a document over is the one thing the lock does that an editor later
 * asks about ("who took this from me"), so it is the one thing it records. A
 * claim, a renewal, a request for access, a release and a lapse displace
 * nobody and record nothing, which keeps the history about the document
 * rather than about who had it open.
 *
 * The event names the displaced holder by id only. The lock row also keeps a
 * label for them, but that label may be an email address, and a name copied
 * into an event outlives the erasure of a deleted account, which clears only
 * the event's own actor name. The holder is named when history is read
 * (`named-takeovers.ts` in the record of content events).
 *
 * The same transaction gives the displaced holder a For-you item
 * (`takeover-notice`), so the item stands only if the takeover does.
 *
 * @module domains/document-lock/takeover-event
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { documentSubjectId } from "../../services/lib/document-notices";
import { uuidV7 } from "../../utils/uuid-v7";
import {
  contentEventKind,
  registerContentEventKind,
} from "../content-events/kinds";
import { TAKEOVER_CONTENT_EVENT_KIND } from "../content-events/named-takeovers";
import { recordWriteEvent } from "../content-events/write-event";
import type { NoticesService } from "../notices/notices-service";

import type { DocumentLockClaimant } from "./document-lock-repository";
import {
  DOCUMENT_TAKEOVER_NOTICE,
  takeoverNoticeActor,
} from "./takeover-notice";
import type { DocumentRef } from "./types";

/** Register the takeover kind, when it is not registered already. */
function ensureTakeoverContentEventKind(): void {
  if (!contentEventKind(TAKEOVER_CONTENT_EVENT_KIND.name)) {
    registerContentEventKind(TAKEOVER_CONTENT_EVENT_KIND);
  }
}

/**
 * Record that `claimant` took `ref` over from `fromId`, on `tx`, the
 * transaction that replaced the claim. A failure here fails that
 * transaction, so the takeover never stands without its event.
 *
 * `notices`, where the takeover can be told (`takeoverNotices`, asked before
 * the transaction opened), gives `fromId` a For-you item on the same
 * transaction.
 */
export async function recordTakeoverEvent(
  tx: TransactionContext,
  adapter: Pick<DrizzleAdapter, "getCapabilities">,
  ref: DocumentRef,
  claimant: DocumentLockClaimant,
  fromId: string,
  notices: NoticesService | null
): Promise<void> {
  ensureTakeoverContentEventKind();
  await recordWriteEvent(
    tx,
    { adapter },
    {
      // The lock's entry id is the document's own id, for a Single as for an
      // entry, which is the id the document's history is kept under.
      subject: { kind: ref.scopeKind, slug: ref.slug, id: ref.entryId },
      kind: TAKEOVER_CONTENT_EVENT_KIND,
      actor: claimant.actor,
      personName: claimant.personName ?? null,
      payload: { fromId },
    }
  );
  if (notices !== null) {
    await tellDisplacedHolder(tx, notices, ref, claimant, fromId);
  }
}

/**
 * Give the person who lost the document a For-you item, when their account
 * still exists: an item is a person's, and one written for an account that is
 * gone would fail the takeover with it. Each takeover is its own item.
 */
async function tellDisplacedHolder(
  tx: TransactionContext,
  notices: NoticesService,
  ref: DocumentRef,
  claimant: DocumentLockClaimant,
  fromId: string
): Promise<void> {
  const holder = await tx.select<{ id: string }>("users", {
    columns: ["id"],
    where: { and: [{ column: "id", op: "=", value: fromId }] },
    limit: 1,
  });
  if (holder.length === 0) return;
  await notices.record(
    {
      kind: DOCUMENT_TAKEOVER_NOTICE,
      userId: fromId,
      subjectId: documentSubjectId({
        scopeKind: ref.scopeKind,
        scopeSlug: ref.slug,
        entryId: ref.entryId,
      }),
      occurrence: uuidV7(),
      data: takeoverNoticeActor(claimant.actor),
      // Whom the takeover counts as: a person's own, or for a key its
      // maker's. Nobody is told of their own act.
      actor: claimant.ownerId,
    },
    tx
  );
}
