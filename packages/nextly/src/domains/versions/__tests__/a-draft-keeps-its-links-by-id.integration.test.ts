/**
 * A saved draft keeps its links by id.
 *
 * A working draft and its version hold the document as one value, field groups included. Each
 * relationship and upload that a read follows is named by its id, whatever shape the save sent it
 * in: on the page, in a group or a repeater, and in a field group on the page. A draft or a version
 * is read by id too, and stays editable.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import type { FieldConfig } from "../../../collections/fields/types";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  json,
  password,
  relationship,
  repeater,
  text,
  upload,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { snapshotRedaction } from "../../data/archive/site/documents";
import {
  prepareRestore,
  restoreEntry,
} from "../../data/restore-write/restore-entry";
import type { RestoredEntry } from "../../data/restore-write/types";
import {
  documentRequests,
  one,
  type Doc,
} from "../../field-groups/__tests__/helpers/document-requests";
import {
  ANY_EDITABLE_STATE,
  lockServerOf,
  scheduleAsItStands,
} from "../../releases/__tests__/helpers/release-writes";
import { applyDueReleases } from "../../releases/apply-due-releases";
import { createReleaseMutations } from "../../releases/release-mutations";
import { ReleasesRepository } from "../../releases/releases-repository";

vi.hoisted(() => {
  process.env.NEXTLY_SECRET ??=
    "test-secret-must-be-at-least-32-characters-long!!";
});
perLanguageStorageSuite();

const TYPE = "_componentType";
const isEditor = ({ user }: { user?: { id?: string } | null }) =>
  user?.id === "editor";
const TARGETS = ["posts", "docs"];
/** Text of the linked entry and file: a document whose text holds it doesn't keep the link by id. */
const LINKED = /text of the linked|linked-file/;
/** The same, but for the file's name, which a version read shows as the file's label. */
const LINKED_ENTRY = /text of the linked/;

const links = (): FieldConfig[] => [
  text({ name: "label", localized: true }),
  relationship({ name: "several", relationTo: TARGETS }),
  relationship({ name: "one", relationTo: "posts" }),
  relationship({ name: "many", relationTo: "posts", hasMany: true }),
  relationship({ name: "mixed", relationTo: TARGETS, hasMany: true }),
  relationship({ name: "own", relationTo: TARGETS, localized: true }),
  upload({ name: "photo", relationTo: "media" }),
  upload({ name: "photos", relationTo: "media", hasMany: true }),
];
const linkFields = (): FieldConfig[] => [
  ...links(),
  group({ name: "inside", fields: links() }),
  repeater({ name: "lines", fields: links() }),
  fieldGroup({ name: "deeper", component: "deep" }),
  group({
    name: "around",
    fields: [fieldGroup({ name: "held", component: "deep" })],
  }),
  repeater({
    name: "each",
    fields: [fieldGroup({ name: "held", component: "deep" })],
  }),
  relationship({
    name: "ruled",
    relationTo: ["notes", "memos"],
    hasMany: true,
  }),
  // Values that read like a link, in fields that are none.
  text({ name: "value" }),
  text({ name: "relationTo" }),
  json({ name: "data" }),
];
const documentFields = (component = "link"): FieldConfig[] => [
  text({ name: "title", localized: true }),
  fieldGroup({ name: "link", component }),
  fieldGroup({ name: "list", component: "link", repeatable: true }),
  fieldGroup({ name: "zone", components: ["link", "deep"], repeatable: true }),
  fieldGroup({ name: "either", components: ["link", "deep"] }),
  group({
    name: "box",
    fields: [fieldGroup({ name: "held", component: "link" })],
  }),
  repeater({
    name: "items",
    fields: [fieldGroup({ name: "held", component: "link" })],
  }),
  relationship({ name: "top", relationTo: TARGETS }),
];
const EMPTY = {
  link: null,
  list: [],
  zone: [],
  either: null,
  box: null,
  items: [],
  top: null,
};

/** Documents that hold a password, beside their field groups or inside one. */
const GUARDED: Record<string, () => FieldConfig[]> = {
  beside: () => [...documentFields(), password({ name: "secret" })],
  inside: () => documentFields("sealed"),
};

/** The fields as the admin holds them: each field group with the fields it names. */
function asAdmin(fields: FieldConfig[]): FieldConfig[] {
  const groups: Doc = {
    link: { label: "Link", fields: linkFields() },
    deep: { label: "Deep", fields: links() },
    sealed: { label: "Sealed", fields: linkFields() },
  };
  return fields.map(field => {
    const at = field as unknown as Doc;
    if (typeof at.component === "string") {
      const { fields: own } = groups[at.component] as { fields: FieldConfig[] };
      return { ...at, componentFields: asAdmin(own) };
    }
    if (Array.isArray(at.components))
      return { ...at, componentSchemas: groups };
    return Array.isArray(at.fields)
      ? { ...at, fields: asAdmin(at.fields as FieldConfig[]) }
      : at;
  }) as unknown as FieldConfig[];
}

