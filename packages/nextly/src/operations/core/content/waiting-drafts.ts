/**
 * Whether what a read shows of an entry is what its next save would build on.
 *
 * A change of a published entry is kept beside it as a draft, and the next save builds on that
 * draft. The entry's version (`_rev`) is what that save is made with, so while a draft is waiting it
 * goes with the draft's words. A read here leaves the version out where a draft is waiting that it
 * could show and doesn't, and says so.
 *
 * Only somebody who could be shown the draft is told of it. Whether one could is the answer of the
 * read by ID itself, asked for the draft as the same person, and asked only where one is waiting.
 * Everybody else gets the answer they get where none is.
 *
 * Asked once the entries are read, never before: a draft saved in between then costs a version
 * and never lends one to words that don't have it.
 *
 * @module operations/core/content/waiting-drafts
 * @experimental
 */
import { getService } from "../../../di/service-access";
import { inBoundedBatches } from "../../../domains/i18n/services/translation-worklist-service";
import { draftSplitOf } from "../../../domains/schema/describe/describe-source";
import { SHARED_DRAFT_SLOT } from "../../../domains/versions/part-drafts";
import { workingDraftLocale } from "../../../domains/versions/working-draft-locale";
import type { SourceEntity } from "../../../runtime/routing/declared-fields";

import type { ContentItem } from "./input";

/** The key an entry's own words stand under: its version, which a save is made with. */
const REVISION = "_rev";
/** Set by a read that shows the draft; one that selects its fields names it among them. */
export const SHOWS_DRAFT = "_isWorkingDraft";

/** What `_draft` says of an entry: its draft is shown, or waits unshown, or there is none to show. */
type DraftState = "shown" | "waiting" | "none";

const NO_REVISION =
  "No revision (_rev) is given, because it would be the draft's.";

const NOTES: Readonly<Record<DraftState, string>> = {
  shown:
    "These are the words of the waiting draft. Visitors don't see them until it is published.",
  none: "There is no draft to show. This is the entry as it is saved.",
  waiting: `A draft with later changes is waiting, and it is not shown here. ${NO_REVISION} Read it with draft (--draft) to see the changes and get the revision.`,
};

/** What a list says once where some of its entries have a draft waiting. */
export const LISTED_WITHOUT_DRAFTS = `An entry marked "_draft": "waiting" has a draft with later changes, which a list doesn't show. ${NO_REVISION} Get that entry with draft (--draft) to see the changes and get the revision.`;

/** Whether the read by ID shows the person who reads the draft of the entry with this ID. */
type ShowsDraft = (id: string) => Promise<boolean>;

/** How many entries of a page are asked about at once, each a read of its own. */
const ASKED_AT_ONCE = 5;

/**
 * Which entries of `source`, by ID, have a draft waiting that a save in `locale` would build on:
 * the language's own, or the one of the part every language shares. Only those whose draft the
 * person who reads could be shown.
 */
async function waitingAmong(
  source: SourceEntity,
  ids: readonly string[],
  locale: string | undefined,
  showsDraft: ShowsDraft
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
  const waiting = [...held].flatMap(([id, slots]) =>
    slots.has(slot) || slots.has(SHARED_DRAFT_SLOT) ? [id] : []
  );
  const shown = await inBoundedBatches(waiting, ASKED_AT_ONCE, showsDraft);
  return new Set(waiting.filter((_id, at) => shown[at]));
}

/** Whether `read`, what a read by ID answered, is the entry's draft. */
export function isDraftShown(read: object | null): boolean {
  return read !== null && (read as ContentItem)[SHOWS_DRAFT] === true;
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

/** The entries of a page as `show` shows them, each marked that has a draft waiting to be shown. */
export async function listedEntries(
  source: SourceEntity,
  read: readonly ContentItem[],
  locale: string | undefined,
  show: Show,
  showsDraft: ShowsDraft
): Promise<ContentItem[]> {
  const waiting = await waitingAmong(
    source,
    read.flatMap(({ id }) => (typeof id === "string" ? [id] : [])),
    locale,
    showsDraft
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
 * the draft was asked for, and otherwise only where one is waiting that could be shown.
 */
export async function gottenEntry(
  source: SourceEntity,
  read: ContentItem,
  asked: { readonly locale?: string; readonly draft?: boolean },
  show: Show,
  showsDraft: ShowsDraft
): Promise<ContentItem> {
  const marked = async (
    item: ContentItem,
    state: DraftState
  ): Promise<ContentItem> => {
    const [shown] = await show([unmarked(item)]);
    return { ...shown, _draft: state, _note: NOTES[state] };
  };
  // Asked for, the draft is in the answer wherever there is one to show.
  if (asked.draft === true) {
    return marked(read, isDraftShown(read) ? "shown" : "none");
  }
  const id = typeof read.id === "string" ? [read.id] : [];
  const waits = await waitingAmong(source, id, asked.locale, showsDraft);
  if (waits.size > 0) return marked(withoutRevision(read), "waiting");
  const [shown] = await show([read]);
  return shown;
}
