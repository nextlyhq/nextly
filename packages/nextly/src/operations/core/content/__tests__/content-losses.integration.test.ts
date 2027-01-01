/**
 * What `content.update` says a change loses, and when it doesn't lose it without being asked to.
 *
 * - a text that stands in the live entry or in a version that stays is written over, one in a draft
 *   somebody left waiting as well, since each save of that is a version too;
 * - where it stands nowhere else, a new text over a draft left waiting is refused until
 *   `replaceForGood` is given, and so is one that loses formatting in any other entry; parts are
 *   changed without;
 * - what is lost is told by its path, its kind and how often, and never of a text she can't read;
 * - a dry run answers what the run answers, asks for the same flag, and writes nothing;
 * - a run asked to write over a text for good counts as one that removes data for good, and a change
 *   of parts doesn't;
 * - a text that is cleared, given as it is stored, or gone with a row or a group is looked for the
 *   same way, however it was given, and so is a long plain text in a draft left waiting;
 * - only a run at a terminal may ask for it: an agent's pass, an API key, an AI app, a person
 *   through a saved site's door and a run with no terminal are each refused by the operation itself;
 * - a block's number means the block the read showed: a save in between stops the change;
 * - whatever the collection, a save stays a draft or is refused.
 *
 * What separates a correct answer from a plausible broken one: each loss is looked for in the
 * database itself after the save, among the versions and in what visitors read.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { recordStatements } from "../../../../__tests__/helpers/record-statements";
import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { adapterOf } from "../../../../cli/__tests__/helpers/local-people";
import { SitePlanSchema } from "../../../../cli/door-client/site-run";
import { Nextly } from "../../../../direct-api/nextly";
import { NextlyError } from "../../../../errors/nextly-error";
import {
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import {
  localAndDeployApprovals,
  type ApprovalDecider,
} from "../../../run/approval";
import type { OperationRunOutcome } from "../../../run/request";
import { assembleOperationList } from "../../../list";
import { CORE_OPERATIONS } from "../..";
import type { ContentItem, SavedOutput } from "../input";

import {
  BRIEF,
  contentSite,
  EAGER,
  LOOSE,
  MANY,
  NEWS,
  PAPERS,
  POSTS,
  TEXTS,
  THREE,
  TONGUES,
  WAITING,
  type ContentSite,
  type Reader,
} from "./content-site";

perLanguageStorageSuite();

const WRITES =
  /^\s*(insert|update|delete|replace|merge|create|drop|alter|truncate|upsert)\b/i;

const BLOCK = { direction: "ltr", format: "", indent: 0, version: 1 } as const;
const words = (text: string, style = "") => ({
  type: "text",
  version: 1,
  text,
  format: 0,
  detail: 0,
  mode: "normal",
  style,
});
const paragraph = (...children: object[]) => ({
  ...BLOCK,
  type: "paragraph",
  children,
});
const document = (...children: object[]) => ({
  root: { ...BLOCK, type: "root", children },
});
const RED = "color: #ff0000";
/** A text with one red part in it. */
const partlyRed = (before: string, red: string, after: string) =>
  document(paragraph(words(before), words(red, RED), words(after)));
const plain = (text: string) => document(paragraph(words(text)));
/** A block Markdown has no writing for, so it is read as a number. */
const video = (id: string) => ({
  type: "video",
  provider: "vimeo",
  videoId: id,
  caption: `Film ${id}`,
});

