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
 * enforces, a person-only write offered to an API key, a read that answers `null` described
 * as answering only an object, a write that reads a body documented with none, a body the
 * handler can do without marked required, a required query left out, and a plugin's own error
 * code refused by a closed list of codes.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";

import { apiKeyPermissionSlugsFor } from "../../../domains/auth/api-key-policy";
import { NextlyError } from "../../../errors/nextly-error";
import { buildOpenApiDocument, openApiPath } from "../openapi";
import { pluginOperationsOf, type DocumentedRoute } from "../plugin-operations";
import type { RestEnvelope } from "../operation";
import type { PluginRoute } from "../../../plugins/routes/route-types";
import { DECLARED_OPERATIONS } from "../declared";
import { isValueSegment } from "../match";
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

// Every declared operation: the general router's, the auth router's, the media routes' and the
// health check's.
const document = buildOpenApiDocument(DECLARED_OPERATIONS, {
  version: "0.0.0",
});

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
    for (const operation of DECLARED_OPERATIONS) {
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
      DECLARED_OPERATIONS.filter(operation => operation.internal !== true)
        .length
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

  it("declares a body for every documented write but those whose handlers read none", () => {
    // Each of these handlers takes no body: a delete, a discard, marking a version seen, and
    // unlinking a sign-in identity are named by their path alone.
    const bodyless = [
      "deleteCollectionEntry",
      "discardCollectionEntrySharedChanges",
      "discardCollectionEntryWorkingDraft",
      "discardSingleSharedChanges",
      "discardSingleWorkingDraft",
      "markCollectionEntryVersionSeen",
      "markSingleVersionSeen",
      "revokeApiKey",
      "unlinkMyIdentity",
    ];
    const writes = REST_OPERATIONS.filter(
      operation => operation.internal !== true && operation.verb !== "GET"
    );
    expect(
      writes
        .filter(operation => operation.body === undefined)
        .map(operation => operation.id)
        .sort()
    ).toEqual(bodyless);
    for (const operation of writes) {
      expect(
        documented(operation.verb, operation.path)?.requestBody !== undefined,
        operation.id
      ).toBe(operation.body !== undefined);
    }
  });

  it("marks a body required only where its handler refuses a request without one", () => {
    const required = (verb: string, path: readonly string[]) =>
      (documented(verb, path)?.requestBody as { required: boolean } | undefined)
        ?.required;
    // A version body: no body is the same as an empty one.
    expect(
      required("POST", [
        "collections",
        ":collectionName",
        "entries",
        ":entryId",
        "versions",
        ":versionNo",
        "restore",
      ])
    ).toBe(false);
    // An entry's data and a decision on a suggestion cannot be left out.
    expect(
      required("POST", ["collections", ":collectionName", "entries"])
    ).toBe(true);
    expect(
      required("POST", [
        "singles",
        ":slug",
        "suggestions",
        ":suggestionId",
        "dismiss",
      ])
    ).toBe(true);
  });

  it("documents the query the translation reads require", () => {
    const query = (path: readonly string[]) =>
      (
        (documented("GET", path)?.parameters ?? []) as {
          name: string;
          in: string;
          required: boolean;
        }[]
      )
        .filter(parameter => parameter.in === "query")
        .map(parameter => `${parameter.name}:${String(parameter.required)}`)
        .sort();
    expect(query(["singles", ":slug", "translation-units"])).toEqual([
      "locale:true",
    ]);
    expect(query(["singles", ":slug", "source-change"])).toEqual([
      "field:true",
      "locale:true",
    ]);
    expect(
      query([
        "collections",
        ":collectionName",
        "entries",
        ":entryId",
        "translation-units",
      ])
    ).toEqual(["locale:true"]);
    expect(
      query([
        "collections",
        ":collectionName",
        "entries",
        ":entryId",
        "source-change",
      ])
    ).toEqual(["field:true", "locale:true"]);
  });

  it("lets a plugin's own error code through the error envelope, with Nextly's codes as examples", () => {
    const schemas = (
      document.components as { schemas: Record<string, unknown> }
    ).schemas;
    const ajv = new Ajv2020({ strict: false });
    const envelope = ajv.compile(schemas.ErrorEnvelope as object);
    expect(
      envelope({ error: { code: "PLUGIN_FOO_BAR", message: "Refused." } })
    ).toBe(true);
    expect(envelope({ error: { code: "NOT_FOUND", message: "Gone." } })).toBe(
      true
    );
    // A refusal with no code at all is still refused: the envelope is not open to anything.
    expect(envelope({ error: { message: "Refused." } })).toBe(false);
    const code = (
      schemas.ErrorEnvelope as {
        properties: { error: { properties: { code: { examples: string[] } } } };
      }
    ).properties.error.properties.code;
    expect(code.examples).toContain("NOT_FOUND");
  });

  it("lists the auth, media and health routes on the mounts that serve them", () => {
    const servers = (verb: string, path: readonly string[]) =>
      (documented(verb, path)?.servers as { url: string }[] | undefined)?.map(
        server => server.url
      );
    // The public mount alone, both, the gated alone, and the admin's API by default.
    expect(servers("GET", ["health"])).toEqual(["/api"]);
    expect(servers("GET", ["media", ":mediaId"])).toEqual([
      "/admin/api",
      "/api",
    ]);
    expect(servers("DELETE", ["media", ":mediaId"])).toEqual(["/admin/api"]);
    expect(servers("POST", ["auth", "login"])).toBeUndefined();
  });

  it("describes a file's bytes, and a HEAD's empty answer", () => {
    const bytes = documented("GET", ["media", ":mediaId", "raw"])
      ?.responses as Record<string, { content?: Record<string, unknown> }>;
    expect(Object.keys(bytes["2XX"]?.content ?? {})).toEqual([
      "application/octet-stream",
    ]);
    expect(bytes["3XX"]).toBeDefined();
    const head = documented("HEAD", ["health"])?.responses as Record<
      string,
      { content?: unknown }
    >;
    expect(head["2XX"]).toBeDefined();
    expect(head["2XX"]?.content).toBeUndefined();
  });

  it("asks a handler-judged route for no credential, and says how its write is held to this site", () => {
    const refresh = documented("POST", ["auth", "refresh"]);
    expect(refresh?.security).toEqual([{}]);
    // Listed, as every route whose handler judges the caller is, as checked when called.
    expect(refresh?.["x-nextly-permission"]).toBe("checked when called");
    expect(refresh?.["x-nextly-csrf"]).toBe("origin");
    const signIn = documented("POST", ["auth", "login"]);
    expect(signIn?.["x-nextly-csrf"]).toBe("token");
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

describe("the plugin routes in the document", () => {
  const handler = () => new Response("ok");

  /** A route of the `acme` plugin, at the path it is served at. */
  function acme(
    fullPath: string,
    route: Partial<PluginRoute> & Pick<PluginRoute, "method">,
    mount: "plugin" | "root" = "plugin"
  ): DocumentedRoute {
    return {
      pluginName: "acme",
      method: route.method,
      fullPath,
      mount,
      route: { path: fullPath, handler, ...route },
    };
  }

  const ROUTES: DocumentedRoute[] = [
    acme("/plugins/acme/items", { method: "GET", public: true }),
    acme("/plugins/acme/items", {
      method: "POST",
      requiredPermission: "create-acme-items",
      describe: {
        summary: "Add an item to the catalogue.",
        body: {
          type: "object",
          required: ["name"],
          properties: { name: { type: "string" } },
        },
        response: {
          type: "object",
          properties: { id: { type: "string" } },
        },
      },
    }),
    acme("/plugins/acme/items/:id", {
      method: "GET",
      requiredPermission: () => "read-acme-items",
      // An item and its children, each an item: a reference to the schema's own root.
      describe: {
        response: {
          type: "object",
          properties: { children: { type: "array", items: { $ref: "#" } } },
        },
      },
    }),
    acme("/plugins/acme/items/:id", {
      method: "PATCH",
      checksAccess: true,
      csrf: true,
      // A reference to a definition of the schema's own, on a path with a value in it.
      describe: {
        body: {
          $defs: {
            Child: {
              type: "object",
              required: ["label"],
              properties: { label: { type: "string" } },
            },
          },
          type: "object",
          properties: { child: { $ref: "#/$defs/Child" } },
        },
      },
    }),
    acme("/plugins/acme/items/:id", { method: "DELETE", siteWide: false }),
    acme("/plugins/acme/me", {
      method: "GET",
      principal: { kind: "acme:member" },
    }),
    acme("/plugins/acme/welcome", {
      method: "GET",
      principal: { kind: "acme:member", required: false },
    }),
    // Declares nothing of what reaching it takes, so every caller is refused it.
    acme("/plugins/acme/hidden", { method: "GET" }),
    // Two methods of one path, each naming its value as it likes.
    acme("/plugins/acme/parts/:partId", { method: "GET", public: true }),
    acme("/plugins/acme/parts/:id", {
      method: "DELETE",
      requiredPermission: "delete-acme-parts",
    }),
    // Fixed permissions the parts of a slug cannot say alone: a resource named `entity`, and none.
    acme("/plugins/acme/entity", {
      method: "GET",
      requiredPermission: "read-entity",
    }),
    acme("/plugins/acme/export", {
      method: "POST",
      requiredPermission: "export",
    }),
    // Refuses a write carrying a cookie: a key is the only way to write.
    acme("/plugins/acme/imports", {
      method: "POST",
      requiredPermission: "create-acme-items",
      csrf: false,
    }),
    acme("/feeds/acme", { method: "GET", public: true }, "root"),
    // The general router's roles branch answers it, with no operation rows of its own.
    acme("/roles", { method: "GET", public: true }, "root"),
    // The router's webhooks branch takes every id but its reserved words, which decline a PATCH:
    // `/webhooks/drain` reaches this route.
    acme("/webhooks/:id", { method: "PATCH", checksAccess: true }, "root"),
    // Core's health check holds `GET /health`, on the site's public API alone.
    acme("/health", { method: "GET", public: true }, "root"),
    // A value where core has a word (`/collections/schema/…`): it takes words core declines.
    acme("/collections/:x/stats", { method: "GET", public: true }, "root"),
    // Core reads every collection name here first, so this is never asked.
    acme(
      "/collections/special/entries",
      { method: "GET", public: true },
      "root"
    ),
  ];
  const operations = pluginOperationsOf(ROUTES);
  const withPlugins = buildOpenApiDocument(
    [...DECLARED_OPERATIONS, ...operations],
    { version: "0.0.0" }
  );
  const pluginPaths = withPlugins.paths as Operations;
  const at = (verb: string, path: string) =>
    pluginPaths[path]?.[verb.toLowerCase()];

  it("is a valid OpenAPI 3.1 document with every plugin route in it", () => {
    expect(validate(withPlugins) ? [] : validate.errors).toEqual([]);
  });

  it("lists each route with its method, path, plugin and mount as declared, and nothing more", () => {
    // Four are left out: the route every caller is refused, the two root routes core answers, and
    // the root route at core's health check.
    expect(operations).toHaveLength(ROUTES.length - 4);
    for (const [verb, path, mount] of [
      ["GET", "/plugins/acme/items", "plugin"],
      ["POST", "/plugins/acme/items", "plugin"],
      ["GET", "/plugins/acme/items/{id}", "plugin"],
      ["PATCH", "/plugins/acme/items/{id}", "plugin"],
      ["DELETE", "/plugins/acme/items/{id}", "plugin"],
      ["GET", "/plugins/acme/me", "plugin"],
      ["GET", "/plugins/acme/welcome", "plugin"],
      ["GET", "/feeds/acme", "root"],
      ["GET", "/collections/{x}/stats", "root"],
      ["PATCH", "/webhooks/{id}", "root"],
      ["POST", "/plugins/acme/imports", "plugin"],
    ] as const) {
      const entry = at(verb, path);
      expect(entry?.tags, `${verb} ${path}`).toEqual(["acme"]);
      expect(entry?.["x-nextly-mount"], `${verb} ${path}`).toBe(mount);
    }
    expect(
      (
        at("GET", "/plugins/acme/items/{id}")?.parameters as { name: string }[]
      ).map(parameter => parameter.name)
    ).toEqual(["id"]);
    // A root route core answers every request of is not in the document, from an operation row or
    // from a branch of the general router that has none; nor is a route every caller is refused.
    expect(at("GET", "/collections/special/entries")).toBeUndefined();
    expect(at("GET", "/roles")).toBeUndefined();
    expect(at("GET", "/plugins/acme/hidden")).toBeUndefined();
    // Core's health check keeps its place, as it is served.
    expect(at("GET", "/health")?.tags).toBeUndefined();
    expect(at("GET", "/health")?.servers).toEqual(
      documented("GET", ["health"])?.servers
    );
  });

  it("documents each route's auth mode as declared", () => {
    expect(at("GET", "/plugins/acme/items")?.security).toEqual([{}]);
    // A fixed permission, written back exactly as declared.
    expect(at("POST", "/plugins/acme/items")?.["x-nextly-permission"]).toBe(
      "create-acme-items"
    );
    // A permission decided when called, and a route that checks its caller itself: both behind a
    // signed-in caller, and both listed as checked when called.
    for (const verb of ["GET", "PATCH"]) {
      const entry = at(verb, "/plugins/acme/items/{id}");
      expect(entry?.security, verb).toEqual([{ session: [] }, { apiKey: [] }]);
      expect(entry?.["x-nextly-permission"], verb).toBe("checked when called");
    }
    expect(at("DELETE", "/plugins/acme/items/{id}")?.security).toEqual([
      { session: [] },
      { apiKey: [] },
    ]);
  });

  it("names a plugin's kind of person beside no credential, since no security scheme can name it", () => {
    // Recognised by its plugin's own resolver from whatever of the request it reads: none is
    // listed, and the kind is named beside it.
    for (const [path, required] of [
      ["/plugins/acme/me", true],
      ["/plugins/acme/welcome", false],
    ] as const) {
      expect(at("GET", path)?.security, path).toEqual([{}]);
      expect(at("GET", path)?.["x-nextly-principal"], path).toEqual({
        kind: "acme:member",
        required,
      });
    }
    const schemes = (withPlugins.components as { securitySchemes: object })
      .securitySchemes as Record<string, unknown>;
    expect(Object.keys(schemes).sort()).toEqual(["apiKey", "session"]);
  });

  it("carries what a plugin describes of a route, and only names the answer of one it does not", () => {
    const described = at("POST", "/plugins/acme/items");
    expect(described?.summary).toBe("Add an item to the catalogue.");
    expect(described?.requestBody).toEqual({
      content: {
        "application/json": {
          schema: {
            type: "object",
            required: ["name"],
            properties: { name: { type: "string" } },
          },
        },
      },
    });
    const answer = (
      described?.responses as Record<string, { content?: unknown }>
    )["2XX"];
    expect(answer?.content).toEqual({
      "application/json": {
        schema: { type: "object", properties: { id: { type: "string" } } },
      },
    });
    const undescribed = (
      at("GET", "/plugins/acme/items")?.responses as Record<
        string,
        { content?: unknown }
      >
    )["2XX"];
    expect(undescribed?.content).toBeUndefined();
    expect(at("GET", "/plugins/acme/items")?.requestBody).toBeUndefined();
  });

  it("writes a plugin route's fixed permission back exactly as it declares it", () => {
    // Not core's `{entity}`, the collection or Single a path names, and not `export-`.
    expect(at("GET", "/plugins/acme/entity")?.["x-nextly-permission"]).toBe(
      "read-entity"
    );
    expect(at("POST", "/plugins/acme/export")?.["x-nextly-permission"]).toBe(
      "export"
    );
  });

  it("places paths alike but for their values' names in one path item, named as the first", () => {
    expect(
      Object.keys(pluginPaths["/plugins/acme/parts/{partId}"] ?? {})
    ).toEqual(["get", "delete"]);
    expect(pluginPaths["/plugins/acme/parts/{id}"]).toBeUndefined();
    const removal = at("DELETE", "/plugins/acme/parts/{partId}");
    expect(
      (removal?.parameters as { name: string; in: string }[]).map(
        parameter => `${parameter.in} ${parameter.name}`
      )
    ).toEqual(["path partId"]);
    // No two of the document's paths are alike but for their values' names.
    const shapes = Object.keys(pluginPaths).map(path =>
      path.replace(/\{[^}]+\}/g, "{}")
    );
    expect(new Set(shapes).size).toBe(shapes.length);
  });

  it("holds a plugin route's writes carrying a cookie to this site as the route says", () => {
    // A token, an origin, or refused: then a key is the only way to write, and no session is
    // offered beside it.
    expect(at("PATCH", "/plugins/acme/items/{id}")?.["x-nextly-csrf"]).toBe(
      "token"
    );
    expect(at("POST", "/plugins/acme/items")?.["x-nextly-csrf"]).toBe("origin");
    const imports = at("POST", "/plugins/acme/imports");
    expect(imports?.["x-nextly-csrf"]).toBe("refuse");
    expect(imports?.security).toEqual([{ apiKey: [] }]);
    // A read is never checked.
    expect(at("GET", "/plugins/acme/items")?.["x-nextly-csrf"]).toBeUndefined();
  });

  it("refuses two operations of one method at one path, whatever their values are named", () => {
    const entries = DECLARED_OPERATIONS.find(
      operation =>
        operation.internal !== true &&
        operation.verb === "GET" &&
        operation.path.some(isValueSegment)
    );
    if (entries === undefined) throw new Error("no core read with a value");
    const renamed = {
      ...entries,
      id: "renamed",
      path: entries.path.map(part => (isValueSegment(part) ? ":other" : part)),
    };
    // The one operation alone is placed; the second at its address is refused, by name.
    expect(() =>
      buildOpenApiDocument([entries], { version: "0.0.0" })
    ).not.toThrow();
    let refusal: unknown;
    try {
      buildOpenApiDocument([entries, renamed], { version: "0.0.0" });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(NextlyError);
    expect((refusal as NextlyError).logContext).toMatchObject({
      reason: "openapi-address-held-twice",
      operations: [entries.id, "renamed"],
    });
  });

  it("keeps a plugin schema's own references naming its own parts, where it sits in the document", () => {
    // The document as a schema resource, so each place in it can be compiled as one, its
    // references resolved as any consumer resolves them.
    const resolver = new Ajv2020({ strict: false, validateSchema: false });
    resolver.addSchema(withPlugins, "document");
    const schemaAt = (...place: string[]) =>
      resolver.compile({
        $ref: `document#/${place.map(part => encodeURIComponent(part.replaceAll("/", "~1"))).join("/")}`,
      });
    const item = "/plugins/acme/items/{id}";
    const body = schemaAt(
      "paths",
      item,
      "patch",
      "requestBody",
      "content",
      "application/json",
      "schema"
    );
    expect(body({ child: { label: "shelf" } })).toBe(true);
    expect(body({ child: { label: 3 } })).toBe(false);
    const answer = schemaAt(
      "paths",
      item,
      "get",
      "responses",
      "2XX",
      "content",
      "application/json",
      "schema"
    );
    expect(answer({ children: [{ children: [] }] })).toBe(true);
    expect(answer({ children: [{ children: 3 }] })).toBe(false);
  });
});
