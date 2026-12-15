/**
 * The Page Builder switches on a Single with a Page Builder field, judged on
 * every path its document is written by: a save, a publish in one language,
 * and a publish of every language at once, which core judges again from the
 * draft it promotes. Each path names who makes the write, so a person without
 * a switch is refused the change it covers, and nothing is stored; and a
 * publish that brings no change of its own, a draft someone allowed already
 * saved, asks nothing of the person who publishes it.
 *
 * Through the Direct API as the person and through Nextly's REST route with a
 * signed session. Run on every dialect the machine reaches.
 *
 * @module __tests__/role-rights-singles.integration.test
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
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { BLOCKS_TYPE } from "../fields/blocks-type";
import {
  ROLE_RIGHTS,
  roleRightSlug,
  type RoleRightName,
} from "../fields/role-rights";
import { pageBuilder } from "../plugin";

import { grant, person, sessionOf } from "./transfer-harness";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);
const SLUG = "landing";

/** Reads, edits and publishes the Single, the Single's own permissions. */
const EDIT_SINGLE = [`read-${SLUG}`, `update-${SLUG}`, `publish-${SLUG}`];

const ALL_RIGHTS = (Object.keys(ROLE_RIGHTS) as RoleRightName[]).map(
  roleRightSlug
);
const WITHOUT_STRUCTURE = ALL_RIGHTS.filter(
  slug => slug !== roleRightSlug("structure")
);

const text = (id: string): Record<string, unknown> => ({
  id,
  type: "core/text",
  version: 1,
  props: { text: id },
});
const page = (...nodes: Record<string, unknown>[]) => ({
  formatVersion: 1,
  kind: "page",
  nodes,
});

