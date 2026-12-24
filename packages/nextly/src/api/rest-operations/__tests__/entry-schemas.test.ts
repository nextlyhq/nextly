/**
 * The OpenAPI document's entry schemas and the generated types describe the
 * same entries: for records using every built-in field type, each schema,
 * read back as a type, is the interface `generate:types` writes.
 *
 * The reading back is done here, independently of both renderers, so a change
 * to either one's spelling of a field shows up as a difference rather than
 * being repeated on both sides.
 */
import { describe, expect, it } from "vitest";

import {
  EVERY_FIELD_TYPE_COLLECTIONS,
  EVERY_FIELD_TYPE_FIELD_GROUPS,
  EVERY_FIELD_TYPE_SINGLES,
} from "../../../domains/schema/services/__fixtures__/every-field-type-records";
import { TypeGenerator } from "../../../domains/schema/services/type-generator";
import { entrySchemas, type JsonSchema } from "../entry-schemas";

const records = {
  collections: EVERY_FIELD_TYPE_COLLECTIONS,
  singles: EVERY_FIELD_TYPE_SINGLES,
  fieldGroups: EVERY_FIELD_TYPE_FIELD_GROUPS,
};

/** Splits `text` at `separator` where no bracket is open. */
function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if ("({[<".includes(c)) depth++;
    else if (")}]>".includes(c)) depth--;
    else if (c === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.filter(part => part !== "");
}

/** An object type's members, each `name?:type`, its own type made canonical. */
function canonicalObject(body: string): string {
  const members = splitTopLevel(body, ";").map(member => {
    const colon = member.indexOf(":");
    return `${member.slice(0, colon)}:${canonical(member.slice(colon + 1))}`;
  });
  return `{${members.join(";")}}`;
}

/**
 * A type expression with whitespace removed and each union's members
 * de-duplicated and sorted, at every depth, so two spellings of one type read
 * the same.
 */
function canonical(type: string): string {
  const members = splitTopLevel(type, "|").map(member => {
    if (member.startsWith("Array<{") && member.endsWith("}>")) {
      return `Array<${canonicalObject(member.slice(7, -2))}>`;
    }
    if (member.startsWith("(") && member.endsWith(")[]")) {
      return `(${canonical(member.slice(1, -3))})[]`;
    }
    if (member.startsWith("{") && member.endsWith("}")) {
      return canonicalObject(member.slice(1, -1));
    }
    return member;
  });
  return [...new Set(members)].sort().join("|");
}

/** The generated interface named `name`, as one canonical object type. */
function generatedInterface(code: string, name: string): string {
  const start = code.indexOf(`export interface ${name} {`);
  expect(start, `no interface ${name}`).toBeGreaterThanOrEqual(0);
  const open = code.indexOf("{", start);
  let depth = 0;
  let end = open;
  for (; end < code.length; end++) {
    if (code[end] === "{") depth++;
    else if (code[end] === "}" && --depth === 0) break;
  }
  const body = code
    .slice(open + 1, end)
    .replace(/\/\*\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, "");
  return canonicalObject(body);
}

/** A JSON Schema read back as the type expression it describes. */
function asType(
  schema: JsonSchema,
  schemas: Record<string, JsonSchema>
): string {
  if (typeof schema.$ref === "string") {
    return schema.$ref.replace("#/components/schemas/", "");
  }
  if (Array.isArray(schema.anyOf)) {
    return (schema.anyOf as JsonSchema[])
      .map(member => asType(member, schemas))
      .join("|");
  }
  if (Array.isArray(schema.enum)) {
    return (schema.enum as string[]).map(value => `"${value}"`).join("|");
  }
  switch (schema.type) {
    case "string":
    case "number":
    case "boolean":
    case "null":
      return schema.type;
    case "array": {
      const items = schema.items as JsonSchema;
      if (items.type === "object" && items.properties) {
        return `Array<${asObject(items, schemas)}>`;
      }
      const item = asType(items, schemas);
      return item.includes("|") ? `(${item})[]` : `${item}[]`;
    }
    case "object":
      return schema.properties
        ? asObject(schema, schemas)
        : "Record<string,unknown>";
    default:
      // `{}`: anything, as `unknown` says.
      return "unknown";
  }
}

function asObject(
  schema: JsonSchema,
  schemas: Record<string, JsonSchema>
): string {
  const required = new Set((schema.required as string[] | undefined) ?? []);
  const members = Object.entries(
    schema.properties as Record<string, JsonSchema>
  ).map(
    ([name, property]) =>
      `${name}${required.has(name) ? "" : "?"}:${asType(property, schemas)}`
  );
  return `{${members.join(";")}}`;
}

describe("the entry schemas and the generated types", () => {
  const { code } = new TypeGenerator().generateTypesFile(
    EVERY_FIELD_TYPE_COLLECTIONS,
    EVERY_FIELD_TYPE_SINGLES,
    EVERY_FIELD_TYPE_FIELD_GROUPS
  );
  const { schemas } = entrySchemas(records);

  // Every entity the fixture declares: a collection using every field type
  // (asserted by the generated types' golden test), the target of its
  // references, a Single and the two field groups it names.
  it.each([
    "Posts",
    "Authors",
    "SiteSettings",
    "SeoFieldGroup",
    "HeroFieldGroup",
  ])("describe %s alike", name => {
    expect(canonical(asType(schemas[name], schemas))).toBe(
      generatedInterface(code, name)
    );
  });
});

describe("the bodies a create and an update send", () => {
  const { schemas, collections, singles } = entrySchemas(records);
  const posts = collections.get("posts");
  const entry = schemas.Posts.properties as Record<string, JsonSchema>;

  it("leave out of a create what the system writes, status made optional", () => {
    const create = schemas[posts?.create ?? ""];
    const properties = Object.keys(create.properties as object);
    for (const name of ["id", "_rev", "createdAt", "updatedAt"]) {
      expect(properties).not.toContain(name);
    }
    expect(properties).toContain("status");
    expect(create.required).not.toContain("status");
    // What the entry requires of its own fields, a create requires too.
    expect(create.required).toEqual(
      expect.arrayContaining(["title", "featured", "layout"])
    );
  });

  it("let an update send any member but the id, and its overwrite choice", () => {
    const update = schemas[posts?.update ?? ""];
    const properties = Object.keys(update.properties as object);
    expect(properties).not.toContain("id");
    expect(properties).toContain("_overwrite");
    expect(properties.filter(name => name !== "_overwrite").sort()).toEqual(
      Object.keys(entry)
        .filter(name => name !== "id")
        .sort()
    );
    expect(update.required).toBeUndefined();
  });

  it("let a Single's update leave out what the system writes", () => {
    const update = schemas[singles.get("site-settings")?.update ?? ""];
    const properties = Object.keys(update.properties as object);
    expect(properties).not.toContain("id");
    expect(properties).not.toContain("updatedAt");
    expect(properties).toEqual(
      expect.arrayContaining(["siteName", "logo", "_overwrite"])
    );
  });

  it("name a schema for every reference, declared here or not", () => {
    const named = JSON.stringify(schemas).match(/#\/components\/schemas\/\w+/g);
    for (const reference of new Set(named)) {
      expect(schemas).toHaveProperty(
        reference.replace("#/components/schemas/", "")
      );
    }
  });
});
