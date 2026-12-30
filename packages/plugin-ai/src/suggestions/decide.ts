import {
  aiSuggestionToAccept,
  NextlyError,
  type AISuggestionToAccept,
  type PluginContext,
  type PluginRouteIdentity,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { SUGGESTION_KINDS, writeSuggestionLine } from "./activity";
import { contentHashOf } from "./hash";
import {
  proposedOf,
  readFieldsOf,
  shownSuggestions,
  type AISuggestionView,
} from "./shown";
import {
  accept,
  dismiss,
  findSuggestion,
  WAITING,
  type SuggestionRow,
} from "./store";

/**
 * What a person decides about a suggestion, and who may: the one set of rules
 * for the package's routes and its operations.
 */

/** Where a decision is written: the package's database and the activity log. */
export interface DecisionSite {
  readonly db: PluginContext["db"];
  readonly audit?: PluginContext["audit"];
}

/** Who looks at a suggestion or decides on it. */
export interface Decider {
  readonly identity: PluginRouteIdentity;
  /** Whether they act themselves: neither an API key nor an agent acts for them. */
  readonly inPerson: boolean;
  /** The request they asked by, where there is one, for the activity log. */
  readonly request?: Request;
}

/** What a person was shown, which every accept says back. */
export const SEEN: {
  seenHash: z.ZodString;
  goesLive: z.ZodDefault<z.ZodBoolean>;
} = {
  /** The hash of the field's value they saw beside the suggestion. */
  seenHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** Whether they were told that the value goes live at once. */
  goesLive: z.boolean().default(false),
};

/** @see SEEN */
export interface Seen {
  readonly seenHash: string;
  readonly goesLive: boolean;
}

/** The one answer for a suggestion that isn't there, and for one its asker isn't to be told of. */
const notThere = (): NextlyError =>
  NextlyError.notFound({ logContext: { reason: "ai-suggestion-not-found" } });

/** Refuses whoever acts for a person: only a person accepts what AI proposes. */
export function onlyInPerson({ inPerson }: Pick<Decider, "inPerson">): void {
  if (!inPerson) {
    throw NextlyError.personOnly({
      doing: "accept an AI suggestion",
      logContext: { reason: "ai-suggestion-accept-not-a-person" },
    });
  }
}

/** The suggestion `id`, where `identity` is shown it; any other isn't there. */
export async function shownById(
  db: PluginContext["db"],
  identity: PluginRouteIdentity,
  id: string
): Promise<{ row: SuggestionRow; view: AISuggestionView }> {
  const row = id === "" || id.length > 36 ? null : await findSuggestion(db, id);
  if (row === null || row.state !== WAITING) throw notThere();
  const [shown] = await shownSuggestions(identity, row, [row]);
  if (shown === undefined) throw notThere();
  return shown;
}

/** A suggestion a person may accept as they were shown it, with the save that accepts it. */
export interface ToAccept {
  readonly row: SuggestionRow;
  readonly found: AISuggestionToAccept;
}

/**
 * The suggestion `id` for `who` to accept, read alone. Refused to whoever acts
 * for a person, before anything is looked up; where the field no longer holds
 * the value they were shown; and where the value would go live and `seen`
 * doesn't say they were told so.
 */
export async function suggestionToAccept(
  { db }: Pick<DecisionSite, "db">,
  who: Decider,
  id: string,
  seen: Seen
): Promise<ToAccept> {
  onlyInPerson(who);
  const { row } = await shownById(db, who.identity, id);
  const found = await aiSuggestionToAccept(
    who.identity,
    { collection: row.collection, id: row.entryId },
    {
      field: row.field,
      proposed: proposedOf(row),
      reads: readFieldsOf(row) ?? [],
      madeFor: row.personId,
    }
  );
  if (found === null) throw notThere();
  if (contentHashOf(found.current) !== seen.seenHash) {
    throw NextlyError.conflict({
      reason: "state",
      message:
        "This field changed since you were shown it, so nothing was saved. Look at its value beside the suggestion, then accept again.",
      logContext: { reason: "ai-suggestion-field-changed", id: row.id },
    });
  }
  if (found.goesLive && !seen.goesLive) {
    throw NextlyError.conflict({
      reason: "state",
      message:
        'This entry keeps no drafts, so an accepted suggestion is live at once. Nothing was saved. Tell the person so, then accept with "goesLive": true.',
      logContext: { reason: "ai-suggestion-goes-live-unsaid", id: row.id },
    });
  }
  return { row, found };
}

/** What an accept saved. */
export interface Accepted {
  readonly id: string;
  /** What of the value the person may not change, left as it was, by its name. */
  readonly keptBack: readonly string[];
  readonly live: boolean;
}

/**
 * Accepts a suggestion as the person themselves: the value proposed saved in
 * its field as their own draft, or as their own live save where the entry
 * keeps no draft of a change (`suggestionToAccept` says when it is refused).
 */
export async function acceptSuggestion(
  site: DecisionSite,
  who: Decider,
  id: string,
  seen: Seen
): Promise<Accepted> {
  const { row, found } = await suggestionToAccept(site, who, id, seen);
  const person = String(who.identity.user.id);
  const saved = await accept(site.db, row, person, within =>
    found.save(within)
  );
  if (saved === null) throw notThere();
  await writeSuggestionLine(
    site.audit,
    SUGGESTION_KINDS.accepted,
    person,
    row,
    who.request
  );
  return { id: row.id, keptBack: saved.keptBack, live: found.goesLive };
}

/**
 * The suggestion `id` for `who` to dismiss: any they are shown for a person
 * themselves, and for whoever acts for one only those made for that person.
 */
export async function suggestionToDismiss(
  { db }: Pick<DecisionSite, "db">,
  who: Decider,
  id: string
): Promise<SuggestionRow> {
  const { row } = await shownById(db, who.identity, id);
  const theirs =
    row.personId !== null && row.personId === String(who.identity.user.id);
  if (!who.inPerson && !theirs) {
    throw NextlyError.forbidden({
      logContext: { reason: "ai-suggestion-not-the-keys-own" },
    });
  }
  return row;
}

/** Dismisses a suggestion (`suggestionToDismiss`), which takes it away at once. */
export async function dismissSuggestion(
  site: DecisionSite,
  who: Decider,
  id: string
): Promise<{ id: string }> {
  const row = await suggestionToDismiss(site, who, id);
  if (!(await dismiss(site.db, row))) throw notThere();
  await writeSuggestionLine(
    site.audit,
    SUGGESTION_KINDS.dismissed,
    String(who.identity.user.id),
    row,
    who.request
  );
  return { id: row.id };
}
