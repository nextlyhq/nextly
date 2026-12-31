/**
 * A plugin's operation that saves drafts only changes an entry by `context.drafts`, on every
 * configured database: the change `content.update` makes, with everything that asks.
 *
 * The operation here is judged on a permission of the plugin's own collection, and is asked for
 * entries of the site's too. What separates a correct hand-over from a plausible broken one: one
 * that goes by the operation's own permission changes, or tells who has open, an entry its person
 * may not change; one that saves by itself overwrites what somebody saved since, or changes what
 * visitors read; one that opens an entry as it is shown has a read hook's words saved as its own; and
 * one that saves while planning writes on a dry run.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { perLanguageStorageSuite } from "../../__tests__/storage-layout";
import {
  account,
  adapterOf,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import type { GateAnswer } from "../../cli/local-owner/setup-only";
import { defineCollection, text } from "../../config";
import { acquireDocumentLock } from "../../domains/document-lock/document-lock-repository";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import { NextlyError } from "../../errors/nextly-error";
import { definePlugin } from "../../plugins/define-plugin";
import {
  pluginOperationSources,
  type PluginOperationDefinition,
} from "../../plugins/plugin-operations";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { CORE_OPERATIONS } from "../core";
import type { OperationDraftChange } from "../definition";
import { assembleOperationList, type OperationList } from "../list";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../run/approval";
import { localCaller } from "../run/local-door";
import { LOCAL_SITE } from "../run/local-site";

import { NO_ROWS } from "./run-fixtures";

perLanguageStorageSuite();

const PADS = "dop_pads";
const POSTS = "dop_posts";

const INPUT = z.object({
  collection: z.string(),
  id: z.string(),
  rev: z.string(),
  title: z.string(),
  saveInPlan: z.boolean().optional(),
});

const changeOf = (input: unknown): OperationDraftChange => {
  const { collection, id, rev, title } = INPUT.parse(input);
  return { collection, id, rev, fields: { title } };
};

/** Gives an entry another title, as a draft. */
const retitle: PluginOperationDefinition = {
  id: "desk.update",
  version: 1,
  command: ["desk", "update"],
  aliases: [],
  summary: "Give an entry another title",
  description: "Changes the title of an entry's draft.",
  input: INPUT,
  output: z.object({
    saved: z.string(),
    was: z.string(),
    knows: z.array(z.string()),
  }),
  level: "draft",
  effects: {
    destroys: true,
    idempotent: false,
    outside: true,
    spendsAi: false,
  },
  doors: ["local"],
  permission: { kind: "permission", name: `update-${PADS}` },
  dryRun: true,
  long: false,
  content: "write",
  savesDraftsOnly: true,
  examples: [
    {
      summary: "One pad",
      input: { collection: PADS, id: "1", rev: "1", title: "New" },
    },
  ],
  exitCodes: [],
  stability: "experimental",
  plan: async ({ drafts }, input) => {
    if (drafts === undefined) throw new Error("no drafts were handed over");
    const change = changeOf(input);
    if (INPUT.parse(input).saveInPlan === true) await drafts.save(change);
    return drafts.plan(change);
  },
  run: async ({ drafts }, input) => {
    if (drafts === undefined) throw new Error("no drafts were handed over");
    const change = changeOf(input);
    const { title, ...others } = await drafts.open(change);
    const { saved } = await drafts.save(change);
    return { saved, was: String(title), knows: Object.keys(others) };
  },
};

/** What a read of an entry shows around its title, which is stored without it. */
const SHOWN = "Shown: ";

const collection = (slug: string) =>
  defineCollection({
    slug,
    status: true,
    versions: { drafts: true },
    hooks: {
      afterRead: [
        ({ data }: { data?: { title?: unknown } }) =>
          typeof data?.title === "string"
            ? { ...data, title: `${SHOWN}${data.title}` }
            : data,
      ],
    } as never,
    fields: [
      text({ name: "title" }),
      text({
        name: "kept",
        defaultValue: "Not for them",
        access: { read: () => false },
      }),
    ],
  });

const desk = definePlugin({
  name: "@test/desk",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: { collections: [collection(PADS)], operations: [retitle] },
});

