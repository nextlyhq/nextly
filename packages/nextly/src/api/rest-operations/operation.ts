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

/** The HTTP methods the declared operations answer; `HEAD` is the health check's alone. */
export type RestVerb = "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * The response envelope an operation answers with (`api/response-shapes.ts`): a list page
 * (`{ items, meta }`), a document as it is, a mutation (`{ message, item }`), an action
 * (`{ message, ... }`), an object of named data, a count (`{ total }`), a bulk result
 * (`{ message, items, errors }`), a file's bytes (or a redirect to where they are), nothing
 * (a `HEAD`), or an answer of the route's own the operations do not describe (a plugin route's,
 * described where its plugin says what it answers).
 */
export type RestEnvelope =
  | "list"
  | "document"
  | "mutation"
  | "action"
  | "data"
  | "count"
  | "bulk"
  | "bytes"
  | "empty"
  | "unspecified";

/**
 * Who may call an operation, as the access step judges it:
 *
 * - `public`: anyone, with no credential;
 * - `signed-in`: any signed-in person or API key, holding no particular permission;
 * - `person`: a signed-in person only, never an API key;
 * - `permission`: a caller holding `<action>-<target>`, where the target is the collection or
 *   Single the path names (`entity`) or a fixed resource; `anyOf` lists other permissions that
 *   admit as well, `visitor` says a caller with no credential is judged by the Public role, and
 *   `person` says the caller must be a signed-in person holding it, never an API key;
 * - `checked-when-called`: the operation's own handler judges the caller (a sign-in's
 *   credentials, a one-time token, a session cookie, or a plugin route's own permission decided
 *   at request time); `signedIn` says the router admits only a signed-in person or an API key to
 *   it first, and `csrf` says how a write is held to this site, by the CSRF token the handler
 *   checks or by its origin alone, checked before it runs;
 * - `principal`: a plugin's own kind of signed-in person (`<plugin>:<name>`), recognised by that
 *   plugin, never a staff session or an API key; `required` false admits a request with no such
 *   person too.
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
      /**
       * A plugin route's permission exactly as it declares it, which is the one the dispatcher
       * asks for: its resource may be named `entity`, which `target` reads as the path's own, or
       * it may have none at all.
       */
      readonly declared?: string;
    }
  | {
      readonly kind: "checked-when-called";
      readonly signedIn?: true;
      readonly csrf?: "token" | "origin";
    }
  | {
      readonly kind: "principal";
      readonly principal: string;
      readonly required: boolean;
    };

/**
 * The mounts that serve an operation: the admin's API (`/admin/api`), behind its gates, where
 * every operation is served unless it says otherwise, and the public API (`/api`), which serves
 * reads to visitors.
 */
export type RestMount = "gated" | "public";

/** How settled an operation's shape is, for the people who build on it. */
export type RestStability = "stable" | "experimental";

/**
 * What every declared operation says, whichever entry point answers it: the general router, the
 * auth router, the media routes or the health check. `verb` and `path` are what a request is
 * matched to: the path's segments, with `:name` for a value read into the route params.
 */
export interface DeclaredOperation {
  /** A stable name for the operation: its OpenAPI `operationId`. */
  readonly id: string;
  readonly verb: RestVerb;
  readonly path: readonly string[];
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
  /** The mounts that serve it, where it is not the admin's API alone. */
  readonly mounts?: readonly RestMount[];
  /**
   * The request body as a JSON Schema object, where it is declared as one rather than as a zod
   * schema: a plugin route's, as its plugin describes it.
   */
  readonly bodySchema?: Readonly<Record<string, unknown>>;
  /** The successful answer's body as a JSON Schema object, where one is declared. */
  readonly answerSchema?: Readonly<Record<string, unknown>>;
  /**
   * The plugin that contributes the route, where it mounts it, and how a write carrying a cookie
   * is held to this site: by a CSRF token, by its origin, or refused, a key being the only way
   * to write (`routeCsrfModeOf`). Unset where no such check applies.
   */
  readonly plugin?: {
    readonly name: string;
    readonly mount: "plugin" | "root";
    readonly csrf?: "token" | "origin" | "refuse";
  };
}

/**
 * One operation of the general router: it also names what the router has always matched a request
 * to beyond its path, the dispatcher's service, method and operation word.
 */
export interface RestOperation extends DeclaredOperation {
  /** The service whose method answers it. */
  readonly service: ServiceType;
  readonly method: string;
  readonly operation: OperationType;
}
