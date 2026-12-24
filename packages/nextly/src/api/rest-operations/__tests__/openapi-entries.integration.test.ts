/**
 * The document follows the Schema Builder: a field saved to a collection is
 * in that collection's entry schemas in the next document built from the
 * site's registries, and a field removed from it is gone from them.
 *
 * The change goes through the routes the Builder's Save sends, and the
 * records are read as a running site reads them, from the registries' cached
 * listings, so a document built from a listing the save left stale fails
 * here as it would on a site.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { _recordRegisteredLocalizationForTest } from "../../../route-handler/auth-handler";
import { createDynamicHandlers } from "../../../routeHandler";
import { sanitizeConfig } from "../../../shared/types/config";
import { buildOpenApiDocument, type OpenApiDocument } from "../openapi";
import { REST_OPERATIONS } from "../table";

import { validate } from "./oas-31-validate";

let projectRoot: string;
let t: TestNextly;
let session: Record<string, string>;

/** Make a super admin, and their session's headers. */
async function signInOwner(): Promise<void> {
  const seeder = t.getService("permissionSeedService") as unknown as {
    seedSystemPermissions: () => Promise<unknown>;
  };
  await seeder.seedSystemPermissions();
  const direct = t.nextly as unknown as {
    users: {
      create(a: {
        email: string;
        password: string;
        data: Record<string, unknown>;
      }): Promise<{ item: { id: string } }>;
    };
  };
  const ownerId = (
    await direct.users.create({
      email: "owner@example.com",
      password: "Password123!",
      data: { name: "Owner", isActive: true },
    })
  ).item.id;
  const token = await signAccessToken(
    buildClaims({
      userId: ownerId,
      email: "owner@example.com",
      name: "Owner",
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  session = {
    cookie: `nextly_session=${token}`,
    // The admin's own origin: a write from nowhere the site accepts is refused before it runs.
    origin: "http://localhost",
    "content-type": "application/json",
  };
}

/** The REST handlers an app mounts, with the Builder on. */
function handlers() {
  const config = sanitizeConfig({
    collections: [],
    admin: { branding: { showBuilder: true } },
  });
  const mounted = createDynamicHandlers({ config });
  // The harness's boot records no localization; without this a development
  // request would rebuild every service on a fresh database.
  _recordRegisteredLocalizationForTest(config);
  return mounted;
}

/** Send `method` to `/api/<path>` as the super admin; it must succeed. */
async function send(
  method: "GET" | "POST",
  path: string,
  body?: unknown
): Promise<Response> {
  const request = new Request(`http://localhost/api/${path}`, {
    method,
    headers: session,
    // A read sends no body at all, as the Builder's reads send none.
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const context = {
    params: Promise.resolve({ params: path.split("?")[0].split("/") }),
  };
  const response =
    method === "GET"
      ? await handlers().GET(request, context)
      : await handlers().POST(request, context);
  expect(response.status, await response.clone().text()).toBeLessThan(300);
  return response;
}

/**
 * Save `fields` as the `articles` collection's, as the Schema Builder's Save
 * does: its review first, then the apply confirming each field the review
 * lists as removed, by name and by the count of values it showed, as the
 * admin's change dialog confirms them. A removal the request left unconfirmed
 * is refused before anything changes.
 */
async function saveArticleFields(
  fields: ReadonlyArray<Record<string, unknown>>
): Promise<void> {
  const schema = await send("GET", "collections/schema/articles");
  const { schemaVersion } = (await schema.json()) as { schemaVersion: number };
  const review = await send("POST", "collections/schema/articles/preview", {
    fields,
  });
  const { changes } = (await review.json()) as {
    changes: { removed: Array<{ name: string; rowCount?: number }> };
  };
  await send("POST", "collections/schema/articles/apply", {
    fields,
    confirmed: true,
    schemaVersion,
    resolutions: Object.fromEntries(
      changes.removed.map(field => [field.name, { action: "confirm_drop" }])
    ),
    // Left out where the save removes nothing, as the admin leaves it out.
    ...(changes.removed.length === 0
      ? {}
      : {
          confirmedDeletions: changes.removed.map(field => ({
            field: field.name,
            count: field.rowCount,
          })),
        }),
  });
}

/** The document built from the site's collections, Singles and field groups as its registries hold them now. */
async function nextDocument(): Promise<OpenApiDocument> {
  const [collections, singles, fieldGroups] = await Promise.all([
    t.getService("collectionRegistryService").getAllCollectionsForRead(),
    t.getService("singleRegistryService").getAllSinglesForRead(),
    t.getService("fieldGroupRegistryService").getAllComponents(),
  ]);
  return buildOpenApiDocument(REST_OPERATIONS, {
    version: "0.0.0",
    entities: { collections, singles, fieldGroups },
  });
}

type JsonContent = { content: Record<string, { schema: unknown }> };
type Operations = Record<string, Record<string, Record<string, unknown>>>;
type ObjectSchema = {
  properties: Record<string, unknown>;
  required?: string[];
};

/**
 * The component schema `reference` names in `document`. Each step is read
 * from the document itself, so a field found here is one a client reading the
 * document finds.
 */
function component(
  document: OpenApiDocument,
  reference: unknown
): ObjectSchema {
  const name = String((reference as { $ref?: unknown }).$ref).replace(
    "#/components/schemas/",
    ""
  );
  const { schemas } = document.components as {
    schemas: Record<string, ObjectSchema>;
  };
  expect(schemas, name).toHaveProperty(name);
  return schemas[name]!;
}

/** The `articles` entry's schema, as reading one entry answers it, and the body creating one is held to. */
function articleSchemas(document: OpenApiDocument): {
  entry: ObjectSchema;
  create: ObjectSchema;
} {
  const paths = document.paths as Operations;
  const one = paths["/collections/articles/entries/{entryId}"]?.get;
  const create = paths["/collections/articles/entries"]?.post;
  // Absent where the document was built from records that never saw the collection made.
  expect(one, "reading one `articles` entry").toBeDefined();
  expect(create, "creating an `articles` entry").toBeDefined();
  const responses = one?.responses as Record<string, JsonContent> | undefined;
  const body = create?.requestBody as JsonContent | undefined;
  return {
    entry: component(
      document,
      responses?.["2XX"]?.content["application/json"]?.schema
    ),
    create: component(document, body?.content["application/json"]?.schema),
  };
}

describe.each(getConfiguredTestDialects())(
  "the document after a Schema Builder save (%s)",
  dialect => {
    beforeEach(async () => {
      projectRoot = await mkdtemp(join(tmpdir(), "nextly-openapi-entries-"));
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        basePath: projectRoot,
      });
      await signInOwner();
      // The Builder applies its saves in development.
      vi.stubEnv("NODE_ENV", "development");
    });

    afterEach(async () => {
      await t?.destroy();
      vi.unstubAllEnvs();
      await rm(projectRoot, { recursive: true, force: true });
    });

    it("describes a field saved to a collection, and no longer one removed from it", async () => {
      // Not `title` or `slug`: every collection's table has those columns, and the Builder never
      // stores a field of either name, so neither would reach the registry this reads.
      await send("POST", "collections", {
        name: "articles",
        label: "Article",
        fields: [{ name: "headline", type: "text" }],
      });

      // Built before the change, so the change is what the next document shows.
      const before = articleSchemas(await nextDocument());
      expect(before.entry.properties).toHaveProperty("headline");
      expect(before.entry.properties).not.toHaveProperty("rating");

      await saveArticleFields([
        { name: "headline", type: "text" },
        { name: "rating", type: "number" },
      ]);
      const saved = await nextDocument();
      expect(validate(saved) ? [] : validate.errors).toEqual([]);
      const added = articleSchemas(saved);
      // A number, as the field holds one, read back null where none was given.
      expect(added.entry.properties.rating).toEqual({
        anyOf: [{ type: "number" }, { type: "null" }],
      });
      expect(added.create.properties).toHaveProperty("rating");
      expect(added.entry.properties).toHaveProperty("headline");

      await saveArticleFields([{ name: "headline", type: "text" }]);
      const removed = articleSchemas(await nextDocument());
      expect(removed.entry.properties).not.toHaveProperty("rating");
      expect(removed.create.properties).not.toHaveProperty("rating");
      expect(removed.entry.properties).toHaveProperty("headline");
    });
  }
);
