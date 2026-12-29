/**
 * `renderWidgetCard`: the card a load answered, or a state a test names, handed
 * to the admin's own card builder as the dashboard would describe and answer
 * it. The builder is captured here; its drawing is the admin's own test.
 */
import { defineWidget } from "nextly";
import { describe, expect, it, vi } from "vitest";

const drawn: unknown[] = [];
vi.mock("@nextlyhq/admin/testing", () => ({
  widgetCardElement: (options: unknown) => {
    drawn.push(options);
    return null;
  },
  // The admin's answer is its own test's; here every name but these is drawn.
  adminDrawsIcon: (name: string) => !["Missing", "AlsoMissing"].includes(name),
}));

import { iconsTheAdminCannotDraw, renderWidgetCard } from "./admin";

const openOrders = defineWidget({
  id: "acme/open-orders",
  title: "Open orders",
  description: "Orders waiting to be sent",
  size: { default: { w: 6, h: 3 } },
  load: async () => ({ total: 0 }),
  view: "figure",
});

const last = () => drawn.at(-1) as Record<string, unknown>;

describe("a widget's card for a test", () => {
  it("is described as the registry publishes the widget", () => {
    renderWidgetCard(openOrders, { state: "loading" });
    expect(last().definition).toMatchObject({
      id: "acme/open-orders",
      archetype: "metric",
    });
    expect(last().slot).toBeUndefined();
  });

  it("draws what a load answered, as the route would carry it", () => {
    renderWidgetCard(openOrders, {
      result: { state: "ready", data: { total: 3 } },
      theme: "dark",
      size: { w: 12, h: 3 },
    });
    expect(last()).toMatchObject({
      slot: { ok: true, result: { op: "count", total: 3 } },
      theme: "dark",
      size: { w: 12, h: 3 },
    });
  });

  it("draws a hand-made state the same way as a load's", () => {
    renderWidgetCard(openOrders, { state: "unavailable" });
    const handMade = last().slot;
    renderWidgetCard(openOrders, { result: { state: "unavailable" } });
    expect(last().slot).toEqual(handMade);
    expect(handMade).toMatchObject({ ok: false, code: "unavailable" });
  });
});

describe("the icons a plugin names that the admin cannot draw", () => {
  const plugin = (shape: object) =>
    ({ name: "@acme/reports", version: "1.0.0", ...shape }) as Parameters<
      typeof iconsTheAdminCannotDraw
    >[0];

  it("reads the plugin's own icon, its menu items' and their children's, and its person's-menu item's", () => {
    expect(
      iconsTheAdminCannotDraw(
        plugin({
          admin: { appearance: { icon: "Missing" } },
          contributes: {
            admin: {
              menu: [
                {
                  label: "Reports",
                  to: "/admin/plugins/reports",
                  icon: "Globe",
                  children: [
                    {
                      label: "Monthly",
                      to: "/admin/plugins/reports/monthly",
                      icon: "AlsoMissing",
                    },
                  ],
                },
                {
                  label: "Export",
                  to: "/admin/plugins/export",
                  icon: "AlsoMissing",
                },
              ],
              header: {
                place: "menu",
                item: {
                  label: "Help",
                  icon: "Missing",
                  to: "/admin/plugins/help",
                },
              },
            },
          },
        })
      )
    ).toEqual(["Missing", "AlsoMissing", "AlsoMissing", "Missing"]);
  });

  it("reads the icons of the pages it hosts in Settings", () => {
    expect(
      iconsTheAdminCannotDraw(
        plugin({
          contributes: {
            admin: {
              settingsGroups: [{ id: "reports", label: "Reports" }],
              settingsPages: [
                {
                  group: "reports",
                  path: "monthly",
                  label: "Monthly",
                  component: "x#Monthly",
                  icon: "Missing",
                },
                {
                  group: "reports",
                  path: "yearly",
                  label: "Yearly",
                  component: "x#Yearly",
                  icon: "Globe",
                },
                {
                  group: "reports",
                  path: "open",
                  label: "Open",
                  component: "x#Open",
                },
              ],
            },
          },
        })
      )
    ).toEqual(["Missing"]);
  });

  it("answers nothing when every name is drawn, or none is named", () => {
    expect(
      iconsTheAdminCannotDraw(
        plugin({
          admin: { appearance: { icon: "Globe" } },
          contributes: {
            admin: {
              menu: [{ label: "Reports", to: "/admin/plugins/reports" }],
            },
          },
        })
      )
    ).toEqual([]);
    expect(iconsTheAdminCannotDraw(plugin({}))).toEqual([]);
  });
});
