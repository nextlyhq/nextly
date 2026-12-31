/**
 * Structured public payloads attached to NextlyError instances.
 *
 * `publicData` lives in HTTP response bodies and Server Action results.
 * It is safe by construction — never contains rejected values, identifiers
 * the caller didn't already provide, or operator-only context. The one kind
 * of identifier it may add is a name the caller may already read, offered as
 * a suggestion (`UnknownNamePublicData`) or to tell several of one name apart
 * (`SharedNamePublicData`).
 */

import type { JobActionRefusalReason } from "../domains/jobs/job-action-refusal";

export type ValidationPublicData = {
  errors: Array<{
    /** Dotted/bracketed path: "user.email", "items[2].quantity" */
    path: string;
    /** Stable machine code: "INVALID_FORMAT" | "REQUIRED" | "TOO_LOW" | ... */
    code: string;
    /** Complete sentence, ends with a period: "Must be a valid email address." */
    message: string;
    /** The language the issue is in, where it is about one language's own value. */
    locale?: string;
    /** What to give there instead, where that can be said. */
    needs?: string;
  }>;
  /**
   * What a description was made from, where it was refused for want of approval alone: the
   * version a move of the same parts sends past the review (`_rev`), and a mark of each part.
   *
   * @experimental
   */
  described?: { _rev: string; marks: unknown };
};

/**
 * A retry hint: how many seconds the caller waits before sending the request
 * again. Carried by RATE_LIMITED and DATABASE_BUSY, and sent on REST as the
 * Retry-After header (`retryAfterSeconds` in `errors/retry-after.ts`).
 */
export type RateLimitPublicData = {
  retryAfterSeconds?: number;
};

/**
 * What an agent's run would have changed, and why it doesn't fit under the
 * limit on agents' changes: what is left now and when to try again, or, for a
 * plan that never fits, the most there is.
 *
 * @experimental
 */
export type AgentChangeLimitPublicData = {
  /** How many items the run or the plan counts as. */
  asked: number;
} & ({ retryAfterSeconds: number; left: number } | { most: number });

/**
 * Which rule a `RULE_COULD_NOT_RUN` is about: the collection or Single whose
 * rule it is, and the field, for a field's rule. The names of what the caller
 * asked to read or write, and a retry hint.
 */
export type RuleCouldNotRunPublicData = {
  subject: string;
  field?: string;
  retryAfterSeconds?: number;
};

/**
 * Which Single a `NOT_FOUND` from the singles read is ABOUT.
 *
 * The slug the caller named, and nothing more: a Single that is not registered
 * and one holding no document the caller's status view may see answer with
 * the same payload, so neither becomes distinguishable from the other. What it
 * distinguishes is the read's own refusal from a `NOT_FOUND` a hook or a
 * related read raised for something else -- which a caller reading the Single
 * on behalf of a card has to tell apart, one being an empty card and the other
 * a failed one.
 */
export type SingleAbsentPublicData = {
  single: string;
};

/**
 * Why a content release cannot be deleted, for a client to say so in its own
 * words: `published` (the record of what went live), `committed` (scheduled
 * or stopped; cancel it first) or `was-scheduled` (cancelled after it was
 * scheduled, so it may have run and is kept).
 */
export type ReleaseNotDeletablePublicData = {
  reason: "published" | "committed" | "was-scheduled";
};

/**
 * The problems a release refusal names: each a code a client renders, and the
 * member it is about — `null` for a document the refused change had not yet
 * written. Codes and member ids only, never the documents' content.
 */
export type ReleaseProblemsPublicData = {
  problems: Array<{ memberId: string | null; code: string }>;
};

/**
 * Why a publish was refused over the fields every language shares:
 *
 * - `shared-fields-out-of-date`: someone else published newer values for
 *   these fields after the change began. Taking the live values brings the
 *   change up to date.
 * - `shared-edits-unordered`: publishing every language at once, two
 *   languages changed these fields and which changed them last can no longer
 *   be confirmed. Publishing one language at a time settles it.
 * - `shared-edits-unmergeable`: publishing every language at once, these
 *   components are kept per language and hold shared parts a change edited,
 *   which each language's copy would write over the others'. Publishing one
 *   language at a time settles it.
 * - `restored-text-not-placed`: a version restored before an update left its
 *   text for these fields without a language, and `locales` wait without a
 *   text of their own. Restoring it again, or typing the text in, settles it.
 *
 * @experimental
 */
