/**
 * The fence that keeps a header & footer set's delete and unpublish to the
 * fenced removal, against a real instance: the only removal left is the
 * carry-over's own (`layout-removal/system-remove`), and the guards, the
 * sweep and the repair behind it stay until the sets' storage goes.
 *
 * What only a server can show: that a plain delete or unpublish, a forged
 * fence row and a scheduled release are all refused on each dialect; that the
 * sweep settles a fence row left by a removal that stopped; and that the
 * default repair finishes or falls back from a restore that stopped, without
 * ever overwriting a set that exists.
 *
 * Races are injected with the instance's own hook registry: a test hook is
 * registered after the plugin's, so on one phase it runs after the plugin's
 * guards, at the moment the other write would land in a real race.
 *
 * @module __tests__/layout-removal.integration.test
 */

// Set before the harness boots: the routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  definePlugin,
  NextlyError,
  text,
  type PluginDefinition,
} from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { LAYOUTS_SLUG } from "../collections/layouts";
import { PAGES_SLUG } from "../collections/pages";
import { ensureDefaultLayout } from "../default-layout/ensure-default";
import { PAGE_BUILDER_SETTINGS_SLUG } from "../default-layout/settings-single";
import {
  readLayoutSettings,
  relationId,
  writeLayoutSettings,
} from "../default-layout/store";
import { readLayoutCopy } from "../layout-removal/layout-copy";
import { settleLayoutRemovals } from "../layout-removal/settle";
import { LAYOUT_REMOVAL_CONTEXT_KEY } from "../layout-removal/layout-removal-guard";
import {
  layoutRemovalStore,
  REMOVAL_LEASE_MS,
  type LayoutRemovalStore,
} from "../layout-removal/store";
import { REMOVE_LAYOUT_REFUSAL } from "../layout-removal/words";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";
import { pageBuilder } from "../plugin";

import { PAGE_EDITOR_PERMISSIONS } from "./page-editor-permissions";

const SLUGS = {
  layouts: LAYOUTS_SLUG,
  settings: PAGE_BUILDER_SETTINGS_SLUG,
} as const;

const ORIGIN = "http://localhost";
const CSRF = "c".repeat(64);

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

async function refusalOf(write: Promise<unknown>): Promise<unknown> {
  try {
    await write;
    return undefined;
  } catch (error) {
    return error;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The refusal's message in an error envelope. */
function told(answer: Answer): string {
  const error = answer.body.error as { message?: unknown } | undefined;
  return typeof error?.message === "string" ? error.message : "";
}

/**
 * A plugin that depends on the page builder, which is what lets it reach the
 * page builder's tables through its own `ctx.db`: the test's way to read the
 * fence, and to write the rows a stopped request or a forger would leave.
 */
function probePlugin(holder: Probe): PluginDefinition {
  return definePlugin({
    name: "@test/layout-removal-probe",
    version: "1.0.0",
    nextly: ">=0.0.0",
    dependsOn: { [PAGE_BUILDER_PLUGIN_NAME]: "*" },
    init(ctx) {
      holder.store = layoutRemovalStore(ctx.db, ctx.dialect);
      holder.raced = afterRead =>
        layoutRemovalStore(readsThen(ctx.db, afterRead), ctx.dialect);
    },
  });
}

/** What the probe hands the tests. */
interface Probe {
  store?: LayoutRemovalStore;
  /** A store whose every single-row read runs `afterRead` before it answers. */
  raced?: (afterRead: () => Promise<void>) => LayoutRemovalStore;
}

/**
 * `db`, with `afterRead` run after each single-row read and before its answer
 * is handed back: how a test lands another request's write between a read and
 * the compare-and-set that acts on it.
 */
function readsThen<T extends object>(db: T, afterRead: () => Promise<void>): T {
  const chain = (builder: object): object =>
    new Proxy(builder, {
      get(target, key, receiver) {
        const value: unknown = Reflect.get(target, key, receiver);
        if (typeof value !== "function") return value;
        if (key === "first") {
          return async (...args: unknown[]) => {
            const row: unknown = await Reflect.apply(value, target, args);
            await afterRead();
            return row;
          };
        }
        return (...args: unknown[]) => {
          const next: unknown = Reflect.apply(value, target, args);
          return typeof next === "object" && next !== null ? chain(next) : next;
        };
      },
    });
  return new Proxy(db, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (key !== "select" || typeof value !== "function") return value;
      return (...args: unknown[]) =>
        chain(Reflect.apply(value, target, args) as object);
    },
  });
}

