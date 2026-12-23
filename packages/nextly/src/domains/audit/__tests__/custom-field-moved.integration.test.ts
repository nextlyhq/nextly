/**
 * A custom user field's value is judged moved as its column stores it, never
 * by how the value looks.
 *
 * A text field keeps the string as written: a value that reads as a day,
 * rewritten as the same day's instant, is a new value, and the update that
 * writes it is recorded. A date field keeps the moment: the same day sent in
 * another form is the value it already holds, and the update records
 * nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createLogger } from "../../../cli/utils/logger";
import { provisionUserFieldTables } from "../../../cli/commands/migrate";
import { date, text } from "../../../collections/fields/helpers";
import { getDialectTables } from "../../../database/index";
import {
  clearFieldTypes,
  registerFieldType,
} from "../../schema/field-types/field-type-registry";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { UserExtSchemaService } from "../../users/services/user-ext-schema-service";
import { UserFieldDefinitionService } from "../../users/services/user-field-definition-service";
import { UserMutationService } from "../../users/services/user-mutation-service";
import type { UserConfig } from "../../../users";

import { securityRows } from "./security-rows-fixture";

const silentLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

const FIELDS = [
  text({ name: "note" }),
  date({ name: "startDate" }),
  // A plugin's type stored as JSON: its value a JSON value of any kind.
  { name: "blob", type: "blob" },
] as unknown as UserConfig["fields"];

describe.each(getConfiguredTestDialects())(
  "a custom user field judged as its column stores it (%s)",
  dialect => {
    let handle: TestNextly;
    let users: UserMutationService;
    /** Who makes the changes: an account of its own, locked as an actor. */
    const by = {
      userId: "editor",
      actor: { type: "user" as const, id: "editor" },
    };

    beforeEach(async () => {
      handle = await createTestNextly(dialect === "sqlite" ? {} : { dialect });
      // After the app is made, which starts its field types afresh.
      registerFieldType({
        type: "blob",
        storage: "json",
        component: "@acme/blobs/admin#Blob",
        surfaces: ["users"],
      });
      const now = new Date();
      await (
        handle.adapter.getDrizzle() as unknown as {
          insert(t: unknown): { values(v: unknown): Promise<unknown> };
        }
      )
        .insert(getDialectTables(dialect).users)
        .values({
          id: "editor",
          email: "editor@test.local",
          name: "Editor",
          isActive: true,
          createdAt: now,
          updatedAt: now,
        });
      await provisionUserFieldTables(
        { fields: FIELDS },
        handle.adapter,
        createLogger({ quiet: true })
      );
      const schema = new UserExtSchemaService(
        dialect,
        new UserFieldDefinitionService(handle.adapter, silentLogger),
        silentLogger
      );
      await schema.loadMergedFields();
      users = new UserMutationService(
        handle.adapter,
        silentLogger,
        { fields: FIELDS },
        schema
      );
    });

    afterEach(async () => {
      await handle?.destroy();
      clearFieldTypes();
    });

    /** The `changed` of each `user-updated` row naming `userId`. */
    async function changes(userId: string): Promise<unknown[]> {
      return (await securityRows(handle, ["user-updated"]))
        .filter(row => row.targetUserId === userId)
        .map(row => row.metadata?.changed);
    }

    it("records a text field rewritten as the same day's instant, and not a date field resent in another form", async () => {
      const created = await users.createLocalUser({
        email: "person@test.local",
        name: "Person",
        password: "TestPassword123!",
        isActive: true,
        note: "2026-12-07",
        startDate: "2026-12-07T00:00:00.000Z",
      } as Parameters<UserMutationService["createLocalUser"]>[0]);
      const id = String(
        (created as { data?: { id: unknown } }).data?.id ??
          (created as { id?: unknown }).id
      );

      // Text: the string changed, so the field moved.
      await users.updateUser(
        id,
        { note: "2026-12-07T00:00:00.000Z" } as never,
        "app",
        by
      );
      // A date: the same day, sent as a calendar day.
      await users.updateUser(
        id,
        { startDate: "2026-12-07" } as never,
        "app",
        by
      );

      expect(await changes(id)).toEqual([["note"]]);
    });

    it("records a JSON field's value changed in kind, and not one resent as it is", async () => {
      const created = await users.createLocalUser({
        email: "blob@test.local",
        name: "Blob",
        password: "TestPassword123!",
        isActive: true,
        blob: 1,
      } as Parameters<UserMutationService["createLocalUser"]>[0]);
      const id = String(
        (created as { data?: { id: unknown } }).data?.id ??
          (created as { id?: unknown }).id
      );
      // A number, then the string of it; an array, then the text of it.
      for (const blob of ["1", [1], "[1]", "[1]"]) {
        await users.updateUser(id, { blob } as never, "app", by);
      }
      // The last resends the value it holds: three moved.
      expect(await changes(id)).toEqual([["blob"], ["blob"], ["blob"]]);
    });
  }
);
