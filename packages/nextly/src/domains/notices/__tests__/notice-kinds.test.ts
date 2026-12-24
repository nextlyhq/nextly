/**
 * Registering a kind: one documented way, and the refusals that keep two
 * features from claiming one key.
 *
 * @module domains/notices/__tests__/notice-kinds.test
 */
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { RELEASE_OVERDUE_NOTICE } from "../../releases/release-overdue-notice";
import { RELEASE_STOPPED_NOTICE } from "../../releases/release-stopped-notice";
import { SCHEMA_CHANGED_NOTICE } from "../../schema/journal/schema-change-notice";
import { WORKFLOW_NOTICE_KINDS } from "../../workflows/workflow-notices";
import { SCHEDULED_WORK_NOTICE } from "../scheduled-work-notice";
import { WEBHOOK_DISABLED_NOTICE } from "../webhook-disabled-notice";
import {
  clearNoticeKindsForTests,
  defineNoticeKind,
  definePluginNoticeKind,
  isCriticalItem,
  publishPluginNoticeKinds,
  registeredNoticeKind,
  registerNoticeKind,
  stagePluginNoticeKinds,
  type NoticeKind,
} from "../notice-kinds";

afterEach(() => clearNoticeKindsForTests());

const kind = (key: string, subjectType = "release") => ({
  key,
  intent: "activity" as const,
  label: "A kind",
  subjectType,
  data: z.object({}),
  render: () => ({ title: key }),
});

describe("notice kinds", () => {
  it.each([
    "stopped",
    "Releases.stopped",
    "releases.",
    ".stopped",
    "releases stopped",
  ])("refuses the key %j, which is not <feature>.<name> in lowercase", key => {
    expect(() => defineNoticeKind(kind(key))).toThrow();
  });

  it("refuses a key or subject type longer than its stored column", () => {
    // Stored in 64-character columns on MySQL; refused on every dialect so
    // one cannot store what another truncates.
    const long = `test.${"k".repeat(60)}`;
    expect(() =>
      defineNoticeKind({
        key: long,
        intent: "activity",
        label: "Long",
        subjectType: "thing",
        data: z.object({}),
        render: () => ({ title: "x" }),
      })
    ).toThrow();
    expect(() =>
      defineNoticeKind({
        key: "test.ok",
        intent: "activity",
        label: "Ok",
        subjectType: "s".repeat(65),
        data: z.object({}),
        render: () => ({ title: "x" }),
      })
    ).toThrow();
  });

  it("accepts a namespaced key, and finds the kind by it", () => {
    const stopped = defineNoticeKind(kind("releases.stopped"));
    registerNoticeKind(stopped);
    expect(registeredNoticeKind("releases.stopped")).toBe(stopped);
  });

  it("replaces a kind registered again under its key, as a reload does", () => {
    registerNoticeKind(defineNoticeKind(kind("releases.stopped")));
    const reloaded = defineNoticeKind(kind("releases.stopped"));
    registerNoticeKind(reloaded);
    expect(registeredNoticeKind("releases.stopped")).toBe(reloaded);
  });

  it("refuses a second feature claiming a key about a different subject", () => {
    registerNoticeKind(defineNoticeKind(kind("releases.stopped")));
    expect(() =>
      registerNoticeKind(defineNoticeKind(kind("releases.stopped", "entry")))
    ).toThrow();
  });
});

