/**
 * The Page Builder's data in archives, through the calls core makes
 * (`archiveTestKit`), on every dialect.
 *
 * - What leaves: the site's own CSS travels; the starter, the default's fill
 *   marks, the breakpoint removals with the fragments they took and their
 *   walks' hosts only in a backup; the settled markers, a component
 *   deletion's run and its hosts never. A secrets scan finds the person and
 *   the stripped values only in the backup.
 * - What comes back: a backup restores onto its own site, the starter's and
 *   a fill mark's ids moved where an import moved them, and a second write of
 *   the same batch changes nothing; an import from another site leaves the
 *   backup-only tables out.
 * - What is made again: with an index an import left behind and a run that
 *   says every scope was walked, the rebuild clears both, and the next
 *   passes of the backfill walk afresh to the same index a full walk made.
 * - What a restore clears: a component deletion's run and its hosts, never a
 *   breakpoint removal's.
 * - What a page's blocks hold: its component and an image chosen through the
 *   component, moved through the walker by the ids an import gave.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import {
  COMPONENT_INSTANCE_TYPE,
  DOCUMENT_FORMAT_VERSION,
} from "@nextlyhq/blocks-engine";
import {
  definePlugin,
  type PluginContext,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import { eq, isNotNull } from "@nextlyhq/plugin-sdk/db";
import {
  archiveTestKit,
  createTestNextly,
  findSeededSecrets,
  getConfiguredTestDialects,
  type ArchivePart,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";

import { startupSettled } from "../../__tests__/entry-page-claims-harness";
import { COMPONENTS_SLUG } from "../../collections/components";
import { componentUsageIndex } from "../../component-usage";
import { decodeFillMark, encodeFillMark } from "../../default-layout/fill-mark";
import {
  decodeStarterRecord,
  encodeStarterRecord,
  STARTER_OPTION,
} from "../../default-layout/starter-record";
import { pageBuilder } from "../../plugin";
import {
  bindingReportRuns,
  breakpointRemovalFragments,
  breakpointRemovals,
  componentDeletionHosts,
  componentDeletions,
  componentUsageRows,
  siteOptions,
  usageProgress,
  usageRuns,
} from "../../schema/tables";
import { USAGE_BACKFILL_JOB } from "../../usage-backfill-job";
import {
  USAGE_HEALTH_SERVICE,
  type UsageHealthService,
} from "../../usage-health-service";
import { indexIsWhole } from "../../usage-index-health";

const PB = "@nextlyhq/plugin-page-builder";

type Db = PluginContext["db"];

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

/** A plugin depending on the page builder, which reaches its tables. */
function probe() {
  let captured: PluginContext | undefined;
  const plugin = definePlugin({
    name: "@test/pb-archive",
    version: "1.0.0",
    nextly: ">=0.0.0",
    dependsOn: { [PB]: ">=0.0.0-0" },
    init: ctx => {
      captured = ctx;
    },
  });
  return {
    plugin,
    db: (): Db => {
      if (!captured) throw new Error("the probe plugin did not start");
      return captured.db;
    },
  };
}

/** The plugin's backfill job and usage health, as it contributes them. */
function installed(plugin: PluginDefinition) {
  const job = plugin.contributes?.jobs?.find(
    entry => entry.slug === USAGE_BACKFILL_JOB
  );
  const health = plugin.contributes?.services?.[USAGE_HEALTH_SERVICE]?.() as
    | UsageHealthService
    | undefined;
  if (job === undefined || health === undefined) {
    throw new Error("the page builder contributed no backfill job or health");
  }
  return {
    tick: () =>
      job.handler(
        null as never,
        {
          user: null,
          now: new Date(),
          deadline: new Date(Date.now() + 60_000),
          content: {},
        } as never
      ),
    whole: async () => indexIsWhole(await health.read(componentUsageIndex)),
  };
}

async function boot(dialect: TestDialect) {
  const plugin = pageBuilder();
  const site = probe();
  current = await createTestNextly({
    dialect,
    plugins: [plugin, site.plugin],
  });
  await startupSettled(current);
  return { t: current, db: site.db(), ...installed(plugin) };
}

/** Set the options row `name` to `value`. */
async function putOption(db: Db, name: string, value: string): Promise<void> {
  const changed = await db
    .update(siteOptions, { value })
    .where(eq(db.table(siteOptions).name, name));
  if (changed === 0) await db.insert(siteOptions, { name, value });
}

