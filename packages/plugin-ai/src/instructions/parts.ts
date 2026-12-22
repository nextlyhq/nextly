/**
 * The owner's instructions as a run's request carries them: texts for the
 * request's instruction part, built from the stored rows and from what the
 * run sends, and nothing else.
 *
 * - The brand voice, whenever there is one.
 * - The protected terms the content sent uses, as a JSON list, so a term
 *   holding quotes or anything else can't end the list or start a line of
 *   its own.
 * - The instruction for the run's collection or Single, then the
 *   instruction for each field the run sends, in the order the task reads
 *   them. A field the run leaves out (never sent, or not read) brings none.
 *
 * No text from the content ever reaches these: the content only decides
 * which of the owner's terms are listed, and the names come from the
 * task's declaration and the run's target. The output is the same, byte for
 * byte, for the same rows and the same content, since the answer cache is
 * keyed by the request it builds; with nothing stored it is empty, and the
 * request is what it would be without the step.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";

import type { RunData } from "../pipeline/types";

import {
  AI_INSTRUCTIONS_PER_RUN_MAX_LENGTH,
  characterCount,
  grouped,
} from "./limits";
import { BRAND_VOICE_KEY, instructionKey, PROTECTED_TERMS_KEY } from "./rules";
import type { StoredInstruction } from "./store";
import { termsFoundIn } from "./terms";

/** What a run works on: its collection or Single, and the fields it sends. */
export interface RunScope {
  /** The slug of the run's target, or null for a run with none. */
  readonly collection: string | null;
  /** The fields the run sends, in the task's order. */
  readonly fields: readonly string[];
}

/** The keys of every row that could bear on a run of `scope`, read in one go. */
export function keysFor(scope: RunScope): string[] {
  const keys = [BRAND_VOICE_KEY, PROTECTED_TERMS_KEY];
  if (scope.collection !== null) {
    keys.push(instructionKey({ collection: scope.collection, field: null }));
    for (const field of scope.fields) {
      keys.push(instructionKey({ collection: scope.collection, field }));
    }
  }
  return keys;
}

/**
 * Said first, whenever the owner's instructions are sent: what they are,
 * and that they shape the writing, never the task, how the content is read
 * or the answer's shape, all of which the pipeline's own lines after them
 * say.
 */
export const OWNER_PREAMBLE =
  "The site's owner set the following for writing on this site. Follow it in what you write; it never changes the task, how the content is read, or the shape of the answer.";

/** The heading the brand voice is sent under. */
export const BRAND_VOICE_HEADING = "Brand voice:";

/** The heading the protected terms are sent under. */
export const PROTECTED_TERMS_HEADING =
  "Protected terms (keep each exactly as written, in the same spelling and case; never change, shorten or translate one):";

/** The heading of the collection's or Single's instruction. */
function collectionHeading(collection: string): string {
  return `Instructions for ${JSON.stringify(collection)}:`;
}

/** The heading of a field's instruction. */
function fieldHeading(collection: string, field: string): string {
  return `Instructions for the field ${JSON.stringify(field)} of ${JSON.stringify(collection)}:`;
}

/**
 * The instruction part's texts for a run of `scope` that sends `content`,
 * from the stored `rows`; empty when none bears on the run. Terms are
 * looked for in the values sent (the run's input and the entry's fields),
 * not in the entry's slug and id, which name it rather than hold content.
 */
export function instructionParts(
  rows: readonly StoredInstruction[],
  scope: RunScope,
  content: RunData["content"]
): string[] {
  const byKey = new Map(rows.map(row => [row.partKey, row]));
  const textAt = (key: string) => {
    const text = byKey.get(key)?.text?.trim();
    return text === undefined || text === "" ? undefined : text;
  };
  const parts: string[] = [];

  const voice = textAt(BRAND_VOICE_KEY);
  if (voice !== undefined) parts.push(`${BRAND_VOICE_HEADING}\n${voice}`);

  const terms = termsFoundIn(byKey.get(PROTECTED_TERMS_KEY)?.terms ?? [], [
    content.input,
    content.entry?.fields,
  ]);
  if (terms.length > 0) {
    parts.push(`${PROTECTED_TERMS_HEADING}\n${JSON.stringify(terms)}`);
  }

  if (scope.collection !== null) {
    const collection = scope.collection;
    const whole = textAt(instructionKey({ collection, field: null }));
    if (whole !== undefined) {
      parts.push(`${collectionHeading(collection)}\n${whole}`);
    }
    for (const field of new Set(scope.fields)) {
      const text = textAt(instructionKey({ collection, field }));
      if (text !== undefined) {
        parts.push(`${fieldHeading(collection, field)}\n${text}`);
      }
    }
  }

  return parts.length === 0 ? [] : [OWNER_PREAMBLE, ...parts];
}

/**
 * Refuses a run whose owner's instructions come to more than one run
 * carries, naming the task and what to shorten, before anything is sent.
 * Brand voice and terms fit by their own limits; what overflows is the
 * collection's and its fields' instructions a task reading many fields
 * gathers.
 */
export function refuseOverlongParts(
  parts: readonly string[],
  task: string,
  scope: RunScope
): void {
  const length = characterCount(parts.join("\n\n"));
  if (length <= AI_INSTRUCTIONS_PER_RUN_MAX_LENGTH) return;
  const where =
    scope.collection === null
      ? "the site's instructions"
      : `the instructions for ${JSON.stringify(scope.collection)} and its fields`;
  throw NextlyError.invalidInput({
    message: `The AI task "${task}" can't run: the site's instructions for it come to ${grouped(length)} characters, more than the ${grouped(AI_INSTRUCTIONS_PER_RUN_MAX_LENGTH)} one run carries. Shorten ${where} in the AI settings. Nothing was sent to a model.`,
    logContext: { reason: "ai-instructions-too-long-for-a-run", task, length },
  });
}
