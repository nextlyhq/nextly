/**
 * Wiring the default Layout into an installed plugin.
 *
 * Kept beside the feature rather than inline in the plugin's `init` and
 * `onReady`, so those stay a list of one call per feature and everything this
 * feature resolves at install time is stated in one place.
 *
 * @module default-layout/install
 */
import { COMPONENT_DOCUMENT_FIELD } from "@nextlyhq/blocks-react";
import type {
  BeforeOperationHandler,
  FieldRewriteRequest,
  FieldRewriteResult,
} from "@nextlyhq/plugin-sdk";
import type { PluginDatabase } from "@nextlyhq/plugin-sdk/schema";

import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { PAGES_SLUG } from "../collections/pages";
import { deleteUnplacedComponent } from "../component-delete/system-delete";
import { fenceStore } from "../host-rewrite/fence";
import { registerLayoutRemovalGuard } from "../layout-removal/layout-removal-guard";
import { registerPageReferenceGuard } from "../layout-removal/page-reference-guard";
import { fenceOnExecutor, layoutRemovalStore } from "../layout-removal/store";
import type { ComponentStore } from "../library-route";
import { storeIsOwn } from "../plugin-definition/options";
import type { SiteHeaderFooter } from "../site-header-footer";

import {
  carriedPartsForSet,
  carryOverMark,
  type CarryOverParts,
} from "./carry-over";
import { carryOverProblemStore } from "./carry-over-problem";
import { registerDefaultLayoutGuard } from "./default-layout-guard";
import { emptySeedMark, type EmptySeedParts } from "./empty-seed";
import { registerEmptySeedWriteHook } from "./empty-seed-write";
import type { EnsureDefaultDeps } from "./ensure-default";
import { fillMarkStore } from "./fill-mark";
import { registerFirstFillHook } from "./first-fill-hook";
import { setsPass } from "./sets-pass";
import { registerSetsRetirement } from "./sets-retirement";
import { PAGE_BUILDER_SETTINGS_SLUG } from "./settings-single";
import { starterRecordStore } from "./starter-record";
import type { StarterParts } from "./starter-seed";

/**
 * What the repair needs from the installed plugin, the Direct API aside, with
 * what the move of pages off the empty seed writes with, always.
 */
export type DefaultLayoutSetup = Omit<
  EnsureDefaultDeps,
  "nextly" | "emptySeed" | "carryOver"
> & {
  readonly emptySeed: EmptySeedParts;
  readonly carryOver: CarryOverParts;
};

/** The parts of the plugin context this wiring reads, named structurally. */
interface InstallContext {
  self: {
    collections: Record<string, string | undefined>;
    singles: Record<string, string | undefined>;
  };
  hooks: {
    on(
      type: string,
      collection: string,
      handler: (context: unknown) => unknown
    ): void;
    onBeforeOperation(
      collection: string,
      handler: BeforeOperationHandler
    ): void;
  };
  logger: {
    warn(message: string, meta?: Record<string, unknown>): void;
    info(message: string, meta?: Record<string, unknown>): void;
  };
  db: PluginDatabase;
  dialect: Parameters<typeof layoutRemovalStore>[1];
  services: {
    collections: {
      rewriteField(
        request: FieldRewriteRequest,
        opts: { as: "system" }
      ): Promise<FieldRewriteResult>;
    };
  };
}

/**
 * Resolve the slugs, register the guards on the Layouts collection, and answer
 * what the repair needs. RESOLVED slugs: a host may rename the Layouts
 * collection or the Single, and a guard holding the declared name would guard a
 * collection nothing writes to.
 *
 * The default guard is registered first, so a delete or unpublish of the
 * default is told to choose another default before it is told to use Remove
 * Layout: that is what the author has to do either way.
 */