describe("a kind's declared intent", () => {
  /** A declaration as a value cast past the types would carry it. */
  const cast = (fields: Record<string, unknown>): NoticeKind<unknown> =>
    ({ ...kind("test.cast"), ...fields }) as unknown as NoticeKind<unknown>;

  it.each([
    ["an intent no kind may have", { intent: "promotional" }],
    ["no intent at all", { intent: undefined }],
    ["no label", { label: "" }],
    ["critical on an activity kind", { critical: true }],
    ["critical that is not true or false", { critical: 1 }],
    [
      "critical that is not true or false, on an alert",
      { intent: "operational", critical: "yes" },
    ],
    ["resolve on an activity kind", { resolve: async () => new Set() }],
    // Which items are critical is asked only of a critical kind.
    [
      "criticalWhen on an alert that is not critical",
      { intent: "operational", criticalWhen: (): boolean => true },
    ],
    ["criticalWhen on an activity kind", { criticalWhen: (): boolean => true }],
    ["quietRepeat on an activity kind", { quietRepeat: (): boolean => true }],
    ["check on an activity kind", { check: async () => {} }],
    // A switch nobody can turn off says why.
    [
      "email always on with no reason",
      { intent: "operational", channels: { email: "always" } },
    ],
    [
      "a reason for an email that is not always on",
      { intent: "operational", channels: { emailAlwaysReason: "because" } },
    ],
    // Four timings exist; anything else is no timing at all.
    [
      "an email timing that is not one of the four",
      { channels: { emailTiming: "weekly" } },
    ],
    // At once is for an email nobody can turn off: a critical alert's, or one that always goes.
    [
      "an activity kind's email sent at once",
      { channels: { emailTiming: "immediate" } },
    ],
    [
      "an email sent at once on an alert that is not critical",
      {
        intent: "operational",
        channels: { email: true, emailTiming: "immediate" },
      },
    ],
    [
      "an email sent at once on an alert that says it is not critical",
      {
        intent: "operational",
        critical: false,
        channels: { email: true, emailTiming: "immediate" },
      },
    ],
  ])("refuses %s, even cast past the types", (_what, fields) => {
    expect(() => defineNoticeKind(cast(fields))).toThrow();
  });

  it("accepts an activity kind that says it is not critical", () => {
    const plain = cast({ critical: false });
    expect(defineNoticeKind(plain)).toBe(plain);
  });

  it("accepts a site email switch on an alert that is not critical", () => {
    const alert = cast({ intent: "operational", siteEmail: async () => "on" });
    expect(defineNoticeKind(alert)).toBe(alert);
  });

  // A critical alert may have one too: while it is off, a person's settings
  // hold its In the app on, so it still reaches them one way. That rule is
  // covered in `notice-settings.test.ts`.
  it("accepts a site email switch on a critical alert", () => {
    const alert = cast({
      intent: "operational",
      critical: true,
      siteEmail: async () => "off",
    });
    expect(defineNoticeKind(alert)).toBe(alert);
  });

  it("accepts an alert that is critical and knows when it is fixed", () => {
    const alert = cast({
      intent: "operational",
      critical: true,
      resolve: async () => new Set<string>(),
    });
    expect(defineNoticeKind(alert)).toBe(alert);
  });

  it("accepts an alert critical only for some items, and tells them apart", () => {
    const alert = defineNoticeKind<{ late: boolean }>({
      ...kind("test.items"),
      intent: "operational",
      critical: true,
      criticalWhen: data => !data.late,
      data: z.object({ late: z.boolean() }),
    });
    expect(isCriticalItem(alert, { late: true })).toBe(false);
    expect(isCriticalItem(alert, { late: false })).toBe(true);
    // Without criticalWhen, every item of a critical kind is critical.
    const every = defineNoticeKind<{ late: boolean }>({
      ...alert,
      criticalWhen: undefined,
    });
    expect(isCriticalItem(every, { late: true })).toBe(true);
  });

  it.each(["ifUnread", "hourly", "daily"])(
    "accepts an activity kind whose email goes %s",
    emailTiming => {
      const plain = cast({ channels: { email: true, emailTiming } });
      expect(defineNoticeKind(plain)).toBe(plain);
    }
  );

  it("accepts an email sent at once on a critical alert", () => {
    const alert = cast({
      intent: "operational",
      critical: true,
      channels: { email: true, emailTiming: "immediate" },
    });
    expect(defineNoticeKind(alert)).toBe(alert);
  });

  it("accepts an email sent at once on an alert whose email always goes", () => {
    const alert = cast({
      intent: "operational",
      channels: {
        email: "always",
        emailAlwaysReason: "Always sent.",
        emailTiming: "immediate",
      },
    });
    expect(defineNoticeKind(alert)).toBe(alert);
  });

  // Every kind core registers today, by the registrations that register them.
  it.each([
    [RELEASE_STOPPED_NOTICE, "operational", true],
    [RELEASE_OVERDUE_NOTICE, "operational", true],
    [WEBHOOK_DISABLED_NOTICE, "operational", false],
    [SCHEDULED_WORK_NOTICE, "operational", true],
    [SCHEMA_CHANGED_NOTICE, "activity", false],
    ...WORKFLOW_NOTICE_KINDS.map(
      each =>
        [each, "activity", false] as [NoticeKind<unknown>, string, boolean]
    ),
  ] as [NoticeKind<unknown>, string, boolean][])(
    "files the core kind %#: release problems in Alerts as critical, workflow moves in For you",
    (registered, intent, critical) => {
      expect(registered.intent).toBe(intent);
      expect(registered.critical === true).toBe(critical);
      expect(registered.label.length).toBeGreaterThan(0);
    }
  );
});

