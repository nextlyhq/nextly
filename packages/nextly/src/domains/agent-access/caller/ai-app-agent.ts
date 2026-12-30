/**
 * How an AI app's pass acts on the site: as the person behind it, held to the
 * least that three things allow, all read again for every call and none from
 * an answer kept before it.
 *
 * - What the person may do NOW: their roles in force and the permissions those
 *   hold. A super-admin's pass holds the permissions the site lists, not a
 *   super-admin's authority, so what has no permission yet is closed to it, and
 *   so is a collection closed to super-admins.
 * - What the person allowed the app: a level, and the collections and Singles
 *   it covers.
 * - The site's AI access setting NOW, which at Read only allows reading alone.
 *
 * What is left is a level and a scope of permissions on content
 * (`personScope`), which every gate asks as it asks a key's. No system resource
 * is in it, and neither is publishing, unpublishing, deleting or a workflow's
 * own step: an app reads, and submits for review. So what lies outside the connection is
 * answered as what doesn't exist is, by the same gates and in the same words.
 * The level is asked for itself before any change, since a permission's name
 * doesn't say whether what asks for it changes something.
 *
 * {@link AiAppAgent.asPerson} is the one way to act: it asks the pass before
 * the work, and hands the work the person as they are held.
 *
 * @module domains/agent-access/caller/ai-app-agent
 * @experimental
 */
import { AsyncLocalStorage } from "node:async_hooks";

import {
  isClosedToSuperAdmin,
  refreshStoredClosedMarks,
} from "../../../auth/access/closed-to-super-admin";
import { runWithFreshAccessMemo } from "../../../auth/access/request-memo";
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
  isSuperAdminOrThrow,
  listEffectiveGrants,
  listEveryGrant,
  listRoleSlugsForUserOrRefuse,
} from "../../../services/lib/permissions";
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
  /** `read`: nothing may be changed. `draft`: changes, up to a draft. */
  readonly level: AiAppLevel;
}

/** @experimental How far an AI app may go. */
export type AiAppLevel = CheckedAiAppPass["ceiling"]["level"];

/** @experimental What a piece of an AI app's work is ({@link AiAppAgent.asPerson}). */
export interface AiAppWork {
  /** It changes something, so it is refused where the app may only read. */
  readonly changes: boolean;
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
   * again before each. A request's work is done one piece after another, in the
   * order it was asked for, so what is waiting when the pass ends is never
   * begun.
   *
   * Throws, having done nothing, where the pass no longer stands
   * (`AUTH_REQUIRED`), the site serves it nothing for now
   * (`SERVICE_UNAVAILABLE`), or the work changes something and the app may only
   * read (`FORBIDDEN`); and once the request's answer has been read to its end
   * or its reader has gone, or from inside another piece of its work.
   *
   * Work that has begun is finished. What a slow read found is answered only if
   * the pass still stands.
   */
  asPerson<T>(
    work: (held: HeldPerson) => Promise<T>,
    kind: AiAppWork
  ): Promise<T>;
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
  /**
   * The database itself, for the person's roles and permissions: a lookup handed
   * one is made there each time, and never answered from what this server kept.
   */
  readonly database: () => unknown;
}

/** The actions each level lets an app take on content. */
const ACTIONS_AT = {
  read: ["read"],
  draft: ["read", "create", "update"],
} as const satisfies Record<AiAppLevel, readonly string[]>;

/** The highest level the site's setting lets an app have, or null at Off. */
const HIGHEST_AT: Readonly<Record<AIAccessLevel, AiAppLevel | null>> = {
  off: null,
  "read-only": "read",
  drafts: "draft",
  full: "draft",
};

/**
 * How long a read may take before the pass is asked about once more ahead of its
 * answer. A quicker one is answered as it was let in.
 */
const SLOW_READ_MS = 2_000;

/** The site serves the app nothing for now, saying no more than that. */
export function notForNow(reason: string): NextlyError {
  return NextlyError.serviceUnavailable({ logContext: { reason } });
}

/** The lower of what the person allowed and what the site allows now. */
function levelNow(allowed: AiAppLevel, site: AIAccessLevel): AiAppLevel {
  const highest = HIGHEST_AT[site];
  if (highest === null) throw notForNow("ai-access-off");
  return allowed === "draft" && highest === "draft" ? "draft" : "read";
}

/** The refusal of a change where an app may only read. */
function readsAlone(): NextlyError {
  return NextlyError.forbidden({
    logContext: { reason: "ai-app-may-only-read" },
  });
}

/**
 * Those of `grants` an app may use at `level`: on content, in the collections
 * and Singles the person allowed.
 */
