/**
 * What changed in a translated field's source since its translation was made, and "Keep current":
 * who may ask, what each answer is, and that keeping a translation moves its record alone.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../../__tests__/fixtures/permission-holders";
import { clearRuleFilterReports } from "../../../../auth/access/rule-answer";
import { apiKeyScope } from "../../../../auth/authenticated-scope";
import { buildClaims } from "../../../../auth/jwt/claims";
import { signAccessToken } from "../../../../auth/jwt/sign";
import { resetSessionStandingForTests } from "../../../../auth/session/session-standing";
import {
  defineCollection,
  defineSingle,
  group,
  repeater,
  text,
} from "../../../../config";
import { container } from "../../../../di/container";
import type { Nextly } from "../../../../direct-api/nextly";
import { NextlyError } from "../../../../errors";
import { getActiveHookRegistry } from "../../../../hooks/hook-registry";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../../routeHandler";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import { valueFingerprint } from "../../provenance/value-fingerprint";
import type { DocumentCaller, TranslatedDocument } from "../document-access";
import { keepCurrent, sourceChange } from "../source-review";
import { unitProvenancePath } from "../unit-address";
import { translationUnits } from "../units";

let t: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  resetSessionStandingForTests();
  await t?.destroy();
  t = undefined;
  clearRuleFilterReports();
});

const notEnglish = ({ locale }: { locale?: string }) => locale !== "en";
const notSpanish = ({ locale }: { locale?: string }) => locale !== "es";
/** The caller's own entries: a filter over the entry's `owner`. */
const ownEntries = ({ user }: { user: { id: string } | null }) =>
  ({ owner: { equals: user?.id ?? "" } }) as unknown as boolean;

/** `asInstalled` keeps each language's text as every installation does, not in the earlier layout. */
async function boot(
  dialect: TestDialect,
  { asInstalled = false } = {}
): Promise<TestNextly> {
  t = await createTestNextly({
    dialect,
    ...(asInstalled ? { perLanguageStorage: true } : {}),
    localization: { locales: ["en", "es", "fr"], defaultLocale: "en" },
    collections: [
      defineCollection({
        slug: "posts",
        localized: true,
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "code", localized: false }),
          // Each rule told the language the field is read or written in.
          text({
            name: "hidden",
            localized: true,
            access: { read: () => false },
          }),
          text({
            name: "annOnly",
            localized: true,
            access: { read: ({ user }) => user?.id === "ann" },
          }),
          text({
            name: "sourceHidden",
            localized: true,
            access: { read: notEnglish },
          }),
          text({
            name: "locked",
            localized: true,
            access: { update: notSpanish },
          }),
          // What a reader is shown is not what is stored.
          text({
            name: "masked",
            localized: true,
            hooks: { afterRead: [() => "***"] },
          }),
        ],
      }),
      defineCollection({
        slug: "notes",
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title", localized: true }),
          // No field of this collection carries a read hook, so what is kept
          // of a text is shown, as it is where nothing may change the read.
          text({
            name: "annOnly",
            localized: true,
            access: { read: ({ user }) => user?.id === "ann" },
          }),
        ],
      }),
      // A repeater one of whose texts a reader may not see, and one whose
      // drafts hold its rows. A group's text beside it.
      defineCollection({
        slug: "pages",
        localized: true,
        fields: [
          text({ name: "title", localized: true }),
          repeater({
            name: "sections",
            fields: [
              text({ name: "caption" }),
              text({ name: "secret", access: { read: () => false } }),
            ],
          }),
          group({ name: "seo", fields: [text({ name: "metaTitle" })] }),
        ],
      }),
      defineCollection({
        slug: "drafts",
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title", localized: true }),
          repeater({
            name: "sections",
            fields: [text({ name: "caption" })],
          }),
        ],
      }),
      // A repeater whose text, not the repeater, has a hook run as it is read.
      defineCollection({
        slug: "hooked",
        localized: true,
        fields: [
          text({ name: "title", localized: true }),
          repeater({
            name: "sections",
            fields: [
              text({
                name: "caption",
                hooks: { afterRead: [({ value }) => value] },
              }),
            ],
          }),
        ],
      }),
      // A hook run as the title is read, which writes the caption of the repeater beside it: a
      // hook on one field is handed the whole document, so what it makes of another field's text
      // counts too.
      defineCollection({
        slug: "across",
        localized: true,
        fields: [
          text({
            name: "title",
            localized: true,
            hooks: {
              afterRead: [
                ({ value, data }) => {
                  if (Array.isArray(data.sections)) {
                    for (const row of data.sections) {
                      if (row.caption === "private") row.caption = "***";
                    }
                  }
                  return value;
                },
              ],
            },
          }),
          repeater({ name: "sections", fields: [text({ name: "caption" })] }),
        ],
      }),
      // Drafts that hold its rows, and a hook run as it is read on the text
      // beside the caption, not on the caption.
      defineCollection({
        slug: "beside",
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title", localized: true }),
          repeater({
            name: "sections",
            fields: [
              text({
                name: "heading",
                hooks: { afterRead: [({ value }) => value] },
              }),
              text({ name: "caption" }),
            ],
          }),
        ],
      }),
      // A repeater whose text beside the caption is read through a hook that writes the caption:
      // what a reader is shown of a text is not made by its own field's hooks alone.
      defineCollection({
        slug: "writer",
        localized: true,
        fields: [
          text({ name: "title", localized: true }),
          repeater({
            name: "sections",
            fields: [
              text({
                name: "heading",
                hooks: {
                  afterRead: [
                    ({ value, data }) => {
                      if (data.caption === "private") data.caption = "***";
                      return value;
                    },
                  ],
                },
              }),
              text({ name: "caption" }),
            ],
          }),
        ],
      }),
      // Drafts that hold its rows, and a hook run as it is read on the caption itself, which
      // leaves the caption as it is.
      defineCollection({
        slug: "selfhook",
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title", localized: true }),
          repeater({
            name: "sections",
            fields: [
              text({
                name: "caption",
                hooks: { afterRead: [({ value }) => value] },
              }),
            ],
          }),
        ],
      }),
      // Drafts that hold its rows, and a hook on the caption itself, which fills the blank a clear
      // left with a placeholder, as a hook that shows one for an empty text reads.
      defineCollection({
        slug: "filled",
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title", localized: true }),
          repeater({
            name: "sections",
            fields: [
              text({
                name: "caption",
                hooks: {
                  afterRead: [
                    ({ value }) =>
                      value === null || value === undefined || value === ""
                        ? "none"
                        : value,
                  ],
                },
              }),
            ],
          }),
        ],
      }),
      // Its update rule admits no Spanish.
      defineCollection({
        slug: "guarded",
        localized: true,
        access: { update: notSpanish },
        fields: [text({ name: "title", localized: true })],
      }),
      // Read and changed by their owner alone.
      defineCollection({
        slug: "owned",
        localized: true,
        access: { read: ownEntries, update: ownEntries },
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "owner", localized: false }),
        ],
      }),
      // Changed in Spanish alone.
      defineCollection({
        slug: "spanish",
        localized: true,
        access: { update: ({ locale }) => locale === "es" },
        fields: [text({ name: "title", localized: true })],
      }),
      // Read by nobody.
      defineCollection({
        slug: "secrets",
        localized: true,
        access: { read: () => false },
        fields: [text({ name: "title", localized: true })],
      }),
    ],
    singles: [
      defineSingle({
        slug: "banner",
        localized: true,
        fields: [text({ name: "headline", localized: true })],
      }),
      // Its drafts are held, and shown to a caller who may publish it alone.
      defineSingle({
        slug: "banner2",
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [text({ name: "headline", localized: true })],
      }),
      defineSingle({
        slug: "unwritten",
        localized: true,
        fields: [text({ name: "headline", localized: true })],
      }),
    ],
  });
  const slugs = [
    "posts",
    "notes",
    "pages",
    "drafts",
    "hooked",
    "across",
    "beside",
    "writer",
    "selfhook",
    "filled",
    "guarded",
    "owned",
    "spanish",
    "secrets",
    "banner",
    "banner2",
    "unwritten",
  ];
  await userWhoMay(t, "ann", "read", slugs);
  await grantTo(t, "ann", "update", slugs);
  // May read, and change nothing.
  await userWhoMay(t, "ben", "read", slugs);
  // May read and put a pending change live, and change nothing.
  await userWhoMay(t, "carl", "read", slugs);
  await grantTo(t, "carl", "publish", slugs);
  return t;
}

