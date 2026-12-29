/**
 * A publish of a waiting change asks the field rules about the fields that change sets, and about
 * nothing else.
 *
 * An editor who may not change one field of an entry may publish a change of the others: a field
 * nobody touched is as it was live, whichever part of the entry the waiting change is of (what every
 * language shares, or one language's own values). A waiting change of a field its publisher may not
 * change is refused as before, whoever publishes, and stays waiting.
 *
 * Asked through each way a publish is made: the Direct API and REST with the status alone, REST with
 * the whole form as the admin sends it, a bulk update, and a release carried out when it is due.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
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
import { container } from "../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import type { Logger } from "../../../shared/types";
import type { JobRegistry } from "../../jobs/job-registry";
import { runJobsPass } from "../../jobs/jobs-runner";
import { scheduleAsItStands } from "../../releases/__tests__/helpers/release-writes";
import { ReleasesRepository } from "../../releases/releases-repository";

type Doc = Record<string, unknown>;

const PAGES = "asked_pages";
const OWNER = "asked-owner";
const EDITOR = "asked-editor";
/** May read and publish the pages, and not edit them. */
const PUBLISHER = "asked-publisher";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const onlyOwner = {
  update: ({ user }: { user?: { id?: string } | null }) => user?.id === OWNER,
};
const all = { overrideAccess: true };
const as = (id: string) => ({ overrideAccess: false, user: { id } });

async function boot(
  dialect: TestDialect,
  perLanguageStorage: boolean,
  locales: string[]
): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    perLanguageStorage,
    localization: { locales, defaultLocale: "en" },
    fieldGroups: [
      defineFieldGroup({
        slug: "askedcard",
        fields: [
          text({ name: "note" }),
          text({ name: "kept", access: onlyOwner }),
        ],
      }),
      defineFieldGroup({
        slug: "askedline",
        fields: [text({ name: "line" })],
      }),
    ],
    collections: [
      defineCollection({
        slug: PAGES,
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title", localized: true }),
          text({ name: "free", localized: false }),
          text({ name: "kept", localized: false, access: onlyOwner }),
          text({ name: "words", localized: true, access: onlyOwner }),
          group({
            name: "box",
            fields: [
              text({ name: "note", localized: false }),
              text({ name: "kept", localized: false, access: onlyOwner }),
              text({ name: "tone", localized: true }),
            ],
          }),
          // As a plugin adds one: a group kept from its writer, each field in it per language.
          group({
            name: "seo",
            access: onlyOwner,
            fields: [text({ name: "metaTitle", localized: true })],
          } as never),
          repeater({
            name: "items",
            fields: [
              text({ name: "note", localized: false }),
              text({ name: "kept", localized: false, access: onlyOwner }),
            ],
          }),
          // Each instance in a table of its own.
          fieldGroup({ name: "card", component: "askedcard" } as never),
          fieldGroup({
            name: "zone",
            components: ["askedcard", "askedline"],
          } as never),
        ],
      }),
    ],
  });
  for (const id of [OWNER, EDITOR]) {
    await userWhoMay(current, id, "read", [PAGES]);
    for (const action of ["update", "publish"]) {
      await grantTo(current, id, action, [PAGES]);
    }
  }
  await userWhoMay(current, PUBLISHER, "read", [PAGES]);
  await grantTo(current, PUBLISHER, "publish", [PAGES]);
  return current;
}

const LIVE: Doc = {
  title: "Live",
  free: "live",
  kept: "live",
  words: "live",
  box: { note: "live", kept: "live", tone: "live" },
  seo: { metaTitle: "live" },
  items: [
    { note: "first", kept: "live" },
    { note: "second", kept: "live" },
  ],
  card: { note: "live", kept: "live" },
  zone: [{ _componentType: "askedcard", note: "live", kept: "live" }],
};

async function published(t: TestNextly): Promise<string> {
  const made = (await t.nextly.create({
    collection: PAGES,
    data: { ...LIVE, status: "published" },
    ...all,
  } as never)) as unknown as { item: { id: string } };
  return made.item.id;
}

async function save(
  t: TestNextly,
  id: string,
  who: string,
  data: Doc
): Promise<void> {
  await t.nextly.update({
    collection: PAGES,
    id,
    data: { ...data, _overwrite: true },
    ...as(who),
  } as never);
}

