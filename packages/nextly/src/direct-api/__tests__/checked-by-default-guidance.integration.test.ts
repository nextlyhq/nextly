/**
 * A call refused because it now runs checked, where the old trusted default
 * would have let it through, says so to the server code that made it: the
 * thrown error's message and its log message name the fix and the upgrade
 * guide. What reaches a visitor over REST stays the generic message.
 *
 * What separates this from a plausible broken version: one that adds the
 * guidance to every refusal. The call that asked to be checked
 * (`overrideAccess: false`) and the call made as a person are refused too, and
 * neither relied on the old default, so neither carries it.
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../config";
import { NextlyError } from "../../errors/nextly-error";
import { definePlugin } from "../../plugins";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { requireNextly } from "../nextly";

const SLUG = "guidedposts";
const GUIDE = "/docs/guides/upgrading#server-calls-are-checked-by-default";

let t: TestNextly | undefined;

afterEach(async () => {
  await t?.destroy();
  t = undefined;
});

/** The error `work` is refused with; fails the test if it is not refused. */
async function refusal(work: Promise<unknown>): Promise<NextlyError> {
  try {
    await work;
  } catch (error) {
    if (NextlyError.is(error)) return error;
    throw error;
  }
  throw new Error("the call was not refused");
}

describe.each(getConfiguredTestDialects())(
  "a refused call that relied on the old trusted default (%s)",
  (dialect: TestDialect) => {
    it("names the fix to server code, and keeps the visitor's message generic", async () => {
      t = await createTestNextly({
        dialect,
        collections: [
          defineCollection({ slug: SLUG, fields: [text({ name: "title" })] }),
        ],
      });

      const error = await refusal(
        requireNextly().create({ collection: SLUG, data: { title: "Hi" } })
      );

      expect(["AUTH_REQUIRED", "FORBIDDEN"]).toContain(error.code);
      for (const said of [error.message, error.logMessage ?? ""]) {
        expect(said).toContain("runs as a site visitor");
        expect(said).toContain("overrideAccess: true");
        expect(said).toContain("`user`");
        expect(said).toContain(GUIDE);
      }
      // What a visitor is answered with stays the generic message.
      const answered = error.toResponseJSON("req-1");
      expect(answered.message).toBe(error.publicMessage);
      expect(JSON.stringify(answered)).not.toContain("overrideAccess");
      // The control: the same write, asking for trust, is made.
      await requireNextly().create({
        collection: SLUG,
        data: { title: "Hi" },
        overrideAccess: true,
      });
    });

    it("names it on a namespace's call too", async () => {
      t = await createTestNextly({ dialect, collections: [] });

      const error = await refusal(
        requireNextly().roles.create({
          data: { name: "Editors", slug: "editors" },
        })
      );

      expect(["AUTH_REQUIRED", "FORBIDDEN"]).toContain(error.code);
      expect(error.message).toContain("overrideAccess: true");
      expect(error.logMessage).toContain(GUIDE);
    });

    it("names the plugin's fix on a plugin service call, and not where it asked as a visitor", async () => {
      let services: {
        createEntry(
          slug: string,
          data: Record<string, unknown>,
          opts?: { as?: "public" | "system" }
        ): Promise<unknown>;
      } = undefined as never;
      const probe = definePlugin({
        name: "@acme/guidance-probe",
        version: "1.0.0",
        nextly: ">=0.0.1",
        init: ctx => {
          services = ctx.services.collections as unknown as typeof services;
        },
      });
      t = await createTestNextly({
        dialect,
        plugins: [probe],
        collections: [
          defineCollection({ slug: SLUG, fields: [text({ name: "title" })] }),
        ],
      });

      const error = await refusal(services.createEntry(SLUG, { title: "Hi" }));
      expect(["AUTH_REQUIRED", "FORBIDDEN"]).toContain(error.code);
      expect(error.message).toContain('`{ as: "system" }`');
      expect(error.logMessage).toContain(GUIDE);

      const asked = await refusal(
        services.createEntry(SLUG, { title: "Hi" }, { as: "public" })
      );
      expect(asked.message).toBe(asked.publicMessage);
      // The control: the same write, asking as the system, is made.
      await services.createEntry(SLUG, { title: "Hi" }, { as: "system" });
    });

    it("is not added where the call asked to be checked, or named a person", async () => {
      t = await createTestNextly({
        dialect,
        collections: [
          defineCollection({ slug: SLUG, fields: [text({ name: "title" })] }),
        ],
      });

      const asked = await refusal(
        requireNextly().create({
          collection: SLUG,
          data: { title: "Hi" },
          overrideAccess: false,
        })
      );
      expect(asked.message).toBe(asked.publicMessage);
      expect(asked.logMessage ?? "").not.toContain(GUIDE);

      const named = await refusal(
        requireNextly().roles.create({
          data: { name: "Editors", slug: "editors" },
          user: { id: "no-such-person" },
        })
      );
      expect(named.message).toBe(named.publicMessage);
      expect(named.logMessage ?? "").not.toContain(GUIDE);
    });
  }
);
