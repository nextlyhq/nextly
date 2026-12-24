/**
 * A Single saved inside a transaction its caller opened reads what its field rules judge the save
 * over, the held change over the live document, on that transaction.
 *
 * A save adds to the held change, so a field update rule reads the Single with it in place. Where
 * the caller wrote that held change in its own transaction, a read on the pool takes another
 * connection: on PostgreSQL and MySQL it cannot see the caller's uncommitted change, so the rule
 * judges a stale document, and the suite's transaction-escape check reports the read. Read on the
 * caller's transaction (`readBeforeTransaction`), the rule reads the change the caller wrote.
 *
 * Two-sided: the caller's held tier is the opposite of the live one, so a rule reading the live
 * tier answers the other way. SQLite has one connection, so there it holds either way.
 */
import { randomUUID } from "node:crypto";

import { afterEach, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineSingle, text } from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  definePlugin,
  type PluginContext,
} from "../../../plugins/plugin-context";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

// Suite-local slug: the suite runs on the worker's shared database.
const SITE = "txrules_site";
const TIERS = ["fixed", "open"] as const;
type Tier = (typeof TIERS)[number];
const flip = (tier: Tier): Tier => (tier === "fixed" ? "open" : "fixed");

/** The person the label's rule judges: a signed-in user who may read and update the Single. */
const EDITOR_ID = `txrules-editor-${randomUUID()}`;
const EDITOR = { id: EDITOR_ID, email: `${EDITOR_ID}@example.test` };

/** The editor, as a stored user holding read and update on the Single. */
async function seedEditor(handle: TestNextly): Promise<void> {
  await userWhoMay(handle, EDITOR.id, "read", [SITE]);
  await grantTo(handle, EDITOR.id, "update", [SITE]);
}

/** The Single: drafts held beside what is live, and a label that may change while the tier is not "fixed". */
const site = defineSingle({
  slug: SITE,
  status: true,
  versions: { drafts: true },
  access: {
    read: () => true,
    update: () => true,
    publish: () => true,
    unpublish: () => true,
  },
  fields: [
    text({ name: "tier" }),
    text({
      name: "label",
      access: {
        update: ({ data }: { data?: Record<string, unknown> }) =>
          data?.tier !== "fixed",
      },
    }),
  ],
});

/** A plugin, for its transaction. */
function capturingPlugin(onInit: (ctx: PluginContext) => void) {
  return definePlugin({
    name: "@test/tx-rules-single",
    version: "1.0.0",
    nextly: ">=0.0.0",
    init: onInit,
  });
}

/** The Single live with `live` as its tier and "first" as its label. */
async function liveAt(handle: TestNextly, live: Tier): Promise<void> {
  // The label first, while no tier refuses it, then the tier.
  for (const data of [{ label: "first" }, { tier: live }]) {
    await handle.nextly.updateSingle({
      slug: SITE,
      data: { ...data, status: "published", _overwrite: true },
      overrideAccess: true,
    } as never);
  }
}

/**
 * Inside one transaction of the plugin's: a held change of the tier to `held`, and then the
 * editor's held save of the label alone, which the label's rule judges over that held change.
 */
async function holdThenSave(
  handle: TestNextly,
  ctx: PluginContext,
  held: Tier
): Promise<void> {
  // The editor's roles read once outside the transaction, which their caches keep: the case is
  // about the Single's own reads, not the caller's.
  await handle.nextly.findSingle({
    slug: SITE,
    overrideAccess: false,
    user: EDITOR,
  } as never);
  await ctx.db.transaction(async () => {
    await handle.nextly.updateSingle({
      slug: SITE,
      data: { tier: held, _overwrite: true },
      overrideAccess: true,
    } as never);
    await handle.nextly.updateSingle({
      slug: SITE,
      data: { label: "changed", _overwrite: true },
      overrideAccess: false,
      user: EDITOR,
    } as never);
  });
}

/** The Single's held change, as its working draft keeps it. */
async function heldChange(
  handle: TestNextly
): Promise<Record<string, unknown>> {
  const rows = await handle.adapter.select<{ snapshot: unknown }>(
    "nextly_versions",
    {
      where: {
        and: [
          { column: "scopeKind", op: "=", value: "single" },
          { column: "scopeSlug", op: "=", value: SITE },
          { column: "isAutosave", op: "=", value: false },
          { column: "versionNo", op: "IS NULL" },
        ],
      },
    }
  );
  expect(rows).toHaveLength(1);
  const { snapshot } = rows[0];
  return (
    typeof snapshot === "string" ? JSON.parse(snapshot) : snapshot
  ) as Record<string, unknown>;
}

describeEachDialect(
  "a Single saved in a caller's transaction reads its held change for its rules",
  (dialect: TestDialect) => {
    let handle: TestNextly | undefined;
    let ctx: PluginContext | undefined;

    afterEach(async () => {
      await handle?.destroy();
      handle = undefined;
      ctx = undefined;
    });

    it.each(TIERS)(
      "judges the label by the caller's held %s tier, the live one the other",
      async held => {
        handle = await createTestNextly({
          dialect,
          plugins: [capturingPlugin(captured => (ctx = captured))],
          singles: [site],
        });
        if (!ctx) throw new Error("not booted");
        await seedEditor(handle);
        await liveAt(handle, flip(held));
        await holdThenSave(handle, ctx, held);
        const change = await heldChange(handle);
        expect(change.tier).toBe(held);
        expect(change.label ?? "first").toBe(
          held === "open" ? "changed" : "first"
        );
      }
    );
  }
);
