/**
 * The owner's instructions on a started site, on each dialect:
 *
 * - kept as content with history: each save of the brand voice, the
 *   protected terms or an instruction is a version of its own, by the
 *   person who saved it, and a save that changes nothing adds no version
 *   and no activity-log row;
 * - read in full by holders of "Manage AI settings"; holders of "Use AI"
 *   read the brand voice and the instructions of collections they may
 *   read, never the terms or a field's instruction; changed only by holders of "Manage AI settings": a person who
 *   may use AI, an Editor,
 *   and a person holding every one of the collection's own permissions
 *   change nothing through the plugin's routes or core's REST API;
 * - 2,000 characters taken and 2,001 refused with a plain message, nothing
 *   stored, through the route and through the collection itself;
 * - and sent: a run's request to the model carries the brand voice, only
 *   the protected terms the post uses, and the post's and its fields'
 *   instructions, in the instruction part.
 *
 * People hold exactly what each case grants, so a gate that decided by a
 * role's name, or let one permission stand in for another, can't pass.
 */
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AI_INSTRUCTIONS_SLUG } from "./collection";
import { BRAND_VOICE_HEADING, PROTECTED_TERMS_HEADING } from "./parts";
import {
  startInstructionsSite,
  type InstructionsTestSite,
  type Person,
} from "./__tests__/site";

const SLOW = 180_000;
const COLLECTION_PERMISSIONS = ["create", "read", "update", "delete"].map(
  action => `${action}-${AI_INSTRUCTIONS_SLUG}`
);

/** One version of a part, as the history lists it and as it is read. */
interface Version {
  version: number;
  savedBy: unknown;
  text: unknown;
  terms: unknown;
}

/**
 * The history of one part, newest first: each version the history route
 * lists, read with what it held through the version route.
 */
async function history(
  t: InstructionsTestSite,
  query: string,
  person: Person
): Promise<Version[]> {
  const listed = await t.route("GET", `/instructions/history?${query}`, person);
  expect(listed.status, listed.text).toBe(200);
  const versions: Version[] = [];
  for (const entry of listed.body["items"] as Version[]) {
    const read = await t.route(
      "GET",
      `/instructions/version?${query}&version=${String(entry.version)}`,
      person
    );
    expect(read.status, read.text).toBe(200);
    // The list and the read agree on who saved it.
    expect(read.body["savedBy"]).toBe(entry.savedBy);
    versions.push(read.body as unknown as Version);
  }
  return versions;
}

/** Every stored row, read as trusted server code. */
async function rows(t: InstructionsTestSite) {
  const found = await t.site.nextly.find({
    collection: AI_INSTRUCTIONS_SLUG,
    overrideAccess: true,
    limit: 100,
    depth: 0,
  });
  return found.items as unknown as Record<string, unknown>[];
}

