/**
 * A field rule that asks for a permission admits a super-admin, whatever rows the super-admin role
 * holds, on every dialect.
 *
 * The docs say a super-admin holds every permission, and tell people to write a field rule as
 * `permissions.includes("update-…")`. The super-admin role made by code on an empty install (the
 * first account created through `users.create`, as here) holds no stored permission rows, and a
 * later start adds only permissions that are new, so a rule handed the stored rows alone hid the
 * field from the site's owner for good. A field rule run for a super-admin is handed every
 * permission that exists. The rule still runs: a field whose rule is `false` stays hidden from
 * them. An API key is judged by its own permissions, even one a super-admin made, and a person
 * holding the permission sees what they saw before.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { grantTo } from "../../../__tests__/fixtures/permission-holders";
import { resetSessionStandingForTests } from "../../../auth/session/session-standing";
import { defineCollection, text } from "../../../config";
import { Nextly } from "../../../direct-api/nextly";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { grantsNamed } from "../../../auth/__tests__/helpers/grants-named";

const DOCS = "docs";

type Doc = Record<string, unknown>;

describe.each(getConfiguredTestDialects())(
  "a field rule asking for a permission, read by a super-admin (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let ownerId: string;
    let editorId: string;
    let readerId: string;
    let docId: string;

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        collections: [
          defineCollection({
            slug: DOCS,
            fields: [
              text({ name: "title" }),
              // Written as the docs show a field rule.
              text({
                name: "note",
                access: {
                  read: ({ permissions }) =>
                    permissions.includes(`update-${DOCS}`),
                },
              }),
              text({ name: "secret", access: { read: false } }),
            ],
          }),
        ],
      });
      const direct = t.nextly as unknown as {
        users: {
          create(a: {
            email: string;
            password: string;
            data: Record<string, unknown>;
          }): Promise<{ item: { id: string } }>;
        };
      };
      const user = async (name: string) =>
        (
          await direct.users.create({
            email: `${name}@example.com`,
            password: "Password123!",
            data: { name, isActive: true },
          })
        ).item.id;
      // The install's first account holds super-admin, through a role made by code.
      ownerId = await user("owner");
      editorId = await user("editor");
      for (const action of ["read", "update"]) {
        await grantTo(t, editorId, action, [DOCS]);
      }
      readerId = await user("reader");
      await grantTo(t, readerId, "read", [DOCS]);

      const created = await t.nextly.create({
        collection: DOCS,
        data: { title: "Doc", note: "For editors", secret: "Hidden" },
      } as never);
      docId = String(created.item.id);
    }, 120_000);

    afterAll(async () => {
      resetSessionStandingForTests();
      await t?.destroy();
    });

    const readAs = async (as: Nextly): Promise<Doc> =>
      (await as.findByID({ collection: DOCS, id: docId } as never)) as Doc;
    const person = (id: string) =>
      new Nextly({ overrideAccess: false, user: { id } });

    it("holds the super-admin role with no stored permission rows", async () => {
      // What makes the case: without it, the owner's rows would admit them already.
      const [row] = await (
        t.adapter as unknown as {
          executeQuery<R>(sql: string): Promise<R[]>;
        }
      ).executeQuery<{ n: number | string }>(
        "SELECT COUNT(*) AS n FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE slug = 'super-admin')"
      );
      expect(Number(row?.n)).toBe(0);
    });

    it("admits the owner by a rule asking for a permission, and still withholds a false field", async () => {
      const read = await readAs(person(ownerId));
      expect(read.note).toBe("For editors");
      expect(read).not.toHaveProperty("secret");
    });

    it("judges an API key the owner made by the key's own permissions", async () => {
      const key = new Nextly({
        overrideAccess: false,
        user: { id: ownerId },
        actor: {
          actorType: "apiKey",
          permissions: [`read-${DOCS}`],
          grants: grantsNamed([`read-${DOCS}`]),
        },
      } as never);
      const read = await readAs(key);
      expect(read.title).toBe("Doc");
      expect(read).not.toHaveProperty("note");
      expect(read).not.toHaveProperty("secret");
    });

    it("leaves a person's read as it was: the permission admits them, its absence does not", async () => {
      const editor = await readAs(person(editorId));
      expect(editor.note).toBe("For editors");
      expect(editor).not.toHaveProperty("secret");
      const reader = await readAs(person(readerId));
      expect(reader.title).toBe("Doc");
      expect(reader).not.toHaveProperty("note");
      expect(reader).not.toHaveProperty("secret");
    });
  }
);
