/**
 * `withRenamedNoticeKind`: a plugin's notice kind follows `.rename()` to the
 * slug its audience's collection is served under, so a renamed site starts
 * with a kind addressed to a collection that exists.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  definePluginNoticeKind,
  type AnyPluginNoticeKind,
} from "../domains/notices/notice-kinds";

import { definePlugin } from "./define-plugin";
import { withRenamedNoticeKind } from "./renamed-notice-kind";

const KEY = "acme-billing.payments-failing";

/** The plugin's kind for a served slug, one per slug, as a plugin keeps it. */
const kinds = new Map<string, AnyPluginNoticeKind>();
function failingFor(slug: string): AnyPluginNoticeKind {
  const held = kinds.get(slug);
  if (held !== undefined) return held;
  const kind = definePluginNoticeKind({
    key: KEY,
    intent: "operational",
    label: "Payments failing",
    subjectType: "gateway",
    data: z.object({ gateway: z.string() }),
    render: data => ({ title: `Payments through ${data.gateway} are failing` }),
    audience: { action: "update", resource: slug },
  });
  kinds.set(slug, kind);
  return kind;
}

/** Another kind of the same plugin, which a rename must leave alone. */
const PAID = definePluginNoticeKind({
  key: "acme-billing.invoice-paid",
  intent: "activity",
  label: "Invoice paid",
  subjectType: "invoice",
  data: z.object({ number: z.string() }),
  render: data => ({ title: `Invoice ${data.number} was paid` }),
  audience: { action: "read", resource: "orders" },
});

function billing() {
  return withRenamedNoticeKind(
    definePlugin({
      name: "@acme/billing",
      version: "0.0.0",
      nextly: "*",
      contributes: { notices: [failingFor("invoices"), PAID] },
    }),
    "invoices",
    failingFor
  );
}

const noticeOf = (
  plugin: ReturnType<typeof billing>,
  key: string
): AnyPluginNoticeKind | undefined =>
  plugin.contributes?.notices?.find(each => each.key === key);

describe("withRenamedNoticeKind", () => {
  it("addresses the kind by the renamed collection, and leaves the plugin's other kinds alone", () => {
    const renamed = billing().rename!({ invoices: "bills" });

    expect(noticeOf(renamed, KEY)?.audience).toEqual({
      action: "update",
      resource: "bills",
    });
    // The kind the plugin records with on a renamed site is the one it built
    // for that slug, and the plugin's other kind is the one it declared.
    expect(noticeOf(renamed, KEY)).toBe(failingFor("bills"));
    expect(noticeOf(renamed, PAID.key)).toBe(PAID);
  });

  it("follows every later rename, and keeps the declared slug where a rename names another collection", () => {
    const twice = billing().rename!({ invoices: "bills" }).rename!({
      invoices: "ledger",
    });
    expect(noticeOf(twice, KEY)).toBe(failingFor("ledger"));

    const other = billing().rename!({ orders: "purchases" });
    expect(noticeOf(other, KEY)).toBe(failingFor("invoices"));
  });

  it("returns a plugin with no rename as it is", () => {
    const plugin = {
      name: "@acme/plain",
      version: "0.0.0",
      nextly: "*",
      contributes: { notices: [failingFor("invoices")] },
    };
    expect(withRenamedNoticeKind(plugin, "invoices", failingFor)).toBe(plugin);
  });

  it("reads a slug named like an object's own property as that slug", () => {
    const seen: string[] = [];
    const plugin = withRenamedNoticeKind(
      definePlugin({
        name: "@acme/odd",
        version: "0.0.0",
        nextly: "*",
        contributes: { notices: [failingFor("constructor")] },
      }),
      "constructor",
      slug => {
        seen.push(slug);
        return failingFor(slug);
      }
    );
    plugin.rename!({ orders: "purchases" });
    expect(seen).toEqual(["constructor"]);
  });
});
