/**
 * What the Instructions page's Save changes sends: each part that changed,
 * to the route that owns it. A refusal is handed back for the part to say;
 * the instructions' removals and saves are each sent whatever another met.
 *
 * @module admin/client/instructions-writes
 */
import { writePluginRoute } from "@nextlyhq/plugin-sdk/admin";

import {
  AI_PACKAGE,
  AI_ROUTES,
  type ContentTypeView,
  type InstructionTargetView,
} from "../contract";

import {
  instructionWrites,
  targetName,
  withWrites,
  type DraftInstruction,
  type DraftPart,
  type InstructionsDraft,
} from "./instructions-model";
import { refusalOf } from "./writes";

/** A route of the package's, written as the page sends it. */
function write(
  method: "PUT" | "DELETE",
  path: string,
  body?: unknown
): Promise<unknown> {
  return writePluginRoute({
    plugin: AI_PACKAGE,
    path,
    method,
    ...(body === undefined ? {} : { body }),
  });
}

/** What sending one part came to: why it was refused, if it was, and what the server now holds of it. */
export interface PartResult {
  readonly refused: string | null;
  /** The part as the server holds it after the writes that were taken; empty when none was. */
  readonly kept: Partial<InstructionsDraft>;
}

/**
 * The instructions' changes: each removal, then each save, every one sent
 * whatever another met. The first refusal is said, naming its instruction;
 * the writes that were taken are kept, so a retry sends only what is still
 * owed, even before the instructions are read again.
 */
async function sendInstructions(
  base: readonly DraftInstruction[],
  draft: readonly DraftInstruction[],
  types: readonly ContentTypeView[]
): Promise<PartResult> {
  const { saves, removals } = instructionWrites(base, draft);
  let refused: string | null = null;
  const attempt = async (
    target: { collection: string; field: string | null },
    send: () => Promise<unknown>
  ): Promise<boolean> => {
    try {
      await send();
      return true;
    } catch (error) {
      refused ??= `The instruction for ${targetName(types, target)}: ${refusalOf(error)}`;
      return false;
    }
  };
  const removed: InstructionTargetView[] = [];
  for (const target of removals) {
    const taken = await attempt(target, () =>
      write(
        "DELETE",
        `${AI_ROUTES.instructionItem}?${AI_ROUTES.instructionTarget(target)}`
      )
    );
    if (taken) removed.push(target);
  }
  const saved: DraftInstruction[] = [];
  for (const each of saves) {
    const taken = await attempt(each, () =>
      write("PUT", AI_ROUTES.instructionItem, {
        collection: each.collection,
        ...(each.field === null ? {} : { field: each.field }),
        text: each.text,
      })
    );
    if (taken) saved.push(each);
  }
  return {
    refused,
    kept: {
      instructions: withWrites(base, { saves: saved, removals: removed }),
    },
  };
}

/** The draft's value of a part sent whole. */
function wholePart(
  part: Exclude<DraftPart, "instructions">,
  draft: InstructionsDraft
): Partial<InstructionsDraft> {
  if (part === "brand-voice") return { brandVoice: draft.brandVoice };
  if (part === "protected-terms") {
    return { protectedTerms: draft.protectedTerms };
  }
  return { neverSend: draft.neverSend };
}

/** Sends one part of the draft to its route, saying what came of it. */
export async function sendPart(
  part: DraftPart,
  base: InstructionsDraft,
  draft: InstructionsDraft,
  types: readonly ContentTypeView[]
): Promise<PartResult> {
  if (part === "instructions") {
    return sendInstructions(base.instructions, draft.instructions, types);
  }
  try {
    if (part === "brand-voice") {
      await write("PUT", AI_ROUTES.brandVoice, { text: draft.brandVoice });
    } else if (part === "protected-terms") {
      await write("PUT", AI_ROUTES.protectedTerms, {
        terms: draft.protectedTerms,
      });
    } else {
      await write("PUT", AI_ROUTES.neverSend, { fields: draft.neverSend });
    }
    return { refused: null, kept: wholePart(part, draft) };
  } catch (error) {
    return { refused: refusalOf(error), kept: {} };
  }
}
