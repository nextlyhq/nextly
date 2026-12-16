/**
 * The abandoned plugin event alert as declared, the words it says, the plugin
 * it names, where it leads, when the plugin counts as removed, and what the
 * dispatcher's and abandon command's calls record.
 *
 * The recording calls are driven against a fake notices service and adapter
 * in the container; the dispatcher raising and closing the alert against a
 * real database is in `delivery-abandoned-alerts.integration.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SanitizedNextlyConfig } from "../../../collections/config/define-config";
import { container } from "../../../di/container";
import { buildPluginAdminMeta } from "../../../plugins/admin-meta";
import { recordBootName } from "../../../plugins/plugin-consent";
import type { PluginDefinition } from "../../../plugins/plugin-context";
import {
  setBootedConfig,
  setHandlerConfig,
} from "../../../route-handler/handler-config";
import {
  clearNoticeKindsForTests,
  registerNoticeKind,
} from "../../notices/notice-kinds";
import {
  PLUGIN_EVENT_ABANDONED_NOTICE,
  abandonedDeliveryAlerts,
  abandonedDeliveryWords,
  abandonedOccurrence,
  pluginLabelOf,
  pluginOfSubscriber,
  pluginPagePath,
  pluginsRemoved,
  pluginSubjectOf,
} from "../delivery-abandoned-notice";

/** Whether the site has booted, as the services' registration answers it. */
const boot = vi.hoisted(() => ({ registered: false }));
vi.mock("../../../di/service-access", async importOriginal => ({
  ...(await importOriginal<typeof import("../../../di/service-access")>()),
  isServicesRegistered: () => boot.registered,
}));

/** Who holds the alert's permission, and who of them is a super admin. */
const people = vi.hoisted(() => ({
  superAdmins: new Set<string>(),
}));
vi.mock("../../auth/api-key-expiry-alerts", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../auth/api-key-expiry-alerts")
  >()),
  // Every super admin now, as the shared enumeration answers it.
  superAdmins: async () => [...people.superAdmins],
}));
vi.mock("../../../services/lib/permissions", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../services/lib/permissions")
  >()),
  isSuperAdmin: async (userId: string) => people.superAdmins.has(userId),
}));

const FAILED_AT = new Date("2026-12-07T10:00:00.000Z");

/** A plugin as a site declares it, with an appearance of its own or none. */
function plugin(
  name: string,
  appearance?: { label?: string; icon?: string }
): PluginDefinition {
  return {
    name,
    version: "1.0.0",
    ...(appearance ? { admin: { appearance } } : {}),
  } as unknown as PluginDefinition;
}

/**
 * A site booted with these plugins, and the route's config holding the site's
 * own overrides of how the admin shows them.
 */
function configure(
  plugins: { name: string; label?: string }[],
  overrides?: Record<string, { appearance?: { label?: string; icon?: string } }>
): void {
  boot.registered = true;
  setBootedConfig({
    plugins: plugins.map(p =>
      plugin(p.name, p.label ? { label: p.label } : undefined)
    ),
  } as never);
  setHandlerConfig({
    ...(overrides ? { admin: { pluginOverrides: overrides } } : {}),
  } as unknown as SanitizedNextlyConfig);
}

afterEach(() => {
  clearNoticeKindsForTests();
  container.clear();
  // Back to "nothing has booted".
  boot.registered = false;
  people.superAdmins = new Set();
  setHandlerConfig(null as unknown as SanitizedNextlyConfig);
  vi.restoreAllMocks();
});

