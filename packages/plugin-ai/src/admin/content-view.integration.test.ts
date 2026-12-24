/**
 * The Instructions page's content read, `GET /admin-view/content`, on a
 * started site, on each dialect: a holder of "Manage AI settings" reads the
 * site's collections and their top-level fields by name, and nobody else
 * reads anything: not a person who may use AI, not an Editor, not someone
 * signed out. Through core's own route gate, so the permission the route
 * declares is the one that decides.
 */
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  startInstructionsSite,
  type InstructionsTestSite,
  type Person,
} from "../instructions/__tests__/site";

import type { ContentTypeView } from "./contract";

const SLOW = 180_000;

describe.each(getConfiguredTestDialects())(
  "the AI settings' content read on %s",
  (dialect: TestDialect) => {
    let t: InstructionsTestSite;
    let manager: Person;
    let usesAI: Person;
    let editor: Person;

    beforeAll(async () => {
      t = await startInstructionsSite(dialect);
      manager = await t.holding(["manage-ai-settings"]);
      usesAI = await t.holding(["use-ai", "read-posts"]);
      editor = await t.withPreset("editor");
    }, SLOW);

    afterAll(async () => {
      await t?.destroy();
    });

    it(
      "lists the site's collections and their fields for a holder of Manage AI settings",
      async () => {
        const read = await t.route("GET", "/admin-view/content", manager);
        expect(read.status, read.text).toBe(200);
        const types = read.body["types"] as ContentTypeView[];
        const posts = types.find(type => type.slug === "posts");
        expect(posts).toMatchObject({
          kind: "collection",
          fields: expect.arrayContaining(["title", "body"]) as unknown,
        });
        // Names alone: no entry, no field's settings.
        expect(Object.keys(posts ?? {}).sort()).toEqual([
          "fields",
          "kind",
          "label",
          "slug",
        ]);
        // The package's own collection holds its settings, not content.
        expect(types.some(type => type.slug === "ai-instructions")).toBe(false);
      },
      SLOW
    );

    it(
      "refuses everyone else: a person who may use AI, an Editor, and no one signed in",
      async () => {
        for (const [who, person] of [
          ["uses AI", usesAI],
          ["editor", editor],
        ] as const) {
          const read = await t.route("GET", "/admin-view/content", person);
          expect(read.status, `${who}: ${read.text}`).toBe(403);
          expect(read.body["types"], who).toBeUndefined();
        }
        const signedOut = await t.route("GET", "/admin-view/content", null);
        expect(signedOut.status, signedOut.text).toBe(401);
        expect(signedOut.body["types"]).toBeUndefined();
      },
      SLOW
    );
  }
);
