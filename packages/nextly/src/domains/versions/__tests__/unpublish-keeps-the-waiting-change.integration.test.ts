/**
 * What happens to a change that waits on a published document when the document is taken offline, on
 * every dialect, for an entry and a Single, translated or not.
 *
 * Taking a document offline moves its status and nothing else. The change goes on waiting: the
 * editor shows it whole, later saves are added to it, and the next publish puts all of it live. It
 * never stops the take-down, whatever it holds.
 *
 * The plausible broken implementations: folding the change, or the part of it that belongs to the
 * language, into the document's row, which loses the text of a row the change added and refuses the
 * take-down where another entry has taken a value it holds; and writing a later save to the row
 * while the change still waits over it, which hides the save and publishes the older change.
 *
 * Every take-down is checked to have happened, and every change to be waiting before it: a document
 * nothing waits on, or one still published, would pass most of these.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  repeater,
  text,
} from "../../../config";
import { Nextly } from "../../../direct-api/nextly";
import { seedPermissionsAndRolePresets } from "../../../init/seed-permissions";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import type { CollectionEntryService } from "../../../services/collections/collection-entry-service";
import { WITHOUT_REVIEW_KEY } from "../../collections/services/save-door-gate";
import { editorial } from "../../workflows/__tests__/helpers/step-workflows";

// Changes kept by part, as every installation keeps them.
perLanguageStorageSuite();

type Doc = Record<string, unknown>;
type Kind = "entry" | "Single";
type Method = "GET" | "POST" | "PATCH" | "DELETE";
interface Answer {
  status: number;
  json: Doc;
  doc: Doc;
}

/** How many Singles each type declares: a Single is one document, and every case takes its own. */
const SINGLES = 32;

/** The entry or Single types, each translated or not. */
const TYPES: [string, Kind, boolean][] = [
  ["an untranslated entry", "entry", false],
  ["a translated entry", "entry", true],
  ["an untranslated Single", "Single", false],
  ["a translated Single", "Single", true],
];

const contentFields = (localized: boolean) => {
  const own = localized ? { localized: true } : {};
  return [
    text({ name: "title", ...own }),
    text({ name: "note" }),
    number({ name: "price" }),
    group({
      name: "box",
      fields: [
        text({ name: "s", ...own }),
        repeater({ name: "parts", fields: [text({ name: "s", ...own })] }),
      ],
    }),
    repeater({
      name: "lines",
      fields: [number({ name: "n" }), text({ name: "s", ...own })],
    }),
    fieldGroup({ name: "hero", component: "hero" }),
    fieldGroup({ name: "heroes", component: "hero", repeatable: true }),
  ];
};

/** One value for every field, told apart by `mark`, with a row for each of `rows`. */
const content = (mark: string, price: number, rows = [mark]): Doc => ({
  title: `title ${mark}`,
  note: `note ${mark}`,
  price,
  box: {
    s: `box ${mark}`,
    parts: rows.map(row => ({ s: `box part ${row}` })),
  },
  lines: rows.map((row, n) => ({ n, s: `line ${row}` })),
  hero: { s: `hero ${mark}` },
  heroes: rows.map(row => ({ s: `one of many ${row}` })),
});

/** The content fields of a document as `content` writes them: no ids, no other key. */
function contentOf(doc: Doc): Doc {
  const box = (doc.box ?? {}) as Doc;
  const texts = (rows: unknown) =>
    ((rows ?? []) as Doc[]).map(row => ({ s: row.s }));
  return {
    title: doc.title,
    note: doc.note,
    price: doc.price,
    box: { s: box.s, parts: texts(box.parts) },
    lines: ((doc.lines ?? []) as Doc[]).map(row => ({ n: row.n, s: row.s })),
    hero: { s: ((doc.hero ?? {}) as Doc).s },
    heroes: texts(doc.heroes),
  };
}

const LIVE = content("live", 5);
const WAITING = content("waiting", 7);
const LATER = content("later", 9);

/** A site with several languages, and one that configures none. */
const SITES: [string, boolean][] = [
  ["with languages", true],
  ["without languages", false],
];

describeEachDialect("a take-down keeps the waiting change", dialect => {
  describe.each(SITES)("on a site %s", (_site, languages) =>
    suite(dialect, languages)
  );
});

