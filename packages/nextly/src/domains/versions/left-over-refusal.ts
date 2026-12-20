/**
 * What a publish refused over left-over text (`left-over-text`) tells the person who asked.
 *
 * @module domains/versions/left-over-refusal
 */

import { NextlyError, type SharedFieldsConflictPublicData } from "../../errors";

import {
  sharedValuesConflict,
  type FieldNameReader,
} from "./shared-publish-base";

const OR_ALONE =
  "Or publish your language without the shared fields: they wait for a language you can't change.";

/** The refusal over left-over text in `error`, as thrown or as an adapter wrapped it. */
function refusalIn(error: unknown): NextlyError | undefined {
  const found = [error, (error as { cause?: unknown } | null)?.cause].find(
    (candidate): candidate is NextlyError =>
      NextlyError.is(candidate) &&
      (candidate.publicData as { reason?: unknown } | undefined)?.reason ===
        "restored-text-not-placed"
  );
  return found;
}

/**
 * A publish's refusal over left-over text with the languages it is over, those the person may read
 * the document in, and the way out that is open to them; `undefined` for any other error. Publishing
 * without the shared fields is offered only to someone who can settle none of those languages
 * themselves, since it leaves the restored text where it was.
 *
 * Asked once the publish's transaction has ended: it reads the person's rights through the
 * services, on a connection of their own, which a transaction on a small pool may be holding.
 */
export async function leftOverAnswered(
  error: unknown,
  reader: Omit<FieldNameReader, "grants"> & { entryId?: string }
): Promise<NextlyError | undefined> {
  const refusal = refusalIn(error);
  if (!refusal) return undefined;
  // Loaded when a publish is refused: it reaches the services, which reach this module.
  const { mayUpdateIn, readDocumentIn } = await import(
    "../i18n/pipeline/document-access"
  );
  const { kind, slug, entryId = "" } = reader;
  const document =
    kind === "single" ? { kind, slug } : { kind, slug, id: entryId };
  const caller = {
    user: reader.user as Parameters<typeof mayUpdateIn>[1]["user"],
    authenticatedScope: reader.authenticatedScope,
    overrideAccess: reader.overrideAccess === true,
  };
  const over = (refusal.logContext?.locales ?? []) as string[];
  const locales: string[] = [];
  let settlesNone = over.length > 0;
  for (const locale of over) {
    if (await readDocumentIn(document, caller, locale)) locales.push(locale);
    if (await mayUpdateIn(document, caller, locale)) settlesNone = false;
  }
  return NextlyError.conflict({
    reason: "state",
    message: settlesNone
      ? `${refusal.publicMessage} ${OR_ALONE}`
      : refusal.publicMessage,
    data: {
      ...(refusal.publicData as SharedFieldsConflictPublicData),
      locales,
    },
    logContext: refusal.logContext,
  });
}

/** {@link sharedValuesConflict} for a publish whose transaction has ended, told in full. */
export async function sharedConflictAnswered(
  args: Parameters<typeof sharedValuesConflict>[0]
): Promise<NextlyError> {
  const refusal = await sharedValuesConflict(args);
  return (await leftOverAnswered(refusal, args)) ?? refusal;
}
