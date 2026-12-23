/**
 * What the Instructions page's Save changes sends: each part that changed,
 * to the route that owns it. A refusal is handed back for the part to say;
 * the instructions' removals and saves are each sent whatever another met.
 *
 * @module admin/client/instructions-writes
 */
import { writePluginRoute } from "@nextlyhq/plugin-sdk/admin";

import { AI_PACKAGE, AI_ROUTES, type ContentTypeView } from "../contract";

import {
  instructionWrites,
  targetName,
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

/**
 * The instructions' changes: each removal, then each save, every one sent
 * whatever another met. The first refusal is said, naming its instruction.
 */
async function sendInstructions(
  read: readonly DraftInstruction[],
  draft: readonly DraftInstruction[],
  types: readonly ContentTypeView[]
): Promise<string | null> {
  const { saves, removals } = instructionWrites(read, draft);
  let refused: string | null = null;
  const attempt = async (
    target: { collection: string; field: string | null },
    send: () => Promise<unknown>
  ) => {
    try {
      await send();
    } catch (error) {
      refused ??= `The instruction for ${targetName(types, target)}: ${refusalOf(error)}`;
    }
  };
  for (const target of removals) {
    await attempt(target, () =>
      write(
        "DELETE",
        `${AI_ROUTES.instructionItem}?${AI_ROUTES.instructionTarget(target)}`
      )
    );
  }
  for (const each of saves) {
    await attempt(each, () =>
      write("PUT", AI_ROUTES.instructionItem, {
        collection: each.collection,
        ...(each.field === null ? {} : { field: each.field }),
        text: each.text,
      })
    );
  }
  return refused;
}

/** Sends one part of the draft to its route: null when taken, else why not. */
export async function sendPart(
  part: DraftPart,
  read: InstructionsDraft,
  draft: InstructionsDraft,
  types: readonly ContentTypeView[]
): Promise<string | null> {
  if (part === "instructions") {
    return sendInstructions(read.instructions, draft.instructions, types);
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
    return null;
  } catch (error) {
    return refusalOf(error);
  }
}
