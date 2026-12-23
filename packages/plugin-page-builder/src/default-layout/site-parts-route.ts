/**
 * `GET` and `PUT /site/parts`: the site's default header and default footer,
 * as Settings' General tab reads and saves them.
 *
 * Both answer only under the site permission (`manage-page-builder-site`),
 * the one Settings' other writes ask, enforced by core before the handler.
 *
 * ## What a save checks before it writes
 *
 * 1. That the caller may also update and publish components: the site's
 *    default is drawn on every page that follows it, so choosing it puts a
 *    component live site-wide, as make-default asks of a Layout.
 * 2. That a part named by a component names one that exists and is
 *    published now: a draft would draw nothing there. None is always
 *    accepted.
 *
 * Both parts are written in one marked write of the settings Single, made
 * from the version the General tab read (`version`), or else this request's
 * own read, so a change saved since refuses the write rather than being
 * overwritten.
 *
 * ## After it writes
 *
 * An unpublish can race the save: it checks whether the component is a site
 * default before this commits, finds it is not, and goes ahead. So the
 * components are read once more after the write; one no longer published
 * refuses the call, and each part this save changed is put back while it
 * still holds this save's choice.
 *
 * @module default-layout/site-parts-route
 */
import {
  PAGE_PARTS,
  sitePartDefaults,
  type PagePart,
} from "@nextlyhq/blocks-engine";
import {
  getCachedNextly,
  NextlyError,
  respondMutation,
  type PluginRouteContext,
  type PluginRoutePermissionScope,
} from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

import { COMPONENTS_SLUG } from "../collections/components";
import { LAYOUTS_SLUG } from "../collections/layouts";
import { readableBy } from "../component-used-on-route";
import {
  SITE_PARTS_ROUTE_PATH,
  sameSitePartChoice,
  type SitePartChoice,
  type SitePartOption,
  type SitePartsRead,
} from "../library-contract";
import {
  SITE_DEFAULTS_ROUTE_PATH,
  type SiteDefaultsRead,
} from "../library-lists-contract";
import {
  componentReadPermission,
  DEFAULT_COMPONENT_STORE,
  type ComponentStore,
} from "../library-route";
import { hostStoreOf, storeIsOwn } from "../plugin-definition/options";
import { MANAGE_SITE_PERMISSION } from "../site-settings";

import { PAGE_BUILDER_SETTINGS_SLUG } from "./settings-single";
import {
  readLayoutSettings,
  relationId,
  sitePartFields,
  writeLayoutSettings,
  type DefaultLayoutDirectApi,
  type DefaultLayoutSlugs,
  type LayoutSettings,
} from "./store";

/** The most components a part's picker lists. */
const SITE_PART_OPTIONS_LIMIT = 200;

/** What the routes read of their context. */
export interface SitePartsRouteContext {
  self: {
    collections: Record<string, string | undefined>;
    singles: Record<string, string | undefined>;
  };
  /** Who asks: a save needs the rights to update and publish components. */
  caller: { can(action: string, resource: string): Promise<boolean> } | null;
  logger: { warn(message: string, meta?: Record<string, unknown>): void };
}

/** The Direct API calls the routes make. */
export type SitePartsDirectApi = Pick<
  DefaultLayoutDirectApi,
  "find" | "findSingle" | "updateSingle"
>;

/** The resolved slugs: a host may rename any of them. */
interface PartsSlugs extends DefaultLayoutSlugs {
  readonly components: string;
}

/**
 * The resolved slugs. The defaults name components of the store the plugin
 * was told (`componentReadiness.collection`), as the page route and the
 * builder read them: a host's own store, or the plugin's Components, under
 * the host's rename.
 */
function slugsOf(
  ctx: Pick<SitePartsRouteContext, "self">,
  store: ComponentStore
): PartsSlugs {
  return {
    layouts: ctx.self.collections[LAYOUTS_SLUG] ?? LAYOUTS_SLUG,
    components:
      hostStoreOf(store) ??
      ctx.self.collections[COMPONENTS_SLUG] ??
      COMPONENTS_SLUG,
    settings:
      ctx.self.singles[PAGE_BUILDER_SETTINGS_SLUG] ??
      PAGE_BUILDER_SETTINGS_SLUG,
  };
}

/** One part's choice as the settings store it, or null where none is made. */
function storedChoice(
  settings: LayoutSettings,
  part: PagePart
): SitePartChoice | null {
  // Read by the rule the live site draws with, with no set to fall back to:
  // what the site itself chose for the part.
  const chosen = sitePartDefaults(settings.parts, null)[part];
  if (chosen === null) return null;
  return chosen.kind === "none"
    ? { kind: "none" }
    : { kind: "component", id: chosen.id };
}