async function option(db: Db, name: string): Promise<string | undefined> {
  const row = await db
    .select(siteOptions)
    .where(eq(db.table(siteOptions).name, name))
    .first();
  return row?.value;
}

/** A breakpoint removal, a fragment it took, and a host its walk recorded. */
async function addRemoval(db: Db, startedBy: string, stripped: string) {
  const id = randomUUID();
  await db.insert(breakpointRemovals, {
    id,
    removedIds: '["tablet"]',
    before: '{"stored":null,"emitted":null}',
    startedBy,
    phase: "done",
    cursor: null,
    openKey: null,
    undoes: null,
  });
  await db.insert(breakpointRemovalFragments, {
    runId: id,
    documentKey: "collection:pages:archived",
    host: null,
    form: "published",
    fragment: { padding: stripped },
  });
  await db.insert(componentDeletionHosts, {
    deletionId: id,
    hostKey: "collection:pages:archived",
    state: "rewritten",
    reason: null,
  });
  return id;
}

/** A component deletion under way, and a host its walk recorded. */
async function addDeletion(db: Db, startedBy: string) {
  const id = randomUUID();
  await db.insert(componentDeletions, {
    id,
    componentId: randomUUID(),
    purpose: "delete",
    startedBy,
    phase: "converting",
    cursor: null,
  });
  await db.insert(componentDeletionHosts, {
    deletionId: id,
    hostKey: "collection:pages:deleting",
    state: "pending",
    reason: null,
  });
  return id;
}

/** The rows of the page builder's table parts named `name`. */
function tableRows(parts: readonly ArchivePart[], name: string) {
  return parts
    .filter(part => part.plugin === PB && part.kind === "table")
    .filter(part => part.name === name)
    .flatMap(part => part.rows);
}

function tables(parts: readonly ArchivePart[]): ArchivePart[] {
  return parts.filter(part => part.plugin === PB && part.kind === "table");
}

function scanned(parts: readonly ArchivePart[]) {
  return parts.map(part => ({
    where: part.where,
    content: JSON.stringify(part.rows),
  }));
}

const text = (id: string) => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text: id, level: 2 },
});

const document = (kind: "page" | "component", nodes: unknown[]) => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind,
  nodes,
});

async function component(
  t: TestNextly,
  slug: string,
  content: unknown = document("component", [text(`${slug}-t`)])
): Promise<string> {
  const created = await t.nextly.create({
    collection: COMPONENTS_SLUG,
    data: { title: slug, slug, content },
    overrideAccess: true,
  });
  return String(created.item.id);
}

async function pagePlacing(t: TestNextly, componentId: string) {
  await t.nextly.create({
    collection: "pages",
    data: {
      title: "Page",
      slug: `page-${randomUUID().slice(0, 8)}`,
      content: document("page", [
        {
          id: "i1",
          type: COMPONENT_INSTANCE_TYPE,
          version: 1,
          props: { componentId },
        },
      ]),
    },
    overrideAccess: true,
  });
}

/** The component index's rows, without their own ids, in a stable order. */
async function componentIndex(db: Db): Promise<string[]> {
  const rows = await db.select(componentUsageRows).all();
  return rows.map(({ id: _id, ...row }) => JSON.stringify(row)).sort();
}

/** Walk the backfill until the index reports itself whole. */
async function walkToWhole(site: {
  tick: () => Promise<unknown>;
  whole: () => Promise<boolean>;
}): Promise<void> {
  for (let pass = 0; pass < 20; pass += 1) {
    if (await site.whole()) return;
    await site.tick();
  }
  throw new Error("the backfill did not finish in 20 passes");
}

