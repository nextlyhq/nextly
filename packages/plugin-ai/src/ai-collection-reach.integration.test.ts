/**
 * What a site's own collection slugged `ai` does to "Use AI", whose resource
 * is `ai` too. Core reads a plugin permission on a collection's resource as
 * reaching only the built-in roles that collection is opened to, so:
 *
 * - opened to Admin alone, the collection leaves Editor and Author without
 *   "Use AI", which they get on a site without it;
 * - the built-in roles are set again at every start, so "Use AI" given to
 *   Editor by hand is gone at the next one;
 * - a Single slugged `ai` changes nothing.
 *
 * SQLite only: two starts on one file, and the rule is core's, which core
 * tests on every dialect. The docs' "Who may use AI" says the same.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSqliteAdapter } from "@nextlyhq/adapter-sqlite";
import {
  createTestNextly,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { describe, expect, it, vi } from "vitest";

import { ai } from "./index";

const trusted = { overrideAccess: true } as const;
const SLOW = 180_000;

const withAI = () =>
  ai({
    providers: [
      {
        kind: "openai-compatible",
        id: "stub",
        baseURL: "http://localhost:9/v1",
      },
    ],
  });

/** Which of the preset roles hold "Use AI", read from the stored grants. */
async function useAIHolders(site: TestNextly): Promise<string[]> {
  const roles = await site.nextly.roles.find({ ...trusted, limit: 100 });
  const holders: string[] = [];
  for (const preset of ["admin", "editor", "author", "viewer"]) {
    const role = roles.items.find(r => r.slug === preset);
    if (role === undefined) continue;
    const granted = await site.nextly.roles.getPermissions({
      ...trusted,
      id: role.id,
    });
    if (granted.some(permission => permission.slug === "use-ai")) {
      holders.push(preset);
    }
  }
  return holders;
}

const AI_COLLECTION = {
  slug: "ai",
  fields: [{ name: "title", type: "text" as const }],
  grants: { presets: ["admin"] as const },
};

describe("a site's own content slugged ai, and Use AI (sqlite)", () => {
  it(
    "keeps Use AI to the roles a collection slugged ai is opened to, and takes back a grant made by hand at the next start",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "nextly-ai-collection-"));
      const url = `file:${join(dir, "site.db")}`;
      vi.stubEnv("DB_DIALECT", "sqlite");
      vi.stubEnv("DATABASE_URL", url);
      const start = async () => {
        const adapter = createSqliteAdapter({ url });
        await adapter.connect();
        return createTestNextly({
          adapter,
          collections: [AI_COLLECTION],
          plugins: [withAI()],
          seedPublic: true,
        });
      };
      try {
        const first = await start();
        try {
          expect(await useAIHolders(first)).toEqual(["admin"]);
          const editor = await new ServiceContainer(
            first.adapter
          ).roles.findRoleIdBySlug("editor");
          if (!editor) throw new Error("no editor role");
          await new ServiceContainer(
            first.adapter
          ).rolePermissions.addPermissionToRole(String(editor.id), {
            action: "use",
            resource: "ai",
          });
          // The fixture is what it claims: Editor holds it now.
          expect(await useAIHolders(first)).toEqual(["admin", "editor"]);
        } finally {
          await first.destroy();
        }

        const next = await start();
        try {
          expect(await useAIHolders(next)).toEqual(["admin"]);
        } finally {
          await next.destroy();
        }
      } finally {
        vi.unstubAllEnvs();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    SLOW
  );

  it(
    "leaves Use AI to Admin, Editor and Author beside a Single slugged ai",
    async () => {
      const site = await createTestNextly({
        singles: [{ slug: "ai", fields: [{ name: "title", type: "text" }] }],
        plugins: [withAI()],
        seedPublic: true,
      });
      try {
        expect(await useAIHolders(site)).toEqual(["admin", "editor", "author"]);
      } finally {
        await site.destroy();
      }
    },
    SLOW
  );
});
