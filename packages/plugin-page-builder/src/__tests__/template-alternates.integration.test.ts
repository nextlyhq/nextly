/**
 * Named alternate templates against a real instance, on every dialect the
 * run has a database for: a collection's second template is a named
 * alternate of its default; one default per collection held by the database
 * under concurrent writes; an entry's pick and the design the site draws it
 * with; "Make it a template" turning an entry's own design into an
 * alternate the entry then picks; deleting an alternate, its count first and
 * its entries back on the default; a default not deleted while it has
 * alternates; a pick deleted with its entry; and a site whose template and
 * own designs were stored before alternates existed, still drawn as before.
 *
 * @module __tests__/template-alternates.integration.test
 */

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { defineCollection, text } from "nextly/config";
import { afterEach, describe, expect, it } from "vitest";

import { entryDesignKey, TEMPLATES_SLUG } from "../collections/templates";
import { asOverwrite } from "../document-version";
import { pageBuilderContent } from "../page-content";
import { pageBuilder } from "../plugin";
import type { EntryDesignsResponse } from "../templates/entry-designs-contract";
import type { TemplateActionResult } from "../templates/template-actions-contract";
import { TEMPLATE_PICKS_SLUG } from "../templates/template-picks-contract";

import {
  call,
  grant,
  holding,
  person,
  post,
  sessionOf,
} from "./transfer-harness";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";

/** Someone who looks after templates and may edit posts. */
const DESIGNER = [
  "read-templates",
  "create-templates",
  "update-templates",
  ...PAGE_EDITOR_PERMISSIONS,
  "delete-templates",
  "publish-templates",
  "read-posts",
  "update-posts",
];

/** A template document holding one heading, by id. */
function templateDocument(id: string) {
  return {
    formatVersion: 1,
    kind: "template",
    nodes: [
      {
        id,
        type: "core/heading",
        version: 1,
        props: { text: "Jobs", level: 2 },
      },
    ],
  };
}

