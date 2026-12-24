/**
 * What a translation request names, an entry's and a Single's alike: the field and the language a
 * source-change read and a "Keep current" name, the language a translation-units read and a
 * suggestion's acceptance or dismissal name, and what each body carries. Kept apart from the
 * handlers that read them, so the REST operations table documents the same schemas without
 * importing the handlers.
 *
 * @module dispatcher/handlers/translation-request-bodies
 */
import { z } from "zod";

/** One translated field, as a request names it. */
export const FieldNamed = z.object({
  locale: z.string().min(1).max(64),
  field: z.string().min(1).max(255),
});

const Fingerprint = z.string().regex(/^[0-9a-f]{64}$/);

/** The body of a "Keep current": the field, and what the person was shown of it and its source. */
export const KeepCurrentBody = FieldNamed.extend({
  valueFingerprint: Fingerprint,
  sourceFingerprint: Fingerprint,
}).strict();

/** The language a request's units are in. */
export const LanguageNamed = FieldNamed.pick({ locale: true });

/** The body of a dismissal: the language the suggestion is in. */
export const DismissBody = LanguageNamed.strict();

/** The body of an acceptance: the same, with the text the person changed the suggestion to. */
export const AcceptBody = LanguageNamed.extend({
  value: z.unknown().optional(),
}).strict();
