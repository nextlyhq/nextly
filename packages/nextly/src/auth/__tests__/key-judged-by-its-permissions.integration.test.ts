/**
 * An API key is judged on the permissions it holds, by action and resource, as
 * a person is, at each way in a key has over HTTP.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, expect, it } from "vitest";

import {
  defineCollection,
  defineSingle,
  relationship,
  text,
} from "../../config";
import { seedPlainAuthor } from "../../domains/releases/__tests__/helpers/live-author";
import { seedPermissionsAndRolePresets } from "../../init/seed-permissions";
import { describeEachDialect } from "../../plugins/__tests__/helpers/dialect-matrix";
import { createTestNextly, type TestNextly } from "../../plugins/test-nextly";
import { createDynamicHandlers } from "../../routeHandler";
import { ServiceContainer } from "../../services/index";
import { hasPermission } from "../../services/lib/permissions";

const DOCUMENTS = "internal-documents";
const NOTES = "plain-notes";
const PAGE = "internal-page";

/** What a row grants, and the slug it is stored under. */
interface Stored {
  slug: string;
  action: string;
  resource: string;
}

/** A permission of the site's own, on a resource called `documents`. */
const onDocuments = (action: string): Stored => ({
  slug: `${action}-${DOCUMENTS}`,
  action: `${action}-internal`,
  resource: "documents",
});

interface MadeKey {
  key: string;
  owner: string;
}

