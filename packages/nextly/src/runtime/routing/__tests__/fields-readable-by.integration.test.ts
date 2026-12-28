/**
 * The field reader asked for a named caller: a person, an owner and an API key, on the schema
 * whose fields are kept from a reader in every way there is.
 *
 * - without a caller it is the visitor's own answer, never a wider one;
 * - each caller is told of the fields their own reads would show on every entry: a rule that asks
 *   who reads lets them pass, one that says no, needs the entry or throws keeps its field from
 *   the owner as from anyone, at the top, in a group, in a repeater and in a field group;
 * - a hidden field and a password are nobody's;
 * - a key is judged on its own scope: what its owner may read adds nothing, neither a source nor
 *   a field whose rule asks for a permission or a role;
 * - a source whose rule lets only some entries through has the fields that are shown on every one
 *   of them, for a caller as for the visitor;
 * - a source the caller may not read has no fields, nor has one that doesn't exist, nor any source
 *   for a caller who is nobody.
 *
 * What separates a correct reader from a plausible broken one: a missing caller read as a trusted
 * one, a key that reads as its owner, and a rule that threw taken for one that isn't there.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { grantPublic } from "../../../__tests__/helpers/public-role";
import { requireApiKeyAuth } from "../../../auth/middleware";
import {
  apiKeyScopeFrom,
  type AuthenticatedScope,
} from "../../../auth/authenticated-scope";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../../cli/__tests__/helpers/local-people";
import {
  giveRole,
  role,
} from "../../../domains/workflows/__tests__/helpers/step-harness";
import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { fieldShapesOf } from "../binding-field-shapes";
import {
  fieldsReadableBy,
  visitorFields,
  type FieldsCaller,
} from "../visitor-fields";

import {
  BANNER,
  EVERYTHING,
  readableFieldsSite,
  UNREADABLE,
} from "./readable-fields-site";

const SOURCE = { kind: "collection", slug: EVERYTHING } as const;

/** Each reader reads their own entries alone, and two of its fields ask what the reader holds. */
const OWN = "rf_own";
const own = defineCollection({
  slug: OWN,
  dbName: "rf_own",
  access: { read: ({ user }) => ({ author: { equals: user?.id ?? "" } }) },
  fields: [
    text({ name: "title" }),
    text({ name: "author" }),
    text({ name: "refused", access: { read: () => false } }),
    text({
      name: "mine",
      access: { read: ({ data, user }) => data?.author === user?.id },
    }),
    text({
      name: "forEditors",
      access: {
        read: ({ permissions }) => permissions.includes(`update-${OWN}`),
      },
    }),
    text({
      name: "forOwners",
      access: { read: ({ roles }) => roles.includes("super-admin") },
    }),
  ],
});

