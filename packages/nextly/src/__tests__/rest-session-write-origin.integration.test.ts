/**
 * Writes a session cookie authenticates, through the real catch-all handler,
 * the real media handler, a real session and a real API key: where they come
 * from is checked before any work, and a route that reads JSON takes a JSON
 * body only.
 *
 * - A write from an origin the app does not accept (neither its own nor one
 *   `NEXTLY_ALLOWED_ORIGINS` names) is refused with `CSRF_FAILED` and stores
 *   nothing, whatever its body, on an entry, a media upload and a route the
 *   built-in router answers before its route table.
 * - The admin's own origin, an allowed origin, `Sec-Fetch-Site: same-origin`
 *   with no `Origin`, and an API key with no origin at all still write.
 * - A body that is not JSON is refused with 415 on a route that reads JSON,
 *   from the admin's own origin as well.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { POST as createEmailTemplate } from "../api/email-templates";
import { createMediaHandlers } from "../api/media-handlers";
import { buildClaims } from "../auth/jwt/claims";
import { signAccessToken } from "../auth/jwt/sign";
import { defineCollection, text } from "../config";
import type { ApiKeyService } from "../domains/auth/services/api-key-service";
import type { EmailTemplateService } from "../domains/email/services/email-template-service";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../plugins/test-nextly";
import { createDynamicHandlers } from "../routeHandler";
import { PNG_1X1 } from "../services/upload-validation/__tests__/format-fixtures";
import { _resetEnvCache } from "../shared/lib/env";
import { sanitizeConfig } from "../shared/types/config";

const posts = defineCollection({
  slug: "posts",
  fields: [text({ name: "title" })],
});
const COLLECTIONS = [posts];

/** The admin's own origin: `new URL(request.url).origin` of every request here. */
const OWN_ORIGIN = "http://localhost";
/**
 * An origin the app does not accept: another port of the same host, neither
 * the app's own origin nor one `NEXTLY_ALLOWED_ORIGINS` names unless a case
 * sets it.
 */
const OTHER_ORIGIN = "http://localhost:3423";
const ENTRIES = ["collections", "posts", "entries"];

type Headers = Record<string, string>;

function handlers() {
  return createDynamicHandlers({
    config: sanitizeConfig({ collections: COLLECTIONS }),
  });
}

function ctx(params: string[]) {
  return { params: Promise.resolve({ params }) };
}

