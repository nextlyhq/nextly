/**
 * `ctx.services.users`: the plugin view of the user service, each call checked
 * when the plugin says who it acts for, and by default.
 *
 * Every method takes {@link ServiceOpts} where it took a request context, or
 * last where it took none. With no options, or a request context naming
 * nobody, a call is a signed-out visitor's and is judged as one: refused, since
 * a visitor may read or change no account. As a person (`{ user }` or
 * `{ as: "user", user }`) it is judged as REST judges that person, by the
 * Direct API's own checks: `read-users`, `create-users`, `update-users` and
 * `delete-users`, except that a person's own account needs only to be named,
 * as REST's `/api/me` and change-password routes need only a session. The
 * plugin acting as itself asks with `{ as: "system" }`, and is trusted.
 * `authenticate` asks nothing of its caller, as REST's sign-in serves a
 * signed-out caller, so it is answered whoever the call names. It checks the
 * password only: a sign-in plugin owns lockout, account state and rate
 * limiting, which REST's sign-in route adds around the same check.
 *
 * The plugin view's own limits apply on top, whoever the call is made as: no
 * first account, no role reaching `super-admin`, and no change to such an
 * account (see `UserService.forPlugins`).
 *
 * @module plugins/plugin-users
 */

import {
  checkOwnAccountOr,
  checkWrite,
  type RouteGrant,
} from "../direct-api/namespaces/helpers";
import {
  SYSTEM_READ_POLICY,
  SYSTEM_WRITE_POLICY,
} from "../domains/auth/system-write-policy";
import type { RequestContext } from "../services/shared";
import type { UserService } from "../services/users/user-service";

import { USER_OPTIONS_AT } from "./service-options-at";
import { callerConfig, runAsCalled, type ServiceOpts } from "./service-opts";

/**
 * @deprecated Pass {@link ServiceOpts}. A `RequestContext` is still accepted
 * and read as `ServiceOpts`: its `user` is checked as that user, and one
 * naming nobody is a visitor's call, whatever else it carries: its
 * `overrideAccess` is not read, so trust is asked for with `{ as: "system" }`.
 */
export type LegacyUserCaller = RequestContext;

/** Who a user call is made as. */
export type PluginUserCaller = ServiceOpts | LegacyUserCaller;

type Arg<M extends keyof UserService, I extends number> = Parameters<
  UserService[M]
>[I];
type Result<M extends keyof UserService> = ReturnType<UserService[M]>;

/** @experimental `ctx.services.users`: the plugin view of the user service. */
export interface PluginUserService {
  /** @experimental Create an account. Needs `create-users` when checked. */
  create(input: Arg<"create", 0>, opts?: PluginUserCaller): Result<"create">;
  /**
   * @experimental One account. Needs `read-users` when checked, except for
   * the caller's own account.
   */
  findById(userId: string, opts?: PluginUserCaller): Result<"findById">;
  /** @experimental Accounts' names by id. Needs `read-users` when checked. */
  listUsersByIds(
    ids: string[],
    opts?: PluginUserCaller
  ): Result<"listUsersByIds">;
  /** @experimental One account by email. Needs `read-users` when checked. */
  findByEmail(email: string, opts?: PluginUserCaller): Result<"findByEmail">;
  /** @experimental A page of accounts. Needs `read-users` when checked. */
  listUsers(
    params: Arg<"listUsers", 0>,
    opts?: PluginUserCaller
  ): Result<"listUsers">;
  /** @experimental Change an account. Needs `update-users` when checked. */
  update(
    userId: string,
    input: Arg<"update", 1>,
    opts?: PluginUserCaller
  ): Result<"update">;
  /** @experimental Delete an account. Needs `delete-users` when checked. */
  delete(userId: string, opts?: PluginUserCaller): Result<"delete">;
  /**
   * @experimental Check a password and answer the account record, whoever the
   * call names; refused for wrong credentials. It checks the password only: it
   * counts no failed attempts, refuses no inactive, locked or unverified
   * account, and limits no rate, so a sign-in plugin owns those.
   */
  authenticate(
    email: string,
    password: string,
    opts?: PluginUserCaller
  ): Result<"authenticate">;
  /**
   * @experimental Change a password, given the current one. Needs
   * `update-users` when checked, except for the caller's own account.
   */
  changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    opts?: PluginUserCaller
  ): Result<"changePassword">;
  /**
   * @experimental Whether an account has a password. Needs `read-users` when
   * checked, except for the caller's own account.
   */
  hasPassword(userId: string, opts?: PluginUserCaller): Result<"hasPassword">;
  /**
   * @experimental Change an account's name, picture or interface language.
   * Needs `update-users` when checked, except for the caller's own account.
   */
  updateProfile(
    userId: string,
    changes: Arg<"updateProfile", 1>,
    opts?: PluginUserCaller
  ): Result<"updateProfile">;
}

