/**
 * The owner's instructions, as content: a collection the package
 * contributes, so core keeps every save's version with who made it, and an
 * export or a copy to another site carries it as it carries the site's
 * other content. One row per thing the owner writes: the brand voice, the
 * protected terms, and each instruction for a collection or Single or for a
 * field of one. Each has a history of its own.
 *
 * The collection answers no one through the generic API: the plugin's own
 * routes read and change it as the system, asking for "Use AI" or "Manage
 * AI settings" themselves, so the AI permissions alone decide, for custom
 * roles too, and the role editor shows no second set of permissions for it.
 */
import {
  defineCollection,
  json,
  select,
  text,
  textarea,
  type CollectionConfig,
} from "nextly/config";

import {
  INSTRUCTION_KINDS,
  protectedTerms,
  textProblem,
  type InstructionKind,
} from "./rules";

/**
 * The collection's slug. Not `ai` or `ai-settings`: a collection whose slug
 * is an AI permission's resource changes who holds that permission.
 */
export const AI_INSTRUCTIONS_SLUG = "ai-instructions";

/** How each kind of row is named where a person reads it. */
const KIND_LABELS: Record<InstructionKind, string> = {
  "brand-voice": "Brand voice",
  "protected-terms": "Protected terms",
  instruction: "Instruction",
};

/**
 * The text's check, in the words of the kind the write names. An update
 * that changes the text alone names none, and is held to the same limit.
 */
function checkText(value: unknown, data: Record<string, unknown>) {
  // A row with no text (the protected terms) has nothing to check here.
  if (value === undefined || value === null) return true;
  const kind = data["kind"];
  return (
    textProblem(
      kind === "brand-voice" || kind === "instruction" ? kind : "text",
      value
    ) ?? true
  );
}

/** The protected terms' check, the same one the route asks. */
function checkTerms(value: unknown) {
  if (value === undefined || value === null) return true;
  return protectedTerms(value).problem ?? true;
}

/** The instructions collection, as the plugin contributes it. */
export function instructionsCollection(): CollectionConfig {
  return defineCollection({
    slug: AI_INSTRUCTIONS_SLUG,
    labels: { singular: "AI instruction", plural: "AI instructions" },
    // History only: every save is a version, with its author, and there is
    // no draft beside the live text, since a run always reads the live one.
    versions: { drafts: false },
    // One text per site whatever its languages: a run sends the one the
    // owner wrote.
    localized: false,
    // Edited on the AI settings' Instructions screen, not the generic form.
    admin: { hidden: true },
    // Constants rather than bare `false`: access rules are validated as
    // callables. The plugin reads and writes as the system; these close
    // the generic API to everyone else.
    access: {
      create: () => false,
      read: () => false,
      update: () => false,
      delete: () => false,
    },
    fields: [
      // What the row is for: `brand-voice`, `protected-terms`, or
      // `instruction:<slug>:<field>` (the field empty for the whole
      // collection or Single). Unique, so there is one of each on every
      // database even under two saves at once.
      text({
        name: "partKey",
        label: "For",
        localized: false,
        required: true,
        unique: true,
      }),
      select({
        name: "kind",
        label: "Kind",
        required: true,
        options: INSTRUCTION_KINDS.map(value => ({
          label: KIND_LABELS[value],
          value,
        })),
      }),
      // An instruction's collection or Single, by slug, and its field.
      text({ name: "contentType", label: "Collection", localized: false }),
      text({ name: "field", label: "Field", localized: false }),
      // The brand voice or the instruction, held to its 2,000 characters by
      // the same check the routes make, whichever way a write comes.
      textarea({
        name: "text",
        label: "Text",
        localized: false,
        // No `maxLength`: core counts it in UTF-16 units, the limit counts
        // code points, and the two would disagree on an emoji.
        validate: (value, { data }) => checkText(value, data),
      }),
      // The protected terms, as a list in the owner's order.
      json({
        name: "terms",
        label: "Terms",
        validate: value => checkTerms(value),
      }),
    ],
  });
}