describe.each(getConfiguredTestDialects())(
  "a plugin's operation that saves drafts only (%s)",
  dialect => {
    let t: TestNextly;
    let list: OperationList;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        plugins: [desk],
        collections: [collection(POSTS)],
      });
      list = await assembleOperationList({
        core: CORE_OPERATIONS,
        plugins: pluginOperationSources([desk]),
      });
      const pads = [
        ["read", PADS],
        ["update", PADS],
        ["read", POSTS],
      ] as [string, string][];
      await account(t, "ed", "Ed", minute(1));
      await giveRole(t, "ed", await role(t, "of-pads", pads));
      await account(t, "cy", "Cy", minute(2));
      await giveRole(
        t,
        "cy",
        await role(t, "of-both", [...pads, ["update", POSTS]])
      );
    }, 60_000);

    afterAll(async () => {
      await t.destroy();
    });

    const run = (who: "ed" | "cy", input: object, dryRun = false) => {
      const gate: GateAnswer = {
        kind: "person",
        person: {
          kind: "person",
          userId: who,
          email: `${who}@example.test`,
          name: who,
          role: "",
          chosen: false,
        },
      };
      return list.run(
        {
          operation: retitle.id,
          input,
          door: "local",
          dryRun,
          caller: localCaller(adapterOf(t), gate, {
            collections: [collection(PADS), collection(POSTS)],
          }),
        },
        {
          activity: NO_ROWS,
          approval: LOCAL_AND_DEPLOY_APPROVALS,
          site: LOCAL_SITE,
        }
      );
    };

    /** A live entry, with the revision its next change is made from. */
    async function live(slug: string) {
      const { item } = await t.nextly.create({
        collection: slug,
        data: { title: "Live", status: "published" },
      });
      const id = String((item as { id: unknown }).id);
      return { collection: slug, id, rev: await revOf(slug, id) };
    }

    const shown = async (slug: string, id: string, draft = true) =>
      (await t.nextly.findByID({
        collection: slug,
        id,
        draft,
        status: "all",
      })) as unknown as { title: string; _rev: string };

    /** The same without what the hook shows around its title. */
    const read = async (slug: string, id: string, draft: boolean) => {
      const entry = await shown(slug, id, draft);
      return { ...entry, title: entry.title.replace(SHOWN, "") };
    };

    const revOf = async (slug: string, id: string) =>
      (await read(slug, id, true))._rev;

    const codeOf = (error: unknown) =>
      NextlyError.is(error) ? error.code : undefined;

    /** Everything a refusal says, in its words and its fields. */
    const saidBy = (error: unknown) =>
      error instanceof Error
        ? `${error.message} ${JSON.stringify(error)}`
        : String(error);

    it("saves beside what visitors read, and nothing on a dry run or while it plans", async () => {
      const entry = await live(PADS);
      const input = { ...entry, title: "Waiting" };
      expect(await run("ed", input, true)).toMatchObject({ status: "planned" });
      expect(await run("ed", { ...input, saveInPlan: true })).toMatchObject({
        status: "failed",
      });
      expect((await read(PADS, entry.id, true)).title).toBe("Live");

      expect(await run("ed", input)).toMatchObject({
        status: "done",
        result: { saved: "draft", was: "Live" },
      });
      expect((await read(PADS, entry.id, false)).title).toBe("Live");
      expect((await read(PADS, entry.id, true)).title).toBe("Waiting");
    });

    it("opens an entry as it is stored, before a read hook, and without what the person may not read", async () => {
      const entry = await live(PADS);
      await run("ed", { ...entry, title: "First" });
      const rev = await revOf(PADS, entry.id);
      const { result } = (await run("ed", {
        ...entry,
        rev,
        title: "Second",
      })) as {
        result?: { was: string; knows: string[] };
      };
      // Of the draft that waits, not of the live entry.
      expect(result?.was).toBe("First");
      expect(result?.knows).toContain("_rev");
      expect(result?.knows).not.toContain("kept");
      // The control: what the same entry reads as.
      expect((await shown(PADS, entry.id)).title).toBe(`${SHOWN}Second`);
    });

    it("never overwrites what was saved since the revision given", async () => {
      const entry = await live(PADS);
      await run("ed", { ...entry, title: "First" });
      const late = await run("ed", { ...entry, title: "Late" });
      expect(late).toMatchObject({ status: "refused", exitCode: 2 });
      expect(codeOf(late.error)).toBe("STALE_VERSION");
      expect((await read(PADS, entry.id, true)).title).toBe("First");
    });

    it("asks the person's right to the entry's own collection, and tells who has it open only then", async () => {
      const entry = await live(POSTS);
      await acquireDocumentLock(
        adapterOf(t),
        { scopeKind: "collection", slug: POSTS, entryId: entry.id },
        {
          ownerId: "ada",
          ownerLabel: "Ada Lovelace",
          actor: { type: "user", id: "ada" },
        }
      );
      const input = { ...entry, title: "Mine" };
      const ed = await run("ed", input);
      expect(ed).toMatchObject({ status: "refused", exitCode: 2 });
      expect(saidBy(ed.error)).toContain(`update-${POSTS}`);
      expect(saidBy(ed.error)).not.toContain("Ada");

      const cy = await run("cy", input);
      expect(cy).toMatchObject({ status: "refused", exitCode: 2 });
      expect(saidBy(cy.error)).toContain("Ada Lovelace has it open");
      expect((await read(POSTS, entry.id, true)).title).toBe("Live");
    });
  }
);
