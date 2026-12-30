/**
 * A plugin hears a Single created, deleted or renamed, through
 * `ctx.hooks.onSingleCreate`, `onSingleDelete` and `onSingleRename` and the
 * `single.*` events, on every dialect.
 *
 * The separating properties: each change is told exactly once, by its hook
 * inside the change's transaction and by its event after the commit; a read,
 * or a write that changes nothing, tells nothing; and a change a later
 * plugin's handler refuses is rolled back with no event, while the handler
 * that ran before it saw the change on the same transaction. A notice raised
 * in two places would be heard twice, one raised outside the transaction
 * would outlive the rollback, and one emitted before the commit would be heard
 * for a change that never landed.
 *
 * @module domains/singles/__tests__/single-lifecycle-plugin-notices.integration.test
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, expect, it, vi } from "vitest";

import { text } from "../../../config";
import { dispatchSingles } from "../../../dispatcher/handlers/single-dispatcher";
import { SingleEvents } from "../../../events/event-names";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";

/** What the watching plugin was told, by its hooks and by the events, in order. */
const told: string[] = [];
const heard: string[] = [];
/** Whether the second plugin refuses every Single change. */
const refusing = { on: false };

let current: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  told.length = 0;
  heard.length = 0;
  refusing.on = false;
  await current?.destroy();
  current = undefined;
});

/**
 * Boot a watcher that records every Single notice, and a second plugin,
 * registered after it, that throws from each hook while `refusing.on`.
 */
async function boot(dialect: TestDialect): Promise<TestNextly> {
  const t = await createTestNextly({
    dialect,
    plugins: [
      definePlugin({
        name: "@test/single-watcher",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(ctx) {
          ctx.hooks.onSingleCreate({
            inTransaction: async ({ slug }) => {
              told.push(`created ${slug}`);
            },
          });
          ctx.hooks.onSingleDelete({
            inTransaction: async ({ slug }) => {
              told.push(`deleted ${slug}`);
            },
          });
          ctx.hooks.onSingleRename({
            inTransaction: async ({ slug, label }) => {
              told.push(
                `renamed ${slug.from}->${slug.to} "${label.from}"->"${label.to}"`
              );
            },
          });
          ctx.events.on(SingleEvents.Created, event => {
            heard.push(`created ${(event.payload as { slug: string }).slug}`);
          });
          ctx.events.on(SingleEvents.Deleted, event => {
            heard.push(`deleted ${(event.payload as { slug: string }).slug}`);
          });
          ctx.events.on(SingleEvents.Renamed, event => {
            const { slug, label } = event.payload as {
              slug: { from: string; to: string };
              label: { from: string; to: string };
            };
            heard.push(
              `renamed ${slug.from}->${slug.to} "${label.from}"->"${label.to}"`
            );
          });
        },
      }),
      definePlugin({
        name: "@test/single-refuser",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init(ctx) {
          const refuse = async (): Promise<void> => {
            if (refusing.on) throw new Error("refused by the second plugin");
          };
          ctx.hooks.onSingleCreate({ inTransaction: refuse });
          ctx.hooks.onSingleDelete({ inTransaction: refuse });
          ctx.hooks.onSingleRename({ inTransaction: refuse });
        },
      }),
    ],
  });
  current = t;
  return t;
}

/** The Single's registry row, read past the cache. */
async function registered(t: TestNextly, slug: string): Promise<boolean> {
  const row = await t
    .getService("singleRegistryService")
    .getSingleForWrite(slug);
  return row !== null && row !== undefined;
}

