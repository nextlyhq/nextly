/**
 * What a cascade took with a trashed entry comes back whole, however its entries relate to each
 * other and whatever happened to them while it was being deleted.
 *
 * What would separate a sound restore from a broken one:
 * - a save of a taken entry that commits between its copy and the database's delete (lost: the
 *   restore brings back the copy), and an entry linked to the target after the delete's
 *   transaction began (missed: the delete takes it, the trash never had it);
 * - an entry put back as a draft over unpublished edits that survived it;
 * - a required relation to an entry of the group put back later, emptied as if deleted since;
 * - the trashed entry's own relation to an entry deleted with it, emptied the same way;
 * - an entry of a collection renamed since, refused as if its collection were gone;
 * - a link from a surviving entry to two entries of the group, judged changed because the other
 *   was not back yet;
 * - cached reads of the restored entries, and of what points at them, left as they were;
 * - a group deleted, restored or emptied by a person who may not do that to every collection in
 *   it (done in part, or refused naming a collection they may not read), and an emptying's
 *   activity rows or its count of what it takes leaving out, or naming, entries of the group.
 *
 * @module domains/trash/__tests__/trash-cascade-restores.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { keptSnapshot } from "../../../__tests__/helpers/kept-snapshot";
import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { noteStoredClosedMark } from "../../../auth/access/closed-to-super-admin";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  relationship,
  text,
} from "../../../config";
import { lockingReads } from "../../../database/locking-reads";
import { container } from "../../../di/container";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { NextlyError } from "../../../errors/nextly-error";
import { forgetCompanionReadiness } from "../../i18n/runtime/companion-readiness";
import type { CacheRevalidator } from "../../../revalidation/types";
import { MEDIA_USAGE_TABLE } from "../../../schemas/media-usage/table-name";
import { REVIEW_STATES_TABLE } from "../../../schemas/review-states";
import { TRASH_TABLE } from "../../../schemas/trash/table-name";
import { TRANSLATION_PROVENANCE_TABLE } from "../../../schemas/translation-provenance/table-name";
import { TRANSLATION_SOURCES_TABLE } from "../../../schemas/translation-sources/table-name";
import { TRANSLATION_SUGGESTIONS_TABLE } from "../../../schemas/translation-suggestions/table-name";
import { VERSIONS_TABLE } from "../../../schemas/versions/types";
import type { ServiceContainer } from "../../../services";
import type { Logger } from "../../../shared/types";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { DynamicCollectionRegistryService } from "../../dynamic-collections/services/dynamic-collection-registry-service";
import {
  junctionLinkColumnsOf,
  junctionTableNameFor,
} from "../../schema/services/field-column-descriptor";
import {
  createReviewState,
  readReviewState,
  type ReviewStatesDb,
} from "../../workflows/review-state-repository";
import { captureDeletedWith } from "../capture-deleted-with";
import { writeStoredClosedMark } from "../../meta/closed-to-super-admin-marks";
import { keepRow } from "../kept-values";
import { ReleasesRepository } from "../../releases/releases-repository";

perLanguageStorageSuite();

// Integration files share fixed system-table names, so this file keeps its own slugs.
const AUTHORS = "trashgrp_authors";
const BOOKS = "trashgrp_books";
const CHAPTERS = "trashgrp_chapters";
const REVIEWS = "trashgrp_reviews";
const NOTES = "trashgrp_notes";
const RENAMED = "trashgrp_volumes";
const OWNERS = "trashgrp_owners";
const PETS = "trashgrp_pets";
const HOSTS = "trashgrp_hosts";
const GUIDES = "trashgrp_guides";
const MEMOS = "trashgrp_memos";
const PLACES = "trashgrp_places";
const HOME_LINK = "trashgrp_home_link";
const DESKS = "trashgrp_desks";
const DRAFTS = "trashgrp_drafts";
const BLOCKERS = "trashgrp_blockers";
const DRAFTS_RENAMED = "trashgrp_notes_in_draft";
const SHELVES = "trashgrp_shelves";
const LABELS = "trashgrp_labels";
const TAG = "trashgrp_tag";
const CAPTION = "trashgrp_caption";
const JOTS = "trashgrp_jots";
const JOTS_RENAMED = "trashgrp_scribbles";

const SILENT = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
} as unknown as Logger;

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
  vi.unstubAllEnvs();
});

/** A REST call as `userId`, signed in: its status and JSON body. */
async function restAs(
  userId: string,
  method: "DELETE",
  path: string[]
): Promise<{ status: number; body: Record<string, unknown> }> {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: `${userId}@example.test`,
      name: userId,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  const request = new Request(`http://localhost/api/${path.join("/")}`, {
    method,
    headers: { origin: "http://localhost", cookie: `nextly_session=${token}` },
  });
  const res = await createDynamicHandlers()[method](request, {
    params: Promise.resolve({ params: path }),
  });
  const text = await res.text();
  return {
    status: res.status,
    body: text === "" ? {} : (JSON.parse(text) as Record<string, unknown>),
  };
}

/**
 * A refusal as its caller is told it: its code, its message and its public
 * data, so a test can hold that none of them names what it must not.
 */
function publicRefusalOf(error: unknown): unknown {
  return NextlyError.is(error)
    ? {
        code: error.code,
        message: error.publicMessage,
        data: error.publicData,
      }
    : error;
}

/** A relationship to `target` with what deleting the target does, maybe required. */
function pointsAt(
  name: string,
  target: string,
  onDelete: "cascade" | "set null" | "restrict",
  more: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    name,
    type: "relationship",
    ...more,
    options: { target, relationType: "manyToOne", onDelete },
  };
}

/**
 * A collection made in the Schema Builder, through the Builder's own route: in development the
 * save applies its table, with its relations' foreign keys, at once.
 */
async function builderCollection(
  name: string,
  fields: Record<string, unknown>[],
  more: Record<string, unknown> = {}
): Promise<void> {
  await dispatchCollections(
    {} as ServiceContainer,
    "createCollection",
    {},
    { name, label: name, fields, ...more }
  );
}

/**
 * Authors, each with an optional favourite book and a shelf of books (linked); books (with Draft/Published) deleted with
 * their author; chapters deleted with their book; reviews deleted with their author and with
 * the chapter each must name; notes that link to any books, and lose their book with it.
 */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  vi.stubEnv("NODE_ENV", "development");
  current = await createTestNextly({ dialect });
  await builderCollection(AUTHORS, [{ name: "name", type: "text" }]);
  await builderCollection(
    BOOKS,
    [
      { name: "title", type: "text" },
      { name: "isbn", type: "text", unique: true },
      pointsAt("writtenBy", AUTHORS, "cascade"),
    ],
    { status: true }
  );
  await builderCollection(CHAPTERS, [
    { name: "heading", type: "text" },
    pointsAt("ofBook", BOOKS, "cascade"),
  ]);
  await builderCollection(REVIEWS, [
    { name: "body", type: "text" },
    pointsAt("of", AUTHORS, "cascade"),
    pointsAt("aboutChapter", CHAPTERS, "cascade", { required: true }),
    // Chapters a review mentions, kept as a JSON list of ids: no key.
    {
      name: "mentions",
      type: "relationship",
      hasMany: true,
      options: { target: CHAPTERS, relationType: "manyToOne" },
    },
  ]);
  await builderCollection(NOTES, [
    { name: "body", type: "text" },
    pointsAt("aboutBook", BOOKS, "set null"),
    {
      name: "books",
      type: "relationship",
      options: { target: BOOKS, relationType: "manyToMany" },
    },
  ]);
  // The author's favourite book, added once books exist: a relation of the
  // deleted entry to an entry the same delete takes.
  await dispatchCollections(
    {} as ServiceContainer,
    "updateCollection",
    { collectionName: AUTHORS },
    {
      fields: [
        { name: "name", type: "text" },
        pointsAt("favouriteBook", BOOKS, "set null"),
        {
          name: "shelf",
          type: "relationship",
          options: { target: BOOKS, relationType: "manyToMany" },
        },
      ],
    }
  );
  return current;
}

async function make(
  t: TestNextly,
  collection: string,
  data: Record<string, unknown>
): Promise<string> {
  return String((await t.nextly.create({ collection, data })).item.id);
}

async function read(
  t: TestNextly,
  collection: string,
  id: string
): Promise<Record<string, unknown> | undefined> {
  try {
    return (await t.nextly.findByID({ collection, id, depth: 0 })) as Record<
      string,
      unknown
    >;
  } catch (error) {
    // Only an entry that is not there reads as absent: any other failure
    // of the read fails the test, never passing for "not restored".
    if (NextlyError.is(error) && error.statusCode === 404) return undefined;
    throw error;
  }
}

/** The id a relation holds, read at depth 0 or expanded. */
function idOf(value: unknown): unknown {
  return typeof value === "object" && value !== null && "id" in value
    ? String((value as { id: unknown }).id)
    : value;
}

/** A point one side of a test waits for until the other reaches it. */
function signal(): { reached: Promise<void>; done: () => void } {
  let done = () => {};
  const reached = new Promise<void>(resolve => {
    done = resolve;
  });
  return { reached, done };
}

