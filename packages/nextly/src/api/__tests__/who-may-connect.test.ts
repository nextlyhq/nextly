/**
 * `GET` and `PATCH /api/ai-access/who-may-connect` over stand-in services: who
 * is asked for, what is answered, and what one change writes.
 *
 * Only `manage-ai-access` opens either, since the answer names the site's
 * roles. The same on a real site, with real people, keys and emails, is held
 * on every database in `ai-access.integration.test.ts`.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AuthContext } from "../../auth/middleware";
import { getService } from "../../di/service-access";
import { AI_APP_CONNECTORS_DEFAULT } from "../../domains/ai/ai-contract";
import { recordSettingsActivity } from "../../domains/audit/record-settings-activity";
import { ownerEmailAudience } from "../../domains/command-door/ai-access-owner-email";
import { AI_APP_CONNECTORS_META_KEY } from "../../domains/command-door/ai-app-connectors";
import {
  fakeMeta,
  type FakeMeta,
} from "../../domains/usage-data/__tests__/fake-meta";
import { NextlyError } from "../../errors/nextly-error";
import { getWhoMayConnect, updateWhoMayConnect } from "../ai-access";
import { signedInPersonWith } from "../signed-in-person";

vi.mock(import("../signed-in-person"), async importActual => ({
  ...(await importActual()),
  signedInPersonWith: vi.fn(),
}));
// In full, not over the actual module: that one loads the whole boot.
vi.mock("../../init", () => ({ getCachedNextly: vi.fn() }));
vi.mock(import("../../di/service-access"), async importActual => ({
  ...(await importActual()),
  getService: vi.fn(),
}));
vi.mock(
  import("../../domains/audit/record-settings-activity"),
  async importActual => ({
    ...(await importActual()),
    recordSettingsActivity: vi.fn(),
  })
);
vi.mock(
  import("../../domains/command-door/ai-access-owner-email"),
  async importActual => ({
    ...(await importActual()),
    ownerEmailAudience: vi.fn(),
  })
);

const SITE = "https://site.example";
const ROLES = [
  { id: "r-root", name: "Super Admin", slug: "super-admin", isSystem: true },
  { id: "r-public", name: "Public", slug: "public", isSystem: true },
  { id: "r-support", name: "Support", slug: "support", isSystem: false },
  { id: "r-editor", name: "Editor", slug: "editor", isSystem: true },
  { id: "r-client", name: "Client", slug: "client", isSystem: false },
];
const OWN = [
  { id: "r-client", name: "Client" },
  { id: "r-support", name: "Support" },
];
/** What a site that has chosen nothing answers, by what the default lets in. */
const FRESH = {
  choice: { who: "default" },
  version: null,
  changedAt: null,
  roles: [
    { id: "r-client", name: "Client", builtIn: false },
    { id: "r-editor", name: "Editor", builtIn: true },
    { id: "r-support", name: "Support", builtIn: false },
  ],
  leftOut: AI_APP_CONNECTORS_DEFAULT.letsIn({ isSystem: false }) ? [] : OWN,
};
const MANAGE = { action: "manage", resource: "ai-access" };
const DB = { drizzle: true };

let meta: FakeMeta;
let queued: ReturnType<typeof vi.fn>;

beforeEach(() => {
  meta = fakeMeta();
  queued = vi.fn(async () => undefined);
  const services: Record<string, unknown> = {
    metaService: meta,
    adapter: {
      select: async () => ROLES,
      transaction: (work: (tx: unknown) => Promise<unknown>) =>
        work({ getDrizzle: () => DB }),
    } as unknown as DrizzleAdapter,
    generalSettingsService: {
      getSettings: async () => ({ applicationName: "Acme", timezone: null }),
    },
    emailService: { queueInCoreTransaction: queued },
  };
  vi.mocked(getService).mockImplementation(
    (name => services[name]) as typeof getService
  );
  vi.mocked(signedInPersonWith)
    .mockReset()
    .mockResolvedValue({
      userId: "u1",
      authMethod: "session",
      permissions: [],
      roles: [],
    } as unknown as AuthContext);
  vi.mocked(recordSettingsActivity).mockReset();
  vi.mocked(ownerEmailAudience).mockResolvedValue({
    owners: [
      { id: "o1", email: "one@example.com" },
      { id: "o2", email: "two@example.com" },
    ],
    changer: { name: "Ayesha", email: "ayesha@example.com" },
  });
});

const get = () =>
  getWhoMayConnect(new Request(`${SITE}/api/ai-access/who-may-connect`));
