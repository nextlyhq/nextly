/**
 * A save that keeps the values inside a container its writer may not read
 * judges its read rules on the document as an ordinary read serves it: a text
 * field stays the string it holds, whatever the text is. A rule that hides a
 * group beside a text holding JSON syntax hides it as it does beside a plain
 * text, and the save keeps what that rule hid.
 *
 * The plausible broken implementation opens every stored string that parses as
 * JSON before the rules run, so the rule reads an object where a read serves a
 * string, judges the group readable, and the save deletes what its writer was
 * never shown.
 *
 * @module domains/collections/__tests__/keep-unread-json-text.integration.test
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, group, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { SingleEntryService } from "../../singles/services/single-entry-service";

type Doc = Record<string, unknown>;
type Result = {
  success: boolean;
  statusCode?: number;
  message?: string;
  data?: Doc | null;
};

let t: TestNextly | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await t?.destroy();
  t = undefined;
});

const ANN = { id: "ann", email: "ann@x.test", roles: [] };
/** The value a TEXT field holds that happens to be JSON syntax. */
const jsonSyntax = '{"private":true}';
/** Hidden where the value beside the group is `expected`, read as it is stored. */
const hiddenWhileConfigIs =
  (expected: unknown) =>
  ({ data }: { data?: Record<string, unknown> }) =>
    data?.config !== expected;

/** A text whose value decides a group beside it, and the group it decides. */
const fields = (expected: unknown) => [
  text({ name: "config" }),
  group({
    name: "card",
    access: { read: hiddenWhileConfigIs(expected) },
    fields: [
      // A function-bearing field of its own, so a save of the entry asks what
      // its writer may read inside the group.
      text({ name: "note", validate: () => true }),
      text({ name: "secret" }),
    ],
  }),
];

/** The same shapes, with nothing function-bearing inside the group. */
const bareFields = (expected: unknown) => [
  text({ name: "config" }),
  group({
    name: "card",
    access: { read: hiddenWhileConfigIs(expected) },
    fields: [text({ name: "note" }), text({ name: "secret" })],
  }),
];

async function boot(dialect: TestDialect): Promise<TestNextly> {
  const open = { read: () => true, create: () => true, update: () => true };
  t = await createTestNextly({
    dialect,
    collections: [
      // The text holds JSON syntax; the rule must read it as the string it is.
      defineCollection({
        slug: "coded",
        access: open,
        fields: fields(jsonSyntax),
      }),
      // The control: the same rule over a plain text.
      defineCollection({
        slug: "stated",
        access: open,
        fields: fields("private"),
      }),
      // The group's own rule alone decides, with nothing function-bearing
      // inside it.
      defineCollection({
        slug: "bare",
        access: open,
        fields: bareFields(jsonSyntax),
      }),
    ],
    singles: [
      defineSingle({
        slug: "notice",
        access: { read: () => true, update: () => true },
        fields: fields(jsonSyntax),
      }),
      defineSingle({
        slug: "bare-note",
        access: { read: () => true, update: () => true },
        fields: bareFields(jsonSyntax),
      }),
    ],
  } as never);
  expect(t.adapter.dialect).toBe(dialect);
  const slugs = ["coded", "stated", "notice", "bare", "bare-note"];
  await userWhoMay(t, ANN.id, "read", slugs);
  await grantTo(t, ANN.id, "update", slugs);
  return t;
}

/** Where a document is saved and read. */
interface Door {
  save(data: Doc, who?: typeof ANN): Promise<Doc>;
  read(who?: typeof ANN): Promise<Doc>;
}

/** `result`'s document, or the test's failure. */
function documentOf(result: Result): Doc {
  if (!result.success || !result.data) {
    throw new Error(`refused: ${JSON.stringify(result)}`);
  }
  return result.data;
}

const as = (who: typeof ANN | undefined) =>
  who ? { user: who, overrideAccess: false } : { overrideAccess: true };

async function entryDoor(slug: string, data: Doc): Promise<Door> {
  const handler = t!.getService("collectionsHandler") as CollectionsHandler;
  const created = documentOf(
    (await handler.createEntry(
      { collectionName: slug, overrideAccess: true } as never,
      data
    )) as Result
  );
  const entry = { collectionName: slug, entryId: String(created.id) };
  return {
    save: async (values, who) =>
      documentOf(
        (await handler.updateEntry({ ...entry, ...as(who) } as never, {
          ...values,
          _overwrite: true,
        })) as Result
      ),
    read: async who =>
      documentOf(
        (await handler.getEntry({
          ...entry,
          ...as(who),
          status: "all",
          depth: 0,
        } as never)) as Result
      ),
  };
}

async function singleDoor(slug: string, data: Doc): Promise<Door> {
  const singles = t!.getService(
    "singleEntryService"
  ) as unknown as SingleEntryService;
  const door: Door = {
    save: async (values, who) =>
      documentOf(
        (await singles.update(
          slug,
          { ...values, _overwrite: true },
          as(who) as never
        )) as unknown as Result
      ),
    read: async who =>
      documentOf(
        (await singles.get(slug, {
          ...as(who),
          status: "all",
          depth: 0,
        } as never)) as unknown as Result
      ),
  };
  await door.save(data);
  return door;
}

describe.each(getConfiguredTestDialects())(
  "a save judges its rules on a text holding JSON syntax as the string it is (%s)",
  dialect => {
    /**
     * Ann never sees the group its rule hides beside the text, and her save,
     * which sends the group without what it hid, keeps it whole.
     */
    async function keepsWhatTheTextHides(
      door: Door,
      config: string
    ): Promise<void> {
      const read = await door.read(ANN);
      expect(read.config).toBe(config);
      expect(read.card).toBeUndefined();

      await door.save({ card: { note: "Ann" } }, ANN);

      expect(await door.read()).toMatchObject({
        config,
        card: { note: "Ann", secret: "s" },
      });
    }

    it.each([
      [
        "a collection",
        () =>
          entryDoor("coded", {
            config: jsonSyntax,
            card: { note: "n", secret: "s" },
          }),
      ],
      [
        "a Single",
        () =>
          singleDoor("notice", {
            config: jsonSyntax,
            card: { note: "n", secret: "s" },
          }),
      ],
      [
        "a collection whose group holds nothing function-bearing",
        () =>
          entryDoor("bare", {
            config: jsonSyntax,
            card: { note: "n", secret: "s" },
          }),
      ],
      [
        "a Single whose group holds nothing function-bearing",
        () =>
          singleDoor("bare-note", {
            config: jsonSyntax,
            card: { note: "n", secret: "s" },
          }),
      ],
    ] as const)(
      "keeps the group a text holding JSON syntax hides, on %s",
      async (_name, openDoor) => {
        await boot(dialect);
        await keepsWhatTheTextHides(await openDoor(), jsonSyntax);
      }
    );

    // The control: the same rule over a plain text, which no opening touches.
    it("keeps the group a plain text hides, on a collection", async () => {
      await boot(dialect);
      const door = await entryDoor("stated", {
        config: "private",
        card: { note: "n", secret: "s" },
      });
      await keepsWhatTheTextHides(door, "private");
    });
  }
);
