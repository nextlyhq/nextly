/**
 * The playground's Home page seed: made once, and set as the homepage only
 * while the site has none and the browser suite's fixtures are off.
 */
import { describe, expect, it, vi } from "vitest";

import { HOME_PAGE_SLUG, seedHomePage } from "../../seed/home-page";

/** A store holding `pages`, with the page builder's homepage service. */
function storeWith(
  pages: Record<string, unknown>[],
  home: string | null = null
) {
  const service = {
    read: vi.fn(async () => home),
    choose: vi.fn(async () => undefined),
  };
  const store = {
    plugins: { "@nextlyhq/plugin-page-builder": { homePage: service } },
    find: vi.fn(async (args: Record<string, unknown>) => {
      const slug = (args.where as { slug: { equals: string } }).slug.equals;
      return { items: pages.filter(page => page.slug === slug) };
    }),
    create: vi.fn(async (args: Record<string, unknown>) => {
      const row = { id: "made", ...(args.data as object) };
      pages.push(row);
      return { item: row };
    }),
  };
  return { store, service };
}

describe("the Home page seed", () => {
  it("makes a published Home page and sets it as the homepage", async () => {
    const { store, service } = storeWith([]);
    expect(await seedHomePage(store, { setAsHome: true })).toEqual({
      created: 1,
    });
    // Seeding is trusted server work: the shared instance is checked, and a
    // visitor may not create a page.
    expect(store.find).toHaveBeenCalledWith(
      expect.objectContaining({ overrideAccess: true })
    );
    expect(store.create).toHaveBeenCalledWith(
      expect.objectContaining({
        overrideAccess: true,
        collection: "pages",
        data: expect.objectContaining({
          title: "Home",
          slug: HOME_PAGE_SLUG,
          status: "published",
        }),
      })
    );
    expect(service.choose).toHaveBeenCalledWith("made");
  });

  it("leaves a page already at its address alone, and an author's own homepage", async () => {
    const { store, service } = storeWith(
      [{ id: "kept", slug: HOME_PAGE_SLUG }],
      "theirs"
    );
    expect(await seedHomePage(store, { setAsHome: true })).toEqual({
      created: 0,
    });
    expect(store.create).not.toHaveBeenCalled();
    expect(service.choose).not.toHaveBeenCalled();
  });

  it("sets nothing as the homepage where it is asked not to", async () => {
    const { store, service } = storeWith([]);
    await seedHomePage(store, { setAsHome: false });
    expect(store.create).toHaveBeenCalledTimes(1);
    expect(service.choose).not.toHaveBeenCalled();
  });
});
