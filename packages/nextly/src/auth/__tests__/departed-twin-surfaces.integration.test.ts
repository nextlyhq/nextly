/**
 * A collection and a departed plugin's Single that share a slug, as the two
 * answers kept by slug alone read them: what `GET /me/capabilities` names a
 * caller, and which Activity log rows it lists; and, while the twin's registry
 * row cannot be read, how readable content and the Activity log say their
 * answer is incomplete.
 *
 * The answer names a slug once for whichever kind holds it, so it must read
 * the departed twin rather than its live namesake: a caller holding the read
 * is not told of the slug, a super-admin is, and a slug nothing departed
 * under answers as it does on any site.
 *
 * @module auth/__tests__/departed-twin-surfaces.integration.test
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  superAdminUser,
  userWhoMay,
} from "../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, text } from "../../config";
import { getDialectTables } from "../../database/index";
import { clearRegistryRowCache } from "../../domains/dynamic-collections/services/collection-row-cache";
import {
  publishDeclaredEntities,
  restoreDeclaredEntities,
} from "../../domains/dynamic-collections/services/removed-from-code-writes";
import { parseActivityLogQuery } from "../../domains/audit/activity-log-query";
import { listActivityLog } from "../../domains/audit/activity-log-read";
import {
  readerOf,
  session as sessionOf,
} from "../../domains/audit/__tests__/activity-log-viewers";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { buildClaims } from "../jwt/claims";
import { readableContent } from "../readable-content";
import { signAccessToken } from "../jwt/sign";
import { resetSessionStandingForTests } from "../session/session-standing";

const ORIGIN = "http://localhost";
/** A live collection, and the slug a departed plugin's Single shares with it. */
const TWIN = "about";
/** A live collection nothing departed shares a slug with. */
const PLAIN = "posts";
/** The Single's slug as declared, before the plugin left and it took the twin's. */
const DECLARED_SINGLE = "about-page";

