/**
 * A small plugin with Inbox kinds of its own, as a plugin author writes one:
 * a For-you kind for the people it names, an alert for everyone who may
 * change the site's settings, and the server context it records them
 * through, kept for the test to call.
 *
 * Written against the same declaration the plugin SDK exports as
 * `defineNoticeKind`, so what passes here is what a plugin may do.
 */
import { z } from "zod";

import {
  definePlugin,
  type PluginContext,
  type PluginDefinition,
} from "../../../../plugins/plugin-context";
import { definePluginNoticeKind } from "../../notice-kinds";

export const BILLING_PLUGIN = "@test/billing";

/** For you: an invoice the plugin's code says was paid, to the people it names. */
export const INVOICE_PAID = definePluginNoticeKind({
  key: "test-billing.invoice-paid",
  intent: "activity",
  label: "Invoice paid",
  subjectType: "invoice",
  data: z.object({ number: z.string(), customer: z.string() }),
  render: (data, { grouped }) => ({
    title:
      grouped !== undefined && grouped > 1
        ? `${grouped} invoices from ${data.customer} were paid`
        : `Invoice ${data.number} was paid`,
  }),
  // Collapsed per customer.
  group: data => data.customer,
  audience: { action: "update", resource: "settings" },
  channels: { inApp: true, email: true, emailTiming: "ifUnread" },
});

/** Alerts: payments failing through a gateway, to everyone with the audience. */
export const PAYMENTS_FAILING = definePluginNoticeKind({
  key: "test-billing.payments-failing",
  intent: "operational",
  label: "Payments failing",
  subjectType: "gateway",
  data: z.object({ gateway: z.string() }),
  render: data => ({ title: `Payments through ${data.gateway} are failing` }),
  audience: { action: "update", resource: "settings" },
  channels: { inApp: true, email: false },
});

/** The plugin, and a way to reach the server context its `init` was given. */
export function billingPlugin(): {
  plugin: PluginDefinition;
  context: () => PluginContext;
} {
  let kept: PluginContext | undefined;
  const plugin = definePlugin({
    name: BILLING_PLUGIN,
    version: "1.0.0",
    nextly: ">=0.0.0",
    admin: { appearance: { label: "Billing" } },
    contributes: { notices: [INVOICE_PAID, PAYMENTS_FAILING] },
    init(ctx) {
      kept = ctx;
    },
  });
  return {
    plugin,
    context: () => {
      if (kept === undefined)
        throw new Error("the billing plugin never started");
      return kept;
    },
  };
}

/** A second plugin with a kind of its own, which the first may not record. */
export const SHOP_PLUGIN = "@test/shop";

export const ORDER_SHIPPED = definePluginNoticeKind({
  key: "test-shop.order-shipped",
  intent: "activity",
  label: "Order shipped",
  subjectType: "order",
  data: z.object({ number: z.string() }),
  render: data => ({ title: `Order ${data.number} shipped` }),
  audience: { action: "update", resource: "settings" },
});

export function shopPlugin(): PluginDefinition {
  return definePlugin({
    name: SHOP_PLUGIN,
    version: "1.0.0",
    nextly: ">=0.0.0",
    contributes: { notices: [ORDER_SHIPPED] },
  });
}
