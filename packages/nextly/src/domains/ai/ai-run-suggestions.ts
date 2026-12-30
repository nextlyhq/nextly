/**
 * A run's result kept as a suggestion: a value proposed for one field of one entry, which waits
 * beside it for a person and writes nothing to it.
 *
 * A proposal is made from what its task read, so it is shown to nobody who may be shown less than
 * that. Two rules hold this, for the field it is for and for each field the task read, and both are
 * asked again whenever one is shown (`aiSuggestionsShownTo`):
 *
 * - no part of the field is declared hidden, a password or under a read rule (`fieldMayKeepPartsBack`):
 *   a run is refused where one is, whatever the field holds, since no read can say who may see a
 *   value that isn't stored;
 * - the person's own read of the field is the field as it is stored, so nothing a read rule or a
 *   hook takes out of it, or changes in it, is told by a proposal.
 *
 * @module domains/ai/ai-run-suggestions
 */
import { mayChangeField } from "../../plugins/entry-write-access";
import { fieldMayKeepPartsBack } from "../../plugins/field-parts-rules";
import type { PluginRouteIdentity } from "../../plugins/routes/route-types";
import type { ServiceOpts } from "../../plugins/service-opts";
import { canonicalJson } from "../../shared/lib/canonical-json";
import type { AuthUserId } from "../../types/auth";
import { readDocumentIn } from "../i18n/pipeline/document-access";

import type {
  AIRunDocument,
  AIRunDraftSaved,
  AIRunSuggestionPlace,
  AIRunTarget,
} from "./ai-contract";
import { entryAt, fieldAt, noPlace, placeOf } from "./ai-result-place";
import { draftAt } from "./ai-run-drafts";

type Fields = Readonly<Record<string, unknown>>;

/** A run's place for its suggestion, once admitted. */
export type AdmittedSuggestion = Omit<AIRunSuggestionPlace, "propose">;

/**
 * Judge the place `target` names for a suggestion made as `caller` by a task that reads `reads`,
 * reading the entry as them.
 */
export async function admitRunSuggestion(
  caller: ServiceOpts,
  target: AIRunTarget | null,
  reads: readonly string[]
): Promise<AdmittedSuggestion> {
  const place = placeOf(target, "suggestion");
  const { collection, field } = place;
  await fieldAt(place, "suggestion");
  const { entry } = await entryAt(caller, place, "suggestion");
  // A field the person isn't shown is one the model isn't told of.
  const read = reads.filter(name => Object.hasOwn(entry, name));
  const from = [...new Set([field, ...read])];
  const stored = await storedEntry(collection, entry.id);
  for (const name of from) {
    if (
      !shownWhole(entry, stored, name) ||
      (await fieldMayKeepPartsBack({ collection, field: name }))
    ) {
      throw noPlace(
        "suggestion",
        `"${name}" isn't shown whole to everybody who may see the entry`
      );
    }
  }
  return Object.freeze({ entry, reads: Object.freeze(read) });
}

/** @experimental A suggestion as asked about: its field, the value it proposes, and what it was made from. */
export interface AISuggestionAsked {
  readonly field: string;
  readonly proposed: unknown;
  /** The fields its task read, as its run was told them (`AIRunSuggestionPlace.reads`). */
  readonly reads: readonly string[];
}

/**
 * @experimental Of the suggestions `asked` about one entry, what `identity` is shown: each one's
 * field as it stands now, any waiting draft in place, or null for a suggestion they aren't to be
 * told of. They are shown one where they may change its field, and are shown the whole of that field
 * and of each field it was made from. Null says no more than that: the answer is the same for an
 * entry that isn't there, one they may not read, and a rule that leaves one part of it out. Nor does
 * the time it takes say that something waits which they aren't told of: an entry they may read is
 * read and one place in it judged, by every rule, whether or not anything was asked about it.
 *
 * `identity` is a route's caller, as `ctx.caller.identity()` resolved them.
 */
