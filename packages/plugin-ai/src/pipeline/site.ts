import {
  NextlyError,
  type AuthUser,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";
import type { AIProviderRunRequest } from "nextly/ai-contract";

import {
  holdsSubmissions,
  USERS_COLLECTION,
  type NeverSendField,
} from "./never-send";
import { createNeverSendStore } from "./never-send-store";

/** What the site says of one collection, as its registry records it. */
export interface CollectionFacts {
  /** Whether the site has the collection at all. */
  readonly exists: boolean;
  /** Its top-level field names, lowered; null where the site doesn't list them. */
  readonly fieldNames: ReadonlySet<string> | null;
  /** The dotted paths of its password-typed fields, at any depth. */
  readonly passwordFields: ReadonlySet<string>;
  /** Whether it holds what visitors sent through forms: nothing of it is sent. */
  readonly holdsSubmissions: boolean;
}

/**
 * What a run reads from the site it runs in: the entry its target names, the
 * owner's never-send list, and what the site records of a collection.
 */
export interface PipelineSite {
  /**
   * The entry a run is about, read for the run's caller, with its related
   * entries as their ids (depth 0) and nothing populated; null when there is
   * none. The one place a run reads content, so how the caller is judged is
   * decided here alone.
   */
  readEntry(
    request: AIProviderRunRequest,
    collection: string,
    id: string
  ): Promise<Record<string, unknown> | null>;
  neverSend(): Promise<readonly NeverSendField[]>;
  collectionFacts(collection: string): Promise<CollectionFacts>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether an account read back has what a read made as its person needs. */
function isAuthUser(value: unknown): value is AuthUser {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["email"] === "string"
  );
}

/** The person's account as a read is made as them, or none when it is gone. */
async function personOf(
  ctx: PluginContext,
  personId: string
): Promise<AuthUser | null> {
  const user: unknown = await ctx.services.users.findById(personId, {
    as: "system",
  });
  if (!isAuthUser(user)) return null;
  return { id: user.id, email: user.email, name: user.name ?? null };
}

/** The dotted paths of the password-typed fields in `fields`, at any depth. */
function passwordPaths(
  fields: unknown,
  above: readonly string[] = []
): string[] {
  if (!Array.isArray(fields)) return [];
  return fields.flatMap((field: unknown) => {
    if (!isRecord(field) || typeof field["name"] !== "string") return [];
    const at = [...above, field["name"]];
    if (field["type"] === "password") return [at.join(".")];
    const inner = [field["fields"], ...blockFields(field["blocks"])];
    return inner.flatMap(each => passwordPaths(each, at));
  });
}

/** The field lists of a blocks field's blocks. */
function blockFields(blocks: unknown): unknown[] {
  return Array.isArray(blocks)
    ? blocks.map((block: unknown) => (isRecord(block) ? block["fields"] : []))
    : [];
}

/**
 * The person a read is made as: the run's person, judged as their own
 * account, or the system for trusted server code, as core let it run.
 */
async function readerOf(
  ctx: PluginContext,
  request: AIProviderRunRequest
): Promise<{ as: "system" } | { as: "user"; user: AuthUser }> {
  if (request.personId === null) return { as: "system" };
  const user = await personOf(ctx, request.personId);
  if (user === null) {
    throw NextlyError.forbidden({
      logContext: { reason: "ai-run-person-gone" },
    });
  }
  return { as: "user", user };
}

/** The site a run reads from, over the plugin's context at its start. */
export function siteOf(ctx: PluginContext): PipelineSite {
  const store = createNeverSendStore(ctx.db);
  return {
    readEntry: async (request, collection, id) => {
      // As the person, so the collection's and its fields' read rules judge
      // what reaches the run as theirs.
      const as = await readerOf(ctx, request);
      // People's accounts are core's own, read through its user service
      // with the same check (`read-users`, or the person's own account).
      if (collection === USERS_COLLECTION) {
        const user: unknown = await ctx.services.users.findById(id, as);
        return isRecord(user) ? user : null;
      }
      // Depth 0: a relationship goes as the related entry's id, never as the
      // entry itself, whose fields (a user's email among them) the task
      // never declared.
      const found = await ctx.services.collections.listEntries(
        collection,
        { where: { id: { equals: id } }, depth: 0, pagination: { limit: 1 } },
        as
      );
      const entry: unknown = found.data[0];
      return isRecord(entry) ? entry : null;
    },
    neverSend: () => store.read(),
    collectionFacts: async collection => {
      if (collection === USERS_COLLECTION) {
        return {
          exists: true,
          fieldNames: null,
          passwordFields: new Set(["password"]),
          holdsSubmissions: false,
        };
      }
      // Read as the system: what the site records of the collection, not
      // its content.
      const record: unknown = await ctx.services.collections
        .getCollection(collection, {})
        .catch((error: unknown) => {
          // Only a collection the site doesn't have is answered as such; a
          // registry that can't be read refuses the run rather than sending
          // as if nothing were held back.
          if (NextlyError.is(error) && error.code === "NOT_FOUND") return null;
          throw error;
        });
      if (!isRecord(record)) {
        return {
          exists: false,
          fieldNames: new Set(),
          passwordFields: new Set(),
          holdsSubmissions: holdsSubmissions(collection, null, []),
        };
      }
      const fields: unknown = record["fields"];
      const names = Array.isArray(fields)
        ? fields.flatMap((field: unknown) =>
            isRecord(field) && typeof field["name"] === "string"
              ? [field["name"]]
              : []
          )
        : [];
      const source = record["source"];
      return {
        exists: true,
        fieldNames: new Set(names.map(name => name.toLowerCase())),
        passwordFields: new Set(passwordPaths(fields)),
        holdsSubmissions: holdsSubmissions(
          collection,
          typeof source === "string" ? source : null,
          names
        ),
      };
    },
  };
}
