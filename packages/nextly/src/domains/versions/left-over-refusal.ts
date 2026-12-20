/**
 * What a publish refused over left-over text (`left-over-text`) tells the person who asked.
 *
 * @module domains/versions/left-over-refusal
 */

import type { FieldNameReader } from "./shared-publish-base";

const SETTLES =
  "An earlier restore of this group can't be published as it is. Restore the version again, or type the text in and save, then publish.";
const OR_ALONE =
  "Or publish your language without the shared fields: they wait for a language you can't change.";

/**
 * The refusal's message, and which of the languages it is over it may name: those the person may
 * read the document in. Publishing without the shared fields is offered only to someone who can
 * settle none of those languages themselves, since it leaves the restored text where it was.
 */
export async function leftOverTold(
  reader: FieldNameReader & { entryId: string },
  locales: readonly string[]
): Promise<{ message: string; locales: string[] }> {
  // Loaded when a publish is refused: it reaches the services, which reach this module.
  const { mayUpdateIn, readDocumentIn } = await import(
    "../i18n/pipeline/document-access"
  );
  const document =
    reader.kind === "single"
      ? { kind: reader.kind, slug: reader.slug }
      : { kind: reader.kind, slug: reader.slug, id: reader.entryId };
  const caller = {
    user: reader.user as Parameters<typeof mayUpdateIn>[1]["user"],
    authenticatedScope: reader.authenticatedScope,
    overrideAccess: reader.overrideAccess === true,
  };
  const named: string[] = [];
  let settlesNone = true;
  for (const locale of locales) {
    if (await readDocumentIn(document, caller, locale)) named.push(locale);
    if (await mayUpdateIn(document, caller, locale)) settlesNone = false;
  }
  return {
    message: settlesNone ? `${SETTLES} ${OR_ALONE}` : SETTLES,
    locales: named,
  };
}
