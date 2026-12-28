/**
 * Whether what a read shows of an entry is what its next save would build on.
 *
 * A change of a published entry is kept beside it as a draft, and the next save builds on that
 * draft. The entry's version (`_rev`) counts the draft's saves, so while one is waiting it belongs
 * to the draft's words. A read here gives a version only with the words it belongs to: it leaves
 * it out where a draft is waiting and not shown, and says so.
 *
 * Asked once the entries are read, never before: a draft saved in between then costs a version
 * and never lends one to words that don't have it.
 *
 * @module operations/core/content/waiting-drafts
 * @experimental
 */
import { getService } from "../../../di/service-access";
import { draftSplitOf } from "../../../domains/schema/describe/describe-source";
import { SHARED_DRAFT_SLOT } from "../../../domains/versions/part-drafts";
import { workingDraftLocale } from "../../../domains/versions/working-draft-locale";
import type { SourceEntity } from "../../../runtime/routing/declared-fields";

import type { ContentItem } from "./input";

/** The key an entry's own words stand under: its version, which a save is made with. */
const REVISION = "_rev";
/** Set by a read that shows the draft. */
const SHOWS_DRAFT = "_isWorkingDraft";

/** What `_draft` says of an entry: its draft is shown, or waits unshown, or there is none. */
type DraftState = "shown" | "waiting" | "none";

const NO_REVISION =
  "No revision (_rev) is given, because it would be the draft's.";

const NOTES = {
  shown:
    "These are the words of the waiting draft. Visitors don't see them until it is published.",
  none: "No later changes are waiting. This is the entry as it is saved, and the next change is made on it.",
  waiting: `A draft with later changes is waiting, and it is not shown here. ${NO_REVISION} Read it with draft (--draft) to see the changes and get the revision.`,
  withheld: `A draft with later changes is waiting, and you may not see it, so it is not shown here. ${NO_REVISION}`,
} as const;

/** What a list says once where some of its entries have a draft waiting. */
export const LISTED_WITHOUT_DRAFTS = `An entry marked "_draft": "waiting" has a draft with later changes, which a list doesn't show. ${NO_REVISION} Get that entry with draft (--draft) to see the changes and get the revision.`;

/**
 * Which entries of `source`, by ID, have a draft waiting that a save in `locale` would build on:
 * the language's own, or the one of the part every language shares.
 */
async function waitingAmong(
  source: SourceEntity,
  ids: readonly string[],
  locale: string | undefined
): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  const held = await getService("versionsService").pendingChangeLocales(
    source.kind,
    source.slug,
    ids
  );
  if (held.size === 0) return new Set();
  // One left from when drafts were kept is no save's to build on: the next save is live.
  const split = await draftSplitOf(source);
  if (split?.eligible !== true) return new Set();
  const slot = workingDraftLocale({
    documentLocalized: split.localized,
    requestLocale: locale ?? null,
    defaultLocale: getService("config").localization?.defaultLocale ?? null,
  });
  return new Set(
    [...held].flatMap(([id, slots]) =>
      slots.has(slot) || slots.has(SHARED_DRAFT_SLOT) ? [id] : []
    )
  );
}

/** `item` without what the read services say of a draft, which `_draft` says here. */
function unmarked(item: ContentItem): ContentItem {
  const { [SHOWS_DRAFT]: _shown, ...rest } = item;
  return rest;
}

/** `item` without the version that belongs to a draft it doesn't show. */
function withoutRevision(item: ContentItem): ContentItem {
  const { [REVISION]: _revision, ...rest } = item;
  return rest;
}

/**
 * How `show` picks what a run asked to see of an entry; what is said of a draft is added to it,
 * whatever fields were picked, since it is about all of them.
 */
type Show = (items: readonly ContentItem[]) => Promise<ContentItem[]>;

/** The entries of a page as `show` shows them, each with a draft waiting marked. */
export async function listedEntries(
  source: SourceEntity,
  read: readonly ContentItem[],
  locale: string | undefined,
  show: Show
): Promise<ContentItem[]> {
  const waiting = await waitingAmong(
    source,
    read.flatMap(({ id }) => (typeof id === "string" ? [id] : [])),
    locale
  );
  const shown = await show(
    read.map(item =>
      waiting.has(String(item.id)) ? withoutRevision(item) : item
    )
  );
  return shown.map((item, at) =>
    waiting.has(String(read[at].id)) ? { ...item, _draft: "waiting" } : item
  );
}

/**
 * One entry, or a Single, as `show` shows it, with what is to be said of its draft: always where
 * the draft was asked for, and otherwise only where one is waiting.
 */
export async function gottenEntry(
  source: SourceEntity,
  read: ContentItem,
  asked: { readonly locale?: string; readonly draft?: boolean },
  show: Show
): Promise<ContentItem> {
  const marked = async (
    item: ContentItem,
    state: DraftState,
    note: string
  ): Promise<ContentItem> => {
    const [shown] = await show([unmarked(item)]);
    return { ...shown, _draft: state, _note: note };
  };
  if (read[SHOWS_DRAFT] === true) return marked(read, "shown", NOTES.shown);
  const id = typeof read.id === "string" ? [read.id] : [];
  const waits = (await waitingAmong(source, id, asked.locale)).size > 0;
  if (waits) {
    return marked(
      withoutRevision(read),
      "waiting",
      asked.draft === true ? NOTES.withheld : NOTES.waiting
    );
  }
  if (asked.draft === true) return marked(read, "none", NOTES.none);
  const [shown] = await show([read]);
  return shown;
}
