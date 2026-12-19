/**
 * Who owns a template, and when two versions count as the same.
 */
import { describe, expect, it } from "vitest";

import type { EmailTemplateVersion } from "../../../schemas/email-templates/types";
import { BUILT_IN_TEMPLATES } from "../services/templates";
import {
  absentPluginFor,
  buildTemplateOwnerRegistry,
  isProtectedOwner,
  ownerOf,
  sameStoredValue,
  sameVersion,
  versionDigest,
} from "../template-ownership";

const version = (
  htmlContent: string,
  extra: Partial<EmailTemplateVersion> = {}
): EmailTemplateVersion => ({
  subject: "Subject",
  htmlContent,
  plainTextContent: null,
  preheader: null,
  ...extra,
});

describe("sameVersion", () => {
  it("ignores line endings and trailing spaces outside <pre>", () => {
    expect(
      sameVersion(
        version("<p>A</p>\n<p>B</p>"),
        version("<p>A</p>   \r\n<p>B</p>\t")
      )
    ).toBe(true);
  });

  it("keeps trailing spaces inside <pre>, where a reader sees them", () => {
    expect(
      sameVersion(
        version("<pre>\nline one\nline two\n</pre>"),
        version("<pre>\nline one  \nline two\n</pre>")
      )
    ).toBe(false);
  });

  it("keeps trailing spaces in the plain-text body", () => {
    expect(
      sameVersion(
        version("<p/>", { plainTextContent: "Hello  \nthere" }),
        version("<p/>", { plainTextContent: "Hello\nthere" })
      )
    ).toBe(false);
  });

  it("treats an empty optional field as a missing one", () => {
    expect(
      sameVersion(version("<p/>", { preheader: "" }), version("<p/>"))
    ).toBe(true);
  });

  it("reads a property set to undefined as JSON storage does, as absent", () => {
    const declared = [{ name: "number", description: undefined }];
    const stored = JSON.parse(JSON.stringify(declared)) as unknown;
    expect(sameStoredValue(declared, stored)).toBe(true);
    // The control: a value JSON keeps still counts.
    expect(
      sameStoredValue([{ name: "number", description: null }], stored)
    ).toBe(false);
  });

  it("sees a real change", () => {
    expect(sameVersion(version("<p>A</p>"), version("<p>B</p>"))).toBe(false);
    expect(versionDigest(version("<p>A</p>"))).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("the owner registry", () => {
  const plugin = {
    name: "@acme/plugin-orders",
    templates: [
      {
        slug: "orders-paid",
        name: "Paid",
        subject: "Paid",
        htmlContent: "<p>Paid</p>",
      },
      // A plugin cannot take over one of core's slugs.
      {
        slug: "welcome",
        name: "Hijack",
        subject: "x",
        htmlContent: "<p>x</p>",
      },
    ],
  };

  it("registers core first and reports a plugin's clashing slug", () => {
    const { registry, conflicts } = buildTemplateOwnerRegistry({
      builtIns: BUILT_IN_TEMPLATES,
      plugins: [plugin],
      codeTemplates: { passwordReset: () => ({ subject: "s", html: "h" }) },
      complete: true,
    });

    expect(registry.owned.get("welcome")?.owner).toEqual({ kind: "core" });
    expect(registry.owned.get("orders-paid")?.owner).toEqual({
      kind: "plugin",
      name: "@acme/plugin-orders",
    });
    expect(conflicts).toEqual([
      {
        slug: "welcome",
        kept: { kind: "core" },
        ignored: "@acme/plugin-orders",
      },
    ]);
    expect([...registry.setInCode]).toEqual(["password-reset"]);
  });

  it("records the engine a plugin declares, and refuses one there is none of", () => {
    const declared = (engine: unknown, slug: string) => ({
      slug,
      name: slug,
      subject: "s",
      htmlContent: "<p>h</p>",
      engine: engine as "liquid" | "legacy",
    });
    const { registry, refused } = buildTemplateOwnerRegistry({
      builtIns: BUILT_IN_TEMPLATES,
      plugins: [
        {
          name: "@acme/plugin-orders",
          templates: [
            declared("legacy", "orders-legacy"),
            declared("liquid", "orders-liquid"),
            declared(undefined, "orders-undeclared"),
            declared("handlebars", "orders-other"),
            {
              ...declared("liquid", "orders-unreadable"),
              htmlContent: "<p>Use {%SPRING25%}</p>",
            },
          ],
        },
      ],
      complete: true,
    });
    expect(registry.owned.get("orders-legacy")?.engine).toBe("legacy");
    expect(registry.owned.get("orders-liquid")?.engine).toBe("liquid");
    expect(registry.owned.get("orders-undeclared")?.engine).toBeUndefined();
    expect(registry.owned.has("orders-other")).toBe(false);
    expect(registry.owned.has("orders-unreadable")).toBe(false);
    expect(refused).toEqual([
      {
        slug: "orders-other",
        plugin: "@acme/plugin-orders",
        engine: "handlebars",
        reason: expect.stringContaining("names an engine there is none of"),
      },
      {
        slug: "orders-unreadable",
        plugin: "@acme/plugin-orders",
        engine: "liquid",
        reason: expect.stringContaining("htmlContent, line 1"),
      },
    ]);
  });

  it("registers a template sent in place of another of its plugin's, and refuses one that names any other", () => {
    const named = (slug: string, sentInPlaceOf?: unknown) => ({
      slug,
      name: slug,
      subject: "s",
      htmlContent: "<p>h</p>",
      sentInPlaceOf: sentInPlaceOf as string | undefined,
    });
    const { registry, refused } = buildTemplateOwnerRegistry({
      builtIns: BUILT_IN_TEMPLATES,
      plugins: [
        {
          name: "@acme/plugin-orders",
          templates: [
            // Listed before the one it names, which is no reason to refuse it.
            named("orders-short", "orders-full"),
            named("orders-full"),
            named("orders-chained", "orders-short"),
            named("orders-self", "orders-self"),
            named("orders-unknown", "orders-gone"),
            named("orders-core", "password-reset"),
            named("orders-others", "other-mail"),
            named("orders-not-a-slug", 7),
          ],
        },
        { name: "@acme/plugin-other", templates: [named("other-mail")] },
      ],
      complete: true,
    });

    expect(registry.owned.get("orders-short")?.sentInPlaceOf).toBe(
      "orders-full"
    );
    expect(registry.owned.get("orders-short")?.defaults).not.toHaveProperty(
      "sentInPlaceOf"
    );
    expect(registry.owned.has("orders-full")).toBe(true);
    const notItsOwn = "which is not a template this plugin has registered";
    expect(refused.map(({ slug, reason }) => [slug, reason])).toEqual([
      [
        "orders-chained",
        'its sentInPlaceOf names "orders-short", which is itself sent in place of another',
      ],
      ["orders-self", 'its sentInPlaceOf names "orders-self", which is itself'],
      ["orders-unknown", `its sentInPlaceOf names "orders-gone", ${notItsOwn}`],
      ["orders-core", `its sentInPlaceOf names "password-reset", ${notItsOwn}`],
      ["orders-others", `its sentInPlaceOf names "other-mail", ${notItsOwn}`],
      ["orders-not-a-slug", `its sentInPlaceOf names "7", ${notItsOwn}`],
    ]);
    for (const { slug } of refused)
      expect(registry.owned.has(slug)).toBe(false);
  });

  it("registers a plugin template with unparseable variable presentation and records it in unread", () => {
    const { registry, refused, unread } = buildTemplateOwnerRegistry({
      builtIns: BUILT_IN_TEMPLATES,
      plugins: [
        {
          name: "@acme/plugin-orders",
          templates: [
            {
              slug: "orders-bad-vars",
              name: "Orders with bad vars",
              subject: "Order",
              htmlContent: "<p>Hello</p>",
              variables: [
                {
                  name: "orderId",
                  description: "The order ID",
                  required: true,
                  example: 10n as unknown as string,
                },
              ],
            },
          ],
        },
      ],
      complete: true,
    });
    expect(refused).toEqual([]);
    expect(registry.owned.has("orders-bad-vars")).toBe(true);
    const registered = registry.owned.get("orders-bad-vars");
    expect(registered?.defaults.variables).toEqual([
      { name: "orderId", description: "The order ID", required: true },
    ]);
    expect(unread).toEqual([
      {
        slug: "orders-bad-vars",
        plugin: "@acme/plugin-orders",
        reason: expect.stringContaining("0.example"),
      },
    ]);
  });

  it("reads a stored owner, and a plugin's template as not installed when it isn't running", () => {
    const { registry } = buildTemplateOwnerRegistry({
      builtIns: BUILT_IN_TEMPLATES,
      plugins: [plugin],
      complete: true,
    });
    const stored = (
      ownerKind: string | null,
      ownerName: string | null = null
    ) => ({
      ownerKind,
      ownerName,
    });

    expect(
      ownerOf("orders-paid", stored("plugin", "@acme/plugin-orders"), registry)
    ).toEqual({
      kind: "plugin",
      name: "@acme/plugin-orders",
      installed: true,
    });
    expect(
      ownerOf(
        "accounts-reset-password",
        stored("plugin", "@nextlyhq/plugin-accounts"),
        registry
      )
    ).toEqual({
      kind: "plugin",
      name: "@nextlyhq/plugin-accounts",
      installed: false,
    });
    expect(ownerOf("newsletter", stored("site"), registry)).toEqual({
      kind: "site",
    });
    // Not reconciled yet: read from the registry, so core is never the site's.
    expect(ownerOf("password-reset", stored(null), registry)).toEqual({
      kind: "core",
    });
  });

  it("refuses to call a plugin's template deletable before the running plugins are known", () => {
    const { registry } = buildTemplateOwnerRegistry({
      builtIns: BUILT_IN_TEMPLATES,
      plugins: [],
      complete: false,
    });
    const owner = ownerOf(
      "accounts-reset-password",
      { ownerKind: "plugin", ownerName: "@nextlyhq/plugin-accounts" },
      registry
    );
    expect(owner).toMatchObject({ installed: true });
    expect(isProtectedOwner(owner)).toBe(true);
  });

  it("reads a running plugin as the owner of a slug stored as the site's or another plugin's, before reconciliation", () => {
    const { registry } = buildTemplateOwnerRegistry({
      builtIns: BUILT_IN_TEMPLATES,
      plugins: [plugin],
      complete: true,
    });
    const installed = {
      kind: "plugin",
      name: "@acme/plugin-orders",
      installed: true,
    };
    for (const stored of [
      { ownerKind: "site", ownerName: null },
      { ownerKind: "plugin", ownerName: "@other/plugin-shop" },
    ]) {
      const owner = ownerOf("orders-paid", stored, registry);
      expect(owner).toEqual(installed);
      expect(isProtectedOwner(owner)).toBe(true);
    }
    // The control: with the running plugins unknown, the stored owner stands.
    const { registry: early } = buildTemplateOwnerRegistry({
      builtIns: BUILT_IN_TEMPLATES,
      plugins: [plugin],
      complete: false,
    });
    expect(
      ownerOf("orders-paid", { ownerKind: "site", ownerName: null }, early)
    ).toEqual({ kind: "site" });
  });

  it("recognises a first-party plugin's leftover template by its slug", () => {
    expect(absentPluginFor("accounts-verify-address")).toBe(
      "@nextlyhq/plugin-accounts"
    );
    expect(absentPluginFor("newsletter-welcome")).toBeNull();
    // Only the plugin's own slugs: a site's template sharing the prefix is the site's.
    expect(absentPluginFor("accounts-newsletter")).toBeNull();
  });
});

describe("what an owner says sends its template", () => {
  it("records a plugin's sentBy, and keeps it off the row it inserts", () => {
    const { registry } = buildTemplateOwnerRegistry({
      builtIns: BUILT_IN_TEMPLATES,
      plugins: [
        {
          name: "@acme/plugin-orders",
          templates: [
            {
              slug: "orders-paid",
              name: "Paid",
              subject: "Paid",
              htmlContent: "<p>Paid</p>",
              sentBy: ["A shop order is paid", "", 42 as never],
            },
          ],
        },
      ],
      complete: true,
    });

    const paid = registry.owned.get("orders-paid");
    // Only sentences: an empty line, or a plugin's non-string, is dropped.
    expect(paid?.sentBy).toEqual(["A shop order is paid"]);
    expect(paid?.defaults).not.toHaveProperty("sentBy");
  });

  it("says nothing for a template whose owner declares nothing", () => {
    const { registry } = buildTemplateOwnerRegistry({
      builtIns: [],
      plugins: [
        {
          name: "@acme/plugin-orders",
          templates: [
            {
              slug: "orders-paid",
              name: "Paid",
              subject: "P",
              htmlContent: "<p>P</p>",
            },
          ],
        },
      ],
      complete: true,
    });
    expect(registry.owned.get("orders-paid")?.sentBy).toEqual([]);
  });

  it("gives each of core's emails what sends it, without changing its version", () => {
    const { registry } = buildTemplateOwnerRegistry({
      builtIns: BUILT_IN_TEMPLATES,
      plugins: [],
      complete: true,
    });
    for (const slug of ["welcome", "password-reset", "email-verification"]) {
      const entry = registry.owned.get(slug);
      expect(entry?.sentBy.length, slug).toBeGreaterThan(0);
      // A sender is no part of what the email says: overridden sites get no
      // owner update to review for it.
      expect(entry?.defaults).not.toHaveProperty("sentBy");
    }
  });
});
