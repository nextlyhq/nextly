/**
 * A save answers with the document's field groups, as the same caller's read of it gives them: of
 * one kind, in a list and of several kinds, for an entry and a Single, created, saved and
 * published, on both storage layouts.
 *
 * Their instances live in tables of their own. The plausible broken answer is the document's row
 * alone, which leaves them out: the editor then shows them blank until it reads again, and a new
 * instance has no id to be saved under. The other broken one carries them as they are stored, with
 * a password or a field the caller may not read in them.
 */

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  password,
  repeater,
  text,
  type FieldConfig,
} from "../../../config";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import { STORAGE_MODES } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { ServiceContainer } from "../../../services/index";

type Row = Record<string, unknown>;

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** Shown to who holds the role alone. */
const bossOnly = (name = "bossOnly"): FieldConfig =>
  text({
    name,
    access: { read: ({ roles }) => roles.includes("super-admin") },
  });
/** A field of each sort an answer never carries, and one that says where it is. */
const withSecrets = (): FieldConfig[] => [
  text({ name: "words", localized: true }),
  text({ name: "hidden", access: { read: () => false } }),
  password({ name: "pin" }),
];
const FIELD_GROUPS = [
  defineFieldGroup({
    slug: "badge",
    localized: true,
    fields: [...withSecrets(), number({ name: "size" })],
  }),
  defineFieldGroup({
    slug: "card",
    localized: true,
    fields: [
      ...withSecrets(),
      bossOnly(),
      number({ name: "stock", defaultValue: 5 }),
      group({ name: "box", fields: withSecrets() }),
      repeater({ name: "lines", fields: withSecrets() }),
      fieldGroup({ name: "inside", component: "badge" }),
      fieldGroup({ name: "pick", components: ["badge", "quote"] }),
    ],
  }),
  defineFieldGroup({ slug: "quote", fields: withSecrets() }),
];
const FIELDS = [
  text({ name: "title" }),
  bossOnly("restricted"),
  fieldGroup({ name: "one", component: "card" }),
  fieldGroup({ name: "many", component: "card", repeatable: true }),
  fieldGroup({
    name: "zone",
    components: ["card", "quote"],
    repeatable: true,
  }),
  // Of several kinds and not a list: sent as one object.
  fieldGroup({ name: "either", components: ["card", "quote"] }),
];
const GROUPS = ["one", "many", "zone", "either"] as const;

const secrets = (words: string) => ({
  words,
  hidden: `hidden ${words}`,
  pin: `pin-of-${words}`,
});
const card = (words: string) => ({
  ...secrets(words),
  bossOnly: `for the boss, ${words}`,
  box: secrets(`${words} box`),
  lines: [secrets(`${words} line`)],
  inside: { ...secrets(`${words} inside`), size: 3 },
  pick: { _componentType: "quote", ...secrets(`${words} pick`) },
});
const CONTENT = {
  title: "One",
  restricted: "for the boss",
  one: card("one"),
  many: [card("many")],
  zone: [
    { _componentType: "card", ...card("zone") },
    { _componentType: "quote", ...secrets("quote") },
  ],
  either: { _componentType: "quote", ...secrets("either") },
};

const groupsOf = (document: Row) =>
  Object.fromEntries(GROUPS.map(name => [name, document[name]]));

/** A value without the times its rows were written at, which every save moves. */
const withoutTimes = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, (key, held: unknown) =>
      key === "updated_at" || key === "updatedAt" ? undefined : held
    )
  );

const CASES = getConfiguredTestDialects().flatMap(dialect =>
  STORAGE_MODES.flatMap(storage =>
    (["entry", "Single"] as const).flatMap(kind =>
      [false, true].map(drafts => ({ dialect, storage, kind, drafts }))
    )
  )
);

