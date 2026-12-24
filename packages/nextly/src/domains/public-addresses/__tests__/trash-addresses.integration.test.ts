/**
 * The public addresses of entries the trash moves, judged by core alone with
 * a participant keeping its record in memory: an entry a delete takes with
 * the deleted one, through a relation the database deletes it by, lets its
 * addresses go; a restore claims again what the entry and each entry put back
 * with it hold, and is refused, rolled back, where another page took one
 * meanwhile, naming that page only where the caller may read it.
 *
 * What would separate a sound implementation from a broken one:
 * - a cascaded entry's claim kept, so the next page at its address is
 *   refused (on the single and the batch delete, and still after emptying);
 * - a restore that brings an entry back live at an address another page
 *   holds, or one that brings it back without claiming its address again;
 * - a refusal naming a page, or an entry deleted with the restored one, the
 *   caller may not read;
 * - a restore of a Draft/Published entry, which comes back a draft and holds
 *   nothing, refused as if it claimed its address;
 * - address work, or its module, loaded where no plugin takes part;
 * - other in-transaction handlers of a cascaded entry run as if it were
 *   saved.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { NextlyError } from "../../../errors/nextly-error";
import { resetFilterRegistry } from "../../../filters";
import { getActiveHookRegistry } from "../../../hooks/hook-registry";
import type { InTransactionRunner } from "../../../hooks/types";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import {
  addParticipant,
  newSaveKey,
  removeParticipant,
  type AddressHolder,
  type ParticipantRunner,
} from "../participants";

import { memoryParticipant } from "./memory-participant";

/** How often the trash's address work ran, counted by the module itself. */
const work = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../trash-addresses", async importOriginal => {
  const actual = await importOriginal<typeof import("../trash-addresses")>();
  return {
    ...actual,
    releaseTaken: (...args: Parameters<typeof actual.releaseTaken>) => {
      work.calls += 1;
      return actual.releaseTaken(...args);
    },
    reclaimRestored: (...args: Parameters<typeof actual.reclaimRestored>) => {
      work.calls += 1;
      return actual.reclaimRestored(...args);
    },
  };
});

// Integration files share fixed system-table names, so this file keeps its own slugs.
const AUTHORS = "tpa_authors";
const LINKS = "tpa_links";
const SHORTS = "tpa_shorts";
const DOCS = "tpa_docs";

let current: TestNextly | undefined;
const joined: ParticipantRunner[] = [];

afterEach(async () => {
  for (const runner of joined.splice(0)) removeParticipant(runner);
  await current?.destroy();
  current = undefined;
  resetFilterRegistry();
  vi.unstubAllEnvs();
});

/** A participant keeping its record in memory, taking part until the test ends. */
function join() {
  const participant = memoryParticipant();
  addParticipant(participant.runner, "plugin:test");
  joined.push(participant.runner);
  return participant;
}

/**
 * A plugin standing in for the SEO plugin's settings: the address of each
 * type made in the Schema Builder here. Links and shorts share one space.
 */
const addresses = definePlugin({
  name: "@test/trash-address-source",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init(ctx) {
    const templates: Record<string, string> = {
      [LINKS]: "/go/{handle}",
      [SHORTS]: "/go/{handle}",
      [DOCS]: "/docs/{handle}",
    };
    ctx.filters.add(
      "publicAddress.template",
      (value: string | undefined, context: { slug: string }) =>
        templates[context.slug] ?? value
    );
  },
});

/** A relationship to `target` deleted with its target. */
function deletedWith(name: string, target: string): Record<string, unknown> {
  return {
    name,
    type: "relationship",
    options: { target, relationType: "manyToOne", onDelete: "cascade" },
  };
}

