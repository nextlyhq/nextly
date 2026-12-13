/**
 * `nextly webhooks prune --accept-data-loss` is refused, exit 2, deleting nothing, for an editor
 * chosen with `whoami --set`, even one who may update webhooks: a consent to delete data is a
 * super-admin's alone, and the same run chosen as a super-admin removes the event. Run as a shell
 * runs it, on every dialect, so the command starts the site in a process of its own, as it does for
 * a person.
 *
 * The person's settings folder, where `whoami --set` keeps the choice, is a new one: every variable
 * the folder is found from (`HOME`, `XDG_CONFIG_HOME`, `APPDATA`) points into it, so nothing of the
 * machine's own is read or written.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createAdapter } from "../../../database/factory";
import { buildEnvelope } from "../../../domains/webhooks/envelope";
import { recordEvent } from "../../../domains/webhooks/record-event";
import {
  giveRole,
  role,
} from "../../../domains/workflows/__tests__/helpers/step-harness";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { _resetEnvCache } from "../../../shared/lib/env";
import { definedConfigProject } from "../../__tests__/helpers/defined-config-project";
import { account, makeSuperAdmin } from "../../__tests__/helpers/local-people";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../__tests__/helpers/run-nextly";

const DAY = 24 * 60 * 60 * 1000;

describe.each(getConfiguredTestDialects())(
  "webhooks prune consent from a chosen editor (%s)",
  (dialect: TestDialect) => {
    let project: string;
    let home: string;
    let instance: TestNextly | undefined;
    const saved = {
      url: process.env.DATABASE_URL,
      dialect: process.env.DB_DIALECT,
    };

    beforeEach(async () => {
      project = definedConfigProject("{ collections: [] }");
      home = mkdtempSync(join(tmpdir(), "nextly-prune-consent-home-"));
      if (dialect === "sqlite") {
        // A file the commands' own connections open, which in-memory is not.
        const url = `file:${join(project, "test.db")}`;
        process.env.DB_DIALECT = "sqlite";
        process.env.DATABASE_URL = url;
        _resetEnvCache();
        instance = await createTestNextly({
          adapter: await createAdapter({ type: "sqlite", url } as Parameters<
            typeof createAdapter
          >[0]),
        });
      } else {
        // Points DATABASE_URL at a database of its own for this test.
        instance = await createTestNextly({ dialect });
      }
    });

    afterEach(async () => {
      await instance?.destroy();
      instance = undefined;
      if (saved.url === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = saved.url;
      if (saved.dialect === undefined) delete process.env.DB_DIALECT;
      else process.env.DB_DIALECT = saved.dialect;
      _resetEnvCache();
      rmSync(project, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    });

    /** `nextly <args>` in the project, with the person's own folders in `home`. */
    const nextly = (args: string[]) =>
      runNextly(args, project, {
        NODE_ENV: undefined,
        NEXTLY_ACCEPT_DATA_LOSS: undefined,
        NEXTLY_SECRET: randomBytes(32).toString("hex"),
        NEXT_PUBLIC_APP_URL: "http://localhost:3000",
        HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        APPDATA: join(home, "AppData"),
      });

    /** An event recorded and fanned out long ago, to an enabled endpoint: a pass removes it. */
    async function agedEvent(t: TestNextly): Promise<void> {
      await t.adapter.insert("nextly_webhooks", {
        id: "wh-consent",
        name: "endpoint",
        url: "https://example.test/hook",
        enabled: true,
        event_types: ["entry.updated"],
        secret_hash: [],
        secret_prefix: "whsec_c",
      });
      const id = randomUUID();
      const envelope = buildEnvelope({
        id,
        type: "entry.updated",
        timestamp: new Date(),
        resource: { kind: "entry", collection: "posts", id: "p1" },
        data: { id: "p1", title: "Hello" },
      });
      await t.adapter.transaction(async tx => recordEvent(tx, { envelope }));
      const longAgo = new Date(Date.now() - 400 * DAY);
      await t.adapter.update(
        "nextly_events",
        { created_at: longAgo, fanned_out_at: longAgo },
        { and: [{ column: "id", op: "=", value: id }] }
      );
    }

    const events = async (t: TestNextly) =>
      (await t.adapter.select("nextly_events", {})).length;

    /**
     * Ada, the administrator made first; Ed, an editor who may update webhooks; an event a pass
     * removes; and `email`'s account chosen with `whoami --set`.
     */
    async function chosen(t: TestNextly, email: string): Promise<void> {
      await account(t, "ada", "Ada", new Date(Date.now() - 2 * 60_000));
      await makeSuperAdmin(t, "ada");
      await account(t, "ed", "Ed", new Date(Date.now() - 60_000));
      await giveRole(
        t,
        "ed",
        await role(t, "editor", [["update", "webhooks"]])
      );
      await agedEvent(t);
      expect(await events(t)).toBe(1);
      const set = await nextly(["whoami", "--set", email]);
      expect(set.status, set.stdout + set.stderr).toBe(0);
    }

    it(
      "is refused for an editor who may update webhooks, exit 2, deleting nothing",
      async () => {
        const t = instance!;
        await chosen(t, "ed@example.test");

        const refused = await nextly([
          "webhooks",
          "prune",
          "--accept-data-loss",
        ]);
        expect(refused.status, refused.stdout + refused.stderr).toBe(2);
        expect(refused.stderr).toContain("LOCAL_OWNER_NOT_SUPER_ADMIN");
        expect(await events(t)).toBe(1);
      },
      3 * NEXTLY_RUN_TIMEOUT
    );

    // The same run from a super-admin removes the event: the refusal above is the editor's, and
    // the event it kept is one a pass removes.
    it(
      "removes the event for a super-admin",
      async () => {
        const t = instance!;
        await chosen(t, "ada@example.test");

        const pruned = await nextly([
          "webhooks",
          "prune",
          "--accept-data-loss",
        ]);
        expect(pruned.status, pruned.stdout + pruned.stderr).toBe(0);
        expect(await events(t)).toBe(0);
      },
      3 * NEXTLY_RUN_TIMEOUT
    );
  }
);
