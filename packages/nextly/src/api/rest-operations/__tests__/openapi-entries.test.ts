/**
 * The document given the site's own collections, Singles and field groups:
 * each row that carries an entry is described once per collection or Single,
 * its entry and bodies by that entity's fields, and every other row exactly
 * as it is without them.
 */
import { describe, expect, it } from "vitest";

import {
  EVERY_FIELD_TYPE_COLLECTIONS,
  EVERY_FIELD_TYPE_FIELD_GROUPS,
  EVERY_FIELD_TYPE_SINGLES,
} from "../../../domains/schema/services/__fixtures__/every-field-type-records";
import { entrySchemas } from "../entry-schemas";
import { buildOpenApiDocument, openApiPath } from "../openapi";
import { REST_OPERATIONS } from "../table";

import { validate } from "./oas-31-validate";

const entities = {
  collections: EVERY_FIELD_TYPE_COLLECTIONS,
  singles: EVERY_FIELD_TYPE_SINGLES,
  fieldGroups: EVERY_FIELD_TYPE_FIELD_GROUPS,
};

type Operations = Record<string, Record<string, Record<string, unknown>>>;

const plain = buildOpenApiDocument(REST_OPERATIONS, { version: "0.0.0" });
const described = buildOpenApiDocument(REST_OPERATIONS, {
  version: "0.0.0",
  entities,
});
const paths = described.paths as Operations;

/** A response's or request body's JSON content. */
type JsonContent = { content: Record<string, { schema: unknown }> };

/** The schema an operation answers a 2XX with. */
function answer(operation: Record<string, unknown> | undefined): unknown {
  const responses = operation?.responses as Record<string, JsonContent>;
  return responses["2XX"]?.content["application/json"]?.schema;
}

/** The schema an operation's body is held to. */
function body(operation: Record<string, unknown> | undefined): unknown {
  const requestBody = operation?.requestBody as JsonContent | undefined;
  return requestBody?.content["application/json"]?.schema;
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

describe("the document with the site's own entities", () => {
  it("is a valid OpenAPI 3.1 document", () => {
    expect(validate(described) ? [] : validate.errors).toEqual([]);
  });

  it("lists and creates each collection's entries by its own fields", () => {
    for (const [slug, name] of [
      ["posts", "Posts"],
      ["authors", "Authors"],
    ]) {
      const entries = paths[`/collections/${slug}/entries`];
      expect(entries?.get?.operationId).toBe(`listCollectionEntries_${slug}`);
      expect(answer(entries?.get)).toMatchObject({
        properties: { items: { type: "array", items: ref(name) } },
      });
      expect(entries?.post?.operationId).toBe(`createCollectionEntry_${slug}`);
      expect(body(entries?.post)).toEqual(ref(`${name}CreateInput`));
      expect(answer(entries?.post)).toMatchObject({
        properties: { item: ref(name) },
      });
    }
  });

  it("reads and updates one entry by its fields, the entry's id still a parameter", () => {
    const entry = paths["/collections/posts/entries/{entryId}"];
    expect(answer(entry?.get)).toEqual(ref("Posts"));
    expect(body(entry?.patch)).toEqual(ref("PostsUpdateInput"));
    expect(
      (entry?.get?.parameters as Array<{ name: string }>).map(p => p.name)
    ).toEqual(["entryId"]);
  });

  it("reads and updates each Single's document by its fields", () => {
    const single = paths["/singles/site-settings"];
    expect(single?.get?.operationId).toBe("getSingleDocument_site-settings");
    expect(answer(single?.get)).toEqual(ref("SiteSettings"));
    expect(body(single?.patch)).toEqual(ref("SiteSettingsUpdateInput"));
  });

  it("describes a row that carries an entry only per entity, not at its template", () => {
    const templated = paths["/collections/{collectionName}/entries"];
    expect(templated?.get).toBeUndefined();
    expect(templated?.post).toBeUndefined();
    expect(paths["/singles/{slug}"]?.get).toBeUndefined();
  });

  it("leaves every row that carries no entry exactly as it is without entities", () => {
    const before = plain.paths as Operations;
    for (const operation of REST_OPERATIONS) {
      if (operation.internal === true || operation.entry !== undefined)
        continue;
      const path = openApiPath(operation.path);
      const verb = operation.verb.toLowerCase();
      expect(paths[path]?.[verb], operation.id).toEqual(before[path]?.[verb]);
    }
    // The same operations, internal ones still left out: nothing added
    // beyond the rows that carry an entry, described per entity.
    const ids = (document: Operations) =>
      Object.values(document).flatMap(item =>
        Object.values(item).map(o => String(o.operationId))
      );
    const entryRows = REST_OPERATIONS.filter(
      o => o.internal !== true && o.entry !== undefined
    ).map(o => o.id);
    expect(
      ids(paths).filter(id => !entryRows.some(row => id.startsWith(`${row}_`)))
    ).toEqual(ids(before).filter(id => !entryRows.includes(id)));
  });

  it("gives every operation an id of its own", () => {
    const ids = Object.values(paths).flatMap(item =>
      Object.values(item).map(o => o.operationId)
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("names every schema it refers to among its components", () => {
    const { schemas } = described.components as {
      schemas: Record<string, unknown>;
    };
    for (const name of Object.keys(entrySchemas(entities).schemas)) {
      expect(schemas).toHaveProperty(name);
    }
    const referred = JSON.stringify(described).match(
      /#\/components\/schemas\/[\w-]+/g
    );
    for (const reference of new Set(referred)) {
      expect(schemas).toHaveProperty(
        reference.replace("#/components/schemas/", "")
      );
    }
  });
});
