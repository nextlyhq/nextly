/**
 * The API keys a run through the command door is handed (`OperationContext.apiKeys`): the keys
 * of the person the caller acts for, made through the site's key service itself, never through
 * the checked Direct API, whose key routes refuse every caller but a session.
 *
 * Only a person's own command-line sign-in and the agent passes made from it are handed any: an
 * allow-list, so a credential kind added later is handed none until it is named here. An API key,
 * an agent's or not, never makes a key, so a call made with one is handed none.
 *
 * A key made here is always:
 * - the person's own, whoever asked, since the door names the person and the input never does;
 * - marked as an agent's (`forAgent`), which is never an input;
 * - recorded as made by the person, with the agent that asked, the credential it asked with and
 *   the approval request it ran under standing behind them, so the key's activity row names the
 *   request and the person can find the exact key to revoke.
 *
 * @module api/command-door/api-keys-for-run
 * @experimental
 */
import { getService } from "../../di";
import type { ApiKeyService } from "../../domains/auth/services/api-key-service";
import type { SecurityActor } from "../../domains/auth/services/security-actor";
import type {
  OperationApiKeysContext,
  OperationApiKeyShape,
  OperationApiKeyToMake,
  OperationMadeApiKey,
} from "../../operations/definition";
import {
  ATTRIBUTION_DOOR_OF,
  type OperationRunCredential,
} from "../../operations/run/activity";

/**
 * The credential kinds whose calls may make a key: a person's own command-line sign-in and the
 * agent passes made from it. Every other kind, every API key included, is handed none.
 */
const KEY_MAKING_CREDENTIALS: ReadonlySet<string> = new Set([
  "cli-sign-in",
  "agent-pass",
]);

/**
 * Who a key made for `userId` is recorded as made by: the person, with the agent, the credential
 * and the approval behind them.
 */
function madeBy(
  userId: string,
  credential: OperationRunCredential
): SecurityActor {
  return {
    userId,
    actor: {
      type: "user",
      id: userId,
      attribution: {
        door: ATTRIBUTION_DOOR_OF.site,
        credentialId: credential.id,
        ...(credential.agent === undefined ? {} : { agent: credential.agent }),
        ...(credential.approval === undefined
          ? {}
          : { approval: credential.approval }),
      },
    },
  };
}

/**
 * The API keys of `userId`, the person a command-door caller acts for, as `credential` names the
 * call (with the approval it runs under, for the server's run of an approved request); undefined
 * for any call but a sign-in's or an agent pass's.
 *
 * @experimental
 */
export function apiKeysForRun(
  userId: string,
  credential: OperationRunCredential
): OperationApiKeysContext | undefined {
  if (!KEY_MAKING_CREDENTIALS.has(credential.kind)) return undefined;
  // Read when asked, so a call that never makes a key never reaches the service.
  // Named as the service's own class, so its members are seen as used here.
  const service = (): ApiKeyService => getService("apiKeyService");
  return Object.freeze<OperationApiKeysContext>({
    async grants(shape: OperationApiKeyShape) {
      const grants = await service().previewApiKeyGrants(userId, shape);
      return [...new Set(grants.map(grant => grant.slug))].sort();
    },
    agentMarkStored: () => {
      const keys: ApiKeyService = service();
      return keys.agentMarkStored();
    },
    // The one place a key is made for a run: owned by the person, marked as
    // an agent's, and recorded as made by the person for the agent that asked.
    async make(key: OperationApiKeyToMake): Promise<OperationMadeApiKey> {
      const made = await service().createApiKey(
        userId,
        {
          name: key.name,
          description: key.description,
          tokenType: key.tokenType,
          roleId: key.roleId,
          expiresIn: key.expiresIn,
          forAgent: true,
        },
        { by: madeBy(userId, credential) }
      );
      return {
        id: made.meta.id,
        name: made.meta.name,
        prefix: made.meta.keyPrefix,
        expiresAt: made.meta.expiresAt,
        key: made.key,
      };
    },
  });
}
