/**
 * The startup check on the Inbox kinds plugins declare: each fault refuses
 * the start and names the plugin and the kind, and the kinds that pass are
 * the ones made known.
 */
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  clearNoticeKindsForTests,
  noticeKindPlugin,
  publishPluginNoticeKinds,
  registeredNoticeKind,
} from "../domains/notices/notice-kinds";
import { NextlyError } from "../errors/nextly-error";

import type { PluginDefinition } from "./plugin-context";
import {
  assertNoticeAudiencesExist,
  collectPluginNoticeKinds,
  PLUGIN_NOTICE_KINDS_MAX,
} from "./validate-notice-kinds";

const PLUGIN = "@acme/billing";

/** A valid For-you kind of the plugin's, with `overrides` laid over it. */
function kind(overrides: Record<string, unknown> = {}): unknown {
  return {
    key: "acme-billing.invoice-paid",
    intent: "activity",
    label: "Invoice paid",
    subjectType: "invoice",
    data: z.object({ number: z.string() }),
    render: (data: { number: string }) => ({
      title: `Invoice ${data.number} was paid`,
    }),
    audience: { action: "read", resource: "invoices" },
    ...overrides,
  };
}

function plugin(
  notices: unknown[],
  extra: Record<string, unknown> = {}
): PluginDefinition {
  return {
    name: PLUGIN,
    version: "1.0.0",
    nextly: "*",
    ...extra,
    contributes: { notices },
  } as unknown as PluginDefinition;
}

/** The refusal `run` throws, which the test fails without. */
function refusal(run: () => unknown): NextlyError {
  try {
    run();
  } catch (error) {
    if (error instanceof NextlyError) return error;
    throw error;
  }
  throw new Error("expected the start to be refused");
}

/** What a refusal names, from its log context. */
function named(error: NextlyError): Record<string, unknown> {
  return error.logContext ?? {};
}

afterEach(() => clearNoticeKindsForTests());