const Choice = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("component"), id: z.string().min(1) }),
  z.strictObject({ kind: z.literal("none") }),
]);

/**
 * The save's body: one part or both, and the settings' version the screen
 * read them at; nothing else.
 */
const SitePartsBody = z
  .strictObject({
    header: Choice.optional(),
    footer: Choice.optional(),
    version: z.string().min(1).optional(),
  })
  .refine(body => body.header !== undefined || body.footer !== undefined);

type SitePartsBodyValue = z.infer<typeof SitePartsBody>;

async function readBody(req: Request): Promise<SitePartsBodyValue> {
  let raw: unknown;
  try {
    raw = JSON.parse(await req.text()) as unknown;
  } catch {
    raw = undefined;
  }
  const parsed = SitePartsBody.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw NextlyError.validation({
    errors: [
      {
        path: "body",
        code: "INVALID_TYPE",
        message: "The request does not name a site header or footer.",
      },
    ],
  });
}

/** Which of `ids` name a component published now, with their titles. */
async function publishedComponents(
  nextly: Pick<SitePartsDirectApi, "find">,
  components: string,
  ids: readonly string[]
): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  const found = new Map<string, string>();
  if (unique.length === 0) return found;
  const rows = await nextly.find({
    collection: components,
    where: { id: { in: unique } },
    status: "published",
    limit: unique.length,
    depth: 0,
    select: { id: true, title: true },
    overrideAccess: true,
  });
  for (const row of rows.items) {
    const id = relationId(row);
    if (id !== null) found.set(id, titleOf(row));
  }
  return found;
}

function titleOf(row: Record<string, unknown>): string {
  return typeof row.title === "string" ? row.title : "";
}

/** The published components marked for `part` ("Use as"), by title. */
async function partOptions(
  nextly: Pick<SitePartsDirectApi, "find">,
  components: string,
  part: PagePart,
  /** Whether the store is the plugin's own, whose "Use as" field marks it. */
  marked: boolean
): Promise<SitePartOption[]> {
  const rows = await nextly.find({
    collection: components,
    // A host's own store has no "Use as": every published component is
    // offered there.
    where: marked ? { area: { equals: part } } : {},
    status: "published",
    limit: SITE_PART_OPTIONS_LIMIT,
    sort: "title",
    depth: 0,
    select: { id: true, title: true },
    overrideAccess: true,
  });
  const options: SitePartOption[] = [];
  for (const row of rows.items) {
    const id = relationId(row);
    if (id !== null) options.push({ id, title: titleOf(row) });
  }
  return options;
}

/**
 * What the General tab shows: each part's choice and its options, the chosen
 * component listed first where the options leave it out (marked for another
 * use, or past the limit), so the picker always shows what is set.
 */
export async function readSiteParts(
  ctx: SitePartsRouteContext,
  nextly: SitePartsDirectApi,
  store: ComponentStore = DEFAULT_COMPONENT_STORE
): Promise<SitePartsRead> {
  const slugs = slugsOf(ctx, store);
  const settings = await readLayoutSettings(nextly, slugs);
  const header = storedChoice(settings, "header");
  const footer = storedChoice(settings, "footer");
  const [headerOptions, footerOptions] = await Promise.all(
    PAGE_PARTS.map(part =>
      partOptions(nextly, slugs.components, part, storeIsOwn(store))
    )
  );
  const chosen = [header, footer].flatMap(choice =>
    choice?.kind === "component" ? [choice.id] : []
  );
  const titles = await chosenTitles(nextly, slugs.components, chosen);
  return {
    header,
    footer,
    ...(settings.rev === undefined ? {} : { version: settings.rev }),
    options: {
      header: withChosen(headerOptions ?? [], header, titles),
      footer: withChosen(footerOptions ?? [], footer, titles),
    },
  };
}

/**
 * Which components are the site's default header and footer, for the
 * Components list's "Site default" mark: each by its id, or null where the
 * part is None, never chosen, or names a component the caller may not read
 * (`readable`, the caller's own read), and both null where the site's own
 * code draws its header and footer. Nothing else of the settings is read out:
 * not the options, the titles or the settings' version, which only Settings
 * asks for under the site permission.
 */
