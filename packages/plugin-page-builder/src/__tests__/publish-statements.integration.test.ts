/**
 * What publishing one text change of a page costs the database: the
 * statements one publish sends, held to a pin on each dialect, with the
 * components the page places read once per kind rather than once per
 * component.
 *
 * Each fixture is a page placing published components around a heading; the
 * publish changes the heading's text, through the Direct API and through the
 * REST route the admin saves by. Each statement is logged at the driver
 * (`statement-log`), from the moment the publish is sent until the database
 * has been quiet a while, so the work a write leaves running after it answers
 * is counted with it.
 *
 * The jobs pass is not the publish's: the bindings report's sweep, which a
 * write starts at most once a second, is held while a publish is counted and
 * run once the count is taken, so the count is the same on every run. The
 * REST route is counted on its second publish, the first paying for what the
 * setup left behind.
 *
 * The pins are the counts measured on each dialect, set in the change that
 * earned them: a change that lowers one lowers the pin with it, and one that
 * raises one says why, or reads less.
 *
 * @module __tests__/publish-statements.integration.test
 */
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startupSettled } from "./entry-page-claims-harness";
import { naming, openStatementLog } from "./statement-log";
import { withSweepsHeld } from "./sweeps-held";

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);

/** A page's components: how many distinct ones, each placed how often. */
interface Fixture {
  readonly distinct: number;
  readonly uses: (at: number) => number;
}

const TWO = "two components placed 20 and 10 times";
const TEN = "ten components placed 3 times each";

const FIXTURES: Readonly<Record<string, Fixture>> = {
  [TWO]: { distinct: 2, uses: at => (at === 0 ? 20 : 10) },
  [TEN]: { distinct: 10, uses: () => 3 },
};

/** How a publish is sent. */
type Route = "direct" | "rest";

/**
 * The statements one publish sends, by dialect and route, other than the
 * reads made at most once per interval ({@link TIMED_READS}): the counts
 * measured once the components a page places are read in one query per
 * form. The same for both fixtures, as nothing a publish reads grows with
 * the components the page places.
 *
 * One read more than before page code and custom CSS were judged: a publish
 * is compared with the live row as well as the draft, to see it leaves the
 * page's code and CSS as a stored form holds them, and nothing else a publish
 * judges reads the live row. Each stored form is read once for every check
 * of the field's write, so the checks share the draft the Layers lock reads.
 *
 * On MySQL, two more than before its transactions took savepoints: the
 * version a publish records is inserted under a savepoint of its own, taken
 * and released, as it is on PostgreSQL.
 *
 * Raised (from 67/68, 70/72 and 72/73) when every installation came to keep
 * its translatable fields per language, by design:
 * - each read of the page also reads its per-language row (the page's title
 *   and slug), six on a publish; the components a page places read theirs
 *   once; and the page's per-language revisions are read for the version the
 *   publish answers with;
 * - the change's event records one more part, its language;
 * - the REST save sends the title and slug, which are written to the page's
 *   per-language row (an insert and an update) with where each value came
 *   from (a read and two writes);
 * - each working-draft lookup runs once per part, the shared one
 *   (`locale IS NULL`) and the language's: five more version reads
 *   ({@link VERSION_READS}), which one query could answer (a follow-up).
 *
 * On MySQL, three more (from 86/95) since an entry write holds its collection
 * against a Builder save that deletes a field's values: the publish's write
 * transaction takes the collection's named locks, reads its registry row for
 * share and lets the named locks go (`holdEntityForWrite`), measured as
 * exactly those three statements more on each route.
 *
 * On SQLite one more (from 78/87) and on PostgreSQL two more (from 83/93)
 * since an entry write holds its collection there too: it reads its registry
 * row's id and version under the hold, and on PostgreSQL takes the
 * collection's advisory lock before it. Measured with the hold and without
 * it, on each route.
 *
 * Two fewer on the REST save (from 88, 95 and 98) since a value sent as it was
 * keeps the record of where it came from: the save sends the title and slug
 * unchanged, so their records are read and not written again. Measured
 * without the hold as two fewer too, on SQLite and PostgreSQL (85 and 91).
 *
 * One more on each route and dialect (from 79/86, 85/93 and 89/96) since a
 * form shows the pages it is placed on: a publish reads the page's form usage
 * (`page_builder__form_usage`) beside its class, component and token usage,
 * to record which forms it places. Measured on each dialect, with the
 * "System writes" activity row taken by a warm-up publish first.
 *
 * One fewer on each route (from 80/87, 86/94 and 90/97) since a page's text
 * is stored as typed (`sanitize: false` on the pages collection,
 * nextlyhq/nextly#5913): core's sanitizing hook no longer reads the
 * collection's registry row for its fields on a page's write.
 *
 * Two more on the REST save since a save that sends the stored address back
 * unchanged keeps it exactly as stored (nextlyhq/nextly#5914): the update
 * reads the page's stored per-language slug to compare, a read of the
 * collection's registry row for its per-language table and one of that
 * table. The Direct API publish sends no slug and reads neither. Each
 * change measured on SQLite at the commit before it and at it; the pins
 * measured on each dialect.
 *
 * Two more on the REST save (from 88, 95 and 98) since nextlyhq/nextly#5831:
 * after a publish commits, two reads decide which translators are now behind
 * (their standing notices, and the provenance rows without current text).
 * The REST save sends the page's per-language title and slug, which those
 * reads follow; the Direct API publish sends neither. Measured on SQLite
 * with that change taken out and put back, and the pins on each dialect.
 *
 * One more on each route and dialect (from 79/90, 85/97 and 89/100) since a
 * save tells whether a visitor can read the entry before it and after it
 * (nextlyhq/nextly#6290): under the save's row lock the update reads the
 * page's stored status (`entryUnpublishedOn`), which a published page answers
 * in that one read.
 *
 * One more on each route and dialect since a publish of a shared change keeps
 * the live text in groups and repeaters (nextlyhq/nextly#6317): the pending
 * change a publish promotes is read by part, the language's working draft
 * and, as the write publishes, the shared part's too, so one more version
 * read ({@link VERSION_READS}).
 *
 * On PostgreSQL two more and on MySQL three more since every transaction is
 * held to its time bounds (nextlyhq/nextly#6372): PostgreSQL sets
 * `lock_timeout` and `idle_in_transaction_session_timeout` as the publish
 * transaction's first statements, and MySQL reads `innodb_lock_wait_timeout`,
 * sets it before the transaction begins and puts it back at its release.
 * SQLite has neither bound.
 *
 * Each measured from Integration's logs at the commits on either side of it,
 * and named from the statements one publish sends on each side.
 */