export function installDefaultLayout(
  ctx: InstallContext,
  options: {
    readonly siteHeaderFooter: SiteHeaderFooter;
    /** Where the site's components are stored, as the plugin was told. */
    readonly componentStore: ComponentStore;
  }
): DefaultLayoutSetup {
  const setup: DefaultLayoutSetup = {
    slugs: {
      layouts: ctx.self.collections[LAYOUTS_SLUG] ?? LAYOUTS_SLUG,
      settings:
        ctx.self.singles[PAGE_BUILDER_SETTINGS_SLUG] ??
        PAGE_BUILDER_SETTINGS_SLUG,
    },
    pagesSlug: ctx.self.collections[PAGES_SLUG] ?? PAGES_SLUG,
    removals: layoutRemovalStore(ctx.db, ctx.dialect),
    warn: (message, meta) => ctx.logger.warn(message, meta),
    // The carry-over of the sets to each page's own header and footer, and
    // whether this process has seen it done, which the sets' retirement asks.
    carryOver: {
      mark: carryOverMark(ctx.db, ctx.dialect),
      retirement: { carried: false },
      components: ctx.self.collections[COMPONENTS_SLUG] ?? COMPONENTS_SLUG,
      info: (message, meta) => ctx.logger.info(message, meta),
      // Why the last pass stopped, which the notice route tells site managers.
      problem: carryOverProblemStore(ctx.db, ctx.dialect),
    },
    emptySeed: {
      mark: emptySeedMark(ctx.db, ctx.dialect),
      // As the system, through the service bound to this plugin, so each
      // moved page's history names the Page Builder and no person.
      rewrite: request =>
        ctx.services.collections.rewriteField(request, { as: "system" }),
    },
    // A site that draws its header and footer in code is seeded an empty
    // set: no starter for it to draw twice. So is a site whose components
    // live in a collection of its own (`componentReadiness.collection`): the
    // plugin can't know what that collection asks of a row, and writes no
    // content into a collection it does not own.
    ...(options.siteHeaderFooter === "page-builder" &&
    storeIsOwn(options.componentStore)
      ? { starter: starterParts(ctx) }
      : {}),
  };
  registerDefaultLayoutGuard({ ctx, slugs: setup.slugs, warn: setup.warn });
  // Once carried over, the sets are no longer offered.
  registerSetsRetirement({
    ctx,
    layouts: setup.slugs.layouts,
    pages: setup.pagesSlug,
    retirement: setup.carryOver.retirement,
    started: async executor =>
      (await setup.carryOver.mark.readOn(executor)) !== null,
    partsForSet: async setId => {
      const { getCachedNextly } = await import("@nextlyhq/plugin-sdk");
      return carriedPartsForSet(
        {
          nextly: await getCachedNextly(),
          slugs: { ...setup.slugs, components: setup.carryOver.components },
        },
        setId
      );
    },
  });
  registerLayoutRemovalGuard({
    ctx,
    layouts: setup.slugs.layouts,
    store: () => setup.removals,
    inTransaction: executor => fenceOnExecutor(ctx.db, executor),
    warn: setup.warn,
  });
  // And the page side: no page write puts a page on a Layout being removed.
  registerPageReferenceGuard({
    ctx,
    pages: setup.pagesSlug,
    layouts: setup.slugs.layouts,
    store: () => setup.removals,
    inTransaction: executor => fenceOnExecutor(ctx.db, executor),
    warn: setup.warn,
  });
  // After the page side of the fence, so a write naming the empty seed is
  // judged by the fence as sent and then stored as "Site default".
  registerEmptySeedWriteHook({
    ctx,
    pages: setup.pagesSlug,
    slugs: setup.slugs,
    emptySeed: setup.emptySeed,
    warn: setup.warn,
  });
  // The first header or footer an author publishes fills the seeded default,
  // once: only where the plugin draws the header and footer from its own
  // store, the same sites that get the starter.
  if (setup.starter !== undefined) installFirstFill(ctx, setup);
  return setup;
}

/** Register the fill on the components collection's first publishes. */
function installFirstFill(
  ctx: InstallContext,
  setup: DefaultLayoutSetup
): void {
  const components = ctx.self.collections[COMPONENTS_SLUG] ?? COMPONENTS_SLUG;
  registerFirstFillHook({
    ctx,
    components,
    warn: setup.warn,
    deps: async carried => {
      const { getCachedNextly } = await import("@nextlyhq/plugin-sdk");
      return {
        nextly: carried.nextly ?? (await getCachedNextly()),
        slugs: setup.slugs,
        components,
        componentField: COMPONENT_DOCUMENT_FIELD,
        marks: fillMarkStore(ctx.db, ctx.dialect),
        starter: starterRecordStore(ctx.db, ctx.dialect),
      };
    },
  });
}

/** What a fresh site's seed makes its starter header and footer with. */
function starterParts(ctx: InstallContext): StarterParts {
  const components = ctx.self.collections[COMPONENTS_SLUG] ?? COMPONENTS_SLUG;
  return {
    components,
    record: starterRecordStore(ctx.db, ctx.dialect),
    removeComponent: (nextly, id) =>
      deleteUnplacedComponent(
        { nextly, runs: fenceStore(ctx.db, ctx.dialect), components },
        id
      ),
  };
}

