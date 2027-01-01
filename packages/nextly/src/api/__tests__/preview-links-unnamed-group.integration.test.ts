/**
 * A localized Single whose only translatable field sits inside a group with no name needs a
 * locale on its preview link, exactly as a localized Single with a top-level translatable field
 * does.
 *
 * A group with no name is layout only: its fields are stored on the row as if they were the
 * Single's own. The mint's "does this content differ by language" read the fields at the top
 * level alone, so such a Single answered "no" and a link naming no language was minted — a token
 * whose absent locale claim covers every translation, drafts included.
 *
 * The Single is a legacy registry row: rows written before the top-level name assertion held
 * unnamed groups, and the API refuses to write one today — which is why the row is inserted
 * directly rather than through the Builder.
 *
 * @module api/__tests__/preview-links-unnamed-group.integration.test
 */

// Sessions and preview links sign with keys derived from this; set before any
// module reads env.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { decodeJwt } from "jose";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../__tests__/storage-layout";
import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";

// Written for per-language storage as every installation runs it (`storage-layout`).
perLanguageStorageSuite();

const SECRET = process.env.NEXTLY_SECRET;

let current: TestNextly | undefined;

async function account(t: TestNextly, email: string): Promise<string> {
  const created = await (
    t.nextly as unknown as {
      users: {
        create: (a: {
          data: Record<string, unknown>;
        }) => Promise<{ item: { id: string } }>;
      };
    }
  ).users.create({
    data: { email, password: "Password123!", name: email, isActive: true },
  });
  return String(created.item.id);
}

async function sessionCookie(userId: string): Promise<string> {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email: `${userId}@example.com`,
      name: userId,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    SECRET!
  );
  return `nextly_session=${token}`;
}

async function call(
  userId: string,
  body: Record<string, unknown>
): Promise<Response> {
  const request = new Request("http://localhost/api/preview-links", {
    method: "POST",
    headers: {
      cookie: await sessionCookie(userId),
      // A write made with a session says where it comes from, as the site's own pages do.
      origin: "http://localhost",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const handlers = createDynamicHandlers();
  return handlers.POST(request, {
    params: Promise.resolve({ params: ["preview-links"] }),
  });
}

describe("a preview link for a localized Single whose translatable field sits in a group with no name (integration)", () => {
  beforeEach(async () => {
    current = await createTestNextly({
      localization: { locales: ["en", "es"], defaultLocale: "en" },
    });
    // A preview link is built under the site's address.
    const settings = current.getService(
      "generalSettingsService"
    ) as unknown as {
      updateSettings: (data: Record<string, unknown>) => Promise<unknown>;
    };
    await settings.updateSettings({ siteUrl: "https://site.example" });
    // The legacy registry row: an earlier release wrote a top-level group with no name, and its
    // only translatable field sits inside it. Status and drafts, so there is a draft to preview,
    // and a preview path the admin would offer.
    await current.adapter.executeQuery(
      `INSERT INTO "dynamic_singles" ("id", "slug", "label", "table_name", "fields", "admin", "source", "locked", "status", "localized", "schema_hash", "migration_status", "created_at", "updated_at") VALUES (` +
        `'single-unnamed-home', 'unnamed-home', 'Unnamed Home', 'single_unnamed_home', ` +
        `'[{"type":"group","fields":[{"name":"notice","type":"text","localized":true}]}]', ` +
        `'{"preview":{"urlTemplate":"/unnamed-home"}}', ` +
        `'ui', 0, 1, 0, 'legacy-unnamed-group', 'applied', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    );
    // The tables an applied migration would have made: per-language storage keeps the translated
    // child's values per language, and the entity's own flag being off leaves them on the row.
    await current.adapter.executeQuery(
      `CREATE TABLE IF NOT EXISTS "single_unnamed_home" (` +
        `"id" TEXT PRIMARY KEY, "title" TEXT, "slug" TEXT, "notice" TEXT, ` +
        `"status" TEXT NOT NULL DEFAULT 'draft', ` +
        `"first_published_at" TEXT, "_revision" INTEGER NOT NULL DEFAULT 0, ` +
        `"_changed_by_kind" TEXT, "_changed_by_id" TEXT, ` +
        `"_changed_by_principal_kind" TEXT, "_changed_at" TEXT, ` +
        `"created_at" TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, ` +
        `"updated_at" TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`
    );
    // The read resolves its tables through the runtime registry; a row that
    // arrived by SQL is registered the same way a create registers one.
    const { ensureSingleRuntimeTable } = await import(
      "../../domains/singles/services/ensure-runtime-table"
    );
    const registry = current.getService("singleRegistryService") as unknown as {
      getSingleBySlug: (slug: string) => Promise<unknown>;
    };
    const singleMeta = await registry.getSingleBySlug("unnamed-home");
    if (!singleMeta) throw new Error("the legacy row was not found");
    await ensureSingleRuntimeTable(
      current.adapter as unknown as Parameters<
        typeof ensureSingleRuntimeTable
      >[0],
      singleMeta as Parameters<typeof ensureSingleRuntimeTable>[1]
    );
  });

  afterEach(async () => {
    await current?.destroy();
    current = undefined;
  });

  it("refuses a mint that names no language, as a top-level field's would", async () => {
    // The admin's own answer, which decides whether the control is offered:
    // the link must name a language, and names the site's default where the
    // editor names none.
    const { singlePreviewLinkLanguage } = await import(
      "../../domains/preview/single-link-language"
    );
    const language = await singlePreviewLinkLanguage("unnamed-home");
    expect(language.required).toBe(true);
    expect(language.defaultLocale).toBe("en");

    const founder = await account(current!, "founder@example.com");
    const res = await call(founder, { single: "unnamed-home" });
    const text = await res.text();
    expect(res.status, text).toBe(400);
    expect(text).toMatch(/needs a locale/);
  });

  it("mints where the link names the language", async () => {
    const founder = await account(current!, "founder@example.com");
    const res = await call(founder, {
      single: "unnamed-home",
      locale: "en",
    });
    const text = await res.text();
    expect(res.status, text).toBe(200);
    const { item } = JSON.parse(text) as { item: { token: string } };
    const claims = decodeJwt(item.token) as { loc?: string };
    expect(claims.loc).toBe("en");
  });
});