/** What the capture reads besides `tx`, for a site with no field groups. */
function captureContext(t: TestNextly, tx: TransactionContext) {
  return {
    fieldGroupTables: [],
    fieldGroups: [],
    tableExists: (table: string) => t.adapter.tableExistsThrough(tx, table),
    dialect: t.adapter.dialect,
  };
}

/** An author with one book: the smallest group a delete takes. */
async function authorWithBook(
  t: TestNextly
): Promise<{ author: string; book: string }> {
  const author = await make(t, AUTHORS, { name: "Ada" });
  const book = await make(t, BOOKS, { title: "Notes", writtenBy: author });
  return { author, book };
}

/**
 * An owner who must name a favourite pet, and that pet, deleted with its owner. The owner's
 * relation is required (its column takes no empty value) and deletes the owner with the pet;
 * the pet's may be empty, so the pet is made first and given its owner after.
 */
/**
 * A site in English and German with a host and its guide, deleted with the
 * host; the guide has rows in both languages.
 */
async function hostWithGuide(
  dialect: TestDialect
): Promise<{ t: TestNextly; host: string; guide: string }> {
  vi.stubEnv("NODE_ENV", "development");
  current = await createTestNextly({
    dialect,
    localization: { locales: ["en", "de"], defaultLocale: "en" },
  });
  const t = current;
  await builderCollection(HOSTS, [{ name: "name", type: "text" }]);
  await builderCollection(GUIDES, [
    { name: "summary", type: "text" },
    pointsAt("host", HOSTS, "cascade"),
  ]);
  const host = await make(t, HOSTS, { name: "Ada" });
  const guide = await make(t, GUIDES, { summary: "Hello", host });
  await t.nextly.update({
    collection: GUIDES,
    id: guide,
    locale: "de",
    data: { summary: "Hallo", _overwrite: true },
  });
  return { t, host, guide };
}

/**
 * A desk, and a draft deleted with it whose collection keeps a workflow, in
 * review; `states` counts the draft's review-state rows.
 */
async function deskWithDraftInReview(
  t: TestNextly
): Promise<{ desk: string; draft: string; states: () => Promise<number> }> {
  await builderCollection(DESKS, [{ name: "name", type: "text" }]);
  await builderCollection(
    DRAFTS,
    [{ name: "summary", type: "text" }, pointsAt("desk", DESKS, "cascade")],
    { status: true, versions: true, workflow: "review" }
  );
  const desk = await make(t, DESKS, { name: "Front" });
  const draft = await make(t, DRAFTS, { summary: "Hello", desk });
  const states = async () =>
    (
      await t.adapter.select(REVIEW_STATES_TABLE, {
        where: { and: [{ column: "entryId", op: "=", value: draft }] },
      })
    ).length;
  if ((await states()) === 0) {
    await createReviewState(
      t.adapter as unknown as ReviewStatesDb,
      {
        scopeKind: "collection",
        scopeSlug: DRAFTS,
        entryId: draft,
        part: null,
      },
      { stage: "inReview", enteredAt: new Date(), definitionHash: "h" },
      "review"
    );
  }
  return { desk, draft, states };
}

async function ownerWithFavouritePet(
  t: TestNextly
): Promise<{ owner: string; pet: string }> {
  await builderCollection(OWNERS, [{ name: "name", type: "text" }]);
  await builderCollection(PETS, [
    { name: "name", type: "text" },
    pointsAt("owner", OWNERS, "cascade"),
  ]);
  await dispatchCollections(
    {} as ServiceContainer,
    "updateCollection",
    { collectionName: OWNERS },
    {
      fields: [
        { name: "name", type: "text" },
        pointsAt("favourite", PETS, "cascade", { required: true }),
      ],
    }
  );
  const pet = await make(t, PETS, { name: "Rex" });
  const owner = await make(t, OWNERS, { name: "Ada", favourite: pet });
  await t.nextly.update({
    collection: PETS,
    id: pet,
    data: { owner, _overwrite: true },
  });
  return { owner, pet };
}

