/**
 * A collection list's rows carry each one's review state when the read asks for it
 * (`reviewState: true`): each part where it stands, as the document's own review read places it
 * (stage, its label and colour, assignee, whom it waits for, when it is due, the revision and
 * version a move names as seen, a stage the workflow no longer has, and its last move's kind,
 * time and stage moved into), read for the whole page at once: a page's last moves cost the same
 * statements for one row as for fifty. Only a reader the list admits as someone gets it: a
 * visitor's rows carry no review key at all, a read that does not ask gets none, and a row or a
 * language the reader may not read is never listed, so neither is its last move. On every
 * configured dialect.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { afterEach, describe, expect, it } from "vitest";

import { grantPublic } from "../../../__tests__/helpers/public-role";
import { statementsOf } from "../../../database/__tests__/integration/helpers/count-statements";
import { defineCollection, text } from "../../../config";
import {
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import type { CollectionsHandler } from "../../../services/collections-handler";
import { workflowDefinitionHash } from "../hash";
import { takeWorkflowStep, type WorkflowCaller } from "../steps";

import {
  bootSteps,
  entry,
  partOf,
  person,
  publishedPastReview,
  saveIn,
  seedState,
} from "./helpers/step-harness";
import { editorial } from "./helpers/step-workflows";

// Written for per-language storage, as every installation runs it (`storage-layout`).
perLanguageStorageSuite();

const HASH = workflowDefinitionHash(editorial);

/** The fields of a part the list's review state and the document's review read both name. */
const SHARED_FIELDS = [
  "part",
  "stage",
  "stageLabel",
  "stageColour",
  "assignee",
  "waitingFor",
  "dueAt",
  "revision",
  "version",
  "removedStage",
  "reviewStage",
] as const;

/** What a listed part names of its last move: the kind, the time and the stage moved into. */
const LAST_MOVE_FIELDS = ["kind", "at", "to"] as const;

type Doc = Record<string, unknown>;

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

/** Notices anyone may read, under a workflow: a visitor lists their published ones. */
const notices = defineCollection({
  slug: "notices",
  status: true,
  versions: { drafts: true },
  workflow: editorial,
  access: { read: () => true },
  fields: [text({ name: "title" })],
});

/** One part, keeping only the fields both reads name, its last move narrowed as a list names it. */
function shared(part: Doc): Doc {
  const move = part.lastMove as Doc | null | undefined;
  return {
    ...Object.fromEntries(SHARED_FIELDS.map(key => [key, part[key] ?? null])),
    lastMove:
      move == null
        ? null
        : Object.fromEntries(LAST_MOVE_FIELDS.map(key => [key, move[key]])),
  };
}

/** Under the editorial workflow, with a read rule that shows its readers the public rows only. */
const circulars = defineCollection({
  slug: "circulars",
  status: true,
  versions: { drafts: true },
  workflow: editorial,
  access: {
    read: () => ({ team: { equals: "public" } }) as unknown as boolean,
  },
  fields: [text({ name: "title" }), text({ name: "team" })],
});

/**
 * Takes `name` on one part of a document, as `caller`, seeing it as the document's review read
 * gives it: the revision and version a caller who just read it sends.
 */
async function take(
  app: TestNextly,
  slug: string,
  entryId: string,
  name: string,
  caller: WorkflowCaller,
  options: { part?: string | null; comment?: string } = {}
): Promise<void> {
  const part = options.part ?? null;
  const review = (await app.nextly.workflows.reviewState({
    document: { collection: slug, id: entryId },
  })) as unknown as { parts: Doc[] };
  const read = review.parts.find(each => each.part === part);
  await takeWorkflowStep(app.adapter, {
    document: { scopeKind: "collection", scopeSlug: slug, entryId },
    step: name,
    parts: [part],
    seen: [
      {
        part,
        revision: Number(read?.revision ?? 0),
        version: String(read?.version),
      },
    ],
    comment: options.comment ?? null,
    caller,
  });
}

/** Each listed row's parts, by row id. */
function partsById(items: readonly unknown[]): Map<string, Doc[]> {
  return new Map(
    (items as Doc[]).map(row => [
      String(row.id),
      ((row._review as { parts: Doc[] } | undefined)?.parts ?? []) as Doc[],
    ])
  );
}

