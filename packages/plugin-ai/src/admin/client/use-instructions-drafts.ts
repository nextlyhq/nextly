/**
 * The Instructions page's reads and the draft it edits. The draft is kept
 * beside its base: every part as the page last brought it up to date with
 * the server. What changed is what differs from the base. A fresh answer is
 * folded in part by part: a part left as the base holds it takes the new
 * value, so a change someone else saved meanwhile is shown, never undone by
 * the next save; a part edited here stays as typed. A save moves the base of
 * each part that saved to what was sent.
 *
 * @module admin/client/use-instructions-drafts
 */
import type { PluginRouteRead } from "@nextlyhq/plugin-sdk/admin";
import { useState, type Dispatch, type SetStateAction } from "react";

import {
  AI_ROUTES,
  type ContentView,
  type InstructionsAnswer,
  type NeverSendAnswer,
} from "../contract";

import {
  draftOf,
  reconciled,
  withParts,
  type DraftPart,
  type InstructionsDraft,
} from "./instructions-model";
import { isFresh, useAIRead } from "./reads";

/** The draft, its base, and the answers last folded into them. */
export interface Drafts {
  readonly base: InstructionsDraft;
  readonly draft: InstructionsDraft;
  readonly instructions: InstructionsAnswer;
  /** The never-send answer last folded in; null until it is first read. */
  readonly neverSend: NeverSendAnswer | null;
}

/** The page's reads, and the drafts once the instructions have been read. */
export interface InstructionsReads {
  readonly instructions: PluginRouteRead<InstructionsAnswer>;
  readonly neverSend: PluginRouteRead<NeverSendAnswer>;
  readonly content: PluginRouteRead<ContentView>;
  readonly drafts: Drafts | null;
  readonly setDrafts: Dispatch<SetStateAction<Drafts | null>>;
}

/** The parts the instructions route answers. */
const TEXT_PARTS: readonly DraftPart[] = [
  "brand-voice",
  "protected-terms",
  "instructions",
];

/** The drafts with an instructions answer folded in: the first one starts them. */
function withInstructions(
  drafts: Drafts | null,
  answer: InstructionsAnswer
): Drafts {
  const read = draftOf(answer, drafts?.base.neverSend ?? []);
  if (drafts === null) {
    return { base: read, draft: read, instructions: answer, neverSend: null };
  }
  return {
    ...drafts,
    base: withParts(drafts.base, read, TEXT_PARTS),
    draft: reconciled(drafts.base, drafts.draft, read, TEXT_PARTS),
    instructions: answer,
  };
}

/** The drafts with a never-send answer folded in. */
function withNeverSend(drafts: Drafts, answer: NeverSendAnswer): Drafts {
  const read: InstructionsDraft = {
    ...drafts.base,
    neverSend: answer.fields.map(({ collection, field }) => ({
      collection,
      field,
    })),
  };
  return {
    ...drafts,
    base: read,
    // Before the first answer the list is empty in both, so it is taken whole.
    draft: reconciled(drafts.base, drafts.draft, read, ["never-send"]),
    neverSend: answer,
  };
}

/** `base` with each part that saved as it was sent. */
export function afterSave(
  base: InstructionsDraft,
  sent: InstructionsDraft,
  saved: readonly DraftPart[]
): InstructionsDraft {
  return withParts(base, sent, saved);
}

/**
 * The page's reads, and its drafts once the instructions have been read.
 * An answer is folded in only once it is fresh (finished, not failed, not
 * waiting offline), and each answer once.
 */
export function useInstructionsDrafts(): InstructionsReads {
  const instructions = useAIRead<InstructionsAnswer>(AI_ROUTES.instructions, {
    fresh: true,
  });
  const neverSend = useAIRead<NeverSendAnswer>(AI_ROUTES.neverSend, {
    fresh: true,
  });
  const content = useAIRead<ContentView>(AI_ROUTES.contentView);
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  let next = drafts;
  if (
    instructions.data !== undefined &&
    isFresh(instructions) &&
    next?.instructions !== instructions.data
  ) {
    next = withInstructions(next, instructions.data);
  }
  if (
    next !== null &&
    neverSend.data !== undefined &&
    isFresh(neverSend) &&
    next.neverSend !== neverSend.data
  ) {
    next = withNeverSend(next, neverSend.data);
  }
  if (next !== drafts) setDrafts(next);
  return { instructions, neverSend, content, drafts: next, setDrafts };
}
