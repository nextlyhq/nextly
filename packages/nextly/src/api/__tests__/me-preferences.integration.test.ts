/**
 * The admin's preferences that follow the person, through the real catch-all
 * handler, the real preferences table and a real session:
 * `GET` and `PATCH /api/me/preferences`.
 *
 * Each value is a row of `nextly_dashboard_preferences` for the signed-in
 * person. Here each person reads and changes only their own, the Content
 * panel's folds merge rather than replace, two changes at once both keep
 * theirs, folds and values changed at once all answer, a change over the
 * stored value's cap keeps nothing, and a request with no session, with an
 * API key, from another site or over 4 KB is refused.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { defineCollection, text } from "../../config";
import type { ApiKeyService } from "../../domains/auth/services/api-key-service";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { sanitizeConfig } from "../../shared/types/config";
import { container } from "../../di/container";
import { DashboardPreferences } from "../../domains/dashboard/dashboard-preferences";
import type { MePreferences } from "../me-preferences";

const posts = defineCollection({
  slug: "posts",
  fields: [text({ name: "title" })],
});
const COLLECTIONS = [posts];

/** Where the requests are sent. */
const URL_PATH = "http://localhost/api/me/preferences";
/**
 * The `Origin` a cookie-authenticated PATCH carries. The cross-site check
 * (`auth/csrf/cross-site-session-write`, through `validateOrigin`) refuses a
 * session write with no `Origin` or `Referer`, and always accepts the
 * request's own origin, `new URL(request.url).origin`: for {@link URL_PATH}
 * that is `http://localhost`, as a page of the admin itself sends.
 */
const ORIGIN = "http://localhost";
const ROUTE = { params: Promise.resolve({ params: ["me", "preferences"] }) };

/** Every preference at its default, as a person who changed nothing reads. */
const DEFAULTS: MePreferences = {
  contentFolds: [],
  contentLastList: null,
  editorPanel: "open",
  mediaView: "grid",
};

