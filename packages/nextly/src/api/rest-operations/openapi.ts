/**
 * The OpenAPI 3.1 document of the REST operations, built from the same table the router answers
 * from (`./table`), so it lists exactly the operations the router answers and none it does not.
 *
 * Each operation that is not the admin interface's own (`internal`) becomes one path item
 * operation: its path parameters from the path's `:name` segments, its query parameters and body
 * from the zod schemas declared for it, its response envelope, the error envelope every refusal
 * uses, who may call it, and how settled it is (`x-nextly-stability`). A payload nothing declares
 * yet is a generic object: the envelopes and errors are exact, the content inside them tightens
 * as operations declare it.
 *
 * Nothing serves or publishes this document yet.
 *
 * @module api/rest-operations/openapi
 * @experimental
 */
import { z, type ZodType } from "zod";

import { NEXTLY_ERROR_STATUS } from "../../errors/error-codes";
import { NextlyError } from "../../errors/nextly-error";

import { embeddedSchema, pointerTo } from "./embedded-schema";
import { isValueSegment } from "./match";
import type {
  DeclaredOperation,
  RestAuth,
  RestEnvelope,
  RestMount,
} from "./operation";

/** An OpenAPI 3.1 document, as plain data. */
export type OpenApiDocument = Record<string, unknown>;

/** What the document says about where the operations live and what it describes. */
export interface OpenApiDocumentOptions {
  /** The document's own version: the package version the operations come from. */
  readonly version: string;
  /** The base the operations' paths are under, as the app mounts the router. */
  readonly serverUrl?: string;
  readonly title?: string;
}

/** The mount the scaffolded app gives the router: session cookies are scoped to `/admin`. */
const DEFAULT_SERVER_URL = "/admin/api";

/** The public API's mount, which serves visitors' reads (media) and the health check. */
const PUBLIC_SERVER_URL = "/api";

/** The envelopes answered as JSON: every one but a file's bytes, an empty answer, and a route's own. */
type JsonEnvelope = Exclude<RestEnvelope, "bytes" | "empty" | "unspecified">;

/** A reference to a component schema. */
function ref(name: string): { $ref: string } {
  return { $ref: `#/components/schemas/${name}` };
}

/** A schema of a JSON object nothing describes further yet. */
const ANY_OBJECT = { type: "object", additionalProperties: true } as const;

/**
 * The response envelopes (`api/response-shapes.ts`), as component schemas, by envelope name.
 * The items, documents and data inside them are generic objects until operations declare them.
 */
const ENVELOPE_SCHEMAS: Record<JsonEnvelope, Record<string, unknown>> = {
  list: {
    type: "object",
    required: ["items", "meta"],
    properties: {
      items: { type: "array", items: ANY_OBJECT },
      meta: { type: "object", additionalProperties: true },
    },
  },
  document: ANY_OBJECT,
  mutation: {
    type: "object",
    required: ["message", "item"],
    properties: { message: { type: "string" }, item: ANY_OBJECT },
  },
  action: {
    type: "object",
    required: ["message"],
    properties: { message: { type: "string" } },
    additionalProperties: true,
  },
  data: ANY_OBJECT,
  count: {
    type: "object",
    required: ["total"],
    properties: { total: { type: "integer", minimum: 0 } },
  },
  bulk: {
    type: "object",
    required: ["message", "items", "errors"],
    properties: {
      message: { type: "string" },
      items: { type: "array", items: ANY_OBJECT },
      errors: { type: "array", items: ANY_OBJECT },
    },
  },
};

/** The component name of an envelope's schema. */
function envelopeSchemaName(envelope: JsonEnvelope): string {
  return `${envelope.charAt(0).toUpperCase()}${envelope.slice(1)}Envelope`;
}

/**
 * The error envelope every refusal answers with. Its code is one of the codes Nextly defines,
 * listed as examples, or a plugin's own (`NextlyErrorCodeLike` takes any string), so the list is
 * not an enum: a document that closed it would refuse a plugin's refusal.
 */
const ERROR_SCHEMA = {
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message"],
      properties: {
        code: {
          type: "string",
          description:
            "One of the codes Nextly defines, listed in `examples`, or one a plugin defines.",
          examples: Object.keys(NEXTLY_ERROR_STATUS),
        },
        message: { type: "string" },
        requestId: { type: "string" },
        // Whatever the refusal adds for the caller to act on: its shape depends on the code.
        data: {},
      },
    },
  },
};

