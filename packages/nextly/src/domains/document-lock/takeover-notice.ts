/**
 * "Someone took over your edit": the For-you item the person who lost a
 * document gets when someone takes it over.
 *
 * The banner tells whoever still has the document open; this tells the person
 * whose edit it was, wherever they are, in their Inbox. In the app only: no
 * email job sends it yet.
 *
 * The item keeps who took it over and nothing of the document beyond its
 * subject id. The document is named when the item is shown, by its title as
 * the reader may read it then ({@link readableHeadings}): a person who may no
 * longer read the document is told nothing that names it, and a document
 * deleted since is said to be gone. Recorded by the takeover itself, in the
 * transaction that replaced the claim (`takeover-event`).
 *
 * @module domains/document-lock/takeover-notice
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import { runDetachedFromRequest } from "../../auth/caller-scope";
import type { RequestActor } from "../../auth/request-actor";
import { container } from "../../di/container";
import {
  bootedHeadingRegistries,
  headingKey,
  readableHeadings,
  type DocumentRef as HeadingRef,
} from "../../services/dashboard/readable-headings";
import {
  actorNames,
  DOCUMENT_GONE,
  documentNoticeLinks,
  documentOf,
  liveSingleId,
  noticeReader,
  withActorNamed,
} from "../../services/lib/document-notices";
import { defineNoticeKind, type NoticeToJudge } from "../notices/notice-kinds";

/** What a takeover item keeps: who took the document over. */
const takeoverNoticeData = z.object({
  /** Who took it over, by name, where the item names them without an account ("An API key"). */
  actor: z.string().nullable(),
  /** The account of a person who took it over, named when the item is shown. */
  actorUserId: z.string().optional(),
  /**
   * The document's title as the reader may read it, filled in when the item is
   * shown to them; never stored, so no title outlives what they may read.
   */
  document: z.string().optional(),
});

export type TakeoverNoticeData = z.infer<typeof takeoverNoticeData>;

/** Who took a document over, as the item keeps them: a person by account, a key as a key. */
export function takeoverNoticeActor(actor: RequestActor): TakeoverNoticeData {
  if (actor.type === "user" && actor.id !== undefined) {
    return { actor: null, actorUserId: actor.id };
  }
  return { actor: actor.type === "apiKey" ? "An API key" : null };
}

/** The document each item names, as the heading read keys it; none for a subject that names none. */
function headingRefOf(subjectId: string): HeadingRef | null {
  const document = documentOf(subjectId);
  if (document === null) return null;
  return {
    kind: document.kind,
    slug: document.slug,
    entryId: document.entryId,
  };
}

/**
 * `named` without the Singles whose document is gone: asked without creating
 * it ({@link liveSingleId}), since reading a Single's heading would make its
 * document again, and showing an item must never write content. A Single
 * named here is one whose document still has the id the item names.
 */
async function withoutGoneSingles<T extends { ref: HeadingRef }>(
  named: readonly T[]
): Promise<T[]> {
  const live = new Map<string, string | null>();
  for (const { ref } of named) {
    if (ref.kind === "single" && !live.has(ref.slug)) {
      live.set(ref.slug, await liveSingleId(ref.slug));
    }
  }
  return named.filter(
    ({ ref }) => ref.kind !== "single" || live.get(ref.slug) === ref.entryId
  );
}

/**
 * The items among `notices` whose document `userId` may read now, each with
 * the document's title as they read it and the person who took it over named
 * as their account is now. None for an account that is gone or deactivated.
 * Detached from any request: the question is the reader's, whoever's request
 * shows the item.
 */
async function readableTakeovers(
  userId: string,
  notices: readonly NoticeToJudge<TakeoverNoticeData>[]
): Promise<Map<string, TakeoverNoticeData>> {
  const user = await noticeReader(userId);
  if (user === null) return new Map();
  const named = await withoutGoneSingles(
    notices.flatMap(notice => {
      const ref = headingRefOf(notice.subjectId);
      return ref === null ? [] : [{ notice, ref }];
    })
  );
  const headings = await runDetachedFromRequest(() =>
    readableHeadings(
      named.map(each => each.ref),
      { user },
      bootedHeadingRegistries()
    )
  );
  const readable = named.flatMap(({ notice, ref }) => {
    const heading = headings.get(headingKey(ref));
    return heading === undefined ? [] : [{ notice, title: heading.title }];
  });
  const names = await actorNames(
    container.get<DrizzleAdapter>("adapter"),
    readable.map(each => each.notice.data.actorUserId)
  );
  return new Map(
    readable.map(({ notice, title }) => [
      notice.id,
      withActorNamed({ ...notice.data, document: title }, names),
    ])
  );
}

export const DOCUMENT_TAKEOVER_NOTICE = defineNoticeKind<TakeoverNoticeData>({
  key: "document-lock.taken-over",
  // What someone did that involves the reader: listed in For you.
  intent: "activity",
  label: "Someone took over your edit",
  subjectType: "document",
  // In the app only: no email job sends this kind yet, so a person's
  // settings say it can't be emailed rather than offer a switch that does
  // nothing. The job that emails it turns email back on here.
  channels: { inApp: true, email: "never" },
  data: takeoverNoticeData,
  render: data => ({
    title: `${data.actor ?? "Someone"} took over your edit of ${data.document ?? "a document"}`,
  }),
  link: documentNoticeLinks,
  readable: readableTakeovers,
  goneText: DOCUMENT_GONE,
});