describe.each(getConfiguredTestDialects())(
  "a departed plugin's Single that shares a live collection's slug (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly;
    let owner: string;
    let reader: string;
    /** The collection each fixture row is about, by the id the list gives it. */
    const rowOf = new Map<string, string>();

    /** A session cookie for `userId`, as the route authenticates one. */
    async function cookieOf(userId: string): Promise<Record<string, string>> {
      const token = await signAccessToken(
        buildClaims({
          userId,
          email: `${userId}@example.com`,
          name: userId,
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET!
      );
      return { cookie: `nextly_session=${token}` };
    }

    /** The entities `GET /me/capabilities` names for `userId`. */
    async function capabilitiesOf(userId: string): Promise<string[]> {
      const segments = ["me", "capabilities"];
      const res = await createDynamicHandlers().GET(
        new Request(`${ORIGIN}/api/${segments.join("/")}`, {
          headers: { origin: ORIGIN, ...(await cookieOf(userId)) },
        }),
        { params: Promise.resolve({ params: segments }) }
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        entities: Record<string, unknown>;
      };
      return Object.keys(body.entities).sort();
    }

    /** The Activity log's page for `userId`, and the collections it lists rows of. */
    async function activityPageOf(
      userId: string
    ): Promise<{ slugs: string[]; incomplete: boolean }> {
      const page = await listActivityLog(
        t.adapter,
        { auth: sessionOf(userId), caller: readerOf(userId) },
        parseActivityLogQuery(new URLSearchParams(), {
          aiOff: false,
          pluginFilters: [],
        })
      );
      return {
        slugs: page.items
          .map(item => rowOf.get(item.id))
          .filter((slug): slug is string => slug !== undefined)
          .sort(),
        incomplete: page.incomplete,
      };
    }

    /** The collections the Activity log lists rows of for `userId`. */
    async function activityOf(userId: string): Promise<string[]> {
      return (await activityPageOf(userId)).slugs;
    }

    beforeAll(async () => {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        seedPublic: true,
        collections: [TWIN, PLAIN].map(slug =>
          defineCollection({ slug, fields: [text({ name: "title" })] })
        ),
        singles: [
          defineSingle({
            slug: DECLARED_SINGLE,
            fields: [text({ name: "headline" })],
          }),
        ],
      });
      owner = await superAdminUser(t, "twin-owner");
      reader = await userWhoMay(t, "twin-reader", "read", [
        "activity-log",
        TWIN,
        PLAIN,
      ]);

      // A read of each collection naming no document, as an agent's list
      // read records one.
      const activity = t.getService("activityLogService");
      for (const collection of [TWIN, PLAIN]) {
        await activity.logActivity({
          actorType: "user",
          userId: owner,
          action: "update",
          collection,
          subjectKind: "collection",
          entryTitle: `row-of-${collection}`,
        });
      }
      const db = t.adapter.getDrizzle() as unknown as {
        select(): {
          from(table: unknown): Promise<Array<Record<string, unknown>>>;
        };
      };
      for (const row of await db
        .select()
        .from(getDialectTables(t.adapter.dialect).activityLog)) {
        if (
          row.userId === owner &&
          [TWIN, PLAIN].includes(String(row.collection))
        ) {
          rowOf.set(`activity:${String(row.id)}`, String(row.collection));
        }
      }

      // The plugin that contributed the Single leaves: its registry row names
      // the plugin, it takes the twin's slug, and the configuration no longer
      // declares it.
      await t.adapter.update(
        "dynamic_singles",
        { slug: TWIN, source: "plugin:@test/departed-twin" },
        { and: [{ column: "slug", op: "=", value: DECLARED_SINGLE }] }
      );
      const declared = publishDeclaredEntities(undefined);
      if (declared === undefined) throw new Error("no declared entities");
      restoreDeclaredEntities({
        collections: declared.collections,
        singles: new Set(
          [...declared.singles].filter(slug => slug !== DECLARED_SINGLE)
        ),
      });
      clearRegistryRowCache();
    });

    afterAll(async () => {
      resetSessionStandingForTests();
      await t?.destroy();
    });

    it("names the shared slug's capabilities to a super-admin, and the plain one", async () => {
      const named = await capabilitiesOf(owner);
      expect(named).toEqual(expect.arrayContaining([TWIN, PLAIN]));
    });

    it("leaves the shared slug out of a reader's capabilities, the plain one in", async () => {
      const named = await capabilitiesOf(reader);
      expect(named).toContain(PLAIN);
      expect(named).not.toContain(TWIN);
    });

    it("lists the shared slug's activity to a super-admin, and the plain one's", async () => {
      expect(await activityOf(owner)).toEqual([TWIN, PLAIN].sort());
    });

    it("leaves the shared slug's activity out for a reader, the plain one's in", async () => {
      expect(await activityOf(reader)).toEqual([PLAIN]);
    });

    it("says readable content and the Activity log are whole while every registry row can be read", async () => {
      // The control for the cases below: the same answers, with nothing
      // failing, say they are whole.
      expect((await readableContent({ user: { id: reader } })).complete).toBe(
        true
      );
      expect((await activityPageOf(reader)).incomplete).toBe(false);
    });

    describe("while the shared slug's Single registry row cannot be read", () => {
      beforeAll(() => {
        // Only the twin's row fails: the registry still lists its content,
        // so the answer is not incomplete for a registry that cannot be
        // listed.
        const singles = t.getService("singleRegistryService");
        const read = singles.getSingleBySlug.bind(singles);
        vi.spyOn(singles, "getSingleBySlug").mockImplementation(
          (slug, ...rest) =>
            slug === TWIN
              ? Promise.reject(new Error("registry unreadable"))
              : read(slug, ...rest)
        );
        clearRegistryRowCache();
      });

      afterAll(() => {
        vi.restoreAllMocks();
        clearRegistryRowCache();
      });

      it("leaves the shared slug out of readable content, and says the answer is not whole", async () => {
        const answer = await readableContent({ user: { id: reader } });
        const slugs = answer.entities.map(entity => entity.slug);
        expect(slugs).toContain(PLAIN);
        expect(slugs).not.toContain(TWIN);
        expect(answer.complete).toBe(false);
      });

      it("withholds the shared slug's activity, and says the page is not whole", async () => {
        const page = await activityPageOf(reader);
        expect(page.slugs).toEqual([PLAIN]);
        expect(page.incomplete).toBe(true);
      });
    });
  }
);