/**
 * The two ways a caller signs in: the session cookie a person's sign-in sets, and an API key as a
 * bearer token.
 */
const SECURITY_SCHEMES = {
  session: { type: "apiKey", in: "cookie", name: "nextly_session" },
  apiKey: { type: "http", scheme: "bearer" },
};

/**
 * Who may call an operation, as OpenAPI's `security` and the permission it asks for: an empty
 * requirement where a caller with no credential is admitted, the session alone for a person-only
 * operation, with or without a permission, the session or a key otherwise.
 */
function securityOf(auth: RestAuth): {
  security: Record<string, string[]>[];
  permission?: string;
} {
  switch (auth.kind) {
    case "public":
      return { security: [{}] };
    case "person":
      return { security: [{ session: [] }] };
    case "signed-in":
      return { security: [{ session: [] }, { apiKey: [] }] };
    case "permission":
      return permissionSecurityOf(auth);
    case "checked-when-called":
      return checkedWhenCalledSecurityOf(auth);
    case "principal":
      // A plugin's kind of person is recognised by its own resolver, from whatever of the request
      // it reads (its own session cookie, as a rule), which no security scheme can name: no
      // credential the document can list, and the kind named beside it (`authExtensionsOf`).
      return { security: [{}] };
  }
}

/**
 * A route whose handler judges the caller: the router asks for no credential of its own, or for
 * a session or an API key where it admits only a signed-in caller first; listed, as every such
 * route is, as checked when called.
 */
function checkedWhenCalledSecurityOf(
  auth: Extract<RestAuth, { kind: "checked-when-called" }>
): { security: Record<string, string[]>[]; permission: string } {
  return {
    security: auth.signedIn === true ? [{ session: [] }, { apiKey: [] }] : [{}],
    permission: CHECKED_WHEN_CALLED,
  };
}

/** How the document names a permission decided at request time, which it cannot list ahead. */
const CHECKED_WHEN_CALLED = "checked when called";

/**
 * What the document adds of an operation's auth beyond its security: the permission it asks for,
 * how a handler-judged write is held to this site, and a plugin's kind of person it serves.
 */
function authExtensionsOf(
  auth: RestAuth,
  permission: string | undefined
): Record<string, unknown> {
  return {
    ...(permission === undefined ? {} : { "x-nextly-permission": permission }),
    ...(auth.kind === "checked-when-called" && auth.csrf !== undefined
      ? { "x-nextly-csrf": auth.csrf }
      : {}),
    ...(auth.kind === "principal"
      ? {
          "x-nextly-principal": {
            kind: auth.principal,
            required: auth.required,
          },
        }
      : {}),
  };
}

/**
 * A permission's `security` and the permission it names: a caller with no credential admitted
 * where the Public role judges visitors, the session alone where the caller must be a person, the
 * session or a key otherwise.
 */
function permissionSecurityOf(
  auth: Extract<RestAuth, { kind: "permission" }>
): { security: Record<string, string[]>[]; permission: string } {
  const target = auth.target === "entity" ? "{entity}" : auth.target;
  const actions = [auth.action, ...(auth.anyOf ?? [])];
  return {
    security: [
      ...(auth.visitor === true ? [{}] : []),
      { session: [] },
      ...(auth.person === true ? [] : [{ apiKey: [] }]),
    ],
    permission:
      auth.declared ??
      actions.map(action => `${action}-${target}`).join(" or "),
  };
}

/** A zod schema as JSON Schema, without the dialect marker an embedded schema doesn't carry. */
function jsonSchemaOf(schema: ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...rest } = z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
  });
  return rest;
}

/** The OpenAPI path of an operation: its segments, each `:name` as `{name}`. */
export function openApiPath(path: readonly string[]): string {
  return `/${path
    .map(part => (isValueSegment(part) ? `{${part.slice(1)}}` : part))
    .join("/")}`;
}

/**
 * Where an operation sits in the document: its method at its path, each value as any value. Two
 * paths alike but for their values' names are one path to OpenAPI, which holds one operation of
 * a method at a path.
 */
export function documentAddressOf(
  operation: Pick<DeclaredOperation, "verb" | "path">
): string {
  return `${operation.verb} ${pathShapeOf(operation.path)}`;
}

/** A path with each value as any value: the paths OpenAPI reads as one. */
function pathShapeOf(path: readonly string[]): string {
  return `/${path.map(part => (isValueSegment(part) ? "{}" : part)).join("/")}`;
}