export type SharedFieldsConflictReason =
  | "restored-text-not-placed"
  | "shared-fields-out-of-date"
  | "shared-edits-unordered"
  | "shared-edits-unmergeable";

/**
 * Why a publish of a language's pending change was refused over the fields
 * every language shares, and which fields: the names the caller may read, and
 * a count of the others, so a refusal never reveals that a protected field
 * exists. Names only, never values.
 *
 * @experimental
 */
export type SharedFieldsConflictPublicData = {
  reason: SharedFieldsConflictReason;
  fields: string[];
  hiddenCount?: number;
  /** The languages it is over, those the caller may read, where the reason names any. */
  locales?: string[];
};

/**
 * Which entity an `ENTITY_REMOVED_FROM_CODE` refusal is about: its kind and
 * the slug the caller named. Enough for a client to mark the entity and say
 * what to do, and nothing the caller did not already send.
 */
export type RemovedFromCodePublicData = {
  kind: "collection" | "single";
  slug: string;
};

/**
 * Which permission a `TRASH_PERMISSION_HELD_BY_ANOTHER` refusal names, as
 * stored (`restore-posts`), and the collection it is the trash's on: both
 * follow from what the caller asked of the trash.
 */
export type TrashPermissionHeldByAnotherPublicData = {
  permission: string;
  collection: string;
};

/**
 * Which entity an `ENTITY_NOT_MIGRATED` answer is about and what the database
 * lacks for it: a field's column, the entity's table, or any registration in
 * this running instance. The kind and slug are the caller's own; `field` and
 * `table` appear only for trusted server code, since both come from the
 * registry or the configuration, not the request. No SQL and no driver text.
 */
export type NotMigratedPublicData = {
  kind: "collection" | "single";
  slug: string;
  reason: "column" | "table" | "unregistered";
  field?: string;
  table?: string;
};

/**
 * Why a sample-content load, decline or record was not done, for the person
 * who asked: refused because the site's answer moved on (`answered`, a load
 * `in-progress`, one loaded but `unrecorded`, a failed one awaiting `confirm`,
 * or `not-this-run` for a record of a run that is not the one waiting), or
 * `failed`, with what failed and when that load started. A super-admin's own
 * load reports what failed, so the card can say it.
 */
export type SampleContentPublicData = {
  reason:
    | "answered"
    | "in-progress"
    | "unrecorded"
    | "confirm"
    | "not-this-run"
    | "failed";
  failure?: string;
  startedAt?: string;
};

/**
 * Why a workflow step or an assignment was refused, for the caller to act on: the permission it
 * needs (`approve-posts`, as stored), or for an assignment the permissions any one of which each
 * refused part needed; that the person accountable for the part's stage may not approve it; the
 * parts whose stage the step does not leave from, and the stage each is in; or the parts whose
 * review state moved since the caller saw it; or the changed fields an approval would cover that
 * a read rule hides from the reviewer, with who could approve instead. A part is a language, or
 * null for the shared part.
 */
export type WorkflowRefusalPublicData =
  | { reason: "no-permission"; permission: string }
  | {
      reason: "no-permission";
      refused: Array<{ index: number; anyOf: string[] }>;
    }
  | { reason: "self-approval" }
  | {
      reason: "not-from-stage";
      left: Array<{
        part: string | null;
        stage: string;
        reason: "not-from-stage";
      }>;
    }
  | { reason: "stale"; parts: Array<string | null> }
  | {
      reason: "field-hidden";
      fields: string[];
      approvers: Array<{ kind: "user"; id: string; name: string | null }>;
    };

/**
 * What an update refused as made from an out-of-date version tells its caller:
 * the document's current version always, and, to a caller who may read the
 * document, who or what changed it last and when. `historyVersion` names the
 * newest recorded version of the part the save writes, for comparing against,
 * where the document keeps history and the caller may read it. Never a value
 * of the document.
 *
 * @experimental
 */
