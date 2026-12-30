/**
 * A plugin's Inbox kinds, as the SDK types them: `defineNoticeKind`, the
 * `NoticeKind` it returns, `AnyNoticeKind`, `contributes.notices`, and
 * `ctx.notices`.
 *
 * What these pin: an intent is `activity` or `operational` and nothing else,
 * so `promotional` doesn't compile; a plugin's kind can't set `critical`,
 * names an audience always, emails only `ifUnread` and never `"always"`, and
 * has none of `check`, `quietRepeat` or `criticalWhen`; `resolve` is only an
 * alert's; an alert's record may say what its repeat does (`replace` or
 * `reopen`, never `keep`) and a For-you item's may not; and
 * `ctx.notices.record` takes people for a For-you item and none
 * for an alert. A kind annotated `NoticeKind<TData>`, as the docs write one,
 * is a real kind that `contributes.notices` takes, and `AnyNoticeKind` is the
 * type of that list. Each is an assertion the checker evaluates, so a declaration
 * that widened any of them fails here rather than at a plugin author's start.
 */
import { z } from "nextly/zod";
import { expectTypeOf } from "vitest";

import {
  type AnyNoticeKind,
  defineNoticeKind,
  definePlugin,
  type NoticeEmailTiming,
  type NoticeIntent,
  type NoticeKind,
  type PluginContext,
  type PluginContributions,
  type PluginTransaction,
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

// A kind annotated as the docs annotate one: `NoticeKind<TData>` holds what
// `defineNoticeKind` returns, the snapshot still typed inside `render`, and
// the annotated kind is one `contributes.notices` takes. The annotation is
// checked by the assignment, so a `NoticeKind` that stopped carrying its
// snapshot to `render` fails here.
const refunded: NoticeKind<{ number: string; amount: number }> =
  defineNoticeKind({
    key: "acme-billing.invoice-refunded",
    intent: "activity",
    label: "Invoice refunded",
    subjectType: "invoice",
    data: z.object({ number: z.string(), amount: z.number() }),
    render: data => ({
      title: `Invoice ${data.number} was refunded ${data.amount.toFixed(2)}`,
    }),
    audience: { action: "read", resource: "invoices" },
  });
expectTypeOf(refunded.render)
  .parameter(0)
  .toEqualTypeOf<{ number: string; amount: number }>();
definePlugin({
  name: "@acme/refunds",
  version: "1.0.0",
  nextly: "*",
  contributes: { notices: [refunded] },
});

// `AnyNoticeKind` is what `contributes.notices` lists, so a helper can take or
// return any kind without its snapshot: each kind above fits it, annotated or
// not, and a declaration no kind may make does not.
expectTypeOf<NonNullable<PluginContributions["notices"]>>().toEqualTypeOf<
  AnyNoticeKind[]
>();
expectTypeOf(paid).toExtend<AnyNoticeKind>();
expectTypeOf(failing).toExtend<AnyNoticeKind>();
expectTypeOf(refunded).toExtend<AnyNoticeKind>();
expectTypeOf<
  Omit<typeof paid, "critical"> & { critical: true }
>().not.toExtend<AnyNoticeKind>();

// What a declaration may say, as object types, so each refusal is pinned to
// the one field that differs from a declaration that compiles.
interface ActivityShape {
  key: string;
  intent: "activity";
  label: string;
  subjectType: string;
  data: z.ZodType<{ number: string }>;
  render: (data: { number: string }) => { title: string };
  audience: { action: string; resource: string };
}
type AlertShape = Omit<ActivityShape, "intent"> & { intent: "operational" };

// Positive controls: both compile as they are.
expectTypeOf<ActivityShape>().toExtend<NoticeKind<{ number: string }>>();
expectTypeOf<AlertShape>().toExtend<NoticeKind<{ number: string }>>();
expectTypeOf<AlertShape & { resolve: () => Promise<Set<string>> }>().toExtend<
  NoticeKind<{ number: string }>
>();
expectTypeOf<
  ActivityShape & { channels: { email: true; emailTiming: "ifUnread" } }
>().toExtend<NoticeKind<{ number: string }>>();

// No kind advertises.
expectTypeOf<
  Omit<ActivityShape, "intent"> & { intent: "promotional" }
>().not.toExtend<NoticeKind<{ number: string }>>();
// A plugin's kind is never critical, true or false.
expectTypeOf<AlertShape & { critical: true }>().not.toExtend<
  NoticeKind<{ number: string }>
>();
expectTypeOf<ActivityShape & { critical: false }>().not.toExtend<
  NoticeKind<{ number: string }>
>();
// Only an alert is fixed.
expectTypeOf<
  ActivityShape & { resolve: () => Promise<Set<string>> }
>().not.toExtend<NoticeKind<{ number: string }>>();
// A plugin's kind always names its audience.
expectTypeOf<Omit<ActivityShape, "audience">>().not.toExtend<
  NoticeKind<{ number: string }>
>();
// Core sends a plugin's item only if unread after an hour.
expectTypeOf<
  ActivityShape & { channels: { email: true; emailTiming: "daily" } }
>().not.toExtend<NoticeKind<{ number: string }>>();
// A person can always turn a plugin's email off: never "always", and no
// reason for it. The control: "never" compiles.
expectTypeOf<ActivityShape & { channels: { email: "never" } }>().toExtend<
  NoticeKind<{ number: string }>
>();
expectTypeOf<
  ActivityShape & {
    channels: { email: "always"; emailAlwaysReason: string };
  }
>().not.toExtend<NoticeKind<{ number: string }>>();
expectTypeOf<
  ActivityShape & { channels: { email: true; emailAlwaysReason: string } }
>().not.toExtend<NoticeKind<{ number: string }>>();
// The powers core's alerts have over what every person sees, none of them a
// plugin alert's.
expectTypeOf<AlertShape & { check: () => Promise<void> }>().not.toExtend<
  NoticeKind<{ number: string }>
>();
expectTypeOf<
  AlertShape & {
    quietRepeat: (
      standing: { number: string },
      next: { number: string }
    ) => boolean;
  }
>().not.toExtend<NoticeKind<{ number: string }>>();
expectTypeOf<
  AlertShape & { criticalWhen: (data: { number: string }) => boolean }
>().not.toExtend<NoticeKind<{ number: string }>>();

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
  // The snapshot is the kind's own: `record`, as a function, accepts the
  // kind's own snapshot for it and refuses another. Asked of `record`'s type
  // rather than of a failing call, so the only thing that can make the second
  // assertion hold is the snapshot's shape.
  // Instantiated for each kind's snapshot, so the overloads are compared as
  // the plain signatures they become for that kind.
  type RecordPaid = typeof notices.record<{ number: string }>;
  type RecordFailing = typeof notices.record<{ gateway: string }>;
  interface ForYouInput<TData> {
    to: string[];
    subjectId: string;
    occurrence: string;
    data: TData;
  }
  expectTypeOf<RecordPaid>().toExtend<
    (
      kind: typeof paid,
      input: ForYouInput<{ number: string }>
    ) => Promise<unknown>
  >();
  expectTypeOf<RecordPaid>().not.toExtend<
    (
      kind: typeof paid,
      input: ForYouInput<{ total: number }>
    ) => Promise<unknown>
  >();
  // A record is never made in the plugin's transaction: a For-you input with
  // a transaction handle is refused, as an alert's is.
  expectTypeOf<RecordPaid>().not.toExtend<
    (
      kind: typeof paid,
      // The handle a `ctx.db.transaction` callback receives, as a caller
      // would pass it: refused only if `tx` admits no handle at all.
      input: ForYouInput<{ number: string }> & { tx: PluginTransaction }
    ) => Promise<unknown>
  >();
  // An alert goes to everyone with its audience, and names nobody: `record`
  // takes an alert's input without people, and refuses one with them.
  interface AlertInput {
    subjectId: string;
    occurrence: string;
    data: { gateway: string };
  }
  void notices.record(failing, {
    subjectId: "stripe",
    occurrence: "2026-12-08",
    data: { gateway: "Stripe" },
  });
  expectTypeOf<RecordFailing>().toExtend<
    (kind: typeof failing, input: AlertInput) => Promise<unknown>
  >();
  expectTypeOf<RecordFailing>().not.toExtend<
    (
      kind: typeof failing,
      input: AlertInput & { to: string[] }
    ) => Promise<unknown>
  >();
  // An alert may say what its repeat does, `replace` or `reopen` and nothing
  // else, so a standing condition can open its fixed alert again; a For-you
  // item has no fixed state to open, and can't say it at all.
  expectTypeOf<RecordFailing>().toExtend<
    (
      kind: typeof failing,
      input: AlertInput & { onRepeat: "reopen" }
    ) => Promise<unknown>
  >();
  expectTypeOf<RecordFailing>().not.toExtend<
    (
      kind: typeof failing,
      input: AlertInput & { onRepeat: "keep" }
    ) => Promise<unknown>
  >();
  expectTypeOf<RecordPaid>().not.toExtend<
    (
      kind: typeof paid,
      input: ForYouInput<{ number: string }> & { onRepeat: "reopen" }
    ) => Promise<unknown>
  >();
  // Only an alert is fixed: `resolve` takes an alert's kind and refuses a
  // For-you kind.
  type Resolve = typeof notices.resolve;
  void notices.resolve(failing, { subjectId: "stripe" });
  expectTypeOf<Resolve>().toExtend<
    (kind: typeof failing, input: { subjectId: string }) => Promise<number>
  >();
  expectTypeOf<Resolve>().not.toExtend<
    (kind: typeof paid, input: { subjectId: string }) => Promise<number>
  >();
  expectTypeOf(notices.resolve(failing, { subjectId: "stripe" })).toEqualTypeOf<
    Promise<number>
  >();
}