describe("the abandoned plugin event alert as declared", () => {
  it("is an alert that is not critical, in the app only, summed up hourly where its email is turned on", () => {
    expect(PLUGIN_EVENT_ABANDONED_NOTICE.key).toBe(
      "plugin-events.delivery-abandoned"
    );
    expect(PLUGIN_EVENT_ABANDONED_NOTICE.intent).toBe("operational");
    expect(PLUGIN_EVENT_ABANDONED_NOTICE.critical).toBe(false);
    expect(PLUGIN_EVENT_ABANDONED_NOTICE.channels).toEqual({
      inApp: true,
      email: false,
      emailTiming: "hourly",
    });
  });

  it("is read by a super admin only, whoever else holds a row of it", async () => {
    people.superAdmins = new Set(["admin"]);
    const rows = [
      {
        id: "n1",
        subjectId: "@acme/seo",
        data: { plugin: "@acme/seo", label: "SEO" },
      },
    ];
    expect(
      await PLUGIN_EVENT_ABANDONED_NOTICE.readable?.("admin", rows)
    ).toEqual(new Map([["n1", rows[0]!.data]]));
    // Granted the permission the alert's holders are found by, or a super
    // admin no more: shown nothing.
    expect(
      await PLUGIN_EVENT_ABANDONED_NOTICE.readable?.("granted", rows)
    ).toEqual(new Map());
    // It names no audience, so no permission can widen who reads it.
    expect(PLUGIN_EVENT_ABANDONED_NOTICE.audience).toBeUndefined();
  });

  it("is about a plugin, closes by its own rule, and links each one", () => {
    expect(PLUGIN_EVENT_ABANDONED_NOTICE.subjectType).toBe("plugin");
    expect(typeof PLUGIN_EVENT_ABANDONED_NOTICE.resolve).toBe("function");
    expect(typeof PLUGIN_EVENT_ABANDONED_NOTICE.link).toBe("function");
  });

  it("groups everything given up on for one plugin into one row", () => {
    const group = PLUGIN_EVENT_ABANDONED_NOTICE.group;
    expect(group?.({ plugin: "@acme/seo", label: "SEO" })).toBe(
      group?.({ plugin: "@acme/seo", label: "Search" })
    );
    expect(group?.({ plugin: "@acme/seo", label: "SEO" })).not.toBe(
      group?.({ plugin: "@acme/forms", label: "SEO" })
    );
  });

  it("registers", () => {
    expect(() =>
      registerNoticeKind(PLUGIN_EVENT_ABANDONED_NOTICE)
    ).not.toThrow();
  });
});

describe("the alert's words", () => {
  it("names the plugin by its label and says the event will not be tried again", () => {
    expect(
      abandonedDeliveryWords({ plugin: "@acme/seo", label: "SEO" }, 1)
    ).toEqual({
      title: "An event to the SEO plugin was abandoned",
      body: "It failed every retry and will not be tried again.",
    });
  });

  it("counts the events given up on for a plugin", () => {
    expect(
      abandonedDeliveryWords({ plugin: "@acme/seo", label: "SEO" }, 2)
    ).toEqual({
      title: "2 events to the SEO plugin were abandoned",
    });
  });
});

describe("the plugin a subscriber belongs to", () => {
  it("is everything before the last separator, whatever the plugin's name holds", () => {
    expect(pluginOfSubscriber("@acme/seo:sitemap")).toBe("@acme/seo");
    expect(pluginOfSubscriber("odd:name:indexer")).toBe("odd:name");
  });
});

