/**
 * Who may connect AI apps, judged for one person from what is stored: the
 * setting, the roles assigned to them and in force, and whether they are a
 * super admin.
 *
 * What a site that has chosen nothing lets in is decided by one constant,
 * `AI_APP_CONNECTORS_DEFAULT`. One test here states it, and every other row
 * about the default is judged through it, so changing it changes that test
 * alone.
 *
 * Inherited roles, a lapsed assignment, and a renamed or deleted role are held
 * in a real database in `ai-app-connectors.integration.test.ts`.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { isSuperAdminOrThrow } from "../../../services/lib/permissions";
import { AI_APP_CONNECTORS_DEFAULT } from "../../ai/ai-contract";
import { fakeMeta } from "../../usage-data/__tests__/fake-meta";
import {
  AI_APP_CONNECTORS_META_KEY,
  mayConnectAIApps,
  type AIAppConnectorsChoice,
  type SiteRole,
} from "../ai-app-connectors";

vi.mock(import("../../../services/lib/permissions"), async importActual => ({
  ...(await importActual()),
  isSuperAdminOrThrow: vi.fn(),
}));

const role = (id: string, isSystem: boolean, slug = id): SiteRole => ({
  id,
  name: slug,
  slug,
  isSystem,
});
const EDITOR = role("r-editor", true, "editor");
/** A plugin's role based on a built-in one, which is made as a built-in role. */
const BASED_ON_EDITOR = role("r-shop-editor", true, "shop-editor");
const CUSTOM = role("r-support", false, "support");
/** A role of the site's own that inherits from Editor: still its own. */
const CUSTOM_UNDER_EDITOR = role("r-lead", false, "lead");
const PUBLIC = role("r-public", true, "public");
const ALL = [EDITOR, BASED_ON_EDITOR, CUSTOM, CUSTOM_UNDER_EDITOR, PUBLIC];

const stored = (choice: unknown) => ({
  [AI_APP_CONNECTORS_META_KEY]: {
    changeId: "c1",
    changedAt: "2026-12-28T00:00:00.000Z",
    changedBy: { type: "user", id: "owner" },
    via: "settings",
    choice,
  },
});

/** A site whose one person holds `held`, with the setting stored as given. */
function site(held: readonly SiteRole[], seed: Record<string, unknown> = {}) {
  const adapter = {
    getCapabilities: () => ({ dialect: "sqlite" }),
    // The assignments in force, as the person's roles are read.
    getDrizzle: () => ({
      select: () => ({
        from: () => ({
          where: async () => held.map(({ id }) => ({ roleId: id })),
        }),
      }),
    }),
    select: async (
      _table: string,
      { where }: { where: { and: [{ value: string[] }] } }
    ) => ALL.filter(({ id }) => where.and[0].value.includes(id)),
  } as unknown as DrizzleAdapter;
  return { adapter, meta: fakeMeta(seed) };
}

const mayConnect = (
  held: readonly SiteRole[],
  choice?: AIAppConnectorsChoice
): Promise<boolean> =>
  mayConnectAIApps(
    site(held, choice === undefined ? {} : stored(choice)),
    "u1"
  );

beforeEach(() => {
  vi.mocked(isSuperAdminOrThrow).mockReset().mockResolvedValue(false);
});

describe("the default", () => {
  it("is people with a built-in role, and says so", () => {
    expect(AI_APP_CONNECTORS_DEFAULT.label).toBe("Built-in roles");
    expect(AI_APP_CONNECTORS_DEFAULT.letsIn(EDITOR)).toBe(true);
    expect(AI_APP_CONNECTORS_DEFAULT.letsIn(CUSTOM)).toBe(false);
  });

  it.each([
    ["a built-in role", EDITOR],
    ["a plugin's role based on a built-in one", BASED_ON_EDITOR],
    ["a role of the site's own", CUSTOM],
    [
      "a role of the site's own that inherits a built-in one",
      CUSTOM_UNDER_EDITOR,
    ],
  ])("judges %s by it, never chosen or chosen by name", async (_name, held) => {
    const expected = AI_APP_CONNECTORS_DEFAULT.letsIn(held);
    expect(await mayConnect([held])).toBe(expected);
    expect(await mayConnect([held], { who: "default" })).toBe(expected);
  });
});

