/**
 * Who an admitted caller runs as through the command door, on the running
 * site, and the operation list the door runs.
 *
 * - A CLI sign-in is its person: held to that person's permissions.
 * - An agent pass is its person too, held to the same permissions (the AI
 *   access level caps it apart from this, in the door's approval rules).
 * - An API key acts for its maker, held to the key's own grants and never
 *   its maker's: its scope is the one API key authentication made, and the
 *   Direct API is handed it as `actor`, as REST does. A key an admin marked
 *   as an agent's is an agent's key: the policy's `agent-key` caller, and
 *   its runs are recorded as an agent's.
 *
 * Whether a caller holds a permission is asked of the site's one access
 * decision, through `readAccessCaller` and `holdsPermissionAnswer`, the
 * question a held permission is asked everywhere else on a request. Kept
 * apart from the route, and loaded only once a call is admitted, because
 * the Direct API and the operation list reach most of the service graph.
 *
 * @module api/command-door/site-actor
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  callerMayPerform,
  holdsPermissionAnswer,
} from "../../auth/access/route-gate-adapters";
import {
  apiKeyScopeFrom,
  scopeHoldsSuperAdmin,
  type AuthenticatedScope,
} from "../../auth/authenticated-scope";
import { agentNameOf } from "../../auth/cli-credentials/purposes";
import {
  getRBACService,
  readAccessCaller,
} from "../../auth/entity-read-access";
import { buildUserContext } from "../../auth/user-context";
import { getService } from "../../di/service-access";
import { Nextly } from "../../direct-api/nextly";
import {
  AGENT_KEY_AGENT,
  apiKeyCallerKind,
} from "../../domains/agent-access/caller/agent-key";
import type { UserContext } from "../../domains/collections/services/collection-types";
import type { CommandDoorCredentialKind } from "../../domains/command-door/door-level";
import { NextlyError } from "../../errors/nextly-error";
import { CORE_OPERATIONS } from "../../operations/core";
import type {
  EntityPermissionAction,
  RunPerson,
} from "../../operations/definition";
import {
  assembleOperationList,
  type OperationList,
} from "../../operations/list";
import {
  siteActivityLogFor,
  type OperationRunCredential,
} from "../../operations/run/activity";
import type { RunCaller, SiteHandles } from "../../operations/run/request";
import type { PluginDefinition } from "../../plugins/plugin-context";
import { pluginOperationSources } from "../../plugins/plugin-operations";
import {
  isSuperAdminOrRefuse,
  listRoleSlugsForUser,
} from "../../services/lib/permissions";
import { findSlugOwner } from "../../services/lib/resource-slug-guard";

import { claimsOfAccount } from "./account-claims";
import { apiKeysForRun } from "./api-keys-for-run";
import type { CommandDoorCaller } from "./authenticate";
import type { CommandDoorActor } from "./run";

/** A caller as the door acts for them: who, and with what. */
interface Acting {
  readonly kind: CommandDoorCredentialKind;
  readonly userId: string;
  /** The API key's own scope; absent for a CLI credential. */
  readonly scope?: AuthenticatedScope;
  readonly roles?: readonly string[];
  readonly credential: OperationRunCredential;
}

/** Who `caller` acts as and with which credential. */
function actingOf(caller: CommandDoorCaller): Acting {
  if (caller.kind === "api-key") {
    const { key } = caller;
    const kind = apiKeyCallerKind(key.forAgent);
    return {
      kind,
      userId: key.userId,
      // The scope API key authentication made the key's own, as REST
      // builds it, super-admin authority included only where it was found.
      scope: apiKeyScopeFrom(key),
      roles: key.roles,
      credential: {
        kind,
        id: key.apiKeyId,
        // An agent's key names no agent and has no session: its runs are
        // an agent's, acting for the key.
        ...(kind === "agent-key" ? { agent: AGENT_KEY_AGENT } : {}),
      },
    };
  }
  const { credential } = caller;
  if (credential.purpose === "agent-pass") {
    return {
      kind: "agent-pass",
      userId: credential.userId,
      credential: {
        kind: "agent-pass",
        id: credential.credentialId,
        // The pass is the agent's session: every call it makes shares it.
        agent: {
          name: agentNameOf(credential.agentName),
          sessionId: credential.credentialId,
        },
      },
    };
  }
  if (credential.purpose === "cli-sign-in") {
    return {
      kind: "cli-sign-in",
      userId: credential.userId,
      credential: { kind: "cli-sign-in", id: credential.credentialId },
    };
  }
  // The command door's verifier accepts no other purpose; one that reached
  // here would be a credential made for another door.
  throw NextlyError.authRequired({
    logContext: { reason: "command-door-foreign-purpose" },
  });
}

