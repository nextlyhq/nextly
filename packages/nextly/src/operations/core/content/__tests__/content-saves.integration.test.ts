/**
 * `content.create` and `content.update` on a site with a database, through each door.
 *
 * - a save leaves a draft: what visitors read of a published entry, and its published row, are the
 *   same before and after, in each language;
 * - what a change doesn't touch stays: a hidden field in a group that is changed, the other rows;
 * - the answer names what is different now, what is still needed before publishing, the looks and
 *   blocks a text lost, and no hidden or withheld field, by name or value;
 * - refused with exit 2 and nothing written: no revision, one that is out of date, an entry that
 *   somebody has open, and a save that would be live, found before the save or by it alone;
 * - refused with exit 1 and nothing written: whatever is wrong with the input, all at once, each by
 *   its place as it was given;
 * - an entry that isn't there and one the person may not read are answered alike;
 * - a dry run says what would change, and writes nothing;
 * - where a release that is planned already publishes the draft, the plan and the answer say when.
 *
 * What separates a correct save from a plausible broken one: one that trusts its own look puts a
 * change live that a hook, or somebody in between, made so.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { recordStatements } from "../../../../__tests__/helpers/record-statements";
import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import {
  adapterOf,
  makeSuperAdmin,
} from "../../../../cli/__tests__/helpers/local-people";
import { container } from "../../../../di/container";
import type { DocumentLockService } from "../../../../domains/document-lock";
import { seedLiveAuthor } from "../../../../domains/releases/__tests__/helpers/live-author";
import {
  ANY_EDITABLE_STATE,
  scheduleAsItStands,
} from "../../../../domains/releases/__tests__/helpers/release-writes";
import { ReleasesRepository } from "../../../../domains/releases/releases-repository";
import { NextlyError } from "../../../../errors/nextly-error";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";
import type { ApprovalDecider } from "../../../run/approval";
import type { OperationRunOutcome } from "../../../run/request";
import type { ContentItem, SavedOutput } from "../input";
import { savedLines } from "../saved-changes";

import {
  BANNER,
  BLANK,
  contentSite,
  EAGER,
  FRESH,
  LETTERS,
  made,
  MANY,
  NAMED,
  PAPERS,
  POSTS,
  richTextOf,
  SIGNED,
  TEXTS,
  UNOPENED,
  type ContentSite,
  type Reader,
} from "./content-site";

// Drafts kept as every installation keeps them.
perLanguageStorageSuite();

const WRITES =
  /^\s*(insert|update|delete|replace|merge|create|drop|alter|truncate|upsert)\b/i;

function savedBy(outcome: OperationRunOutcome): SavedOutput {
  if (outcome.status !== "done") {
    throw new Error(`ended ${outcome.status}`, { cause: outcome.error });
  }
  return outcome.result as SavedOutput;
}

/** How a run that saved nothing ended: its status, exit code, error code and words. */
function endOf({ status, exitCode, error }: OperationRunOutcome) {
  if (!NextlyError.is(error)) throw new Error(`ended ${status}`);
  return { status, exitCode, code: error.code, says: error.publicMessage };
}

const problemsOf = ({ error }: OperationRunOutcome) => {
  if (!NextlyError.is(error)) throw new Error("no refusal");
  const { errors = [] } = (error.publicData ?? {}) as {
    errors?: { path: string; code: string; needs?: string }[];
  };
  return errors.map(({ path, code }) => [path, code]);
};

