/**
 * A collection's write response applies the related row's own field rules.
 *
 * Creating or updating an entry at a populating depth returns the document with
 * its relationships expanded. Those rows belong to another collection and carry
 * that collection's field-level `access.read` rules; the response redaction runs
 * against the SOURCE collection's schema and so cannot reach inside a populated
 * row. Without the caller travelling into expansion, the write path answers a
 * question a GET would refuse: write anything, read the response, see the field.
 *
 * The writer supplied a relationship id, not the related row's protected
 * columns, so "they just wrote it" does not cover them.
 */

import { afterEach, describe, expect, it } from "vitest";

import { userWhoMay } from "../../../__tests__/fixtures/permission-holders";
import {
  checkbox,
  defineCollection,
  relationship,
  text,
} from "../../../config";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(): Promise<{
  handler: CollectionsHandler;
  authorId: string;
}> {
  current = await createTestNextly({
    collections: [
      defineCollection({
        slug: "authors",
        // Any caller may read the row, so what the response withholds is the
        // protected FIELD alone. Without a rule a caller holding no grant on
        // `authors` is refused the whole row, which leaves no field to redact.
        access: { read: () => true },
        fields: [
          text({ name: "name" }),
          checkbox({ name: "suspended", access: { read: () => false } }),
        ],
      }),
      defineCollection({
        slug: "posts",
        fields: [
          text({ name: "title" }),
          relationship({ name: "author", relationTo: "authors" }),
        ],
      }),
    ],
  });

  // The signed-in writer. A code rule only narrows the permission, so it holds
  // read on authors, which the populated author row is judged by, and on posts,
  // whose entry a save answers it with only where it may read it.
  await userWhoMay(current, "writer-1", "read", ["authors", "posts"]);
  const handler = current.getService<CollectionsHandler>("collectionsHandler");
  const author = await handler.createEntry(
    { collectionName: "authors", overrideAccess: true },
    { name: "Ada", suspended: true }
  );
  return { handler, authorId: (author.data as { id: string }).id };
}

describe("collection write response — related-row field access (integration)", () => {
  it("withholds a related field the creator may not read", async () => {
    const { handler, authorId } = await boot();

    const result = await handler.createEntry(
      {
        collectionName: "posts",
        user: { id: "writer-1" },
        routeAuthorized: true,
        depth: 1,
      },
      { title: "Hello", author: authorId }
    );

    expect(result.success).toBe(true);
    const author = (result.data as { author?: Record<string, unknown> }).author;
    // Expanded, so the rule had a row to act on, and the protected field did
    // not survive it.
    expect(author).toMatchObject({ name: "Ada" });
    expect(author).not.toHaveProperty("suspended");
  });

  it("withholds it on update too", async () => {
    const { handler, authorId } = await boot();

    const created = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "Hello", author: authorId }
    );

    const result = await handler.updateEntry(
      {
        collectionName: "posts",
        entryId: (created.data as { id: string }).id,
        user: { id: "writer-1" },
        routeAuthorized: true,
        depth: 1,
      },
      { title: "Hello again", _overwrite: true }
    );

    expect(result.success).toBe(true);
    const author = (result.data as { author?: Record<string, unknown> }).author;
    expect(author).toMatchObject({ name: "Ada" });
    expect(author).not.toHaveProperty("suspended");
  });

  // The route let the update in, which says nothing of what the writer may read.
  it("answers the id and the version alone to a writer who may not read the entry", async () => {
    const { handler, authorId } = await boot();
    if (current) await userWhoMay(current, "writer-2", "read", ["authors"]);
    const created = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true },
      { title: "Hello", author: authorId }
    );
    const { id } = created.data as { id: string };

    const result = await handler.updateEntry(
      {
        collectionName: "posts",
        entryId: id,
        user: { id: "writer-2" },
        routeAuthorized: true,
        depth: 1,
      },
      { title: "Hello again", _overwrite: true }
    );

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ id, _rev: expect.any(String) });
  });

  // The mirror, and the reason the cases above are not enough on their own:
  // enforcing without a caller judges everyone anonymous and strips the field
  // from entitled callers too, so a passing leak test says nothing about
  // whether a trusted write still returns the whole row.
  it("still returns the whole row to a trusted write", async () => {
    const { handler, authorId } = await boot();

    const result = await handler.createEntry(
      { collectionName: "posts", overrideAccess: true, depth: 1 },
      { title: "Hello", author: authorId }
    );

    expect(
      (result.data as { author?: Record<string, unknown> }).author
    ).toHaveProperty("suspended");
  });
});