function heldGrants(
  grants: readonly GrantedPermission[],
  { collections }: CheckedAiAppPass["ceiling"],
  level: AiAppLevel
): GrantedPermission[] {
  const actions: readonly string[] = ACTIONS_AT[level];
  const only = collections && new Set(collections);
  return grants.filter(
    ({ action, resource }) =>
      actions.includes(action) &&
      !isSystemResource(resource) &&
      (only === undefined || only.has(resource))
  );
}

/**
 * Every permission `userId` holds now, read from `database` and nowhere else: a
 * failed read throws. For a super-admin, every one the site lists but those on
 * collections closed to them, whose marks are read again too: the gates ask the
 * mark of whoever holds a super-admin's authority, which a pass never does.
 */
async function grantsNow(
  userId: string,
  database: unknown
): Promise<GrantedPermission[]> {
  if (!(await isSuperAdminOrThrow(userId, database))) {
    return listEffectiveGrants(userId, database);
  }
  // However lately they were read: another server may have closed one since.
  await refreshStoredClosedMarks({ now: Number.POSITIVE_INFINITY });
  return (await listEveryGrant(database)).filter(
    ({ resource }) => !isClosedToSuperAdmin(resource)
  );
}

/** The request being served: its agent, and whether that is at work. */
interface Served {
  readonly agent: AiAppAgent;
  readonly working: boolean;
}

/** Which request an agent belongs to, so one used in another does nothing. */
const servedRequest = sharedAcrossCopies(
  "nextly.aiAppRequest",
  () => new AsyncLocalStorage<Served>()
);

/** The agents whose request has ended, so one kept past it does nothing. */
const finished = sharedAcrossCopies(
  "nextly.aiAppsFinished",
  () => new WeakSet<AiAppAgent>()
);

/** Say that `agent`'s request has ended: it begins nothing more. */
export function finishAiApp(agent: AiAppAgent): void {
  finished.add(agent);
}

/** The refusal of what an agent is asked where it may not act. */
function notHere(): NextlyError {
  return NextlyError.forbidden({
    logContext: { reason: "ai-app-agent-outside-its-request" },
  });
}

/** Serve a request with `agent`, which acts only inside it. */
export function servingAiApp<T>(agent: AiAppAgent, serve: () => T): T {
  return servedRequest.run({ agent, working: false }, serve);
}

/** The agent of one request that came with `pass`. */
export function aiAppAgent(
  pass: CheckedAiAppPass,
  deps: AiAppAgentDeps
): AiAppAgent {
  /** Refuses a change the pass may not make now, though it may have before. */
  async function mayStillChange(): Promise<void> {
    const now = await deps.ask();
    if (levelNow(now.ceiling.level, await deps.level()) === "read") {
      throw readsAlone();
    }
  }

  /** The person as they are held now, everything read again. */
  async function held(): Promise<HeldPerson> {
    const now = await deps.ask();
    const { userId, ceiling } = now;
    const database = deps.database();
    const [site, account, roles, grants] = await Promise.all([
      deps.level(),
      deps.account(userId),
      listRoleSlugsForUserOrRefuse(userId, database),
      grantsNow(userId, database),
    ]);
    if (account === null) {
      throw NextlyError.authRequired({
        logContext: { reason: "ai-app-pass-without-account" },
      });
    }
    const level = levelNow(ceiling.level, site);
    const actor: RequestActor = {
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
        { actor, mayStillChange },
        heldGrants(grants, ceiling, level),
        roles
      ),
      level,
    });
  }

  /** One piece of work, from asking the pass to its answer. */
  async function piece<T>(
    work: (as: HeldPerson) => Promise<T>,
    { changes }: AiAppWork
  ): Promise<T> {
    // Asked as it begins: the request may have ended while this waited its turn.
    if (finished.has(agent)) throw notHere();
    const as = await held();
    if (changes && as.level === "read") throw readsAlone();
    const began = performance.now();
    // Whoever acts is pinned as well as handed over, so a call the work makes
    // that names the person alone is held all the same.
    const answer = await servedRequest.run({ agent, working: true }, () =>
      runWithCallerScope(as.authenticatedScope, () => work(as), as.user.id)
    );
    // What a change did is told whatever has become of the pass since.
    if (!changes && performance.now() - began > SLOW_READ_MS) await deps.ask();
    return answer;
  }

  /** The end of the piece before, however it ended. */
  let before: Promise<unknown> = Promise.resolve();

  const agent: AiAppAgent = Object.freeze({
    pass,
    async asPerson<T>(
      work: (as: HeldPerson) => Promise<T>,
      kind: AiAppWork
    ): Promise<T> {
      const served = servedRequest.getStore();
      // Work inside work would wait for itself.
      if (served?.agent !== agent || served.working) throw notHere();
      const mine = before.then(() =>
        // A memo of its own, so a rule asked for the piece before is asked again.
        runWithFreshAccessMemo(() => piece(work, kind))
      );
      before = mine.catch(() => undefined);
      return mine;
    },
  });
  return agent;
}
