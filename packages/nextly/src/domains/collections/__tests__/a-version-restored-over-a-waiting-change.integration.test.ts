/**
 * A version restored over a waiting change by somebody who may not change one of its fields: the
 * restore is answered the same for every value the version holds there, and the waiting change
 * keeps that field's value. A group with such a field in it is not brought back at all, nor is a
 * field group with a field they don't read; one with a field they read is, but for that field.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  text,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

type Doc = Record<string, unknown>;

/** Pages a read rule limits to those that name who reads. */
const OWN = "restored_own";
/** Pages with a field a read rule shows its owner alone. */
const PAGES = "restored_pages";
const OWNER = "restored-owner";
const EDITOR = "restored-editor";
const LIVE = "value-live";
const WAITING = "value-waiting";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const isOwner = ({ user }: { user?: { id?: string } | null }) =>
  user?.id === OWNER;
const as = (id: string) => ({ overrideAccess: false, user: { id } });
const trusted = { overrideAccess: true };

async function boot(
  dialect: TestDialect,
  perLanguageStorage: boolean
): Promise<TestNextly> {
  const rules = {
    updated: { update: isOwner },
    shown: { read: isOwner, update: isOwner },
  };
  const holding = (access: Doc) => [
    text({ name: "note" }),
    text({ name: "kept", access } as never),
  ];
  const fields = (of: keyof typeof rules) => [
    text({ name: "title" }),
    text({ name: "who" }),
    group({ name: "holder", fields: holding(rules[of]) }),
    fieldGroup({ name: "card", component: `restored${of}` } as never),
  ];
  const kept = { status: true, versions: { drafts: true } };
  current = await createTestNextly({
    dialect,
    perLanguageStorage,
    localization: { locales: ["en", "de"], defaultLocale: "en" },
    fieldGroups: (["updated", "shown"] as const).map(of =>
      defineFieldGroup({ slug: `restored${of}`, fields: holding(rules[of]) })
    ),
    collections: [
      defineCollection({
        slug: OWN,
        ...kept,
        access: {
          read: ({ user }: { user?: { id?: string } }) =>
            isOwner({ user }) || { who: { equals: user?.id ?? "" } },
        } as never,
        fields: fields("updated"),
      }),
      defineCollection({
        slug: PAGES,
        ...kept,
        fields: fields("shown"),
      }),
    ],
  });
  for (const id of [OWNER, EDITOR]) {
    await userWhoMay(current, id, "read", [OWN, PAGES]);
    for (const action of ["update", "publish"]) {
      await grantTo(current, id, action, [OWN, PAGES]);
    }
  }
  return current;
}

/** What is told, without what names one entry or moment. */
async function told(work: Promise<unknown>): Promise<string> {
  const answer = await work.catch((error: unknown) => {
    const { statusCode, publicData } = error as Doc;
    return { statusCode, publicData };
  });
  return JSON.stringify(answer)
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID")
    .replace(/\d{4}-\d\d-\d\d[T ][\d:.]+Z?/g, "AT")
    .replace(/"(_rev|slug)":"[^"]*"/g, '"$1":""');
}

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
  "a version restored over a waiting change (integration, %s, %s)",
  (dialect, _name, layout) => {
    it.each([
      ["whose read rule answers a filter", OWN, "first"],
      ["who doesn't read the field", PAGES, "waiting"],
    ])(
      "brings back what somebody may change, %s",
      async (_who, collection, broughtBack) => {
        const t = await boot(dialect, layout);
        const answers: string[] = [];
        const both = (note: string, kept: string): Doc => ({
          holder: { note, kept },
          card: { note, kept },
        });
        for (const value of [LIVE, WAITING, "another value"]) {
          const save = (id: string, data: Doc, by: Doc) =>
            t.nextly.update({
              collection,
              id,
              data: { ...data, _overwrite: true },
              ...by,
            } as never);
          const { item } = (await t.nextly.create({
            collection,
            data: {
              title: "First",
              who: EDITOR,
              ...both("first", value),
              status: "published",
            },
            ...trusted,
          } as never)) as unknown as { item: { id: string } };
          const { id } = item;
          await save(
            id,
            {
              title: "Second",
              ...both("second", LIVE),
              status: "published",
            },
            trusted
          );
          await save(id, both("waiting", WAITING), as(OWNER));
          const { items } = await t.nextly.versions.list({
            collection,
            id,
            ...trusted,
          });
          const oldest = Math.min(
            ...items.flatMap(({ versionNo }) => versionNo ?? [])
          );

          answers.push(
            await told(
              t.nextly.versions.restore({
                collection,
                id,
                versionNo: oldest,
                _overwrite: true,
                ...as(EDITOR),
              })
            )
          );

          const read = async (draft: boolean) =>
            (await t.nextly.findByID({
              collection,
              id,
              draft,
              ...trusted,
            } as never)) as unknown as Doc;
          expect(await read(true)).toMatchObject({
            title: "First",
            holder: { note: "waiting", kept: WAITING },
            card: { note: broughtBack, kept: WAITING },
          });
          expect(await read(false)).toMatchObject({
            title: "Second",
            ...both("second", LIVE),
          });
        }

        expect(answers[0]).toContain("Version restored.");
        expect(new Set(answers).size).toBe(1);
      },
      60_000
    );
  }
);
