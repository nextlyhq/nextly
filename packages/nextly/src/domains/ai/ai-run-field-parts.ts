/**
 * The refusal of an AI result for a field whose parts have edit rules of
 * their own, asked where a run is admitted (before the provider is asked)
 * and where its draft is saved (before anything is written).
 *
 * @module domains/ai/ai-run-field-parts
 */
import { NextlyError } from "../../errors/nextly-error";
import { fieldPartsHaveEditRules } from "../../plugins/field-parts-rules";

/**
 * Refuses an AI result for any of `names` in `collection` whose parts have
 * edit rules of their own ({@link fieldPartsHaveEditRules}): a field group's
 * fields the save judges by itself, keeping a refused part as stored while
 * it saves the rest, which the write check before the save doesn't ask. An
 * AI result is stored whole, or not at all.
 *
 * TODO: goes away once core judges field-group child rules through its
 * per-field write refusals (`entryWriteRefusals`), when the write check
 * before the save judges them too.
 *
 * @throws NextlyError (`FORBIDDEN`) naming the fields, never a value.
 */
export async function refuseRuledFieldParts(
  collection: string,
  names: readonly string[]
): Promise<void> {
  const ruled: string[] = [];
  for (const name of names) {
    if (await fieldPartsHaveEditRules({ collection, field: name })) {
      ruled.push(name);
    }
  }
  if (ruled.length === 0) return;
  throw new NextlyError({
    code: "FORBIDDEN",
    publicMessage:
      "AI can't fill this field yet, because some of its parts have their own edit rules.",
    logContext: { reason: "ai-field-parts-ruled", collection, fields: ruled },
  });
}
