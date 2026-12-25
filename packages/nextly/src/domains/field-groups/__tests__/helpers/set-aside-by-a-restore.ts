/**
 * A site restore of an entry whose languages hold waiting changes: each is kept in the entry's
 * history as a version of its own language, named as the restore's undo point.
 */
import { randomUUID } from "node:crypto";

import { expect } from "vitest";

import type { TestNextly } from "../../../../plugins/test-nextly";
import {
  prepareRestore,
  restoreEntry,
} from "../../../data/restore-write/restore-entry";

import type { Doc } from "./document-requests";
import type { Requests } from "./waiting-notes";

/** Restores the entry at `path` to its title alone, and gives each language's kept version. */
export async function setAsideByARestore(
  t: TestNextly,
  { maker }: Requests,
  path: string,
  locales: readonly string[]
): Promise<Map<string, string>> {
  const [, slug, , id] = path.split("/");
  const now = new Date();
  const entry = {
    kind: "collection" as const,
    slug,
    id,
    createdAt: now,
    updatedAt: now,
    createdBy: null,
    status: "published",
    firstPublishedAt: now,
    revision: 9,
    changedAt: now,
    changedBy: null,
    values: { slug: `restored-${id}` },
    languages: Object.fromEntries(
      locales.map(locale => [
        locale,
        {
          values: { title: `restored ${locale}` },
          status: "published",
          revision: 5,
          updatedAt: now,
          changedAt: now,
          changedBy: null,
        },
      ])
    ),
  };
  await prepareRestore([entry]);
  expect(
    await t.adapter.transaction(tx =>
      restoreEntry(tx, entry, {
        runId: randomUUID(),
        person: { id: "notes-maker", name: "Maker" },
      })
    )
  ).toEqual({ restored: true, id });
  const { json } = await maker.send("GET", `${path}/versions?limit=100`);
  const listed = (json.items ?? json.data) as Doc[];
  return new Map(
    listed
      .filter(({ label }) => label === "Before restore")
      .map(({ locale, versionNo }) => [
        String(locale),
        `${path}/versions/${String(versionNo)}`,
      ])
  );
}
