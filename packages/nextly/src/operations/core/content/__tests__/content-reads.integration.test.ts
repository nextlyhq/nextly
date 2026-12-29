/**
 * `content.list` and `content.get` on a site with a database, through each door.
 *
 * - a person whose read rule answers with a filter gets the entries it matches, a total that
 *   counts only those, no cursor for the rest, and somebody else's entry as one that isn't there;
 * - an API key reads what the key holds, narrower than its owner;
 * - every call says what it asks for and names nobody;
 * - published entries unless a status is given, for a viewer and an editor alike as the read
 *   services answer each; links as IDs; hidden fields and passwords never;
 * - naming a hidden field, or one withheld from the person, in `fields`, `where` or `sort` is
 *   refused as an unknown name is, on an empty page and beside other faults too; a later page
 *   leaves each of the three out alike;
 * - where a read hook drops rows of a page, the list goes on after the rows that were read, so
 *   each entry left comes once and the end is reached, past a page with none left too;
 * - a page over 64 KB is read again with fewer rows, and the cursor goes on right after them, so
 *   every entry comes once whatever a read hook drops, adds or turns around; a cursor used with
 *   another list is refused;
 * - neither read sends the database a statement that writes, and a Single nobody opened stays so.
 *
 * What separates a correct read from a plausible broken one: a total counted apart from the handle
 * says how many entries others have; a refusal that names only the withheld one of two names, or
 * that comes before another fault only for a withheld field, says the field exists; a place in
 * the list counted in the entries handed over repeats some and stops at the first empty page; and
 * a read of a Single left at its default makes the document.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { recordStatements } from "../../../../__tests__/helpers/record-statements";
import { adapterOf } from "../../../../cli/__tests__/helpers/local-people";
import { toCliError } from "../../../../cli/errors/from-thrown";
import { Nextly } from "../../../../direct-api/nextly";
import { NextlyError } from "../../../../errors/nextly-error";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";
import type { OperationRunOutcome } from "../../../run/request";
import { cursorRead } from "../cursor";
import type { ListOutput } from "../input";
import { PAGE_BYTES } from "../page-cap";

import {
  ADDED,
  contentSite,
  CLOSED,
  LONG,
  made,
  MANY,
  NONE,
  NOTED,
  OWN,
  POSTS,
  PRIVATE,
  richTextOf,
  SEALED,
  SETTINGS,
  TAGS,
  THINNED,
  THINNED_LONG,
  TURNED,
  UNDATED,
  UNOPENED,
  type ContentSite,
  type Reader,
} from "./content-site";

/** A list's result, or the test fails naming how the run ended. */
function listed(outcome: OperationRunOutcome): ListOutput {
  if (outcome.status !== "done") {
    throw new Error(`ended ${outcome.status}`, { cause: outcome.error });
  }
  return outcome.result as ListOutput;
}

const titles = (list: ListOutput) => list.items.map(item => item.title);

/** Everything a refused run says, on this machine and as a site's door sends it. */
function refusalOf(outcome: OperationRunOutcome) {
  const { status, exitCode, result, error } = outcome;
  if (!NextlyError.is(error)) throw new Error(`ended ${status}`);
  const { code, what, why, next } = toCliError(error);
  return {
    status,
    exitCode,
    result,
    cli: { code, what, why, next },
    site: {
      code: error.code,
      message: error.publicMessage,
      data: error.publicData,
      status: error.statusCode,
    },
  };
}

/** The title of the entry made `at`th, from 1. */
const titleOf = (at: number) => `Entry ${String(at).padStart(2, "0")}`;

/** Which entry is the `place`th oldest, from 0: another order than the one they were made in. */
const datedAt = (place: number) => ((place * 7 + 3) % 45) + 1;

/** A statement that changes something, as its caller wrote it. */
const WRITES =
  /^\s*(insert|update|delete|replace|merge|create|drop|alter|truncate|upsert)\b/i;

