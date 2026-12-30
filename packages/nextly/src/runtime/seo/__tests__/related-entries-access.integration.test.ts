/**
 * Whom a page may name among the entries it links to: exactly those a
 * visitor sees through the page's own relationship.
 *
 * `readRelatedEntries` reads them through the public reader; a relationship a
 * visitor's read expands is judged by `relatedRowReads`. Every entry here is
 * asked of both, so the two are held to one answer, and then again with
 * someone who may read them all in scope, who must change nothing.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { apiKeyScopeFrom } from "../../../auth/authenticated-scope";
import { runWithCallerScope } from "../../../auth/caller-scope";
import { runAsPrincipal } from "../../../auth/principal-scope";
import {
  checkbox,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  relationship,
  repeater,
  text,
} from "../../../config";
import { PUBLIC_ROLE_SLUG } from "../../../domains/auth/services/public-role";
import { seedLiveAuthor } from "../../../domains/releases/__tests__/helpers/live-author";
import { scheduleAsItStands } from "../../../domains/releases/__tests__/helpers/release-writes";
import { ReleasesRepository } from "../../../domains/releases/releases-repository";
import type { Principal } from "../../../plugins/principals/types";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { ServiceContainer } from "../../../services/index";
import { consoleLogger } from "../../../shared/types";
import { cachedRelatedEntries, readRelatedEntries } from "../related-entries";

/** A key holding every read asked about here. */
const KEY = apiKeyScopeFrom({
  grants: ["people", "staff", "signed", "users"].map(resource => ({
    slug: `read-${resource}`,
    action: "read",
    resource,
  })),
  userId: "key-owner",
  apiKeyId: "reads",
});
const PERSON = {
  plugin: "@acme/members",
  collection: "members",
  id: "m-1",
  kind: "member",
} as unknown as Principal;

/**
 * A page signed by a person, unless it says, in each language or for all of
 * them, that they are not to be named. What it says in a language is hidden
 * from whoever reads the page by its read hook.
 */
const signedPage = (localized = false) => [
  text({ name: "title", localized }),
  checkbox({
    name: "anonymous",
    localized,
    hooks: { afterRead: [() => null] },
  }),
  checkbox({ name: "unsigned" }),
  relationship({
    name: "author",
    relationTo: "people",
    access: {
      read: ({ data }) => data?.anonymous !== true && data?.unsigned !== true,
    },
  }),
];

/** Who may be in scope around the read, none of whom it may be judged as. */
const IN_SCOPE: [string, <T>(read: () => T) => T][] = [
  ["nobody", read => read()],
  ["an API key", read => runWithCallerScope(KEY, read)],
  ["a signed-in person", read => runAsPrincipal(PERSON, read)],
];

/** The entries of `linked`, each through the post field named as its collection. */
async function namedByPost(
  linked: readonly { collection: string; id: string }[]
): Promise<
  Record<string, Record<string, Record<string, unknown>> | undefined>
> {
  const entry = Object.fromEntries(
    linked.map(({ collection, id }) => [collection, id])
  );
  const read = await readRelatedEntries(
    { source: { kind: "entry", collection: "posts", entry } },
    linked.map(({ collection, id }) => ({
      field: collection,
      collection,
      ids: [id],
    }))
  );
  return Object.fromEntries(
    linked.map(({ collection }) => [collection, read[collection]?.[collection]])
  );
}

