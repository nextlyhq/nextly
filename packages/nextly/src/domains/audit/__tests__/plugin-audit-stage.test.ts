/**
 * The plugins' audit kinds and Activity log filters while a dev reload holds
 * them: the ones in force stay until the reload commits, and an abandoned
 * reload's are dropped.
 *
 * @module domains/audit/__tests__/plugin-audit-stage.test
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  publishedPluginAuditFilters,
  publishPluginAuditFilters,
  stagePluginAuditFilters,
} from "../plugin-audit-filters";
import {
  publishedPluginAuditKindReading,
  publishedPluginAuditKinds,
  publishPluginAuditKinds,
  stagePluginAuditKinds,
} from "../plugin-audit-kinds";

const READING = { type: "data" as const, label: "Order placed" };
const filter = (name: string) => ({
  parameter: `acme.${name}`,
  plugin: "acme",
  label: name,
  column: "credentialId" as const,
});

afterEach(() => {
  publishPluginAuditKinds(new Map());
  publishPluginAuditFilters([]);
});

describe("the plugins' audit kinds while a reload holds them", () => {
  it("keeps the kinds in force until the reload commits, then installs its own, readings included", () => {
    publishPluginAuditKinds(new Map([["acme.kept", {}]]));
    const held = stagePluginAuditKinds();
    publishPluginAuditKinds(new Map([["acme.new", { reading: READING }]]));

    expect([...publishedPluginAuditKinds().keys()]).toEqual(["acme.kept"]);
    expect(publishedPluginAuditKindReading("acme.new")).toBeUndefined();
    held.commit();
    expect([...publishedPluginAuditKinds().keys()]).toEqual(["acme.new"]);
    expect(publishedPluginAuditKindReading("acme.new")).toEqual(READING);
  });

  it("drops what an abandoned reload published, and settles once", () => {
    publishPluginAuditKinds(new Map([["acme.kept", {}]]));
    const held = stagePluginAuditKinds();
    publishPluginAuditKinds(new Map([["acme.refused", {}]]));
    held.abandon();
    held.commit();

    expect([...publishedPluginAuditKinds().keys()]).toEqual(["acme.kept"]);
    // Publication goes straight through again once nothing holds it.
    publishPluginAuditKinds(new Map());
    expect(publishedPluginAuditKinds().size).toBe(0);
  });
});

describe("the plugins' Activity log filters while a reload holds them", () => {
  it("keeps the filters in force until the reload commits, then installs its own", () => {
    publishPluginAuditFilters([filter("kept")]);
    const held = stagePluginAuditFilters();
    publishPluginAuditFilters([filter("new")]);

    expect(publishedPluginAuditFilters().map(f => f.parameter)).toEqual([
      "acme.kept",
    ]);
    held.commit();
    expect(publishedPluginAuditFilters().map(f => f.parameter)).toEqual([
      "acme.new",
    ]);
  });

  it("drops what an abandoned reload published, and settles once", () => {
    publishPluginAuditFilters([filter("kept")]);
    const held = stagePluginAuditFilters();
    publishPluginAuditFilters([filter("refused")]);
    held.abandon();
    held.commit();

    expect(publishedPluginAuditFilters().map(f => f.parameter)).toEqual([
      "acme.kept",
    ]);
  });
});