describe("collectPluginNoticeKinds", () => {
  it("accepts a plugin's own For-you and alert kinds and says whose they are", () => {
    const alert = kind({
      key: "acme-billing.payments-failing",
      intent: "operational",
      label: "Payments failing",
      resolve: async () => new Set<string>(),
    });
    const collected = collectPluginNoticeKinds([plugin([kind(), alert])]);
    expect(collected.map(each => [each.plugin, each.kind.key])).toEqual([
      [PLUGIN, "acme-billing.invoice-paid"],
      [PLUGIN, "acme-billing.payments-failing"],
    ]);
  });

  it.each([
    ["promotional", "an intent of promotional"],
    ["marketing", "any other intent"],
  ])("refuses %s, cast past the type, naming the plugin and kind", value => {
    const error = refusal(() =>
      collectPluginNoticeKinds([plugin([kind({ intent: value })])])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kind-invalid",
      plugin: PLUGIN,
      kind: "acme-billing.invoice-paid",
    });
    expect(error.logMessage).toContain(PLUGIN);
    expect(error.logMessage).toContain("acme-billing.invoice-paid");
    expect(error.logMessage).toContain("intent");
  });

  it("refuses a kind cast past the type to critical, naming the plugin and kind", () => {
    const error = refusal(() =>
      collectPluginNoticeKinds([
        plugin([
          kind({
            intent: "operational",
            critical: true,
          }),
        ]),
      ])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kind-critical",
      plugin: PLUGIN,
      kind: "acme-billing.invoice-paid",
    });
  });

  it("refuses critical: false as well: a plugin kind has no critical to set", () => {
    const error = refusal(() =>
      collectPluginNoticeKinds([plugin([kind({ critical: false })])])
    );
    expect(named(error).reason).toBe("plugin-notice-kind-critical");
  });

  it("refuses a key outside the plugin's namespace, naming the namespace it must use", () => {
    const error = refusal(() =>
      collectPluginNoticeKinds([plugin([kind({ key: "acme-shop.paid" })])])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kind-outside-namespace",
      plugin: PLUGIN,
      kind: "acme-shop.paid",
      expectedPrefix: "acme-billing.",
    });
  });

  it("refuses a key in core's namespace, even when it is the plugin's own", () => {
    // A plugin named `releases` is in its own namespace with this key, which
    // reads as core's release alert.
    const error = refusal(() =>
      collectPluginNoticeKinds([
        plugin([kind({ key: "releases.stopped" })], { name: "releases" }),
      ])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kind-core-namespace",
      plugin: "releases",
      kind: "releases.stopped",
    });
  });

  it("refuses a key in the namespace of core's approval waiting item", () => {
    // A plugin named `approvals` would otherwise record what reads as a
    // command waiting for the person's approval (`approvals.waiting`).
    const error = refusal(() =>
      collectPluginNoticeKinds([
        plugin([kind({ key: "approvals.waiting" })], { name: "approvals" }),
      ])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kind-core-namespace",
      plugin: "approvals",
      kind: "approvals.waiting",
    });
  });

  it("refuses a key declared twice by one plugin", () => {
    const error = refusal(() =>
      collectPluginNoticeKinds([plugin([kind(), kind()])])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kind-duplicate",
      plugin: PLUGIN,
      kind: "acme-billing.invoice-paid",
    });
  });

  it("refuses a key another plugin declared, naming both", () => {
    // Two plugins whose names share a slug would both be in its namespace.
    const error = refusal(() =>
      collectPluginNoticeKinds([
        plugin([kind()]),
        plugin([kind()], { name: "acme-billing" }),
      ])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kind-duplicate",
      plugin: "acme-billing",
      kind: "acme-billing.invoice-paid",
      declaredBy: PLUGIN,
    });
  });

  it.each(["immediate", "hourly", "daily"])(
    "refuses the email timing %s, which core doesn't send a plugin's item by",
    timing => {
      const error = refusal(() =>
        collectPluginNoticeKinds([
          plugin([kind({ channels: { email: true, emailTiming: timing } })]),
        ])
      );
      expect(named(error)).toMatchObject({
        reason: "plugin-notice-kind-email-timing",
        plugin: PLUGIN,
        kind: "acme-billing.invoice-paid",
      });
    }
  );

  it("refuses a site email switch, cast past the type, which nothing would keep", () => {
    const error = refusal(() =>
      collectPluginNoticeKinds([
        plugin([kind({ siteEmail: async () => "off" })]),
      ])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kind-site-email",
      plugin: PLUGIN,
      kind: "acme-billing.invoice-paid",
    });
  });

  // Broken by holding a plugin's kind only to core's email rule, which takes
  // an email that always goes as long as it says why.
  it("refuses an email that always goes, even with its reason, which only core's kinds may send", () => {
    const error = refusal(() =>
      collectPluginNoticeKinds([
        plugin([
          kind({
            channels: { email: "always", emailAlwaysReason: "Invoices expire" },
          }),
        ]),
      ])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kind-email-always",
      plugin: PLUGIN,
      kind: "acme-billing.invoice-paid",
    });
  });

  it("refuses a reason for an email that always goes on its own, as the same claim", () => {
    const error = refusal(() =>
      collectPluginNoticeKinds([
        plugin([
          kind({
            channels: { email: true, emailAlwaysReason: "Invoices expire" },
          }),
        ]),
      ])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kind-email-always",
      plugin: PLUGIN,
      kind: "acme-billing.invoice-paid",
    });
  });

  it.each([true, false, "never"])(
    "accepts the email default %s, which a person can still change or never gets",
    email => {
      expect(
        collectPluginNoticeKinds([plugin([kind({ channels: { email } })])])
      ).toHaveLength(1);
    }
  );

  // Broken by holding a plugin's alert only to core's rules, which give an
  // alert each of these: a check would then run before every person's read.
  it.each([
    ["check", { check: async () => undefined }],
    ["quietRepeat", { quietRepeat: () => true }],
    ["criticalWhen", { criticalWhen: () => false }],
  ])(
    "refuses an alert kind declaring %s, a power core keeps for its own alerts",
    (field, power) => {
      const error = refusal(() =>
        collectPluginNoticeKinds([
          plugin([
            kind({
              key: "acme-billing.payout-failing",
              intent: "operational",
              ...power,
            }),
          ]),
        ])
      );
      expect(named(error)).toMatchObject({
        reason: "plugin-notice-kind-core-only",
        plugin: PLUGIN,
        kind: "acme-billing.payout-failing",
        field,
      });
    }
  );

  it("accepts ifUnread, the timing core sends a plugin's item by", () => {
    expect(
      collectPluginNoticeKinds([
        plugin([kind({ channels: { email: true, emailTiming: "ifUnread" } })]),
      ])
    ).toHaveLength(1);
  });

  it("refuses a kind with no audience", () => {
    const error = refusal(() =>
      collectPluginNoticeKinds([plugin([kind({ audience: undefined })])])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kind-without-audience",
      plugin: PLUGIN,
      kind: "acme-billing.invoice-paid",
    });
  });

  it("refuses a malformed declaration with the plugin and kind named", () => {
    const error = refusal(() =>
      collectPluginNoticeKinds([plugin([kind({ label: "" })])])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kind-invalid",
      plugin: PLUGIN,
      kind: "acme-billing.invoice-paid",
    });
  });

  it(`accepts ${PLUGIN_NOTICE_KINDS_MAX} kinds and refuses one more, naming the plugin and the kind over`, () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, at) =>
        kind({ key: `acme-billing.kind-${at + 1}` })
      );
    expect(
      collectPluginNoticeKinds([plugin(many(PLUGIN_NOTICE_KINDS_MAX))])
    ).toHaveLength(PLUGIN_NOTICE_KINDS_MAX);
    const error = refusal(() =>
      collectPluginNoticeKinds([plugin(many(PLUGIN_NOTICE_KINDS_MAX + 1))])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kinds-too-many",
      plugin: PLUGIN,
      kind: `acme-billing.kind-${PLUGIN_NOTICE_KINDS_MAX + 1}`,
      max: PLUGIN_NOTICE_KINDS_MAX,
    });
  });

  it("skips a plugin that is turned off, as its kinds can never be recorded", () => {
    expect(
      collectPluginNoticeKinds([
        plugin([kind({ intent: "promotional" })], { enabled: false }),
      ])
    ).toEqual([]);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
  ])(
    "refuses %s in the list, naming the plugin and its place",
    (_what, value) => {
      const error = refusal(() =>
        collectPluginNoticeKinds([plugin([kind(), value])])
      );
      expect(named(error)).toMatchObject({
        reason: "plugin-notice-kind-invalid",
        plugin: PLUGIN,
        index: 1,
      });
    }
  );

  it("says plainly that a plugin whose slug starts with a digit can declare no kind", () => {
    const error = refusal(() =>
      collectPluginNoticeKinds([
        plugin([kind({ key: "3d-viewer.render-failed" })], {
          name: "3d-viewer",
        }),
      ])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kinds-slug-unusable",
      plugin: "3d-viewer",
    });
    expect(error.logMessage).toContain('"3d-viewer"');
  });

  it("refuses notices that are not a list", () => {
    const error = refusal(() =>
      collectPluginNoticeKinds([
        {
          ...plugin([]),
          contributes: { notices: kind() },
        } as unknown as PluginDefinition,
      ])
    );
    expect(named(error)).toMatchObject({
      reason: "plugin-notice-kinds-invalid",
      plugin: PLUGIN,
    });
  });
});

