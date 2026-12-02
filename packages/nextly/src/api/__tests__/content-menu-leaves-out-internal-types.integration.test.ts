/**
 * `GET /api/admin-meta/content-menu` through the real catch-all handler, the
 * real read decision, a real session and a plugin that declares its internal
 * collections as plain config objects: none of them is in the answer, for a
 * super admin or for an editor, while the reader's ordinary collections are.
 *
 * The plugin hands its collections over the way a first-party forms plugin
 * does: plain `CollectionConfig` objects, never passed through
 * `defineCollection`, marked `internal: true` with no admin block. Stored that
 * way, their registry rows carry no `admin.hidden`, so only the declaration
 * says they are internal. The general `GET /api/collections` list is read
 * beside it to show the fixture really reaches the menu's mechanism: that list
 * still answers the internal collections to anyone who may read them, so an
 * absence from the menu is the internal mark's doing, not the read decision's.
 *
 * Each case runs on every dialect configured, each boot on a database of its
 * own (so the plain slugs below cannot meet another file's tables), and the
 * first user stored is always the super admin.
 */

// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildClaims } from "../../auth/jwt/claims";
import { signAccessToken } from "../../auth/jwt/sign";
import {
  date,
  defineCollection,
  defineSingle,
  text,
  type CollectionConfig,
} from "../../config";
import { definePlugin } from "../../plugins/plugin-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { ServiceContainer } from "../../services";
import { sanitizeConfig } from "../../shared/types/config";

const ORIGIN = "http://localhost";

/** The plugin's internal collections, by the slugs a forms plugin uses. */
const SENDS = "submission-sends";
const RESENDS = "submission-resends";
const UPLOADS = "form-uploads";
const INTERNAL = [SENDS, RESENDS, UPLOADS];

/** The plugin's ordinary collection, listed like any other. */
const FORMS = "forms";
/** The site's own collections: one the editor reads, one it does not. */
const POSTS = "posts";
const PAGES = "pages";
/** The site's own Single. */
const SETTINGS = "site-settings";

/** Nobody but the plugin itself, which acts as the system and skips this. */
const nobody = () => false;

/**
 * Plain config objects, as the forms plugin declares its sends and resends:
 * internal, no admin block, closed to every caller by their access rules. A
 * super admin passes those rules, so for one only the internal mark keeps
 * them out of the menu.
 */
function internalSendsCollection(slug: string, label: string) {
  const collection: CollectionConfig = {
    slug,
    labels: { singular: label, plural: `${label}s` },
    internal: true,
    webhooks: false,
    access: {
      read: nobody,
      create: nobody,
      update: nobody,
      delete: nobody,
    },
    fields: [
      text({ name: "submission", required: true, localized: false }),
      text({ name: "queuedId", required: true, localized: false }),
    ],
  };
  return collection;
}

/**
 * The uploads collection as the forms plugin declares it, less its access
 * rules: with none, the editor's read grant admits it to the read decision,
 * so for the editor too only the internal mark keeps it out of the menu.
 */
const formUploads: CollectionConfig = {
  slug: UPLOADS,
  labels: { singular: "Form upload", plural: "Form uploads" },
  internal: true,
  webhooks: false,
  timestamps: true,
  fields: [
    text({ name: "media", required: true, localized: false }),
    text({ name: "form", required: true, localized: false }),
    text({ name: "field", required: true, localized: false }),
    text({ name: "submission", localized: false }),
    date({ name: "releasedAt" }),
  ],
};

/** The plugin's ordinary collection, a plain config object too. */
const forms: CollectionConfig = {
  slug: FORMS,
  labels: { singular: "Form", plural: "Forms" },
  fields: [text({ name: "name" })],
};

const formsPlugin = definePlugin({
  name: "@test/forms",
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: {
    collections: [
      forms,
      internalSendsCollection(SENDS, "Submission send"),
      internalSendsCollection(RESENDS, "Submission resend"),
      formUploads,
    ],
  },
});

const posts = defineCollection({
  slug: POSTS,
  fields: [text({ name: "title" })],
});
const pages = defineCollection({
  slug: PAGES,
  fields: [text({ name: "title" })],
});
const COLLECTIONS = [posts, pages];
const siteSettings = defineSingle({
  slug: SETTINGS,
  fields: [text({ name: "siteName" })],
});

function handlers() {
  return createDynamicHandlers({
    config: sanitizeConfig({
      collections: COLLECTIONS,
      singles: [siteSettings],
      plugins: [formsPlugin],
    }),
  });
}

/** A listed entity's slug, as the registry rows carry it. */
function slugOf(item: { slug?: string; name?: string }): string | undefined {
  return item.slug ?? item.name;
}