describe.each(getConfiguredTestDialects())("saving content (%s)", dialect => {
  let site: ContentSite;
  let doors: [string, Reader][];
  let ed: Reader;

  beforeAll(async () => {
    site = await contentSite(dialect);
    ed = site.local("ed");
    doors = [
      ["this machine", ed],
      ["a site's door", await site.signedIn("ed")],
    ];
  }, 180_000);
  afterAll(async () => {
    await site?.destroy();
  });

  const all = { overrideAccess: true, showHiddenFields: true } as const;
  /**
   * Everything stored of an entry that visitors read, in both languages, without its revision,
   * which counts a held change too.
   */
  const live = async (collection: string, id: string) =>
    JSON.stringify(
      await Promise.all(
        ["en", "de"].map(locale =>
          site.t.nextly
            .findByID({
              collection,
              id,
              locale,
              fallbackLocale: false,
              status: "published",
              ...all,
            })
            .then(found => {
              const { _rev: _revision, ...rest } = found ?? {};
              return rest;
            })
            .catch((error: unknown) => String(error))
        )
      )
    );
  const draftOf = async (reader: Reader, input: object) => {
    const outcome = await site.run(reader, "content.get", {
      ...input,
      draft: true,
    });
    if (outcome.status !== "done") throw outcome.error;
    return outcome.result as ContentItem;
  };
  const stored = async (collection: string, id: string) =>
    JSON.parse(
      JSON.stringify(
        await site.t.nextly.findByID({
          collection,
          id,
          draft: true,
          status: "all",
          ...all,
        })
      )
    ) as ContentItem;

  let id = "";
  let target = { collection: PAPERS, id };
  beforeEach(async () => {
    id = await made(site, PAPERS, {
      title: "Spring",
      summary: "Short",
      body: richTextOf("Menu", "On Munday."),
      stars: 3,
      secret: "the recipe",
      seo: { line: "l", quiet: "for staff" },
      status: "published",
    });
    target = { collection: PAPERS, id };
  });

  /** Runs `act`, and says whether the site was sent anything that writes. */
  async function writesOf(act: () => Promise<unknown>): Promise<string[]> {
    const recorder = await recordStatements(adapterOf(site.t), dialect);
    try {
      await act();
      return recorder.statements.filter(each => WRITES.test(each));
    } finally {
      recorder.uninstall();
    }
  }

  it("changes a published entry as a draft, and leaves what visitors read as it was", async () => {
    for (const [, reader] of doors) {
      const before = await live(PAPERS, id);
      // Times are kept to the second.
      await new Promise(done => setTimeout(done, 1_100));
      const { _rev: rev } = await draftOf(reader, target);
      const outcome = await site.run(reader, "content.update", {
        ...target,
        rev,
        fields: { title: "Summer", seo: { line: "new" } },
        richText: { body: { edits: [{ find: "Munday", replace: "Monday" }] } },
      });
      const result = savedBy(outcome);
      expect(result).toMatchObject({
        collection: PAPERS,
        id,
        saved: "draft",
        changed: ["title", "body", "seo"],
        missing: [],
        lost: [],
        removed: [],
        adminPath: `/admin/collections/${PAPERS}/${id}`,
      });
      expect(await live(PAPERS, id)).toBe(before);
      const now = await stored(PAPERS, id);
      expect(now).toMatchObject({
        title: "Summer",
        secret: "the recipe",
        seo: { line: "new", quiet: "for staff" },
      });
      expect(JSON.stringify(now.body)).toContain("On Monday.");
      // The next change is made from the revision in the answer.
      expect((await draftOf(reader, target))._rev).toBe(result._rev);
      // Nothing of what she isn't shown is in it.
      expect(JSON.stringify(result)).not.toMatch(/quiet|staff|secret|recipe/);
      expect(savedLines(result)).toEqual([
        `Saved ${id} as a draft. Visitors don't see it until a person publishes it.`,
        "Changed: title, body, seo.",
        `Open it in the admin: /admin/collections/${PAPERS}/${id}`,
      ]);
      // Back to where the other door starts.
      const again = await site.run(reader, "content.update", {
        ...target,
        rev: result._rev,
        fields: { title: "Spring", seo: { line: "l" } },
        richText: { body: { edits: [{ find: "Monday", replace: "Munday" }] } },
      });
      expect(savedBy(again).saved).toBe("draft");
    }
  });

  it("changes one language alone", async () => {
    const before = await live(PAPERS, id);
    const { _rev: rev } = await draftOf(ed, { ...target, locale: "de" });
    const result = savedBy(
      await site.run(ed, "content.update", {
        ...target,
        locale: "de",
        rev,
        fields: { title: "Frühling" },
      })
    );
    expect(result).toMatchObject({
      locale: "de",
      changed: ["title"],
      missing: ["summary"],
    });
    expect(await live(PAPERS, id)).toBe(before);
    expect((await stored(PAPERS, id)).title).toBe("Spring");
  });

  it("creates an entry as a draft, and says what it still needs", async () => {
    for (const [, reader] of doors) {
      const result = savedBy(
        await site.run(reader, "content.create", {
          collection: PAPERS,
          fields: { title: "Autumn", body: "## Menu\n\nPea *soup*." },
        })
      );
      expect(result).toMatchObject({
        saved: "draft",
        // The site makes the address from the title.
        changed: ["slug", "title", "body"],
        missing: ["summary"],
      });
      const now = await stored(PAPERS, String(result.id));
      expect(now).toMatchObject({ title: "Autumn", status: "draft" });
      expect(JSON.stringify(now.body)).toContain("soup");
      const changed = await site.run(reader, "content.update", {
        collection: PAPERS,
        id: result.id,
        rev: result._rev,
        fields: { summary: "s" },
      });
      expect(savedBy(changed)).toMatchObject({
        changed: ["summary"],
        missing: [],
      });
    }
  });

  it("saves nothing where the entry says it all already", async () => {
    const { _rev: rev } = await draftOf(ed, target);
    let outcome: OperationRunOutcome | undefined;
    const writes = await writesOf(async () => {
      outcome = await site.run(ed, "content.update", {
        ...target,
        rev,
        fields: { title: "Spring", seo: { line: "l" } },
      });
    });
    expect(savedBy(outcome as OperationRunOutcome)).toMatchObject({
      saved: "nothing",
      changed: [],
      _rev: rev,
    });
    expect(writes).toEqual([]);
  });

  it("names no field with a default that the person is told nothing of, before a create or after", async () => {
    const input = { collection: TEXTS, fields: { title: "New" } };
    const dry = await site.run(ed, "content.create", input, { dryRun: true });
    const made = await site.run(ed, "content.create", input);
    expect((dry.result as SavedOutput).changed).toEqual(savedBy(made).changed);
    // The control: a default she is shown is named.
    expect(savedBy(made).changed).toContain("kind");
    expect(JSON.stringify([dry, made])).not.toMatch(/filedBy|shelf/);
  });

  it("still needs a text of nothing but spaces, as publishing does", async () => {
    const input = {
      collection: PAPERS,
      fields: { title: "Blank", summary: " \n " },
    };
    const dry = await site.run(ed, "content.create", input, { dryRun: true });
    expect((dry.result as SavedOutput).missing).toEqual(["summary"]);
    const made = savedBy(await site.run(ed, "content.create", input));
    expect(made.missing).toEqual(["summary"]);
  });

  it("foretells a new entry without a default that a rule takes from it, as still needed", async () => {
    const input = { collection: SIGNED, fields: { title: "New" } };
    const dry = await site.run(ed, "content.create", input, { dryRun: true });
    const result = savedBy(await site.run(ed, "content.create", input));
    expect(result.missing).toEqual(["approval"]);
    expect(dry.result).toMatchObject({
      changed: result.changed,
      missing: result.missing,
    });
    // The control: who may give it is told of it.
    const adas = await site.run(site.local("ada"), "content.create", input, {
      dryRun: true,
    });
    expect((adas.result as SavedOutput).missing).toEqual([]);
    expect((adas.result as SavedOutput).changed).toContain("approval");
  });

  it("foretells the title and the address of a new entry as the save makes them", async () => {
    const foretellsAsSaved = async (fields: object) => {
      const input = { collection: NAMED, fields };
      const dry = await site.run(ed, "content.create", input, { dryRun: true });
      const { changed, missing } = savedBy(
        await site.run(ed, "content.create", input)
      );
      expect(dry.result).toMatchObject({ changed, missing });
      return { changed: [...changed].sort(), missing };
    };
    // Its title and its address are made from its name.
    expect(await foretellsAsSaved({ name: "Spring menu" })).toEqual({
      changed: ["name", "slug", "title"],
      missing: [],
    });
    // With no name either, it waits for both.
    expect((await foretellsAsSaved({})).missing).toEqual(["title"]);
  });

  it("makes an entry, or a Single's first document, of nothing but its defaults", async () => {
    const empty = { collection: PAPERS, fields: {} };
    const planned = await site.run(ed, "content.create", empty, {
      dryRun: true,
    });
    expect(planned.status).toBe("planned");
    expect(planned.plan?.steps.join("\n")).not.toContain("Save nothing");
    const result = savedBy(await site.run(ed, "content.create", empty));
    expect(result.saved).toBe("draft");
    expect(await stored(PAPERS, String(result.id))).toMatchObject({
      status: "draft",
    });

    // Looked at alone, so the Single stays unopened for what follows.
    const single = { single: BLANK, rev: "new", fields: {} };
    const first = await site.run(ed, "content.update", single, {
      dryRun: true,
    });
    expect(first.status).toBe("planned");
    expect(first.plan?.steps.join("\n")).not.toContain("Save nothing");
  });

  it("changes a Single, and makes the first draft of one nobody has opened", async () => {
    await site.t.nextly.updateSingle({
      slug: BANNER,
      data: { headline: "Now", status: "published", _overwrite: true },
    });
    const { _rev: rev } = await draftOf(ed, { single: BANNER });
    const changed = await site.run(ed, "content.update", {
      single: BANNER,
      rev,
      fields: { headline: "Soon" },
    });
    expect(savedBy(changed)).toMatchObject({
      single: BANNER,
      changed: ["headline"],
      adminPath: `/admin/singles/${BANNER}`,
    });
    const shown = await site.t.nextly.findSingle({
      slug: BANNER,
      status: "published",
      ...all,
    });
    expect(shown).toMatchObject({ headline: "Now" });

    const first = (input: object) =>
      site.run(ed, "content.update", {
        single: BLANK,
        fields: { headline: "First" },
        ...input,
      });
    expect(endOf(await first({}))).toMatchObject({
      exitCode: 2,
      code: "VERSION_REQUIRED",
      says: expect.stringContaining("Give new as rev") as unknown,
    });
    expect(savedBy(await first({ rev: "new" }))).toMatchObject({
      saved: "draft",
      // The site names a new one itself.
      changed: ["title", "slug", "headline"],
    });
    // It is there now.
    expect(endOf(await first({ rev: "new" }))).toMatchObject({
      exitCode: 2,
      code: "STALE_VERSION",
    });
    // The save says so itself, where the look before it found none.
    const save = (headline: string) =>
      site.t.nextly.updateSingle({
        slug: BLANK,
        data: { headline, _rev: "new" },
      });
    await expect(save("Late")).rejects.toMatchObject({ code: "STALE_VERSION" });
    const now = await site.t.nextly.findSingle({
      slug: BLANK,
      status: "all",
      ...all,
    });
    expect(now).toMatchObject({ headline: "First", status: "draft" });
  });

  it("refuses with exit 2 a change without a revision, and one from an old one, saying who changed it", async () => {
    const { _rev: rev } = await draftOf(ed, target);
    await site.t.nextly.update({
      ...target,
      data: { title: "Adas", _overwrite: true },
      user: { id: "ada" },
    } as never);
    for (const [, reader] of doors) {
      const change = (more: object) =>
        site.run(reader, "content.update", {
          ...target,
          fields: { title: "Mine" },
          ...more,
        });
      const outcomes: OperationRunOutcome[] = [];
      const writes = await writesOf(async () => {
        outcomes.push(await change({}), await change({ rev }));
      });
      expect(writes).toEqual([]);
      const [none, old] = outcomes.map(endOf);
      expect(none).toMatchObject({
        status: "refused",
        exitCode: 2,
        code: "VERSION_REQUIRED",
      });
      expect(old).toMatchObject({
        status: "refused",
        exitCode: 2,
        code: "STALE_VERSION",
      });
      const current = String((await draftOf(reader, target))._rev);
      expect(old.says).toContain(`its revision is ${current} now`);
      expect(old.says).toMatch(/Ada changed it at \d\d:\d\d UTC/);
    }
  });

  it("doesn't give an agent the revision its change is out of date for, so that it reads again", async () => {
    const { _rev: rev } = await draftOf(ed, target);
    await site.t.nextly.update({
      ...target,
      data: { title: "Adas", _overwrite: true },
      user: { id: "ada" },
    } as never);
    const current = String((await draftOf(ed, target))._rev);
    const input = { ...target, rev, fields: { title: "Mine" } };
    const agent = await site.agentPass("ed");
    const outcome = await site.run(agent, "content.update", input);
    expect(endOf(outcome)).toMatchObject({
      status: "refused",
      exitCode: 2,
      code: "STALE_VERSION",
      says: expect.stringMatching(
        /Ada changed it at .*\. Read it again with draft/
      ) as unknown,
    });
    const { error } = outcome as { error: NextlyError };
    expect(error.publicData).toMatchObject({ changedBy: { name: "Ada" } });
    expect(
      JSON.stringify([error.publicMessage, error.publicData])
    ).not.toContain(current);
    // The control: a person is told it.
    expect(endOf(await site.run(ed, "content.update", input)).says).toContain(
      `its revision is ${current} now`
    );

    // The save's own refusal of one that moved in between says no more.
    const { _rev: now } = await draftOf(ed, target);
    const approval: ApprovalDecider = {
      decide: async () => {
        await site.t.nextly.update({
          ...target,
          data: { title: "Between", _overwrite: true },
        } as never);
        return { kind: "run" };
      },
    };
    const late = await site.run(
      agent,
      "content.update",
      { ...input, rev: now },
      { approval }
    );
    expect(late).toMatchObject({ status: "refused", exitCode: 2 });
    const { error: told } = late as { error: NextlyError };
    const { _rev: after } = await draftOf(ed, target);
    expect(JSON.stringify([told.publicMessage, told.publicData])).not.toContain(
      String(after)
    );
  });

  it("doesn't give an agent the revision of a Single that somebody opened in between", async () => {
    const tells = async (single: string, reader: Reader) => {
      const approval: ApprovalDecider = {
        decide: async () => {
          await site.t.nextly.updateSingle({
            slug: single,
            data: { headline: "Between", _rev: "new" },
          });
          return { kind: "run" };
        },
      };
      const outcome = await site.run(
        reader,
        "content.update",
        { single, rev: "new", fields: { headline: "Mine" } },
        { approval }
      );
      expect(endOf(outcome)).toMatchObject({
        status: "refused",
        exitCode: 2,
        code: "STALE_VERSION",
      });
      const now = await draftOf(ed, { single });
      expect(now.headline).toBe("Between");
      const { publicMessage, publicData } = outcome.error as NextlyError;
      return { says: publicMessage, publicData, revision: String(now._rev) };
    };
    // Nothing is there for the look to find, so the save alone refuses it.
    const [one, two] = FRESH;
    const agents = await tells(one, await site.agentPass("ed"));
    expect(agents.publicData).not.toHaveProperty("currentVersion");
    expect(agents.says).not.toContain(agents.revision);
    expect(agents.says).toContain("Read it again");
    // The control: a person is given it.
    const persons = await tells(two, ed);
    expect(persons.publicData).toHaveProperty("currentVersion");
    expect(persons.says).toContain(persons.revision);
  });

  it("says of a revision of another language that it is one, not that the entry changed", async () => {
    const { _rev: german } = await draftOf(ed, { ...target, locale: "de" });
    expect(german).toMatch(/\.de:/);
    for (const [, reader] of doors) {
      const end = endOf(
        await site.run(reader, "content.update", {
          ...target,
          rev: german,
          fields: { title: "Mine" },
        })
      );
      expect(end).toMatchObject({ exitCode: 2, code: "STALE_VERSION" });
      expect(end.says).toContain("is of another language (de)");
      expect(end.says).toContain("Read the entry in en with draft");
      expect(end.says).not.toContain("changed");
    }
  });

  it("refuses with exit 2 where somebody has it open, in words for another and for oneself", async () => {
    const locks = container.get<DocumentLockService>("documentLockService");
    const ref = { scopeKind: "collection", slug: PAPERS, entryId: id } as const;
    const { _rev: rev } = await draftOf(ed, target);
    const change = (reader: Reader) =>
      site.run(reader, "content.update", {
        ...target,
        rev,
        fields: { title: "Mine" },
      });
    for (const [owner, says] of [
      ["ada", /^Ada has it open in the admin since \d\d:\d\d UTC/],
      ["ed", /^You have it open in the admin since \d\d:\d\d UTC/],
    ] as const) {
      const held = await locks.acquire(ref, {
        ownerId: owner,
        ownerLabel: owner === "ada" ? "Ada" : "Ed",
        actor: { type: "user", id: owner },
      });
      if (held.status !== "acquired") throw new Error(held.status);
      for (const [, reader] of doors) {
        const end = endOf(await change(reader));
        expect(end).toMatchObject({ exitCode: 2, code: "CONFLICT" });
        expect(end.says).toMatch(says);
      }
      await locks.release(ref, held.claimToken);
    }
    expect(savedBy(await change(ed)).saved).toBe("draft");
  });

  it("refuses with exit 2 what would be live, and saves nothing", async () => {
    const post = await made(site, POSTS, {
      title: "Live",
      status: "published",
    });
    const draft = await made(site, POSTS, { title: "Kept", status: "draft" });
    const { _rev: rev } = await draftOf(ed, { collection: POSTS, id: post });
    const cases: ["content.create" | "content.update", object][] = [
      // Without Draft/Published at all.
      ["content.create", { collection: MANY, fields: { title: "x" } }],
      [
        "content.update",
        { single: UNOPENED, rev: "new", fields: { siteName: "x" } },
      ],
      // A published entry of a collection that keeps no change of one as a draft.
      [
        "content.update",
        { collection: POSTS, id: post, rev, fields: { title: "x" } },
      ],
      // Only the save finds this one: its own hook publishes it.
      ["content.create", { collection: EAGER, fields: { title: "x" } }],
    ];
    for (const [, reader] of doors) {
      for (const [operation, input] of cases) {
        const end = endOf(await site.run(reader, operation, input));
        expect(end).toMatchObject({
          status: "refused",
          exitCode: 2,
          code: "CONFLICT",
        });
        expect(end.says).toMatch(/visitors/);
      }
    }
    for (const collection of [MANY, EAGER]) {
      const { meta } = await site.t.nextly.find({
        collection,
        status: "all",
        ...all,
      });
      expect(meta.total).toBe(0);
    }
    expect(await stored(POSTS, post)).toMatchObject({ title: "Live" });
    // The control: an entry there that isn't published.
    const { _rev: own } = await draftOf(ed, { collection: POSTS, id: draft });
    const saved = await site.run(ed, "content.update", {
      collection: POSTS,
      id: draft,
      rev: own,
      fields: { title: "x" },
    });
    expect(savedBy(saved).changed).toEqual(["title"]);
  });

  it("holds the save to the look before it: a change in between stops it", async () => {
    for (const [, reader] of doors) {
      const { _rev: rev } = await draftOf(reader, target);
      const approval: ApprovalDecider = {
        decide: async () => {
          await site.t.nextly.update({
            ...target,
            data: { title: `Between ${reader.door}`, _overwrite: true },
          } as never);
          return { kind: "run" };
        },
      };
      const outcome = await site.run(
        reader,
        "content.update",
        { ...target, rev, fields: { title: "Mine" } },
        { approval }
      );
      expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
      expect((await stored(PAPERS, id)).title).toBe(`Between ${reader.door}`);
    }
  });

  it("refuses an input for all that is wrong with it at once, each at its place", async () => {
    const { _rev: rev } = await draftOf(ed, target);
    for (const [, reader] of doors) {
      const outcome = await site.run(reader, "content.update", {
        ...target,
        rev,
        fields: { titel: "x", stars: "many", seo: { quiet: "x" } },
        richText: {
          body: { edits: [{ find: "nowhere", replace: "x" }] },
          title: { markdown: "x" },
        },
        removeRows: ["r9"],
      });
      expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
      expect(problemsOf(outcome).sort()).toEqual(
        [
          ["fields.titel", "UNKNOWN_FIELD"],
          ["fields.stars", "INVALID_TYPE"],
          ["fields.seo.quiet", "UNKNOWN_FIELD"],
          ['richText["body"].edits[0].find', "TEXT_FIND"],
          ['richText["title"]', "UNKNOWN_FIELD"],
          ["removeRows[0]", "UNKNOWN_ROW"],
        ].sort()
      );
    }
    const many = await site.run(ed, "content.create", {
      collection: PAPERS,
      fields: Object.fromEntries(
        Array.from({ length: 25 }, (_, i) => [`no${i}`, 1])
      ),
    });
    expect(problemsOf(many)).toHaveLength(21);
    expect(problemsOf(many).at(-1)).toEqual(["", "MORE_PROBLEMS"]);
    expect((await stored(PAPERS, id)).title).toBe("Spring");
  });

  it("takes no status, so no input makes an entry live or takes one down", async () => {
    const before = await live(PAPERS, id);
    const { _rev: rev } = await draftOf(ed, target);
    const count = async () =>
      (await site.t.nextly.find({ collection: PAPERS, status: "all", ...all }))
        .meta.total;
    const entries = await count();
    for (const [, reader] of doors) {
      for (const status of ["published", "draft"]) {
        for (const outcome of [
          await site.run(reader, "content.create", {
            collection: PAPERS,
            fields: { title: "Live", status },
          }),
          await site.run(reader, "content.update", {
            ...target,
            rev,
            fields: { title: "Live", status },
          }),
        ]) {
          expect(outcome).toMatchObject({ status: "failed", exitCode: 1 });
          expect(problemsOf(outcome)).toEqual([
            ["fields.status", "FIELD_NOT_SET_HERE"],
          ]);
        }
      }
    }
    expect(await count()).toBe(entries);
    expect(await live(PAPERS, id)).toBe(before);
    expect((await draftOf(ed, target))._rev).toBe(rev);
  });

  it("answers an entry that isn't there and one she may not read alike", async () => {
    // Ed may change every letter, and read his own alone.
    const letter = (author: string) =>
      made(site, LETTERS, { title: "T", author, status: "draft" });
    const [adas, his] = [await letter("ada"), await letter("ed")];
    const missing = "00000000-0000-4000-8000-000000000000";
    const { _rev: rev } = await stored(LETTERS, adas);
    for (const [, reader] of doors) {
      const change = (other: string) =>
        site.run(reader, "content.update", {
          collection: LETTERS,
          id: other,
          rev,
          fields: { title: "x" },
        });
      const ends = [await change(adas), await change(missing)].map(endOf);
      expect(ends[0]).toEqual(ends[1]);
      expect(ends[0]).toMatchObject({ exitCode: 1, code: "NOT_FOUND" });
      expect((await stored(LETTERS, adas)).title).toBe("T");
    }
    // The control: with a revision as good, his own is changed.
    const own = await site.run(ed, "content.update", {
      collection: LETTERS,
      id: his,
      rev: (await stored(LETTERS, his))._rev,
      fields: { title: "x" },
    });
    expect(savedBy(own).changed).toEqual(["title"]);
    // Somebody who may read, and hold no right to save.
    const vi = site.local("vi");
    for (const [operation, input] of [
      ["content.create", { collection: PAPERS, fields: { title: "x" } }],
      ["content.update", { ...target, rev: "1", fields: { title: "x" } }],
    ] as const) {
      expect(endOf(await site.run(vi, operation, input))).toMatchObject({
        exitCode: 2,
        code: "ACTING_PERSON_NOT_PERMITTED",
      });
    }
  });

  it("says on a dry run what would change, and writes nothing", async () => {
    const { _rev: rev } = await draftOf(ed, target);
    const outcomes: OperationRunOutcome[] = [];
    const writes = await writesOf(async () => {
      for (const [operation, input] of [
        [
          "content.update",
          { ...target, rev, fields: { title: "x", body: "- On Munday." } },
        ],
        ["content.create", { collection: PAPERS, fields: { title: "x" } }],
      ] as const) {
        outcomes.push(await site.run(ed, operation, input, { dryRun: true }));
      }
    });
    expect(writes).toEqual([]);
    expect(outcomes.map(({ status, plan }) => [status, plan?.level])).toEqual([
      ["planned", "draft"],
      ["planned", "draft"],
    ]);
    expect(outcomes[0].plan?.steps).toEqual([
      `Save the entry ${id} of ${PAPERS} as a draft. Visitors don't see it until a person publishes it.`,
      "Changed: title, body.",
    ]);
    expect(outcomes[0].plan?.version).toEqual({ ...target, rev });
  });

  it("says when a release that is planned already publishes the draft", async () => {
    const releases = new ReleasesRepository(site.t.adapter);
    const createdBy = await seedLiveAuthor(site.t);
    // Who planned it has to be allowed to publish, or the release stops.
    await makeSuperAdmin(site.t, createdBy);
    const at = new Date(Date.now() + 86_400_000);
    at.setUTCMilliseconds(0);
    /** Plans the entry `entryId` to go live in `locale`, or whole. */
    const plan = async (
      entryId: string,
      locale: string | null,
      when: Date,
      [scopeKind, scopeSlug]: ["collection" | "single", string] = [
        "collection",
        PAPERS,
      ]
    ) => {
      const { id: releaseId } = await releases.createRelease({
        title: "Not for her to know",
        createdBy,
      });
      await releases.addMember(
        {
          releaseId,
          scopeKind,
          scopeSlug,
          entryId,
          locale,
          action: "publish",
          createdBy,
        },
        ANY_EDITABLE_STATE
      );
      await scheduleAsItStands(releases, releaseId, when, "UTC");
    };
    const change = async (entryId: string, reader: Reader, dryRun = false) => {
      const of = { collection: PAPERS, id: entryId };
      const { _rev: rev } = await draftOf(reader, of);
      const title = `Later ${String(rev)}`;
      return site.run(
        reader,
        "content.update",
        { ...of, rev, fields: { title } },
        { dryRun }
      );
    };
    // One of another language alone publishes none of this draft.
    await plan(id, "de", new Date(at.getTime() - 3_600_000));
    expect(savedBy(await change(id, ed)).goesLiveAt).toBeUndefined();

    await plan(id, null, at);
    const time = `${at.toISOString().slice(0, 10)} ${at.toISOString().slice(11, 16)} UTC`;
    for (const [, reader] of doors) {
      const dry = await change(id, reader, true);
      expect(dry.plan?.steps[0]).toContain(`A release planned for ${time}`);
      expect(dry.result).toMatchObject({ goesLiveAt: at.toISOString() });
      const result = savedBy(await change(id, reader));
      expect(result.goesLiveAt).toBe(at.toISOString());
      expect(savedLines(result)[0]).toBe(
        `Saved ${id} as a draft. A release planned for ${time} publishes it: visitors see it once that has run, unless somebody changes that.`
      );
      expect(JSON.stringify([dry, result])).not.toContain("Not for her");
    }

    // A Single's draft goes live with one as well.
    await site.t.nextly.updateSingle({
      slug: BANNER,
      data: { headline: "Now", status: "published", _overwrite: true },
    });
    const banner = await draftOf(ed, { single: BANNER });
    await plan(String(banner.id), null, at, ["single", BANNER]);
    const single = await site.run(ed, "content.update", {
      single: BANNER,
      rev: banner._rev,
      fields: { headline: "Later" },
    });
    expect(savedBy(single).goesLiveAt).toBe(at.toISOString());

    // One whose time has come shows a draft to visitors, before it has run: no draft is saved over
    // it, and a dry run promises none.
    const due = await made(site, POSTS, { title: "Shown", status: "draft" });
    const post = { collection: POSTS, id: due };
    const { _rev: rev } = await draftOf(ed, post);
    const input = { ...post, rev, fields: { title: "x" } };
    expect(
      (await site.run(ed, "content.update", input, { dryRun: true })).status
    ).toBe("planned");
    await plan(due, null, new Date("2020-01-01T00:00:00.000Z"), [
      "collection",
      POSTS,
    ]);
    for (const dryRun of [true, false]) {
      const end = endOf(
        await site.run(ed, "content.update", input, { dryRun })
      );
      expect(end).toMatchObject({ status: "refused", exitCode: 2 });
      expect(end.says).toContain("shows this entry to visitors already");
    }
    expect((await stored(POSTS, due)).title).toBe("Shown");
  });

  it("makes the first document of a Single once, however many ask at once", async () => {
    const save = (siteName: string) =>
      site.t.nextly.updateSingle({
        slug: UNOPENED,
        data: { siteName, _rev: "new" },
      });
    const saves = await Promise.allSettled(["a", "b", "c"].map(save));
    const made = saves.filter(({ status }) => status === "fulfilled");
    expect(made).toHaveLength(1);
    for (const each of saves) {
      if (each.status === "rejected") {
        expect(each.reason).toMatchObject({ code: "STALE_VERSION" });
      }
    }
  });
});
