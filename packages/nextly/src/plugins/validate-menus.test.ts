/**
 * The boot refusal for a menu item naming a collection its plugin does not own.
 *
 * Asserted here rather than only through the serializer, because WHERE it
 * throws is the property under test. Running only while `/api/admin-meta` is
 * built means the app boots, and then every branding and workspace request
 * throws — which can take the sign-in screen with it, so the operator meets a
 * configuration mistake as an outage rather than as a failed start.
 */
import { inspect } from "node:util";

import { describe, expect, it } from "vitest";

import type { PluginDefinition } from "./plugin-context";
import { definePlugin } from "./plugin-context";

import { validatePluginMenus } from "./validate-menus";

const base = { name: "@acme/p", version: "1.0.0", nextly: "*" } as const;

/** A plugin owning `patterns`, with one menu item naming `collection`. */
function withMenu(collection: string | undefined, nested = false) {
  const item = {
    label: "Patterns",
    to: "/admin/collections/patterns",
    collection,
  };
  return definePlugin({
    ...base,
    contributes: {
      collections: [{ slug: "patterns" } as never],
      admin: {
        menu: nested
          ? [{ label: "Design", to: "/admin/design", children: [item] }]
          : [item],
      },
    },
  } as unknown as PluginDefinition);
}

const reasonOf = (error: unknown) =>
  (error as { logContext?: { reason?: string } })?.logContext?.reason;

describe("validatePluginMenus", () => {
  it("accepts an item naming a collection the plugin contributes", () => {
    // The positive control. Every refusal below is also satisfied by a
    // validator that refuses everything, which would stop every boot.
    expect(() => validatePluginMenus([withMenu("patterns")])).not.toThrow();
  });

  it("accepts an item naming no collection at all", () => {
    expect(() => validatePluginMenus([withMenu(undefined)])).not.toThrow();
  });

  it("refuses a slug the plugin does not contribute", () => {
    let caught: unknown;
    try {
      validatePluginMenus([withMenu("pattrens")]);
    } catch (error) {
      caught = error;
    }

    // The reason, not `message`: every plugin resolution error answers
    // `message` with the same sentence, so matching on it would pass for a
    // duplicate admin slug just as readily.
    expect(reasonOf(caught)).toBe("menu-item-unowned-collection");

    // Names the typo AND what it could have been. Neither is recoverable from
    // the other, and a reader looking at their own typo is exactly the reader
    // who cannot see it.
    const logMessage = (caught as { logMessage?: string })?.logMessage ?? "";
    expect(logMessage).toContain("pattrens");
    expect(logMessage).toContain("patterns");
  });

  it("refuses a bad slug on a nested item too", () => {
    // A child is exactly as stranded as a parent, and is the one a walk over
    // the top level alone would let through.
    let caught: unknown;
    try {
      validatePluginMenus([withMenu("pattrens", true)]);
    } catch (error) {
      caught = error;
    }
    expect(reasonOf(caught)).toBe("menu-item-unowned-collection");
  });

  /** A plugin whose item, nested item or page asks for `required`. */
  function asking(
    where: "item" | "child" | "page",
    required: string | readonly string[] | undefined
  ) {
    const item = {
      label: "Reports",
      to: "/admin/plugins/acme-p/reports",
      requiredPermission: required,
    };
    return definePlugin({
      ...base,
      contributes: {
        admin:
          where === "page"
            ? {
                pages: [
                  {
                    path: "reports",
                    component: "@acme/p/admin#Reports",
                    requiredPermission: required,
                  },
                ],
              }
            : {
                menu:
                  where === "item"
                    ? [item]
                    : [{ label: "All", to: "/admin/all", children: [item] }],
              },
      },
    });
  }

  it.each(
    (["item", "child", "page"] as const).flatMap(where =>
      // What a config written in JavaScript can hold, alone or in a list: a
      // misspelled constant is `undefined`, a list can have a hole, and no
      // type stops either.
      [
        ...["", " ", null, 7, 0, false, true, { anyOf: ["read-x"] }],
        ...[[], [undefined], ["read-x", null], [7], [""], [" "], [["read-x"]]],
        ...[Array(1), Object.assign(Array(2), { 1: "read-x" })],
      ].map(required => ({ where, required, shown: inspect(required) }))
    )
  )(
    "refuses a permission, or a list of them, that names none or something else ($where, $shown)",
    ({ where, required }) => {
      // The controls: one slug, a list of them and none at all all start.
      for (const fine of ["read-x", ["read-x", "read-y"], undefined]) {
        expect(() => validatePluginMenus([asking(where, fine)])).not.toThrow();
      }
      let caught: unknown;
      try {
        validatePluginMenus([asking(where, required as string[])]);
      } catch (error) {
        caught = error;
      }
      expect(reasonOf(caught)).toBe("admin-permission-list-invalid");
      const logMessage = (caught as { logMessage?: string })?.logMessage ?? "";
      expect(logMessage).toContain(where === "page" ? "reports" : "Reports");
    }
  );
});

describe("a page nobody may frame", () => {
  const plugin = (admin: unknown) =>
    ({ ...base, contributes: { admin } }) as unknown as PluginDefinition;
  const allow = { path: "allow", component: "@acme/p/admin#Allow" };

  /** What a refused start says, as its operator reads it. */
  function refusal(admin: unknown): string {
    try {
      validatePluginMenus([plugin(admin)]);
    } catch (error) {
      return inspect(error);
    }
    return "";
  }

  it("is accepted among a plugin's own pages", () => {
    expect(
      refusal({ pages: [{ ...allow, forbidsFraming: true }, allow] })
    ).toBe("");
  });

  it("is refused among the pages hosted in Settings, where the headers aren't sent, naming both", () => {
    const said = refusal({
      settingsGroups: [{ id: "acme", label: "Acme" }],
      settingsPages: [
        { ...allow, group: "acme", label: "Allow", forbidsFraming: true },
      ],
    });
    expect(said).toContain("admin-page-framing-unkept");
    expect(said).toContain("@acme/p");
    expect(said).toContain('a settings page ("allow")');
  });

  it.each([false, "yes", 1, null])(
    "is refused where it is declared as %j, which would promise nothing",
    forbidsFraming => {
      expect(refusal({ pages: [{ ...allow, forbidsFraming }] })).toContain(
        "admin-page-framing-unkept"
      );
    }
  );
});