describe.each(getConfiguredTestDialects())(
  "the Page Builder's archive hook (%s)",
  dialect => {
    it("carries the site's CSS, keeps the starter, fill marks and breakpoint removals to a backup, and its markers and runs home", async () => {
      const { t, db } = await boot(dialect);
      const person = randomUUID();
      const startedBy = `user:${randomUUID()}`;
      const stripped = `stripped-${randomUUID()}`;
      const css = `body { color: red } /* ${randomUUID()} */`;
      await putOption(db, "site-css", css);
      await putOption(
        db,
        STARTER_OPTION,
        encodeStarterRecord({
          set: randomUUID(),
          header: { id: randomUUID(), fingerprint: "a".repeat(32) },
          footer: { id: randomUUID(), fingerprint: "b".repeat(32) },
        })
      );
      await putOption(
        db,
        "filled-header",
        encodeFillMark({ component: randomUUID(), tell: person })
      );
      await putOption(db, "binding-uses-filled", "1");
      await putOption(db, "address-claims-settled", "settled");
      const removal = await addRemoval(db, startedBy, stripped);
      await addDeletion(db, startedBy);
      const seeds = [
        { label: "person", value: person },
        { label: "startedBy", value: startedBy },
        { label: "stripped", value: stripped },
      ];
      const kit = archiveTestKit(t);

      const exported = await kit.export(
        { kind: "export", includePersonal: true },
        { limit: 2 }
      );
      expect(exported.warnings).toEqual([]);
      expect(
        tableRows(exported.parts, "site_options").map(row => row.name)
      ).toEqual(["site-css"]);
      for (const name of [
        "breakpoint_removals",
        "breakpoint_removal_fragments",
        "component_deletion_hosts",
        "component_deletions",
        "layout_removals",
      ]) {
        expect(tableRows(exported.parts, name), name).toEqual([]);
      }
      expect(findSeededSecrets(scanned(exported.parts), seeds)).toEqual([]);

      // The control: the backup holds what only it may, so the scan above
      // could see it.
      const backup = await kit.export({ kind: "backup" }, { limit: 2 });
      expect(backup.warnings).toEqual([]);
      expect(
        tableRows(backup.parts, "site_options")
          .map(row => String(row.name))
          .sort()
      ).toEqual(["filled-header", "site-css", STARTER_OPTION]);
      expect(tableRows(backup.parts, "breakpoint_removals")).toHaveLength(1);
      expect(
        tableRows(backup.parts, "breakpoint_removal_fragments")
      ).toHaveLength(1);
      // The removal's host, never the deletion's.
      expect(
        tableRows(backup.parts, "component_deletion_hosts").map(
          row => row.deletion_id
        )
      ).toEqual([removal]);
      expect(tableRows(backup.parts, "component_deletions")).toEqual([]);
      expect(
        new Set(
          findSeededSecrets(scanned(backup.parts), seeds).map(s => s.label)
        )
      ).toEqual(new Set(["person", "startedBy", "stripped"]));
    });

    it("restores a backup onto its own site with the ids an import gave, and leaves its backup-only tables out of another", async () => {
      const source = await boot(dialect);
      const ids = {
        set: randomUUID(),
        header: randomUUID(),
        footer: randomUUID(),
        filled: randomUUID(),
        person: randomUUID(),
      };
      await putOption(
        source.db,
        STARTER_OPTION,
        encodeStarterRecord({
          set: ids.set,
          header: { id: ids.header, fingerprint: "a".repeat(32) },
          footer: { id: ids.footer, fingerprint: "b".repeat(32) },
        })
      );
      await putOption(
        source.db,
        "filled-header",
        encodeFillMark({ component: ids.filled, tell: ids.person })
      );
      await addRemoval(source.db, "user:someone", "a stripped value");
      const backup = await archiveTestKit(source.t).export({ kind: "backup" });
      const exported = await archiveTestKit(source.t).export({
        kind: "export",
        includePersonal: false,
      });
      await source.t.destroy();
      current = undefined;

      const target = await boot(dialect);
      const here = {
        set: randomUUID(),
        header: randomUUID(),
        footer: randomUUID(),
        filled: randomUUID(),
        person: randomUUID(),
      };
      const references = {
        ids: new Map([
          ["layouts", new Map([[ids.set, here.set]])],
          [
            "components",
            new Map([
              [ids.header, here.header],
              [ids.footer, here.footer],
              [ids.filled, here.filled],
            ]),
          ],
          ["users", new Map([[ids.person, here.person]])],
        ]),
      };
      const kit = archiveTestKit(target.t);
      const parts = tables(JSON.parse(JSON.stringify(backup.parts)));
      await kit.importTables(parts, { sameSite: true, references });
      const starter = decodeStarterRecord(
        (await option(target.db, STARTER_OPTION)) ?? ""
      );
      expect(starter).toEqual({
        set: here.set,
        header: { id: here.header, fingerprint: "a".repeat(32) },
        footer: { id: here.footer, fingerprint: "b".repeat(32) },
      });
      expect(
        decodeFillMark((await option(target.db, "filled-header")) ?? "")
      ).toEqual({ component: here.filled, tell: here.person });
      const counts = async () => ({
        removals: (await target.db.select(breakpointRemovals).all()).length,
        fragments: (await target.db.select(breakpointRemovalFragments).all())
          .length,
        hosts: (await target.db.select(componentDeletionHosts).all()).length,
      });
      expect(await counts()).toEqual({ removals: 1, fragments: 1, hosts: 1 });
      // Written again, as a run that stopped part-way writes its batch
      // again: the same rows.
      await kit.importTables(parts, { sameSite: true, references });
      expect(await counts()).toEqual({ removals: 1, fragments: 1, hosts: 1 });

      // An import from another site leaves the backup-only tables out.
      const other = await kit.importTables(tables(exported.parts), {
        sameSite: false,
      });
      expect(other.skipped.map(each => each.table).sort()).toEqual([
        "breakpoint_removal_fragments",
        "breakpoint_removals",
        "component_deletion_hosts",
      ]);
    });

    it("walks afresh after an import that left the index behind a run saying every scope was walked", async () => {
      const site = await boot(dialect);
      const card = await component(site.t, "card");
      await pagePlacing(site.t, card);
      await walkToWhole(site);
      const walked = await componentIndex(site.db);
      expect(walked.length).toBeGreaterThan(0);

      // An import writes pages without the hooks that index them: the index
      // lacks them, while the run still says every scope was walked.
      await site.db
        .delete(componentUsageRows)
        .where(isNotNull(site.db.table(componentUsageRows).id));
      await site.tick();
      expect(await componentIndex(site.db)).toEqual([]);

      await archiveTestKit(site.t).rebuild({
        runId: "run-under-test",
        kind: "import",
      });
      // No run, progress or settled marker is left to trust.
      expect(await site.db.select(usageRuns).all()).toEqual([]);
      expect(await site.db.select(usageProgress).all()).toEqual([]);
      expect(await site.db.select(bindingReportRuns).all()).toEqual([]);
      expect(await option(site.db, "binding-uses-filled")).toBeUndefined();
      expect(await site.whole()).toBe(false);

      // The next passes walk every document again, to the same index.
      await walkToWhole(site);
      expect(await componentIndex(site.db)).toEqual(walked);
    });

    it("clears a component deletion's run on a restore, never a breakpoint removal's", async () => {
      const { t, db } = await boot(dialect);
      const removal = await addRemoval(db, "user:someone", "stripped value");
      await addDeletion(db, "user:someone");
      const kit = archiveTestKit(t);
      const hostsOf = async () =>
        (await db.select(componentDeletionHosts).all())
          .map(row => row.deletionId)
          .sort();

      await kit.rebuild({ runId: "import-under-test", kind: "import" });
      expect(await db.select(componentDeletions).all()).toHaveLength(1);
      expect(await hostsOf()).toHaveLength(2);

      await kit.rebuild({ runId: "restore-under-test", kind: "restore" });
      expect(await db.select(componentDeletions).all()).toEqual([]);
      expect(await hostsOf()).toEqual([removal]);
      expect(await db.select(breakpointRemovals).all()).toHaveLength(1);
    });

    it("moves a page's component and the image chosen through it where an import moved them", async () => {
      const { t } = await boot(dialect);
      const here = await component(
        t,
        "framed",
        Object.assign(
          document("component", [
            { id: "img", type: "core/image", version: 1, props: {} },
          ]),
          {
            exposed: [
              {
                id: "pic",
                label: "Picture",
                nodeId: "img",
                propPath: "mediaId",
                type: "image",
              },
            ],
          }
        )
      );
      const archived = randomUUID();
      const picture = randomUUID();
      const pictureHere = randomUUID();
      const values = {
        content: document("page", [
          {
            id: "i1",
            type: COMPONENT_INSTANCE_TYPE,
            version: 1,
            props: { componentId: archived, overrides: { pic: picture } },
          },
        ]),
      };
      const rewritten = await archiveTestKit(t).rewriteEntry(
        { kind: "collection", slug: "pages" },
        values,
        {
          ids: new Map([
            ["components", new Map([[archived, here]])],
            ["media", new Map([[picture, pictureHere]])],
          ]),
        }
      );
      expect(
        (rewritten.content as { nodes: Array<{ props: unknown }> }).nodes[0]
          .props
      ).toEqual({ componentId: here, overrides: { pic: pictureHere } });
    });
  }
);
