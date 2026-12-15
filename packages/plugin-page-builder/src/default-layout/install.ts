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
  const run = seedAtStart(setup);
  lastSeed = run;
  return run;
}

/** The last start's seed, kept so it can be waited for. */
let lastSeed: Promise<void> | undefined;

/**
 * The seed the last start began, to wait for: it never rejects, since it
 * catches and logs every failure. Undefined before any start has seeded.
 */
export function lastSeedAtStart(): Promise<void> | undefined {
  return lastSeed;
}

/** {@link seedDefaultLayoutAtStart}'s run. */
async function seedAtStart(setup: DefaultLayoutSetup): Promise<void> {
  try {
    const { getCachedNextly } = await import("@nextlyhq/plugin-sdk");
    const nextly = await getCachedNextly();
    await setsPass({ ...setup, nextly });
  } catch (error) {
    setup.warn(
      "[page-builder] the header & footer sets' upkeep and carry-over could not be run at start; the jobs sweep will run it",
      { error: error instanceof Error ? error.message : String(error) }
    );
  }
}
