/**
 * Running a step as the person who started its run.
 *
 * A run kind that declares `runAs` has every step act as its starter: the
 * person, or the API key they started it on. The run keeps only who that is,
 * never their authority: the person by id (the row's `started_by`) and the
 * key by its id, kept on the run's input under a key core keeps for itself
 * ({@link RUN_AS_INPUT_KEY}), so the record needs no column of its own. No
 * caller is kept and no key: a caller kept would carry the authority it had
 * when the run started, and the run would go on with it after it was taken
 * away.
 *
 * The run says so either way: a run started by a person without a key keeps
 * that there was none. So a run that says nothing, one started before its
 * kind declared `runAs`, whose starter nobody judged and whose key nobody
 * kept, is never taken for a person's own: it stops before its next step.
 *
 * Before every step the caller is rebuilt from those two ids as
 * authentication would judge them NOW, and the step runs only while they
 * still stand ({@link runAsResolver}):
 *
 * - the person's account exists and is active, read from their row each
 *   time, never from a cache;
 * - a key is active (not revoked, not expired, its creator active), was made
 *   by that person, and acts with its own grants and roles, never its
 *   creator's wider ones, and never with super-admin authority, which only
 *   authentication grants a request;
 * - a key an admin marked as an agent's has an end: one that never expires
 *   never stands;
 * - the caller still holds every permission the kind names, asked of the one
 *   access decision as a route asks it.
 *
 * A caller who no longer stands fails the run before the step, with
 * {@link RUN_STARTER_NO_LONGER_STANDS}; the step does no work.
 *
 * @module domains/data/runs/run-as
 */

import { withLookupsThatFail } from "../../../auth/access/lookup-failures";
import { holdsPermissionAnswer } from "../../../auth/access/route-gate-adapters";
import { apiKeyScopeFrom, scopeKeyId } from "../../../auth/authenticated-scope";
import { getRBACService } from "../../../auth/code-access";
import { readAccessCaller } from "../../../auth/entity-read-access";
import {
  actorFromAuthContext,
  type RequestActor,
} from "../../../auth/request-actor";
import { buildUserContext } from "../../../auth/user-context";
import { getService } from "../../../di/service-access";
import { NextlyError } from "../../../errors";
import type { ReadCaller } from "../../../services/dashboard/readable-resources";
import {
  resolveRunAs,
  type RunAsResult,
} from "../../../shared/lib/resolve-run-as";
import type {
  ApiKeyService,
  ApiKeyStanding,
} from "../../auth/services/api-key-service";
import type { RBACAccessControlService } from "../../auth/services/rbac-access-control-service";
import {
  databaseRunAs,
  executorOf,
  type UsersReadDb,
} from "../../jobs/job-run-as";
import type { MetaService } from "../../meta/services/meta-service";

import type { RunAsCaller, RunAsNeeds, RunJson } from "./run-kinds";

/**
 * Where a run that acts as its starter keeps the id of the API key it was
 * started on, or that it was started on none: a key of its input that core
 * sets and reads, refused in any input a caller hands in, and left out of the
 * input a step or a plugin is shown.
 */
export const RUN_AS_INPUT_KEY = "nextly:runAs";

/**
 * @experimental The code a run fails with when the person who started it, or
 * the key they started it on, no longer stands at its next step. It begins
 * the run's `error`.
 */
export const RUN_STARTER_NO_LONGER_STANDS = "RUN_STARTER_NO_LONGER_STANDS";

/** The run's `error` when its starter no longer stands: the code, and no detail. */
export const STARTER_FELL_ERROR = `${RUN_STARTER_NO_LONGER_STANDS}: The person who started this run, or the API key they started it on, can no longer run it, or it can no longer be held to them, so it stopped before its next step.`;

/** Why a starter no longer stands, for the server's log; the run says none of it. */
export type RunAsRefusal =
  | "account-gone"
  | "account-inactive"
  | "key-revoked"
  | "key-expired"
  | "key-not-starters"
  | "agent-key-never-expires"
  | "ai-access-off"
  | "missing-permission";

/** A starter who stands. */
export interface StandingStarter {
  caller: RunAsCaller;
  /**
   * Who what the step does is recorded under, as a request of theirs is: the
   * person, or the key itself, with the agent behind it for a key an admin
   * marked as an agent's.
   */
  actor: RequestActor;
}

