/**
 * "Set up email" read from the email domain's own records: done once the default provider, which
 * is on, has had a test send accepted. Each read of the delivery log is bounded, so a busy site's
 * log never holds the card up: a test send is found among a provider's first rows (the guided
 * setup tests a provider before it sends anything) or its latest (a test sent again later).
 */
import { describe, expect, it } from "vitest";

import { providerTestAccepted } from "../../email/delivery-record";

interface Provider {
  id: string;
  isActive: boolean;
  isDefault: boolean;
}

interface Delivery {
  providerId: string;
  status: "sent" | "failed";
  templateSlug: string | null;
  templateOwner: string | null;
  providerOrigin: string | null;
}

const TEST_SEND = {
  status: "sent",
  templateSlug: null,
  templateOwner: null,
  providerOrigin: null,
} as const;
const ORDINARY = {
  status: "sent",
  templateSlug: null,
  templateOwner: "none",
  providerOrigin: "stored",
} as const;

type Condition = { column: string; op: string; value?: unknown };
type Options = {
  where?: { and: Condition[] };
  limit?: number;
  orderBy?: Array<{ column: string; direction: string }>;
};

/** A delivery log over `providers` and `deliveries` (oldest first), recording every read. */
function logOf(providers: Provider[], deliveries: Delivery[]) {
  const reads: Array<{ table: string } & Options> = [];
  const matches = (
    row: Record<string, unknown>,
    where?: { and: Condition[] }
  ) =>
    (where?.and ?? []).every(({ column, op, value }) => {
      if (op === "=") return row[column] === value;
      if (op === "IN") return (value as unknown[]).includes(row[column]);
      if (op === "IS NULL") return row[column] === null;
      throw new Error(`no ${op} in this log`);
    });
  const db = {
    select: async <T>(table: string, options: Options = {}): Promise<T[]> => {
      reads.push({ table, ...options });
      const rows: Array<Record<string, unknown>> =
        table === "email_providers"
          ? providers.map(provider => ({ ...provider }))
          : deliveries.map(delivery => ({ ...delivery }));
      const order = options.orderBy?.[0];
      const ordered = order?.direction === "desc" ? [...rows].reverse() : rows;
      return ordered
        .filter(row => matches(row, options.where))
        .slice(0, options.limit ?? Infinity) as T[];
    },
  };
  return { db: db as never, reads };
}

const DEFAULT: Provider = { id: "p1", isActive: true, isDefault: true };
const ON_NOT_DEFAULT: Provider = { id: "p2", isActive: true, isDefault: false };
const busy = (count: number): Delivery[] =>
  Array.from({ length: count }, () => ({ providerId: "p1", ...ORDINARY }));

describe("whether the default provider had a test send accepted", () => {
  it("is done once the default provider's test send was accepted", async () => {
    const { db } = logOf([DEFAULT], [{ providerId: "p1", ...TEST_SEND }]);
    expect(await providerTestAccepted(db)).toBe(true);
  });

  /**
   * Only the default provider sends a site's mail, so only its accepted test
   * send says email works. Another provider that is on, tested and accepted,
   * says nothing about the mail the site sends.
   */
  it("is not done by another provider's test send, though it is on", async () => {
    const { db } = logOf(
      [DEFAULT, ON_NOT_DEFAULT],
      [{ providerId: "p2", ...TEST_SEND }]
    );
    expect(await providerTestAccepted(db)).toBe(false);
    const both = logOf(
      [DEFAULT, ON_NOT_DEFAULT],
      [
        { providerId: "p2", ...TEST_SEND },
        { providerId: "p1", ...TEST_SEND },
      ]
    );
    expect(await providerTestAccepted(both.db)).toBe(true);
  });

  it("is not done for a provider that is off, whatever its test send said", async () => {
    const { db } = logOf(
      [{ id: "p3", isActive: false, isDefault: false }],
      [{ providerId: "p3", ...TEST_SEND }]
    );
    expect(await providerTestAccepted(db)).toBe(false);
  });

  it("takes neither a site's own send nor a failed test for a test send accepted", async () => {
    const { db } = logOf(
      [DEFAULT],
      [
        { providerId: "p1", ...ORDINARY },
        { providerId: "p1", ...TEST_SEND, status: "failed" },
      ]
    );
    expect(await providerTestAccepted(db)).toBe(false);
  });

  it("finds a test send among the provider's first rows on a busy log", async () => {
    const { db } = logOf(
      [DEFAULT],
      [{ providerId: "p1", ...TEST_SEND }, ...busy(500)]
    );
    expect(await providerTestAccepted(db)).toBe(true);
  });

  it("finds a test send among the provider's latest rows on a busy log", async () => {
    const { db } = logOf(
      [DEFAULT],
      [...busy(500), { providerId: "p1", ...TEST_SEND }]
    );
    expect(await providerTestAccepted(db)).toBe(true);
  });

  it("reads a bounded number of the provider's rows, in order of when they were sent", async () => {
    const { db, reads } = logOf([DEFAULT], busy(500));
    expect(await providerTestAccepted(db)).toBe(false);
    const logReads = reads.filter(read => read.table === "email_deliveries");
    expect(logReads.length).toBeGreaterThan(0);
    for (const read of logReads) {
      expect(read.limit).toBeLessThanOrEqual(50);
      expect(read.orderBy?.[0]?.column).toBe("createdAt");
      expect(read.where?.and).toContainEqual({
        column: "providerId",
        op: "IN",
        value: ["p1"],
      });
    }
  });

  it("reads the log the same few times however many providers are on", async () => {
    const providers: Provider[] = Array.from({ length: 12 }, (_, index) => ({
      id: `p${index}`,
      isActive: true,
      isDefault: index === 0,
    }));
    const { db, reads } = logOf(providers, busy(100));
    expect(await providerTestAccepted(db)).toBe(false);
    // One read of the providers, and at most two of the log.
    expect(reads.length).toBeLessThanOrEqual(3);
  });

  it("starts no read once the setup answer's deadline has fired", async () => {
    const stop = new AbortController();
    const { db, reads } = logOf([DEFAULT], busy(10));
    stop.abort();
    await expect(providerTestAccepted(db, stop.signal)).rejects.toThrow();
    expect(reads).toEqual([]);
  });
});