describe.each(getConfiguredTestDialects())(
  "the fields a caller may read (%s)",
  dialect => {
    let t: TestNextly;
    let keyScope: AuthenticatedScope | undefined;
    /** Keys of Ada's: one that reads her entries, and one that may change them too. */
    let readingKey: AuthenticatedScope | undefined;
    let editingKey: AuthenticatedScope | undefined;

    beforeAll(async () => {
      const site = readableFieldsSite();
      t = await createTestNextly({
        dialect,
        ...site,
        collections: [...site.collections, own],
      });
      // A rule that answers a filter is not granted to visitors at the start, as `true` is.
      await grantPublic(t, [`read-${OWN}`]);
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      await account(t, "vi", "Vi", minute(2));
      await giveRole(
        t,
        "vi",
        await role(t, "rf-viewer", [
          ["read", EVERYTHING],
          ["read", BANNER],
          // Held, and refused all the same by the collection's own rule.
          ["read", UNREADABLE],
          ["read", OWN],
        ])
      );
      const keys = t.getService("apiKeyService") as unknown as {
        createApiKey(
          userId: string,
          input: Record<string, unknown>
        ): Promise<{ key: string }>;
      };
      const keyOf = async (name: string, grants: [string, string][]) => {
        const { key } = await keys.createApiKey("ada", {
          name,
          tokenType: "role-based",
          roleId: await role(t, name, grants),
          expiresIn: "unlimited",
        });
        const made = await requireApiKeyAuth(
          new Request("http://localhost/admin/api", {
            headers: { authorization: `Bearer ${key}` },
          })
        );
        if (made === null || "statusCode" in made) throw new Error("no key");
        return apiKeyScopeFrom(made);
      };
      // It may read nothing but the banner.
      keyScope = await keyOf("rf-narrow", [["read", BANNER]]);
      readingKey = await keyOf("rf-reading", [["read", OWN]]);
      editingKey = await keyOf("rf-editing", [
        ["read", OWN],
        ["update", OWN],
      ]);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** The names `caller` is told of, a nested one by its path. */
    async function told(
      caller?: FieldsCaller,
      slug = EVERYTHING
    ): Promise<string[] | undefined> {
      const visible = await fieldsReadableBy(
        { kind: "collection", slug },
        caller
      );
      if (visible === undefined) return undefined;
      const names: string[] = [];
      const walk = (
        shapes: Awaited<ReturnType<typeof fieldShapesOf>>,
        at: string
      ) => {
        for (const shape of shapes) {
          names.push(`${at}${shape.name}`);
          walk([...(shape.fields ?? [])], `${at}${shape.name}.`);
        }
      };
      walk(await fieldShapesOf(visible.fields, visible.readable), "");
      return names;
    }

    const EVERYONES = [
      "slug",
      "title",
      "kind",
      "author",
      "seo",
      "seo.summary",
      "seo.nested",
      "seo.nested.deep",
      "parts",
      "card",
      "card.heading",
      "zone",
    ];

    it("is the visitor's own answer where no caller is named", async () => {
      expect(await told()).toEqual(EVERYONES);
      const [mine, visitors] = await Promise.all([
        fieldsReadableBy(SOURCE),
        visitorFields(SOURCE),
      ]);
      expect(mine?.fields).toEqual(visitors?.fields);
      expect(await told(undefined)).toEqual(EVERYONES);
    });

    it("tells a person of what their reads show, and an owner of no more than the rules allow", async () => {
      const signedIn = [
        "slug",
        "title",
        "kind",
        "author",
        "signedIn",
        "seo",
        "seo.summary",
        "seo.nested",
        "seo.nested.deep",
        "parts",
        "card",
        "card.heading",
        "card.signedIn",
        "zone",
      ];
      // Neither is told of what a rule refuses, needs the entry for or throws on, nor of a
      // hidden field or a password: the owner no more than the viewer.
      expect(await told({ user: { id: "vi" } })).toEqual(signedIn);
      expect(await told({ user: { id: "ada" } })).toEqual(signedIn);
    });

    it("judges a repeater's and a dynamic zone's fields for them too", async () => {
      const visible = await fieldsReadableBy(SOURCE, { user: { id: "ada" } });
      const ask = (path: string, component?: string) => {
        const names = path.split(".");
        return visible?.readable(
          names,
          component === undefined
            ? undefined
            : { component, path: [names.at(-1) ?? ""] }
        );
      };
      expect(await ask("parts.word")).toBe(true);
      expect(await ask("parts.refused")).toBe(false);
      expect(await ask("parts.hidden")).toBe(false);
      expect(await ask("zone.#rf_card.signedIn", "rf_card")).toBe(true);
      expect(await ask("zone.#rf_card.hidden", "rf_card")).toBe(false);
      expect(await ask("zone.#rf_quote.refused", "rf_quote")).toBe(false);
    });

    it("holds a key to its own scope, whatever its owner may read", async () => {
      const key = { user: { id: "ada" }, authenticatedScope: keyScope };
      expect(await told(key)).toBeUndefined();
      // The control: what the key may read, it is told of.
      const banner = await fieldsReadableBy(
        { kind: "single", slug: BANNER },
        key
      );
      expect(banner).toBeDefined();
      expect(await banner?.readable(["headline"])).toBe(true);
      expect(await banner?.readable(["refused"])).toBe(false);
    });

    it("tells of the fields shown on every entry where a rule lets only some entries through", async () => {
      const everyones = ["slug", "title", "author"];
      expect(await told(undefined, OWN)).toEqual(everyones);
      // Not `mine`, though every entry they can read would show it: that takes the entry.
      expect(await told({ user: { id: "vi" } }, OWN)).toEqual(everyones);
    });

    it("tells a key of the fields its own permissions and roles open, not its owner's", async () => {
      const ada = { id: "ada" };
      const everyones = ["slug", "title", "author"];
      expect(await told({ user: ada }, OWN)).toEqual([
        ...everyones,
        "forEditors",
        "forOwners",
      ]);
      const as = (authenticatedScope: AuthenticatedScope | undefined) =>
        told({ user: ada, authenticatedScope }, OWN);
      expect(await as(readingKey)).toEqual(everyones);
      expect(await as(editingKey)).toEqual([...everyones, "forEditors"]);
    });

    it("has no fields of a source they may not read, or one that isn't there, for anyone", async () => {
      const vi = { user: { id: "vi" } };
      for (const slug of [UNREADABLE, "rf_nowhere"]) {
        expect(
          await fieldsReadableBy({ kind: "collection", slug }, vi)
        ).toBeUndefined();
      }
      // The collection is open to visitors, and still to no one who is nobody.
      expect(await fieldsReadableBy(SOURCE, { user: { id: "" } })).toBe(
        undefined
      );
    });
  }
);
