/**
 * Audit domain — the activity entry a SETTINGS mutation records.
 *
 * Settings resources are not content: they have no collection, no entry and no
 * write transaction to join. They are recorded AFTER their write commits, which
 * is the opposite of {@link recordMutationActivity} and deliberate. The mutation
 * has already happened by then, so turning a completed change into a reported
 * failure because the trail could not be written would tell the caller the
 * opposite of the truth.
 *
 * Two rules shape every entry, and both come from the first resource recorded
 * this way — email providers, whose rows hold the credentials that send
 * password-reset mail:
 *
 * **Names, never values.** An entry says which fields a change touched and
 * carries no value from any of them. An audit row is read by more people than
 * the record it describes, and a trail that leaks what it audits is worse than
 * none.
 *
 * **An entry means something moved.** A form submits every field whether or not
 * the operator touched it, so an update that changed nothing still arrives here.
 * Recording it would render as "updated X" in the feed, which is a claim that
 * something happened.
 *
 * @module domains/audit/record-settings-activity
 */

import type { RequestActor, RequestActorType } from "../../auth/request-actor";
import { container } from "../../di/container";
import { NextlyError } from "../../errors";
import type {
  RecordedActivityAction,
  ActivityLogService,
} from "../../services/dashboard/activity-log-service";

import { keepDeclaredFacts } from "./activity-types";
import type { ActorAttribution } from "./attribution";
import {
  isSettingsActivityNamespace,
  SETTINGS_ACTIVITY_KINDS,
  type SettingsActivityNamespace,
} from "./settings-activity-namespaces";
import {
  countRunWrite,
  currentSystemRun,
  isSystemActor,
  recordSystemWriteOnce,
  type RunWriteVerb,
} from "./system-run";

/**
 * The actor a trail row records, or `null` when this actor produces no entry.
 *
 * Answers both halves of the question at once — whether to record, and as WHAT
 * — because they are decided by the same facts and a caller that asked them
 * separately could record a row whose kind disagreed with the gate that let it
 * through.
 *
 * Every actor that can name itself belongs in the trail. The rule used to admit
 * a signed-in person alone, because a row's only identity column was a user
 * reference joined to the accounts table: a key's own id there found no account
 * and was filed as an already-erased identity, so a key write was dropped
 * rather than recorded badly. `actor_type` carries the kind now and `user_id`
 * is set only for a `user`, so a key, an import or a job records what it is.
 *
 * Exported and shared rather than restated per resource. The rule is one
 * question, and every place that answers it separately is a place it can drift
 * — which it did: the content trail carried its own copy and the two had to be
 * widened together.
 */
export function recordableActor(actor?: RequestActor | null): {
  type: RequestActorType;
  id: string;
  attribution?: ActorAttribution;
} | null {
  if (!actor?.id) return null;

  // The site's own write is not a person's, and gets no row of its own as
  // one: inside a system run it is counted into the run's row, and outside
  // any run it is the one System row its place gets per start
  // (`domains/audit/system-run`). Both recorders settle it before asking
  // this. `SYSTEM_CONTEXT` carries the reserved user id `system`, so a seed
  // or a migration passing it arrives as a USER actor; no account owns that
  // id, and it is never filed as a person.
  if (isSystemActor(actor)) return null;
  // Who stands behind the actor travels with them, so every row the actor
  // writes says it: the trail records the person and the agent together.
  return actor.attribution
    ? { type: actor.type, id: actor.id, attribution: actor.attribution }
    : { type: actor.type, id: actor.id };
}

/** One recorded settings mutation. */
export interface SettingsActivityInput {
  action: RecordedActivityAction;
  /**
   * The activity-log `collection` these entries are filed under.
   *
   * Not a content collection. The column is a free string and the feed groups
   * by it, so a settings resource gets a name of the same shape rather than a
   * new mechanism — the alternative is a second trail with its own reader.
   *
   * One of the declared namespaces, so a writer filing under a new one does
   * not compile until the namespace is declared with its Type, its label and
   * its facts (`settings-activity-namespaces.ts`): an undeclared namespace
   * would keep no facts on its rows.
   */
  collection: SettingsActivityNamespace;
  /** The row's id. */
  entityId: string;
  /**
   * What the row was called at the time of the action.
   *
   * Denormalized deliberately: the feed outlives the record it names, and a
   * deleted row would otherwise be unlabelled — the one entry whose subject the
   * reader can no longer recover any other way.
   */
  entityTitle: string;
  /**
   * Field NAMES the action touched. Never values.
   *
   * Absent for a create and a delete: one reports every field it wrote and the
   * other every field it removed, neither of which distinguishes anything the
   * action itself has not already said.
   */
  changedFields?: ReadonlyArray<string>;
  /** Resource-specific facts worth reading later. Never a secret. */
  metadata?: Record<string, unknown>;
  actor?: RequestActor | null;
  /**
   * Whether the entry must be written: an actor that names no one, an
   * activity log that is not set up, or a write that fails then throws
   * rather than recording nothing, for an action its caller refuses to take
   * unrecorded.
   */
  required?: boolean;
}

/**
 * Whether this mutation moved anything worth an entry.
 *
 * Empty is only meaningful for an update. A create and a delete carry no field
 * list because the action already says what they did, so an absent list there
 * is a full description rather than an empty one.
 */