describe.each(getConfiguredTestDialects())(
  "the entries a page may name (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    /** Each linked entry: its collection and id. */
    const linked: Record<string, { collection: string; id: string }> = {};
    const posts: Record<string, string> = {};

    async function add(
      name: string,
      collection: string,
      data: Record<string, unknown>
    ): Promise<void> {
      const { item } = await t.nextly.create({
        collection,
        data,
        overrideAccess: true,
      });
      linked[name] = { collection, id: String(item.id) };
      const post = await t.nextly.create({
        collection: "posts",
        data: { title: name, [collection]: item.id, status: "published" },
        overrideAccess: true,
      });
      posts[name] = String(post.item.id);
    }

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
        // A link anyone may follow and one only someone signed in may, in a
        // field group and in one nested in it.
        fieldGroups: ["hero", "badge"].map(slug =>
          defineFieldGroup({
            slug,
            fields: [
              relationship({ name: "open", relationTo: "people" }),
              relationship({
                name: "kept",
                relationTo: "people",
                access: { read: ({ req }) => Boolean(req.user) },
              }),
              ...(slug === "hero"
                ? [fieldGroup({ name: "badge", component: "badge" })]
                : []),
            ],
          })
        ),
        collections: [
          defineCollection({
            slug: "people",
            status: true,
            access: { read: () => true },
            fields: [text({ name: "title" })],
          }),
          defineCollection({
            slug: "staff",
            access: { read: ({ user }) => Boolean(user) },
            fields: [text({ name: "title" })],
          }),
          // Collections whose own code fails whenever they are read.
          defineCollection({
            slug: "broken-hook",
            access: { read: () => true },
            fields: [text({ name: "title" })],
            hooks: {
              beforeRead: [
                () => {
                  throw new Error("a broken hook");
                },
              ],
            },
          }),
          defineCollection({
            slug: "broken-rule",
            access: {
              read: () => {
                throw new Error("a broken rule");
              },
            },
            fields: [text({ name: "title" })],
          }),
          // Anyone reads the person; only someone signed in, their name.
          defineCollection({
            slug: "signed",
            access: { read: () => true },
            fields: [
              text({
                name: "title",
                access: { read: ({ req }) => Boolean(req.user) },
              }),
              text({ name: "jobTitle" }),
            ],
          }),
          defineCollection({
            slug: "posts",
            status: true,
            access: { read: () => true },
            fields: [
              text({ name: "title" }),
              relationship({ name: "people", relationTo: "people" }),
              relationship({ name: "staff", relationTo: "staff" }),
              relationship({ name: "signed", relationTo: "signed" }),
              fieldGroup({ name: "hero", component: "hero" }),
              // Read by whoever holds a permission the Public role may get.
              relationship({
                name: "byline",
                relationTo: "people",
                access: {
                  read: ({ permissions }) =>
                    permissions.includes("read-signed"),
                },
              }),
            ],
          }),
          defineCollection({
            slug: "signed-pages",
            status: true,
            versions: { drafts: true },
            access: { read: () => true },
            fields: signedPage(),
          }),
        ],
        singles: [
          defineSingle({
            slug: "about",
            status: true,
            versions: { drafts: true },
            access: { read: () => true },
            fields: signedPage(),
          }),
        ],
      });
      await add("public", "people", { title: "Sara", status: "published" });
      await add("draft", "people", { title: "Hidden", status: "draft" });
      // Goes live tomorrow, and is nobody's to read until it does.
      await add("scheduled", "people", { title: "Hidden", status: "draft" });
      await t.nextly.releases.scheduleDocument({
        into: "own",
        document: {
          scopeKind: "collection",
          scopeSlug: "people",
          entryId: linked.scheduled!.id,
          action: "publish",
        },
        title: "Tomorrow",
        at: new Date(Date.now() + 86_400_000),
        timezone: "UTC",
        userId: await seedLiveAuthor(t),
        overrideAccess: true,
      });
      await add("staff-only", "staff", { title: "Hidden" });
      await add("name withheld", "signed", {
        title: "Hidden",
        jobTitle: "Editor",
      });
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** The entry's title as the relationship a visitor reads shows it. */
    async function throughRelationship(name: string): Promise<unknown> {
      const { collection } = linked[name]!;
      const { items } = await t.nextly.find({
        collection: "posts",
        where: { id: { equals: posts[name] } },
        overrideAccess: false,
        depth: 1,
      });
      const value: unknown = (items[0] as Record<string, unknown>)[collection];
      return typeof value === "object" && value !== null
        ? { title: (value as { title?: unknown }).title }
        : undefined;
    }

    describe.each(IN_SCOPE)("with %s in scope", (_, within) => {
      it.each([
        ["public", { title: "Sara" }],
        ["draft", undefined],
        ["scheduled", undefined],
        ["staff-only", undefined],
        ["name withheld", { title: undefined }],
      ])("%s", async (name, shown) => {
        const { collection, id } = linked[name]!;
        const read = await within(() => namedByPost([{ collection, id }]));
        const entry = read[collection]?.[id];

        expect(entry && { title: entry.title }).toEqual(shown);
        expect(await throughRelationship(name)).toEqual(shown);
        // Refused and missing alike: nothing says that the entry exists.
        if (shown === undefined) {
          const none = await within(() =>
            namedByPost([{ collection, id: "no-such-entry" }])
          );
          expect(read).toEqual(none);
        }
      });

      it("never an account, whoever asks", async () => {
        const read = await within(() =>
          namedByPost([{ collection: "users", id: "u1" }])
        );
        expect(read).toEqual({ users: {} });
      });
    });

    // A rule that throws refuses, and a missing collection is a miss: both
    // read as nothing there. A broken hook is a fault, so it is logged.
    it.each([
      ["a hook throws", "broken-hook", undefined, ["broken-hook"]],
      ["the read rule throws", "broken-rule", {}, []],
      ["there is no such collection", "no-such-collection", {}, []],
    ])(
      "are still read from the other collections where %s",
      async (_, broken, held, faults) => {
        const logged = vi
          .spyOn(consoleLogger, "error")
          .mockReturnValue(undefined);
        const { id } = linked.public!;
        const read = await namedByPost([
          { collection: broken, id: "an-id" },
          { collection: "people", id },
        ]);
        const said = logged.mock.calls.map(
          ([, about]) => (about as { collection?: string }).collection
        );
        logged.mockRestore();

        expect(read.people?.[id]?.title).toBe("Sara");
        expect(read[broken]).toEqual(held);
        expect(said).toEqual(faults);
      }
    );

    it.each(IN_SCOPE)(
      "are read through a field group's field only by its own rule, with %s in scope",
      async (_, within) => {
        const { id } = linked.public!;
        const links = { open: id, kept: id };
        const { item: entry } = await t.nextly.create({
          collection: "posts",
          data: {
            title: "In field groups",
            hero: { ...links, badge: links },
            status: "published",
          },
          overrideAccess: true,
        });
        const fields = [
          "hero.kept",
          "hero.open",
          "hero.badge.kept",
          "hero.badge.open",
        ];
        const read = await within(() =>
          readRelatedEntries(
            { source: { kind: "entry", collection: "posts", entry } },
            fields.map(field => ({ field, collection: "people", ids: [id] }))
          )
        );
        expect(Object.keys(read).sort()).toEqual([
          "hero.badge.open",
          "hero.open",
        ]);
        expect(read["hero.badge.open"]?.people?.[id]?.title).toBe("Sara");
      }
    );

    it("are read through a field only while the Public role may read it, whoever asks", async () => {
      const { id } = linked.public!;
      const { roles, rolePermissions } = new ServiceContainer(t.adapter);
      const publicRole = (await roles.findRoleIdBySlug(PUBLIC_ROLE_SLUG))!.id;
      const grant = { action: "read", resource: "signed" };
      const { item: entry } = await t.nextly.create({
        collection: "posts",
        data: { title: "Signed", byline: id, status: "published" },
        overrideAccess: true,
      });
      const byline = () =>
        readRelatedEntries(
          { source: { kind: "entry", collection: "posts", entry } },
          [{ field: "byline", collection: "people", ids: [id] }]
        );
      const named = { byline: { people: { [id]: expect.anything() } } };

      await rolePermissions.addPermissionToRole(publicRole, grant);
      expect(await byline()).toEqual(named);
      await rolePermissions.removePermissionFromRole(publicRole, grant);
      for (const [, within] of IN_SCOPE) {
        expect(await within(byline)).toEqual({});
      }
    });

    /** The page as its route reads it, and whom it names, served and previewed. */
    async function signedBy(
      kind: "entry" | "single",
      id: string,
      draft: boolean
    ): Promise<{ page: Record<string, unknown>; named: boolean[] }> {
      const version = draft
        ? { status: "all" as const, draft: true }
        : { status: "published" as const };
      const as = { overrideAccess: true, depth: 0, ...version };
      const page = (await (kind === "entry"
        ? t.nextly.findByID({ collection: "signed-pages", id, ...as })
        : t.nextly.findSingle({ slug: "about", ...as }))) as Record<
        string,
        unknown
      >;
      const source =
        kind === "entry"
          ? { kind, collection: "signed-pages", entry: page }
          : { kind, slug: "about", document: page };
      const person = linked.public!.id;
      const requests = [
        { field: "author", collection: "people", ids: [person] },
      ];
      const cached = { keyParts: ["a-page"], tags: [] };
      const reads = [
        await cachedRelatedEntries({ source }, requests, cached, undefined),
        await readRelatedEntries({ source }, requests),
      ];
      return {
        page,
        named: reads.map(read => Boolean(read.author?.people?.[person])),
      };
    }

    it.each(["entry", "single"] as const)(
      "are judged on what the %s stores, not on what its read hooks answer, in the version shown",
      async kind => {
        const author = linked.public!.id;
        const save = async (
          anonymous: boolean,
          status?: "published",
          id?: string
        ): Promise<string> => {
          // Naming no status is what holds a change back as pending.
          const data = {
            title: "A page",
            anonymous,
            author,
            ...(status === undefined ? {} : { status }),
          };
          const saved =
            kind === "single"
              ? await t.nextly.updateSingle({
                  slug: "about",
                  data: { ...data, _overwrite: true },
                  overrideAccess: true,
                })
              : id === undefined
                ? await t.nextly.create({
                    collection: "signed-pages",
                    data,
                    overrideAccess: true,
                  })
                : await t.nextly.update({
                    collection: "signed-pages",
                    id,
                    data: { ...data, _overwrite: true },
                    overrideAccess: true,
                  });
          return String(saved.item.id);
        };
        // The route's own read holds the link, and not that it is anonymous.
        const id = await save(true, "published");
        const hidden = await signedBy(kind, id, false);
        expect(hidden.page).toMatchObject({ anonymous: null, author });
        expect(hidden.named).toEqual([false, false]);

        await save(false, "published", id);
        expect((await signedBy(kind, id, false)).named).toEqual([true, true]);

        // A pending change is judged as it is, and the page served as it was.
        await save(true, undefined, id);
        const pending = await signedBy(kind, id, true);
        expect(pending.page._isWorkingDraft).toBe(true);
        expect(pending.named).toEqual([false, false]);
        expect((await signedBy(kind, id, false)).named).toEqual([true, true]);
      }
    );

    it("can be read by that key itself, so the key is what was kept out", async () => {
      const asked = { user: { id: "key-owner" }, overrideAccess: false };
      for (const name of ["public", "staff-only", "name withheld"]) {
        const { collection, id } = linked[name]!;
        const { items } = await runWithCallerScope(KEY, () =>
          t.nextly.find({ collection, where: { id: { equals: id } }, ...asked })
        );
        expect(items, collection).toHaveLength(1);
      }
      // A read of accounts takes its key from the call.
      const accounts = await t.nextly.users.find({ ...asked, actor: KEY });
      expect(accounts.items.length).toBeGreaterThan(0);
    });
  }
);

