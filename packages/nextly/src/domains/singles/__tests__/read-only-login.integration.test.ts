/**
 * A Single with no stored document, read on a site whose database login may
 * only read, on PostgreSQL and MySQL (SQLite has no logins).
 *
 * A site can be served read-only: its database login is granted SELECT and
 * nothing else, so no visitor or signed-in reader can change anything. Such
 * a site still reads Singles nobody has saved yet. What separates a correct
 * read from a plausibly broken one:
 * - on a login that may write, the REST read (`GET /singles/:slug`) still
 *   stores the document once and answers that same document again: the
 *   admin editor loads a Single over it and locks and versions it by id;
 * - on the read-only login, the REST read and a Direct API read that may
 *   create the document (`findSingle` with its default `createIfMissing`)
 *   answer the defaults instead of failing with 500, say once that they
 *   could not store them, and store nothing; later reads say nothing more.
 *
 * Each case migrates a database of its own as its owner, then starts Nextly
 * in production through its real entry points, on the owner's login or on a
 * second login granted only SELECT.
 */

process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomBytes } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createScratchDatabase } from "../../../__tests__/helpers/fresh-database";
import { defineConfig, defineSingle, text } from "../../../config";
import { createAdapter } from "../../../database/factory";
import { shutdownServices } from "../../../di/register";
import { getAdapterFromDI } from "../../../dispatcher/helpers/di";
import { getNextly, shutdownNextly } from "../../../init";
import {
  createTestNextly,
  getConfiguredTestDialects,
} from "../../../plugins/test-nextly";
import { resetDispatcherForTests } from "../../../route-handler/auth-handler";
import { createDynamicHandlers } from "../../../routeHandler";
import { _resetEnvCache } from "../../../shared/lib/env";
import { runReadsInTransaction } from "../../../shared/lib/read-transaction-scope";
import { refusedWrite } from "../../../shared/lib/write-refusal";
import { sanitizeConfig } from "../../../shared/types/config";
import { SingleQueryService } from "../services/single-query-service";

/** The Single nobody has saved: readable by anyone, with a default. */
const SLUG = "rol_about";
const TABLE = `single_${SLUG}`;

function about() {
  return defineSingle({
    slug: SLUG,
    access: { read: () => true },
    fields: [text({ name: "title", defaultValue: "Welcome" })],
  });
}

/** What the read-only login says it could not store, in the log. */
const COULD_NOT_STORE = /could not store/i;

const DIALECTS = getConfiguredTestDialects().filter(
  (dialect): dialect is "postgresql" | "mysql" => dialect !== "sqlite"
);
// PostgreSQL and MySQL only: SQLite has no logins. A run configured with neither still reports the
// case, skipped, rather than a file with no suite in it, which Vitest fails.
if (DIALECTS.length === 0) {
  describe("a Single with no document, read on a read-only login", () => {
    it.skip("needs PostgreSQL or MySQL", () => undefined);
  });
}

