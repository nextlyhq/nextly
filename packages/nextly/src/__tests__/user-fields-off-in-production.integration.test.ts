/**
 * Custom user fields can't be changed in production, whatever `admin.branding.showBuilder` says,
 * on any road that changes their definitions while a server runs; their definitions and every
 * user's values in them stay readable and writable.
 *
 * A decision table, against a real database on each dialect, built as the schema builder's own
 * (`builder-off-in-production.integration.test.ts`). Each row is a road that creates, changes,
 * reorders or deletes a user field's definition: the REST handler an app mounts, the stand-alone
 * routes an app can mount on their own (`nextly/api/user-fields*`), the dispatcher, and the Direct
 * API's `userFields`. Under `NODE_ENV=production`, with `showBuilder: true` in the configuration,
 * each is refused with `BUILDER_DISABLED` and the production refusal, and afterwards nothing is
 * written: the definition rows, the `user_ext` table's columns and the app's files are as they
 * were, so no schema statement ran.
 *
 * Each request carries a super-admin's session, and each body is a change the road would make,
 * so a road that failed to refuse would write; the development controls show that it would.
 *
 * Also here:
 * - in production, the definitions are read through REST and the Direct API, and a user's value
 *   in a custom field is written through REST and read back;
 * - in production, the way a field still reaches a deployed site works: a field defined in code
 *   (`users.fields`) gets its definition and its `user_ext` column from what `nextly migrate`
 *   runs (`provisionUserFieldTables`), refused by none of the roads above;
 * - in development with `showBuilder: false`, the admin's roads (REST and the stand-alone routes)
 *   are refused with the "turned off" refusal, while the code's roads (the Direct API and the
 *   dispatcher called directly) go ahead, as the builder's own code-side saves do: that setting
 *   is the admin's.
 *
 * Each case owns its database: a throwaway database on PostgreSQL and MySQL, in-memory SQLite.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as postUserFieldRoute } from "../api/user-fields";
import {
  DELETE as deleteUserFieldRoute,
  PATCH as patchUserFieldRoute,
} from "../api/user-fields-detail";
import { PATCH as reorderUserFieldsRoute } from "../api/user-fields-reorder";
import { buildClaims } from "../auth/jwt/claims";
import { signAccessToken } from "../auth/jwt/sign";
import { resetSessionStandingForTests } from "../auth/session/session-standing";
import { createLogger } from "../cli/utils/logger";
import { provisionUserFieldTables } from "../cli/commands/migrate";
import { text } from "../collections/fields/helpers";
import { dispatchUserFields } from "../dispatcher/handlers/user-field-dispatcher";
import type { UserExtSchemaService } from "../domains/users/services/user-ext-schema-service";
import type { UserFieldDefinitionService } from "../domains/users/services/user-field-definition-service";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../plugins/test-nextly";
import { _recordRegisteredLocalizationForTest } from "../route-handler/auth-handler";
import { createDynamicHandlers } from "../routeHandler";
import { sanitizeConfig } from "../shared/types/config";

/** The production refusal's message, which names migrations and no switch. */
const PRODUCTION_REFUSAL = expect.stringContaining(
  "off in production"
) as unknown as string;
/** The refusal where `showBuilder: false` turned the builder off. */
const TURNED_OFF_REFUSAL = expect.stringContaining(
  "turned off by admin.branding.showBuilder"
) as unknown as string;

let projectRoot: string;
let t: TestNextly;
/** The ids of the two fields each case starts with. */
let department: string;
let team: string;

interface UserFieldsApi {
  find(a?: Record<string, unknown>): Promise<unknown>;
  create(a: Record<string, unknown>): Promise<unknown>;
  update(a: Record<string, unknown>): Promise<unknown>;
  delete(a: Record<string, unknown>): Promise<unknown>;
  reorder(a: Record<string, unknown>): Promise<unknown>;
}
interface UsersApi {
  create(a: Record<string, unknown>): Promise<{ item: { id: string } }>;
}
const direct = () =>
  t.nextly as unknown as { userFields: UserFieldsApi; users: UsersApi };

/** Run `work` under the given `NODE_ENV`, restoring the one before it. */
async function underEnv<T>(
  nodeEnv: "production" | "development",
  work: () => Promise<T>
): Promise<T> {
  const previous = process.env.NODE_ENV;
  vi.stubEnv("NODE_ENV", nodeEnv);
  try {
    return await work();
  } finally {
    vi.stubEnv("NODE_ENV", previous);
  }
}

