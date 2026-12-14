/**
 * The failed webhook delivery alert as declared, the words it says, what it
 * keeps of a webhook's address, and what the delivery engine's calls record.
 *
 * The recording calls are driven against a fake notices service in the
 * container; the delivery engine raising and closing the alert against a real
 * database is in `delivery-failed-alerts.integration.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import {
  clearNoticeKindsForTests,
  registerNoticeKind,
} from "../../notices/notice-kinds";
import {
  WEBHOOK_DELIVERY_FAILED_NOTICE,
  deliveryFailureAlerts,
  deliveryFailureOccurrence,
  failedDeliveryWords,
  openFailuresOfDelivery,
  webhookDeliveriesPath,
  webhookHost,
  webhooksNoLongerDelivering,
} from "../delivery-failed-notice";
import { webhookUrlPrefix } from "../address";
import type { VersionsSelectOptions } from "../../versions/db-api";

/** When a delivery in these cases failed. */
const FAILED_AT = new Date("2026-12-04T10:00:00.000Z");

afterEach(() => {
  clearNoticeKindsForTests();
  container.clear();
  vi.restoreAllMocks();
});

describe("the failed delivery alert as declared", () => {
  it("is an alert that is not critical, in the app and by email at most hourly", () => {
    expect(WEBHOOK_DELIVERY_FAILED_NOTICE.key).toBe("webhooks.delivery-failed");
    expect(WEBHOOK_DELIVERY_FAILED_NOTICE.intent).toBe("operational");
    expect(WEBHOOK_DELIVERY_FAILED_NOTICE.critical).toBe(false);
    expect(WEBHOOK_DELIVERY_FAILED_NOTICE.channels).toEqual({
      inApp: true,
      email: true,
      emailTiming: "hourly",
    });
  });

  it("goes to everyone who may manage webhooks", () => {
    expect(WEBHOOK_DELIVERY_FAILED_NOTICE.audience).toEqual({
      action: "update",
      resource: "webhooks",
    });
  });

  it("is about a webhook, closes by its own rule, and links each one", () => {
    expect(WEBHOOK_DELIVERY_FAILED_NOTICE.subjectType).toBe("webhook");
    expect(typeof WEBHOOK_DELIVERY_FAILED_NOTICE.resolve).toBe("function");
    expect(typeof WEBHOOK_DELIVERY_FAILED_NOTICE.link).toBe("function");
  });

  it("groups the failures to one host into one row", () => {
    const group = WEBHOOK_DELIVERY_FAILED_NOTICE.group;
    expect(group?.({ host: "a.example.com", problem: "exhausted" })).toBe(
      group?.({ host: "a.example.com", problem: "rejected", status: 410 })
    );
    expect(group?.({ host: "a.example.com", problem: "exhausted" })).not.toBe(
      group?.({ host: "b.example.com", problem: "exhausted" })
    );
  });

  it("registers", () => {
    expect(() =>
      registerNoticeKind(WEBHOOK_DELIVERY_FAILED_NOTICE)
    ).not.toThrow();
  });

  it("closes nothing without a database to ask", async () => {
    expect(await WEBHOOK_DELIVERY_FAILED_NOTICE.resolve?.(["w1"])).toEqual(
      new Set()
    );
  });
});

describe("the alert's words", () => {
  const one = (data: Parameters<typeof failedDeliveryWords>[0]) =>
    failedDeliveryWords(data, 1);

  it("names the host and says the delivery will not be retried", () => {
    expect(one({ host: "orders.example.com", problem: "exhausted" })).toEqual({
      title: "A webhook delivery to orders.example.com failed",
      body: "It will not be retried: it kept failing and every retry was used.",
    });
  });

  it("says the status a refusing address answered with", () => {
    expect(
      one({ host: "orders.example.com", problem: "rejected", status: 410 }).body
    ).toBe("It will not be retried: the address answered 410.");
  });

  it("says why for every problem, each in words of its own", () => {
    const bodies = (
      [
        "rejected",
        "exhausted",
        "blocked-address",
        "no-signing-secret",
        "unreadable-signing-secret",
      ] as const
    ).map(problem => one({ host: "h", problem }).body);
    expect(new Set(bodies).size).toBe(bodies.length);
    for (const body of bodies)
      expect(body).toMatch(/^It will not be retried: .+\.$/);
  });

  it("counts the failures to one host for a group", () => {
    expect(
      failedDeliveryWords(
        { host: "orders.example.com", problem: "exhausted" },
        3
      )
    ).toEqual({ title: "3 webhook deliveries failed to orders.example.com" });
  });
});

