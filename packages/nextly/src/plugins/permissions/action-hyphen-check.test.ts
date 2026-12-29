/**
 * Which declared permissions are told as ones no check by slug can ask for: an
 * action with a hyphen, a plugin's or the app's, each named with who declares
 * it. What would separate a correct check from a plausible broken one: a
 * resource with a hyphen, which is read back right and is told of nobody.
 */
import { describe, expect, it } from "vitest";

import { editorial } from "../../domains/workflows/__tests__/helpers/step-workflows";
import type { Logger } from "../../shared/types";
import type { PluginDefinition } from "../plugin-context";
import { parsePermissionSlug } from "../routes/permission-slug";

import {
  hyphenatedActionLines,
  warnHyphenatedActions,
} from "./action-hyphen-check";
import { collectCustomPermissions } from "./collect-permissions";

/** What `permissions`, declared by a plugin, and `app`'s are collected as. */
const collected = (
  permissions: { action: string; resource: string }[],
  app: { action: string; resource: string }[] = []
) =>
  collectCustomPermissions({ permissions: app }, [
    { name: "@acme/orders", contributes: { permissions } } as PluginDefinition,
  ]);

describe("a declared permission whose action has a hyphen", () => {
  it("is told with its slug, its action and the plugin, or the config, that declares it", () => {
    const lines = hyphenatedActionLines(
      collected(
        [{ action: "sign-off", resource: "orders" }],
        [{ action: "hand-over", resource: "keys" }]
      )
    );
    expect(lines).toHaveLength(2);
    expect(lines).toContainEqual(
      expect.stringMatching(
        /"sign-off-orders".*the plugin "@acme\/orders".*action "sign-off"/
      )
    );
    expect(lines).toContainEqual(
      expect.stringMatching(
        /"hand-over-keys".*the Nextly config.*action "hand-over"/
      )
    );
  });

  it("is told exactly where the slug is not read back as it was declared", () => {
    const all = collected([
      { action: "approve", resource: "orders" },
      { action: "approve", resource: "purchase-orders" },
      { action: "sign-off", resource: "purchase-orders" },
    ]);
    const misread = all.filter(({ action, resource, slug }) => {
      const read = parsePermissionSlug(slug);
      return read.action !== action || read.resource !== resource;
    });
    expect(misread.map(each => each.slug)).toEqual([
      "sign-off-purchase-orders",
    ]);
    expect(hyphenatedActionLines(all)).toEqual(hyphenatedActionLines(misread));
  });

  it("is not told where a workflow of the site names the action, listed or attached, whose step asks for it by its action", () => {
    const both = collected([
      { action: "sign-off", resource: "orders" },
      { action: "hand-over", resource: "orders" },
    ]);
    // The workflow's clear step names `sign-off`.
    for (const site of [
      { workflows: [editorial] },
      { collections: [{}, { workflow: editorial }] },
      { singles: [{ workflow: editorial }] },
    ]) {
      const lines = hyphenatedActionLines(both, site);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('"hand-over-orders"');
    }
    // A workflow without steps, or with a step not whole, is another check's to refuse.
    for (const broken of [{}, { steps: [{ name: "send" }] }]) {
      expect(
        hyphenatedActionLines(both, {
          workflows: [broken as unknown as typeof editorial],
        })
      ).toHaveLength(2);
    }
  });

  it("is one warning each, and none where there is none", () => {
    const said: string[] = [];
    const logger = {
      warn: (line: string) => said.push(line),
    } as unknown as Logger;
    warnHyphenatedActions(
      collected([{ action: "export", resource: "order-lines" }]),
      {},
      logger
    );
    expect(said).toEqual([]);
    warnHyphenatedActions(
      collected([
        { action: "sign-off", resource: "orders" },
        { action: "hand-over", resource: "orders" },
      ]),
      {},
      logger
    );
    expect(said).toHaveLength(2);
  });
});