const PINS: Readonly<Record<TestDialect, Readonly<Record<Route, number>>>> = {
  sqlite: { direct: 81, rest: 92 },
  postgresql: { direct: 89, rest: 101 },
  mysql: { direct: 94, rest: 105 },
};

/**
 * The reads the server makes at most once per interval rather than once per
 * request, by the table each reads: the stored languages (each second), the
 * stored schema version (each two), the session's standing (each five) and
 * the site's general settings (each two, `GENERAL_SETTINGS_READ_INTERVAL_MS`),
 * which a REST answer reads for the time zone it writes dates in
 * (`configuredTimezone`). Whether a publish pays one depends on how long ago
 * the last was paid, so they are held to a bound of their own rather than to
 * the pin: each at most twice, as a publish that runs past an interval pays
 * it again.
 */
const TIMED_READS = [
  "nextly_languages",
  "nextly_meta",
  "nextly_rbac_epoch",
  "site_settings",
];

/** The most reads of each table on a timer one publish sends. */
const MOST_READS_PER_TIMER = 2;

/**
 * Reads of the components the page places: one query per form, in the check
 * before the write and again in the one inside it, whatever their number.
 */
const COMPONENT_READS = 6;

/**
 * Reads of the version history: the components' working drafts in one query
 * per check, the page's own, and what recording the published version reads.
 * Each working-draft lookup is made once per part, the shared one and the
 * language's, so five of them twice: 12 before drafts were kept by part.
 * One more since nextlyhq/nextly#6317: the page's pending change, read
 * before the write, reads the shared part's draft beside the language's
 * where it read the language's alone (17).
 */
const VERSION_READS = 18;

const heading = (id: string, text: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text, level: "h2" },
});

const placing = (id: string, componentId: string) => ({
  id,
  type: "nextly/component-instance",
  version: 1,
  props: { componentId },
});

const idOf = (created: unknown): string =>
  String((created as { item: { id: string | number } }).item.id);

function pageDocument(text: string, placed: readonly string[][]) {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      heading("title", text),
      ...placed.flatMap((ids, at) =>
        ids.map((id, use) => placing(`c${String(at)}-${String(use)}`, id))
      ),
    ],
  };
}

