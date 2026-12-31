/**
 * The Activity log row of one call of a tool that a plugin's route serves to AI
 * agents: who called and through which app or key, the tool, the names of the
 * inputs it was sent, the document it was about, how it ended and the request ID
 * the caller was given.
 *
 * It is filed with the operations' runs (`./activity`): a read as a read, so it
 * is kept as long as what agents read is, and a change as a run. Whoever may
 * read those rows reads these, each naming the document as far as its reader may
 * read it: the entry, its collection alone, or nothing (`activity-log-access`).
 *
 * Names, never values. What the caller itself wrote reaches a row only where it
 * names something that is there:
 * - an input by its name, where the tool declares it; any other is counted;
 * - a collection or Single the site has, and an entry by the ID it is stored
 *   under. Anything else sent in their place is left out.
 *
 * Writing the row never fails the call it is about, and holds its answer up for
 * {@link LONGEST_WAIT_MS} at most.
 *
 * @module operations/run/tool-call
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  agentNameOf,
  type CliCredentialPurpose,
} from "../../auth/cli-credentials/purposes";
import type { RequestActor } from "../../auth/request-actor";
import { safeCode } from "../../database/errors";
import { container } from "../../di/container";
import type { apiKeyCallerKind } from "../../domains/agent-access/caller/agent-key";
import {
  holdsControlCharacter,
  holdsKnownCredential,
  isAttributionId,
  storedName,
} from "../../domains/audit/attribution";
import {
  recordSettingsActivity,
  type SettingsActivityInput,
} from "../../domains/audit/record-settings-activity";
import type { CollectionRegistryService } from "../../domains/collections/services/collection-registry-service";
import { collectionTableName } from "../../domains/collections/services/collection-utils";
import type { SingleRegistryService } from "../../domains/singles/services/single-registry-service";
import { getNextlyLogger } from "../../observability/logger";
import { serializeOnSqlite } from "../../shared/lib/run-adapter-transaction";

import {
  ATTRIBUTION_DOOR_OF,
  OPERATION_RUN_ACTIVITY_COLLECTION,
} from "./activity";

/** How long a call's answer waits for its row. The write goes on after it. */
export const LONGEST_WAIT_MS = 2_000;

/** The document a call named, as the caller sent it: not checked yet. */
type ToolCallDocument =
  | { readonly collection: string; readonly id?: string }
  | { readonly single: string };

/**
 * One call of a tool, as the route that served it tells it. It says nothing of
 * who called: that is core's own, from how the request authenticated.
 *
 * @experimental
 */
export interface PluginToolCall {
  /** The tool, by the name the route serves it under; null for a name it has no tool of. */
  readonly tool: string | null;
  /** Whether the tool changes something. */
  readonly changes: boolean;
  /** The inputs the call sent, by name: only names the tool declares. */
  readonly inputs: readonly string[];
  /** How many other inputs it sent. */
  readonly otherInputs?: number;
  /** The document it named, where it named one. */
  readonly document?: ToolCallDocument;
  /**
   * `refused`: nothing was done. `failed`: it went wrong while it worked.
   * `unknown`: it was ended without its answer, so what it does may be done.
   */
  readonly outcome: "done" | "refused" | "failed" | "unknown";
  /** For a call that wasn't done, the code it was answered with; never a text. */
  readonly reason?: string;
  /** The request ID the caller was given. */
  readonly requestId: string;
  /** How long the call took. */
  readonly durationMs?: number;
  /** How many calls the row stands for, where it is more than one. */
  readonly calls?: number;
  /**
   * For a row that stands for calls no other row names: how many more were
   * refused since the last such row. It names no tool, and `requestId` is the
   * last one's.
   */
  readonly furtherRefused?: number;
  /** The checked host name of the app that called, where the route knows one. */
  readonly address?: () => Promise<string | null>;
}

/**
 * Who called, as the request authenticated: the person or key the call is
 * recorded under, the agent's name where one is known, and the credential by
 * its kind and its own ID. A signed-in session has none.
 */
export interface ToolCaller {
  readonly actor: Pick<RequestActor, "type" | "id">;
  readonly agentName: string | null;
  readonly credential?: {
    readonly kind: CliCredentialPurpose | ReturnType<typeof apiKeyCallerKind>;
    readonly id: string;
  };
}

/** The shape a tool's name and an input's name have; anything else isn't one. */
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;

/** The shape of a code a call is refused with. */
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** A host name, with a port where it has one. */
const HOST = /^[a-z0-9](?:[a-z0-9.-]{0,252})(?::\d{1,5})?$/i;

/** The most input names a row keeps; the rest are counted. */
const MOST_INPUTS = 50;

/** The longest ID an entry can have, as the log's own column holds it. */
const LONGEST_ENTRY_ID = 255;

const isName = (value: string): boolean =>
  NAME.test(value) && !holdsKnownCredential(value);

/** The inputs a row keeps by name, and how many it only counts. */
function inputsOf({
  inputs,
  otherInputs = 0,
}: PluginToolCall): Record<string, unknown> {
  const named = [...new Set(inputs)].filter(isName).slice(0, MOST_INPUTS);
  const others = otherInputs + (inputs.length - named.length);
  return {
    ...(named.length > 0 ? { inputs: named } : {}),
    ...(others > 0 ? { otherInputs: others } : {}),
  };
}

/**
 * The ID `collection` stores the entry `id` under, or undefined for none. Read
 * straight from its table: a read through the services would run the site's own
 * read hooks for something nobody asked to read.
 */