export type RunAsAnswer =
  | ({ stands: true } & StandingStarter)
  | { stands: false; cause: RunAsRefusal };

/** Rebuilds a run's starter and judges whether they still stand. */
export interface RunAsResolver {
  resolve(
    starter: { startedBy: string; keyId: string | null },
    needs: RunAsNeeds
  ): Promise<RunAsAnswer>;
}

/** What judging a starter reads. Injected, so the rule is testable alone. */
export interface RunAsReads {
  /** The person as a job's run-as person is resolved: their row read now, and their roles. */
  person(userId: string): Promise<RunAsResult>;
  /** The key's standing now, by its id, as authentication would judge it. */
  keyStanding(keyId: string): Promise<ApiKeyStanding>;
  /** Whether `caller` holds `permission`, spelled as stored. */
  holds(caller: RunAsCaller, permission: string): Promise<boolean>;
}

/** A key's refusal by authentication, as a starter's is recorded. */
const KEY_REFUSAL: Readonly<
  Record<Exclude<ApiKeyStanding["verdict"], "active">, RunAsRefusal>
> = {
  revoked: "key-revoked",
  // A key whose row is gone stands no more than a revoked one.
  unknown: "key-revoked",
  expired: "key-expired",
  "creator-inactive": "account-inactive",
  "ai-access-off": "ai-access-off",
};

/** The rule, over the reads it is handed. */
export function runAsResolver(reads: RunAsReads): RunAsResolver {
  return {
    async resolve(starter, needs) {
      const standing = await standingStarter(reads, starter);
      if ("cause" in standing) return { stands: false, cause: standing.cause };
      for (const permission of needs.permissions) {
        if (!(await reads.holds(standing.caller, permission))) {
          return { stands: false, cause: "missing-permission" };
        }
      }
      return { stands: true, ...standing };
    },
  };
}

/**
 * The starter rebuilt as they stand now, or why they don't: the person first
 * (a deactivated person's key is refused as theirs), then their key.
 */
async function standingStarter(
  reads: RunAsReads,
  starter: { startedBy: string; keyId: string | null }
): Promise<StandingStarter | { cause: RunAsRefusal }> {
  const person = await reads.person(starter.startedBy);
  if (!person.ok) {
    return {
      cause:
        person.reason === "JOB_IDENTITY_DISABLED"
          ? "account-inactive"
          : "account-gone",
    };
  }
  // A person with no user context resolves only for no id at all, which a
  // starter never is; refused rather than run as nobody.
  if (person.user === null) return { cause: "account-gone" };
  if (starter.keyId === null) {
    return {
      caller: { user: person.user },
      actor: { type: "user", id: starter.startedBy },
    };
  }

  const key = await reads.keyStanding(starter.keyId);
  if (key.verdict !== "active") return { cause: KEY_REFUSAL[key.verdict] };
  if (key.userId !== starter.startedBy) return { cause: "key-not-starters" };
  if (key.forAgent && key.expiresAt === null) {
    return { cause: "agent-key-never-expires" };
  }
  return {
    caller: {
      // The person as the key's requests are judged: the key's own roles.
      user: buildUserContext({
        id: person.user.id,
        name: person.user.name,
        email: person.user.email,
        roles: [...key.roles],
      }),
      // The key's own scope, as authentication resolves it today, and never
      // its creator's super-admin authority, which only authentication of a
      // request can grant.
      authenticatedScope: apiKeyScopeFrom({
        grants: key.grants,
        roles: key.roles,
        apiKeyId: starter.keyId,
        userId: starter.startedBy,
      }),
      apiKeyId: starter.keyId,
    },
    actor: actorFromAuthContext({
      userId: starter.startedBy,
      permissions: key.grants.map(grant => grant.slug),
      roles: [...key.roles],
      authMethod: "api-key",
      apiKeyId: starter.keyId,
      apiKeyForAgent: key.forAgent,
    }),
  };
}

/**
 * The services of the installation a run belongs to that judge its starter and
 * the key they started it on. Each is named, so an installation that hands in
 * its own leaves none to the process.
 */
export interface RunAsSite {
  /** Looks up the key a run was started on. */
  keys: Pick<ApiKeyService, "keyStandingById">;
  /** Where the AI access setting is kept. */
  meta: Pick<MetaService, "getEntry">;
  /** The access rules the installation's collections and Singles declare. */
  rules: Pick<RBACAccessControlService, "getRegisteredTarget">;
}

