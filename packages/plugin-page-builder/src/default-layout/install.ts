/**
 * Wiring the site's default header and footer into an installed plugin: the
 * fresh site's starter seed and the first fill.
 *
 * Kept beside the feature rather than inline in the plugin's `init` and
 * `onReady`, so those stay a list of one call per feature and everything this
 * feature resolves at install time is stated in one place.
 *
 * @module default-layout/install
 */
import { COMPONENT_DOCUMENT_FIELD } from "@nextlyhq/blocks-react";
import type { PluginDatabase } from "@nextlyhq/plugin-sdk/schema";

import { COMPONENTS_SLUG } from "../collections/components";
import { PAGES_SLUG } from "../collections/pages";
import { deleteUnplacedComponent } from "../component-delete/system-delete";
import { fenceStore } from "../host-rewrite/fence";
import type { ComponentStore } from "../library-route";
import { storeIsOwn } from "../plugin-definition/options";
import type { SiteHeaderFooter } from "../site-header-footer";

import { ensureDefaultLayout, type EnsureDefaultDeps } from "./ensure-default";
import { fillMarkStore } from "./fill-mark";
import { registerFirstFillHook } from "./first-fill-hook";
import { PAGE_BUILDER_SETTINGS_SLUG } from "./settings-single";
import { starterRecordStore } from "./starter-record";
import type { StarterParts } from "./starter-seed";

/** What the starter seed needs from the installed plugin, the Direct API aside. */
export type DefaultLayoutSetup = Omit<EnsureDefaultDeps, "nextly">;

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
  };
  logger: {
    warn(message: string, meta?: Record<string, unknown>): void;
  };
  db: PluginDatabase;
  dialect: Parameters<typeof starterRecordStore>[1];
}

/**
 * Resolve the slugs and answer what the starter seed needs. RESOLVED slugs: a
 * host may rename the Single or the collections, and a seed holding the
 * declared name would write to one nothing reads.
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
      settings:
        ctx.self.singles[PAGE_BUILDER_SETTINGS_SLUG] ??
        PAGE_BUILDER_SETTINGS_SLUG,
    },
    pagesSlug: ctx.self.collections[PAGES_SLUG] ?? PAGES_SLUG,
    warn: (message, meta) => ctx.logger.warn(message, meta),
    // A site that draws its header and footer in code is seeded nothing: no
    // starter for it to draw twice. Nor is a site whose components live in a
    // collection of its own (`componentReadiness.collection`): the plugin
    // can't know what that collection asks of a row, and writes no content
    // into a collection it does not own.
    ...(options.siteHeaderFooter === "page-builder" &&
    storeIsOwn(options.componentStore)
      ? { starter: starterParts(ctx) }
      : {}),
  };
  // The first header or footer an author publishes takes the starter's place
  // in the site's default, once: only where the plugin draws the header and
  // footer from its own store, the same sites that get the starter.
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
 * Seed the starter once the boot has finished, so a fresh site has its header
 * and footer before its first page is drawn.
 *
 * NOT awaited by the caller, and that is required rather than a shortcut:
 * `onReady` runs inside service registration, before the Direct API will serve,
 * so the seed waits for the boot to finish (`getCachedNextly` shares the boot's
 * own promise) and then runs. Awaiting that from `onReady` would wait on the
 * boot the hook is part of. Every failure is caught and logged, because a throw
 * from `onReady` fails the boot, and the seed sweep runs the same check on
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
    await ensureDefaultLayout({ ...setup, nextly });
  } catch (error) {
    setup.warn(
      "[page-builder] the starter header and footer could not be seeded at start; the jobs sweep will try again",
      { error: error instanceof Error ? error.message : String(error) }
    );
  }
}
