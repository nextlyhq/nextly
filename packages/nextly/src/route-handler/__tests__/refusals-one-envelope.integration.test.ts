/**
 * Every refusal the REST request handler answers itself is the one error
 * envelope, on every configured dialect: `{ error: { code, message,
 * requestId } }`, sent as `application/problem+json`, with the request id in
 * the body the same as in the `x-request-id` header. Through the route
 * handlers, as a request reaches them:
 *
 * - a path no route answers is not found (404);
 * - a body that is not JSON is refused as invalid input (400);
 * - a method the general settings route does not take is not allowed (405),
 *   with an `Allow` header naming the methods it takes;
 * - an `/auth/...` path the auth router does not answer is not found (404).
 *
 * None answers with an `error` that is a string.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { defineCollection, text } from "../../config";
import { Nextly } from "../../direct-api/nextly";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";

const NOTES = "roenotes";

type Verb = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** A request to the route handlers, as a client sends it, signed in where `cookie` is given. */
function send(
  verb: Verb,
  path: string[],
  body?: string,
  cookie?: string
): Promise<Response> {
  const handlers = createDynamicHandlers() as unknown as Record<
    string,
    (request: Request, context: unknown) => Promise<Response>
  >;
  return handlers[verb]!(
    new Request(`http://localhost/api/${path.join("/")}`, {
      method: verb,
      ...(body === undefined ? {} : { body }),
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        // A signed-in write names the site it came from, as a browser's does:
        // the cross-site check refuses a session's write that names none.
        ...(cookie === undefined ? {} : { cookie, origin: "http://localhost" }),
      },
    }),
    { params: Promise.resolve({ params: path }) }
  );
}

/**
 * The answer read as the one envelope: its status, its code and message, and
 * that its request id is the header's. Fails, naming what was answered, for a
 * body whose `error` is a string or that is not the envelope.
 */
async function envelopeOf(response: Response): Promise<{
  status: number;
  code: string;
  message: string;
}> {
  expect(response.headers.get("content-type")).toMatch(
    /^application\/problem\+json/
  );
  const body = (await response.json()) as {
    error?: { code?: unknown; message?: unknown; requestId?: unknown };
  };
  expect(typeof body.error).toBe("object");
  expect(typeof body.error?.code).toBe("string");
  expect(typeof body.error?.message).toBe("string");
  const header = response.headers.get("x-request-id");
  expect(header).toBeTruthy();
  expect(body.error?.requestId).toBe(header);
  return {
    status: response.status,
    code: body.error!.code as string,
    message: body.error!.message as string,
  };
}

describe.each(getConfiguredTestDialects())(
  "a REST refusal the request handler answers itself (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    /** A session allowed to create notes, so a write's body is read at all. */
    let writer = "";

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        collections: [
          defineCollection({
            slug: NOTES,
            fields: [text({ name: "title" })],
          }),
        ],
      });
      const trusted = new Nextly({ overrideAccess: true });
      const seeder = t.getService("permissionSeedService") as unknown as {
        seedSystemPermissions: () => Promise<unknown>;
        seedAllCollectionPermissions: () => Promise<unknown>;
      };
      await seeder.seedSystemPermissions();
      await seeder.seedAllCollectionPermissions();
      const perms = await trusted.permissions.find({ limit: 1000 });
      const createNotes = perms.items.find(p => p.slug === `create-${NOTES}`);
      expect(createNotes, `create-${NOTES} must be seeded`).toBeDefined();
      const roleId = (
        await trusted.roles.create({
          data: {
            name: "note writers",
            slug: "note-writers",
            permissionIds: [createNotes!.id],
          },
        })
      ).item.id;
      const user = (
        await trusted.users.create({
          email: "writer@example.com",
          password: "Password123!",
          data: { name: "Writer", isActive: true, roles: [roleId] },
        })
      ).item as { id: string };
      const token = await signAccessToken(
        buildClaims({
          userId: String(user.id),
          email: "writer@example.com",
          name: "Writer",
          image: null,
          roleIds: [roleId],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET!
      );
      writer = `nextly_session=${token}`;
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it("answers a path no route answers as not found", async () => {
      expect(
        await envelopeOf(await send("GET", ["no-such-route"]))
      ).toMatchObject({ status: 404, code: "NOT_FOUND" });
    });

    it("refuses a body that is not JSON as invalid input", async () => {
      const answer = await envelopeOf(
        await send(
          "POST",
          ["collections", NOTES, "entries"],
          "{not json",
          writer
        )
      );
      expect(answer).toMatchObject({ status: 400, code: "INVALID_INPUT" });
      expect(answer.message).toMatch(/JSON/);
    });

    it("refuses a method the general settings route does not take, naming those it does", async () => {
      for (const verb of ["DELETE", "PUT"] as const) {
        const response = await send(verb, ["general-settings"]);
        const allow = response.headers.get("allow");
        expect(await envelopeOf(response)).toMatchObject({
          status: 405,
          code: "METHOD_NOT_ALLOWED",
        });
        expect(allow?.split(/,\s*/).sort()).toEqual(["GET", "PATCH"]);
      }
    });

    it("answers an /auth path the auth router does not answer as not found", async () => {
      expect(
        await envelopeOf(await send("GET", ["auth", "no-such-step"]))
      ).toMatchObject({ status: 404, code: "NOT_FOUND" });
    });
  }
);