type UserMethod = keyof typeof USER_OPTIONS_AT;

/**
 * What a checked call asks, by method: a `grant`, as the Direct API's users
 * namespace asks it; the caller's own account or the `grant` (`own`), as
 * REST's `/api/me` routes ask it, of the account the first argument names; or
 * nothing (`open`), as REST's sign-in asks nothing.
 */
type UserCheck =
  | { readonly grant: RouteGrant; readonly own: boolean }
  | { readonly open: true };

const read = SYSTEM_READ_POLICY.users.read;
const update = SYSTEM_WRITE_POLICY.users.update;

const USER_CHECKS: Record<UserMethod, UserCheck> = {
  create: { grant: SYSTEM_WRITE_POLICY.users.create, own: false },
  findById: { grant: read, own: true },
  listUsersByIds: { grant: read, own: false },
  findByEmail: { grant: read, own: false },
  listUsers: { grant: read, own: false },
  update: { grant: update, own: false },
  delete: { grant: SYSTEM_WRITE_POLICY.users.delete, own: false },
  authenticate: { open: true },
  changePassword: { grant: update, own: true },
  hasPassword: { grant: read, own: true },
  updateProfile: { grant: update, own: true },
};

/**
 * The methods whose service signature takes a request context at their
 * options' position. The others took none, so the options are dropped before
 * the service is called.
 */
const TAKES_CONTEXT: ReadonlySet<UserMethod> = new Set([
  "create",
  "findById",
  "findByEmail",
  "listUsers",
  "update",
  "delete",
  "updateProfile",
]);

/** One user call, with its caller resolved and, when checked, judged first. */
function checkedUserCall(
  service: UserService,
  name: UserMethod
): (...args: unknown[]) => Promise<unknown> {
  const at = USER_OPTIONS_AT[name];
  const check = USER_CHECKS[name];
  return async (...args: unknown[]) => {
    // Read from the service when called, so a host service lacking one
    // method fails only the call that needs it.
    const call = Reflect.get(service, name) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    return runAsCalled(args[at] as ServiceOpts | undefined, async resolved => {
      const config = callerConfig(resolved);
      // The precondition, before anything is read or written: the Direct
      // API's own checks, so a caller refused there is refused here.
      if (!("open" in check)) {
        if (check.own) {
          await checkOwnAccountOr({}, config, String(args[0]), check.grant);
        } else {
          await checkWrite({}, config, check.grant);
        }
      }
      const next: unknown[] = args.slice(0, at);
      if (TAKES_CONTEXT.has(name)) {
        next[at] = { ...resolved } satisfies RequestContext;
      }
      return call.apply(service, next);
    });
  };
}

/** `ctx.services.users`, over the plugin view of the host's user service. */
export function usersForPlugin(service: UserService): PluginUserService {
  return Object.freeze(
    Object.fromEntries(
      (Object.keys(USER_OPTIONS_AT) as UserMethod[]).map(name => [
        name,
        checkedUserCall(service, name),
      ])
    )
  ) as unknown as PluginUserService;
}
