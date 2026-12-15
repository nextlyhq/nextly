/**
 * The trash through REST, and a relation to a trashed entry.
 *
 * A signed-in person's REST delete moves the entry to the trash with who
 * deleted it; `GET /trash` lists it to them, `POST /trash/restore` brings it
 * back, and `POST /trash/empty` removes it for good. While it is in the
 * trash, an entry relating to it reads as relating to nothing, as it would
 * to a deleted entry.
 *
 * @module domains/trash/__tests__/trash-rest.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { defineCollection, relationship, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";

perLanguageStorageSuite();

/** A restore's result, unwrapped from its mutation envelope. */
const restoreOf = async (
  t: TestNextly,
  args: Parameters<TestNextly["nextly"]["trash"]["restore"]>[0]
) => (await t.nextly.trash.restore(args)).item;

/** An emptying's result, unwrapped from its mutation envelope. */
const emptyOf = async (
  t: TestNextly,
  args?: Parameters<TestNextly["nextly"]["trash"]["empty"]>[0]
) => (await t.nextly.trash.empty(args)).item;

const POSTS = "trashrest_posts";
const NOTES = "trashrest_notes";
const ADMIN = "trashrest-admin";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: POSTS,
        // `code` is unique, for a restore that meets a value taken since.
        fields: [text({ name: "title" }), text({ name: "code", unique: true })],
      }),
      defineCollection({
        slug: NOTES,
        fields: [
          text({ name: "title" }),
          relationship({ name: "post", relationTo: POSTS }),
        ],
      }),
    ],
  });
  await superAdminUser(current, ADMIN);
  return current;
}

