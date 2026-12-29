/**
 * The first header (or footer) an author publishes takes the starter's place
 * in the site's default, once.
 *
 * ## When
 *
 * Asked after a component is published as a header or footer for the first
 * time (`first-fill-hook`), and it fills that part of the site's default only
 * when every one of these holds:
 *
 * - the part was never filled this way before (`fill-mark`);
 * - the component is not the starter itself;
 * - the site's default for that part is not chosen, or is the starter's own
 *   component while its published content is still what was seeded. A
 *   starter the author edited and published is theirs, and so is any other
 *   component they chose, or None.
 *
 * "Untouched" is the starter record's own rule (`untouchedStarterArea`), the
 * one the editor's "Starter header · edit or replace" tag asks, so the two
 * cannot disagree about which starter is still the seed's.
 *
 * ## The order, and two fills at once
 *
 * The mark is claimed first: its row's unique insert lets exactly one of two
 * racing fills of a part go on, and the other changes nothing. The settings
 * are then written through their one marked write, from the version read, so
 * a header's fill and a footer's landing together each keep the other's
 * choice: a write refused as stale is judged and made again on what is stored
 * then. A failure after the claim removes the mark again, so a later publish
 * can still fill the part. Only once the settings are written is the
 * publisher named to be told, so nobody is told of a fill that has not
 * happened.
 *
 * The starter component is kept, published: it can be chosen again.
 *
 * @module default-layout/first-fill
 */
import { sitePartDefaults } from "@nextlyhq/blocks-engine";

import { retryOnStale } from "../stale-retry";

import type { FillMarkStore } from "./fill-mark";
import type { StarterArea } from "./seed-names";
import {
  untouchedStarterArea,
  type StarterComponents,
  type StarterRecordStore,
} from "./starter-record";
import {
  readLayoutSettings,
  writeSitePartDefault,
  type DefaultLayoutDirectApi,
  type DefaultLayoutSlugs,
  type LayoutSettings,
} from "./store";

/** What a fill needs from the installed plugin. */
export interface FirstFillDeps {
  readonly nextly: DefaultLayoutDirectApi;
  readonly slugs: DefaultLayoutSlugs;
  /** The RESOLVED collection components are stored in. */
  readonly components: string;
  /** The field of a component row holding its document. */
  readonly componentField: string;
  readonly marks: FillMarkStore;
  readonly starter: Pick<StarterRecordStore, "read">;
}

/** The component just published as a header or footer, and who published it. */
export interface PublishedAs {
  readonly id: string;
  readonly area: StarterArea;
  /** The user who published it, who is told. */
  readonly by: string;
}

/**
 * Fill `published.area` of the default with `published.id` when the module
 * docblock's conditions hold, answering whether it did.
 */
export async function fillDefaultOnFirstPublish(
  deps: FirstFillDeps,
  published: PublishedAs
): Promise<boolean> {
  const { area } = published;
  if ((await deps.marks.read())[area] !== undefined) return false;
  const record = await deps.starter.read();
  const starter = record === null || record === "made" ? null : record;
  if (starter !== null && isStarter(starter, published.id)) return false;
  return fillPartDefault(deps, published, starter);
}

/**
 * Fill the site's default for `published.area` with `published.id`: while
 * the site's default for that part is not chosen, or is the starter's own
 * component, untouched. A default the author chose, None among them, is
 * theirs. The mark is claimed first and released on any failure; the
 * settings write is made from the read it was judged on, so a choice landing
 * meanwhile refuses it.
 */
async function fillPartDefault(
  deps: FirstFillDeps,
  published: PublishedAs,
  starter: StarterComponents | null
): Promise<boolean> {
  const { area } = published;
  const settings = await readLayoutSettings(deps.nextly, deps.slugs);
  if (!(await partIsOpen(deps, settings, area, starter))) return false;
  if (!(await deps.marks.claim(area, published.id))) return false;
  let filled: boolean;
  try {
    // From the settings as read: a write refused as stale (the other part's
    // fill landing at once) is judged and made again on what is stored then.
    filled = await retryOnStale(
      async () => readLayoutSettings(deps.nextly, deps.slugs),
      async read => {
        if (!(await partIsOpen(deps, read, area, starter))) return false;
        await writeSitePartDefault(deps.nextly, deps.slugs, read, area, {
          kind: "component",
          id: published.id,
        });
        return true;
      },
      { read: settings }
    );
  } catch (error) {
    await deps.marks.release(area, published.id).catch(() => undefined);
    throw error;
  }
  if (!filled) {
    await deps.marks.release(area, published.id);
    return false;
  }
  await deps.marks
    .announce(area, published.id, published.by)
    .catch(() => undefined);
  return true;
}

/**
 * Whether the site's default for `area` is the fill's to take: not chosen,
 * or the starter's own component with its seeded content.
 */
async function partIsOpen(
  deps: FirstFillDeps,
  settings: LayoutSettings,
  area: StarterArea,
  starter: StarterComponents | null
): Promise<boolean> {
  const chosen = sitePartDefaults(settings.parts, null)[area];
  if (chosen === null) return true;
  if (chosen.kind === "none" || starter === null) return false;
  if (starter[area].id !== chosen.id) return false;
  const content = await publishedContentOf(deps, chosen.id);
  return untouchedStarterArea(starter, chosen.id, content) === area;
}

/** Whether `id` is one of the starter's own components. */
function isStarter(
  starter: { readonly [A in StarterArea]: { readonly id: string } },
  id: string
): boolean {
  return starter.header.id === id || starter.footer.id === id;
}

/** A component's published document, or undefined when it has none. */
async function publishedContentOf(
  deps: FirstFillDeps,
  id: string
): Promise<unknown> {
  const found = await deps.nextly.find({
    collection: deps.components,
    where: { id: { equals: id } },
    status: "published",
    limit: 1,
    depth: 0,
    overrideAccess: true,
  });
  const row = found.items[0] as Record<string, unknown> | undefined;
  return row?.[deps.componentField];
}