describe.each(getConfiguredTestDialects())(
  "what a save loses (%s)",
  dialect => {
    let site: ContentSite;
    let ed: Reader;
    let doors: Reader[];

    beforeAll(async () => {
      site = await contentSite(dialect);
      ed = site.local("ed");
      doors = [ed, await site.signedIn("ed")];
    }, 180_000);
    afterAll(async () => {
      await site?.destroy();
    });

    const made = async (collection: string, data: object): Promise<string> =>
      String(
        (
          (await site.t.nextly.create({ collection, data } as never)).item as {
            id: unknown;
          }
        ).id
      );
    const byAda = (collection: string, id: string, data: object) =>
      site.t.nextly.update({
        collection,
        id,
        data: { ...data, _overwrite: true },
      } as never);
    /** A published entry whose draft waits, with `waiting` in it. */
    const waitingWith = async (
      live: object,
      waiting: object,
      collection = TEXTS
    ) => {
      const id = await made(collection, {
        title: "T",
        ...(collection === TEXTS ? { summary: "s" } : {}),
        ...live,
        status: "published",
      });
      await byAda(collection, id, waiting);
      return id;
    };
    const read = async (collection: string, id: string, more = {}) => {
      const outcome = await site.run(ed, "content.get", {
        collection,
        id,
        draft: true,
        ...more,
      });
      if (outcome.status !== "done") throw outcome.error;
      return outcome.result as ContentItem;
    };
    const update = async (
      collection: string,
      id: string,
      change: object,
      more: {
        dryRun?: boolean;
        reader?: Reader;
        approval?: ApprovalDecider;
      } = {}
    ) => {
      const { _rev: rev } = await read(collection, id);
      return site.run(
        more.reader ?? ed,
        "content.update",
        { collection, id, rev, ...change },
        { dryRun: more.dryRun, approval: more.approval }
      );
    };
    const saved = ({ status, result, error }: OperationRunOutcome) => {
      if (status !== "done")
        throw new Error(`ended ${status}`, { cause: error });
      return result as SavedOutput;
    };
    /** What a refusal says of each place. */
    const refusedFor = ({ status, exitCode, error }: OperationRunOutcome) => {
      if (!NextlyError.is(error)) throw new Error(`ended ${status}`);
      const { errors = [] } = (error.publicData ?? {}) as {
        errors?: {
          path: string;
          code: string;
          message: string;
          needs?: string;
        }[];
      };
      return { status, exitCode, errors };
    };
    /** Every version kept of an entry, as text. */
    const versionsOf = async (id: string) =>
      (
        await site.t.adapter.select<{ versionNo: unknown; snapshot: unknown }>(
          "nextly_versions",
          {
            where: { and: [{ column: "entryId", op: "=", value: id }] },
          } as never
        )
      ).map(({ versionNo, snapshot }) => ({
        isKept: versionNo !== null && versionNo !== undefined,
        text: JSON.stringify(snapshot),
      }));
    const stored = async (collection: string, id: string) =>
      JSON.stringify(
        await site.t.nextly.findByID({
          collection,
          id,
          draft: true,
          status: "all",
          depth: 0,
          overrideAccess: true,
        })
      );

    it("doesn't write a new text over a draft left waiting that no version keeps, until it is asked to", async () => {
      for (const [waiting, change, place] of [
        [
          partlyRed("What ", "somebody", " left."),
          { fields: { body: "New." } },
          "fields.body",
        ],
        // Nothing of its look is lost here, and it is gone all the same.
        [
          plain("What somebody left."),
          { richText: { body: { markdown: "New." } } },
          'richText["body"]',
        ],
      ] as const) {
        const id = await waitingWith(
          { body: plain("Live.") },
          { body: waiting },
          BRIEF
        );
        const refusal = refusedFor(await update(BRIEF, id, change));
        expect(refusal).toMatchObject({
          status: "refused",
          exitCode: 2,
          errors: [{ path: place, code: "TEXT_NOT_KEPT" }],
        });
        expect(refusal.errors[0].message).toContain(
          "A draft somebody left waiting would be written over here, and its text couldn't be had back."
        );
        expect(refusal.errors[0].needs).toContain("--replace-for-good");
        expect(await stored(BRIEF, id)).toContain("somebody");

        const result = saved(
          await update(BRIEF, id, { ...change, replaceForGood: true })
        );
        expect(result).toMatchObject({ saved: "draft", forGood: [place] });
        // It really is nowhere now.
        expect(await stored(BRIEF, id)).not.toContain("somebody");
        expect(JSON.stringify(await versionsOf(id))).not.toContain("somebody");
      }
    });

    it("changes parts of a draft left waiting, and takes a named block out, without being asked twice", async () => {
      const id = await waitingWith(
        { body: plain("Live.") },
        {
          body: document(
            paragraph(
              words("On Munday, "),
              words("red", RED),
              words(" words.")
            ),
            video("one"),
            video("two")
          ),
        }
      );
      const edited = saved(
        await update(TEXTS, id, {
          richText: {
            body: { edits: [{ find: "Munday", replace: "Monday" }] },
          },
        })
      );
      expect(edited).toMatchObject({
        saved: "draft",
        lost: [],
        removed: [],
        forGood: [],
      });
      expect(await stored(TEXTS, id)).toContain(RED);
      const cut = saved(
        await update(TEXTS, id, { richText: { body: { removeBlocks: [1] } } })
      );
      expect(cut).toMatchObject({
        lost: [],
        removed: [{ field: "body", number: 1 }],
        forGood: [],
      });
      const now = await stored(TEXTS, id);
      expect(now).toContain("two");
      expect(now).not.toContain('"one"');
    });

    it("writes over a text that stands elsewhere: in the live entry, or in a version", async () => {
      const red = partlyRed("Kept ", "elsewhere", ".");
      // The draft that waits changed only the title.
      const waits = await waitingWith({ body: red }, { title: "Waits" });
      // Its text itself.
      const left = await waitingWith({ body: plain("Live.") }, { body: red });
      // Never published, each save of it a version.
      const draft = await made(TEXTS, {
        title: "T",
        body: red,
        status: "draft",
      });
      for (const id of [waits, left, draft]) {
        const result = saved(
          await update(TEXTS, id, { fields: { body: "New." } })
        );
        expect(result).toMatchObject({
          saved: "draft",
          lost: [{ field: "body", count: 1 }],
          forGood: [],
        });
        expect(await stored(TEXTS, id)).not.toContain("elsewhere");
        const kept = (await versionsOf(id)).filter(
          ({ isKept, text }) => isKept && text.includes("elsewhere")
        );
        expect(kept.length).toBeGreaterThan(0);
      }
    });

    it("asks whether a version stays once the change is saved, not whether one is there now", async () => {
      // Three versions are kept. The text now stands in the oldest of them, which the save removes.
      const red = partlyRed("Only ", "the oldest", " has it.");
      const saves = async (after: readonly object[]) => {
        const id = await made(THREE, {
          title: "T",
          body: red,
          status: "draft",
        });
        for (const data of after) await byAda(THREE, id, data);
        return id;
      };
      const oldest = await saves([
        { body: plain("Another.") },
        { title: "Two" },
      ]);
      // Put back as it was, by a hand that no version tells of.
      await site.t.adapter.update(
        "dc_cr_three_locales",
        { body: JSON.stringify(red) },
        { and: [{ column: "_parent", op: "=", value: oldest }] }
      );
      expect(
        (await versionsOf(oldest)).filter(
          ({ isKept, text }) => isKept && text.includes("the oldest")
        )
      ).toHaveLength(1);
      const change = { fields: { body: "Else." } };
      expect(refusedFor(await update(THREE, oldest, change))).toMatchObject({
        exitCode: 2,
        errors: [{ path: "fields.body", code: "TEXT_NOT_KEPT" }],
      });
      // With one save fewer, it stays.
      const second = await saves([{ title: "Two" }]);
      const { forGood } = saved(await update(THREE, second, change));
      expect(forGood).toEqual([]);
      expect(JSON.stringify(await versionsOf(second))).toContain("the oldest");
    });

    it("counts a version she may not read, and doesn't say where a text stands", async () => {
      const red = partlyRed("Kept ", "in German", " alone.");
      const id = await made(TONGUES, {
        title: "T",
        body: red,
        status: "draft",
      });
      // The same text in the other language, whose version is the newer one: two are kept.
      await site.t.nextly.update({
        collection: TONGUES,
        id,
        locale: "de",
        data: { title: "T", body: red, _overwrite: true },
      } as never);
      const result = saved(
        await update(TONGUES, id, { fields: { body: "Else." } })
      );
      expect(result.forGood).toEqual([]);
      expect(result.lost).toHaveLength(1);
      expect(Object.keys(result.lost[0]).sort()).toEqual([
        "count",
        "field",
        "formatting",
      ]);
      expect(JSON.stringify(result)).not.toMatch(/version|german|\bde\b/i);

      // One version alone has it still, and she may read only the others.
      const holds = ({ snapshot }: { snapshot: unknown }) =>
        JSON.stringify(snapshot).includes("in German");
      const history = async (
        reads: Nextly | TestNextly["nextly"],
        more = {}
      ) => {
        const target = { collection: TONGUES, id, ...more };
        const { items } = await reads.versions.list(target);
        return Promise.all(
          items.map(({ versionNo }) =>
            reads.versions.get({ ...target, versionNo: Number(versionNo) })
          )
        );
      };
      const kept = await history(site.t.nextly, { overrideAccess: true });
      expect(kept.filter(holds)).toHaveLength(1);
      const hers = await history(new Nextly({ user: { id: "ed" } }));
      expect(hers.length).toBeGreaterThan(0);
      expect(hers.filter(holds)).toEqual([]);
      const { versionNo } = kept.find(holds) ?? {};
      await expect(
        new Nextly({ user: { id: "ed" } }).versions.get({
          collection: TONGUES,
          id,
          versionNo: Number(versionNo),
        })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("refuses to lose formatting where no version is kept, and rewrites a plain text there", async () => {
      const id = await made(LOOSE, {
        title: "T",
        body: partlyRed("Some ", "red", " words."),
        status: "draft",
      });
      const change = { fields: { body: "Else." } };
      const refusal = refusedFor(await update(LOOSE, id, change));
      expect(refusal).toMatchObject({
        exitCode: 2,
        errors: [{ path: "fields.body", code: "TEXT_NOT_KEPT" }],
      });
      expect(refusal.errors[0].message).toMatch(
        /^No version of this entry keeps this text.*Formatting that would go: /
      );
      expect(await stored(LOOSE, id)).toContain(RED);
      // A part beside it takes nothing with it.
      expect(
        saved(
          await update(LOOSE, id, {
            richText: {
              body: { edits: [{ find: " words", replace: " things" }] },
            },
          })
        )
      ).toMatchObject({ lost: [], forGood: [] });
      expect(await stored(LOOSE, id)).toContain(RED);
      expect(
        saved(await update(LOOSE, id, { ...change, replaceForGood: true }))
      ).toMatchObject({ forGood: ["fields.body"] });
      // Nothing but words now, which a new text is meant to take the place of.
      expect(
        saved(await update(LOOSE, id, { fields: { body: "Other words." } }))
      ).toMatchObject({ lost: [], forGood: [] });
    });

    it("loses formatting by an edit only where the piece it replaces held it", async () => {
      const id = await made(TEXTS, {
        title: "T",
        body: partlyRed("Black, ", "all of it red", ", black."),
        status: "draft",
      });
      expect(
        saved(
          await update(TEXTS, id, {
            richText: { body: { edits: [{ find: "Black", replace: "Blue" }] } },
          })
        ).lost
      ).toEqual([]);
      const { lost } = saved(
        await update(TEXTS, id, {
          richText: {
            // An image takes the place of the words, and has no colour to take over.
            body: {
              edits: [{ find: "all of it red", replace: "![x](/i.png)" }],
            },
          },
        })
      );
      expect(lost).toMatchObject([{ field: "body", count: 1 }]);
    });

    it("tells what is lost by its path, its kind and how often, and nothing of a text she can't read", async () => {
      const id = await made(TEXTS, {
        title: "T",
        body: plain("b"),
        memo: partlyRed("Between ", "us", "."),
        seo: { intro: partlyRed("An ", "intro", ".") },
        parts: [
          { words: plain("one") },
          {
            words: document(
              paragraph(words("two", RED), words(" and "), words("three", RED))
            ),
          },
        ],
        status: "draft",
      });
      const { lost } = saved(
        await update(TEXTS, id, {
          richText: {
            "seo.intro": { markdown: "Else." },
            "parts[1].words": { markdown: "Else." },
          },
        })
      );
      expect(lost.map(({ field, count }) => [field, count]).sort()).toEqual([
        ["parts[1].words", 2],
        ["seo.intro", 1],
      ]);
      for (const { formatting } of lost) expect(formatting).toMatch(/colou?r/);
      for (const change of [
        { fields: { memo: "x" } },
        { richText: { memo: { markdown: "x" } } },
      ]) {
        const outcome = await update(TEXTS, id, change);
        expect(outcome.status).toBe("failed");
        const said = JSON.stringify(refusedFor(outcome));
        expect(said).toContain("UNKNOWN_FIELD");
        expect(said).not.toMatch(/Between|colou?r|us\./);
      }
    });

    it("answers on a dry run what the run answers, and writes nothing", async () => {
      const start = {
        title: "T",
        body: document(
          paragraph(words("Some "), words("red", RED), words(" words.")),
          video("one")
        ),
        seo: { intro: plain("i"), line: "l" },
      };
      const known = ({
        changed,
        missing,
        lost,
        removed,
        forGood,
      }: SavedOutput) => ({
        changed,
        missing,
        lost,
        removed,
        forGood,
      });
      for (const reader of doors) {
        for (const change of [
          { fields: { title: "New" } },
          { fields: { summary: "Now given", title: null } },
          { fields: { body: "All new." }, richText: undefined },
          {
            richText: {
              body: { markdown: "Some red words.", removeBlocks: [1] },
              "seo.intro": { edits: [{ find: "i", replace: "j" }] },
            },
          },
          { fields: { seo: { line: "x" } } },
        ]) {
          const id = await made(TEXTS, { ...start, status: "draft" });
          const recorder = await recordStatements(adapterOf(site.t), dialect);
          let dry: OperationRunOutcome;
          try {
            dry = await update(TEXTS, id, change, { dryRun: true, reader });
            expect(
              recorder.statements.filter(each => WRITES.test(each))
            ).toEqual([]);
          } finally {
            recorder.uninstall();
          }
          const run = await update(TEXTS, id, change, { reader });
          if (run.status !== "done") {
            // Whatever is wrong with it is wrong on both.
            expect(refusedFor(dry)).toEqual(refusedFor(run));
            continue;
          }
          expect(dry.status).toBe("planned");
          expect(dry.result).toMatchObject({ saved: "not yet", id });
          expect(known(dry.result as SavedOutput)).toEqual(known(saved(run)));
        }
        // A new entry, with the defaults the site fills in.
        const input = { collection: TEXTS, fields: { title: "New" } };
        const dry = await site.run(reader, "content.create", input, {
          dryRun: true,
        });
        const run = saved(await site.run(reader, "content.create", input));
        const foretold = dry.result as SavedOutput;
        expect(foretold.id).toBeUndefined();
        expect(foretold.missing).toEqual(["summary"]);
        expect(foretold.missing).toEqual(run.missing);
      }
    });

    it("says on a dry run that the run will need the flag", async () => {
      const id = await waitingWith(
        { body: plain("Live.") },
        { body: plain("Left waiting.") },
        BRIEF
      );
      const change = { fields: { body: "New." } };
      const dry = await update(BRIEF, id, change, { dryRun: true });
      expect(dry).toMatchObject({
        status: "planned",
        exitCode: 0,
        result: { forGood: ["fields.body"] },
      });
      expect(dry.plan?.steps.join("\n")).toContain("needs --replace-for-good");
      const asked = await update(
        BRIEF,
        id,
        { ...change, replaceForGood: true },
        { dryRun: true }
      );
      expect(asked).toMatchObject({ result: { forGood: ["fields.body"] } });
      expect(asked.plan?.steps.join("\n")).not.toContain(
        "needs --replace-for-good"
      );
    });

    it("counts a run that is asked to as one that removes data for good, and no other", async () => {
      const id = await waitingWith(
        { body: plain("Live.") },
        { body: plain("Left waiting.") },
        BRIEF
      );
      const before = (await read(BRIEF, id)).body;
      const parts = {
        richText: {
          body: { edits: [{ find: "Left", replace: "Still left" }] },
        },
      };
      const asked = { fields: { body: "New." }, replaceForGood: true };
      const dry = async (change: Record<string, unknown>) =>
        (await update(BRIEF, id, change, { dryRun: true })).plan;
      expect(await dry(parts)).toMatchObject({
        level: "draft",
        removesForGood: false,
      });
      expect(await dry(asked)).toMatchObject({
        level: "draft",
        removesForGood: true,
      });

      // This machine's rules on a database stamped as production, with and without its leave.
      const onProduction = (productionDatabase: boolean) => ({
        approval: localAndDeployApprovals({
          stamp: "production",
          productionDatabase,
        }),
      });
      const stopped = await update(BRIEF, id, asked, onProduction(false));
      expect(stopped).toMatchObject({ status: "refused", exitCode: 2 });
      expect((stopped.error as NextlyError).code).toBe(
        "PRODUCTION_DATABASE_REFUSED"
      );
      expect((await read(BRIEF, id)).body).toEqual(before);
      // A change of parts takes nothing for good, so the rule doesn't stop it.
      saved(await update(BRIEF, id, parts, onProduction(false)));
      saved(await update(BRIEF, id, asked, onProduction(true)));
    });

    it("doesn't clear a text left waiting, nor put another there as it is stored, nor take it out with what it is in", async () => {
      const left = plain("What somebody left.");
      const long = `${"Somebody's plain writing. ".repeat(10)}End.`;
      /** A draft left waiting on a collection that keeps one version, holding `waiting`. */
      const cases: [string, object, (now: ContentItem) => object, string][] = [
        [
          "a text cleared",
          { body: left },
          () => ({ fields: { body: null } }),
          "fields.body",
        ],
        [
          "a text given as empty Markdown",
          { body: left },
          () => ({ fields: { body: "" } }),
          "fields.body",
        ],
        [
          "a text whose parts are edited until none of it is left",
          { body: left },
          () => ({
            richText: {
              body: {
                edits: [{ find: "What somebody left.", replace: "New." }],
              },
            },
          }),
          'richText["body"]',
        ],
        [
          "a text whose parts are edited away",
          { body: left },
          () => ({
            richText: {
              body: { edits: [{ find: "What somebody left.", replace: "" }] },
            },
          }),
          'richText["body"]',
        ],
        [
          "a long text in a value of JSON",
          { raw: { said: long } },
          () => ({ fields: { raw: { other: "Short." } } }),
          "fields.raw",
        ],
        [
          "a long text in a value of JSON, with what stood beside it left",
          { raw: { said: long, label: "Keep this label" } },
          () => ({ fields: { raw: { label: "Keep this label" } } }),
          "fields.raw",
        ],
        [
          "a text given as it is stored",
          { body: left },
          () => ({ fields: { body: plain("New.") } }),
          "fields.body",
        ],
        [
          "a text cleared in a group",
          { seo: { intro: left } },
          () => ({ fields: { seo: { intro: null } } }),
          "fields.seo.intro",
        ],
        [
          "a text in a row that is removed",
          { parts: [{ words: left }] },
          now => ({
            fields: { parts: [] },
            removeRows: [(now.parts as { id: string }[])[0].id],
          }),
          "removeRows[0]",
        ],
        [
          "a long plain text",
          { notes: long },
          () => ({ fields: { notes: "Short." } }),
          "fields.notes",
        ],
      ];
      for (const [what, waiting, change, place] of cases) {
        const id = await waitingWith({}, waiting, WAITING);
        const before = await stored(WAITING, id);
        const now = JSON.parse(before) as ContentItem;
        for (const reader of doors) {
          const refusal = refusedFor(
            await update(WAITING, id, change(now), { reader })
          );
          expect(refusal, what).toMatchObject({
            status: "refused",
            exitCode: 2,
            errors: [{ path: place, code: "TEXT_NOT_KEPT" }],
          });
        }
        expect(await stored(WAITING, id), what).toBe(before);
        const dry = await update(WAITING, id, change(now), { dryRun: true });
        expect(dry.result, what).toMatchObject({ forGood: [place] });
        const result = saved(
          await update(WAITING, id, { ...change(now), replaceForGood: true })
        );
        expect(result, what).toMatchObject({ forGood: [place] });
        expect(await stored(WAITING, id), what).not.toMatch(
          /somebody left|plain writing/
        );
      }

      // The controls: a short plain text is a value, a text sent as it stands or in another place is
      // still there, and where versions stay, all of it may go.
      const id = await waitingWith(
        {},
        { notes: "Short.", body: left },
        WAITING
      );
      expect(
        saved(
          await update(WAITING, id, { fields: { notes: "Other.", body: left } })
        )
      ).toMatchObject({ changed: ["notes"], forGood: [] });
      expect(
        saved(
          await update(WAITING, id, {
            fields: { body: null, seo: { intro: left } },
          })
        )
      ).toMatchObject({ changed: ["body", "seo"], forGood: [] });
      expect(await stored(WAITING, id)).toContain("somebody left");
      // Most of it is left, so it is a change of it, whichever way it is given.
      const intro = plain("What somebody left here.");
      for (const change of [
        { fields: { seo: { intro } } },
        {
          richText: {
            "seo.intro": { edits: [{ find: " here", replace: " there" }] },
          },
        },
      ]) {
        expect(saved(await update(WAITING, id, change)).forGood).toEqual([]);
      }
      const kept = await waitingWith({ body: plain("Live.") }, { body: left });
      expect(
        saved(await update(TEXTS, kept, { fields: { body: null } }))
      ).toMatchObject({ changed: ["body"], forGood: [] });
      expect(JSON.stringify(await versionsOf(kept))).toContain("somebody left");
    });

    it("asks before nothing is left of a text where no version is kept at all, and not before another takes its place", async () => {
      const id = await made(LOOSE, {
        title: "T",
        body: plain("The only copy."),
        status: "draft",
      });
      const nothing = [
        [{ fields: { body: null } }, "fields.body"],
        [{ fields: { body: "" } }, "fields.body"],
        [{ fields: { body: plain("") } }, "fields.body"],
        [
          {
            richText: {
              body: { edits: [{ find: "The only copy.", replace: "" }] },
            },
          },
          'richText["body"]',
        ],
      ] as const;
      for (const [change, place] of nothing) {
        expect(refusedFor(await update(LOOSE, id, change))).toMatchObject({
          exitCode: 2,
          errors: [{ path: place, code: "TEXT_NOT_KEPT" }],
        });
      }
      expect(await stored(LOOSE, id)).toContain("The only copy.");

      // An ordinary new text, as Markdown and as it is stored.
      for (const body of ["Other words.", plain("And others.")]) {
        expect(
          saved(await update(LOOSE, id, { fields: { body } }))
        ).toMatchObject({ changed: ["body"], forGood: [] });
      }
      // One that is stored loses its look as one in Markdown does.
      await byAda(LOOSE, id, { body: partlyRed("Some ", "red", " words.") });
      expect(
        refusedFor(
          await update(LOOSE, id, {
            fields: { body: plain("Some red words.") },
          })
        )
      ).toMatchObject({
        exitCode: 2,
        errors: [{ path: "fields.body", code: "TEXT_NOT_KEPT" }],
      });
    });

    it("lets a published entry's first change wait beside it, whatever the versions keep", async () => {
      const id = await made(BRIEF, {
        title: "T",
        body: partlyRed("Live and ", "red", "."),
        status: "published",
      });
      for (const change of [
        { fields: { body: "Else." } },
        // The next one is over the draft that waits then, whose text is of no version that stays.
        {
          richText: {
            body: { edits: [{ find: "Else", replace: "Else, too" }] },
          },
        },
      ]) {
        expect(saved(await update(BRIEF, id, change)).forGood).toEqual([]);
      }
      const live = await site.t.nextly.findByID({
        collection: BRIEF,
        id,
        status: "published",
        overrideAccess: true,
      });
      expect(JSON.stringify(live)).toContain(RED);
    });

    it("writes over a text for good at a terminal alone, whatever the rules allow", async () => {
      // The operation on the AI apps' door as well, so that its own rule is asked there.
      const everywhere = await assembleOperationList({
        core: CORE_OPERATIONS.map(op =>
          op.id === "content.update"
            ? {
                ...op,
                doors: [...op.doors, "chat" as const],
                chatExposed: true,
                // For coding tools alone as it is declared, which goes with no chat door.
                codingTools: undefined,
              }
            : op
        ),
      });
      const signedIn = await site.signedIn("ed");
      const askers: [string, Reader][] = [
        ["an agent's pass", await site.agentPass("ed")],
        [
          "an API key",
          await site.key("for-good", [
            ["read", BRIEF],
            ["update", BRIEF],
          ]),
        ],
        ["an AI app", { ...signedIn, door: "chat" }],
        ["a person through a saved site's door", signedIn],
        ["a run here with no terminal", { ...ed, atTerminal: false }],
      ];
      // One that says it is at a terminal is not believed through any door but this machine's.
      const claiming = askers
        .slice(0, 4)
        .map(([who, asker]): [string, Reader] => [
          `${who}, saying otherwise`,
          { ...asker, atTerminal: true },
        ]);
      const asked = { fields: { body: "New." }, replaceForGood: true };
      for (const [who, asker] of [...askers, ...claiming]) {
        const id = await waitingWith(
          { body: plain("Live.") },
          { body: plain("Left waiting.") },
          BRIEF
        );
        const { _rev: rev, body } = await read(BRIEF, id);
        const run = (change: object, dryRun = false) =>
          site.run(
            asker,
            "content.update",
            { collection: BRIEF, id, rev, ...change },
            // Rules that let every run go ahead: what refuses is the operation.
            { dryRun, operations: everywhere }
          );
        for (const dryRun of [true, false]) {
          const { status, exitCode, error } = await run(asked, dryRun);
          expect([status, exitCode], who).toEqual(["refused", 2]);
          expect(error, who).toMatchObject({
            code: "FORBIDDEN",
            publicData: { draftRefusal: "for-a-person" },
            publicMessage: expect.stringContaining(
              "richText and its edits instead"
            ),
          });
        }
        expect((await read(BRIEF, id)).body, who).toEqual(body);
        // The same asker changes a part of it.
        const edits = [{ find: "Left", replace: "Still left" }];
        saved(await run({ richText: { body: { edits } } }));
      }
      const id = await waitingWith(
        { body: plain("Live.") },
        { body: plain("Left waiting.") },
        BRIEF
      );
      saved(await update(BRIEF, id, asked));
    });

    it("takes out the block its number meant when it was read, or none", async () => {
      const id = await made(TEXTS, {
        title: "T",
        body: document(paragraph(words("a")), video("first"), video("second")),
        status: "draft",
      });
      const { _rev: rev } = await read(TEXTS, id);
      // Somebody puts another before them.
      await byAda(TEXTS, id, {
        body: document(
          video("zeroth"),
          paragraph(words("a")),
          video("first"),
          video("second")
        ),
      });
      const change = { richText: { body: { removeBlocks: [1] } } };
      const late = await site.run(ed, "content.update", {
        collection: TEXTS,
        id,
        rev,
        ...change,
      });
      expect(late).toMatchObject({ status: "refused", exitCode: 2 });
      expect((late.error as NextlyError).code).toBe("STALE_VERSION");
      for (const each of ["zeroth", "first", "second"]) {
        expect(await stored(TEXTS, id)).toContain(each);
      }
      // Read anew, the number is another block's.
      saved(await update(TEXTS, id, change));
      const now = await stored(TEXTS, id);
      expect(now).not.toContain("zeroth");
      expect(now).toContain("first");
    });

    it("tells what each of two texts that said the same loses by its own change", async () => {
      const same = partlyRed("Some ", "red", " words.");
      const id = await made(LOOSE, {
        title: "T",
        body: same,
        aside: same,
        status: "draft",
      });
      const change = {
        // This one keeps its red word.
        richText: { body: { edits: [{ find: "Some", replace: "Few" }] } },
        // This one loses it, given as it is stored.
        fields: { aside: plain("Some red words.") },
      };
      const { errors } = refusedFor(await update(LOOSE, id, change));
      expect(errors.map(({ path, code }) => [path, code])).toEqual([
        ["fields.aside", "TEXT_NOT_KEPT"],
      ]);
    });

    it("tells a site's caller of hundreds of texts that would go, and whoever is asked of each", async () => {
      const count = 520;
      const parts = Array.from({ length: count + 1 }, (_, at) => ({
        words: plain(`Part ${at}.`),
      }));
      const id = await made(LOOSE, { title: "T", parts, status: "draft" });
      const now = JSON.parse(await stored(LOOSE, id)) as {
        parts: { id: string }[];
      };
      const [first, ...rest] = now.parts;
      const change = {
        fields: { parts: [{ id: first.id }] },
        removeRows: rest.map(row => row.id),
      };
      const dry = await update(LOOSE, id, change, { dryRun: true });
      expect(dry.status).toBe("planned");
      const { plan, result } = dry;
      // As the command line reads a site's answer.
      expect(SitePlanSchema.safeParse(plan).error).toBeUndefined();
      expect(plan?.steps.at(-1)).toBe(`And ${count - 100} more like these.`);
      expect((result as SavedOutput).forGood).toHaveLength(count);
      const asked = await site.run(
        ed,
        "content.update",
        {
          collection: LOOSE,
          id,
          rev: (await read(LOOSE, id))._rev,
          ...change,
          replaceForGood: true,
        },
        { dryRun: true }
      );
      expect(
        asked.plan?.steps.filter(step => step.includes("It says now"))
      ).toHaveLength(count);
    });

    it("looks for many texts in the versions with as many statements as for two", async () => {
      /** How many statements a dry run sends that removes all of `count` rows but the first. */
      const statementsFor = async (count: number): Promise<number> => {
        const parts = Array.from({ length: count }, (_, at) => ({
          words: plain(`Part ${at}.`),
        }));
        const id = await made(TEXTS, { title: "T", parts, status: "draft" });
        const now = JSON.parse(await stored(TEXTS, id)) as {
          parts: { id: string }[];
        };
        const [first, ...rest] = now.parts;
        const recorder = await recordStatements(adapterOf(site.t), dialect);
        try {
          const dry = await update(
            TEXTS,
            id,
            {
              fields: { parts: [{ id: first.id }] },
              removeRows: rest.map(row => row.id),
            },
            { dryRun: true }
          );
          expect(dry.status).toBe("planned");
          return recorder.statements.length;
        } finally {
          recorder.uninstall();
        }
      };
      // The first fills what is kept between runs.
      await statementsFor(3);
      expect(await statementsFor(20)).toBe(await statementsFor(3));
    });

    it("says what a draft can't empty as a whole, and what empties it", async () => {
      const id = await waitingWith(
        { seo: { line: "l" }, parts: [{ words: plain("w") }] },
        { title: "Waits" }
      );
      const refusal = refusedFor(
        await update(TEXTS, id, { fields: { seo: null, parts: null } })
      );
      expect(refusal.errors.map(({ path, code }) => [path, code])).toEqual(
        expect.arrayContaining([
          ["fields.seo", "NOT_EMPTIED_IN_A_DRAFT"],
          ["fields.parts", "NOT_EMPTIED_IN_A_DRAFT"],
        ])
      );
      const { parts } = JSON.parse(await stored(TEXTS, id)) as {
        parts: { id: string }[];
      };
      saved(
        await update(TEXTS, id, {
          fields: { seo: { line: null, intro: null }, parts: [] },
          removeRows: parts.map(row => row.id),
        })
      );
      const now = JSON.parse(await stored(TEXTS, id)) as ContentItem;
      expect((now.seo as ContentItem | null)?.line ?? null).toBeNull();
      expect(now.parts ?? []).toEqual([]);
    });

    it("takes a group for the parts that change, and one that says nothing for no change at all", async () => {
      const start = {
        title: "T",
        seo: { line: "l", intro: plain("i") },
        parts: [{ words: plain("w") }],
      };
      for (const id of [
        await made(TEXTS, { ...start, status: "draft" }),
        await waitingWith(start, { title: "Waits" }),
      ]) {
        expect(
          refusedFor(await update(TEXTS, id, { fields: { seo: {} } })).errors
        ).toMatchObject([{ path: "fields.seo", code: "GROUP_SAYS_NOTHING" }]);
        // What it leaves out stays, for it is completed before it is saved.
        saved(await update(TEXTS, id, { fields: { seo: { line: "new" } } }));
        const now = JSON.parse(await stored(TEXTS, id)) as ContentItem;
        expect(now.seo).toMatchObject({ line: "new" });
        expect(JSON.stringify(now.seo)).toContain('"text":"i"');
      }
      // Of a name there isn't, no more is said than that.
      const id = await made(TEXTS, { ...start, status: "draft" });
      expect(
        refusedFor(
          await update(TEXTS, id, { fields: { memo: {}, nosuch: {} } })
        ).errors.map(({ code }) => code)
      ).toEqual(["UNKNOWN_FIELD", "UNKNOWN_FIELD"]);
    });

    it("stays a draft or is refused, whatever the collection", async () => {
      const visitorsSee = async (collection: string, id: string) =>
        JSON.stringify(
          await site.t.nextly
            .findByID({
              collection,
              id,
              status: "published",
              depth: 0,
              overrideAccess: true,
            } as never)
            .then(found => {
              const { _rev: _revision, ...rest } = (found ?? {}) as ContentItem;
              return rest;
            })
            .catch(() => "nothing")
        );
      const ends: string[] = [];
      for (const reader of doors) {
        for (const collection of [
          TEXTS,
          LOOSE,
          BRIEF,
          PAPERS,
          NEWS,
          POSTS,
          EAGER,
          MANY,
        ]) {
          for (const status of ["draft", "published"]) {
            const id = await made(collection, {
              title: "T",
              ...(collection === MANY ? {} : { status }),
              ...(collection === PAPERS || collection === TEXTS
                ? { summary: "s" }
                : {}),
            });
            const before = await visitorsSee(collection, id);
            const outcome = await update(
              collection,
              id,
              { fields: { title: "New" } },
              { reader }
            );
            const end =
              outcome.status === "done"
                ? (outcome.result as SavedOutput).saved
                : `${outcome.status} ${outcome.exitCode}`;
            ends.push(end);
            expect(["draft", "refused 2"], `${collection} ${status}`).toContain(
              end
            );
            expect(await visitorsSee(collection, id)).toBe(before);
          }
        }
      }
      expect(new Set(ends)).toEqual(new Set(["draft", "refused 2"]));
    });
  }
);