async function storedEntryId(
  collection: { slug: string },
  id: string
): Promise<string | undefined> {
  const [row] = await container
    .get<DrizzleAdapter>("adapter")
    .select<{ id: unknown }>(collectionTableName(collection, collection.slug), {
      columns: ["id"],
      where: { and: [{ column: "id", op: "=", value: id }] },
      limit: 1,
    });
  return row === undefined ? undefined : String(row.id);
}

/**
 * The document the call named, as the row's `member`: the Single or collection
 * where the site has it, by its registered name, and the entry where it is
 * there, by the ID the database holds. None for what isn't there, which is only
 * what the caller wrote.
 */
async function memberOf(
  document: ToolCallDocument | undefined
): Promise<Record<string, unknown>> {
  if (document === undefined) return {};
  if ("single" in document) {
    const single = await container
      .get<SingleRegistryService>("singleRegistryService")
      .getSingleBySlug(document.single);
    return single
      ? { member: { scopeKind: "single", scopeSlug: single.slug } }
      : {};
  }
  const collection = await container
    .get<CollectionRegistryService>("collectionRegistryService")
    .getCollectionBySlug(document.collection);
  if (!collection) return {};
  const { id } = document;
  const entryId =
    id === undefined ||
    id === "" ||
    id.length > LONGEST_ENTRY_ID ||
    holdsControlCharacter(id)
      ? undefined
      : await storedEntryId(collection, id);
  return {
    member: {
      scopeKind: "collection",
      scopeSlug: collection.slug,
      ...(entryId === undefined ? {} : { entryId }),
    },
  };
}

/** A call's document and app, each left out where it can't be read. */
async function lookedUp(
  call: PluginToolCall
): Promise<Record<string, unknown>> {
  const [member, address] = await Promise.all([
    memberOf(call.document).catch(() => ({})),
    call.address?.().catch(() => null) ?? null,
  ]);
  return {
    ...member,
    ...(address !== null && HOST.test(address) ? { address } : {}),
  };
}

/** Writes the row. Throws when it can't. */
async function write(caller: ToolCaller, call: PluginToolCall): Promise<void> {
  const { credential } = caller;
  const tool = call.tool !== null && isName(call.tool) ? call.tool : null;
  const row: SettingsActivityInput = {
    action: call.changes ? "run" : "read",
    collection: OPERATION_RUN_ACTIVITY_COLLECTION,
    entityId: tool ?? "",
    entityTitle: tool ?? "",
    metadata: {
      ...(tool === null ? {} : { tool }),
      outcome: call.outcome,
      // Calls counted together are of no one level.
      ...(call.furtherRefused === undefined
        ? { level: call.changes ? "change" : "read" }
        : { furtherRefused: call.furtherRefused }),
      ...(call.reason !== undefined && CODE.test(call.reason)
        ? { reason: call.reason }
        : {}),
      ...inputsOf(call),
      ...(await lookedUp(call)),
      ...(call.calls === undefined || call.calls < 2
        ? {}
        : { calls: call.calls }),
      ...(isAttributionId(call.requestId) ? { requestId: call.requestId } : {}),
      ...(call.durationMs === undefined
        ? {}
        : { durationMs: Math.round(call.durationMs) }),
      ...(credential === undefined ? {} : { credential: credential.kind }),
    },
    actor: {
      type: caller.actor.type,
      ...(caller.actor.id === undefined ? {} : { id: caller.actor.id }),
      attribution: {
        door: ATTRIBUTION_DOOR_OF.chat,
        // Whoever calls a tool here is an agent, also where nobody knows its
        // name or its name can't be stored. The name is what files the row with
        // what agents read, so there always is one.
        agent: {
          name: storedName(agentNameOf(caller.agentName)) ?? agentNameOf(null),
        },
        ...(credential === undefined ? {} : { credentialId: credential.id }),
      },
    },
    required: true,
  };
  // SQLite has one connection, so a row written while another request's
  // transaction is open would be in it, and go if that is rolled back. There it
  // waits for its turn instead.
  await serializeOnSqlite(container.get<DrizzleAdapter>("adapter"), () =>
    recordSettingsActivity(row)
  );
}

/**
 * Records one call as `caller`'s. Never throws, and answers within
 * {@link LONGEST_WAIT_MS}: a row that can't be written, or not in time, is told
 * in the server's log by the tool and a code alone.
 *
 * The row is a write of its own: another request's transaction neither holds it
 * nor is ended by it. Only a caller that records from inside a transaction of its
 * own on SQLite has the row in that one.
 */
export async function recordToolCall(
  caller: ToolCaller,
  call: PluginToolCall
): Promise<void> {
  const lost = (code: string): void => {
    try {
      getNextlyLogger().warn({
        kind: "tool-call-activity-failed",
        ...(call.tool !== null && isName(call.tool) ? { tool: call.tool } : {}),
        outcome: call.outcome,
        code,
      });
    } catch {
      // A logger that fails is never why a call goes unanswered.
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<void>(resolve => {
    timer = setTimeout(() => {
      lost("STILL_WRITING");
      resolve();
    }, LONGEST_WAIT_MS);
  });
  const written = write(caller, call).catch((error: unknown) => {
    lost(safeCode(error) ?? "UNKNOWN_ERROR");
  });
  await Promise.race([written, tooLong]);
  clearTimeout(timer);
}
