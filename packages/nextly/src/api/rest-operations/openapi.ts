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

import {
  type EntityRecords,
  type EntrySchemas,
  entrySchemas,
} from "./entry-schemas";
import { isValueSegment } from "./match";
import type { RestAuth, RestEnvelope, RestOperation } from "./operation";

/** An OpenAPI 3.1 document, as plain data. */
export type OpenApiDocument = Record<string, unknown>;

/** What the document says about where the operations live and what it describes. */
export interface OpenApiDocumentOptions {
  /** The document's own version: the package version the operations come from. */
  readonly version: string;
  /** The base the operations' paths are under, as the app mounts the router. */
  readonly serverUrl?: string;
  readonly title?: string;
  /**
   * The site's own collections, Singles and field groups. Given them, each
   * row that carries an entry (`RestOperation.entry`) is described once per
   * collection or Single, its entry and bodies by that entity's own fields
   * (`entry-schemas.ts`), as the router answers every slug at the row's path.
   * Without them, every row keeps its one templated path and generic payloads.
   */
  readonly entities?: EntityRecords;
}

/** The mount the scaffolded app gives the router: session cookies are scoped to `/admin`. */
const DEFAULT_SERVER_URL = "/admin/api";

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
const ENVELOPE_SCHEMAS: Record<RestEnvelope, Record<string, unknown>> = {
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
function envelopeSchemaName(envelope: RestEnvelope): string {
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
    case "permission": {
      const target = auth.target === "entity" ? "{entity}" : auth.target;
      const actions = [auth.action, ...(auth.anyOf ?? [])];
      const permission = actions
        .map(action => `${action}-${target}`)
        .join(" or ");
      return {
        security: [
          ...(auth.visitor === true ? [{}] : []),
          { session: [] },
          ...(auth.person === true ? [] : [{ apiKey: [] }]),
        ],
        permission,
      };
    }
  }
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

/** The parameters of an operation: its path's values, then its declared query's properties. */
function parametersOf(operation: RestOperation): Record<string, unknown>[] {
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

/**
 * What a successful answer holds: `answer` (the operation's envelope unless
 * a row described for one entity names its entry's), or `null` where the row
 * may answer none, so a row expanded per entity keeps the same null rule.
 */
function successSchemaOf(
  operation: RestOperation,
  answer: Record<string, unknown> = ref(envelopeSchemaName(operation.envelope))
): Record<string, unknown> {
  return operation.orNull === true
    ? { anyOf: [answer, { type: "null" }] }
    : answer;
}

/** One operation as an OpenAPI operation object. */
function operationObject(
  operation: RestOperation,
  entity?: EntityOperation
): Record<string, unknown> {
  const { security, permission } = securityOf(operation.auth);
  const parameters = parametersOf(operation).filter(
    parameter => parameter.name !== entity?.parameter
  );
  const body =
    entity?.body ??
    (operation.body === undefined ? undefined : jsonSchemaOf(operation.body));
  return {
    operationId:
      entity === undefined ? operation.id : `${operation.id}_${entity.slug}`,
    summary: operation.summary,
    ...(parameters.length === 0 ? {} : { parameters }),
    ...(body === undefined
      ? {}
      : {
          requestBody: {
            // Required unless the row's body accepts none at all, as a version body's
            // does: no body is the same as an empty one there. A row described for one
            // entity sends that entity's body in place of the row's, required as the row's is.
            required:
              operation.body === undefined ||
              !operation.body.safeParse(undefined).success,
            content: { "application/json": { schema: body } },
          },
        }),
    responses: {
      "2XX": {
        description: "The request was carried out.",
        content: {
          "application/json": {
            schema: successSchemaOf(operation, entity?.response),
          },
        },
      },
      "4XX": { $ref: "#/components/responses/Refused" },
      "5XX": { $ref: "#/components/responses/Failed" },
    },
    security,
    ...(permission === undefined ? {} : { "x-nextly-permission": permission }),
    "x-nextly-stability": operation.stability,
  };
}

/** One row described for one collection or Single: its slug, and its entry's schemas. */
interface EntityOperation {
  /** The collection's or Single's slug, in place of the path's parameter. */
  readonly slug: string;
  /** The path parameter the slug fills: `collectionName` or `slug`. */
  readonly parameter: string;
  readonly body?: Record<string, unknown>;
  readonly response: Record<string, unknown>;
}

/** The path parameter naming the entity, by the service a row reaches. */
const ENTITY_PARAMETER: Partial<Record<RestOperation["service"], string>> = {
  collections: "collectionName",
  singles: "slug",
};

/**
 * The response a row that carries an entry answers with: a list of entries
 * where it answers many, and otherwise the entry, inside a mutation's
 * envelope with its message where the row's envelope is one.
 */
function entryResponse(
  answers: "one" | "many",
  envelope: RestEnvelope,
  entry: Record<string, unknown>
): Record<string, unknown> {
  if (answers === "many") {
    return {
      type: "object",
      required: ["items", "meta"],
      properties: {
        items: { type: "array", items: entry },
        meta: { type: "object", additionalProperties: true },
      },
    };
  }
  if (envelope === "mutation") {
    return {
      type: "object",
      required: ["message", "item"],
      properties: { message: { type: "string" }, item: entry },
    };
  }
  return entry;
}

/**
 * Each collection or Single a row that carries an entry is described for, or
 * none for a row that carries none, or where no entities were given.
 */
function entityOperations(
  operation: RestOperation,
  entries: EntrySchemas | undefined
): EntityOperation[] {
  const parameter = ENTITY_PARAMETER[operation.service];
  if (entries === undefined || operation.entry === undefined || !parameter) {
    return [];
  }
  const { body, answers } = operation.entry;
  if (operation.service === "collections") {
    return [...entries.collections].map(([slug, names]) => ({
      slug,
      parameter,
      ...(body === undefined
        ? {}
        : { body: ref(body === "create" ? names.create : names.update) }),
      response: entryResponse(answers, operation.envelope, ref(names.entry)),
    }));
  }
  return [...entries.singles].map(([slug, names]) => ({
    slug,
    parameter,
    ...(body === "update" ? { body: ref(names.update) } : {}),
    response: entryResponse(answers, operation.envelope, ref(names.document)),
  }));
}

/**
 * The OpenAPI 3.1 document of `operations`: every one not marked internal, under the paths and
 * methods the router answers it at.
 */
export function buildOpenApiDocument(
  operations: readonly RestOperation[],
  options: OpenApiDocumentOptions
): OpenApiDocument {
  const entries =
    options.entities === undefined ? undefined : entrySchemas(options.entities);
  const paths: Record<string, Record<string, unknown>> = {};
  const add = (path: string, verb: string, object: Record<string, unknown>) => {
    paths[path] = { ...paths[path], [verb]: object };
  };
  for (const operation of operations) {
    if (operation.internal === true) continue;
    const verb = operation.verb.toLowerCase();
    const perEntity = entityOperations(operation, entries);
    if (perEntity.length === 0) {
      add(openApiPath(operation.path), verb, operationObject(operation));
      continue;
    }
    // Once per collection or Single, its slug in place of the parameter.
    for (const entity of perEntity) {
      const path = operation.path.map(part =>
        part === `:${entity.parameter}` ? entity.slug : part
      );
      add(openApiPath(path), verb, operationObject(operation, entity));
    }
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
    servers: [{ url: options.serverUrl ?? DEFAULT_SERVER_URL }],
    paths,
    components: {
      schemas: {
        ...Object.fromEntries(
          (Object.keys(ENVELOPE_SCHEMAS) as RestEnvelope[]).map(envelope => [
            envelopeSchemaName(envelope),
            ENVELOPE_SCHEMAS[envelope],
          ])
        ),
        ErrorEnvelope: ERROR_SCHEMA,
        ...entries?.schemas,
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
