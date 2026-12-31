/**
 * Holding a run to the person who started it, and running a step as them.
 *
 * Every run a person started keeps who they are (the row's `started_by`) and
 * the credential they started it with, by its id, with the rights the run
 * goes on needing (`run-credential`). Before the first step of every pass
 * both are judged as authentication would judge them NOW, and the pass takes
 * steps only while they still stand ({@link runAsResolver}):
 *
 * - the person's account exists and is active, read from their row each
 *   time, never from a cache;
 * - the credential still stands: an admin session's epoch is still its
 *   person's; a command-line sign-in, an agent pass or an AI app's pass is
 *   neither revoked nor ended, by the rule its door asks; an API key is
 *   active, and was made by that person;
 * - an agent's credential stands only while AI access is on, and an agent's
 *   key only where it has an end;
 * - they still hold every permission the run needs, asked of the one access
 *   decision as a route asks it: a key by its own grants.
 *
 * A run kind that declares `runAs` has every step act as its starter too: the
 * caller is rebuilt from what the run keeps, and judged again before each
 * step. No caller is kept and no key: a caller kept would carry the authority
 * it had when the run started, and the run would go on with it after it was
 * taken away. A key acts with its own grants and roles, never its creator's
 * wider ones, and never with super-admin authority, which only
 * authentication grants a request.
 *
 * Anyone who no longer stands fails the run before the step, with
 * `RUN_STARTER_NO_LONGER_STANDS` (`starter-fell`); the step does no work. A check that
 * can't be made (a read that fails, an epoch that can't be read) is neither
 * answer: it throws, no step is taken, and the pass is tried again later
 * (`run-steps`).
 *
 * @module domains/data/runs/run-as
 */

import { withLookupsThatFail } from "../../../auth/access/lookup-failures";
import { holdsPermissionAnswer } from "../../../auth/access/route-gate-adapters";
import { credentialOfCaller } from "../../../auth/authenticated-caller";
import { apiKeyScopeFrom, scopeKeyId } from "../../../auth/authenticated-scope";
import type { CliCredentialPurpose } from "../../../auth/cli-credentials/purposes";
import type {
  CliCredentialRefusal,
  CredentialStandingStore,
} from "../../../auth/cli-credentials/service";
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

import type { RunCredential, RunStarter } from "./run-credential";
import type { RunAsCaller, RunAsNeeds } from "./run-kinds";

/**
 * Why a starter no longer stands, for the site's log and its Activity log;
 * the run itself says none of it.
 */
export type RunAsRefusal =
  | "account-gone"
  | "account-inactive"
  | "session-ended"
  | "credential-revoked"
  | "credential-ended"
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
  /**
   * Throws where it can't be told, which is no answer. `samePass` says this
   * pass has judged them already: a command-line credential, whose rows say
   * nothing a step acts with, is then not read again.
   */
  resolve(
    starter: RunStarter,
    needs: Pick<RunAsNeeds, "permissions">,
    options?: { samePass?: boolean }
  ): Promise<RunAsAnswer>;
}

/** A person as a run's start is judged by them: with their session epoch, null where it can't be read. */
export type RunAsPerson =
  | (Extract<RunAsResult, { ok: true }> & {
      readonly sessionEpoch: number | null;
    })
  | Extract<RunAsResult, { ok: false }>;

/** A credential the command line, an agent or an AI app holds, by its id. */
interface StoredCredential {
  readonly kind: CliCredentialPurpose;
  readonly id: string;
}

