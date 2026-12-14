/**
 * A live template's address changed in its working draft: the publish's dry
 * run answers the address the publish then stores, the working draft's, so
 * the question asked before a publish says what the publish does.
 *
 * @module __tests__/template-publish-dry-run-address.integration.test
 */
// Set before the harness boots: the routes verify the session with it.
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

import { TEMPLATES_SLUG } from "../collections/templates";
import { pageBuilder } from "../plugin";
import type { TemplateActionResult } from "../templates/template-actions-contract";
import { TEMPLATE_ADDRESS_FIELD } from "../templates/template-preview-contract";
import { MANAGE_TEMPLATE_ROUTING_PERMISSION } from "../templates/template-routing";

import { created, holding, person, post } from "./transfer-harness";

/**
 * May read and publish templates, set where they serve their collection,
 * and read the stories they draw.
 */
const PUBLISHER = [
  "read-templates",
  "publish-templates",
  MANAGE_TEMPLATE_ROUTING_PERMISSION,
  "read-stories",
];

describe.each(getConfiguredTestDialects())(
  "a template publish's dry run, with the address changed in its draft (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    it("answers the address the publish then stores", async () => {
      current = await createTestNextly({
        dialect,
        // No address in code: the template's own stored Address serves the
        // collection.
        plugins: [pageBuilder()],
        collections: [
          defineCollection({
            slug: "stories",
            labels: { singular: "Story", plural: "Stories" },
            status: true,
            fields: [
              text({ name: "title" }),
              text({ name: "slug", unique: true }),
            ],
          }),
        ],
        seedPublic: true,
      });
      const t = current;
      await person(t, "owner");
      await t.nextly.create({
        collection: "stories",
        data: { title: "First", slug: "first", status: "published" },
        overrideAccess: true,
      });
      // A live template with no address yet.
      const id = await created(t, TEMPLATES_SLUG, {
        title: "Story template",
        collection: "stories",
        content: { formatVersion: 1, kind: "template", nodes: [] },
        status: "published",
      });
      // The address set in its working draft, as the template's form saves
      // a change to a live template.
      await t.nextly.update({
        collection: TEMPLATES_SLUG,
        id,
        data: { [TEMPLATE_ADDRESS_FIELD]: "/stories", _overwrite: true },
        draft: true,
        overrideAccess: true,
      } as never);
      const publisher = await holding(t, PUBLISHER);
      const act = (dryRun: boolean) =>
        post(publisher.cookie, ["templates", "actions"], {
          action: { kind: "publish-template", id },
          dryRun,
        });

      const asked = await act(true);
      expect(asked.status).toBe(200);
      const reach = (asked.body.item as TemplateActionResult).publishing;

      const published = await act(false);
      expect(published.status, JSON.stringify(published.body)).toBe(200);
      const stored = (await t.nextly.findByID({
        collection: TEMPLATES_SLUG,
        id,
        overrideAccess: true,
        depth: 0,
      })) as Record<string, unknown>;

      // The control: the publish took the draft's address.
      expect(stored[TEMPLATE_ADDRESS_FIELD]).toBe("/stories");
      // And the dry run said so before it.
      expect(reach).toMatchObject({
        storedAddress: "/stories",
        address: "/stories",
      });
    }, 120_000);
  }
);
