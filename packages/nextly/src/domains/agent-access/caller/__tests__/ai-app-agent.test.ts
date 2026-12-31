/**
 * What one call of an AI app may do, worked out from what the person may do,
 * what they allowed and the site's setting; that all three are read again for
 * each call, from the database and never from what was kept; that a request's
 * calls are made one after another; and that an agent does nothing outside its
 * own request.
 *
 * The roles and permissions are given here; the integration files read them
 * from a database, through the endpoint that serves apps.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  isClosedToSuperAdmin,
  refreshStoredClosedMarks,
} from "../../../../auth/access/closed-to-super-admin";
import {
  rememberRuleOutcome,
  runWithAccessMemo,
} from "../../../../auth/access/request-memo";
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
  isSuperAdminOrThrow,
  listEffectiveGrants,
  listEveryGrant,
  listRoleSlugsForUserOrRefuse,
} from "../../../../services/lib/permissions";
import type { AIAccessLevel } from "../../../ai/ai-contract";
import {
  aiAppAgent,
  finishAiApp,
  servingAiApp,
  type AiAppAgentDeps,
  type HeldPerson,
} from "../ai-app-agent";

vi.mock("../../../../services/lib/permissions", () => ({
  isSuperAdminOrThrow: vi.fn(),
  listEffectiveGrants: vi.fn(),
  listEveryGrant: vi.fn(),
  listRoleSlugsForUserOrRefuse: vi.fn(async () => ["editor"]),
}));
vi.mock("../../../../auth/access/closed-to-super-admin", () => ({
  isClosedToSuperAdmin: vi.fn(() => false),
  refreshStoredClosedMarks: vi.fn(async () => undefined),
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

/** The database a lookup is handed, told apart from none. */
const DATABASE = { is: "the database" };
const READ = { changes: false };
const CHANGE = { changes: true };

const ask = vi.fn<AiAppAgentDeps["ask"]>();
let site: AIAccessLevel;

function agent() {
  return aiAppAgent(PASS, {
    ask,
    level: async () => site,
    account: async () => ({ name: "Pat", email: "pat@example.com" }),
    database: () => DATABASE,
  });
}

/** What one call is held to, on a request of the app's. */
async function heldNow(): Promise<HeldPerson> {
  const one = agent();
  return servingAiApp(one, () => one.asPerson(async held => held, READ));
}
const held = async () => [...(await heldNow()).authenticatedScope.permissions];

beforeEach(() => {
  vi.clearAllMocks();
  site = "full";
  ask.mockResolvedValue(PASS);
  vi.mocked(isSuperAdminOrThrow).mockResolvedValue(false);
  vi.mocked(isClosedToSuperAdmin).mockReturnValue(false);
  vi.mocked(refreshStoredClosedMarks).mockResolvedValue(undefined);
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
    vi.mocked(isSuperAdminOrThrow).mockResolvedValue(true);
    vi.mocked(listEffectiveGrants).mockResolvedValue([]);
    const { authenticatedScope } = await heldNow();
    expect(authenticatedScope.permissions).toEqual(DRAFTS);
    expect(scopeHoldsSuperAdmin(authenticatedScope)).toBe(false);
  });

  it("leaves out what is closed to a super-admin, by marks read again whatever this server knew", async () => {
    vi.mocked(isSuperAdminOrThrow).mockResolvedValue(true);
    ask.mockResolvedValue({ ...PASS, ceiling: { level: "read" } });
    // Closed on another server: known here only once the marks are read again.
    vi.mocked(refreshStoredClosedMarks).mockImplementation(async options => {
      if (options?.now !== Number.POSITIVE_INFINITY) return;
      vi.mocked(isClosedToSuperAdmin).mockImplementation(
        slug => slug === "posts"
      );
    });
    expect(await held()).toEqual(["read-pages"]);
    // Marks that can't be read let nothing through.
    vi.mocked(refreshStoredClosedMarks).mockRejectedValue(new Error("down"));
    await expect(held()).rejects.toThrow("down");
  });

  it("is read from the database for each call, and nothing where that fails", async () => {
    await held();
    expect(isSuperAdminOrThrow).toHaveBeenCalledWith("person-1", DATABASE);
    expect(listEffectiveGrants).toHaveBeenCalledWith("person-1", DATABASE);
    expect(listRoleSlugsForUserOrRefuse).toHaveBeenCalledWith(
      "person-1",
      DATABASE
    );
    const work = vi.fn(async () => "done");
    for (const lookup of [
      isSuperAdminOrThrow,
      listEffectiveGrants,
      listRoleSlugsForUserOrRefuse,
    ]) {
      vi.mocked(lookup).mockRejectedValueOnce(new Error("down"));
      const one = agent();
      await expect(
        servingAiApp(one, () => one.asPerson(work, READ))
      ).rejects.toThrow("down");
    }
    expect(work).not.toHaveBeenCalled();
  });

  it("is no change where the app may only read, whatever permission the change asks for", async () => {
    const work = vi.fn(async () => "changed");
    const change = () => {
      const one = agent();
      return servingAiApp(one, () => one.asPerson(work, CHANGE));
    };
    site = "read-only";
    await expect(change()).rejects.toMatchObject({ code: "FORBIDDEN" });
    site = "full";
    ask.mockResolvedValue({ ...PASS, ceiling: { level: "read" } });
    await expect(change()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(work).not.toHaveBeenCalled();
    // The control: the same change where both allow drafts.
    ask.mockResolvedValue(PASS);
    expect(await change()).toBe("changed");
  });

  it("is nothing while AI access is off, and the work isn't begun", async () => {
    site = "off";
    const work = vi.fn(async () => "done");
    const one = agent();
    await expect(
      servingAiApp(one, () => one.asPerson(work, READ))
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
    expect(personOfScope(fewer)?.actor).toEqual(person);
    // The control: a scope copied by hand stands for nobody.
    expect(personOfScope({ ...authenticatedScope })).toBeUndefined();
  });
});