/**
 * The path an operation is placed at: the first one placed of its shape. OpenAPI forbids two
 * paths alike but for their values' names (`/items/{id}` and `/items/{itemId}`), so such
 * operations share one path item, each one's parameters named as that path names them.
 */
function placedPathOf(
  operation: DeclaredOperation,
  byShape: Map<string, readonly string[]>
): readonly string[] {
  const shape = pathShapeOf(operation.path);
  const placed = byShape.get(shape);
  if (placed !== undefined) return placed;
  byShape.set(shape, operation.path);
  return operation.path;
}

/** The parameters of an operation: its path's values, then its declared query's properties. */
function parametersOf(operation: DeclaredOperation): Record<string, unknown>[] {
  const pathParameters = operation.path.filter(isValueSegment).map(part => ({
    name: part.slice(1),
    in: "path",
    required: true,
    schema: { type: "string" },
  }));
  if (operation.query === undefined) return pathParameters;
  const query = jsonSchemaOf(operation.query);
  const properties =
    (query.properties as Record<string, unknown> | undefined) ?? {};
  const required = new Set((query.required as string[] | undefined) ?? []);
  return [
    ...pathParameters,
    ...Object.entries(properties).map(([name, schema]) => ({
      name,
      in: "query",
      required: required.has(name),
      schema,
    })),
  ];
}

/** What a successful answer holds: the operation's envelope, or `null` where it may answer none. */
function successSchemaOf(
  operation: DeclaredOperation,
  envelope: JsonEnvelope
): Record<string, unknown> {
  const answer = ref(envelopeSchemaName(envelope));
  return operation.orNull === true
    ? { anyOf: [answer, { type: "null" }] }
    : answer;
}

/**
 * The successful answers of an operation: its JSON envelope; a file's bytes, or a redirect to
 * where they are, or a note that the copy held is still current; or nothing at all.
 */
function successResponsesOf(
  operation: DeclaredOperation,
  at: readonly string[]
): Record<string, unknown> {
  if (operation.envelope === "empty") {
    return { "2XX": { description: "The request was carried out." } };
  }
  if (operation.envelope === "unspecified") {
    return {
      "2XX": unspecifiedAnswerOf(operation.answerSchema, [
        ...at,
        "responses",
        "2XX",
      ]),
    };
  }
  if (operation.envelope === "bytes") {
    return {
      "2XX": {
        description: "The file's bytes.",
        content: {
          "application/octet-stream": {
            schema: {
              type: "string",
              contentMediaType: "application/octet-stream",
            },
          },
        },
      },
      "3XX": {
        description:
          "Sent on to where the bytes are, or the copy the caller holds is still current.",
      },
    };
  }
  return {
    "2XX": {
      description: "The request was carried out.",
      content: {
        "application/json": {
          schema: successSchemaOf(operation, operation.envelope),
        },
      },
    },
  };
}

/**
 * A route's own answer, at `at` in the document: described by its schema where one is declared,
 * else only named.
 */
function unspecifiedAnswerOf(
  schema: Readonly<Record<string, unknown>> | undefined,
  at: readonly string[]
): Record<string, unknown> {
  return {
    description: "The route's answer.",
    ...(schema === undefined ? {} : { content: jsonContentOf(schema, at) }),
  };
}

/**
 * A plugin's JSON Schema as the JSON content of the request body or answer at `at`, its local
 * references rebased onto where it now sits.
 */
function jsonContentOf(
  schema: Readonly<Record<string, unknown>>,
  at: readonly string[]
): Record<string, unknown> {
  const place = [...at, "content", "application/json", "schema"];
  return {
    "application/json": { schema: embeddedSchema(schema, pointerTo(place)) },
  };
}

/**
 * The request body of an operation: its zod schema, required unless it accepts no body at all
 * (as a version body does: no body is the same as an empty one), or a JSON Schema object a plugin
 * declared for its route, which says nothing of whether the body may be left out.
 */
function requestBodyOf(
  operation: DeclaredOperation,
  at: readonly string[]
): Record<string, unknown> | undefined {
  if (operation.body !== undefined) {
    return {
      required: !operation.body.safeParse(undefined).success,
      content: { "application/json": { schema: jsonSchemaOf(operation.body) } },
    };
  }
  if (operation.bodySchema !== undefined) {
    return {
      content: jsonContentOf(operation.bodySchema, [...at, "requestBody"]),
    };
  }
  return undefined;
}

/**
 * What a plugin's route adds: its plugin as its tag, the mount it is served on, and how a write
 * carrying a cookie is held to this site, where any check applies.
 */
