/**
 * The site frame: the site's own header and footer, with its variables,
 * fonts and CSS, drawn around a page written in code, such as an account
 * page, a search page or a shop's product page.
 *
 * ```tsx
 * // src/site.ts: the same object the site's page route is built from.
 * export const pages = { collections: ["pages"], field: "content", layouts: pageBuilderLayouts() };
 * export const { SiteFrame } = createSiteFrame(pages);
 *
 * // app/account/page.tsx
 * export default function Account() {
 *   return <SiteFrame path="/account"><AccountPage /></SiteFrame>;
 * }
 * ```
 *
 * One source with the page route: the frame draws through the route's own
 * drawing (`blocksRouteParts`), with no entry and its children in place of
 * the page's blocks. The header and footer are chosen by the same rule
 * (`regionsFor`), read under the same posture, budget and tags, and drawn
 * with the same landmarks, site sheet, custom CSS and forms. A page written
 * in code is no entry, so a header block bound to the page's fields draws as
 * it does where the field is empty: its fallback, else its own stored value.
 *
 * Settings > Code is not drawn by the frame: code added there can read the
 * address of every page it runs on, and a page written in code may carry a
 * secret in its address (a reset link's token). A site that wants it there
 * keeps `<SiteCode>` in its root layout and lists such pages in its `skip`.
 *
 * @module next-site-frame
 */
import type { StoredPageParts } from "@nextlyhq/blocks-engine";
import { unstable_rethrow } from "next/navigation";
import {
  cachedFind,
  failRenderWhenUnavailable,
  isNextlyUnavailable,
  nextlyTags,
  releaseBoundedRevalidate,
  requireNextlyOnceStarted,
} from "nextly/runtime";
import {
  createElement,
  Fragment,
  type ReactElement,
  type ReactNode,
} from "react";

import { COMPONENT_TAG_COLLECTION } from "./component-source";
import { blocksRouteParts } from "./next-blocks-route";
import type { BlocksPageConfig } from "./next-page-config";
import { readerFor } from "./next-readers";
import {
  skipLinkWords,
  withMainLandmark,
  type MainLandmark,
  type SkipLinkLabel,
} from "./page-landmarks";

/**
 * Which header or footer the frame draws: the site's default (`"default"`,
 * as a page with no choice of its own draws), none (`"none"`), or a published
 * component named by its slug. A slug that names no published component
 * draws the site's default, and the server log names the slug.
 *
 * @experimental
 */
export type SiteFramePart = "default" | "none" | { readonly component: string };

/**
 * What `<SiteFrame>` takes.
 *
 * @experimental
 */
export interface SiteFrameProps {
  /** The page written in code, drawn between the header and the footer. */
  readonly children?: ReactNode;
  /** The header to draw; the site's default where none is given. */
  readonly header?: SiteFramePart;
  /** The footer to draw; the site's default where none is given. */
  readonly footer?: SiteFramePart;
  /** The page's language, as the page route reads it; the route's where none is given. */
  readonly locale?: string;
  /**
   * The content inside one `<main id="main-content" tabindex="-1">`, with a
   * skip link to it first. Where not given, the page route's own `main`
   * decides, off unless it is on: one setting for the route and the frame,
   * so a site whose layout draws its `<main>` never gets a second one.
   */
  readonly main?: boolean;
  /** The page's own address, so the menu marks its link as the current page. */
  readonly path?: string;
  /**
   * What to draw when the frame can't be read (Nextly unavailable, or any
   * other failure of the frame). The frame never takes the page down:
   * - `"draw-content"` (the default): the page's own content, without the
   *   header and footer, and a server log line. A render Next.js keeps
   *   (static, revalidated, or `next build`) is kept for at most a minute,
   *   so the page gets its header back soon after Nextly is back.
   * - `"keep-last-good"`: while the site is serving, a render Next.js keeps
   *   fails instead, so Next.js goes on serving the page's last good
   *   version, header included; where there is none yet (a page never drawn
   *   before), the visitor gets an error page for that moment. `next build`
   *   and a render drawn for one visit draw the content, as above: a build
   *   never fails because Nextly was away.
   */
  readonly whenUnavailable?: "draw-content" | "keep-last-good";
  /** The skip link's words, as the route's `skipLinkLabel` takes them. */
  readonly skipLinkLabel?: SkipLinkLabel;
}

/**
 * The frame for the site whose page route is built from `config`: the same
 * object, so the two never draw a different header from different settings.
 *
 * @experimental
 */
export function createSiteFrame(config: BlocksPageConfig): {
  SiteFrame: (props: SiteFrameProps) => Promise<ReactElement>;
} {
  // A public route's drawing, as the site's own page route has it.
  const { drawPage } = blocksRouteParts(
    config,
    true,
    config.revalidate,
    "collection"
  );

  async function SiteFrame(props: SiteFrameProps): Promise<ReactElement> {
    const locale = props.locale ?? config.locale;
    // One setting for the route and the frame: the frame's own where given,
    // else the route's, off unless it is on.
    const main: MainLandmark | undefined =
      (props.main ?? config.main ?? false)
        ? {
            skipLinkWords: skipLinkWords(
              props.skipLinkLabel ?? config.skipLinkLabel,
              locale
            ),
          }
        : undefined;
    try {
      // The started site first: no entry read through a content route has
      // waited for its start, as the route's own entry read does.
      if (config.nextly === undefined) await requireNextlyOnceStarted();
      const parts = await framePartsOf(config, props);
      return await drawPage(
        {},
        {
          collection: config.collections[0] ?? "",
          slug: (props.path ?? "").replace(/^\/+/, ""),
          ...(locale === undefined ? {} : { locale }),
        },
        {
          children: props.children,
          parts,
          main,
          ...(props.path === undefined ? {} : { path: props.path }),
        }
      );
    } catch (error) {
      // Next.js's own control flow first (a dynamic bail-out, an aborted
      // prerender, a redirect, a not-found): those are no failure of the
      // frame, and caught here a bail-out would be kept as a page without
      // its header that never heals.
      unstable_rethrow(error);
      // `"keep-last-good"`, while the site serves: a kept render fails, so
      // Next.js keeps the last good version. Never during `next build`.
      if (
        props.whenUnavailable === "keep-last-good" &&
        !buildingPages() &&
        isNextlyUnavailable(error)
      ) {
        failRenderWhenUnavailable(error);
      }
      // Otherwise the page's content, without the frame, kept briefly.
      warnAtMostEvery(
        "frame-failed",
        `[site frame] The header and footer could not be drawn, so this page is drawn without them for now: ${reasonOf(error)}`
      );
      await keepBriefly(config);
      return createElement(
        Fragment,
        null,
        ...withMainLandmark(
          [createElement(Fragment, { key: "page" }, props.children)],
          0,
          main
        )
      );
    }
  }

  return { SiteFrame };
}