type OfOneVersion = (
  fields: FieldConfig[],
  followed: Doc,
  stored: Doc
) => boolean;

/**
 * The edit page's own check that its two reads are of one version, without which it opens nothing.
 * Loaded from the admin's source by path: this package does not depend on the admin.
 */
async function editPageCheck(): Promise<OfOneVersion> {
  const source = new URL(
    "../../../../../admin/src/lib/form/stored-references.ts",
    import.meta.url
  );
  const loaded = (await import(source.href)) as {
    populatedAmongStored?: OfOneVersion;
  };
  if (typeof loaded.populatedAmongStored !== "function") {
    throw new Error("the edit page no longer checks by populatedAmongStored");
  }
  return loaded.populatedAmongStored;
}

/** Every place of a document a field group's values can sit. */
const PLACES: Record<string, (values: Doc) => Doc> = {
  "a field group": v => ({ link: v }),
  "a list of field groups": v => ({ list: [v] }),
  "a list of several types": v => ({ zone: [{ [TYPE]: "link", ...v }] }),
  "one of several types": v => ({ either: { [TYPE]: "link", ...v } }),
  "a group in a field group": v => ({ link: { inside: v } }),
  "a list in a field group": v => ({ link: { lines: [v] } }),
  "a field group in a field group": v => ({ link: { deeper: v } }),
};

/** Places whose field group a draft and a version hold as it is. */
const LEFT: Record<string, (held: Doc) => Doc> = {
  "a group": held => ({ box: { held } }),
  "a list": held => ({ items: [{ held }] }),
  "a group of a field group": held => ({ link: { around: { held } } }),
  "a list of a field group": held => ({ link: { each: [{ held }] } }),
};