describe.each(getConfiguredTestDialects())(
  "the owner's AI instructions on %s",
  (dialect: TestDialect) => {
    let t: InstructionsTestSite;
    let manager: Person;
    let usesAI: Person;
    let editor: Person;
    let everyCollectionPermission: Person;
    let neither: Person;

    beforeAll(async () => {
      t = await startInstructionsSite(dialect);
      manager = await t.holding(["manage-ai-settings"]);
      usesAI = await t.holding(["use-ai"]);
      editor = await t.withPreset("editor");
      everyCollectionPermission = await t.holding([
        "use-ai",
        ...COLLECTION_PERMISSIONS,
      ]);
      neither = await t.holding(["read-posts"]);
    }, SLOW);

    afterAll(async () => {
      await t?.destroy();
    });

    it(
      "keeps each save as a version of its own part, by the person who saved it, and adds none for a save that changes nothing",
      async () => {
        for (const text of ["First voice.", "Second voice.", "Third voice."]) {
          const saved = await t.route(
            "PUT",
            "/instructions/brand-voice",
            manager,
            { text }
          );
          expect(saved.status, saved.text).toBe(200);
        }
        // The same text again changes nothing, and is no version.
        expect(
          (
            await t.route("PUT", "/instructions/brand-voice", manager, {
              text: "Third voice.",
            })
          ).status
        ).toBe(200);
        for (const terms of [
          ["Harbor Roast"],
          ["Harbor Roast", "Autumn Loop"],
        ]) {
          expect(
            (
              await t.route("PUT", "/instructions/protected-terms", manager, {
                terms,
              })
            ).status
          ).toBe(200);
        }
        for (const [field, text] of [
          ["title", "Titles stay under 60 characters."],
          ["body", "Bodies use short paragraphs."],
        ] as const) {
          const saved = await t.route("PUT", "/instructions/item", manager, {
            collection: "posts",
            field,
            text,
          });
          expect(saved.status, saved.text).toBe(200);
        }
        // The owner saves the collection's own instruction.
        expect(
          (
            await t.route("PUT", "/instructions/item", t.owner, {
              collection: "posts",
              text: "Posts are read on phones.",
            })
          ).status
        ).toBe(200);

        const voice = await history(t, "part=brand-voice", manager);
        expect(voice.map(v => v.text)).toEqual([
          "Third voice.",
          "Second voice.",
          "First voice.",
        ]);
        expect(new Set(voice.map(v => v.savedBy))).toEqual(
          new Set([manager.id])
        );
        expect(
          (await history(t, "part=protected-terms", manager)).map(v => v.terms)
        ).toEqual([["Harbor Roast", "Autumn Loop"], ["Harbor Roast"]]);
        const title = await history(
          t,
          "part=instruction&collection=posts&field=title",
          manager
        );
        expect(title.map(v => [v.text, v.savedBy])).toEqual([
          ["Titles stay under 60 characters.", manager.id],
        ]);
        const whole = await history(
          t,
          "part=instruction&collection=posts",
          manager
        );
        expect(whole.map(v => [v.text, v.savedBy])).toEqual([
          ["Posts are read on phones.", t.owner.id],
        ]);

        // One activity-log row per change that changed something: three for
        // the brand voice, none for the save that changed nothing, and never
        // the text itself.
        const logged = (
          await t.site.adapter.executeQuery<{
            kind: string;
            metadata: unknown;
          }>("SELECT * FROM audit_log")
        ).filter(row => row.kind === "nextlyhq-plugin-ai.instructions-changed");
        const changes = logged.map(
          row =>
            (typeof row.metadata === "string"
              ? JSON.parse(row.metadata)
              : row.metadata) as Record<string, unknown>
        );
        expect(
          changes.filter(change => change["part"] === "brand-voice")
        ).toEqual(
          Array.from({ length: 3 }, () => ({
            part: "brand-voice",
            change: "saved",
            via: "settings",
          }))
        );
        expect(
          changes.filter(change => change["part"] === "instruction")
        ).toHaveLength(3);
        expect(JSON.stringify(logged)).not.toContain("voice.");
        expect(JSON.stringify(logged)).not.toContain("Harbor Roast");

        // One row per part: one brand voice, one list, one per target.
        expect((await rows(t)).map(row => row["partKey"]).sort()).toEqual([
          "brand-voice",
          "instruction:posts:",
          "instruction:posts:body",
          "instruction:posts:title",
          "protected-terms",
        ]);
      },
      SLOW
    );

    it(
      "shows a holder of Manage AI settings every part, a holder of Use AI the brand voice and the instructions of collections they may read, and refuses everyone else",
      async () => {
        // An instruction for pages, which only some readers may read.
        expect(
          (
            await t.route("PUT", "/instructions/item", manager, {
              collection: "pages",
              text: "Pages speak to first-time visitors.",
            })
          ).status
        ).toBe(200);
        const limits = {
          maxLength: 2000,
          termMaxLength: 100,
          termsMaxLength: 2000,
        };
        const posts = [
          {
            collection: "posts",
            field: null,
            text: "Posts are read on phones.",
          },
          {
            collection: "posts",
            field: "body",
            text: "Bodies use short paragraphs.",
          },
          {
            collection: "posts",
            field: "title",
            text: "Titles stay under 60 characters.",
          },
        ];
        const pages = [
          {
            collection: "pages",
            field: null,
            text: "Pages speak to first-time visitors.",
          },
        ];

        // Every part, to the manager.
        const all = await t.route("GET", "/instructions", manager);
        expect(all.status, all.text).toBe(200);
        expect(all.body).toEqual({
          access: "all",
          brandVoice: "Third voice.",
          protectedTerms: ["Harbor Roast", "Autumn Loop"],
          instructions: [...pages, ...posts],
          limits,
        });

        // To a holder of Use AI who may read posts: the brand voice and the
        // posts' own instruction. No terms, no field's instruction (a field's
        // read rules decide entry by entry), nothing of pages.
        const readsPosts = await t.holding(["use-ai", "read-posts"]);
        const some = await t.route("GET", "/instructions", readsPosts);
        expect(some.status, some.text).toBe(200);
        expect(some.body).toEqual({
          access: "readable",
          brandVoice: "Third voice.",
          instructions: [posts[0]],
          limits,
        });
        for (const kept of [
          "Harbor Roast",
          "Autumn Loop",
          "first-time",
          "short paragraphs",
          "under 60",
        ]) {
          expect(some.text).not.toContain(kept);
        }
        // To one who may read neither collection (Use AI alone, or an
        // Editor, whom they aren't opened to): the brand voice alone.
        for (const reader of [usesAI, editor]) {
          const none = await t.route("GET", "/instructions", reader);
          expect(none.status, none.text).toBe(200);
          expect(none.body).toEqual({
            access: "readable",
            brandVoice: "Third voice.",
            instructions: [],
            limits,
          });
        }

        // The history follows the same rule, part by part.
        const history = (query: string, person: Person) =>
          t.route("GET", `/instructions/history?${query}`, person);
        const version = (query: string, person: Person) =>
          t.route("GET", `/instructions/version?${query}&version=1`, person);
        for (const query of [
          "part=brand-voice",
          "part=instruction&collection=posts",
        ]) {
          expect((await history(query, readsPosts)).status, query).toBe(200);
          expect((await version(query, readsPosts)).status, query).toBe(200);
        }
        for (const query of [
          "part=instruction&collection=pages",
          "part=instruction&collection=posts&field=title",
          "part=protected-terms",
        ]) {
          const listed = await history(query, readsPosts);
          const one = await version(query, readsPosts);
          expect(listed.status, query).toBe(403);
          expect(one.status, query).toBe(403);
          expect(listed.text + one.text).not.toMatch(
            /Harbor|under 60|first-time/
          );
        }
        expect((await history("part=brand-voice", manager)).status).toBe(200);

        // Neither permission: refused everything.
        const refused = await t.route("GET", "/instructions", neither);
        expect(refused.status).toBe(403);
        expect(refused.text).not.toContain("Third voice.");
        for (const path of [
          "/instructions/history?part=brand-voice",
          "/instructions/version?part=brand-voice&version=1",
        ]) {
          const answer = await t.route("GET", path, neither);
          expect(answer.status, path).toBe(403);
          expect(answer.text).not.toContain("voice.");
        }
        expect((await t.route("GET", "/instructions", null)).status).toBe(401);
      },
      SLOW
    );

    it(
      "refuses every change to a person without Manage AI settings, through the plugin's routes and core's REST API, and stores nothing",
      async () => {
        const before = await rows(t);
        const brandVoiceId = String(
          before.find(row => row["partKey"] === "brand-voice")?.["id"]
        );
        for (const person of [usesAI, editor, everyCollectionPermission]) {
          const changes: [string, string, unknown][] = [
            ["PUT", "/instructions/brand-voice", { text: "Hijacked." }],
            ["PUT", "/instructions/protected-terms", { terms: ["Hijacked"] }],
            [
              "PUT",
              "/instructions/item",
              { collection: "posts", field: "title", text: "Hijacked." },
            ],
            [
              "DELETE",
              "/instructions/item?collection=posts&field=title",
              undefined,
            ],
          ];
          for (const [method, path, body] of changes) {
            const answer = await t.route(
              method as "PUT" | "DELETE",
              path,
              person,
              body
            );
            expect(answer.status, `${method} ${path}: ${answer.text}`).toBe(
              403
            );
          }
          const generic: [string, string, unknown][] = [
            [
              "POST",
              `collections/${AI_INSTRUCTIONS_SLUG}/entries`,
              { partKey: "instruction:posts:", kind: "instruction", text: "x" },
            ],
            [
              "PATCH",
              `collections/${AI_INSTRUCTIONS_SLUG}/entries/${brandVoiceId}`,
              { text: "Hijacked.", _overwrite: true },
            ],
            [
              "DELETE",
              `collections/${AI_INSTRUCTIONS_SLUG}/entries/${brandVoiceId}`,
              undefined,
            ],
          ];
          for (const [method, path, body] of generic) {
            const answer = await t.api(
              method as "POST" | "PATCH" | "DELETE",
              path,
              person,
              body
            );
            // Refused: 403, or 404 where the collection's read rule hides
            // the entry before its write is judged.
            expect(
              [403, 404],
              `${method} ${path}: ${answer.status} ${answer.text}`
            ).toContain(answer.status);
          }
          // Nor does core's REST API hand the rows to anyone but the routes.
          const listed = await t.api(
            "GET",
            `collections/${AI_INSTRUCTIONS_SLUG}/entries`,
            person
          );
          expect(listed.text).not.toContain("Third voice.");
        }
        expect(await rows(t)).toEqual(before);
        expect((await history(t, "part=brand-voice", manager)).length).toBe(3);
      },
      SLOW
    );

    it(
      "takes 2,000 characters and refuses 2,001 with a plain message, through the route and through the collection, storing nothing",
      async () => {
        const full = "a".repeat(2_000);
        expect(
          (
            await t.route("PUT", "/instructions/item", manager, {
              collection: "posts",
              field: "title",
              text: full,
            })
          ).status
        ).toBe(200);
        const before = await rows(t);
        const versions = (await history(t, "part=brand-voice", manager)).length;

        const refused = await t.route(
          "PUT",
          "/instructions/brand-voice",
          manager,
          { text: "a".repeat(2_001) }
        );
        expect(refused.status).toBe(400);
        expect(refused.body).toMatchObject({
          error: {
            message:
              "Brand voice can be at most 2,000 characters. Shorten it by 1.",
          },
        });
        const item = await t.route("PUT", "/instructions/item", manager, {
          collection: "posts",
          field: "body",
          text: "b".repeat(2_001),
        });
        expect(item.status).toBe(400);
        expect(item.text).toContain(
          "An instruction can be at most 2,000 characters. Shorten it by 1."
        );

        // The collection holds a write that comes another way to the same
        // limit: in the brand voice's words where the write names its kind,
        // and as the text where it changes the text alone.
        const id = String(
          before.find(row => row["partKey"] === "brand-voice")?.["id"]
        );
        const direct = (data: Record<string, unknown>) =>
          t.site.nextly
            .update({
              collection: AI_INSTRUCTIONS_SLUG,
              id,
              data: { ...data, text: "c".repeat(2_001), _overwrite: true },
              overrideAccess: true,
            })
            .then(
              () => "stored",
              (error: unknown) => JSON.stringify(error)
            );
        expect(await direct({ kind: "brand-voice" })).toContain(
          "Brand voice can be at most 2,000 characters. Shorten it by 1."
        );
        expect(await direct({})).toContain(
          "The text can be at most 2,000 characters. Shorten it by 1."
        );

        expect(await rows(t)).toEqual(before);
        expect((await history(t, "part=brand-voice", manager)).length).toBe(
          versions
        );
      },
      SLOW
    );

    it(
      "keeps an instruction named for a field in another case under the field's own spelling, where its runs find it",
      async () => {
        const saved = await t.route("PUT", "/instructions/item", manager, {
          collection: "posts",
          field: "BODY",
          text: "Bodies open with the news.",
        });
        expect(saved.status, saved.text).toBe(200);
        expect(saved.body["item"]).toMatchObject({ field: "body" });

        // One instruction for the field, under its declared spelling.
        const keys = (await rows(t)).map(row => row["partKey"]);
        expect(keys).toContain("instruction:posts:body");
        expect(keys).not.toContain("instruction:posts:BODY");

        // And a run on the post sends it.
        const sentBefore = t.models.requests.length;
        expect(await t.run()).toBeNull();
        const messages = t.models.requests.slice(sentBefore)[0]?.body
          .messages as { role: string; content: string }[];
        expect(
          messages.find(m => m.role === "system")?.content ?? ""
        ).toContain("Bodies open with the news.");

        // The field's earlier text comes back for the run below.
        expect(
          (
            await t.route("PUT", "/instructions/item", manager, {
              collection: "posts",
              field: "body",
              text: "Bodies use short paragraphs.",
            })
          ).status
        ).toBe(200);
      },
      SLOW
    );

    it(
      "finds a field's instruction by any spelling of the field to read its history or remove it, and removes one whose field the site no longer has",
      async () => {
        const runSends = async (text: string) => {
          const sentBefore = t.models.requests.length;
          expect(await t.run()).toBeNull();
          const messages = t.models.requests.slice(sentBefore)[0]?.body
            .messages as { role: string; content: string }[];
          return (
            messages.find(m => m.role === "system")?.content ?? ""
          ).includes(text);
        };
        const save = (field: string, text: string) =>
          t.route("PUT", "/instructions/item", manager, {
            collection: "posts",
            field,
            text,
          });

        for (const removedAs of ["BODY", "body"]) {
          expect((await save("BODY", "A rule to remove.")).status).toBe(200);
          expect(await runSends("A rule to remove.")).toBe(true);

          // Its history and a version, read by the other spelling too.
          for (const field of ["BODY", "body"]) {
            const query = `part=instruction&collection=posts&field=${field}`;
            const listed = await t.route(
              "GET",
              `/instructions/history?${query}`,
              manager
            );
            expect(listed.status, listed.text).toBe(200);
            expect((listed.body["items"] as unknown[]).length).toBeGreaterThan(
              0
            );
            const one = await t.route(
              "GET",
              `/instructions/version?${query}&version=1`,
              manager
            );
            expect(one.status, one.text).toBe(200);
          }

          const removed = await t.route(
            "DELETE",
            `/instructions/item?collection=posts&field=${removedAs}`,
            manager
          );
          expect(removed.status, removed.text).toBe(200);
          expect(removed.body["item"]).toMatchObject({
            field: "body",
            removed: true,
          });
          expect((await rows(t)).map(row => row["partKey"])).not.toContain(
            "instruction:posts:body"
          );
          expect(await runSends("A rule to remove.")).toBe(false);
        }

        // An instruction kept for a field the posts no longer have, as an
        // earlier definition left it: its history reads, and it can be
        // removed, by the name it was kept under.
        await t.site.nextly.create({
          collection: AI_INSTRUCTIONS_SLUG,
          data: {
            partKey: "instruction:posts:retired",
            kind: "instruction",
            contentType: "posts",
            field: "retired",
            text: "A rule for a field since removed.",
          },
          overrideAccess: true,
        });
        expect(
          (
            await t.route(
              "GET",
              "/instructions/history?part=instruction&collection=posts&field=retired",
              manager
            )
          ).status
        ).toBe(200);
        const retired = await t.route(
          "DELETE",
          "/instructions/item?collection=posts&field=retired",
          manager
        );
        expect(retired.body["item"]).toMatchObject({
          field: "retired",
          removed: true,
        });
        expect((await rows(t)).map(row => row["partKey"])).not.toContain(
          "instruction:posts:retired"
        );
        // An instruction kept under a field's earlier spelling (the pages'
        // field once declared "Summary", now "summary"): read and removed by
        // the name it was kept under, not turned into the new spelling.
        await t.site.nextly.create({
          collection: AI_INSTRUCTIONS_SLUG,
          data: {
            partKey: "instruction:pages:Summary",
            kind: "instruction",
            contentType: "pages",
            field: "Summary",
            text: "A rule kept under an earlier spelling.",
          },
          overrideAccess: true,
        });
        const earlier = await t.route(
          "GET",
          "/instructions/history?part=instruction&collection=pages&field=Summary",
          manager
        );
        expect(earlier.status, earlier.text).toBe(200);
        expect((earlier.body["items"] as unknown[]).length).toBeGreaterThan(0);
        const respelled = await t.route(
          "DELETE",
          "/instructions/item?collection=pages&field=Summary",
          manager
        );
        expect(respelled.body["item"]).toMatchObject({
          field: "Summary",
          removed: true,
        });
        expect((await rows(t)).map(row => row["partKey"])).not.toContain(
          "instruction:pages:Summary"
        );

        // Saving one for a field the site doesn't have is still refused.
        expect((await save("retired", "x")).status).toBe(400);

        // The body's text comes back for the run below.
        expect(
          (await save("body", "Bodies use short paragraphs.")).status
        ).toBe(200);
      },
      SLOW
    );

    it(
      "sends a run's model the brand voice, only the protected terms the post uses, and the post's and its fields' instructions, in the instruction part",
      async () => {
        expect(
          (
            await t.route("PUT", "/instructions/item", manager, {
              collection: "posts",
              field: "title",
              text: "Titles stay under 60 characters.",
            })
          ).status
        ).toBe(200);
        const sentBefore = t.models.requests.length;
        expect(await t.run()).toBeNull();

        const sent = t.models.requests.slice(sentBefore);
        expect(sent).toHaveLength(1);
        const messages = sent[0]?.body.messages as {
          role: string;
          content: string;
        }[];
        const system = messages.find(m => m.role === "system")?.content ?? "";
        const user = messages.find(m => m.role === "user")?.content ?? "";
        expect(system).toContain(`${BRAND_VOICE_HEADING}\nThird voice.`);
        // "Harbor Roast" is in the post's title; "Autumn Loop" in nothing.
        expect(system).toContain(
          `${PROTECTED_TERMS_HEADING}\n["Harbor Roast"]`
        );
        expect(system).not.toContain("Autumn Loop");
        expect(system).toContain("Posts are read on phones.");
        expect(system).toContain("Titles stay under 60 characters.");
        expect(system).toContain("Bodies use short paragraphs.");
        // The owner's text is never in the data part, nor the post in the
        // instruction part.
        expect(user).not.toContain("Third voice.");
        expect(user).toContain("Our harbor roast is back");
        expect(system).not.toContain("Our harbor roast is back");
      },
      SLOW
    );
  }
);