describe.each(getConfiguredTestDialects())(
  "named alternate templates (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        plugins: [
          pageBuilder({ templates: { addresses: { posts: "/jobs" } } }),
        ],
        collections: [
          defineCollection({
            slug: "posts",
            labels: { singular: "Job", plural: "Jobs" },
            status: true,
            fields: [
              text({ name: "title" }),
              text({ name: "slug", unique: true }),
            ],
          }),
        ],
        seedPublic: true,
      });
      await person(current, "owner");
      return current;
    }

    const act = (cookie: string, action: unknown, dryRun?: boolean) =>
      post(cookie, ["templates", "actions"], {
        action,
        ...(dryRun === undefined ? {} : { dryRun }),
      });

    /** A published entry, its slug made from its title. */
    async function job(t: TestNextly, title: string): Promise<string> {
      const made = await t.nextly.create({
        collection: "posts",
        data: {
          title,
          slug: title.toLowerCase().replaceAll(" ", "-"),
          status: "published",
        },
        overrideAccess: true,
      });
      return String((made as { item: { id: unknown } }).item.id);
    }

    /** A template made through the action, given `heading`, then published. */
    async function template(
      t: TestNextly,
      cookie: string,
      heading: string,
      title?: string
    ): Promise<string> {
      const made = await act(cookie, {
        kind: "create-template",
        collection: "posts",
        start: "blank",
        ...(title === undefined ? {} : { title }),
      });
      expect(made.status).toBe(200);
      const id = (made.body.item as TemplateActionResult).template?.id ?? "";
      await t.nextly.update({
        collection: TEMPLATES_SLUG,
        id,
        data: asOverwrite({
          content: templateDocument(heading),
          status: "published",
        }),
        overrideAccess: true,
      });
      return id;
    }

    /** The design the public's read draws a job with, by id and heading. */
    async function drawnWith(
      t: TestNextly,
      id: string
    ): Promise<{ id?: string; heading?: string }> {
      const content = pageBuilderContent({ nextly: t.nextly as never });
      const found = await content.templates.readFor("posts", id, undefined);
      return {
        id: found?.id,
        heading: (found?.document as { nodes?: { id: string }[] } | null)
          ?.nodes?.[0]?.id,
      };
    }

    async function templateRow(
      t: TestNextly,
      id: string
    ): Promise<Record<string, unknown>> {
      return (await t.nextly.findByID({
        collection: TEMPLATES_SLUG,
        id,
        overrideAccess: true,
        status: "all",
        depth: 0,
      })) as Record<string, unknown>;
    }

    async function picks(t: TestNextly): Promise<Record<string, unknown>[]> {
      const found = await t.nextly.find({
        collection: TEMPLATE_PICKS_SLUG,
        overrideAccess: true,
        depth: 0,
        limit: 50,
      });
      return found.items as Record<string, unknown>[];
    }

    const pick = (cookie: string, entry: string, picked: string | null) =>
      act(cookie, {
        kind: "pick-entry-template",
        collection: "posts",
        entry,
        template: picked,
      });

    it("makes a collection's second template a named alternate, its first the default, and keeps their names apart", async () => {
      const t = await boot();
      const { cookie } = await holding(t, DESIGNER);
      const jobs = await template(t, cookie, "default", "Jobs");
      const featured = await template(t, cookie, "featured", "Jobs · Featured");

      expect(await templateRow(t, jobs)).toMatchObject({ collection: "posts" });
      const alternate = await templateRow(t, featured);
      expect(alternate).toMatchObject({ alternateOf: "posts" });
      expect(alternate.collection ?? null).toBeNull();

      // A name one of the collection's templates has is refused, whatever
      // its case; another is accepted.
      const taken = await act(cookie, {
        kind: "create-template",
        collection: "posts",
        title: "jobs · featured",
      });
      expect(taken.status).toBe(422);
      expect(JSON.stringify(taken.body)).toContain(
        'already has a template named \\"Jobs · Featured\\"'
      );
      expect(
        (
          await act(cookie, {
            kind: "create-template",
            collection: "posts",
            title: "Jobs · Internship",
          })
        ).status
      ).toBe(200);

      // An alternate has no address of its own.
      const addressed = await act(cookie, {
        kind: "create-template",
        collection: "posts",
        title: "Jobs · Remote",
        address: "/remote",
      });
      expect(addressed.status).toBeGreaterThanOrEqual(400);

      // Listed by the read every surface shares: the default, then the
      // alternates by name.
      const listed = await call("GET", cookie, ["templates", "entry-designs"], {
        query: "?collection=posts",
      });
      const meta = (listed.body as unknown as EntryDesignsResponse).meta;
      expect(meta.template?.title).toBe("Jobs");
      expect(meta.alternates.map(each => each.title)).toEqual([
        "Jobs · Featured",
        "Jobs · Internship",
      ]);
    });

    it("refuses to publish a working draft renamed to a name another template was given since", async () => {
      const t = await boot();
      const { cookie } = await holding(t, DESIGNER);
      await template(t, cookie, "default", "Jobs");
      const plain = await template(t, cookie, "plain", "Jobs · Plain");
      // A status-less save of the published alternate is held as its
      // working draft, so the live name is still "Jobs · Plain".
      await t.nextly.update({
        collection: TEMPLATES_SLUG,
        id: plain,
        data: asOverwrite({ title: "Jobs · Featured" }),
        overrideAccess: true,
      });
      expect((await templateRow(t, plain)).title).toBe("Jobs · Plain");
      expect(
        (
          await act(cookie, {
            kind: "create-template",
            collection: "posts",
            title: "Jobs · Featured",
          })
        ).status
      ).toBe(200);

      const message =
        'The collection \\"posts\\" already has a template named \\"Jobs · Featured\\"';
      const asked = await act(
        cookie,
        { kind: "publish-template", id: plain },
        true
      );
      expect(asked.status).toBe(200);
      expect(JSON.stringify(asked.body)).toContain(message);
      const published = await act(cookie, {
        kind: "publish-template",
        id: plain,
      });
      expect(published.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(published.body)).toContain(message);
      expect((await templateRow(t, plain)).title).toBe("Jobs · Plain");
    });

    it("holds one default per collection when two writes race for it", async () => {
      const t = await boot();
      const write = () =>
        t.nextly.create({
          collection: TEMPLATES_SLUG,
          data: { title: "Jobs", collection: "posts" },
          overrideAccess: true,
        });
      const answers = await Promise.allSettled([write(), write()]);
      expect(answers.map(answer => answer.status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      const defaults = await t.nextly.find({
        collection: TEMPLATES_SLUG,
        where: { collection: { equals: "posts" } },
        overrideAccess: true,
        status: "all",
        depth: 0,
        limit: 5,
      });
      expect(defaults.items).toHaveLength(1);
    });

    it("draws a job with the published alternate it picked, its neighbours with the default, and the default once picked back", async () => {
      const t = await boot();
      const { cookie } = await holding(t, DESIGNER);
      const jobs = await template(t, cookie, "default", "Jobs");
      const featured = await template(t, cookie, "featured", "Jobs · Featured");
      const lead = await job(t, "Lead engineer");
      const other = await job(t, "Designer");

      expect((await pick(cookie, lead, featured)).status).toBe(200);
      expect(await drawnWith(t, lead)).toEqual({
        id: featured,
        heading: "featured",
      });
      expect((await drawnWith(t, other)).id).toBe(jobs);

      // Picking again changes the one pick rather than adding a second.
      expect((await pick(cookie, lead, featured)).status).toBe(200);
      expect(await picks(t)).toHaveLength(1);

      // The Pages panel counts the pick once, from one read of the picks:
      // the alternate used by the job that picked it, the default by the
      // other.
      const panel = await call("GET", cookie, ["templates", "panel"], {});
      expect(panel.status).toBe(200);
      const uses = new Map(
        (
          panel.body as unknown as {
            items: Array<{ id: string; use: { entries: number } }>;
          }
        ).items.map(item => [item.id, item.use.entries])
      );
      expect(uses.get(featured)).toBe(1);
      expect(uses.get(jobs)).toBe(1);

      // While the alternate is a draft, the default draws the job.
      await t.nextly.update({
        collection: TEMPLATES_SLUG,
        id: featured,
        data: asOverwrite({ status: "draft" }),
        overrideAccess: true,
      });
      expect((await drawnWith(t, lead)).id).toBe(jobs);
      await t.nextly.update({
        collection: TEMPLATES_SLUG,
        id: featured,
        data: asOverwrite({ status: "published" }),
        overrideAccess: true,
      });

      expect((await pick(cookie, lead, null)).status).toBe(200);
      expect(await picks(t)).toEqual([]);
      expect((await drawnWith(t, lead)).id).toBe(jobs);
    });

    it("lets someone who may edit the job pick its template, and no one else, and only among its collection's alternates", async () => {
      const t = await boot();
      const { cookie } = await holding(t, DESIGNER);
      const jobs = await template(t, cookie, "default", "Jobs");
      const featured = await template(t, cookie, "featured", "Jobs · Featured");
      const lead = await job(t, "Lead engineer");

      const editorId = await person(t, "editor");
      await grant(t, editorId, ["read-posts", "update-posts"]);
      const editor = await sessionOf(t, editorId);
      expect((await pick(editor, lead, featured)).status).toBe(200);

      const readerId = await person(t, "reader");
      await grant(t, readerId, ["read-posts", "read-templates"]);
      const reader = await sessionOf(t, readerId);
      expect((await pick(reader, lead, null)).status).toBe(403);
      expect((await picks(t)).map(row => row.template)).toEqual([featured]);

      // The default by id is no pick: it is picked as none.
      expect((await pick(cookie, lead, jobs)).status).toBe(400);
    });

    it("turns a job's own design into a named alternate the job then picks, drawing what it drew", async () => {
      const t = await boot();
      const { cookie } = await holding(t, DESIGNER);
      const jobs = await template(t, cookie, "default", "Jobs");
      const lead = await job(t, "Lead engineer");
      // An own design as an earlier release stored it, published.
      const made = await t.nextly.create({
        collection: TEMPLATES_SLUG,
        data: {
          title: "Lead engineer",
          entry: entryDesignKey("posts", lead),
          entryCollection: "posts",
          entryId: lead,
          forkedFrom: jobs,
          content: templateDocument("own"),
          status: "published",
        },
        overrideAccess: true,
      });
      const own = String((made as { item: { id: unknown } }).item.id);
      expect(await drawnWith(t, lead)).toEqual({ id: own, heading: "own" });

      const action = {
        kind: "make-entry-design-a-template",
        collection: "posts",
        entry: lead,
        title: "Jobs · Lead",
      };
      const dry = await act(cookie, action, true);
      expect((dry.body.item as TemplateActionResult).refusals).toEqual([]);
      expect(await templateRow(t, own)).toMatchObject({ entryId: lead });

      const answer = await act(cookie, action);
      expect(answer.status).toBe(200);
      const row = await templateRow(t, own);
      expect(row).toMatchObject({
        title: "Jobs · Lead",
        alternateOf: "posts",
        status: "published",
      });
      expect(row.entry ?? null).toBeNull();
      expect(
        (await picks(t)).map(each => [each.entryId, each.template])
      ).toEqual([[lead, own]]);
      // The same row and blocks: the site draws the job as before.
      expect(await drawnWith(t, lead)).toEqual({ id: own, heading: "own" });

      const listed = await call("GET", cookie, ["templates", "entry-designs"], {
        query: `?collection=posts&entry=${lead}`,
      });
      const meta = (listed.body as unknown as EntryDesignsResponse).meta;
      expect(meta.alternates.map(each => each.title)).toEqual(["Jobs · Lead"]);
      expect(meta.picks).toEqual({ [lead]: own });
    });

    it("refuses to make a template of a design with unpublished changes, or under a taken name", async () => {
      const t = await boot();
      const { cookie } = await holding(t, DESIGNER);
      const jobs = await template(t, cookie, "default", "Jobs");
      const lead = await job(t, "Lead engineer");
      const made = await t.nextly.create({
        collection: TEMPLATES_SLUG,
        data: {
          title: "Lead engineer",
          entry: entryDesignKey("posts", lead),
          entryCollection: "posts",
          entryId: lead,
          forkedFrom: jobs,
          content: templateDocument("own"),
          status: "published",
        },
        overrideAccess: true,
      });
      const own = String((made as { item: { id: unknown } }).item.id);
      const taken = await act(cookie, {
        kind: "make-entry-design-a-template",
        collection: "posts",
        entry: lead,
        title: "JOBS",
      });
      expect(taken.status).toBe(422);

      await t.nextly.update({
        collection: TEMPLATES_SLUG,
        id: own,
        data: asOverwrite({ content: templateDocument("unfinished") }),
        draft: true,
        overrideAccess: true,
      });
      const waiting = await act(
        cookie,
        {
          kind: "make-entry-design-a-template",
          collection: "posts",
          entry: lead,
          title: "Jobs · Lead",
        },
        true
      );
      expect((waiting.body.item as TemplateActionResult).refusals).toEqual([
        "This design has unpublished changes. Publish or discard them first, so the template is made from the design the site shows.",
      ]);
      expect(await templateRow(t, own)).toMatchObject({ entryId: lead });
      expect(await picks(t)).toEqual([]);
    });

    it("says how many jobs use an alternate before it is deleted, and draws them with the default after", async () => {
      const t = await boot();
      const { cookie } = await holding(t, DESIGNER);
      const jobs = await template(t, cookie, "default", "Jobs");
      const featured = await template(t, cookie, "featured", "Jobs · Featured");
      const ids = [
        await job(t, "One"),
        await job(t, "Two"),
        await job(t, "Three"),
      ];
      const untouched = await job(t, "Four");
      for (const id of ids) await pick(cookie, id, featured);

      const dry = await act(
        cookie,
        { kind: "delete-template", id: featured },
        true
      );
      expect(dry.body.item as TemplateActionResult).toMatchObject({
        refusals: [],
        uses: 3,
      });
      expect(await picks(t)).toHaveLength(3);

      expect(
        (await act(cookie, { kind: "delete-template", id: featured })).status
      ).toBe(200);
      expect(await picks(t)).toEqual([]);
      for (const id of [...ids, untouched]) {
        expect((await drawnWith(t, id)).id).toBe(jobs);
      }
    });

    it("refuses to delete a default while its collection has an alternate, on every path, and deletes it once alone", async () => {
      const t = await boot();
      const { cookie } = await holding(t, DESIGNER);
      const jobs = await template(t, cookie, "default", "Jobs");
      const featured = await template(t, cookie, "featured", "Jobs · Featured");

      const dry = await act(
        cookie,
        { kind: "delete-template", id: jobs },
        true
      );
      expect((dry.body.item as TemplateActionResult).refusals).toEqual([
        "This is the collection's default template, and the collection has other templates. Delete those first: every entry that picks none is drawn with the default.",
      ]);
      expect(
        (await act(cookie, { kind: "delete-template", id: jobs })).status
      ).toBe(409);
      const direct = await t.nextly
        .delete({ collection: TEMPLATES_SLUG, id: jobs, overrideAccess: true })
        .then(
          () => undefined,
          (error: unknown) => error
        );
      expect(direct).toBeDefined();
      expect(await templateRow(t, jobs)).toMatchObject({ collection: "posts" });

      await act(cookie, { kind: "delete-template", id: featured });
      expect(
        (await act(cookie, { kind: "delete-template", id: jobs })).status
      ).toBe(200);
    });

    it("deletes a job's pick with the job", async () => {
      const t = await boot();
      const { cookie } = await holding(t, DESIGNER);
      await template(t, cookie, "default", "Jobs");
      const featured = await template(t, cookie, "featured", "Jobs · Featured");
      const gone = await job(t, "Gone");
      const kept = await job(t, "Kept");
      await pick(cookie, gone, featured);
      await pick(cookie, kept, featured);

      await t.nextly.delete({
        collection: "posts",
        id: gone,
        overrideAccess: true,
      });

      expect((await picks(t)).map(row => row.entryId)).toEqual([kept]);
    });

    it("draws a site's template and own designs stored before alternates exactly as before, each still editable and removable, the template its default", async () => {
      const t = await boot();
      const { cookie } = await holding(t, DESIGNER);
      // As an earlier release stored them: one template naming its
      // collection, and two own designs naming their entries, no alternate
      // and no pick.
      const stored = async (data: Record<string, unknown>) =>
        String(
          (
            (await t.nextly.create({
              collection: TEMPLATES_SLUG,
              data: { status: "published", ...data },
              overrideAccess: true,
            })) as { item: { id: unknown } }
          ).item.id
        );
      const base = await stored({
        title: "Jobs",
        collection: "posts",
        content: templateDocument("default"),
      });
      const first = await job(t, "First");
      const second = await job(t, "Second");
      const plain = await job(t, "Plain");
      const designs = [];
      for (const [id, heading] of [
        [first, "first"],
        [second, "second"],
      ] as const) {
        designs.push(
          await stored({
            title: heading,
            entry: entryDesignKey("posts", id),
            entryCollection: "posts",
            entryId: id,
            forkedFrom: base,
            content: templateDocument(heading),
          })
        );
      }

      expect(await drawnWith(t, first)).toEqual({
        id: designs[0],
        heading: "first",
      });
      expect(await drawnWith(t, second)).toEqual({
        id: designs[1],
        heading: "second",
      });
      expect((await drawnWith(t, plain)).id).toBe(base);
      const listed = await call("GET", cookie, ["templates", "entry-designs"], {
        query: "?collection=posts",
      });
      const meta = (listed.body as unknown as EntryDesignsResponse).meta;
      expect(meta.template?.id).toBe(base);
      expect(meta.alternates).toEqual([]);

      // Still editable: a new heading published draws.
      await t.nextly.update({
        collection: TEMPLATES_SLUG,
        id: designs[0] ?? "",
        data: asOverwrite({
          content: templateDocument("first-again"),
          status: "published",
        }),
        overrideAccess: true,
      });
      expect((await drawnWith(t, first)).heading).toBe("first-again");
      // Still removable: the job is drawn with the default after.
      expect(
        (
          await act(cookie, {
            kind: "remove-entry-design",
            collection: "posts",
            entry: second,
          })
        ).status
      ).toBe(200);
      expect((await drawnWith(t, second)).id).toBe(base);
    });
  }
);