function pluginPartsOf(operation: DeclaredOperation): Record<string, unknown> {
  if (operation.plugin === undefined) return {};
  return {
    tags: [operation.plugin.name],
    "x-nextly-mount": operation.plugin.mount,
    ...(operation.plugin.csrf === undefined
      ? {}
      : { "x-nextly-csrf": operation.plugin.csrf }),
  };
}

/**
 * Who may call an operation as it is served: a plugin route refusing a write that carries a
 * cookie (`csrf: false`) takes no session, so the session is not offered beside a key.
 */
function securityAsServed(
  operation: DeclaredOperation,
  security: Record<string, string[]>[]
): Record<string, string[]>[] {
  return operation.plugin?.csrf === "refuse"
    ? security.filter(requirement => !("session" in requirement))
    : security;
}

/** The servers of an operation served on other mounts than the admin's API alone, or none. */
function serversOf(
  mounts: readonly RestMount[] | undefined,
  gatedUrl: string
): Record<string, unknown> {
  if (mounts === undefined) return {};
  return {
    servers: mounts.map(mount => ({
      url: mount === "public" ? PUBLIC_SERVER_URL : gatedUrl,
    })),
  };
}

/** One operation as an OpenAPI operation object, at `at` in the document. */
function operationObject(
  operation: DeclaredOperation,
  gatedUrl: string,
  at: readonly string[]
): Record<string, unknown> {
  const { security, permission } = securityOf(operation.auth);
  const parameters = parametersOf(operation);
  const requestBody = requestBodyOf(operation, at);
  return {
    operationId: operation.id,
    summary: operation.summary,
    ...(parameters.length === 0 ? {} : { parameters }),
    ...(requestBody === undefined ? {} : { requestBody }),
    responses: {
      ...successResponsesOf(operation, at),
      "4XX": { $ref: "#/components/responses/Refused" },
      "5XX": { $ref: "#/components/responses/Failed" },
    },
    ...serversOf(operation.mounts, gatedUrl),
    security: securityAsServed(operation, security),
    ...authExtensionsOf(operation.auth, permission),
    ...pluginPartsOf(operation),
    "x-nextly-stability": operation.stability,
  };
}

/**
 * The OpenAPI 3.1 document of `operations`: every one not marked internal, under the paths and
 * methods the router answers it at.
 */
export function buildOpenApiDocument(
  operations: readonly DeclaredOperation[],
  options: OpenApiDocumentOptions
): OpenApiDocument {
  const gatedUrl = options.serverUrl ?? DEFAULT_SERVER_URL;
  const paths: Record<string, Record<string, unknown>> = {};
  const placed = new Map<string, string>();
  const byShape = new Map<string, readonly string[]>();
  for (const operation of operations) {
    if (operation.internal === true) continue;
    // One operation of a method at a path: a second would replace the first without a word.
    const address = documentAddressOf(operation);
    const holder = placed.get(address);
    if (holder !== undefined) {
      throw NextlyError.internal({
        logContext: {
          reason: "openapi-address-held-twice",
          address,
          operations: [holder, operation.id],
        },
      });
    }
    placed.set(address, operation.id);
    const placedPath = placedPathOf(operation, byShape);
    const path = openApiPath(placedPath);
    const verb = operation.verb.toLowerCase();
    paths[path] = {
      ...(paths[path] ?? {}),
      [verb]: operationObject(
        placedPath === operation.path
          ? operation
          : { ...operation, path: placedPath },
        gatedUrl,
        ["paths", path, verb]
      ),
    };
  }
  const errorContent = {
    "application/problem+json": { schema: ref("ErrorEnvelope") },
  };
  return {
    openapi: "3.1.0",
    info: {
      title: options.title ?? "Nextly REST API",
      version: options.version,
    },
    servers: [{ url: gatedUrl }],
    paths,
    components: {
      schemas: {
        ...Object.fromEntries(
          (Object.keys(ENVELOPE_SCHEMAS) as JsonEnvelope[]).map(envelope => [
            envelopeSchemaName(envelope),
            ENVELOPE_SCHEMAS[envelope],
          ])
        ),
        ErrorEnvelope: ERROR_SCHEMA,
      },
      responses: {
        Refused: {
          description: "The request was refused: its error names why.",
          content: errorContent,
        },
        Failed: {
          description: "The request could not be carried out.",
          content: errorContent,
        },
      },
      securitySchemes: SECURITY_SCHEMES,
    },
  };
}