export async function readSiteDefaults(
  ctx: Pick<SitePartsRouteContext, "self">,
  nextly: Pick<SitePartsDirectApi, "findSingle">,
  options: {
    readonly readable: (ids: readonly string[]) => Promise<ReadonlySet<string>>;
    readonly headerFooterInCode: boolean;
    readonly store?: ComponentStore;
  }
): Promise<SiteDefaultsRead> {
  if (options.headerFooterInCode) return { header: null, footer: null };
  const settings = await readLayoutSettings(
    nextly,
    slugsOf(ctx, options.store ?? DEFAULT_COMPONENT_STORE)
  );
  const idOf = (part: PagePart): string | null => {
    const choice = storedChoice(settings, part);
    return choice?.kind === "component" ? choice.id : null;
  };
  const chosen = { header: idOf("header"), footer: idOf("footer") };
  const ids = [chosen.header, chosen.footer].filter(
    (id): id is string => id !== null
  );
  // Asked as the caller, so an id they may not read is never named to them.
  const readable =
    ids.length === 0 ? new Set<string>() : await options.readable(ids);
  const shown = (id: string | null) =>
    id !== null && readable.has(id) ? id : null;
  return { header: shown(chosen.header), footer: shown(chosen.footer) };
}

/**
 * `GET /site/parts/defaults`: the site's default header and footer ids, under
 * the read of the component store, the permission the Components list asks,
 * rather than the site permission Settings asks.
 */
export function siteDefaultsRoute(
  store: ComponentStore = DEFAULT_COMPONENT_STORE,
  /** Whether the site's own code draws its header and footer. */
  headerFooterInCode = false
): {
  method: "GET";
  path: string;
  requiredPermission: (scope: PluginRoutePermissionScope) => string;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
} {
  return {
    method: "GET",
    path: SITE_DEFAULTS_ROUTE_PATH,
    requiredPermission: componentReadPermission(store),
    handler: async (_req, ctx) =>
      Response.json(
        await readSiteDefaults(ctx, await getCachedNextly(), {
          readable: readableBy(ctx, slugsOf(ctx, store).components),
          headerFooterInCode,
          store,
        })
      ),
  };
}

/** The titles of the chosen components, published or not. */
async function chosenTitles(
  nextly: Pick<SitePartsDirectApi, "find">,
  components: string,
  ids: readonly string[]
): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  if (ids.length === 0) return titles;
  const rows = await nextly.find({
    collection: components,
    where: { id: { in: [...new Set(ids)] } },
    status: "all",
    limit: ids.length,
    depth: 0,
    select: { id: true, title: true },
    overrideAccess: true,
  });
  for (const row of rows.items) {
    const id = relationId(row);
    if (id !== null) titles.set(id, titleOf(row));
  }
  return titles;
}

function withChosen(
  options: readonly SitePartOption[],
  choice: SitePartChoice | null,
  titles: ReadonlyMap<string, string>
): SitePartOption[] {
  if (choice?.kind !== "component") return [...options];
  if (options.some(option => option.id === choice.id)) return [...options];
  return [{ id: choice.id, title: titles.get(choice.id) ?? "" }, ...options];
}

/** The parts a save names, in the order the site lists them. */
function namedParts(body: SitePartsBodyValue): PagePart[] {
  return PAGE_PARTS.filter(part => body[part] !== undefined);
}

/** Refuse a save naming a component that is missing or not published. */
function requirePublished(
  body: SitePartsBodyValue,
  published: ReadonlyMap<string, string>
): void {
  for (const part of namedParts(body)) {
    const choice = body[part];
    if (choice?.kind !== "component" || published.has(choice.id)) continue;
    throw NextlyError.conflict({
      reason: "state",
      message: `Only a published component can be the site ${part}. Publish it first.`,
      logContext: { reason: "site-part-unpublished", part },
    });
  }
}

/** The ids of the components a save names. */
function namedIds(body: SitePartsBodyValue): string[] {
  return namedParts(body).flatMap(part => {
    const choice = body[part];
    return choice?.kind === "component" ? [choice.id] : [];
  });
}

/**
 * Save the site's header, footer or both, as the module docblock describes,
 * answering with the read the General tab draws from.
 */
export async function saveSiteParts(
  req: Request,
  ctx: SitePartsRouteContext,
  nextly: SitePartsDirectApi,
  store: ComponentStore = DEFAULT_COMPONENT_STORE
): Promise<Response> {
  const slugs = slugsOf(ctx, store);
  // Preconditions first: nothing below runs for a caller who may not put a
  // component live.
  await requireComponentPublisher(ctx, slugs.components);
  const body = await readBody(req);
  const ids = namedIds(body);
  requirePublished(
    body,
    await publishedComponents(nextly, slugs.components, ids)
  );
  const before = await readLayoutSettings(nextly, slugs);
  const data = Object.assign(
    {},
    ...namedParts(body).map(part => sitePartFields(part, body[part] ?? null))
  ) as Record<string, string | boolean | null>;
  // From the version the screen read, where it sent one, so a change saved
  // since it read refuses this write.
  await writeLayoutSettings(
    nextly,
    slugs,
    body.version === undefined ? before : { ...before, rev: body.version },
    data
  );
  await restoreIfUnpublished(nextly, slugs, ctx, { body, before, ids });
  return respondMutation<SitePartsRead>(
    "Site header and footer saved.",
    await readSiteParts(ctx, nextly, store)
  );
}

