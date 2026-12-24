/**
 * The OpenAPI document built from the operations table, checked against the OpenAPI 3.1 schema
 * itself and against the table it comes from.
 *
 * `fixtures/oas-3.1-schema-2022-10-07.json` is the OpenAPI Initiative's published schema for
 * OpenAPI 3.1 documents (https://spec.openapis.org/oas/3.1/schema/2022-10-07), copied with its content unchanged (only Prettier formatted it);
 * it is © the OpenAPI Initiative, under the Apache License 2.0.
 *
 * What separates a correct document from a plausible broken one: a document the validator would
 * accept whatever it held (the broken copy below must be refused), an internal operation listed,
 * a declared operation left out, a path parameter or a declared body missing, an operation
 * answered with an envelope other than its own, a permission other than the one the endpoint
 * enforces, a person-only write offered to an API key, and a read that answers `null` described
 * as answering only an object.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";

import { apiKeyPermissionSlugsFor } from "../../../domains/auth/api-key-policy";
import { buildOpenApiDocument, openApiPath } from "../openapi";
import type { RestEnvelope } from "../operation";
import { REST_OPERATIONS } from "../table";

/**
 * The published schema, with its four `{"$dynamicRef": "#meta"}` read as a plain `$ref` to the
 * one `$defs/schema` that holds the `meta` anchor. Under the schema's own default dialect the two
 * name the same definition (an object or a boolean); ajv does not resolve the dynamic reference to
 * that anchor, and judges every embedded JSON Schema against the wrong definition instead.
 */
function withStaticMetaReference(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(withStaticMetaReference);
  if (node === null || typeof node !== "object") return node;
  const entries = Object.entries(node);
  if (
    entries.length === 1 &&
    entries[0]?.[0] === "$dynamicRef" &&
    entries[0][1] === "#meta"
  ) {
    return { $ref: "#/$defs/schema" };
  }
  return Object.fromEntries(
    entries.map(([key, value]) => [key, withStaticMetaReference(value)])
  );
}

const OAS_31_SCHEMA = withStaticMetaReference(
  JSON.parse(
    readFileSync(
      join(__dirname, "fixtures", "oas-3.1-schema-2022-10-07.json"),
      "utf8"
    )
  )
) as Record<string, unknown>;

const validate = new Ajv2020({ strict: false, allErrors: true }).compile(
  OAS_31_SCHEMA
);

const document = buildOpenApiDocument(REST_OPERATIONS, { version: "0.0.0" });

type Operations = Record<string, Record<string, Record<string, unknown>>>;
const paths = document.paths as Operations;

/** The documented operation of `verb` at `path`, if any. */
function documented(verb: string, path: readonly string[]) {
  return paths[openApiPath(path)]?.[verb.toLowerCase()];
}

