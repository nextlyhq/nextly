/**
 * The playground's "Home" page, set as the site's homepage on a fresh
 * database, so `/` shows a page an author builds in the Page Builder, inside
 * the site's header and footer, as a new site's does.
 *
 * Keyed on its slug and idempotent: a page already stored there is left as it
 * is, and the homepage is set only while the site has none, so an author's own
 * choice is never replaced.
 *
 * Not set under the browser suite's fixtures (`NEXTLY_E2E_STYLE_FIXTURE`):
 * there `/` keeps drawing the Homepage Single, which the specs that edit it
 * read at `/`.
 *
 * @module seed/home-page
 */

/** The page builder's name, under which its services are offered. */
const PAGE_BUILDER = "@nextlyhq/plugin-page-builder";

/** The slug and title the Home page is stored under. */
export const HOME_PAGE_SLUG = "home";
const HOME_PAGE_TITLE = "Home";

/** What the seed reads and writes through. */
export interface HomePageStore {
  readonly plugins?: unknown;
  find(args: Record<string, unknown>): Promise<{
    items: readonly Record<string, unknown>[];
  }>;
  create(args: Record<string, unknown>): Promise<unknown>;
}

/** The page builder's homepage service, as the seed uses it. */
interface HomePageService {
  read(): Promise<string | null>;
  choose(id: string | null): Promise<unknown>;
}

/** The Home page's blocks: a heading and a line saying what it is. */
function homeDocument() {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "home-heading",
        type: "core/heading",
        version: 1,
        props: { text: "Welcome to your site", level: "h1" },
      },
      {
        id: "home-intro",
        type: "core/text",
        version: 1,
        props: {
          text: "This is your homepage. Edit it in the Page Builder, or set another page as the homepage from the Pages list.",
        },
      },
    ],
  };
}

/** The page builder's homepage service, or undefined where it is not offered. */
function homePageServiceOf(nextly: HomePageStore): HomePageService | undefined {
  const plugins = nextly.plugins as Record<string, unknown> | undefined;
  const services = plugins?.[PAGE_BUILDER] as
    | Record<string, unknown>
    | undefined;
  const service = services?.homePage as HomePageService | undefined;
  return typeof service?.choose === "function" ? service : undefined;
}

/**
 * Make the Home page, and set it as the homepage while the site has none.
 *
 * @returns How many pages it made: 1, or 0 where the page was there.
 */
export async function seedHomePage(
  nextly: HomePageStore,
  options: { readonly setAsHome: boolean }
): Promise<{ created: number }> {
  // Seeding is trusted server work, and asks for it on each call.
  const found = await nextly.find({
    overrideAccess: true,
    collection: "pages",
    where: { slug: { equals: HOME_PAGE_SLUG } },
    limit: 1,
    depth: 0,
  });
  let id = found.items[0]?.id;
  let created = 0;
  if (id === undefined) {
    const made = (await nextly.create({
      overrideAccess: true,
      collection: "pages",
      data: {
        title: HOME_PAGE_TITLE,
        slug: HOME_PAGE_SLUG,
        content: homeDocument(),
        status: "published",
      },
    })) as { item?: { id?: unknown } };
    id = made.item?.id;
    created = 1;
  }
  const service = homePageServiceOf(nextly);
  if (
    options.setAsHome &&
    service !== undefined &&
    (typeof id === "string" || typeof id === "number") &&
    (await service.read()) === null
  ) {
    await service.choose(String(id));
  }
  return { created };
}