const ANN: DocumentCaller = {
  user: { id: "ann", email: "ann@x.test", roles: [] },
};
const TRUSTED: DocumentCaller = { overrideAccess: true };
const BEN: DocumentCaller = {
  user: { id: "ben", email: "ben@x.test", roles: [] },
};
const CARL: DocumentCaller = {
  user: { id: "carl", email: "carl@x.test", roles: [] },
};

const handler = () => container.get<CollectionsHandler>("collectionsHandler");

async function save(
  document: TranslatedDocument,
  locale: string,
  data: Record<string, unknown>
): Promise<void> {
  if (document.kind === "single") {
    await t!.nextly.updateSingle({
      slug: document.slug,
      locale,
      data: { ...data, _overwrite: true },
    } as never);
    return;
  }
  const result = await handler().updateEntry(
    {
      collectionName: document.slug,
      entryId: document.id,
      overrideAccess: true,
      locale,
      user: { id: "ann" },
    },
    { ...data, _overwrite: true }
  );
  if (!result.success) {
    throw new Error(`save refused: ${result.statusCode} ${result.message}`);
  }
}

async function entry(
  slug: string,
  data: Record<string, unknown>
): Promise<TranslatedDocument & { kind: "collection" }> {
  const created = (await t!.nextly.create({
    collection: slug,
    locale: "en",
    data,
  } as never)) as unknown as { item: { id: string } };
  return { kind: "collection", slug, id: created.item.id };
}

interface RecordRow {
  id: string;
  entryId: string;
  locale: string;
  partState: string;
  fieldPath: string;
  origin: string;
  engine: string | null;
  actorId: string | null;
  valueFingerprint: string;
  sourceLocale: string | null;
  sourceFingerprint: string | null;
}

/** One field's records in Spanish, live before draft. */
async function recordsOf(field = "title"): Promise<RecordRow[]> {
  const rows = await t!.adapter.select<RecordRow>(
    "nextly_translation_provenance"
  );
  return rows
    .filter(row => row.locale === "es" && row.fieldPath === field)
    .sort((a, b) => b.partState.localeCompare(a.partState));
}

async function valuesKept(): Promise<unknown[]> {
  const rows = await t!.adapter.select<{ content: { value: unknown } }>(
    "nextly_translation_sources"
  );
  return rows.map(row => row.content.value);
}

/** The code a refusal carries. */
async function refusalOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (NextlyError.is(error)) return error.code;
    throw error;
  }
  return "not refused";
}

