/**
 * What a command says when a word names no collection or Single: the word as typed, which kind of
 * name it was taken for, and the nearest names the caller may use instead, so a typo is corrected
 * in one step (`UnknownNamePublicData`).
 *
 * Only a name the caller may read is ever offered. The names the project knows are passed through
 * the read filter (`readableSlugAllowlist`) before any is compared with the word, so a name the
 * caller cannot see is never offered, not even as the nearest: otherwise mistyping would be a way
 * to learn what exists. Without a caller to judge, or where the filter allows nothing, nothing is
 * offered.
 *
 * Near is the CLI's one rule for a misspelt word (`nearestNames`).
 *
 * @module cli/render/unknown-name
 * @experimental
 */
import type { ReadAccessCaller } from "../../auth/entity-read-access";
import type { UnknownNamePublicData } from "../../errors/public-data";
import { readableSlugAllowlist } from "../../services/lib/readable-slug-allowlist";

import { nearestNames } from "./nearest-names";

/**
 * The refusal data for `word`, taken as a name of `kind` that the project does not have: the
 * nearest of `known` (the names the project has) that `caller` may read. The read filter is asked
 * before any name is compared, and a name it does not allow is never offered.
 */
export async function unknownNameData(args: {
  word: string;
  kind: "collection" | "single";
  known: readonly string[];
  caller: ReadAccessCaller | undefined;
}): Promise<UnknownNamePublicData> {
  // A filter that cannot answer allows nothing: a suggestion is a courtesy, never worth showing a
  // name the caller may not read, so its failure leaves the choices empty rather than failing the
  // refusal it belongs to.
  const allowed = await readableSlugAllowlist(args.caller, args.kind).catch(
    () => undefined
  );
  const readable = new Set(allowed ?? []);
  return {
    unknown: {
      kind: args.kind,
      name: args.word,
      choices: nearestNames(
        args.word,
        args.known.filter(name => readable.has(name))
      ),
    },
  };
}