describe("what the alert keeps of a webhook's address", () => {
  it("keeps the host and its port only", () => {
    expect(
      webhookHost("https://hooks.example.com:8443/in/s3cret-path?token=abc#f")
    ).toBe("hooks.example.com:8443");
  });

  it("drops credentials written into the address", () => {
    expect(webhookHost("https://user:hunter2@hooks.example.com/in")).toBe(
      "hooks.example.com"
    );
  });

  it("names an address it cannot read without repeating it", () => {
    expect(webhookHost("not a url with token=abc")).toBe(
      "an unreadable address"
    );
  });
});

describe("where the alert leads", () => {
  it("is the webhook's deliveries", () => {
    expect(webhookDeliveriesPath("w1")).toBe(
      "/admin/settings/webhooks/w1/deliveries"
    );
  });

  it("encodes an id that would leave the webhook's path", () => {
    expect(webhookDeliveriesPath("../x?y")).toBe(
      "/admin/settings/webhooks/..%2Fx%3Fy/deliveries"
    );
  });
});

describe("which webhooks no longer deliver", () => {
  /** A database holding these webhooks, read by id. */
  function db(rows: { id: string; enabled: unknown; deletedAt: unknown }[]) {
    return {
      select: vi.fn(async (_table: string, options?: VersionsSelectOptions) => {
        const clause = options?.where?.and?.[0];
        const ids =
          clause && "value" in clause && Array.isArray(clause.value)
            ? (clause.value as string[])
            : [];
        return rows.filter(row => ids.includes(row.id)) as never[];
      }),
    };
  }

  it("is those gone, deleted or turned off; one on and present still delivers", async () => {
    const gone = await webhooksNoLongerDelivering(
      db([
        { id: "on", enabled: true, deletedAt: null },
        { id: "on-sqlite", enabled: 1, deletedAt: null },
        { id: "off", enabled: false, deletedAt: null },
        { id: "off-sqlite", enabled: 0, deletedAt: null },
        // Still marked on: deleted alone ends its deliveries.
        { id: "deleted", enabled: true, deletedAt: new Date() },
      ]),
      ["on", "on-sqlite", "off", "off-sqlite", "deleted", "missing"]
    );
    expect(gone).toEqual(new Set(["off", "off-sqlite", "deleted", "missing"]));
  });

  it("reads many webhooks a statement per 500", async () => {
    const ids = Array.from({ length: 1001 }, (_, n) => `w${n}`);
    const reads = db([]);
    await webhooksNoLongerDelivering(reads, ids);
    expect(reads.select).toHaveBeenCalledTimes(3);
  });
});

/** A notices service in the container that records what it is asked. */
function fakeNotices(over: Record<string, unknown> = {}) {
  const service = {
    recordForAudience: vi.fn(async () => undefined),
    resolve: vi.fn(async () => undefined),
    ...over,
  };
  container.register("noticesService", () => service);
  return service;
}