describeEachDialect("a draft keeps its links by id", dialect => {
  describe.each([
    { site: "one language", locales: undefined },
    { site: "three languages", locales: ["en", "de", "fr"] },
  ])("$site", ({ locales }) => {
    const localized = locales !== undefined;
    let t: TestNextly;
    let requests: Awaited<ReturnType<typeof documentRequests>>;
    let post: Doc;
    let doc: Doc;
    let file: Doc;
    let made = 0;
    let singles = 0;
    let populatedAmongStored: OfOneVersion;
    let hooked: Doc[] = [];

    beforeAll(async () => {
      populatedAmongStored = await editPageCheck();
      const kept = {
        localized,
        status: true,
        versions: { drafts: { autosave: true } },
        fields: documentFields(),
        hooks: {
          afterChange: [
            ({ data }: { data?: unknown }) => {
              hooked.push(structuredClone(data) as Doc);
            },
          ],
        },
      };
      t = await createTestNextly({
        dialect,
        ...(locales ? { localization: { locales, defaultLocale: "en" } } : {}),
        fieldGroups: [
          defineFieldGroup({ slug: "deep", localized, fields: links() }),
          defineFieldGroup({ slug: "link", localized, fields: linkFields() }),
          defineFieldGroup({
            slug: "sealed",
            localized,
            fields: [...linkFields(), password({ name: "secret" })],
          }),
        ],
        collections: [
          // An entry with fields of its own named like the two parts of a link.
          defineCollection({
            slug: "posts",
            status: true,
            fields: [
              ...["title", "body", "value", "relationTo"].map(name =>
                text({ name })
              ),
              relationship({ name: "next", relationTo: "docs" }),
            ],
          }),
          defineCollection({
            slug: "docs",
            status: true,
            fields: [text({ name: "title" }), text({ name: "body" })],
          }),
          // One only the editor may read, and one with a field only the editor may read.
          defineCollection({
            slug: "notes",
            status: true,
            access: { read: isEditor },
            fields: [text({ name: "title" })],
          }),
          defineCollection({
            slug: "memos",
            status: true,
            fields: [
              text({ name: "title" }),
              text({ name: "aside", access: { read: isEditor } }),
            ],
          }),
          defineCollection({ slug: "pages", ...kept }),
          ...Object.entries(GUARDED).map(([slug, fields]) =>
            defineCollection({ slug, ...kept, fields: fields() })
          ),
        ],
        singles: [
          ...Array.from({ length: SINGLES }, (_, at) =>
            defineSingle({ slug: `home-${at}`, ...kept })
          ),
          ...Object.entries(GUARDED).map(([slug, fields]) =>
            defineSingle({ slug: `home-${slug}`, ...kept, fields: fields() })
          ),
        ],
      } as Parameters<typeof createTestNextly>[0]);
      requests = await documentRequests(t, await superAdminUser(t, "editor"));
      const q = dialect === "mysql" ? "`" : '"';
      const now =
        dialect === "sqlite"
          ? String(Math.floor(Date.now() / 1000))
          : "CURRENT_TIMESTAMP";
      await t.adapter.executeQuery(
        `insert into ${q}media${q} (id, filename, original_filename, mime_type, size, url, uploaded_at, updated_at) values ('media-1', 'linked-file.png', 'linked-file.png', 'image/png', 10, '/linked-file.png', ${now}, ${now})`
      );
      file = { id: "media-1", filename: "linked-file.png", size: 10 };
      const entry = (slug: string, more: Doc = {}) =>
        requests.ok(
          requests.send("POST", `collections/${slug}/entries`, {
            title: `The ${slug} entry`,
            slug: `${slug}-one`,
            body: "text of the linked entry",
            status: "published",
            ...more,
          })
        );
      doc = await entry("docs");
      post = await entry("posts", {
        value: "its value",
        relationTo: "docs",
        next: doc.id,
      });
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** A link's fields, each naming its target by id. */
    const byId = (): Doc => ({
      label: "To it",
      several: { relationTo: "posts", value: post.id },
      one: post.id,
      many: [post.id],
      mixed: [
        { relationTo: "docs", value: doc.id },
        { relationTo: "posts", value: post.id },
      ],
      own: { relationTo: "docs", value: doc.id },
      photo: "media-1",
      photos: ["media-1"],
    });
    /** The same links in the shape a read that follows links gives them, which a form sends back. */
    const followed = (): Doc => ({
      label: "To it",
      several: { relationTo: "posts", value: post },
      one: post,
      many: [post],
      mixed: [
        { relationTo: "docs", value: doc },
        { relationTo: "posts", value: post },
      ],
      own: { relationTo: "docs", value: doc },
      photo: file,
      photos: [file],
    });
    /** The same links in the shape the picker makes: the pair with the picked entry beside it. */
    const picked = (): Doc => ({
      ...followed(),
      several: { ...doc, relationTo: "docs", value: doc.id },
      mixed: [
        { ...doc, relationTo: "docs", value: doc.id },
        { relationTo: "posts", value: post.id },
      ],
      own: { ...doc, relationTo: "docs", value: doc.id },
    });

    const at = (path: string, locale: string, more = "") =>
      localized
        ? `${path}?locale=${locale}&fallback-locale=none${more}`
        : `${path}?${more.replace(/^&/, "")}`;

    /** A published document that names its links by id, with nothing waiting. */
    async function published(kind: string, body: Doc, slug = "pages") {
      const n = made++;
      let path = `singles/home-${slug === "pages" ? singles : slug}`;
      if (kind === "an entry") {
        const created = await requests.ok(
          requests.send("POST", at(`collections/${slug}/entries`, "en"), {
            title: "New",
            slug: `page-${n}`,
          })
        );
        path = `collections/${slug}/entries/${String(created.id)}`;
      } else if (slug === "pages") singles += 1;
      const save = (data: Doc, locale = "en") =>
        requests.ok(
          requests.send("PATCH", at(path, locale), {
            ...data,
            _overwrite: true,
          })
        );
      const read = (depth: number, draft = true, locale = "en") =>
        requests.ok(
          requests.send(
            "GET",
            at(path, locale, `&depth=${depth}&draft=${draft}&status=all`)
          )
        );
      for (const locale of [...(locales ?? ["en"])].reverse()) {
        await save(
          { title: `Live ${locale}`, ...EMPTY, ...body, status: "published" },
          locale
        );
      }
      const id = String((await read(0, false)).id);
      const copies = () => storedCopies(id);
      /** Whether the edit page opens it: both its reads are of one version. */
      const opens = async (locale = "en") =>
        populatedAmongStored(
          asAdmin(documentFields()),
          await read(2, true, locale),
          await read(0, true, locale)
        );
      const versions = async (): Promise<number[]> => {
        const { json: listed } = await requests.send(
          "GET",
          `${path}/versions?limit=50`
        );
        return ((listed.items ?? listed.data) as Doc[])
          .filter(version => version.versionNo != null)
          .map(version => Number(version.versionNo))
          .sort((a, b) => b - a);
      };
      return { id, path, save, read, copies, opens, versions };
    }

    /** The working drafts and versions stored for a document. */
    async function storedCopies(entryId: string) {
      const rows = await t.adapter.select<Doc>("nextly_versions", {});
      return rows
        .filter(row => String(row.entry_id ?? row.entryId) === entryId)
        .map(row => ({
          id: String(row.id),
          status: row.status,
          text:
            typeof row.snapshot === "string"
              ? row.snapshot
              : JSON.stringify(row.snapshot),
        }));
    }

    /** Publishes a document by a release that is due. */
    async function releaseNow(path: string, entryId: string): Promise<void> {
      const [door, scopeSlug] = path.split("/");
      const repository = new ReleasesRepository(t.adapter);
      const release = await repository.createRelease({ title: "Due" });
      await repository.addMember(
        {
          releaseId: release.id,
          scopeKind: door === "singles" ? "single" : "collection",
          scopeSlug,
          entryId,
          locale: null,
          action: "publish",
          createdBy: "editor",
        },
        ANY_EDITABLE_STATE
      );
      const due = new Date("2020-01-01T00:00:00Z");
      await scheduleAsItStands(repository, release.id, due, "UTC");
      const ran = await applyDueReleases({
        repository,
        mutations: createReleaseMutations({
          contentApi: t.nextly,
          lockServer: lockServerOf(t),
        }),
        runAs: {
          findUser: async id => ({ id, isActive: true }),
          listRoleSlugs: async () => ["super-admin"],
        },
      });
      expect(ran).toMatchObject({ applied: 1, failed: 0 });
    }

    /** Names each link of the stored drafts in the shape a read that follows links gives it. */
    async function storeFollowed(
      entryId: string,
      { label: _, ...shapes }: Doc = followed()
    ): Promise<void> {
      let changed = 0;
      for (const copy of await storedCopies(entryId)) {
        if (copy.status !== "draft") continue;
        const snapshot = JSON.parse(copy.text, (key, value: unknown) => {
          const named = value !== null && Object.hasOwn(shapes, key);
          if (named) changed += 1;
          return named ? shapes[key] : value;
        }) as Doc;
        await t.adapter.update(
          "nextly_versions",
          { snapshot },
          { and: [{ column: "id", op: "=", value: copy.id }] }
        );
      }
      expect(changed).toBeGreaterThan(0);
    }

    const everywhere = (values: () => Doc): Doc =>
      Object.assign(
        {},
        ...[
          "a list of field groups",
          "a list of several types",
          "one of several types",
        ].map(name => PLACES[name](values())),
        {
          link: {
            ...values(),
            inside: values(),
            lines: [values()],
            deeper: values(),
          },
        }
      ) as Doc;

    const KINDS = ["an entry", "a Single"];

    it.each(
      KINDS.flatMap(kind => Object.keys(PLACES).map(place => ({ kind, place })))
    )("in $place, saved in $kind", async ({ kind, place }) => {
      const put = PLACES[place];
      const page = await published(kind, put(byId()));
      const several = { relationTo: "docs", value: doc.id };

      for (const [sent, named] of [
        [followed(), byId()],
        [picked(), { ...byId(), several }],
      ]) {
        await page.save({ title: "Changed", ...put(sent) });

        const draft = await page.read(0);
        expect(draft.title).toBe("Changed");
        for (const copy of await page.copies()) {
          expect(copy.text).not.toMatch(LINKED);
        }
        expect(await page.opens()).toBe(true);
        const [field] = Object.keys(put(named));
        expect(namedLinks(draft)[field]).toMatchObject(
          namedLinks(put(named))[field] as Doc
        );
      }
    });

    it.each(
      KINDS.flatMap(kind => Object.keys(LEFT).map(place => ({ kind, place })))
    )(
      "beside a field group in $place, which is left as it is, in $kind",
      async ({ kind, place }) => {
        const put = LEFT[place];
        const top = { relationTo: "docs", value: doc.id };
        for (const values of [byId, followed, picked]) {
          const page = await published(kind, { ...put(values()), top });
          const [field] = Object.keys(put({}));
          const before = [await page.read(0, false), await page.read(2, false)];

          await page.save({ title: "Changed", top: { ...top, value: doc } });
          const draft = await page.read(0);
          expect(draft.title).toBe("Changed");
          expect(draft.top).toEqual(top);
          expect(namedLinks(draft)[field]).toEqual(
            namedLinks(before[0])[field]
          );

          await page.save({ status: "published" });
          const after = [await page.read(0, false), await page.read(2, false)];
          expect(after[0].title).toBe("Changed");
          expect(after.map(live => namedLinks(live)[field])).toEqual(
            before.map(live => namedLinks(live)[field])
          );
        }
      }
    );

    // Such a document keeps no change waiting: a save goes live, or is refused where it would
    // change a value every language shares.
    it.each(
      KINDS.flatMap(kind =>
        Object.keys(GUARDED).map(where => ({ kind, where }))
      )
    )("of $kind with a password $where them", async ({ kind, where }) => {
      const page = await published(kind, { link: byId() }, where);
      const several = { relationTo: "docs", value: doc.id };
      const data = {
        title: "Changed",
        link: { ...followed(), several: { ...several, value: doc } },
      };
      const { status } = await requests.send("PATCH", at(page.path, "en"), {
        ...data,
        _overwrite: true,
      });
      expect(status).toBe(localized ? 409 : 200);
      if (localized) await page.save({ ...data, status: "published" });

      const now = await page.read(0);
      expect(now._isWorkingDraft).not.toBe(true);
      expect(now.title).toBe("Changed");
      expect(now.link).toMatchObject({ ...byId(), several });
      for (const copy of await page.copies()) {
        expect(copy.text).not.toMatch(LINKED);
      }
      expect(await page.opens()).toBe(true);
    });

    it.each(KINDS)("of %s whose draft follows its links", async kind => {
      const page = await published(kind, everywhere(byId));
      const languages = locales ?? ["en"];
      const held = new Map<string, Doc>();
      for (const locale of languages) {
        await page.save(
          {
            ...labelled(await page.read(0, true, locale), `To it, ${locale}`),
            title: `Changed ${locale}`,
          },
          locale
        );
      }
      for (const locale of languages) {
        held.set(locale, namedLinks(await page.read(0, true, locale)));
      }
      const [newest] = await page.versions();
      await storeFollowed(page.id);

      for (const locale of languages) {
        const draft = await page.read(0, true, locale);
        expect(draft.title).toBe(`Changed ${locale}`);
        expect(namedLinks(draft)).toEqual(held.get(locale));
        expect(await page.opens(locale)).toBe(true);
      }
      const version = await requests.ok(
        requests.send("GET", `${page.path}/versions/${newest}`)
      );
      expect(JSON.stringify(version.snapshot)).not.toMatch(LINKED_ENTRY);

      // Saved again as it is read, it records no change.
      const before = await page.versions();
      const stored = await page.read(0);
      await page.save(fieldsOf(stored));
      expect(await page.versions()).toEqual(before);
      expect(namedLinks(await page.read(0))).toEqual(held.get("en"));

      for (const locale of languages) {
        await page.save({ status: "published" }, locale);
        const live = await page.read(0, false, locale);
        expect(live.title).toBe(`Changed ${locale}`);
        expect(namedLinks(live)).toEqual(held.get(locale));
        expect(await page.opens(locale)).toBe(true);
      }
    });

    it
      .runIf(localized)
      .each(
        KINDS.flatMap(kind =>
          [["en"], ["en", "de", "fr"]].map(languages => ({ kind, languages }))
        )
      )("of $kind, published in $languages", async ({ kind, languages }) => {
      const page = await published(kind, everywhere(byId));
      const changed = labelled(await page.read(0), "Changed");
      await page.save({ ...changed, title: "Changed" });
      const held = namedLinks(await page.read(0));
      await storeFollowed(page.id);

      await requests.ok(
        requests.publish(page.path, { locales: languages, shared: true })
      );
      const live = await page.read(0, false);
      expect(live.title).toBe("Changed");
      expect(namedLinks(live)).toEqual(held);
      expect(await page.opens()).toBe(true);
    });

    it
      .runIf(localized)
      .each(
        KINDS.flatMap(kind => [false, true].map(follows => ({ kind, follows })))
      )(
      "of $kind, the same as one published meanwhile: follows $follows",
      async ({ kind, follows }) => {
        const page = await published(kind, {
          top: { relationTo: "posts", value: post.id },
        });
        const top = { relationTo: "docs", value: doc.id };
        await page.save({ title: "Waiting", top }, "de");
        if (follows) {
          await storeFollowed(page.id, { top: { ...top, value: doc } });
        }
        await page.save({ top, status: "published" });

        await page.save({ status: "published" }, "de");
        const live = await page.read(0, false, "de");
        expect(live.title).toBe("Waiting");
        expect(live.top).toEqual(top);
      }
    );

    it.each(
      KINDS.flatMap(kind =>
        ["a save", "a release"].map(door => ({ kind, door }))
      )
    )(
      "of $kind, in a group and a list of a field group, published by $door",
      async ({ kind, door }) => {
        const page = await published(kind, {
          link: { label: "To it", inside: byId(), lines: [byId()] },
        });
        const changed = labelled(await page.read(0), "Changed");
        await page.save({ ...changed, title: "Changed" });
        const waiting = namedLinks(await page.read(0));
        await storeFollowed(page.id);

        if (door === "a save") await page.save({ status: "published" });
        else await releaseNow(page.path, page.id);

        const live = await page.read(0, false);
        expect(live.title).toBe("Changed");
        expect(namedLinks(live)).toEqual(waiting);
        expect(await page.opens()).toBe(true);
      }
    );

    it.each(KINDS)("of %s, followed by a read with a depth", async kind => {
      const page = await published(kind, everywhere(byId));
      await page.save({ title: "Changed", ...everywhere(followed) });
      const depths = [1, 2, 3];
      const waiting = await Promise.all(depths.map(depth => page.read(depth)));
      const { one: entry, photo, deeper } = waiting[1].link as Doc;
      for (const held of [entry, (deeper as Doc).one]) {
        expect(held).toMatchObject({ body: post.body });
      }
      expect(photo).toMatchObject({ filename: file.filename });

      await page.save({ status: "published" });
      // An entry's draft is followed one step further than the live entry is.
      const step = kind === "an entry" ? 1 : 0;
      for (const [at, depth] of depths.slice(step).entries()) {
        const live = await page.read(depth, false);
        expect(namedLinks(waiting[at]), `depth ${depth}`).toEqual(
          namedLinks(live)
        );
      }
    });

    it.each(KINDS)("of %s, followed as each reader may", async kind => {
      const made = await Promise.all(
        ["notes", "memos"].map(slug =>
          requests.ok(
            requests.send("POST", `collections/${slug}/entries`, {
              title: `In ${slug}`,
              ...(slug === "memos" ? { aside: "For the editor" } : {}),
              slug: `${slug}-${kind === "an entry" ? 1 : 2}`,
              status: "published",
            })
          )
        )
      );
      const ruled = made.map(({ id }, at) => ({
        relationTo: ["notes", "memos"][at],
        value: id,
      }));
      const page = await published(kind, { link: { label: "To it" } });
      const link = { label: "To them", ruled };
      await page.save({ title: "Changed", link, list: [link] });
      const reader = `reader-${kind === "an entry" ? 1 : 2}`;
      const [, slug] = page.path.split("/");
      await userWhoMay(t, reader, "read", [slug, "memos"]);
      for (const action of ["update", "publish"]) {
        await grantTo(t, reader, action, [slug]);
      }
      const theirs = await documentRequests(t, reader);
      const seen = async (by: typeof requests, draft: boolean) =>
        namedLinks(
          await by.ok(
            by.send(
              "GET",
              at(page.path, "en", `&depth=2&draft=${draft}&status=all`)
            )
          )
        );

      const waiting = {
        editor: await seen(requests, true),
        reader: await seen(theirs, true),
      };
      expect(JSON.stringify(waiting.editor)).toContain("In notes");
      expect(JSON.stringify(waiting.editor)).toContain("For the editor");
      expect(JSON.stringify(waiting.reader)).toContain("In memos");
      expect(JSON.stringify(waiting.reader)).not.toMatch(
        /In notes|For the editor/
      );
      await page.save({ status: "published" });
      expect(waiting).toEqual({
        editor: await seen(requests, false),
        reader: await seen(theirs, false),
      });
    });

    it.each(KINDS)("of %s, written to an archive", async kind => {
      const kept = snapshotRedaction({ overrideAccess: true });
      const snapshot: Doc = { title: "Changed", ...everywhere(followed) };
      const written = await kept(
        { snapshot, locale: null, entryId: "any" },
        kind === "an entry" ? "collection" : "single",
        kind === "an entry" ? "pages" : "home-0"
      );
      expect(written).toBe(true);
      expect(snapshot).toEqual({ title: "Changed", ...everywhere(byId) });
    });

    it.each(KINDS)("of %s, compared with a version by id", async kind => {
      const page = await published(kind, everywhere(byId));
      await page.save({ title: "Followed" });
      await storeFollowed(page.id);
      const [followedNo] = await page.versions();
      await page.save({ title: "By id" });
      const [byIdNo] = await page.versions();
      expect(byIdNo).toBeGreaterThan(followedNo);

      const compared = await requests.ok(
        requests.send(
          "GET",
          `${page.path}/versions/diff?from=${followedNo}&to=${byIdNo}`
        )
      );
      expect(changedIn(compared)).toEqual(["title"]);
    });

    it.each(KINDS)("of %s, restored and discarded", async kind => {
      const page = await published(kind, everywhere(byId));
      const live = namedLinks(await page.read(0, false));
      await page.save({ title: "Followed" });
      await storeFollowed(page.id);
      const [version] = await page.versions();
      await requests.discard(page.path, "en");
      expect((await page.read(0)).title).toBe("Live en");

      await requests.ok(
        requests.send("POST", `${page.path}/versions/${version}/restore`, {
          _overwrite: true,
        })
      );
      const draft = await page.read(0);
      expect(draft.title).toBe("Followed");
      expect(namedLinks(draft)).toEqual(live);
      expect(await page.opens()).toBe(true);
      // The restore's own version names the version each field came from, a link's too.
      const [restored] = await page.versions();
      const listed = await requests.send(
        "GET",
        `${page.path}/versions?limit=50`
      );
      const newest = ((listed.json.items ?? listed.json.data) as Doc[]).find(
        ({ versionNo }) => Number(versionNo) === restored
      );
      expect(newest?.fieldSources).toMatchObject({
        title: version,
        link: version,
      });

      await requests.ok(requests.discard(page.path, "en"));
      expect((await page.read(0)).title).toBe("Live en");
      expect(await page.opens()).toBe(true);
    });

    it.each(KINDS)("of %s, once what it names is gone", async kind => {
      const gone = await requests.ok(
        requests.send("POST", "collections/docs/entries", {
          title: "Soon gone",
          slug: `gone-${made}`,
          body: "text of the linked entry",
          status: "published",
        })
      );
      const link = {
        label: "To it",
        several: { relationTo: "docs", value: gone.id },
      };
      const page = await published(kind, { link });
      await page.save({
        title: "Changed",
        link: { ...link, several: { relationTo: "docs", value: gone } },
      });
      await requests.ok(
        requests.send(
          "DELETE",
          `collections/docs/entries/${String(gone.id)}?permanent=true`
        )
      );

      expect(await page.opens()).toBe(true);
      const draft = await page.read(0);
      expect((draft.link as Doc).several).toEqual(link.several);
      const before = await page.versions();
      await page.save({ title: "Changed", link: draft.link });
      expect(await page.versions()).toEqual(before);
      expect(((await page.read(0)).link as Doc).several).toEqual(link.several);
    });

    it.each(KINDS)("of %s, told by their field alone", async kind => {
      const alike = {
        value: "a text",
        relationTo: "posts",
        data: {
          relationTo: "posts",
          value: { id: post.id, title: "Kept" },
          several: { relationTo: "posts", value: { id: post.id, note: "x" } },
          one: { id: post.id, title: "Kept" },
        },
      };
      const page = await published(kind, { link: byId() });
      await page.save({ title: "Changed", link: { ...followed(), ...alike } });
      const { link } = (await page.read(0)) as { link: Doc };
      expect(link).toMatchObject({ ...alike, ...byId() });
    });

    // Nothing says which entry such a value names, so a draft holds it as it was sent, and its
    // publish answers as one of the same value with no draft before it does.
    it.each(
      KINDS.flatMap(kind =>
        ["one", "several", "many", "photo"].map(name => ({ kind, name }))
      )
    )("of $kind, $name without an id", async ({ kind, name }) => {
      const nameless = { title: "No id" };
      const sent: Doc = {
        one: nameless,
        several: { relationTo: "posts", value: nameless },
        many: [nameless, post.id],
        photo: { url: "/no-id.png" },
      };
      const link = { label: "To it", [name]: sent[name] };
      const page = await published(kind, { link: { label: "To it" } });
      await page.save({
        title: "Changed",
        link: { ...link, own: { relationTo: "docs", value: doc } },
      });
      const held = (await page.copies())
        .filter(({ status }) => status === "draft")
        .map(({ text: copy }) => (JSON.parse(copy) as Doc).link as Doc | null);
      expect(held.map(copy => copy?.[name])).toContainEqual(sent[name]);

      const publish = async (of: typeof page, data: Doc) => {
        const { status } = await requests.send("PATCH", at(of.path, "en"), {
          ...data,
          status: "published",
          _overwrite: true,
        });
        return [status, ((await of.read(0, false)).link as Doc)[name]];
      };
      const direct = await published(kind, { link: { label: "To it" } });
      expect(await publish(page, {})).toEqual(await publish(direct, { link }));
    });

    it.each(KINDS)(
      "of %s, in its answer, and to an entry's hooks",
      async kind => {
        const page = await published(kind, { link: byId() });
        hooked = [];
        const answer = await page.save({ title: "Changed", link: followed() });
        expect(answer.title).toBe("Changed");
        expect(answer.link).toMatchObject(byId());
        // A Single's are handed the live document, which the save leaves as it was.
        if (kind === "an entry") {
          expect(hooked).toHaveLength(1);
          expect(hooked[0].link).toMatchObject(byId());
        }
      }
    );

    it.each(KINDS)("of %s, saved from a recovery point", async kind => {
      const page = await published(kind, everywhere(byId));
      const live = namedLinks(await page.read(0, false));
      const typed = { title: "Typed", ...everywhere(followed) };
      await requests.ok(
        requests.send("PUT", at(`${page.path}/versions/autosave`, "en"), typed)
      );
      expect(await page.opens()).toBe(true);

      const point = await requests.ok(
        requests.send("GET", at(`${page.path}/versions/autosave`, "en"))
      );
      // The editor tells its own recording by its being given back as it was sent.
      expect(point.snapshot).toEqual(JSON.parse(JSON.stringify(typed)));

      await page.save(point.snapshot as Doc);
      const draft = await page.read(0);
      expect(draft.title).toBe("Typed");
      expect(namedLinks(draft)).toEqual(live);
      expect(await page.opens()).toBe(true);
    });

    it("of an entry a backup brings back", async () => {
      const id = "0e1f2a3b-4c5d-4e6f-9a7b-8c9d0e1f2a77";
      const day = (n: number) => new Date(Date.UTC(2024, 1, n, 8));
      const dates = { createdAt: day(1), updatedAt: day(2), createdBy: null };
      const held = (title: string) => ({
        title,
        slug: "restored",
        link: followed(),
      });
      const locale = localized ? "en" : null;
      const entry = {
        kind: "collection",
        slug: "pages",
        id,
        ...dates,
        status: "published",
        firstPublishedAt: day(1),
        revision: 2,
        changedAt: day(2),
        changedBy: null,
        values: { slug: "restored" },
        languages: {
          en: {
            values: { title: "Live", link: byId() },
            ...(localized ? { status: "published" } : {}),
            revision: 1,
            updatedAt: day(2),
            changedAt: day(2),
            changedBy: null,
          },
        },
        versions: [
          {
            versionNo: 1,
            status: "published",
            locale,
            snapshot: held("Live"),
            label: null,
            sourceVersionNo: null,
            ...dates,
          },
        ],
        workingDrafts: [{ locale, snapshot: held("Pending"), ...dates }],
      } as unknown as RestoredEntry;
      await prepareRestore([entry]);
      const answer = await t.adapter.transaction(tx =>
        restoreEntry(tx, entry, {
          runId: "run-1",
          person: { id: "editor", name: "Editor" },
        })
      );
      expect(answer).toEqual({ restored: true, id });

      const path = `collections/pages/entries/${id}`;
      const read = (depth: number, draft: boolean) =>
        requests.ok(
          requests.send(
            "GET",
            at(path, "en", `&depth=${depth}&draft=${draft}&status=all`)
          )
        );
      const draft = await read(0, true);
      expect(draft.title).toBe("Pending");
      expect(draft.link).toMatchObject(byId());
      expect(
        populatedAmongStored(
          asAdmin(documentFields()),
          await read(2, true),
          draft
        )
      ).toBe(true);

      const save = (data: Doc) =>
        requests.ok(
          requests.send("PATCH", at(path, "en"), { ...data, _overwrite: true })
        );
      await save({ title: "Saved" });
      expect((await read(0, true)).link).toMatchObject(byId());
      await save({ status: "published" });
      const live = await read(0, false);
      expect(live.title).toBe("Saved");
      expect(live.link).toMatchObject(byId());
    });
  });
});

/** The Singles a site declares: a test that needs one takes its own. */
const SINGLES = 44;

/** A document's title and fields, as a form sends them back. */
const fieldsOf = (document: Doc): Doc =>
  Object.fromEntries(
    ["title", ...Object.keys(EMPTY)].map(key => [key, document[key]])
  );

/** The same, every `label` in it `label`. */
const labelled = (document: Doc, label: string): Doc =>
  JSON.parse(JSON.stringify(fieldsOf(document)), (key, value: unknown) =>
    key === "label" ? label : value
  ) as Doc;

/** What a row or an instance carries beside its fields. */
const MARKS = new Set([TYPE, "id", "created_at", "updated_at"]);
/** The fields that hold links. What one names keeps its own id. */
const LINKS = new Set([
  ...["several", "one", "many", "mixed", "own", "photo", "photos"],
  ...["ruled", "top"],
]);

/** A document's fields without what its rows and instances carry beside their own. */
function namedLinks(document: Doc): Doc {
  const bare = (value: unknown, linked = false): unknown => {
    if (Array.isArray(value)) return value.map(item => bare(item, linked));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(
          ([key, held]) =>
            held !== null && (!MARKS.has(key) || (linked && key === "id"))
        )
        .map(([key, held]) => [key, bare(held, linked || LINKS.has(key))])
    );
  };
  return bare(
    Object.fromEntries(
      Object.keys(EMPTY).map(key => [
        key,
        // One of several types is read as a list of one where it is live.
        key === "either" ? (one(document[key]) ?? null) : document[key],
      ])
    )
  ) as Doc;
}

/** The top-level fields a comparison reports as changed. */
function changedIn(comparison: Doc): string[] {
  const listed = (comparison.fields ?? comparison.changes ?? []) as Doc[];
  return listed
    .filter(({ status, kind }) => (status ?? kind) !== "unchanged")
    .map(({ name, path }) => String(name ?? path));
}