function worthRecording(input: SettingsActivityInput): boolean {
  if (input.action !== "update") return true;
  return (input.changedFields?.length ?? 0) > 0;
}

/**
 * Record one settings mutation.
 *
 * PROPAGATES a write failure to its caller, which is what makes the failure
 * visible: each caller wraps this and logs against the resource it was
 * recording. An audit write that took the surrounding request down would make
 * the trail a liability rather than a record, so the caller swallows it after
 * logging — but a seam that swallowed it here would leave nothing to log.
 */
export async function recordSettingsActivity(
  input: SettingsActivityInput
): Promise<void> {
  // A change that must be recorded (`required`) always gets its own row,
  // written or refused here: a run's row cannot carry who made it or what it
  // found, and a run's row that fails to write fails nobody.
  if (
    !input.required &&
    worthRecording(input) &&
    (await settleSystemSettingsWrite(input))
  ) {
    return;
  }
  const actor = recordableActor(input.actor);
  if (!actor) {
    if (input.required) {
      throw NextlyError.internal({
        logContext: { reason: "activity-actor-missing" },
      });
    }
    return;
  }
  if (!worthRecording(input)) return;

  const service = activityLogServiceFor(input);
  if (service === undefined) return;

  // Deliberately NOT wrapped in a catch here. A rejection has to reach the
  // caller's own handler, which logs it against the resource being recorded —
  // swallowing it at this seam would make a trail that stopped being written
  // invisible, which is worse than the failure it hides. Callers own the
  // never-throw guarantee and the log line that goes with it.
  const write = input.required
    ? service.logActivityOrThrow.bind(service)
    : service.logActivity.bind(service);
  await write({
    actorType: actor.type,
    userId: actor.id,
    attribution: actor.attribution,
    action: input.action,
    collection: input.collection,
    entryId: input.entityId,
    // Stated rather than left to the registry: an upgraded install may hold a
    // real collection under this same namespace, and the feed must not treat a
    // credential rotation as a document in it.
    subjectKind: "settings",
    entryTitle: input.entityTitle,
    metadata: settingsRowFacts(input),
  });
}

/**
 * The activity service the host registered, or `undefined` when it registered
 * none. Absent registration is a boot-time fact about how the host assembled
 * its container, not a write that failed; an entry that must be written
 * cannot be, so its action is refused.
 */
function activityLogServiceFor(
  input: Pick<SettingsActivityInput, "required">
): ActivityLogService | undefined {
  try {
    return container.get<ActivityLogService>("activityLogService");
  } catch (error) {
    if (input.required) {
      throw NextlyError.internal({
        cause: error instanceof Error ? error : undefined,
        logContext: { reason: "activity-log-unavailable" },
      });
    }
    return undefined;
  }
}

/** The verb a run counts a settings change as. */
const RUN_VERBS: Readonly<Record<RecordedActivityAction, RunWriteVerb>> = {
  create: "created",
  update: "updated",
  delete: "deleted",
  read: "read",
};

/**
 * A settings change the trail gives no row of its own: counted into the run
 * it was made in, or, for the site's own change outside any run, the one
 * System row its place gets this start. `true` when settled here. Never asked
 * of a change that must be recorded (`required`), which gets its own row.
 */
async function settleSystemSettingsWrite(
  input: SettingsActivityInput
): Promise<boolean> {
  const verb = RUN_VERBS[input.action];
  const run = currentSystemRun();
  if (run !== undefined) {
    // Once the change commits: a settings change made inside an enclosing
    // transaction that then rolls back changed nothing the run may claim.
    await countRunWrite(run, verb, input.collection);
    return true;
  }
  if (!isSystemActor(input.actor)) return false;
  const service = activityLogServiceFor(input);
  if (service === undefined) return true;
  await recordSystemWriteOnce(
    `settings:${input.collection}:${verb}`,
    { verb, collection: input.collection },
    // The row's own transaction joins one the flow holds open, and goes back
    // with it; outside one, it stands once written.
    row => service.logActivityOrThrow(row)
  );
  return true;
}

/**
 * The metadata a settings row keeps: the facts its namespace declares
 * (`SETTINGS_ACTIVITY_KINDS`), the changed field names among them, and
 * nothing else. A fact the namespace does not declare is dropped and the drop
 * reported, naming the namespace; the row is still written. A namespace that
 * declares nothing keeps no facts.
 */
function settingsRowFacts(
  input: SettingsActivityInput
): Record<string, unknown> {
  const facts = isSettingsActivityNamespace(input.collection)
    ? SETTINGS_ACTIVITY_KINDS[input.collection].facts
    : [];
  return (
    keepDeclaredFacts(
      {
        ...input.metadata,
        ...(input.changedFields && input.changedFields.length > 0
          ? { changedFields: [...input.changedFields] }
          : {}),
      },
      facts,
      { trail: "activity", kind: input.collection }
    ) ?? {}
  );
}

/**
 * The top-level field names a change touched.
 *
 * Compared as JSON so a nested object is judged by content rather than by
 * identity, which would report every update as a change.
 */
export function changedTopLevelFields(
  previous: Record<string, unknown>,
  incoming: Record<string, unknown>
): string[] {
  const changed: string[] = [];
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    if (JSON.stringify(previous[key]) !== JSON.stringify(value)) {
      changed.push(key);
    }
  }
  return changed;
}