describe("what the delivery engine's calls record", () => {
  it("records a failed delivery about its webhook, keeping the host alone", async () => {
    const service = fakeNotices();
    await deliveryFailureAlerts(undefined).failed({
      id: "d1",
      webhookId: "w1",
      urlPrefix: webhookUrlPrefix(
        "https://hooks.example.com/in/s3cret?token=abc"
      ),
      problem: "rejected",
      status: 403,
      failedAt: FAILED_AT,
    });
    expect(service.recordForAudience).toHaveBeenCalledWith({
      kind: WEBHOOK_DELIVERY_FAILED_NOTICE,
      subjectId: "w1",
      occurrence: "d1@2026-12-04T10:00:00.000Z",
      data: { host: "hooks.example.com", problem: "rejected", status: 403 },
      actor: null,
    });
    expect(JSON.stringify(service.recordForAudience.mock.calls)).not.toMatch(
      /s3cret|token/
    );
  });

  it("keeps no status for a delivery that has none", async () => {
    const service = fakeNotices();
    await deliveryFailureAlerts(undefined).failed({
      id: "d2",
      webhookId: "w1",
      urlPrefix: webhookUrlPrefix("https://hooks.example.com/in"),
      problem: "no-signing-secret",
      failedAt: FAILED_AT,
    });
    expect(service.recordForAudience).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { host: "hooks.example.com", problem: "no-signing-secret" },
      })
    );
  });

  it("closes the webhook's failures when it is fixed", async () => {
    const service = fakeNotices();
    await deliveryFailureAlerts(undefined).fixed("w1");
    expect(service.resolve).toHaveBeenCalledWith({
      kind: WEBHOOK_DELIVERY_FAILED_NOTICE,
      subjectId: "w1",
    });
  });

  it("closes only the failures recorded at or before a delivery that arrived", async () => {
    const service = fakeNotices();
    // Open items of webhook w1: one failed before the delivery that arrived,
    // one failed after it (a concurrent delivery recorded it in between).
    container.register("adapter", () => ({
      select: vi.fn(async () => [
        { occurrence: "d1@2026-12-04T10:00:00.000Z" },
        { occurrence: "d2@2026-12-04T12:00:00.000Z" },
      ]),
    }));
    await deliveryFailureAlerts(undefined).fixed(
      "w1",
      new Date("2026-12-04T11:00:00.000Z")
    );
    expect(service.resolve.mock.calls).toEqual([
      [
        {
          kind: WEBHOOK_DELIVERY_FAILED_NOTICE,
          subjectId: "w1",
          occurrence: "d1@2026-12-04T10:00:00.000Z",
        },
      ],
    ]);
  });

  it("records nothing, and does not throw, on an install without notices", async () => {
    const alerts = deliveryFailureAlerts(undefined);
    await expect(
      alerts.failed({
        id: "d1",
        webhookId: "w1",
        urlPrefix: webhookUrlPrefix("https://h/"),
        problem: "exhausted",
        failedAt: FAILED_AT,
      })
    ).resolves.toBeUndefined();
    await expect(alerts.fixed("w1")).resolves.toBeUndefined();
  });

  it("logs a write that fails instead of throwing it into the delivery", async () => {
    fakeNotices({
      recordForAudience: vi.fn(async () => {
        throw new Error("connect to postgres://app:pw@db/x refused");
      }),
      resolve: vi.fn(async () => {
        throw new Error("db gone");
      }),
    });
    const warn = vi.fn();
    const alerts = deliveryFailureAlerts({ warn });
    await expect(
      alerts.failed({
        id: "d1",
        webhookId: "w1",
        urlPrefix: webhookUrlPrefix("https://h/"),
        problem: "exhausted",
        failedAt: FAILED_AT,
      })
    ).resolves.toBeUndefined();
    await expect(alerts.fixed("w1")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("pw@");
  });
});

