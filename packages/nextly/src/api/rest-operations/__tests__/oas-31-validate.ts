/**
 * The OpenAPI 3.1 schema, compiled to validate a document against: shared by
 * the tests that build one, so each judges by the same published schema.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import Ajv2020 from "ajv/dist/2020";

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

export const validate = new Ajv2020({ strict: false, allErrors: true }).compile(
  OAS_31_SCHEMA
);