describe("an AI app's agent", () => {
  it("asks for the pass again before each thing it does, and stops at the first refusal", async () => {
    const one = agent();
    const work = vi.fn(async () => currentCallerScope()?.permissions);
    await servingAiApp(one, async () => {
      expect(await one.asPerson(work, READ)).toEqual(DRAFTS);
      // What the person may do is read again too, not kept from the first.
      vi.mocked(listEffectiveGrants).mockResolvedValue([
        grant("read", "posts"),
      ]);
      expect(await one.asPerson(work, READ)).toEqual(["read-posts"]);
      ask.mockRejectedValue(NextlyError.authRequired());
      await expect(one.asPerson(work, READ)).rejects.toMatchObject({
        code: "AUTH_REQUIRED",
      });
    });
    expect(ask).toHaveBeenCalledTimes(3);
    expect(work).toHaveBeenCalledTimes(2);
  });

  it("does what a request asks one after another, so what waits when the pass ends is never begun", async () => {
    const one = agent();
    const order: string[] = [];
    let working = 0;
    const work = (name: string) => async () => {
      working += 1;
      expect(working, name).toBe(1);
      order.push(name);
      await new Promise(resolve => setTimeout(resolve, 1));
      // The pass ends while the second is at work, and that one is finished.
      if (name === "second") ask.mockRejectedValue(NextlyError.authRequired());
      working -= 1;
      return name;
    };
    const ends = await servingAiApp(one, () =>
      Promise.allSettled(
        ["first", "second", "third", "fourth"].map(name =>
          one.asPerson(work(name), READ)
        )
      )
    );
    expect(ends.map(({ status }) => status)).toEqual([
      "fulfilled",
      "fulfilled",
      "rejected",
      "rejected",
    ]);
    expect(order).toEqual(["first", "second"]);
  });

  it("goes on after one that failed", async () => {
    const one = agent();
    await servingAiApp(one, async () => {
      const failed = one.asPerson(async () => {
        throw new Error("its own");
      }, READ);
      const next = one.asPerson(async () => "served", READ);
      await expect(failed).rejects.toThrow("its own");
      expect(await next).toBe("served");
    });
  });

  it("asks a rule again for each, and nothing it was told for the one before", async () => {
    const one = agent();
    const rule = vi.fn(async () => true);
    const work = () => rememberRuleOutcome("may read posts", rule);
    await runWithAccessMemo(() =>
      servingAiApp(one, async () => {
        await one.asPerson(work, READ);
        await one.asPerson(work, READ);
        expect(rule).toHaveBeenCalledTimes(2);
        // The control: a request's own memo asks once.
        await work();
        await work();
        expect(rule).toHaveBeenCalledTimes(3);
      })
    );
  });

  it("answers what a slow read found only if the pass still stands, and what a change did always", async () => {
    // A clock only the work moves, so whoever else asks the time changes nothing.
    let clock = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    const ends = (kind: typeof READ, ms: number) => {
      const one = agent();
      return servingAiApp(one, () =>
        one.asPerson(async () => {
          clock += ms;
          ask.mockRejectedValue(NextlyError.authRequired());
          return "found";
        }, kind)
      );
    };
    await expect(ends(READ, 2_001)).rejects.toMatchObject({
      code: "AUTH_REQUIRED",
    });
    ask.mockResolvedValue(PASS);
    expect(await ends(READ, 2_000)).toBe("found");
    ask.mockResolvedValue(PASS);
    expect(await ends(CHANGE, 60_000)).toBe("found");
    now.mockRestore();
  });

  it("lets a change ask once more whether it may still be made", async () => {
    const { authenticatedScope } = await heldNow();
    const still = () => personOfScope(authenticatedScope)?.mayStillChange();
    await expect(still()).resolves.toBeUndefined();
    site = "read-only";
    await expect(still()).rejects.toMatchObject({ code: "FORBIDDEN" });
    site = "drafts";
    ask.mockRejectedValue(NextlyError.authRequired());
    await expect(still()).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
  });

  it("begins nothing once its request has ended, what waited its turn included", async () => {
    const one = agent();
    const work = vi.fn(async () => "done");
    await servingAiApp(one, async () => {
      // The request ends while the first is at work: that one is finished.
      const first = one.asPerson(async () => {
        finishAiApp(one);
        return "finished";
      }, READ);
      const waiting = one.asPerson(work, READ);
      expect(await first).toBe("finished");
      await expect(waiting).rejects.toMatchObject({ code: "FORBIDDEN" });
      // Still in the request's own context, as work it left behind is.
      await expect(one.asPerson(work, READ)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    });
    expect(ask).toHaveBeenCalledOnce();
    expect(work).not.toHaveBeenCalled();
  });

  it("refuses work from inside its own work, rather than wait for itself", async () => {
    const one = agent();
    await expect(
      servingAiApp(one, () =>
        one.asPerson(() => one.asPerson(async () => "never", READ), READ)
      )
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("does nothing outside its own request, nor inside another's", async () => {
    const one = agent();
    const other = agent();
    const work = vi.fn(async () => "done");
    await expect(one.asPerson(work, READ)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      servingAiApp(other, () => one.asPerson(work, READ))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(ask).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
  });
});
