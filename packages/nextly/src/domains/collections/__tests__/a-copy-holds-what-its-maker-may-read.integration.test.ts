/**
 * A copy holds what its maker may read.
 *
 * A duplicate reads its source as the caller, so a value a field-level read
 * rule withholds from them is not in the copy: at the top level, inside a
 * named group, in a field group placed on the entry, and inside a repeater's
 * rows. Asserted on the copy as stored, read back as the system, not on the
 * response. The same holds through an API key whose own scope is narrower
 * than its owner's. A copy that would lack a REQUIRED value its maker may not
 * read is refused, and the refusal does not say what the source holds. A
 * maker who may read the fields gets them copied.
 *
 * Every caller is real: users and roles in the database, a signed session
 * cookie, and a role-scoped API key; each request goes through the REST
 * catch-all as the admin's Duplicate does. Both storage layouts, on a site
 * with three languages.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  repeater,
  text,
} from "../../../config";
import { seedAllPermissions } from "../../../init/seed-permissions";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { ServiceContainer } from "../../../services/index";

const ORIGIN = "http://localhost";
const KEPT = "cmr_kept";
const PINNED = "cmr_pinned";
const EXTRA = "cmr_extra";

/** The values a maker who may not read them must never carry into a copy. */
const HIDDEN = {
  top: "hidden-top-7f3a",
  inGroup: "hidden-group-2b9c",
  inFieldGroup: "hidden-fieldgroup-5d1e",
  inRow: "hidden-row-8c4f",
  pin: "hidden-pin-1a6d",
};

/** Readable by a caller who may update the collection, and no other. */
const mayUpdate =
  (slug: string) =>
  ({ permissions }: { permissions: string[] }): boolean =>
    permissions.includes(`update-${slug}`);

const LAYOUTS = [
  { name: "translatable values on the main table", perLanguage: false },
  { name: "translatable values kept per language", perLanguage: true },
] as const;

type Headers = Record<string, string>;
type Row = Record<string, unknown>;

/** The ids of the permissions whose slug `keep` accepts. */
async function permissionIds(t: TestNextly, keep: (slug: string) => boolean) {
  const ids: string[] = [];
  for (let page = 1; ; page++) {
    const found = await t.nextly.permissions.find({ limit: 100, page });
    ids.push(...found.items.filter(p => keep(p.slug)).map(p => String(p.id)));
    if (!found.meta.hasNext) return ids;
  }
}

/** A role holding exactly the permissions `slugs` names, by id. */
async function roleOf(t: TestNextly, name: string, slugs: readonly string[]) {
  const role = await t.nextly.roles.create({
    data: {
      name,
      slug: name,
      permissionIds: await permissionIds(t, slug => slugs.includes(slug)),
    },
  });
  return String(role.item.id);
}