/**
 * The reads the site itself answers: the users table and the person's roles
 * on `db` (the jobs runner's run-as reads), the key service's lookup by id,
 * and the one access decision for a permission, which reads the person's
 * roles and permissions on `db` too. An installation hands in its own
 * services, so its runs are judged by its own keys, AI access, grants and
 * rules, also while another installation is the one registered in the process;
 * left out, as the command line leaves them, they are the process's. A lookup
 * that fails throws rather than reading as something not held.
 */
export function liveRunAsReads(db: UsersReadDb, site?: RunAsSite): RunAsReads {
  const people = databaseRunAs(db);
  return {
    person: userId => resolveRunAs(people, userId),
    keyStanding: keyId =>
      // A key's grants rest on its maker's roles: roles that can't be read
      // leave the key unjudged, not a key that holds less.
      withLookupsThatFail(() =>
        site === undefined
          ? getService("apiKeyService").keyStandingById(keyId)
          : site.keys.keyStandingById(keyId, { meta: site.meta })
      ),
    holds: (caller, permission) =>
      withLookupsThatFail(() =>
        holdsPermissionAnswer(
          permission,
          readAccessCaller(caller),
          site === undefined ? getRBACService() : site.rules,
          // Asked for on each check: a schema change replaces the handle.
          executorOf(db)
        )
      ),
  };
}

/**
 * Who a run is started as, from the caller a plugin route or a core door
 * hands: the person's id, and the key's id where the caller came on a key.
 * A key's scope that names no key (one assembled by hand) can't be judged
 * again at each step, so it is refused rather than run as its person.
 */
export function starterOf(caller: ReadCaller): {
  startedBy: string;
  keyId: string | null;
} {
  const startedBy = typeof caller.user?.id === "string" ? caller.user.id : "";
  if (startedBy === "") {
    throw NextlyError.invalidInput({
      message: "A run that runs as its starter is started with a person.",
    });
  }
  const scope = caller.authenticatedScope;
  if (scope === undefined) return { startedBy, keyId: null };
  const keyId = scopeKeyId(scope);
  if (keyId === undefined) {
    throw NextlyError.invalidInput({
      message:
        "A run that runs as its starter can't be started on an API key scope that names no key.",
    });
  }
  return { startedBy, keyId };
}

/** What a run keeps of the starter its steps act as: their key's id, or that they used none. */
interface KeptStarter {
  readonly keyId: string | null;
}

/**
 * The input a run is recorded with: the caller's own, with what core keeps of
 * the starter its steps act as, or as it is for a run that acts as nobody.
 * Input that already carries core's key is refused, so no caller can name a
 * key the run would act with.
 */
export function storedInput(
  input: RunJson,
  actsAs: KeptStarter | null
): RunJson {
  if (Object.hasOwn(input, RUN_AS_INPUT_KEY)) {
    throw NextlyError.invalidInput({
      message: `A data run's input may not carry "${RUN_AS_INPUT_KEY}": core keeps it.`,
    });
  }
  return actsAs === null
    ? input
    : { ...input, [RUN_AS_INPUT_KEY]: { keyId: actsAs.keyId } };
}

/**
 * What a run's input keeps of the starter its steps act as, or `null` where
 * it keeps none that can be read: such a run acts as nobody, and its starter
 * is never taken for a person who used no key.
 */
export function storedStarter(input: RunJson | null): KeptStarter | null {
  const kept = input?.[RUN_AS_INPUT_KEY];
  if (typeof kept !== "object" || kept === null || Array.isArray(kept)) {
    return null;
  }
  const keyId = (kept as { keyId?: unknown }).keyId;
  if (keyId === null) return { keyId };
  return typeof keyId === "string" && keyId !== "" ? { keyId } : null;
}

/** Whether a run's input keeps a starter for its steps to act as, readable or not. */
export function keepsStarter(input: RunJson | null): boolean {
  return input !== null && Object.hasOwn(input, RUN_AS_INPUT_KEY);
}

/** A run's input as a step or a plugin is shown it: without core's key. */
export function inputWithoutRunAs(input: RunJson): RunJson {
  if (!Object.hasOwn(input, RUN_AS_INPUT_KEY)) return input;
  const { [RUN_AS_INPUT_KEY]: _kept, ...own } = input;
  return own;
}