async function read(t: TestNextly, id: string, draft = false): Promise<Doc> {
  return JSON.parse(
    JSON.stringify(
      await t.nextly.findByID({
        collection: PAGES,
        id,
        draft,
        depth: 0,
        ...all,
      } as never)
    ),
    // A field group's row says when it was last written, though it was written as it was.
    (key, value: unknown) => (key === "updated_at" ? undefined : value)
  ) as Doc;
}

/** "published", or the fields a refusal names. */
type Outcome = "published" | string[];

/**
 * The fields a publish was refused for by their rules. Anything else that stopped it is a fault of
 * the publish, not a refusal, and fails the row that asked: it would leave live and what waits
 * alone too.
 */
function named(errors: unknown, answer: unknown): string[] {
  const refused = Array.isArray(errors)
    ? (errors as { path?: unknown; code?: unknown }[])
    : [];
  const byRule = refused.every(
    ({ path, code }) => typeof path === "string" && code === "FORBIDDEN"
  );
  if (refused.length === 0 || !byRule) {
    throw new Error(
      `not a refusal by a field's rule: ${answer instanceof Error ? answer.stack : JSON.stringify(answer)}`
    );
  }
  return refused.map(({ path }) => path as string).sort();
}

async function rest(
  method: "PATCH" | "POST",
  path: string[],
  body: Doc
): Promise<{ status: number; body: Doc }> {
  const token = await signAccessToken(
    buildClaims({
      userId: EDITOR,
      email: `${EDITOR}@example.test`,
      name: EDITOR,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET!
  );
  const handlers = createDynamicHandlers({
    config: { rateLimit: { enabled: false } },
  } as never) as unknown as Record<
    string,
    (request: Request, context: unknown) => Promise<Response>
  >;
  const response = await handlers[method]!(
    new Request(`http://localhost/api/${path.join("/")}`, {
      method,
      headers: {
        cookie: `nextly_session=${token}`,
        origin: "http://localhost",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ params: path }) }
  );
  return { status: response.status, body: (await response.json()) as Doc };
}

const outcomeOf = (answer: { status: number; body: Doc }): Outcome =>
  answer.status === 200
    ? "published"
    : named(
        ((answer.body.error as Doc | undefined)?.data as Doc | undefined)
          ?.errors,
        answer
      );

const entries = ["collections", PAGES, "entries"];

/** Each way the editor publishes what waits. */
const WAYS: Record<string, (t: TestNextly, id: string) => Promise<Outcome>> = {
  "the Direct API": (t, id) =>
    t.nextly
      .update({
        collection: PAGES,
        id,
        data: { status: "published", _overwrite: true },
        ...as(EDITOR),
      } as never)
      .then(
        () => "published" as const,
        (error: { publicData?: { errors?: unknown } }) =>
          named(error.publicData?.errors, error)
      ),
  "REST, the status alone": async (_t, id) =>
    outcomeOf(
      await rest("PATCH", [...entries, id], {
        status: "published",
        _overwrite: true,
      })
    ),
  "REST, the whole form as the admin sends it": async (t, id) => {
    const form = JSON.parse(
      JSON.stringify(
        await t.nextly.findByID({
          collection: PAGES,
          id,
          draft: true,
          depth: 0,
          ...as(EDITOR),
        } as never)
      )
    ) as Doc;
    const names = [...Object.keys(LIVE), "_rev"];
    return outcomeOf(
      await rest("PATCH", [...entries, id], {
        ...Object.fromEntries(names.map(name => [name, form[name]])),
        status: "published",
      })
    );
  },
  "a bulk update": async (_t, id) => {
    const { body } = await rest("POST", [...entries, "bulk-update"], {
      ids: [id],
      data: { status: "published", _overwrite: true },
    });
    const failures = (body.errors ?? body.failures ?? []) as Doc[];
    if (failures.length === 0) return "published";
    // A bulk answer says why in words and names no field.
    expect(failures).toHaveLength(1);
    expect(failures[0]!.code).toBe("VALIDATION_ERROR");
    expect(failures[0]!.message).toContain(
      "you do not have permission to write it, so it cannot be published"
    );
    return [];
  },
};

/** A publish by `who` in `locale` of what waits, with `data` sent beside the status. */
const publishAs = (
  t: TestNextly,
  id: string,
  {
    who = EDITOR,
    locale = "en",
    data = {},
  }: { who?: string; locale?: string; data?: Doc } = {}
): Promise<Outcome> =>
  t.nextly
    .update({
      collection: PAGES,
      id,
      locale,
      data: { ...data, status: "published", _overwrite: true },
      ...as(who),
    } as never)
    .then(
      () => "published" as const,
      (error: { publicData?: { errors?: unknown } }) =>
        named(error.publicData?.errors, error)
    );

/** The editor's release of the page, scheduled and carried out: what of it failed, and why. */
async function releasedWhenDue(t: TestNextly, id: string): Promise<Doc[]> {
  const release = await t.nextly.releases.create({ title: "Launch" });
  await t.nextly.releases.addMember({
    releaseId: release.id,
    scopeKind: "collection",
    scopeSlug: PAGES,
    entryId: id,
    locale: null,
    action: "publish",
    userId: EDITOR,
  });
  await scheduleAsItStands(
    new ReleasesRepository(t.adapter),
    release.id,
    new Date(Date.now() - 1_000),
    "UTC"
  );
  // The pass reports each document it could not publish, and why, in the log alone.
  const log = vi.spyOn(container.get<Logger>("logger"), "error");
  await runJobsPass(
    current!.adapter,
    container.get<JobRegistry>("jobRegistry"),
    { retentionMs: null }
  );
  const failed = log.mock.calls.map(([, detail]) => detail as Doc);
  log.mockRestore();
  return failed;
}

/** The editor's own changes, each of one part of the entry. */
const OWN: [string, (live: Doc) => Doc][] = [
  ["their title, one language's own", () => ({ title: "Theirs" })],
  ["a value every language shares", () => ({ free: "theirs" })],
  ["both", () => ({ title: "Theirs", free: "theirs" })],
  [
    "one language's value in a group that holds a kept one",
    ({ box }) => ({ box: { ...(box as Doc), tone: "theirs" } }),
  ],
  [
    "a shared value in a group that holds a kept one",
    ({ box }) => ({ box: { ...(box as Doc), note: "theirs" } }),
  ],
  [
    "a value in a field group that holds a kept one",
    ({ card }) => ({ card: { ...(card as Doc), note: "theirs" } }),
  ],
];

/** What the editor sends with a publish to empty a container that holds a kept value. */
const EMPTIED: [string, string, (live: Doc) => unknown][] = [
  ["a group sent as nothing", "box", () => null],
  ["a group sent empty", "box", () => ({})],
  ["a group sent without the value", "box", () => ({ note: "theirs" })],
  ["a list sent as nothing", "items", () => null],
  ["a list sent empty", "items", () => []],
  [
    "a list sent with a row less",
    "items",
    ({ items }) => (items as Doc[]).slice(1),
  ],
  ["a field group sent as nothing", "card", () => null],
  ["a field group sent without the value", "card", () => ({ note: "theirs" })],
  ["a field group taken out", "zone", () => []],
];
/** The part of the entry that waits, each a change of the editor's own. */
const WAITS: [string, Doc | undefined, boolean][] = [
  ["one language's part waits", { title: "Theirs" }, true],
  ["the shared part waits", { free: "theirs" }, true],
  ["both parts wait", { title: "Theirs", free: "theirs" }, false],
  ["nothing waits", undefined, false],
];

/** Every value of a kept field that `value` holds, at any depth. */
const keptIn = (value: unknown): unknown[] =>
  Array.isArray(value)
    ? value.flatMap(keptIn)
    : value !== null && typeof value === "object"
      ? Object.entries(value).flatMap(([name, each]) =>
          name === "kept" ? [each] : keptIn(each)
        )
      : [];

/** The owner's changes of what the editor may not change, and what a refusal names. */
const PROTECTED: [string, (live: Doc) => Doc, string[]][] = [
  ["a shared value", () => ({ kept: "owner's" }), ["kept"]],
  ["a shared value emptied", () => ({ kept: null }), ["kept"]],
  ["a translated value", () => ({ words: "owner's" }), ["words"]],
  [
    "a value in a group",
    ({ box }) => ({ box: { ...(box as Doc), kept: "owner's" } }),
    ["box.kept"],
  ],
  ["a group kept whole", () => ({ seo: { metaTitle: "owner's" } }), ["seo"]],
  [
    "a row taken away",
    ({ items }) => ({ items: (items as Doc[]).slice(0, 1) }),
    ["items"],
  ],
  [
    "a value in a field group",
    ({ card }) => ({ card: { ...(card as Doc), kept: "owner's" } }),
    ["card.kept"],
  ],
  [
    "a field group of another kind",
    () => ({ zone: [{ _componentType: "askedline", line: "owner's" }] }),
    ["zone"],
  ],
];

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    ([true, false] as const).map(
      layout =>
        [
          dialect,
          layout ? "languages apart" : "languages together",
          layout,
        ] as const
    )
  )
)(
  "publishing a waiting change is asked about what it changes (integration, %s, %s)",
  (dialect, _name, layout) => {
    describe.each([
      ["one language", ["en"]],
      ["two languages", ["en", "de"]],
    ])("on a site with %s", (_languages, locales) => {
      it.each(OWN)(
        "publishes the editor's own change of %s",
        async (_what, changing) => {
          const t = await boot(dialect, layout, locales);
          for (const [way, publish] of Object.entries(WAYS)) {
            const id = await published(t);
            const before = await read(t, id);
            const change = changing(before);
            await save(t, id, EDITOR, change);

            expect([way, await publish(t, id)]).toEqual([way, "published"]);

            const after = await read(t, id);
            expect(after).toMatchObject(change);
            for (const name of [
              "kept",
              "words",
              "box",
              "seo",
              "items",
              "card",
              "zone",
            ]) {
              expect([way, name, after[name]]).toEqual([
                way,
                name,
                change[name] ?? before[name],
              ]);
            }
            expect(await read(t, id, true)).toMatchObject(change);
          }
        },
        90_000
      );

      it("publishes what the owner changed of a field the editor may change", async () => {
        const t = await boot(dialect, layout, locales);
        const id = await published(t);
        await save(t, id, OWNER, { title: "Owner's" });

        expect(await WAYS["the Direct API"]!(t, id)).toBe("published");
        expect(await read(t, id)).toMatchObject({
          title: "Owner's",
          kept: "live",
        });
      });

      it.each(PROTECTED)(
        "refuses a publish of the owner's waiting change of %s, and keeps it waiting",
        async (_what, change, names) => {
          const t = await boot(dialect, layout, locales);
          for (const [way, publish] of Object.entries(WAYS)) {
            const id = await published(t);
            const before = await read(t, id);
            await save(t, id, OWNER, change(before));
            // The editor's own change beside it, which waits with it.
            await save(t, id, EDITOR, { title: "Theirs", free: "theirs" });
            const waiting = await read(t, id, true);

            const refused = await publish(t, id);

            expect([way, refused]).not.toEqual([way, "published"]);
            for (const path of refused as string[]) {
              expect(names.some(name => path.startsWith(name))).toBe(true);
            }
            // A held save moves the entry's version, and nothing else of it.
            const after = await read(t, id);
            expect({ ...after, _rev: before._rev }).toEqual(before);
            expect(await read(t, id, true)).toEqual(waiting);
          }
        },
        120_000
      );
    });

    it.each(Object.keys(WAYS))(
      "publishes the editor's own title through %s",
      async way => {
        const t = await boot(dialect, layout, ["en", "de"]);
        const id = await published(t);
        await save(t, id, EDITOR, { title: "Theirs" });

        expect(await WAYS[way]!(t, id)).toBe("published");
        expect(await read(t, id)).toMatchObject({ title: "Theirs" });
      }
    );

    it.each(PROTECTED)(
      "refuses a publish of the owner's change of %s, waiting alone, in one language and in all",
      async (_what, change, names) => {
        const t = await boot(dialect, layout, ["en", "de"]);
        for (const locale of ["en", "*"]) {
          const id = await published(t);
          const before = await read(t, id);
          await save(t, id, OWNER, change(before));

          const refused = await publishAs(t, id, { locale });

          expect([locale, refused]).not.toEqual([locale, "published"]);
          for (const path of refused as string[]) {
            expect(names.some(name => path.startsWith(name))).toBe(true);
          }
          expect(keptIn(await read(t, id))).toEqual(keptIn(before));
        }
      },
      90_000
    );

    it("asks a publish of German about the German change and the shared one", async () => {
      const t = await boot(dialect, layout, ["en", "de"]);
      const german = async (id: string, who: string, data: Doc) => {
        await t.nextly.update({
          collection: PAGES,
          id,
          locale: "de",
          data: { ...data, _overwrite: true },
          ...as(who),
        } as never);
      };
      const start = async () => {
        const id = await published(t);
        await t.nextly.update({
          collection: PAGES,
          id,
          locale: "de",
          data: {
            title: "Deutsch",
            words: "Deutsch",
            status: "published",
            _overwrite: true,
          },
          ...all,
        } as never);
        return id;
      };

      const own = await start();
      await german(own, EDITOR, { title: "Ihres" });
      expect(await publishAs(t, own, { locale: "de" })).toBe("published");

      const words = await start();
      await german(words, OWNER, { words: "owner's" });
      expect(await publishAs(t, words, { locale: "de" })).toEqual(["words"]);

      const kept = await start();
      await save(t, kept, OWNER, { kept: "owner's" });
      await german(kept, EDITOR, { title: "Ihres" });
      const outcome = await publishAs(t, kept, { locale: "de" });
      // Kept whole in English's change, the owner's is no part of what German publishes.
      expect(outcome).toEqual(layout ? ["kept"] : "published");
      expect(await read(t, kept)).toMatchObject({ kept: "live" });
    }, 90_000);

    describe.each(WAITS)("where %s", (_which, waiting, onePart) => {
      it.each(EMPTIED)(
        "keeps the value its publisher may not change in %s",
        async (_what, name, sent) => {
          const t = await boot(dialect, layout, ["en", "de"]);
          const id = await published(t);
          if (waiting) await save(t, id, EDITOR, waiting);
          const live = await read(t, id);

          const outcome = await publishAs(t, id, {
            data: { [name]: sent(live) },
          });

          const after = await read(t, id);
          if (sent(live) !== null || name === "card") {
            expect(outcome).toBe("published");
          } else if (onePart && layout) {
            expect(outcome).not.toBe("published");
            expect(
              (outcome as string[]).every(path => path.startsWith(name))
            ).toBe(true);
          } else {
            // Emptied as any save empties it: nothing here waits in one part alone.
            expect(outcome).toBe("published");
            expect(after[name] ?? []).toEqual([]);
            return;
          }
          expect(keptIn(after[name])).toEqual(keptIn(live[name]));
        }
      );
    });

    it("keeps waiting a protected change of a kind the field no longer takes", async () => {
      const t = await boot(dialect, layout, ["en", "de"]);
      const id = await published(t);
      await save(t, id, OWNER, {
        zone: [{ _componentType: "askedline", line: "owner's" }],
      });
      const drafts = async () =>
        (await t.adapter.select<Doc>("nextly_versions", {})).filter(
          row =>
            JSON.stringify(row).includes(id) &&
            (row.version_no ?? row.versionNo ?? null) === null &&
            JSON.stringify(row.snapshot).includes("owner's")
        );
      const [draft] = await drafts();
      // As one stands whose field group was taken out of the field since.
      const gone = (value: unknown): unknown =>
        typeof value === "string"
          ? value.replaceAll("askedline", "askedgone")
          : JSON.parse(
              JSON.stringify(value).replaceAll("askedline", "askedgone")
            );
      await t.adapter.update(
        "nextly_versions",
        { snapshot: gone(draft!.snapshot) },
        { and: [{ column: "id", op: "=", value: draft!.id }] } as never
      );

      expect(await publishAs(t, id)).not.toBe("published");
      expect(await drafts()).toHaveLength(1);
    });

    it("shows somebody who may publish and not edit the waiting change they may publish, and no other", async () => {
      const t = await boot(dialect, layout, ["en", "de"]);
      const shown = async (id: string) =>
        JSON.parse(
          JSON.stringify(
            await t.nextly.findByID({
              collection: PAGES,
              id,
              draft: true,
              ...as(PUBLISHER),
            } as never)
          )
        ) as Doc;
      /** What their save of a value is answered: they may not edit, whatever waits. */
      const edits = (id: string) =>
        t.nextly
          .update({
            collection: PAGES,
            id,
            data: { title: "Publisher's", _overwrite: true },
            ...as(PUBLISHER),
          } as never)
          .then(
            () => "saved",
            ({ statusCode, publicData }: Doc) =>
              JSON.stringify({ statusCode, publicData })
          );

      const free = await published(t);
      const answer = await edits(free);
      await save(t, free, OWNER, { title: "Owner's" });
      expect(await shown(free)).toMatchObject({ title: "Owner's" });
      expect(await edits(free)).toBe(answer);

      const kept = await published(t);
      await save(t, kept, OWNER, { kept: "owner's", title: "Owner's" });
      expect(await shown(kept)).toMatchObject({ kept: "live", title: "Live" });
      expect(await edits(kept)).toBe(answer);

      expect(answer).not.toBe("saved");
      expect(await publishAs(t, free, { who: PUBLISHER })).toBe("published");
      expect(await read(t, free)).toMatchObject({ title: "Owner's" });
      expect(await publishAs(t, kept, { who: PUBLISHER })).toEqual(["kept"]);
      expect(await read(t, kept)).toMatchObject({ kept: "live" });
    });

    it("publishes a waiting change that holds a protected field as it is live", async () => {
      const t = await boot(dialect, layout, ["en", "de"]);
      const id = await published(t);
      await save(t, id, OWNER, { kept: "owner's", free: "theirs" });
      await save(t, id, OWNER, { kept: "live" });

      expect(await WAYS["the Direct API"]!(t, id)).toBe("published");
      expect(await read(t, id)).toMatchObject({ kept: "live", free: "theirs" });
    });

    it("publishes rows the editor only moved, each with the value kept from them", async () => {
      const t = await boot(dialect, layout, ["en", "de"]);
      const id = await published(t);
      const [first, second] = (await read(t, id)).items as [Doc, Doc];
      await save(t, id, OWNER, {
        items: [
          { ...first, kept: "first's" },
          { ...second, kept: "second's" },
        ],
        status: "published",
      });
      await save(t, id, EDITOR, { items: [{ ...second }, { ...first }] });

      expect(await WAYS["the Direct API"]!(t, id)).toBe("published");
      expect((await read(t, id)).items).toMatchObject([
        { id: second.id, kept: "second's" },
        { id: first.id, kept: "first's" },
      ]);
    });

    it("never puts back a shared value somebody published since the change began", async () => {
      const t = await boot(dialect, layout, ["en", "de"]);
      const id = await published(t);
      await save(t, id, EDITOR, { title: "Theirs" });
      // Published in the other language, so the English change goes on waiting.
      await t.nextly.update({
        collection: PAGES,
        id,
        locale: "de",
        data: {
          title: "Deutsch",
          kept: "newer",
          status: "published",
          _overwrite: true,
        },
        ...as(OWNER),
      } as never);
      expect(await read(t, id)).toMatchObject({ title: "Live", kept: "newer" });

      const outcome = await WAYS["the Direct API"]!(t, id);

      expect(await read(t, id)).toMatchObject({ kept: "newer" });
      // Kept whole in one language's change, the older value is refused as out of date instead.
      if (layout) {
        expect(outcome).toBe("published");
        expect(await read(t, id)).toMatchObject({ title: "Theirs" });
      }
    });

    it("carries out a release of the editor's own change, and not of the owner's", async () => {
      const t = await boot(dialect, layout, ["en", "de"]);
      const own = await published(t);
      await save(t, own, EDITOR, { title: "Theirs" });
      expect(await releasedWhenDue(t, own)).toEqual([]);
      expect(await read(t, own)).toMatchObject({
        title: "Theirs",
        kept: "live",
      });

      const other = await published(t);
      await save(t, other, OWNER, { kept: "owner's", title: "Owner's" });
      expect(await releasedWhenDue(t, other)).toEqual([
        expect.objectContaining({
          entryId: other,
          failure: "WRITE_FAILED",
          detail: "Validation failed.",
        }),
      ]);
      // The log names no field; the same publish, asked for directly, names the one it is.
      expect(await WAYS["the Direct API"]!(t, other)).toEqual(["kept"]);
      expect(await read(t, other)).toMatchObject({
        title: "Live",
        kept: "live",
      });
      expect(await read(t, other, true)).toMatchObject({ kept: "owner's" });
    }, 90_000);
  }
);
