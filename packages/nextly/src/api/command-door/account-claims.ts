/**
 * What a rule in the site's code is told of a person beside their id, name,
 * email and roles: the site's own user fields (`users.fields`), as a signed-in
 * request carries them.
 *
 * @module api/command-door/account-claims
 * @experimental
 */
import { eq, type Column, type SQL, type Table } from "drizzle-orm";

import { JWT_INTERNAL_CLAIMS } from "../../auth/jwt/claims";
import { getService } from "../../di/service-access";
import { NextlyError } from "../../errors/nextly-error";
import type { PluginDefinition } from "../../plugins/plugin-context";
import type { UserFieldConfig } from "../../users/config/types";

/** The names a request's user never takes from an account's own fields. */
const NOT_CLAIMS: ReadonlySet<string> = new Set([
  ...JWT_INTERNAL_CLAIMS,
  "id",
  "user_id",
  "email",
  "name",
  "image",
  "roleIds",
]);

/** Whether a plugin of the site adds claims of its own to a session (`customizeClaims`). */
function addsClaims(plugins: readonly PluginDefinition[] = []): boolean {
  return plugins.some(
    ({ enabled, contributes }) =>
      enabled !== false &&
      contributes?.auth?.hooks?.customizeClaims !== undefined
  );
}

/**
 * The claims a signed-in request of `userId`'s would carry, read now: the
 * account's own user fields, as a session's JSON gives their values back.
 *
 * Refuses where a claim can't be told: the fields can't be read, or a plugin
 * adds claims that only a sign-in makes. A rule that shuts a value out lets a
 * person through who is said to have none, so it must not be asked without it.
 */
export async function claimsOfAccount(
  userId: string
): Promise<Record<string, unknown>> {
  const config = getService("config");
  if (addsClaims(config.plugins)) {
    throw NextlyError.serviceUnavailable({
      publicMessage:
        "A plugin of this site adds details to each person's sign-in that a command doesn't carry, and the site's access rules may ask for them. So a person's sign-in or agent pass can't reach this site's content through commands. Use the admin.",
      logContext: { reason: "claims-made-at-sign-in", userId },
    });
  }
  const userFields = config.users?.fields;
  if (!userFields?.length) return {};
  try {
    return await fieldsOf(userId, userFields);
  } catch (cause) {
    throw NextlyError.serviceUnavailable({
      publicMessage:
        "This site's user fields can't be read, and its access rules may ask for them. So a person's sign-in or agent pass can't reach its content through commands yet. If the site has migrations waiting, run `nextly migrate`, then try again.",
      cause: cause instanceof Error ? cause : undefined,
      logContext: { reason: "user-fields-unreadable", userId },
    });
  }
}

/** The slice of the query builder the read of an account's fields uses. */
interface FieldsDb {
  select(): {
    from(table: Table): {
      where(condition: SQL): {
        limit(count: number): Promise<Record<string, unknown>[]>;
      };
    };
  };
}

/** The account's values of `userFields`, none where it has no row of them; throws where they can't be read. */
async function fieldsOf(
  userId: string,
  userFields: UserFieldConfig[]
): Promise<Record<string, unknown>> {
  const schemas = getService("userExtSchemaService");
  // A start that couldn't load the fields leaves none loaded, which says
  // nothing about the account.
  if (!schemas.hasMergedFields()) await schemas.loadMergedFields();
  if (!schemas.hasMergedFields()) {
    throw NextlyError.internal({
      logContext: { reason: "user-fields-not-loaded" },
    });
  }
  const table = schemas.generateRuntimeSchema(userFields);
  const rows = await getService("adapter")
    .getDrizzle<FieldsDb>()
    .select()
    .from(table)
    .where(eq(table.user_id as Column, userId))
    .limit(1);
  const told = Object.entries(rows[0] ?? {}).filter(
    ([name]) => !NOT_CLAIMS.has(name)
  );
  // Through JSON, as a session carries them: a date is told as its text.
  return JSON.parse(JSON.stringify(Object.fromEntries(told))) as Record<
    string,
    unknown
  >;
}