describe("plugins' kinds across a dev reload", () => {
  const kindOf = (key: string) =>
    definePluginNoticeKind({
      key,
      intent: "activity",
      label: "A kind",
      subjectType: "thing",
      data: z.object({}),
      render: () => ({ title: "A thing" }),
      audience: { action: "update", resource: "settings" },
    });
  const OLD = kindOf("acme-billing.old");
  const NEW = kindOf("acme-billing.new");

  afterEach(() => clearNoticeKindsForTests());

  it("holds what the reload reads until it commits", () => {
    publishPluginNoticeKinds([{ plugin: "@acme/billing", kind: OLD }]);
    const reload = stagePluginNoticeKinds();
    publishPluginNoticeKinds([{ plugin: "@acme/billing", kind: NEW }]);
    // Read while the reload runs: the kinds the running plugins have.
    expect(registeredNoticeKind(OLD.key)).toBeDefined();
    expect(registeredNoticeKind(NEW.key)).toBeUndefined();
    reload.commit();
    expect(registeredNoticeKind(OLD.key)).toBeUndefined();
    expect(registeredNoticeKind(NEW.key)).toBeDefined();
  });

  it("refuses a reload that keeps a key and changes what it is about, keeping the old kind", () => {
    publishPluginNoticeKinds([{ plugin: "@acme/billing", kind: OLD }]);
    const reload = stagePluginNoticeKinds();
    const moved = definePluginNoticeKind({
      ...OLD,
      subjectType: "payment",
    });
    expect(() =>
      publishPluginNoticeKinds([{ plugin: "@acme/billing", kind: moved }])
    ).toThrow(
      expect.objectContaining({
        logContext: expect.objectContaining({
          reason: "notice-kind-key-taken",
        }),
      })
    );
    // The reload is abandoned, as a failed one is.
    reload.abandon();
    expect(registeredNoticeKind(OLD.key)?.subjectType).toBe("thing");
  });

  it("keeps the kinds as they were when the reload is refused", () => {
    publishPluginNoticeKinds([{ plugin: "@acme/billing", kind: OLD }]);
    const reload = stagePluginNoticeKinds();
    publishPluginNoticeKinds([{ plugin: "@acme/billing", kind: NEW }]);
    reload.abandon();
    // Settled once: a commit after the abandon installs nothing.
    reload.commit();
    expect(registeredNoticeKind(OLD.key)).toBeDefined();
    expect(registeredNoticeKind(NEW.key)).toBeUndefined();
    // Published again outside a reload, it applies at once.
    publishPluginNoticeKinds([{ plugin: "@acme/billing", kind: NEW }]);
    expect(registeredNoticeKind(NEW.key)).toBeDefined();
  });
});
