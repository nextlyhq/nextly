/**
 * A run's result kept as a suggestion: a value proposed for one field of one entry, which waits
 * beside it for a person and writes nothing to it.
 *
 * A proposal is made from what its task read, so it is shown to nobody who may be shown less than
 * that. Three rules hold this, asked again whenever one is shown (`aiSuggestionsShownTo`). For the
 * field it is for and for each field the task read:
 *
 * - no part of the field is declared hidden, a password or under a read rule (`fieldMayKeepPartsBack`):
 *   a run is refused where one is, whatever the field holds, since no read can say who may see a
 *   value that isn't stored;
 * - the person's own read of the field is the field as it is stored, so nothing a read rule or a
 *   hook takes out of it, or changes in it, is told by a proposal.
 *
 * And for each field the task read: where it holds another value than it did then, a proposal may
 * tell of one that no read can be asked about any more, so only the person it was made for, who was
 * shown that value, is told of it. A keyed mark of the value is kept for this, never the value. The
 * same holds of what a run was given beside those fields, its input, and of any content read while it
 * ran (`readsOfItsPerson`): no field's read answers who may see it.
 *
 * @module domains/ai/ai-run-suggestions
 */
import { NextlyError } from "../../errors/nextly-error";
import {
  fieldsMayChange,
  mayChangeField,
} from "../../plugins/entry-write-access";
import { fieldMayKeepPartsBack } from "../../plugins/field-parts-rules";
import type { PluginRouteIdentity } from "../../plugins/routes/route-types";
import type { ServiceOpts } from "../../plugins/service-opts";
import { addressableFields } from "../../shared/addressable-fields";
import { canonicalJson } from "../../shared/lib/canonical-json";
import { env } from "../../shared/lib/env";
import { keyedDigest } from "../../shared/lib/keyed-digest";
import { isPlainObject } from "../../shared/lib/plain-copy";
import type { AuthUserId } from "../../types/auth";
import { readDocumentIn } from "../i18n/pipeline/document-access";

import type {
  AIRunDocument,
  AIRunDraftSaved,
  AIRunSuggestionPlace,
  AIRunTarget,
  AISaveWithin,
  AISuggestionRead,
} from "./ai-contract";
import {
  collectionAt,
  entryAt,
  fieldAt,
  noPlace,
  placeOf,
  refusePartsWithEditRules,
  refuseSharedWhileLive,
} from "./ai-result-place";
import { editGoesLive, placeToAccept } from "./ai-run-drafts";

type Fields = Readonly<Record<string, unknown>>;

/** A run's place for its suggestion, once admitted. */
export interface AdmittedSuggestion
  extends Omit<AIRunSuggestionPlace, "propose"> {
  /** What it is made from where content was read while it ran: told to its person alone. */
  readonly readsOfItsPerson: readonly AISuggestionRead[];
}

/** What a run makes its suggestion from: the fields its task reads, and what it was given. */
export interface SuggestedFrom {
  readonly reads: readonly string[];
  readonly input: unknown;
}

/**
 * Judge the place `target` names for a suggestion made as `caller` from `reads` and `input`, reading
 * the entry as them.
 */
export async function admitRunSuggestion(
  caller: ServiceOpts,
  target: AIRunTarget | null,
  { reads, input }: SuggestedFrom
): Promise<AdmittedSuggestion> {
  const place = placeOf(target, "suggestion");
  const { collection, field } = place;
  const at = await fieldAt(place, "suggestion");
  await refusePartsWithEditRules(place, "suggestion");
  const { entry } = await entryAt(caller, place, "suggestion");
  await refuseSharedWhileLive({ ...place, id: entry.id }, at, "suggestion");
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
  const marked = read.map(name =>
    Object.freeze({
      field: name,
      mark: markOf({ collection, id: entry.id }, name, entry[name]),
    })
  );
  // What no field's read answers for goes under a mark no value has: it is told to its person alone.
  const readsOfItsPerson = Object.freeze([
    ...marked,
    Object.freeze({ field, mark: "" }),
  ]);
  return Object.freeze({
    entry,
    reads: isGiven(input) ? readsOfItsPerson : Object.freeze(marked),
    readsOfItsPerson,
  });
}

/** Whether a run was given anything as its input. */
function isGiven(input: unknown): boolean {
  if (input === undefined || input === null || input === "") return false;
  if (Array.isArray(input)) return input.length > 0;
  return !isPlainObject(input) || Object.keys(input).length > 0;
}

/** @experimental A suggestion as asked about: its field, the value it proposes, and what it was made from and for whom. */
export interface AISuggestionAsked {
  readonly field: string;
  readonly proposed: unknown;
  /** The fields its task read, as its run was told them (`AIRunSuggestionPlace.reads`). */
  readonly reads: readonly AISuggestionRead[];
  /** The person its run was for, by id. */
  readonly madeFor: string | null;
}

/** @experimental What somebody is shown of a suggestion beside it. */
export interface AISuggestionShown {
  /** Its field's value as it stands now, any waiting draft in place. */
  readonly current: unknown;
  /**
   * Whether a person's accept of it is live at once, since the entry keeps no draft of a change. Say
   * so to them before they accept.
   */
  readonly goesLive: boolean;
}

