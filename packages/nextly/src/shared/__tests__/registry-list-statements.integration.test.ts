/**
 * What reading a whole registry costs and holds, on every configured dialect:
 * an ordinary site's in one statement each, and one whose definitions are very
 * large in full, in the same order, by every list made of it. MySQL sorts rows
 * that carry JSON inside a buffer of 256 KB by default, which one definition
 * can pass by itself, so the sizes here lie on both sides of it.
 *
 * Another ordered list of JSON rows, the approval requests, is read here too:
 * what holds for the registries is the adapter's doing and not theirs.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { recordStatements } from "../../__tests__/helpers/record-statements";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  text,
} from "../../config";
import { ApprovalRequestsRepository } from "../../domains/agent-access/approvals/requests-repository";
import { clearRegistryRowCache } from "../../domains/dynamic-collections/services/collection-row-cache";
import { expireContentAfterGrantsChange } from "../../domains/flush-content-change";
import { getNextlyLogger } from "../../observability/logger";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { registeredContentSnapshot } from "../../services/lib/registered-content-slugs";

const fields = [text({ name: "title" })];
const SLUGS = ["aa-first", "bb-second", "cc-third"];

let t: TestNextly | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await t?.destroy();
  t = undefined;
});

async function site(
  dialect: NonNullable<Parameters<typeof createTestNextly>[0]>["dialect"]
): Promise<TestNextly> {
  t = await createTestNextly({
    dialect,
    collections: SLUGS.map(slug => defineCollection({ slug, fields })),
    singles: SLUGS.map(slug => defineSingle({ slug: `${slug}-one`, fields })),
    fieldGroups: SLUGS.map(slug =>
      defineFieldGroup({ slug: slug.replace("-", "_"), fields })
    ),
  });
  return t;
}

/** A definition of about `kilobytes`, as a field with very many choices makes one. */
const definitionOf = (kilobytes: number) => [
  { name: "title", type: "text" },
  {
    name: "choice",
    type: "select",
    options: Array.from({ length: kilobytes }, (_, at) => ({
      label: `Option ${at} `.padEnd(490, "o"),
      value: `option-${at}`.padEnd(490, "v"),
    })),
  },
];

const REGISTRIES = [
  ["collections", "dynamic_collections", "collectionRegistryService"],
  ["Singles", "dynamic_singles", "singleRegistryService"],
  ["field groups", undefined, "fieldGroupRegistryService"],
] as const;

describe.each(getConfiguredTestDialects())(
  "reading a whole registry (%s)",
  dialect => {
    const list = (handle: TestNextly, service: string) =>
      (
        handle.getService(service as never) as unknown as {
          getAllSlugs(): Promise<string[]>;
        }
      ).getAllSlugs();

    it("lists an ordinary site's registry in one statement", async () => {
      const handle = await site(dialect);
      for (const [name, , service] of REGISTRIES) {
        // What finds the table's name, and the schema's stored version, is asked once and kept.
        await list(handle, service);
        clearRegistryRowCache();
        const recorder = await recordStatements(handle.adapter, dialect);
        try {
          expect(await list(handle, service), name).toHaveLength(3);
        } finally {
          recorder.uninstall();
        }
        const reads = recorder.statements.filter(statement =>
          /\bfrom\s+["`]?dynamic_/i.test(statement)
        );
        expect(reads, name).toHaveLength(1);
      }
    });

    it.each([300, 2048])(
      "lists every definition in its order, one of them %i KB",
      async kilobytes => {
        const handle = await site(dialect);
        const at = new Date(Date.UTC(2026, 0, 1));
        for (const table of ["dynamic_collections", "dynamic_singles"]) {
          // Registered in one second, as a start registers them: the slug decides.
          await handle.adapter.update(table, { created_at: at }, {});
          await handle.adapter.update(
            table,
            { fields: definitionOf(kilobytes) },
            {
              and: [
                {
                  column: "slug",
                  op: "=",
                  value:
                    table === "dynamic_collections"
                      ? SLUGS[1]
                      : `${SLUGS[1]}-one`,
                },
              ],
            }
          );
        }
        clearRegistryRowCache();
        expect(await list(handle, "collectionRegistryService")).toEqual(SLUGS);
        expect(await list(handle, "singleRegistryService")).toEqual(
          SLUGS.map(slug => `${slug}-one`)
        );
        const registry = handle.getService("collectionRegistryService");
        const page = await registry.listCollections({ limit: 2 });
        expect(page.total).toBe(3);
        expect(page.data.map(({ slug }) => slug)).toEqual(SLUGS.slice(0, 2));
        expect(JSON.stringify(page.data[1]?.fields).length).toBeGreaterThan(
          kilobytes * 900
        );
        const snapshot = await registeredContentSnapshot();
        expect(snapshot.degraded).toBe(false);
        expect(snapshot.kinds.size).toBe(6);

        // As a read inside a transaction, which the kept listing never answers.
        const inside = await handle.adapter.transaction(tx =>
          tx.select<{ slug: string }>("dynamic_collections", {
            orderBy: [
              { column: "createdAt", direction: "desc" },
              { column: "slug", direction: "desc" },
            ],
            limit: 2,
            offset: 1,
          })
        );
        expect(inside.map(({ slug }) => slug)).toEqual([SLUGS[1], SLUGS[0]]);

        // What a change of roles does with the cached pages, on such a site.
        const said = vi.spyOn(getNextlyLogger(), "error");
        await expireContentAfterGrantsChange();
        expect(said).not.toHaveBeenCalled();
      },
      60_000
    );

    it("lists requests newest first, one of them very large", async () => {
      const handle = await site(dialect);
      const requests = new ApprovalRequestsRepository(handle.adapter as never);
      const made = [1, 2, 3].map(day => Date.UTC(2026, 0, day));
      for (const [index, createdAt] of made.entries()) {
        await requests.insert({
          id: `request-${index}`,
          personId: "ada",
          callerKind: "cli",
          credentialId: "credential",
          credentialFamilyId: "family",
          agentName: null,
          door: "site",
          machine: null,
          environment: "production",
          items: index === 1 ? definitionOf(300) : [],
          summary: {},
          dedupeKey: `key-${index}`,
          createdAt,
          endsAt: createdAt,
        } as never);
      }
      const rows = await requests.listForFamily("family", 2);
      expect(rows.map(({ id }) => id)).toEqual(["request-2", "request-1"]);
      expect(JSON.stringify(rows[1]?.items).length).toBeGreaterThan(300_000);
    });
  }
);