/** A plugin adding its own field to Layouts, as any plugin may. */
function taglinePlugin(): PluginDefinition {
  return definePlugin({
    name: "@test/layout-tagline",
    version: "1.0.0",
    nextly: ">=0.0.0",
    dependsOn: { [PAGE_BUILDER_PLUGIN_NAME]: "*" },
    contributes: {
      extend: [{ target: LAYOUTS_SLUG, fields: [text({ name: "tagline" })] }],
    },
  });
}

describe.each(getConfiguredTestDialects())(
  "Remove Layout (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;
    const probe: Probe = {};

    afterEach(async () => {
      await current?.destroy();
      current = undefined;
      probe.store = undefined;
      probe.raced = undefined;
    });

    function fence(): LayoutRemovalStore {
      if (probe.store === undefined) throw new Error("the probe did not boot");
      return probe.store;
    }

    function ensure(t: TestNextly) {
      return ensureDefaultLayout({
        nextly: t.nextly,
        slugs: SLUGS,
        pagesSlug: "pages",
        removals: fence(),
        warn: () => {},
      });
    }

    async function boot(
      extra: readonly PluginDefinition[] = []
    ): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        plugins: [pageBuilder(), probePlugin(probe), ...extra],
        seedPublic: true,
      });
      // The boot waited for its own seed, so the default is settled here.
      await ensure(current);
      return current;
    }

    async function layout(
      t: TestNextly,
      title: string,
      slug: string,
      status: "published" | "draft" = "published"
    ): Promise<string> {
      const created = await t.nextly.create({
        collection: LAYOUTS_SLUG,
        data: { title, slug, areas: [], status },
        overrideAccess: true,
      });
      return String(created.item.id);
    }

    async function page(
      t: TestNextly,
      title: string,
      data: Record<string, unknown>
    ): Promise<string> {
      const created = await t.nextly.create({
        collection: PAGES_SLUG,
        data: { title, slug: title.toLowerCase(), ...data },
        overrideAccess: true,
      });
      return String(created.item.id);
    }

    async function layoutRow(
      t: TestNextly,
      id: string
    ): Promise<Record<string, unknown> | undefined> {
      const found = await t.nextly.find({
        collection: LAYOUTS_SLUG,
        where: { id: { equals: id } },
        status: "all",
        limit: 1,
        depth: 0,
        overrideAccess: true,
      });
      return found.items[0] as Record<string, unknown> | undefined;
    }

    function settingsOf(t: TestNextly) {
      return readLayoutSettings(t.nextly, SLUGS);
    }

    async function person(t: TestNextly, name: string): Promise<string> {
      const created = await t.nextly.users.create({
        email: `${name}@example.com`,
        password: "Password123!",
        data: { name, isActive: true },
      });
      return created.item.id;
    }

    async function sessionOf(t: TestNextly, userId: string): Promise<string> {
      const user = await t.nextly.users.findByID({ id: userId });
      if (user === null) throw new Error(`no user ${userId}`);
      const token = await signAccessToken(
        buildClaims({
          userId,
          email: user.email,
          name: user.name ?? "",
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      return `nextly_session=${token}`;
    }

    /** The instance's first user, its super admin, and a session for them. */
    async function owner(t: TestNextly) {
      const id = await person(t, "owner");
      return { id, cookie: await sessionOf(t, id) };
    }

    /** POST core's all-languages lifecycle route for one Layout, as the owner. */
    async function allLanguages(
      cookie: string,
      id: string,
      verb: "publish-all" | "unpublish-all"
    ): Promise<Answer> {
      const handlers = createDynamicHandlers();
      const path = ["collections", LAYOUTS_SLUG, "entries", id, verb];
      const response = await handlers.POST(
        new Request(`${ORIGIN}/api/${path.join("/")}`, {
          method: "POST",
          headers: {
            cookie: `${cookie}; nextly_csrf=${CSRF}`,
            "x-csrf-token": CSRF,
            origin: ORIGIN,
            "content-type": "application/json",
          },
          // Every language, whatever each stores now.
          body: JSON.stringify({ _overwrite: true }),
        }),
        { params: Promise.resolve({ params: path }) }
      );
      const text = await response.text();
      return {
        status: response.status,
        body: (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>,
      };
    }

    async function tableOf(t: TestNextly, slug: string): Promise<string> {
      const registry = t.getService("collectionRegistryService") as unknown as {
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      };
      const table = (await registry.getCollectionBySlug(slug))?.tableName;
      if (table === undefined) throw new Error(`no ${slug} table`);
      return table;
    }

    describe("the only way", () => {
      it("refuses a plain delete and a plain unpublish, naming Remove Layout", async () => {
        const t = await boot();
        const other = await layout(t, "Other", "other");

        const deleted = await refusalOf(
          t.nextly.delete({
            collection: LAYOUTS_SLUG,
            id: other,
            overrideAccess: true,
          })
        );
        const unpublished = await refusalOf(
          t.nextly.update({
            collection: LAYOUTS_SLUG,
            id: other,
            data: { status: "draft", _overwrite: true },
            overrideAccess: true,
          })
        );

        expect(messageOf(deleted)).toBe(REMOVE_LAYOUT_REFUSAL);
        expect(messageOf(unpublished)).toBe(REMOVE_LAYOUT_REFUSAL);
        expect((await layoutRow(t, other))?.status).toBe("published");
      });

      it("refuses unpublishing every language at once, the site's default included", async () => {
        const t = await boot();
        const { cookie } = await owner(t);
        const other = await layout(t, "Other", "other");
        const fallback = String((await settingsOf(t)).defaultLayout);

        // Core runs the Layout's hooks for a move of every language, so the
        // guards that refuse a plain unpublish refuse this one too.
        const unpublished = await allLanguages(cookie, other, "unpublish-all");
        const defaultUnpublished = await allLanguages(
          cookie,
          fallback,
          "unpublish-all"
        );

        expect(unpublished.status, JSON.stringify(unpublished.body)).toBe(409);
        expect(told(unpublished)).toBe(REMOVE_LAYOUT_REFUSAL);
        expect(
          defaultUnpublished.status,
          JSON.stringify(defaultUnpublished.body)
        ).toBe(409);
        expect((await layoutRow(t, other))?.status).toBe("published");
        expect((await layoutRow(t, fallback))?.status).toBe("published");
      });

      it("lets an edit that unpublishes nothing through", async () => {
        const t = await boot();
        const other = await layout(t, "Other", "other");

        await t.nextly.update({
          collection: LAYOUTS_SLUG,
          id: other,
          data: { title: "Renamed", status: "published", _overwrite: true },
          overrideAccess: true,
        });

        expect((await layoutRow(t, other))?.title).toBe("Renamed");
      });

      it("refuses a delete carrying a token a forged row holds, written straight to the table", async () => {
        const t = await boot();
        const other = await layout(t, "Other", "other");
        const copy = await readLayoutCopy(t.nextly, LAYOUTS_SLUG, other);
        const forged = "forged00-0000-4000-8000-000000000000";
        await fence().mark({
          layoutId: other,
          action: "delete",
          token: forged,
          startedBy: null,
          now: new Date(),
        });
        await fence().advance({
          layoutId: other,
          token: forged,
          from: "marked",
          to: "checked",
        });
        await fence().advance({
          layoutId: other,
          token: forged,
          from: "checked",
          to: "final",
          set: { copy: copy?.copy ?? null, copyVersion: copy?.version ?? null },
        });

        // Without the token, the row alone admits nothing.
        const plain = await refusalOf(
          t.nextly.delete({
            collection: LAYOUTS_SLUG,
            id: other,
            overrideAccess: true,
          })
        );
        const guessed = await refusalOf(
          t.nextly.delete({
            collection: LAYOUTS_SLUG,
            id: other,
            overrideAccess: true,
            context: { [LAYOUT_REMOVAL_CONTEXT_KEY]: "guessed" },
          })
        );

        expect(messageOf(plain)).toBe(REMOVE_LAYOUT_REFUSAL);
        expect(messageOf(guessed)).toBe(REMOVE_LAYOUT_REFUSAL);
        expect(await layoutRow(t, other)).toBeDefined();
        // The positive control: the row's own token at its final step, with
        // the version unchanged, is exactly what the route's write carries.
        await t.nextly.delete({
          collection: LAYOUTS_SLUG,
          id: other,
          overrideAccess: true,
          context: { [LAYOUT_REMOVAL_CONTEXT_KEY]: forged },
        });
        expect(await layoutRow(t, other)).toBeUndefined();
      });

      it("refuses a scheduled release that unpublishes a Layout at the drain, and keeps the release", async () => {
        const t = await boot();
        const { id: author } = await owner(t);
        const other = await layout(t, "Other", "other");
        const release = await t.nextly.releases.create({
          title: "Take it down",
        });
        await t.nextly.releases.addMember({
          releaseId: release.id,
          scopeKind: "collection",
          scopeSlug: LAYOUTS_SLUG,
          entryId: other,
          locale: null,
          action: "unpublish",
          userId: author,
        });

        const ran = await t.nextly.releases.publishNow({ id: release.id });

        expect(ran.state).toBe("scheduled");
        expect((await layoutRow(t, other))?.status).toBe("published");
      });
    });

    describe("the sweep beside a removal still running", () => {
      const token = "running0-0000-4000-8000-000000000000";
      const past = () => new Date(Date.now() + REMOVAL_LEASE_MS + 60_000);

      async function leftAtChecked(id: string): Promise<void> {
        await fence().mark({
          layoutId: id,
          action: "delete",
          token,
          startedBy: null,
          now: new Date(),
        });
        await fence().advance({
          layoutId: id,
          token,
          from: "marked",
          to: "checked",
        });
      }

      function sweep(t: TestNextly, store: LayoutRemovalStore) {
        return settleLayoutRemovals({
          nextly: t.nextly,
          slugs: SLUGS,
          pagesSlug: PAGES_SLUG,
          store,
          warn: () => {},
          now: past,
        });
      }

      it("clears a row left at checked once its lease is past", async () => {
        const t = await boot();
        const other = await layout(t, "Other", "other");
        await leftAtChecked(other);

        await sweep(t, fence());

        expect(await fence().removalOf(other)).toBeNull();
      });

      it("is not taken over by a later removal when its lease is renewed after that removal read it", async () => {
        const t = await boot();
        const other = await layout(t, "Other", "other");
        await leftAtChecked(other);
        // Past a second, so the renewal moves `updatedAt` on every database.
        await new Promise(resolve => setTimeout(resolve, 1100));
        let renewed = false;
        if (probe.raced === undefined)
          throw new Error("the probe did not boot");
        const later = probe.raced(async () => {
          if (renewed) return;
          renewed = true;
          // The running removal renews its lease between the later removal's
          // read of the row and its takeover.
          await fence().renew(other, token, "checked");
        });

        const outcome = await later.mark({
          layoutId: other,
          action: "delete",
          token: "later000-0000-4000-8000-000000000000",
          startedBy: null,
          now: past(),
        });

        expect(outcome.kind).toBe("busy");
        expect(await fence().removalOf(other)).toMatchObject({
          step: "checked",
          token,
        });
      });

      it("leaves a row that moved on after the sweep read it", async () => {
        const t = await boot();
        const other = await layout(t, "Other", "other");
        await leftAtChecked(other);
        const store = fence();
        // The removal finishes its scan and moves on between the sweep's read
        // and its clear.
        const racing: LayoutRemovalStore = {
          ...store,
          unsettled: async () => {
            const read = await store.unsettled();
            await store.advance({
              layoutId: other,
              token,
              from: "checked",
              to: "final",
            });
            return read;
          },
        };

        await sweep(t, racing);

        expect(await fence().removalOf(other)).toMatchObject({
          step: "final",
          token,
        });
      });
    });

    describe("the repair after a removal that stopped", () => {
      /** The token of the removal these cases leave stopped. */
      const token = "stopped0-0000-4000-8000-000000000000";

      /** A delete removal taken to its final step, copy and all, then stopped. */
      async function stoppedAtFinal(t: TestNextly, id: string) {
        const copy = await readLayoutCopy(t.nextly, LAYOUTS_SLUG, id);
        await fence().mark({
          layoutId: id,
          action: "delete",
          token,
          startedBy: null,
          now: new Date(),
        });
        await fence().advance({
          layoutId: id,
          token,
          from: "marked",
          to: "checked",
        });
        await fence().advance({
          layoutId: id,
          token,
          from: "checked",
          to: "final",
          set: { copy: copy?.copy ?? null, copyVersion: copy?.version ?? null },
        });
      }

      /**
       * The same, then its delete exactly as the route makes it: the state a
       * process that exited after the delete leaves.
       */
      async function deletedThenStopped(t: TestNextly, id: string) {
        await stoppedAtFinal(t, id);
        await t.nextly.delete({
          collection: LAYOUTS_SLUG,
          id,
          overrideAccess: true,
          context: { [LAYOUT_REMOVAL_CONTEXT_KEY]: token },
        });
      }

      it("finishes a restore that stopped after its create, with one restored Layout and the default on it", async () => {
        const t = await boot();
        const other = await layout(t, "Other", "other");
        await deletedThenStopped(t, other);
        await writeLayoutSettings(
          t.nextly,
          SLUGS,
          await readLayoutSettings(t.nextly, SLUGS),
          { defaultLayout: other }
        );
        /** The Layouts titled as the deleted one, other than the deleted id. */
        const restoredOnes = async () =>
          (
            await t.nextly.find({
              collection: LAYOUTS_SLUG,
              where: { title: { equals: "Other" } },
              status: "all",
              limit: 10,
              depth: 0,
              overrideAccess: true,
            })
          ).items.filter(row => relationId(row) !== other);
        // The process stops once the restored Layout is created: the next
        // read of the settings, the one before the default is pointed at it,
        // fails.
        let stopped = false;
        t.hooks.register(
          "afterRead",
          `single:${PAGE_BUILDER_SETTINGS_SLUG}`,
          async () => {
            if (stopped || (await restoredOnes()).length === 0) return;
            stopped = true;
            throw new Error("the process stopped");
          }
        );

        await expect(ensure(t)).rejects.toThrow();
        expect(stopped).toBe(true);
        await settleLayoutRemovals({
          nextly: t.nextly,
          slugs: SLUGS,
          pagesSlug: PAGES_SLUG,
          store: fence(),
          warn: () => {},
          now: () => new Date(Date.now() + 10 * 60_000),
        });

        const restored = await restoredOnes();
        expect(restored).toHaveLength(1);
        expect((await settingsOf(t)).defaultLayout).toBe(
          relationId(restored[0])
        );
        expect(await fence().removalOf(other)).toMatchObject({
          step: "removed",
          copy: null,
        });
      });

      it("falls back to the seed when the Layout a stopped restore recorded was deleted since", async () => {
        const t = await boot();
        const seed = String((await settingsOf(t)).seededLayout);
        const other = await layout(t, "Other", "other");
        await deletedThenStopped(t, other);
        await writeLayoutSettings(
          t.nextly,
          SLUGS,
          await readLayoutSettings(t.nextly, SLUGS),
          { defaultLayout: other }
        );
        const restoredOnes = async () =>
          (
            await t.nextly.find({
              collection: LAYOUTS_SLUG,
              where: { title: { equals: "Other" } },
              status: "all",
              limit: 10,
              depth: 0,
              overrideAccess: true,
            })
          ).items.filter(row => relationId(row) !== other);
        // The first repair stops once the restored Layout is created and
        // recorded, before it points the default at it.
        let stopped = false;
        t.hooks.register(
          "afterRead",
          `single:${PAGE_BUILDER_SETTINGS_SLUG}`,
          async () => {
            if (stopped || (await restoredOnes()).length === 0) return;
            stopped = true;
            throw new Error("the process stopped");
          }
        );
        await expect(ensure(t)).rejects.toThrow();
        const recorded = (await fence().removalOf(other))?.copy?.restoredAs;
        expect(recorded).toBeDefined();
        // The restored Layout is deleted before anything resumes, past every
        // hook.
        await t.adapter.delete(await tableOf(t, LAYOUTS_SLUG), {
          and: [{ column: "id", op: "=", value: recorded }],
        });

        expect(await ensure(t)).toBe("repointed");

        expect((await settingsOf(t)).defaultLayout).toBe(seed);
        expect(await fence().removalOf(other)).toMatchObject({
          step: "removed",
          copy: null,
        });
      });

      it("falls back to the seed when the Layout a stopped restore recorded was unpublished since", async () => {
        const t = await boot();
        const seed = String((await settingsOf(t)).seededLayout);
        const other = await layout(t, "Other", "other");
        await deletedThenStopped(t, other);
        await writeLayoutSettings(
          t.nextly,
          SLUGS,
          await readLayoutSettings(t.nextly, SLUGS),
          { defaultLayout: other }
        );
        const restoredOnes = async () =>
          (
            await t.nextly.find({
              collection: LAYOUTS_SLUG,
              where: { title: { equals: "Other" } },
              status: "all",
              limit: 10,
              depth: 0,
              overrideAccess: true,
            })
          ).items.filter(row => relationId(row) !== other);
        // The first repair stops once the restored Layout is created and
        // recorded, before it points the default at it.
        let stopped = false;
        t.hooks.register(
          "afterRead",
          `single:${PAGE_BUILDER_SETTINGS_SLUG}`,
          async () => {
            if (stopped || (await restoredOnes()).length === 0) return;
            stopped = true;
            throw new Error("the process stopped");
          }
        );
        await expect(ensure(t)).rejects.toThrow();
        const recorded = (await fence().removalOf(other))?.copy?.restoredAs;
        expect(recorded).toBeDefined();
        // The restored Layout is unpublished before anything resumes, past
        // every hook: it still exists, but can't be a default.
        await t.adapter.update(
          await tableOf(t, LAYOUTS_SLUG),
          { status: "draft" },
          { and: [{ column: "id", op: "=", value: recorded }] }
        );

        expect(await ensure(t)).toBe("repointed");

        expect((await settingsOf(t)).defaultLayout).toBe(seed);
        expect(await fence().removalOf(other)).toMatchObject({
          step: "removed",
          copy: null,
        });
      });

      it("falls back to the seed when the Layout a stopped restore recorded is unpublished after the resume checked it", async () => {
        const t = await boot();
        const seed = String((await settingsOf(t)).seededLayout);
        const other = await layout(t, "Other", "other");
        await deletedThenStopped(t, other);
        await writeLayoutSettings(
          t.nextly,
          SLUGS,
          await readLayoutSettings(t.nextly, SLUGS),
          { defaultLayout: other }
        );
        const restoredOnes = async () =>
          (
            await t.nextly.find({
              collection: LAYOUTS_SLUG,
              where: { title: { equals: "Other" } },
              status: "all",
              limit: 10,
              depth: 0,
              overrideAccess: true,
            })
          ).items.filter(row => relationId(row) !== other);
        // The first repair stops once the restored Layout is created and
        // recorded, before it points the default at it.
        let stopped = false;
        t.hooks.register(
          "afterRead",
          `single:${PAGE_BUILDER_SETTINGS_SLUG}`,
          async () => {
            if (stopped || (await restoredOnes()).length === 0) return;
            stopped = true;
            throw new Error("the process stopped");
          }
        );
        await expect(ensure(t)).rejects.toThrow();
        const recorded = (await fence().removalOf(other))?.copy?.restoredAs;
        expect(recorded).toBeDefined();
        // Another removal unpublishes the recorded Layout, past every hook,
        // right after the resume reads it as published: between the resume's
        // check and its write of the default.
        let unpublished = false;
        // A list read hands the hook every row it read.
        t.hooks.register("afterRead", LAYOUTS_SLUG, async context => {
          const rows = (context as { data?: unknown }).data;
          const readIt =
            Array.isArray(rows) &&
            rows.some(row => relationId(row) === recorded);
          if (unpublished || !readIt) return;
          unpublished = true;
          await t.adapter.update(
            await tableOf(t, LAYOUTS_SLUG),
            { status: "draft" },
            { and: [{ column: "id", op: "=", value: recorded }] }
          );
        });

        expect(await ensure(t)).toBe("repointed");

        expect(unpublished).toBe(true);
        expect((await settingsOf(t)).defaultLayout).toBe(seed);
        expect(await fence().removalOf(other)).toMatchObject({
          step: "removed",
          copy: null,
        });
      });

      it("settles a check after the write that stops at its page budget, which no later sweep would get past", async () => {
        const t = await boot();
        const other = await layout(t, "Other", "other");
        for (const title of ["One", "Two", "Three"]) {
          await page(t, title, { status: "published" });
        }
        await deletedThenStopped(t, other);
        const warned: string[] = [];

        await settleLayoutRemovals({
          nextly: t.nextly,
          slugs: SLUGS,
          pagesSlug: PAGES_SLUG,
          store: fence(),
          warn: message => warned.push(message),
          now: () => new Date(Date.now() + 10 * 60_000),
          // Fewer page reads than the site has published pages.
          budget: 2,
        });

        expect((await fence().removalOf(other))?.settledAt).not.toBeNull();
        expect(warned.some(message => message.includes("budget"))).toBe(true);
      });

      it("has the default repair finish a restore that stopped after its create, before it would fall back to the seed", async () => {
        const t = await boot();
        const other = await layout(t, "Other", "other");
        await deletedThenStopped(t, other);
        await writeLayoutSettings(
          t.nextly,
          SLUGS,
          await readLayoutSettings(t.nextly, SLUGS),
          { defaultLayout: other }
        );
        const restoredOnes = async () =>
          (
            await t.nextly.find({
              collection: LAYOUTS_SLUG,
              where: { title: { equals: "Other" } },
              status: "all",
              limit: 10,
              depth: 0,
              overrideAccess: true,
            })
          ).items.filter(row => relationId(row) !== other);
        // The first repair stops once the restored Layout is created and
        // recorded, before it points the default at it.
        let stopped = false;
        t.hooks.register(
          "afterRead",
          `single:${PAGE_BUILDER_SETTINGS_SLUG}`,
          async () => {
            if (stopped || (await restoredOnes()).length === 0) return;
            stopped = true;
            throw new Error("the process stopped");
          }
        );
        await expect(ensure(t)).rejects.toThrow();
        expect(stopped).toBe(true);

        // The next repair, as startup or the default job runs it, before any
        // sweep has found the row stale.
        expect(await ensure(t)).toBe("restored");

        const restored = await restoredOnes();
        expect(restored).toHaveLength(1);
        expect((await settingsOf(t)).defaultLayout).toBe(
          relationId(restored[0])
        );
        expect(await fence().removalOf(other)).toMatchObject({
          step: "removed",
          copy: null,
        });
      });

      it("keeps the copy when every address a restore could take is taken, and restores once one is free", async () => {
        const t = await boot();
        const other = await layout(t, "Other", "other");
        await deletedThenStopped(t, other);
        // Every address the restore tries: the Layout's own, the numbered
        // ones after it, and the one named for its removal.
        const taken = [
          "other",
          "other-2",
          "other-3",
          "other-4",
          "other-5",
          "other-stopped0",
        ];
        const holders: string[] = [];
        for (const [at, slug] of taken.entries()) {
          holders.push(await layout(t, `Holder ${String(at)}`, slug));
        }
        await writeLayoutSettings(
          t.nextly,
          SLUGS,
          await readLayoutSettings(t.nextly, SLUGS),
          { defaultLayout: other }
        );

        await expect(ensure(t)).rejects.toThrow();
        await settleLayoutRemovals({
          nextly: t.nextly,
          slugs: SLUGS,
          pagesSlug: PAGES_SLUG,
          store: fence(),
          warn: () => {},
          now: () => new Date(Date.now() + 10 * 60_000),
        });

        const kept = await fence().removalOf(other);
        expect(kept?.copy).not.toBeNull();
        expect(kept?.settledAt).toBeNull();

        // An address comes free, and the next repair restores the Layout. Published
        // in the same write, so the live row moves rather than a working draft.
        await t.nextly.update({
          collection: LAYOUTS_SLUG,
          id: String(holders[0]),
          data: { slug: "elsewhere", status: "published", _overwrite: true },
          overrideAccess: true,
        });
        expect(await ensure(t)).toBe("restored");
        const restored = String((await settingsOf(t)).defaultLayout);
        expect(await layoutRow(t, restored)).toMatchObject({
          title: "Other",
          slug: "other",
        });
      });

      it("restores the default from the copy under a new id", async () => {
        const t = await boot();
        const other = await layout(t, "Other", "other");
        await deletedThenStopped(t, other);
        await writeLayoutSettings(
          t.nextly,
          SLUGS,
          await readLayoutSettings(t.nextly, SLUGS),
          { defaultLayout: other }
        );

        expect(await ensure(t)).toBe("restored");

        const restored = String((await settingsOf(t)).defaultLayout);
        expect(restored).not.toBe(other);
        expect(await layoutRow(t, restored)).toMatchObject({
          title: "Other",
          status: "published",
        });
        // Once: a second run finds a usable default and restores nothing.
        expect(await ensure(t)).toBe("kept");
      });

      it("keeps another plugin's fields on the Layout it restores", async () => {
        const t = await boot([taglinePlugin()]);
        const created = await t.nextly.create({
          collection: LAYOUTS_SLUG,
          data: {
            title: "Other",
            slug: "other",
            areas: [],
            status: "published",
            tagline: "Made for landing pages",
          },
          overrideAccess: true,
        });
        const other = String(created.item.id);
        await deletedThenStopped(t, other);
        await writeLayoutSettings(
          t.nextly,
          SLUGS,
          await readLayoutSettings(t.nextly, SLUGS),
          { defaultLayout: other }
        );

        expect(await ensure(t)).toBe("restored");

        const restored = String((await settingsOf(t)).defaultLayout);
        expect(await layoutRow(t, restored)).toMatchObject({
          title: "Other",
          tagline: "Made for landing pages",
          status: "published",
        });
      });

      it("never writes a copy over a Layout that still exists", async () => {
        const t = await boot();
        const seed = String((await settingsOf(t)).seededLayout);
        // An unpublished Layout whose delete removal stopped at its final
        // step, before the delete: its row holds a copy, and the Layout is
        // still there. The default names it, so the default is unusable.
        const other = await layout(t, "Other", "other", "draft");
        await stoppedAtFinal(t, other);
        await writeLayoutSettings(
          t.nextly,
          SLUGS,
          await readLayoutSettings(t.nextly, SLUGS),
          { defaultLayout: other }
        );
        const count = (
          await t.nextly.find({
            collection: LAYOUTS_SLUG,
            status: "all",
            limit: 50,
            overrideAccess: true,
          })
        ).items.length;

        expect(await ensure(t)).toBe("repointed");

        expect((await settingsOf(t)).defaultLayout).toBe(seed);
        expect(
          (
            await t.nextly.find({
              collection: LAYOUTS_SLUG,
              status: "all",
              limit: 50,
              overrideAccess: true,
            })
          ).items
        ).toHaveLength(count);
        expect(await layoutRow(t, other)).toMatchObject({
          title: "Other",
          status: "draft",
        });
      });
    });
  }
);