function suite(dialect: TestDialect, languages: boolean): void {
  const types = TYPES.filter(([, , localized]) => languages || !localized);
  const entryTypes = types.filter(([, kind]) => kind === "entry");
  let t: TestNextly;
  let editor: string;
  let readerKey: string;
  let page: Nextly;
  let send: (
    method: Method,
    path: string,
    body?: Doc,
    key?: string
  ) => Promise<Answer>;
  const used = { plain: 0, translated: 0 };

  beforeAll(async () => {
    const kept = {
      status: true,
      versions: { drafts: true },
      access: { read: () => true },
    };
    t = await createTestNextly({
      dialect,
      ...(languages
        ? {
            localization: { locales: ["en", "de", "fr"], defaultLocale: "en" },
          }
        : {}),
      fieldGroups: [
        defineFieldGroup({ slug: "hero", fields: [text({ name: "s" })] }),
      ],
      collections: [
        ...(languages ? [false, true] : [false]).map(localized =>
          defineCollection({
            slug: localized ? "translated" : "plain",
            ...kept,
            localized,
            fields: [
              ...contentFields(localized),
              text({ name: "code", unique: true }),
              text({
                name: "guarded",
                access: { update: ({ req }) => req.user?.id === editor },
              }),
            ],
          })
        ),
      ],
      singles: (languages ? [false, true] : [false]).flatMap(localized =>
        Array.from({ length: SINGLES }, (_, at) =>
          defineSingle({
            slug: `${localized ? "translated" : "plain"}-${at}`,
            ...kept,
            localized,
            fields: contentFields(localized),
          })
        )
      ),
    } as Parameters<typeof createTestNextly>[0]);
    editor = await superAdminUser(t, "editor");
    const editorKey = await keyOf(editor);
    const types = languages ? ["plain", "translated"] : ["plain"];
    readerKey = await keyOf(
      await userWhoMay(t, "reader", "read", [
        ...types,
        ...types.flatMap(type =>
          Array.from({ length: SINGLES }, (_, at) => `${type}-${at}`)
        ),
      ])
    );
    // The page a visitor opens, with nobody signed in.
    await seedPermissionsAndRolePresets();
    page = new Nextly({ overrideAccess: false });
    const handlers = createDynamicHandlers();
    send = async (method, path, body, key = editorKey) => {
      const response = await handlers[method](
        new Request(`http://localhost/api/${path}`, {
          method,
          headers: {
            origin: "http://localhost",
            "content-type": "application/json",
            authorization: `Bearer ${key}`,
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
        { params: Promise.resolve({ params: path.split("?")[0].split("/") }) }
      );
      const json = (await response.json()) as Doc;
      return {
        status: response.status,
        json,
        doc: (json.item ?? json.data ?? json) as Doc,
      };
    };
  }, 120_000);

  afterAll(() => t?.destroy());

  async function keyOf(user: string): Promise<string> {
    const { key } = await t.getService("apiKeyService").createApiKey(user, {
      name: `key ${user}`,
      tokenType: "full-access",
      expiresIn: "unlimited",
    });
    return key;
  }

  /** One document of its own, and the requests the editor makes of it. */
  async function document(kind: Kind, localized: boolean, live: Doc = LIVE) {
    const type = localized ? "translated" : "plain";
    const ok = async (answer: Promise<Answer>): Promise<Doc> => {
      const { status, json, doc } = await answer;
      expect(status, JSON.stringify(json)).toBeLessThan(300);
      return doc;
    };
    const query = (locale: string, more = "") =>
      localized
        ? `?locale=${locale}&fallback-locale=none${more}`
        : more.replace("&", "?");
    let path = "";
    if (kind === "entry") {
      const made = await ok(
        send("POST", `collections/${type}/entries${query("en")}`, {
          slug: `d-${randomUUID()}`,
          ...live,
          status: "published",
        })
      );
      path = `collections/${type}/entries/${String(made.id)}`;
    } else {
      path = `singles/${type}-${used[type]++}`;
      await ok(
        send("PATCH", path + query("en"), {
          ...live,
          status: "published",
          _overwrite: true,
        })
      );
    }
    const patch = (body: Doc, locale = "en", key?: string) =>
      send("PATCH", path + query(locale), { ...body, _overwrite: true }, key);
    const inEditor = (locale = "en") =>
      ok(send("GET", path + query(locale, "&draft=true&status=all&depth=0")));
    const made = {
      path,
      ok,
      patch,
      inEditor,
      id: "",
      /** One request with just this body: nothing is said about overwriting. */
      send: (body: Doc, locale = "en") =>
        ok(send("PATCH", path + query(locale), body)),
      /** The document read with no draft asked for, live or not. */
      stored: () =>
        ok(send("GET", path + query("en", "&draft=false&status=all&depth=0"))),
      save: (body: Doc, locale = "en") => ok(patch(body, locale)),
      publish: (locale = "en") => ok(patch({ status: "published" }, locale)),
      /**
       * What the public page is served: the document, or null where it is offline. A visitor and a
       * person who may only read are served the same, and asking for the draft shows neither more.
       */
      visitor: async (locale = "en"): Promise<Doc | null> => {
        const byRequest = async (more: string) => {
          const { status, doc } = await send(
            "GET",
            path + query(locale, `&depth=0${more}`),
            undefined,
            readerKey
          );
          if (status !== 200) expect(status).toBe(404);
          return status === 200 ? doc : null;
        };
        const byPage = async (more: Doc) => {
          const asked = {
            depth: 0,
            ...(localized ? { locale, fallbackLocale: false } : {}),
            ...more,
          };
          const { scopeKind, scopeSlug } = scopeOf(path);
          try {
            return (await (scopeKind === "single"
              ? page.findSingle({ slug: scopeSlug, ...asked } as never)
              : page.findByID({
                  collection: scopeSlug,
                  id: path.split("/")[3],
                  ...asked,
                } as never))) as unknown as Doc | null;
          } catch (error) {
            expect(error).toMatchObject({ code: "NOT_FOUND" });
            return null;
          }
        };
        const [served, ...others] = [
          await byRequest(""),
          await byRequest("&draft=false"),
          await byRequest("&draft=true"),
          await byPage({}),
          await byPage({ draft: false }),
          await byPage({ draft: true }),
        ];
        for (const other of others) {
          expect(other === null).toBe(served === null);
          if (served && other) {
            expect(other.status).toBe("published");
            expect(contentOf(other)).toEqual(contentOf(served));
          }
        }
        return served;
      },
      discard: (part?: "shared") =>
        ok(
          send(
            "DELETE",
            `${path}/versions/working-draft${query(
              "en",
              `&_overwrite=true${part ? `&part=${part}` : ""}`
            )}`
          )
        ),
      /** Holds `change` on the live document, which goes on showing what it showed. */
      wait: async (change: Doc) => {
        await ok(patch(change));
        const shown = await inEditor();
        expect(shown._isWorkingDraft).toBe(true);
        expect(contentOf((await made.visitor())!)).toEqual(LIVE);
        return shown;
      },
    };
    made.id = String((await inEditor()).id);
    return made;
  }
  type Made = Awaited<ReturnType<typeof document>>;

  /** The document's slug, and its kind as a release names it. */
  const scopeOf = (path: string) => ({
    scopeKind: path.startsWith("singles/")
      ? ("single" as const)
      : ("collection" as const),
    scopeSlug: path.split("/")[1],
  });

  /** A release of its own that moves the whole document, not run yet. */
  async function releaseOf(made: Made, action: "publish" | "unpublish") {
    const { id } = await t.nextly.releases.create({
      title: `${action} ${made.path}`,
      overrideAccess: true,
    } as never);
    await t.nextly.releases.addMember({
      releaseId: id,
      ...scopeOf(made.path),
      entryId: made.id,
      locale: null,
      action,
      userId: editor,
      overrideAccess: true,
    } as never);
    return id;
  }
  const release = async (made: Made, action: "publish" | "unpublish") =>
    t.nextly.releases.publishNow({
      id: await releaseOf(made, action),
      userId: editor,
      overrideAccess: true,
    } as never);

  /** The list an entry's path is in. */
  const listOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

  /** Every way a document is taken offline. */
  const DOORS: [string, (made: Made) => Promise<unknown>][] = [
    [
      // As the editor sends it: the status, with the version the page was read at.
      "Unpublish",
      async made => {
        const { _rev } = await made.inEditor();
        expect(typeof _rev).toBe("string");
        await made.send({ status: "draft", _rev });
      },
    ],
    [
      "a bulk Unpublish",
      async made => {
        const { _rev } = await made.inEditor();
        const answer = await made.ok(
          send("POST", `${listOf(made.path)}/bulk-update`, {
            ids: [made.id],
            data: { status: "draft" },
            revs: { [made.id]: _rev },
          })
        );
        expect(answer.errors ?? []).toEqual([]);
      },
    ],
    [
      "Take offline",
      made =>
        made.ok(
          send("POST", `${made.path}/unpublish`, {
            locales: "all",
            _overwrite: true,
          })
        ),
    ],
    ["a release", made => release(made, "unpublish")],
  ];

  describe.each(DOORS)("by %s", (door, takeDown) => {
    // A list of Singles is never unpublished at once.
    const its = door === "a bulk Unpublish" ? entryTypes : types;
    const offline = async (made: Made) => {
      await takeDown(made);
      expect(await made.visitor()).toBeNull();
      // Nor in a list of the published ones, and a read that asks for no draft holds what was live.
      if (!made.path.startsWith("singles/")) {
        const listed = await send(
          "GET",
          `${listOf(made.path)}?limit=500&depth=0`,
          undefined,
          readerKey
        );
        expect(listed.status).toBe(200);
        expect(JSON.stringify(listed.json)).not.toContain(made.id);
      }
      expect(contentOf(await made.stored())).toEqual(LIVE);
    };

    it.each(its)(
      "goes on in the waiting change, which the next publish puts live: %s",
      async (_name, kind, localized) => {
        const made = await document(kind, localized);
        await made.wait(WAITING);

        await offline(made);
        expect(contentOf(await made.inEditor())).toEqual(WAITING);

        // The editor saves a draft that isn't live with its status, a script without one.
        await made.save({ ...LATER, status: "draft" });
        expect(contentOf(await made.inEditor())).toEqual(LATER);
        await made.save({ note: "note last" });
        const last = { ...LATER, note: "note last" };
        expect(contentOf(await made.inEditor())).toEqual(last);
        expect(await made.visitor()).toBeNull();

        await made.publish();
        expect(contentOf((await made.visitor())!)).toEqual(last);
        const after = await made.inEditor();
        expect(contentOf(after)).toEqual(last);
        expect(after._isWorkingDraft).not.toBe(true);
      }
    );

    it.each(its)(
      "keeps the texts of rows the change added, and publishes them at once: %s",
      async (_name, kind, localized) => {
        const made = await document(kind, localized);
        const added = content("waiting", 7, ["live", "added"]);
        await made.wait(added);

        await offline(made);
        expect(contentOf(await made.inEditor())).toEqual(added);

        await made.publish();
        expect(contentOf((await made.visitor())!)).toEqual(added);
      }
    );
  });

  // What a request may name beside the status without writing a value of its own.
  it.each(types)(
    "keeps the change whatever the request says about itself: %s",
    async (_name, kind, localized) => {
      const made = await document(kind, localized);
      await made.wait(WAITING);
      const { _rev, id, updatedAt } = await made.inEditor();

      await made.send({
        status: "draft",
        _rev,
        _overwrite: true,
        _restoredFrom: { title: 1 },
        id,
        updatedAt,
      });

      expect(await made.visitor()).toBeNull();
      expect(contentOf(await made.stored())).toEqual(LIVE);
      expect(contentOf(await made.inEditor())).toEqual(WAITING);
    }
  );

  // What the change holds can't keep a document online.
  it.each(
    entryTypes.flatMap(([name, , localized]) =>
      ["slug", "code"].map((field): [string, boolean, string] => [
        `${name}, its ${field}`,
        localized,
        field,
      ])
    )
  )(
    "takes an entry down whose change holds what another entry took since: %s",
    async (_name, localized, field) => {
      const made = await document("entry", localized);
      const value = `taken-${field}`;
      await made.wait({ ...WAITING, [field]: value });
      const other = await document("entry", localized, {
        ...LIVE,
        [field]: value,
      });
      expect((await other.visitor())![field]).toBe(value);

      await made.save({ status: "draft" });

      expect(await made.visitor()).toBeNull();
      const shown = await made.inEditor();
      expect(contentOf(shown)).toEqual(WAITING);
      expect(shown[field]).toBe(value);
      // The value is judged where it would go live, and goes on waiting there.
      expect((await made.patch({ status: "published" })).status).toBe(409);
      expect(await made.visitor()).toBeNull();
      expect((await made.inEditor())[field]).toBe(value);
    }
  );

  it.each(entryTypes)(
    "is made by a person who may not write what waits: %s",
    async (_name, _kind, localized) => {
      const made = await document("entry", localized);
      await made.wait({ ...WAITING, guarded: "secret" });
      const person = await userWhoMay(t, `ann-${made.id}`, "update", [
        scopeOf(made.path).scopeSlug,
      ]);
      for (const action of ["read", "unpublish"]) {
        await grantTo(t, person, action, [scopeOf(made.path).scopeSlug]);
      }

      const down = await made.patch(
        { status: "draft" },
        "en",
        await keyOf(person)
      );

      expect(down.status, JSON.stringify(down.json)).toBe(200);
      expect(await made.visitor()).toBeNull();
      expect((await made.inEditor()).guarded).toBe("secret");
    }
  );

  // Three languages: English, which stays live, German, and French, which was never written.
  it.each(types.filter(([, , localized]) => localized))(
    "takes one of several languages down: %s",
    async (_name, kind) => {
      const made = await document(kind, true);
      const german = async () => {
        const { title, price } = await made.inEditor("de");
        return { title, price };
      };
      await made.save({ title: "Titel", status: "published" }, "de");
      const waiting = { title: "Titel wartet", price: WAITING.price };
      await made.save(waiting, "de");
      expect(await german()).toEqual(waiting);
      expect((await made.visitor("de"))!.title).toBe("Titel");

      await made.save({ status: "draft" }, "de");

      expect(await made.visitor("de")).toBeNull();
      expect(await made.visitor("fr")).toBeNull();
      expect(contentOf((await made.visitor())!)).toEqual(LIVE);
      expect(await german()).toEqual(waiting);

      const later = { title: "Titel danach", price: LATER.price };
      await made.save({ ...later, status: "draft" }, "de");
      expect(await german()).toEqual(later);
      // The shared value goes on waiting for a publish: English shows what it showed.
      expect(contentOf((await made.visitor())!)).toEqual(LIVE);

      await made.publish("de");
      const live = (await made.visitor("de"))!;
      expect({ title: live.title, price: live.price }).toEqual(later);
      expect(contentOf((await made.visitor())!)).toEqual({
        ...LIVE,
        price: LATER.price,
      });
      expect(await made.visitor("fr")).toBeNull();
    }
  );

  // A change that waits in German: published there, or taken offline since.
  describe.skipIf(!languages).each([
    ["published", false],
    ["offline", true],
  ])("with a change waiting in a second language, %s there", (_there, down) => {
    const translated = types.filter(([, , localized]) => localized);
    const heldInGerman = async (kind: Kind) => {
      const made = await document(kind, true);
      await made.save({ title: "Titel", status: "published" }, "de");
      await made.save({ title: "Titel wartet" }, "de");
      if (down) await made.save({ status: "draft" }, "de");
      expect((await made.inEditor("de")).title).toBe("Titel wartet");
      expect((await made.visitor("de"))?.title).toBe(
        down ? undefined : "Titel"
      );
      expect(contentOf((await made.visitor())!)).toEqual(LIVE);
      return made;
    };

    it.each(
      translated.flatMap(([name, kind]) =>
        (
          [
            [
              "every language by one request",
              made =>
                made.ok(
                  send("PATCH", `${made.path}?locale=*`, {
                    status: "draft",
                    _overwrite: true,
                  })
                ),
            ],
            [
              "Take offline",
              DOORS.find(([door]) => door === "Take offline")![1],
            ],
            ["a release", made => release(made, "unpublish")],
          ] as [string, (made: Made) => Promise<unknown>][]
        ).map(([door, takeDown]) => ({ name, kind, door, takeDown }))
      )
    )(
      "takes the whole document down: $name, $door",
      async ({ kind, takeDown }) => {
        const made = await heldInGerman(kind);

        await takeDown(made);

        for (const locale of ["en", "de", "fr"]) {
          expect(await made.visitor(locale)).toBeNull();
        }
        expect((await made.inEditor("de")).title).toBe("Titel wartet");
        expect(contentOf(await made.inEditor())).toEqual(LIVE);
        await made.publish("de");
        expect((await made.inEditor("de")).title).toBe("Titel wartet");
        expect((await made.inEditor("de"))._isWorkingDraft).not.toBe(true);
      }
    );

    // A request for every language carries the status alone.
    it.each(
      translated.flatMap(([name, kind]) =>
        [{ status: "draft" }, {}].map(status => ({
          name,
          kind,
          status,
          says: "status" in status ? "with" : "without",
        }))
      )
    )(
      "refuses values for every language $says a status, changing nothing: $name",
      async ({ kind, status }) => {
        const made = await heldInGerman(kind);
        const answer = await send("PATCH", `${made.path}?locale=*`, {
          title: "title everywhere",
          price: 11,
          ...status,
          _overwrite: true,
        });
        expect(answer.status).toBe(400);
        expect(contentOf((await made.visitor())!)).toEqual(LIVE);
        expect((await made.inEditor("de")).title).toBe("Titel wartet");
        expect(contentOf(await made.inEditor())).toEqual(LIVE);
      }
    );

    // Going live is still for somebody to decide, language by language.
    it.each(translated)(
      "is not published whole by a release, which names the language: %s",
      async (_name, kind) => {
        const made = await heldInGerman(kind);
        const { hard } = await t.nextly.releases.readiness({
          releaseId: await releaseOf(made, "publish"),
        });
        expect(hard).toEqual([
          expect.objectContaining({
            code: "DRAFT_HELD_IN_LOCALE",
            detail: { locales: ["de"] },
          }),
        ]);
        await expect(release(made, "publish")).rejects.toThrow();
        expect((await made.inEditor("de")).title).toBe("Titel wartet");
      }
    );
  });

  // Server code's own doors, which save in a transaction of their caller's or many at once.
  it.each(
    entryTypes.flatMap(([name, , localized]) =>
      (["updateEntryInTransaction", "updateEntries"] as const).map(
        door => [name, door, localized] as const
      )
    )
  )(
    "adds a save by server code to the change: %s, %s",
    async (_name, door, localized) => {
      const made = await document("entry", localized);
      await made.wait(WAITING);
      await made.save({ status: "draft" });
      const service = t
        .getService("collectionsHandler")
        .getEntryService() as CollectionEntryService;
      const collectionName = scopeOf(made.path).scopeSlug;
      const data = { note: "note later", price: LATER.price, _overwrite: true };

      if (door === "updateEntries") {
        await service.updateEntries({ collectionName, overrideAccess: true }, [
          { id: made.id, data },
        ]);
      } else {
        await t.adapter.transaction(tx =>
          service.updateEntryInTransaction(
            tx as never,
            { collectionName, entryId: made.id, overrideAccess: true },
            data
          )
        );
      }

      const later = { ...WAITING, note: "note later", price: LATER.price };
      expect(contentOf(await made.stored())).toEqual(LIVE);
      expect(contentOf(await made.inEditor())).toEqual(later);

      // Published by the call that takes the change along.
      const collection = collectionName;
      const current = (await t.nextly.findByID({
        collection,
        id: made.id,
        status: "all",
        draft: true,
      } as never)) as unknown as Doc;
      await t.nextly.update({
        collection,
        id: made.id,
        data: { status: "published", _rev: current._rev },
      } as never);
      expect(contentOf((await made.visitor())!)).toEqual(later);
    }
  );

  it.each(types)(
    "discards the change of an offline document, back to what was live: %s",
    async (_name, kind, localized) => {
      const made = await document(kind, localized);
      await made.wait(WAITING);
      await made.save({ status: "draft" });
      expect(contentOf(await made.inEditor())).toEqual(WAITING);

      await made.discard();
      // A translated document's shared values wait apart from a language's: an entry discards them
      // on their own, and a Single keeps them waiting.
      if (localized) {
        const left = await made.inEditor();
        expect([left.title, left.price]).toEqual([LIVE.title, WAITING.price]);
        if (kind === "entry") await made.discard("shared");
      }
      if (kind === "entry" || !localized) {
        const left = await made.inEditor();
        expect(contentOf(left)).toEqual(LIVE);
        expect(left._isWorkingDraft).not.toBe(true);
      }
      expect(await made.visitor()).toBeNull();
      await made.save({ ...LATER, status: "draft" });
      expect(contentOf(await made.inEditor())).toEqual(LATER);
      await made.publish();
      expect(contentOf((await made.visitor())!)).toEqual(LATER);
    }
  );

  // A document saved offline before saves went on in the change: its row holds a later save than
  // the change that waits over it.
  describe("with a later save beneath the waiting change", () => {
    const beneath = async (kind: Kind, localized: boolean) => {
      const made = await document(kind, localized);
      await made.wait({ price: WAITING.price });
      await made.save({ status: "draft" });
      const { scopeSlug } = scopeOf(made.path);
      const table =
        kind === "entry"
          ? `dc_${scopeSlug}`
          : `single_${scopeSlug.replaceAll("-", "_")}`;
      const row = {
        and: [{ column: "id", op: "=" as const, value: made.id }],
      };
      await t.adapter.update(table, { price: LATER.price }, row);
      const [stored] = await t.adapter.select<Doc>(table, { where: row });
      expect(Number(stored.price)).toBe(LATER.price);
      expect((await made.inEditor()).price).toBe(WAITING.price);
      return made;
    };

    it.each(
      types.filter(([, kind, localized]) => kind === "entry" || !localized)
    )("discard brings it back: %s", async (_n, kind, localized) => {
      const made = await beneath(kind, localized);
      await made.discard(localized ? "shared" : undefined);
      expect((await made.inEditor()).price).toBe(LATER.price);
      await made.publish();
      expect((await made.visitor())!.price).toBe(LATER.price);
    });

    it.each(types)(
      "a save goes on in the change: %s",
      async (_n, kind, localized) => {
        const made = await beneath(kind, localized);
        await made.save({ ...LATER, price: 11, status: "draft" });
        const saved = { ...LATER, price: 11 };
        expect(contentOf(await made.inEditor())).toEqual(saved);
        await made.publish();
        expect(contentOf((await made.visitor())!)).toEqual(saved);
      }
    );

    it.each(types)(
      "publish puts the change live: %s",
      async (_n, kind, localized) => {
        const made = await beneath(kind, localized);
        await made.publish();
        expect((await made.visitor())!.price).toBe(WAITING.price);
      }
    );
  });

  // A version restored is what the person asked to go on from, whatever waited before it.
  it.each(types)(
    "shows and publishes a version restored on an offline document: %s",
    async (_name, kind, localized) => {
      const made = await document(kind, localized);
      await made.wait(WAITING);
      await made.save({ status: "draft" });
      const versions = await send("GET", `${made.path}/versions?limit=50`);
      const first = Math.min(
        ...((versions.json.items ?? versions.json.data) as Doc[]).map(v =>
          Number(v.versionNo)
        )
      );
      await made.ok(
        send("POST", `${made.path}/versions/${first}/restore`, {
          _overwrite: true,
        })
      );
      expect(await made.visitor()).toBeNull();
      expect(contentOf(await made.inEditor())).toEqual(LIVE);
      await made.publish();
      expect(contentOf((await made.visitor())!)).toEqual(LIVE);
    }
  );

  it.each(types)(
    "records and announces what was live, not what waits: %s",
    async (_name, kind, localized) => {
      const made = await document(kind, localized);
      await made.wait(WAITING);
      const before = new Set(
        (await t.adapter.select<{ id: string }>("nextly_events", {})).map(
          each => each.id
        )
      );

      await made.save({ status: "draft" });

      const told = (
        await t.adapter.select<{ id: string; type: string; payload: unknown }>(
          "nextly_events",
          {}
        )
      ).filter(each => !before.has(each.id));
      expect(told.map(each => each.type)).toContain(
        kind === "entry" ? "entry.unpublished" : "single.unpublished"
      );
      expect(JSON.stringify(told)).not.toContain("waiting");
      const { json } = await send("GET", `${made.path}/versions?limit=50`);
      const newest = Math.max(
        ...((json.items ?? json.data) as Doc[]).map(v => Number(v.versionNo))
      );
      const version = await made.ok(
        send("GET", `${made.path}/versions/${newest}`)
      );
      expect(version.status).toBe("draft");
      expect(JSON.stringify(version.snapshot)).not.toContain("waiting");
    }
  );
}

// Where a workflow is attached, an entry's take-down writes its language's waiting change into it.
describeEachDialect("a take-down under a workflow", dialect => {
  let t: TestNextly;
  const secret = "not for the author";

  beforeAll(async () => {
    const reviewed = {
      status: true,
      versions: { drafts: true },
      workflow: editorial,
    };
    const fields = [
      text({ name: "title", localized: true }),
      number({ name: "price" }),
      text({
        name: "guarded",
        access: { update: ({ req }) => req.user?.id !== "author" },
      }),
    ];
    t = await createTestNextly({
      dialect,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      collections: [false, true].map(localized =>
        defineCollection({
          slug: localized ? "translated" : "plain",
          localized,
          ...reviewed,
          fields,
        })
      ),
      singles: [false, true].map(localized =>
        defineSingle({
          slug: localized ? "one-translated" : "one-plain",
          localized,
          ...reviewed,
          fields,
        })
      ),
    } as Parameters<typeof createTestNextly>[0]);
  }, 60_000);

  afterAll(() => t?.destroy());

  /** A published entry or Single, saved and read by trusted code. */
  async function published(kind: Kind, localized: boolean) {
    const slug = `${kind === "entry" ? "" : "one-"}${localized ? "translated" : "plain"}`;
    const live = {
      title: "live",
      price: 5,
      status: "published",
      [WITHOUT_REVIEW_KEY]: { reason: "The first text." },
    };
    let id = "";
    const save = (data: Doc, locale?: string): Promise<unknown> => {
      const sent = { data: { ...data, _overwrite: true }, locale };
      return kind === "entry"
        ? t.nextly.update({ collection: slug, id, ...sent } as never)
        : t.nextly.updateSingle({ slug, ...sent } as never);
    };
    const read = (draft: boolean): Promise<Doc> => {
      const asked = { status: "all", draft };
      return (
        kind === "entry"
          ? t.nextly.findByID({ collection: slug, id, ...asked } as never)
          : t.nextly.findSingle({ slug, ...asked } as never)
      ) as Promise<Doc>;
    };
    if (kind === "entry") {
      const made = await t.nextly.create({
        collection: slug,
        data: live,
      } as never);
      id = String((made.item as Doc).id);
    } else {
      await save(live);
      id = String((await read(false)).id);
    }
    return { slug, id, save, read };
  }

  it.each([false, true])(
    "writes the language's waiting change into the entry: translated %s",
    async localized => {
      const { save, read } = await published("entry", localized);
      await save({ title: "waiting" });
      expect((await read(false)).title).toBe("live");
      expect((await read(true)).title).toBe("waiting");

      await save({ status: "draft" });

      const entry = await read(false);
      expect([entry.title, entry.status]).toEqual(["waiting", "draft"]);
      expect((await read(true))._isWorkingDraft).not.toBe(true);
    }
  );

  it("writes a later save of an untranslated Single to the Single", async () => {
    const { save, read } = await published("Single", false);
    await save({ price: 7 });
    expect((await read(false)).price).toBe(5);
    await save({ status: "draft" });
    await save({ price: 9, status: "draft" });
    expect((await read(false)).price).toBe(9);
  });

  // It would decide what happens to the German change.
  it.each(["entry" as const, "Single" as const])(
    "refuses to take every language down while one waits: %s",
    async kind => {
      const { slug, id, save, read } = await published(kind, true);
      await save(
        {
          title: "Titel",
          status: "published",
          [WITHOUT_REVIEW_KEY]: { reason: "The first text." },
        },
        "de"
      );
      await save({ title: "Titel wartet" }, "de");

      await expect(save({ status: "draft" }, "*")).rejects.toMatchObject({
        code: "CONFLICT",
      });
      expect((await read(false)).status).toBe("published");

      expect(await problems(slug, id, kind, "editor")).toContainEqual([
        "DRAFT_HELD_IN_LOCALE",
        { locales: ["de"] },
      ]);
    }
  );

  it("judges the change a release's take-down would write, as its author", async () => {
    const { slug, id, save } = await published("entry", false);
    await save({ guarded: secret });
    expect(await problems(slug, id, "entry", "author")).toEqual([
      ["FIELD_NOT_PERMITTED", { fields: ["guarded"] }],
    ]);
  });

  /** What stops a release that takes the document down, added by `person`. */
  async function problems(
    slug: string,
    id: string,
    kind: Kind,
    person: string
  ): Promise<unknown[]> {
    const author =
      person === "author"
        ? await userWhoMay(t, person, "update", [slug])
        : await superAdminUser(t, `${person}-${slug}`);
    if (person === "author") await grantTo(t, author, "unpublish", [slug]);
    const release = await t.nextly.releases.create({
      title: slug,
      overrideAccess: true,
    } as never);
    await t.nextly.releases.addMember({
      releaseId: release.id,
      scopeKind: kind === "entry" ? "collection" : "single",
      scopeSlug: slug,
      entryId: id,
      locale: null,
      action: "unpublish",
      userId: author,
      overrideAccess: true,
    } as never);
    const { hard } = await t.nextly.releases.readiness({
      releaseId: release.id,
    });
    return hard.map(({ code, detail }) => [code, detail]);
  }
});