describe("the REST operations' OpenAPI document", () => {
  it("is a valid OpenAPI 3.1 document", () => {
    expect(validate(document) ? [] : validate.errors).toEqual([]);
  });

  it("is refused by the same validator once broken, so the check above can fail", () => {
    const broken = structuredClone(document) as Record<string, unknown>;
    // An operation whose success response is a word rather than a response object, deep in the
    // document, where a validator that checked only the top level would let it pass.
    const firstPath = Object.values(broken.paths as Operations)[0];
    const firstOperation = firstPath && Object.values(firstPath)[0];
    if (firstOperation === undefined)
      throw new Error("the document lists no operation");
    firstOperation.responses = { "2XX": "carried out" };
    expect(validate(broken)).toBe(false);
  });

  it("lists every operation not marked internal, and none that is", () => {
    for (const operation of REST_OPERATIONS) {
      const entry = documented(operation.verb, operation.path);
      if (operation.internal === true) {
        expect(
          entry,
          `${operation.verb} ${openApiPath(operation.path)}`
        ).toBeUndefined();
      } else {
        expect(
          entry?.operationId,
          `${operation.verb} ${openApiPath(operation.path)}`
        ).toBe(operation.id);
      }
    }
    const listed = Object.values(paths).reduce(
      (count, item) => count + Object.keys(item).length,
      0
    );
    expect(listed).toBe(
      REST_OPERATIONS.filter(operation => operation.internal !== true).length
    );
  });

  it("describes each operation's path values, declared body, envelope and stability", () => {
    const envelopesSeen = new Set<RestEnvelope>();
    for (const operation of REST_OPERATIONS) {
      if (operation.internal === true) continue;
      const entry = documented(operation.verb, operation.path);
      const names =
        (entry?.parameters as { name: string; in: string }[] | undefined) ?? [];
      const pathNames = operation.path
        .filter(part => part.startsWith(":"))
        .map(part => part.slice(1));
      expect(
        names.filter(parameter => parameter.in === "path").map(p => p.name)
      ).toEqual(pathNames);
      expect(entry?.requestBody !== undefined).toBe(
        operation.body !== undefined
      );
      const success = (
        entry?.responses as Record<string, { content?: unknown }>
      )["2XX"];
      expect(JSON.stringify(success)).toContain(
        `${operation.envelope.charAt(0).toUpperCase()}${operation.envelope.slice(1)}Envelope`
      );
      expect(entry?.["x-nextly-stability"]).toBe(operation.stability);
      envelopesSeen.add(operation.envelope);
    }
    // Every envelope the table uses is among the documented operations: the sample above covers
    // each kind, not only the commonest.
    expect([...envelopesSeen].sort()).toEqual(
      [
        ...new Set(
          REST_OPERATIONS.filter(o => o.internal !== true).map(o => o.envelope)
        ),
      ].sort()
    );
    expect(envelopesSeen.size).toBeGreaterThanOrEqual(5);
  });

  it("names the permissions the API key endpoints enforce, and keeps the key writes to a session", () => {
    const cases = [
      ["GET", ["api-keys"], "read", false],
      ["GET", ["api-keys", ":apiKeyId"], "read", false],
      ["POST", ["api-keys"], "create", true],
      ["PATCH", ["api-keys", ":apiKeyId"], "update", true],
      ["DELETE", ["api-keys", ":apiKeyId"], "delete", true],
    ] as const;
    for (const [verb, path, operation, sessionOnly] of cases) {
      const entry = documented(verb, path);
      const where = `${verb} ${openApiPath(path)}`;
      // The policy the handlers in `api/api-keys.ts` enforce, read from where they read it.
      expect(entry?.["x-nextly-permission"], where).toBe(
        apiKeyPermissionSlugsFor(operation).join(" or ")
      );
      expect(entry?.security, where).toEqual(
        sessionOnly ? [{ session: [] }] : [{ session: [] }, { apiKey: [] }]
      );
    }
  });

  it("lets the recovery-point reads answer null, and no other document read", () => {
    // The component schemas under `$defs`, so a document schema's references resolve on its own.
    const defs = (document.components as { schemas: Record<string, unknown> })
      .schemas;
    const ajv = new Ajv2020({ strict: false });
    const accepts = (
      operation: (typeof REST_OPERATIONS)[number],
      value: unknown
    ) => {
      const entry = documented(operation.verb, operation.path);
      const success = (
        entry?.responses as Record<
          string,
          { content: Record<string, { schema: unknown }> }
        >
      )["2XX"];
      const schema = JSON.parse(
        JSON.stringify(success?.content["application/json"]?.schema).replaceAll(
          "#/components/schemas/",
          "#/$defs/"
        )
      ) as Record<string, unknown>;
      return ajv.validate({ ...schema, $defs: defs }, value);
    };
    const documents = REST_OPERATIONS.filter(
      operation =>
        operation.internal !== true && operation.envelope === "document"
    );
    expect(
      documents
        .filter(operation => operation.orNull === true)
        .map(operation => operation.method)
    ).toEqual(["getEntryAutosave", "getSingleAutosave"]);
    for (const operation of documents) {
      expect(accepts(operation, {}), operation.id).toBe(true);
      expect(accepts(operation, null), operation.id).toBe(
        operation.orNull === true
      );
    }
  });

  it("answers every refusal with the one error envelope", () => {
    for (const item of Object.values(paths)) {
      for (const entry of Object.values(item)) {
        const responses = entry.responses as Record<string, { $ref?: string }>;
        expect(responses["4XX"]?.$ref).toBe("#/components/responses/Refused");
        expect(responses["5XX"]?.$ref).toBe("#/components/responses/Failed");
      }
    }
  });
});