/**
 * Seed the default Layout once the boot has finished, so a fresh site has one
 * before its first page is drawn, and then move pages off the empty seed
 * until that has finished once.
 *
 * NOT awaited by the caller, and that is required rather than a shortcut:
 * `onReady` runs inside service registration, before the Direct API will serve,
 * so the seed waits for the boot to finish (`getCachedNextly` shares the boot's
 * own promise) and then runs. Awaiting that from `onReady` would wait on the
 * boot the hook is part of. Every failure is caught and logged, because a throw
 * from `onReady` fails the boot, and the repair sweep runs the same check on
 * every jobs pass, so a seed that could not run here is not lost.
 */
export function seedDefaultLayoutAtStart(
  setup: DefaultLayoutSetup
): Promise<void> {
  let stop!: () => void;
  const stopped: SeedStop = {
    is: false,
    signal: new Promise<null>(resolve => {
      stop = () => {
        stopped.is = true;
        resolve(null);
      };
    }),
  };
  const run = seedAtStart(setup, stopped);
  lastSeed = { run, stop, warn: setup.warn };
  return run;
}

/**
 * The last start's seed, kept so it can be waited for, with how to stop its
 * wait for the boot and where it says what it does.
 */
let lastSeed:
  | {
      readonly run: Promise<void>;
      readonly stop: () => void;
      readonly warn: DefaultLayoutSetup["warn"];
    }
  | undefined;

/**
 * The seed the last start began, to wait for: it never rejects, since it
 * catches and logs every failure. Undefined before any start has seeded.
 */
export function lastSeedAtStart(): Promise<void> | undefined {
  return lastSeed?.run;
}

/**
 * How long the plugin's teardown waits for the start's seed before it goes
 * on without it. A seed's writes end on their own, so this is a bound for a
 * wait nothing here can see, not a time the seed is expected to take.
 */
export const SEED_TEARDOWN_WAIT_MS = 30_000;

/**
 * End the last start's seed as the plugin is torn down: at a shutdown, a
 * reload, a failed boot's rollback, and a command that booted the site to run
 * a hook, which destroys the plugins and clears the services as soon as the
 * hook returns. A seed left running then writes through services that are
 * gone, fails part way, and cannot remove the starter component it already
 * made; with no starter recorded, the next start seeds another.
 *
 * A seed still waiting for the boot to finish stops waiting and writes
 * nothing: a teardown can be a failed boot's rollback, which waits for this
 * while the boot waits for the rollback. The next start or jobs sweep seeds.
 * A seed already writing is waited for, so it finishes, or fails and removes
 * what it made while the services are still there; for at most
 * {@link SEED_TEARDOWN_WAIT_MS}, so a wait that never ends cannot hold the
 * teardown open, and the log says when it did not finish. Never rejects.
 */
export async function endSeedAtStart(): Promise<void> {
  const seed = lastSeed;
  if (seed === undefined) return;
  seed.stop();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>(resolve => {
    timer = setTimeout(() => resolve(false), SEED_TEARDOWN_WAIT_MS);
  });
  const finished = await Promise.race([seed.run.then(() => true), timedOut]);
  clearTimeout(timer);
  if (!finished) {
    seed.warn(
      "[page-builder] the start's seed of the default header and footer had not finished when the plugin was stopped; if it stops part way, a starter header or footer it made may be left behind",
      { waitedMs: SEED_TEARDOWN_WAIT_MS }
    );
  }
}

/** Whether a teardown stopped the seed's wait for the boot, and its signal. */
interface SeedStop {
  is: boolean;
  readonly signal: Promise<null>;
}

/** {@link seedDefaultLayoutAtStart}'s run, until `stopped` while it waits for the boot. */
async function seedAtStart(
  setup: DefaultLayoutSetup,
  stopped: SeedStop
): Promise<void> {
  try {
    const { getCachedNextly } = await import("@nextlyhq/plugin-sdk");
    // Not asked at all once stopped, since asking can start Nextly. `race`
    // handles a later rejection of the boot's wait too, so a boot that fails
    // after the teardown stopped this leaves no unhandled rejection.
    const nextly = stopped.is
      ? null
      : await Promise.race([stopped.signal, getCachedNextly()]);
    // Torn down before the boot finished: nothing was written.
    if (nextly === null) return;
    await setsPass({ ...setup, nextly });
  } catch (error) {
    setup.warn(
      "[page-builder] the header & footer sets' upkeep and carry-over could not be run at start; the jobs sweep will run it",
      { error: error instanceof Error ? error.message : String(error) }
    );
  }
}
