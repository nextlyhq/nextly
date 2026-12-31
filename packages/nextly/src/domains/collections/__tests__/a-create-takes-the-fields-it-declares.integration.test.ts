/**
 * A create stores what its body gives under the names the collection declares, on every road an
 * entry is made by and for every caller, in plain and in per-language storage.
 *
 * Another spelling of a declared field's name, one that reaches the same column, is that field: its
 * value is stored once and is judged as that field. A key the server keeps for itself, in another
 * spelling, is refused with one issue naming it, once the caller's right to create is judged and
 * before a hook runs. A key that is nobody's goes to the hooks, which may read it and take it out;
 * what the last of them leaves is refused, and nothing of it is stored. A name a hook leaves is
 * settled the same way before anything judges it. In a field group's own table a column's name is
 * moved to the field's too; what a group or a list holds as JSON is stored as it is sent.
 *
 * Each row compares with the same value under the declared name, so a create that refused
 * everything, or dropped a value without a word, fails as one that stored too much does.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { verifyPassword } from "../../../auth/password";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  password,
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  seedBuilderCollection,
  seedBuilderComponent,
  seedBuilderSingle,
} from "../../../plugins/__tests__/seed-builder-entity";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { resetEpochForTests } from "../../../services/lib/rbac-epoch";
import { registerFieldFunctions } from "../../../shared/lib/field-level-registry";
import { defineWorkflow } from "../../workflows/define-workflow";

perLanguageStorageSuite();

const NOTES = "ctf_notes";
const WORDS = "ctf_words";
const OPEN = "ctf_open";
const OPEN_WORDS = "ctf_open_words";
const SIGNED = "ctf_signed";
const HOOKED = "ctf_hooked";
const REVIEWED = "ctf_reviewed";
const SNAKE = "ctf_snake";
const ANSWERS = "ctf_answers";
const PAIRED = "ctf_paired";
const OLDER = "ctf_older";
const OLDER_HOME = "ctf_older_home";
const OLDER_CARD = "ctf_older_card";
const HOME = "ctf_home";
const CARD = "ctf_card";
const INNER = "ctf_inner";
const drafts = { status: true, versions: { drafts: true } } as const;

type Doc = Record<string, unknown>;

/** A field nobody but trusted code may set. */
const kept = { access: { create: () => false, update: () => false } };

const ownFields = (localized = false) => [
  text({ name: "title", ...(localized ? { localized: true } : {}) }),
  text({ name: "kept", ...kept, ...(localized ? { localized: true } : {}) }),
  text({
    name: "keptNote",
    ...kept,
    ...(localized ? { localized: true } : {}),
  }),
  text({ name: "openNote", ...(localized ? { localized: true } : {}) }),
  text({ name: "shortWord", maxLength: 5 }),
  text({ name: "usualNote", defaultValue: "as usual" }),
  password({ name: "pinCode" }),
  fieldGroup({ name: "card", component: CARD }),
  fieldGroup({ name: "cards", component: CARD, repeatable: true }),
  fieldGroup({ name: "zone", components: [CARD, INNER], repeatable: true }),
  group({ name: "box", fields: [text({ name: "boxNote" })] }),
  repeater({
    name: "list",
    fields: [
      text({ name: "rowNote" }),
      fieldGroup({ name: "rowCard", component: INNER }),
    ],
  }),
];

const innerFields = () => [
  text({ name: "note" }),
  text({ name: "openWord" }),
  text({ name: "keptWord", ...kept }),
  text({ name: "textWord", localized: true }),
  text({ name: "hiddenWord", access: { read: () => false } }),
  text({ name: "tinyWord", maxLength: 5 }),
  password({ name: "innerPin" }),
];

const review = defineWorkflow({
  slug: "ctf-review",
  label: "Review",
  stages: [
    { name: "draft", label: "Draft" },
    { name: "approved", label: "Approved", allowsPublish: true },
  ],
  steps: [
    {
      name: "approve",
      label: "Approve",
      kind: "approve",
      from: "draft",
      to: "approved",
      primary: true,
    },
  ],
});

/** What a hook of the `HOOKED` collection leaves, set by the test about to create. */
let hookLeaves: { phase: string; data: (data: Doc) => Doc } | undefined;
let hooksRun = 0;
/** What a plugin says of a row it writes, under a symbol its own hook reads. */
const MARK = Symbol("mark");
type Marked = { [MARK]?: string };
let markSeen: string | undefined;
const operationHook = ({
  args,
}: {
  args?: { data?: Doc };
}): { data?: Doc } | undefined =>
  hookLeaves?.phase === "beforeOperation" && args?.data
    ? { ...args, data: hookLeaves.data(args.data) }
    : args;
const hookAt =
  (phase: string) =>
  ({ data }: { data?: Doc }) => {
    hooksRun += 1;
    return hookLeaves?.phase === phase && data ? hookLeaves.data(data) : data;
  };

async function boot(dialect: "sqlite" | "postgresql" | "mysql") {
  const t = await createTestNextly({
    dialect,
    seedPublic: true,
    localization: { locales: ["en", "de"], defaultLocale: "en" },
    fieldGroups: [
      defineFieldGroup({
        slug: CARD,
        fields: [
          ...innerFields(),
          fieldGroup({ name: "within", component: INNER }),
        ],
      }),
      defineFieldGroup({ slug: INNER, fields: innerFields() }),
    ],
    collections: [
      defineCollection({ slug: NOTES, ...drafts, fields: ownFields() }),
      defineCollection({
        slug: WORDS,
        ...drafts,
        localized: true,
        fields: ownFields(true),
      }),
      defineCollection({
        slug: OPEN,
        ...drafts,
        access: { create: () => true, read: () => true },
        fields: ownFields(),
      }),
      defineCollection({
        slug: OPEN_WORDS,
        ...drafts,
        localized: true,
        access: { create: () => true, read: () => true },
        fields: ownFields(true),
      }),
      defineCollection({
        slug: SIGNED,
        fields: [text({ name: "title" }), text({ name: "addedBy" })],
        hooks: {
          beforeChange: [
            ({ data, user }) => ({ ...data, addedBy: user?.id ?? "nobody" }),
          ],
        },
      }),
      defineCollection({
        slug: HOOKED,
        ...drafts,
        fields: ownFields(),
        hooks: {
          beforeOperation: [operationHook as never],
          beforeValidate: [hookAt("beforeValidate")],
          beforeChange: [hookAt("beforeChange")],
        },
      }),
      // Declared as the Schema Builder's templates spell a name.
      defineCollection({
        slug: SNAKE,
        fields: [
          text({ name: "title" }),
          text({ name: "cover_image", maxLength: 5 }),
        ],
        // A value of the read alone, which no field declares.
        hooks: { afterRead: [({ data }) => ({ ...data, timesRead: 1 })] },
      }),
      // Its own fields have names a status and a list of answers go by, and its hook sets them.
      defineCollection({
        slug: ANSWERS,
        access: { create: () => true, read: () => true },
        fields: [
          text({ name: "title" }),
          text({ name: "data" }),
          text({ name: "status" }),
        ],
        hooks: {
          beforeValidate: [
            ({ data }) => {
              markSeen = (data as Marked)[MARK];
              return {
                ...data,
                data: `checked ${String((data as Doc).data)}`,
                status: "new",
              };
            },
          ],
        },
      }),
      defineCollection({
        slug: REVIEWED,
        ...drafts,
        workflow: review,
        fields: [text({ name: "title" })],
      }),
    ],
    singles: [defineSingle({ slug: HOME, fields: ownFields() })],
  });
  expect(t.adapter.dialect).toBe(dialect);
  return t;
}