describeEachDialect("a key judged by its permissions", dialect => {
  let current: TestNextly | undefined;
  let made = 0;

  afterEach(async () => {
    await current?.destroy();
    current = undefined;
  });

  async function boot(): Promise<TestNextly> {
    current = await createTestNextly({
      dialect,
      collections: [
        defineCollection({
          slug: DOCUMENTS,
          status: true,
          fields: [text({ name: "title" })],
        }),
        defineCollection({
          slug: NOTES,
          status: true,
          fields: [
            text({ name: "title" }),
            relationship({ name: "about", relationTo: DOCUMENTS }),
          ],
        }),
      ],
      singles: [
        defineSingle({ slug: PAGE, fields: [text({ name: "title" })] }),
      ],
    });
    await seedPermissionsAndRolePresets();
    return current;
  }

  /** The ids of the permissions, each brought to the action, resource and slug asked for. */
  async function store(
    t: TestNextly,
    permissions: readonly Stored[]
  ): Promise<string[]> {
    const rows = await t.adapter.select<Stored & { id: string }>(
      "permissions",
      {}
    );
    const ids: string[] = [];
    for (const { slug, action, resource } of permissions) {
      const row =
        rows.find(each => each.slug === slug) ??
        rows.find(each => each.action === action && each.resource === resource);
      if (row === undefined) {
        const { permissions: service } = new ServiceContainer(t.adapter);
        ids.push(
          (await service.ensurePermission(action, resource, slug, slug)).id
        );
        continue;
      }
      const id = String(row.id);
      await t.adapter.update(
        "permissions",
        { slug, action, resource },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      ids.push(id);
    }
    return ids;
  }

  /** A key of `tokenType` for a person whose one role holds `permissions`. */
  async function keyHolding(
    t: TestNextly,
    permissions: readonly Stored[],
    tokenType: "role-based" | "read-only" = "role-based"
  ): Promise<MadeKey> {
    made += 1;
    const services = new ServiceContainer(t.adapter);
    const role = await services.roles.createRole({
      name: `Own permissions ${made}`,
      slug: `own-permissions-${made}`,
      permissionIds: await store(t, permissions),
    });
    const owner = await seedPlainAuthor(t);
    await services.userRoles.assignRoleToUser(owner, role.id);
    const apiKeys = t.getService("apiKeyService") as unknown as {
      createApiKey: (
        userId: string,
        input: Record<string, unknown>
      ) => Promise<{ key: string }>;
    };
    const { key } = await apiKeys.createApiKey(owner, {
      name: `key ${made}`,
      tokenType,
      ...(tokenType === "role-based" ? { roleId: role.id } : {}),
      expiresIn: "unlimited",
    });
    return { key, owner };
  }

  async function ask(
    key: string,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string[],
    body?: Record<string, unknown>,
    query = ""
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await createDynamicHandlers()[method](
      new Request(`http://localhost/admin/api/${path.join("/")}${query}`, {
        method,
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      { params: Promise.resolve({ params: path }) }
    );
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
    };
  }

  const statusOf = async (...asked: Parameters<typeof ask>) =>
    (await ask(...asked)).status;

  /** What a key is answered at every action on one collection. */
  async function answersOn(
    key: string,
    slug: string,
    { live, draft }: { live: string; draft: string }
  ) {
    const edit = { title: "Changed", _overwrite: true };
    const publish = { status: "published", _overwrite: true };
    return {
      list: await statusOf(key, "GET", entries(slug)),
      read: await statusOf(key, "GET", entries(slug, live)),
      create: await statusOf(key, "POST", entries(slug), { title: "New" }),
      update: await statusOf(key, "PATCH", entries(slug, draft), edit),
      publish: await statusOf(key, "PATCH", entries(slug, draft), publish),
      delete: await statusOf(key, "DELETE", entries(slug, live)),
    };
  }

  const entries = (slug: string, ...rest: string[]) => [
    "collections",
    slug,
    "entries",
    ...rest,
  ];

  async function entry(
    t: TestNextly,
    slug: string,
    status: string,
    more: Record<string, unknown> = {}
  ) {
    const { item } = (await t.nextly.create({
      collection: slug,
      data: { title: "As made", status, ...more },
      overrideAccess: true,
    })) as unknown as { item: { id: string } };
    return String(item.id);
  }

  it("refuses a collection its permissions do not name, at every action", async () => {
    const t = await boot();
    const { key, owner } = await keyHolding(
      t,
      ["read", "create", "update", "publish", "delete"].map(onDocuments)
    );
    const live = await entry(t, DOCUMENTS, "published");
    const draft = await entry(t, DOCUMENTS, "draft");

    expect(await hasPermission(owner, "delete", DOCUMENTS)).toBe(false);
    // An entry a caller may not read is not found, for a key as for a person.
    expect(await answersOn(key, DOCUMENTS, { live, draft })).toEqual({
      list: 403,
      read: 404,
      create: 403,
      update: 404,
      publish: 404,
      delete: 404,
    });

    const kept = (await t.nextly.find({
      collection: DOCUMENTS,
      status: "all",
      overrideAccess: true,
    })) as unknown as {
      items: { id: string; title: string; status: string }[];
    };
    expect(
      kept.items
        .map(({ id, title, status }) => ({ id: String(id), title, status }))
        .sort((a, b) => a.status.localeCompare(b.status))
    ).toEqual([
      { id: draft, title: "As made", status: "draft" },
      { id: live, title: "As made", status: "published" },
    ]);
  });

  it("refuses a Single, users, releases and a route its permissions do not name", async () => {
    const t = await boot();
    const { key } = await keyHolding(t, [
      {
        slug: "read-content-releases",
        action: "read-content",
        resource: "releases",
      },
      {
        slug: "read-email-templates",
        action: "read-email",
        resource: "templates",
      },
      { slug: `read-${PAGE}`, action: "read-internal", resource: "page" },
      { slug: `update-${PAGE}`, action: "update-internal", resource: "page" },
      { slug: "read-users", action: "view", resource: "staff" },
    ]);

    expect({
      releases: await statusOf(key, "GET", ["releases"]),
      templates: await statusOf(key, "GET", ["email-templates"]),
      users: await statusOf(key, "GET", ["users"]),
      single: await statusOf(key, "GET", ["singles", PAGE]),
      singleUpdate: await statusOf(key, "PATCH", ["singles", PAGE], {
        title: "Changed",
        _overwrite: true,
      }),
    }).toEqual({
      releases: 403,
      templates: 403,
      users: 403,
      // A Single a caller may not read is not found.
      single: 404,
      singleUpdate: 404,
    });
  });

  /**
   * A note about one document, and another document in the trash: what `key`
   * is shown of the two.
   */
  async function shownOfDocuments(t: TestNextly, key: string) {
    const about = await entry(t, DOCUMENTS, "published");
    const gone = await entry(t, DOCUMENTS, "published");
    const note = await entry(t, NOTES, "published", { about });
    await t.nextly.delete({
      collection: DOCUMENTS,
      id: gone,
      overrideAccess: true,
    });
    const read = await ask(
      key,
      "GET",
      entries(NOTES, note),
      undefined,
      "?depth=1"
    );
    const trash = await ask(key, "GET", ["trash"]);
    return {
      note: read.status,
      related: JSON.stringify(read.body).includes(`"id":"${about}"`),
      deleted: ((trash.body.items ?? []) as { itemId: string }[]).some(
        item => item.itemId === gone
      ),
    };
  }

  const READS_NOTES = {
    slug: `read-${NOTES}`,
    action: "read",
    resource: NOTES,
  };

  it("shows a related entry, and lists a deleted one, to a key that may read them", async () => {
    const t = await boot();
    const { key } = await keyHolding(t, [
      READS_NOTES,
      { slug: "see-docs", action: "read", resource: DOCUMENTS },
      { slug: "bin-docs", action: "delete", resource: DOCUMENTS },
    ]);
    expect(await shownOfDocuments(t, key)).toEqual({
      note: 200,
      related: true,
      deleted: true,
    });
  });

  it("shows neither to a key whose permissions do not name them", async () => {
    const t = await boot();
    const { key } = await keyHolding(t, [
      READS_NOTES,
      onDocuments("read"),
      onDocuments("delete"),
    ]);
    expect(await shownOfDocuments(t, key)).toEqual({
      note: 200,
      related: false,
      deleted: false,
    });
  });

  it("gives a permission stored under a slug of its own, as a person holds it, and no other", async () => {
    const t = await boot();
    const { key, owner } = await keyHolding(t, [
      { slug: "see-the-notes", action: "read", resource: NOTES },
      { slug: "write-the-notes", action: "create", resource: NOTES },
    ]);
    const live = await entry(t, NOTES, "published");
    const draft = await entry(t, NOTES, "draft");

    expect(await hasPermission(owner, "read", NOTES)).toBe(true);
    expect(await hasPermission(owner, "update", NOTES)).toBe(false);
    expect(await answersOn(key, NOTES, { live, draft })).toEqual({
      list: 200,
      read: 200,
      create: 201,
      update: 403,
      publish: 403,
      delete: 403,
    });
    expect(await statusOf(key, "GET", entries(DOCUMENTS))).toBe(403);
  });

  it("gives a scope of slugs alone nothing, and the checked key's own scope what it holds", async () => {
    const t = await boot();
    const { key, owner } = await keyHolding(t, [
      { slug: `read-${NOTES}`, action: "read", resource: NOTES },
    ]);
    const checked = await t.nextly.access.checkApiKey({ rawKey: key });
    const listedAs = (actor: typeof checked.actor) =>
      t.nextly.find({
        collection: NOTES,
        overrideAccess: false,
        user: { id: owner },
        actor,
      });

    expect(checked.permissions).toEqual([`read-${NOTES}`]);
    await expect(listedAs(checked.actor)).resolves.toMatchObject({ items: [] });
    await expect(
      listedAs({ actorType: "apiKey", permissions: checked.permissions ?? [] })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("lets a read-only key read alone, whatever slug a permission has", async () => {
    const t = await boot();
    const { key, owner } = await keyHolding(
      t,
      [
        { slug: `read-${NOTES}`, action: "read", resource: NOTES },
        { slug: "read-and-remove", action: "delete", resource: NOTES },
      ],
      "read-only"
    );
    const live = await entry(t, NOTES, "published");

    expect(await hasPermission(owner, "delete", NOTES)).toBe(true);
    expect({
      read: await statusOf(key, "GET", entries(NOTES, live)),
      delete: await statusOf(key, "DELETE", entries(NOTES, live)),
    }).toEqual({ read: 200, delete: 403 });
  });
});
