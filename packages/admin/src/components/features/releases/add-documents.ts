/**
 * What the Add documents picker decides about the documents it lists: the
 * chips that narrow it to one collection or to the Singles, the state each
 * document is in, which one may be picked for the chosen action and, where
 * one may not, the reason said beside it; and, once an add has landed, which
 * linked documents to offer next.
 *
 * Pure, so each answer is one a test can hold.
 *
 * @module components/features/releases/add-documents
 */
import type {
  AddedReleaseMember,
  AddReleaseMemberPayload,
  ReleaseMemberAction,
  UnpublishedLink,
} from "@admin/types/releases";

/** One document the picker lists. */
export interface PickerDocument {
  scopeKind: "collection" | "single";
  scopeSlug: string;
  entryId: string;
  title: string;
  /** The collection's plural name, or the Single's label. */
  scopeLabel: string;
  status: "draft" | "published" | null;
  /**
   * Whether it holds changes not yet published. `null` while a collection's
   * check of its listed rows has not answered, or could not; left out for a
   * Single, whose read does not say and which is never checked.
   */
  pendingChange?: boolean | null;
}

/** A collection or Single the picker lists documents from, as a chip sees it. */
interface ChipScope {
  kind: "collection" | "single";
  slug: string;
  label: string;
}

/**
 * What one chip narrows the picker to: everything, one collection, or the
 * Singles. The Singles share one chip because each is a single document, so
 * a chip of its own would narrow the list to one row.
 */
export type ScopeChip =
  | { kind: "all" }
  | { kind: "collection"; slug: string }
  | { kind: "singles" };

/** A chip as the picker draws it. */
export interface PickerChip {
  /** Unique among the chips, for React and for the chosen one's identity. */
  key: string;
  label: string;
  chip: ScopeChip;
}

/** The chip the picker opens on: every collection and Single. */
export const ALL_SCOPES: ScopeChip = { kind: "all" };

/**
 * The chips over the list: All, then each collection given in its order, then
 * one for the Singles where any is given. The scopes given are those the
 * reader may act on, so a collection they may not publish or unpublish has
 * no chip.
 */
export function scopeChips(scopes: readonly ChipScope[]): PickerChip[] {
  const chips: PickerChip[] = [
    { key: "all", label: "All collections", chip: ALL_SCOPES },
  ];
  for (const scope of scopes) {
    if (scope.kind !== "collection") continue;
    chips.push({
      key: `collection:${scope.slug}`,
      label: scope.label,
      chip: { kind: "collection", slug: scope.slug },
    });
  }
  if (scopes.some(scope => scope.kind === "single")) {
    chips.push({ key: "singles", label: "Singles", chip: { kind: "singles" } });
  }
  return chips;
}

/** Whether the chip holds a scope, so its documents are listed under it. */
export function chipHolds(
  chip: ScopeChip,
  scope: Pick<ChipScope, "kind" | "slug">
): boolean {
  switch (chip.kind) {
    case "all":
      return true;
    case "collection":
      return scope.kind === "collection" && scope.slug === chip.slug;
    case "singles":
      return scope.kind === "single";
  }
}

/**
 * The chip the list is narrowed by: the chosen one, or every scope once all it held turned out not
 * to be there. One whose scopes are not listed yet stays chosen, so nothing else is read meanwhile.
 */
export function chipOver(
  chip: ScopeChip,
  listed: readonly Pick<ChipScope, "kind" | "slug">[],
  there: readonly Pick<ChipScope, "kind" | "slug">[]
): ScopeChip {
  const holds = (scope: Pick<ChipScope, "kind" | "slug">) =>
    chipHolds(chip, scope);
  return listed.some(holds) && !there.some(holds) ? ALL_SCOPES : chip;
}

/** One chip's key, to tell which of the drawn chips is the chosen one. */
export function chipKey(chip: ScopeChip): string {
  return chip.kind === "collection" ? `collection:${chip.slug}` : chip.kind;
}

/** A document's state as its chip says it, in words and a tone beside them. */
export interface DocumentState {
  label: "Draft" | "Changed" | "Published";
  tone: "default" | "warning" | "success";
}