describe.each(getConfiguredTestDialects())("reading content (%s)", dialect => {
  let site: ContentSite;
  let tag: string;
  const ids: Record<"spring" | "autumn" | "draft" | "eds" | "vis", string> = {
    spring: "",
    autumn: "",
    draft: "",
    eds: "",
    vis: "",
  };

  beforeAll(async () => {
    site = await contentSite(dialect);
    tag = await made(site, TAGS, { title: "Menu" });
    const post = {
      secret: "the recipe",
      internal: "for staff",
      pin: "Hunter22222!",
      tag,
      body: richTextOf("Soup", "Hot and *red*."),
      seo: { intro: richTextOf("Inside", "a group"), quiet: "staff" },
      parts: [{ words: richTextOf("Row", "one") }],
    };
    ids.spring = await made(site, POSTS, {
      ...post,
      title: "Spring",
      status: "published",
    });
    ids.autumn = await made(site, POSTS, {
      ...post,
      title: "Autumn",
      status: "published",
    });
    ids.draft = await made(site, POSTS, {
      ...post,
      title: "Winter",
      status: "draft",
    });
    ids.eds = await made(site, OWN, { title: "Ed's", author: "ed" });
    ids.vis = await made(site, OWN, { title: "Vi's", author: "vi" });
    await made(site, OWN, { title: "Vi's other", author: "vi" });
    await made(site, PRIVATE, { title: "Private" });
    for (const [title, kind] of [
      ["A", "open"],
      ["B", "closed"],
    ]) {
      await made(site, NOTED, {
        title,
        kind,
        note: "for all",
        // The two are over the size of a page together, and either is under it.
        words: "é".repeat(20_000),
        secret: "the recipe",
        masked: "kept",
        internal: "for staff",
      });
    }
    for (let at = 1; at <= 45; at += 1) {
      await made(site, MANY, {
        title: titleOf(at),
        kind: at % 9 === 0 ? "ninth" : "other",
      });
    }
    for (let place = 0; place < 45; place += 1) {
      await site.t.adapter.update(
        "dc_cr_many",
        { created_at: new Date(Date.UTC(2026, 0, 1, 0, place)) },
        {
          and: [{ column: "title", op: "=", value: titleOf(datedAt(place)) }],
        }
      );
    }
    await site.t.nextly.updateSingle({
      slug: SETTINGS,
      data: {
        siteName: "The Café",
        secret: "the key",
        internal: "for staff",
        _overwrite: true,
      },
    });
  }, 180_000);

  afterAll(async () => {
    await site.destroy();
  });

  const list = async (reader: Reader, input: Record<string, unknown>) =>
    listed(await site.run(reader, "content.list", input));

  /** Each person's own way in, through both doors. */
  const DOORS = {
    "this machine": (id: "ada" | "ed" | "vi") =>
      Promise.resolve(site.local(id)),
    "the site's door": (id: "ada" | "ed" | "vi") => site.signedIn(id),
  };

  describe.each(Object.entries(DOORS))("through %s", (_door, as) => {
    it("lists the entries a person's read rule matches, and counts and pages no other", async () => {
      const eds = await list(await as("ed"), { collection: OWN, limit: 1 });
      expect(titles(eds)).toEqual(["Ed's"]);
      // One of the three: neither the total nor a cursor says there are more.
      expect(eds.meta).toEqual({
        limit: 1,
        next: null,
        total: 1,
        truncated: false,
      });
      const vis = await list(await as("vi"), { collection: OWN, limit: 1 });
      expect(vis.meta).toMatchObject({ total: 2 });
      const rest = await list(await as("vi"), {
        collection: OWN,
        after: vis.meta.next,
      });
      expect([...titles(vis), ...titles(rest)].sort()).toEqual([
        "Vi's",
        "Vi's other",
      ]);
      expect(rest.meta.next).toBeNull();
    });

    it("gives a person nothing of the others with a cursor another person was given", async () => {
      const vis = await list(await as("vi"), { collection: OWN, limit: 1 });
      const eds = await list(await as("ed"), {
        collection: OWN,
        after: vis.meta.next,
      });
      expect(eds).toMatchObject({ items: [], meta: { total: 1, next: null } });
    });

    it("answers another's entry as one that doesn't exist, byte for byte", async () => {
      const ed = await as("ed");
      const answers = [];
      for (const id of [ids.vis, "no-such-entry"]) {
        answers.push(
          JSON.stringify(
            refusalOf(
              await site.run(ed, "content.get", { collection: OWN, id })
            )
          )
        );
      }
      expect(answers[0]).toBe(answers[1]);
      expect(answers[0]).not.toContain(ids.vis);
      expect(JSON.parse(answers[0])).toMatchObject({
        status: "failed",
        exitCode: 1,
        cli: {
          code: "INPUT_REFUSED",
          what: `\`${OWN}\` has no entry with this ID that you may read.`,
        },
        site: { code: "NOT_FOUND", status: 404 },
      });
      // The control: his own entry, through the same operation.
      expect(
        await site.run(ed, "content.get", { collection: OWN, id: ids.eds })
      ).toMatchObject({ status: "done", result: { title: "Ed's" } });
    });

    it("answers another's entry the same whatever fields are asked of it", async () => {
      const ed = await as("ed");
      const answers = new Set<string>();
      for (const id of [ids.vis, "no-such-entry"]) {
        for (const fields of [["title"], ["nosuch"]]) {
          const outcome = await site.run(ed, "content.get", {
            collection: OWN,
            id,
            fields,
          });
          answers.add(JSON.stringify(refusalOf(outcome)));
        }
      }
      expect(answers.size).toBe(1);
    });

    it("shows published entries unless a status is given, and then what the read services answer", async () => {
      for (const id of ["vi", "ed"] as const) {
        const reader = await as(id);
        expect(
          titles(await list(reader, { collection: POSTS })).sort()
        ).toEqual(["Autumn", "Spring"]);
        const person = new Nextly({ user: { id } });
        for (const status of ["draft", "all"] as const) {
          const direct = await person.find({ collection: POSTS, status });
          const asked = await list(reader, { collection: POSTS, status });
          expect(asked.meta.total).toBe(direct.meta.total);
          expect(asked.items.map(item => item.id).sort()).toEqual(
            direct.items.map(item => (item as { id: unknown }).id).sort()
          );
        }
        // A draft by its ID is answered as no entry until drafts are asked for.
        const read = (status?: string) =>
          site.run(reader, "content.get", {
            collection: POSTS,
            id: ids.draft,
            ...(status === undefined ? {} : { status }),
          });
        expect(refusalOf(await read()).site.code).toBe("NOT_FOUND");
        const all = await read("all");
        expect(all).toMatchObject({
          status: "done",
          result: { title: "Winter", status: "draft" },
        });
      }
    });

    it("gives drafts, once asked for, to a person who may read the collection and not change it", async () => {
      const vis = await as("vi");
      const person = new Nextly({ user: { id: "vi" }, overrideAccess: false });
      await expect(
        person.update({
          collection: POSTS,
          id: ids.draft,
          data: { title: "Changed", _overwrite: true },
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      for (const [status, holds] of [
        [undefined, ["Autumn", "Spring"]],
        ["draft", ["Winter"]],
        ["all", ["Autumn", "Spring", "Winter"]],
      ] as const) {
        const asked = status === undefined ? {} : { status };
        const shown = await list(vis, { collection: POSTS, ...asked });
        expect(titles(shown).sort(), status).toEqual(holds);
        const got = await site.run(vis, "content.get", {
          collection: POSTS,
          id: ids.draft,
          ...asked,
        });
        if (status === undefined) {
          expect(refusalOf(got).site.code).toBe("NOT_FOUND");
        } else {
          expect(got).toMatchObject({
            status: "done",
            result: { title: "Winter", status: "draft" },
          });
        }
      }
    });

    it("lists no entry in the trash, whatever status is asked for, and answers its ID as one that doesn't exist", async () => {
      const vis = await as("vi");
      const id = await made(site, POSTS, {
        title: "Thrown away",
        status: "published",
      });
      const listed = async (status?: string) =>
        titles(
          await list(vis, {
            collection: POSTS,
            ...(status === undefined ? {} : { status }),
          })
        );
      // The control: she is shown it until it is deleted.
      expect(await listed()).toContain("Thrown away");
      await site.t.nextly.delete({ collection: POSTS, id });
      const { items } = await site.t.nextly.trash.list({ collection: POSTS });
      expect(items.map(item => item.itemId)).toContain(id);

      for (const status of [undefined, "draft", "published", "all"]) {
        expect(await listed(status), status).not.toContain("Thrown away");
      }
      const answers = [];
      for (const asked of [id, "no-such-entry"]) {
        answers.push(
          JSON.stringify(
            refusalOf(
              await site.run(vis, "content.get", {
                collection: POSTS,
                id: asked,
                status: "all",
              })
            )
          )
        );
      }
      expect(answers[0]).toBe(answers[1]);
      expect(answers[0]).toContain("NOT_FOUND");
    });

    it("leaves out hidden fields and passwords, and gives links as IDs", async () => {
      const ada = await as("ada");
      const { items } = await list(ada, { collection: POSTS });
      const one = await site.run(ada, "content.get", {
        collection: POSTS,
        id: ids.spring,
      });
      const entries = [...items, one.result as Record<string, unknown>];
      expect(entries).toHaveLength(3);
      for (const entry of entries) {
        expect(entry).toMatchObject({ secret: "the recipe", tag });
        expect(entry).not.toHaveProperty("internal");
        expect(entry).not.toHaveProperty("pin");
        expect(entry.seo).not.toHaveProperty("quiet");
      }
      expect(JSON.stringify(entries)).not.toMatch(/for staff|Hunter|"staff"/);
    });

    it("leaves out a field the person may not read", async () => {
      const vi = await as("vi");
      const { items } = await list(vi, { collection: POSTS });
      const one = await site.run(vi, "content.get", {
        collection: POSTS,
        id: ids.spring,
      });
      expect(items).toHaveLength(2);
      for (const entry of [...items, one.result]) {
        expect(entry).toHaveProperty("title");
        expect(entry).not.toHaveProperty("secret");
      }
    });

    it("answers a Single as the person reads it, and one nobody opened as no content", async () => {
      const vi = await as("vi");
      const settings = await site.run(vi, "content.get", { single: SETTINGS });
      expect(settings).toMatchObject({
        status: "done",
        result: { siteName: "The Café" },
      });
      expect(settings.result).not.toHaveProperty("secret");
      expect(settings.result).not.toHaveProperty("internal");
      expect(
        refusalOf(await site.run(vi, "content.get", { single: UNOPENED }))
      ).toMatchObject({
        exitCode: 1,
        cli: {
          code: "INPUT_REFUSED",
          what: `\`${UNOPENED}\` has no content that you may read.`,
        },
        site: { code: "NOT_FOUND" },
      });
    });
  });

  describe("a name that is no field the person may use", () => {
    /** Vi's refusal of `input` on `collection`, the same text for whichever name was given. */
    const refusedAs = async (
      collection: string,
      name: string,
      input: (name: string) => Record<string, unknown>
    ) =>
      JSON.stringify(
        refusalOf(
          await site.run(site.local("vi"), "content.list", {
            collection,
            ...input(name),
          })
        )
      ).replaceAll(name, "<name>");

    const where = (condition: unknown) => ({
      where: JSON.stringify(condition),
    });
    const PLACES: Record<string, (name: string) => Record<string, unknown>> = {
      "in fields": name => ({ fields: ["title", name] }),
      "in where": name => where({ [name]: { equals: "x" } }),
      "in an or of where": name =>
        where({
          or: [{ title: { equals: "x" } }, { [name]: { equals: "x" } }],
        }),
      "in sort": name => ({ sort: `title,-${name}` }),
      "after an unknown name": name =>
        where({ nosuch: { equals: "x" }, [name]: { equals: "x" } }),
      "before an unknown sort": name => ({
        ...where({ [name]: { equals: "x" } }),
        sort: "nosuch",
      }),
      "after an unknown filter, in sort": name => ({
        ...where({ nosuch: { equals: "x" } }),
        sort: name,
      }),
      "in fields, beside an unknown filter": name => ({
        ...where({ nosuch: { equals: "x" } }),
        fields: [name],
      }),
      "after a value of the wrong kind": name =>
        where({
          createdAt: { greater_than: "not a time" },
          [name]: { equals: "x" },
        }),
    };

    it.each(Object.entries(PLACES))(
      "is refused alike, %s, whether it is unknown, hidden or withheld",
      async (_place, input) => {
        const unknown = await refusedAs(POSTS, "missing", input);
        expect(JSON.parse(unknown)).toMatchObject({
          exitCode: 1,
          cli: { code: "INPUT_REFUSED" },
          site: { code: "INVALID_INPUT" },
        });
        expect(unknown).toContain("<name>");
        for (const name of ["secret", "internal", "pin"]) {
          expect(await refusedAs(POSTS, name, input), name).toBe(unknown);
        }
      }
    );

    it("is refused alike on a page with no entries, while a field that is only on none is not", async () => {
      const input = PLACES["in fields"];
      const unknown = await refusedAs(NONE, "missing", input);
      expect(await refusedAs(NONE, "secret", input)).toBe(unknown);
      for (const [id, fields] of [
        ["vi", ["title", "stars", "id", "createdAt"]],
        ["ed", ["secret"]],
      ] as const) {
        expect(
          await list(site.local(id), { collection: NONE, fields })
        ).toMatchObject({ items: [], meta: { total: 0 } });
      }
    });

    it("is refused on a page with no entries where a hook may change what a rule shows, to those who may read it too", async () => {
      const ed = site.local("ed");
      const fields = ["masked"];
      const refused = refusalOf(
        await site.run(ed, "content.list", { collection: NONE, fields })
      );
      expect(refused.site.message).toContain("`masked` is not a field of");
      // The control: where an entry carries it, the same person is shown it.
      const found = await list(ed, { collection: NOTED, fields, limit: 1 });
      expect(found.items).toEqual([{ masked: "kept" }]);
    });

    it("is left out alike of a later page, where a field shown on some entries is too", async () => {
      const vi = site.local("vi");
      const input = { collection: NOTED, sort: "title", limit: 1 };
      const first = await list(vi, { ...input, fields: ["title", "note"] });
      expect(first.items).toEqual([{ title: "A", note: "for all" }]);
      const later = async (name: string) =>
        JSON.stringify(
          await list(vi, {
            ...input,
            fields: ["title", name],
            after: first.meta.next,
          })
        );
      const unknown = await later("missing");
      expect(JSON.parse(unknown)).toMatchObject({ items: [{ title: "B" }] });
      expect(unknown).not.toContain("missing");
      for (const name of ["secret", "internal", "note"]) {
        expect(await later(name), name).toBe(unknown);
      }
    });

    it("is refused alike for one entry and for a Single", async () => {
      for (const target of [
        { collection: POSTS, id: ids.spring },
        { single: SETTINGS },
      ]) {
        const answers = [];
        for (const name of ["missing", "secret", "internal", "constructor"]) {
          answers.push(
            JSON.stringify(
              refusalOf(
                await site.run(site.local("vi"), "content.get", {
                  ...target,
                  fields: [name],
                })
              )
            ).replaceAll(name, "<name>")
          );
        }
        expect(new Set(answers).size).toBe(1);
        expect(answers[0]).toContain("is not a field of");
      }
    });

    it("is a field to someone who may read it, in all three", async () => {
      const found = await list(site.local("ed"), {
        collection: POSTS,
        fields: ["secret", "title"],
        where: '{"secret":{"equals":"the recipe"}}',
        sort: "secret,title",
      });
      expect(found.items).toEqual([
        { secret: "the recipe", title: "Autumn" },
        { secret: "the recipe", title: "Spring" },
      ]);
      expect(Object.keys(found.items[0])).toEqual(["secret", "title"]);
    });

    it("says what is wrong with a filter otherwise, in the REST API's words", async () => {
      const refused = async (filter: string) =>
        refusalOf(
          await site.run(site.local("vi"), "content.list", {
            collection: POSTS,
            where: filter,
          })
        ).site.message;
      expect(await refused("{title")).toContain("is not valid JSON");
      expect(await refused('{"title":{"near-ish":"x"}}')).toContain(
        '"near-ish" is not a filter operator'
      );
      expect(await refused('{"createdBy":{"equals":"ada"}}')).toContain(
        "cannot be filtered by who created them"
      );
      expect(
        await refused('{"createdAt":{"greater_than":"not a time"}}')
      ).toMatch(/createdAt/);
    });
  });

  describe("an API key, through the site's door", () => {
    it("reads what the key holds", async () => {
      const key = await site.key("reads-posts", [["read", POSTS]]);
      expect((await list(key, { collection: POSTS })).meta.total).toBe(2);
      expect(
        await site.run(key, "content.get", {
          collection: POSTS,
          id: ids.spring,
        })
      ).toMatchObject({ status: "done", result: { title: "Spring" } });
    });

    it("is refused what only its owner may read, on both reads, as a name the site doesn't have", async () => {
      const key = await site.key("reads-only-posts", [["read", POSTS]]);
      const asks = (slug: string) =>
        [
          ["content.list", { collection: slug }],
          ["content.get", { collection: slug, id: ids.eds }],
        ] as const;
      for (const [at, [operation, input]] of asks(MANY).entries()) {
        const refused = JSON.stringify(
          refusalOf(await site.run(key, operation, input))
        );
        expect(JSON.parse(refused)).toMatchObject({
          status: "refused",
          exitCode: 2,
          cli: { code: "ACTING_PERSON_NOT_PERMITTED" },
        });
        expect(refused).toContain(`read-${MANY}`);
        const [, missing] = asks("cr-nosuch")[at];
        expect(
          JSON.stringify(
            refusalOf(await site.run(key, operation, missing))
          ).replaceAll("cr-nosuch", MANY)
        ).toBe(refused);
        // The control: its owner reads there.
        expect(
          (await site.run(await site.signedIn("ed"), operation, input)).status
        ).not.toBe("refused");
      }
    });

    it("is refused where it holds no read permission", async () => {
      const key = await site.key("updates-posts", [["update", POSTS]]);
      expect(
        refusalOf(await site.run(key, "content.list", { collection: POSTS }))
      ).toMatchObject({ exitCode: 2 });
    });

    it.each([
      ["whose rule says no", SEALED, [["read", SEALED]]],
      ["closed to super-admins", CLOSED, "all of Ada's"],
    ] as const)(
      "is refused on a collection %s, before anything of it is read",
      async (_which, collection, grants) => {
        const key = await site.key(
          `key-to-${collection}`,
          typeof grants === "string"
            ? grants
            : grants.map(([action, on]) => [action, on])
        );
        for (const [operation, input] of [
          ["content.list", { collection }],
          ["content.get", { collection, id: "an-entry" }],
        ] as const) {
          const recorder = await recordStatements(adapterOf(site.t), dialect);
          let outcome: OperationRunOutcome;
          try {
            outcome = await site.run(key, operation, input);
          } finally {
            recorder.uninstall();
          }
          expect(refusalOf(outcome)).toMatchObject({
            status: "refused",
            exitCode: 2,
            cli: { code: "ACTING_PERSON_NOT_PERMITTED" },
          });
          expect(recorder.statements.join("\n")).not.toContain(
            collection.replaceAll("-", "_")
          );
        }
      }
    );

    it("is given the entries its owner's rule matches, and the total of those", async () => {
      const key = await site.key("reads-own", [["read", OWN]]);
      expect(await list(key, { collection: OWN })).toMatchObject({
        items: [{ title: "Ed's" }],
        meta: { total: 1, next: null },
      });
    });
  });

  describe("pages", () => {
    const vi = () => site.local("vi");

    it("lists 45 entries in pages of 20, each once, newest first", async () => {
      const seen: unknown[] = [];
      let after: string | null | undefined;
      const sizes: number[] = [];
      do {
        const page = await list(vi(), {
          collection: MANY,
          sort: "-title",
          ...(after === undefined ? {} : { after }),
        });
        expect(page.meta).toMatchObject({
          limit: 20,
          total: 45,
          truncated: false,
        });
        sizes.push(page.items.length);
        seen.push(...titles(page));
        after = page.meta.next;
      } while (after !== null);
      expect(sizes).toEqual([20, 20, 5]);
      expect(seen).toEqual(
        Array.from(
          { length: 45 },
          (_, at) => `Entry ${String(45 - at).padStart(2, "0")}`
        )
      );
    });

    it("lists newest first unless an order is given", async () => {
      const { items } = await list(vi(), { collection: MANY, limit: 45 });
      // Made in one order and dated in another, so neither the order they were stored in nor
      // their IDs would list them so.
      expect(items.map(item => item.title)).toEqual(
        Array.from({ length: 45 }, (_, at) => titleOf(datedAt(44 - at)))
      );
      expect(new Set(items.map(item => item.createdAt)).size).toBe(45);
    });

    it("counts what a filter keeps", async () => {
      const found = await list(vi(), {
        collection: MANY,
        where: '{"kind":{"equals":"ninth"}}',
        limit: 2,
      });
      expect(found.items).toHaveLength(2);
      expect(found.meta.total).toBe(5);
    });

    it("follows the pages with all, and goes on from a cursor in its own page size, or the one asked for", async () => {
      const all = await list(vi(), { collection: MANY, all: true });
      expect(all.items).toHaveLength(45);
      expect(all.meta).toMatchObject({ limit: 1_000, next: null });
      const first = await list(vi(), { collection: MANY, limit: 7 });
      const next = await list(vi(), {
        collection: MANY,
        after: first.meta.next,
      });
      expect(next.items).toHaveLength(7);
      const twenty = await list(vi(), { collection: MANY });
      const five = await list(vi(), {
        collection: MANY,
        after: twenty.meta.next,
        limit: 5,
      });
      const whole = titles(all);
      expect(titles(five)).toEqual(whole.slice(20, 25));
      expect(five.meta.limit).toBe(5);
      // Its own cursor goes on right after them, in fives.
      const after = await list(vi(), {
        collection: MANY,
        after: five.meta.next,
      });
      expect(titles(after)).toEqual(whole.slice(25, 30));
      const rest = await list(vi(), {
        collection: MANY,
        after: first.meta.next,
        all: true,
      });
      expect(rest.items).toHaveLength(38);
      expect(rest.meta.next).toBeNull();
    });

    describe("where a read hook drops rows of a page", () => {
      /** The `at`th title of 230, from 1: every third of the first 100 dropped, then 100 in a row. */
      const thinned = (at: number) =>
        `${String(at).padStart(3, "0")} ${
          (at <= 100 && at % 3 === 0) || (at > 100 && at <= 200)
            ? "dropped"
            : "kept"
        }`;
      const left = Array.from({ length: 230 }, (_, at) =>
        thinned(at + 1)
      ).filter(title => title.endsWith("kept"));

      beforeAll(async () => {
        for (let at = 1; at <= 230; at += 1) {
          await made(site, THINNED, { title: thinned(at) });
        }
      }, 180_000);

      it("lists each entry left once, page by page, past a page with none left", async () => {
        const pages: ListOutput[] = [];
        let after: string | null | undefined;
        do {
          pages.push(
            await list(vi(), {
              collection: THINNED,
              sort: "title",
              limit: 100,
              ...(after === undefined ? {} : { after }),
            })
          );
          after = pages.at(-1)?.meta.next;
        } while (after !== null && pages.length < 10);
        // The second page has no entry left, and is not the end.
        expect(pages.map(page => page.items.length)).toEqual([67, 0, 30]);
        expect(pages[1].meta.next).toEqual(expect.any(String));
        expect(pages.flatMap(titles)).toEqual(left);
      });

      it("lists each entry left once with all, to the end", async () => {
        const all = await list(vi(), {
          collection: THINNED,
          sort: "title",
          all: true,
        });
        expect(titles(all)).toEqual(left);
        expect(all.meta.next).toBeNull();
      });

      it("ends a run of all after 1,000 rows, whatever is left of them, with the cursor to go on", async () => {
        // A list without end whose every page a hook empties.
        const { reads, reader } = answering(vi(), read => ({
          items: [],
          meta: { total: 1_000_000, hasNext: read < 50 },
        }));
        const all = await list(reader, { collection: THINNED, all: true });
        expect(reads).toEqual(
          Array.from({ length: 10 }, (_, at) => [at * 100, 100])
        );
        expect(all.items).toEqual([]);
        expect(cursorRead(all.meta.next ?? "")).toMatchObject({ o: 1_000 });
      });
    });

    describe("where a read hook adds entries to a page", () => {
      /** A list without end, each page of which holds `entries` of the rows it was asked for. */
      const endless = (entries: (rows: number) => number) =>
        answering(vi(), (_read, rows) => ({
          items: Array.from({ length: entries(rows) }, (_, at) => ({
            id: String(at),
          })),
          meta: { total: 1_000_000, hasNext: true },
        }));

      it("ends a run of all at 1,000 entries, the last page read again with the rows there is room for", async () => {
        const { reads, reader } = endless(rows => rows + 1);
        const all = await list(reader, { collection: THINNED, all: true });
        expect(all.items).toHaveLength(1_000);
        expect(reads.slice(-2)).toEqual([
          [900, 100],
          [900, 90],
        ]);
        // The next run starts after the rows that were answered, not after 1,000.
        expect(cursorRead(all.meta.next ?? "")).toMatchObject({ o: 990 });
      });

      it("leaves a row to the next run where its entries don't fit", async () => {
        const { reads, reader } = endless(rows => rows * 3);
        const all = await list(reader, { collection: THINNED, all: true });
        expect(all.items).toHaveLength(999);
        expect(reads.at(-1)).toEqual([333, 1]);
        expect(cursorRead(all.meta.next ?? "")).toMatchObject({ o: 333 });
      });

      it("answers one row whole, whatever a hook adds to it, so a run always gets on", async () => {
        const { reader } = endless(rows => rows * 1_500);
        const all = await list(reader, { collection: THINNED, all: true });
        expect(all.items).toHaveLength(1_500);
        expect(cursorRead(all.meta.next ?? "")).toMatchObject({ o: 1 });
      });
    });

    it("refuses a cursor used with another list, and a page over 100", async () => {
      const { meta } = await list(vi(), { collection: MANY, limit: 5 });
      for (const other of [
        { collection: OWN },
        { collection: MANY, where: '{"kind":{"equals":"ninth"}}' },
        { collection: MANY, sort: "title" },
        { collection: MANY, status: "all" },
        { collection: MANY, locale: "de" },
      ]) {
        const refused = refusalOf(
          await site.run(vi(), "content.list", { ...other, after: meta.next })
        );
        expect(refused).toMatchObject({ status: "invalid", exitCode: 1 });
        expect(refused.site.message).toContain("belongs to a list of another");
      }
      for (const input of [
        { after: "not-a-cursor" },
        { limit: 101 },
        { limit: 0 },
        { fields: [] },
      ]) {
        expect(
          await site.run(vi(), "content.list", { collection: MANY, ...input })
        ).toMatchObject({ status: "invalid", exitCode: 1 });
      }
    });

    describe("over 64 KB", () => {
      /** Every page of `collection` by title, each from the cursor of the one before. */
      async function everyPageOf(collection: string): Promise<ListOutput[]> {
        const pages: ListOutput[] = [];
        let after: string | null | undefined;
        do {
          pages.push(
            await list(vi(), {
              collection,
              sort: "title",
              ...(after === undefined ? {} : { after }),
            })
          );
          after = pages.at(-1)?.meta.next;
        } while (after !== null && pages.length < 10);
        expect(after).toBeNull();
        return pages;
      }

      /** 28 KB: two entries fit in a page, and three don't. */
      const words = "é".repeat(14_000);

      beforeAll(async () => {
        for (let at = 1; at <= 5; at += 1) {
          await made(site, LONG, {
            title: `Long ${at}`,
            words,
            // The third passes the size of a page by itself.
            ...(at === 3 ? { rest: "é".repeat(20_000) } : {}),
          });
          await made(site, THINNED_LONG, {
            title: `${at} ${at === 2 ? "dropped" : "kept"}`,
            words,
          });
          await made(site, TURNED, { title: String(at), words });
          await made(site, ADDED, { title: String(at), words });
        }
      }, 60_000);

      it("holds whole entries that fit, and one too large alone, and goes on right after them", async () => {
        const pages = await everyPageOf(LONG);
        expect(pages.map(titles)).toEqual([
          ["Long 1", "Long 2"],
          ["Long 3"],
          ["Long 4", "Long 5"],
        ]);
        expect(pages.map(page => page.meta.truncated)).toEqual([
          true,
          true,
          false,
        ]);
        expect(pages.every(page => page.meta.total === 5)).toBe(true);
        for (const page of [pages[0], pages[2]]) {
          expect(
            Buffer.byteLength(JSON.stringify(page.items))
          ).toBeLessThanOrEqual(PAGE_BYTES + 10);
        }
      });

      it.each([
        ["drops one", THINNED_LONG, ["1 kept", "3 kept", "4 kept", "5 kept"]],
        ["turns each page around", TURNED, ["1", "2", "3", "4", "5"]],
        ["adds one to each page", ADDED, ["1", "2", "3", "4", "5"]],
      ])(
        "gives every entry once where a read hook %s",
        async (_what, collection, every) => {
          const pages = await everyPageOf(collection);
          expect(pages.length).toBeGreaterThan(1);
          expect(
            pages
              .flatMap(titles)
              .filter(title => title !== "Added")
              .sort()
          ).toEqual(every);
          for (const page of pages) {
            expect(
              Buffer.byteLength(JSON.stringify(page.items))
            ).toBeLessThanOrEqual(PAGE_BYTES + 10);
          }
        }
      );

      it("is read again from the same place with fewer rows, and one under it is read once", async () => {
        const readsOf = async (collection: string) => {
          const { calls, reader } = watched(vi());
          const page = await list(reader, { collection, sort: "title" });
          return {
            page,
            reads: calls.map(({ options }) => [options.offset, options.limit]),
          };
        };
        expect((await readsOf(MANY)).reads).toEqual([[0, 20]]);
        const { page, reads } = await readsOf(LONG);
        expect(reads).toEqual([
          [0, 20],
          [0, 2],
        ]);
        // The page size stays the one asked for, for the next page too.
        expect(page.meta.limit).toBe(20);
        expect(cursorRead(page.meta.next ?? "")).toMatchObject({ o: 2, l: 20 });
      });

      it("ends at one row, answered whole, whatever a read hook adds to it", async () => {
        const entry = (title: string) => ({ title, words: "x".repeat(40_000) });
        const { reads, reader } = answering(vi(), () => ({
          items: [entry("The one"), entry("Added"), entry("Added too")],
          meta: { total: 1, hasNext: false },
        }));
        const page = await list(reader, { collection: LONG, limit: 3 });
        expect(reads).toEqual([
          [0, 3],
          [0, 1],
        ]);
        expect(page.items).toHaveLength(3);
        // Nothing is left to go on to, so nothing says there is.
        expect(page.meta).toMatchObject({ next: null, truncated: false });
      });

      it("refuses no field that is on an entry of the page before it was read again", async () => {
        const page = await list(vi(), {
          collection: NOTED,
          sort: "-title",
          fields: ["title", "words", "note"],
        });
        // `note` is on A alone, which the page read again leaves for the next one.
        expect(page.items.map(item => Object.keys(item))).toEqual([
          ["title", "words"],
        ]);
        expect(titles(page)).toEqual(["B"]);
        expect(page.meta.truncated).toBe(true);
      });
    });
  });

  it("gives rich text as Markdown only when asked, wherever it is stored", async () => {
    const vi = site.local("vi");
    const read = (input: Record<string, unknown>) =>
      site.run(vi, "content.get", {
        collection: POSTS,
        id: ids.spring,
        ...input,
      });
    expect((await read({})).result).toMatchObject({
      body: { root: { type: "root" } },
    });
    expect((await read({ richText: "markdown" })).result).toMatchObject({
      title: "Spring",
      body: "## Soup\n\nHot and \\*red\\*.",
      seo: { intro: "## Inside\n\na group" },
      parts: [{ words: "## Row\n\none" }],
    });
    expect(
      await list(vi, {
        collection: POSTS,
        fields: ["body"],
        richText: "markdown",
        limit: 1,
      })
    ).toMatchObject({ items: [{ body: "## Soup\n\nHot and \\*red\\*." }] });
  });

  /**
   * `reader` with a list that answers what `answer` makes of each read, counted from 1, and where
   * each read started and how many rows it asked for.
   */
  function answering(
    reader: Reader,
    answer: (read: number, rows: number) => { items: object[]; meta: object }
  ) {
    const reads: [unknown, unknown][] = [];
    const find = ({ offset, limit }: { offset?: number; limit?: number }) => {
      reads.push([offset, limit]);
      return Promise.resolve(answer(reads.length, limit ?? 0));
    };
    const site = { forAccess: () => ({ nextly: { find } as never }) };
    return { reads, reader: { ...reader, site } };
  }

  /** `reader`, each call made to the site's data for it noted on its way. */
  function watched(reader: Reader) {
    const calls: { call: string; options: Record<string, unknown> }[] = [];
    const forAccess: Reader["site"]["forAccess"] = access => {
      const { nextly } = reader.site.forAccess(access);
      const noted =
        (call: "find" | "findByID" | "findSingle") =>
        (options: Record<string, unknown>) => {
          calls.push({ call, options });
          return (nextly[call] as (given: unknown) => Promise<unknown>).call(
            nextly,
            options
          );
        };
      return {
        nextly: {
          find: noted("find"),
          findByID: noted("findByID"),
          findSingle: noted("findSingle"),
        } as unknown as typeof nextly,
      };
    };
    return { calls, reader: { ...reader, site: { forAccess } } };
  }

  it("says on every call what it asks for, and names nobody", async () => {
    const { calls, reader } = watched(site.local("vi"));
    await site.run(reader, "content.list", { collection: MANY, all: true });
    // The two questions asked beside a list: of a name in a filter, and of a field on no entry.
    await site.run(reader, "content.list", {
      collection: POSTS,
      where:
        '{"createdAt":{"greater_than":"not a time"},"secret":{"equals":"x"}}',
      status: "all",
    });
    await site.run(reader, "content.list", {
      collection: NONE,
      where: '{"stars":{"equals":"not a number"},"nosuch":{"equals":"x"}}',
    });
    await site.run(reader, "content.list", {
      collection: NONE,
      fields: ["secret"],
    });
    await site.run(reader, "content.get", {
      collection: POSTS,
      id: ids.spring,
    });
    await site.run(reader, "content.get", { single: SETTINGS });
    expect(new Set(calls.map(({ call }) => call))).toEqual(
      new Set(["find", "findByID", "findSingle"])
    );
    expect(calls.length).toBeGreaterThanOrEqual(7);
    for (const { call, options } of calls) {
      expect(options, call).toMatchObject({
        depth: 0,
        showHiddenFields: false,
        status:
          options.collection === POSTS && call === "find" ? "all" : "published",
      });
      for (const name of ["user", "actor", "overrideAccess", "trusted"]) {
        expect(options, call).not.toHaveProperty(name);
      }
    }
  });

  it("lists a collection that keeps no times, which has no newest", async () => {
    await made(site, UNDATED, { title: "One" });
    await made(site, UNDATED, { title: "Two" });
    const ada = site.local("ada");
    const first = await list(ada, { collection: UNDATED, limit: 1 });
    const second = await list(ada, {
      collection: UNDATED,
      after: first.meta.next,
    });
    expect([...titles(first), ...titles(second)].sort()).toEqual([
      "One",
      "Two",
    ]);
    // It is asked for in no order, never by a time it doesn't keep.
    const { calls, reader } = watched(ada);
    await list(reader, { collection: UNDATED });
    expect(calls).toHaveLength(1);
    expect(calls[0].options).not.toHaveProperty("sort");
  });

  it("refuses a language the site doesn't have rather than answer in another", async () => {
    const vi = site.local("vi");
    for (const locale of ["fr", "all", "*"]) {
      expect(
        refusalOf(
          await site.run(vi, "content.list", { collection: MANY, locale })
        ).site.message
      ).toContain("not one of this site's: en, de.");
    }
    expect(
      (await list(vi, { collection: MANY, locale: "de" })).meta.total
    ).toBe(45);
  });

  it("writes nothing, no definition and no Single nobody opened", async () => {
    const definitions = async () =>
      JSON.stringify([
        await site.t.adapter.select("dynamic_collections"),
        await site.t.adapter.select("dynamic_singles"),
      ]);
    const before = await definitions();
    expect(before).toContain(UNOPENED);
    const recorder = await recordStatements(adapterOf(site.t), dialect);
    try {
      const vi = site.local("vi");
      await list(vi, { collection: POSTS, status: "all", all: true });
      await site.run(vi, "content.get", {
        collection: POSTS,
        id: ids.spring,
        richText: "markdown",
      });
      await site.run(vi, "content.get", { single: SETTINGS });
      await site.run(vi, "content.get", { single: UNOPENED, status: "all" });
      const { statements } = recorder;
      expect(statements.length).toBeGreaterThan(4);
      expect(statements.filter(each => WRITES.test(each))).toEqual([]);
    } finally {
      recorder.uninstall();
    }
    expect(await definitions()).toBe(before);
    expect(
      await site.t.nextly.findSingle({
        slug: UNOPENED,
        createIfMissing: false,
        status: "all",
      })
    ).toBeNull();
  });
});