/**
 * The person `userId` is: their account's name and email, and how a refusal
 * names them: their name, or their email where the account has none, or their
 * id where it has neither.
 */
async function personOf(
  adapter: Pick<DrizzleAdapter, "select">,
  userId: string
): Promise<{ person: RunPerson; account: { name?: string; email?: string } }> {
  const [row] = await adapter.select<{ name: unknown; email: unknown }>(
    "users",
    {
      columns: ["name", "email"],
      where: { and: [{ column: "id", op: "=", value: userId }] },
      limit: 1,
    }
  );
  const name = typeof row?.name === "string" ? row.name : undefined;
  const email = typeof row?.email === "string" ? row.email : undefined;
  const called = [name, email].find(each => (each ?? "").trim() !== "");
  return {
    person: { id: userId, name: called ?? userId },
    account: { name, email },
  };
}

/**
 * The user a rule in the site's code is asked about, as the REST API makes the
 * same caller: a person by their account, the site's own user fields and the
 * roles they hold now; a key by the roles it was resolved with, which for a
 * read-only and a full-access key are its maker's, and never by its maker's
 * name, email or fields. Refuses where a person's can't be told.
 */
async function userOf(
  { userId, scope, roles }: Acting,
  account: { name?: string; email?: string }
): Promise<UserContext> {
  const isPerson = scope === undefined;
  const held = isPerson ? await listRoleSlugsForUser(userId) : (roles ?? []);
  return buildUserContext({
    id: userId,
    ...(isPerson ? { ...account, claims: await claimsOfAccount(userId) } : {}),
    // None at all, as a request that carries no role has it.
    roles: held.length > 0 ? [...held] : undefined,
  });
}

/**
 * Whether the user `acting` names holds a stored permission, asked of the
 * site's one access decision: a key on its own scope, a person by their roles.
 */
function holdsAs(
  acting: Pick<Acting, "userId" | "roles" | "scope">
): (permission: string) => Promise<boolean> {
  const reader = readAccessCaller({
    user: {
      id: acting.userId,
      ...(acting.roles === undefined ? {} : { roles: [...acting.roles] }),
    },
    ...(acting.scope === undefined ? {} : { authenticatedScope: acting.scope }),
  });
  return permission =>
    holdsPermissionAnswer(permission, reader, getRBACService());
}

/**
 * Whether the person `userId` holds a stored permission now: the question a
 * run of their command-line sign-in or agent pass asks (`holds` on its
 * caller), for a page that must ask it before the run, such as the approval
 * page before an approval.
 *
 * @experimental
 */
export function personHolds(
  userId: string
): (permission: string) => Promise<boolean> {
  return holdsAs({ userId });
}

/**
 * Whether the user `acting` names may take an action on a collection or Single,
 * by its slug: its own gate's answer for a person and a key alike, a key on its
 * own scope. The mark that closes a collection to super-admins and the entity's
 * code rules are asked, so a caller the entity refuses is refused here. A read
 * rule that answers with a filter is a yes, for the handle applies it to every
 * read; a write's is a no, as it names no entry here.
 */
function mayPerformAs(
  acting: Pick<Acting, "userId" | "roles" | "scope">
): (action: EntityPermissionAction, slug: string) => Promise<boolean> {
  return (action, slug) =>
    callerMayPerform(acting.scope, action, slug, {
      id: acting.userId,
      ...(acting.roles === undefined ? {} : { roles: acting.roles }),
    });
}

/**
 * Whether the person `userId` may take an action on a collection or Single
 * now: the question a run of their command-line sign-in or agent pass is asked
 * (`mayOnEntity` on its caller), for the approval page.
 *
 * @experimental
 */
export function personMayPerform(
  userId: string
): (action: EntityPermissionAction, slug: string) => Promise<boolean> {
  return mayPerformAs({ userId });
}

/** The Direct API asked as `user`, and for a key on the key's own scope. */
function siteAs(user: UserContext, scope?: AuthenticatedScope): Nextly {
  return new Nextly({ user, ...(scope === undefined ? {} : { actor: scope }) });
}

/**
 * The site's data for a caller whose user can't be told: `refusal` at the
 * first thing asked of it. An operation that reads none of the site's data
 * runs all the same, so one that mends the site is never refused with it.
 */
