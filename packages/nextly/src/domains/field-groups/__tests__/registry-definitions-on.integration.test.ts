/**
 * `getAllDefinitionsOn` answers every stored field group's slug, table and
 * fields, read on the executor it is given: the same groups and tables
 * `getAllTableNames` reads from the registry it resolves, with each group's
 * fields deserialized, on the pool and inside a write's transaction alike.
 *
 * @module domains/field-groups/__tests__/registry-definitions-on.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  relationship,
  text,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { FieldGroupRegistryService } from "../services/field-group-registry-service";

const SEO = "regdefs_seo";
const LINKS = "regdefs_links";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    fieldGroups: [
      defineFieldGroup({
        slug: SEO,
        fields: [text({ name: "metaTitle" })],
      }),
      defineFieldGroup({
        slug: LINKS,
        fields: [
          relationship({ name: "relatedPage", relationTo: "regdefs_pages" }),
        ],
      }),
    ],
    collections: [
      defineCollection({
        slug: "regdefs_pages",
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "seo", component: SEO }),
          fieldGroup({ name: "links", component: LINKS }),
        ],
      }),
    ],
  });
  return current;
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  it("answers every field group's slug, table and fields, on the pool and in a transaction", async () => {
    const t = await boot(dialect);
    const registry = t.getService(
      "fieldGroupRegistryService" as never
    ) as FieldGroupRegistryService;
    const tables = await registry.getAllTableNames(t.adapter.getDrizzle());

    const onPool = await registry.getAllDefinitionsOn(t.adapter.getDrizzle());
    const inTransaction = await t.adapter.transaction(tx =>
      registry.getAllDefinitionsOn(tx.getDrizzle())
    );

    for (const definitions of [onPool, inTransaction]) {
      // The registry it resolves, as the table names are read from.
      expect(definitions.map(group => group.tableName).sort()).toEqual(
        [...tables].sort()
      );
      const bySlug = new Map(definitions.map(group => [group.slug, group]));
      // Every group, its fields parsed whatever the dialect stored them as.
      expect(
        (bySlug.get(SEO)?.fields as { name: string }[]).map(f => f.name)
      ).toEqual(["metaTitle"]);
      expect(bySlug.get(LINKS)?.fields).toEqual([
        expect.objectContaining({
          name: "relatedPage",
          type: "relationship",
        }),
      ]);
    }
  });
});
