/**
 * Taking a document over gives the person who lost it a For-you item, on every
 * dialect: one item, linked to the document, naming who took it over and the
 * document as that person may read it now.
 *
 * Nobody is told of their own act (a person taking back their own claim from
 * another tab, or through their own API key), a person who may no longer read
 * the document is told nothing that names it, and a document deleted since is
 * said to be gone. The banner's source, the lock row, still names the new
 * holder for whoever has the document open.
 *
 * Items are read back through the notices service's own list, the one the
 * Inbox reads, so an item recorded under the wrong person, kind or subject
 * reads as missing here exactly as it would in the admin.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { defineCollection, defineSingle, text } from "../../../config";
import { container } from "../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import type { NoticesService } from "../../notices/notices-service";
import { resolveSingleDocumentId } from "../../singles/services/single-document-access";
import { person } from "../../workflows/__tests__/helpers/step-harness";
import {
  acquireDocumentLock,
  readDocumentLock,
  type DocumentLockClaimant,
} from "../document-lock-repository";
import type { DocumentRef } from "../types";

let current: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

const app = (): TestNextly => {
  if (current === undefined) throw new Error("not booted");
  return current;
};

/** What reading and editing posts and the masthead takes. */
const EDITS: ReadonlyArray<[string, string]> = [
  ["read", "posts"],
  ["update", "posts"],
  ["read", "masthead"],
  ["update", "masthead"],
];

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: "posts",
        fields: [text({ name: "title" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: "masthead",
        fields: [text({ name: "heading" })],
      }),
    ],
  });
  expect(current.adapter.getCapabilities().dialect).toBe(dialect);
  return current;
}

/** A person claiming as the lock route claims for them. */
function asPerson(id: string): DocumentLockClaimant {
  return {
    ownerId: id,
    ownerLabel: id,
    actor: { type: "user", id },
    personName: id,
  };
}

/** A claim made through an API key `keyId` that `ownerId` made. */
function asKey(keyId: string, ownerId: string): DocumentLockClaimant {
  return {
    ownerId,
    ownerLabel: ownerId,
    actor: { type: "apiKey", id: keyId },
    personName: null,
  };
}

/** A post titled `title`, as the lock names it. */
async function post(title: string): Promise<DocumentRef> {
  const created = await app().nextly.create({
    collection: "posts",
    data: { title },
  });
  const id = (created.item as { id: string }).id;
  return { scopeKind: "collection", slug: "posts", entryId: id };
}

/** The masthead Single's document, as the Single editor names it. */
async function masthead(): Promise<DocumentRef> {
  const saved = await app().nextly.updateSingle({
    slug: "masthead",
    data: { heading: "Top", _overwrite: true },
  });
  const id = (saved.item as { id: string }).id;
  return { scopeKind: "single", slug: "masthead", entryId: id };
}

async function claim(
  ref: DocumentRef,
  who: DocumentLockClaimant,
  options?: { takeover?: boolean }
): Promise<void> {
  const got = await acquireDocumentLock(app().adapter, ref, who, options);
  if (got.status !== "acquired") {
    throw new Error(`expected to acquire, got ${got.status}`);
  }
}

/** The person's Inbox, as the list shows it. */
async function inboxOf(userId: string) {
  return (
    await container.get<NoticesService>("noticesService").find({ userId })
  ).rows;
}

/** Every takeover item stored, for anyone. */
async function storedTakeovers(): Promise<Array<{ userId: string }>> {
  return app().adapter.select<{ userId: string }>(NOTICES_TABLE, {
    columns: ["userId"],
    where: {
      and: [{ column: "kind", op: "=", value: "document-lock.taken-over" }],
    },
  });
}