describe.each(getConfiguredTestDialects())("on %s", dialect => {
  let handle: TestNextly | undefined;
  /** The instance's first user: its super admin, who may read everything. */
  let ownerId = "";
  /**
   * A second person, whose role may read the posts, the plugin's forms and
   * its uploads, and nothing else: not the pages.
   */
  let editorId = "";

  beforeEach(async () => {
    handle = await createTestNextly({
      dialect,
      collections: COLLECTIONS,
      singles: [siteSettings],
      plugins: [formsPlugin],
    });
    ownerId = await userNamed("owner");
    editorId = await userNamed("editor");
    await grantRole(editorId, [
      `read-${POSTS}`,
      `read-${FORMS}`,
      `read-${UPLOADS}`,
    ]);
  });

  afterEach(async () => {
    await handle?.destroy();
    handle = undefined;
  });

  async function userNamed(name: string): Promise<string> {
    const nextly = handle!.nextly as unknown as {
      users: {
        create: (a: { data: Record<string, unknown> }) => Promise<{
          item: { id: string };
        }>;
      };
    };
    const created = await nextly.users.create({
      data: {
        email: `${name}@example.com`,
        password: "Password123!",
        name,
        isActive: true,
      },
    });
    return created.item.id;
  }

  async function grantRole(userId: string, slugs: string[]): Promise<void> {
    const nextly = handle!.nextly as unknown as {
      permissions: {
        find: (a: { limit: number }) => Promise<{
          items: { id: string; slug: string }[];
        }>;
      };
      roles: {
        create: (a: { data: Record<string, unknown> }) => Promise<{
          item: { id: string };
        }>;
      };
    };
    const permissions = await nextly.permissions.find({ limit: 300 });
    const ids = slugs.map(slug => {
      const found = permissions.items.find(p => p.slug === slug);
      expect(found, `\`${slug}\` must be seeded`).toBeDefined();
      return found!.id;
    });
    const role = await nextly.roles.create({
      data: { name: "Editor", slug: "content-editor", permissionIds: ids },
    });
    const assigned = await new ServiceContainer(
      handle!.adapter
    ).userRoles.assignRoleToUser(userId, role.item.id);
    expect(assigned.success).toBe(true);
  }

  async function sessionOf(userId: string): Promise<string> {
    const token = await signAccessToken(
      buildClaims({
        userId,
        email: `${userId}@example.com`,
        name: userId,
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET!
    );
    return `nextly_session=${token}`;
  }

  function menuRequest(cookie?: string): Promise<Response> {
    return handlers().GET(
      new Request(`${ORIGIN}/api/admin-meta/content-menu`, {
        headers: cookie ? { origin: ORIGIN, cookie } : { origin: ORIGIN },
      }),
      { params: Promise.resolve({ params: ["admin-meta", "content-menu"] }) }
    );
  }

  /** The reader's content menu, as slugs of each kind. */
  async function menuOf(
    cookie: string
  ): Promise<{ collections: string[]; singles: string[] }> {
    const response = await menuRequest(cookie);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      collections: { slug?: string; name?: string }[];
      singles: { slug?: string; name?: string }[];
    };
    return {
      collections: body.collections.map(slugOf).filter(isSlug),
      singles: body.singles.map(slugOf).filter(isSlug),
    };
  }

  /** The general collections list, every row on one page, as slugs. */
  async function collectionsListOf(cookie: string): Promise<string[]> {
    const response = await handlers().GET(
      new Request(`${ORIGIN}/api/collections?limit=100&page=1`, {
        headers: { origin: ORIGIN, cookie },
      }),
      { params: Promise.resolve({ params: ["collections"] }) }
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: { slug?: string; name?: string }[];
    };
    return body.items.map(slugOf).filter(isSlug);
  }

  it("lists none of the plugin's internal collections to a super admin, and every ordinary one", async () => {
    const menu = await menuOf(await sessionOf(ownerId));

    for (const slug of INTERNAL) expect(menu.collections).not.toContain(slug);
    // The answer is not empty: the site's and the plugin's ordinary
    // collections, and the site's Single, are all there.
    expect(menu.collections).toEqual(
      expect.arrayContaining([POSTS, PAGES, FORMS])
    );
    expect(menu.singles).toContain(SETTINGS);
  });

  it("lists none of them to an editor, its readable collections only", async () => {
    const menu = await menuOf(await sessionOf(editorId));

    for (const slug of INTERNAL) expect(menu.collections).not.toContain(slug);
    expect(menu.collections).toEqual(expect.arrayContaining([POSTS, FORMS]));
    // A collection the editor holds no read on is not told about.
    expect(menu.collections).not.toContain(PAGES);
  });

  it("leaves the general collections list as it was: the internal ones answer there", async () => {
    // The super admin passes every rule, so the list answers all three: the
    // fixture's internal collections are registered and readable, and the
    // menu leaving them out is the internal mark at work.
    const ownerList = await collectionsListOf(await sessionOf(ownerId));
    expect(ownerList).toEqual(
      expect.arrayContaining([...INTERNAL, POSTS, PAGES, FORMS])
    );

    // The editor's grant admits the uploads collection, which has no rule
    // closing it: the read decision lets it through, and only the menu
    // leaves it out.
    const editorList = await collectionsListOf(await sessionOf(editorId));
    expect(editorList).toEqual(expect.arrayContaining([UPLOADS, POSTS, FORMS]));
    expect(editorList).not.toContain(PAGES);
  });

  it("refuses a request with no session", async () => {
    const response = await menuRequest();
    expect(response.status).toBe(401);
  });
});

function isSlug(value: string | undefined): value is string {
  return typeof value === "string";
}