const patch = (body: unknown) =>
  updateWhoMayConnect(
    new Request(`${SITE}/api/ai-access/who-may-connect`, {
      method: "PATCH",
      headers: { origin: SITE, "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  );

describe("who may read and change who may connect AI apps", () => {
  it("is a person who manages AI access, for reading as for changing", async () => {
    await get();
    await patch({ version: null, to: { who: "super-admins" } });
    expect(
      vi.mocked(signedInPersonWith).mock.calls.map(([, asked]) => asked)
    ).toEqual([[MANAGE], [MANAGE]]);
  });

  it("answers nobody else, a role's name least of all, and changes nothing", async () => {
    vi.mocked(signedInPersonWith).mockRejectedValue(NextlyError.forbidden());
    for (const answer of [
      await get(),
      await patch({ version: null, to: { who: "super-admins" } }),
    ]) {
      expect(answer.status).toBe(403);
      expect(await answer.text()).not.toMatch(/Support|Client|Editor/);
    }
    expect(meta.rows.size).toBe(0);
  });
});

describe("reading who may connect AI apps", () => {
  it("answers the choice, the roles to choose from, and by name the site's own ones left out", async () => {
    const answer = await get();
    expect(answer.status).toBe(200);
    // Neither Public, which is nobody's, nor super admin, always let in.
    expect(await answer.json()).toEqual(FRESH);
  });

  it("leaves a deleted role out of the chosen ones, and a chosen one out of those left out", async () => {
    await meta.set(AI_APP_CONNECTORS_META_KEY, {
      changeId: "c1",
      changedAt: "2026-12-01T00:00:00.000Z",
      changedBy: null,
      via: "settings",
      choice: { who: "chosen", roleIds: ["r-gone", "r-support"] },
    });
    expect(await (await get()).json()).toMatchObject({
      choice: { who: "chosen", roleIds: ["r-support"] },
      version: "c1",
      leftOut: [{ id: "r-client", name: "Client" }],
    });
  });

  it("answers no choice for a record that cannot be read, and every role of the site's own as left out", async () => {
    await meta.set(AI_APP_CONNECTORS_META_KEY, "broken");
    expect(await (await get()).json()).toMatchObject({
      choice: null,
      leftOut: OWN,
    });
  });
});

describe("changing who may connect AI apps", () => {
  it("answers what it is now, keeps the role ids in the activity row, and emails every owner their names", async () => {
    const answer = await patch({
      version: null,
      to: { who: "chosen", roleIds: ["r-support", "r-editor", "r-support"] },
    });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({
      message:
        "Who may connect AI apps changed to Chosen roles (Editor, Support).",
      item: {
        choice: { who: "chosen", roleIds: ["r-editor", "r-support"] },
        leftOut: [{ id: "r-client", name: "Client" }],
      },
    });

    expect(vi.mocked(recordSettingsActivity).mock.calls).toEqual([
      [
        {
          action: "update",
          collection: "ai-access",
          entityId: "who-may-connect",
          entityTitle: "Who may connect AI apps",
          changedFields: ["who-may-connect"],
          metadata: {
            setting: "who-may-connect",
            from: "default",
            to: "chosen",
            fromRoles: [],
            toRoles: ["r-editor", "r-support"],
          },
          actor: expect.objectContaining({ type: "user", id: "u1" }),
          required: true,
        },
        { tx: DB },
      ],
    ]);

    const { version } = JSON.parse(
      JSON.stringify(await (await get()).json())
    ) as { version: string };
    expect(queued.mock.calls.map(([, email]) => email)).toEqual(
      ["one@example.com", "two@example.com"].map((to, index) =>
        expect.objectContaining({
          to,
          // The choice alone, however many roles it names; they are in the text.
          subject: "Who may connect AI apps changed to Chosen roles on Acme",
          plainText: expect.stringContaining(
            "To: Chosen roles (Editor, Support)"
          ),
          html: expect.stringContaining("To: Chosen roles (Editor, Support)"),
          idempotencyKey: `ai-access:${version}:o${index + 1}`,
        })
      )
    );
  });

  it("names a choice without roles in the email's subject as it reads everywhere", async () => {
    await patch({ version: null, to: { who: "super-admins" } });
    expect(queued.mock.calls[0]?.[1]).toMatchObject({
      subject: "Who may connect AI apps changed to Super admins only on Acme",
    });
  });

  it("says so, and records and emails nothing, when it is already so", async () => {
    const answer = await patch({ version: null, to: { who: "default" } });
    expect(await answer.json()).toMatchObject({
      message: `Who may connect AI apps is already ${AI_APP_CONNECTORS_DEFAULT.label}.`,
    });
    expect(recordSettingsActivity).not.toHaveBeenCalled();
    expect(queued).not.toHaveBeenCalled();
  });

  it.each([
    ["the Public role", { who: "chosen", roleIds: ["r-public"] }],
    ["the super admins' role", { who: "chosen", roleIds: ["r-root"] }],
    ["a role the site does not have", { who: "chosen", roleIds: ["r-gone"] }],
    ["no role", { who: "chosen", roleIds: [] }],
    ["a choice it does not know", { who: "everyone" }],
    ["roles beside another choice", { who: "default", roleIds: ["r-editor"] }],
  ])("refuses %s, and nothing moves", async (_name, to) => {
    expect((await patch({ version: null, to })).status).toBe(400);
    expect(meta.rows.size).toBe(0);
    expect(recordSettingsActivity).not.toHaveBeenCalled();
    expect(queued).not.toHaveBeenCalled();
  });

  it("refuses a change that names no version, or an old one", async () => {
    expect((await patch({ to: { who: "super-admins" } })).status).toBe(400);
    expect(
      (await patch({ version: "older", to: { who: "super-admins" } })).status
    ).toBe(409);
    expect(meta.rows.size).toBe(0);
  });
});