describe("the alert's subject", () => {
  it("is the plugin's name, or a bounded digest of one too long to fit", () => {
    expect(pluginSubjectOf("@acme/seo")).toBe("@acme/seo");
    const long = `@acme/${"x".repeat(200)}`;
    const subject = pluginSubjectOf(long);
    expect(subject).toMatch(/^plugin#[0-9a-f]{64}$/);
    expect(subject.length).toBeLessThanOrEqual(191);
    expect(pluginSubjectOf(`${long}y`)).not.toBe(subject);
  });

  it("never takes a short name that reads as a digest as it is", () => {
    // Otherwise a plugin could be named after another plugin's digest.
    const long = `@acme/${"x".repeat(200)}`;
    const lookalike = pluginSubjectOf(long);
    expect(pluginSubjectOf(lookalike)).not.toBe(lookalike);
    expect(pluginSubjectOf(lookalike)).toMatch(/^plugin#[0-9a-f]{64}$/);
  });

  it("links a long-named plugin while it is booted, and closes it once it is gone", async () => {
    const long = `@acme/${"x".repeat(200)}`;
    configure([{ name: long }]);
    expect(
      await PLUGIN_EVENT_ABANDONED_NOTICE.link?.([pluginSubjectOf(long)])
    ).toEqual(new Map([[pluginSubjectOf(long), pluginPagePath(long)]]));
    configure([{ name: "@acme/seo" }]);
    expect(pluginsRemoved([pluginSubjectOf(long)])).toEqual(
      new Set([pluginSubjectOf(long)])
    );
  });
});

describe("a plugin that renames itself in its init", () => {
  /** A booted plugin whose `init` changed its name after the boot recorded it. */
  function renamedPlugin(): void {
    const definition = plugin("@acme/seo", { label: "SEO" });
    recordBootName(definition);
    definition.name = "@acme/seo-renamed";
    boot.registered = true;
    setBootedConfig({ plugins: [definition] } as never);
    setHandlerConfig({} as unknown as SanitizedNextlyConfig);
  }

  it("is still installed, by the name it booted under", () => {
    renamedPlugin();
    expect(pluginsRemoved(["@acme/seo"])).toEqual(new Set());
  });

  it("links to the page the admin serves it at, by its live name", async () => {
    renamedPlugin();
    expect(await PLUGIN_EVENT_ABANDONED_NOTICE.link?.(["@acme/seo"])).toEqual(
      new Map([["@acme/seo", pluginPagePath("@acme/seo-renamed")]])
    );
  });
});

describe("where the alert leads", () => {
  it("is the plugin's page, by the admin's slug for it", () => {
    expect(pluginPagePath("@acme/seo")).toBe("/admin/plugins/acme-seo");
  });

  it("links a plugin still configured, and none once it is removed", async () => {
    configure([{ name: "@acme/seo" }]);
    const links = await PLUGIN_EVENT_ABANDONED_NOTICE.link?.([
      "@acme/seo",
      "@acme/gone",
    ]);
    expect(links).toEqual(new Map([["@acme/seo", "/admin/plugins/acme-seo"]]));
  });
});

describe("when a plugin counts as removed", () => {
  it("is when the site's configuration no longer names it", () => {
    configure([{ name: "@acme/seo" }]);
    expect(pluginsRemoved(["@acme/seo", "@acme/gone"])).toEqual(
      new Set(["@acme/gone"])
    );
  });

  it("is when the site booted with it turned off", () => {
    boot.registered = true;
    setBootedConfig({
      plugins: [
        { ...plugin("@acme/seo"), enabled: false },
        plugin("@acme/forms"),
      ],
    } as never);
    expect(pluginsRemoved(["@acme/seo", "@acme/forms"])).toEqual(
      new Set(["@acme/seo"])
    );
  });

  it("is when none of its deliveries is still given up on", async () => {
    configure([{ name: "@acme/seo" }, { name: "@acme/forms" }]);
    fakes({
      openOccurrences: [
        { subjectId: "@acme/seo", occurrence: `d1@${FAILED_AT.toISOString()}` },
        {
          subjectId: "@acme/forms",
          occurrence: `d2@${FAILED_AT.toISOString()}`,
        },
      ],
      failedIds: ["d2"],
    });
    expect(
      await PLUGIN_EVENT_ABANDONED_NOTICE.resolve?.([
        "@acme/seo",
        "@acme/forms",
      ])
    ).toEqual(new Set(["@acme/seo"]));
  });

  it("leaves open a plugin whose open rows run past the read's bound", async () => {
    configure([{ name: "@acme/seo" }]);
    // Every delivery long dealt with, but more rows than one read looks at.
    fakes({
      openOccurrences: Array.from({ length: 1001 }, (_, n) =>
        abandonedOccurrence({ id: `e${n}`, failedAt: FAILED_AT })
      ),
    });
    expect(
      await PLUGIN_EVENT_ABANDONED_NOTICE.resolve?.(["@acme/seo"])
    ).toEqual(new Set());
  });

  it("asks for the open items' own deliveries by id, never the site's backlog", async () => {
    configure([{ name: "@acme/seo" }]);
    // An unrelated plugin's thousand deliveries still given up on.
    const backlog = Array.from({ length: 1000 }, (_, n) => `other-${n}`);
    const { select } = fakes({
      openOccurrences: [`d1@${FAILED_AT.toISOString()}`],
      failedIds: [...backlog, "d1"],
    });
    expect(
      await PLUGIN_EVENT_ABANDONED_NOTICE.resolve?.(["@acme/seo"])
    ).toEqual(new Set());
    const deliveryReads = select.mock.calls.filter(
      ([table]) => table === "nextly_plugin_event_deliveries"
    );
    expect(deliveryReads).toHaveLength(1);
    expect(JSON.stringify(deliveryReads[0]![1])).toContain(
      '{"column":"id","op":"IN","value":["d1"]}'
    );
  });

  it("is never, before anything has booted", async () => {
    expect(pluginsRemoved(["@acme/seo"])).toEqual(new Set());
    expect(
      await PLUGIN_EVENT_ABANDONED_NOTICE.resolve?.(["@acme/seo"])
    ).toEqual(new Set());
  });
});

/** A notices service and adapter in the container that record what they are asked. */
function fakes(options: {
  /** Open items, each a subject and an occurrence; `@acme/seo` by default. */
  openOccurrences?: (string | { subjectId: string; occurrence: string })[];
  /** The deliveries still given up on, by id. */
  failedIds?: string[];
  /** Whether the notices table is there. */
  tablePresent?: boolean;
  /** How many of the first recordings throw. */
  recordFailures?: number;
  /** How many of the first table probes fail in passing. */
  readyFailures?: number;
  /** Answer a subject's read with every subject's rows, as MySQL's collation can. */
  looseSubjects?: boolean;
}) {
  const recorded: unknown[] = [];
  const resolved: { subjectId: string; occurrence?: string }[] = [];
  let failuresLeft = options.recordFailures ?? 0;
  let readyFailuresLeft = options.readyFailures ?? 0;
  container.register("noticesService", () => ({
    ready: vi.fn(async () => {
      if (readyFailuresLeft > 0) {
        readyFailuresLeft -= 1;
        return false;
      }
      return options.tablePresent ?? true;
    }),
    record: vi.fn(async (input: unknown) => {
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw new Error("a passing failure");
      }
      recorded.push(input);
      return { created: true, id: "n" };
    }),
    resolve: vi.fn(
      async (input: { subjectId: string; occurrence?: string }) => {
        resolved.push(input);
        return 1;
      }
    ),
  }));
  const items = (options.openOccurrences ?? []).map(item =>
    typeof item === "string"
      ? { subjectId: "@acme/seo", occurrence: item }
      : item
  );
  /** The value of the condition on `column` in a read's `and`. */
  const valueOf = (where: unknown, column: string): unknown =>
    (
      (where as { and?: { column?: string; value?: unknown }[] } | undefined)
        ?.and ?? []
    ).find(condition => condition.column === column)?.value;
  const select = vi.fn(
    async (table: string, read?: { where?: unknown }): Promise<unknown[]> => {
      if (table === "nextly_notices") {
        const subject = valueOf(read?.where, "subjectId");
        // Items already closed are no longer open.
        const closed = new Set(
          resolved.map(call => `${call.subjectId} ${call.occurrence}`)
        );
        const after = valueOf(read?.where, "occurrence") as string | undefined;
        const limit = (read as { limit?: number } | undefined)?.limit;
        const open = items
          .filter(
            item =>
              options.looseSubjects === true ||
              (Array.isArray(subject)
                ? subject.includes(item.subjectId)
                : subject === undefined || subject === item.subjectId)
          )
          .filter(item => !closed.has(`${item.subjectId} ${item.occurrence}`))
          .filter(item => after === undefined || item.occurrence < after)
          .sort((a, b) => (a.occurrence < b.occurrence ? 1 : -1));
        return limit === undefined ? open : open.slice(0, limit);
      }
      const ids = valueOf(read?.where, "id");
      return (options.failedIds ?? [])
        .filter(id => Array.isArray(ids) && ids.includes(id))
        .map(id => ({ id }));
    }
  );
  container.register("adapter", () => ({ select }));
  return { recorded, resolved, select };
}

describe("what the dispatcher's give-up records", () => {
  it("records one alert for each super admin, by the plugin's label, from no one, and none for anyone else", async () => {
    configure([{ name: "@acme/seo", label: "SEO" }]);
    // Someone granted the permission the holders are found by is a holder,
    // but not a super admin.
    people.superAdmins = new Set(["admin-1", "admin-2"]);
    const { recorded, resolved } = fakes({});
    await abandonedDeliveryAlerts().failed({
      id: "d1",
      subscriber: "@acme/seo:sitemap",
      failedAt: FAILED_AT,
    });
    expect(recorded).toEqual(
      ["admin-1", "admin-2"].map(userId =>
        expect.objectContaining({
          kind: PLUGIN_EVENT_ABANDONED_NOTICE,
          userId,
          subjectId: "@acme/seo",
          occurrence: abandonedOccurrence({ id: "d1", failedAt: FAILED_AT }),
          data: { plugin: "@acme/seo", label: "SEO" },
          actor: null,
        })
      )
    );
    expect(resolved).toEqual([]);
  });

  it("records a long-named plugin under a subject that fits", async () => {
    const long = `@acme/${"x".repeat(200)}`;
    configure([{ name: long }]);
    people.superAdmins = new Set(["admin"]);
    const { recorded } = fakes({});
    await abandonedDeliveryAlerts().failed({
      id: "d1",
      subscriber: `${long}:sync`,
      failedAt: FAILED_AT,
    });
    expect(recorded[0]).toMatchObject({
      subjectId: pluginSubjectOf(long),
      data: { plugin: long },
    });
  });

  it("names the plugin by a site's own label for it", async () => {
    configure([{ name: "@acme/seo", label: "SEO" }], {
      "acme-seo": { appearance: { label: "Search" } },
    });
    people.superAdmins = new Set(["admin"]);
    const { recorded } = fakes({});
    await abandonedDeliveryAlerts().failed({
      id: "d1",
      subscriber: "@acme/seo:sitemap",
      failedAt: FAILED_AT,
    });
    expect(recorded[0]).toMatchObject({
      data: { plugin: "@acme/seo", label: "Search" },
    });
  });

  it("is shown by the label the admin shows now, a site's later change included", () => {
    configure([{ name: "@acme/seo", label: "SEO" }], {
      "acme-seo": { appearance: { label: "Search" } },
    });
    expect(
      PLUGIN_EVENT_ABANDONED_NOTICE.render(
        { plugin: "@acme/seo", label: "SEO" },
        { grouped: 1 } as never
      ).title
    ).toBe("An event to the Search plugin was abandoned");
    // Once the plugin is gone, the label it had when the alert was raised.
    configure([]);
    expect(
      PLUGIN_EVENT_ABANDONED_NOTICE.render(
        { plugin: "@acme/seo", label: "SEO" },
        { grouped: 1 } as never
      ).title
    ).toBe("An event to the SEO plugin was abandoned");
  });

  it("records nothing, and warns about nothing, before the notices table exists", async () => {
    const warn = vi.fn();
    container.register("logger", () => ({ warn }));
    const { recorded, select } = fakes({ tablePresent: false });
    await abandonedDeliveryAlerts().failed({
      id: "d1",
      subscriber: "@acme/seo:sitemap",
      failedAt: FAILED_AT,
    });
    await abandonedDeliveryAlerts().delivered(
      new Map([["@acme/seo", FAILED_AT]])
    );
    await abandonedDeliveryAlerts().abandoned([
      { id: "d1", subscriber: "@acme/seo:sitemap" },
    ]);
    expect(recorded).toEqual([]);
    expect(select).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("records the alert when the first try at recording it fails", async () => {
    vi.useFakeTimers();
    try {
      configure([{ name: "@acme/seo" }]);
      people.superAdmins = new Set(["admin"]);
      const { recorded } = fakes({ recordFailures: 1 });
      const failing = abandonedDeliveryAlerts().failed({
        id: "d1",
        subscriber: "@acme/seo:sitemap",
        failedAt: FAILED_AT,
      });
      await vi.runAllTimersAsync();
      await failing;
      expect(recorded).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("records the alert when the notices table answers only on a second probe", async () => {
    vi.useFakeTimers();
    try {
      configure([{ name: "@acme/seo" }]);
      people.superAdmins = new Set(["admin"]);
      const { recorded } = fakes({ readyFailures: 1 });
      const failing = abandonedDeliveryAlerts().failed({
        id: "d1",
        subscriber: "@acme/seo:sitemap",
        failedAt: FAILED_AT,
      });
      await vi.runAllTimersAsync();
      await failing;
      expect(recorded).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not try recording again once the pass's time is spent", async () => {
    const warn = vi.fn();
    container.register("logger", () => ({ warn }));
    people.superAdmins = new Set(["admin"]);
    const { recorded } = fakes({ recordFailures: 1 });
    await abandonedDeliveryAlerts().failed(
      { id: "d1", subscriber: "@acme/seo:sitemap", failedAt: FAILED_AT },
      { deadline: Date.now() - 1 }
    );
    expect(recorded).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ deliveryId: "d1" })
    );
  });

  it("warns with the delivery when every try at recording fails", async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.fn();
      container.register("logger", () => ({ warn }));
      people.superAdmins = new Set(["admin"]);
      const { recorded } = fakes({ recordFailures: 3 });
      const failing = abandonedDeliveryAlerts().failed({
        id: "d1",
        subscriber: "@acme/seo:sitemap",
        failedAt: FAILED_AT,
      });
      await vi.runAllTimersAsync();
      await failing;
      expect(recorded).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ deliveryId: "d1" })
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("never throws at the dispatcher", async () => {
    container.register("noticesService", () => {
      throw new Error("no service");
    });
    await expect(
      abandonedDeliveryAlerts().failed({
        id: "d1",
        subscriber: "@acme/seo:sitemap",
        failedAt: FAILED_AT,
      })
    ).resolves.toBeUndefined();
  });
});

describe("what a later success and an operator's abandon close", () => {
  const before = abandonedOccurrence({ id: "d1", failedAt: FAILED_AT });
  const after = abandonedOccurrence({
    id: "d2",
    failedAt: new Date(FAILED_AT.getTime() + 60_000),
  });

  it("a success closes what was given up on by its time, not after", async () => {
    const { resolved } = fakes({ openOccurrences: [before, after] });
    await abandonedDeliveryAlerts().delivered(
      new Map([["@acme/seo", new Date(FAILED_AT.getTime() + 1000)]])
    );
    expect(resolved).toEqual([
      expect.objectContaining({ subjectId: "@acme/seo", occurrence: before }),
    ]);
  });

  it("closes only the items it read, each by its own occurrence, never the whole plugin", async () => {
    const { resolved } = fakes({ openOccurrences: [before] });
    await abandonedDeliveryAlerts().delivered(
      new Map([["@acme/seo", new Date(FAILED_AT.getTime() + 120_000)]])
    );
    expect(resolved).toEqual([
      expect.objectContaining({ subjectId: "@acme/seo", occurrence: before }),
    ]);
  });

  it("closes only its own plugin's items when MySQL's collation reads another's too", async () => {
    const { resolved } = fakes({
      looseSubjects: true,
      openOccurrences: [
        { subjectId: "@acme/cafe", occurrence: before },
        { subjectId: "@acme/café", occurrence: after },
      ],
    });
    await abandonedDeliveryAlerts().delivered(
      new Map([["@acme/cafe", new Date(FAILED_AT.getTime() + 120_000)]])
    );
    expect(resolved).toEqual([
      expect.objectContaining({ subjectId: "@acme/cafe", occurrence: before }),
    ]);
  });

  it("leaves open a give-up in the very millisecond of the success", async () => {
    const { resolved } = fakes({ openOccurrences: [before] });
    await abandonedDeliveryAlerts().delivered(
      new Map([["@acme/seo", FAILED_AT]])
    );
    expect(resolved).toEqual([]);
  });

  it("stops after the first page once the pass's time is spent", async () => {
    const backlog = Array.from({ length: 1050 }, (_, n) =>
      abandonedOccurrence({
        id: `e${String(n).padStart(4, "0")}`,
        failedAt: FAILED_AT,
      })
    );
    const { resolved } = fakes({ openOccurrences: backlog });
    await abandonedDeliveryAlerts().delivered(
      new Map([["@acme/seo", new Date(FAILED_AT.getTime() + 1000)]]),
      { deadline: Date.now() - 1 }
    );
    expect(resolved).toHaveLength(200);
  });

  it("closes a thousand items a call, and the rest at the next success", async () => {
    const backlog = Array.from({ length: 1050 }, (_, n) =>
      abandonedOccurrence({
        id: `e${String(n).padStart(4, "0")}`,
        failedAt: FAILED_AT,
      })
    );
    const { resolved } = fakes({ openOccurrences: backlog });
    const success = new Map([
      ["@acme/seo", new Date(FAILED_AT.getTime() + 1000)],
    ]);
    await abandonedDeliveryAlerts().delivered(success);
    expect(resolved).toHaveLength(1000);
    await abandonedDeliveryAlerts().delivered(success);
    expect(resolved).toHaveLength(1050);
    expect(new Set(resolved.map(call => call.occurrence)).size).toBe(1050);
  });

  it("a pass's successes read each plugin's open items once", async () => {
    const { select } = fakes({ openOccurrences: [before] });
    await abandonedDeliveryAlerts().delivered(
      new Map([
        ["@acme/seo", new Date(FAILED_AT.getTime() + 1000)],
        ["@acme/forms", new Date(FAILED_AT.getTime() + 1000)],
      ])
    );
    expect(select).toHaveBeenCalledTimes(2);
  });

  it("an operator's abandon closes that delivery's items only", async () => {
    const d10 = abandonedOccurrence({ id: "d10", failedAt: FAILED_AT });
    const { resolved } = fakes({ openOccurrences: [before, d10] });
    await abandonedDeliveryAlerts().abandoned([
      { id: "d1", subscriber: "@acme/seo:sitemap" },
    ]);
    expect(resolved).toEqual([
      expect.objectContaining({ subjectId: "@acme/seo", occurrence: before }),
    ]);
  });

  it("a page of abandons reads each plugin's open items once", async () => {
    const { select, resolved } = fakes({ openOccurrences: [before] });
    await abandonedDeliveryAlerts().abandoned([
      { id: "d1", subscriber: "@acme/seo:sitemap" },
      { id: "d3", subscriber: "@acme/seo:indexer" },
      { id: "d4", subscriber: "@acme/seo:sitemap" },
    ]);
    expect(select).toHaveBeenCalledTimes(1);
    expect(resolved).toHaveLength(1);
  });
});

describe("the plugin's label, against the admin's own plugin list", () => {
  /**
   * The admin's plugin list decides the label people see; the alert decides it
   * without that list, so the two are held to one answer here.
   */
  function bothLabels(
    plugins: PluginDefinition[],
    overrides?: Record<
      string,
      { appearance?: { label?: string; icon?: string } }
    >
  ): { mine: string[]; admin: string[] } {
    boot.registered = true;
    setBootedConfig({ plugins } as never);
    setHandlerConfig({
      ...(overrides ? { admin: { pluginOverrides: overrides } } : {}),
    } as unknown as SanitizedNextlyConfig);
    return {
      mine: plugins.map(p => pluginLabelOf(p.name)),
      admin: buildPluginAdminMeta(plugins, overrides as never).map(
        meta => meta.appearance?.label || meta.name
      ),
    };
  }

  it("agrees when a site overrides the plugin's label", () => {
    const { mine, admin } = bothLabels(
      [plugin("@acme/seo", { label: "SEO", icon: "search" })],
      { "acme-seo": { appearance: { label: "Search" } } }
    );
    expect(mine).toEqual(["Search"]);
    expect(mine).toEqual(admin);
  });

  it("agrees when a site overrides only the icon, keeping the plugin's own label", () => {
    const { mine, admin } = bothLabels(
      [plugin("@acme/seo", { label: "SEO", icon: "search" })],
      { "acme-seo": { appearance: { icon: "globe" } } }
    );
    expect(mine).toEqual(["SEO"]);
    expect(mine).toEqual(admin);
  });

  it("agrees when only the plugin labels itself", () => {
    const { mine, admin } = bothLabels([plugin("@acme/seo", { label: "SEO" })]);
    expect(mine).toEqual(["SEO"]);
    expect(mine).toEqual(admin);
  });

  it("agrees when the plugin has a name only", () => {
    const { mine, admin } = bothLabels([plugin("@acme/seo")]);
    expect(mine).toEqual(["@acme/seo"]);
    expect(mine).toEqual(admin);
  });
});