/** A person and a key who may create, read and update and not publish, and one who may publish. */
const EDITOR = "ctf-editor";
const COLLECTIONS = [
  NOTES,
  WORDS,
  OPEN,
  OPEN_WORDS,
  SIGNED,
  HOOKED,
  REVIEWED,
  SNAKE,
  ANSWERS,
  PAIRED,
  OLDER,
];

async function people(t: TestNextly): Promise<string> {
  await userWhoMay(t, EDITOR, "create", COLLECTIONS);
  await grantTo(t, EDITOR, "read", [...COLLECTIONS, HOME, OLDER_HOME]);
  await grantTo(t, EDITOR, "update", [...COLLECTIONS, HOME, OLDER_HOME]);
  await userWhoMay(t, "ctf-publisher", "create", [REVIEWED]);
  await grantTo(t, "ctf-publisher", "publish", [REVIEWED]);
  await userWhoMay(t, "ctf-stranger", "read", [NOTES]);
  const { key } = await t.getService("apiKeyService").createApiKey(EDITOR, {
    name: "ctf",
    tokenType: "full-access",
    expiresIn: "unlimited",
  });
  return key;
}

/**
 * A collection made before two fields could no longer differ by a capital alone, which keeps such a
 * pair: each has a column of its own, and only trusted code may set `hairLine`.
 */
async function olderCollection(t: TestNextly): Promise<void> {
  const fields = [
    { name: "subtitle", type: "text" },
    { name: "subTitle", type: "text" },
    { name: "hairline", type: "text" },
    { name: "hairLine", type: "text" },
  ];
  await seedBuilderCollection(t.adapter, {
    slug: PAIRED,
    fields,
    storedPerLanguage: true,
    namesAsGiven: true,
  });
  registerFieldFunctions(
    "collection",
    PAIRED,
    fields.map(field =>
      field.name === "hairLine" ? { ...field, ...kept } : field
    )
  );
}

/**
 * A field group made before a declared name had to start with a small letter, in a collection and a
 * Single: `Title` has the column `title`, with nothing in its look to say it is another's.
 */
async function olderFieldGroup(t: TestNextly): Promise<void> {
  const inside = ["Title", "Open", "URL"].map(name => ({ name, type: "text" }));
  await seedBuilderComponent(t.adapter, {
    slug: OLDER_CARD,
    fields: inside,
    namesAsGiven: true,
  });
  registerFieldFunctions(
    "fieldGroup",
    OLDER_CARD,
    inside.map(field => (field.name === "Open" ? field : { ...field, ...kept }))
  );
  const fields = [{ name: "card", type: "component", component: OLDER_CARD }];
  await seedBuilderCollection(t.adapter, {
    slug: OLDER,
    fields,
    storedPerLanguage: true,
  });
  await seedBuilderSingle(t.adapter, { slug: OLDER_HOME, fields });
}

/** What one write answered: the entry's id, or the status and the keys it was refused for. */
interface Answer {
  id?: string;
  status: number;
  keys: string[];
}

function refusal(error: unknown): Answer {
  const e = error as {
    statusCode?: number;
    publicData?: { errors?: { path: string; code: string }[] };
  };
  if (typeof e.statusCode !== "number") throw error;
  return {
    status: e.statusCode,
    keys: (e.publicData?.errors ?? []).map(i => `${i.path}:${i.code}`),
  };
}

type Road = (collection: string, data: Doc) => Promise<Answer>;

