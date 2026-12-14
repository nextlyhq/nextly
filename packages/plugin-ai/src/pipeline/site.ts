import {
  NextlyError,
  type AuthUser,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";

import { USERS_COLLECTION, type NeverSendField } from "./never-send";
import { createNeverSendStore } from "./never-send-store";

/**
 * What a run reads from the site it runs in: the entry its target names, the
 * owner's never-send list, which fields the code declares as passwords, and
 * where it notes what it did. Read through the plugin's own context, so a
 * run reads content as the person it runs for.
 */
export interface PipelineSite {
  /** The entry's stored fields, read as `personId`; null when there is none. */
  readEntry(
    collection: string,
    id: string,
    personId: string | null
  ): Promise<Record<string, unknown> | null>;
  neverSend(): Promise<readonly NeverSendField[]>;
  passwordFields(collection: string): ReadonlySet<string>;
  readonly logger: {
    info(message: string): void;
    warn(message: string): void;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether an account read back has what a read made as its person needs. */
function isAuthUser(value: unknown): value is AuthUser {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["email"] === "string"
  );
}

/** The person's account as a read is made as them, or none when it is gone. */
async function personOf(
  ctx: PluginContext,
  personId: string
): Promise<AuthUser | null> {
  const user: unknown = await ctx.services.users.findById(personId, {
    as: "system",
  });
  if (!isAuthUser(user)) return null;
  return { id: user.id, email: user.email, name: user.name ?? null };
}

/**
 * The fields a collection's code declares with the password type, by name.
 * A collection made in the admin has none here; its password fields are
 * still held back by name.
 */
function passwordFieldsOf(
  ctx: PluginContext,
  collection: string
): ReadonlySet<string> {
  const declared: readonly unknown[] = ctx.config.collections ?? [];
  const found = declared.find(
    each => isRecord(each) && each["slug"] === collection
  );
  const fields: unknown = isRecord(found) ? found["fields"] : undefined;
  if (!Array.isArray(fields)) return new Set();
  return new Set(
    fields.flatMap((field: unknown) =>
      isRecord(field) &&
      field["type"] === "password" &&
      typeof field["name"] === "string"
        ? [field["name"]]
        : []
    )
  );
}

/** The site a run reads from, over the plugin's context at its start. */
export function siteOf(ctx: PluginContext): PipelineSite {
  const store = createNeverSendStore(ctx.db);
  return {
    readEntry: async (collection, id, personId) => {
      // As the person, so the collection's and its fields' read rules judge
      // what reaches the run as theirs. Trusted server code, with no person,
      // reads as the system, as core let it run.
      let as: { as: "system" } | { as: "user"; user: AuthUser } = {
        as: "system",
      };
      if (personId !== null) {
        const user = await personOf(ctx, personId);
        if (user === null) {
          throw NextlyError.forbidden({
            logContext: { reason: "ai-run-person-gone" },
          });
        }
        as = { as: "user", user };
      }
      // People's accounts are core's own, read through its user service
      // with the same check (`read-users`, or the person's own account).
      const entry: unknown =
        collection === USERS_COLLECTION
          ? await ctx.services.users.findById(id, as)
          : await ctx.services.collections.findEntryById(collection, id, as);
      return isRecord(entry) ? entry : null;
    },
    neverSend: () => store.read(),
    passwordFields: collection => passwordFieldsOf(ctx, collection),
    logger: {
      info: message => ctx.logger.info(message),
      warn: message => ctx.logger.warn(message),
    },
  };
}