/** What judging a starter reads. Injected, so the rule is testable alone. */
export interface RunAsReads {
  /** The person as a job's run-as person is resolved: their row read now, and their roles. */
  person(userId: string): Promise<RunAsPerson>;
  /** The key's standing now, by its id, as authentication would judge it. */
  keyStanding(keyId: string): Promise<ApiKeyStanding>;
  /** Why a command-line sign-in or a pass of `userId` no longer stands, or null while it does. */
  credentialRefusal(
    credential: StoredCredential,
    userId: string
  ): Promise<CliCredentialRefusal | null>;
  /** Whether AI access is off now, set so or held there by the AI lock: no agent runs then. */
  aiAccessOff(): Promise<boolean>;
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

/** A sign-in's or a pass's refusal by its door, as a starter's is recorded. */
const CREDENTIAL_REFUSAL: Readonly<Record<CliCredentialRefusal, RunAsRefusal>> =
  {
    revoked: "credential-revoked",
    reused: "credential-revoked",
    expired: "credential-ended",
    // Gone, or no longer the credential the run was started with.
    invalid: "credential-ended",
    "wrong-door": "credential-ended",
    // Its person's sessions were ended, or a role they consented with is lost.
    account: "session-ended",
  };

/** The rule, over the reads it is handed. */
export function runAsResolver(reads: RunAsReads): RunAsResolver {
  return {
    async resolve(starter, needs, options) {
      const standing = await standingStarter(
        reads,
        starter,
        options?.samePass === true
      );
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
 * (a deactivated person's key is refused as theirs), then what they started
 * the run with.
 */
async function standingStarter(
  reads: RunAsReads,
  starter: RunStarter,
  samePass: boolean
): Promise<StandingStarter | { cause: RunAsRefusal }> {
  const { startedBy, credential } = starter;
  const person = await reads.person(startedBy);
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
  if (credential.kind === "api-key") {
    return standingKey(reads, startedBy, person.user, credential.id);
  }
  const cause =
    credential.kind === "session"
      ? sessionRefusal(person.sessionEpoch, credential.sessionEpoch)
      : credential.kind === "local-owner" || samePass
        ? null
        : await storedCredentialRefusal(
            reads,
            { kind: credential.kind, id: credential.id },
            startedBy
          );
  return cause === null
    ? {
        caller: { user: person.user },
        actor: { type: "user", id: startedBy },
      }
    : { cause };
}

/**
 * Why the admin session a run was started on no longer stands: its person's
 * sessions were ended since, which moves their epoch. Compared as numbers, so
 * no clock and no column's precision has a part in it.
 */
function sessionRefusal(
  current: number | null,
  startedAt: number
): RunAsRefusal | null {
  if (current === null) {
    // No answer either way: thrown, so no step runs and no run is ended.
    throw NextlyError.internal({
      logContext: { reason: "run-starter-epoch-unreadable" },
    });
  }
  return current === startedAt ? null : "session-ended";
}

/** Why a command-line sign-in or a pass a run was started with no longer stands. */
async function storedCredentialRefusal(
  reads: RunAsReads,
  credential: StoredCredential,
  startedBy: string
): Promise<RunAsRefusal | null> {
  const refusal = await reads.credentialRefusal(credential, startedBy);
  if (refusal !== null) return CREDENTIAL_REFUSAL[refusal];
  // Its person's own sign-in is theirs, whatever agents may do.
  return credential.kind !== "cli-sign-in" && (await reads.aiAccessOff())
    ? "ai-access-off"
    : null;
}

/** The starter on the API key `keyId`, as the key stands now, or why it doesn't. */
async function standingKey(
  reads: RunAsReads,
  startedBy: string,
  user: ReadCaller["user"],
  keyId: string
): Promise<StandingStarter | { cause: RunAsRefusal }> {
  const key = await reads.keyStanding(keyId);
  if (key.verdict !== "active") return { cause: KEY_REFUSAL[key.verdict] };
  if (key.userId !== startedBy) return { cause: "key-not-starters" };
  if (key.forAgent && key.expiresAt === null) {
    return { cause: "agent-key-never-expires" };
  }
  return {
    caller: {
      // The person as the key's requests are judged: the key's own roles.
      user: buildUserContext({
        id: startedBy,
        name: user.name,
        email: user.email,
        roles: [...key.roles],
      }),
      // The key's own scope, as authentication resolves it today, and never
      // its creator's super-admin authority, which only authentication of a
      // request can grant.
      authenticatedScope: apiKeyScopeFrom({
        grants: key.grants,
        roles: key.roles,
        apiKeyId: keyId,
        userId: startedBy,
      }),
      apiKeyId: keyId,
    },
    actor: actorFromAuthContext({
      userId: startedBy,
      permissions: key.grants.map(grant => grant.slug),
      roles: [...key.roles],
      authMethod: "api-key",
      apiKeyId: keyId,
      apiKeyForAgent: key.forAgent,
    }),
  };
}

/**
 * The services of the installation a run belongs to that judge its starter and
 * what they started it with. Each is named, so an installation that hands in
 * its own leaves none to the process.
 */
export interface RunAsSite {
  /** Looks up the key a run was started on. */
  keys: Pick<ApiKeyService, "keyStandingById">;
  /** Where the command line's, agents' and AI apps' credentials are kept. */
  credentials: CredentialStandingStore;
  /** Where the AI access setting is kept. */
  meta: Pick<MetaService, "getEntry">;
  /** The access rules the installation's collections and Singles declare. */
  rules: Pick<RBACAccessControlService, "getRegisteredTarget">;
}

/**
 * The reads the site itself answers: the users table and the person's roles
 * on `db` (the jobs runner's run-as reads), the key service's lookup by id,
 * the credential store's rows by the rule their door asks, the AI access
 * setting, and the one access decision for a permission, which reads the
 * person's roles and permissions on `db` too. An installation hands in its own
 * services, so its runs are judged by its own keys, credentials, AI access,
 * grants and rules, also while another installation is the one registered in
 * the process; left out, as the command line leaves them, they are the
 * process's. A lookup that fails throws rather than reading as something not
 * held.
 */
export function liveRunAsReads(db: UsersReadDb, site?: RunAsSite): RunAsReads {
  const people = databaseRunAs(db);
  return {
    person: async userId => {
      // The epoch from the very row the person is judged by, so asking for it
      // costs no read of its own.
      let sessionEpoch: number | null = null;
      const answer = await resolveRunAs(
        {
          ...people,
          findUser: async id => {
            const user = await people.findUser(id);
            sessionEpoch = user?.sessionEpoch ?? null;
            return user;
          },
        },
        userId
      );
      return answer.ok ? { ...answer, sessionEpoch } : answer;
    },
    keyStanding: keyId =>
      // A key's grants rest on its maker's roles: roles that can't be read
      // leave the key unjudged, not a key that holds less.
      withLookupsThatFail(() =>
        site === undefined
          ? getService("apiKeyService").keyStandingById(keyId)
          : site.keys.keyStandingById(keyId, { meta: site.meta })
      ),
    credentialRefusal: async (credential, userId) => {
      // Loaded where a run was started with one: most never are, and the
      // credential service brings the signing of tokens with it.
      const { credentialRefusal } = await import(
        "../../../auth/cli-credentials/service"
      );
      return credentialRefusal(
        site?.credentials ?? (await processCredentials()),
        { id: credential.id, purpose: credential.kind, userId },
        Date.now()
      );
    },
    aiAccessOff: async () => {
      const { agentKeyRefusalNow } = await import(
        "../../agent-access/caller/agent-key-access"
      );
      return (
        (await agentKeyRefusalNow(site?.meta ?? getService("metaService"))) !==
        null
      );
    },
    holds: (caller, permission) =>
      withLookupsThatFail(async () => {
        const rules = site === undefined ? getRBACService() : site.rules;
        // Asked without it, the decision refuses everybody: no answer about
        // this person, so it is none here.
        if (rules === undefined) {
          throw NextlyError.internal({
            logContext: { reason: "run-starter-access-unavailable" },
          });
        }
        return holdsPermissionAnswer(
          permission,
          readAccessCaller(caller),
          rules,
          // Asked for on each check: a schema change replaces the handle.
          executorOf(db)
        );
      }),
  };
}

/** The credential store of this process's site. */
async function processCredentials(): Promise<CredentialStandingStore> {
  const { cliCredentialStore } = await import(
    "../../../auth/cli-credentials/store"
  );
  return cliCredentialStore(getService("adapter"));
}

/**
 * Who a run is started by, and with what, from the caller a plugin route or
 * an operation's run hands: the person's id, and the key, the session or the
 * command-line credential they came with. A key's scope that names no key (one assembled by hand),
 * and a person authentication didn't make a caller of, can't be judged again
 * at each pass, so each is refused rather than run as somebody assumed.
 */
export function starterOf(caller: ReadCaller): RunStarter {
  const startedBy = typeof caller.user?.id === "string" ? caller.user.id : "";
  if (startedBy === "") {
    throw NextlyError.invalidInput({
      message: "A run started by somebody is started with a person.",
    });
  }
  const scope = caller.authenticatedScope;
  if (scope !== undefined) {
    const id = scopeKeyId(scope);
    if (id === undefined) {
      throw NextlyError.invalidInput({
        message:
          "A run can't be started on an API key scope that names no key.",
      });
    }
    return { startedBy, credential: { kind: "api-key", id } };
  }
  const credential = credentialOfCaller(caller);
  if (credential === undefined) {
    throw NextlyError.invalidInput({
      message:
        "A run is started by somebody signed in to ask for it, as their request's own caller says.",
      logContext: { reason: "run-starter-not-signed-in" },
    });
  }
  return { startedBy, credential };
}
