/**
 * The upgrade step that seals stored webhook addresses, against a handle that
 * answers as each case needs: it counts only the writes that landed, keeps
 * the address out of a refused write's error, and leaves an address it cannot
 * open as it was. The real databases are covered by the upgrade suite.
 */
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors";
import { nextlyWebhooks } from "../../../schemas/webhooks/sqlite";
import { sealWebhookUrl } from "../address";
import { sealStoredWebhookUrls } from "../seal-stored-urls";

// The SQLite table objects, without loading a dialect through an adapter.
vi.mock("../../../schemas/webhooks", () => ({
  webhookTables: () => ({ nextlyWebhooks }),
}));

const KEY = "seal-step-test-main-secret";
const KEYED_URL =
  "https://hooks.example.com/services/T0001/B0001/k3yInThePath?token=s3cret";

interface Row {
  id: string;
  url: string;
  urlPrefix: string | null;
}

/** A handle whose select answers `rows` and whose writes answer `write`. */
function handle(rows: Row[], write: (data: unknown) => unknown) {
  const writes: unknown[] = [];
  return {
    writes,
    db: {
      select: () => ({ from: () => ({ where: async () => rows }) }),
      update: () => ({
        set: (data: unknown) => ({
          where: async () => {
            writes.push(data);
            return write(data);
          },
        }),
      }),
    },
  };
}

describe("sealing stored webhook addresses", () => {
  it("counts the writes that landed, not the rows it read", async () => {
    let call = 0;
    // The second row was replaced by the running site after the read, so its
    // conditional write changes nothing.
    const { db } = handle(
      [
        { id: "w1", url: KEYED_URL, urlPrefix: null },
        { id: "w2", url: "https://example.com/hooks/in", urlPrefix: null },
      ],
      () => ({ changes: call++ === 0 ? 1 : 0 })
    );

    expect(await sealStoredWebhookUrls(db, "sqlite", KEY)).toBe(1);
  });

  it("keeps the stored address out of the error when the database refuses a write", async () => {
    const { db } = handle(
      [{ id: "w1", url: KEYED_URL, urlPrefix: null }],
      () => {
        // A driver's error quotes the statement's parameters.
        throw new Error(
          `Failed query: update "nextly_webhooks" params: ${KEYED_URL}`
        );
      }
    );

    const error = await sealStoredWebhookUrls(db, "sqlite", KEY).catch(
      (err: unknown) => err
    );

    expect(error).toBeInstanceOf(NextlyError);
    const told = [
      (error as Error).message,
      JSON.stringify(error),
      String((error as Error).cause ?? ""),
    ].join(" ");
    expect(told).toContain("w1");
    expect(told).not.toContain("k3yInThePath");
    expect(told).not.toContain("s3cret");
  });

  it("leaves a sealed address it cannot open as it was, and goes on", async () => {
    const { db, writes } = handle(
      [
        {
          id: "w1",
          url: sealWebhookUrl(KEYED_URL, "another-servers-main-secret"),
          urlPrefix: null,
        },
      ],
      () => ({ changes: 1 })
    );

    expect(await sealStoredWebhookUrls(db, "sqlite", KEY)).toBe(0);
    expect(writes).toEqual([]);
  });
});
