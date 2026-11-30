/**
 * What the drivers are asked to do. node-postgres is replaced by a recorder,
 * to see each query's own timeout; mysql2 is the real one, pointed at a port
 * where nothing listens, to see that what it prints about a URL's query is
 * kept off the screen.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { connectWithDriver } from "../connection-test/drivers";
import { testConnection } from "../connection-test/test-connection";

const recorded = vi.hoisted(() => ({
  queries: [] as unknown[],
}));

vi.mock("pg", () => {
  class Client {
    on() {}
    async connect() {}
    async query(config: unknown) {
      recorded.queries.push(config);
      return { rows: [] };
    }
    async end() {}
  }
  return { default: { Client } };
});

afterEach(() => {
  recorded.queries.length = 0;
  vi.restoreAllMocks();
});

describe("the drivers the connection test uses", () => {
  it("gives every PostgreSQL query its own timeout, which a query_timeout in the string cannot lift", async () => {
    const connection = await connectWithDriver(
      "postgresql",
      "postgresql://app@localhost:5432/site?query_timeout=0"
    );
    await connection.rows("SELECT 1");
    await connection.close();
    expect(recorded.queries).toEqual([
      { text: "SELECT 1", query_timeout: 10_000 },
    ]);
  });

  it("prints nothing mysql2 says about a URL's query, and gives console.error back", async () => {
    const original = console.error;
    const printed: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args) => {
      printed.push(args);
    });
    const result = await testConnection(
      "mysql",
      "mysql://app:Pw-S3cret@127.0.0.1:1/site?leakyKey=Qu3ry-S3cret&timezone=Not-A-Zone"
    );
    expect(result).toMatchObject({ ok: false, cause: "unreachable" });
    expect(JSON.stringify(printed)).not.toMatch(
      /leakyKey|Qu3ry-S3cret|Not-A-Zone/
    );
    // The silencing lasts only while mysql2 builds the connection.
    expect(console.error).toBe(spy);
    spy.mockRestore();
    expect(console.error).toBe(original);
  });
});