/**
 * A listed document's state: Draft, Published, or Changed for a published
 * document whose changes are not live yet. A published document whose check
 * has not answered says nothing yet rather than "Published", which may be
 * untrue; a Single, never checked, reads as its status says. `null` where
 * there is nothing to say.
 */
export function documentState(document: PickerDocument): DocumentState | null {
  if (document.status === "draft") return { label: "Draft", tone: "default" };
  if (document.status !== "published") return null;
  if (document.pendingChange === null) return null;
  return document.pendingChange === true
    ? { label: "Changed", tone: "warning" }
    : { label: "Published", tone: "success" };
}

/**
 * The sheet's frame: the whole width of a phone, and from the first breakpoint
 * up about 560 px from the right, with the release still in view beside it.
 * Held here, beside the picker's other answers, so the stand-in drawn while
 * the sheet's code loads takes the same frame and nothing moves when the
 * sheet replaces it.
 */
export const ADD_DOCUMENTS_SHEET_FRAME =
  "flex w-full max-w-full flex-col gap-0 p-0 sm:w-[35rem] sm:max-w-[35rem]";

/** One document's key, the same for a picked row, a member and a link. */
export function documentKey(document: {
  scopeSlug: string;
  entryId: string;
}): string {
  return `${document.scopeSlug}:${document.entryId}`;
}

const VERB: Record<ReleaseMemberAction, string> = {
  publish: "publish",
  unpublish: "unpublish",
};

/**
 * Why a document may not be picked for `action`, or `null` when it may. The
 * permission is the one the server asks of the person adding it: publish to
 * go live, unpublish to come down, on the document's own collection or
 * Single. Judged again whenever the action changes.
 */
export function pickRefusal(
  document: PickerDocument,
  action: ReleaseMemberAction,
  context: {
    can: (permission: string) => boolean;
    inRelease: ReadonlySet<string>;
  }
): string | null {
  if (context.inRelease.has(documentKey(document))) {
    return "Already in this release.";
  }
  if (!context.can(`${VERB[action]}-${document.scopeSlug}`)) {
    return `You do not have permission to ${VERB[action]} ${document.scopeLabel}.`;
  }
  return null;
}

/** The picked documents as one add sends them, each with the chosen action. */
export function membersToAdd(
  picked: readonly PickerDocument[],
  action: ReleaseMemberAction
): AddReleaseMemberPayload[] {
  return picked.map(document => ({
    scopeKind: document.scopeKind,
    scopeSlug: document.scopeSlug,
    entryId: document.entryId,
    action,
  }));
}

/** The linked documents an add offers next, and what it can only count. */
export interface LinkedOffer {
  /** Each linked document once, in the order the answer named them. */
  links: UnpublishedLink[];
  /** Links to, or from, documents the reader may not read. */
  hiddenCount: number;
  /** Links in fields the reader may not view. */
  inHiddenFields: number;
  /** Links to documents that no longer exist. */
  deletedCount: number;
}

/**
 * What to offer once an add has landed: the documents the added ones link to
 * that will not be live at the release's moment, each once, leaving out any
 * already in the release. Only documents going live are offered their links;
 * one coming down needs none of them.
 */
export function linkedOffer(
  added: readonly AddedReleaseMember[],
  inRelease: ReadonlySet<string>
): LinkedOffer {
  const offer: LinkedOffer = {
    links: [],
    hiddenCount: 0,
    inHiddenFields: 0,
    deletedCount: 0,
  };
  const seen = new Set(inRelease);
  for (const member of added) seen.add(documentKey(member));
  for (const member of added) {
    if (member.action !== "publish") continue;
    const report = member.unpublishedLinks;
    offer.hiddenCount += report.hiddenCount;
    offer.inHiddenFields += report.inHiddenFields;
    for (const deleted of report.deletedLinks) {
      offer.deletedCount += deleted.count;
    }
    for (const link of report.links) {
      const key = documentKey(link);
      if (seen.has(key)) continue;
      seen.add(key);
      offer.links.push(link);
    }
  }
  return offer;
}

/** Whether an offer has anything to say, a document to add or a count. */
export function offersAnything(offer: LinkedOffer): boolean {
  return (
    offer.links.length > 0 ||
    offer.hiddenCount > 0 ||
    offer.inHiddenFields > 0 ||
    offer.deletedCount > 0
  );
}
