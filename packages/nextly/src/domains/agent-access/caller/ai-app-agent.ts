/**
 * How an AI app's pass acts on the site: as the person behind it, held to the
 * least that three things allow, all read again for every call.
 *
 * - What the person may do NOW: their roles in force and the permissions those
 *   hold. A super-admin's pass holds the permissions the site lists, not a
 *   super-admin's authority, so what has no permission yet is closed to it.
 * - What the person allowed the app: a level, and the collections and Singles
 *   it covers.
 * - The site's AI access setting NOW, which at Read only allows reading alone.
 *
 * What is left is a scope of permissions on content (`personScope`), which
 * every gate asks as it asks a key's. No system resource is in it, and neither
 * is publishing, unpublishing, deleting or a workflow's own step: an app works
 * up to a draft. So what lies outside the connection is answered as what
 * doesn't exist is, by the same gates and in the same words.
 *
 * {@link AiAppAgent.asPerson} is the one way to act: it asks the pass before
 * the work, and hands the work the person as they are held.
 *
 * @module domains/agent-access/caller/ai-app-agent
 * @experimental
 */
import { AsyncLocalStorage } from "node:async_hooks";

import {
  personScope,
  type AuthenticatedScope,
  type GrantedPermission,
} from "../../../auth/authenticated-scope";
import { runWithCallerScope } from "../../../auth/caller-scope";
import type { CheckedAiAppPass } from "../../../auth/cli-credentials/ai-app-passes";
import { agentNameOf } from "../../../auth/cli-credentials/purposes";
import type { RequestActor } from "../../../auth/request-actor";
import { NextlyError } from "../../../errors/nextly-error";
import { isSystemResource } from "../../../schemas/_zod/rbac";
import {
  isSuperAdminOrRefuse,
  listEffectiveGrants,
  listEveryGrant,
  listRoleSlugsForUserOrRefuse,
} from "../../../services/lib/permissions";
import { refreshEpoch } from "../../../services/lib/rbac-epoch";
import { sharedAcrossCopies } from "../../../shared/lib/shared-across-copies";
import type { AuthUser } from "../../../types/auth";
import type { AIAccessLevel } from "../../ai/ai-contract";

/**
 * The person an AI app's pass acts for, held to what one call may do: `user`
 * and `authenticatedScope` go together to every service the call reaches, as a
 * key's do.
 *
 * @experimental
 */
export interface HeldPerson {
  readonly user: AuthUser;
  readonly authenticatedScope: AuthenticatedScope;
}

/**
 * An AI app's pass, as the route that took it acts through it, for that one
 * request.
 *
 * @experimental
 */
export interface AiAppAgent {
  /** The pass as it was when the request arrived: whose it is, never a token. */
  readonly pass: CheckedAiAppPass;
  /**
   * Do `work` for the app: once for each thing it asks, since the pass is asked
   * again before each. Throws, having done nothing, where the pass no longer
   * stands (`AUTH_REQUIRED`) or the site serves it nothing for now
   * (`SERVICE_UNAVAILABLE`), and once the request has been left. Work that has
   * begun is finished.
   */
  asPerson<T>(work: (held: HeldPerson) => Promise<T>): Promise<T>;
}

/** What an agent asks of the site, each time it acts. */
export interface AiAppAgentDeps {
  /** The pass as it stands now, or a throw saying that it doesn't. */
  readonly ask: () => Promise<CheckedAiAppPass>;
  /** The site's AI access level now. */
  readonly level: () => Promise<AIAccessLevel>;
  /** The account's name and email now. */
  readonly account: (
    userId: string
  ) => Promise<{ readonly name: string | null; readonly email: string } | null>;
}

/** The actions each level lets an app take on content. */
const ACTIONS_AT = {
  read: ["read"],
  draft: ["read", "create", "update"],
} as const satisfies Record<
  CheckedAiAppPass["ceiling"]["level"],
  readonly string[]
>;

/** The highest level the site's setting lets an app have, or null at Off. */
const HIGHEST_AT: Readonly<
  Record<AIAccessLevel, keyof typeof ACTIONS_AT | null>
> = { off: null, "read-only": "read", drafts: "draft", full: "draft" };

/** The site serves the app nothing for now, saying no more than that. */
export function notForNow(reason: string): NextlyError {
  return NextlyError.serviceUnavailable({ logContext: { reason } });
}

/**
 * Those of `grants` an app may use: on content, in the collections and Singles
 * the person allowed, and no further than the lower of the two levels.
 */
function heldGrants(
  grants: readonly GrantedPermission[],
  ceiling: CheckedAiAppPass["ceiling"],
  site: AIAccessLevel
): GrantedPermission[] {
  const highest = HIGHEST_AT[site];
  if (highest === null) throw notForNow("ai-access-off");
  const level =
    ceiling.level === "draft" && highest === "draft" ? "draft" : "read";
  const actions: readonly string[] = ACTIONS_AT[level];
  const only = ceiling.collections && new Set(ceiling.collections);
  return grants.filter(
    ({ action, resource }) =>
      actions.includes(action) &&
      !isSystemResource(resource) &&
      (only === undefined || only.has(resource))
  );
}

/** Which request an agent belongs to, so one kept past it does nothing. */
const servedRequest = sharedAcrossCopies(
  "nextly.aiAppRequest",
  () => new AsyncLocalStorage<AiAppAgent>()
);

/** Serve a request with `agent`, which acts only inside it. */
export function servingAiApp<T>(agent: AiAppAgent, serve: () => T): T {
  return servedRequest.run(agent, serve);
}

/** The agent of one request that came with `pass`. */
export function aiAppAgent(
  pass: CheckedAiAppPass,
  deps: AiAppAgentDeps
): AiAppAgent {
  /** The person as they are held now, everything read again. */
  async function held(): Promise<HeldPerson> {
    const now = await deps.ask();
    // Read from the shared row and not from this server's copy of it, so a
    // role changed on another server counts for this call.
    await refreshEpoch({ force: true });
    const { userId } = now;
    const [level, account, roles, grants] = await Promise.all([
      deps.level(),
      deps.account(userId),
      listRoleSlugsForUserOrRefuse(userId),
      isSuperAdminOrRefuse(userId).then(every =>
        every ? listEveryGrant() : listEffectiveGrants(userId)
      ),
    ]);
    if (account === null) {
      throw NextlyError.authRequired({
        logContext: { reason: "ai-app-pass-without-account" },
      });
    }
    const person: RequestActor = {
      type: "user",
      id: userId,
      attribution: {
        door: "chat-app",
        credentialId: now.credentialId,
        agent: { name: agentNameOf(now.appName) },
      },
    };
    return Object.freeze({
      user: {
        id: userId as AuthUser["id"],
        email: account.email,
        name: account.name,
      },
      authenticatedScope: personScope(
        person,
        heldGrants(grants, now.ceiling, level),
        roles
      ),
    });
  }

  const agent: AiAppAgent = Object.freeze({
    pass,
    async asPerson<T>(work: (as: HeldPerson) => Promise<T>): Promise<T> {
      if (servedRequest.getStore() !== agent) {
        throw NextlyError.forbidden({
          logContext: { reason: "ai-app-agent-outside-its-request" },
        });
      }
      const as = await held();
      // Whoever acts is pinned as well as handed over, so a call the work makes
      // that names the person alone is held all the same. Everything an app
      // does ends here, so this is where an answer could be asked about again
      // before it leaves.
      return runWithCallerScope(
        as.authenticatedScope,
        () => work(as),
        as.user.id
      );
    },
  });
  return agent;
}
