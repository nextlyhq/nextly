/** The waiting change of a document as the database keeps it, one part each: read, and written. */
import type { TestNextly } from "../../../../plugins/test-nextly";
import { VERSIONS_TABLE } from "../../../../schemas/versions/types";
import { parsedValue } from "../../../../shared/lib/json-column-value";

import type { Doc } from "./document-requests";

type Row = {
  id: string;
  scopeSlug: string;
  entryId: string;
  locale: string | null;
  draftKey: string | null;
  versionNo: number | null;
  snapshot: unknown;
};

async function partsOf(t: TestNextly, path: string): Promise<Row[]> {
  const [, slug, , entryId] = path.split("/");
  const rows = await t.adapter.select<Row>(VERSIONS_TABLE, {});
  return rows.filter(
    row =>
      row.scopeSlug === slug &&
      (entryId === undefined || row.entryId === entryId) &&
      row.draftKey !== null &&
      row.draftKey !== undefined
  );
}

/** Every part of the waiting change of the document at `path`, as stored, by its language. */
export async function storedParts(
  t: TestNextly,
  path: string
): Promise<Map<string | null, Doc>> {
  return new Map(
    (await partsOf(t, path)).map(({ locale, snapshot }) => [
      locale,
      parsedValue(snapshot) as Doc,
    ])
  );
}

async function storeInRow(t: TestNextly, row: Row, values: Doc): Promise<void> {
  await t.adapter.update(
    VERSIONS_TABLE,
    {
      snapshot: JSON.stringify({
        ...(parsedValue(row.snapshot) as Doc),
        ...values,
      }),
    },
    { and: [{ column: "id", op: "=", value: row.id }] }
  );
}

/** Stores `values` in the part `locale` keeps, over what it holds. */
export async function storeInPart(
  t: TestNextly,
  path: string,
  locale: string,
  values: Doc
): Promise<void> {
  const part = (await partsOf(t, path)).find(row => row.locale === locale);
  if (part === undefined) throw new Error(`nothing waits in ${locale}`);
  await storeInRow(t, part, values);
}

/** The version at `path` as the database keeps it. */
export async function storedVersion(
  t: TestNextly,
  path: string
): Promise<Row & { snapshot: Doc }> {
  const [document, versionNo] = path.split("/versions/");
  const [, slug, , entryId] = document.split("/");
  const rows = await t.adapter.select<Row>(VERSIONS_TABLE, {});
  const version = rows.find(
    row =>
      row.scopeSlug === slug &&
      (entryId === undefined || row.entryId === entryId) &&
      String(row.versionNo) === versionNo
  );
  if (version === undefined) throw new Error(`no version at ${path}`);
  return { ...version, snapshot: parsedValue(version.snapshot) as Doc };
}

/** Stores `values` in the version at `path`, over what it holds. */
export async function storeInVersion(
  t: TestNextly,
  path: string,
  values: Doc
): Promise<void> {
  await storeInRow(t, await storedVersion(t, path), values);
}

/** Moves the value the version at `path` holds under `from` to `to`, as it is stored. */
export async function moveInVersion(
  t: TestNextly,
  path: string,
  from: string,
  to: string
): Promise<void> {
  const held = (await storedVersion(t, path)).snapshot[from];
  await storeInVersion(t, path, { [from]: null, [to]: held });
}
