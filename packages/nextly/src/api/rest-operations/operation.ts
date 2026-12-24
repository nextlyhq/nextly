/**
 * What one REST operation is, declared once: the request the router answers with it, what
 * answers it, who may call it, and what it takes and gives back. The router matches requests
 * against these declarations and the OpenAPI document is built from the same ones, so the two
 * cannot disagree about which operations exist.
 *
 * @module api/rest-operations/operation
 * @experimental
 */
import type { ZodType } from "zod";

import type { OperationType, ServiceType } from "../../dispatcher/types";

/** The HTTP methods the router answers. */
export type RestVerb = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * The response envelope an operation answers with (`api/response-shapes.ts`): a list page
 * (`{ items, meta }`), a document as it is, a mutation (`{ message, item }`), an action
 * (`{ message, ... }`), an object of named data, a count (`{ total }`) or a bulk result
 * (`{ message, items, errors }`).
 */
export type RestEnvelope =
  | "list"
  | "document"
  | "mutation"
  | "action"
  | "data"
  | "count"
  | "bulk";

/**
 * Who may call an operation, as the access step judges it:
 *
 * - `public`: anyone, with no credential;
 * - `signed-in`: any signed-in person or API key, holding no particular permission;
 * - `person`: a signed-in person only, never an API key;
 * - `permission`: a caller holding `<action>-<target>`, where the target is the collection or
 *   Single the path names (`entity`) or a fixed resource; `anyOf` lists other permissions that
 *   admit as well, `visitor` says a caller with no credential is judged by the Public role, and
 *   `person` says the caller must be a signed-in person holding it, never an API key.
 */
export type RestAuth =
  | { readonly kind: "public" }
  | { readonly kind: "signed-in" }
  | { readonly kind: "person" }
  | {
      readonly kind: "permission";
      readonly action: string;
      /** `"entity"` for the collection or Single the path names, else the fixed resource's name. */
      readonly target: string;
      readonly anyOf?: readonly string[];
      readonly visitor?: true;
      readonly person?: true;
    };

/** How settled an operation's shape is, for the people who build on it. */
export type RestStability = "stable" | "experimental";

/**
 * One REST operation. `verb`, `path`, `method` and `operation` are what the router has always
 * matched a request to: the path's segments, with `:name` for a value read into the route
 * params, and the dispatcher's method and operation word.
 */
export interface RestOperation {
  /** A stable name for the operation: its OpenAPI `operationId`. */
  readonly id: string;
  readonly verb: RestVerb;
  readonly path: readonly string[];
  /** The service whose method answers it. */
  readonly service: ServiceType;
  readonly method: string;
  readonly operation: OperationType;
  /** One line saying what it does, for the document. */
  readonly summary: string;
  readonly auth: RestAuth;
  /** The request body, where one is declared. */
  readonly body?: ZodType;
  /** The query parameters, where they are declared. */
  readonly query?: ZodType;
  readonly envelope: RestEnvelope;
  /**
   * Also answers a JSON `null`, with success, where there is nothing to give: the caller's
   * recovery point, when they have none, is not a missing resource.
   */
  readonly orNull?: true;
  readonly stability: RestStability;
  /**
   * The admin interface's own operation: the router answers it, and the document leaves it
   * out.
   */
  readonly internal?: true;
  /**
   * Also answered with further segments after the path, as the router has always answered this
   * route. The document names the route without them.
   */
  readonly trailing?: true;
  /**
   * What the row carries of an entry, for a document that describes each
   * collection's and Single's entries by their own fields
   * (`entry-schemas.ts`): the body it takes, a create's or an update's, and
   * whether it answers one entry or a list of them. Absent on a row whose
   * payloads aren't an entry; the document describes those generically.
   */
  readonly entry?: {
    readonly body?: "create" | "update";
    readonly answers: "one" | "many";
  };
}
