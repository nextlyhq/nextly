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
} from "../delivery-abandoned-notice";

/** Whether the site has booted, as the services' registration answers it. */
const boot = vi.hoisted(() => ({ registered: false }));
vi.mock("../../../di/service-access", async importOriginal => ({
  ...(await importOriginal<typeof import("../../../di/service-access")>()),
  isServicesRegistered: () => boot.registered,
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
  setHandlerConfig(null as unknown as SanitizedNextlyConfig);
  vi.restoreAllMocks();
});

describe("the abandoned plugin event alert as declared", () => {
  it("is an alert that is not critical, in the app only", () => {
    expect(PLUGIN_EVENT_ABANDONED_NOTICE.key).toBe(
      "plugin-events.delivery-abandoned"
    );
    expect(PLUGIN_EVENT_ABANDONED_NOTICE.intent).toBe("operational");
    expect(PLUGIN_EVENT_ABANDONED_NOTICE.critical).toBe(false);
    expect(PLUGIN_EVENT_ABANDONED_NOTICE.channels).toEqual({
      inApp: true,
      email: false,
    });
  });

  it("goes to super admins only, through a permission no role is given", () => {
    expect(PLUGIN_EVENT_ABANDONED_NOTICE.audience).toEqual({
      action: "manage",
      resource: "plugin-events",
    });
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

  it("is never, before anything has booted", async () => {
    expect(pluginsRemoved(["@acme/seo"])).toEqual(new Set());
    expect(
      await PLUGIN_EVENT_ABANDONED_NOTICE.resolve?.(["@acme/seo"])
    ).toEqual(new Set());
  });
});

/** A notices service and adapter in the container that record what they are asked. */
function fakes(options: {
  openOccurrences?: string[];
  deliveredSubscribers?: string[];
  /** Whether the notices table is there. */
  tablePresent?: boolean;
}) {
  const recorded: unknown[] = [];
  const resolved: unknown[] = [];
  container.register("noticesService", () => ({
    ready: vi.fn(async () => options.tablePresent ?? true),
    recordForAudience: vi.fn(async (input: unknown) => {
      recorded.push(input);
      return { created: 1 };
    }),
    resolve: vi.fn(async (input: unknown) => {
      resolved.push(input);
      return 1;
    }),
  }));
  const select = vi.fn(async (table: string) =>
    table === "nextly_notices"
      ? (options.openOccurrences ?? []).map(occurrence => ({ occurrence }))
      : (options.deliveredSubscribers ?? []).map(subscriber => ({
          subscriber,
        }))
  );
  container.register("adapter", () => ({ select }));
  return { recorded, resolved, select };
}

describe("what the dispatcher's give-up records", () => {
  it("records one alert for the plugin, by its label, from no one", async () => {
    configure([{ name: "@acme/seo", label: "SEO" }]);
    const { recorded, resolved } = fakes({});
    await abandonedDeliveryAlerts().failed({
      id: "d1",
      subscriber: "@acme/seo:sitemap",
      failedAt: FAILED_AT,
    });
    expect(recorded).toEqual([
      expect.objectContaining({
        kind: PLUGIN_EVENT_ABANDONED_NOTICE,
        subjectId: "@acme/seo",
        occurrence: abandonedOccurrence({ id: "d1", failedAt: FAILED_AT }),
        data: { plugin: "@acme/seo", label: "SEO" },
        actor: null,
      }),
    ]);
    expect(resolved).toEqual([]);
  });

  it("names the plugin by a site's own label for it", async () => {
    configure([{ name: "@acme/seo", label: "SEO" }], {
      "acme-seo": { appearance: { label: "Search" } },
    });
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

  it("names the plugin by its name before anything has booted", async () => {
    const { recorded } = fakes({});
    await abandonedDeliveryAlerts().failed({
      id: "d1",
      subscriber: "@acme/seo:sitemap",
      failedAt: FAILED_AT,
    });
    expect(recorded[0]).toMatchObject({
      data: { plugin: "@acme/seo", label: "@acme/seo" },
    });
  });

  it("closes it at once when the plugin got a delivery since, and not for another plugin's", async () => {
    const mine = fakes({ deliveredSubscribers: ["@acme/seo:indexer"] });
    await abandonedDeliveryAlerts().failed({
      id: "d1",
      subscriber: "@acme/seo:sitemap",
      failedAt: FAILED_AT,
    });
    expect(mine.resolved).toHaveLength(1);

    container.clear();
    const theirs = fakes({ deliveredSubscribers: ["@acme/forms:indexer"] });
    await abandonedDeliveryAlerts().failed({
      id: "d2",
      subscriber: "@acme/seo:sitemap",
      failedAt: FAILED_AT,
    });
    expect(theirs.resolved).toEqual([]);
  });

  it("looks for a later success only from the next whole second, as every dialect can tell", async () => {
    // SQLite keeps a delivery's finish to the second: a success earlier in
    // the failure's own second must not read as later.
    const { select } = fakes({});
    await abandonedDeliveryAlerts().failed({
      id: "d1",
      subscriber: "@acme/seo:sitemap",
      failedAt: new Date("2026-12-07T10:00:05.800Z"),
    });
    const read = select.mock.calls.find(
      ([table]) => table === "nextly_plugin_event_deliveries"
    ) as unknown as [string, { where: { and: unknown[] } }];
    expect(read[1].where.and).toContainEqual({
      column: "finishedAt",
      op: ">=",
      value: new Date("2026-12-07T10:00:06.000Z"),
    });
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
