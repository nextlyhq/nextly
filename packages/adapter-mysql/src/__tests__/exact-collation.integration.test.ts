// The collation a real MySQL 8 server compares text exactly by, as the adapter
// reports it once connected: `utf8mb4_0900_bin`, which does not pad. Checked
// against the server's own comparison too, so the report cannot pass while
// the collation it names would hold `tail` and `tail ` as one value.
//
// Self-skips when TEST_MYSQL_URL is unset.

import { afterAll, describe, expect, it } from "vitest";

import { createMySqlAdapter, type MySqlAdapter } from "../index";

const TEST_DB_URL = process.env.TEST_MYSQL_URL;

describe.skipIf(!TEST_DB_URL)(
  "the exact collation a MySQL 8 server reports",
  () => {
    let adapter: MySqlAdapter | undefined;

    afterAll(async () => {
      await adapter?.disconnect();
    });

    it("is utf8mb4_0900_bin, which keeps tail and tail  apart", async () => {
      adapter = createMySqlAdapter({ url: TEST_DB_URL as string });
      expect(adapter.getCapabilities().exactCollation).toBeUndefined();
      await adapter.connect();

      const reported = adapter.getCapabilities().exactCollation;
      expect(reported).toEqual({
        name: "utf8mb4_0900_bin",
        padsTrailingSpaces: false,
      });

      // The server's own answer under the name reported, and under the one an
      // earlier release used, which pads.
      const rows = await adapter.executeQuery<{
        exact: number;
        padded: number;
      }>(
        `SELECT (_utf8mb4'tail' COLLATE ${String(reported?.name)} = _utf8mb4'tail ') AS exact,
              (_utf8mb4'tail' COLLATE utf8mb4_bin = _utf8mb4'tail ') AS padded`
      );
      expect(Number(rows[0]?.exact)).toBe(0);
      expect(Number(rows[0]?.padded)).toBe(1);
    });
  }
);
