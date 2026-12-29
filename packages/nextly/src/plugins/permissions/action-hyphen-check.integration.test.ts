/**
 * A plugin's permission whose action has a hyphen, on a running site: the start
 * warns naming it, and what the warning says is so. A caller holding that very
 * permission is refused at the plugin's route that asks for it, where one
 * holding a permission of one word beside it is served. The same action on a
 * collection whose workflow names it is not warned of.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, expect, it, vi } from "vitest";

import { seedAllPermissions } from "../../init/seed-permissions";
import { defineCollection, text } from "../../config";
import { editorial } from "../../domains/workflows/__tests__/helpers/step-workflows";
import { createDynamicHandlers } from "../../routeHandler";
import { definePlugin } from "../plugin-context";
import { createTestNextly, type TestNextly } from "../test-nextly";

const PLUGIN = "@test/orders";

const orders = definePlugin({
  name: PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.1",
  contributes: {
    permissions: [
      { action: "sign-off", resource: "orders" },
      // Beside it, the one the workflow on Pages seeds, opened to a preset role.
      { action: "sign-off", resource: "hyphenpages", presets: ["editor"] },
      { action: "approve", resource: "orders" },
    ],
    routes: ["sign-off", "approve"].map(action => ({
      method: "POST" as const,
      path: `/${action}`,
      requiredPermission: `${action}-orders`,
      handler: () => Response.json({ reached: true }),
    })),
  },
});

let site: TestNextly | undefined;
afterEach(async () => {
  await site?.destroy();
  site = undefined;
});

/** A key of a role holding both of the plugin's permissions. */
async function keyOfBoth(t: TestNextly): Promise<string> {
  const api = t.nextly as unknown as {
    users: {
      create(a: { data: object }): Promise<{ item: { id: string } }>;
    };
    permissions: {
      find(a: {
        limit: number;
      }): Promise<{ items: { id: string; slug: string }[] }>;
    };
    roles: {
      create(a: { data: object }): Promise<{ item: { id: string } }>;
    };
  };
  // As a start seeds them in the background, awaited.
  await seedAllPermissions();
  const owner = await api.users.create({
    data: {
      email: "owner@example.com",
      password: "Password123!",
      name: "Owner",
      isActive: true,
    },
  });
  const held = (await api.permissions.find({ limit: 300 })).items.filter(
    ({ slug }) => slug.endsWith("-orders")
  );
  expect(held.map(({ slug }) => slug).sort()).toEqual([
    "approve-orders",
    "sign-off-orders",
  ]);
  const role = await api.roles.create({
    data: {
      name: "Clerk",
      slug: "clerk",
      permissionIds: held.map(({ id }) => id),
    },
  });
  const keys = t.getService("apiKeyService") as unknown as {
    createApiKey(userId: string, input: object): Promise<{ key: string }>;
  };
  const { key } = await keys.createApiKey(owner.item.id, {
    name: "clerk's key",
    tokenType: "role-based",
    roleId: role.item.id,
    expiresIn: "never",
  });
  return key;
}

it("is warned of at start, and refuses at its route a caller who holds it", async () => {
  const logger = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  site = await createTestNextly({
    collections: [
      defineCollection({
        slug: "hyphenpages",
        status: true,
        versions: { drafts: true },
        fields: [text({ name: "title" })],
        workflow: editorial,
      }),
    ],
    plugins: [orders],
    logger,
  });

  const warned = logger.warn.mock.calls
    .map(([line]) => String(line))
    .filter(line => line.includes("has a hyphen in its action"));
  expect(warned).toHaveLength(1);
  expect(warned[0]).toContain('"sign-off-orders"');
  expect(warned[0]).toContain(PLUGIN);

  const key = await keyOfBoth(site);
  const status = async (action: string) =>
    (
      await createDynamicHandlers().POST(
        new Request(`http://localhost/api/plugins/${PLUGIN}/${action}`, {
          method: "POST",
          headers: { authorization: `Bearer ${key}` },
        }),
        {
          params: Promise.resolve({
            params: ["plugins", ...PLUGIN.split("/"), action],
          }),
        }
      )
    ).status;
  expect(await status("approve")).toBe(200);
  expect(await status("sign-off")).toBe(403);
}, 60_000);