type Kind = "entry" | "single";
const SINGLES = [
  "home",
  "about-de",
  "team",
  "news",
  "terms",
  "jobs",
  "press",
  "events",
  "awards",
  "stories",
  "guides",
] as const;

describe.each(getConfiguredTestDialects())(
  "the version of a page whose fields are judged (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let author = "";
    let other = "";
    beforeAll(async () => {
      const page = {
        status: true,
        localized: true,
        versions: { drafts: true },
        access: { read: () => true, publish: () => true },
        fields: [
          ...signedPage(true),
          relationship({
            name: "editor",
            relationTo: "people",
            localized: true,
            access: { read: () => true },
          }),
          // Each row says for itself whether its person is named.
          repeater({
            name: "credits",
            fields: [
              checkbox({ name: "kept", localized: true }),
              relationship({
                name: "person",
                relationTo: "people",
                access: { read: ({ data }) => data?.kept !== true },
              }),
            ],
          }),
        ],
      };
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
        localization: { locales: ["en", "de", "fr"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: "people",
            status: true,
            access: { read: () => true },
            fields: [text({ name: "title" })],
          }),
          defineCollection({ slug: "pages", ...page }),
        ],
        // One for each case: a Single keeps what the case before it saved.
        singles: SINGLES.map(slug => defineSingle({ slug, ...page })),
      });
      const add = async (title: string) => {
        const { item } = await t.nextly.create({
          collection: "people",
          data: { title, status: "published" },
          overrideAccess: true,
        });
        return String(item.id);
      };
      author = await add("Sara");
      other = await add("Omar");
    }, 180_000);
    afterAll(async () => {
      await t?.destroy();
    });

    const write = async (
      kind: Kind,
      data: Record<string, unknown>,
      id?: string,
      locale = "en",
      slug: string = SINGLES[0]
    ): Promise<string> => {
      const all = { locale, overrideAccess: true };
      const first = { title: "A page", author, ...data };
      const saved = await (kind === "single"
        ? t.nextly.updateSingle({
            ...all,
            slug,
            data: { ...(id === undefined ? first : data), _overwrite: true },
          })
        : id === undefined
          ? t.nextly.create({ ...all, collection: "pages", data: first })
          : t.nextly.update({
              ...all,
              collection: "pages",
              id,
              data: { ...data, _overwrite: true },
            }));
      return String(saved.item.id);
    };
    /**
     * The page in `locale` as its route reads it, for a visitor or through a
     * preview link, or in English where German is not published ("fallback"),
     * or by a fallback of the route's own ("in French"),
     * and whether each of the two reads names its author.
     */
    const shown = async (
      kind: Kind,
      id: string,
      locale: string,
      link: "served" | "fallback" | "in French" | "preview",
      slug: string = SINGLES[0],
      servedAs = locale
    ) => {
      const as = {
        locale,
        depth: 0,
        overrideAccess: true,
        ...(link === "preview"
          ? { status: "all" as const, draft: true }
          : {
              status: "published" as const,
              wholeDocumentFallback: link !== "served",
              ...(link === "in French" ? { fallbackLocale: "fr" } : {}),
            }),
      };
      const page = (await (kind === "single"
        ? t.nextly.findSingle({ slug, ...as })
        : t.nextly.findByID({ collection: "pages", id, ...as }))) as Record<
        string,
        unknown
      >;
      expect(page).toMatchObject({ anonymous: null, author });
      const source =
        kind === "single"
          ? { kind, slug, document: page }
          : { kind, collection: "pages", entry: page };
      const requests = [
        { field: "author", collection: "people", ids: [author] },
      ];
      const cached = { keyParts: [id], tags: [] };
      const on = { locale: servedAs, source };
      const reads = [
        await cachedRelatedEntries(on, requests, cached, undefined),
        ...(link !== "preview" ? [] : [await readRelatedEntries(on, requests)]),
      ];
      const named = reads.map(read => Boolean(read.author?.people?.[author]));
      return { page, named: [...new Set(named)] };
    };

    describe.each<Kind>(["entry", "single"])(
      "of a page kept as its %s",
      kind => {
        it.each([
          ["says", true, SINGLES[1]],
          ["does not say", false, SINGLES[2]],
        ])(
          // Named only where both allow it: a route can show the published
          // language under the name of one not published yet, which would else
          // be judged by a draft no visitor sees.
          "is the saved one of a language not published yet and the published one together, where the saved one %s to name nobody and the other differs",
          async (_, anonymous, slug) => {
            const id = await write(
              kind,
              { anonymous: !anonymous, status: "published" },
              undefined,
              "en",
              slug
            );
            const german = { title: "Eine Seite", anonymous, status: "draft" };
            await write(kind, german, id, "de", slug);
            expect(
              (await shown(kind, id, "de", "preview", slug)).named
            ).toEqual([false]);
            expect((await shown(kind, id, "en", "served", slug)).named).toEqual(
              [anonymous]
            );
            // A route that shows English until German is published.
            const fallback = await shown(kind, id, "de", "fallback", slug);
            expect(fallback.page._locale).toBe("en");
            expect(fallback.named).toEqual([anonymous]);
          }
        );

        it.each([
          ["the published language", true, SINGLES[5]],
          ["the draft", false, SINGLES[6]],
        ])(
          "names nobody on a page read in one language and served as another not published, where %s says so",
          async (_, anonymous, slug) => {
            const id = await write(
              kind,
              { anonymous, status: "published" },
              undefined,
              "en",
              slug
            );
            const german = {
              title: "Eine Seite",
              anonymous: !anonymous,
              status: "draft",
            };
            await write(kind, german, id, "de", slug);
            const { page, named } = await shown(
              kind,
              id,
              "en",
              "served",
              slug,
              "de"
            );
            expect(page._locale).toBeUndefined();
            expect(named).toEqual([false]);
          }
        );

        it.each([
          [
            "a row's person the published language keeps back",
            "credits.0.person",
            SINGLES[7],
            (person: string) => ({
              published: { credits: [{ kept: true, person }] },
              draft: { credits: [{ kept: false, person }] },
            }),
          ],
          [
            "a person only the draft links to",
            "editor",
            SINGLES[8],
            (person: string) => ({
              published: { editor: other },
              draft: { editor: person },
            }),
          ],
        ])(
          "names nobody by a language not published yet: %s",
          async (_, field, slug, holds) => {
            const { published, draft } = holds(author);
            const id = await write(
              kind,
              { ...published, status: "published" },
              undefined,
              "en",
              slug
            );
            const german = { title: "Eine Seite", ...draft, status: "draft" };
            await write(kind, german, id, "de", slug);
            const source =
              kind === "single"
                ? { kind, slug, document: { id } }
                : { kind, collection: "pages", entry: { id } };
            const read = await cachedRelatedEntries(
              { locale: "de", source },
              [{ field, collection: "people", ids: [author] }],
              { keyParts: [id], tags: [] },
              undefined
            );
            expect(JSON.stringify(read)).not.toContain("Sara");
          }
        );

        it.each([
          ["says", true, SINGLES[9]],
          ["does not say", false, SINGLES[10]],
        ])(
          "is the language the page says it was read in, where it %s to name nobody and the site's own fallback differs",
          async (_, anonymous, slug) => {
            const id = await write(
              kind,
              { anonymous: !anonymous, status: "published" },
              undefined,
              "en",
              slug
            );
            const french = {
              title: "Une page",
              anonymous,
              status: "published",
            };
            await write(kind, french, id, "fr", slug);
            const { page, named } = await shown(
              kind,
              id,
              "de",
              "in French",
              slug
            );
            expect(page._locale).toBe("fr");
            expect(named).toEqual([!anonymous]);
          }
        );

        it.each([
          ["that language", "anonymous", SINGLES[3]],
          ["every language", "unsigned", SINGLES[4]],
        ])(
          "is the published one served, and in a preview the change pending in %s",
          async (_, field, slug) => {
            const live = { anonymous: false, unsigned: false };
            const id = await write(
              kind,
              { ...live, status: "published" },
              undefined,
              "en",
              slug
            );
            const german = {
              title: "Eine Seite",
              ...live,
              status: "published",
            };
            await write(kind, german, id, "de", slug);
            await write(kind, { [field]: true }, id, "de", slug);
            for (const locale of ["de", "en"]) {
              const { named } = await shown(kind, id, locale, "served", slug);
              expect(named).toEqual([true]);
            }
            const preview = await shown(kind, id, "de", "preview", slug);
            expect(preview.page._isWorkingDraft).toBe(true);
            expect(preview.named).toEqual([false]);
            // English shows the change only where it is one of every language.
            const other = await shown(kind, id, "en", "preview", slug);
            expect(other.named).toEqual([other.page.unsigned !== true]);
          }
        );
      }
    );

    it("is the one a due release publishes, before its rows say so", async () => {
      const release = await t.nextly.releases.create({ title: "Due" });
      const userId = await seedLiveAuthor(t);
      const ids: string[] = [];
      for (const anonymous of [false, true]) {
        const id = await write("entry", { anonymous, status: "draft" });
        ids.push(id);
        await t.nextly.releases.addMember({
          releaseId: release.id,
          scopeKind: "collection",
          scopeSlug: "pages",
          entryId: id,
          locale: null,
          action: "publish",
          userId,
        });
      }
      await scheduleAsItStands(
        new ReleasesRepository(t.adapter),
        release.id,
        new Date("2020-01-01T00:00:00Z"),
        "UTC"
      );
      const [open = "", kept = ""] = ids;
      const served = await shown("entry", open, "en", "served");
      expect(served.page.status).toBe("draft");
      expect(served.named).toEqual([true]);
      expect((await shown("entry", kept, "en", "served")).named).toEqual([
        false,
      ]);
    });
  }
);