/** A signed-in person holding `slugs`, and their id. */
async function person(
  t: TestNextly,
  name: string,
  slugs: readonly string[]
): Promise<{ id: string; headers: Headers }> {
  const roleId = await roleOf(t, `${name}-role`, slugs);
  const made = await t.nextly.users.create({
    email: `${name}@copies.test`,
    password: "Password123!",
    data: { name, isActive: true },
  });
  const id = String((made.item as { id: string | number }).id);
  await new ServiceContainer(t.adapter).userRoles.assignRoleToUser(id, roleId);
  const token = await signAccessToken(
    buildClaims({
      userId: id,
      email: `${name}@copies.test`,
      name,
      image: null,
      roleIds: [roleId],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET ?? ""
  );
  return { id, headers: { cookie: `nextly_session=${token}` } };
}

/** One request through the REST catch-all, as the admin sends it. */
function rest(
  method: "GET" | "POST",
  path: string,
  headers: Headers,
  body?: unknown
): Promise<Response> {
  const segments = path.split("/").filter(Boolean);
  const handlers = createDynamicHandlers();
  const req = new Request(`${ORIGIN}/api/${path}`, {
    method,
    headers: {
      origin: ORIGIN,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return handlers[method](req, {
    params: Promise.resolve({ params: segments }),
  });
}

for (const dialect of getConfiguredTestDialects()) {
  describe.each(LAYOUTS)(
    `a copy holds what its maker may read (${dialect}, $name)`,
    layout => {
      let t: TestNextly;
      let maker: Headers;
      let reader: Headers;
      let narrowKey: Headers;

      beforeAll(async () => {
        // A field rule that withholds a value is logged by the reads asking it.
        vi.spyOn(console, "error").mockImplementation(() => {});
        t = await createTestNextly({
          ...(dialect === "sqlite" ? {} : { dialect }),
          perLanguageStorage: layout.perLanguage,
          localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
          fieldGroups: [
            defineFieldGroup({
              slug: EXTRA,
              fields: [
                text({ name: "note" }),
                text({ name: "secret", access: { read: mayUpdate(KEPT) } }),
              ],
            }),
          ],
          collections: [
            defineCollection({
              slug: KEPT,
              fields: [
                text({ name: "title" }),
                text({ name: "secret", access: { read: mayUpdate(KEPT) } }),
                group({
                  name: "box",
                  fields: [
                    text({ name: "label" }),
                    text({
                      name: "secret",
                      access: { read: mayUpdate(KEPT) },
                    }),
                  ],
                }),
                fieldGroup({ name: "extra", component: EXTRA }),
                repeater({
                  name: "lines",
                  fields: [
                    text({ name: "caption" }),
                    text({
                      name: "secret",
                      access: { read: mayUpdate(KEPT) },
                    }),
                  ],
                }),
              ],
            }),
            defineCollection({
              slug: PINNED,
              fields: [
                text({ name: "title" }),
                text({
                  name: "pin",
                  required: true,
                  unique: true,
                  access: { read: mayUpdate(PINNED) },
                }),
              ],
            }),
          ],
        });
        await seedAllPermissions();
        // The first user is the install's super-admin, who passes every rule.
        await t.nextly.users.create({
          email: "root@copies.test",
          password: "Password123!",
          data: { name: "root", isActive: true },
        });
        const makes = [
          `read-${KEPT}`,
          `create-${KEPT}`,
          `read-${PINNED}`,
          `create-${PINNED}`,
        ];
        maker = (await person(t, "maker", makes)).headers;
        const owner = await person(t, "owner", [
          ...makes,
          `update-${KEPT}`,
          `update-${PINNED}`,
        ]);
        reader = owner.headers;
        // The owner may read every field; the key's own scope may not.
        const key = await t.getService("apiKeyService").createApiKey(owner.id, {
          name: "narrow key",
          tokenType: "role-based",
          roleId: await roleOf(t, "narrow-key-role", makes),
          expiresIn: "unlimited",
        });
        narrowKey = { authorization: `Bearer ${key.key}` };
      }, 120_000);

      afterAll(async () => {
        vi.restoreAllMocks();
        await t?.destroy();
      });

      /** An entry holding a hidden value in every place a field can be. */
      async function source(): Promise<string> {
        const made = await t.nextly.create({
          collection: KEPT,
          overrideAccess: true,
          data: {
            title: "Source",
            secret: HIDDEN.top,
            box: { label: "Box", secret: HIDDEN.inGroup },
            extra: { note: "Note", secret: HIDDEN.inFieldGroup },
            lines: [{ caption: "Line", secret: HIDDEN.inRow }],
          },
        });
        return String((made.item as { id: string | number }).id);
      }

      /** The copy `who` makes of `id`, by its id. */
      async function copyBy(who: Headers, id: string): Promise<string> {
        const res = await rest(
          "POST",
          `collections/${KEPT}/entries/${id}/duplicate`,
          who
        );
        expect(res.status).toBe(201);
        const body = (await res.json()) as { item: { id: string | number } };
        return String(body.item.id);
      }

      /** The copy as stored, read as the system: every value it holds. */
      async function stored(id: string): Promise<string> {
        const row = (await t.nextly.findByID({
          collection: KEPT,
          id,
          overrideAccess: true,
          depth: 1,
        })) as Row;
        return JSON.stringify(row);
      }

      it("leaves out of the copy every value its maker may not read", async () => {
        const id = await source();

        const copy = await stored(await copyBy(maker, id));

        for (const value of Object.values(HIDDEN)) {
          expect(copy).not.toContain(value);
        }
        // What the maker may read is copied, in every place.
        expect(copy).toContain("Box");
        expect(copy).toContain("Note");
        expect(copy).toContain("Line");
      });

      it("leaves them out through a key whose own scope is narrower than its owner's", async () => {
        const id = await source();

        const copy = await stored(await copyBy(narrowKey, id));

        for (const value of Object.values(HIDDEN)) {
          expect(copy).not.toContain(value);
        }
      });

      it("copies every value for a maker who may read them", async () => {
        const id = await source();

        const copy = await stored(await copyBy(reader, id));

        expect(copy).toContain(HIDDEN.top);
        expect(copy).toContain(HIDDEN.inGroup);
        expect(copy).toContain(HIDDEN.inFieldGroup);
        expect(copy).toContain(HIDDEN.inRow);
      });

      it("refuses a copy that would lack a required value its maker may not read, without saying what it holds", async () => {
        const made = await t.nextly.create({
          collection: PINNED,
          overrideAccess: true,
          data: { title: "Pinned", pin: HIDDEN.pin },
        });
        const id = String((made.item as { id: string | number }).id);

        const res = await rest(
          "POST",
          `collections/${PINNED}/entries/${id}/duplicate`,
          maker
        );

        expect(res.status).toBe(400);
        expect(await res.text()).not.toContain(HIDDEN.pin);
        const copies = await t.nextly.find({
          collection: PINNED,
          overrideAccess: true,
          limit: 10,
        });
        expect(copies.items).toHaveLength(1);
      });
    }
  );
}