describe.each(getConfiguredTestDialects())(
  "a list's review state (%s)",
  dialect => {
    it("gives each row's parts where the document's own review read places them", async () => {
      t = await bootSteps(dialect);
      await person(t, "sam", [
        ["read", "posts"],
        ["sign-off", "posts"],
      ]);
      // Never moved: every part where its content puts it.
      const fresh = await entry(t, "posts");
      // Its English part in Legal check, assigned to Sam; its Spanish part stranded.
      const moved = await entry(t, "posts");
      await seedState(t, partOf("posts", moved, "en"), "legal", {
        definitionHash: HASH,
        assignee: { kind: "user", id: "sam" },
      });
      await seedState(t, partOf("posts", moved, "es"), "gone", {
        definitionHash: HASH,
      });
      // Live in both languages with nothing unpublished: no part has a stage.
      const live = await entry(t, "posts");
      await saveIn(t, "posts", live, "en", {
        title: "Hello",
        status: "published",
      });
      await saveIn(t, "posts", live, "es", {
        title: "Hola",
        status: "published",
      });

      const listed = await t.nextly.find({
        collection: "posts",
        status: "all",
        overrideAccess: false,
        user: { id: "sam" },
        locale: "all",
        reviewState: true,
      } as never);
      const rows = listed.items as Doc[];
      expect(rows.map(row => String(row.id)).sort()).toEqual(
        [fresh, moved, live].sort()
      );
      for (const row of rows) {
        const review = (await t.nextly.workflows.reviewState({
          document: { collection: "posts", id: String(row.id) },
        })) as unknown as { parts: Doc[] };
        const listedParts = ((row._review as { parts: Doc[] }).parts ?? [])
          .map(shared)
          .sort((a, b) => String(a.part).localeCompare(String(b.part)));
        const readParts = review.parts
          .map(shared)
          .sort((a, b) => String(a.part).localeCompare(String(b.part)));
        expect(listedParts, String(row.id)).toEqual(readParts);
      }
      // And what each says of a stage's kind is the stage's: Legal check is left by an approval;
      // Writing, and a removed stage read as Writing, are not.
      const reviewStageOf = (id: string, part: string | null) =>
        (
          rows.find(row => String(row.id) === id)?._review as { parts: Doc[] }
        ).parts.find(each => each.part === part)?.reviewStage;
      expect({
        legal: reviewStageOf(moved, "en"),
        removed: reviewStageOf(moved, "es"),
        writing: reviewStageOf(fresh, "en"),
      }).toEqual({ legal: true, removed: false, writing: false });
    });

    it("gives a row only the parts the read may see, never a language it may not read", async () => {
      // Letters are read in every language but Spanish: a row read by Sam names no Spanish part,
      // whatever stage it stands in.
      t = await bootSteps(dialect);
      await person(t, "sam", [
        ["read", "letters"],
        ["update", "letters"],
      ]);
      const id = await entry(t, "letters");
      await seedState(t, partOf("letters", id, "es"), "legal", {
        definitionHash: HASH,
      });

      const listed = await t.nextly.find({
        collection: "letters",
        status: "all",
        overrideAccess: false,
        user: { id: "sam" },
        reviewState: true,
      } as never);
      const parts = ((listed.items[0] as Doc)._review as { parts: Doc[] })
        .parts;
      expect(parts.map(part => part.part)).not.toContain("es");
      expect(parts.length).toBeGreaterThan(0);
    });

    it("gives somebody who only reads the collection no review key, whatever stage a row stands in", async () => {
      t = await bootSteps(dialect);
      await person(t, "sam", [
        ["read", "pages"],
        ["update", "pages"],
      ]);
      await person(t, "ori", [["read", "pages"]]);
      const system: WorkflowCaller = { kind: "system" };
      const sent = await entry(t, "pages");
      await take(t, "pages", sent, "send", system);
      await entry(t, "pages");

      const rowsOf = async (id: string) =>
        (
          await t!.nextly.find({
            collection: "pages",
            status: "all",
            overrideAccess: false,
            user: { id },
            reviewState: true,
          } as never)
        ).items as Doc[];
      const told = await rowsOf("ori");
      expect(told).toHaveLength(2);
      for (const row of told) expect(row).not.toHaveProperty("_review");
      // The control: whoever works on the collection is given it for the same rows.
      const worked = await rowsOf("sam");
      expect(worked).toHaveLength(2);
      for (const row of worked) expect(row).toHaveProperty("_review");
    });

    it("gives a visitor's rows, and a read that does not ask, no review key at all", async () => {
      t = await bootSteps(dialect, undefined, {
        collections: [notices],
        seedPublic: true,
      });
      await person(t, "sam", [
        ["read", "notices"],
        ["update", "notices"],
      ]);
      const id = await entry(t, "notices");
      await (
        t.getService("collectionsHandler") as CollectionsHandler
      ).updateEntry(
        { collectionName: "notices", entryId: id, overrideAccess: true },
        { ...publishedPastReview({ status: "published" }), _overwrite: true }
      );

      // A visitor, over REST with no credentials, asking for the review state: the Public role
      // may read notices.
      await grantPublic(t, ["read-notices"]);
      const path = ["collections", "notices", "entries"];
      const response = await createDynamicHandlers().GET(
        new Request(`http://localhost/api/${path.join("/")}?reviewState=true`, {
          headers: { origin: "http://localhost" },
        }),
        { params: Promise.resolve({ params: path }) }
      );
      const visitor = (await response.json()) as { items?: Doc[] };
      expect(response.status).toBe(200);
      expect(visitor.items).toHaveLength(1);
      expect(visitor.items?.[0]).not.toHaveProperty("_review");

      const unasked = await t.nextly.find({
        collection: "notices",
        status: "all",
        overrideAccess: false,
        user: { id: "sam" },
      } as never);
      expect(unasked.items).toHaveLength(1);
      expect(unasked.items[0]).not.toHaveProperty("_review");

      // The same reader asking gets it: the key's absence above is the visitor's, not the row's.
      const asked = await t.nextly.find({
        collection: "notices",
        status: "all",
        overrideAccess: false,
        user: { id: "sam" },
        reviewState: true,
      } as never);
      expect(asked.items[0]).toHaveProperty("_review");
    });

    it("gives each row's parts their last move, for every kind of move, as the document's review read names it", async () => {
      t = await bootSteps(dialect);
      const alice = await person(t, "alice", [
        ["read", "pages"],
        ["update", "pages"],
      ]);
      const bob = await person(t, "bob", [
        ["read", "pages"],
        ["sign-off", "pages"],
      ]);
      // Each Page left by a different kind of move: submitted, approved, sent back with a request
      // for changes, parked by a move, and one never moved.
      const submitted = await entry(t, "pages");
      await take(t, "pages", submitted, "send", alice);
      const approved = await entry(t, "pages");
      await take(t, "pages", approved, "send", alice);
      await take(t, "pages", approved, "clear", bob);
      const sentBack = await entry(t, "pages");
      await take(t, "pages", sentBack, "send", alice);
      await take(t, "pages", sentBack, "bounce", bob, {
        comment: "Shorten the intro",
      });
      const parked = await entry(t, "pages");
      await take(t, "pages", parked, "send", alice);
      await take(t, "pages", parked, "park", alice, {
        comment: "Waiting on photos",
      });
      const fresh = await entry(t, "pages");

      const listed = await t.nextly.find({
        collection: "pages",
        status: "all",
        overrideAccess: false,
        user: { id: "bob" },
        reviewState: true,
      } as never);
      const parts = partsById(listed.items);
      const moveOf = (id: string) => {
        const [only] = parts.get(id) ?? [];
        return (only as Doc | undefined)?.lastMove;
      };

      // The kind, when and the stage moved into: enough to tell changes requested from Drafting,
      // though both stand in Writing.
      expect(moveOf(submitted)).toEqual({
        kind: "workflow-submit",
        at: expect.any(Date),
        to: "legal",
      });
      expect(moveOf(approved)).toEqual({
        kind: "workflow-approve",
        at: expect.any(Date),
        to: "cleared",
      });
      expect(moveOf(sentBack)).toEqual({
        kind: "workflow-request-changes",
        at: expect.any(Date),
        to: "writing",
      });
      expect(moveOf(parked)).toEqual({
        kind: "workflow-move",
        at: expect.any(Date),
        to: "hold",
      });
      expect(moveOf(fresh)).toBeNull();
      // Only the columns the list needs: no actor, no comment.
      expect(Object.keys(moveOf(sentBack) as Doc).sort()).toEqual([
        "at",
        "kind",
        "to",
      ]);
      // The same move the document's own review read names, each of its fields as listed.
      for (const id of [submitted, approved, sentBack, parked, fresh]) {
        const review = (await t.nextly.workflows.reviewState({
          document: { collection: "pages", id },
        })) as unknown as { parts: Doc[] };
        expect(shared((parts.get(id) ?? [])[0]), id).toEqual(
          shared(review.parts[0])
        );
      }
    });

    it("reads a page's last moves in the same statements for one row as for fifty", async () => {
      t = await bootSteps(dialect);
      await person(t, "sam", [
        ["read", "pages"],
        ["update", "pages"],
      ]);
      const system: WorkflowCaller = { kind: "system" };
      const ids: string[] = [];
      for (let at = 0; at < 50; at += 1) {
        const id = await entry(t, "pages");
        // Every row moved, so each page has last moves to read whichever rows it holds.
        await take(t, "pages", id, "send", system);
        ids.push(id);
      }
      const listOf = (limit: number) =>
        t!.nextly.find({
          collection: "pages",
          status: "all",
          overrideAccess: false,
          user: { id: "sam" },
          reviewState: true,
          limit,
        } as never);

      // Read once first, so the reader's roles and permissions, which a request caches, are read
      // by neither count: what is left is what the page itself costs.
      await listOf(1);
      let fifty: { items: unknown[] } = { items: [] };
      const fiftyRows = await statementsOf(dialect, async () => {
        fifty = await listOf(50);
      });
      let one: { items: unknown[] } = { items: [] };
      const oneRow = await statementsOf(dialect, async () => {
        one = await listOf(1);
      });
      const eventReads = (statements: string[]) =>
        statements.filter(statement =>
          statement.includes("nextly_content_event")
        );

      // Both pages did read last moves: every listed row names one.
      expect(fifty.items).toHaveLength(50);
      expect(one.items).toHaveLength(1);
      for (const [, parts] of partsById([...fifty.items, ...one.items])) {
        expect(parts[0]?.lastMove).toMatchObject({ kind: "workflow-submit" });
      }
      // Two statements for the page: the latest event of each row's parts, then those events.
      expect(
        eventReads(fiftyRows),
        eventReads(fiftyRows).join("\n")
      ).toHaveLength(2);
      expect(eventReads(oneRow)).toHaveLength(2);
      // And the whole list read, review state and all, costs no more statements for fifty rows.
      expect(
        fiftyRows.length,
        `1 row:\n${oneRow.join("\n")}\n\n50 rows:\n${fiftyRows.join("\n")}`
      ).toBe(oneRow.length);
    });

    it("never lists a row or a language its reader may not read, so never its last move", async () => {
      t = await bootSteps(dialect, undefined, { collections: [circulars] });
      await person(t, "sam", [
        ["read", "circulars"],
        ["update", "circulars"],
        ["read", "letters"],
        ["update", "letters"],
      ]);
      const system: WorkflowCaller = { kind: "system" };
      const created = async (team: string) =>
        (
          (await t!.nextly.create({
            collection: "circulars",
            data: { title: team, team },
          } as never)) as unknown as { item: { id: string } }
        ).item.id;
      const open = await created("public");
      const hidden = await created("private");
      for (const id of [open, hidden]) {
        await take(t, "circulars", id, "send", system);
      }
      // A letter moved in Spanish, which Sam may not read letters in, and in English, which he may.
      const letter = await entry(t, "letters");
      await take(t, "letters", letter, "send", system, { part: "es" });
      await take(t, "letters", letter, "send", system, { part: "en" });

      const listed = await t.nextly.find({
        collection: "circulars",
        status: "all",
        overrideAccess: false,
        user: { id: "sam" },
        reviewState: true,
      } as never);
      const rows = partsById(listed.items);
      expect([...rows.keys()]).toEqual([open]);
      expect(rows.get(open)?.[0]?.lastMove).toMatchObject({
        kind: "workflow-submit",
      });
      expect(JSON.stringify(listed)).not.toContain(hidden);

      const letters = await t.nextly.find({
        collection: "letters",
        status: "all",
        overrideAccess: false,
        user: { id: "sam" },
        reviewState: true,
      } as never);
      const letterParts = partsById(letters.items).get(letter) ?? [];
      expect(letterParts.map(part => part.part)).not.toContain("es");
      expect(
        letterParts.find(part => part.part === "en")?.lastMove
      ).toMatchObject({ kind: "workflow-submit", to: "legal" });
    });
  }
);
