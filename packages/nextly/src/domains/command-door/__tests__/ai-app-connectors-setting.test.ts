/**
 * Changing who may connect AI apps, over a stand-in `nextly_meta`: made as the
 * AI access level's change is (`ai-access-change.test.ts` holds that path),
 * from the version the person saw, to roles the site has.
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AI_APP_CONNECTORS_DEFAULT } from "../../ai/ai-contract";
import { forgetAILock, recordAILock } from "../../ai/ai-switch";
import { fakeMeta, type FakeMeta } from "../../usage-data/__tests__/fake-meta";
import {
  AI_APP_CONNECTORS_META_KEY,
  connectorsLabel,
  connectorsStateOf,
  type AIAppConnectorsChoice,
} from "../ai-app-connectors";
import {
  changeAIAppConnectors,
  type AIAppConnectorsChangeDeps,
} from "../ai-app-connectors-setting";

const ACTOR = { type: "user" as const, id: "u1" };
const DB = { drizzle: true };
const TX = { getDrizzle: () => DB } as unknown as TransactionContext;
const ROLES = [
  { id: "r-editor", name: "Editor", slug: "editor", isSystem: true },
  { id: "r-support", name: "Support", slug: "support", isSystem: false },
];

const stored = (choice: unknown, changeId = "seen") => ({
  [AI_APP_CONNECTORS_META_KEY]: {
    changeId,
    changedAt: "2026-12-01T00:00:00.000Z",
    changedBy: { type: "user", id: "u0" },
    via: "settings",
    choice,
  },
});

function over(meta: FakeMeta) {
  const record = vi.fn<AIAppConnectorsChangeDeps["record"]>(
    async () => undefined
  );
  const transaction: AIAppConnectorsChangeDeps["transaction"] = work =>
    work(TX);
  const change = (version: string | null, to: AIAppConnectorsChoice) =>
    changeAIAppConnectors(
      { meta, transaction, roles: ROLES, record },
      { version, to, actor: ACTOR }
    );
  return { record, change };
}

const heldBy = (meta: FakeMeta): unknown => {
  const raw = meta.rows.get(AI_APP_CONNECTORS_META_KEY);
  return raw === undefined ? undefined : JSON.parse(raw);
};

afterEach(() => forgetAILock());

describe("changing who may connect AI apps", () => {
  it("stores the first choice with who and when, and records it in the same transaction", async () => {
    const meta = fakeMeta();
    const { change, record } = over(meta);
    const to = { who: "chosen", roleIds: ["r-editor", "r-support"] } as const;
    const { changed, state } = await change(null, {
      who: to.who,
      roleIds: [...to.roleIds],
    });
    expect(changed).toBe(true);
    expect(state.choice).toEqual(to);
    expect(heldBy(meta)).toEqual({
      choice: to,
      changeId: state.version,
      changedAt: state.changedAt,
      changedBy: ACTOR,
      via: "settings",
    });
    expect(meta.executors.every(executor => executor === DB)).toBe(true);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      {
        from: { choice: { who: "default" }, version: null, changedAt: null },
        at: new Date(state.changedAt ?? ""),
        changeId: state.version,
      },
      TX
    );
  });

  it("changes and records nothing when it is already so, whatever version was seen", async () => {
    const meta = fakeMeta(stored({ who: "super-admins" }));
    const before = heldBy(meta);
    const { change, record } = over(meta);
    expect((await change("older", { who: "super-admins" })).changed).toBe(
      false
    );
    expect(heldBy(meta)).toEqual(before);
    expect(record).not.toHaveBeenCalled();
  });

  it("refuses a change from a version someone else has changed since, naming what it is now", async () => {
    const meta = fakeMeta(
      stored({ who: "chosen", roleIds: ["r-gone", "r-support"] })
    );
    const before = heldBy(meta);
    const { change, record } = over(meta);
    for (const version of [null, "older"]) {
      await expect(
        change(version, { who: "super-admins" })
      ).rejects.toMatchObject({
        code: "CONFLICT",
        publicMessage:
          "Who may connect AI apps was changed to Chosen roles (Support) by someone else. Reload to see it, then choose again.",
      });
    }
    expect(heldBy(meta)).toEqual(before);
    expect(record).not.toHaveBeenCalled();
    // The control: from the version stored, it moves.
    expect((await change("seen", { who: "super-admins" })).changed).toBe(true);
  });

  it("refuses a role the site does not have, Public among them, before anything is read", async () => {
    const meta = fakeMeta();
    const { change, record } = over(meta);
    // Neither is among the roles a person can hold, which is what is offered.
    for (const id of ["r-public", "r-deleted"]) {
      await expect(
        change(null, { who: "chosen", roleIds: ["r-editor", id] })
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    }
    expect(meta.getEntry).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it("replaces a record that cannot be read", async () => {
    const meta = fakeMeta({ [AI_APP_CONNECTORS_META_KEY]: "broken" });
    const { change } = over(meta);
    expect((await change(null, { who: "default" })).changed).toBe(true);
    expect(heldBy(meta)).toMatchObject({ choice: { who: "default" } });
  });

  it("is made while the site holds AI off, which it opens nothing of", async () => {
    recordAILock({ environment: {}, configuration: true });
    const { change } = over(fakeMeta());
    expect((await change(null, { who: "super-admins" })).changed).toBe(true);
  });
});

describe("a choice as a person reads it", () => {
  it("names the default as the one place that decides it does", () => {
    expect(connectorsLabel({ who: "default" }, ROLES)).toBe(
      AI_APP_CONNECTORS_DEFAULT.label
    );
  });

  it("names the chosen roles the site still has, and says when none is left", () => {
    const chosen = (...roleIds: string[]) =>
      connectorsLabel({ who: "chosen", roleIds }, ROLES);
    expect(chosen("r-editor", "r-gone", "r-support")).toBe(
      "Chosen roles (Editor, Support)"
    );
    expect(chosen("r-gone")).toBe("Chosen roles (none left)");
  });

  it("names super admins only, and a record that cannot be read", () => {
    expect(connectorsLabel({ who: "super-admins" }, ROLES)).toBe(
      "Super admins only"
    );
    const unreadable = connectorsStateOf({ present: true, value: "broken" });
    expect(connectorsLabel(unreadable.choice, ROLES)).toBe(
      "a choice that could not be read"
    );
  });
});