/** Every file below the app's root, where a save to code would write. */
async function projectFiles(): Promise<string[]> {
  const entries = await readdir(projectRoot, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath ?? entry.path, entry.name))
    .sort();
}

/** A table's columns, or `null` when there is no table. */
async function columnsOf(
  dialect: TestDialect,
  table: string
): Promise<string[] | null> {
  const adapter = t.adapter as unknown as DrizzleAdapter;
  if (!(await adapter.tableExists(table))) return null;
  const sql =
    dialect === "sqlite"
      ? `SELECT name FROM pragma_table_info('${table}')`
      : dialect === "postgresql"
        ? `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${table}'`
        : `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table}'`;
  const rows = await adapter.executeQuery<{ name: string }>(sql);
  return rows.map(r => r.name).sort();
}

/** What a refused road must leave as it was. */
async function userFieldState(dialect: TestDialect) {
  const adapter = t.adapter as unknown as DrizzleAdapter;
  return {
    definitions: await adapter.executeQuery(
      "SELECT * FROM user_field_definitions ORDER BY name"
    ),
    columns: await columnsOf(dialect, "user_ext"),
    files: await projectFiles(),
  };
}

/** A super-admin's session headers, made once per instance. */
let session: Promise<Record<string, string>> | undefined;
function superAdminSession(): Promise<Record<string, string>> {
  session ??= (async () => {
    const seeder = t.getService("permissionSeedService") as unknown as {
      seedSystemPermissions: () => Promise<unknown>;
    };
    await seeder.seedSystemPermissions();
    // The install's first account is its owner, whom every request signs in as.
    const userId = (
      await direct().users.create({
        email: "owner@example.com",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      })
    ).item.id;
    const token = await signAccessToken(
      buildClaims({
        userId,
        email: "owner@example.com",
        name: "Owner",
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET!
    );
    return {
      cookie: `nextly_session=${token}`,
      origin: "http://localhost",
      "content-type": "application/json",
    };
  })();
  return session;
}

/**
 * The REST handlers an app mounts, wired to a configuration with the builder flag as given.
 * Wiring them also stores that configuration, which the stand-alone routes read.
 */
function handlersWith(showBuilder: boolean) {
  const config = sanitizeConfig({
    collections: [],
    admin: { branding: { showBuilder } },
  });
  const handlers = createDynamicHandlers({ config });
  // As in the builder's own table: a development request would otherwise rebuild every service.
  _recordRegisteredLocalizationForTest(config);
  return handlers;
}

type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE";

async function request(
  method: HttpMethod,
  path: string,
  body?: unknown
): Promise<Request> {
  return new Request(`http://localhost/api/${path}`, {
    method,
    headers: await superAdminSession(),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** A REST call through the mounted handler. */
async function rest(
  showBuilder: boolean,
  method: HttpMethod,
  path: string,
  body?: unknown
): Promise<Response> {
  const handlers = handlersWith(showBuilder);
  return handlers[method](await request(method, path, body), {
    params: Promise.resolve({ params: path.split("/") }),
  });
}

/** A new field each create road sends. */
const NEW_FIELD = { name: "nickname", label: "Nickname", type: "text" };

interface Road {
  road: string;
  /** Answers with a response (REST) or settles (code). */
  send(showBuilder: boolean): Promise<unknown>;
  /** Whether `showBuilder: false` refuses it in development: the admin's roads only. */
  adminRoad: boolean;
}

const ROADS: Road[] = [
  // The mounted REST handler.
  {
    road: "REST POST user-fields",
    send: s => rest(s, "POST", "user-fields", NEW_FIELD),
    adminRoad: true,
  },
  {
    road: "REST PATCH user-fields/:id",
    send: s =>
      rest(s, "PATCH", `user-fields/${department}`, { label: "Division" }),
    adminRoad: true,
  },
  {
    road: "REST DELETE user-fields/:id",
    send: s => rest(s, "DELETE", `user-fields/${department}`),
    adminRoad: true,
  },
  {
    road: "REST PATCH user-fields/reorder",
    send: s =>
      rest(s, "PATCH", "user-fields/reorder", { fieldIds: [team, department] }),
    adminRoad: true,
  },
  // The stand-alone routes an app can mount on their own.
  {
    road: "nextly/api/user-fields POST",
    send: async s => {
      handlersWith(s);
      return postUserFieldRoute(
        await request("POST", "user-fields", NEW_FIELD)
      );
    },
    adminRoad: true,
  },
  {
    road: "nextly/api/user-fields-detail PATCH",
    send: async s => {
      handlersWith(s);
      return patchUserFieldRoute(
        await request("PATCH", `user-fields/${department}`, {
          label: "Division",
        }),
        { params: Promise.resolve({ id: department }) }
      );
    },
    adminRoad: true,
  },
  {
    road: "nextly/api/user-fields-detail DELETE",
    send: async s => {
      handlersWith(s);
      return deleteUserFieldRoute(
        await request("DELETE", `user-fields/${department}`),
        { params: Promise.resolve({ id: department }) }
      );
    },
    adminRoad: true,
  },
  {
    road: "nextly/api/user-fields-reorder PATCH",
    send: async s => {
      handlersWith(s);
      return reorderUserFieldsRoute(
        await request("PATCH", "user-fields/reorder", {
          fieldIds: [team, department],
        })
      );
    },
    adminRoad: true,
  },
  // The dispatcher, called as any caller other than the REST handler would.
  {
    road: "dispatcher createField",
    send: async s => {
      handlersWith(s);
      return dispatchUserFields("createField", {}, NEW_FIELD);
    },
    adminRoad: false,
  },
  {
    road: "dispatcher updateField",
    send: async s => {
      handlersWith(s);
      return dispatchUserFields(
        "updateField",
        { fieldId: department },
        { label: "Division" }
      );
    },
    adminRoad: false,
  },
  {
    road: "dispatcher deleteField",
    send: async s => {
      handlersWith(s);
      return dispatchUserFields("deleteField", { fieldId: department }, {});
    },
    adminRoad: false,
  },
  {
    road: "dispatcher reorderFields",
    send: async s => {
      handlersWith(s);
      return dispatchUserFields(
        "reorderFields",
        {},
        { fieldIds: [team, department] }
      );
    },
    adminRoad: false,
  },
  // The Direct API.
  {
    road: "Direct API userFields.create",
    send: async s => {
      handlersWith(s);
      return direct().userFields.create({ data: NEW_FIELD });
    },
    adminRoad: false,
  },
  {
    road: "Direct API userFields.update",
    send: async s => {
      handlersWith(s);
      return direct().userFields.update({
        id: department,
        data: { label: "Division" },
      });
    },
    adminRoad: false,
  },
  {
    road: "Direct API userFields.delete",
    send: async s => {
      handlersWith(s);
      return direct().userFields.delete({ id: department });
    },
    adminRoad: false,
  },
  {
    road: "Direct API userFields.reorder",
    send: async s => {
      handlersWith(s);
      return direct().userFields.reorder({ orderedIds: [team, department] });
    },
    adminRoad: false,
  },
];

/**
 * What a road answered: a refusal's code and message, or "accepted". A response is read for its
 * error; a code road's thrown error is read the same way.
 */
async function answerOf(
  send: () => Promise<unknown>
): Promise<{ code: string; message: string } | "accepted"> {
  let result: unknown;
  try {
    result = await send();
  } catch (error) {
    const e = error as { code?: string; publicMessage?: string };
    return { code: String(e.code), message: String(e.publicMessage) };
  }
  if (result instanceof Response && !result.ok) {
    const body = (await result.json()) as {
      error?: { code?: string; message?: string };
    };
    return {
      code: String(body.error?.code),
      message: String(body.error?.message),
    };
  }
  return "accepted";
}

describe.each(getConfiguredTestDialects())(
  "custom user fields in production (%s)",
  dialect => {
    beforeEach(async () => {
      projectRoot = await mkdtemp(join(tmpdir(), "nextly-user-fields-prod-"));
      session = undefined;
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        basePath: projectRoot,
      });
      // The two fields the change roads start from, made as the user fields page makes them.
      const definitions = t.getService(
        "userFieldDefinitionService"
      ) as unknown as UserFieldDefinitionService;
      // Made one after the other, as a person adds them: a field's position is the highest so far
      // plus one, so two made at once could both start first, or team ahead of department. The
      // reorder roads send [team, department], which must move a position: with team already first
      // only `updatedAt` changes, and MySQL keeps it to the second, so the write looked like none.
      const make = (field: { name: string; label: string; type: string }) =>
        definitions.createField(
          field as Parameters<UserFieldDefinitionService["createField"]>[0]
        );
      const first = await make({
        name: "department",
        label: "Department",
        type: "text",
      });
      const second = await make({ name: "team", label: "Team", type: "text" });
      expect(
        first.sortOrder,
        "department starts ahead of team, so [team, department] reorders"
      ).toBeLessThan(second.sortOrder);
      department = first.id;
      team = second.id;
      const schema = t.getService(
        "userExtSchemaService"
      ) as unknown as UserExtSchemaService;
      await schema.reloadMergedFields();
      await schema.ensureUserExtSchema(t.adapter.getDrizzle());
    }, 120_000);

    afterEach(async () => {
      resetSessionStandingForTests();
      await t?.destroy();
      vi.unstubAllEnvs();
      await rm(projectRoot, { recursive: true, force: true });
    });

    it.each(ROADS.map(road => [road.road, road] as const))(
      "%s is refused in production with showBuilder: true, and writes nothing",
      async (_label, road) => {
        // The session is made first, so making it is not counted as the road's write.
        await superAdminSession();
        const before = await userFieldState(dialect);
        expect(before.columns, "the fields' columns exist").toEqual(
          expect.arrayContaining(["department", "team"])
        );

        const answer = await underEnv("production", () =>
          answerOf(() => road.send(true))
        );

        expect(answer).toEqual({
          code: "BUILDER_DISABLED",
          message: PRODUCTION_REFUSAL,
        });
        expect(await userFieldState(dialect)).toEqual(before);
      }
    );

    it.each(ROADS.map(road => [road.road, road] as const))(
      "%s writes in development: the control that shows it would",
      async (_label, road) => {
        await superAdminSession();
        const before = await userFieldState(dialect);

        const answer = await underEnv("development", () =>
          answerOf(() => road.send(true))
        );

        expect(answer).toBe("accepted");
        expect(await userFieldState(dialect)).not.toEqual(before);
      }
    );

    it.each(ROADS.map(road => [road.road, road] as const))(
      "%s with showBuilder: false in development: refused on the admin's roads only",
      async (_label, road) => {
        await superAdminSession();
        const before = await userFieldState(dialect);

        const answer = await underEnv("development", () =>
          answerOf(() => road.send(false))
        );

        if (road.adminRoad) {
          expect(answer).toEqual({
            code: "BUILDER_DISABLED",
            message: TURNED_OFF_REFUSAL,
          });
          expect(await userFieldState(dialect)).toEqual(before);
        } else {
          expect(answer).toBe("accepted");
          expect(await userFieldState(dialect)).not.toEqual(before);
        }
      }
    );

    it("lets `nextly migrate` bring a field defined in code to a production database", async () => {
      await superAdminSession();
      const before = await userFieldState(dialect);
      expect(before.columns).not.toContain("office");

      await underEnv("production", () =>
        provisionUserFieldTables(
          { fields: [text({ name: "office", label: "Office" })] },
          t.adapter,
          createLogger({ quiet: true })
        )
      );

      const after = await userFieldState(dialect);
      expect(after.columns).toEqual(expect.arrayContaining(["office"]));
      expect(JSON.stringify(after.definitions)).toContain("office");
      // The fields made before stay as they were.
      expect(after.columns).toEqual(
        expect.arrayContaining(["department", "team"])
      );
    });

    it("reads the definitions, and writes and reads a user's value, in production", async () => {
      await superAdminSession();
      await underEnv("production", async () => {
        const listed = await rest(true, "GET", "user-fields");
        expect(listed.status, await listed.clone().text()).toBe(200);
        const names = JSON.stringify(await listed.json());
        expect(names).toContain("department");
        expect(names).toContain("team");

        const found = JSON.stringify(await direct().userFields.find());
        expect(found).toContain("department");

        const { id } = (
          await direct().users.create({
            email: "member@example.com",
            password: "Password123!",
            data: { name: "Member", isActive: true },
          })
        ).item;
        const saved = await rest(true, "PATCH", `users/${id}`, {
          department: "Sales",
        });
        expect(saved.status, await saved.clone().text()).toBe(200);
        const read = await rest(true, "GET", `users/${id}`);
        const body = (await read.json()) as Record<string, unknown>;
        expect(
          ((body.item ?? body) as Record<string, unknown>).department
        ).toBe("Sales");
      });
    });
  }
);
