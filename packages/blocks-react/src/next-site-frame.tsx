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
 * with the same landmarks, site sheet, custom CSS and forms. A header block
 * bound to the page draws nothing: a page written in code is no entry.
 *
 * Settings > Code is not drawn by the frame: code added there can read the
 * address of every page it runs on, and a page written in code may carry a
 * secret in its address (a reset link's token). A site that wants it there
 * keeps `<SiteCode>` in its root layout and lists such pages in its `skip`.
 *
 * @module next-site-frame
 */
import type { StoredPageParts } from "@nextlyhq/blocks-engine";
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
   * skip link to it first. On by default; `false` where the site's own
   * layout draws its `main`, so the page never has two.
   */
  readonly main?: boolean;
  /** The page's own address, so the menu marks its link as the current page. */
  readonly path?: string;
  /**
   * What to draw when Nextly is unavailable while the frame is read:
   * - `"keep-last-good"` (the default): a render Next.js keeps for later
   *   visitors fails in production, so the page's last good version, header
   *   included, keeps being served; a page drawn for one visit draws its
   *   content without the frame, as it has no last good version.
   * - `"draw-content"`: always the content without the frame, for a page
   *   drawn per visit (`no-store`, such as an account page), logged.
   */
  readonly whenUnavailable?: "keep-last-good" | "draw-content";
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
    const main: MainLandmark | undefined =
      props.main === false
        ? undefined
        : {
            skipLinkWords: skipLinkWords(
              props.skipLinkLabel ?? config.skipLinkLabel,
              locale
            ),
          };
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
      // A render Next.js keeps fails here in production, so its last good
      // version stays; only `"draw-content"` never asks it to.
      if (props.whenUnavailable !== "draw-content") {
        failRenderWhenUnavailable(error);
      }
      if (!isNextlyUnavailable(error)) throw error;
      warnOnce(
        "unavailable",
        "[site frame] Nextly is unavailable, so this page is drawn without its header and footer."
      );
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
  warnOnce(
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

/** The lines already said, so each is said once per process. */
const said = new Set<string>();

function warnOnce(key: string, line: string): void {
  if (said.has(key)) return;
  said.add(key);
  console.warn(line);
}
