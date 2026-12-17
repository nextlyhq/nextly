/**
 * The files a submission's answers name, as an archive moves them.
 *
 * A file answer is the id of one of the visitor's files (`form-files`), or a
 * list of them; a submission from before visitors' files were private names
 * a media item's id instead (`utils/upload-rules`, `fileIdsOf`). Which of a
 * submission's answers are file answers is said by its form, which a visit
 * of the answers alone cannot read, so every answer that is an id, or a list
 * of ids, is offered as each in turn: an import knows the ids of what it
 * brought, and an answer naming nothing it brought is left as it was.
 *
 * @module archive/file-answers
 */
import type { PluginReferenceShape } from "@nextlyhq/plugin-sdk";

import { FORM_FILES_SLUG } from "../collections/files";

/** An entry's id: a UUID, as every collection here keys its entries. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type At = Parameters<PluginReferenceShape["visit"]>[1];

/** One id, as the import gave the file or media item it names. */
function movedId(value: string, at: At): string | undefined {
  if (!ID.test(value)) return undefined;
  return (
    at({ collection: FORM_FILES_SLUG, id: value }) ??
    at({ collection: "media", id: value })
  );
}

/** One answer, its ids moved: an id, or a list holding ids. */
function movedAnswer(answer: unknown, at: At): unknown {
  if (typeof answer === "string") return movedId(answer, at) ?? answer;
  if (!Array.isArray(answer)) return answer;
  let changed = false;
  const out = answer.map((item: unknown) => {
    if (typeof item !== "string") return item;
    const next = movedId(item, at);
    if (next === undefined) return item;
    changed = true;
    return next;
  });
  return changed ? out : answer;
}

/** A submission's `data`: each answer's file ids, moved. */
export const fileAnswers: PluginReferenceShape = {
  visit(value, at) {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return value;
    }
    let changed = false;
    const out: Array<[string, unknown]> = [];
    for (const [name, answer] of Object.entries(value)) {
      const next = movedAnswer(answer, at);
      if (next !== answer) changed = true;
      out.push([name, next]);
    }
    // Built from pairs, so an answer named `__proto__` stays an answer.
    return changed ? Object.fromEntries(out) : value;
  },
};