describeEachDialect("a plugin hears a Single's life", dialect => {
  const slug = `sl_${dialect.slice(0, 2)}_home`;
  const fields = [{ name: "headline", type: "text" }];

  it("the Schema Builder's create, rename and delete are each told once", async () => {
    const t = await boot(dialect);

    await dispatchSingles("createSingle", {}, { slug, label: "Home", fields });
    expect(told).toEqual([`created ${slug}`]);
    await vi.waitFor(() => expect(heard).toEqual([`created ${slug}`]));

    // A read of the registration tells nothing.
    expect(await registered(t, slug)).toBe(true);
    await t.getService("singleRegistryService").listSingles();
    expect(told).toHaveLength(1);

    await dispatchSingles(
      "updateSingleSchema",
      { slug },
      { label: "Front page", fields }
    );
    expect(told.slice(1)).toEqual([
      `renamed ${slug}->${slug} "Home"->"Front page"`,
    ]);
    await vi.waitFor(() =>
      expect(heard.slice(1)).toEqual([
        `renamed ${slug}->${slug} "Home"->"Front page"`,
      ])
    );

    // The same label saved again is no change, and tells nothing.
    await dispatchSingles(
      "updateSingleSchema",
      { slug },
      { label: "Front page", fields }
    );
    expect(told).toHaveLength(2);

    await dispatchSingles("deleteSingle", { slug }, {});
    expect(told.slice(2)).toEqual([`deleted ${slug}`]);
    await vi.waitFor(() => expect(heard.slice(2)).toEqual([`deleted ${slug}`]));
    // Nothing more arrives later: each change was told once.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(told).toHaveLength(3);
    expect(heard).toHaveLength(3);
  });

  it("code's create and label change are each told once, and a sync that changes nothing tells nothing", async () => {
    const t = await boot(dialect);
    const registry = t.getService("singleRegistryService");
    const code = `sl_${dialect.slice(0, 2)}_code`;
    const headline = [text({ name: "headline" })];

    await registry.syncCodeFirstSingles([
      { source: "code", slug: code, label: "Banner", fields: headline },
    ]);
    expect(told).toEqual([`created ${code}`]);

    await registry.syncCodeFirstSingles([
      { source: "code", slug: code, label: "Banner", fields: headline },
    ]);
    expect(told).toHaveLength(1);

    await registry.syncCodeFirstSingles([
      { source: "code", slug: code, label: "Site banner", fields: headline },
    ]);
    expect(told.slice(1)).toEqual([
      `renamed ${code}->${code} "Banner"->"Site banner"`,
    ]);
    await vi.waitFor(() =>
      expect(heard).toEqual([
        `created ${code}`,
        `renamed ${code}->${code} "Banner"->"Site banner"`,
      ])
    );
  });

  it("a slug change is one rename, carrying the slug and the label", async () => {
    const t = await boot(dialect);
    const from = `sl_${dialect.slice(0, 2)}_old`;
    const to = `sl_${dialect.slice(0, 2)}_new`;
    await dispatchSingles(
      "createSingle",
      {},
      { slug: from, label: "Old", fields }
    );
    told.length = 0;

    await t
      .getService("singleRegistryService")
      .updateSingle(from, { slug: to, label: "New" });

    expect(told).toEqual([`renamed ${from}->${to} "Old"->"New"`]);
    await vi.waitFor(() =>
      expect(heard.slice(1)).toEqual([`renamed ${from}->${to} "Old"->"New"`])
    );
  });

  it("a change a later plugin refuses is rolled back, and no event is emitted", async () => {
    const t = await boot(dialect);
    refusing.on = true;

    await expect(
      dispatchSingles("createSingle", {}, { slug, label: "Home", fields })
    ).rejects.toThrow();

    // The watcher, registered first, ran inside the change's transaction; the
    // refusal undid the change, and its event with it.
    expect(told).toEqual([`created ${slug}`]);
    expect(await registered(t, slug)).toBe(false);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(heard).toEqual([]);
  });

  it("a change rolled back after plugins were told emits no event", async () => {
    const t = await boot(dialect);
    await dispatchSingles("createSingle", {}, { slug, label: "Home", fields });
    await vi.waitFor(() => expect(heard).toEqual([`created ${slug}`]));
    const registry = t.getService("singleRegistryService");

    // The rename joins a transaction of the caller's, which fails after every
    // handler has run: the hook was told inside it, and the event, held for
    // the commit, never comes.
    await expect(
      t.adapter.transaction(async () => {
        await registry.updateSingle(slug, { label: "Front page" });
        throw new Error("the caller's transaction fails after the rename");
      })
    ).rejects.toThrow("the caller's transaction fails after the rename");

    expect(told.slice(1)).toEqual([
      `renamed ${slug}->${slug} "Home"->"Front page"`,
    ]);
    expect((await registry.getSingleForWrite(slug))?.label).toBe("Home");
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(heard).toEqual([`created ${slug}`]);
  });

  it("a delete a later plugin refuses keeps the Single, and no event is emitted", async () => {
    const t = await boot(dialect);
    await dispatchSingles("createSingle", {}, { slug, label: "Home", fields });
    await vi.waitFor(() => expect(heard).toEqual([`created ${slug}`]));
    refusing.on = true;

    await expect(
      dispatchSingles("deleteSingle", { slug }, {})
    ).rejects.toThrow();

    // Told once: the busy-table retry does not run a handler that already ran.
    expect(told.slice(1)).toEqual([`deleted ${slug}`]);
    expect(await registered(t, slug)).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(heard).toEqual([`created ${slug}`]);
  });
});
