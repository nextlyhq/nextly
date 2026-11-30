/**
 * What publishing a collection's template reaches, answered by its dry run:
 * how many entries the publish gives a page (a first publish) or changes (a
 * later one), where they are served, and whether the caller may set that
 * address.
 *
 * The entries are read inside the dry run's own transaction, after the
 * publish's write and the address claims it made there, before it rolls
 * back: so the number asked is the number the publish makes happen, never a
 * second count.
 *
 * - A first publish reaches the published entries holding their address once
 *   the write has claimed them: one whose address another document holds
 *   waits for it, and is not counted, nor is one its own published design
 *   already serves.
 * - A later publish reaches every entry the template draws: each without a
 *   published own design, drafts included, since a draft shows the template
 *   once it is published.
 *
 * Only entries the caller may read are counted, and only one of those is
 * named in the example, so the answer says nothing of an entry the caller
 * could not open.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/template-publish-reach
 */
import {
  getCachedNextly,
  readableTitleText,
  type PluginCollectionTransaction,
} from "@nextlyhq/plugin-sdk";

import { pathOf } from "../address-claims/claim-key";
import { ENTRY_SLUG_FIELD } from "../address-claims/entry-claims";
import { labelOf, pluralLabelOf } from "../collection-labels";
import { readOrNull } from "../composition-route-kit";
import { titleFieldIn } from "../entries-route";
import { readingAsUser } from "../library-route";

import type { TemplatePublishReach } from "./template-actions-contract";
import type { TemplateActionsContext } from "./template-actions-route";
import { addressSegments } from "./template-addresses";
import { readTemplateRoutingAccess } from "./template-questions-routes";

/** What a publish reaches, read on its own transaction. */
export interface PublishReachReads {
  /**
   * The ids of `collection`'s entries holding their address through its
   * template, as `tx` sees them: those its own published design serves hold
   * their address whatever the template does, and are left out.
   */
  readonly servedEntries: (
    collection: string,
    tx: PluginCollectionTransaction
  ) => Promise<readonly string[]>;
  /**
   * The ids of `collection`'s entries its template draws, as `tx` sees them:
   * every entry without a published own design.
   */
  readonly followingEntries: (
    collection: string,
    tx: PluginCollectionTransaction
  ) => Promise<readonly string[]>;
}

/** The entries a publish reaches, read on its transaction after its write. */
export function reachedEntries(
  reads: PublishReachReads,
  collection: string,
  first: boolean,
  tx: PluginCollectionTransaction
): Promise<readonly string[]> {
  return first
    ? reads.servedEntries(collection, tx)
    : reads.followingEntries(collection, tx);
}

/** How many ids one read of the caller's access asks about. */
const IDS_PER_READ = 200;

/**
 * What the dry run answers of a publish reaching `reached`: counted among the
 * entries the caller may read, with the collection's address, names and the
 * caller's right to set the address.
 */
export async function publishReachOf(
  ctx: TemplateActionsContext,
  input: {
    readonly collection: string;
    readonly first: boolean;
    readonly reached: readonly string[];
    readonly address: string | null;
    readonly storedAddress: string | null;
  }
): Promise<TemplatePublishReach> {
  const record = recordOf(
    await readOrNull(() =>
      ctx.services.collections.getCollection(
        input.collection,
        undefined as never
      )
    )
  );
  const readable = await readableAmong(ctx, input.collection, input.reached);
  const example =
    input.first && input.address !== null && readable[0] !== undefined
      ? await exampleOf(
          ctx,
          input.collection,
          record,
          readable[0],
          input.address
        )
      : undefined;
  const named = record ?? {};
  const labels = recordOf(named.labels);
  const plural =
    pluralLabelOf(named).pluralLabel ?? labelOf(named, input.collection);
  return {
    first: input.first,
    entries: readable.length,
    address: input.address,
    storedAddress: input.storedAddress,
    mayManageRouting: (await readTemplateRoutingAccess(ctx)).mayManageRouting,
    singular:
      typeof labels?.singular === "string" && labels.singular !== ""
        ? labels.singular
        : labelOf(named, input.collection),
    plural,
    ...(example === undefined ? {} : { example }),
  };
}

/**
 * The ids among `ids` the caller may read, in order, read as the caller a
 * batch at a time, by id alone.
 */
async function readableAmong(
  ctx: TemplateActionsContext,
  collection: string,
  ids: readonly string[]
): Promise<string[]> {
  const nextly = await getCachedNextly();
  const reading = await readingAsUser(ctx);
  const readable = new Set<string>();
  for (let from = 0; from < ids.length; from += IDS_PER_READ) {
    const batch = ids.slice(from, from + IDS_PER_READ);
    const found = await readOrNull(() =>
      nextly.find({
        collection,
        where: { id: { in: [...batch] } },
        ...reading,
        status: "all",
        depth: 0,
        limit: batch.length,
        select: { id: true },
      })
    );
    const items = recordOf(found)?.items;
    for (const item of Array.isArray(items) ? items : []) {
      const id = recordOf(item)?.id;
      if (typeof id === "string" || typeof id === "number") {
        readable.add(String(id));
      }
    }
  }
  return ids.filter(id => readable.has(id));
}

/**
 * One entry the publish gives a page, by its title and where: read as the
 * caller, its title field and its slug alone. Nothing where it has no slug.
 */
async function exampleOf(
  ctx: TemplateActionsContext,
  collection: string,
  record: Record<string, unknown> | null,
  id: string,
  address: string
): Promise<{ title: string; path: string } | undefined> {
  const titleField =
    record === null ? undefined : (titleFieldIn(record)?.name ?? undefined);
  const entry = recordOf(
    await readOrNull(async () =>
      (await getCachedNextly()).findByID({
        collection,
        id,
        ...(await readingAsUser(ctx)),
        status: "all",
        depth: 0,
        select: {
          id: true,
          [ENTRY_SLUG_FIELD]: true,
          ...(titleField === undefined ? {} : { [titleField]: true }),
        },
      })
    )
  );
  const slug = entry?.[ENTRY_SLUG_FIELD];
  if (entry === null || typeof slug !== "string" || slug === "") {
    return undefined;
  }
  const title =
    (titleField === undefined
      ? undefined
      : readableTitleText(entry[titleField])) ?? slug;
  // Spelled as the address store spells the address the publish claims:
  // each segment percent-encoded.
  return {
    title,
    path: pathOf({ locale: "", segments: [...addressSegments(address), slug] }),
  };
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}