export async function aiSuggestionsShownTo(
  identity: PluginRouteIdentity,
  { collection, id }: { readonly collection: string; readonly id: string },
  asked: readonly AISuggestionAsked[]
): Promise<readonly ({ readonly current: unknown } | null)[]> {
  const { user, authenticatedScope } = identity;
  const shown = await readDocumentIn(
    { kind: "collection", slug: collection, id },
    { user, authenticatedScope },
    undefined,
    { draft: true }
  );
  if (shown === null) return asked.map(() => null);
  const stored = await storedEntry(collection, id);
  // Every rule is asked, whatever another answers, so an answer's time doesn't tell them apart.
  const isShown = async ({ field, proposed, reads }: AISuggestionAsked) => {
    const from = [...new Set([field, ...reads])];
    const [mayChange, ...keptBack] = await Promise.all([
      mayChangeField(identity, { collection, id, field, value: proposed }),
      ...from.map(name => fieldMayKeepPartsBack({ collection, field: name })),
    ]);
    return (
      mayChange &&
      !keptBack.includes(true) &&
      from.every(name => shownWhole(shown, stored, name))
    );
  };
  const answers = await Promise.all(
    (asked.length > 0 ? asked : [NOTHING_WAITS]).map(async each =>
      (await isShown(each)) ? { current: shown[each.field] ?? null } : null
    )
  );
  return asked.length > 0 ? answers : [];
}

/** Judged where nothing was asked about, and never answered. */
const NOTHING_WAITS: AISuggestionAsked = {
  field: "id",
  proposed: null,
  reads: [],
};

/** @experimental A suggestion a person may accept: its field as they are shown it, and the save that accepts it. */
export interface AISuggestionToAccept {
  readonly current: unknown;
  /**
   * Save the value proposed into the field as the person's draft, over the entry as `current` was
   * read: refused as stale where it was saved since, and with nothing saved where it would change
   * what visitors see. What they may not change is kept back and named. Joins the transaction it is
   * called in.
   */
  save(): Promise<AIRunDraftSaved>;
}

/**
 * @experimental One suggestion for `identity` to accept, or null where they aren't to be told of it
 * (`aiSuggestionsShownTo`). Refused where no draft of theirs could hold it.
 *
 * Who may accept one at all, a signed-in person and nobody acting for them, is the route's to ask.
 */
export async function aiSuggestionToAccept(
  identity: PluginRouteIdentity,
  entry: { readonly collection: string; readonly id: string },
  asked: AISuggestionAsked
): Promise<AISuggestionToAccept | null> {
  const [shown] = await aiSuggestionsShownTo(identity, entry, [asked]);
  if (!shown) return null;
  const { field, proposed } = asked;
  // The person's identity as a route resolved it, its verified claims included.
  const { user, authenticatedScope } = identity;
  const draft = await draftAt(
    {
      as: "user",
      user: { ...user, id: user.id as AuthUserId, email: user.email ?? "" },
      ...(authenticatedScope === undefined ? {} : { authenticatedScope }),
    },
    { ...entry, field },
    "accept"
  );
  return Object.freeze({
    current: draft.entry[field] ?? null,
    save: () => draft.save(proposed),
  });
}

/** The entry as a save would read it: every field as it is stored, any waiting draft in place, no read hook run. */
function storedEntry(collection: string, id: string): Promise<Fields | null> {
  return readDocumentIn(
    { kind: "collection", slug: collection, id },
    { overrideAccess: true },
    undefined,
    { draft: true, hooksWaived: true }
  );
}

/** Whether `read`, somebody's read of an entry, shows the field `name` as it is stored. */
function shownWhole(
  read: Fields | AIRunDocument,
  stored: Fields | null,
  name: string
): boolean {
  return (
    stored !== null &&
    Object.hasOwn(read, name) &&
    canonicalJson(read[name] ?? null) === canonicalJson(stored[name] ?? null)
  );
}
