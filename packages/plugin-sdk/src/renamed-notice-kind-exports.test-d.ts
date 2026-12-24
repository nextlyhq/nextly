/**
 * `withRenamedNoticeKind`, as the SDK publishes it.
 *
 * What these pin: it answers the plugin's own type, so a plugin wrapped with
 * it is still the definition (and the widgets) `definePlugin` inferred; the
 * declared slug is a string; and `kindFor` is asked with the served slug and
 * may answer a kind `defineNoticeKind` made, of either intent. Each is an
 * assertion the checker evaluates.
 */
import { z } from "nextly/zod";
import { expectTypeOf } from "vitest";

import {
  defineNoticeKind,
  definePlugin,
  withRenamedNoticeKind,
} from "@nextlyhq/plugin-sdk";

const failingFor = (slug: string) =>
  defineNoticeKind({
    key: "acme-billing.payments-failing",
    intent: "operational",
    label: "Payments failing",
    subjectType: "gateway",
    data: z.object({ gateway: z.string() }),
    render: data => ({ title: `Payments through ${data.gateway} are failing` }),
    audience: { action: "update", resource: slug },
  });
const paidFor = (slug: string) =>
  defineNoticeKind({
    key: "acme-billing.invoice-paid",
    intent: "activity",
    label: "Invoice paid",
    subjectType: "invoice",
    data: z.object({ number: z.string() }),
    render: data => ({ title: `Invoice ${data.number} was paid` }),
    audience: { action: "read", resource: slug },
  });

const billing = definePlugin({
  name: "@acme/billing",
  version: "0.0.0",
  nextly: "*",
  contributes: { notices: [failingFor("invoices"), paidFor("invoices")] },
});

// The wrapped plugin keeps the plugin's own type.
expectTypeOf(
  withRenamedNoticeKind(billing, "invoices", failingFor)
).toEqualTypeOf<typeof billing>();
expectTypeOf(withRenamedNoticeKind(billing, "invoices", paidFor)).toEqualTypeOf<
  typeof billing
>();
// The declared slug is a string, and kindFor is asked with the served one.
expectTypeOf(withRenamedNoticeKind).parameter(1).toEqualTypeOf<string>();
expectTypeOf(withRenamedNoticeKind)
  .parameter(2)
  .parameter(0)
  .toEqualTypeOf<string>();
