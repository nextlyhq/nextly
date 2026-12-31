/**
 * A version restore of a field-group list whose instances were saved before instances carried
 * ids is never refused for them: the restore keeps what the system holds (`restorePolicyOf`). The
 * check of what the restore changes in the shared part, asked while another language is live,
 * judges the field groups as the save stores them and refuses nothing of its own, so a restore
 * beside a stored instance whose shared child the writer may not change is answered as it would
 * be with no other language live.
 *
 * English and French live, German configured. Entries and Singles, on per-language storage, every
 * installation's layout: production-reachable.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { versionsTables } from "../../../schemas/versions";
import type { VersionsDbApi } from "../../versions/db-api";
import { VersionsRepository } from "../../versions/versions-repository";
import { documentRequests, type Doc } from "./helpers/document-requests";

/** The writer the shared child's rule refuses, and the one who makes the documents. */
const WRITER = "rs-writer";
const MAKER = "rs-maker";
const refuses = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== WRITER;

const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    fieldGroup({ name: "cards", component: "rs_card", repeatable: true }),
  ],
};
const HOLDERS = ["an entry", "a Single"] as const;

describe.each(getConfiguredTestDialects())(
  "a restore of rows without ids is judged as the save stores it (%s, per-language storage, production-reachable)",
  dialect => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "rs_card",
            localized: true,
            fields: [
              text({ name: "words" }),
              text({
                name: "mark",
                localized: false,
                access: { create: refuses, update: refuses },
              }),
            ],
          }),
        ],
        collections: [
          defineCollection({
            slug: "rs_pages",
            ...shape,
            access: {
              create: () => true,
              read: () => true,
              update: () => true,
            },
          }),
        ],
        singles: [defineSingle({ slug: "rs_home", ...shape })],
      });
      expect(t.adapter.dialect).toBe(dialect);
      for (const person of [WRITER, MAKER]) await superAdminUser(t, person);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** `what`, live in English and French, its one card's shared mark at "A". */
    async function liveInTwo(what: (typeof HOLDERS)[number]) {
      const maker = await documentRequests(t, MAKER);
      let path = "singles/rs_home";
      if (what === "an entry") {
        const created = await maker.ok(
          maker.send("POST", "collections/rs_pages/entries?locale=en", {
            title: "one",
            status: "published",
          })
        );
        path = `collections/rs_pages/entries/${String(created.id)}`;
      }
      await maker.ok(
        maker.save(path, "en", {
          title: "one",
          cards: [{ words: "a", mark: "A" }],
          status: "published",
        })
      );
      await maker.ok(
        maker.save(path, "fr", { title: "un", status: "published" })
      );
      const read = await maker.read(path, "en");
      return { path, maker, id: String(read.id) };
    }

    /** The newest recorded version of `path`, its cards stripped of their ids, as an old save held them. */
    async function versionWithoutIds(
      what: (typeof HOLDERS)[number],
      path: string,
      id: string
    ) {
      const maker = await documentRequests(t, MAKER);
      const { json } = await maker.send("GET", `${path}/versions?limit=50`);
      const versionNo = Math.max(
        ...((json.items ?? json.data) as Doc[])
          .map(version => Number(version.versionNo))
          .filter(Number.isFinite)
      );
      const ref = {
        scopeKind:
          what === "an entry" ? ("collection" as const) : ("single" as const),
        scopeSlug: what === "an entry" ? "rs_pages" : "rs_home",
        entryId: id,
      };
      const repository = new VersionsRepository(
        t.adapter as unknown as VersionsDbApi
      );
      const row = await repository.findByVersionNo(ref, versionNo);
      const snapshot = row?.snapshot as Doc;
      const cards = (snapshot.cards ?? []) as Doc[];
      const { nextlyVersions } = versionsTables(t.adapter.dialect);
      const db = t.adapter.getDrizzle() as unknown as {
        update: (table: unknown) => {
          set: (values: unknown) => {
            where: (condition: unknown) => Promise<unknown>;
          };
        };
      };
      await db
        .update(nextlyVersions)
        .set({
          snapshot: {
            ...snapshot,
            cards: cards.map(({ id: _id, ...rest }) => rest),
          },
        })
        .where(
          and(
            eq(nextlyVersions.scopeSlug, ref.scopeSlug),
            eq(nextlyVersions.entryId, id),
            eq(nextlyVersions.versionNo, versionNo)
          )
        );
      return versionNo;
    }

    it.each(HOLDERS)(
      "restores %s's version whose cards carry no ids, beside a card whose mark its writer may not change",
      async what => {
        const { path, maker, id } = await liveInTwo(what);
        const versionNo = await versionWithoutIds(what, path, id);
        // The fixture holds: the version's card carries no id now.
        const version = await maker.ok(
          maker.send("GET", `${path}/versions/${String(versionNo)}`)
        );
        expect(
          ((version.snapshot as Doc).cards as Doc[]).map(card => card.id)
        ).toEqual([undefined]);
        const writer = await documentRequests(t, WRITER);
        const answer = await writer.send(
          "POST",
          `${path}/versions/${String(versionNo)}/restore`,
          { _overwrite: true }
        );
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const live = (await maker.read(path, "en")).cards as Doc[];
        expect(live).toContainEqual(expect.objectContaining({ mark: "A" }));
      }
    );
  }
);
