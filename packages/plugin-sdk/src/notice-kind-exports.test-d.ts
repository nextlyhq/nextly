/**
 * A plugin's Inbox kinds, as the SDK types them: `defineNoticeKind`, the
 * `NoticeKind` it returns, `contributes.notices`, and `ctx.notices`.
 *
 * What these pin: an intent is `activity` or `operational` and nothing else,
 * so `promotional` doesn't compile; a plugin's kind can't set `critical`,
 * names an audience always, and emails only `ifUnread`; `resolve` is only an
 * alert's; and `ctx.notices.record` takes people for a For-you item and none
 * for an alert. Each is an assertion the checker evaluates, so a declaration
 * that widened any of them fails here rather than at a plugin author's start.
 */
import { z } from "nextly/zod";
import { expectTypeOf } from "vitest";

import {
  defineNoticeKind,
  definePlugin,
  type NoticeEmailTiming,
  type NoticeIntent,
  type NoticeKind,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";

// The two intents, exactly: there is no third, and so no promotional one.
expectTypeOf<NoticeIntent>().toEqualTypeOf<"activity" | "operational">();
expectTypeOf<"promotional">().not.toExtend<NoticeIntent>();
expectTypeOf<NoticeEmailTiming>().toEqualTypeOf<
  "immediate" | "ifUnread" | "hourly" | "daily"
>();

const paid = defineNoticeKind({
  key: "acme-billing.invoice-paid",
  intent: "activity",
  label: "Invoice paid",
  subjectType: "invoice",
  data: z.object({ number: z.string() }),
  render: data => ({ title: `Invoice ${data.number} was paid` }),
  audience: { action: "read", resource: "invoices" },
  channels: { inApp: true, email: true, emailTiming: "ifUnread" },
});
const failing = defineNoticeKind({
  key: "acme-billing.payments-failing",
  intent: "operational",
  label: "Payments failing",
  subjectType: "gateway",
  data: z.object({ gateway: z.string() }),
  render: data => ({ title: `Payments through ${data.gateway} are failing` }),
  audience: { action: "update", resource: "invoices" },
  resolve: async () => new Set<string>(),
});

// The snapshot is typed from the schema, and each is a `NoticeKind`.
expectTypeOf(paid).toExtend<NoticeKind<{ number: string }>>();
expectTypeOf(failing).toExtend<NoticeKind<{ gateway: string }>>();

// Both fit `contributes.notices`, whatever their snapshots.
definePlugin({
  name: "@acme/billing",
  version: "1.0.0",
  nextly: "*",
  contributes: { notices: [paid, failing] },
});

defineNoticeKind({
  key: "acme-billing.offer",
  // @ts-expect-error: no kind advertises.
  intent: "promotional",
  label: "Offer",
  subjectType: "offer",
  data: z.object({}),
  render: () => ({ title: "Offer" }),
  audience: { action: "read", resource: "invoices" },
});

defineNoticeKind({
  key: "acme-billing.down",
  intent: "operational",
  label: "Down",
  subjectType: "gateway",
  data: z.object({}),
  render: () => ({ title: "Down" }),
  audience: { action: "read", resource: "invoices" },
  // @ts-expect-error: a plugin's kind is never critical.
  critical: true,
});

defineNoticeKind({
  key: "acme-billing.paid-again",
  intent: "activity",
  label: "Paid",
  subjectType: "invoice",
  data: z.object({}),
  render: () => ({ title: "Paid" }),
  audience: { action: "read", resource: "invoices" },
  // @ts-expect-error: only an alert is fixed.
  resolve: async () => new Set<string>(),
});

// @ts-expect-error: a plugin's kind always names its audience.
defineNoticeKind({
  key: "acme-billing.anyone",
  intent: "activity",
  label: "Anyone",
  subjectType: "invoice",
  data: z.object({}),
  render: () => ({ title: "Anyone" }),
});

defineNoticeKind({
  key: "acme-billing.digest",
  intent: "activity",
  label: "Digest",
  subjectType: "invoice",
  data: z.object({}),
  render: () => ({ title: "Digest" }),
  audience: { action: "read", resource: "invoices" },
  // @ts-expect-error: core sends a plugin's item only if unread after an hour.
  channels: { email: true, emailTiming: "daily" },
});

declare const ctx: PluginContext;
const notices = ctx.notices;
if (notices !== undefined) {
  // A For-you item names its people, with the snapshot its kind declares.
  void notices.record(paid, {
    to: ["user-1"],
    subjectId: "inv-1",
    occurrence: "paid",
    data: { number: "1001" },
  });
  void notices.record(paid, {
    to: ["user-1"],
    subjectId: "inv-1",
    occurrence: "paid",
    // @ts-expect-error: the snapshot is the kind's own.
    data: { total: 1 },
  });
  // An alert goes to everyone with its audience, and names nobody.
  void notices.record(failing, {
    subjectId: "stripe",
    occurrence: "2026-12-08",
    data: { gateway: "Stripe" },
  });
  void notices.record(failing, {
    // @ts-expect-error: an alert takes no people.
    to: ["user-1"],
    subjectId: "stripe",
    occurrence: "2026-12-08",
    data: { gateway: "Stripe" },
  });
  // Only an alert is fixed.
  void notices.resolve(failing, { subjectId: "stripe" });
  // @ts-expect-error: a For-you item isn't fixed.
  void notices.resolve(paid, { subjectId: "inv-1" });
  expectTypeOf(notices.resolve(failing, { subjectId: "stripe" })).toEqualTypeOf<
    Promise<number>
  >();
}
