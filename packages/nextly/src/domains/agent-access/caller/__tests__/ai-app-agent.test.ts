/**
 * What one call of an AI app may do, worked out from what the person may do,
 * what they allowed and the site's setting; that all three are read again for
 * each call; and that an agent does nothing outside its own request.
 *
 * The roles and permissions are given here; the integration files read them
 * from a database, through the endpoint that serves apps.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  narrowScope,
  personOfScope,
  scopeHoldsSuperAdmin,
  type GrantedPermission,
} from "../../../../auth/authenticated-scope";
import { actorOfKey, currentCallerScope } from "../../../../auth/caller-scope";
import type { CheckedAiAppPass } from "../../../../auth/cli-credentials/ai-app-passes";
import { NextlyError } from "../../../../errors/nextly-error";
import {
  isSuperAdminOrRefuse,
  listEffectiveGrants,
  listEveryGrant,
} from "../../../../services/lib/permissions";
import type { AIAccessLevel } from "../../../ai/ai-contract";
import {
  aiAppAgent,
  servingAiApp,
  type AiAppAgentDeps,
  type HeldPerson,
} from "../ai-app-agent";

vi.mock("../../../../services/lib/permissions", () => ({
  isSuperAdminOrRefuse: vi.fn(),
  listEffectiveGrants: vi.fn(),
  listEveryGrant: vi.fn(),
  listRoleSlugsForUserOrRefuse: vi.fn(async () => ["editor"]),
}));
vi.mock("../../../../services/lib/rbac-epoch", () => ({
  refreshEpoch: vi.fn(async () => "1"),
}));

const PASS: CheckedAiAppPass = {
  credentialId: "ncc_0123456789abcdef0123456789abcdef",
  connectionId: "connection-1",
  userId: "person-1",
  appName: "Chat Helper",
  audience: "https://cms.example.com/admin/api/mcp",
  expiresAt: new Date(0),
  clientId: "https://chat.example.net/client.json",
  scope: "read drafts",
  ceiling: { level: "draft", collections: ["posts"] },
};

const grant = (action: string, resource: string): GrantedPermission => ({
  slug: `${action}-${resource}`,
  action,
  resource,
});

/** Everything a person could hold on two collections, and on the site itself. */
const EVERYTHING = [
  ...["posts", "pages"].flatMap(slug =>
    [
      "read",
      "create",
      "update",
      "delete",
      "publish",
      "unpublish",
      "publish-without-review",
      "sign-off",
    ].map(action => grant(action, slug))
  ),
  grant("read", "users"),
  grant("update", "settings"),
];

const ask = vi.fn<AiAppAgentDeps["ask"]>();
let site: AIAccessLevel;

function agent() {
  return aiAppAgent(PASS, {
    ask,
    level: async () => site,
    account: async () => ({ name: "Pat", email: "pat@example.com" }),
  });
}

/** What one call is held to, on a request of the app's. */
async function heldNow(): Promise<HeldPerson> {
  const one = agent();
  return servingAiApp(one, () => one.asPerson(async held => held));
}
const held = async () => [
  ...(await heldNow()).authenticatedScope.permissions,
];

beforeEach(() => {
  vi.clearAllMocks();
  site = "full";
  ask.mockResolvedValue(PASS);
  vi.mocked(isSuperAdminOrRefuse).mockResolvedValue(false);
  vi.mocked(listEffectiveGrants).mockResolvedValue(EVERYTHING);
  vi.mocked(listEveryGrant).mockResolvedValue(EVERYTHING);
});

const DRAFTS = ["read-posts", "create-posts", "update-posts"];

describe("what one call of an AI app may do", () => {
  it("is what the person allowed, on content alone and never past a draft, whatever they may do", async () => {
    expect(await held()).toEqual(DRAFTS);
  });

  it("is what the person may do where that is less", async () => {
    vi.mocked(listEffectiveGrants).mockResolvedValue([
      grant("read", "posts"),
      grant("update", "pages"),
    ]);
    expect(await held()).toEqual(["read-posts"]);
  });

  it("is reading alone where the person allowed that, or the site does", async () => {
    site = "read-only";
    expect(await held()).toEqual(["read-posts"]);
    site = "full";
    ask.mockResolvedValue({
      ...PASS,
      ceiling: { level: "read", collections: ["posts"] },
    });
    expect(await held()).toEqual(["read-posts"]);
  });

  it("covers every collection and no system resource where the person named none", async () => {
    ask.mockResolvedValue({ ...PASS, ceiling: { level: "read" } });
    expect(await held()).toEqual(["read-posts", "read-pages"]);
  });

  it("is the listed permissions for a super-admin, never their authority", async () => {
    vi.mocked(isSuperAdminOrRefuse).mockResolvedValue(true);
    vi.mocked(listEffectiveGrants).mockResolvedValue([]);
    const { authenticatedScope } = await heldNow();
    expect(authenticatedScope.permissions).toEqual(DRAFTS);
    expect(scopeHoldsSuperAdmin(authenticatedScope)).toBe(false);
  });

  it("is nothing while AI access is off, and the work isn't begun", async () => {
    site = "off";
    const work = vi.fn(async () => "done");
    const one = agent();
    await expect(
      servingAiApp(one, () => one.asPerson(work))
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(work).not.toHaveBeenCalled();
  });

  it("is recorded as the person's, with the app and its pass behind them, narrowed or not", async () => {
    const { user, authenticatedScope } = await heldNow();
    expect(user).toMatchObject({ id: "person-1", email: "pat@example.com" });
    const person = {
      type: "user",
      id: "person-1",
      attribution: {
        door: "chat-app",
        credentialId: PASS.credentialId,
        agent: { name: "Chat Helper" },
      },
    };
    expect(actorOfKey(authenticatedScope)).toEqual(person);
    const fewer = narrowScope(authenticatedScope, () => false);
    expect(personOfScope(fewer)).toEqual(person);
    // The control: a scope copied by hand stands for nobody.
    expect(personOfScope({ ...authenticatedScope })).toBeUndefined();
  });
});

describe("an AI app's agent", () => {
  it("asks for the pass again before each thing it does, and stops at the first refusal", async () => {
    const one = agent();
    const work = vi.fn(async () => currentCallerScope()?.permissions);
    await servingAiApp(one, async () => {
      expect(await one.asPerson(work)).toEqual(DRAFTS);
      // What the person may do is read again too, not kept from the first.
      vi.mocked(listEffectiveGrants).mockResolvedValue([
        grant("read", "posts"),
      ]);
      expect(await one.asPerson(work)).toEqual(["read-posts"]);
      ask.mockRejectedValue(NextlyError.authRequired());
      await expect(one.asPerson(work)).rejects.toMatchObject({
        code: "AUTH_REQUIRED",
      });
    });
    expect(ask).toHaveBeenCalledTimes(3);
    expect(work).toHaveBeenCalledTimes(2);
  });

  it("does nothing outside its own request, nor inside another's", async () => {
    const one = agent();
    const other = agent();
    const work = vi.fn(async () => "done");
    await expect(one.asPerson(work)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      servingAiApp(other, () => one.asPerson(work))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(ask).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
  });
});