describe.each(DIALECTS)(
  "a Single with no document, read on a read-only login (%s)",
  dialect => {
    let url: string;
    let drop: () => Promise<void>;
    /** The read-only login's name, made for the case and removed after. */
    let reader: string;

    const adapterOn = (at: string): Promise<DrizzleAdapter> =>
      createAdapter({ type: dialect, url: at } as Parameters<
        typeof createAdapter
      >[0]) as Promise<DrizzleAdapter>;

    /** Run `statements` as the database's owner, on a connection of its own. */
    async function asOwner(...statements: string[]): Promise<void> {
      const owner = await adapterOn(url);
      try {
        for (const statement of statements) {
          await owner.executeQuery(statement);
        }
      } finally {
        await owner.disconnect().catch(() => undefined);
      }
    }

    /** How many documents the Single's table holds, read as the owner. */
    async function storedDocuments(): Promise<number> {
      const owner = await adapterOn(url);
      try {
        const rows = await owner.executeQuery<{ n: number | string }>(
          `SELECT COUNT(*) AS n FROM ${TABLE}`
        );
        return Number(rows[0]?.n);
      } finally {
        await owner.disconnect().catch(() => undefined);
      }
    }

    /** The id of the Single's one stored document, read as the owner. */
    async function storedId(): Promise<unknown> {
      const owner = await adapterOn(url);
      try {
        const rows = await owner.executeQuery<{ id: unknown }>(
          `SELECT id FROM ${TABLE}`
        );
        return rows[0]?.id;
      } finally {
        await owner.disconnect().catch(() => undefined);
      }
    }

    /**
     * A login granted SELECT on every table of the database and nothing
     * else, and its URL.
     */
    async function readOnlyLogin(): Promise<string> {
      const database = new URL(url).pathname.replace(/^\//, "");
      if (dialect === "postgresql") {
        await asOwner(
          `CREATE ROLE ${reader} LOGIN PASSWORD 'reader'`,
          `GRANT CONNECT ON DATABASE ${database} TO ${reader}`,
          `GRANT USAGE ON SCHEMA public TO ${reader}`,
          `GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${reader}`
        );
      } else {
        await asOwner(
          `CREATE USER '${reader}'@'%' IDENTIFIED BY 'reader'`,
          `GRANT SELECT ON \`${database}\`.* TO '${reader}'@'%'`
        );
      }
      const login = new URL(url);
      login.username = reader;
      login.password = "reader";
      if (dialect === "mysql") await signInOnceOverTls(login.toString());
      return login.toString();
    }

    /**
     * Sign `login` in once over TLS. MySQL's default password plugin signs a
     * new login in the first time only over TLS (or with the server's key,
     * which mysql2 refuses to fetch over plain TCP), and then keeps it, so
     * the site's own connections, without TLS, sign in from then on. The
     * test server's certificate is the one it made itself.
     */
    async function signInOnceOverTls(login: string): Promise<void> {
      const { createConnection } = await import("mysql2/promise");
      const connection = await createConnection({
        uri: login,
        ssl: { rejectUnauthorized: false },
      });
      try {
        await connection.query("SELECT 1");
      } finally {
        await connection.end();
      }
    }

    beforeEach(async () => {
      const scratch = await createScratchDatabase(dialect, "nextly_rol");
      url = scratch.url;
      drop = scratch.drop;
      reader = `rol_${randomBytes(6).toString("hex")}`;
      vi.stubEnv("DB_DIALECT", dialect);
      vi.stubEnv("DATABASE_URL", url);
      // A production start validates its address before it opens the database.
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
      vi.stubEnv("NODE_ENV", "test");
      _resetEnvCache();
      // Migrated as the owner, as a deployment has it, with the Single's
      // table empty: nobody has saved it.
      const setup = await adapterOn(url);
      // The Public role is given the read the Single's rule allows, as a
      // start that can write gives it.
      await createTestNextly({
        adapter: setup as never,
        singles: [about()],
        seedPublic: true,
      });
      await shutdownServices();
      await setup.disconnect().catch(() => undefined);
    }, 180_000);

    afterEach(async () => {
      await shutdownNextly();
      await shutdownServices();
      resetDispatcherForTests();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      _resetEnvCache();
      // The login's grants live in the case's database; the login itself in
      // the server, so it goes before the database does.
      await (
        dialect === "postgresql"
          ? asOwner(`DROP OWNED BY ${reader}`, `DROP ROLE ${reader}`)
          : asOwner(`DROP USER '${reader}'@'%'`)
      ).catch(() => undefined);
      await drop();
    });

    /** Start in production on `at` with the Single declared. */
    async function productionStart(at: string) {
      vi.stubEnv("DATABASE_URL", at);
      vi.stubEnv("NODE_ENV", "production");
      _resetEnvCache();
      const config = sanitizeConfig(
        defineConfig({ singles: [about()] })
      ) as never;
      const nextly = await getNextly({ config });
      return { nextly, handlers: createDynamicHandlers({ config }) };
    }

    /** The Single as a visitor reads it over REST. */
    async function restRead(
      handlers: ReturnType<typeof createDynamicHandlers>
    ): Promise<Response> {
      const path = ["singles", SLUG];
      return handlers.GET(
        new Request(`http://localhost/api/${path.join("/")}`),
        { params: Promise.resolve({ params: path }) }
      );
    }

    it("stores the document on the REST read of a login that may write, and answers it again", async () => {
      const { handlers } = await productionStart(url);

      // The admin editor loads a Single over this read and edits, locks and
      // versions the document it answers, by its id: so on a login that may
      // write, the read stores it once and every later read answers the same.
      const first = await restRead(handlers);
      expect(first.status, await first.clone().text()).toBe(200);
      const answered = (await first.json()) as {
        id?: unknown;
        title?: unknown;
      };
      const again = (await (await restRead(handlers)).json()) as {
        id?: unknown;
      };

      expect(answered.title).toBe("Welcome");
      expect(await storedDocuments()).toBe(1);
      // Both reads answer the stored row's own id, not merely the same value.
      const stored = await storedId();
      expect(typeof stored).toBe("string");
      expect(answered.id).toBe(stored);
      expect(again.id).toBe(stored);
    }, 180_000);

    it("leaves a refusal inside a read-only transaction to it, and stores the document on a later read", async () => {
      const { nextly, handlers } = await productionStart(url);
      const adapter = getAdapterFromDI();
      if (adapter === undefined) throw new Error("no adapter registered");

      // A creating read made inside a transaction opened to read only: the
      // transaction refuses the creation, which says nothing about the
      // login, which may write.
      const inside = adapter.transaction(
        tx =>
          // Its reads routed to the transaction, as a service reading inside
          // one has them.
          runReadsInTransaction(
            tx,
            () =>
              nextly.findSingle({
                slug: SLUG,
                overrideAccess: true,
              } as never),
            "none"
          ),
        { readOnly: true }
      );
      // The refusal is the caller's transaction's to handle, as any failure
      // of work joining it: the read does not answer defaults over it, which
      // on MySQL, with no savepoint for the joined part, would hide that the
      // transaction can no longer commit.
      const refused = await inside.then(
        () => undefined,
        (error: unknown) => error
      );
      expect(refusedWrite(refused), String(refused)).toBe(true);
      expect(await storedDocuments()).toBe(0);

      // Outside it, the next read stores the document as on any login that
      // may write.
      const response = await restRead(handlers);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(await storedDocuments()).toBe(1);
    }, 180_000);

    it("answers the REST read and a creating Direct API read with the defaults on a read-only login, saying so once", async () => {
      const login = await readOnlyLogin();
      const warn = vi.spyOn(console, "warn");
      // Each attempt to store the default document: on a login that may only
      // read, only the first read may try, since each try opens a transaction
      // and takes a lock the database refuses. A warning said once proves
      // nothing about this; a later read that tried again would say nothing
      // either.
      const attempts = vi.spyOn(
        SingleQueryService.prototype as unknown as {
          createDefaultDocumentOnce: (...args: unknown[]) => Promise<unknown>;
        },
        "createDefaultDocumentOnce"
      );
      const { nextly, handlers } = await productionStart(login);

      const response = await restRead(handlers);
      expect(response.status, await response.clone().text()).toBe(200);
      expect(((await response.json()) as { title?: unknown }).title).toBe(
        "Welcome"
      );

      // `createIfMissing` left at its default: the read may create the
      // document, and the login refuses the write.
      const first = (await nextly.findSingle({
        slug: SLUG,
        overrideAccess: true,
      } as never)) as { title?: unknown } | null;
      const second = (await nextly.findSingle({
        slug: SLUG,
        overrideAccess: true,
      } as never)) as { title?: unknown } | null;

      expect(first?.title).toBe("Welcome");
      expect(second?.title).toBe("Welcome");
      const said = warn.mock.calls
        .map(call => call.map(String).join(" "))
        .filter(line => COULD_NOT_STORE.test(line) && line.includes(SLUG));
      expect(said).toHaveLength(1);
      expect(attempts).toHaveBeenCalledTimes(1);
      expect(await storedDocuments()).toBe(0);
    }, 180_000);
  }
);