describe.each(CASES)(
  "what a save of a $kind answers ($dialect, $storage.name, drafts: $drafts)",
  ({ dialect, storage, kind, drafts }) => {
    const handed: Row[] = [];

    async function boot() {
      handed.length = 0;
      const shared = {
        localized: true,
        access: { read: true },
        fields: FIELDS,
        ...(drafts ? { status: true, versions: { drafts: true } } : {}),
      } as const;
      current = await createTestNextly({
        dialect,
        perLanguageStorage: storage.perLanguageStorage,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: FIELD_GROUPS,
        collections: [defineCollection({ slug: "pages", ...shared } as never)],
        singles: [defineSingle({ slug: "home", ...shared } as never)],
      });
      const t = current;
      t.hooks.register("afterUpdate", "*", ({ data }) => {
        handed.push({ ...(data as Row) });
      });
      await superAdminUser(t, "boss");
      const { key } = await t.getService("apiKeyService").createApiKey("boss", {
        name: "boss",
        tokenType: "full-access",
        expiresIn: "unlimited",
      });
      const handlers = createDynamicHandlers();
      const callAs = async (
        as: string,
        method: "GET" | "POST" | "PATCH",
        path: string,
        body?: Row
      ): Promise<Row> => {
        const response = await handlers[method](
          new Request(`http://localhost/api/${path}`, {
            method,
            headers: {
              origin: "http://localhost",
              "content-type": "application/json",
              authorization: `Bearer ${as}`,
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
          }),
          {
            params: Promise.resolve({ params: path.split("?")[0]!.split("/") }),
          }
        );
        const answer = (await response.json()) as Row;
        expect(response.status, JSON.stringify(answer)).toBeLessThan(300);
        return (answer.item ?? answer.data ?? answer) as Row;
      };
      const call = (
        method: "GET" | "POST" | "PATCH",
        path: string,
        body?: Row
      ) => callAs(key, method, path, body);
      const live = drafts ? { status: "published" } : {};
      let at = "singles/home";
      let first: Row;
      if (kind === "entry") {
        first = await call("POST", "collections/pages/entries", {
          ...CONTENT,
          ...live,
          slug: "one",
        });
        at = `collections/pages/entries/${String(first.id)}`;
      } else {
        first = await call("PATCH", at, {
          ...CONTENT,
          ...live,
          _overwrite: true,
        });
      }
      const save = (body: Row, locale = "en", as = key) =>
        callAs(as, "PATCH", `${at}?locale=${locale}`, {
          ...live,
          ...body,
          _overwrite: true,
        });
      const read = (locale = "en", as = key) =>
        callAs(
          as,
          "GET",
          `${at}?locale=${locale}&fallback-locale=none&depth=0${kind === "entry" ? "&status=all" : ""}`
        );
      // A Single's id is told by a read alone.
      const id = String((await read()).id);
      return { t, id, first, save, read, call };
    }

    it("is never a password or a field the caller may not read, however deep", async () => {
      const { first, save } = await boot();
      const answers = [
        first,
        await save({ title: "Two" }),
        await save({ many: [card("new")], zone: CONTENT.zone }),
        await save({ title: "Zwei" }, "de"),
      ];
      for (const answer of answers) {
        const said = JSON.stringify(groupsOf(answer));
        // Told at all, or the rest of this proves nothing.
        expect(said).toContain('"size":3');
        expect(said).not.toMatch(/hidden|"pin"|pin-of|\$2[aby]\$|\$argon/);
      }
    });

    it("is what the read after it gives", async () => {
      const { first, save, read } = await boot();
      expect(groupsOf(first)).toEqual(groupsOf(await read()));
      for (const body of [
        { title: "Two" },
        { one: { words: "other" }, many: [card("first"), card("second")] },
        { many: [], zone: [] },
        { either: { _componentType: "card", words: "another kind" } },
        { either: null },
      ]) {
        const answer = await save(body);
        expect(groupsOf(answer)).toEqual(groupsOf(await read()));
      }
    });

    it("is in the language written", async () => {
      const { save, read } = await boot();
      const { many } = await read();
      const [{ id }] = many as [{ id: string }];
      const answer = await save({ many: [{ id, words: "viele" }] }, "de");
      expect(answer.many).toMatchObject([{ id, words: "viele" }]);
      expect(groupsOf(answer)).toEqual(groupsOf(await read("de")));
      expect((await read()).many).toMatchObject([{ id, words: "many" }]);
    });

    it("gives a new instance its id, which keeps it and its other language over the next save", async () => {
      const { save, read } = await boot();
      const before = (await read()).many as Row[];
      const added = (await save({ many: [...before, { words: "new" }] }))
        .many as Row[];
      expect(added).toHaveLength(2);
      const id = added[1]?.id;
      expect(id).toEqual(expect.any(String));
      await save({ many: [{ id: before[0]?.id }, { id, words: "neu" }] }, "de");
      const again = (
        await save({
          many: added.map(row => ({
            id: row.id,
            words: `${String(row.words)}!`,
          })),
        })
      ).many as Row[];
      expect(again.map(row => row.id)).toEqual(added.map(row => row.id));
      const german = (await read("de")).many as Row[];
      expect(german[1]).toMatchObject({ id, words: "neu" });
    });

    it.runIf(kind === "entry")(
      "is the same from a bulk update and a copy, and stays without them inside a caller's transaction",
      async () => {
        const { t, id, read, call } = await boot();
        const entries = "collections/pages/entries";
        const listed = async (
          method: "POST" | "PATCH",
          path: string,
          b: Row
        ) => {
          const { items } = await call(method, path, b);
          expect(items).toHaveLength(1);
          return (items as Row[])[0]!;
        };
        const data = { title: "Two", _overwrite: true };
        const bulk = [
          await listed("POST", `${entries}/bulk-update`, { ids: [id], data }),
          await listed("PATCH", entries, {
            where: { slug: { equals: "one" } },
            data: { title: "Three", _overwrite: true },
          }),
        ];
        for (const answer of bulk) {
          expect(withoutTimes(groupsOf(answer))).toEqual(
            withoutTimes(groupsOf(await read()))
          );
        }
        const copy = await call("POST", `${entries}/${id}/duplicate`, {});
        expect(copy.id).not.toBe(id);
        expect(copy.many).toMatchObject([
          { id: expect.any(String), words: "many" },
        ]);
        expect(copy.one).toMatchObject({ words: "one", inside: { size: 3 } });
        for (const answer of [...bulk, copy]) {
          expect(JSON.stringify(groupsOf(answer))).not.toMatch(
            /hidden|"pin"|pin-of|\$2[aby]\$|\$argon/
          );
        }
        const service = t.getService("collectionService");
        const inside = (await service.withTransaction(tx =>
          service.updateEntryInTransaction(
            tx,
            "pages",
            id,
            { title: "Four", _overwrite: true },
            {
              overrideAccess: true,
            } as never
          )
        )) as Row;
        expect(inside.title).toBe("Four");
        for (const name of GROUPS) expect(inside).not.toHaveProperty(name);
      }
    );

    it("is judged by an API key's own rights, as a read of it is", async () => {
      const { t, save, read } = await boot();
      const slug = kind === "entry" ? "pages" : "home";
      await seedPermissionsAndRolePresets();
      const permissions = await t.adapter.select<{ id: string; slug: string }>(
        "permissions",
        {}
      );
      const services = new ServiceContainer(t.adapter);
      const role = await services.roles.createRole({
        name: "Editor of it",
        slug: "editor-of-it",
        permissionIds: ["read", "update", "publish"].flatMap(does =>
          permissions
            .filter(permission => permission.slug === `${does}-${slug}`)
            .map(permission => permission.id)
        ),
      });
      // Its owner holds every right; the key holds the role's alone.
      const { key } = await t.getService("apiKeyService").createApiKey("boss", {
        name: "narrow",
        tokenType: "role-based",
        roleId: role.id,
        expiresIn: "unlimited",
      });
      const boss = JSON.stringify(await save({ title: "Two" }));
      expect(boss).toContain('"restricted":"for the boss"');
      expect(boss).toContain('"bossOnly":"for the boss, one"');
      const answers = [
        await save({ title: "Three" }, "en", key),
        ...(drafts
          ? [await save({ title: "Four", status: undefined }, "en", key)]
          : []),
        await read("en", key),
      ];
      for (const answer of answers) {
        expect(answer.one).toMatchObject({ words: "one" });
        expect(JSON.stringify(answer)).not.toMatch(/bossOnly|restricted/);
      }
    });

    it("holds what a handler wrote to them inside the save", async () => {
      const { t, save, read } = await boot();
      t.hooks.registerInTransaction(
        kind === "entry" ? "pages" : "single:home",
        async tx => {
          await tx.update(
            "fg_card",
            { stock: 77 },
            { and: [{ column: "_parent_field", op: "=", value: "one" }] }
          );
        }
      );
      const answer = await save({ title: "Two" });
      expect(answer.one).toMatchObject({ stock: 77 });
      expect(groupsOf(answer)).toEqual(groupsOf(await read()));
    });

    it("takes the save back where they can't be read", async () => {
      const { t, save, read } = await boot();
      let handled = false;
      t.hooks.registerInTransaction(
        kind === "entry" ? "pages" : "single:home",
        () => {
          handled = true;
          return Promise.resolve();
        }
      );
      const service = t.getService("fieldGroupDataService");
      const populate = service.populateComponentDataByLanguage.bind(service);
      vi.spyOn(service, "populateComponentDataByLanguage").mockImplementation(
        params =>
          handled
            ? Promise.reject(new Error("The field groups can't be read."))
            : populate(params)
      );
      await expect(save({ title: "Two", many: [] })).rejects.toThrow();
      vi.restoreAllMocks();
      const after = await read();
      expect(after.title).toBe("One");
      expect(after.many).toHaveLength(1);
    });

    it("gives trusted server code every field but the passwords", async () => {
      const { t, id } = await boot();
      const data = {
        title: "Two",
        _overwrite: true,
        ...(drafts ? { status: "published" } : {}),
      };
      const answer = (kind === "entry"
        ? await t.nextly.update({ collection: "pages", id, data } as never)
        : await t.nextly.updateSingle({
            slug: "home",
            data,
          } as never)) as unknown as { item?: Row } & Row;
      const said = JSON.stringify(groupsOf(answer.item ?? answer));
      expect(said).toContain('"hidden":"hidden one line"');
      expect(said).not.toMatch(/"pin"|pin-of|\$2[aby]\$|\$argon/);
    });

    it("leaves what the hooks after a save are handed as it was", async () => {
      const { save } = await boot();
      handed.length = 0;
      await save({ title: "Two", many: [card("new")] });
      expect(handed).toHaveLength(1);
      expect(handed[0]).toMatchObject({ title: "Two" });
      for (const name of GROUPS) expect(handed[0]).not.toHaveProperty(name);
    });
  }
);