describe.each(getConfiguredTestDialects())(
  "a takeover's For-you item (%s)",
  dialect => {
    it("tells the person who lost the document, once, linked to it", async () => {
      await boot(dialect);
      await person(app(), "ada", EDITS);
      await person(app(), "grace", EDITS);
      const ref = await post("Homepage");

      await claim(ref, asPerson("ada"));
      await claim(ref, asPerson("grace"), { takeover: true });

      const [shown, ...rest] = await inboxOf("ada");
      expect(rest).toEqual([]);
      expect(shown).toMatchObject({
        kind: "document-lock.taken-over",
        intent: "activity",
        title: "grace took over your edit of Homepage",
        subject: {
          link: `/admin/collections/posts/${ref.entryId}`,
          gone: false,
        },
      });
      // The taker is told nothing; the lock, which the banner reads, names them.
      expect(await inboxOf("grace")).toEqual([]);
      const lock = await readDocumentLock(app().adapter, ref);
      expect(lock?.ownerId).toBe("grace");
    });

    it("names a Single by its label and links to its page", async () => {
      await boot(dialect);
      await person(app(), "ada", EDITS);
      await person(app(), "grace", EDITS);
      const ref = await masthead();

      await claim(ref, asPerson("ada"));
      await claim(ref, asPerson("grace"), { takeover: true });

      const [shown] = await inboxOf("ada");
      expect(shown).toMatchObject({
        title: "grace took over your edit of Masthead",
        subject: { link: "/admin/singles/masthead" },
      });
    });

    it("says an API key took it over, and tells its maker nothing of their own key's act", async () => {
      await boot(dialect);
      await person(app(), "ada", EDITS);
      await person(app(), "grace", EDITS);
      const ref = await post("Homepage");

      await claim(ref, asPerson("ada"));
      // Ada's own key takes back Ada's claim: one holder, nobody displaced.
      await claim(ref, asKey("key-ada", "ada"), { takeover: true });
      expect(await storedTakeovers()).toEqual([]);

      // Grace's key takes it from Ada.
      await claim(ref, asKey("key-grace", "grace"), { takeover: true });
      const [shown] = await inboxOf("ada");
      expect(shown?.title).toBe("An API key took over your edit of Homepage");
    });

    it("tells nobody of taking over their own edit in another tab", async () => {
      await boot(dialect);
      await person(app(), "ada", EDITS);
      const ref = await post("Homepage");

      await claim(ref, asPerson("ada"));
      await claim(ref, asPerson("ada"), { takeover: true });

      expect(await storedTakeovers()).toEqual([]);
      expect(await inboxOf("ada")).toEqual([]);
    });

    it("tells a person who may not read the document nothing that names it", async () => {
      await boot(dialect);
      // Ada may edit posts but not read them.
      await person(app(), "ada", [["update", "posts"]]);
      await person(app(), "grace", EDITS);
      const ref = await post("Secret plans");

      await claim(ref, asPerson("ada"));
      await claim(ref, asPerson("grace"), { takeover: true });

      const [shown, ...rest] = await inboxOf("ada");
      expect(rest).toEqual([]);
      expect(shown?.title).toBe("This notice can no longer be shown.");
      expect(shown?.subject).toMatchObject({ link: null });
      expect(JSON.stringify(shown)).not.toContain("Secret plans");
      expect(JSON.stringify(shown)).not.toContain("grace");
    });

    it("says the document is gone once it is deleted", async () => {
      await boot(dialect);
      await person(app(), "ada", EDITS);
      await person(app(), "grace", EDITS);
      const ref = await post("Homepage");
      await claim(ref, asPerson("ada"));
      await claim(ref, asPerson("grace"), { takeover: true });

      await app().nextly.delete({ collection: "posts", id: ref.entryId });

      const [shown] = await inboxOf("ada");
      expect(shown).toMatchObject({
        body: "The document has since been deleted.",
        subject: { link: null, gone: true },
      });
      expect(JSON.stringify(shown)).not.toContain("Homepage");
    });

    it("never makes again a Single whose document is gone when its item is shown", async () => {
      await boot(dialect);
      await person(app(), "ada", EDITS);
      await person(app(), "grace", EDITS);
      const ref = await masthead();
      await claim(ref, asPerson("ada"));
      await claim(ref, asPerson("grace"), { takeover: true });
      // The Single's document removed, as a teardown or a reset leaves it.
      const single = await container
        .get<{
          getSingleBySlug(slug: string): Promise<{ tableName?: string } | null>;
        }>("singleRegistryService")
        .getSingleBySlug("masthead");
      if (!single?.tableName) throw new Error("no masthead table");
      await app().adapter.delete(single.tableName, {
        and: [{ column: "id", op: "=", value: ref.entryId }],
      });

      const [shown] = await inboxOf("ada");

      expect(shown?.subject).toMatchObject({ link: null, gone: true });
      expect(await resolveSingleDocumentId("masthead")).toBeNull();
    });

    it("takes the document over when nobody can be told", async () => {
      await boot(dialect);
      await person(app(), "ada", EDITS);
      await person(app(), "grace", EDITS);
      const ref = await post("Homepage");
      await claim(ref, asPerson("ada"));
      // The notices table is not there (a site before its schema step).
      vi.spyOn(
        container.get<NoticesService>("noticesService"),
        "ready"
      ).mockResolvedValue(false);

      await claim(ref, asPerson("grace"), { takeover: true });

      expect((await readDocumentLock(app().adapter, ref))?.ownerId).toBe(
        "grace"
      );
      expect(await storedTakeovers()).toEqual([]);
    });

    it("rolls the takeover back when its item cannot be written", async () => {
      await boot(dialect);
      await person(app(), "ada", EDITS);
      await person(app(), "grace", EDITS);
      const ref = await post("Homepage");
      await claim(ref, asPerson("ada"));
      // The item stands or falls with the takeover, as its history event does.
      vi.spyOn(
        container.get<NoticesService>("noticesService"),
        "record"
      ).mockRejectedValue(new Error("notices are down"));

      await expect(
        acquireDocumentLock(app().adapter, ref, asPerson("grace"), {
          takeover: true,
        })
      ).rejects.toThrow("notices are down");

      expect((await readDocumentLock(app().adapter, ref))?.ownerId).toBe("ada");
    });

    it("takes the document from a holder whose account is gone, telling nobody", async () => {
      await boot(dialect);
      await person(app(), "ada", EDITS);
      await person(app(), "grace", EDITS);
      const ref = await post("Homepage");
      await claim(ref, asPerson("ada"));
      await app().adapter.delete("users", {
        and: [{ column: "id", op: "=", value: "ada" }],
      });

      await claim(ref, asPerson("grace"), { takeover: true });

      expect((await readDocumentLock(app().adapter, ref))?.ownerId).toBe(
        "grace"
      );
      expect(await storedTakeovers()).toEqual([]);
    });
  }
);