describe.each(getConfiguredTestDialects())(
  "the Page Builder switches on a Single, on every path it is written by (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
    });

    /**
     * A localized Single with drafts, its blocks translated, holding one block
     * in each language: live, or never published (`draft`).
     */
    async function boot(status = "published"): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder()],
        seedPublic: true,
        singles: [
          {
            slug: SLUG,
            localized: true,
            status: true,
            versions: { drafts: true },
            fields: [
              { name: "title", type: "text", localized: true },
              { name: "content", type: BLOCKS_TYPE, localized: true },
            ],
          } as never,
        ],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
      const t = current;
      await t.nextly.users.create({
        email: "owner@example.com",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      for (const locale of ["en", "de"]) {
        await t.nextly.updateSingle({
          slug: SLUG,
          locale,
          data: {
            content: page(text("a")),
            status,
            _overwrite: true,
          },
          overrideAccess: true,
        } as never);
      }
      return t;
    }

    async function holding(t: TestNextly, ...slugs: string[]): Promise<string> {
      const id = await person(t, "editor");
      await grant(t, id, slugs);
      return id;
    }

    /** Both languages' stored blocks, drafts included, as text to compare whole. */
    async function stored(t: TestNextly): Promise<string> {
      const read = async (locale: string) =>
        JSON.stringify(
          (
            (await t.nextly.findSingle({
              slug: SLUG,
              locale,
              draft: true,
              overrideAccess: true,
            } as never)) as unknown as Record<string, unknown>
          ).content
        );
      return `${await read("en")}|${await read("de")}`;
    }

    /** A Direct API write of the Single as `who`: "saved", or the refusal. */
    const direct = (
      t: TestNextly,
      who: string,
      locale: string,
      data: Record<string, unknown>
    ) =>
      t.nextly
        .updateSingle({
          slug: SLUG,
          locale,
          data: { ...data, _overwrite: true },
          user: { id: who },
          overrideAccess: false,
        } as never)
        .then(
          () => "saved",
          (error: unknown) => JSON.stringify(error)
        );

    /** A REST write of the Single as `who`, by a signed-in browser. */
    async function rest(
      t: TestNextly,
      who: string,
      locale: string,
      data: Record<string, unknown>
    ): Promise<{ status: number; text: string }> {
      const cookie = await sessionOf(t, who);
      const params = ["singles", SLUG];
      const response = await createDynamicHandlers().PATCH(
        new Request(`${ORIGIN}/api/${params.join("/")}?locale=${locale}`, {
          method: "PATCH",
          headers: {
            cookie: `${cookie}; nextly_csrf=${CSRF}`,
            "x-csrf-token": CSRF,
            origin: ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({ ...data, _overwrite: true }),
        }),
        { params: Promise.resolve({ params }) }
      );
      return { status: response.status, text: await response.text() };
    }

    const ADDED = { content: page(text("a"), text("b")) };

    it("refuses a save and a publish that add a block, through the Direct API and REST, to a role without the switch", async () => {
      const t = await boot();
      const without = await holding(t, ...EDIT_SINGLE, ...WITHOUT_STRUCTURE);
      const kept = await stored(t);

      expect(await direct(t, without, "en", ADDED)).toContain(
        ROLE_RIGHTS.structure.label
      );
      expect(
        await direct(t, without, "de", { ...ADDED, status: "published" })
      ).toContain(ROLE_RIGHTS.structure.label);
      const saved = await rest(t, without, "en", ADDED);
      expect(saved.status).toBeGreaterThanOrEqual(400);
      expect(saved.text).toContain(ROLE_RIGHTS.structure.label);
      const published = await rest(t, without, "de", {
        ...ADDED,
        status: "published",
      });
      expect(published.status).toBeGreaterThanOrEqual(400);
      expect(published.text).toContain(ROLE_RIGHTS.structure.label);
      expect(await stored(t)).toBe(kept);

      // CONTROL: the same writes by a role holding every switch are stored.
      const all = await holding(t, ...EDIT_SINGLE, ...ALL_RIGHTS);
      expect(await direct(t, all, "en", ADDED)).toBe("saved");
      expect(
        (await rest(t, all, "de", { ...ADDED, status: "published" })).status
      ).toBe(200);
    });

    it("publishes every language of a draft a permitted role saved, for a role without the switch, as the publish brings no change of its own", async () => {
      // Never published, so each save is the stored row a publish puts live.
      const t = await boot("draft");
      const all = await holding(t, ...EDIT_SINGLE, ...ALL_RIGHTS);
      // A draft in German that adds a block, by someone who may.
      expect(await direct(t, all, "de", ADDED)).toBe("saved");
      const without = await holding(t, ...EDIT_SINGLE, ...WITHOUT_STRUCTURE);

      expect(await direct(t, without, "*", { status: "published" })).toBe(
        "saved"
      );
      const live = (await t.nextly.findSingle({
        slug: SLUG,
        locale: "de",
        overrideAccess: true,
      } as never)) as unknown as Record<string, unknown>;
      expect(JSON.stringify(live.content)).toContain('"b"');
    });
    it("refuses restoring a version whose change the role may not make, through the Direct API and REST", async () => {
      const t = await boot();
      const all = await holding(t, ...EDIT_SINGLE, ...ALL_RIGHTS);
      // A later version adds a block: restoring the first takes it away.
      expect(await direct(t, all, "en", ADDED)).toBe("saved");
      const versions = (await t.nextly.versions.list({
        single: SLUG,
        overrideAccess: true,
      } as never)) as unknown as { items: { versionNo: number }[] };
      const oldest = Math.min(...versions.items.map(row => row.versionNo));
      const without = await holding(t, ...EDIT_SINGLE, ...WITHOUT_STRUCTURE);
      const kept = await stored(t);

      const viaDirect = await t.nextly.versions
        .restore({
          single: SLUG,
          versionNo: oldest,
          fields: ["content"],
          _overwrite: true,
          user: { id: without },
          overrideAccess: false,
        } as never)
        .then(
          () => "saved",
          (error: unknown) => JSON.stringify(error)
        );
      expect(viaDirect).toContain(ROLE_RIGHTS.structure.label);
      const cookie = await sessionOf(t, without);
      const params = ["singles", SLUG, "versions", String(oldest), "restore"];
      const viaRest = await createDynamicHandlers().POST(
        new Request(`${ORIGIN}/api/${params.join("/")}`, {
          method: "POST",
          headers: {
            cookie: `${cookie}; nextly_csrf=${CSRF}`,
            "x-csrf-token": CSRF,
            origin: ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify({ fields: ["content"], _overwrite: true }),
        }),
        { params: Promise.resolve({ params }) }
      );
      const restText = await viaRest.text();
      expect(viaRest.status, restText).toBeGreaterThanOrEqual(400);
      expect(restText).toContain(ROLE_RIGHTS.structure.label);
      expect(await stored(t)).toBe(kept);

      // CONTROL: a role holding every switch restores it.
      const restored = await t.nextly.versions
        .restore({
          single: SLUG,
          versionNo: oldest,
          fields: ["content"],
          _overwrite: true,
          user: { id: all },
          overrideAccess: false,
        } as never)
        .then(
          () => "saved",
          (error: unknown) => JSON.stringify(error)
        );
      expect(restored).toBe("saved");
    });

    /** A field rewrite of the Single's blocks as `who`: "saved", or the refusal. */
    async function rewrite(
      t: TestNextly,
      who: string,
      content: Record<string, unknown>
    ): Promise<string> {
      const read = (await t.nextly.findSingle({
        slug: SLUG,
        locale: "en",
        overrideAccess: true,
      } as never)) as unknown as { _rev: string };
      return t.nextly
        .rewriteField({
          single: SLUG,
          field: "content",
          locale: "en",
          expectedVersion: read._rev,
          set: { value: content },
          reason: "A test rewrite",
          user: { id: who },
          overrideAccess: false,
        } as never)
        .then(
          () => "saved",
          (error: unknown) => JSON.stringify(error)
        );
    }

    it("refuses a field rewrite with a change the role may not make, and rewrites it for a role that may", async () => {
      const t = await boot();
      const without = await holding(t, ...EDIT_SINGLE, ...WITHOUT_STRUCTURE);
      const kept = await stored(t);
      expect(await rewrite(t, without, ADDED.content)).toContain(
        ROLE_RIGHTS.structure.label
      );
      expect(await stored(t)).toBe(kept);
      // CONTROL: a role holding every switch rewrites it.
      const all = await holding(t, ...EDIT_SINGLE, ...ALL_RIGHTS);
      expect(await rewrite(t, all, ADDED.content)).toBe("saved");
    });
  }
);