/** A REST request as Ann, and what it was answered. */
async function rest(
  method: "GET" | "POST",
  path: string[],
  query = "",
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown> }> {
  const token = await signAccessToken(
    buildClaims({
      userId: "ann",
      email: "ann@x.test",
      name: "Ann",
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  const handlers = createDynamicHandlers() as unknown as Record<
    string,
    (request: Request, context: unknown) => Promise<Response>
  >;
  const res = await handlers[method]!(
    new Request(`http://localhost/api/${path.join("/")}${query}`, {
      method,
      headers: {
        cookie: `nextly_session=${token}`,
        origin: "http://localhost",
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve({ params: path }) }
  );
  const json = (await res.json()) as Record<string, unknown>;
  return {
    status: res.status,
    data: (json.data ?? json) as Record<string, unknown>,
  };
}

/** An entry's REST path for one of the two operations. */
const entryPath = (
  document: TranslatedDocument & { kind: "collection" },
  action: "source-change" | "keep-current"
) => ["collections", document.slug, "entries", document.id, action];

/** Runs `work` in each transaction that locks a row of `table`, once it has. */
function whenLocked(
  table: string,
  work: (tx: TransactionContext) => Promise<unknown>
): void {
  const transaction = t!.adapter.transaction.bind(t!.adapter);
  vi.spyOn(t!.adapter, "transaction").mockImplementation((callback, options) =>
    transaction(tx => {
      const lockRow = tx.lockRow.bind(tx);
      tx.lockRow = async (locked, id) => {
        await lockRow(locked, id);
        if (locked === table) await work(tx);
      };
      return callback(tx);
    }, options)
  );
}

/** Has every Spanish record say its value was made from `locale`. */
async function madeFrom(locale: string): Promise<void> {
  await t!.adapter.update(
    "nextly_translation_provenance",
    { sourceLocale: locale },
    { and: [{ column: "locale", op: "=", value: "es" }] }
  );
}

/** A note live in Spanish, out of date, whose held draft cleared the Spanish title. */
async function clearedInDraft(): Promise<TranslatedDocument> {
  const note = await entry("notes", { title: "Hi" });
  await save(note, "en", { status: "published" });
  await save(note, "es", { title: "Hola", status: "published" });
  await save(note, "en", { title: "Hello" });
  await save(note, "en", { status: "published" });
  await save(note, "es", { title: "" });
  expect((await recordsOf()).map(row => row.partState)).toEqual(["live"]);
  return note;
}

const inSpanish = (field = "title") => ({ locale: "es", field });

/** The rows of the entry's `field`, each with its id, as stored. */
async function rowsOf(
  document: TranslatedDocument,
  field = "sections"
): Promise<{ id: string }[]> {
  const read = await handler().getEntry({
    collectionName: document.slug,
    entryId: (document as { id: string }).id,
    locale: "en",
    overrideAccess: true,
  });
  return ((read.data as Record<string, unknown>)[field] ?? []) as {
    id: string;
  }[];
}

/** Each text's out-of-date state, as a trusted read of the units names it. */
async function agesOf(
  document: TranslatedDocument
): Promise<Record<string, boolean | undefined>> {
  const { units } = await translationUnits(document, TRUSTED, { locale: "es" });
  return Object.fromEntries(units.map(unit => [unit.path, unit.outOfDate]));
}

/** The path of one row's caption. */
const captionOf = (row: string) =>
  unitProvenancePath([{ field: "sections" }, { row }, { field: "caption" }]);

/** The path of the group's text. */
const META_TITLE = unitProvenancePath([
  { field: "seo" },
  { field: "metaTitle" },
]);

/** The code of the issue a refusal names, or its own where it names none. */
async function issueOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (!NextlyError.is(error)) throw error;
    const issues = (
      error.publicData as { errors?: { code: string }[] } | undefined
    )?.errors;
    return issues?.map(issue => issue.code).join() ?? error.code;
  }
  return "not refused";
}

/**
 * An entry of `slug` live in Spanish, whose held draft cleared the Spanish caption of its one row,
 * and the row's id.
 */
async function captionClearedInDraft(slug: string): Promise<{
  page: TranslatedDocument & { kind: "collection" };
  first: string;
}> {
  const page = await entry(slug, {
    title: "Hi",
    sections: [{ caption: "one" }],
  });
  const [first] = (await rowsOf(page)).map(row => row.id);
  await save(page, "en", { status: "published" });
  await save(page, "es", {
    sections: [{ id: first, caption: "uno" }],
    status: "published",
  });
  await save(page, "es", {
    sections: [{ id: first, caption: "" }],
  });
  expect((await recordsOf(captionOf(first))).map(row => row.partState)).toEqual(
    ["live"]
  );
  return { page, first };
}

/** A page of two rows, translated into Spanish from English, and the rows' ids. */
async function translatedPage(): Promise<{
  page: TranslatedDocument & { kind: "collection" };
  first: string;
  second: string;
}> {
  const page = await entry("pages", {
    title: "Hi",
    sections: [{ caption: "one" }, { caption: "two" }],
  });
  const [first, second] = (await rowsOf(page)).map(row => row.id);
  await save(page, "es", {
    sections: [
      { id: first, caption: "uno" },
      { id: second, caption: "dos" },
    ],
  });
  return { page, first, second };
}

/** A "Keep current" of what `sourceChange` shows `caller` of the field. */
async function keepShown(
  document: TranslatedDocument,
  caller: DocumentCaller = ANN,
  field = "title"
): Promise<void> {
  const shown = await sourceChange(document, caller, inSpanish(field));
  await keepCurrent(document, caller, {
    ...inSpanish(field),
    valueFingerprint: shown.valueFingerprint ?? "",
    sourceFingerprint: shown.sourceFingerprint ?? "",
  });
}

describe.each(getConfiguredTestDialects())(
  "what changed in a translated field's source (%s)",
  dialect => {
    it("is the source then and now, for an entry and for a Single", async () => {
      await boot(dialect);
      const note = await entry("notes", { title: "Hi" });
      await save(note, "es", { title: "Hola" });
      await save(note, "en", { title: "Hello" });
      expect(await sourceChange(note, ANN, inSpanish())).toEqual({
        available: true,
        sourceLocale: "en",
        before: "Hi",
        after: "Hello",
        valueFingerprint: valueFingerprint("Hola"),
        sourceFingerprint: valueFingerprint("Hello"),
        origin: "person",
      });

      const banner = { kind: "single", slug: "banner" } as const;
      await save(banner, "en", { headline: "Sale" });
      await save(banner, "es", { headline: "Rebajas" });
      await save(banner, "en", { headline: "Big sale" });
      expect(
        await sourceChange(banner, ANN, inSpanish("headline"))
      ).toMatchObject({ available: true, before: "Sale", after: "Big sale" });
    });

    it("is of the language the value was made from", async () => {
      await boot(dialect);
      const note = await entry("notes", { title: "Hi" });
      await save(note, "fr", { title: "Salut" });
      const french = await handler().getEntry({
        collectionName: "notes",
        entryId: note.id,
        locale: "fr",
        overrideAccess: true,
      });
      await save(note, "es", {
        title: "Salut",
        _provenance: {
          title: {
            origin: "copy",
            sourceLocale: "fr",
            sourceRevision: (french.data as Record<string, unknown>)._rev,
          },
        },
      });
      await save(note, "fr", { title: "Bonjour" });
      expect(await sourceChange(note, ANN, inSpanish())).toMatchObject({
        available: true,
        sourceLocale: "fr",
        before: "Salut",
        after: "Bonjour",
      });
    });

    it("tells a source that was empty from one that was not kept", async () => {
      await boot(dialect);
      const note = await entry("notes", { title: "Hi" });
      await save(note, "en", { title: "" });
      await save(note, "es", { title: "Hola" });
      await save(note, "en", { title: "Hello" });
      const empty = await sourceChange(note, ANN, inSpanish());
      expect(empty).toMatchObject({
        available: true,
        before: "",
        after: "Hello",
      });

      await t!.adapter.delete("nextly_translation_sources", {
        and: [{ column: "fieldPath", op: "=", value: "title" }],
      });
      const lost = await sourceChange(note, ANN, inSpanish());
      expect(lost).toMatchObject({
        available: false,
        reason: "not-kept",
        sourceLocale: "en",
        after: "Hello",
      });
      expect(lost).not.toHaveProperty("before");
    });

    it("says why where there is nothing to show", async () => {
      await boot(dialect);
      const post = await entry("posts", { title: "Hi" });
      await save(post, "es", {
        title: "Hi",
        _provenance: { title: { origin: "copy", sourceLocale: "en" } },
      });
      expect(await sourceChange(post, ANN, inSpanish())).toMatchObject({
        available: false,
        reason: "source-moved",
      });

      await save(post, "es", {
        title: "Hola",
        _provenance: { title: { origin: "original" } },
      });
      const original = await sourceChange(post, ANN, inSpanish());
      expect(original).toMatchObject({ available: false, reason: "original" });
      // It has no source, so none is named and none is shown.
      expect(original).not.toHaveProperty("sourceLocale");
      expect(original).not.toHaveProperty("after");

      await t!.adapter.delete("nextly_translation_provenance", {
        and: [{ column: "locale", op: "=", value: "es" }],
      });
      expect(await sourceChange(post, ANN, inSpanish())).toMatchObject({
        available: false,
        reason: "unknown-origin",
        sourceLocale: "en",
        after: "Hi",
        valueFingerprint: valueFingerprint("Hola"),
      });
    });

    it("is of the held draft where there is one", async () => {
      await boot(dialect);
      const note = await entry("notes", { title: "Hi" });
      await save(note, "en", { status: "published" });
      await save(note, "es", { title: "Hola", status: "published" });
      await save(note, "en", { title: "Hello" });
      await save(note, "en", { status: "published" });
      await save(note, "es", { title: "Hola 2" });
      expect(await sourceChange(note, ANN, inSpanish())).toMatchObject({
        available: true,
        before: "Hello",
        valueFingerprint: valueFingerprint("Hola 2"),
      });
    });

    it("shows no older text where a hook changes what the reader sees of the source", async () => {
      await boot(dialect);
      const post = await entry("posts", { masked: "Secret one" });
      await save(post, "es", { masked: "Secreto" });
      await save(post, "en", { masked: "Secret two" });
      const change = await sourceChange(post, ANN, inSpanish("masked"));
      expect(change).toMatchObject({
        available: false,
        reason: "not-kept",
        after: "***",
      });
      expect(JSON.stringify(change)).not.toContain("Secret");
    });

    it("shows no older text where a hook may change the field, though it left today's value as it is", async () => {
      await boot(dialect);
      const note = await entry("notes", { title: "Secret" });
      await save(note, "es", { title: "Secreto" });
      await save(note, "en", { title: "" });
      // The control: nothing changes the read, so the older text is shown.
      expect(await sourceChange(note, ANN, inSpanish())).toMatchObject({
        available: true,
        before: "Secret",
      });

      // Withholds the title. It is empty now, so today's reads as it is stored.
      getActiveHookRegistry().register(
        "afterRead",
        "notes",
        ({ data }) => ({ ...(data as object), title: "" }) as never
      );
      const change = await sourceChange(note, ANN, inSpanish());
      expect(change).toMatchObject({ available: false, reason: "not-kept" });
      expect(JSON.stringify(change)).not.toContain("Secret");

      const banner = { kind: "single", slug: "banner" } as const;
      await save(banner, "en", { headline: "Secret" });
      await save(banner, "es", { headline: "Secreto" });
      await save(banner, "en", { headline: "" });
      expect(
        await sourceChange(banner, ANN, inSpanish("headline"))
      ).toMatchObject({ available: true, before: "Secret" });
      getActiveHookRegistry().register(
        "afterRead",
        "single:banner",
        ({ data }) => ({ ...(data as object), headline: "" }) as never
      );
      expect(
        await sourceChange(banner, ANN, inSpanish("headline"))
      ).toMatchObject({ available: false, reason: "not-kept" });
    });

    it("is of the live value for a reader who is not shown the held draft", async () => {
      await boot(dialect);
      const note = await entry("notes", { title: "Hi" });
      await save(note, "en", { status: "published" });
      await save(note, "es", { title: "Hola", status: "published" });
      await save(note, "en", { title: "Hello" });
      await save(note, "en", { status: "published" });
      // Held, and made from the source as it is now.
      await save(note, "es", { title: "Borrador" });

      expect(await sourceChange(note, BEN, inSpanish())).toMatchObject({
        available: true,
        before: "Hi",
        after: "Hello",
        valueFingerprint: valueFingerprint("Hola"),
      });
      // The control: an editor is shown the draft, and is told of it.
      expect(await sourceChange(note, ANN, inSpanish())).toMatchObject({
        before: "Hello",
        valueFingerprint: valueFingerprint("Borrador"),
      });
    });

    // Broken by asking the update gate of a caller whose read showed the held draft: the records
    // named were the live one's.
    it("is of the held draft for a caller who may publish the Single without updating it", async () => {
      await boot(dialect);
      const banner = { kind: "single", slug: "banner2" } as const;
      await save(banner, "en", { headline: "Sale", status: "published" });
      await save(banner, "es", {
        headline: "Rebajas",
        status: "published",
        _provenance: { headline: { origin: "machine", engine: "deepl" } },
      });
      // Held, and written by nobody the save names.
      await save(banner, "es", { headline: "Borrador" });
      expect(
        (await recordsOf("headline")).map(row => [row.partState, row.origin])
      ).toEqual([
        ["live", "machine"],
        ["draft", "import"],
      ]);

      expect(
        await sourceChange(banner, CARL, inSpanish("headline"))
      ).toMatchObject({
        valueFingerprint: valueFingerprint("Borrador"),
        origin: "import",
      });
      // The control: a reader shown the live value is told of the live record.
      expect(
        await sourceChange(banner, BEN, inSpanish("headline"))
      ).toMatchObject({
        valueFingerprint: valueFingerprint("Rebajas"),
        origin: "machine",
      });
    });

    // Broken by naming no origin, and by naming the live record's to a caller shown the held draft.
    it("names the origin of the value shown: the held draft's to an editor, the live one's to a reader", async () => {
      await boot(dialect);
      const note = await entry("notes", { title: "Hi" });
      await save(note, "en", { status: "published" });
      await save(note, "es", {
        title: "Hola",
        status: "published",
        _provenance: { title: { origin: "machine", engine: "deepl" } },
      });
      // Held, and written by a person.
      await save(note, "es", { title: "Borrador" });
      expect((await recordsOf()).map(row => row.origin)).toEqual([
        "machine",
        "person",
      ]);

      expect(await sourceChange(note, ANN, inSpanish())).toMatchObject({
        valueFingerprint: valueFingerprint("Borrador"),
        origin: "person",
      });
      expect(await sourceChange(note, BEN, inSpanish())).toMatchObject({
        valueFingerprint: valueFingerprint("Hola"),
        origin: "machine",
      });
    });

    // Broken by naming the live record's origin of a held draft that cleared the value.
    it("names no origin where the value shown has no record", async () => {
      await boot(dialect);
      const note = await clearedInDraft();
      expect(await sourceChange(note, ANN, inSpanish())).toMatchObject({
        available: false,
        origin: null,
      });
      // The control: the live value has its record.
      expect(await sourceChange(note, BEN, inSpanish())).toMatchObject({
        origin: "person",
      });

      await t!.adapter.delete("nextly_translation_provenance", {
        and: [{ column: "locale", op: "=", value: "es" }],
      });
      expect(await sourceChange(note, BEN, inSpanish())).toMatchObject({
        available: false,
        reason: "unknown-origin",
        origin: null,
      });
    });

    it("asks the field rules of a trusted call that asks for them, as whoever it names", async () => {
      await boot(dialect);
      const note = await entry("notes", { annOnly: "Secret" });
      await save(note, "es", { annOnly: "Secreto" });
      await save(note, "en", { annOnly: "Other" });
      const { translations } = t!.nextly as unknown as Nextly;
      const named = {
        collection: "notes",
        id: note.id,
        ...inSpanish("annOnly"),
        overrideAccess: true,
      };
      for (const narrowed of [
        { enforceFieldAccess: true },
        // Whoever makes the call, the rule is asked of the one it names.
        {
          enforceFieldAccess: true,
          user: { id: "ann" },
          fieldAccessUser: { id: "ben" },
        },
      ]) {
        expect(
          await refusalOf(translations.sourceChange({ ...named, ...narrowed }))
        ).toBe("NOT_FOUND");
      }
      const shown = { available: true, before: "Secret" };
      expect(
        await translations.sourceChange({
          ...named,
          enforceFieldAccess: true,
          user: { id: "ben" },
          fieldAccessUser: { id: "ann" },
        })
      ).toMatchObject(shown);
      // The control: a trusted call that does not ask for them.
      expect(await translations.sourceChange(named)).toMatchObject(shown);
    });

    it("names the fingerprint of the source it shows, where that is saved as it is read", async () => {
      await boot(dialect);
      const post = await entry("posts", { title: "Hi" });
      await save(post, "es", { title: "Hola" });
      const getEntry = handler().getEntry.bind(handler());
      let saved = 0;
      let saves = 0;
      const savedAfterRead = (times: number) => {
        saves = 0;
        vi.spyOn(handler(), "getEntry").mockImplementation(async params => {
          const answer = await getEntry(params);
          // Only the review's own reads of the source: the site's read of every language once a
          // save has committed (who to tell that a translation is behind) is not one of them.
          if (
            params.locale === "en" &&
            params.translations !== "all" &&
            saves < times
          ) {
            saves += 1;
            saved += 1;
            await save(post, "en", { title: `Hello ${saved}` });
          }
          return answer;
        });
      };

      savedAfterRead(1);
      const shown = await sourceChange(post, ANN, inSpanish());
      expect(saves).toBe(1);
      expect(shown).toMatchObject({
        after: "Hello 1",
        sourceFingerprint: valueFingerprint("Hello 1"),
      });

      // Saved at every read: no fingerprint is given of a value that was not shown.
      savedAfterRead(9);
      expect(await sourceChange(post, ANN, inSpanish())).not.toHaveProperty(
        "sourceFingerprint"
      );
    });

    // Broken by naming the fingerprint the translation has once it was read, whatever it was then.
    it("names the fingerprint of the translation that was shown, where that is saved as it is read", async () => {
      await boot(dialect);
      const post = await entry("posts", { title: "Hi" });
      await save(post, "es", { title: "Hola" });
      const getEntry = handler().getEntry.bind(handler());
      let shown: unknown;
      let saved = 0;
      let left = 0;
      vi.spyOn(handler(), "getEntry").mockImplementation(async params => {
        const answer = await getEntry(params);
        if (params.locale === "es" && left > 0) {
          left -= 1;
          saved += 1;
          shown = (answer.data as { title?: unknown }).title;
          await save(post, "es", { title: `Hola ${saved}` });
        } else if (params.locale === "es") {
          shown = (answer.data as { title?: unknown }).title;
        }
        return answer;
      });

      // Saved at the first reading of it, and at the first two.
      for (const times of [1, 2]) {
        left = times;
        const { valueFingerprint: named } = await sourceChange(
          post,
          ANN,
          inSpanish()
        );
        expect(left).toBe(0);
        expect(named).toBe(valueFingerprint(shown));
      }

      // Saved at every one: no fingerprint is given of a value that was not shown.
      left = 99;
      const unsettled = await sourceChange(post, ANN, inSpanish());
      expect(unsettled).not.toHaveProperty("valueFingerprint");
      // Nor the origin of a record read after the value was, which may
      // describe a save later than the one shown.
      expect(unsettled).toMatchObject({ origin: null });
    });

    it("tells of no source in a language the site no longer has", async () => {
      await boot(dialect);
      const post = await entry("posts", { title: "Hi" });
      await save(post, "es", { title: "Hola" });
      await madeFrom("de");
      const change = await sourceChange(post, ANN, inSpanish());
      expect(change).toMatchObject({
        available: false,
        reason: "source-language-removed",
        sourceLocale: "de",
      });
      // Not the default language's value under the other's name.
      expect(change).not.toHaveProperty("after");
      expect(change).not.toHaveProperty("sourceFingerprint");
    });

    it("is not of the live value where the held draft cleared it", async () => {
      await boot(dialect);
      const note = await clearedInDraft();
      const change = await sourceChange(note, ANN, inSpanish());
      expect(change).toMatchObject({
        available: false,
        reason: "unknown-origin",
      });
      expect(change).not.toHaveProperty("valueFingerprint");
    });

    // Broken by reading a held draft's literal text "null" as the null it is not: the draft's
    // stored value was JSON-parsed, and a draft holding it was judged a cleared translation.
    it('names the record of a held draft whose text is the literal "null"', async () => {
      await boot(dialect);
      const note = await entry("notes", { title: "Hi" });
      await save(note, "en", { status: "published" });
      await save(note, "es", { title: "Hola", status: "published" });
      await save(note, "en", { title: "Hello" });
      await save(note, "en", { status: "published" });
      await save(note, "es", { title: "null" });
      expect(await sourceChange(note, ANN, inSpanish())).toMatchObject({
        available: true,
        before: "Hello",
        valueFingerprint: valueFingerprint("null"),
        origin: "person",
      });
    });

    it("is read over REST by a person whose rule matches the entry, and by no other", async () => {
      await boot(dialect);
      const own = await entry("owned", { title: "Hi", owner: "ann" });
      const others = await entry("owned", { title: "Hi", owner: "ben" });
      for (const document of [own, others]) {
        await save(document, "es", { title: "Hola" });
        await save(document, "en", { title: "Hello" });
      }
      const query = "?locale=es&field=title";
      const shown = await rest("GET", entryPath(own, "source-change"), query);
      expect(shown.status, JSON.stringify(shown.data)).toBe(200);
      expect(shown.data).toMatchObject({ available: true, before: "Hi" });
      expect(
        (await rest("GET", entryPath(others, "source-change"), query)).status
      ).toBe(404);
    });

    it("answers not found, the same, for a document or field the reader may not read", async () => {
      await boot(dialect);
      const post = await entry("posts", {
        title: "Hi",
        hidden: "Hi",
        sourceHidden: "Hi",
      });
      await save(post, "es", {
        title: "Hola",
        hidden: "Hola",
        sourceHidden: "Hola",
      });
      const secret = await entry("secrets", { title: "Hi" });
      await save(secret, "es", { title: "Hola" });

      for (const [document, field] of [
        [post, "hidden"],
        // Read in Spanish, and not in the language it was made from.
        [post, "sourceHidden"],
        [secret, "title"],
        [{ ...post, id: "00000000-0000-4000-8000-000000000000" }, "title"],
        [{ kind: "single", slug: "unwritten" }, "headline"],
      ] as [TranslatedDocument, string][]) {
        expect(
          await refusalOf(sourceChange(document, ANN, inSpanish(field))),
          `${document.slug}.${field}`
        ).toBe("NOT_FOUND");
      }
      // Asking gave the Single no document.
      expect(await t!.adapter.select("single_unwritten")).toEqual([]);
    });

    it("refuses a language or a field that has no translation, by name", async () => {
      await boot(dialect);
      const post = await entry("posts", { title: "Hi", code: "c1" });
      for (const named of [
        { locale: "en", field: "title" },
        { locale: "xx", field: "title" },
        { locale: "es", field: "code" },
      ]) {
        expect(await refusalOf(sourceChange(post, ANN, named))).toBe(
          "VALIDATION_ERROR"
        );
      }
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "keeping a translation as it is (%s)",
  dialect => {
    it("points its record at the source as it is now, and moves nothing else", async () => {
      await boot(dialect);
      const post = await entry("posts", { title: "Hi" });
      await save(post, "es", {
        title: "Hola",
        _provenance: { title: { origin: "machine", engine: "deepl" } },
      });
      await save(post, "en", { title: "Hello" });
      const [before] = await recordsOf();
      const read = async () =>
        (
          await handler().getEntry({
            collectionName: "posts",
            entryId: post.id,
            locale: "es",
            overrideAccess: true,
          })
        ).data as Record<string, unknown>;
      const document = await read();

      await keepShown(post);

      const [after] = await recordsOf();
      expect(after).toEqual({
        ...before,
        sourceFingerprint: valueFingerprint("Hello"),
      });
      // The text, the version and the time it was saved are as they were.
      expect(await read()).toEqual(document);
      // The new version is what it is now held to, and the old one is named by nothing.
      expect(await valuesKept()).toEqual(["Hello"]);
    });

    it("is answered again when asked again", async () => {
      await boot(dialect);
      const post = await entry("posts", { title: "Hi" });
      await save(post, "es", { title: "Hola" });
      await save(post, "en", { title: "Hello" });
      await keepShown(post);
      // Nothing left to change, which MySQL counts as no row: not a record that moved.
      await keepShown(post);
      expect(await valuesKept()).toEqual(["Hello"]);
    });

    it("keeps a Single's", async () => {
      await boot(dialect);
      const banner = { kind: "single", slug: "banner" } as const;
      await save(banner, "en", { headline: "Sale" });
      await save(banner, "es", { headline: "Rebajas" });
      await save(banner, "en", { headline: "Big sale" });
      await keepShown(banner, ANN, "headline");
      expect((await recordsOf("headline"))[0]?.sourceFingerprint).toBe(
        valueFingerprint("Big sale")
      );
    });

    it("marks the held draft's value, and leaves a different live one out of date", async () => {
      await boot(dialect);
      const note = await entry("notes", { title: "Hi" });
      await save(note, "en", { status: "published" });
      await save(note, "es", { title: "Hola", status: "published" });
      await save(note, "es", { title: "Hola 2" });
      await save(note, "en", { title: "Hello" });
      await save(note, "en", { status: "published" });

      await keepShown(note);
      expect(await recordsOf()).toEqual([
        expect.objectContaining({
          partState: "live",
          sourceFingerprint: valueFingerprint("Hi"),
        }),
        expect.objectContaining({
          partState: "draft",
          sourceFingerprint: valueFingerprint("Hello"),
        }),
      ]);
    });

    it("gives a value with no record one, of unknown origin", async () => {
      await boot(dialect);
      const post = await entry("posts", { title: "Hi" });
      await save(post, "es", { title: "Hola" });
      await t!.adapter.delete("nextly_translation_provenance", {
        and: [{ column: "fieldPath", op: "=", value: "title" }],
      });
      await keepShown(post);
      expect(await recordsOf()).toEqual([
        expect.objectContaining({
          partState: "live",
          origin: "unknown",
          actorId: null,
          valueFingerprint: valueFingerprint("Hola"),
          sourceLocale: "en",
          sourceFingerprint: valueFingerprint("Hi"),
        }),
      ]);
    });

    it("is refused once the translation or the source is no longer what was shown", async () => {
      await boot(dialect);
      const post = await entry("posts", { title: "Hi" });
      await save(post, "es", { title: "Hola" });
      await save(post, "en", { title: "Hello" });
      const shown = {
        ...inSpanish(),
        valueFingerprint: valueFingerprint("Hola"),
        sourceFingerprint: valueFingerprint("Hello"),
      };

      await save(post, "en", { title: "Hello again" });
      expect(await refusalOf(keepCurrent(post, ANN, shown))).toBe("CONFLICT");
      await save(post, "en", { title: "Hello" });
      await save(post, "es", { title: "Buenas" });
      expect(await refusalOf(keepCurrent(post, ANN, shown))).toBe("CONFLICT");
    });

    it("is refused where there is nothing to review, or nothing to review it against", async () => {
      await boot(dialect);
      const post = await entry("posts", { title: "Hi" });
      const asked = {
        ...inSpanish(),
        valueFingerprint: valueFingerprint("Hola"),
        sourceFingerprint: valueFingerprint("Hi"),
      };
      // No Spanish at all.
      expect(await refusalOf(keepCurrent(post, ANN, asked))).toBe(
        "VALIDATION_ERROR"
      );
      await save(post, "es", {
        title: "Hola",
        _provenance: { title: { origin: "original" } },
      });
      expect(await refusalOf(keepCurrent(post, ANN, asked))).toBe(
        "VALIDATION_ERROR"
      );
    });

    it("is a signed-in person's act, whatever else a caller may do", async () => {
      await boot(dialect);
      const post = await entry("posts", { title: "Hi" });
      await save(post, "es", { title: "Hola" });
      await save(post, "en", { title: "Hello" });
      const asked = {
        ...inSpanish(),
        valueFingerprint: valueFingerprint("Hola"),
        sourceFingerprint: valueFingerprint("Hello"),
      };
      const key = apiKeyScope([
        { slug: "read-posts", action: "read", resource: "posts" },
        { slug: "update-posts", action: "update", resource: "posts" },
      ]);
      for (const caller of [
        {},
        { overrideAccess: true },
        { ...ANN, overrideAccess: true },
        // A key whose maker is a person is the key.
        { ...ANN, authenticatedScope: key },
      ] as DocumentCaller[]) {
        expect(await refusalOf(keepCurrent(post, caller, asked))).toBe(
          "FORBIDDEN"
        );
      }
      expect((await recordsOf())[0]?.sourceFingerprint).toBe(
        valueFingerprint("Hi")
      );
      // The control: the same request, made by the person.
      await keepCurrent(post, ANN, asked);
    });

    it("is asked through the Direct API as the person it names, and never as trusted code", async () => {
      await boot(dialect);
      const note = await entry("notes", { title: "Hi" });
      await save(note, "es", { title: "Hola" });
      await save(note, "en", { title: "Hello" });
      const { translations } = t!.nextly as unknown as Nextly;
      const named = { collection: "notes", id: note.id, ...inSpanish() };
      const shown = await translations.sourceChange(named);
      expect(shown).toMatchObject({ available: true, before: "Hi" });
      const asked = {
        ...named,
        valueFingerprint: shown.valueFingerprint ?? "",
        sourceFingerprint: shown.sourceFingerprint ?? "",
      };
      expect(await refusalOf(translations.keepCurrent(asked))).toBe(
        "FORBIDDEN"
      );
      expect(
        await translations.keepCurrent({
          ...asked,
          overrideAccess: false,
          user: { id: "ann" },
        })
      ).toMatchObject({ item: inSpanish() });
      expect((await recordsOf())[0]?.sourceFingerprint).toBe(
        valueFingerprint("Hello")
      );
    });

    it("is made over REST by a person whose rule matches the entry, and by no other", async () => {
      await boot(dialect);
      const own = await entry("owned", { title: "Hi", owner: "ann" });
      const others = await entry("owned", { title: "Hi", owner: "ben" });
      for (const document of [own, others]) {
        await save(document, "es", { title: "Hola" });
        await save(document, "en", { title: "Hello" });
      }
      const body = {
        ...inSpanish(),
        valueFingerprint: valueFingerprint("Hola"),
        sourceFingerprint: valueFingerprint("Hello"),
      };
      expect(
        (await rest("POST", entryPath(others, "keep-current"), "", body)).status
      ).toBe(404);
      const kept = await rest("POST", entryPath(own, "keep-current"), "", body);
      expect(kept.status, JSON.stringify(kept.data)).toBe(200);
      const made = (await recordsOf()).map(row => [
        row.entryId,
        row.sourceFingerprint,
      ]);
      expect(made).toContainEqual([own.id, valueFingerprint("Hello")]);
      expect(made).toContainEqual([others.id, valueFingerprint("Hi")]);
    });

    it("is made over REST where the rule admits the body's language alone, and in no other", async () => {
      await boot(dialect);
      const post = await entry("spanish", { title: "Hi" });
      await save(post, "es", { title: "Hola" });
      await save(post, "fr", { title: "Salut" });
      await save(post, "en", { title: "Hello" });
      const body = (locale: string, value: string) => ({
        locale,
        field: "title",
        valueFingerprint: valueFingerprint(value),
        sourceFingerprint: valueFingerprint("Hello"),
      });
      const path = entryPath(post, "keep-current");
      const kept = await rest("POST", path, "", body("es", "Hola"));
      expect(kept.status, JSON.stringify(kept.data)).toBe(200);
      // Admitted at the gate for Spanish, and refused French behind it.
      expect((await rest("POST", path, "", body("fr", "Salut"))).status).toBe(
        404
      );
    });

    it("is refused where the entry leaves the rule's filter before its row is held", async () => {
      await boot(dialect);
      const post = await entry("owned", { title: "Hi", owner: "ann" });
      await save(post, "es", { title: "Hola" });
      await save(post, "en", { title: "Hello" });
      // Given to Ben in the transaction that locks it: what a write committed just before the lock
      // leaves behind, which a check made before it has not seen.
      let given = 0;
      whenLocked("dc_owned", tx => {
        given += 1;
        return tx.update(
          "dc_owned",
          { owner: "ben" },
          { and: [{ column: "id", op: "=", value: post.id }] }
        );
      });
      expect(
        await refusalOf(
          keepCurrent(post, ANN, {
            ...inSpanish(),
            valueFingerprint: valueFingerprint("Hola"),
            sourceFingerprint: valueFingerprint("Hello"),
          })
        )
      ).toBe("NOT_FOUND");
      expect(given).toBe(1);
      expect((await recordsOf())[0]?.sourceFingerprint).toBe(
        valueFingerprint("Hi")
      );
    });

    it("is refused where the value was made from another language before its row is held", async () => {
      await boot(dialect);
      const post = await entry("posts", { title: "Hi" });
      await save(post, "es", { title: "Hola" });
      // The same text in both, so no fingerprint tells one source from the other.
      await save(post, "en", { title: "Hello" });
      await save(post, "fr", { title: "Hello" });
      whenLocked("dc_posts", tx =>
        tx.update(
          "nextly_translation_provenance",
          { sourceLocale: "fr" },
          { and: [{ column: "locale", op: "=", value: "es" }] }
        )
      );
      expect(
        await refusalOf(
          keepCurrent(post, ANN, {
            ...inSpanish(),
            valueFingerprint: valueFingerprint("Hola"),
            sourceFingerprint: valueFingerprint("Hello"),
          })
        )
      ).toBe("CONFLICT");
    });

    it("is refused where its source is in a language the site no longer has", async () => {
      await boot(dialect);
      const post = await entry("posts", { title: "Hi" });
      await save(post, "es", { title: "Hola" });
      await madeFrom("de");
      // What that language's own value was is still recorded.
      await t!.adapter.update(
        "nextly_translation_provenance",
        { locale: "de" },
        { and: [{ column: "locale", op: "=", value: "en" }] }
      );
      expect(
        await refusalOf(
          keepCurrent(post, ANN, {
            ...inSpanish(),
            valueFingerprint: valueFingerprint("Hola"),
            sourceFingerprint: valueFingerprint("Hi"),
          })
        )
      ).toBe("VALIDATION_ERROR");
      expect((await recordsOf())[0]?.sourceLocale).toBe("de");
    });

    it("is refused where the held draft cleared the value, and leaves the live one out of date", async () => {
      await boot(dialect);
      const note = await clearedInDraft();
      expect(
        await refusalOf(
          keepCurrent(note, ANN, {
            ...inSpanish(),
            valueFingerprint: valueFingerprint("Hola"),
            sourceFingerprint: valueFingerprint("Hello"),
          })
        )
      ).toBe("VALIDATION_ERROR");
      expect((await recordsOf()).map(row => row.sourceFingerprint)).toEqual([
        valueFingerprint("Hi"),
      ]);
    });

    // Broken by reading a held draft's literal text "null" as the null it is not: the draft's
    // stored value was JSON-parsed, and a keep of it was refused as a cleared translation.
    it('keeps a held draft whose text is the literal "null"', async () => {
      await boot(dialect);
      const note = await entry("notes", { title: "Hi" });
      await save(note, "en", { status: "published" });
      await save(note, "es", { title: "Hola", status: "published" });
      await save(note, "en", { title: "Hello" });
      await save(note, "en", { status: "published" });
      await save(note, "es", { title: "null" });
      await keepShown(note);
      expect(
        (await recordsOf()).map(row => [row.partState, row.sourceFingerprint])
      ).toEqual([
        ["live", valueFingerprint("Hi")],
        ["draft", valueFingerprint("Hello")],
      ]);
    });

    it("gives a live value written originally no source, though a held draft has the same text", async () => {
      await boot(dialect);
      const note = await entry("notes", { title: "Hi" });
      await save(note, "en", { status: "published" });
      await save(note, "es", {
        title: "Hola",
        status: "published",
        _provenance: { title: { origin: "original" } },
      });
      await save(note, "es", {
        title: "Hola",
        _provenance: { title: { origin: "machine", engine: "deepl" } },
      });
      expect((await recordsOf()).map(row => row.origin)).toEqual([
        "original",
        "machine",
      ]);
      await save(note, "en", { title: "Hello" });
      await save(note, "en", { status: "published" });

      await keepShown(note);
      expect(
        (await recordsOf()).map(row => [row.origin, row.sourceFingerprint])
      ).toEqual([
        ["original", null],
        ["machine", valueFingerprint("Hello")],
      ]);
    });

    it("needs the right to change the field in the translation's language, and to read its source", async () => {
      await boot(dialect);
      const all = { title: "Hi", locked: "Hi", sourceHidden: "Hi" };
      const post = await entry("posts", all);
      await save(post, "es", {
        title: "Hola",
        locked: "Hola",
        sourceHidden: "Hola",
      });
      const guarded = await entry("guarded", { title: "Hi" });
      await save(guarded, "es", { title: "Hola" });
      const asked = (field: string) => ({
        ...inSpanish(field),
        valueFingerprint: valueFingerprint("Hola"),
        sourceFingerprint: valueFingerprint("Hi"),
      });
      const fields = ["title", "locked", "sourceHidden"];
      const allRecords = async () =>
        (await Promise.all(fields.map(recordsOf)))
          .flat()
          .sort((a, b) => a.id.localeCompare(b.id));
      const recorded = await allRecords();
      expect(
        recorded.map(row => `${row.entryId} ${row.fieldPath}`).sort()
      ).toEqual(
        [
          ...fields.map(field => `${post.id} ${field}`),
          `${guarded.id} title`,
        ].sort()
      );

      // A field rule refuses the field, where a save would leave it out and succeed.
      expect(await refusalOf(keepCurrent(post, ANN, asked("locked")))).toBe(
        "FORBIDDEN"
      );
      // May read, and update nothing.
      expect(await refusalOf(keepCurrent(post, BEN, asked("title")))).toBe(
        "NOT_FOUND"
      );
      // The collection's own rule refuses this language alone.
      expect(await refusalOf(keepCurrent(guarded, ANN, asked("title")))).toBe(
        "NOT_FOUND"
      );
      expect(
        await refusalOf(keepCurrent(post, ANN, asked("sourceHidden")))
      ).toBe("NOT_FOUND");
      expect(await allRecords()).toEqual(recorded);
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "a text inside a container (%s)",
  dialect => {
    // Broken by refusing every path inside a field, and by answering of the whole container.
    it("is what changed in that one text's source", async () => {
      await boot(dialect);
      const { page, first, second } = await translatedPage();
      await save(page, "en", {
        sections: [
          { id: first, caption: "ONE" },
          { id: second, caption: "two" },
        ],
      });
      expect(
        await sourceChange(page, ANN, inSpanish(captionOf(first)))
      ).toEqual({
        available: true,
        sourceLocale: "en",
        before: "one",
        after: "ONE",
        valueFingerprint: valueFingerprint("uno"),
        sourceFingerprint: valueFingerprint("ONE"),
        origin: "person",
      });
    });

    // Broken by moving every record of the container, or the container's own alone.
    it("is kept as it is alone, leaving the text beside it out of date", async () => {
      await boot(dialect);
      const { page, first, second } = await translatedPage();
      await save(page, "en", {
        sections: [
          { id: first, caption: "ONE" },
          { id: second, caption: "TWO" },
        ],
      });
      expect(await agesOf(page)).toMatchObject({
        [captionOf(first)]: true,
        [captionOf(second)]: true,
      });

      await keepShown(page, ANN, captionOf(first));

      expect(await agesOf(page)).toMatchObject({
        [captionOf(first)]: false,
        [captionOf(second)]: true,
      });
      expect((await recordsOf(captionOf(first)))[0]?.sourceFingerprint).toBe(
        valueFingerprint("ONE")
      );
      expect((await recordsOf(captionOf(second)))[0]?.sourceFingerprint).toBe(
        valueFingerprint("two")
      );
    });

    // Broken by judging a text the language lacks by its field's record.
    it("is asked of no text that was never translated", async () => {
      await boot(dialect, { asInstalled: true });
      const page = await entry("pages", {
        title: "Hi",
        sections: [{ caption: "one" }, { caption: "two" }],
      });
      const [first, second] = (await rowsOf(page)).map(row => row.id);
      await save(page, "es", {
        sections: [
          { id: first, caption: "uno" },
          { id: second, caption: "" },
        ],
      });
      await save(page, "en", {
        sections: [
          { id: first, caption: "ONE" },
          { id: second, caption: "TWO" },
        ],
      });

      const ages = await agesOf(page);
      expect(ages).toMatchObject({ [captionOf(first)]: true });
      // Offered as a unit all the same, with no age: it is missing.
      expect(ages).toHaveProperty([captionOf(second)], undefined);
    });

    // What the languages menu and the entry list's chip read, beside what the page shows.
    it.each([
      [
        "the text it lacks alone changed",
        { records: true, english: ["one", "TWO"] },
        undefined,
      ],
      [
        "its own text changed",
        { records: true, english: ["ONE", "two"] },
        true,
      ],
      [
        "its texts have no records of their own",
        { records: false, english: ["one", "TWO"] },
        true,
      ],
    ] as const)(
      "is what the language is called out of date by: %s",
      async (_, { records, english }, stale) => {
        await boot(dialect, { asInstalled: true });
        const page = await entry("pages", {
          title: "Hi",
          sections: [{ caption: "one" }, { caption: "two" }],
        });
        const [first, second] = (await rowsOf(page)).map(row => row.id);
        await save(page, "es", {
          title: "Hola",
          sections: [
            { id: first, caption: "uno" },
            { id: second, caption: "" },
          ],
        });
        if (!records) {
          await t!.adapter.delete("nextly_translation_provenance", {
            and: [{ column: "fieldPath", op: "LIKE", value: "sections#%" }],
          });
        }
        await save(page, "en", {
          sections: [
            { id: first, caption: english[0] },
            { id: second, caption: english[1] },
          ],
        });

        const read = await handler().getEntry({
          collectionName: page.slug,
          entryId: page.id,
          locale: "en",
          overrideAccess: true,
          translationStatus: true,
        });
        const { _translations: overview } = read.data as {
          _translations: Record<string, { stale?: boolean }>;
        };
        const ages = Object.values(await agesOf(page));
        expect(overview.es?.stale).toBe(stale);
        expect(ages.includes(true)).toBe(stale === true);
      }
    );

    it("is reviewed and kept in a group", async () => {
      await boot(dialect);
      const page = await entry("pages", {
        title: "Hi",
        seo: { metaTitle: "Hi" },
      });
      await save(page, "es", { seo: { metaTitle: "Hola" } });
      await save(page, "en", { seo: { metaTitle: "Hello" } });
      expect(await sourceChange(page, ANN, inSpanish(META_TITLE))).toEqual({
        available: true,
        sourceLocale: "en",
        before: "Hi",
        after: "Hello",
        valueFingerprint: valueFingerprint("Hola"),
        sourceFingerprint: valueFingerprint("Hello"),
        origin: "person",
      });
      expect((await agesOf(page))[META_TITLE]).toBe(true);

      await keepShown(page, ANN, META_TITLE);

      expect((await agesOf(page))[META_TITLE]).toBe(false);
      expect((await recordsOf(META_TITLE))[0]?.sourceFingerprint).toBe(
        valueFingerprint("Hello")
      );
    });

    // Broken by asking only the top field's own hooks: the text's would go unseen, and the older
    // text be shown.
    it("shows no older text where a hook on the text inside may change it as it is read", async () => {
      await boot(dialect);
      const page = await entry("hooked", {
        title: "Hi",
        sections: [{ caption: "one" }],
      });
      const [first] = (await rowsOf(page)).map(row => row.id);
      await save(page, "es", { sections: [{ id: first, caption: "uno" }] });
      await save(page, "en", { sections: [{ id: first, caption: "ONE" }] });
      const change = await sourceChange(page, ANN, inSpanish(captionOf(first)));
      expect(change).toEqual({
        available: false,
        reason: "not-kept",
        sourceLocale: "en",
        after: "ONE",
        valueFingerprint: valueFingerprint("uno"),
        sourceFingerprint: valueFingerprint("ONE"),
        origin: "person",
      });
      expect(JSON.stringify(change)).not.toContain('"one"');

      // Nor of the whole container the text is in.
      const whole = await sourceChange(page, ANN, inSpanish("sections"));
      expect(whole).toMatchObject({ available: false });
      expect(whole).not.toHaveProperty("before");
    });

    // Broken by asking every hook inside the container: the one beside the caption would make its
    // cleared draft read as the live record's text.
    it("names no record of a text its held draft cleared, though a text beside it has a hook", async () => {
      await boot(dialect);
      // The control, with no hook at all, and the one with a hook beside the caption.
      for (const slug of ["drafts", "beside"]) {
        const { page, first } = await captionClearedInDraft(slug);
        const change = await sourceChange(
          page,
          ANN,
          inSpanish(captionOf(first))
        );
        expect(change).toMatchObject({ available: false, origin: null });
        expect(change).not.toHaveProperty("valueFingerprint");
        expect(
          await issueOf(
            keepCurrent(page, ANN, {
              ...inSpanish(captionOf(first)),
              valueFingerprint: valueFingerprint("uno"),
              sourceFingerprint: valueFingerprint("one"),
            })
          )
        ).toBe("TRANSLATION_IS_EMPTY");
        // The live value, to a reader shown it, has its record.
        expect(
          await sourceChange(page, BEN, inSpanish(captionOf(first)))
        ).toMatchObject({
          origin: "person",
          valueFingerprint: valueFingerprint("uno"),
        });
      }
    });

    // Broken by asking only the hooks on the way down to the caption and on the caption: a hook
    // on the heading beside it writes the caption through the row, and the older text was shown.
    it("shows no older text though a hook on a text beside it writes this one as it is read", async () => {
      await boot(dialect);
      const page = await entry("writer", {
        title: "Hi",
        sections: [{ heading: "H", caption: "private" }],
      });
      const [first] = (await rowsOf(page)).map(row => row.id);
      // CONTROL: the hook beside the caption writes it, so a reader is shown what
      // is not stored.
      const read = await handler().getEntry({
        collectionName: "writer",
        entryId: page.id,
        locale: "en",
        overrideAccess: true,
      });
      expect(
        (
          (read.data as Record<string, unknown>).sections as {
            caption: string;
          }[]
        ).map(row => row.caption)
      ).toEqual(["***"]);
      await save(page, "es", { sections: [{ id: first, caption: "privado" }] });
      await save(page, "en", { sections: [{ id: first, caption: "public" }] });
      const change = await sourceChange(page, ANN, inSpanish(captionOf(first)));
      expect(change).toMatchObject({ available: false, after: "public" });
      expect(change).not.toHaveProperty("before");
      expect(JSON.stringify(change)).not.toContain('"private"');
    });

    // Broken by asking the reviewed text's own field alone about read hooks: the hook beside it,
    // on the title, is handed the whole document and can withhold the text as it is read.
    it("shows no older text where a hook on another field may change this one as it is read", async () => {
      await boot(dialect);
      const page = await entry("across", {
        title: "Hi",
        sections: [{ caption: "private" }],
      });
      const [first] = (await rowsOf(page)).map(row => row.id);
      await save(page, "es", { sections: [{ id: first, caption: "privado" }] });
      await save(page, "en", { sections: [{ id: first, caption: "public" }] });
      const change = await sourceChange(page, ANN, inSpanish(captionOf(first)));
      expect(change).toMatchObject({ available: false, after: "public" });
      expect(change).not.toHaveProperty("before");
      expect(JSON.stringify(change)).not.toContain("private");
    });

    // Broken by a blank shown under a held draft counting as cleared only where no hook is seen:
    // with a hook on the caption itself, the live record of the text the draft cleared was named.
    it("names no record of a text its held draft cleared, though a hook on the text itself leaves it as it is read", async () => {
      await boot(dialect);
      const { page, first } = await captionClearedInDraft("selfhook");
      const change = await sourceChange(page, ANN, inSpanish(captionOf(first)));
      expect(change).toMatchObject({ available: false, origin: null });
      expect(change).not.toHaveProperty("valueFingerprint");
      expect(
        await issueOf(
          keepCurrent(page, ANN, {
            ...inSpanish(captionOf(first)),
            valueFingerprint: valueFingerprint("uno"),
            sourceFingerprint: valueFingerprint("one"),
          })
        )
      ).toBe("TRANSLATION_IS_EMPTY");
      // The live value, to a reader shown it, has its record.
      expect(
        await sourceChange(page, BEN, inSpanish(captionOf(first)))
      ).toMatchObject({
        origin: "person",
        valueFingerprint: valueFingerprint("uno"),
      });
    });

    // Broken by judging a cleared text by the value shown: a hook that fills the blank a clear
    // left made the cleared text read as the live record's, and its record kept.
    it("names no record of a text its held draft cleared, though a hook fills the blank as it is read", async () => {
      await boot(dialect);
      const { page, first } = await captionClearedInDraft("filled");
      const change = await sourceChange(page, ANN, inSpanish(captionOf(first)));
      expect(change).toMatchObject({ available: false, origin: null });
      expect(change).not.toHaveProperty("valueFingerprint");
      expect(
        await issueOf(
          keepCurrent(page, ANN, {
            ...inSpanish(captionOf(first)),
            valueFingerprint: valueFingerprint("uno"),
            sourceFingerprint: valueFingerprint("one"),
          })
        )
      ).toBe("TRANSLATION_IS_EMPTY");
      // The live value, to a reader shown it, has its record.
      expect(
        await sourceChange(page, BEN, inSpanish(captionOf(first)))
      ).toMatchObject({
        origin: "person",
        valueFingerprint: valueFingerprint("uno"),
      });
    });

    it("answers not found for a row the document does not hold, and refuses one inside a field not translated", async () => {
      await boot(dialect);
      const { page } = await translatedPage();
      const elsewhere = captionOf("00000000-0000-4000-8000-000000000000");
      expect(
        await refusalOf(sourceChange(page, ANN, inSpanish(elsewhere)))
      ).toBe("NOT_FOUND");

      const post = await entry("posts", { title: "Hi", code: "c1" });
      expect(
        await issueOf(sourceChange(post, ANN, inSpanish("code#.text")))
      ).toBe("FIELD_NOT_TRANSLATED");
    });
  }
);