/**
 * @experimental Of the suggestions `asked` about one entry, what `identity` is shown: each one's
 * field as it stands now, any waiting draft in place, or null for a suggestion they aren't to be
 * told of. They are shown one where they may change its field, and are shown the whole of that field
 * and of each field it was made from; and where one of those holds another value by now, or its run
 * was given an input of its own or read other content, only as the person it was made for, signed in themselves. Null says no more than that: the answer is the same for an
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
): Promise<readonly (AISuggestionShown | null)[]> {
  const { user, authenticatedScope } = identity;
  const shown = await entryShownTo(identity, { collection, id });
  if (shown === null) return asked.map(() => null);
  const stored = await storedEntry(collection, id);
  // The entry's own answer, the same for each of its suggestions, and asked where none waits too.
  const goesLive = await editGoesLive(collection, shown);
  // Every rule is asked, whatever another answers, so an answer's time doesn't tell them apart.
  const isShown = async (each: AISuggestionAsked) => {
    const { field, proposed, reads, madeFor } = each;
    const from = [...new Set([field, ...reads.map(read => read.field)])];
    const unchanged = reads.map(read => {
      const now = markOf({ collection, id }, read.field, stored?.[read.field]);
      return now !== "" && now === read.mark;
    });
    const isTheirs =
      authenticatedScope === undefined && String(user.id) === madeFor;
    const [mayChange, ...keptBack] = await Promise.all([
      mayChangeField(identity, { collection, id, field, value: proposed }),
      ...from.map(name => fieldMayKeepPartsBack({ collection, field: name })),
    ]);
    return (
      mayChange &&
      !keptBack.includes(true) &&
      (isTheirs || !unchanged.includes(false)) &&
      from.every(name => shownWhole(shown, stored, name))
    );
  };
  const answers = await Promise.all(
    (asked.length > 0 ? asked : [NOTHING_WAITS]).map(async each =>
      (await isShown(each))
        ? { current: shown[each.field] ?? null, goesLive }
        : null
    )
  );
  return asked.length > 0 ? answers : [];
}

/**
 * @experimental The fields of one entry that `identity` is shown there and may change: whom the
 * record of what AI put in a field is for. None for an entry that isn't there or that they may not
 * read or change, and never one the collection no longer has. Told by as many reads however many
 * fields the collection has.
 */
export async function aiFieldsShownTo(
  identity: PluginRouteIdentity,
  entry: { readonly collection: string; readonly id: string }
): Promise<readonly string[]> {
  const shown = await entryShownTo(identity, entry);
  if (shown === null) return [];
  const { fields } = await collectionAt(entry.collection);
  const values = new Map(
    addressableFields(fields).flatMap(each => {
      const { name } = each as { name?: string };
      return name !== undefined && Object.hasOwn(shown, name)
        ? [[name, shown[name]] as const]
        : [];
    })
  );
  return [...(await fieldsMayChange(identity, entry, values))];
}

/** The entry as `identity` would edit it, any waiting draft in place, or null where they may not read it. */
function entryShownTo(
  { user, authenticatedScope }: PluginRouteIdentity,
  { collection, id }: { readonly collection: string; readonly id: string }
): Promise<Fields | null> {
  return readDocumentIn(
    { kind: "collection", slug: collection, id },
    { user, authenticatedScope },
    undefined,
    { draft: true }
  );
}

/** Judged where nothing was asked about, and never answered. */
const NOTHING_WAITS: AISuggestionAsked = {
  field: "id",
  proposed: null,
  reads: [{ field: "id", mark: "" }],
  madeFor: null,
};

/** @experimental A suggestion a person may accept: its field as they are shown it, and the save that accepts it. */
export interface AISuggestionToAccept extends AISuggestionShown {
  /**
   * Save the value proposed into the field as the person's own save, over the entry as `current` was
   * read: refused as stale where it was saved since. It is a draft of theirs, and refused with nothing
   * saved where it would change what visitors see; where `goesLive`, it is live at once, so call it
   * then only for somebody who was told that. What they may not change is kept back and named.
   * `within` is written in the save's own transaction: both stand, or neither does.
   */
  save(within?: AISaveWithin): Promise<AIRunDraftSaved>;
}

/**
 * @experimental One suggestion for `identity` to accept, or null where they aren't to be told of it
 * (`aiSuggestionsShownTo`).
 *
 * An API key is refused, whatever it may do for its owner. That nobody else acts for the person is
 * the route's to ask.
 */
export async function aiSuggestionToAccept(
  identity: PluginRouteIdentity,
  entry: { readonly collection: string; readonly id: string },
  asked: AISuggestionAsked
): Promise<AISuggestionToAccept | null> {
  // The person's identity as a route resolved it, its verified claims included.
  const { user, authenticatedScope } = identity;
  if (authenticatedScope !== undefined) {
    throw NextlyError.personOnly({
      doing: "accept an AI suggestion",
      logContext: { reason: "ai-suggestion-accept-by-a-key" },
    });
  }
  const [shown] = await aiSuggestionsShownTo(identity, entry, [asked]);
  if (!shown) return null;
  const { field, proposed } = asked;
  const place = await placeToAccept(
    {
      as: "user",
      user: { ...user, id: user.id as AuthUserId, email: user.email ?? "" },
    },
    { ...entry, field }
  );
  return Object.freeze({
    current: place.entry[field] ?? null,
    goesLive: place.goesLive,
    save: (within?: AISaveWithin) => place.save(proposed, within),
  });
}

/** What the marks' key is derived for, that use alone. */
const MARK_KEY_INFO = "nextly ai suggestion read";

/**
 * The mark of one field's value in one entry: the same value elsewhere has another. Empty for a value
 * JSON can't hold, which no value is taken to match.
 */
function markOf(
  { collection, id }: { readonly collection: string; readonly id: string },
  field: string,
  value: unknown
): string {
  const told = canonicalJson([collection, id, field, value ?? null]);
  return told === undefined
    ? ""
    : keyedDigest(MARK_KEY_INFO, told, env.NEXTLY_SECRET ?? "");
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