/** A REST call as the signed-in admin; its status and JSON body. */
async function rest(
  method: "GET" | "POST" | "DELETE",
  path: string[],
  options: { query?: string; body?: unknown } = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  const token = await signAccessToken(
    buildClaims({
      userId: ADMIN,
      email: `${ADMIN}@example.test`,
      name: ADMIN,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  const url = `http://localhost/api/${path.join("/")}${options.query ?? ""}`;
  const request = new Request(url, {
    method,
    headers: {
      origin: "http://localhost",
      cookie: `nextly_session=${token}`,
      ...(options.body === undefined
        ? {}
        : { "content-type": "application/json" }),
    },
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
  });
  const handlers = createDynamicHandlers();
  const context = { params: Promise.resolve({ params: path }) };
  const res = await handlers[method](request, context);
  const text = await res.text();
  return {
    status: res.status,
    body: text === "" ? {} : (JSON.parse(text) as Record<string, unknown>),
  };
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  it("a REST delete goes to the trash with who deleted it, and REST lists, restores and empties it", async () => {
    const t = await boot(dialect);
    const made = await t.nextly.create({
      collection: POSTS,
      data: { title: "By REST" },
    });
    const id = String(made.item.id);

    const deleted = await rest("DELETE", ["collections", POSTS, "entries", id]);
    expect(deleted.status).toBe(200);

    const listed = await rest("GET", ["trash"], {
      query: `?collection=${POSTS}`,
    });
    expect(listed.status).toBe(200);
    expect(listed.body.items).toEqual([
      expect.objectContaining({
        itemId: id,
        scopeSlug: POSTS,
        label: "By REST",
        trashedByKind: "user",
        trashedById: ADMIN,
      }),
    ]);
    expect(listed.body.meta).toMatchObject({ total: 1, page: 1 });

    const restored = await rest("POST", ["trash", "restore"], {
      body: { id },
    });
    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({
      message: expect.any(String),
      item: { restored: true, id },
    });
    expect(
      (await t.nextly.findByID({ collection: POSTS, id })) as unknown
    ).toMatchObject({ id, title: "By REST" });

    await rest("DELETE", ["collections", POSTS, "entries", id]);
    const emptied = await rest("POST", ["trash", "empty"], {
      body: { collection: POSTS },
    });
    expect(emptied.status).toBe(200);
    expect(emptied.body).toMatchObject({
      message: expect.any(String),
      item: { removed: [expect.objectContaining({ itemId: id })] },
    });
    const after = await rest("GET", ["trash"]);
    expect(after.body.items).toEqual([]);
  });

  it("REST walks the trash by cursor: two pages by `before` are the whole list, `meta.nextBefore` on the first alone", async () => {
    const t = await boot(dialect);
    for (const title of ["One", "Two", "Three"]) {
      const made = await t.nextly.create({
        collection: POSTS,
        data: { title },
      });
      await t.nextly.delete({ collection: POSTS, id: String(made.item.id) });
    }
    const idsOf = (body: Record<string, unknown>) =>
      (body.items as { itemId: string }[]).map(item => item.itemId);

    const whole = await rest("GET", ["trash"], {
      query: `?collection=${POSTS}`,
    });
    expect(idsOf(whole.body)).toHaveLength(3);
    expect(whole.body.meta).not.toHaveProperty("nextBefore");

    const first = await rest("GET", ["trash"], {
      query: `?collection=${POSTS}&limit=2`,
    });
    const meta = first.body.meta as { nextBefore?: string; hasNext: boolean };
    expect(idsOf(first.body)).toHaveLength(2);
    expect(meta.hasNext).toBe(true);
    expect(typeof meta.nextBefore).toBe("string");

    const second = await rest("GET", ["trash"], {
      query: `?collection=${POSTS}&limit=2&before=${encodeURIComponent(String(meta.nextBefore))}`,
    });
    expect(second.body.meta).not.toHaveProperty("nextBefore");
    expect(second.body.meta).toMatchObject({ hasNext: false, hasPrev: true });
    // Neither repeated nor skipped, in the list's own order.
    expect([...idsOf(first.body), ...idsOf(second.body)]).toEqual(
      idsOf(whole.body)
    );

    // A cursor the list did not write is refused, naming `before`.
    const forged = await rest("GET", ["trash"], {
      query: `?collection=${POSTS}&before=not-a-cursor`,
    });
    expect(forged.status).toBe(400);
  });

  it("a REST restore that meets a taken value says to free it, then restore again", async () => {
    const t = await boot(dialect);
    const made = await t.nextly.create({
      collection: POSTS,
      data: { title: "Held", code: "taken" },
    });
    const id = String(made.item.id);
    await rest("DELETE", ["collections", POSTS, "entries", id]);
    await t.nextly.create({
      collection: POSTS,
      data: { title: "Taker", code: "taken" },
    });

    const refused = await rest("POST", ["trash", "restore"], {
      body: { id },
    });

    expect(refused.status).toBe(200);
    expect(refused.body.item).toEqual({
      restored: false,
      // With the language the value is kept in, where fields are per language.
      conflicts: [expect.objectContaining({ field: "code", value: "taken" })],
    });
    // A restore takes no new value, so the answer never asks for one.
    expect(refused.body.message).toContain(
      "free it on the entry that holds it now, then restore again"
    );
    expect(String(refused.body.message).toLowerCase()).not.toMatch(
      /choose a new|give a new/
    );
  });

  it("an entry relating to a trashed one reads none of its content, and reads it again once it is restored", async () => {
    const t = await boot(dialect);
    const post = await t.nextly.create({
      collection: POSTS,
      data: { title: "Target" },
    });
    const postId = String(post.item.id);
    const note = await t.nextly.create({
      collection: NOTES,
      data: { title: "Points at it", post: postId },
    });
    const noteId = String(note.item.id);

    await t.nextly.delete({ collection: POSTS, id: postId });

    const read = async () =>
      (
        (await t.nextly.findByID({
          collection: NOTES,
          id: noteId,
          depth: 1,
        })) as unknown as Record<string, unknown>
      ).post;

    // Not populated: the note keeps only the id it held, as it would after
    // any delete, and none of the trashed entry's content reaches it.
    const whileTrashed = await read();
    expect(whileTrashed).not.toEqual(
      expect.objectContaining({ title: "Target" })
    );
    expect(JSON.stringify(whileTrashed ?? null)).not.toContain("Target");

    await restoreOf(t, { id: postId });

    expect(await read()).toEqual(
      expect.objectContaining({ id: postId, title: "Target" })
    );
  });
});