export type StaleVersionPublicData = {
  currentVersion: string;
  changedBy?: {
    kind: "person" | "apiKey" | "release" | "agent" | "principal" | "system";
    /** The name shown for it now, or null where there is none. */
    name: string | null;
    /** A plugin-defined person's kind, such as `member`, for kind `principal`. */
    principalKind?: string;
  };
  /** When, as an ISO 8601 string. */
  changedAt?: string;
  historyVersion?: { version: number; locale: string | null };
};

/**
 * What an agent is told of the same refusal: who and when, and not the version the document has now,
 * so that it reads the document again rather than send its change over work it hasn't seen.
 *
 * @experimental
 */
export type StaleForAgentPublicData = Omit<
  StaleVersionPublicData,
  "currentVersion"
>;

/**
 * What an update refused for saying neither which version it was made from
 * nor that it overwrites tells its caller: the keys that say either, so a
 * client can be told how to send one. `revsKey` only where the update names
 * its documents by id, so a version can be given for each.
 *
 * @experimental
 */
export type VersionRequiredPublicData = {
  versionKey: string;
  overwriteKey: string;
  revsKey?: string;
};

/**
 * What a submit for review refused over its step tells its caller: the step it named, which is
 * not a submit, or the part named and the stage it stands in, which no submit step leaves. Each
 * is the caller's own word or what a read of the part already tells them.
 */
export type WorkflowSubmitPublicData =
  | { step: string }
  | { part: string | null; stage: string };

/**
 * What a Builder save that stopped part way names: each change it asked for, by field, and whether
 * the database holds it. A rename names its field by the name it took, with the name it had. Field
 * names only, which the caller sent; statements and tables stay in the log.
 */
export type StoppedSavePublicData = {
  changes: Array<{
    field: string;
    change: "add" | "drop" | "rename" | "retype" | "settings";
    applied: boolean;
    from?: string;
  }>;
};

/**
 * What a Builder save refused after part of it applied names: the refusal, by its code and, for a
 * count that changed, its issues by field. Kept under `refused` rather than as issues at the top,
 * which a client shows in the message's place: the message says the save stopped part way and how
 * to settle it.
 */
export type RefusedPartwayPublicData = {
  refused: { code: string; errors?: ValidationPublicData["errors"] };
};

/**
 * Why a person's Retry or Cancel of a background job was refused, beside the
 * refusal's words. The reasons are the jobs rule's own list.
 *
 * @experimental
 */
export type JobActionRefusalPublicData = {
  reason: JobActionRefusalReason;
};

/**
 * What a refusal of a name that does not exist says: which kind of name it was,
 * the name as the caller gave it, and the nearest names the caller may use
 * instead, so a person or an agent can correct a typo in one step.
 *
 * `choices` holds only names the caller may already read: a collection or
 * Single only when the read filter allows it (`readableSlugAllowlist`), a field
 * or block only of an entity the caller may read. A name the caller cannot see
 * never appears, so the suggestions cannot be used to learn what exists.
 *
 * @experimental
 */
export type UnknownNamePublicData = {
  unknown: {
    kind: "field" | "collection" | "single" | "block";
    name: string;
    choices: string[];
  };
};

/**
 * What a refusal of a name that several things have says: how many have it, and
 * the ID of each with where it is, so a person or an agent can name the one
 * meant. A name is what somebody typed: the message says none of them, and a
 * reader takes them as data.
 *
 * `choices` holds only things the caller may already read, and not always all.
 *
 * @experimental
 */
export type SharedNamePublicData = {
  sharedName: {
    kind: "folder";
    count: number;
    /** `path` is the names from the top level down to it, its own the last. */
    choices: { id: string; path: string }[];
  };
};

/**
 * Which command door protocol versions a site serves, newest first, and the
 * one a refused call named (null when it named none, or not a whole number).
 * Carried by PROTOCOL_VERSION_UNSUPPORTED, so a command line can say which
 * side to upgrade without reading the message.
 *
 * @experimental
 */