/** A collection made in the Schema Builder; in development its foreign keys apply at once. */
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
 * Authors (no address); links at /go/{handle}, deleted with their author;
 * shorts at /go/{handle} too, on their own; docs with Draft/Published at
 * /docs/{handle}, deleted with their author.
 */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  vi.stubEnv("NODE_ENV", "development");
  current = await createTestNextly({ dialect, plugins: [addresses] });
  const text = (name: string) => ({ name, type: "text" });
  await builderCollection(AUTHORS, [text("name")]);
  await builderCollection(LINKS, [
    text("title"),
    text("handle"),
    deletedWith("author", AUTHORS),
  ]);
  await builderCollection(SHORTS, [text("title"), text("handle")]);
  await builderCollection(
    DOCS,
    [text("title"), text("handle"), deletedWith("author", AUTHORS)],
    { status: true }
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

/** An author with a link at /go/`handle`, titled `title`. */
async function authorWithLink(t: TestNextly, handle = "x", title = "First") {
  const author = await make(t, AUTHORS, { name: "Ann" });
  const link = await make(t, LINKS, { title, handle, author });
  return { author, link };
}

/**
 * Let go of what `holder` holds in `participant`'s record by hand, as a
 * delete now does: a restore test then judges the restore alone, whatever a
 * delete left in the record.
 */
async function forget(
  t: TestNextly,
  participant: ReturnType<typeof memoryParticipant>,
  holder: AddressHolder
): Promise<void> {
  await t.adapter.transaction(tx =>
    participant.runner.record([{ holder, holds: [] }], tx, newSaveKey())
  );
}

/** A refusal as its caller is told it. */
function refusalOf(error: unknown): unknown {
  return NextlyError.is(error)
    ? { code: error.code, message: error.publicMessage }
    : error;
}

async function exists(
  t: TestNextly,
  collection: string,
  id: string
): Promise<boolean> {
  try {
    await t.nextly.findByID({ collection, id, depth: 0 });
    return true;
  } catch (error) {
    if (NextlyError.is(error) && error.statusCode === 404) return false;
    throw error;
  }
}

describe.each(getConfiguredTestDialects())(
  "the addresses of entries the trash moves (%s)",
  dialect => {
    it("lets a link deleted with its author give up its address", async () => {
      const t = await boot(dialect);
      const record = join();
      const { author, link } = await authorWithLink(t);
      expect(record.held()).toEqual({ "en|/go/x": `${LINKS}:${link}` });

      await t.nextly.delete({ collection: AUTHORS, id: author });

      expect(record.held()).toEqual({});
      const next = await make(t, LINKS, { title: "Next", handle: "x" });
      expect(record.held()).toEqual({ "en|/go/x": `${LINKS}:${next}` });
    });

    it("keeps the address free once the trash is emptied", async () => {
      const t = await boot(dialect);
      const record = join();
      const { author } = await authorWithLink(t);
      await t.nextly.delete({ collection: AUTHORS, id: author });

      await t.nextly.trash.empty({});

      expect((await t.nextly.trash.list({})).items).toEqual([]);
      const next = await make(t, SHORTS, { title: "Next", handle: "x" });
      expect(record.held()).toEqual({ "en|/go/x": `${SHORTS}:${next}` });
    });

    it("lets go on a batch delete too", async () => {
      const t = await boot(dialect);
      const record = join();
      const { author } = await authorWithLink(t);

      const { failures } = await t.nextly.bulkDelete({
        collection: AUTHORS,
        ids: [author],
      });

      expect(failures).toEqual([]);
      expect(record.held()).toEqual({});
      const next = await make(t, SHORTS, { title: "Next", handle: "x" });
      expect(record.held()).toEqual({ "en|/go/x": `${SHORTS}:${next}` });
    });

    it("claims a restored link's address again", async () => {
      const t = await boot(dialect);
      const record = join();
      const { author, link } = await authorWithLink(t);
      await t.nextly.delete({ collection: AUTHORS, id: author });
      await forget(t, record, { collection: LINKS, id: link });

      await t.nextly.trash.restore({ id: author });

      expect(record.held()).toEqual({ "en|/go/x": `${LINKS}:${link}` });
    });

    it("refuses a restore whose link's address another page took, naming it to a super admin", async () => {
      const t = await boot(dialect);
      const record = join();
      const { author, link } = await authorWithLink(t);
      await t.nextly.delete({ collection: AUTHORS, id: author });
      await forget(t, record, { collection: LINKS, id: link });
      const other = await make(t, SHORTS, { title: "Second", handle: "x" });
      const admin = await superAdminUser(t, "tpa-admin");

      const refused = await t.nextly.trash
        .restore({ id: author, user: { id: admin }, overrideAccess: false })
        .then(() => undefined, refusalOf);

      expect(refused).toEqual({
        code: "DUPLICATE",
        message: `An entry deleted together with this one ("First" in "${LINKS}") had /go/x (en), which is now the address of "Second" in "${SHORTS}", so this entry cannot be restored. Give that page another address, then restore this entry again.`,
      });
      // Nothing came back, the record is kept, and the other page holds on.
      expect(await exists(t, AUTHORS, author)).toBe(false);
      expect(await exists(t, LINKS, link)).toBe(false);
      expect(
        (await t.nextly.trash.list({})).items.map(item => item.itemId)
      ).toEqual([author]);
      expect(record.held()).toEqual({ "en|/go/x": `${SHORTS}:${other}` });
    });

    it("names no page, nor an entry deleted with it, the person may not read", async () => {
      const t = await boot(dialect);
      const record = join();
      const { author, link } = await authorWithLink(t);
      await t.nextly.delete({ collection: AUTHORS, id: author });
      await forget(t, record, { collection: LINKS, id: link });
      await make(t, SHORTS, { title: "Second", handle: "x" });
      // May read authors and links, not shorts.
      const reader = await userWhoMay(t, "tpa-reads-links", "read", [
        AUTHORS,
        LINKS,
      ]);
      await grantTo(t, reader, "restore", [AUTHORS, LINKS]);
      // May read authors only.
      const blind = await userWhoMay(t, "tpa-reads-authors", "read", [AUTHORS]);
      await grantTo(t, blind, "restore", [AUTHORS, LINKS]);
      const restoreAs = (id: string) =>
        t.nextly.trash
          .restore({ id: author, user: { id }, overrideAccess: false })
          .then(() => undefined, refusalOf);

      const toReader = await restoreAs(reader);
      const toBlind = await restoreAs(blind);

      const unnamed =
        "which is now the address of another page, so this entry cannot be restored. Ask someone who can edit that page to change its address, then restore this entry again.";
      expect(toReader).toEqual({
        code: "DUPLICATE",
        message: `An entry deleted together with this one ("First" in "${LINKS}") had /go/x (en), ${unnamed}`,
      });
      expect(toBlind).toEqual({
        code: "DUPLICATE",
        message: `An entry deleted together with this one had /go/x (en), ${unnamed}`,
      });
      expect(await exists(t, LINKS, link)).toBe(false);
    });

    it("refuses a restored entry whose own address another page took", async () => {
      const t = await boot(dialect);
      const record = join();
      const link = await make(t, LINKS, { title: "Root", handle: "r" });
      await t.nextly.delete({ collection: LINKS, id: link });
      await forget(t, record, { collection: LINKS, id: link });
      const other = await make(t, SHORTS, { title: "Taker", handle: "r" });

      const refused = await t.nextly.trash
        .restore({ id: link })
        .then(() => undefined, refusalOf);

      expect(refused).toEqual({
        code: "DUPLICATE",
        message: `/go/r (en) is now the address of "Taker" in "${SHORTS}", so this entry cannot be restored. Give that page another address, then restore this entry again.`,
      });
      expect(await exists(t, LINKS, link)).toBe(false);
      expect(record.held()).toEqual({ "en|/go/r": `${SHORTS}:${other}` });
    });

    it("restores a published doc as a draft, claiming nothing, though its address is taken", async () => {
      const t = await boot(dialect);
      const record = join();
      const author = await make(t, AUTHORS, { name: "Ann" });
      const doc = await make(t, DOCS, {
        title: "Guide",
        handle: "guide",
        author,
        status: "published",
      });
      expect(record.held()).toEqual({ "en|/docs/guide": `${DOCS}:${doc}` });
      await t.nextly.delete({ collection: AUTHORS, id: author });
      await forget(t, record, { collection: DOCS, id: doc });
      const other = await make(t, DOCS, {
        title: "Other guide",
        handle: "guide",
        status: "published",
      });

      await t.nextly.trash.restore({ id: author });

      expect(await exists(t, DOCS, doc)).toBe(true);
      expect(record.held()).toEqual({ "en|/docs/guide": `${DOCS}:${other}` });
    });

    it("does no address work where no plugin takes part", async () => {
      const t = await boot(dialect);
      const { author, link } = await authorWithLink(t);
      const before = work.calls;

      await t.nextly.delete({ collection: AUTHORS, id: author });
      await t.nextly.trash.restore({ id: author });

      expect(work.calls).toBe(before);
      expect(await exists(t, LINKS, link)).toBe(true);
    });

    it("runs no other in-transaction handler of an entry deleted with another", async () => {
      const t = await boot(dialect);
      join();
      const seen: string[] = [];
      const handler: InTransactionRunner = async (_tx, write) => {
        seen.push(`${write.operation}:${write.id}`);
      };
      const registry = getActiveHookRegistry();
      registry.registerInTransaction(LINKS, handler);
      try {
        const { author, link } = await authorWithLink(t);
        // The handler runs for a save of a link: it is registered.
        expect(seen).toEqual([`create:${link}`]);

        await t.nextly.delete({ collection: AUTHORS, id: author });

        expect(seen).toEqual([`create:${link}`]);
      } finally {
        registry.unregisterInTransaction(LINKS, handler);
      }
    });
  }
);
