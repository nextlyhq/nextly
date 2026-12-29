/**
 * Core's own two sources of "Connected apps and devices": the command line's
 * sign-ins with the agent passes made from them, and the API keys made for
 * agents.
 *
 * @module domains/connected/core-sources
 */
import type {
  CliCredentialService,
  StandingCliCredential,
} from "../../auth/cli-credentials/service";
import type { RequestActor } from "../../auth/request-actor";
import type {
  ApiKeyMeta,
  ApiKeyService,
} from "../auth/services/api-key-service";
import { recordConnectionsEnded } from "../command-door/ai-access-activity";

import { MOST_AT_ONCE } from "./asked";
import type { AskedSource, ConnectionMay, SourceRow } from "./source";

/**
 * Whether "revoke all" ends the API keys made for agents too. Where it does
 * not, they are named as staying, and each is still revoked on its own.
 */
export const REVOKE_ALL_ENDS_AGENT_KEYS: boolean = true;

export const SIGN_INS_SOURCE = "core:sign-ins";
export const AGENT_KEYS_SOURCE = "core:agent-keys";

/** The kind a credential is listed as. */
const kindOf = (held: StandingCliCredential) =>
  held.purpose === "agent-pass" ? "agent-pass" : "sign-in";

/** A credential as the list shows it. */
function credentialRow(held: StandingCliCredential): SourceRow {
  const pass = held.purpose === "agent-pass";
  return {
    id: held.credentialId,
    kind: kindOf(held),
    person: held.userId,
    name: (pass ? held.agentName : held.machine) ?? "",
    address: null,
    // A sign-in may what its person may; a pass, what the site lets agents.
    may: { level: pass ? "site" : "person", collections: null },
    madeAt: held.createdAt.toISOString(),
    lastUsedAt: held.lastUsedAt?.toISOString() ?? null,
    endsAt: held.endsAt.toISOString(),
  };
}

/**
 * The command line's sign-ins, each with the passes working through it. They
 * end through the credential service, a sign-in with its passes, and each end
 * commits with its activity row, naming `actor`.
 */
export function signInsSource(
  credentials: Pick<CliCredentialService, "standing" | "end">,
  actor: RequestActor
): AskedSource {
  return {
    name: SIGN_INS_SOURCE,
    title: "Signed in from a computer",
    kinds: {
      "sign-in": { one: "command-line sign-in", many: "command-line sign-ins" },
      "agent-pass": { one: "agent pass", many: "agent passes" },
    },
    mayEnd: true,
    endsWithAll: true,
    async list({ person, page, limit }) {
      const { items, total } = await credentials.standing(
        { person, purpose: "cli-sign-in" },
        { limit, offset: (page - 1) * limit }
      );
      const passes = await credentials.standing(
        {
          person,
          purpose: "agent-pass",
          families: items.map(signIn => signIn.credentialId),
        },
        { limit: MOST_AT_ONCE, offset: 0 }
      );
      return {
        total,
        rows: items.map(signIn => ({
          ...credentialRow(signIn),
          through: passes.items
            .filter(pass => pass.familyId === signIn.credentialId)
            .map(credentialRow),
        })),
      };
    },
    async standing({ person, ids, limit }) {
      const { items, total } = await credentials.standing(
        { person, ids },
        { limit, offset: 0 }
      );
      return {
        total,
        rows: items.map(held => ({
          id: held.credentialId,
          person: held.userId,
          kind: kindOf(held),
        })),
      };
    },
    async end({ ids }) {
      const ended = await credentials.end(ids, "revoked", (rows, tx) =>
        recordConnectionsEnded({ actor, source: SIGN_INS_SOURCE, rows }, tx)
      );
      return { ended: ended.map(row => row.id) };
    },
  };
}

/** What an API key may do, as its kind says. */
function mayOfKey(key: ApiKeyMeta): ConnectionMay {
  switch (key.tokenType) {
    case "read-only":
      return { level: "read", collections: null };
    case "full-access":
      return { level: "person", collections: null };
    case "role-based":
      return {
        level: "role",
        ...(key.role === null ? {} : { role: key.role.name }),
        collections: null,
      };
  }
}

/**
 * The API keys made for agents. Ending one asks what the API keys' own page
 * asks (`mayEnd`) and goes through the same service, which records it on the
 * security trail with who did it.
 */
export function agentKeysSource(
  keys: Pick<ApiKeyService, "standingAgentKeys" | "revokeApiKey">,
  {
    mayEnd,
    endsWithAll = REVOKE_ALL_ENDS_AGENT_KEYS,
  }: { mayEnd: boolean; endsWithAll?: boolean }
): AskedSource {
  // The service names each key's owner; a key's row goes with its owner's.
  const owned = (items: readonly ApiKeyMeta[]) =>
    items.flatMap(key => (key.owner ? [{ key, person: key.owner.id }] : []));
  return {
    name: AGENT_KEYS_SOURCE,
    title: "API keys made for agents",
    kinds: {
      "agent-key": {
        one: "API key made for an agent",
        many: "API keys made for agents",
      },
    },
    mayEnd,
    endsWithAll,
    async list({ person, page, limit }) {
      const { items, total } = await keys.standingAgentKeys(
        { person },
        { limit, offset: (page - 1) * limit }
      );
      return {
        total,
        rows: owned(items).map(({ key, person: owner }) => ({
          id: key.id,
          kind: "agent-key",
          person: owner,
          name: key.name,
          address: null,
          may: mayOfKey(key),
          madeAt: key.createdAt,
          lastUsedAt: key.lastUsedAt,
          endsAt: key.expiresAt,
        })),
      };
    },
    async standing({ person, ids, limit }) {
      const { items, total } = await keys.standingAgentKeys(
        { person, ids },
        { limit, offset: 0 }
      );
      return {
        total,
        rows: owned(items).map(({ key, person: owner }) => ({
          id: key.id,
          person: owner,
          kind: "agent-key",
        })),
      };
    },
    async end({ ids, by, signal }) {
      const ended: string[] = [];
      for (const id of ids) {
        // Nobody waits for the rest any more, so none of it is ended unseen.
        if (signal.aborted) break;
        const endedHere = await keys.revokeApiKey(id, by.userId, {
          allUsers: true,
        });
        if (endedHere) ended.push(id);
      }
      return { ended };
    },
  };
}