describe("publishing", () => {
  it("makes known only what the checks passed, each with its plugin", () => {
    publishPluginNoticeKinds(collectPluginNoticeKinds([plugin([kind()])]));
    expect(registeredNoticeKind("acme-billing.invoice-paid")?.label).toBe(
      "Invoice paid"
    );
    expect(noticeKindPlugin("acme-billing.invoice-paid")).toBe(PLUGIN);
    // Published again without it, as after the plugin is removed: gone.
    publishPluginNoticeKinds(collectPluginNoticeKinds([]));
    expect(registeredNoticeKind("acme-billing.invoice-paid")).toBeUndefined();
    expect(noticeKindPlugin("acme-billing.invoice-paid")).toBeUndefined();
  });
});

describe("assertNoticeAudiencesExist", () => {
  const site = (collected: { action: string; resource: string }[] = []) => ({
    collections: [
      { slug: "invoices" },
      // A collection with a review workflow, whose step adds `approve`.
      {
        slug: "articles",
        workflow: { steps: [{ permission: "approve" }] } as never,
      },
    ],
    singles: [{ slug: "billing-settings" }],
    // Core's own, as the seeder lists them: a few, by action and resource.
    core: [
      { action: "read", resource: "users" },
      { action: "update", resource: "users" },
      { action: "read", resource: "content-releases" },
    ],
    collected,
  });

  function audienceRefusal(
    audience: { action: string; resource: string },
    collected: { action: string; resource: string }[] = []
  ): NextlyError | null {
    try {
      assertNoticeAudiencesExist(
        [plugin([kind({ audience })])],
        site(collected)
      );
    } catch (error) {
      if (error instanceof NextlyError) return error;
      throw error;
    }
    return null;
  }

  it.each([
    [
      "a collection's seeded permission",
      { action: "read", resource: "invoices" },
    ],
    ["a Single's", { action: "update", resource: "billing-settings" }],
    ["core's own", { action: "read", resource: "users" }],
  ])("accepts %s", (_what, audience) => {
    expect(audienceRefusal(audience)).toBeNull();
  });

  it("accepts a permission an attached workflow adds, as the seeder creates it", () => {
    expect(
      audienceRefusal({ action: "approve", resource: "articles" })
    ).toBeNull();
    // The workflow adds it to its own collection only.
    expect(
      named(
        audienceRefusal({
          action: "approve",
          resource: "invoices",
        }) as NextlyError
      ).reason
    ).toBe("plugin-notice-kind-audience-unknown");
  });

  it("accepts a permission a plugin declares", () => {
    expect(
      audienceRefusal({ action: "refund", resource: "invoices" }, [
        { action: "refund", resource: "invoices" },
      ])
    ).toBeNull();
  });

  it.each([
    ["no such resource", { action: "read", resource: "nowhere" }],
    [
      "an action a Single has none of",
      { action: "delete", resource: "billing-settings" },
    ],
    ["an action core has none of", { action: "approve", resource: "users" }],
  ])(
    "refuses %s, naming the plugin, the kind and the permission",
    (_what, audience) => {
      const error = audienceRefusal(audience);
      expect(error).not.toBeNull();
      expect(named(error as NextlyError)).toMatchObject({
        reason: "plugin-notice-kind-audience-unknown",
        plugin: PLUGIN,
        kind: "acme-billing.invoice-paid",
        permission: `${audience.action}-${audience.resource}`,
      });
    }
  );

  it("refuses another split of a permission's slug: the access check asks the action and resource apart", () => {
    // Joined, this is "read-content-releases", core's `read` on
    // `content-releases`, which nobody holds as `read-content` on `releases`.
    const error = audienceRefusal({
      action: "read-content",
      resource: "releases",
    });
    expect(error).not.toBeNull();
    expect(named(error as NextlyError).reason).toBe(
      "plugin-notice-kind-audience-unknown"
    );
    // Positive control: the same permission, split as stored, is accepted.
    expect(
      audienceRefusal({ action: "read", resource: "content-releases" })
    ).toBeNull();
  });

  it("skips a plugin that is turned off", () => {
    expect(() =>
      assertNoticeAudiencesExist(
        [
          plugin(
            [kind({ audience: { action: "read", resource: "nowhere" } })],
            {
              enabled: false,
            }
          ),
        ],
        site()
      )
    ).not.toThrow();
  });
});