describe("whatever the choice", () => {
  const CHOICES: [name: string, choice: AIAppConnectorsChoice | undefined][] = [
    ["nothing chosen", undefined],
    ["the default", { who: "default" }],
    ["chosen roles", { who: "chosen", roleIds: [EDITOR.id, PUBLIC.id] }],
    ["super admins only", { who: "super-admins" }],
  ];

  it.each(CHOICES)(
    "lets no account in that holds no role, with %s",
    async (_name, choice) => {
      expect(await mayConnect([], choice)).toBe(false);
    }
  );

  it.each(CHOICES)("lets a super admin in, with %s", async (_name, choice) => {
    vi.mocked(isSuperAdminOrThrow).mockResolvedValue(true);
    expect(await mayConnect([], choice)).toBe(true);
    expect(isSuperAdminOrThrow).toHaveBeenCalledWith("u1", expect.anything());
  });

  it.each(CHOICES)(
    "never counts the Public role, with %s",
    async (_name, choice) => {
      expect(await mayConnect([PUBLIC], choice)).toBe(false);
    }
  );
});

describe("chosen roles", () => {
  const chosen = (...roles: SiteRole[]): AIAppConnectorsChoice => ({
    who: "chosen",
    roleIds: roles.map(({ id }) => id),
  });

  it("let in a holder of any one of them, a role of the site's own included", async () => {
    const choice = chosen(EDITOR, CUSTOM);
    expect(await mayConnect([CUSTOM], choice)).toBe(true);
    expect(await mayConnect([CUSTOM_UNDER_EDITOR, EDITOR], choice)).toBe(true);
  });

  it("leave out everybody else, a built-in role that is not chosen included", async () => {
    expect(await mayConnect([EDITOR], chosen(CUSTOM))).toBe(false);
    expect(await mayConnect([CUSTOM_UNDER_EDITOR], chosen(EDITOR))).toBe(false);
  });

  it("let in super admins only once none of them is left", async () => {
    const choice = chosen(role("r-deleted", false));
    for (const held of ALL)
      expect(await mayConnect([held], choice)).toBe(false);
    vi.mocked(isSuperAdminOrThrow).mockResolvedValue(true);
    expect(await mayConnect([EDITOR], choice)).toBe(true);
  });
});

it("super admins only lets no other role in", async () => {
  for (const held of ALL) {
    expect(await mayConnect([held], { who: "super-admins" })).toBe(false);
  }
});

describe("a setting that cannot be read", () => {
  it.each([
    ["a bare word", { [AI_APP_CONNECTORS_META_KEY]: "default" }],
    ["a choice this release does not know", stored({ who: "everyone" })],
    ["chosen roles that name none", stored({ who: "chosen", roleIds: [] })],
    ["a choice with a part it does not know", stored({ who: "default", x: 1 })],
  ])(
    "holding %s lets nobody in, a super admin included",
    async (_name, seed) => {
      vi.mocked(isSuperAdminOrThrow).mockResolvedValue(true);
      expect(await mayConnectAIApps(site([EDITOR], seed), "u1")).toBe(false);
    }
  );

  it("rejects rather than answering when the setting, the roles or the super admins cannot be read", async () => {
    const away = new Error("the database is away");
    const noSetting = site([EDITOR]);
    noSetting.meta.getEntry.mockRejectedValue(away);
    await expect(mayConnectAIApps(noSetting, "u1")).rejects.toThrow("away");

    const noRoles = site([EDITOR]);
    vi.spyOn(noRoles.adapter, "select").mockRejectedValue(away);
    await expect(mayConnectAIApps(noRoles, "u1")).rejects.toThrow("away");

    vi.mocked(isSuperAdminOrThrow).mockRejectedValue(away);
    await expect(mayConnectAIApps(site([]), "u1")).rejects.toThrow("away");
  });

  it("is read again at every call", async () => {
    const one = site([CUSTOM], stored({ who: "chosen", roleIds: [CUSTOM.id] }));
    expect(await mayConnectAIApps(one, "u1")).toBe(true);
    await one.meta.set(
      AI_APP_CONNECTORS_META_KEY,
      stored({ who: "super-admins" })[AI_APP_CONNECTORS_META_KEY]
    );
    expect(await mayConnectAIApps(one, "u1")).toBe(false);
  });
});