/** The frame's choice of each part, as a page stores its own. */
async function framePartsOf(
  config: BlocksPageConfig,
  props: SiteFrameProps
): Promise<StoredPageParts> {
  const header = await partChoice(config, "header", props.header);
  const footer = await partChoice(config, "footer", props.footer);
  return {
    ...(header === "none" ? { noHeader: true } : {}),
    ...(typeof header === "object" ? { header: header.id } : {}),
    ...(footer === "none" ? { noFooter: true } : {}),
    ...(typeof footer === "object" ? { footer: footer.id } : {}),
  };
}

/** One part's choice: the default, none, or the id its slug names. */
async function partChoice(
  config: BlocksPageConfig,
  part: "header" | "footer",
  choice: SiteFramePart | undefined
): Promise<"default" | "none" | { id: string }> {
  if (choice === undefined || choice === "default") return "default";
  if (choice === "none") return "none";
  const id = await publishedComponentId(config, choice.component);
  if (id !== null) return { id };
  warnAtMostEvery(
    `${part}:${choice.component}`,
    `[site frame] No published component has the slug "${choice.component}", so the site's default ${part} is drawn in its place.`
  );
  return "default";
}

/**
 * The id of the published component with `slug`, read once and cached under
 * the components' collection tag, so a rename, a publish or an unpublish
 * reaches every page the frame draws it on.
 */
async function publishedComponentId(
  config: BlocksPageConfig,
  slug: string
): Promise<string | null> {
  const collection = config.componentCollection ?? COMPONENT_TAG_COLLECTION;
  const revalidate = await releaseBoundedRevalidate(undefined);
  const found = await cachedFind(
    async () =>
      await readerFor(config).find({
        collection,
        where: { slug: { equals: slug } },
        limit: 1,
        status: "published",
        overrideAccess: true,
        disableErrors: true,
        user: undefined,
        req: undefined,
        select: { id: true },
        depth: 0,
      }),
    {
      tags: nextlyTags(collection),
      keyParts: [
        "nextly-frame-part",
        collection,
        slug,
        // The tenant discriminator, as every public read of the route keys it.
        config.cacheScope ?? "",
      ],
      revalidate,
    }
  );
  const id = (found as { items?: { id?: unknown }[] }).items?.[0]?.id;
  return typeof id === "string" ? id : null;
}

/** How often each line may be said: once a minute, not once a process. */
const WARN_EVERY_MS = 60_000;

/** When each line was last said. */
const said = new Map<string, number>();

/**
 * Say `line`, at most once every {@link WARN_EVERY_MS} for `key`. Timed by
 * the monotonic clock: a prerender under Cache Components refuses a read of
 * the current time (`Date.now()`), and a log line must never fail the render
 * it reports on.
 */
function warnAtMostEvery(key: string, line: string): void {
  const now = performance.now();
  const last = said.get(key);
  if (last !== undefined && now - last < WARN_EVERY_MS) return;
  said.set(key, now);
  console.warn(line);
}

/** Forget what was said, so each test starts afresh. @internal */
export function resetFrameWarnings(): void {
  said.clear();
}

/** A failure's own words for the log, never its stack. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Whether `next build` is building the pages now. */
function buildingPages(): boolean {
  return process.env.NEXT_PHASE === "phase-production-build";
}

/**
 * How long a page drawn without its frame may be kept, in seconds: a minute,
 * so it is drawn again with its header soon after Nextly is back.
 */
const DEGRADED_LIFETIME_SECONDS = 60;

/**
 * Give the render under way a cached read that lives
 * {@link DEGRADED_LIFETIME_SECONDS}, so a render Next.js keeps lives no
 * longer than it: the page's lifetime follows its shortest read, as the
 * route's bounded "no default" read makes its page follow. It reads nothing
 * from the database, so it costs nothing while Nextly is away; a render
 * drawn for one visit keeps nothing either way.
 */
async function keepBriefly(config: BlocksPageConfig): Promise<void> {
  await cachedFind(async () => await Promise.resolve(true), {
    tags: [],
    keyParts: ["nextly-frame-degraded", config.cacheScope ?? ""],
    revalidate: DEGRADED_LIFETIME_SECONDS,
  }).catch((error: unknown) => {
    // Next.js's own control flow goes on to the render, as above.
    unstable_rethrow(error);
    // The page is then kept as long as Next.js keeps it otherwise, so say so.
    warnAtMostEvery(
      "frame-keep-briefly-failed",
      `[site frame] A page drawn without its header and footer could not be given a one-minute lifetime, so it may be kept longer: ${reasonOf(error)}`
    );
  });
}
