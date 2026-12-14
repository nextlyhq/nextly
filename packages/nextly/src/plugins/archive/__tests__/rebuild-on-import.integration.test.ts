/**
 * A plugin's archive `rebuild` runs when a data run ends, finished or
 * cancelled part-way: core subscribes it to the one `data.imported` event the
 * run's release job announces, when the plugins start. Nothing that writes
 * the data calls a plugin, so the test ends a run the way the import engine
 * does, through that job, and looks at what each plugin then did.
 *
 * - The fixture plugin's derived table is made again from its notes, after a
 *   finished run and after a cancelled one.
 * - Each running plugin is told once per run, with the run's id and kind; a
 *   turned-off plugin never is; a second start does not tell anyone twice.
 * - A plugin whose rebuild fails is named in its own log, and the others
 *   still rebuild.
 */
import { randomUUID } from "node:crypto";

import { isNotNull } from "drizzle-orm";
import { afterEach, expect, it, vi } from "vitest";

import { getInitializedPluginContext } from "../../../di/register";
import type { DataImported } from "../../../domains/data/held-effects/end-held-run";
import { createHeldReleaseJob } from "../../../domains/data/held-effects/release-job";
import {
  archivePlugin,
  ARCHIVE_PLUGIN,
  notes,
  noteUsage,
} from "../../__tests__/fixtures/archive-plugin";
import { describeEachDialect } from "../../__tests__/helpers/dialect-matrix";
import {
  definePlugin,
  type PluginContext,
  type PluginDefinition,
} from "../../plugin-context";
import { createTestNextly, type TestNextly } from "../../test-nextly";
import { subscribeArchiveRebuilds } from "../rebuild-on-import";

let current: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

/** Each rebuild a counting plugin was asked for. */
const told: Array<{ plugin: string; runId: string; kind: string }> = [];

/** A plugin whose rebuild records what it is told, or throws. */
function counting(
  name: string,
  options: { enabled?: boolean; fails?: boolean } = {}
): PluginDefinition {
  return definePlugin({
    name,
    version: "1.0.0",
    nextly: ">=0.0.0",
    ...(options.enabled === false ? { enabled: false } : {}),
    contributes: {
      archive: {
        rebuild: (_ctx, imported) => {
          if (options.fails) throw new Error("the index is locked");
          told.push({ plugin: name, ...imported });
        },
      },
    },
  });
}

/** End a run as the import engine does: its release job announces it. */
async function endRun(
  t: TestNextly,
  outcome: DataImported["outcome"]
): Promise<string> {
  const runId = randomUUID();
  const job = createHeldReleaseJob({
    db: () => t.adapter,
    revalidator: () => undefined,
  });
  await job.handler(
    { runId, kind: "import", outcome, collections: {}, singles: {} },
    { deadline: new Date(Date.now() + 60_000) } as never
  );
  return runId;
}

/** The fixture's derived rows, as note id and title length, sorted. */
async function usage(ctx: PluginContext): Promise<string[]> {
  const rows = await ctx.db.select(noteUsage).all();
  return rows.map(row => `${row.noteId}:${row.titleLength}`).sort();
}

function expected(rows: ReadonlyArray<{ id: string; title: string }>) {
  return rows.map(row => `${row.id}:${row.title.length}`).sort();
}

describeEachDialect("a plugin's rebuild when a data run ends", dialect => {
  it("makes the derived table again after a finished run and after a cancelled one", async () => {
    current = await createTestNextly({ dialect, plugins: [archivePlugin] });
    const ctx = getInitializedPluginContext(ARCHIVE_PLUGIN);
    if (!ctx) throw new Error("the fixture plugin did not start");
    const written = [
      { id: randomUUID(), title: "Alpha" },
      { id: randomUUID(), title: "Beta beta" },
    ];
    // Written as an import writes them: without the hooks that would keep
    // the derived table up to date.
    await ctx.db.insert(notes, written);
    expect(await usage(ctx)).toEqual([]);

    await endRun(current, "finished");
    expect(await usage(ctx)).toEqual(expected(written));

    // A run cancelled part-way wrote some entries too.
    await ctx.db.delete(noteUsage).where(isNotNull(ctx.db.table(noteUsage).id));
    const more = { id: randomUUID(), title: "Gamma" };
    await ctx.db.insert(notes, [more]);
    await endRun(current, "cancelled");
    expect(await usage(ctx)).toEqual(expected([...written, more]));
  });

  it("tells each running plugin once per run, a turned-off one never, however often the plugins start", async () => {
    told.length = 0;
    const plugins = [
      counting("@test/rebuild-fails", { fails: true }),
      counting("@test/rebuild-counts"),
      counting("@test/rebuild-off", { enabled: false }),
    ];
    current = await createTestNextly({ dialect, plugins });
    const failing = getInitializedPluginContext("@test/rebuild-fails");
    if (!failing) throw new Error("the failing plugin did not start");
    const logged = vi.spyOn(failing.logger, "error");

    const first = await endRun(current, "finished");
    expect(told).toEqual([
      { plugin: "@test/rebuild-counts", runId: first, kind: "import" },
    ]);
    // The plugin that failed is named, with the run.
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("@test/rebuild-fails"),
      expect.objectContaining({ runId: first, reason: "the index is locked" })
    );

    // The plugins start again, as a reload starts them: still once each. The
    // turned-off plugin is handed a context this time, so only its being
    // turned off keeps it from being told.
    subscribeArchiveRebuilds(
      plugins,
      name =>
        getInitializedPluginContext(name) ??
        getInitializedPluginContext("@test/rebuild-counts")
    );
    const second = await endRun(current, "cancelled");
    expect(told).toEqual([
      { plugin: "@test/rebuild-counts", runId: first, kind: "import" },
      { plugin: "@test/rebuild-counts", runId: second, kind: "import" },
    ]);
  });
});
