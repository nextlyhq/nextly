/**
 * How an operation that saves drafts only (`savesDraftsOnly`), a plugin's own above all, changes an
 * entry: by the one change of a draft there is, `content.update`'s, handed to it as
 * `context.drafts`. The entry is opened, looked at and saved there, so every such operation asks the
 * same of a change and says no in the same words: the person's right to that collection, the
 * revision, somebody who has the entry open in the admin, a save that visitors would see at once,
 * everything wrong with the values, and a text that couldn't be had back.
 *
 * The person's right is asked for each call, as the access step asks it of `content.update`: an
 * operation judged on one permission of its plugin's may be asked for an entry of another
 * collection, or of one whose own rule says more than that permission does.
 *
 * The changes themselves are loaded when one is first asked for.
 *
 * @module operations/run/drafts
 * @experimental
 */
import { NextlyError } from "../../errors/nextly-error";
import type {
  OperationContext,
  OperationDraftChange,
  OperationDraftsContext,
  OperationDraftTarget,
  OperationRunContext,
} from "../definition";

import { accessFor } from "./access";
import { refusal } from "./refusal";
import type { OperationRunRequest } from "./request";

/** Refuses a change of the entry `target` names to somebody who may not make it. */
type MayChange = (target: OperationDraftTarget) => Promise<void>;

/** Each drafts context's question of who may change what, kept beside it until a phase begins. */
const ASKED_OF = new WeakMap<OperationDraftsContext, MayChange>();

/** The operation whose access step, look and save these are. */
const THE_CHANGE = "content.update";

const notYet = (): Promise<never> =>
  Promise.reject(
    NextlyError.internal({ logContext: { reason: "drafts-outside-a-phase" } })
  );

/**
 * The drafts an operation is handed for a run asked for as `request` says, for a phase to hold to
 * its own handle (`heldDrafts`): until then they answer no call.
 */
export function draftsFor(
  command: readonly string[],
  request: Pick<OperationRunRequest, "door" | "caller">
): OperationDraftsContext {
  const unheld: OperationDraftsContext = {
    open: notYet,
    plan: notYet,
    save: notYet,
  };
  const drafts = Object.freeze(unheld);
  ASKED_OF.set(drafts, async ({ collection }) => {
    const { CONTENT_OPERATIONS } = await import("../core/content");
    const change = CONTENT_OPERATIONS.find(({ id }) => id === THE_CHANGE);
    if (change === undefined) {
      throw NextlyError.internal({
        logContext: { reason: "drafts-without-content-update" },
      });
    }
    const answer = await accessFor(
      // Judged as that change, and refused as the command that was run.
      { ...change, command },
      request.door,
      request.caller,
      { input: { collection } }
    );
    if (answer.kind === "refused") throw refusal(answer.error);
  });
  return drafts;
}

/** The values are of the plugin's own types, which judge them as they do in a save. */
const BY_ITS_OWN_TYPES = { typesToldOfSave: true } as const;

/** What `content.update` is given for a change of `target`. */
const inputOf = ({
  collection,
  id,
  rev,
  locale,
}: OperationDraftTarget) => ({
  collection,
  id,
  rev,
  ...(locale === undefined ? {} : { locale }),
});

/**
 * `drafts` as one phase of a run uses them, on `context`, whose handle is held to that phase. A plan
 * reads only, so it saves nothing.
 */
export function heldDrafts(
  drafts: OperationDraftsContext,
  phase: "plan" | "run",
  context: OperationContext | OperationRunContext
): OperationDraftsContext {
  const mayChange = ASKED_OF.get(drafts);
  if (mayChange === undefined) return drafts;
  const asked = async (target: OperationDraftTarget) => {
    await mayChange(target);
    return import("../core/content/write");
  };
  const held: OperationDraftsContext = {
    open: async (target: OperationDraftTarget) =>
      (await asked(target)).openDraft(context, inputOf(target)),
    plan: async (change: OperationDraftChange) =>
      (await asked(change)).planSave(
        context,
        { ...inputOf(change), fields: change.fields },
        BY_ITS_OWN_TYPES
      ),
    save: async (change: OperationDraftChange) => {
      if (phase === "plan") {
        throw NextlyError.internal({
          logContext: { reason: "plan-saved-a-draft" },
        });
      }
      const saved = await (
        await asked(change)
      ).saveContent(
        { ...context, plan: "plan" in context ? context.plan : null },
        { ...inputOf(change), fields: change.fields },
        BY_ITS_OWN_TYPES
      );
      const { _rev, goesLiveAt, changed, adminPath } = saved;
      return {
        // `not yet` is a dry run's, which never comes here.
        saved: saved.saved === "draft" ? "draft" : "nothing",
        ...(_rev === undefined ? {} : { _rev }),
        ...(goesLiveAt === undefined ? {} : { goesLiveAt }),
        changed,
        adminPath,
      };
    },
  };
  return Object.freeze(held);
}