/**
 * The post-write check: a component unpublished while it was being made a
 * site default refuses the save, and the parts it changed are put back while
 * the settings still hold what this save wrote.
 */
async function restoreIfUnpublished(
  nextly: SitePartsDirectApi,
  slugs: PartsSlugs,
  ctx: SitePartsRouteContext,
  save: {
    body: SitePartsBodyValue;
    before: LayoutSettings;
    ids: readonly string[];
  }
): Promise<void> {
  const { body, before, ids } = save;
  if (ids.length === 0) return;
  const published = await publishedComponents(nextly, slugs.components, ids);
  if (ids.every(id => published.has(id))) return;
  const latest = await readLayoutSettings(nextly, slugs);
  // Each part on its own: a part another save has changed since is that
  // save's, and one still holding this save's choice goes back.
  const ours = namedParts(body).filter(part =>
    sameSitePartChoice(storedChoice(latest, part), body[part] ?? null)
  );
  const restored =
    ours.length > 0 && (await putBack(nextly, slugs, latest, before, ours));
  ctx.logger.warn(
    "[page-builder] a component was unpublished while it was being made a site default; the save was refused",
    { restored }
  );
  // Said as it is: a part that could not be put back may still name it.
  const leftAsTheyWere = restored || ours.length === 0;
  throw NextlyError.conflict({
    reason: "state",
    message: leftAsTheyWere
      ? "That component stopped being published, so the site header and footer were left as they were."
      : "That component stopped being published while it was saved. Check the site header and footer: they may have changed.",
    logContext: { reason: "site-part-raced-unpublish" },
  });
}

/**
 * Write `parts` back as `before` held them, from `latest`. A change saved in
 * between refuses it; that newer change then owns the parts, and the
 * refusal is answered as the race it is, not as this write's failure.
 */
async function putBack(
  nextly: SitePartsDirectApi,
  slugs: PartsSlugs,
  latest: LayoutSettings,
  before: LayoutSettings,
  parts: readonly PagePart[]
): Promise<boolean> {
  try {
    await writeLayoutSettings(
      nextly,
      slugs,
      latest,
      Object.assign(
        {},
        ...parts.map(part => sitePartFields(part, storedChoice(before, part)))
      ) as Record<string, string | boolean | null>
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Refuse a caller who may not update and publish components: choosing the
 * site's header or footer puts a component live on every page.
 */
async function requireComponentPublisher(
  ctx: SitePartsRouteContext,
  components: string
): Promise<void> {
  const { caller } = ctx;
  if (
    caller !== null &&
    (await caller.can("update", components)) &&
    (await caller.can("publish", components))
  ) {
    return;
  }
  throw NextlyError.forbidden({
    logContext: { reason: "site-parts-needs-component-publish" },
  });
}

/**
 * What a save is told on a site whose own code draws its header and footer
 * (`siteHeaderFooter: "code"`): the code decides them, so the default
 * header and footer are not chosen here.
 */
const SITE_PARTS_IN_CODE =
  "This site's header and footer are set by your developer in the site's code, so they can't be changed here.";

/** The two routes, under the site permission, over the component store. */
export function sitePartsRoutes(
  store: ComponentStore = DEFAULT_COMPONENT_STORE,
  /** Whether the site's own code draws its header and footer. */
  headerFooterInCode = false
): [
  {
    method: "GET";
    path: string;
    requiredPermission: string;
    handler: (req: Request, ctx: SitePartsRouteContext) => Promise<Response>;
  },
  {
    method: "PUT";
    path: string;
    requiredPermission: string;
    handler: (req: Request, ctx: SitePartsRouteContext) => Promise<Response>;
  },
] {
  return [
    {
      method: "GET",
      path: SITE_PARTS_ROUTE_PATH,
      requiredPermission: MANAGE_SITE_PERMISSION,
      handler: async (_req, ctx) =>
        Response.json(await readSiteParts(ctx, await getCachedNextly(), store)),
    },
    {
      method: "PUT",
      path: SITE_PARTS_ROUTE_PATH,
      requiredPermission: MANAGE_SITE_PERMISSION,
      handler: async (req, ctx) => {
        // Refused before anything is read: the site's code draws them.
        if (headerFooterInCode) {
          throw new NextlyError({
            code: "FORBIDDEN",
            publicMessage: SITE_PARTS_IN_CODE,
            logContext: { reason: "site-parts-set-in-code" },
          });
        }
        return saveSiteParts(req, ctx, await getCachedNextly(), store);
      },
    },
  ];
}
