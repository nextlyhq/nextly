/**
 * A database that refuses one statement, for the tests of a delete that fails part-way.
 *
 * @module domains/collections/__tests__/helpers/fail-statements
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { vi } from "vitest";

import type { TestNextly } from "../../../../plugins/test-nextly";
import { CollectionFileManager } from "../../../../services/collection-file-manager";

/**
 * Fail every statement matching `pattern`, however it reaches the database:
 * on the adapter, on a transaction, or inside a whole migration the file
 * manager runs. The delete is then failed at that statement wherever it runs
 * it. Returns how many statements it failed.
 */
export function failStatements(
  adapter: TestNextly["adapter"],
  pattern: RegExp
): () => number {
  let failed = 0;
  const refuse = (statement: string) => {
    if (!pattern.test(statement)) return;
    failed += 1;
    throw new Error(`injected failure: ${statement}`);
  };
  const runMigration = CollectionFileManager.prototype.runMigration;
  vi.spyOn(CollectionFileManager.prototype, "runMigration").mockImplementation(
    async function (this: CollectionFileManager, migrationSQL: string) {
      // Statements are separated by breakpoints and each ends its own line.
      for (const line of migrationSQL.split("\n")) refuse(line.trim());
      return runMigration.call(this, migrationSQL);
    }
  );
  const executeQuery = adapter.executeQuery.bind(adapter);
  vi.spyOn(adapter, "executeQuery").mockImplementation(
    async (statement, params) => {
      refuse(statement);
      return executeQuery(statement, params);
    }
  );
  const transaction = adapter.transaction.bind(adapter);
  vi.spyOn(adapter, "transaction").mockImplementation((work, options) =>
    transaction(
      tx =>
        work(
          new Proxy(tx, {
            get(target, key) {
              if (key === "execute") {
                return async (
                  statement: string,
                  params?: Parameters<TransactionContext["execute"]>[1]
                ) => {
                  refuse(statement);
                  return target.execute(statement, params);
                };
              }
              const value: unknown = Reflect.get(target, key);
              return typeof value === "function" ? value.bind(target) : value;
            },
          })
        ),
      options
    )
  );
  return () => failed;
}

/**
 * A DROP of exactly `table` (not its companion): quoted, then the statement's
 * end. `IF EXISTS` where the teardown drops it, without it where a written
 * migration does.
 */
export function dropOf(table: string): RegExp {
  return new RegExp(
    `DROP TABLE (IF EXISTS )?[\`"]${table}[\`"](\\s+CASCADE)?;?\\s*$`
  );
}