describe("a notices service the container cannot build", () => {
  it("is logged, never thrown into the delivery or the endpoint service", async () => {
    container.register("noticesService", () => {
      throw new Error("noticesService needs the adapter");
    });
    const warn = vi.fn();
    const alerts = deliveryFailureAlerts({ warn });
    await expect(
      alerts.failed({
        id: "d1",
        webhookId: "w1",
        urlPrefix: webhookUrlPrefix("https://h/"),
        problem: "exhausted",
        failedAt: FAILED_AT,
      })
    ).resolves.toBeUndefined();
    await expect(alerts.fixed("w1")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe("each failure of a delivery", () => {
  it("is its own item, named by the delivery and when it failed", () => {
    const first = deliveryFailureOccurrence({ id: "d1", failedAt: FAILED_AT });
    const again = deliveryFailureOccurrence({
      id: "d1",
      failedAt: new Date(FAILED_AT.getTime() + 60_000),
    });
    expect(first).toBe("d1@2026-12-04T10:00:00.000Z");
    // A redelivery that fails again is a new item, so an alert already fixed
    // is raised again rather than kept closed.
    expect(again).not.toBe(first);
  });
});

describe("a redelivery", () => {
  /** A database whose notices table holds these open items of webhook w1. */
  function adapterWith(occurrences: string[]) {
    const select = vi.fn(async () =>
      occurrences.map(occurrence => ({ occurrence }))
    );
    container.register("adapter", () => ({ select }));
    return select;
  }

  it("acts on the redelivered delivery's open failure, and no other delivery's", async () => {
    adapterWith([
      "d1@2026-12-04T10:00:00.000Z",
      "d10@2026-12-04T11:00:00.000Z",
    ]);
    // "d10" starts with "d1" too: the delivery is matched whole.
    expect(await openFailuresOfDelivery("w1", "d1", undefined)).toEqual([
      "d1@2026-12-04T10:00:00.000Z",
    ]);
  });

  it("closes only the failures found before the delivery was re-armed, not one it recorded since", async () => {
    const service = fakeNotices();
    // By the time the alert is told, the re-armed delivery has already failed
    // again and recorded a new item.
    adapterWith(["d1@2026-12-04T10:00:00.000Z", "d1@2026-12-04T12:00:00.000Z"]);
    await deliveryFailureAlerts(undefined).redelivered("w1", "d1", [
      "d1@2026-12-04T10:00:00.000Z",
    ]);
    expect(service.resolve.mock.calls).toEqual([
      [
        {
          kind: WEBHOOK_DELIVERY_FAILED_NOTICE,
          subjectId: "w1",
          occurrence: "d1@2026-12-04T10:00:00.000Z",
        },
      ],
    ]);
  });

  it("closes nothing when the delivery had no open failure", async () => {
    const service = fakeNotices();
    adapterWith([]);
    const actedOn = await openFailuresOfDelivery("w1", "d1", undefined);
    await deliveryFailureAlerts(undefined).redelivered("w1", "d1", actedOn);
    expect(service.resolve).not.toHaveBeenCalled();
  });

  it("logs a read that fails instead of throwing it into the redelivery", async () => {
    fakeNotices();
    container.register("adapter", () => ({
      select: vi.fn(async () => {
        throw new Error("db gone");
      }),
    }));
    const warn = vi.fn();
    await expect(openFailuresOfDelivery("w1", "d1", { warn })).resolves.toEqual(
      []
    );
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("a failure recorded after a delivery to its webhook arrived", () => {
  /** When the failure in these cases happened: between whole seconds. */
  const FAILED = new Date("2026-12-04T10:00:00.250Z");
  const OCCURRENCE = "d1@2026-12-04T10:00:00.250Z";

  /**
   * A database whose deliveries table holds these rows, read through the
   * equality filters, order and limit a select asks for.
   */
  function deliveriesTable(
    rows: { webhookId: string; status: string; updatedAt: Date }[]
  ) {
    const select = vi.fn(
      async (table: string, options?: VersionsSelectOptions) => {
        if (table !== "nextly_webhook_deliveries") return [];
        let found = rows.filter(row =>
          (options?.where?.and ?? []).every(clause => {
            if (!("column" in clause) || clause.op !== "=") {
              throw new Error("the fake reads equality filters only");
            }
            return (
              (row as Record<string, unknown>)[clause.column] === clause.value
            );
          })
        );
        for (const order of options?.orderBy ?? []) {
          const sign = order.direction === "desc" ? -1 : 1;
          found = [...found].sort(
            (a, b) =>
              sign *
              (Number((a as Record<string, unknown>)[order.column]) -
                Number((b as Record<string, unknown>)[order.column]))
          );
        }
        return found.slice(0, options?.limit) as never[];
      }
    );
    container.register("adapter", () => ({ select }));
    return select;
  }

  /** The delivery engine telling the alert of the failure at FAILED. */
  async function fail(warn = vi.fn(), failedAt = FAILED) {
    await deliveryFailureAlerts({ warn }).failed({
      id: "d1",
      webhookId: "w1",
      urlPrefix: webhookUrlPrefix("https://hooks.example.com/in"),
      problem: "rejected",
      status: 410,
      failedAt,
    });
    return warn;
  }

  const closedOnce = [
    [
      {
        kind: WEBHOOK_DELIVERY_FAILED_NOTICE,
        subjectId: "w1",
        occurrence: OCCURRENCE,
      },
    ],
  ];

  it("closes at once when a later delivery already arrived", async () => {
    const service = fakeNotices();
    deliveriesTable([
      {
        webhookId: "w1",
        status: "delivered",
        updatedAt: new Date("2026-12-04T10:00:00.900Z"),
      },
    ]);
    await fail();
    expect(service.recordForAudience).toHaveBeenCalledTimes(1);
    expect(service.resolve.mock.calls).toEqual(closedOnce);
  });

  it("stays open with no later delivery", async () => {
    const service = fakeNotices();
    deliveriesTable([]);
    await fail();
    expect(service.recordForAudience).toHaveBeenCalledTimes(1);
    expect(service.resolve).not.toHaveBeenCalled();
  });

  it("closes for a delivery at the very time it failed, as a fix closes, and not one a millisecond before", async () => {
    const atTheTime = fakeNotices();
    deliveriesTable([
      { webhookId: "w1", status: "delivered", updatedAt: FAILED },
    ]);
    await fail();
    expect(atTheTime.resolve.mock.calls).toEqual(closedOnce);

    container.clear();
    const before = fakeNotices();
    deliveriesTable([
      {
        webhookId: "w1",
        status: "delivered",
        updatedAt: new Date(FAILED.getTime() - 1),
      },
    ]);
    await fail();
    expect(before.recordForAudience).toHaveBeenCalledTimes(1);
    expect(before.resolve).not.toHaveBeenCalled();
  });

  it("is decided by the webhook's latest delivery that arrived, not another webhook's or one that did not arrive", async () => {
    const service = fakeNotices();
    const later = new Date("2026-12-04T11:00:00.100Z");
    deliveriesTable([
      {
        webhookId: "w1",
        status: "delivered",
        updatedAt: new Date("2026-12-04T09:00:00.100Z"),
      },
      { webhookId: "w2", status: "delivered", updatedAt: later },
      { webhookId: "w1", status: "failed", updatedAt: later },
      { webhookId: "w1", status: "pending", updatedAt: later },
    ]);
    await fail();
    expect(service.resolve).not.toHaveBeenCalled();

    container.clear();
    const latest = fakeNotices();
    deliveriesTable([
      {
        webhookId: "w1",
        status: "delivered",
        updatedAt: new Date("2026-12-04T09:00:00.100Z"),
      },
      { webhookId: "w1", status: "delivered", updatedAt: later },
    ]);
    await fail();
    expect(latest.resolve.mock.calls).toEqual(closedOnce);
  });

  it("reads a delivery time kept to the whole second as up to half a second earlier", async () => {
    // MySQL rounds a time to its nearest whole second, so 10:00:01 may stand
    // for 10:00:00.500: after a failure at .250, maybe before one at .750.
    const service = fakeNotices();
    deliveriesTable([
      {
        webhookId: "w1",
        status: "delivered",
        updatedAt: new Date("2026-12-04T10:00:01.000Z"),
      },
    ]);
    await fail();
    expect(service.resolve.mock.calls).toEqual(closedOnce);

    container.clear();
    const maybeBefore = fakeNotices();
    deliveriesTable([
      {
        webhookId: "w1",
        status: "delivered",
        updatedAt: new Date("2026-12-04T10:00:01.000Z"),
      },
    ]);
    await fail(vi.fn(), new Date("2026-12-04T10:00:00.750Z"));
    expect(maybeBefore.recordForAudience).toHaveBeenCalledTimes(1);
    expect(maybeBefore.resolve).not.toHaveBeenCalled();
  });

  it("leaves the alert open, and logs without throwing, when the deliveries cannot be read", async () => {
    const service = fakeNotices();
    container.register("adapter", () => ({
      select: vi.fn(async () => {
        throw new Error("connect to postgres://app:pw@db/x refused");
      }),
    }));
    const warn = await fail();
    expect(service.recordForAudience).toHaveBeenCalledTimes(1);
    expect(service.resolve).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain(
      "could not be checked against a later delivery"
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain("pw@");
  });
});