function handlers() {
  return createDynamicHandlers({
    config: sanitizeConfig({ collections: COLLECTIONS }),
  });
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  let handle: TestNextly | undefined;
  /** The instance's first user: its super admin. */
  let ownerId = "";
  /** A second person. */
  let writerId = "";

  beforeEach(async () => {
    handle = await createTestNextly({ dialect, collections: COLLECTIONS });
    ownerId = await userNamed("owner");
    writerId = await userNamed("writer");
  });

  afterEach(async () => {
    await handle?.destroy();
    handle = undefined;
  });

  async function userNamed(name: string): Promise<string> {
    const nextly = handle!.nextly as unknown as {
      users: {
        create: (a: { data: Record<string, unknown> }) => Promise<{
          item: { id: string };
        }>;
      };
    };
    const created = await nextly.users.create({
      data: {
        email: `${name}@example.com`,
        password: "Password123!",
        name,
        isActive: true,
      },
    });
    return created.item.id;
  }

  async function sessionOf(userId: string): Promise<string> {
    const token = await signAccessToken(
      buildClaims({
        userId,
        email: `${userId}@example.com`,
        name: userId,
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET!
    );
    return `nextly_session=${token}`;
  }

  /** A full-access API key of `userId`, as the API keys service makes one. */
  async function apiKeyOf(userId: string): Promise<string> {
    const keys = handle!.getService(
      "apiKeyService"
    ) as unknown as ApiKeyService;
    const { key } = await keys.createApiKey(userId, {
      name: "script",
      tokenType: "full-access",
      expiresIn: "unlimited",
    });
    return key;
  }

  function get(headers: Record<string, string>): Promise<Response> {
    return handlers().GET(new Request(URL_PATH, { headers }), ROUTE);
  }

  function patch(
    headers: Record<string, string>,
    body: unknown
  ): Promise<Response> {
    return patchText(headers, JSON.stringify(body));
  }

  /** A PATCH whose body is `text` as written, whitespace and all. */
  function patchText(
    headers: Record<string, string>,
    text: string
  ): Promise<Response> {
    return handlers().PATCH(
      new Request(URL_PATH, {
        method: "PATCH",
        headers: { "content-type": "application/json", ...headers },
        body: text,
      }),
      ROUTE
    );
  }

  /** `cookie`'s preferences, read through GET. */
  async function read(cookie: string): Promise<MePreferences> {
    const response = await get({ cookie });
    expect(response.status).toBe(200);
    return (await response.json()) as MePreferences;
  }

  /** `body` changed for `cookie`, answering the PATCH's `item`. */
  async function change(cookie: string, body: unknown): Promise<MePreferences> {
    const response = await patch({ cookie, origin: ORIGIN }, body);
    expect(response.status).toBe(200);
    const answer = (await response.json()) as {
      message: string;
      item: MePreferences;
    };
    expect(typeof answer.message).toBe("string");
    return answer.item;
  }

  /** The error code of a refused request, from its body. */
  async function errorCode(response: Response): Promise<string> {
    const body = (await response.json()) as { error: { code: string } };
    return body.error.code;
  }

  /** The error code and its field codes of a refused request, from its body. */
  async function errorCodes(
    response: Response
  ): Promise<{ code: string; fields: string[] }> {
    const body = (await response.json()) as {
      error: { code: string; data?: { errors?: { code: string }[] } };
    };
    return {
      code: body.error.code,
      fields: (body.error.data?.errors ?? []).map(each => each.code),
    };
  }

  it("reads every preference at its default for a person who changed none", async () => {
    const owner = await sessionOf(ownerId);
    expect(await read(owner)).toEqual(DEFAULTS);
  });

  it("keeps what a person changes, each change answering every preference", async () => {
    const owner = await sessionOf(ownerId);

    const afterFolds = await change(owner, {
      contentFolds: { collections: true, "group:blog": true },
    });
    expect(afterFolds).toEqual({
      ...DEFAULTS,
      contentFolds: ["collections", "group:blog"],
    });

    // The answer carries the folds kept before, not only what this one named.
    const afterList = await change(owner, {
      contentLastList: "collection:posts",
    });
    expect(afterList).toEqual({
      contentFolds: ["collections", "group:blog"],
      contentLastList: "collection:posts",
      editorPanel: "open",
      mediaView: "grid",
    });

    const afterPanel = await change(owner, { editorPanel: "folded" });
    const expected: MePreferences = {
      contentFolds: ["collections", "group:blog"],
      contentLastList: "collection:posts",
      editorPanel: "folded",
      mediaView: "grid",
    };
    expect(afterPanel).toEqual(expected);
    expect(await read(owner)).toEqual(afterPanel);

    // A later list replaces the earlier one, and null clears it.
    await change(owner, { contentLastList: "view:recent-drafts" });
    expect((await read(owner)).contentLastList).toBe("view:recent-drafts");
    await change(owner, { contentLastList: null });
    expect((await read(owner)).contentLastList).toBeNull();
  });

  it("gives each person their own preferences", async () => {
    const owner = await sessionOf(ownerId);
    const writer = await sessionOf(writerId);
    const ownerValues: MePreferences = {
      contentFolds: ["group:blog"],
      contentLastList: "single:home",
      editorPanel: "folded",
      mediaView: "grid",
    };
    await change(owner, {
      contentFolds: { "group:blog": true },
      contentLastList: "single:home",
      editorPanel: "folded",
    });

    // The writer reads defaults, not what the owner kept.
    expect(await read(writer)).toEqual(DEFAULTS);

    const writerValues = await change(writer, {
      contentFolds: { singles: true },
      contentLastList: "collection:posts",
    });
    expect(writerValues).toEqual({
      contentFolds: ["singles"],
      contentLastList: "collection:posts",
      editorPanel: "open",
      mediaView: "grid",
    });
    expect(await read(writer)).toEqual(writerValues);

    // The writer's change left the owner's values as they were.
    expect(await read(owner)).toEqual(ownerValues);
  });

  it("keeps Media's view for the person, read by another session of theirs and by no one else", async () => {
    const owner = await sessionOf(ownerId);
    expect((await change(owner, { mediaView: "list" })).mediaView).toBe("list");

    // Another session of the same person, with nothing of the first one:
    // on another device, the browser keeps nothing, so the server's read is
    // all it has.
    const ownerElsewhere = await sessionOf(ownerId);
    expect(await read(ownerElsewhere)).toEqual({
      ...DEFAULTS,
      mediaView: "list",
    });

    // Another person reads their own: the grid, never the owner's list.
    const writer = await sessionOf(writerId);
    expect((await read(writer)).mediaView).toBe("grid");
    await change(writer, { mediaView: "grid" });
    expect((await read(ownerElsewhere)).mediaView).toBe("list");

    // Chosen back, the grid reads as it does for a person who never chose.
    await change(ownerElsewhere, { mediaView: "grid" });
    expect(await read(owner)).toEqual(DEFAULTS);
  });

  it("reads a stored view that is no view as the grid, keeping the other preferences", async () => {
    const owner = await sessionOf(ownerId);
    await change(owner, {
      editorPanel: "folded",
      contentLastList: "single:home",
    });
    // A value the admin never writes, stored by something else.
    await new DashboardPreferences(
      container.get<DrizzleAdapter>("adapter")
    ).set(ownerId, "media-view", '"tiles"');

    expect(await read(owner)).toEqual({
      ...DEFAULTS,
      contentLastList: "single:home",
      editorPanel: "folded",
      mediaView: "grid",
    });
    // And a change replaces it.
    expect((await change(owner, { mediaView: "list" })).mediaView).toBe("list");
  });

  it("refuses a view Media does not draw, keeping nothing of the change", async () => {
    const owner = await sessionOf(ownerId);
    const response = await patch(
      { cookie: owner, origin: ORIGIN },
      { mediaView: "tiles", editorPanel: "folded" }
    );
    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe("INVALID_INPUT");
    expect(await read(owner)).toEqual(DEFAULTS);
  });

  it("merges a fold change into the folds kept, letting go of one set back", async () => {
    const owner = await sessionOf(ownerId);
    await change(owner, { contentFolds: { "group:blog": true } });
    await change(owner, { contentFolds: { collections: true } });
    expect((await read(owner)).contentFolds).toEqual([
      "group:blog",
      "collections",
    ]);
    await change(owner, { contentFolds: { "group:blog": false } });
    expect((await read(owner)).contentFolds).toEqual(["collections"]);
  });

  it("keeps every fold of changes sent at once", async () => {
    const owner = await sessionOf(ownerId);
    const keys = ["collections", "singles", "views", "group:blog"];
    // Sent together, each read-modify-write races the others; a change that
    // replaced the stored list with its own view of it would lose some.
    const responses = await Promise.all(
      keys.map(key =>
        patch(
          { cookie: owner, origin: ORIGIN },
          { contentFolds: { [key]: true } }
        )
      )
    );
    expect(responses.map(response => response.status)).toEqual(
      keys.map(() => 200)
    );
    // Any order of landing; none may be lost.
    expect([...(await read(owner)).contentFolds].sort()).toEqual(
      [...keys].sort()
    );
  });

  /** Eleven folds, stored as 221 characters: one more no longer fits. */
  const NEAR_FULL = Array.from(
    { length: 11 },
    (_, n) => `group:old-fold-${String(n).padStart(2, "0")}`
  );

  it("keeps a fold past what a value holds, letting go of the oldest", async () => {
    const owner = await sessionOf(ownerId);
    for (const key of NEAR_FULL) {
      await change(owner, { contentFolds: { [key]: true } });
    }
    // Named again, the oldest becomes the newest, so the next one goes.
    await change(owner, { contentFolds: { "group:old-fold-00": true } });
    await change(owner, { contentFolds: { "group:a-new-fold": true } });
    await change(owner, { contentFolds: { "group:another-new": true } });

    const { contentFolds } = await read(owner);
    // Fails against a store that refused every fold once the value was full.
    expect(contentFolds.slice(-2)).toEqual([
      "group:a-new-fold",
      "group:another-new",
    ]);
    expect(contentFolds).toContain("group:old-fold-00");
    expect(contentFolds).not.toContain("group:old-fold-01");
    expect(JSON.stringify(contentFolds).length).toBeLessThanOrEqual(255);
  });

  it("keeps every fold of changes sent at once, letting go of the oldest to fit", async () => {
    const owner = await sessionOf(ownerId);
    for (const key of NEAR_FULL) {
      await change(owner, { contentFolds: { [key]: true } });
    }
    const keys = ["group:new-a", "group:new-b", "group:new-c"];
    // Each change lets go of the oldest under the person's lock; one that
    // built on a stale read would drop another's new fold instead.
    const responses = await Promise.all(
      keys.map(key =>
        patch(
          { cookie: owner, origin: ORIGIN },
          { contentFolds: { [key]: true } }
        )
      )
    );
    expect(responses.map(response => response.status)).toEqual(
      keys.map(() => 200)
    );
    const { contentFolds } = await read(owner);
    for (const key of keys) expect(contentFolds).toContain(key);
    expect(contentFolds).not.toContain("group:old-fold-00");
    expect(JSON.stringify(contentFolds).length).toBeLessThanOrEqual(255);
  });

  it("refuses a change whose own folds are over what a value holds, keeping nothing of it", async () => {
    const owner = await sessionOf(ownerId);
    await change(owner, { contentFolds: { collections: true } });

    // Twenty keys of 24 characters store as well over 255 characters.
    const many: Record<string, boolean> = {};
    for (let n = 1; n <= 20; n++) {
      many[`group:long-group-name-${String(n).padStart(2, "0")}`] = true;
    }
    const refused = await patch(
      { cookie: owner, origin: ORIGIN },
      {
        contentFolds: many,
        contentLastList: "collection:posts",
        editorPanel: "folded",
      }
    );
    expect(refused.status).toBe(400);
    expect(await errorCode(refused)).toBe("INVALID_INPUT");

    // Neither the folds nor the other preferences of the same body were kept.
    expect(await read(owner)).toEqual({
      contentFolds: ["collections"],
      contentLastList: null,
      editorPanel: "open",
      mediaView: "grid",
    });
  });

  it.each([
    [
      "an unknown preference beside a valid one",
      { editorPanel: "folded", theme: "dark" },
    ],
    ["an editor panel value it may not take", { editorPanel: "closed" }],
    ["a last list without its kind", { contentLastList: "posts" }],
    ["no preference at all", {}],
    [
      "a fold key with a control character",
      { contentFolds: { "group:a\nb": true } },
    ],
  ])("refuses a body with %s, keeping nothing", async (_label, body) => {
    const owner = await sessionOf(ownerId);
    const refused = await patch({ cookie: owner, origin: ORIGIN }, body);
    expect(refused.status).toBe(400);
    expect(await errorCode(refused)).toBe("INVALID_INPUT");
    expect(await read(owner)).toEqual(DEFAULTS);
  });

  it("keeps the fold keys the admin names groups and plugins with", async () => {
    const owner = await sessionOf(ownerId);
    const keys = [
      "group:my blog",
      "plugin:@nextlyhq/plugin-form-builder:open",
      "group:café / @menu",
    ];
    for (const key of keys) {
      await change(owner, { contentFolds: { [key]: true } });
    }
    // Fails against a key pattern of letters, digits and a few separators,
    // which refused all three.
    expect((await read(owner)).contentFolds).toEqual(keys);
  });

  it("keeps folds of any text within what the column holds, measured as stored", async () => {
    const owner = await sessionOf(ownerId);
    // Quotes are stored escaped, so they count twice; the non-ASCII letter
    // must still fit the column on every database.
    for (let n = 0; n < 14; n++) {
      await change(owner, {
        contentFolds: { [`group:"é" @/${String(n).padStart(2, "0")}`]: true },
      });
    }
    const { contentFolds } = await read(owner);
    expect(contentFolds.at(-1)).toBe('group:"é" @/13');
    expect(JSON.stringify(contentFolds).length).toBeLessThanOrEqual(255);
  });

  it("refuses a session's change from another site, keeping nothing of it", async () => {
    const owner = await sessionOf(ownerId);
    const body = {
      contentFolds: { "group:blog": true },
      contentLastList: "collection:posts",
      editorPanel: "folded",
    };
    const refused = await patch(
      { cookie: owner, origin: "https://evil.example" },
      body
    );
    // Fails against a route that left out the cross-site check: the change
    // would answer 200 and be kept.
    expect(refused.status).toBe(403);
    expect(await errorCode(refused)).toBe("CSRF_FAILED");
    expect(await read(owner)).toEqual(DEFAULTS);

    // The same body from the site's own pages is kept, so the refusal above
    // was the origin's, not the body's.
    expect(await change(owner, body)).toEqual({
      contentFolds: ["group:blog"],
      contentLastList: "collection:posts",
      editorPanel: "folded",
      mediaView: "grid",
    });
  });

  it("refuses a body over 4 KB, keeping nothing of it", async () => {
    const owner = await sessionOf(ownerId);
    // A valid change, padded with whitespace JSON allows, so only its size
    // is wrong: a route reading it whole would keep it.
    const padded = `{"editorPanel":"folded",${" ".repeat(4 * 1024)}"contentFolds":{"group:blog":true}}`;
    expect(JSON.parse(padded)).toEqual({
      editorPanel: "folded",
      contentFolds: { "group:blog": true },
    });
    const refused = await patchText({ cookie: owner, origin: ORIGIN }, padded);
    expect(refused.status).toBe(400);
    expect(await errorCodes(refused)).toEqual({
      code: "VALIDATION_ERROR",
      fields: ["too_large"],
    });
    expect(await read(owner)).toEqual(DEFAULTS);
  });

  it("keeps every fold and answers every change when folds and values are changed at once", async () => {
    const owner = await sessionOf(ownerId);
    // Four name a fold and the editor panel, two the panel alone, two a fold
    // alone. On MySQL a value written with a plain upsert takes the
    // preference row before the person's row, the reverse of a fold change,
    // and the two can deadlock; every change here must answer 200.
    const panels = ["folded", "open"] as const;
    const bodies: Record<string, unknown>[] = [];
    const folds: string[] = [];
    for (let n = 0; n < 8; n++) {
      const fold = `group:at-once-${n}`;
      const editorPanel = panels[n % 2];
      if (n < 4) {
        bodies.push({ contentFolds: { [fold]: true }, editorPanel });
        folds.push(fold);
      } else if (n < 6) {
        bodies.push({ editorPanel });
      } else {
        bodies.push({ contentFolds: { [fold]: true } });
        folds.push(fold);
      }
    }
    const responses = await Promise.all(
      bodies.map(body => patch({ cookie: owner, origin: ORIGIN }, body))
    );
    expect(responses.map(response => response.status)).toEqual(
      bodies.map(() => 200)
    );
    const kept = await read(owner);
    expect([...kept.contentFolds].sort()).toEqual([...folds].sort());
    expect(panels).toContain(kept.editorPanel);
  });

  it("refuses a request with no session", async () => {
    const reading = await get({});
    expect(reading.status).toBe(401);
    const changing = await patch({ origin: ORIGIN }, { editorPanel: "folded" });
    expect(changing.status).toBe(401);
  });

  it("refuses an API key, which has no preferences of its own", async () => {
    const owner = await sessionOf(ownerId);
    const key = await apiKeyOf(ownerId);

    // `personOnly` is FORBIDDEN, 403. A key is exempt from the cross-site
    // check, so a 403 here is the person-only refusal, not CSRF_FAILED.
    const reading = await get({ authorization: `Bearer ${key}` });
    expect(reading.status).toBe(403);
    expect(await errorCode(reading)).toBe("FORBIDDEN");

    const changing = await patch(
      { authorization: `Bearer ${key}` },
      { editorPanel: "folded" }
    );
    expect(changing.status).toBe(403);
    expect(await errorCode(changing)).toBe("FORBIDDEN");

    // The key's owner kept their defaults: the key wrote nothing for them.
    expect(await read(owner)).toEqual(DEFAULTS);
  });
});