describe.each(getConfiguredTestDialects())(
  "a group a cascade took, restored together (%s)",
  dialect => {
    // SQLite runs one writing transaction at a time on its one connection,
    // so no save or insert can come between a delete's reads and its write.
    const concurrent = dialect !== "sqlite";

    it.runIf(concurrent)(
      "holds a save of an entry the delete takes until the delete ends",
      async () => {
        const t = await boot(dialect);
        const { author, book } = await authorWithBook(t);
        const captured = signal();
        const release = signal();
        // The delete's reads, in a transaction held open until released.
        const deleting = t.adapter.transaction(async tx => {
          await captureDeletedWith(
            tx,
            lockingReads(tx, t.adapter.dialect),
            {
              tableName: `dc_${AUTHORS}`,
              entryId: author,
              slug: AUTHORS,
              needs: [],
            },
            captureContext(t, tx)
          );
          captured.done();
          await release.reached;
        });
        await captured.reached;
        // A save from another request, on a connection of its own.
        let saved = false;
        const saving = t.nextly
          .update({
            collection: BOOKS,
            id: book,
            data: { title: "Saved", _overwrite: true },
          })
          .then(() => {
            saved = true;
          });
        await new Promise(resolve => setTimeout(resolve, 750));
        const savedWhileHeld = saved;
        release.done();
        await deleting;
        await saving;

        expect(savedWhileHeld).toBe(false);
        expect(await read(t, BOOKS, book)).toMatchObject({ title: "Saved" });
      }
    );

    it.runIf(concurrent)(
      "keeps an entry linked to the target after the delete's transaction began",
      async () => {
        const t = await boot(dialect);
        const author = await make(t, AUTHORS, { name: "Late" });
        const firstRead = signal();
        const linked = signal();
        const deleting = t.adapter.transaction(async tx => {
          // The transaction's first read: on MySQL its snapshot.
          await tx.select(`dc_${AUTHORS}`, {
            where: { and: [{ column: "id", op: "=", value: author }] },
          });
          firstRead.done();
          await linked.reached;
          const { members } = await captureDeletedWith(
            tx,
            lockingReads(tx, t.adapter.dialect),
            {
              tableName: `dc_${AUTHORS}`,
              entryId: author,
              slug: AUTHORS,
              needs: [],
            },
            captureContext(t, tx)
          );
          return members;
        }, keptSnapshot(dialect));
        await firstRead.reached;
        // Linked from another request, committed after that snapshot.
        const late = await make(t, BOOKS, { title: "Late", writtenBy: author });
        linked.done();

        const members = await deleting;
        expect(members.map(member => member.entryId)).toEqual([late]);
      }
    );

    it("refuses, writing nothing, where an entry it took was published with unpublished edits", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      await t.nextly.update({
        collection: BOOKS,
        id: book,
        data: { status: "published", _overwrite: true },
      });
      // Its pending edits: a working draft beside the published row, which
      // the cascade leaves in place.
      await t.adapter.insert(VERSIONS_TABLE, {
        id: randomUUID(),
        scopeKind: "collection",
        scopeSlug: BOOKS,
        entryId: book,
        versionNo: null,
        status: "draft",
        isAutosave: false,
        snapshot: JSON.stringify({ title: "Pending" }),
        label: null,
        locale: "en",
        sourceVersionNo: null,
        createdBy: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });
      await t.nextly.delete({ collection: AUTHORS, id: author });

      const refused = await t.nextly.trash.restore({ id: author }).then(
        () => undefined,
        (error: unknown) => error
      );
      expect(NextlyError.is(refused) && refused.statusCode).toBe(409);
      expect(NextlyError.is(refused) && refused.publicMessage).toBe(
        `An entry of "${BOOKS}" deleted together with this one was published and has unpublished edits. Restoring them is not available yet; they stay in the trash.`
      );
      expect(await read(t, AUTHORS, author)).toBeUndefined();
      expect(await read(t, BOOKS, book)).toBeUndefined();
    });

    it("puts back a required relation to an entry of the group found after it", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      const chapter = await make(t, CHAPTERS, {
        heading: "One",
        ofBook: book,
      });
      // Found one level up from the chapter it must name.
      const review = await make(t, REVIEWS, {
        body: "Fine",
        of: author,
        aboutChapter: chapter,
      });
      await t.nextly.delete({ collection: AUTHORS, id: author });
      expect(await read(t, REVIEWS, review)).toBeUndefined();

      const restored = (await t.nextly.trash.restore({ id: author })).item;
      expect(restored).toMatchObject({ restored: true });
      expect(restored).not.toHaveProperty("notPutBack");
      expect(idOf((await read(t, REVIEWS, review))?.aboutChapter)).toBe(
        chapter
      );
    });

    it("puts back the entry's own relation to an entry deleted with it", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      await t.nextly.update({
        collection: AUTHORS,
        id: author,
        data: { favouriteBook: book, _overwrite: true },
      });
      await t.nextly.delete({ collection: AUTHORS, id: author });

      const restored = (await t.nextly.trash.restore({ id: author })).item;
      expect(restored).not.toHaveProperty("notPutBack");
      expect(idOf((await read(t, AUTHORS, author))?.favouriteBook)).toBe(book);
    });

    it("puts the deleted entry back after an entry it took that its required relation names", async () => {
      const t = await boot(dialect);
      const { owner, pet } = await ownerWithFavouritePet(t);
      await t.nextly.delete({ collection: OWNERS, id: owner });
      expect(await read(t, PETS, pet)).toBeUndefined();

      const restored = (await t.nextly.trash.restore({ id: owner })).item;
      expect(restored).not.toHaveProperty("notPutBack");
      expect(idOf((await read(t, OWNERS, owner))?.favourite)).toBe(pet);
      expect(idOf((await read(t, PETS, pet))?.owner)).toBe(owner);
    });

    // MySQL alone compares ids without case, so only there does a delete
    // asked by another spelling of the id find the entry.
    it.runIf(dialect === "mysql")(
      "keeps the entry once, deleted by its id in other case, where a relation leads back to it",
      async () => {
        const t = await boot(dialect);
        const { owner, pet } = await ownerWithFavouritePet(t);
        await t.nextly.delete({ collection: OWNERS, id: owner.toUpperCase() });
        // The record keeps the pet as the one entry taken with the owner,
        // never the owner itself as one of them.
        const [record] = await t.adapter.select<{ stored: unknown }>(
          "nextly_trash",
          { columns: ["stored"] }
        );
        const stored = (
          typeof record?.stored === "string"
            ? JSON.parse(record.stored)
            : record?.stored
        ) as { deletedWith?: { entryId: string }[] };
        expect(stored.deletedWith?.map(each => each.entryId)).toEqual([pet]);

        const restored = (await t.nextly.trash.restore({ id: owner })).item;
        expect(restored).not.toHaveProperty("notPutBack");
        expect(idOf((await read(t, OWNERS, owner))?.favourite)).toBe(pet);
        expect(idOf((await read(t, PETS, pet))?.owner)).toBe(owner);
      }
    );

    it.runIf(dialect === "mysql")(
      "restores a group whose required relation holds another spelling of an id it took",
      async () => {
        const t = await boot(dialect);
        const { owner, pet } = await ownerWithFavouritePet(t);
        // The same pet, named in other case: MySQL compares ids without it.
        await t.nextly.update({
          collection: OWNERS,
          id: owner,
          data: { favourite: pet.toUpperCase(), _overwrite: true },
        });
        await t.nextly.delete({ collection: OWNERS, id: owner });

        const restored = (await t.nextly.trash.restore({ id: owner })).item;
        expect(restored).not.toHaveProperty("notPutBack");
        expect(
          String(idOf((await read(t, OWNERS, owner))?.favourite)).toLowerCase()
        ).toBe(pet.toLowerCase());
      }
    );

    it.runIf(dialect === "mysql")(
      "puts back a surviving entry's links where its junction holds another spelling of an id it took",
      async () => {
        const t = await boot(dialect);
        const { author, book } = await authorWithBook(t);
        const second = await make(t, BOOKS, {
          title: "More",
          writtenBy: author,
        });
        // A note linked to both books, one of them by its id in other case.
        const note = await make(t, NOTES, {
          body: "Both",
          books: [book.toUpperCase(), second],
        });
        await t.nextly.delete({ collection: AUTHORS, id: author });

        const restored = (await t.nextly.trash.restore({ id: author })).item;
        expect(restored).not.toHaveProperty("notPutBack");
        const books = (await read(t, NOTES, note))?.books;
        expect(
          (Array.isArray(books) ? books : [])
            .map(each => String(idOf(each)).toLowerCase())
            .sort()
        ).toEqual([book, second].map(id => id.toLowerCase()).sort());
      }
    );

    it.runIf(dialect === "mysql")(
      "puts back an entry's own link held in another spelling of its target's id",
      async () => {
        const t = await boot(dialect);
        const { author } = await authorWithBook(t);
        const stayed = await make(t, BOOKS, { title: "Other" });
        await t.nextly.update({
          collection: AUTHORS,
          id: author,
          data: { shelf: [stayed.toUpperCase()], _overwrite: true },
        });
        await t.nextly.delete({ collection: AUTHORS, id: author });

        const restored = (await t.nextly.trash.restore({ id: author })).item;
        expect(restored).not.toHaveProperty("notPutBack");
        const shelf = (await read(t, AUTHORS, author))?.shelf;
        expect(
          (Array.isArray(shelf) ? shelf : []).map(each =>
            String(idOf(each)).toLowerCase()
          )
        ).toEqual([stayed.toLowerCase()]);
      }
    );

    it.runIf(dialect === "mysql")(
      "puts back a surviving entry's link kept under another spelling of its own id",
      async () => {
        const t = await boot(dialect);
        const { author, book } = await authorWithBook(t);
        const note = await make(t, NOTES, { body: "Links", books: [book] });
        // The junction keeps another spelling of the note's own id, as a
        // write naming it so leaves it: MySQL takes it for the same row.
        const junction = junctionTableNameFor(`dc_${NOTES}`, {
          name: "books",
          options: { target: BOOKS },
        });
        const { sourceColumn } = junctionLinkColumnsOf(`dc_${NOTES}`, BOOKS);
        // Written as the restore writes a junction: the table is the
        // relation's, not one the adapter's registry holds.
        await t.adapter.transaction(tx =>
          tx.runStatement(
            sql`UPDATE ${sql.identifier(junction)} SET ${sql.identifier(sourceColumn)} = ${note.toUpperCase()} WHERE ${sql.identifier(sourceColumn)} = ${note}`
          )
        );
        await t.nextly.delete({ collection: AUTHORS, id: author });

        const restored = (await t.nextly.trash.restore({ id: author })).item;
        expect(restored).not.toHaveProperty("notPutBack");
        // The junction holds the note's link to the book again.
        const { targetColumn } = junctionLinkColumnsOf(`dc_${NOTES}`, BOOKS);
        const [linked] = await t.adapter.transaction(tx =>
          tx.queryStatement<{ n: unknown }>(
            sql`SELECT COUNT(*) AS n FROM ${sql.identifier(junction)} WHERE ${sql.identifier(targetColumn)} = ${book}`
          )
        );
        expect(Number(linked?.n)).toBe(1);
      }
    );

    it.runIf(dialect === "mysql")(
      "puts back the link of an entry kept under another spelling of its id that also links a survivor",
      async () => {
        const t = await boot(dialect);
        const { author, book } = await authorWithBook(t);
        // A book of another author, which the delete leaves standing.
        const survivor = await make(t, BOOKS, { title: "Elsewhere" });
        const note = await make(t, NOTES, {
          body: "Links",
          books: [book, survivor],
        });
        // The junction keeps another spelling of the note's own id, as a
        // write naming it so leaves it: MySQL takes it for the same row.
        const junction = junctionTableNameFor(`dc_${NOTES}`, {
          name: "books",
          options: { target: BOOKS },
        });
        const { sourceColumn, targetColumn } = junctionLinkColumnsOf(
          `dc_${NOTES}`,
          BOOKS
        );
        await t.adapter.transaction(tx =>
          tx.runStatement(
            sql`UPDATE ${sql.identifier(junction)} SET ${sql.identifier(sourceColumn)} = ${note.toUpperCase()} WHERE ${sql.identifier(sourceColumn)} = ${note}`
          )
        );
        await t.nextly.delete({ collection: AUTHORS, id: author });

        // The note's link to the survivor is as the delete left it, so its
        // link to the book is put back.
        const restored = (await t.nextly.trash.restore({ id: author })).item;
        expect(restored).not.toHaveProperty("notPutBack");
        const [linked] = await t.adapter.transaction(tx =>
          tx.queryStatement<{ n: unknown }>(
            sql`SELECT COUNT(*) AS n FROM ${sql.identifier(junction)} WHERE ${sql.identifier(targetColumn)} = ${book}`
          )
        );
        expect(Number(linked?.n)).toBe(1);
      }
    );

    it.runIf(dialect === "mysql")(
      "drops the cached reads of a linking entry by its own id where the link spells it otherwise",
      async () => {
        const t = await boot(dialect);
        const { author, book } = await authorWithBook(t);
        const note = await make(t, NOTES, { body: "Links", books: [book] });
        // The junction keeps another spelling of the note's own id, as a
        // write naming it so leaves it: MySQL takes it for the same row.
        const junction = junctionTableNameFor(`dc_${NOTES}`, {
          name: "books",
          options: { target: BOOKS },
        });
        const { sourceColumn } = junctionLinkColumnsOf(`dc_${NOTES}`, BOOKS);
        await t.adapter.transaction(tx =>
          tx.runStatement(
            sql`UPDATE ${sql.identifier(junction)} SET ${sql.identifier(sourceColumn)} = ${note.toUpperCase()} WHERE ${sql.identifier(sourceColumn)} = ${note}`
          )
        );
        const revalidator = container.get<CacheRevalidator>("cacheRevalidator");
        const flush = vi.spyOn(revalidator, "flush");
        const flushedTags = () =>
          flush.mock.calls.flatMap(call =>
            (call[0] as { tags: string[] }[]).flatMap(intent => intent.tags)
          );

        try {
          // A page cached the note by its id as stored, which is what its own
          // write drops: the delete and the restore drop the same tag.
          await t.nextly.delete({ collection: AUTHORS, id: author });
          expect(flushedTags()).toContain(`nextly:${NOTES}:id:${note}`);
          flush.mockClear();
          await t.nextly.trash.restore({ id: author });
          expect(flushedTags()).toContain(`nextly:${NOTES}:id:${note}`);
        } finally {
          flush.mockRestore();
        }
      }
    );

    it.runIf(dialect === "postgresql").each([
      { whose: "an entry deleted with it", taken: "book" as const },
      { whose: "the entry itself", taken: "author" as const },
    ])(
      "refuses, keeping the record, where $whose is saved under its id after the checks",
      async ({ taken }) => {
        const t = await boot(dialect);
        const { author, book } = await authorWithBook(t);
        await t.nextly.delete({ collection: AUTHORS, id: author });
        const [slug, id] =
          taken === "book" ? [BOOKS, book] : ([AUTHORS, author] as const);
        // Another request saves an entry under the id after the restore
        // checked it is free and before it writes, committing on a connection
        // of its own: the restore's releases are withdrawn between the two.
        const other = new Pool({
          connectionString: process.env.DATABASE_URL,
          max: 1,
        });
        const withdraw =
          ReleasesRepository.prototype.withdrawFromOpenReleasesOn;
        let saved = false;
        const between = vi
          .spyOn(ReleasesRepository.prototype, "withdrawFromOpenReleasesOn")
          .mockImplementation(async function (
            this: ReleasesRepository,
            ...args: Parameters<typeof withdraw>
          ) {
            if (!saved) {
              saved = true;
              await other.query(
                `INSERT INTO "dc_${slug}" (id, title, slug, created_at, updated_at) VALUES ($1, 'Saved meanwhile', 'saved-meanwhile', now(), now())`,
                [id]
              );
            }
            return withdraw.apply(this, args);
          });

        try {
          const refused = await t.nextly.trash.restore({ id: author }).then(
            () => undefined,
            (error: unknown) =>
              NextlyError.is(error) ? error.statusCode : error
          );

          expect(saved).toBe(true);
          expect(refused).toBe(409);
          // The record is kept, to restore once the id is free again, and the
          // entry saved meanwhile is left as it was saved.
          expect(
            (await t.nextly.trash.list({})).items.map(item => item.itemId)
          ).toEqual([author]);
          expect(await read(t, slug, id)).toMatchObject({
            slug: "saved-meanwhile",
          });
        } finally {
          between.mockRestore();
          await other.end();
        }
      }
    );

    it.runIf(dialect === "mysql")(
      "counts no JSON reference of an entry it took as gone where it spells a target otherwise",
      async () => {
        const t = await boot(dialect);
        const { author, book } = await authorWithBook(t);
        const chapter = await make(t, CHAPTERS, {
          heading: "One",
          ofBook: book,
        });
        const other = await make(t, BOOKS, { title: "Other" });
        const elsewhere = await make(t, CHAPTERS, {
          heading: "Elsewhere",
          ofBook: other,
        });
        await make(t, REVIEWS, {
          body: "Fine",
          of: author,
          aboutChapter: chapter,
          mentions: [elsewhere.toUpperCase()],
        });
        await t.nextly.delete({ collection: AUTHORS, id: author });

        const restored = (await t.nextly.trash.restore({ id: author })).item;
        expect(restored).not.toHaveProperty("notPutBack");
      }
    );

    it("is refused, deleting nothing, where entries it would take each require another of them", async () => {
      const t = await boot(dialect);
      const { owner, pet } = await ownerWithFavouritePet(t);
      // The pet made to require its owner too: no order puts both back.
      await dispatchCollections(
        {} as ServiceContainer,
        "updateCollection",
        { collectionName: PETS },
        {
          fields: [
            { name: "name", type: "text" },
            pointsAt("owner", OWNERS, "cascade", { required: true }),
          ],
        }
      );

      const refused = await t.nextly
        .delete({ collection: OWNERS, id: owner })
        .then(
          () => undefined,
          (error: unknown) => error
        );
      expect(NextlyError.is(refused) && refused.statusCode).toBe(409);
      expect(NextlyError.is(refused) && refused.publicMessage).toContain(
        "each require another of them"
      );
      expect(await read(t, OWNERS, owner)).toBeDefined();
      expect(await read(t, PETS, pet)).toBeDefined();
    });

    it("reports no link left out where the entry links to an entry it took and to one that stayed", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      const stayed = await make(t, BOOKS, { title: "Other" });
      await t.nextly.update({
        collection: AUTHORS,
        id: author,
        data: { shelf: [book, stayed], _overwrite: true },
      });
      await t.nextly.delete({ collection: AUTHORS, id: author });

      const restored = (await t.nextly.trash.restore({ id: author })).item;
      expect(restored).not.toHaveProperty("notPutBack");
      const shelf = (await read(t, AUTHORS, author))?.shelf;
      expect((Array.isArray(shelf) ? shelf : []).map(idOf).sort()).toEqual(
        [book, stayed].sort()
      );
    });

    it("counts a reference an entry it took kept in a JSON list, whose target is gone since", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      const chapter = await make(t, CHAPTERS, { heading: "One", ofBook: book });
      const other = await make(t, BOOKS, { title: "Other" });
      const elsewhere = await make(t, CHAPTERS, {
        heading: "Elsewhere",
        ofBook: other,
      });
      await make(t, REVIEWS, {
        body: "Fine",
        of: author,
        aboutChapter: chapter,
        mentions: [elsewhere],
      });
      await t.nextly.delete({ collection: AUTHORS, id: author });
      await t.nextly.delete({ collection: CHAPTERS, id: elsewhere });

      const restored = (await t.nextly.trash.restore({ id: author })).item;
      expect(restored).toMatchObject({ notPutBack: { links: 1 } });
    });

    it("restores an entry whose field group must name the entry itself", async () => {
      // A field group's required relation, read from the group's own
      // definition: its column takes no empty value, so it is never held back.
      current = await createTestNextly({
        dialect,
        fieldGroups: [
          defineFieldGroup({
            slug: HOME_LINK,
            fields: [
              relationship({
                name: "home",
                relationTo: PLACES,
                required: true,
              }),
            ],
          }),
        ],
        collections: [
          defineCollection({
            slug: PLACES,
            fields: [
              text({ name: "name" }),
              fieldGroup({ name: "link", component: HOME_LINK }),
            ],
          }),
        ],
      });
      const t = current;
      const place = await make(t, PLACES, { name: "Home" });
      await t.nextly.update({
        collection: PLACES,
        id: place,
        data: { link: { home: place }, _overwrite: true },
      });
      await t.nextly.delete({ collection: PLACES, id: place });

      const restored = (await t.nextly.trash.restore({ id: place })).item;
      expect(restored).not.toHaveProperty("notPutBack");
      const link = (await read(t, PLACES, place))?.link as
        | Record<string, unknown>
        | undefined;
      expect(idOf(link?.home)).toBe(place);
    });

    it("takes an entry it deletes out of its workflow, and puts its review state back with it", async () => {
      const t = await boot(dialect);
      const { desk, states } = await deskWithDraftInReview(t);
      expect(await states()).toBe(1);

      await t.nextly.delete({ collection: DESKS, id: desk });
      // No stage counts a draft that is gone.
      expect(await states()).toBe(0);

      await t.nextly.trash.restore({ id: desk });
      expect(await states()).toBe(1);
    });

    // SQLite and MySQL keep a transaction usable after a refused statement,
    // so a batch that goes on past a failed item commits the rest; on
    // PostgreSQL the refusal aborts the whole transaction, which rolls back.
    it.skipIf(dialect === "postgresql")(
      "leaves the review state of an entry it would take where a batch delete is refused after the copy",
      async () => {
        const t = await boot(dialect);
        const { desk, states } = await deskWithDraftInReview(t);
        // An entry that keeps the desk from being deleted, whose key refuses
        // the delete only once the desk's row is asked to go.
        await builderCollection(BLOCKERS, [
          { name: "name", type: "text" },
          pointsAt("desk", DESKS, "restrict"),
        ]);
        await make(t, BLOCKERS, { name: "Keeps it", desk });

        // The batch that goes on past a failed item, on one transaction.
        const entries = (
          t.getService("collectionsHandler" as never) as unknown as {
            getEntryService(): {
              deleteEntries(
                params: { collectionName: string; user: { id: string } },
                ids: string[],
                options: { stopOnError: boolean }
              ): Promise<{ failed: number }>;
            };
          }
        ).getEntryService();
        const admin = await superAdminUser(t, "trashgrp-batch-admin");
        const batch = await entries.deleteEntries(
          { collectionName: DESKS, user: { id: admin } },
          [desk],
          { stopOnError: false }
        );
        expect(batch.failed).toBe(1);

        expect(await read(t, DESKS, desk)).toBeDefined();
        expect(await states()).toBe(1);
      }
    );

    it("sweeps the record of the media an entry it takes used, and puts it back with it", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      const mediaId = randomUUID();
      await t.adapter.insert("media", {
        id: mediaId,
        filename: "cover.png",
        originalFilename: "cover.png",
        mimeType: "image/png",
        size: 1,
        url: "/uploads/cover.png",
        uploadedAt: new Date(),
        updatedAt: new Date(),
      });
      // The book's record of the media it uses, as its save would keep it.
      await t.adapter.insert(MEDIA_USAGE_TABLE, {
        id: randomUUID(),
        mediaId,
        subjectKind: "collection",
        subjectSlug: BOOKS,
        documentId: book,
        fieldPath: "cover",
        // An untranslated field's use, as the record keeps it.
        locale: "",
        address: null,
      });
      const uses = async () =>
        (
          await t.adapter.select(MEDIA_USAGE_TABLE, {
            where: { and: [{ column: "documentId", op: "=", value: book }] },
          })
        ).length;
      expect(await uses()).toBe(1);

      await t.nextly.delete({ collection: AUTHORS, id: author });
      // The media no longer counts as used by a book that is gone.
      expect(await uses()).toBe(0);

      await t.nextly.trash.restore({ id: author });
      expect(await uses()).toBe(1);
    });

    it("previews a restore refused for a table an entry it took held rows in, gone since, as the restore is refused", async () => {
      const t = await boot(dialect);
      const { author } = await authorWithBook(t);
      await t.nextly.delete({ collection: AUTHORS, id: author });
      // The book kept rows in a table dropped since the delete.
      const [record] = await t.adapter.select<{ id: string; stored: unknown }>(
        "nextly_trash",
        { columns: ["id", "stored"] }
      );
      const stored = (
        typeof record.stored === "string"
          ? JSON.parse(record.stored)
          : record.stored
      ) as { deletedWith: { stored: { tables: unknown[] } }[] };
      stored.deletedWith[0].stored.tables.push({
        table: `dc_${BOOKS}_gone`,
        rows: [keepRow({ id: "gone-row" })],
      });
      await t.adapter.update(
        "nextly_trash",
        { stored },
        { and: [{ column: "id", op: "=", value: record.id }] }
      );
      const refusalOf = (error: unknown) =>
        NextlyError.is(error)
          ? { status: error.statusCode, message: error.publicMessage }
          : error;

      const described = await t.nextly.trash
        .restore({ id: author, describe: true })
        .then(
          () => undefined,
          (error: unknown) => error
        );
      const refused = await t.nextly.trash.restore({ id: author }).then(
        () => undefined,
        (error: unknown) => error
      );
      expect(refusalOf(refused)).toMatchObject({ status: 409 });
      expect(refusalOf(described)).toEqual(refusalOf(refused));
    });

    it("finds the review state of an entry it took under its collection's slug, renamed since the delete", async () => {
      const t = await boot(dialect);
      const { desk, draft } = await deskWithDraftInReview(t);
      await t.nextly.delete({ collection: DESKS, id: desk });
      await new DynamicCollectionRegistryService(
        t.adapter,
        SILENT
      ).updateCollectionMetadata(DRAFTS, { slug: DRAFTS_RENAMED });

      await t.nextly.trash.restore({ id: desk });
      // Found by the key its readers make from the slug it has now.
      expect(
        await readReviewState(t.adapter as unknown as ReviewStatesDb, {
          scopeKind: "collection",
          scopeSlug: DRAFTS_RENAMED,
          entryId: draft,
          part: null,
        })
      ).not.toBeNull();
    });

    it("takes the field-group rows of an entry it takes, freeing their unique values, and puts them back", async () => {
      vi.stubEnv("NODE_ENV", "development");
      current = await createTestNextly({
        dialect,
        fieldGroups: [
          defineFieldGroup({
            slug: TAG,
            fields: [text({ name: "code", unique: true })],
          }),
        ],
      });
      const t = current;
      await builderCollection(SHELVES, [{ name: "name", type: "text" }]);
      await builderCollection(LABELS, [
        { name: "title", type: "text" },
        { name: "tag", type: "component", component: TAG },
        pointsAt("shelf", SHELVES, "cascade"),
      ]);
      const shelf = await make(t, SHELVES, { name: "Top" });
      const label = await make(t, LABELS, {
        title: "First",
        tag: { code: "A1" },
        shelf,
      });
      const groupRows = async () =>
        (
          await t.adapter.select(`fg_${TAG}`, {
            where: { and: [{ column: "_parent_id", op: "=", value: label }] },
          })
        ).length;
      expect(await groupRows()).toBe(1);

      await t.nextly.delete({ collection: SHELVES, id: shelf });
      expect(await groupRows()).toBe(0);

      await t.nextly.trash.restore({ id: shelf });
      expect(await groupRows()).toBe(1);

      // Deleted again: its code is free for another label.
      await t.nextly.delete({ collection: SHELVES, id: shelf });
      await expect(
        make(t, LABELS, { title: "Second", tag: { code: "A1" } })
      ).resolves.toBeTypeOf("string");
    });

    it("keeps the translated values of a field group of an entry it takes", async () => {
      vi.stubEnv("NODE_ENV", "development");
      current = await createTestNextly({
        dialect,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: CAPTION,
            localized: true,
            fields: [text({ name: "text" })],
          }),
        ],
      });
      const t = current;
      await builderCollection(SHELVES, [{ name: "name", type: "text" }]);
      await builderCollection(LABELS, [
        { name: "title", type: "text" },
        { name: "caption", type: "component", component: CAPTION },
        pointsAt("shelf", SHELVES, "cascade"),
      ]);
      const shelf = await make(t, SHELVES, { name: "Top" });
      const label = await make(t, LABELS, {
        title: "First",
        caption: { text: "Hello" },
        shelf,
      });
      await t.nextly.update({
        collection: LABELS,
        id: label,
        locale: "de",
        data: { caption: { text: "Hallo" }, _overwrite: true },
      });
      await t.nextly.delete({ collection: SHELVES, id: shelf });

      await t.nextly.trash.restore({ id: shelf });
      const german = (await t.nextly.findByID({
        collection: LABELS,
        id: label,
        locale: "de",
        depth: 0,
      })) as { caption?: { text?: unknown } };
      expect(german.caption?.text).toBe("Hallo");
    });

    it("is refused where the field holding a group of an entry it took was renamed since", async () => {
      vi.stubEnv("NODE_ENV", "development");
      current = await createTestNextly({
        dialect,
        fieldGroups: [
          defineFieldGroup({ slug: TAG, fields: [text({ name: "code" })] }),
        ],
      });
      const t = current;
      await builderCollection(SHELVES, [{ name: "name", type: "text" }]);
      await builderCollection(LABELS, [
        { name: "title", type: "text" },
        { name: "tag", type: "component", component: TAG },
        pointsAt("shelf", SHELVES, "cascade"),
      ]);
      const shelf = await make(t, SHELVES, { name: "Top" });
      await make(t, LABELS, { title: "First", tag: { code: "A1" }, shelf });
      await t.nextly.delete({ collection: SHELVES, id: shelf });
      // The label's group now lives under another field.
      await dispatchCollections(
        {} as ServiceContainer,
        "updateCollection",
        { collectionName: LABELS },
        {
          fields: [
            { name: "title", type: "text" },
            { name: "badge", type: "component", component: TAG },
            pointsAt("shelf", SHELVES, "cascade"),
          ],
          renames: [{ from: "tag", to: "badge", choice: "rename" }],
        }
      );

      const refused = await t.nextly.trash.restore({ id: shelf }).then(
        () => undefined,
        (error: unknown) => error
      );
      expect(NextlyError.is(refused) && refused.statusCode).toBe(409);
      // Trusted code is told which entry and field.
      expect(NextlyError.is(refused) && refused.publicMessage).toContain(
        `An entry of "${LABELS}" deleted together with this one kept the field group "${TAG}" in its field "tag"`
      );

      // A person who may restore both collections but may not read the
      // labels is refused as well, told neither the collection, the field
      // nor the field group: they go to the log only.
      const restorer = await userWhoMay(t, "trashgrp-shelver", "read", [
        SHELVES,
      ]);
      await grantTo(t, restorer, "restore", [SHELVES, LABELS]);
      const hidden = await t.nextly.trash
        .restore({ id: shelf, user: { id: restorer }, overrideAccess: false })
        .then(
          () => undefined,
          (error: unknown) => error
        );
      expect(NextlyError.is(hidden) && hidden.statusCode).toBe(409);
      const told = NextlyError.is(hidden) ? hidden.publicMessage : "";
      expect(told).toContain("An entry deleted together with this one");
      for (const name of [LABELS, TAG, '"tag"', "badge"]) {
        expect(told).not.toContain(name);
      }
    });

    it("restores an entry's recovery points under its collection's slug, renamed since the delete", async () => {
      const t = await boot(dialect);
      await builderCollection(JOTS, [{ name: "body", type: "text" }]);
      const jot = await make(t, JOTS, { body: "Draft" });
      // Two authors' recovery points of it, in one language.
      const authors = [
        await superAdminUser(t, "trashgrp-jot-author-1"),
        await superAdminUser(t, "trashgrp-jot-author-2"),
      ];
      for (const author of authors) {
        await t.adapter.insert(VERSIONS_TABLE, {
          id: randomUUID(),
          scopeKind: "collection",
          scopeSlug: JOTS,
          entryId: jot,
          versionNo: null,
          status: "draft",
          isAutosave: true,
          snapshot: JSON.stringify({ body: author }),
          label: null,
          locale: "en",
          sourceVersionNo: null,
          createdBy: author,
          createdAt: new Date("2026-01-01T00:00:00Z"),
          updatedAt: new Date("2026-01-01T00:00:00Z"),
        });
      }
      await t.nextly.delete({ collection: JOTS, id: jot });
      await new DynamicCollectionRegistryService(
        t.adapter,
        SILENT
      ).updateCollectionMetadata(JOTS, { slug: JOTS_RENAMED });

      const restored = (await t.nextly.trash.restore({ id: jot })).item;
      expect(restored).toMatchObject({ restored: true });
      const points = await t.adapter.select<{ draftKey: unknown }>(
        VERSIONS_TABLE,
        {
          where: {
            and: [
              { column: "entryId", op: "=", value: jot },
              { column: "isAutosave", op: "=", value: true },
            ],
          },
        }
      );
      expect(points.map(point => point.draftKey ?? null)).toEqual([null, null]);
    });

    it("sweeps the unpublished versions of an entry it takes, and puts them back with it", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      const writer = await superAdminUser(t, "trashgrp-book-writer");
      await t.adapter.insert(VERSIONS_TABLE, {
        id: randomUUID(),
        scopeKind: "collection",
        scopeSlug: BOOKS,
        entryId: book,
        versionNo: null,
        status: "draft",
        isAutosave: true,
        snapshot: JSON.stringify({ title: "Unsaved" }),
        label: null,
        locale: "en",
        sourceVersionNo: null,
        createdBy: writer,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });
      const points = async () =>
        (
          await t.adapter.select(VERSIONS_TABLE, {
            where: {
              and: [
                { column: "entryId", op: "=", value: book },
                { column: "isAutosave", op: "=", value: true },
              ],
            },
          })
        ).length;
      expect(await points()).toBe(1);

      await t.nextly.delete({ collection: AUTHORS, id: author });
      expect(await points()).toBe(0);

      await t.nextly.trash.restore({ id: author });
      expect(await points()).toBe(1);
    });

    it("sweeps the translation records of an entry it takes, and puts back its provenance and source text with it", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      const ofBook = {
        scopeKind: "collection",
        scopeSlug: BOOKS,
        entryId: book,
      };
      await t.adapter.insert(TRANSLATION_PROVENANCE_TABLE, {
        id: randomUUID(),
        ...ofBook,
        locale: "es",
        partState: "live",
        fieldPath: "title",
        valueFingerprint: "f",
        origin: "person",
        writtenAt: new Date("2026-01-01T00:00:00Z"),
      });
      await t.adapter.insert(TRANSLATION_SOURCES_TABLE, {
        id: randomUUID(),
        ...ofBook,
        sourceLocale: "en",
        fieldPath: "title",
        fingerprint: "f",
        content: { value: "Kept source text" },
        recordedAt: new Date("2026-01-01T00:00:00Z"),
      });
      await t.adapter.insert(TRANSLATION_SUGGESTIONS_TABLE, {
        id: randomUUID(),
        ...ofBook,
        targetLocale: "es",
        sourceLocale: "en",
        fieldPath: "title",
        unitKey: "k",
        unitAddress: [{ field: "title" }],
        value: { value: "Sugerido" },
        origin: "machine",
        sourceFingerprint: "f",
        createdAt: new Date("2026-01-01T00:00:00Z"),
      });
      const held = async (table: string) =>
        (
          await t.adapter.select(table, {
            where: {
              and: [
                { column: "scopeSlug", op: "=", value: BOOKS },
                { column: "entryId", op: "=", value: book },
              ],
            },
          })
        ).length;
      const counts = async () => ({
        provenance: await held(TRANSLATION_PROVENANCE_TABLE),
        sources: await held(TRANSLATION_SOURCES_TABLE),
        suggestions: await held(TRANSLATION_SUGGESTIONS_TABLE),
      });
      expect(await counts()).toEqual({
        provenance: 1,
        sources: 1,
        suggestions: 1,
      });

      // Gone with the book, as a delete of the book itself removes them: no
      // emptying of the trash could reach rows left outside its record.
      await t.nextly.delete({ collection: AUTHORS, id: author });
      expect(await counts()).toEqual({
        provenance: 0,
        sources: 0,
        suggestions: 0,
      });

      // Back with it, as the deleted entry's own come back; a suggestion is
      // not kept, for the deleted entry as for a member.
      await t.nextly.trash.restore({ id: author });
      expect(await counts()).toEqual({
        provenance: 1,
        sources: 1,
        suggestions: 0,
      });
    });

    it("restores an entry of a collection renamed since the delete", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      const chapter = await make(t, CHAPTERS, {
        heading: "One",
        ofBook: book,
      });
      await t.nextly.delete({ collection: AUTHORS, id: author });
      // Renamed as the Schema Builder renames it: the registry row keeps its
      // id and its table, and takes the new slug.
      await new DynamicCollectionRegistryService(
        t.adapter,
        SILENT
      ).updateCollectionMetadata(CHAPTERS, { slug: RENAMED });

      expect((await t.nextly.trash.restore({ id: author })).item).toMatchObject(
        { restored: true }
      );
      expect(await read(t, RENAMED, chapter)).toMatchObject({
        heading: "One",
      });
    });

    it("puts back a surviving entry's links to two entries of the group", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Two" });
      const books = [
        await make(t, BOOKS, { title: "One", writtenBy: author }),
        await make(t, BOOKS, { title: "Two", writtenBy: author }),
      ];
      const note = await make(t, NOTES, { body: "Both", books });
      await t.nextly.delete({ collection: AUTHORS, id: author });

      const restored = (await t.nextly.trash.restore({ id: author })).item;
      expect(restored).not.toHaveProperty("notPutBack");
      const linked = ((await read(t, NOTES, note))?.books ?? []) as unknown[];
      expect(linked.map(idOf).sort()).toEqual([...books].sort());
    });

    it("refuses the whole group, keeping the record, to a person who may not restore every collection in it", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      await t.nextly.delete({ collection: AUTHORS, id: author });
      // May read and restore authors only.
      const restorer = await userWhoMay(t, "trashgrp-restorer", "read", [
        AUTHORS,
      ]);
      await grantTo(t, restorer, "restore", [AUTHORS]);
      const asRestorer = {
        id: author,
        user: { id: restorer },
        overrideAccess: false,
      };
      const refusalOf = (error: unknown) =>
        NextlyError.is(error)
          ? { code: error.code, message: error.publicMessage }
          : error;

      // What a restore would do is refused as the restore is.
      const described = await t.nextly.trash
        .restore({ ...asRestorer, describe: true })
        .then(() => undefined, refusalOf);
      const refused = await t.nextly.trash
        .restore(asRestorer)
        .then(() => undefined, refusalOf);

      expect(refused).toEqual({
        code: "FORBIDDEN",
        message: expect.stringContaining("other collections"),
      });
      // No collection it may not read is named.
      expect(JSON.stringify(refused)).not.toContain(BOOKS);
      expect(described).toEqual(refused);
      expect(
        (await t.nextly.trash.list({})).items.map(item => item.itemId)
      ).toEqual([author]);
      expect(await read(t, AUTHORS, author)).toBeUndefined();
      expect(await read(t, BOOKS, book)).toBeUndefined();

      // A person who may restore books too brings the group back.
      const both = await userWhoMay(t, "trashgrp-restores-both", "read", [
        AUTHORS,
      ]);
      await grantTo(t, both, "restore", [AUTHORS, BOOKS]);
      expect(
        (
          await t.nextly.trash.restore({
            ...asRestorer,
            user: { id: both },
          })
        ).item
      ).toMatchObject({ restored: true });
      expect(await read(t, BOOKS, book)).toBeDefined();
    });

    it.each([
      { way: "a delete", via: "direct" },
      { way: "a bulk delete", via: "bulk" },
      // The route authorizes the entry's own collection; the walk still asks
      // the person of every other collection it reaches.
      { way: "a REST delete", via: "rest" },
    ] as const)(
      "refuses $way, changing nothing and naming no collection, to a person who may not delete every collection it would take entries of",
      async ({ via }) => {
        const t = await boot(dialect);
        const { author, book } = await authorWithBook(t);
        // May read and delete authors, and not books.
        const deleter = await userWhoMay(t, "trashgrp-deleter", "read", [
          AUTHORS,
        ]);
        await grantTo(t, deleter, "delete", [AUTHORS]);
        const both = await userWhoMay(t, "trashgrp-deletes-both", "read", [
          AUTHORS,
        ]);
        await grantTo(t, both, "delete", [AUTHORS, BOOKS]);
        // The refusal each way answers it, or undefined where it deleted.
        const deleteAs = async (user: string) => {
          const as = { user: { id: user }, overrideAccess: false };
          if (via === "rest") {
            const { status, body } = await restAs(user, "DELETE", [
              "collections",
              AUTHORS,
              "entries",
              author,
            ]);
            if (status < 400) return undefined;
            const { code, message } = body.error as {
              code: unknown;
              message: unknown;
            };
            return { code, message };
          }
          if (via === "bulk") {
            const [failure] = (
              await t.nextly.bulkDelete({
                collection: AUTHORS,
                ids: [author],
                ...as,
              })
            ).failures;
            return failure === undefined
              ? undefined
              : { code: failure.code, message: failure.message };
          }
          return t.nextly
            .delete({ collection: AUTHORS, id: author, ...as })
            .then(() => undefined, publicRefusalOf);
        };

        const refused = await deleteAs(deleter);

        expect(refused).toMatchObject({
          code: "FORBIDDEN",
          message: expect.stringContaining("other collections"),
        });
        expect(JSON.stringify(refused)).not.toContain(BOOKS);
        // Nothing changed: both entries stand, and the trash is empty.
        expect(await read(t, AUTHORS, author)).toBeDefined();
        expect(await read(t, BOOKS, book)).toBeDefined();
        expect((await t.nextly.trash.list({})).items).toEqual([]);

        // A person who may delete books too deletes the group.
        expect(await deleteAs(both)).toBeUndefined();
        expect(await read(t, BOOKS, book)).toBeUndefined();
        expect(
          (await t.nextly.trash.list({})).items.map(item => item.itemId)
        ).toEqual([author]);
      }
    );

    it("refuses an emptying, removing nothing and naming no collection, to a person who may not empty every collection in the group", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      await t.nextly.delete({ collection: AUTHORS, id: author });
      // May read and empty authors, and not empty books.
      const emptier = await userWhoMay(t, "trashgrp-emptier", "read", [
        AUTHORS,
      ]);
      await grantTo(t, emptier, "empty", [AUTHORS]);
      const as = { user: { id: emptier }, overrideAccess: false };

      // Named, unnamed, and what one would remove are refused alike.
      const refusals = await Promise.all(
        [
          { collection: AUTHORS },
          {},
          { collection: AUTHORS, describe: true },
        ].map(query =>
          t.nextly.trash
            .empty({ ...query, ...as })
            .then(() => undefined, publicRefusalOf)
        )
      );

      for (const refused of refusals) {
        expect(refused).toMatchObject({
          code: "FORBIDDEN",
          message: expect.stringContaining("other collections"),
        });
        expect(JSON.stringify(refused)).not.toContain(BOOKS);
      }
      expect(
        (await t.nextly.trash.list({})).items.map(item => item.itemId)
      ).toEqual([author]);

      // A person who may empty books too removes the group, and the activity
      // log records the book it took as removed too.
      const both = await userWhoMay(t, "trashgrp-empties-both", "read", [
        AUTHORS,
      ]);
      await grantTo(t, both, "empty", [AUTHORS, BOOKS]);
      const before = new Set(
        (await t.adapter.select<{ id: unknown }>("activity_log")).map(row =>
          String(row.id)
        )
      );
      const { removed } = (
        await t.nextly.trash.empty({
          collection: AUTHORS,
          user: { id: both },
          overrideAccess: false,
        })
      ).item;

      expect(removed.map(item => item.itemId)).toEqual([author]);
      expect((await t.nextly.trash.list({})).items).toEqual([]);
      const written = (
        await t.adapter.select<{
          id: unknown;
          action: unknown;
          collection: unknown;
          entryId: unknown;
        }>("activity_log")
      )
        .filter(row => !before.has(String(row.id)))
        .map(row => [row.action, row.collection, String(row.entryId)])
        .sort();
      expect(written).toEqual(
        [
          ["delete", AUTHORS, author],
          ["delete", BOOKS, book],
        ].sort()
      );
    });

    it("records an entry an emptying removes with its group under its collection's slug, renamed since the delete", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      const chapter = await make(t, CHAPTERS, {
        heading: "One",
        ofBook: book,
      });
      await t.nextly.delete({ collection: AUTHORS, id: author });
      // Renamed as the Schema Builder renames it; the rename moves the
      // collection's activity rows to the new slug, so the emptying's row for
      // the chapter joins them there.
      await new DynamicCollectionRegistryService(
        t.adapter,
        SILENT
      ).updateCollectionMetadata(CHAPTERS, { slug: RENAMED });
      // A person, who gets a row of their own for each entry; trusted code is
      // counted into one System row instead.
      const emptier = await userWhoMay(t, "trashgrp-renamed-emptier", "read", [
        AUTHORS,
      ]);
      await grantTo(t, emptier, "empty", [AUTHORS, BOOKS, RENAMED]);
      const before = new Set(
        (await t.adapter.select<{ id: unknown }>("activity_log")).map(row =>
          String(row.id)
        )
      );

      await t.nextly.trash.empty({
        collection: AUTHORS,
        user: { id: emptier },
        overrideAccess: false,
      });

      const written = (
        await t.adapter.select<{
          id: unknown;
          collection: unknown;
          entryId: unknown;
        }>("activity_log")
      )
        .filter(row => !before.has(String(row.id)))
        .map(row => [row.collection, String(row.entryId)])
        .sort();
      expect(written).toEqual(
        [
          [AUTHORS, author],
          [BOOKS, book],
          [RENAMED, chapter],
        ].sort()
      );
    });

    it("removes only the records the emptying judged, leaving one trashed while it ran", async () => {
      const t = await boot(dialect);
      const { author } = await authorWithBook(t);
      await t.nextly.delete({ collection: AUTHORS, id: author });
      const later = await make(t, AUTHORS, { name: "Later" });
      // Another author is trashed right after the emptying reads which records
      // it takes (its first read of the trash), before anything is removed: a
      // removal that read the trash again by the query would take it too.
      const select = t.adapter.select.bind(t.adapter);
      let raced = false;
      const opened = vi
        .spyOn(t.adapter, "select")
        .mockImplementation(async (...args: Parameters<typeof select>) => {
          const rows = await select(...args);
          if (!raced && args[0] === TRASH_TABLE) {
            raced = true;
            await t.nextly.delete({ collection: AUTHORS, id: later });
          }
          return rows;
        });

      try {
        const { removed } = (
          await t.nextly.trash.empty({ collection: AUTHORS })
        ).item;

        expect(raced).toBe(true);
        expect(removed.map(item => item.itemId)).toEqual([author]);
      } finally {
        opened.mockRestore();
      }
      expect(
        (await t.nextly.trash.list({})).items.map(item => item.itemId)
      ).toEqual([later]);
    });

    it("empties a selection naming more records than one statement binds, removing only those in the trash", async () => {
      const t = await boot(dialect);
      const kept = await make(t, AUTHORS, { name: "Kept" });
      const gone = await make(t, AUTHORS, { name: "Gone" });
      await t.nextly.delete({ collection: AUTHORS, id: kept });
      await t.nextly.delete({ collection: AUTHORS, id: gone });
      const record = (await t.nextly.trash.list({})).items.find(
        item => item.itemId === gone
      );
      // More ids than PostgreSQL and MySQL bind in one statement (65,535).
      const ids = [
        String(record?.id),
        ...Array.from({ length: 70_000 }, () => randomUUID()),
      ];

      const { removed } = (await t.nextly.trash.empty({ ids })).item;

      expect(removed.map(item => item.itemId)).toEqual([gone]);
      expect(
        (await t.nextly.trash.list({})).items.map(item => item.itemId)
      ).toEqual([kept]);
    });

    it("counts in what an emptying would remove only the entries taken in collections the person may read, and says there are more", async () => {
      const t = await boot(dialect);
      const { author } = await authorWithBook(t);
      await t.nextly.delete({ collection: AUTHORS, id: author });
      // May empty both, and read authors only.
      const emptier = await userWhoMay(t, "trashgrp-counter", "read", [
        AUTHORS,
      ]);
      await grantTo(t, emptier, "empty", [AUTHORS, BOOKS]);
      const describe = async (as: Record<string, unknown>) =>
        (
          await t.nextly.trash.empty({
            collection: AUTHORS,
            describe: true,
            ...as,
          })
        ).item.removed;

      const [shown] = await describe({
        user: { id: emptier },
        overrideAccess: false,
      });
      const [trusted] = await describe({});

      expect(shown).not.toHaveProperty("deletedWith");
      expect(shown).toMatchObject({ deletedWithMore: true });
      expect(trusted).toMatchObject({ deletedWith: 1 });
      expect(trusted).not.toHaveProperty("deletedWithMore");
    });

    it.each(["restore", "empty"] as const)(
      "refuses a super-admin the %s of a group holding an entry of a collection closed to them, as its delete is",
      async action => {
        const t = await boot(dialect);
        const { author, book } = await authorWithBook(t);
        const ada = await superAdminUser(t, "trashgrp-closed-to");
        const asAda = { user: { id: ada }, overrideAccess: false };
        const mark = async (closed: boolean) => {
          await writeStoredClosedMark(
            t.getService("metaService"),
            undefined,
            BOOKS,
            closed
          );
          noteStoredClosedMark(BOOKS, closed);
        };
        onTestFinished(() => noteStoredClosedMark(BOOKS, false));
        const act = (describe: boolean) =>
          action === "restore"
            ? t.nextly.trash.restore({ id: author, ...asAda, describe })
            : t.nextly.trash.empty({ ...asAda, describe });
        const refusalOf = (acting: Promise<unknown>) =>
          acting.then(() => undefined, publicRefusalOf);

        await mark(true);
        const undeleted = await refusalOf(
          t.nextly.delete({ collection: AUTHORS, id: author, ...asAda })
        );
        await t.nextly.delete({ collection: AUTHORS, id: author });
        const described = await refusalOf(act(true));
        const refused = await refusalOf(act(false));

        for (const refusal of [undeleted, described, refused]) {
          expect(refusal).toMatchObject({ code: "FORBIDDEN" });
          expect(JSON.stringify(refusal)).not.toMatch(
            new RegExp(`${BOOKS}|Notes`)
          );
        }
        expect(
          (await t.nextly.trash.list({})).items.map(item => item.itemId)
        ).toEqual([author]);
        expect(await read(t, BOOKS, book)).toBeUndefined();

        // The same person does it once the collection is open again.
        await mark(false);
        await act(false);
        expect((await t.nextly.trash.list({})).items).toEqual([]);
        expect((await read(t, BOOKS, book)) !== undefined).toBe(
          action === "restore"
        );
      }
    );

    it("refuses the group's restore, naming no collection, where the restore permission of another collection in it is one the trash did not make", async () => {
      const t = await boot(dialect);
      const { author } = await authorWithBook(t);
      await t.nextly.delete({ collection: AUTHORS, id: author });
      const restorer = await userWhoMay(t, "trashgrp-restorer-of", "read", [
        AUTHORS,
      ]);
      await grantTo(t, restorer, "restore", [AUTHORS, BOOKS]);
      // Books' restore permission keeps its grant, but is filed under no
      // group now: the trash's own seeding did not make it, so the trash
      // does not act on it.
      await t.adapter.update(
        "permissions",
        { permissionGroup: null },
        {
          and: [
            { column: "action", op: "=", value: "restore" },
            { column: "resource", op: "=", value: BOOKS },
          ],
        }
      );

      const refused = await t.nextly.trash
        .restore({ id: author, user: { id: restorer }, overrideAccess: false })
        .then(() => undefined, publicRefusalOf);

      expect(refused).toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringContaining("other collections"),
      });
      expect(JSON.stringify(refused)).not.toContain(BOOKS);
      expect(
        (await t.nextly.trash.list({})).items.map(item => item.itemId)
      ).toEqual([author]);
    });

    it("never shows a taken value of an entry it took to a person who may not read its collection", async () => {
      const t = await boot(dialect);
      const author = await make(t, AUTHORS, { name: "Private" });
      await make(t, BOOKS, { title: "Kept", isbn: "978-1", writtenBy: author });
      await t.nextly.delete({ collection: AUTHORS, id: author });
      // Another book takes the kept book's unique value meanwhile.
      await make(t, BOOKS, { title: "Since", isbn: "978-1" });
      // May read and restore authors, and restore books (which a restore of
      // the group needs), and may not read books.
      const reader = await userWhoMay(t, "trashgrp-reader", "read", [AUTHORS]);
      await grantTo(t, reader, "restore", [AUTHORS, BOOKS]);

      const asReader = (
        await t.nextly.trash.restore({
          id: author,
          user: { id: reader },
          overrideAccess: false,
        })
      ).item;
      // Neither the value nor the collection is named to a person who may not
      // read it: the field is under `deletedWith`.
      expect(asReader).toMatchObject({
        restored: false,
        conflicts: [{ field: "deletedWith.isbn" }],
      });
      const [hidden] = asReader.restored ? [] : asReader.conflicts;
      expect(hidden).not.toHaveProperty("value");
      expect(JSON.stringify(asReader)).not.toContain(BOOKS);
      // Trusted code is shown the value.
      expect((await t.nextly.trash.restore({ id: author })).item).toMatchObject(
        {
          restored: false,
          conflicts: [{ field: `${BOOKS}.isbn`, value: "978-1" }],
        }
      );
    });

    it.each([
      { way: "a delete", many: false },
      { way: "a bulk delete", many: true },
    ])(
      "drops the cached reads of the entries $way takes, once it commits",
      async ({ many }) => {
        const t = await boot(dialect);
        const { author, book } = await authorWithBook(t);
        const revalidator = container.get<CacheRevalidator>("cacheRevalidator");
        const flush = vi.spyOn(revalidator, "flush");

        try {
          if (many) {
            await t.nextly.bulkDelete({ collection: AUTHORS, ids: [author] });
          } else {
            await t.nextly.delete({ collection: AUTHORS, id: author });
          }
          const tags = flush.mock.calls.flatMap(call =>
            (call[0] as { tags: string[] }[]).flatMap(intent => intent.tags)
          );
          expect(tags).toContain(`nextly:${AUTHORS}:id:${author}`);
          expect(tags).toContain(`nextly:${BOOKS}:id:${book}`);
        } finally {
          flush.mockRestore();
        }
      }
    );

    it.each([
      { way: "a delete", many: false },
      { way: "a bulk delete", many: true },
    ])(
      "drops the cached reads of a surviving entry whose relation $way empties",
      async ({ many }) => {
        const t = await boot(dialect);
        const { author, book } = await authorWithBook(t);
        const note = await make(t, NOTES, { body: "About", aboutBook: book });
        const revalidator = container.get<CacheRevalidator>("cacheRevalidator");
        const flush = vi.spyOn(revalidator, "flush");

        try {
          if (many) {
            await t.nextly.bulkDelete({ collection: AUTHORS, ids: [author] });
          } else {
            await t.nextly.delete({ collection: AUTHORS, id: author });
          }
          const tags = flush.mock.calls.flatMap(call =>
            (call[0] as { tags: string[] }[]).flatMap(intent => intent.tags)
          );
          // The note stays, its relation to the book the cascade took emptied.
          expect(idOf((await read(t, NOTES, note))?.aboutBook)).toBeNull();
          expect(tags).toContain(`nextly:${NOTES}:id:${note}`);
        } finally {
          flush.mockRestore();
        }
      }
    );

    it("drops each language's cached reads of a surviving entry whose relation a delete empties", async () => {
      const { t, host, guide } = await hostWithGuide(dialect);
      await builderCollection(MEMOS, [
        { name: "note", type: "text" },
        pointsAt("guide", GUIDES, "set null"),
      ]);
      const memo = await make(t, MEMOS, { note: "See it", guide });
      await t.nextly.update({
        collection: MEMOS,
        id: memo,
        locale: "de",
        data: { note: "Siehe", _overwrite: true },
      });
      const revalidator = container.get<CacheRevalidator>("cacheRevalidator");
      const flush = vi.spyOn(revalidator, "flush");

      try {
        await t.nextly.delete({ collection: HOSTS, id: host });
        const tags = flush.mock.calls.flatMap(call =>
          (call[0] as { tags: string[] }[]).flatMap(intent => intent.tags)
        );
        expect(tags).toContain(`nextly:${MEMOS}:id:${memo}:de`);
      } finally {
        flush.mockRestore();
      }
    });

    it("drops each language's cached reads of an entry a restore puts back", async () => {
      const { t, host, guide } = await hostWithGuide(dialect);
      await t.nextly.delete({ collection: HOSTS, id: host });
      const revalidator = container.get<CacheRevalidator>("cacheRevalidator");
      const flush = vi.spyOn(revalidator, "flush");

      try {
        await t.nextly.trash.restore({ id: host });
        const tags = flush.mock.calls.flatMap(call =>
          (call[0] as { tags: string[] }[]).flatMap(intent => intent.tags)
        );
        expect(tags).toContain(`nextly:${GUIDES}:id:${guide}:en`);
        expect(tags).toContain(`nextly:${GUIDES}:id:${guide}:de`);
      } finally {
        flush.mockRestore();
      }
    });

    it("lets a person who may delete both collections delete an entry whose taken entry's translations a fresh server has not read yet", async () => {
      const { t, host, guide } = await hostWithGuide(dialect);
      const deleter = await userWhoMay(t, "trashgrp-fresh-deleter", "read", [
        HOSTS,
      ]);
      await grantTo(t, deleter, "delete", [HOSTS, GUIDES]);
      // As a server that has read no translated table yet: nothing remembered
      // about any of them, so the guide's are looked for inside the delete.
      forgetCompanionReadiness(t.adapter);

      await t.nextly.delete({
        collection: HOSTS,
        id: host,
        user: { id: deleter },
        overrideAccess: false,
      });

      expect(await read(t, GUIDES, guide)).toBeUndefined();
      expect(
        (await t.nextly.trash.list({})).items.map(item => item.itemId)
      ).toEqual([host]);
    });

    it("drops each language's cached reads of an entry a delete takes", async () => {
      const { t, host, guide } = await hostWithGuide(dialect);
      const revalidator = container.get<CacheRevalidator>("cacheRevalidator");
      const flush = vi.spyOn(revalidator, "flush");

      try {
        await t.nextly.delete({ collection: HOSTS, id: host });
        const tags = flush.mock.calls.flatMap(call =>
          (call[0] as { tags: string[] }[]).flatMap(intent => intent.tags)
        );
        expect(tags).toContain(`nextly:${GUIDES}:id:${guide}:en`);
        expect(tags).toContain(`nextly:${GUIDES}:id:${guide}:de`);
      } finally {
        flush.mockRestore();
      }
    });

    it("invalidates the cached reads of the entries it took, and of what points at them", async () => {
      const t = await boot(dialect);
      const { author, book } = await authorWithBook(t);
      const note = await make(t, NOTES, { body: "About", aboutBook: book });
      await t.nextly.delete({ collection: AUTHORS, id: author });
      const revalidator = container.get<CacheRevalidator>("cacheRevalidator");
      const flush = vi.spyOn(revalidator, "flush");

      try {
        await t.nextly.trash.restore({ id: author });
        const tags = flush.mock.calls.flatMap(call =>
          (call[0] as { tags: string[] }[]).flatMap(intent => intent.tags)
        );
        expect(tags).toContain(`nextly:${BOOKS}:id:${book}`);
        expect(tags).toContain(`nextly:${NOTES}:id:${note}`);
      } finally {
        flush.mockRestore();
      }
    });
  }
);