export type ProtocolVersionPublicData = {
  served: number[];
  asked: number | null;
};

/**
 * Why the approval page can't take an approval now, while the request still
 * waits and a refusal still goes through: the person no longer holds a
 * permission the request needs, AI access is Off in Settings, or AI is turned
 * off where the site is deployed. Carried beside the refusal's words, so the
 * page can say what changed and what can still be done without reading them.
 *
 * @experimental
 */
export type ApprovalBlockedPublicData = {
  approvalBlocked: "permission" | "ai-access-off" | "ai-access-locked";
};

/**
 * Which operations of a plan sent to the command door an error is about, by
 * their place in the plan, counting from 0: the one whose refusal refused the
 * whole plan, or the two that would change the same entry. Carried beside the
 * error's own words and data, which stay what that operation alone would
 * answer, so the message never names a place in the plan.
 *
 * @experimental
 */
export type PlanItemsPublicData = {
  planItems: number[];
};

/**
 * Which failure kept Nextly from starting, carried by a `SERVICE_UNAVAILABLE`
 * outside production only, so the admin can say Nextly could not start rather
 * than that it cannot reach the server, and show the error's message, which
 * names the fix. A production response carries none.
 */
export type StartFailurePublicData = {
  startFailure: "sqlite-driver-not-built" | "sqlite-driver-other-build";
};

/** Connections of one kind, of one source, counted. */
type ConnectionCount = { source: string; kind: string; count: number };

/**
 * What "revoke all" of the connected apps and devices would end now. Sent
 * with the refusal of one confirmed for a state that has changed since, so
 * the person is asked again with the new numbers.
 *
 * @experimental
 */
export type ConnectionsEndingPublicData = {
  /** Whose: the person's own, or everybody's. */
  of: "mine" | "everybody";
  /** One value for exactly these connections, which names none of them. */
  version: string;
  ends: ConnectionCount[];
  /** Of how many people, and whether the one asking is among them. */
  people: number;
  you: boolean;
  /** What it leaves, and why: `not-allowed`, the person may not end that kind. */
  leaves: (ConnectionCount & { why: "not-allowed" })[];
  /** How many of a source one call does not reach, being too many for one. */
  overLimit: { source: string; count: number }[];
  /** The sources that could not say what they hold; none of theirs would end. */
  failed: string[];
};

/**
 * Beside what an error of a site's command door tells: the run ended as refused, with nothing
 * changed, where its code alone (a stale entry) could be a run's that failed.
 *
 * @experimental
 */
export interface RunRefusedPublicData {
  readonly runRefused: true;
}

/**
 * Why a save that may only leave a draft was refused, beside the refusal's words: somebody has the
 * document open in the admin, the save would change what visitors see, the caller may not save it, or
 * it would write over a text for good, which is asked for at a terminal alone.
 *
 * @experimental
 */
export type DraftRefusalPublicData = {
  draftRefusal:
    | "open-in-admin"
    | "would-go-live"
    | "not-allowed"
    | "for-a-person";
};

export type PublicData =
  | ValidationPublicData
  | DraftRefusalPublicData
  | StartFailurePublicData
  | ConnectionsEndingPublicData
  | JobActionRefusalPublicData
  | UnknownNamePublicData
  | SharedNamePublicData
  | StoppedSavePublicData
  | RefusedPartwayPublicData
  | StaleVersionPublicData
  | StaleForAgentPublicData
  | VersionRequiredPublicData
  | SampleContentPublicData
  | RemovedFromCodePublicData
  | TrashPermissionHeldByAnotherPublicData
  | NotMigratedPublicData
  | ReleaseNotDeletablePublicData
  | RateLimitPublicData
  | AgentChangeLimitPublicData
  | RuleCouldNotRunPublicData
  | SingleAbsentPublicData
  | ReleaseProblemsPublicData
  | SharedFieldsConflictPublicData
  | WorkflowRefusalPublicData
  | WorkflowSubmitPublicData
  | ProtocolVersionPublicData
  | ApprovalBlockedPublicData
  | PlanItemsPublicData
  | RunRefusedPublicData
  | undefined;
