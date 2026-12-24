/**
 * A MySQL transaction opened by a statement of one's own keeps the level the adapter reports: the
 * one-shot SET first, then START TRANSACTION, in that order, on the one connection given.
 *
 * What separates it from a plausible broken one: a bare START TRANSACTION (the session's own
 * level), or a SET sent after it, where it would apply to the transaction after this one. So the
 * statements are read in order, and the case with no level reported keeps the bare statement.
 */
import { describe, expect, it } from "vitest";

import { startMysqlTransaction } from "../mysql-transaction-start";

/** The statements `startMysqlTransaction` sends for `level`, in order. */
async function sentFor(
  level: Parameters<typeof startMysqlTransaction>[0]
): Promise<string[]> {
  const sent: string[] = [];
  await startMysqlTransaction(level, statement => {
    sent.push(statement);
    return Promise.resolve();
  });
  return sent;
}

describe("opening a MySQL transaction at the adapter's level", () => {
  it.each([
    ["read committed", "READ COMMITTED"],
    ["repeatable read", "REPEATABLE READ"],
    ["read uncommitted", "READ UNCOMMITTED"],
    ["serializable", "SERIALIZABLE"],
  ] as const)(
    "sends the level %s first, as MySQL spells it, then opens the transaction",
    async (level, spelled) => {
      expect(await sentFor(level)).toEqual([
        `SET TRANSACTION ISOLATION LEVEL ${spelled}`,
        "START TRANSACTION",
      ]);
    }
  );

  it("opens it with the bare statement where the adapter reports no level", async () => {
    expect(await sentFor(undefined)).toEqual(["START TRANSACTION"]);
  });
});
