/**
 * A JSON Schema a plugin declares for its route, as it reads once embedded in the REST API's
 * document. Embedded, a reference local to it (`#`, or `#/...`) would name a part of the document
 * instead, so each is rebased onto where the schema sits; references to anything else are kept.
 *
 * @module api/rest-operations/embedded-schema
 * @experimental
 */
import { isPlainObject } from "../../shared/lib/plain-copy";

/**
 * Keywords whose value is data, not a schema: a `$ref` inside one is a value the schema allows or
 * shows, and is kept as written.
 */
const DATA_KEYWORDS = new Set([
  "const",
  "enum",
  "default",
  "examples",
  "example",
]);

/** Keywords whose value maps names to schemas: each name is a name, never a keyword. */
const SCHEMA_MAPS = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
]);

/**
 * The JSON pointer, as a URI fragment, of the place `segments` name in the document: each segment
 * escaped as a pointer's (`~0`, `~1`) and then as a fragment's, a path's braces included.
 */
export function pointerTo(segments: readonly string[]): string {
  return `#${segments
    .map(
      segment =>
        `/${encodeURIComponent(segment.replaceAll("~", "~0").replaceAll("/", "~1"))}`
    )
    .join("")}`;
}

/**
 * `schema` as embedded at `at`, a fragment from {@link pointerTo}: each local reference rebased
 * onto it. A schema, or a part of one, with an `$id` of its own is a resource of its own, whose
 * references resolve against that id wherever it sits, so it is kept as it is.
 */
export function embeddedSchema(
  schema: Readonly<Record<string, unknown>>,
  at: string
): Record<string, unknown> {
  return rebased(schema, at) as Record<string, unknown>;
}

/** A schema, or a list of them, rebased: anything else is a value, and is kept. */
function rebased(node: unknown, at: string): unknown {
  if (Array.isArray(node)) return node.map(item => rebased(item, at));
  if (!isPlainObject(node) || typeof node.$id === "string") return node;
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [
      key,
      rebasedValue(key, value, at),
    ])
  );
}

/** One keyword's value, rebased as that keyword holds it. */
function rebasedValue(key: string, value: unknown, at: string): unknown {
  if (key === "$ref" && typeof value === "string") {
    return value === "#" || value.startsWith("#/")
      ? at + value.slice(1)
      : value;
  }
  if (DATA_KEYWORDS.has(key)) return value;
  if (SCHEMA_MAPS.has(key) && isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, schema]) => [name, rebased(schema, at)])
    );
  }
  return rebased(value, at);
}