describe.each(getConfiguredTestDialects())(
  "publishing one text change of a page (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      vi.unstubAllEnvs();
      await current?.destroy();
      current = undefined;
    });

    async function component(t: TestNextly, slug: string): Promise<string> {
      return idOf(
        await t.nextly.create({
          collection: "components",
          data: {
            title: slug,
            slug,
            content: {
              formatVersion: 1,
              kind: "component",
              nodes: [heading(`${slug}-h`, slug)],
            },
            status: "published",
          },
          overrideAccess: true,
        })
      );
    }

    /** The owner's session cookie, as a signed-in browser sends it. */
    async function ownerCookie(t: TestNextly): Promise<string> {
      const owner = await t.nextly.users.create({
        email: "owner@example.com",
        password: "Password123!",
        data: { name: "Owner", isActive: true },
      });
      const token = await signAccessToken(
        buildClaims({
          userId: owner.item.id,
          email: "owner@example.com",
          name: "Owner",
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      return `nextly_session=${token}; nextly_csrf=${CSRF}`;
    }

    async function send(
      cookie: string,
      method: "GET" | "PATCH",
      params: string[],
      body?: unknown
    ): Promise<{ status: number; json: Record<string, unknown> }> {
      const handlers = createDynamicHandlers();
      const response = await handlers[method](
        new Request(`${ORIGIN}/api/${params.join("/")}`, {
          method,
          headers: {
            cookie,
            "x-csrf-token": CSRF,
            origin: ORIGIN,
            "content-type": "application/json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        { params: Promise.resolve({ params }) }
      );
      const text = await response.text();
      return {
        status: response.status,
        json: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
      };
    }

    it.each(Object.entries(FIXTURES))(
      "stays within its pins for %s",
      async (_name, fixture) => {
        const sweeps = withSweepsHeld();
        const t = (current = await createTestNextly({
          ...(dialect === "sqlite" ? {} : { dialect }),
          plugins: [sweeps.plugin],
          seedPublic: true,
        }));
        await startupSettled(t);
        const placed: string[][] = [];
        for (let at = 0; at < fixture.distinct; at += 1) {
          const id = await component(t, `part-${String(at)}`);
          placed.push(Array.from({ length: fixture.uses(at) }, () => id));
        }
        const pageId = idOf(
          await t.nextly.create({
            collection: "pages",
            data: {
              title: "Long page",
              slug: "long-page",
              content: pageDocument("Before", placed),
              status: "published",
            },
            overrideAccess: true,
          })
        );
        // The site's own first publish of a page in a process writes one
        // "System writes" activity row, and none after it. A throwaway page
        // published first takes that row, so neither fixture's counted
        // publish pays it, whichever of them runs first.
        const warmUpId = idOf(
          await t.nextly.create({
            collection: "pages",
            data: {
              title: "Warm-up page",
              slug: "warm-up-page",
              content: pageDocument("Warm-up", []),
              status: "published",
            },
            overrideAccess: true,
          })
        );
        await t.nextly.update({
          collection: "pages",
          id: warmUpId,
          data: {
            content: pageDocument("Warmed up", []),
            status: "published",
            _overwrite: true,
          },
          overrideAccess: true,
        });
        const cookie = await ownerCookie(t);
        const entry = ["collections", "pages", "entries", pageId];

        /** One publish of `text` by `route`, and the statements it sent. */
        const publish = async (route: Route, text: string) => {
          await t.events.settle();
          await sweeps.release();
          const read =
            route === "rest" ? (await send(cookie, "GET", entry)).json : {};
          const log = await openStatementLog(t.adapter, dialect);
          let status = 0;
          let from = 0;
          try {
            await log.quiet();
            from = log.statements.length;
            if (route === "direct") {
              await t.nextly.update({
                collection: "pages",
                id: pageId,
                data: {
                  content: pageDocument(text, placed),
                  status: "published",
                  _overwrite: true,
                },
                overrideAccess: true,
              });
              status = 200;
            } else {
              status = (
                await send(cookie, "PATCH", entry, {
                  title: read.title,
                  slug: read.slug,
                  content: pageDocument(text, placed),
                  status: "published",
                  _rev: read._rev,
                })
              ).status;
            }
            await t.events.settle();
            await log.quiet();
          } finally {
            log.close();
          }
          return { status, statements: log.statements.slice(from) };
        };

        const direct = await publish("direct", "After the Direct API");
        await publish("rest", "After a first save over REST");
        const rest = await publish("rest", "After a second save over REST");

        for (const [route, sent] of [
          ["direct", direct],
          ["rest", rest],
        ] as const) {
          expect(sent.status, route).toBe(200);
          const timed = TIMED_READS.flatMap(table =>
            naming(sent.statements, table)
          );
          expect(sent.statements.length - timed.length, route).toBe(
            PINS[dialect][route]
          );
          // Each table on its own, so a read that stops following its
          // interval fails here rather than hiding under the others' room.
          for (const table of TIMED_READS) {
            expect(
              naming(sent.statements, table).length,
              `${route}: ${table}`
            ).toBeLessThanOrEqual(MOST_READS_PER_TIMER);
          }
          expect(naming(sent.statements, "dc_components").length, route).toBe(
            COMPONENT_READS
          );
          expect(naming(sent.statements, "nextly_versions").length, route).toBe(
            VERSION_READS
          );
        }
        const stored = await t.nextly.findByID({
          collection: "pages",
          id: pageId,
          overrideAccess: true,
        });
        expect(JSON.stringify(stored)).toContain("After a second save");
      },
      120_000
    );
  }
);
