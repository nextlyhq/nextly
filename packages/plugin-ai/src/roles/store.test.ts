/**
 * Saving a role's mapping when two first saves of the same role race: both
 * find no row, and the insert of one loses to the other's on the settings'
 * unique key. Over a stand-in database that plays that race; the key store's
 * integration suite runs the real tables on each database.
 */
import type { PluginAuditApi, PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { resolveOptions } from "../options";

import { createRoleStore } from "./store";

/**
 * A database whose first save of a role races another: the update finds no
 * row, the insert fails on the unique key, and the retried update finds
 * `retried` rows (1 when the other request's row is there to replace).
 */
function racingDb(retried: number) {
  let updates = 0;
  const db = {
    table: () => ({ key: "key" }),
    update: () => ({
      where: () => {
        updates += 1;
        return Promise.resolve(updates === 1 ? 0 : retried);
      },
    }),
    insert: () =>
      Promise.reject(new Error("UNIQUE constraint failed: ai__settings.key")),
  };
  return db as unknown as PluginContext["db"];
}

function storeOver(db: PluginContext["db"]) {
  const written: Parameters<PluginAuditApi["write"]>[0][] = [];
  const audit: PluginAuditApi = {
    write: event => {
      written.push(event);
      return Promise.resolve();
    },
  };
  const store = createRoleStore(
    resolveOptions({ providers: [{ kind: "openai" }] }),
    { db, audit: () => audit }
  );
  return { store, written };
}

const change = {
  role: "writer",
  mapping: { provider: "openai", model: "a-model-the-list-does-not-know" },
  actorUserId: "owner-1",
  via: "api",
} as const;

describe("two first saves of a role at once", () => {
  it("replace the row the other added, and record the change", async () => {
    const { store, written } = storeOver(racingDb(1));
    await store.set(change);
    expect(written).toHaveLength(1);
  });

  it("fail only when the row is still missing after the insert lost", async () => {
    const { store, written } = storeOver(racingDb(0));
    await expect(store.set(change)).rejects.toThrow("UNIQUE");
    expect(written).toEqual([]);
  });
});
