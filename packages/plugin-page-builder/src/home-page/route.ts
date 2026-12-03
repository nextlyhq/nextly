/**
 * `/home-page`: which page the site serves at `/`, read (GET) and chosen
 * (POST).
 *
 * ## Who may choose
 *
 * The declared permission, `manage-page-builder-site`, enforced by core
 * before the handler runs, AND the right to update and publish pages. The
 * home page is what every visitor to `/` gets, so choosing it puts a page
 * live at the site's most visited address, and a role that cannot publish
 * a page must not be able to do it this way instead.
 *
 * ## What may be chosen
 *
 * A published page of the Pages collection, or nothing (`null`), which
 * leaves `/` to the site's content route's fallback. A page that does not
 * exist is not found; one that is not published is refused, saying to
 * publish it first (`home-page/service`).
 *
 * A site that serves `/` from its own code (`siteHomePage: "code"`) refuses
 * the choice, so an author is never told a page is home when the site
 * serves something else there.
 *
 * @module home-page/route
 */
import {
  NextlyError,
  respondDoc,
  respondMutation,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { ACTION_HOLDS_IDS_PARAM } from "nextly/config";
import { z } from "nextly/zod";

import { findAsCaller } from "../entry-reads";
import { MANAGE_SITE_PERMISSION } from "../site-settings";

import {
  HOME_PAGE_CANDIDATE_PARAM,
  HOME_PAGE_HOLDS_PATH,
  HOME_PAGE_ROUTE_PATH,
  type HomePageChosen,
  type HomePageRead,
  type HomePageSummary,
} from "./contract";
import type { SiteHomePage } from "./option";
import { homePageId, homePageService, type HomePageDeps } from "./service";
import {
  HOME_PAGE_CHOSEN,
  HOME_PAGE_DELETE_HINT,
  HOME_PAGE_UNPUBLISH_TEXT,
  HOME_PAGE_UNPUBLISH_TITLE,
  HOME_PAGE_CLEARED,
  HOME_PAGE_UNCHANGED,
} from "./words";

/**
 * The request body: the page to set as the homepage, or null for none.
 * Unknown keys are refused rather than dropped, so a typo of the one option
 * never performs a different change than the one meant.
 */
const ChooseBody = z.strictObject({
  page: z.string().min(1).max(255).nullable(),
});

/** What the routes need beyond their request. */
export interface HomePageRouteSetup {
  /** The address store's deps, once the plugin is installed. */
  readonly deps: () => HomePageDeps;
  readonly mode: SiteHomePage;
}

/** The capabilities the routes use, named rather than taken whole. */
type RouteContext = Pick<PluginRouteContext, "user" | "caller" | "services">;

/** A page's text field, or empty. */
function textOf(row: Readonly<Record<string, unknown>>, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

/** Refuse unless the caller is signed in and may read `pages`. */
async function requireReader(ctx: RouteContext, pages: string): Promise<void> {
  if (ctx.user === null || ctx.caller === null)
    throw NextlyError.authRequired();
  if (await ctx.caller.can("read", pages)) return;
  throw NextlyError.forbidden({
    logContext: { reason: "home-page-read-needs-page-read" },
  });
}

/** Refuse unless the caller may update AND publish `pages`. */
async function requirePagePublisher(
  ctx: RouteContext,
  pages: string
): Promise<void> {
  if (
    ctx.user !== null &&
    ctx.caller !== null &&
    (await ctx.caller.can("update", pages)) &&
    (await ctx.caller.can("publish", pages))
  ) {
    return;
  }
  throw NextlyError.forbidden({
    logContext: { reason: "home-page-needs-page-publish" },
  });
}

/**
 * The page `id` as the admin shows it, or null where it is gone or this
 * caller's own reads may not see it: read as the caller, so core's row
 * filters, field rules and read hooks decide what is named, as they do on
 * the Pages API.
 */
async function summaryOf(
  ctx: RouteContext,
  pages: string,
  id: string
): Promise<HomePageSummary | null> {
  const found = await findAsCaller(ctx, {
    collection: pages,
    where: { id: { equals: id } },
    select: { id: true, title: true, slug: true, status: true },
    limit: 1,
  });
  const row = (found.items as Readonly<Record<string, unknown>>[]).find(
    entry => String(entry.id) === id
  );
  return row === undefined
    ? null
    : {
        collection: pages,
        id,
        title: textOf(row, "title"),
        slug: textOf(row, "slug"),
        status: textOf(row, "status"),
      };
}

/** The body, parsed at the boundary. */
async function readBody(req: Request): Promise<z.infer<typeof ChooseBody>> {
  let raw: unknown;
  try {
    raw = JSON.parse(await req.text()) as unknown;
  } catch {
    raw = undefined;
  }
  const parsed = ChooseBody.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw NextlyError.validation({
    errors: [
      {
        path: "page",
        code: "INVALID_TYPE",
        message: "Name the page to make the home page, or null for none.",
      },
    ],
  });
}

/** The most ids one holds read answers: a list page's worth and more. */
const HOLDS_IDS_MAX = 500;

/**
 * The holds on the pages `ids`: the homepage's Delete, with the reason it
 * can't run, and its Unpublish, with the question the admin asks first.
 * Nothing for any other page, and nothing on a site whose code serves `/`.
 */
async function holdsAnswer(
  req: Request,
  ctx: RouteContext,
  setup: HomePageRouteSetup
): Promise<Response> {
  const deps = setup.deps();
  await requireReader(ctx, deps.pages);
  const ids = (new URL(req.url).searchParams.get(ACTION_HOLDS_IDS_PARAM) ?? "")
    .split(",")
    .filter(id => id !== "")
    .slice(0, HOLDS_IDS_MAX);
  const home = setup.mode === "code" ? null : await homePageId(deps);
  const items =
    home === null || !ids.includes(home)
      ? []
      : [
          // The admin draws Delete held with this beside it, as the
          // builder's Pages panel does; a delete sent anyway is refused with
          // the full sentence (`page-claims-hook`).
          { id: home, action: "delete", reason: HOME_PAGE_DELETE_HINT },
          {
            id: home,
            action: "unpublish",
            title: HOME_PAGE_UNPUBLISH_TITLE,
            text: HOME_PAGE_UNPUBLISH_TEXT,
          },
        ];
  return respondDoc({ items });
}

/** The routes: the homepage read, its set, and its holds. */
export function homePageRoutes(setup: HomePageRouteSetup): [
  {
    method: "GET";
    path: string;
    siteWide: false;
    handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
  },
  {
    method: "POST";
    path: string;
    requiredPermission: string;
    handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
  },
  {
    method: "GET";
    path: string;
    siteWide: false;
    handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
  },
] {
  return [
    {
      method: "GET",
      path: HOME_PAGE_ROUTE_PATH,
      // Read as the person asking: the page is named only to someone who may
      // read pages.
      siteWide: false,
      handler: async (req, ctx) => {
        const deps = setup.deps();
        await requireReader(ctx, deps.pages);
        const id = setup.mode === "code" ? null : await homePageId(deps);
        const page = id === null ? null : await summaryOf(ctx, deps.pages, id);
        // The page a surface asks about, read as the person asking reads
        // pages, so it says whether that page may be set.
        const asked = new URL(req.url).searchParams.get(
          HOME_PAGE_CANDIDATE_PARAM
        );
        const candidate =
          asked === null || asked === ""
            ? undefined
            : await summaryOf(ctx, deps.pages, asked);
        return respondDoc<HomePageRead>({
          page,
          mode: setup.mode,
          pages: deps.pages,
          ...(candidate === undefined ? {} : { candidate }),
        });
      },
    },
    {
      method: "POST",
      path: HOME_PAGE_ROUTE_PATH,
      requiredPermission: MANAGE_SITE_PERMISSION,
      handler: async (req, ctx) => {
        const deps = setup.deps();
        // The caller's rights first, then what they asked for: a refusal
        // never says whether a page exists to someone who may not choose.
        await requirePagePublisher(ctx, deps.pages);
        const { page } = await readBody(req);
        // The one path that sets the homepage, which refuses to set one on a
        // site whose `/` is served by its code (clearing it is allowed).
        const change = await homePageService(() => deps, setup.mode).choose(
          page
        );
        const message =
          change.page === null
            ? HOME_PAGE_CLEARED
            : change.page === change.previous
              ? HOME_PAGE_UNCHANGED
              : HOME_PAGE_CHOSEN;
        return respondMutation<HomePageChosen>(message, change);
      },
    },
    {
      method: "GET",
      path: HOME_PAGE_HOLDS_PATH,
      // Read as the person asking: only someone who may read pages learns
      // which one is the homepage.
      siteWide: false,
      handler: (req, ctx) => holdsAnswer(req, ctx, setup),
    },
  ];
}