function siteRefusing(refusal: unknown): Nextly {
  return new Proxy(Object.create(null) as Nextly, {
    get(_blank, key) {
      // How the language itself looks a value over, `then` for an awaited one.
      if (typeof key !== "string" || key === "then") return undefined;
      throw refusal;
    },
  });
}

/** The run path's caller for `acting`, asked of the site's access decision. */
function runCallerOf(
  adapter: Pick<DrizzleAdapter, "getDrizzle" | "selectOne">,
  acting: Acting,
  person: RunPerson
): RunCaller {
  const mayPerform = mayPerformAs(acting);
  return {
    kind: "person",
    person,
    holds: holdsAs(acting),
    // A key holds super-admin authority only where authentication found
    // it; a person, by their roles.
    isSuperAdmin: () =>
      acting.scope === undefined
        ? isSuperAdminOrRefuse(acting.userId, adapter.getDrizzle())
        : Promise.resolve(scopeHoldsSuperAdmin(acting.scope)),
    // The permission first: someone without it is answered before the name is
    // looked up, so neither the answer nor its time tells which names exist.
    mayOnEntity: async (action, { kind, slug }) => {
      if (!(await mayPerform(action, slug))) {
        return { kind: "lacks-permission" };
      }
      // A started site holds every collection and Single it serves in its database.
      const found = (await findSlugOwner(adapter, slug))?.resourceType ?? null;
      return found === kind ? { kind: "may" } : { kind: "not-found", found };
    },
  };
}

/**
 * The door's handle to the site's data, as `nextlyOf` makes it: the Direct API
 * checked as the caller. The run path gives this door no other access:
 * maintenance and project work run only elsewhere.
 */
function siteFor(nextlyOf: () => Nextly): SiteHandles {
  return Object.freeze<SiteHandles>({
    forAccess(access) {
      if (access.kind !== "person") {
        throw NextlyError.forbidden({
          logContext: { reason: "command-door-access", access: access.kind },
        });
      }
      return { nextly: nextlyOf() };
    },
  });
}

/**
 * Who callers run as on the site whose database is `adapter`. `approval`,
 * given only for the server's run of an approved request, is named on each
 * run's Activity row beside the credential.
 *
 * @experimental
 */
export function siteActorFor(
  adapter: Pick<DrizzleAdapter, "select" | "selectOne" | "getDrizzle">
): (
  caller: CommandDoorCaller,
  approval?: OperationRunCredential["approval"]
) => Promise<CommandDoorActor> {
  return async (caller, approval) => {
    const acting = actingOf(caller);
    const { person: maker, account } = await personOf(adapter, acting.userId);
    // Told once, so every read of the call is judged as one caller; where it
    // can't be told, only what reads the site's data is refused.
    const nextlyOf = await userOf(acting, account).then(
      user => () => siteAs(user, acting.scope),
      (refusal: unknown) => () => siteRefusing(refusal)
    );
    // A key's refusal names the key, which holds its own grants, not its
    // maker, who may hold more.
    const person =
      acting.scope !== undefined
        ? { id: maker.id, name: `${maker.name}'s API key` }
        : maker;
    return {
      credential: acting.kind,
      caller: runCallerOf(adapter, acting, person),
      site: siteFor(nextlyOf),
      activity: siteActivityLogFor(
        approval === undefined
          ? acting.credential
          : { ...acting.credential, approval }
      ),
      // The person's keys, for an operation that hands a key over; none for a key's call.
      apiKeys: apiKeysForRun(acting.userId, { ...acting.credential, approval }),
    };
  };
}

/** What the list reads of the configuration a site started with: its plugins. */
interface SitePlugins {
  readonly plugins?: readonly PluginDefinition[];
}

/** Each started site's list, by the configuration it started with. */
const assembled = new WeakMap<SitePlugins, Promise<OperationList>>();

/**
 * The site's operation list: core's operations, then those of each plugin the site started with
 * and has not turned off, from their declarations. Assembled once for each configuration the site
 * starts with, so a plugin turned off or removed leaves the list at the next start, and a list
 * that failed to assemble is assembled again on the next call.
 *
 * @param config - The configuration the running site started with, unless given.
 * @experimental
 */
export function siteOperationList(
  config: SitePlugins = getService("config")
): Promise<OperationList> {
  const known = assembled.get(config);
  if (known !== undefined) return known;
  const list = assembleOperationList({
    core: CORE_OPERATIONS,
    plugins: pluginOperationSources(config.plugins ?? []),
  }).catch((error: unknown) => {
    assembled.delete(config);
    throw error;
  });
  assembled.set(config, list);
  return list;
}
