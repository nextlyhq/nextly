/**
 * Keeping every copy of the site but the real one out of search: a staging
 * copy (a preview deployment among them), a local one, or a production build
 * served from another host sends `X-Robots-Tag: noindex` with every
 * response, prerendered pages included, from the site's Proxy.
 *
 * A site whose environment isn't `production` is kept out on every host,
 * whatever addresses are set: its environment is core's answer
 * (`ctx.site.read()`), decided from the deploy. On production, every host but
 * the site's production addresses is kept out. Those come from core
 * (`ctx.site.productionAddresses`, which the deploy names in
 * `NEXTLY_PRODUCTION_ADDRESSES`), which win, or else from the SEO settings.
 * With none known, the site's standing decides: a new site with no pages yet
 * is kept out of search until it has an address, while a site that already
 * had pages when this started stays listable, because dropping a live site
 * out of search is the worse error, and its missing address is a problem to
 * fix.
 *
 * The guard runs on every request the Proxy matches, so it reads only what
 * core already holds for each: the settings and the standing are read once
 * and kept, as `stagingGuard` says.
 *
 * @module staging/guard
 */
import type {
  PluginContext,
  PluginProxyHandler,
  SiteEnvironment,
} from "@nextlyhq/plugin-sdk";

import { addNoteOnce, noteKey, readNotes } from "../address-record/store";
import { productionAddressesOf } from "../canonical";
import { keptValue } from "../kept-value";
import { NOT_NOTED, type ProxySeenNotes } from "../redirects/proxy-seen";
import type { ReadRules } from "../resolver/provider";

/**
 * How a site with no production address known is served: `listable` for a
 * site that had pages when the guard first started, `guarded` for one that
 * had none.
 */
export type StagingStanding = "listable" | "guarded";

/** The key of the note that stores the site's standing. */
const STANDING_KEY = noteKey("staging-standing");

/**
 * How old the addresses and the standing read from the database may grow
 * before they are read again, in the background.
 */
const REREAD_MS = 30_000;

/**
 * Whether a request to `origin` is kept out of search: every origin of a
 * site whose environment isn't `production`, whatever addresses are set; on
 * production, any origin but the production addresses where some are known,
 * and every origin of a site standing `guarded` where none are.
 */
export function keptOutOfSearch(
  environment: SiteEnvironment,
  origin: string,
  addresses: readonly string[],
  standing: StagingStanding | undefined
): boolean {
  if (environment !== "production") return true;
  if (addresses.length > 0) return !addresses.includes(origin);
  return standing === "guarded";
}

/** The site's recorded standing, or nothing before it is decided. */
export async function readStanding(
  ctx: PluginContext
): Promise<StagingStanding | undefined> {
  return standingOf(
    (await readNotes(ctx, [STANDING_KEY])).notes.get(STANDING_KEY)
  );
}

/** A stored standing, or nothing where the note names none. */
function standingOf(
  value: string | null | undefined
): StagingStanding | undefined {
  return value === "listable" || value === "guarded" ? value : undefined;
}

/**
 * Whether any page holds an address on the site yet. A stored document is
 * not enough: one of a type with no page of its own, or a draft, holds no
 * address, so each type is walked until a document that holds one is found.
 */
async function hasPages(ctx: PluginContext): Promise<boolean> {
  for (const type of await ctx.publicAddresses.types()) {
    let after: string | undefined;
    do {
      const page = await ctx.publicAddresses.held({ type, after, limit: 100 });
      if (page.items.some(item => item.holds.length > 0)) return true;
      after = page.next;
    } while (after !== undefined);
  }
  return false;
}

/**
 * Decide the site's standing once, the first time this starts, and record
 * it: `listable` where the site already has pages, `guarded` where it has
 * none. A standing already recorded is kept.
 */
export async function decideStanding(
  ctx: PluginContext
): Promise<StagingStanding> {
  const recorded = await readStanding(ctx);
  if (recorded !== undefined) return recorded;
  const standing: StagingStanding = (await hasPages(ctx))
    ? "listable"
    : "guarded";
  // Another process starting at the same moment may record it first: its
  // decision stands.
  return standingOf(await addNoteOnce(ctx, STANDING_KEY, standing)) ?? standing;
}

/** What a production request is judged by where core names no address. */
interface Judged {
  addresses: string[];
  standing: StagingStanding | undefined;
}

/**
 * The settings' production addresses, and the site's standing only where
 * they name none.
 */
async function fromDatabase(
  ctx: PluginContext,
  readRules: ReadRules
): Promise<Judged> {
  const addresses = productionAddressesOf(
    (await readRules(ctx, undefined)).productionAddresses
  );
  return {
    addresses,
    standing: addresses.length > 0 ? undefined : await readStanding(ctx),
  };
}

/** What the Proxy adds to a response kept out of search. */
const NOINDEX = { headers: { "X-Robots-Tag": "noindex" } };

/**
 * The Proxy handler sending `X-Robots-Tag: noindex` from every host of a
 * site that isn't production, and from every host but the site's production
 * addresses on one that is.
 *
 * The environment and core's production addresses are read from the
 * context, which holds both once the site has started, so a request judged
 * by them never reads the database: every request off production, and every
 * one where the deploy names the addresses, which is the setting to use on a
 * production site. Without them, the settings' addresses and the standing
 * are read once, by the first request, and kept: read again in the
 * background every half minute, so no later request waits on the database.
 */
export function stagingGuard(
  readRules: ReadRules,
  seen: ProxySeenNotes = NOT_NOTED
): PluginProxyHandler {
  let latest: PluginContext | undefined;
  const judged = keptValue(
    () =>
      latest === undefined
        ? Promise.resolve<Judged>({ addresses: [], standing: undefined })
        : fromDatabase(latest, readRules),
    REREAD_MS
  );
  return {
    name: "staging-guard",
    async handle(request, ctx) {
      // Noted in the background, so the admin can tell the Proxy runs.
      void seen.note(ctx);
      const origin = new URL(request.url).origin;
      const { environment } = await ctx.site.read();
      const fromCore = ctx.site.productionAddresses;
      if (environment !== "production" || fromCore.length > 0) {
        return keptOutOfSearch(environment, origin, fromCore, undefined)
          ? NOINDEX
          : undefined;
      }
      latest = ctx;
      const { addresses, standing } = await judged.get();
      // Where the answer hangs on a standing the start has not recorded yet,
      // it is not kept: the next request reads again, so a new site is
      // guarded from the moment its standing is. Only until it is decided,
      // in the first moments after a start.
      if (addresses.length === 0 && standing === undefined) judged.forget();
      return keptOutOfSearch(environment, origin, addresses, standing)
        ? NOINDEX
        : undefined;
    },
  };
}