async function codeOf(response: Response): Promise<string | undefined> {
  const json = (await response.json()) as { error?: { code?: string } };
  return json.error?.code;
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  let t: TestNextly | undefined;
  /** The install's first account, made its super-admin by its creation. */
  let ownerId = "";

  beforeEach(async () => {
    t = await createTestNextly({
      ...(dialect === "sqlite" ? {} : { dialect }),
      collections: COLLECTIONS,
    });
    const nextly = t.nextly as unknown as {
      users: {
        create: (a: { data: Record<string, unknown> }) => Promise<{
          item: { id: string };
        }>;
      };
    };
    const created = await nextly.users.create({
      data: {
        email: "owner@example.com",
        password: "Password123!",
        name: "owner",
        isActive: true,
      },
    });
    ownerId = created.item.id;
  });

  afterEach(async () => {
    delete process.env.NEXTLY_ALLOWED_ORIGINS;
    _resetEnvCache();
    await t?.destroy();
    t = undefined;
  });

  /** The session cookie the admin's requests carry for the owner. */
  async function session(): Promise<string> {
    const token = await signAccessToken(
      buildClaims({
        userId: ownerId,
        email: "owner@example.com",
        name: "owner",
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET!
    );
    return `nextly_session=${token}`;
  }

  /** A full-access API key of the owner, as the API keys service makes one. */
  async function apiKey(): Promise<string> {
    const keys = t!.getService("apiKeyService") as unknown as ApiKeyService;
    const { key } = await keys.createApiKey(ownerId, {
      name: "script",
      tokenType: "full-access",
      expiresIn: "unlimited",
    });
    return key;
  }

  /** `POST /api/collections/posts/entries` with `headers` and a raw body. */
  function createEntry(headers: Headers, body: string): Promise<Response> {
    return handlers().POST(
      new Request(`${OWN_ORIGIN}/api/${ENTRIES.join("/")}`, {
        method: "POST",
        headers,
        body,
      }),
      ctx(ENTRIES)
    );
  }

  async function storedTitles(): Promise<string[]> {
    const found = await t!.nextly.find({ collection: "posts" });
    return (found.items as Array<{ title?: string }>).map(
      item => item.title ?? ""
    );
  }

  const asJson = (title: string) => JSON.stringify({ title });

  describe("a write a session cookie authenticates", () => {
    it("is refused from an origin the app does not accept, in a text/plain body, and stores nothing", async () => {
      const response = await createEntry(
        {
          cookie: await session(),
          origin: OTHER_ORIGIN,
          "content-type": "text/plain;charset=UTF-8",
        },
        asJson("from another origin")
      );

      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe("CSRF_FAILED");
      expect(await storedTitles()).toEqual([]);
    });

    it("is refused from an origin the app does not accept, in a JSON body too", async () => {
      const response = await createEntry(
        {
          cookie: await session(),
          origin: OTHER_ORIGIN,
          "content-type": "application/json",
        },
        asJson("json from another origin")
      );

      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe("CSRF_FAILED");
      expect(await storedTitles()).toEqual([]);
    });

    it("is refused naming no origin at all: no Origin, Referer or Sec-Fetch-Site", async () => {
      const response = await createEntry(
        { cookie: await session(), "content-type": "application/json" },
        asJson("named nowhere")
      );

      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe("CSRF_FAILED");
      expect(await storedTitles()).toEqual([]);
    });

    it.each([
      ["a Bearer token that is no key", "Bearer nx_live_not-a-key"],
      ["Basic credentials", "Basic dXNlcjpwYXNz"],
    ])(
      "is refused from an origin the app does not accept with %s beside the session cookie",
      async (_label, authorization) => {
        const response = await createEntry(
          {
            cookie: await session(),
            authorization,
            origin: OTHER_ORIGIN,
            "content-type": "application/json",
          },
          asJson("with another header")
        );

        expect(response.status).toBe(403);
        expect(await codeOf(response)).toBe("CSRF_FAILED");
        expect(await storedTitles()).toEqual([]);
      }
    );

    it("is refused with Sec-Fetch-Site: same-site and no Origin", async () => {
      const response = await createEntry(
        {
          cookie: await session(),
          "sec-fetch-site": "same-site",
          "content-type": "application/json",
        },
        asJson("same site")
      );

      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe("CSRF_FAILED");
      expect(await storedTitles()).toEqual([]);
    });

    it("is refused on a delete from an origin the app does not accept, and the entry stays", async () => {
      const made = await t!.nextly.create({
        collection: "posts",
        data: { title: "kept" },
      });
      const path = [...ENTRIES, String(made.item.id)];
      const response = await handlers().DELETE(
        new Request(`${OWN_ORIGIN}/api/${path.join("/")}`, {
          method: "DELETE",
          headers: { cookie: await session(), origin: OTHER_ORIGIN },
        }),
        ctx(path)
      );

      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe("CSRF_FAILED");
      expect(await storedTitles()).toEqual(["kept"]);
    });

    it("is refused from an origin the app does not accept on a route answered before the route table", async () => {
      const path = ["admin-meta", "sidebar-groups"];
      const response = await handlers().PATCH(
        new Request(`${OWN_ORIGIN}/api/${path.join("/")}`, {
          method: "PATCH",
          headers: {
            cookie: await session(),
            origin: OTHER_ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({ groups: [{ slug: "g", name: "G" }] }),
        }),
        ctx(path)
      );

      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe("CSRF_FAILED");
    });

    it("writes from the admin's own origin", async () => {
      const response = await createEntry(
        {
          cookie: await session(),
          origin: OWN_ORIGIN,
          "content-type": "application/json",
        },
        asJson("own origin")
      );

      expect(response.status).toBe(201);
      expect(await storedTitles()).toEqual(["own origin"]);
    });

    it("writes from an origin NEXTLY_ALLOWED_ORIGINS names", async () => {
      process.env.NEXTLY_ALLOWED_ORIGINS = OTHER_ORIGIN;
      _resetEnvCache();
      const response = await createEntry(
        {
          cookie: await session(),
          origin: OTHER_ORIGIN,
          "content-type": "application/json",
        },
        asJson("allowed origin")
      );

      expect(response.status).toBe(201);
      expect(await storedTitles()).toEqual(["allowed origin"]);
    });

    it("writes with no Origin and Sec-Fetch-Site: same-origin", async () => {
      const response = await createEntry(
        {
          cookie: await session(),
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        asJson("same origin by fetch metadata")
      );

      expect(response.status).toBe(201);
      expect(await storedTitles()).toEqual(["same origin by fetch metadata"]);
    });
  });

  describe("a write an API key authenticates", () => {
    it("writes with no origin at all", async () => {
      const response = await createEntry(
        {
          authorization: `Bearer ${await apiKey()}`,
          "content-type": "application/json",
        },
        asJson("by key")
      );

      expect(response.status).toBe(201);
      expect(await storedTitles()).toEqual(["by key"]);
    });
  });

  describe("a body that is not JSON, on a route that reads JSON", () => {
    it("is refused with 415 from the admin's own origin, and stores nothing", async () => {
      const response = await createEntry(
        {
          cookie: await session(),
          origin: OWN_ORIGIN,
          "content-type": "text/plain;charset=UTF-8",
        },
        asJson("plain text")
      );

      expect(response.status).toBe(415);
      expect(await codeOf(response)).toBe("UNSUPPORTED_MEDIA_TYPE");
      expect(await storedTitles()).toEqual([]);
    });

    it("is refused with 415 from an API key too", async () => {
      const response = await createEntry(
        {
          authorization: `Bearer ${await apiKey()}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        "title=form"
      );

      expect(response.status).toBe(415);
      expect(await codeOf(response)).toBe("UNSUPPORTED_MEDIA_TYPE");
      expect(await storedTitles()).toEqual([]);
    });
  });

  describe("a media upload, which is multipart", () => {
    function upload(headers: Headers): Promise<Response> {
      const form = new FormData();
      form.append(
        "file",
        new File([new Uint8Array(PNG_1X1)], "pixel.png", { type: "image/png" })
      );
      return createMediaHandlers({ requireAuth: true }).POST(
        new Request(`${OWN_ORIGIN}/admin/api/media`, {
          method: "POST",
          headers,
          body: form,
        }),
        { params: Promise.resolve({ path: [] }) }
      );
    }

    async function mediaCount(): Promise<number> {
      const listed = await t!.nextly.media.find({ limit: 10 });
      return (listed as { items: unknown[] }).items.length;
    }

    it("uploads from the admin's own origin with a session", async () => {
      const response = await upload({
        cookie: await session(),
        origin: OWN_ORIGIN,
      });

      expect(response.status).toBe(201);
      expect(await mediaCount()).toBe(1);
    });

    it("is refused from an origin the app does not accept with a session, and stores nothing", async () => {
      const response = await upload({
        cookie: await session(),
        origin: OTHER_ORIGIN,
      });

      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe("CSRF_FAILED");
      expect(await mediaCount()).toBe(0);
    });
  });

  describe("a standalone handler an app mounts itself (nextly/api/email-templates)", () => {
    const TEMPLATE = {
      name: "Welcome",
      slug: "welcome-note",
      subject: "Hello",
      htmlContent: "<p>Hello</p>",
    };

    function postTemplate(headers: Headers, body: string): Promise<Response> {
      return createEmailTemplate(
        new Request(`${OWN_ORIGIN}/admin/api/email-templates`, {
          method: "POST",
          headers,
          body,
        })
      );
    }

    async function templateStored(): Promise<boolean> {
      const templates = t!.getService(
        "emailTemplateService"
      ) as unknown as EmailTemplateService;
      return (await templates.getTemplateBySlug(TEMPLATE.slug)) !== null;
    }

    it("is refused from an origin the app does not accept, in a text/plain body, and stores nothing", async () => {
      const response = await postTemplate(
        {
          cookie: await session(),
          origin: OTHER_ORIGIN,
          "content-type": "text/plain;charset=UTF-8",
        },
        JSON.stringify(TEMPLATE)
      );

      expect(response.status).toBe(403);
      expect(await codeOf(response)).toBe("CSRF_FAILED");
      expect(await templateStored()).toBe(false);
    });

    it("refuses a text/plain body with 415 from the admin's own origin", async () => {
      const response = await postTemplate(
        {
          cookie: await session(),
          origin: OWN_ORIGIN,
          "content-type": "text/plain;charset=UTF-8",
        },
        JSON.stringify(TEMPLATE)
      );

      expect(response.status).toBe(415);
      expect(await codeOf(response)).toBe("UNSUPPORTED_MEDIA_TYPE");
      expect(await templateStored()).toBe(false);
    });

    it("writes from the admin's own origin in a JSON body", async () => {
      const response = await postTemplate(
        {
          cookie: await session(),
          origin: OWN_ORIGIN,
          "content-type": "application/json",
        },
        JSON.stringify(TEMPLATE)
      );

      expect(response.status).toBe(201);
      expect(await templateStored()).toBe(true);
    });

    it("writes with an API key and no origin", async () => {
      const response = await postTemplate(
        {
          authorization: `Bearer ${await apiKey()}`,
          "content-type": "application/json",
        },
        JSON.stringify(TEMPLATE)
      );

      expect(response.status).toBe(201);
      expect(await templateStored()).toBe(true);
    });
  });
});
