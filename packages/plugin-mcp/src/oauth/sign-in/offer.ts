/**
 * What a person may allow an app at this moment: the collections and Singles
 * they can read, and the levels their own role and the site leave them. The
 * consent page shows exactly this, and the person's answer is held to it.
 *
 * @module oauth/sign-in/offer
 */
import { readableContent, type PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { isWithinLevel, LEVELS, type AccessLevel } from "./ceiling";
import { signInError } from "./errors";

/** A collection or Single a person can read. */
interface Readable {
  readonly slug: string;
  readonly kind: "collection" | "single";
}

/** What a person may allow. */
export interface Offer {
  readonly levels: readonly AccessLevel[];
  /**
   * Why drafts aren't among the levels: the site's AI access setting, or that
   * the person may write drafts nowhere themselves. Null when they are.
   */
  readonly draftsWithheld: "site" | "role" | null;
  /** In the site's own order; empty for a person who can read nothing. */
  readonly content: readonly Readable[];
}

/**
 * Whether the person asking may write drafts in any of `content`.
 *
 * @throws where their permissions can't be read: they are never told their
 *   role can't, on the strength of a question nobody answered
 */
async function mayWriteDrafts(
  ctx: PluginRouteContext,
  content: readonly Readable[]
): Promise<boolean> {
  for (const { slug, kind } of content) {
    // A Single is there already: nobody creates one.
    for (const action of kind === "single"
      ? ["update"]
      : ["create", "update"]) {
      const asked = { anyEntry: true, orThrow: true };
      if (await ctx.caller?.can(action, slug, asked)) return true;
    }
  }
  return false;
}

/**
 * What the person asking may allow now, on a site that leaves `highestLevel`.
 *
 * @throws `MCP_SIGN_IN_TRY_AGAIN` where the site can't say all they can read,
 *   since a part must never be shown, or allowed, as "all", or whether they may
 *   write drafts
 */
export async function offerTo(
  ctx: PluginRouteContext,
  highestLevel: AccessLevel
): Promise<Offer> {
  const { entities: content, complete } =
    ctx.user === null
      ? { entities: [], complete: false }
      : await readableContent({ user: ctx.user });
  if (!complete) throw signInError("MCP_SIGN_IN_TRY_AGAIN", "content-unread");
  let draftsWithheld: Offer["draftsWithheld"] = "site";
  if (isWithinLevel("draft", highestLevel)) {
    try {
      draftsWithheld = (await mayWriteDrafts(ctx, content)) ? null : "role";
    } catch (error) {
      ctx.logger.warn("Whether a person may write drafts can't be read", {
        error: error instanceof Error ? error.message : String(error),
      });
      throw signInError("MCP_SIGN_IN_TRY_AGAIN", "drafts-unread");
    }
  }
  return {
    levels: LEVELS.filter(
      level => level !== "draft" || draftsWithheld === null
    ),
    draftsWithheld,
    content,
  };
}

/** What is read of a collection's record: core's type for it names neither. */
const NAMED_COLLECTION = z.object({
  slug: z.string(),
  labels: z.object({ plural: z.string().nullish() }).nullish(),
});

/** Collections and Singles are listed this many at a time. */
const PER_READ = 100;

/** What the site calls each collection and Single, by its slug. */
async function labelsOf(
  ctx: PluginRouteContext
): Promise<ReadonlyMap<string, string>> {
  const { collections, singles } = ctx.services;
  const labels = new Map<string, string>();
  for (let page = 1, more = true; more; page += 1) {
    const { data, pagination } = await collections.listCollections(
      { page, limit: PER_READ, sortBy: "slug", sortOrder: "asc" },
      // Which collections there are is configuration; what the person may
      // read of them is asked on its own.
      {}
    );
    for (const record of data) {
      const named = NAMED_COLLECTION.safeParse(record).data;
      if (named?.labels?.plural) labels.set(named.slug, named.labels.plural);
    }
    more = data.length > 0 && pagination.hasMore === true;
  }
  for (let offset = 0, more = true; more; ) {
    const { data, total } = await singles.list({ limit: PER_READ, offset });
    for (const { slug, label } of data) labels.set(slug, label ?? "");
    offset += data.length;
    more = data.length > 0 && offset < total;
  }
  return labels;
}

/** `content` with what the site calls each, or its slug where it has no name. */
export async function labelled(
  ctx: PluginRouteContext,
  content: readonly Readable[]
): Promise<(Readable & { readonly label: string })[]> {
  const labels = await labelsOf(ctx);
  return content.map(({ slug, kind }) => ({
    slug,
    kind,
    label: labels.get(slug) || slug,
  }));
}