describeEachDialect("a create takes the fields it declares", dialect => {
  let t: TestNextly;
  let key: string;

  beforeAll(async () => {
    t = await boot(dialect);
    await olderCollection(t);
    await olderFieldGroup(t);
    key = await people(t);
    await openToVisitors(t);
  }, 300_000);
  afterAll(async () => {
    await t?.destroy();
  });

  const person = { overrideAccess: false, user: { id: EDITOR } };
  const trusted = { overrideAccess: true };
  const create = async (
    collection: string,
    data: Doc,
    as: object
  ): Promise<Answer> => {
    try {
      const { item } = await t.nextly.create({ collection, data, ...as });
      return { id: String((item as Doc).id), status: 201, keys: [] };
    } catch (error) {
      return refusal(error);
    }
  };
  const rest = async (
    method: "POST" | "PATCH",
    path: string,
    body: unknown
  ): Promise<Answer> => {
    const handlers = createDynamicHandlers({
      config: { rateLimit: { enabled: false } },
    } as never);
    const response = await handlers[method](
      new Request(`http://localhost/api/${path}`, {
        method,
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ params: path.split("/") }) } as never
    );
    const answer = (await response.json()) as {
      item?: { id: string };
      error?: { data?: { errors?: { path: string; code: string }[] } };
    };
    return {
      id: answer.item?.id,
      status: response.status,
      keys: (answer.error?.data?.errors ?? []).map(i => `${i.path}:${i.code}`),
    };
  };
  const inTransaction = async <T>(work: (tx: never) => Promise<T>) => {
    try {
      return await t.adapter.transaction(tx => work(tx as never));
    } catch (error) {
      return refusal(error);
    }
  };
  const service = () => t.getService("collectionService");
  const context = (as: object) => as as never;

  /** Every road a person's create takes. */
  const roads: Record<string, Road> = {
    "Direct API": (collection, data) => create(collection, data, person),
    REST: (collection, data) =>
      rest("POST", `collections/${collection}/entries`, data),
    "a caller's transaction": (collection, data) =>
      inTransaction(async tx => {
        const made = await service().createEntryInTransaction(
          tx,
          collection,
          data,
          context(person)
        );
        return { id: String(made.id), status: 201, keys: [] };
      }),
    "many at once": async (collection, data) => {
      const before = await count(collection);
      const made = await service().createMany(
        collection,
        [data],
        context(person)
      );
      const id = made.ids?.[0];
      if (id !== undefined) return { id, status: 201, keys: [] };
      expect(await count(collection)).toBe(before);
      return { status: 400, keys: made.errors.map(e => String(e.error)) };
    },
  };

  /** What is stored of a collection: its entries, and the events of every write. */
  const count = async (collection: string): Promise<string> => {
    const entries = await t.adapter.select(`dc_${collection}`, {});
    const events = await t.adapter.select("nextly_events", {});
    expect(events.length).toBeGreaterThan(0);
    return `${entries.length} entries, ${events.length} events`;
  };
  /** The entry as trusted code reads it, everything shown. */
  const stored = async (
    collection: string,
    id: string | undefined,
    locale = "en"
  ): Promise<Doc> => {
    if (id === undefined) throw new Error("nothing was created");
    return (await t.nextly.findByID({
      collection,
      id,
      status: "all",
      locale,
      showHiddenFields: true,
      ...trusted,
    })) as Doc;
  };
  const isLive = async (collection: string, id: string | undefined) =>
    (
      await t.nextly.find({
        collection,
        status: "published",
        where: { id: { equals: id } },
        ...trusted,
      })
    ).items.length === 1;

  /** Keys that name no field of the collection in any spelling, each with a value for it. */
  const UNKNOWN: Doc = {
    // Names the server keeps for itself, in a spelling that is not theirs.
    Status: "published",
    _status: "published",
    Id: "chosen",
    _id: "chosen",
    Created_by: "somebody",
    First_published_at: "2001-01-01T00:00:00.000Z",
    _Rev: "1.1",
    _locale: "de",
    _parent: "x",
    // Names that are nobody's.
    STATUS: "published",
    Created_By: "somebody",
    captchaToken: "x",
    constructor: "x",
  };
  /** Every other spelling that reaches the column of a field, by the field's declared name. */
  const SPELLINGS: Record<string, string[]> = {
    openNote: ["open_note", "OpenNote", "_openNote"],
    kept: ["Kept", "_kept", "KEPT"],
    keptNote: ["kept_note", "KeptNote", "_keptNote"],
    shortWord: ["short_word", "ShortWord"],
    pinCode: ["pin_code", "PinCode"],
  };
  const spelled = Object.entries(SPELLINGS).flatMap(([field, keys]) =>
    keys.map(key => [key, field] as const)
  );
  const VALUES: Doc = {
    openNote: "said",
    kept: "x",
    keptNote: "x",
    shortWord: "longer than five",
    pinCode: "12345678",
  };
  /** The entry's own row and those of its languages, as the database holds them. */
  const rowsOf = async (collection: string, id: string | undefined) => {
    const rows: unknown[] = [];
    for (const table of [`dc_${collection}`, `dc_${collection}_locales`]) {
      if (!(await t.adapter.tableExists(table))) continue;
      rows.push(
        ...(await t.adapter.select<Doc>(table, {})).filter(
          row => row.id === id || row._parent === id
        )
      );
    }
    return JSON.stringify(rows);
  };

  describe.each([NOTES, WORDS])("in %s", collection => {
    describe.each(Object.keys(roads))("through %s", name => {
      const road = roads[name] as Road;

      it("stores each value under its declared name", async () => {
        const made = await road(collection, {
          title: "First",
          openNote: "said",
          shortWord: "five5",
          pinCode: "12345678",
          status: "draft",
          card: { note: "in", openWord: "said" },
        });
        expect(made).toMatchObject({ status: 201 });
        const doc = await stored(collection, made.id);
        expect(doc).toMatchObject({
          title: "First",
          openNote: "said",
          shortWord: "five5",
          status: "draft",
          card: { note: "in", openWord: "said" },
        });
      });

      it.each(Object.keys(UNKNOWN))("refuses %s, naming it", async key => {
        const before = await count(collection);
        const made = await road(collection, {
          title: "First",
          [key]: UNKNOWN[key],
        });
        expect(made.status).toBe(400);
        if (name === "many at once") {
          expect(made.keys.join(" ")).toMatch(/\S/);
        } else {
          expect(made.keys).toEqual([`${key}:UNKNOWN_FIELD`]);
        }
        expect(await count(collection)).toBe(before);
      });

      it.each(spelled)(
        "takes %s as its field %s, by that field's rules",
        async (key, field) => {
          const send = (name: string) =>
            road(collection, { title: "First", [name]: VALUES[field] });
          const declared = await send(field);
          const other = await send(key);
          expect(other.status).toBe(declared.status);
          if (field === "shortWord") {
            expect(other.status).toBe(400);
            if (name !== "many at once") {
              expect(other.keys).toEqual(declared.keys);
            }
            return;
          }
          expect(other.status).toBe(201);
          const [a, b] = [
            await stored(collection, declared.id),
            await stored(collection, other.id),
          ];
          expect(b).not.toHaveProperty([key]);
          const rows = await rowsOf(collection, other.id);
          if (field === "openNote") expect(b.openNote).toBe("said");
          if (field === "pinCode") {
            expect(rows).toContain("$2");
            expect(rows).not.toContain("12345678");
          } else {
            expect(b[field] ?? null).toEqual(a[field] ?? null);
          }
          // One value for the field, wherever the body put it.
          const both = await road(collection, {
            title: "First",
            [field]: "a",
            [key]: "a",
          });
          expect(both.status).toBe(400);
          if (name !== "many at once") {
            expect(both.keys).toEqual([`${key}:UNKNOWN_FIELD`]);
          }
        }
      );
    });

    it("answers a caller who may not create before it reads a name", async () => {
      const refused = await create(
        collection,
        { title: "First", nonsense: "x" },
        { overrideAccess: false, user: { id: "ctf-stranger" } }
      );
      expect(refused).toEqual({ status: 403, keys: [] });
    });

    it("takes the keys a read adds and the server's own columns, and stores none", async () => {
      const made = await create(
        collection,
        {
          title: "First",
          createdBy: "somebody",
          created_by: "somebody",
          _rev: "1.1",
          _isWorkingDraft: false,
          firstPublishedAt: "2001-01-01T00:00:00.000Z",
        },
        person
      );
      expect(made.status).toBe(201);
      const [row] = JSON.parse(await rowsOf(collection, made.id)) as Doc[];
      expect(row).toMatchObject({
        created_by: EDITOR,
        first_published_at: null,
      });
    });
  });

  it("stores a language's values under their declared names, and refuses the rest", async () => {
    const made = await create(
      WORDS,
      { title: "Erste", openNote: "gesagt" },
      { ...person, locale: "de" }
    );
    expect(made.status).toBe(201);
    expect(await stored(WORDS, made.id, "de")).toMatchObject({
      title: "Erste",
      openNote: "gesagt",
    });
    const moved = await create(
      WORDS,
      { title: "Erste", open_note: "gesagt", kept_note: "x" },
      { ...person, locale: "de" }
    );
    const german = await stored(WORDS, moved.id, "de");
    expect(german.openNote).toBe("gesagt");
    expect(german.keptNote ?? null).toBeNull();
    for (const key of ["Status", "_status", "nonsense"]) {
      expect(
        await create(
          WORDS,
          { title: "Erste", [key]: "published" },
          { ...person, locale: "de" }
        )
      ).toEqual({ status: 400, keys: [`${key}:UNKNOWN_FIELD`] });
    }
  });

  it("holds a visitor's create to the same names", async () => {
    const visitor = { overrideAccess: false };
    const plain = await create(OPEN, { title: "Hello" }, visitor);
    expect(plain.status).toBe(201);
    const row = await create(
      OPEN,
      { title: "Hello", Kept: "x", kept_note: "x", open_note: "said" },
      visitor
    );
    expect(await stored(OPEN, row.id)).toMatchObject({ openNote: "said" });
    expect(await rowsOf(OPEN, row.id)).not.toContain('"x"');
    for (const key of Object.keys(UNKNOWN)) {
      expect(
        await create(OPEN, { title: "Hello", [key]: UNKNOWN[key] }, visitor)
      ).toEqual({ status: 400, keys: [`${key}:UNKNOWN_FIELD`] });
    }
  });

  describe("trusted code", () => {
    it.each([NOTES, WORDS])(
      "stores a field of %s sent under another spelling, once and as the field's",
      async collection => {
        const made = await create(
          collection,
          { title: "Seed", kept_note: "seeded", pin_code: "12345678" },
          trusted
        );
        expect(made.status).toBe(201);
        const doc = await stored(collection, made.id);
        expect(doc.keptNote).toBe("seeded");
        expect(doc).not.toHaveProperty("kept_note");
        const rows = await rowsOf(collection, made.id);
        expect(rows).not.toContain("12345678");
        expect(rows).toContain("$2");
        expect(
          await create(
            collection,
            { title: "Seed", short_word: "longer than five" },
            trusted
          )
        ).toMatchObject({ status: 400 });
      }
    );

    it("is refused both spellings of one field, and a name that is no field", async () => {
      expect(
        await create(
          NOTES,
          { title: "Seed", keptNote: "a", kept_note: "b" },
          trusted
        )
      ).toEqual({ status: 400, keys: ["kept_note:UNKNOWN_FIELD"] });
      for (const key of ["Status", "nonsense", "Id"]) {
        expect(
          await create(NOTES, { title: "Seed", [key]: "x" }, trusted)
        ).toEqual({ status: 400, keys: [`${key}:UNKNOWN_FIELD`] });
      }
    });
  });

  it("takes a field declared as cover_image sent as coverImage, and copies it in a duplicate", async () => {
    const made = await create(
      SNAKE,
      { title: "First", coverImage: "a.png" },
      person
    );
    expect(made.status).toBe(201);
    expect(await rowsOf(SNAKE, made.id)).toContain('"cover_image":"a.png"');
    expect(
      await create(SNAKE, { title: "First", coverImage: "too long" }, person)
    ).toMatchObject({ status: 400 });
    // The read adds a value of its own, which no field declares and the copy leaves behind.
    expect(await stored(SNAKE, made.id)).toMatchObject({ timesRead: 1 });
    const copy = await t.nextly.duplicate({
      collection: SNAKE,
      id: String(made.id),
      ...person,
    });
    const id = String((copy as { item: Doc }).item.id);
    expect(await rowsOf(SNAKE, id)).toContain('"cover_image":"a.png"');
  });

  /**
   * On MySQL an entry holds one of two such fields in a language: under its default collation the
   * unique index `nextly_translation_provenance_uidx` compares `field_path` without regard to case,
   * so it takes the record of the second for the first's. A create that gives both is refused
   * whole; one that gives either stores it in that field's own column.
   */
  const onePerCreateOnMysql = async (road: Road, name: string) => {
    const refused = name === "many at once" ? 400 : 409;
    for (const body of [
      { subtitle: "lower", subTitle: "upper" },
      { subTitle: "upper", subtitle: "lower" },
    ]) {
      const before = await count(PAIRED);
      const made = await road(PAIRED, { title: "First", ...body });
      expect(made.status, made.keys.join()).toBe(refused);
      expect(await count(PAIRED)).toBe(before);
    }
    const small = await road(PAIRED, { title: "First", subtitle: "lower" });
    expect(small.status, small.keys.join()).toBe(201);
    const smallRows = await rowsOf(PAIRED, small.id);
    expect(smallRows).toMatch(/"subtitle":"lower"/);
    expect(smallRows).not.toMatch(/"(sub_title|subTitle)":"/);
    const capital = await road(PAIRED, { title: "First", subTitle: "upper" });
    expect(capital.status, capital.keys.join()).toBe(201);
    const capitalRows = await rowsOf(PAIRED, capital.id);
    expect(capitalRows).toMatch(/"(sub_title|subTitle)":"upper"/);
    expect(capitalRows).not.toMatch(/"subtitle":"/);
    // Each by its own rule: the one a person may not set is left out, so the other is stored.
    const both = { title: "First", hairline: "open", hairLine: "closed" };
    const mine = await road(PAIRED, both);
    expect(mine.status, mine.keys.join()).toBe(201);
    const rows = await rowsOf(PAIRED, mine.id);
    expect(rows).toMatch(/"hairline":"open"/);
    expect(rows).not.toContain("closed");
    expect((await create(PAIRED, both, trusted)).status).toBe(409);
  };

  it.each(Object.keys(roads))(
    "keeps two fields told apart by a capital in their own columns through %s",
    async name => {
      const road = roads[name] as Road;
      if (dialect === "mysql") return onePerCreateOnMysql(road, name);
      for (const body of [
        { subtitle: "lower", subTitle: "upper" },
        { subTitle: "upper", subtitle: "lower" },
      ]) {
        const made = await road(PAIRED, { title: "First", ...body });
        expect(made.status, made.keys.join()).toBe(201);
        const rows = await rowsOf(PAIRED, made.id);
        expect(rows).toMatch(/"subtitle":"lower"/);
        expect(rows).toMatch(/"(sub_title|subTitle)":"upper"/);
      }
      // Each by its own rule: a person may set one of the two and not the other.
      const both = { title: "First", hairline: "open", hairLine: "closed" };
      const mine = await road(PAIRED, both);
      const rows = await rowsOf(PAIRED, mine.id);
      expect(rows).toContain("open");
      expect(rows).not.toContain("closed");
      const seeded = await create(PAIRED, both, trusted);
      const all = await rowsOf(PAIRED, seeded.id);
      expect(all).toMatch(/"hairline":"open"/);
      expect(all).toMatch(/"(hair_line|hairLine)":"closed"/);
    }
  );

  it("lays a duplicate's overrides over the copy by the field each names", async () => {
    const made = await create(
      NOTES,
      { title: "First", openNote: "copied", keptNote: "kept" },
      trusted
    );
    const copy = async (overrides: Doc): Promise<Answer> =>
      t.nextly
        .duplicate({
          collection: NOTES,
          id: String(made.id),
          overrides,
          ...person,
        } as never)
        .then(
          answer => ({
            id: String((answer as { item: Doc }).item.id),
            status: 201,
            keys: [],
          }),
          refusal
        );
    for (const key of ["openNote", "open_note", "OpenNote"]) {
      const made = await copy({ [key]: "given" });
      expect(made.status, made.keys.join()).toBe(201);
      expect((await stored(NOTES, made.id)).openNote).toBe("given");
    }
    expect(await copy({ Status: "published" })).toEqual({
      status: 400,
      keys: ["Status:UNKNOWN_FIELD"],
    });
    expect(await copy({ openNote: "a", open_note: "b" })).toEqual({
      status: 400,
      keys: ["open_note:UNKNOWN_FIELD"],
    });
  });

  it("judges a key as the field a collection declares by a system column's name", async () => {
    const visitor = { overrideAccess: false };
    for (const extra of [
      {},
      { status: "seen" },
      { _status: "seen" },
      { Status: "seen" },
    ]) {
      const made = await create(
        ANSWERS,
        { title: "T", data: "hello", ...extra },
        visitor
      );
      expect(await stored(ANSWERS, made.id)).toMatchObject({
        data: "checked hello",
        status: "new",
      });
    }
    const other = await create(
      ANSWERS,
      { title: "T", _data: "hello" },
      visitor
    );
    expect((await stored(ANSWERS, other.id)).data).toBe("checked hello");
    for (const extra of [{ _data: "raw" }, { Data: "raw" }]) {
      expect(
        await create(ANSWERS, { title: "T", data: "hello", ...extra }, visitor)
      ).toMatchObject({ status: 400 });
    }
  });

  it("hands a hook what a caller marked the row with under a symbol", async () => {
    for (const body of [
      { title: "T", data: "hello" },
      { title: "T", _data: "hello" },
      { title: "T", data: "hello", _isWorkingDraft: false },
    ]) {
      markSeen = undefined;
      const made = await create(
        ANSWERS,
        Object.assign(body, { [MARK]: "mine" }),
        trusted
      );
      expect(made.status).toBe(201);
      expect(markSeen).toBe("mine");
    }
  });

  it("keeps what a hook sets from the signed-in person, in either order", async () => {
    for (const body of [
      { title: "T", addedBy: "x", AddedBy: "somebody" },
      { title: "T", AddedBy: "somebody", addedBy: "x" },
      { title: "T", addedBy: "x", added_by: "somebody" },
    ]) {
      expect(await create(SIGNED, body, person)).toMatchObject({ status: 400 });
    }
    for (const body of [
      { title: "T" },
      { title: "T", addedBy: "x" },
      { title: "T", added_by: "somebody" },
      { title: "T", _addedBy: "somebody" },
    ]) {
      const made = await create(SIGNED, body, person);
      expect((await stored(SIGNED, made.id)).addedBy).toBe(EDITOR);
    }
  });

  describe("a value a hook leaves", () => {
    const run = async (
      phase: string,
      data: (data: Doc) => Doc,
      road: Road = roads["Direct API"] as Road,
      sent: Doc = {}
    ) => {
      hookLeaves = { phase, data };
      try {
        return await road(HOOKED, { title: "First", ...sent });
      } finally {
        hookLeaves = undefined;
      }
    };

    const phases = [
      ["beforeOperation", "Direct API"],
      ["beforeValidate", "Direct API"],
      ["beforeChange", "Direct API"],
      ["beforeOperation", "a caller's transaction"],
      ["beforeValidate", "a caller's transaction"],
      ["beforeChange", "a caller's transaction"],
    ] as const;

    it.each(phases)(
      "in %s through %s stands where the site's own code put it",
      async (phase, name) => {
        const road = roads[name] as Road;
        // The site's own value stands over a sent one, over a default, and as an object.
        const over = await run(
          phase,
          d => ({
            ...d,
            open_note: "hook",
            usual_note: "hook",
            Box: { boxNote: "hook" },
          }),
          road,
          { openNote: "sent", box: { boxNote: "sent" } }
        );
        expect(over.status, over.keys.join()).toBe(201);
        expect(await stored(HOOKED, over.id)).toMatchObject({
          openNote: "hook",
          usualNote: "hook",
          box: { boxNote: "hook" },
        });
        // Written before what was sent, it is replaced by it, but where the phase lays what a hook
        // returns over the data it was given.
        const under = await run(
          phase,
          d => ({ open_note: "hook", ...d }),
          road,
          { openNote: "sent" }
        );
        expect((await stored(HOOKED, under.id)).openNote).toBe(
          phase === "beforeChange" ? "hook" : "sent"
        );
      }
    );

    it.each(phases)(
      "in %s through %s is judged as the column it is stored in",
      async (phase, name) => {
        const road = roads[name] as Road;
        // Named as declared: the person may not publish.
        const plain = await run(
          phase,
          d => ({ ...d, status: "published" }),
          road
        );
        expect(plain.status).toBe(403);
        const other = await run(
          phase,
          d => ({ ...d, Status: "published" }),
          road
        );
        expect(other.status).toBe(403);
        // As a database compares a column's name, whatever its case.
        const upper = await run(
          phase,
          d => ({ ...d, STATUS: "published" }),
          road
        );
        expect(upper.status).toBe(403);
        const alone = await run(phase, d => ({ ...d, open_note: "b" }), road);
        expect(alone.status).toBe(201);
        expect((await stored(HOOKED, alone.id)).openNote).toBe("b");
        const same = await run(
          phase,
          d => ({ ...d, openNote: "b", open_note: "b" }),
          road
        );
        expect(same.status).toBe(201);
        expect((await stored(HOOKED, same.id)).openNote).toBe("b");
      }
    );

    it("before the rules are asked is held to them", async () => {
      const made = await run("beforeValidate", d => ({ ...d, kept_note: "x" }));
      expect(made.status).toBe(201);
      expect((await stored(HOOKED, made.id)).keptNote ?? null).toBeNull();
      expect(
        (
          await run("beforeValidate", d => ({
            ...d,
            short_word: "far too long",
          }))
        ).status
      ).toBe(400);
    });

    it("runs no hook for a body that spells a reserved name", async () => {
      hooksRun = 0;
      await create(HOOKED, { title: "First", Status: "published" }, person);
      expect(hooksRun).toBe(0);
      await create(HOOKED, { title: "First" }, person);
      expect(hooksRun).toBeGreaterThan(0);
    });
  });

  describe("a key a hook takes out", () => {
    const callers = {
      "a person": person,
      "a visitor": { overrideAccess: false },
      "trusted code": trusted,
    };
    let seen: string[] = [];
    /** Reads the token and answers with the data without it, as a captcha's hook does. */
    const takes = (phase: string) => (context: { data?: Doc; args?: Doc }) => {
      const given = (context.data ?? context.args?.data) as Doc | undefined;
      if (given && "captchaToken" in given) {
        seen.push(`${phase}:${String(given.captchaToken)}`);
        delete given.captchaToken;
      }
      return context.args ?? given;
    };

    it.each(
      ["beforeOperation", "beforeCreate", "beforeChange"].flatMap(phase =>
        [OPEN, OPEN_WORDS].flatMap(collection =>
          Object.keys(callers).map(who => [phase, collection, who] as const)
        )
      )
    )(
      "in %s of %s for %s never reaches the entry",
      async (phase, slug, who) => {
        const as = callers[who as keyof typeof callers];
        const body = () => ({ title: "First", captchaToken: "ok" });
        const hook = takes(phase) as never;
        seen = [];
        const before = phase === "beforeOperation";
        if (before) t.hooks.registerBeforeOperation(slug, hook);
        else t.hooks.register(phase as never, slug, hook);
        try {
          const made = await create(slug, body(), as);
          expect(made.status, made.keys.join()).toBe(201);
          expect(seen).toEqual([`${phase}:ok`]);
          expect(await rowsOf(slug, made.id)).not.toContain('"ok"');
        } finally {
          if (before) t.hooks.unregisterBeforeOperation(slug, hook);
          else t.hooks.unregister(phase as never, slug, hook);
        }
        // With no hook to take it out, it is refused by its name.
        const held = await count(slug);
        expect(await create(slug, body(), as)).toEqual({
          status: 400,
          keys: ["captchaToken:UNKNOWN_FIELD"],
        });
        expect(await count(slug)).toBe(held);
      }
    );

    it("in a caller's transaction never reaches the entry, on a create or an update", async () => {
      const road = roads["a caller's transaction"] as Road;
      const hook = takes("before") as never;
      seen = [];
      t.hooks.register("beforeCreate", OPEN, hook);
      t.hooks.register("beforeUpdate", OPEN, hook);
      try {
        const made = await road(OPEN, { title: "First", captchaToken: "ok" });
        expect(made.status, made.keys.join()).toBe(201);
        expect(seen).toEqual(["before:ok"]);
        const id = String(made.id);
        const refused = { status: 400, keys: ["captchaToken:UNKNOWN_FIELD"] };
        const data = { captchaToken: "ok", _overwrite: true };
        expect(
          await t.nextly
            .update({ collection: OPEN, id, data, ...person })
            .then(() => "stored", refusal)
        ).toEqual(refused);
        const update = () =>
          inTransaction(async tx => {
            const { id: updated } = await service().updateEntryInTransaction(
              tx,
              OPEN,
              id,
              { ...data, openNote: "saved" },
              context(person)
            );
            return { id: String(updated), status: 200, keys: [] } as Answer;
          });
        seen = [];
        expect(await update()).toMatchObject({ status: 200 });
        expect(seen).toEqual(["before:ok"]);
        expect((await stored(OPEN, id)).openNote).toBe("saved");
        t.hooks.unregister("beforeUpdate", OPEN, hook);
        expect(await update()).toEqual(refused);
      } finally {
        t.hooks.unregister("beforeCreate", OPEN, hook);
        t.hooks.unregister("beforeUpdate", OPEN, hook);
      }
    });

    it("left over, is named in the answer word for word", async () => {
      const handlers = createDynamicHandlers({
        config: { rateLimit: { enabled: false } },
      } as never);
      const path = `collections/${NOTES}/entries`;
      const response = await handlers.POST(
        new Request(`http://localhost/api/${path}`, {
          method: "POST",
          headers: {
            origin: "http://localhost",
            "content-type": "application/json",
            authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({ title: "First", captchaToken: "ok" }),
        }),
        { params: Promise.resolve({ params: path.split("/") }) } as never
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: {
          code: "VALIDATION_ERROR",
          message: "Validation failed.",
          data: {
            errors: [
              {
                path: "captchaToken",
                code: "UNKNOWN_FIELD",
                message:
                  '"captchaToken" is not a field of this collection, so a save cannot set it.',
              },
            ],
          },
        },
      });
    });
  });

  it("keeps an entry under review out of what readers see", async () => {
    const publisher = { overrideAccess: false, user: { id: "ctf-publisher" } };
    const plain = await create(
      REVIEWED,
      { title: "First", status: "published" },
      publisher
    );
    expect(plain.id).toBeUndefined();
    const other = await create(
      REVIEWED,
      { title: "First", Status: "published" },
      publisher
    );
    expect(other).toEqual({ status: 400, keys: ["Status:UNKNOWN_FIELD"] });
  });

  describe("an update in a caller's transaction", () => {
    const update = (id: string, data: Doc, as: object = person) =>
      inTransaction(async tx => {
        const made = await service().updateEntryInTransaction(
          tx,
          NOTES,
          id,
          { ...data, _overwrite: true },
          context(as)
        );
        return { id: String(made.id), status: 200, keys: [] } as Answer;
      });

    it("takes the declared names and refuses the rest", async () => {
      const { id } = await create(NOTES, { title: "First" }, person);
      if (id === undefined) throw new Error("nothing was created");
      expect(await update(id, { openNote: "said" })).toMatchObject({
        status: 200,
      });
      expect((await stored(NOTES, id)).openNote).toBe("said");
      for (const key of Object.keys(UNKNOWN)) {
        expect(await update(id, { [key]: UNKNOWN[key] })).toEqual({
          status: 400,
          keys: [`${key}:UNKNOWN_FIELD`],
        });
      }
      expect(await update(id, { open_note: "again" })).toMatchObject({
        status: 200,
      });
      expect(await update(id, { kept_note: "x", Kept: "x" })).toMatchObject({
        status: 200,
      });
      const doc = await stored(NOTES, id);
      expect(doc.openNote).toBe("again");
      expect([doc.kept ?? null, doc.keptNote ?? null]).toEqual([null, null]);
      expect(await isLive(NOTES, id)).toBe(false);
      expect(await update(id, { kept_note: "set" }, trusted)).toMatchObject({
        status: 200,
      });
      expect((await stored(NOTES, id)).keptNote).toBe("set");
    });
  });

  describe("inside a field group", () => {
    /** Each place an instance sits: how a body holds one, and how a read gives it back. */
    const PLACES: Record<
      string,
      { put: (card: Doc) => Doc; get: (doc: Doc) => Doc | undefined }
    > = {
      "a field group": {
        put: card => ({ card }),
        get: doc => doc.card as Doc,
      },
      "a list of field groups": {
        put: card => ({ cards: [card] }),
        get: doc => (doc.cards as Doc[])?.[0],
      },
      "a field offering several": {
        put: card => ({ zone: [{ _componentType: CARD, ...card }] }),
        get: doc => (doc.zone as Doc[])?.[0],
      },
      "a field group in a field group": {
        put: card => ({ card: { note: "outer", within: card } }),
        get: doc => (doc.card as Doc)?.within as Doc,
      },
    };
    const writes: Record<
      string,
      (data: Doc, as: object) => Promise<{ answer: Answer; doc?: Doc }>
    > = {
      "a create": async (data, as) => {
        const answer = await create(NOTES, { title: "First", ...data }, as);
        return {
          answer,
          doc: answer.id ? await stored(NOTES, answer.id) : undefined,
        };
      },
      "a create in a language of its own": async (data, as) => {
        const answer = await create(
          WORDS,
          { title: "Erste", ...data },
          { ...as, locale: "de" }
        );
        return {
          answer,
          doc: answer.id ? await stored(WORDS, answer.id, "de") : undefined,
        };
      },
      "an update": async (data, as) => {
        const { id } = await create(NOTES, { title: "First" }, trusted);
        try {
          await t.nextly.update({
            collection: NOTES,
            id: String(id),
            data: { ...data, _overwrite: true },
            ...as,
          });
        } catch (error) {
          return { answer: refusal(error) };
        }
        return {
          answer: { id, status: 200, keys: [] },
          doc: await stored(NOTES, id),
        };
      },
      "a Single's save": async (data, as) => {
        // Each run starts with nothing stored in the places it fills.
        await t.nextly.updateSingle({
          slug: HOME,
          data: {
            card: null,
            cards: null,
            zone: null,
            list: null,
            _overwrite: true,
          },
          ...trusted,
        });
        // The person's rights are read afresh at the start of this save. They are kept for some
        // seconds, and one that ran out while the save hashes a password would be read again with
        // the save's transaction open.
        resetEpochForTests();
        try {
          await t.nextly.updateSingle({
            slug: HOME,
            data: { ...data, _overwrite: true },
            ...as,
          });
        } catch (error) {
          return { answer: refusal(error) };
        }
        return {
          answer: { status: 200, keys: [] },
          doc: (await t.nextly.findSingle({
            slug: HOME,
            showHiddenFields: true,
            ...trusted,
          })) as Doc,
        };
      },
    };

    const each = Object.keys(writes).flatMap(write =>
      Object.keys(PLACES).map(place => [write, place] as const)
    );

    /** One write into one place: what it answers, and the instance stored there. */
    type Put = (
      instance: Doc,
      as: object
    ) => Promise<{ answer: Answer; held: Doc | undefined; text: string }>;
    const putIn = (write: string, place: string): Put => {
      const run = writes[write] as (typeof writes)[string];
      const { put, get } = PLACES[place] as (typeof PLACES)[string];
      return async (instance, as) => {
        const { answer, doc } = await run(put(instance), as);
        return {
          answer,
          held: doc && get(doc),
          text: JSON.stringify(doc ?? {}),
        };
      };
    };
    /** Values anyone may set are stored once, under the declared name. */
    const storesOpenValues = async (put: Put) => {
      const { answer, held } = await put(
        {
          note: "n",
          open_word: "said",
          text_word: "told",
          hidden_word: "kept back",
        },
        person
      );
      expect(answer.status, answer.keys.join()).toBeLessThan(300);
      expect(held).toMatchObject({
        note: "n",
        openWord: "said",
        textWord: "told",
        hiddenWord: "kept back",
      });
      expect(held).not.toHaveProperty("open_word");
    };
    /** A value the person may not set is judged alike under either name; trusted code's is stored. */
    const judgesByTheRule = async (put: Put) => {
      const answers: Answer[] = [];
      for (const name of ["keptWord", "kept_word"]) {
        const sealed = await put({ note: "n", [name]: "x" }, person);
        // Left out of what is stored, or refused where the save tells instances by their ids.
        const { status, keys } = sealed.answer;
        answers.push({ status, keys });
        if (status < 300) expect(sealed.held?.note).toBe("n");
        expect(sealed.text).not.toMatch(/kept_?word":"x"/i);
        const own = await put({ note: "n", [name]: "x" }, trusted);
        expect(own.held).toMatchObject({ keptWord: "x" });
      }
      expect(answers[1]).toEqual(answers[0]);
    };
    /** With both names the declared one's value stands, an empty one too; the other is no field. */
    const letsTheDeclaredStand = async (put: Put) => {
      for (const given of ["a", null]) {
        const twice = await put(
          { note: "n", openWord: given, open_word: "b" },
          person
        );
        expect(twice.answer.status).toBeLessThan(300);
        expect(twice.held?.openWord ?? null).toBe(given);
        expect(twice.held).not.toHaveProperty("open_word");
      }
    };

    it.each(each)(
      "%s in %s stores a column's name as the field's, by the field's own rules",
      async (write, place) => {
        const put = putIn(write, place);
        await storesOpenValues(put);
        await judgesByTheRule(put);
        for (const name of ["tinyWord", "tiny_word"]) {
          const long = await put({ [name]: "far too long" }, person);
          expect(long.answer.status).toBe(400);
        }
        await letsTheDeclaredStand(put);
        // A key that is neither is left out where the instance has columns, and does not fail.
        const other = await put({ note: "n", nonsense: "x" }, person);
        expect(other.answer.status).toBeLessThan(300);
      }
    );

    /** A value that is no instance, or list of them, for its field: whether the save refuses it. */
    const SHAPES: [string, (card: Doc) => Doc, "refused" | "ignored"][] = [
      ["an instance as text", c => ({ card: JSON.stringify(c) }), "refused"],
      ["a list where one is held", c => ({ card: [c] }), "refused"],
      ["a list as text", c => ({ cards: JSON.stringify([c]) }), "ignored"],
      ["one where a list is held", c => ({ cards: c }), "ignored"],
      ["a list of texts", c => ({ cards: [JSON.stringify(c)] }), "refused"],
      ["a mixed list as text", c => ({ zone: JSON.stringify([c]) }), "ignored"],
      [
        "a mixed list of texts",
        c => ({ zone: [JSON.stringify(c)] }),
        "ignored",
      ],
    ];
    it.each(SHAPES)("%s stores nothing", async (_name, shaped, answered) => {
      const secret = `s-${randomUUID()}`;
      const card = {
        _componentType: CARD,
        open_word: secret,
        kept_word: secret,
      };
      for (const write of Object.values(writes)) {
        const { answer } = await write(shaped(card), person);
        // Ignored means saved without it: a save that fails some other way stores nothing either.
        if (answered === "refused") expect(answer.status).toBe(400);
        else expect(answer.status).toBeLessThan(300);
      }
      for (const table of [`fg_${CARD}`, `fg_${CARD}_locales`]) {
        const rows = await t.adapter.select(table, {});
        expect(JSON.stringify(rows)).not.toContain(secret);
      }
    });

    /** Every password hash the tables hold, none of which may hold `secret` itself. */
    const hashesWithout = async (secret: string): Promise<Set<string>> => {
      const found = new Set<string>();
      for (const table of [
        `fg_${CARD}`,
        `fg_${INNER}`,
        `dc_${NOTES}`,
        `dc_${WORDS}`,
        `single_${HOME}`,
      ]) {
        const rows = JSON.stringify(await t.adapter.select(table, {}));
        expect(rows).not.toContain(secret);
        for (const [hash] of rows.matchAll(
          /\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}/g
        )) {
          found.add(hash);
        }
      }
      return found;
    };

    it.each(
      ["innerPin", "inner_pin"].flatMap(name =>
        each.map(([write, place]) => [name, write, place] as const)
      )
    )(
      "a password sent as %s by %s in %s is stored as its hash",
      async (name, write, place) => {
        const secret = `pw-${randomUUID()}`;
        const before = await hashesWithout(secret);
        const run = writes[write] as (typeof writes)[string];
        const { put } = PLACES[place] as (typeof PLACES)[string];
        const { answer } = await run(
          put({ note: "n", [name]: secret }),
          person
        );
        expect(answer.status).toBeLessThan(300);
        const added = [...(await hashesWithout(secret))].filter(
          hash => !before.has(hash)
        );
        const matches = await Promise.all(
          added.map(hash => verifyPassword(secret, hash))
        );
        expect(matches).toContain(true);
      }
    );

    it("leaves what a group or a list holds as it was sent, an instance in a list included", async () => {
      const inList = { note: "n", open_word: "said", kept_word: "x" };
      const sent = {
        box: { box_note: "said" },
        list: [{ rowCard: inList, row_note: "said" }],
      };
      const expectAsSent = (doc: Doc) => {
        const [row] = doc.list as Doc[];
        const { openWord, keptWord } = row?.rowCard as Doc;
        const { boxNote } = doc.box as Doc;
        expect(doc.box).toMatchObject({ box_note: "said" });
        expect(row).toMatchObject({ row_note: "said", rowCard: inList });
        for (const declared of [boxNote, openWord, keptWord]) {
          expect(declared ?? null).toBeNull();
        }
      };
      for (const as of [person, trusted]) {
        for (const write of Object.values(writes)) {
          const { answer, doc } = await write(sent, as);
          expect(answer.status, answer.keys.join()).toBeLessThan(300);
          expectAsSent(doc ?? {});
        }
      }
    });

    it("moves a column's name that looks like any other, for a field declared with a capital", async () => {
      const card = { title: "x", open: "said", u_r_l: "x", url: "nobody's" };
      const names = (doc: unknown) => {
        const held = (doc as Doc).card as Doc;
        return [held.Title, held.Open, held.URL].map(value => value ?? null);
      };
      const single = async (as: object) => {
        resetEpochForTests();
        await t.nextly.updateSingle({
          slug: OLDER_HOME,
          data: { card: { ...card }, _overwrite: true },
          ...as,
        } as never);
        return t.nextly.findSingle({ slug: OLDER_HOME, ...trusted } as never);
      };
      for (const [as, expected] of [
        [person, [null, "said", null]],
        [trusted, ["x", "said", "x"]],
      ] as const) {
        const made = await create(OLDER, { title: "T", card: { ...card } }, as);
        expect(made.status, made.keys.join()).toBe(201);
        expect(names(await stored(OLDER, made.id))).toEqual(expected);
        const { id } = await create(OLDER, { title: "T" }, trusted);
        await t.nextly.update({
          collection: OLDER,
          id: String(id),
          data: { card: { ...card }, _overwrite: true },
          ...as,
        } as never);
        expect(names(await stored(OLDER, id))).toEqual(expected);
        expect(names(await single(as))).toEqual(expected);
      }
    });
  });
});

/** Give the Public role the right to create in the collections a visitor writes. */
async function openToVisitors(t: TestNextly): Promise<void> {
  const roles = (await t.nextly.roles.find({ limit: 100 })).items as {
    id: string;
    slug: string;
  }[];
  const visitors = roles.find(role => role.slug === "public");
  if (!visitors) throw new Error("the Public role was not seeded");
  for (let page = 1; ; page++) {
    const found = await t.nextly.permissions.find({ limit: 100, page });
    for (const each of found.items as {
      id: string;
      action: string;
      resource: string;
    }[]) {
      if (
        each.action !== "create" ||
        ![OPEN, OPEN_WORDS, ANSWERS].includes(each.resource)
      )
        continue;
      await t.adapter.insert("role_permissions", {
        id: randomUUID(),
        role_id: visitors.id,
        permission_id: String(each.id),
        created_at: new Date(),
      });
    }
    if (!found.meta.hasNext) return;
  }
}
